import {join} from 'node:path';
import {openOutbox,privateDirectory,reserve} from './local.mjs';
import {createCheckoutBrowser,validateCheckoutProfile} from './checkout-browser.mjs';
import {ADAPTER,normalizeTask,taskDigest,workerInfo,validResult,normalizeReceipt,receiptOutcomeForState,safeReasons} from '../station-checkout/contract.mjs';
import {checkoutCapabilitiesFromProfiles} from '../station-checkout/capabilities.mjs';

const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
const hex=/^[a-f0-9]{64}$/u;
const reasons=new Set(safeReasons);
const sameWorker=(a,b)=>!!workerInfo(a)&&a.workerId===b.workerId&&a.hostname===b.hostname&&a.adapter===b.adapter;
const safeReason=error=>reasons.has(error?.message)?error.message:'verification_incomplete';
const claimMetadata=job=>({jobId:job.jobId,lease:job.lease,taskDigest:job.taskDigest,worker:job.worker,expiresAt:job.expiresAt});
const completion=(job,outcome,extra={})=>({operation:'complete',jobId:job.jobId,lease:job.lease,taskDigest:job.taskDigest,outcome,...extra});

export function validatedCheckoutClaim(raw,settings,now=Date.now()) {
  const task=normalizeTask(raw?.task);
  if(!raw||Array.isArray(raw)||Object.keys(raw).some(key=>!['status','jobId','lease','task','taskDigest','worker','claimedAt','expiresAt'].includes(key))||
    raw.status!=='claimed'||!uuid.test(raw.jobId)||!hex.test(raw.lease)||!hex.test(raw.taskDigest)||!task||taskDigest(task)!==raw.taskDigest||
    !sameWorker(raw.worker,settings.worker)||!Number.isSafeInteger(raw.claimedAt)||!Number.isSafeInteger(raw.expiresAt)||
    raw.claimedAt>now+30000||raw.claimedAt<now-120000||raw.expiresAt<=now||raw.expiresAt<=raw.claimedAt||raw.expiresAt>raw.claimedAt+120000)throw Error('invalid_job');
  return {...raw,task};
}

export function validateCheckoutHeartbeat(value,worker) {
  if(value?.status==='worker_not_registered')throw Error('worker_not_registered');
  if(value?.status!=='ready'||!sameWorker(value.worker,worker)||!Number.isSafeInteger(value.lastSeenAt))throw Error('server_not_ready');
  return value;
}

async function deliver(record,post,outbox,signal) {
  const receipt=record?.receipt;
  if(!normalizeReceipt(receipt)||receipt.operation!=='complete'||receipt.jobId!==record.jobId)throw Error('outbox_unavailable');
  const ack=await post(receipt,{signal});
  if(ack?.status==='receipt_conflict')throw Error('receipt_conflict');
  if(ack?.status==='evidence_unverified')throw Error('receipt_evidence_unverified');
  if(ack?.jobId!==receipt.jobId||ack?.taskDigest!==receipt.taskDigest)throw Error('completion_unconfirmed');
  if(ack.status===receipt.outcome||['job_expired','outcome_unknown','result_expired'].includes(ack.status)) {
    outbox.settle(record.jobId);
    // A successfully delivered job is a preparation result, never proof of a
    // reservation, purchase or payment. The bound result remains on the bridge.
    return {status:ack.status===receipt.outcome||ack.status==='result_expired'?ack.status:'outcome_unknown',jobId:record.jobId,
      ...(receipt.reason?{reason:receipt.reason}:{})};
  }
  throw Error('worker_response_unavailable');
}

export async function recoverCheckoutOutbox({post,outbox,signal}) {
  const results=[];
  for(let record of outbox.list()) {
    if(record.phase==='reserved') {
      const claim=record.claim;
      if(!claim||claim.jobId!==record.jobId||!uuid.test(claim.jobId)||!hex.test(claim.lease)||!hex.test(claim.taskDigest))throw Error('outbox_unavailable');
      record={version:1,jobId:record.jobId,phase:'receipt',receipt:completion(claim,'outcome_unknown',{reason:'execution_interrupted'})};
      outbox.save(record);
    }
    results.push(await deliver(record,post,outbox,signal));
  }
  return results;
}

export async function runCheckoutOne({settings,post,outbox,run,clock=Date.now,claim=reserve,signal,onPhase=()=>{}}) {
  onPhase('recovering');
  const recovered=await recoverCheckoutOutbox({post,outbox,signal});
  if(recovered.length)return {status:'receipts_recovered',count:recovered.length,results:recovered};
  if(signal?.aborted)return {status:'stopped'};
  onPhase('idle');
  const raw=await post({operation:'claim',worker:settings.worker},{signal});
  if(raw?.status==='idle')return {status:'idle'};
  if(raw?.status==='worker_not_registered')throw Error('worker_not_registered');
  const job=validatedCheckoutClaim(raw,settings,clock());
  let receipt;
  if(!claim(settings.dir,job.jobId))receipt=completion(job,'outcome_unknown',{reason:'checkout_action_already_used'});
  else {
    // Reserve before opening the browser. An interrupted action is reported
    // unknown; it cannot be retried as a new browser effect by receipt recovery.
    outbox.save({version:1,jobId:job.jobId,phase:'reserved',claim:claimMetadata(job)});
    onPhase('working');
    const startedAt=clock(),deadline=AbortSignal.timeout(Math.max(1,Math.min(90000,job.expiresAt-startedAt-5000)));
    const combined=signal?AbortSignal.any([signal,deadline]):deadline;
    try {
      if(combined.aborted)throw Error('checkout_cancelled');
      const output=await run(job.task,{signal:combined});
      if(combined.aborted)throw Error(deadline.aborted?'checkout_timeout':'checkout_cancelled');
      const result=validResult({...output,execution:{...settings.worker,startedAt,finishedAt:clock()}},job,settings.worker);
      if(!result)throw Error('checkout_result_unverified');
      const outcome=receiptOutcomeForState(result.state);
      receipt=completion(job,outcome,{result,...(result.reason?{reason:result.reason}:{})});
    }catch(error) {
      const reason=safeReason(error);
      // After dispatch, lack of a verified result cannot mean safe failure.
      // Preserve uncertainty and require a fresh observation, never replay.
      const outcome=['checkout_authentication_required','checkout_challenge_required','checkout_profile_review_required','checkout_profile_changed',
        'checkout_page_review_required','checkout_session_unavailable','checkout_user_control'].includes(reason)?'needs_user':'outcome_unknown';
      receipt=completion(job,outcome,{reason});
    }
  }
  if(!normalizeReceipt(receipt))throw Error('outbox_unavailable');
  const record={version:1,jobId:job.jobId,phase:'receipt',receipt};
  outbox.save(record);
  onPhase('recovering');
  return deliver(record,post,outbox,signal);
}

export function createCheckoutClient({settings,token,post,chromium,profiles=[],browserFactory=createCheckoutBrowser}) {
  if(!Array.isArray(profiles)||profiles.length>50)throw Error('checkout_profile_review_required');
  const verifiedProfiles=profiles.map(validateCheckoutProfile);
  if(verifiedProfiles.some(profile=>!profile))throw Error('checkout_profile_review_required');
  const capabilities=checkoutCapabilitiesFromProfiles(verifiedProfiles);
  if(!capabilities)throw Error('checkout_profile_review_required');
  const dir=join(settings.stateDirectory,'station-checkout');privateDirectory(dir);
  const checkoutSettings={...settings,dir,headless:false,worker:{...settings.worker,adapter:ADAPTER}};
  if(!workerInfo(checkoutSettings.worker))throw Error('invalid_worker_identity');
  const outbox=openOutbox(checkoutSettings,token,{namespace:'checkout'});
  let browser, closing, closed=false;
  return {
    worker:checkoutSettings.worker,
    async heartbeat(health,options={}) {
      return validateCheckoutHeartbeat(await post({operation:'heartbeat',worker:checkoutSettings.worker,health,
        capabilities:structuredClone(capabilities)},options),checkoutSettings.worker);
    },
    poll(options={}) {
      return runCheckoutOne({settings:checkoutSettings,post,outbox,...options,run:(task,runOptions)=>{
        browser??=browserFactory({chromium,userDataRoot:join(dir,'browser'),profiles:verifiedProfiles,settings:checkoutSettings});
        return browser.execute(task,runOptions);
      }});
    },
    human(command,options={}) {
      // Phone control can only address the existing checkout context. It must
      // never open a second profile or manufacture a session on its own.
      if(closed||typeof browser?.human!=='function')return Promise.resolve({status:'unavailable',reason:'phone_unavailable'});
      return browser.human(command,options);
    },
    close(){
      if(!closing){closed=true;closing=(async()=>{try{await browser?.close();}finally{outbox.close();}})();}
      return closing;
    },
  };
}

// One OS receiver services both protocols. Rotate the first queue to prevent
// starvation; an idle queue does not impose a full polling delay on the other.
export function fairStationPoll(publicPoll,checkoutPoll) {
  let checkoutFirst=true;
  return async options=>{
    const polls=checkoutFirst?[checkoutPoll,publicPoll]:[publicPoll,checkoutPoll];
    checkoutFirst=!checkoutFirst;
    const first=await polls[0](options);
    return first.status==='idle'?polls[1](options):first;
  };
}
