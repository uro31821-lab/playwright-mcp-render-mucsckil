import {createHash} from 'node:crypto';
import {inspectInfographicPng} from './infographic-png.mjs';

// Offline contract only. No provider call, credentials, queue, storage, URL
// access, sharing change or permission to execute. The future authenticated
// queue MUST supply its own owner/chat binding and durable atomic ledger.
const hex=/^[a-f0-9]{64}$/u;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const digestValid=v=>typeof v==='string'&&hex.test(v);
const idValid=v=>typeof v==='string'&&uuid.test(v);
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const validObject=(v,keys)=>!!v&&Object.getPrototypeOf(v)===Object.prototype&&
  Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const exactText=(v,max)=>typeof v==='string'&&v.length>0&&v.length<=max&&v.trim()===v&&
  !/[\u0000-\u001f\u007f]/u.test(v);
const validTime=v=>Number.isSafeInteger(v)&&v>=0;
const intentKeys=['operationId','chatBindingSha256','notebookId','sourceSha256','preferences','expiresAt'];
const prefKeys=['language','orientation','detail','prompt'];
const recordKeys=['intent','requestDigest','state'];
const receiptKeys=['operationId','requestDigest','notebookId','sourceSha256','artifactSha256','byteLength'];
const states=new Set(['prepared','generation_started','generation_uncertain','artifact_received','cancelled']);
// Preference vocabulary is provisional and deliberately narrower than the
// public provider UI. It does not prove the signed-in provider supports it.
export function bindInfographicIntent(input){
  if(!validObject(input,intentKeys)||!idValid(input.operationId)||!digestValid(input.chatBindingSha256)||
     !idValid(input.notebookId)||!digestValid(input.sourceSha256)||!validTime(input.expiresAt)||
     !validObject(input.preferences,prefKeys))return null;
  const p=input.preferences;
  if(typeof p.language!=='string'||!(/^[a-z]{2,3}(?:-[A-Z]{2})?$/u.test(p.language))||
     !['landscape','portrait','square'].includes(p.orientation)||
     !['concise','standard','detailed'].includes(p.detail)||
     !(p.prompt===''||exactText(p.prompt,2000)))return null;
  const intent=Object.freeze({operationId:input.operationId,chatBindingSha256:input.chatBindingSha256,
    notebookId:input.notebookId,sourceSha256:input.sourceSha256,
    preferences:Object.freeze({language:p.language,orientation:p.orientation,detail:p.detail,prompt:p.prompt}),
    expiresAt:input.expiresAt});
  return Object.freeze({intent,requestDigest:hash(['JH-notebooklm-infographic-intent-v1',intent])});
}
function checkedRecord(record){
  if(!validObject(record,recordKeys)||!states.has(record.state))return null;
  const bound=bindInfographicIntent(record.intent);
  return bound&&bound.requestDigest===record.requestDigest?bound:null;
}
const status=(value,extra={})=>({status:value,...extra,startsGeneration:false,deliveryAuthorized:false,
  providerVerified:false,sourceVerified:false});

// A classification of a previously persisted request, not a locking
// mechanism. Missing history is NOT an invitation to create new work;
// absence, expiry and uncertain generation all require a trusted caller.
export function classifyInfographicRecovery(record,currentBinding,requestedOperation,now){
  const bound=checkedRecord(record);
  if(!bound||!validTime(now)||bound.intent.chatBindingSha256!==currentBinding||
     bound.intent.operationId!==requestedOperation)return status('operation_unavailable');
  if(now>=bound.intent.expiresAt)return status('operation_expired');
  if(record.state==='generation_started'||record.state==='generation_uncertain')
    return status('original_generation_status_required');
  if(record.state==='artifact_received')return status('original_artifact_required');
  if(record.state==='cancelled')return status('operation_cancelled');
  return status('prepared_only');
}

// Verify bytes against the exact stored operation, source and artifact
// receipt. An authenticated provider observation and separate owner-authorized
// delivery are still mandatory; caller-supplied booleans do not establish them.
export function inspectBoundInfographic(record,currentBinding,receipt,bytes,now){
  const bound=checkedRecord(record);
  if(!bound||!validTime(now)||bound.intent.chatBindingSha256!==currentBinding)
    return status('operation_unavailable');
  if(now>=bound.intent.expiresAt)return status('operation_expired');
  if(record.state!=='artifact_received')return status('original_artifact_required');
  const i=bound.intent;
  if(!validObject(receipt,receiptKeys)||receipt.operationId!==i.operationId||
     receipt.requestDigest!==bound.requestDigest||receipt.notebookId!==i.notebookId||
     receipt.sourceSha256!==i.sourceSha256||!digestValid(receipt.artifactSha256)||
     !Number.isSafeInteger(receipt.byteLength)||receipt.byteLength<1)
    return status('receipt_unverified');
  const png=inspectInfographicPng(bytes);
  if(png.status!=='png_structure_verified')return status('png_unverified');
  if(png.sha256!==receipt.artifactSha256||png.byteLength!==receipt.byteLength)
    return status('receipt_unverified');
  return status('bound_png_structure_verified',{mimeType:png.mimeType,width:png.width,height:png.height,
    byteLength:png.byteLength,sha256:png.sha256,receiptBindingVerified:true});
}
