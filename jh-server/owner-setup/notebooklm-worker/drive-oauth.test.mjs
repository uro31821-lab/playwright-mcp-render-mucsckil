import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {existsSync,linkSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  DRIVE_OAUTH_FILE,
  DRIVE_READONLY_SCOPE,
  GOOGLE_AUTH_URL,
  GOOGLE_DRIVE_API,
  GOOGLE_TOKEN_URL,
  createOfficialDriveClient,
  enrollDriveOAuth,
  hasDriveOAuth,
  loadEnrolledDriveClient,
  parseDesktopClientConfig,
  readDriveOAuthRecord,
  saveDriveOAuthRecord,
} from './drive-oauth.mjs';
import {createPrivateDriveReader} from './drive-handoff.mjs';
import {createEnrolledDriveWorkerHost,createWatchRuntime} from './worker.mjs';
import {createNotebookBridge} from '../notebooklm/bridge.mjs';

const OWNER='owner@example.test';
const PDF_BYTES=Buffer.from('%PDF-1.4\nSynthetic Drive OAuth fixture JH-NBLM-741926.\n%%EOF');
const PDF_SHA256=createHash('sha256').update(PDF_BYTES).digest('hex');
const PDF_MD5=createHash('md5').update(PDF_BYTES).digest('hex');
const SOURCE={fileId:'1Yrn4oi3fgECKZdLPSve9J80oc6rNlcG6',fileName:'JH_NotebookLM_Synthetic_Test(2).pdf',byteLength:PDF_BYTES.length,sha256:PDF_SHA256};

function tempDir(t){
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'jh-drive-oauth-')));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}

function jsonResponse(body,status=200){
  return new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
}

function streamResponse(bytes,status=200){
  const stream=new ReadableStream({
    start(controller){
      controller.enqueue(new Uint8Array(bytes));
      controller.close();
    },
  });
  return new Response(stream,{status,headers:{'content-type':'application/pdf'}});
}

function createFakeGoogleHttp({ownerEmail=OWNER,shared=false,tokenStatus=200,tokenScope=DRIVE_READONLY_SCOPE,refreshCount={n:0}}={}){
  const calls=[];
  const http=async(url,init)=>{
    calls.push({url,method:init?.method,redirect:init?.redirect,credentials:init?.credentials});
    assert.equal(init?.redirect,'error');
    assert.equal(init?.credentials,'omit');
    if(url===GOOGLE_TOKEN_URL){
      refreshCount.n++;
      if(tokenStatus!==200)return jsonResponse({error:'invalid_grant'},tokenStatus);
      return jsonResponse({access_token:'synthetic-access-'+refreshCount.n,token_type:'Bearer',expires_in:3600,scope:tokenScope});
    }
    assert.equal(init?.headers?.Authorization,'Bearer synthetic-access-'+refreshCount.n);
    if(url.startsWith(GOOGLE_DRIVE_API+'/about')){
      return jsonResponse({user:{emailAddress:ownerEmail,me:true}});
    }
    if(url.startsWith(GOOGLE_DRIVE_API+'/files/'+SOURCE.fileId+'/permissions')){
      return jsonResponse({permissions:[{type:'user',role:'owner',emailAddress:ownerEmail}]});
    }
    if(url.startsWith(GOOGLE_DRIVE_API+'/files/'+SOURCE.fileId)){
      const u=new URL(url);
      if(u.searchParams.get('alt')==='media')return streamResponse(PDF_BYTES);
      return jsonResponse({
        id:SOURCE.fileId,
        name:SOURCE.fileName,
        mimeType:'application/pdf',
        size:String(PDF_BYTES.length),
        sha256Checksum:PDF_SHA256,
        md5Checksum:PDF_MD5,
        version:'1',
        trashed:false,
        shared,
        ownedByMe:true,
        owners:[{emailAddress:ownerEmail,me:true}],
        capabilities:{canDownload:true},
      });
    }
    return new Response('not found',{status:404});
  };
  return {http,calls};
}

test('desktop OAuth config parser accepts valid official Google Desktop JSON and rejects tampered endpoints',t=>{
  const dir=tempDir(t);
  const validPath=join(dir,'client_secret.json');
  writeFileSync(validPath,JSON.stringify({
    installed:{
      client_id:'1234567890-synthetic.apps.googleusercontent.com',
      client_secret:'synthetic-client-secret',
      auth_uri:GOOGLE_AUTH_URL,
      token_uri:GOOGLE_TOKEN_URL,
    },
  }));
  const parsed=parseDesktopClientConfig(validPath);
  assert.deepEqual(parsed,{
    clientId:'1234567890-synthetic.apps.googleusercontent.com',
    clientSecret:'synthetic-client-secret',
  });

  const badAuth=join(dir,'bad-auth.json');
  writeFileSync(badAuth,JSON.stringify({
    installed:{client_id:'abc',auth_uri:'https://evil.invalid/auth',token_uri:GOOGLE_TOKEN_URL},
  }));
  assert.throws(()=>parseDesktopClientConfig(badAuth),/invalid_drive_oauth_config/);

  const badToken=join(dir,'bad-token.json');
  writeFileSync(badToken,JSON.stringify({
    installed:{client_id:'abc',auth_uri:GOOGLE_AUTH_URL,token_uri:'https://evil.invalid/token'},
  }));
  assert.throws(()=>parseDesktopClientConfig(badToken),/invalid_drive_oauth_config/);
});

test('DPAPI / private storage protects Drive OAuth record, enforces owner match, and blocks hardlinks',t=>{
  const dir=tempDir(t);
  const settings={dir,ownerEmail:OWNER};
  assert.equal(hasDriveOAuth(dir),false);
  assert.equal(loadEnrolledDriveClient(settings),null);
  assert.throws(()=>readDriveOAuthRecord(settings),/drive_oauth_not_enrolled/);

  const record={
    version:1,
    ownerEmail:OWNER,
    clientId:'1234567890-synthetic.apps.googleusercontent.com',
    clientSecret:'synthetic-secret',
    refreshToken:'1//synthetic-refresh-token',
    scope:DRIVE_READONLY_SCOPE,
  };
  saveDriveOAuthRecord(settings,record);
  assert.equal(hasDriveOAuth(dir),true);
  if(process.platform==='win32'){
    const rawOnDisk=readFileSync(join(dir,DRIVE_OAUTH_FILE),'utf8');
    assert.equal(rawOnDisk.includes('synthetic-refresh-token'),false,'Windows DPAPI must encrypt token on disk');
  }
  const restored=readDriveOAuthRecord(settings);
  assert.deepEqual(restored,record);

  assert.throws(()=>readDriveOAuthRecord({dir,ownerEmail:'other@example.test'}),/drive_owner_unverified/);

  linkSync(join(dir,DRIVE_OAUTH_FILE),join(dir,'hardlink-copy'));
  assert.throws(()=>readDriveOAuthRecord(settings),/unsafe_worker_state/);
});

test('official Drive API v3 client integrates end-to-end with createPrivateDriveReader and host.check(source)',async t=>{
  const refreshCount={n:0};
  const {http,calls}=createFakeGoogleHttp({refreshCount});
  const record={
    version:1,
    ownerEmail:OWNER,
    clientId:'1234567890-synthetic.apps.googleusercontent.com',
    refreshToken:'1//synthetic-refresh',
    scope:DRIVE_READONLY_SCOPE,
  };
  const client=createOfficialDriveClient({record,ownerEmail:OWNER,http});
  const reader=createPrivateDriveReader(client.drive,OWNER);
  await reader.verifyAccount();
  assert.equal(refreshCount.n,1);

  const bytes=await reader.read(SOURCE);
  assert.deepEqual(bytes,PDF_BYTES);
  assert.equal(refreshCount.n,1,'cached access token reused across reads');
  assert(calls.every(c=>c.url.startsWith('https://oauth2.googleapis.com/')||c.url.startsWith('https://www.googleapis.com/drive/v3/')));

  const host=createWatchRuntime({
    settings:{ownerEmail:OWNER},
    drive:client.drive,
    extract:()=>'Synthetic Drive OAuth fixture JH-NBLM-741926.',
    visit:async()=>'no_exact_title_observed',
    post:async msg=>{
      assert.equal(msg.operation,'probe');
      return {status:'server_reachable',readOnly:true,startsNewWork:false};
    },
  });
  const preflight=await host.check(SOURCE);
  assert.equal(preflight.status,'source_check_verified');
  assert.equal(preflight.originalBytesVerified,true);
  assert.equal(preflight.textReadable,true);
  assert.equal(preflight.importVerified,false);
  assert.equal(preflight.driveOwnerVerified,true);

  client.close();
  await assert.rejects(()=>reader.verifyAccount(),/drive_read_unavailable/);
});

test('official Drive client fails closed on revoked token (401) and non-readonly scope',async()=>{
  const revoked=createFakeGoogleHttp({tokenStatus:400});
  const client=createOfficialDriveClient({
    record:{version:1,ownerEmail:OWNER,clientId:'cid',refreshToken:'rt',scope:DRIVE_READONLY_SCOPE},
    ownerEmail:OWNER,
    http:revoked.http,
  });
  await assert.rejects(()=>client.drive.about.get({fields:'user(emailAddress,me)'},{maxRedirects:0}),/drive_owner_unverified/);

  const wrongScope=createFakeGoogleHttp({tokenScope:'https://www.googleapis.com/auth/userinfo.email'});
  const client2=createOfficialDriveClient({
    record:{version:1,ownerEmail:OWNER,clientId:'cid',refreshToken:'rt',scope:DRIVE_READONLY_SCOPE},
    ownerEmail:OWNER,
    http:wrongScope.http,
  });
  await assert.rejects(()=>client2.drive.about.get({fields:'user(emailAddress,me)'},{maxRedirects:0}),/drive_owner_unverified/);
});

test('loopback PKCE S256 OAuth enrollment verifies exact owner before persisting and rejects mismatched account',async t=>{
  const dir=tempDir(t);
  const clientConfigPath=join(dir,'desktop-oauth.json');
  writeFileSync(clientConfigPath,JSON.stringify({
    installed:{
      client_id:'1234567890-synthetic.apps.googleusercontent.com',
      client_secret:'synthetic-secret',
      auth_uri:GOOGLE_AUTH_URL,
      token_uri:GOOGLE_TOKEN_URL,
    },
  }));

  // 1. Mismatched Google account must NOT persist drive-oauth.local
  const wrongOwnerHttp=async(url)=>{
    if(url===GOOGLE_TOKEN_URL){
      return jsonResponse({access_token:'at-wrong',refresh_token:'rt-wrong',token_type:'Bearer',expires_in:3600,scope:DRIVE_READONLY_SCOPE});
    }
    if(url.startsWith(GOOGLE_DRIVE_API+'/about')){
      return jsonResponse({user:{emailAddress:'intruder@example.test',me:true}});
    }
    return new Response('',{status:404});
  };
  await assert.rejects(
    enrollDriveOAuth({
      settings:{dir,ownerEmail:OWNER},
      clientConfigPath,
      http:wrongOwnerHttp,
      openBrowser:async authUrl=>{
        const u=new URL(authUrl);
        assert.equal(u.origin+u.pathname,GOOGLE_AUTH_URL);
        assert.equal(u.searchParams.get('scope'),DRIVE_READONLY_SCOPE);
        assert.equal(u.searchParams.get('code_challenge_method'),'S256');
        const cb=new URL(u.searchParams.get('redirect_uri'));
        cb.searchParams.set('code','synthetic-code');
        cb.searchParams.set('state',u.searchParams.get('state'));
        await fetch(cb.href);
      },
    }),
    /drive_owner_unverified/
  );
  assert.equal(existsSync(join(dir,DRIVE_OAUTH_FILE)),false);

  // 2. Exact matching owner persists DPAPI-encrypted record and returns no secrets
  let capturedChallenge='';
  let capturedVerifier='';
  const goodHttp=async(url,init)=>{
    if(url===GOOGLE_TOKEN_URL){
      const body=new URLSearchParams(init.body);
      capturedVerifier=body.get('code_verifier');
      assert.equal(createHash('sha256').update(capturedVerifier).digest('base64url'),capturedChallenge);
      return jsonResponse({access_token:'at-good',refresh_token:'rt-good',token_type:'Bearer',expires_in:3600,scope:DRIVE_READONLY_SCOPE});
    }
    if(url.startsWith(GOOGLE_DRIVE_API+'/about')){
      return jsonResponse({user:{emailAddress:OWNER,me:true}});
    }
    return new Response('',{status:404});
  };
  const enrolled=await enrollDriveOAuth({
    settings:{dir,ownerEmail:OWNER},
    clientConfigPath,
    http:goodHttp,
    openBrowser:async authUrl=>{
      const u=new URL(authUrl);
      capturedChallenge=u.searchParams.get('code_challenge');
      const cb=new URL(u.searchParams.get('redirect_uri'));
      cb.searchParams.set('code','synthetic-good-code');
      cb.searchParams.set('state',u.searchParams.get('state'));
      const res=await fetch(cb.href);
      assert.equal(res.status,200);
    },
  });
  assert.deepEqual(enrolled,{status:'drive_oauth_enrolled',scope:DRIVE_READONLY_SCOPE,ownerMatched:true});
  assert.equal(hasDriveOAuth(dir),true);
  const stored=readDriveOAuthRecord({dir,ownerEmail:OWNER});
  assert.equal(stored.refreshToken,'rt-good');
  assert.equal(stored.ownerEmail,OWNER);
});

test('createEnrolledDriveWorkerHost requires enrolled OAuth and closes client on stop',async t=>{
  const stateDir=tempDir(t);
  const workerDir=join(stateDir,'notebooklm-worker');
  mkdirSync(workerDir,{recursive:true,mode:0o700});
  const cfgPath=join(stateDir,'owner.local.json');
  writeFileSync(cfgPath,JSON.stringify({
    stateDirectory:stateDir,
    ownerEmail:OWNER,
    stationOrigin:'https://station.example.test',
    notebookUrl:'https://notebook.google.com/notebook/00000000-0000-4000-8000-000000000001?authuser=1',
    notebookTitle:'Synthetic Notebook',
  }));
  assert.throws(()=>createEnrolledDriveWorkerHost({settingsPath:cfgPath}),/drive_oauth_not_enrolled/);
  assert.throws(()=>createEnrolledDriveWorkerHost({settingsPath:cfgPath,token:'forbidden'}),/invalid_settings/);

  let closed=false;
  const fakeHost={
    status:()=>({status:'created',driveClientBound:true}),
    check:async()=>({status:'host_check_verified'}),
    start:async()=>({status:'stopped'}),
    stop:async()=>({status:'stopped'}),
  };
  const host=createEnrolledDriveWorkerHost(
    {settingsPath:cfgPath},
    {
      loadClient:()=>({drive:{about:{get:()=>{}},files:{get:()=>{}},permissions:{list:()=>{}}},close:()=>{closed=true;}}),
      createHost:()=>fakeHost,
    }
  );
  assert.equal(host.status().driveClientBound,true);
  await host.stop();
  assert.equal(closed,true);
});

test('bridge status returns truthful Korean mobileText for health and actual persisted job states',()=>{
  const config={accountDigest:'synthetic-owner',serverOrigin:'https://issuer.invalid'};
  const claims={owner:config.accountDigest,aud:config.serverOrigin,resource:config.serverOrigin+'/mcp',
    client:'synthetic-client',notebookGrant:'synthetic-grant'};
  const chat={'openai/session':'synthetic-chat','openai/subject':'synthetic-subject'};
  const workerSha='b'.repeat(64);
  const jobId='11111111-2222-4333-8444-555555555555';
  let readyState=true,driveReadyState=true,jobReply={status:'queued',jobId};
  const bridge=createNotebookBridge({
    config,
    workerHash:()=>workerSha,
    queueFor:()=>({
      ready:()=>readyState,
      readyDrive:()=>driveReadyState,
      status:(_binding,id)=>id===jobId?jobReply:{status:'job_unavailable'},
    }),
  });

  const hBoth=bridge.status({operation:'health'},()=>claims,chat);
  assert.equal(hBoth.privateDriveReceiverReady,true);
  assert.equal(hBoth.mobileText.lines.length,3);
  assert.match(hBoth.mobileText.lines[0],/PC 연결 확인.*비공개 Drive/);

  driveReadyState=false;
  const hNoDrive=bridge.status({operation:'health'},()=>claims,chat);
  assert.equal(hNoDrive.privateDriveReceiverReady,false);
  assert.equal(hNoDrive.mobileText.lines.length,3);
  assert.match(hNoDrive.mobileText.lines[0],/비공개 Drive 미연결/);

  readyState=false;
  const hDown=bridge.status({operation:'health'},()=>claims,chat);
  assert.equal(hDown.status,'worker_not_connected');
  assert.equal(hDown.mobileText.lines.length,3);
  assert.match(hDown.mobileText.lines[0],/연결 복구 필요/);

  for(const [state,expectedLabel] of [
    ['queued','접수 완료'],
    ['claimed','NotebookLM 처리 중'],
    ['completed','완료'],
    ['unverified','사용자 확인 필요'],
  ]){
    jobReply={status:state,jobId,...(state==='unverified'?{reason:'drive_owner_unverified'}:{})};
    const r=bridge.status({jobId},()=>claims,chat);
    assert.equal(r.status,state);
    assert.equal(r.mobileText.stageLabel,expectedLabel);
    assert.equal(r.mobileText.format,'plain_text_ko');
  }
  assert.deepEqual(bridge.status({jobId:'99999999-2222-4333-8444-555555555555'},()=>claims,chat),{status:'job_unavailable'});
});
