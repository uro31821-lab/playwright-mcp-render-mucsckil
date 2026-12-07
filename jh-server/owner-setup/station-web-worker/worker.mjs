import {createRequire} from 'node:module';
import {join,resolve} from 'node:path';
import {lstatSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {setTimeout as pause} from 'node:timers/promises';
import {credential,digest,localSettings,reserve,acquireLock,openOutbox,openSetupJournal} from './local.mjs';
import {normalizeTask,taskDigest,workerInfo,safeReasons,validResult} from '../station-web/contract.mjs';
import {executePublicWeb} from './browser.mjs';
import {runSetup,setupReasons} from './setup-client.mjs';

const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const hex64=/^[a-f0-9]{64}$/;
const localReasons=new Set([...safeReasons,...setupReasons,'credential_unavailable','credential_origin_mismatch','credential_protection_unavailable',
  'unsafe_worker_state','invalid_settings','invalid_station_origin','invalid_worker_identity','worker_already_running',
  'worker_recovery_required','server_unauthorized','worker_not_registered','outbox_unavailable','playwright_unavailable',
  'node_version_unsupported','server_not_ready','receipt_conflict','receipt_evidence_unverified','completion_unconfirmed']);
export const safeReason=error=>localReasons.has(error?.message)?error.message:'verification_incomplete';

async function boundedJson(response,limit=384*1024) {
  const reader=response.body?.getReader();if(!reader)throw Error('worker_response_unavailable');
  const chunks=[];let size=0,body;
  try {
    for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;
      if(size>limit){await reader.cancel();throw Error('worker_response_unavailable');}chunks.push(Buffer.from(value));}
    body=Buffer.concat(chunks);return JSON.parse(body.toString('utf8'));
  }catch{throw Error('worker_response_unavailable');}
  finally{reader.releaseLock();body?.fill(0);for(const chunk of chunks)chunk.fill(0);}
}

export function transport(settings,token,http=fetch) {
  const endpoint=settings.stationOrigin+'/station/web/worker';
  return async payload=>{
    let response;
    try{response=await http(endpoint,{method:'POST',redirect:'error',credentials:'omit',
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},
      body:JSON.stringify(payload),signal:AbortSignal.timeout(20000)});}
    catch{throw Error('worker_response_unavailable');}
    if(!response.ok||response.redirected||response.headers.get('content-type')?.split(';')[0]!=='application/json') {
      await response.body?.cancel();throw Error(response.status===401||response.status===403?'server_unauthorized':'worker_response_unavailable');
    }
    return boundedJson(response);
  };
}

const sameWorker=(a,b)=>!!workerInfo(a)&&a.workerId===b.workerId&&a.hostname===b.hostname&&a.adapter===b.adapter;
export function validatedClaim(job,settings,now=Date.now()) {
  const task=normalizeTask(job?.task);
  const keys=['status','jobId','lease','task','taskDigest','worker','claimedAt','expiresAt'];
  if(!job||Object.keys(job).some(k=>!keys.includes(k))||job?.status!=='claimed'||!uuid.test(job.jobId)||!hex64.test(job.lease)||!hex64.test(job.taskDigest)||
     !task||taskDigest(task)!==job.taskDigest||!sameWorker(job.worker,settings.worker)||
     !Number.isSafeInteger(job.claimedAt)||job.claimedAt>now+30000||job.claimedAt<now-120000||
     !Number.isSafeInteger(job.expiresAt)||job.expiresAt<=now||job.expiresAt>job.claimedAt+120000)throw Error('invalid_job');
  return {...job,task};
}
const claimMetadata=job=>({jobId:job.jobId,lease:job.lease,taskDigest:job.taskDigest,worker:job.worker,expiresAt:job.expiresAt});
function completion(job,outcome,extra={}) {return {operation:'complete',jobId:job.jobId,lease:job.lease,taskDigest:job.taskDigest,outcome,...extra};}

async function deliver(record,post,outbox) {
  const receipt=record.receipt;
  if(!receipt||receipt.operation!=='complete'||receipt.jobId!==record.jobId||!hex64.test(receipt.lease)||!hex64.test(receipt.taskDigest))throw Error('outbox_unavailable');
  const ack=await post(receipt);
  if(ack?.status==='receipt_conflict')throw Error('receipt_conflict');
  if(ack?.status==='evidence_unverified')throw Error('receipt_evidence_unverified');
  if(ack?.jobId!==receipt.jobId||ack?.taskDigest!==receipt.taskDigest)throw Error('completion_unconfirmed');
  // A lease that expired while offline must never turn into a fresh execution.
  if(ack?.status===receipt.outcome||['job_expired','outcome_unknown','result_expired'].includes(ack?.status)) {
    outbox.settle(record.jobId);
    return {status:ack.status===receipt.outcome||ack.status==='result_expired'?ack.status:'outcome_unknown',jobId:record.jobId,
      ...(receipt.reason?{reason:receipt.reason}:{})};
  }
  throw Error('worker_response_unavailable');
}

export async function recoverOutbox({post,outbox}) {
  const results=[];
  for(let record of outbox.list()) {
    if(record.phase==='reserved') {
      const claim=record.claim;
      if(!claim||!uuid.test(claim.jobId)||!hex64.test(claim.lease)||!hex64.test(claim.taskDigest))throw Error('outbox_unavailable');
      record={version:1,jobId:record.jobId,phase:'receipt',receipt:completion(claim,'outcome_unknown',{reason:'execution_interrupted'})};
      outbox.save(record);
    }
    results.push(await deliver(record,post,outbox));
  }
  return results;
}

export async function runOne({settings,post,outbox,run,clock=Date.now,claim=reserve,signal,onClaim=()=>{}}) {
  const recovered=await recoverOutbox({post,outbox});
  if(recovered.length)return {status:'receipts_recovered',count:recovered.length,results:recovered};
  if(signal?.aborted)return {status:'stopped'};
  const raw=await post({operation:'claim',worker:settings.worker});
  if(raw?.status==='idle')return {status:'idle'};
  const job=validatedClaim(raw,settings,clock());
  await onClaim(job);
  let receipt;
  if(!claim(settings.dir,job.jobId)) {
    receipt=completion(job,'outcome_unknown',{reason:'duplicate_job'});
  } else {
    outbox.save({version:1,jobId:job.jobId,phase:'reserved',claim:claimMetadata(job)});
    const startedAt=clock(),timeout=Math.max(1,Math.min(90000,job.expiresAt-startedAt-5000));
    const deadline=AbortSignal.timeout(timeout),combined=signal?AbortSignal.any([signal,deadline]):deadline;
    try {
      const output=await run(job.task,{signal:combined});
      const result={pages:output?.pages,execution:{...settings.worker,startedAt,finishedAt:clock()}};
      if(combined.aborted)throw Error(deadline.aborted?'web_timeout':'web_cancelled');
      if(!validResult(result,job,settings.worker))throw Error('web_result_unverified');
      receipt=completion(job,'completed',{result});
    }catch(error) {
      const reason=safeReason(error);
      const outcome=['web_authentication_required','web_challenge_required'].includes(reason)?'needs_user':
        ['web_cancelled','execution_interrupted'].includes(reason)?'outcome_unknown':'failed';
      receipt=completion(job,outcome,{reason});
    }
  }
  const record={version:1,jobId:job.jobId,phase:'receipt',receipt};
  outbox.save(record); // Durable before transmission; retries send these same bytes.
  return deliver(record,post,outbox);
}

export async function watch({poll,signal,delay=pause,report=()=>{},maxPolls=Infinity}) {
  let failures=0,lastStatus;
  for(let count=0;count<maxPolls&&!signal?.aborted;count++) {
    let result;
    try{result=await poll();failures=0;}
    catch(error){
      if(['server_unauthorized','receipt_conflict','receipt_evidence_unverified','completion_unconfirmed',
          'outbox_unavailable','invalid_job'].includes(error?.message))throw error;
      result={status:'worker_unavailable',reason:safeReason(error)};
      failures=Math.min(failures+1,4);
    }
    if(result.status!==lastStatus||!['idle','worker_unavailable'].includes(result.status))report(result);
    lastStatus=result.status;
    if(count+1>=maxPolls||signal?.aborted)break;
    try{await delay(Math.min(300000,20000*2**failures),undefined,{signal});}
    catch(error){if(!signal?.aborted)throw error;}
  }
  return {status:'stopped'};
}

export function loadPlaywright(settings) {
  const require=createRequire(settings.playwrightRoot?join(settings.playwrightRoot,'package.json'):import.meta.url);
  try {
    const module=require('playwright');
    if(!module.chromium?.launch)throw Error();
    return module.chromium;
  }catch{throw Error('playwright_unavailable');}
}
export function browserBinaryAvailable(settings,{platform=process.platform,environment=process.env}={}) {
  if(platform!=='win32')return false;
  const candidates=[];
  const roots=[environment.ProgramFiles,environment['ProgramFiles(x86)'],environment.LOCALAPPDATA].filter(Boolean);
  for(const base of roots)candidates.push(join(base,...(settings.browserChannel==='msedge'?['Microsoft','Edge','Application','msedge.exe']:['Google','Chrome','Application','chrome.exe'])));
  return candidates.some(path=>lstatSync(path,{throwIfNoEntry:false})?.isFile());
}
export async function main(command,file,{signal}={}) {
  const [major,minor]=process.versions.node.split('.').map(Number);
  if(major<22||(major===22&&minor<13))throw Error('node_version_unsupported');
  if(!['--enroll','--check','--probe','--once','--watch','--setup'].includes(command))throw Error('invalid_settings');
  const settings=localSettings(file);
  if(command==='--enroll')return {status:'credential_enrolled',sha256:digest(credential(settings,true)),worker:settings.worker};
  const chromium=loadPlaywright(settings);
  if(command==='--check')return {status:'local_configuration_verified',playwrightReady:true,
    browserChannel:settings.browserChannel,browserBinaryPresent:browserBinaryAvailable(settings),worker:settings.worker,browserExecution:'NOT_RUN',serverConnection:'NOT_RUN'};
  if(process.platform==='win32'&&!browserBinaryAvailable(settings))throw Error('browser_unavailable');
  const token=credential(settings,command==='--setup'),post=transport(settings,token);
  if(command==='--probe') {
    const response=await post({operation:'heartbeat',worker:settings.worker});
    if(response?.status!=='ready'||!sameWorker(response.worker,settings.worker))throw Error('server_not_ready');
    return {status:'server_authenticated',worker:settings.worker,browserExecution:'NOT_RUN'};
  }
  const release=acquireLock(settings.dir);let outbox,journal;
  try {
    outbox=openOutbox(settings,token);
    const poll=(options={})=>runOne({settings,post,outbox,signal,...options,run:(task,options)=>executePublicWeb(task,{chromium,settings,...options})});
    if(command==='--setup') {
      journal=openSetupJournal(settings,token);
      return await runSetup({settings,token,journal,workerPost:post,pollWorker:poll,signal,
        report:value=>console.log(JSON.stringify(value))});
    }
    return command==='--once'?await poll():await watch({poll,signal,report:value=>console.log(JSON.stringify(value))});
  } finally{journal?.close();outbox?.close();release();}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const controller=new AbortController();
  for(const event of ['SIGINT','SIGTERM'])process.once(event,()=>controller.abort());
  try {
    if(process.argv.length!==4)throw Error('invalid_settings');
    console.log(JSON.stringify(await main(process.argv[2],process.argv[3],{signal:controller.signal})));
  }catch(error){console.error(JSON.stringify({status:'worker_unavailable',reason:safeReason(error)}));process.exitCode=1;}
}
