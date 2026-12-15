import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  DRIVE_OAUTH_FILE,
  DRIVE_READONLY_SCOPE,
  GOOGLE_AUTH_URL,
  GOOGLE_TOKEN_URL,
  createOfficialDriveClient,
  enrollDriveOAuth,
  openDriveConsent,
} from './drive-oauth.mjs';

function fixture(t){
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'jh-drive-consent-')));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const clientConfigPath=join(dir,'desktop-oauth.json');
  writeFileSync(clientConfigPath,JSON.stringify({
    installed:{
      client_id:'1234567890-synthetic.apps.googleusercontent.com',
      client_secret:'synthetic-secret',
      auth_uri:GOOGLE_AUTH_URL,
      token_uri:GOOGLE_TOKEN_URL,
    },
  }));
  return {dir,clientConfigPath,settings:{dir,ownerEmail:'owner@example.test'}};
}

test('send the full consent URL to the launcher as data and handle launch failure',()=>{
  const url=GOOGLE_AUTH_URL+'?client_id=test&state=nonce&code_challenge=a%2Bb';
  const options={platform:'win32',root:tmpdir(),spawn:(file,args,opts)=>{
    assert.match(file,/powershell\.exe$/i);
    assert.equal(opts.input,url);assert.equal(opts.shell,false);
    assert.ok(!args.join(' ').includes('nonce'));
    return {status:0};
  }};
  openDriveConsent(url,options);
  assert.throws(()=>openDriveConsent(url,{...options,spawn:()=>({status:1})}),/drive_read_unavailable/);
  assert.throws(()=>openDriveConsent('https://example.invalid/',options),/drive_read_unavailable/);
});

test('Windows PowerShell stdin launcher preserves multi-parameter consent URL and fails closed on missing executable',
  {skip:process.platform!=='win32'},t=>{
  const {dir}=fixture(t);
  const url=GOOGLE_AUTH_URL+
    '?client_id=synthetic-cid&redirect_uri=http%3A%2F%2F127.0.0.1%3A45678%2Fcallback'+
    '&response_type=code&scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fdrive.readonly'+
    '&access_type=offline&prompt=consent+select_account&code_challenge=a%2Bb_c-d&code_challenge_method=S256&state=0123456789abcdef';
  const expectedDigest=createHash('sha256').update(url,'utf8').digest('hex');
  // Execute the real Windows PowerShell ProcessStartInfo stdin path without spawning a real browser window.
  const verifyScript="$ErrorActionPreference='Stop'; $p=New-Object System.Diagnostics.ProcessStartInfo; "+
    "$p.UseShellExecute=$true; $p.FileName=[Console]::In.ReadToEnd(); "+
    "$sha=[Security.Cryptography.SHA256]::Create(); "+
    "$hex=[BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($p.FileName))).Replace('-','').ToLowerInvariant(); "+
    "[Console]::Write((@{shellExec=$p.UseShellExecute;sha256=$hex;len=$p.FileName.Length}|ConvertTo-Json -Compress))";
  const ps=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const out=spawnSync(ps,['-NoProfile','-NonInteractive','-Command',verifyScript],
    {input:url,encoding:'utf8',windowsHide:true,shell:false,timeout:15000,maxBuffer:16384});
  assert.equal(out.error,undefined);
  assert.equal(out.status,0);
  const parsed=JSON.parse(out.stdout);
  assert.equal(parsed.shellExec,true);
  assert.equal(parsed.len,url.length);
  assert.equal(parsed.sha256,expectedDigest);

  // Real spawnSync failure when SystemRoot lacks powershell.exe must fail closed immediately.
  assert.throws(()=>openDriveConsent(url,{platform:'win32',root:dir}),/drive_read_unavailable/);
});

test('only explicit read-only Drive scope permits API use after refresh',async()=>{
  for(const scope of [undefined,null,'',DRIVE_READONLY_SCOPE+' https://www.googleapis.com/auth/drive',DRIVE_READONLY_SCOPE]){
    let requests=0;
    const record={version:1,ownerEmail:'owner@example.test',clientId:'cid',refreshToken:'rt',scope:DRIVE_READONLY_SCOPE};
    const client=createOfficialDriveClient({record,http:async()=>{
      requests++;
      return Response.json(requests===1?{access_token:'fixture',token_type:'Bearer',expires_in:3600,scope}:{user:{me:true}});
    }});
    const get=()=>client.drive.about.get({fields:'user(emailAddress,me)'},{maxRedirects:0});
    if(scope===DRIVE_READONLY_SCOPE){await get();assert.equal(requests,2);}
    else{await assert.rejects(get,/drive_owner_unverified/);assert.equal(requests,1);}
    client.close();
  }
});

test('initial enrollment rejects extra scope, missing scope, and invalid token_type without persisting anything',async t=>{
  const badCases=[
    {token_type:'Bearer',access_token:'at',refresh_token:'rt',scope:DRIVE_READONLY_SCOPE+' https://www.googleapis.com/auth/drive'},
    {token_type:'Bearer',access_token:'at',refresh_token:'rt',scope:''},
    {token_type:'Bearer',access_token:'at',refresh_token:'rt'},
    {token_type:'MAC',access_token:'at',refresh_token:'rt',scope:DRIVE_READONLY_SCOPE},
    {access_token:'at',refresh_token:'rt',scope:DRIVE_READONLY_SCOPE},
  ];
  for(const tokenBody of badCases){
    const {dir,clientConfigPath,settings}=fixture(t);
    let aboutCalls=0;
    await assert.rejects(
      enrollDriveOAuth({
        settings,
        clientConfigPath,
        http:async url=>{
          if(url===GOOGLE_TOKEN_URL)return Response.json(tokenBody);
          aboutCalls++;
          return Response.json({user:{emailAddress:settings.ownerEmail,me:true}});
        },
        openBrowser:async authUrl=>{
          const u=new URL(authUrl);
          const cb=new URL(u.searchParams.get('redirect_uri'));
          cb.searchParams.set('code','synthetic-code');
          cb.searchParams.set('state',u.searchParams.get('state'));
          await fetch(cb.href);
        },
      }),
      /drive_owner_unverified/
    );
    assert.equal(aboutCalls,0);
    assert.equal(existsSync(join(dir,DRIVE_OAUTH_FILE)),false);
  }
});

test('enrollment closes loopback server on launcher failure, pre/mid cancellation, and timeout',async t=>{
  // 1. Launcher failure closes loopback server immediately
  {
    const {dir,clientConfigPath,settings}=fixture(t);
    let capturedRedirect='';
    await assert.rejects(
      enrollDriveOAuth({
        settings,
        clientConfigPath,
        openBrowser:authUrl=>{
          capturedRedirect=new URL(authUrl).searchParams.get('redirect_uri');
          throw Error('drive_read_unavailable');
        },
      }),
      /drive_read_unavailable/
    );
    assert.match(capturedRedirect,/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    await assert.rejects(()=>fetch(capturedRedirect),/fetch failed/i);
    assert.equal(existsSync(join(dir,DRIVE_OAUTH_FILE)),false);
  }

  // 2. Pre-aborted signal never launches browser and closes server
  {
    const {dir,clientConfigPath,settings}=fixture(t);
    const controller=new AbortController();
    controller.abort();
    let launched=false;
    await assert.rejects(
      enrollDriveOAuth({
        settings,
        clientConfigPath,
        signal:controller.signal,
        openBrowser:()=>{launched=true;},
      }),
      /drive_oauth_cancelled/
    );
    assert.equal(launched,false);
    assert.equal(existsSync(join(dir,DRIVE_OAUTH_FILE)),false);
  }

  // 3. Mid-wait cancellation aborts cleanly and closes loopback server
  {
    const {dir,clientConfigPath,settings}=fixture(t);
    const controller=new AbortController();
    let capturedRedirect='';
    await assert.rejects(
      enrollDriveOAuth({
        settings,
        clientConfigPath,
        signal:controller.signal,
        openBrowser:authUrl=>{
          capturedRedirect=new URL(authUrl).searchParams.get('redirect_uri');
          setTimeout(()=>controller.abort(),25);
        },
      }),
      /drive_oauth_cancelled/
    );
    await assert.rejects(()=>fetch(capturedRedirect),/fetch failed/i);
    assert.equal(existsSync(join(dir,DRIVE_OAUTH_FILE)),false);
  }

  // 4. Timeout rejects cleanly and closes loopback server
  {
    const {dir,clientConfigPath,settings}=fixture(t);
    let capturedRedirect='';
    await assert.rejects(
      enrollDriveOAuth({
        settings,
        clientConfigPath,
        timeoutMs:60,
        openBrowser:authUrl=>{
          capturedRedirect=new URL(authUrl).searchParams.get('redirect_uri');
        },
      }),
      /drive_oauth_cancelled/
    );
    await assert.rejects(()=>fetch(capturedRedirect),/fetch failed/i);
    assert.equal(existsSync(join(dir,DRIVE_OAUTH_FILE)),false);
  }
});
