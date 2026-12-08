import {randomBytes} from 'node:crypto';
import {closeSync,fsyncSync,lstatSync,openSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';
import {privateDirectory} from './local.mjs';
import {workerInfo} from '../station-web/contract.mjs';
import {normalizeReceiverHealth,receiverHealthReasons} from '../station-web/health.mjs';

export const HEARTBEAT_INTERVAL_MS=15000;
export const MAX_RETRY_DELAY_MS=30000;
const knownReasons=new Set(receiverHealthReasons);
const permanentReasons=new Set([
  'server_unauthorized','worker_not_registered','invalid_worker_identity','receipt_conflict',
  'receipt_evidence_unverified','completion_unconfirmed','outbox_unavailable','invalid_job',
  'unsafe_worker_state','credential_unavailable','credential_origin_mismatch',
  'credential_protection_unavailable','invalid_settings','invalid_station_origin',
  'worker_already_running','worker_recovery_required','playwright_unavailable',
  'browser_unavailable','browser_policy_unavailable','node_version_unsupported','receiver_health_unavailable'
]);
export const healthReason=error=>knownReasons.has(error?.message)?error.message:'verification_incomplete';
export const permanentReceiverError=error=>permanentReasons.has(error?.message);
export const retryDelay=failures=>Math.min(MAX_RETRY_DELAY_MS,5000*2**Math.min(Math.max(failures-1,0),3));
const safeCount=value=>Math.min(100,Math.max(0,Number.isSafeInteger(value)?value:0));
const timestamp=value=>Number.isSafeInteger(value)&&value>=0;
const fail=()=>{throw Error('receiver_health_unavailable');};
const sameWorker=(a,b)=>!!workerInfo(a)&&a.workerId===b.workerId&&a.hostname===b.hostname&&a.adapter===b.adapter;

// This file is deliberately a small enum-only diagnosis, not a log. No job ID,
// URL, token, query, page text, filesystem path or exception text is persisted.
// The encrypted outbox remains the sole authority for execution recovery.
export function openReceiverHealth(dir,{clock=Date.now}={}) {
  const file=join(dir,'receiver-health.local');
  try{privateDirectory(dir);}catch{fail();}
  function checkedExisting() {
    const stat=lstatSync(file,{throwIfNoEntry:false});
    if(stat&&(!stat.isFile()||stat.nlink!==1||stat.size>4096||
      (process.platform!=='win32'&&(stat.mode&0o077))))fail();
    return stat;
  }
  let previous;
  try {
    if(checkedExisting())try{previous=JSON.parse(readFileSync(file,'utf8'));}catch{/* Untrusted diagnosis is not execution state. */}
  }catch{fail();}
  let activity={phase:'starting',reason:null,consecutiveFailures:0},connectionFailure=null,terminal=null;
  let lastHeartbeatAt=timestamp(previous?.lastHeartbeatAt)?previous.lastHeartbeatAt:null;
  let lastError=previous?.lastError&&knownReasons.has(previous.lastError.reason)&&timestamp(previous.lastError.observedAt)
    ?{reason:previous.lastError.reason,observedAt:previous.lastError.observedAt}:null;
  const now=()=>{const value=clock();if(!timestamp(value))fail();return value;};
  const snapshot=()=>{
    const state=terminal??connectionFailure??activity;
    const value=normalizeReceiverHealth({version:1,...state,observedAt:now()});
    if(!value)fail();return value;
  };
  function persist() {
    let fd,temporary;
    try {
      const value={...snapshot(),lastHeartbeatAt,lastError};
      checkedExisting();temporary=file+'.'+randomBytes(12).toString('hex')+'.tmp';
      fd=openSync(temporary,'wx',0o600);writeFileSync(fd,JSON.stringify(value));fsyncSync(fd);closeSync(fd);fd=undefined;
      renameSync(temporary,file);temporary=undefined;
    }catch{fail();}
    finally{if(fd!==undefined)closeSync(fd);if(temporary)try{unlinkSync(temporary);}catch{}}
  }
  const recordError=reason=>{if(reason)lastError={reason,observedAt:now()};};
  function update(phase,reason=null,failures=0) {
    if(terminal)return snapshot();
    const safe=reason==null?null:healthReason({message:reason});
    activity={phase,reason:safe,consecutiveFailures:safeCount(failures)};
    recordError(safe);persist();return snapshot();
  }
  function heartbeatFailed(error,failures) {
    if(terminal)return snapshot();
    const reason=healthReason(error);
    connectionFailure={phase:'backoff',reason,consecutiveFailures:safeCount(failures)};
    recordError(reason);persist();return snapshot();
  }
  function heartbeatSucceeded() {
    connectionFailure=null;lastHeartbeatAt=now();persist();return snapshot();
  }
  function failed(error,failures=1) {
    // An abort that follows a permanent failure must not turn it into a clean
    // "stopping" record, nor can a racing successful heartbeat clear it.
    if(terminal?.phase!=='paused') {
      const reason=healthReason(error);
      terminal={phase:'paused',reason,consecutiveFailures:safeCount(failures)};
      recordError(reason);persist();
    }
    return snapshot();
  }
  function stopped() {
    if(terminal?.phase!=='paused') {
      terminal={phase:'stopping',reason:null,consecutiveFailures:0};persist();
    }
    return snapshot();
  }
  persist();
  return {snapshot,update,heartbeatFailed,heartbeatSucceeded,failed,stopped};
}

export function validateHeartbeat(response,worker) {
  if(response?.status==='worker_not_registered')throw Error('worker_not_registered');
  if(response?.status==='invalid_worker')throw Error('invalid_worker_identity');
  if(response?.status!=='ready')throw Error('server_not_ready');
  if(!sameWorker(response.worker,worker))throw Error('invalid_worker_identity');
  return response;
}

// One request at a time, independent of the task loop. A slow task therefore
// cannot consume the server's 60-second presence window. Both request timeout
// and retry spacing are bounded; there is no unbounded retry burst.
export async function receiverHeartbeat({settings,post,health,signal,delay=pause,
  onReady=()=>{},report=()=>{},maxBeats=Infinity}) {
  let failures=0,lastReport;
  for(let count=0;count<maxBeats&&!signal?.aborted;count++) {
    try {
      validateHeartbeat(await post({operation:'heartbeat',worker:settings.worker,health:health.snapshot()},{signal}),settings.worker);
      failures=0;health.heartbeatSucceeded();onReady();
    }catch(error) {
      if(signal?.aborted)break;
      failures=Math.min(failures+1,100);
      if(permanentReceiverError(error)){health.failed(error,failures);throw error;}
      health.heartbeatFailed(error,failures);
    }
    const state=health.snapshot(),signature=state.phase+'\0'+state.reason;
    if(signature!==lastReport){report({type:'receiver_health',...state});lastReport=signature;}
    if(count+1>=maxBeats||signal?.aborted)break;
    try{await delay(failures?retryDelay(failures):HEARTBEAT_INTERVAL_MS,undefined,{signal});}
    catch(error){if(!signal?.aborted)throw error;}
  }
  return {status:'stopped'};
}
