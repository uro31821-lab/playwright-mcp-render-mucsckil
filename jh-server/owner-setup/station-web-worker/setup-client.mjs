import {randomBytes} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';
import {workerInfo,taskDigest,validResult} from '../station-web/contract.mjs';

export const INSTALLATION_TASK=Object.freeze({kind:'read',urls:Object.freeze(['https://www.google.com/'])});
const hex=/^[a-f0-9]{64}$/;
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const requestId=/^[A-Za-z0-9_-]{16,96}$/;
const terminalChecks=new Set(['needs_user','failed','outcome_unknown','expired','result_expired']);
export const setupReasons=Object.freeze([
  'setup_unauthorized','setup_unavailable','invalid_setup_request','registration_conflict','setup_conflict',
  'setup_capacity_reached','setup_response_unavailable','setup_transport_unavailable','setup_browser_unavailable',
  'setup_state_unavailable','setup_cancelled','setup_expired','setup_verification_failed','setup_verification_unconfirmed',
  'setup_verification_busy','setup_verification_timeout','invalid_verification_request','verification_unavailable',
]);
const known=new Set(setupReasons);
const fail=reason=>{throw Error(reason);};
const sameWorker=(a,b)=>!!workerInfo(a)&&a.workerId===b.workerId&&a.hostname===b.hostname&&a.adapter===b.adapter;
const progress=(report,code,message)=>report({type:'progress',code,message});
const checkCancelled=signal=>{if(signal?.aborted)fail('setup_cancelled');};
const signalFor=signal=>signal?AbortSignal.any([signal,AbortSignal.timeout(10000)]):AbortSignal.timeout(10000);

async function jsonBody(response) {
  const reader=response.body?.getReader();if(!reader)fail('setup_response_unavailable');
  const chunks=[];let length=0,all;
  try {
    for(;;){const {done,value}=await reader.read();if(done)break;length+=value.byteLength;
      if(length>256*1024){await reader.cancel();fail('setup_response_unavailable');}chunks.push(Buffer.from(value));}
    all=Buffer.concat(chunks);return JSON.parse(all.toString('utf8'));
  }catch{fail('setup_response_unavailable');}
  finally{reader.releaseLock();all?.fill(0);for(const chunk of chunks)chunk.fill(0);}
}
export function setupTransport(settings,token,path,http=fetch) {
  if(!['/station/web/setup','/station/web/verify'].includes(path))fail('invalid_setup_request');
  return async(payload,{signal}={})=>{
    let response;
    try{response=await http(settings.stationOrigin+path,{method:'POST',redirect:'error',credentials:'omit',
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(payload),signal:signalFor(signal)});}
    catch{checkCancelled(signal);fail('setup_transport_unavailable');}
    if(response.redirected||response.headers.get('content-type')?.split(';')[0]!=='application/json'){
      await response.body?.cancel();fail(response.status>=500?'setup_transport_unavailable':'setup_response_unavailable');
    }
    const value=await jsonBody(response);
    if(!response.ok){
      if(known.has(value?.status))fail(value.status);
      fail(response.status===401?'setup_unauthorized':response.status>=500?'setup_transport_unavailable':'setup_unavailable');
    }
    return value;
  };
}
async function retryRead(post,payload,{signal,delay,report}) {
  for(let attempt=0;;attempt++) {
    checkCancelled(signal);
    try{return await post(payload,{signal});}
    catch(error){
      if(error.message!=='setup_transport_unavailable'||attempt>=2)throw error;
      progress(report,'connection_retry','서버 연결을 다시 확인하고 있습니다. 이미 접수한 요청은 그대로 이어갑니다.');
      try{await delay(1500*(attempt+1),undefined,{signal});}catch{checkCancelled(signal);throw error;}
    }
  }
}
export function validatedVerificationUrl(settings,value) {
  if(!hex.test(value?.requestId)||typeof value.verificationUrl!=='string')fail('setup_response_unavailable');
  let url;
  try{url=new URL(value.verificationUrl);}catch{fail('setup_response_unavailable');}
  if(url.protocol!=='https:'||url.origin!==settings.stationOrigin||url.username||url.password||url.hash||url.port||
     url.pathname!=='/station/web/setup/approve'||[...url.searchParams.keys()].length!==1||
     url.searchParams.get('id')!==value.requestId)fail('setup_response_unavailable');
  return url.href;
}
export function openOwnerBrowser(url,{platform=process.platform,environment=process.env,spawn=spawnSync}={}) {
  if(platform!=='win32'||!environment.SystemRoot)fail('setup_browser_unavailable');
  const powershell=join(environment.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const script='$ErrorActionPreference="Stop"; $target=[Console]::In.ReadToEnd(); Start-Process -FilePath $target';
  const result=spawn(powershell,['-NoProfile','-NonInteractive','-Command',script],{input:url,encoding:'utf8',windowsHide:true,timeout:10000});
  if(result.status!==0)fail('setup_browser_unavailable');
}

export async function runEnrollment({settings,post,journal,openBrowser=openOwnerBrowser,report=()=>{},signal,clock=Date.now,delay=pause}) {
  const state=journal.read();let pending=state.enrollment;
  if(pending!=null&&(!hex.test(pending.requestId)||!Number.isSafeInteger(pending.expiresAt)||
      !Number.isInteger(pending.pollIntervalMs)||pending.pollIntervalMs<1000||pending.pollIntervalMs>10000))fail('setup_state_unavailable');
  const call=payload=>retryRead(post,payload,{signal,delay,report});
  let response=await call(pending?{operation:'poll',requestId:pending.requestId}:{operation:'start',worker:settings.worker});
  if(response?.status==='expired'&&pending&&response.requestId===pending.requestId) {
    // A new explicit installer invocation may replace a provably expired setup
    // request, while retaining the same protected device credential.
    delete state.enrollment;journal.save(state);pending=null;
    response=await call({operation:'start',worker:settings.worker});
  }
  let opened=false;
  try {
    for(;;) {
      checkCancelled(signal);
      if(response?.status==='registered') {
        if(!sameWorker(response.worker,settings.worker))fail('setup_response_unavailable');
        delete state.enrollment;journal.save(state);
        progress(report,'owner_registered','소유자 확인과 병원 PC 등록이 완료됐습니다. 연결 검사를 이어갑니다.');
        return {status:'registered',worker:settings.worker};
      }
      if(['cancelled','expired'].includes(response?.status)) {
        if(!pending||response.requestId!==pending.requestId)fail('setup_response_unavailable');
        delete state.enrollment;journal.save(state);fail(response.status==='cancelled'?'setup_cancelled':'setup_expired');
      }
      if(response?.status!=='pending'||!sameWorker(response.worker,settings.worker)||
         !Number.isSafeInteger(response.expiresAt)||response.expiresAt<clock()-30000||response.expiresAt>clock()+630000||
         !Number.isInteger(response.pollIntervalMs)||response.pollIntervalMs<1000||response.pollIntervalMs>10000)fail('setup_response_unavailable');
      const url=validatedVerificationUrl(settings,response);
      if(pending&&(pending.requestId!==response.requestId||pending.expiresAt!==response.expiresAt))fail('setup_response_unavailable');
      pending={requestId:response.requestId,expiresAt:response.expiresAt,pollIntervalMs:response.pollIntervalMs};
      state.enrollment=pending;journal.save(state);
      if(!opened) {
        progress(report,'owner_confirmation','브라우저에서 등록된 Google 계정으로 로그인하고 이 PC 연결을 승인해 주세요. 설치 창은 그대로 두세요.');
        await openBrowser(url);opened=true;
      }
      if(clock()>=pending.expiresAt+30000)fail('setup_expired');
      try{await delay(Math.max(1,Math.min(pending.pollIntervalMs,pending.expiresAt+30000-clock())),undefined,{signal});}
      catch{checkCancelled(signal);fail('setup_transport_unavailable');}
      // Read once more at the local expiry boundary: approval can have committed
      // just before it, and the PC clock may lead the server by up to 30 seconds.
      response=await call({operation:'poll',requestId:pending.requestId});
    }
  }catch(error) {
    if(signal?.aborted&&pending) {
      // Cancellation is scoped to this pending setup request. Registration that
      // already finished is never revoked by a late cancel acknowledgement.
      try {
        const cancelled=await post({operation:'cancel',requestId:pending.requestId});
        if((cancelled?.status==='cancelled'&&cancelled.requestId===pending.requestId)||
          (cancelled?.status==='registered'&&sameWorker(cancelled.worker,settings.worker))){delete state.enrollment;journal.save(state);}
      }catch{}
      fail('setup_cancelled');
    }
    throw error;
  }
}

export async function runInstallationCheck({settings,post,journal,pollWorker,report=()=>{},signal,clock=Date.now,delay=pause}) {
  const state=journal.read(),digest=taskDigest(INSTALLATION_TASK);
  let record=state.verification;
  if(record!=null&&(!requestId.test(record.requestId)||(record.jobId!=null&&!uuid.test(record.jobId))||
      (record.taskDigest!=null&&record.taskDigest!==digest)))fail('setup_state_unavailable');
  if(!record){record={requestId:randomBytes(24).toString('base64url')};state.verification=record;journal.save(state);}
  const deadline=clock()+120000;
  const timer=AbortSignal.timeout(120000),combined=signal?AbortSignal.any([signal,timer]):timer;
  const call=payload=>retryRead(post,payload,{signal:combined,delay,report});
  progress(report,'verification_start','병원 PC에서 실제 웹 페이지를 읽고 서버로 결과가 돌아오는지 확인합니다.');
  const begun=await call({operation:'begin',worker:settings.worker,requestId:record.requestId});
  const retainedExpired=begun?.status==='result_expired'&&record.jobId===begun.jobId&&record.taskDigest===digest&&!!record.result;
  if(!uuid.test(begun?.jobId)||begun.taskDigest!==digest||
      !(sameWorker(begun.worker,settings.worker)||(retainedExpired&&begun.worker==null))||
      (record.jobId&&record.jobId!==begun.jobId))fail('setup_verification_unconfirmed');
  record.jobId=begun.jobId;record.taskDigest=digest;state.verification=record;journal.save(state);
  let otherJobs=0;
  const onClaim=job=>{
    if(job.jobId!==record.jobId){otherJobs++;return;}
    if(job.taskDigest!==digest)fail('setup_verification_unconfirmed');
    record.claimedAt=job.claimedAt;record.expiresAt=job.expiresAt;journal.save(state);
  };
  for(;;) {
    checkCancelled(signal);
    if(timer.aborted||clock()>=deadline)fail('setup_verification_timeout');
    const status=await call({operation:'status',worker:settings.worker,jobId:record.jobId});
    if(status?.jobId!==record.jobId||status.taskDigest!==digest||
       (status.worker!=null&&!sameWorker(status.worker,settings.worker)))fail('setup_verification_unconfirmed');
    if(status.status==='completed') {
      const result=validResult(status.result,{task:INSTALLATION_TASK,taskDigest:digest,claimedAt:record.claimedAt,
        expiresAt:record.expiresAt,now:clock()},settings.worker);
      if(!result)fail('setup_verification_unconfirmed');
      record.completedAt=clock();record.result=result;journal.save(state);
      progress(report,'verification_complete','병원 PC의 실제 웹 읽기와 서버 결과 회수를 확인했습니다. 자동 시작을 등록합니다.');
      return {status:'verified',jobId:record.jobId,taskDigest:digest,worker:settings.worker,verifiedAt:record.completedAt,
        source:'hospital_pc_web_read',chatgptConversationVerified:false};
    }
    if(status.status==='result_expired'&&record.result) {
      const result=validResult(record.result,{task:INSTALLATION_TASK,taskDigest:digest,claimedAt:record.claimedAt,expiresAt:record.expiresAt},settings.worker);
      if(!result)fail('setup_verification_unconfirmed');
      return {status:'verified',jobId:record.jobId,taskDigest:digest,worker:settings.worker,verifiedAt:record.completedAt,
        source:'retained_local_web_receipt',chatgptConversationVerified:false};
    }
    if(terminalChecks.has(status.status))fail('setup_verification_failed');
    if(!['queued','claimed'].includes(status.status))fail('setup_verification_unconfirmed');
    if(otherJobs>=3)fail('setup_verification_busy');
    try{await pollWorker({onClaim,signal:combined});}
    catch(error){if(error.message!=='worker_response_unavailable')throw error;}
    try{await delay(1000,undefined,{signal:combined});}
    catch{checkCancelled(signal);fail('setup_verification_timeout');}
  }
}

export async function runSetup({settings,token,journal,enrollmentPost,verifyPost,workerPost,pollWorker,
  openBrowser,report=()=>{},signal,clock=Date.now,delay=pause,http=fetch}) {
  await runEnrollment({settings,journal,post:enrollmentPost??setupTransport(settings,token,'/station/web/setup',http),
    openBrowser,report,signal,clock,delay});
  const heartbeat=await workerPost({operation:'heartbeat',worker:settings.worker});
  if(heartbeat?.status!=='ready'||!sameWorker(heartbeat.worker,settings.worker))fail('setup_verification_unconfirmed');
  const verification=await runInstallationCheck({settings,journal,post:verifyPost??setupTransport(settings,token,'/station/web/verify',http),
    pollWorker,report,signal,clock,delay});
  return {status:'setup_complete',worker:settings.worker,verification};
}
