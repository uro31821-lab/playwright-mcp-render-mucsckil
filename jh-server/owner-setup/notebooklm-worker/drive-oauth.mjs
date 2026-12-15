import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {closeSync,existsSync,fsyncSync,lstatSync,openSync,readFileSync,realpathSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {isAbsolute,join,resolve} from 'node:path';

export const DRIVE_READONLY_SCOPE='https://www.googleapis.com/auth/drive.readonly';
export const DRIVE_OAUTH_FILE='drive-oauth.local';
export const GOOGLE_AUTH_URL='https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL='https://oauth2.googleapis.com/token';
export const GOOGLE_DRIVE_API='https://www.googleapis.com/drive/v3';

const FILE_ID=/^[A-Za-z0-9_-]{1,256}$/;
const SAFE_FIELDS=/^[A-Za-z0-9_,()/* .-]{1,512}$/;
const MAX_OAUTH_FILE=16384;
const MAX_CLIENT_CONFIG=32768;
const MAX_JSON_RESPONSE=256*1024;
const TOKEN_REFRESH_SKEW_MS=30000;

const fail=reason=>{throw Error(reason);};
const privateMode=stat=>process.platform==='win32'||(stat.mode&0o077)===0;
const sameOwner=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.trim().length>0&&a.toLowerCase()===b.toLowerCase();
const cleanLine=(value,max=256)=>typeof value==='string'&&value.length>0&&value.length<=max&&value.trim()===value&&!/[\u0000-\u001f\u007f]/u.test(value);

function checkedDir(dir){
  if(typeof dir!=='string'||!isAbsolute(dir))fail('unsafe_worker_state');
  const st=lstatSync(dir,{throwIfNoEntry:false});
  if(!st?.isDirectory()||st.isSymbolicLink()||realpathSync(dir)!==resolve(dir)||!privateMode(st))fail('unsafe_worker_state');
}

function checkedFile(path,max){
  const st=lstatSync(path,{throwIfNoEntry:false});
  if(!st?.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>max||realpathSync(path)!==resolve(path)||!privateMode(st))
    fail('unsafe_worker_state');
  return st;
}

// Protect local Drive OAuth refresh material with CurrentUser DPAPI on Windows
// (matching credential.local in local.mjs) and 0600 file permissions on POSIX.
function defaultDpapi(action,encoded){
  const root=process.env.SystemRoot;
  if(!root||!isAbsolute(root))fail('credential_protection_unavailable');
  const shell=join(root,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const code='Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd()); '+
    '[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::'+action+
    '($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))';
  const result=spawnSync(shell,['-NoProfile','-NonInteractive','-Command',code],
    {input:encoded,encoding:'utf8',windowsHide:true,timeout:10000,shell:false});
  if(result.status!==0||!result.stdout?.trim())fail('credential_protection_unavailable');
  return result.stdout.trim();
}

function atomicPrivateWrite(path,bytes){
  const temp=path+'.'+randomBytes(12).toString('hex')+'.tmp';
  let fd;
  try{
    fd=openSync(temp,'wx',0o600);
    writeFileSync(fd,bytes);
    fsyncSync(fd);
    closeSync(fd);fd=undefined;
    if(existsSync(path))checkedFile(path,MAX_OAUTH_FILE);
    renameSync(temp,path);
  }finally{
    if(fd!==undefined)try{closeSync(fd);}catch{}
    if(existsSync(temp))try{unlinkSync(temp);}catch{}
  }
}

export function hasDriveOAuth(dir){
  try{
    checkedDir(dir);
    const st=lstatSync(join(dir,DRIVE_OAUTH_FILE),{throwIfNoEntry:false});
    return st!==undefined;
  }catch{return false;}
}

function validateOAuthRecord(record,expectedOwner){
  if(!record||typeof record!=='object'||Array.isArray(record))fail('drive_owner_unverified');
  const allowed=['version','ownerEmail','clientId','clientSecret','refreshToken','scope','enrolledAt'];
  if(Object.keys(record).some(k=>!allowed.includes(k)))fail('drive_owner_unverified');
  if(record.version!==1||record.scope!==DRIVE_READONLY_SCOPE||
     !cleanLine(record.ownerEmail,320)||!sameOwner(record.ownerEmail,expectedOwner)||
     !cleanLine(record.clientId,256)||!cleanLine(record.refreshToken,4096)||
     (record.clientSecret!==undefined&&record.clientSecret!==null&&!cleanLine(record.clientSecret,512))||
     (record.enrolledAt!==undefined&&(!Number.isSafeInteger(record.enrolledAt)||record.enrolledAt<0)))
    fail('drive_owner_unverified');
  return {
    version:1,
    ownerEmail:record.ownerEmail,
    clientId:record.clientId,
    ...(record.clientSecret?{clientSecret:record.clientSecret}:{}),
    refreshToken:record.refreshToken,
    scope:DRIVE_READONLY_SCOPE,
    ...(record.enrolledAt!==undefined?{enrolledAt:record.enrolledAt}:{}),
  };
}

export function parseDesktopClientConfig(filePath){
  if(typeof filePath!=='string'||!isAbsolute(filePath))fail('invalid_drive_oauth_config');
  const st=lstatSync(filePath,{throwIfNoEntry:false});
  if(!st?.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>MAX_CLIENT_CONFIG||realpathSync(filePath)!==resolve(filePath))
    fail('invalid_drive_oauth_config');
  let raw;
  try{raw=JSON.parse(readFileSync(filePath,'utf8').replace(/^\uFEFF/u,''));}
  catch{fail('invalid_drive_oauth_config');}
  const installed=raw?.installed;
  if(!installed||typeof installed!=='object'||Array.isArray(installed))fail('invalid_drive_oauth_config');
  const {client_id:clientId,client_secret:clientSecret,auth_uri:authUri,token_uri:tokenUri}=installed;
  if(!cleanLine(clientId,256)||
     (clientSecret!=null&&!cleanLine(clientSecret,512))||
     !['https://accounts.google.com/o/oauth2/auth',GOOGLE_AUTH_URL].includes(authUri)||
     tokenUri!==GOOGLE_TOKEN_URL)
    fail('invalid_drive_oauth_config');
  return {clientId,...(clientSecret?{clientSecret}:{})};
}

export function saveDriveOAuthRecord(settings,record,{dpapi=defaultDpapi,platform=process.platform}={}){
  checkedDir(settings?.dir);
  const valid=validateOAuthRecord(record,settings.ownerEmail);
  const path=join(settings.dir,DRIVE_OAUTH_FILE);
  const plain=Buffer.from(JSON.stringify(valid),'utf8');
  let stored;
  try{
    stored=platform==='win32'?Buffer.from(dpapi('Protect',plain.toString('base64')),'utf8'):Buffer.from(plain);
    atomicPrivateWrite(path,stored);
  }finally{
    plain.fill(0);
    stored?.fill(0);
  }
}

export function readDriveOAuthRecord(settings,{dpapi=defaultDpapi,platform=process.platform}={}){
  checkedDir(settings?.dir);
  const path=join(settings.dir,DRIVE_OAUTH_FILE);
  if(!existsSync(path))fail('drive_oauth_not_enrolled');
  checkedFile(path,MAX_OAUTH_FILE);
  const raw=readFileSync(path);
  let plain;
  try{
    plain=platform==='win32'?Buffer.from(dpapi('Unprotect',raw.toString('utf8')),'base64'):Buffer.from(raw);
    let parsed;
    try{parsed=JSON.parse(plain.toString('utf8'));}catch{fail('drive_owner_unverified');}
    return validateOAuthRecord(parsed,settings.ownerEmail);
  }finally{
    raw.fill(0);
    plain?.fill(0);
  }
}

async function readBoundedJson(response,limit=MAX_JSON_RESPONSE){
  const reader=response.body?.getReader();
  if(!reader)fail('drive_read_unavailable');
  const chunks=[];let size=0,body;
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>limit){await reader.cancel();fail('drive_read_unavailable');}
      chunks.push(Buffer.from(value));
    }
    body=Buffer.concat(chunks);
    return JSON.parse(body.toString('utf8'));
  }catch{fail('drive_read_unavailable');}
  finally{
    reader.releaseLock();
    body?.fill(0);
    for(const c of chunks)c.fill(0);
  }
}

function combineSignal(options){
  const timeout=Number.isSafeInteger(options?.timeout)&&options.timeout>0&&options.timeout<=120000?options.timeout:20000;
  const timer=AbortSignal.timeout(timeout);
  return options?.signal?AbortSignal.any([options.signal,timer]):timer;
}

function scopeIncludesReadonly(scopeValue){
  return typeof scopeValue==='string'&&scopeValue.trim()===DRIVE_READONLY_SCOPE;
}

// Official Google Drive API v3 read-only client implementing exactly the three
// read methods required by createPrivateDriveReader (about.get, files.get,
// permissions.list). Never exposes credentials or performs Drive write calls.
export function createOfficialDriveClient({record,ownerEmail,http=fetch,now=Date.now}){
  const valid=validateOAuthRecord(record,ownerEmail??record?.ownerEmail);
  if(typeof http!=='function')fail('drive_read_unavailable');
  let state={
    clientId:valid.clientId,
    clientSecret:valid.clientSecret??null,
    refreshToken:valid.refreshToken,
    accessToken:null,
    expiresAt:0,
    closed:false,
  };
  let inflightRefresh=null;

  async function refreshToken(signal){
    if(state.closed)fail('drive_read_unavailable');
    const params=new URLSearchParams({
      grant_type:'refresh_token',
      client_id:state.clientId,
      refresh_token:state.refreshToken,
    });
    if(state.clientSecret)params.set('client_secret',state.clientSecret);
    let response;
    try{
      response=await http(GOOGLE_TOKEN_URL,{
        method:'POST',
        redirect:'error',
        credentials:'omit',
        headers:{'Content-Type':'application/x-www-form-urlencoded'},
        body:params.toString(),
        signal,
      });
    }catch{fail('drive_read_unavailable');}
    if(!response||response.redirected){
      await response?.body?.cancel?.().catch(()=>{});
      fail('drive_read_unavailable');
    }
    if(response.status===400||response.status===401||response.status===403){
      await response.body?.cancel?.().catch(()=>{});
      state.accessToken=null;state.expiresAt=0;
      fail('drive_owner_unverified');
    }
    if(!response.ok){
      await response.body?.cancel?.().catch(()=>{});
      fail('drive_read_unavailable');
    }
    const payload=await readBoundedJson(response,32768);
    if(state.closed)fail('drive_read_unavailable');
    if(!cleanLine(payload?.access_token,4096)||
       String(payload?.token_type??'').toLowerCase()!=='bearer'||
       !Number.isSafeInteger(payload?.expires_in)||payload.expires_in<1||payload.expires_in>86400||
       !scopeIncludesReadonly(payload?.scope))
      fail('drive_owner_unverified');
    state.accessToken=payload.access_token;
    state.expiresAt=now()+payload.expires_in*1000;
    return state.accessToken;
  }

  async function accessToken(signal){
    if(state.closed)fail('drive_read_unavailable');
    if(state.accessToken&&state.expiresAt-now()>TOKEN_REFRESH_SKEW_MS)return state.accessToken;
    if(!inflightRefresh){
      inflightRefresh=refreshToken(signal).finally(()=>{inflightRefresh=null;});
    }
    return inflightRefresh;
  }

  async function request(path,query,options,{stream=false}={}){
    if(state.closed)fail('drive_read_unavailable');
    if(options?.maxRedirects!==undefined&&options.maxRedirects!==0)fail('drive_read_unavailable');
    const signal=combineSignal(options);
    const token=await accessToken(signal);
    const url=new URL(GOOGLE_DRIVE_API+path);
    for(const [k,v] of Object.entries(query)){
      if(v!==undefined&&v!==null)url.searchParams.set(k,String(v));
    }
    if(url.origin!=='https://www.googleapis.com'||!url.pathname.startsWith('/drive/v3/'))fail('drive_read_unavailable');
    let response;
    try{
      response=await http(url.href,{
        method:'GET',
        redirect:'error',
        credentials:'omit',
        headers:{Authorization:'Bearer '+token,Accept:stream?'application/pdf, application/octet-stream':'application/json'},
        signal,
      });
    }catch{fail('drive_read_unavailable');}
    if(!response||response.redirected){
      await response?.body?.cancel?.().catch(()=>{});
      fail('drive_read_unavailable');
    }
    if(response.status===401||response.status===403){
      await response.body?.cancel?.().catch(()=>{});
      state.accessToken=null;state.expiresAt=0;
      fail('drive_owner_unverified');
    }
    if(response.status===404){
      await response.body?.cancel?.().catch(()=>{});
      fail('drive_metadata_unverified');
    }
    if(!response.ok){
      await response.body?.cancel?.().catch(()=>{});
      fail('drive_read_unavailable');
    }
    if(stream){
      if(!response.body)fail('drive_read_unavailable');
      return {data:response.body};
    }
    return {data:await readBoundedJson(response)};
  }

  const drive=Object.freeze({
    about:Object.freeze({
      get(params={},options={}){
        if(!SAFE_FIELDS.test(String(params?.fields??'')))fail('drive_read_unavailable');
        return request('/about',{fields:params.fields},options);
      },
    }),
    files:Object.freeze({
      get(params={},options={}){
        if(!FILE_ID.test(String(params?.fileId??'')))fail('drive_metadata_unverified');
        const query={...(params.supportsAllDrives?{supportsAllDrives:'true'}:{})};
        if(params.alt==='media'){
          if(options?.responseType!=='stream')fail('drive_read_unavailable');
          query.alt='media';
          return request('/files/'+encodeURIComponent(params.fileId),query,options,{stream:true});
        }
        if(params.alt!==undefined||!SAFE_FIELDS.test(String(params?.fields??'')))fail('drive_read_unavailable');
        query.fields=params.fields;
        return request('/files/'+encodeURIComponent(params.fileId),query,options);
      },
    }),
    permissions:Object.freeze({
      list(params={},options={}){
        if(!FILE_ID.test(String(params?.fileId??''))||!SAFE_FIELDS.test(String(params?.fields??'')))
          fail('drive_owner_unverified');
        const pageSize=params.pageSize??100;
        if(!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>100)fail('drive_owner_unverified');
        return request('/files/'+encodeURIComponent(params.fileId)+'/permissions',{
          fields:params.fields,
          pageSize,
          ...(params.supportsAllDrives?{supportsAllDrives:'true'}:{}),
        },options);
      },
    }),
  });

  function close(){
    state.closed=true;
    state.accessToken=null;
    state.refreshToken=null;
    state.clientSecret=null;
    state.expiresAt=0;
  }

  return Object.freeze({drive,close});
}

export function loadEnrolledDriveClient(settings,{dpapi=defaultDpapi,platform=process.platform,http=fetch,now=Date.now}={}){
  if(!hasDriveOAuth(settings?.dir))return null;
  const record=readDriveOAuthRecord(settings,{dpapi,platform});
  return createOfficialDriveClient({record,ownerEmail:settings.ownerEmail,http,now});
}

// Feature G: Read-only Drive OAuth health and External/Testing 7-day expiry diagnostics.
// Never returns tokens, client secrets, client IDs, or owner emails.
export function diagnoseDriveOAuthHealth(settings,{dpapi=defaultDpapi,platform=process.platform,now=Date.now}={}){
  const base={
    readOnly:true,
    testingAppExpiryRisk:true,
    testingAppRefreshWindowDays:7,
    affectsLegacyAttachmentPdf:false,
    affectsPublicWeb:false,
    appPublishingChanged:false,
  };
  if(!hasDriveOAuth(settings?.dir)){
    return {...base,enrolled:false,status:'drive_oauth_not_enrolled',estimatedDaysSinceEnroll:null,refreshLikelyExpired:false,
      recoveryHint:'node worker.mjs --drive-enroll "<owner.local.json>" "<client_secret.json>"'};
  }
  try{
    const record=readDriveOAuthRecord(settings,{dpapi,platform});
    const st=lstatSync(join(settings.dir,DRIVE_OAUTH_FILE));
    const enrolledAt=record.enrolledAt??Math.floor(st.mtimeMs);
    const elapsedDays=Math.max(0,Math.floor((now()-enrolledAt)/(24*60*60*1000)));
    const refreshLikelyExpired=elapsedDays>=7;
    const expiryWarningSoon=elapsedDays>=5;
    return {
      ...base,
      enrolled:true,
      status:refreshLikelyExpired?'refresh_expiry_risk_high':expiryWarningSoon?'refresh_expiry_warning':'enrolled_healthy',
      scope:DRIVE_READONLY_SCOPE,
      estimatedDaysSinceEnroll:elapsedDays,
      refreshLikelyExpired,
      expiryWarningSoon,
      recoveryHint:'node worker.mjs --drive-enroll "<owner.local.json>" "<client_secret.json>"',
    };
  }catch(error){
    return {
      ...base,
      enrolled:true,
      status:error?.message==='credential_protection_unavailable'?'dpapi_unavailable':'drive_oauth_unreadable',
      estimatedDaysSinceEnroll:null,
      refreshLikelyExpired:true,
      recoveryHint:'node worker.mjs --drive-enroll "<owner.local.json>" "<client_secret.json>"',
    };
  }
}

export function classifyDriveError(error){
  const code=error?.message??'';
  if(code==='drive_owner_unverified')return {category:'oauth_token_expired_or_revoked',recoverableByReenroll:true,transient:false};
  if(code==='drive_read_unavailable')return {category:'network_or_provider_transient',recoverableByReenroll:false,transient:true};
  if(code==='drive_metadata_unverified')return {category:'drive_metadata_or_sharing_mismatch',recoverableByReenroll:false,transient:false};
  if(code==='drive_bytes_unverified')return {category:'drive_bytes_integrity_mismatch',recoverableByReenroll:false,transient:false};
  if(code==='drive_oauth_not_enrolled')return {category:'oauth_not_enrolled',recoverableByReenroll:true,transient:false};
  return {category:'unknown_drive_failure',recoverableByReenroll:false,transient:false};
}

// Keep the URL out of command syntax and the launcher command line.
export function openDriveConsent(url,{platform=process.platform,root=process.env.SystemRoot,spawn=spawnSync}={}){
  const parsed=new URL(url);
  if(platform!=='win32'||!root||!isAbsolute(root)||parsed.origin+parsed.pathname!==GOOGLE_AUTH_URL||
     parsed.username||parsed.password||parsed.hash)fail('drive_read_unavailable');
  const script="$ErrorActionPreference='Stop'; $p=New-Object System.Diagnostics.ProcessStartInfo; "+
    "$p.UseShellExecute=$true; $p.FileName=[Console]::In.ReadToEnd(); [void][Diagnostics.Process]::Start($p)";
  const result=spawn(join(root,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-Command',script],
    {input:parsed.href,encoding:'utf8',windowsHide:true,shell:false,timeout:10000,maxBuffer:16384});
  if(result.error||result.status!==0)fail('drive_read_unavailable');
}

export async function enrollDriveOAuth({settings,clientConfigPath,openBrowser=openDriveConsent,http=fetch,dpapi=defaultDpapi,
  platform=process.platform,timeoutMs=180000,signal}={}){
  checkedDir(settings?.dir);
  const {clientId,clientSecret}=parseDesktopClientConfig(clientConfigPath);
  const verifier=randomBytes(32).toString('base64url');
  const challenge=createHash('sha256').update(verifier).digest('base64url');
  const expectedState=randomBytes(24).toString('hex');

  let server,timer;
  const callbackPromise=new Promise((resolveCallback,rejectCallback)=>{
    let settled=false;
    const finish=(fn,val)=>{if(!settled){settled=true;clearTimeout(timer);fn(val);}};
    server=createServer((req,res)=>{
      try{
        const reqUrl=new URL(req.url??'/','http://127.0.0.1');
        if(req.method!=='GET'||reqUrl.pathname!=='/callback'){
          res.writeHead(404,{'Content-Type':'text/plain; charset=utf-8'}).end('Not Found');
          return;
        }
        const err=reqUrl.searchParams.get('error');
        const code=reqUrl.searchParams.get('code');
        const receivedState=reqUrl.searchParams.get('state')??'';
        const stateMatch=receivedState.length===expectedState.length&&
          timingSafeEqual(Buffer.from(receivedState,'utf8'),Buffer.from(expectedState,'utf8'));
        if(err||!code||!stateMatch){
          res.writeHead(400,{'Content-Type':'text/html; charset=utf-8'})
            .end('<!doctype html><meta charset="utf-8"><p>JH Station Google Drive 인증이 취소되었거나 확인되지 않았습니다.</p>');
          finish(rejectCallback,Error(err==='access_denied'?'drive_oauth_cancelled':'drive_owner_unverified'));
          return;
        }
        res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'})
          .end('<!doctype html><meta charset="utf-8"><p>JH Station Google Drive 인증을 수신했습니다. 계정 일치 확인이 완료될 때까지 창을 닫아도 됩니다.</p>');
        finish(resolveCallback,code);
      }catch{
        res.writeHead(400).end();
        finish(rejectCallback,Error('drive_owner_unverified'));
      }
    });
    server.listen(0,'127.0.0.1');
    server.once('error',()=>finish(rejectCallback,Error('drive_read_unavailable')));
    timer=setTimeout(()=>finish(rejectCallback,Error('drive_oauth_cancelled')),timeoutMs);
    if(signal){
      const onAbort=()=>finish(rejectCallback,Error('drive_oauth_cancelled'));
      if(signal.aborted)onAbort();
      else signal.addEventListener('abort',onAbort,{once:true});
    }
  });

  // A caller may cancel before the browser has started.
  callbackPromise.catch(()=>{});
  try{
    await new Promise((ok,bad)=>{
      if(server.listening)return ok();
      server.once('listening',ok);
      server.once('error',bad);
    });
    const addr=server.address();
    if(!addr||typeof addr==='string')fail('drive_read_unavailable');
    const redirectUri=`http://127.0.0.1:${addr.port}/callback`;
    const authUrl=new URL(GOOGLE_AUTH_URL);
    authUrl.searchParams.set('client_id',clientId);
    authUrl.searchParams.set('redirect_uri',redirectUri);
    authUrl.searchParams.set('response_type','code');
    authUrl.searchParams.set('scope',DRIVE_READONLY_SCOPE);
    authUrl.searchParams.set('access_type','offline');
    authUrl.searchParams.set('prompt','consent select_account');
    authUrl.searchParams.set('login_hint',settings.ownerEmail);
    authUrl.searchParams.set('code_challenge',challenge);
    authUrl.searchParams.set('code_challenge_method','S256');
    authUrl.searchParams.set('state',expectedState);

    if(signal?.aborted)fail('drive_oauth_cancelled');
    await openBrowser(authUrl.href);
    const code=await callbackPromise;

    const tokenParams=new URLSearchParams({
      grant_type:'authorization_code',
      code,
      client_id:clientId,
      redirect_uri:redirectUri,
      code_verifier:verifier,
    });
    if(clientSecret)tokenParams.set('client_secret',clientSecret);
    let tokenRes;
    try{
      tokenRes=await http(GOOGLE_TOKEN_URL,{
        method:'POST',
        redirect:'error',
        credentials:'omit',
        headers:{'Content-Type':'application/x-www-form-urlencoded'},
        body:tokenParams.toString(),
        signal:AbortSignal.timeout(20000),
      });
    }catch{fail('drive_read_unavailable');}
    if(!tokenRes||tokenRes.redirected||!tokenRes.ok){
      await tokenRes?.body?.cancel?.().catch(()=>{});
      fail(tokenRes?.status===400||tokenRes?.status===401||tokenRes?.status===403?'drive_owner_unverified':'drive_read_unavailable');
    }
    const tokenPayload=await readBoundedJson(tokenRes,32768);
    if(String(tokenPayload?.token_type??'').toLowerCase()!=='bearer'||
       !cleanLine(tokenPayload?.access_token,4096)||
       !cleanLine(tokenPayload?.refresh_token,4096)||
       !scopeIncludesReadonly(tokenPayload?.scope))
      fail('drive_owner_unverified');

    // Verify exact Google account matches settings.ownerEmail BEFORE persisting!
    let aboutRes;
    try{
      aboutRes=await http(GOOGLE_DRIVE_API+'/about?fields='+encodeURIComponent('user(emailAddress,me)'),{
        method:'GET',
        redirect:'error',
        credentials:'omit',
        headers:{Authorization:'Bearer '+tokenPayload.access_token,Accept:'application/json'},
        signal:AbortSignal.timeout(20000),
      });
    }catch{fail('drive_read_unavailable');}
    if(!aboutRes||aboutRes.redirected||!aboutRes.ok){
      await aboutRes?.body?.cancel?.().catch(()=>{});
      fail('drive_owner_unverified');
    }
    const about=await readBoundedJson(aboutRes,32768);
    if(about?.user?.me!==true||!sameOwner(about?.user?.emailAddress,settings.ownerEmail))
      fail('drive_owner_unverified');

    saveDriveOAuthRecord(settings,{
      version:1,
      ownerEmail:settings.ownerEmail,
      clientId,
      ...(clientSecret?{clientSecret}:{}),
      refreshToken:tokenPayload.refresh_token,
      scope:DRIVE_READONLY_SCOPE,
      enrolledAt:Date.now(),
    },{dpapi,platform});

    return {status:'drive_oauth_enrolled',scope:DRIVE_READONLY_SCOPE,ownerMatched:true};
  }finally{
    clearTimeout(timer);
    if(server)try{server.close();}catch{}
  }
}
