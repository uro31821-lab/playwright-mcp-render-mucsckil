import {randomBytes,createHash} from 'node:crypto';
import {stage64FeatureDefinition} from './stage64-feature-fallback.mjs';
import {layoutFromStage61Receipt,routeStage61,verifyStage61Receipt,STAGE61_ROUTE_SCHEMA} from './stage61-right-pane-router.mjs';

const FINAL=new Set(['VERIFIED_PASS','VERIFIED_UNSUPPORTED_NO_EFFECT','FAILED_NO_EFFECT','FAILED_AFTER_EFFECT','UNKNOWN','PENDING','PHONE_SCOPED_SITE_DISCARD']);
const STOP=new Set(['VERIFIED_PASS','FAILED_AFTER_EFFECT','UNKNOWN','PENDING','PHONE_SCOPED_SITE_DISCARD']);
const CONTROL=new Set(['ACTION_APPROVAL_REQUEST','ACTION_APPROVAL_STATUS','SCREEN_CONSENT_REQUEST','SCREEN_CONSENT_STATUS','CAPTURE_FRAME']);
const token=()=>`s61_${randomBytes(18).toString('base64url')}`;
const now=()=>Date.now();
const hash=value=>createHash('sha256').update(String(value??'')).digest('hex');
const fail=(code,extra={})=>Object.freeze({ok:false,code,replayAllowed:false,automaticReplay:false,...extra});
const validToken=value=>typeof value==='string'&&value.length>=12&&value.length<=512;
const validHex64=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);
const validExpiry=value=>Number.isSafeInteger(value)&&value>now();
const taskDigest=value=>validToken(value)?hash(`stage61-task|${value}`):null;
const tokenDigest=value=>validToken(value)?hash(`stage61-token|${value}`):null;
const emptyCheckpoint=()=>({state:'NONE',action:null,taskDigest:null,requestTokenDigest:null,grantTokenDigest:null,actionDigest:null,screenDigest:null,grantExpiresAt:null,lastCode:null});
const publicCheckpoint=c=>Object.freeze({state:c.state,action:c.action,taskDigest:c.taskDigest,requestTokenDigest:c.requestTokenDigest,grantTokenDigest:c.grantTokenDigest,actionDigest:c.actionDigest,screenDigest:c.screenDigest,grantExpiresAt:c.grantExpiresAt,lastCode:c.lastCode});

/**
 * Host-side Stage61 state. `readOriginalSignedResult` MUST resolve an opaque
 * original Secure56 completion reference. User JSON, booleans and copied
 * receipts are never trusted input to this object.
 *
 * Approval checkpoints do not grant anything. They only stop duplicate phone
 * prompts and bind the caller-supplied exact one-shot request/grant to the
 * already-authorized Stage61 route. The Android device remains the authority.
 */
export function createStage61HostAdapter({readOriginalSignedResult,ttlMs=10*60*1000,maxStates=64}={}){
 if(typeof readOriginalSignedResult!=='function')throw new TypeError('ORIGINAL_SIGNED_RESULT_READER_REQUIRED');
 const states=new Map();
 const purge=()=>{const t=now();for(const [k,v] of states)if(t>=v.expiresAt)states.delete(k);};
 const get=routeToken=>{purge();const s=states.get(routeToken);return s&&now()<s.expiresAt?s:null;};
 async function signed(ref){
  if(typeof ref!=='string'||ref.length<12||ref.length>256||!/^[A-Za-z0-9._:-]+$/.test(ref))return null;
  try{return await readOriginalSignedResult(ref);}catch{return null;}
 }
 function sameScope(a,b){return !!a&&!!b&&a.chatPackage===b.chatPackage&&a.chatWindowId===b.chatWindowId&&a.chatBounds===b.chatBounds&&a.chatDisplayId===b.chatDisplayId&&a.workPackage===b.workPackage&&a.workWindowId===b.workWindowId&&a.workBounds===b.workBounds&&a.workDisplayId===b.workDisplayId;}
 // Only retain opaque references from the original verified read. Raw labels are not stored.
 function clickScope(result){
  const id=result?.contextId??result?.context_id, rows=result?.items, until=result?.expiresAt;
  const r=result.stage61Router;
  if(typeof id!=='string'||!Number.isSafeInteger(r.workDisplayId)||r.workDisplayId!==r.chatDisplayId||
    !Number.isSafeInteger(r.workWindowId)||!Number.isSafeInteger(r.chatWindowId)||
    (result.packageName!==undefined&&result.packageName!==r.workPackage)||
    (result.windowId!==undefined&&result.windowId!==r.workWindowId)||
    (result.displayId!==undefined&&result.displayId!==r.workDisplayId)||
    (result.capturedAt!==undefined&&(!Number.isSafeInteger(result.capturedAt)||result.capturedAt>now()||result.capturedAt<=now()-30000)))return null;
  if(!/^ssc_[a-f0-9]{32}$/.test(id)||result.ok===false||
     (result.context_id!==undefined&&result.context_id!==id)||
     !validExpiry(until)||until>now()+900000||!Array.isArray(rows)||rows.length>256)return null;
  const refs=new Map(),seen=new Set();
  for(const row of rows){
   if(!row||typeof row.itemRef!=='string'||!/^item_[a-f0-9]{16}$/.test(row.itemRef))continue;
   if(seen.has(row.itemRef))return null;
   seen.add(row.itemRef);
   if(row.clickable===true&&[row.visible,row.enabled].every(x=>x===undefined||x===true)&&[row.password,row.sensitive,row.isPassword,row.isSensitive].every(x=>x===undefined||x===false))refs.set(row.itemRef,hash(JSON.stringify([row.label,row.role,row.bounds,row.viewId])));
  }
  if(!Number.isSafeInteger(result.capturedAt)||result.ok!==true)return null;
  return {id,refs,capturedAt:result.capturedAt,until:Math.min(until,result.capturedAt+30000)};
 }
 function stop(s,code){s.stopped=true;s.click=null;return fail(code,{stopped:true});}
 function view(routeToken,s){return Object.freeze({ok:true,routeToken,expiresAt:s.expiresAt,layout:s.layout,webOutcome:s.webOutcome,computerOutcome:s.computerOutcome,stopped:s.stopped,successReceiptDigest:s.successReceiptDigest,approval:publicCheckpoint(s.approval),screenConsent:publicCheckpoint(s.screenConsent),replayAllowed:false,automaticReplay:false});}
 function plannedComputer(s,action){
  const planned=routeStage61({action,layout:s.layout,webOutcome:s.webOutcome,computerOutcome:s.computerOutcome});
  return planned.provider==='ANDROID_COMPUTER_USE'&&planned.allowed===true?planned:null;
 }
 function exactScope(c,action,td){return c.action===String(action||'').toUpperCase()&&c.taskDigest===td;}
 function expireCheckpoint(c){
  if(c.state==='GRANT_READY'&&Number.isSafeInteger(c.grantExpiresAt)&&now()>c.grantExpiresAt){c.state='EXPIRED';c.lastCode='STAGE61_APPROVAL_GRANT_EXPIRED';c.grantTokenDigest=null;}
 }
 return Object.freeze({
  async begin({originalReceiptRef}={}){
   purge();
   const result=await signed(originalReceiptRef),receipt=result?.stage61Router;
   const verified=verifyStage61Receipt(receipt,{provider:'ANDROID_WEB',action:'SNAPSHOT'});
   if(!verified.ok||receipt.outcome!=='READ_ONLY_VERIFIED'){
    const invalidId=result?.contextId??result?.context_id;
    if(invalidId)for(const previous of states.values())if(previous.contextId===invalidId)stop(previous,'STAGE61_READING_INVALID');
    return fail(verified.ok?'STAGE61_INITIAL_READ_REQUIRED':verified.code);
   }
   const layout=layoutFromStage61Receipt(receipt);if(!layout)return fail('STAGE61_LAYOUT_FIELDS_INVALID');
   // Signed reads can complete concurrently. Recheck after the await without evicting live or spent tokens.
   purge();
   const click=clickScope(result);
   const readId=result.contextId??result.context_id;
   if(readId)for(const [oldToken,previous] of states){
    if(previous.contextId===readId){
     if(previous.inFlight||previous.spent)return fail('STAGE61_CLICK_ALREADY_RESERVED');
     const unused=click && !previous.stopped && previous.click &&
       previous.webOutcome==='NOT_RUN' && previous.computerOutcome==='NOT_RUN' &&
       previous.approval.state==='NONE' && previous.screenConsent.state==='NONE';
     stop(previous,'STAGE61_CONTEXT_SUPERSEDED');
     if(unused)states.delete(oldToken);
    }
   }
   if(states.size>=maxStates)return fail('STAGE61_ROUTE_STATE_CAPACITY');
   const routeToken=token(),s={layout,scopeReceipt:{...receipt},click,contextId:click?.id,inFlight:false,spent:false,webOutcome:'NOT_RUN',computerOutcome:'NOT_RUN',stopped:false,successReceiptDigest:null,approval:emptyCheckpoint(),screenConsent:emptyCheckpoint(),createdAt:now(),expiresAt:now()+ttlMs};
   states.set(routeToken,s);return view(routeToken,s);
  },
  reserveWebClick({routeToken,requestId,contextId,targetItemRef}={}){
   const s=get(routeToken);
   if(!s||s.stopped||s.inFlight||s.spent)return fail('STAGE61_CLICK_NOT_AVAILABLE');
   const c=s.click;
   if(typeof requestId!=='string'||!/^[a-f0-9]{32}$/.test(requestId)||!c||c.id!==contextId||!validExpiry(c.until)||!c.refs.has(targetItemRef))
    return stop(s,'STAGE61_FRESH_RIGHT_TARGET_REQUIRED');
   const p=routeStage61({action:'CLICK',layout:s.layout,webOutcome:s.webOutcome,computerOutcome:s.computerOutcome});
   if(p.provider!=='ANDROID_WEB'||p.allowed!==true)return stop(s,'STAGE61_CLICK_ROUTE_CHANGED');
   s.binding={requestId,targetItemRef,capturedAt:c.capturedAt,until:c.until};
   s.click=null;s.inFlight=true;s.spent=true;
   return Object.freeze({ok:true,automaticReplay:false,replayAllowed:false});
  },
  plan({routeToken,action}={}){
   const s=get(routeToken);if(!s)return fail('STAGE61_ROUTE_STATE_NOT_FOUND');
   if(s.stopped||s.inFlight)return fail('STAGE61_ROUTE_STATE_STOPPED');
   return Object.freeze({ok:true,...routeStage61({action,layout:s.layout,webOutcome:s.webOutcome,computerOutcome:s.computerOutcome}),routeToken,replayAllowed:false,automaticReplay:false});
  },
  phonePayload({routeToken,action,provider}={}){
   const s=get(routeToken);if(!s)return fail('STAGE61_ROUTE_STATE_NOT_FOUND');
   if(s.stopped||s.inFlight)return fail('STAGE61_ROUTE_STATE_STOPPED');
   const planned=routeStage61({action,layout:s.layout,webOutcome:s.webOutcome,computerOutcome:s.computerOutcome});
   if(planned.provider!==provider||!planned.allowed)return fail('STAGE61_PROVIDER_NOT_AUTHORIZED');
   // Attest the exact signed web actions on the reviewed Android-only provider chain.
   const click=['CLICK','SELECT_OPEN','SELECT_PICK','TYPE','BACK'].includes(planned.action)&&provider==='ANDROID_WEB';
   if(click){
    const chain=stage64FeatureDefinition(planned.action)?.android;
    if(!Array.isArray(chain)||chain.length!==2||chain[0]!=='ANDROID_WEB'||chain[1]!=='ANDROID_COMPUTER_USE')
     return fail('STAGE61_CLICK_ROUTE_CHANGED');
   }
   return Object.freeze({ok:true,...(click?{stage61PlaywrightMobileAvailable:false}:{}),stage61RouteSchema:STAGE61_ROUTE_SCHEMA,stage61Action:String(action||'').toUpperCase(),stage61WebOutcome:s.webOutcome,stage61ComputerOutcome:s.computerOutcome,routeToken,replayAllowed:false,automaticReplay:false});
  },
  /** Prevents a duplicate prompt or a status query for a different request. */
  controlPlan({routeToken,control,action,taskId,requestToken,grantToken}={}){
   const s=get(routeToken);if(!s)return fail('STAGE61_ROUTE_STATE_NOT_FOUND');
   if(s.stopped)return fail('STAGE61_ROUTE_STATE_STOPPED');
   control=String(control||'').toUpperCase();action=String(action||'').toUpperCase();
   if(!CONTROL.has(control))return fail('STAGE61_CONTROL_INVALID');
   if(!plannedComputer(s,action))return fail('STAGE61_COMPUTER_USE_NOT_AUTHORIZED');
   const td=taskDigest(taskId);
   if(control==='ACTION_APPROVAL_REQUEST'){
    if(!td)return fail('STAGE61_APPROVAL_TASK_REQUIRED');
    expireCheckpoint(s.approval);
    if(s.approval.state!=='NONE'){
     if(exactScope(s.approval,action,td)&&s.approval.state==='PENDING')return fail('STAGE61_APPROVAL_ALREADY_PENDING',{approval:publicCheckpoint(s.approval)});
     if(exactScope(s.approval,action,td)&&s.approval.state==='GRANT_READY')return fail('STAGE61_APPROVAL_GRANT_READY',{approval:publicCheckpoint(s.approval)});
     return fail('STAGE61_APPROVAL_CHECKPOINT_EXISTS_NO_REPEAT',{approval:publicCheckpoint(s.approval)});
    }
   }
   if(control==='ACTION_APPROVAL_STATUS'){
    const rd=tokenDigest(requestToken);
    if(!td)return fail('STAGE61_APPROVAL_TASK_REQUIRED');
    if(!rd)return fail('STAGE61_APPROVAL_REQUEST_TOKEN_REQUIRED');
    if(!['PENDING','GRANT_READY'].includes(s.approval.state))return fail('STAGE61_APPROVAL_STATUS_NOT_PENDING',{approval:publicCheckpoint(s.approval)});
    if(!exactScope(s.approval,action,td))return fail('STAGE61_APPROVAL_SCOPE_MISMATCH');
    if(s.approval.requestTokenDigest!==rd)return fail('STAGE61_APPROVAL_REQUEST_TOKEN_MISMATCH');
   }
   if(control==='SCREEN_CONSENT_REQUEST'){
    if(!td)return fail('STAGE61_SCREEN_CONSENT_TASK_REQUIRED');
    expireCheckpoint(s.screenConsent);
    if(s.screenConsent.state!=='NONE'){
     if(exactScope(s.screenConsent,action,td)&&s.screenConsent.state==='PENDING')return fail('STAGE61_SCREEN_CONSENT_ALREADY_PENDING',{screenConsent:publicCheckpoint(s.screenConsent)});
     if(exactScope(s.screenConsent,action,td)&&s.screenConsent.state==='GRANT_READY')return fail('STAGE61_SCREEN_CONSENT_GRANT_READY',{screenConsent:publicCheckpoint(s.screenConsent)});
     return fail('STAGE61_SCREEN_CONSENT_CHECKPOINT_EXISTS_NO_REPEAT',{screenConsent:publicCheckpoint(s.screenConsent)});
    }
   }
   if(control==='SCREEN_CONSENT_STATUS'){
    const rd=tokenDigest(requestToken);
    if(!td)return fail('STAGE61_SCREEN_CONSENT_TASK_REQUIRED');
    if(!rd)return fail('STAGE61_SCREEN_CONSENT_REQUEST_TOKEN_REQUIRED');
    if(!['PENDING','GRANT_READY'].includes(s.screenConsent.state))return fail('STAGE61_SCREEN_CONSENT_STATUS_NOT_PENDING',{screenConsent:publicCheckpoint(s.screenConsent)});
    if(!exactScope(s.screenConsent,action,td))return fail('STAGE61_SCREEN_CONSENT_SCOPE_MISMATCH');
    if(s.screenConsent.requestTokenDigest!==rd)return fail('STAGE61_SCREEN_CONSENT_REQUEST_TOKEN_MISMATCH');
   }
   if(control==='CAPTURE_FRAME'){
    expireCheckpoint(s.screenConsent);
    const gd=tokenDigest(grantToken);
    if(!td)return fail('STAGE61_SCREEN_CONSENT_TASK_REQUIRED');
    if(s.screenConsent.state!=='GRANT_READY')return fail('STAGE61_SCREEN_CONSENT_GRANT_REQUIRED',{screenConsent:publicCheckpoint(s.screenConsent)});
    if(!exactScope(s.screenConsent,action,td))return fail('STAGE61_SCREEN_CONSENT_SCOPE_MISMATCH');
    if(!gd||gd!==s.screenConsent.grantTokenDigest)return fail('STAGE61_SCREEN_CONSENT_GRANT_MISMATCH');
   }
   return Object.freeze({ok:true,control,action,taskDigest:td,requestTokenDigest:tokenDigest(requestToken),grantTokenDigest:tokenDigest(grantToken),replayAllowed:false,automaticReplay:false});
  },
  /** Checks a known one-shot action grant before PREPARE/EXECUTE; Android rechecks it again. */
  approvalUsePlan({routeToken,action,taskId,grantToken}={}){
   const s=get(routeToken);if(!s)return fail('STAGE61_ROUTE_STATE_NOT_FOUND');
   if(s.stopped)return fail('STAGE61_ROUTE_STATE_STOPPED');
   action=String(action||'').toUpperCase();
   if(!plannedComputer(s,action))return fail('STAGE61_COMPUTER_USE_NOT_AUTHORIZED');
   expireCheckpoint(s.approval);
   if(s.approval.state==='NONE')return Object.freeze({ok:true,approvalCheckpoint:false,replayAllowed:false,automaticReplay:false});
   if(s.approval.state==='PENDING')return fail('STAGE61_APPROVAL_PENDING_LOCAL_TAP',{approval:publicCheckpoint(s.approval)});
   if(s.approval.state!=='GRANT_READY')return fail('STAGE61_APPROVAL_NOT_REUSABLE',{approval:publicCheckpoint(s.approval)});
   const td=taskDigest(taskId),gd=tokenDigest(grantToken);
   if(!exactScope(s.approval,action,td))return fail('STAGE61_APPROVAL_SCOPE_MISMATCH');
   if(!gd||gd!==s.approval.grantTokenDigest)return fail('STAGE61_APPROVAL_GRANT_MISMATCH');
   return Object.freeze({ok:true,approvalCheckpoint:true,approval:publicCheckpoint(s.approval),replayAllowed:false,automaticReplay:false});
  },
  async recordControl({routeToken,control,originalReceiptRef,action,taskId,requestToken,grantToken}={}){
   const s=get(routeToken);if(!s)return fail('STAGE61_ROUTE_STATE_NOT_FOUND');
   if(s.stopped)return fail('STAGE61_ROUTE_STATE_STOPPED');
   control=String(control||'').toUpperCase();action=String(action||'').toUpperCase();
   if(!CONTROL.has(control))return fail('STAGE61_CONTROL_INVALID');
   if(!plannedComputer(s,action))return fail('STAGE61_COMPUTER_USE_NOT_AUTHORIZED');
   const td=taskDigest(taskId);
   if(!td)return fail(control.startsWith('SCREEN_')||control==='CAPTURE_FRAME'?'STAGE61_SCREEN_CONSENT_TASK_REQUIRED':'STAGE61_APPROVAL_TASK_REQUIRED');
   const result=await signed(originalReceiptRef);if(!result||typeof result!=='object')return fail('STAGE61_CONTROL_SIGNED_RESULT_MISSING');
   if(control==='ACTION_APPROVAL_REQUEST'){
    if(result.ok!==true||!validToken(result.requestToken)||!validHex64(result.actionDigest)||!validHex64(result.screenDigest))
     return fail(result?.code||'STAGE61_APPROVAL_REQUEST_RESULT_INVALID');
    if(!['local_action_approval_required','local_action_approval_already_pending'].includes(String(result.code)))
     return fail('STAGE61_APPROVAL_REQUEST_CODE_INVALID');
    s.approval={state:'PENDING',action,taskDigest:td,requestTokenDigest:tokenDigest(result.requestToken),grantTokenDigest:null,actionDigest:result.actionDigest,screenDigest:result.screenDigest,grantExpiresAt:null,lastCode:String(result.code)};
   }else if(control==='ACTION_APPROVAL_STATUS'){
    const rd=tokenDigest(requestToken);
    if(!exactScope(s.approval,action,td))return fail('STAGE61_APPROVAL_SCOPE_MISMATCH');
    if(!rd||s.approval.requestTokenDigest!==rd)return fail('STAGE61_APPROVAL_REQUEST_TOKEN_MISMATCH');
    const code=String(result.code||'');
    if(result.approved===true){
     if(!validToken(result.grantToken)||!validExpiry(result.grantExpiresAt))return fail('STAGE61_APPROVAL_GRANT_RESULT_INVALID');
     s.approval.state='GRANT_READY';s.approval.grantTokenDigest=tokenDigest(result.grantToken);s.approval.grantExpiresAt=result.grantExpiresAt;s.approval.lastCode=code||'action_approval_grant_ready';
    }else if(code==='action_approval_pending_local_tap'){
     s.approval.state='PENDING';s.approval.lastCode=code;
    }else{
     s.approval.state=code.includes('expired')?'EXPIRED':'DENIED';s.approval.grantTokenDigest=null;s.approval.lastCode=code||'action_approval_closed';
    }
   }else if(control==='SCREEN_CONSENT_REQUEST'){
    if(result.ok!==true||!validToken(result.requestToken))return fail(result?.code||'STAGE61_SCREEN_CONSENT_REQUEST_RESULT_INVALID');
    s.screenConsent={state:'PENDING',action,taskDigest:td,requestTokenDigest:tokenDigest(result.requestToken),grantTokenDigest:null,actionDigest:null,screenDigest:null,grantExpiresAt:null,lastCode:String(result.code||'screen_consent_required')};
   }else if(control==='SCREEN_CONSENT_STATUS'){
    const rd=tokenDigest(requestToken);
    if(!exactScope(s.screenConsent,action,td))return fail('STAGE61_SCREEN_CONSENT_SCOPE_MISMATCH');
    if(!rd||s.screenConsent.requestTokenDigest!==rd)return fail('STAGE61_SCREEN_CONSENT_REQUEST_TOKEN_MISMATCH');
    const code=String(result.code||'');
    if(result.approved===true){
     if(!validToken(result.grantToken))return fail('STAGE61_SCREEN_CONSENT_GRANT_RESULT_INVALID');
     s.screenConsent.state='GRANT_READY';s.screenConsent.grantTokenDigest=tokenDigest(result.grantToken);s.screenConsent.grantExpiresAt=Number.isSafeInteger(result.grantExpiresAt)?result.grantExpiresAt:now()+ttlMs;s.screenConsent.lastCode=code||'screen_consent_grant_ready';
    }else if(code==='screen_consent_pending_local_tap'){
     s.screenConsent.state='PENDING';s.screenConsent.lastCode=code;
    }else{
     s.screenConsent.state=code.includes('expired')?'EXPIRED':'DENIED';s.screenConsent.grantTokenDigest=null;s.screenConsent.lastCode=code||'screen_consent_closed';
    }
   }else if(control==='CAPTURE_FRAME'){
    if(result.ok!==true)return fail(result?.code||'STAGE61_CAPTURE_RESULT_INVALID');
    if(!exactScope(s.screenConsent,action,td))return fail('STAGE61_SCREEN_CONSENT_SCOPE_MISMATCH');
    if(s.screenConsent.state==='GRANT_READY'&&tokenDigest(grantToken)!==s.screenConsent.grantTokenDigest)
     return fail('STAGE61_SCREEN_CONSENT_GRANT_MISMATCH');
   }
   s.expiresAt=now()+ttlMs;
   return Object.freeze({...view(routeToken,s),control,controlCode:String(result.code||'ok')});
  },
  async recordVerifiedPreDispatchNoEffect({routeToken,originalReceiptRef,expectedProvider,expectedAction}={}){
   const s=get(routeToken);if(!s)return fail('STAGE61_ROUTE_STATE_NOT_FOUND');
   if(s.stopped)return fail('STAGE61_ROUTE_STATE_STOPPED');
   if(!['ANDROID_WEB','ANDROID_COMPUTER_USE'].includes(expectedProvider))
    return fail('STAGE61_NO_EFFECT_PROVIDER_INVALID');
   const result=await signed(originalReceiptRef);
   const rv=result?.resultVerification;
   const exact=!!result&&result.ok===false&&result.code==='OWNER_ADMISSION_BLOCKED'&&
    result.executed===false&&result.duplicate===false&&result.resultVerified===false&&
    result.externalEffectVerified===false&&rv?.status==='OWNER_ADMISSION_BLOCKED'&&
    rv.verified===false&&rv.effectConfirmed===false&&rv.duplicate===false&&
    rv.executed===false&&rv.state==='FAILED_PRE_DISPATCH'&&
    rv.reason==='owner_admission_rejected_no_dispatch'&&
    typeof rv.executionId==='string'&&rv.executionId.length>8;
   if(expectedAction==='CLICK')return stop(s,exact?'STAGE61_CLICK_ADMISSION_BLOCKED':'STAGE61_SIGNED_PREDISPATCH_NO_EFFECT_REQUIRED');
   if(!exact)return fail('STAGE61_SIGNED_PREDISPATCH_NO_EFFECT_REQUIRED');
   if(expectedProvider==='ANDROID_WEB')s.webOutcome='FAILED_NO_EFFECT';
   else s.computerOutcome='FAILED_NO_EFFECT';
   s.expiresAt=now()+ttlMs;
   return Object.freeze({...view(routeToken,s),recordedOutcome:'FAILED_NO_EFFECT',
    receiptDigest:hash('stage61-predispatch-noeffect|'+expectedProvider+'|'+
      String(expectedAction||'').toUpperCase()+'|'+rv.executionId),
    verifiedPreDispatchNoEffect:true});
  },
  async record({routeToken,originalReceiptRef,expectedProvider,expectedAction,terminal=true}={}){
   const s=get(routeToken);if(!s)return fail('STAGE61_ROUTE_STATE_NOT_FOUND');
   if(s.stopped){
    // Consume the read slot before awaiting I/O. Never revive a completed route.
    const proof=s.postClick;
    if(!proof||terminal!==false||expectedAction!=='SNAPSHOT'||expectedProvider!=='ANDROID_WEB')
     return fail('STAGE61_ROUTE_STATE_STOPPED');
    s.postClick=null;
    const read=await signed(originalReceiptRef),r=read?.stage61Router;
    const check=verifyStage61Receipt(r,{provider:'ANDROID_WEB',action:'SNAPSHOT'});
    const fresh=check.ok&&clickScope(read);
    if(get(routeToken)!==s||!fresh||fresh.id!==s.contextId||!sameScope(r,s.scopeReceipt)||
       r.outcome!=='READ_ONLY_VERIFIED'||read.capturedAt<=proof.completedAt||now()-proof.capturedAt>=30000||
       r.unifiedReceiptDigest===proof.digest||r.unifiedReceiptDigest===s.scopeReceipt.unifiedReceiptDigest||
       read.duplicate===true||read.resultVerified===false||read.automaticReplay===true||read.replayAllowed===true)
     return fail('STAGE61_POST_CLICK_READ_UNVERIFIED');
    return Object.freeze({...view(routeToken,s),recordedOutcome:r.outcome,receiptDigest:check.receiptDigest});
   }
   const result=await signed(originalReceiptRef),receipt=result?.stage61Router;
   const verified=verifyStage61Receipt(receipt,{provider:expectedProvider,action:expectedAction});
   if(s.stopped||get(routeToken)!==s)return fail('STAGE61_ROUTE_STATE_STOPPED');
   if(expectedAction==='CLICK'&&(/^(OWNER_ADMISSION_BLOCKED|DURABLE_|STAGE61_CLICK_SCOPE_|APPROVAL_)/.test(String(result?.code??''))))
    return stop(s,'STAGE61_CLICK_ADMISSION_BLOCKED');
   if(!verified.ok)return expectedAction==='CLICK'||expectedAction==='SNAPSHOT'?stop(s,verified.code):fail(verified.code);
   if(!sameScope(receipt,s.scopeReceipt))return stop(s,'STAGE61_SCOPE_CHANGED_NO_REPLAY');
   if(s.inFlight&&!(terminal&&expectedAction==='CLICK'&&expectedProvider==='ANDROID_WEB'))
    return stop(s,'STAGE61_CLICK_RESULT_UNKNOWN');
   if(expectedAction==='SNAPSHOT'){
    if(receipt.outcome!=='READ_ONLY_VERIFIED')return stop(s,'STAGE61_REFRESH_UNVERIFIED');
    const fresh=clickScope(result);
    if(s.contextId&&fresh&&fresh.id!==s.contextId)return stop(s,'STAGE61_CONTEXT_CHANGED');
    // Never renew a stale selection from a status-only response.
    s.click=fresh&&fresh.id===s.contextId&&s.click?
     {id:fresh.id,capturedAt:fresh.capturedAt,refs:new Map([...fresh.refs].filter(([ref,fingerprint])=>s.click.refs.get(ref)===fingerprint)),until:Math.min(s.click.until,fresh.until)}:null;
   }
   if(s.inFlight){
    if((result.contextId??result.context_id)!==s.contextId||
       (result.context_id!==undefined&&result.context_id!==s.contextId)||
       (result.action!==undefined&&result.action!=='CLICK')||
       (receipt.outcome==='VERIFIED_PASS'&&(result.ok!==true||result.resultVerified!==true))||
       (['FAILED_NO_EFFECT','VERIFIED_UNSUPPORTED_NO_EFFECT'].includes(receipt.outcome)&&
        (result.executed===true||result.externalEffectVerified===true||result.resultVerified===true)))
      return stop(s,'STAGE61_CLICK_RESULT_UNKNOWN');
    if(receipt.outcome==='VERIFIED_PASS'){
     const binding=s.binding;
     if(!binding||result.requestId!==binding.requestId||result.targetItemRef!==binding.targetItemRef||
        (result.request_id!==undefined&&result.request_id!==binding.requestId)||
        (result.target_item_ref!==undefined&&result.target_item_ref!==binding.targetItemRef)||
        result.action!=='CLICK'||!Number.isSafeInteger(result.completedAt)||result.completedAt>now()||
        result.completedAt<=binding.capturedAt||result.completedAt>=binding.until||
        result.executed===false||result.duplicate===true||result.readOnly===true||
        [result.jobStatus,result.status,result.code].some(x=>x!==undefined&&!['OK','SUCCESS','SUCCEEDED','COMPLETED','VERIFIED','VERIFIED_PASS','DONE','PASS'].includes(String(x).toUpperCase()))||
        receipt.unifiedReceiptDigest===s.scopeReceipt.unifiedReceiptDigest)
      return stop(s,'STAGE61_CLICK_RESULT_UNKNOWN');
     s.postClick={completedAt:result.completedAt,capturedAt:binding.capturedAt,digest:receipt.unifiedReceiptDigest};
    }
    s.binding=null;
    s.inFlight=false;
    if(!['VERIFIED_PASS','VERIFIED_UNSUPPORTED_NO_EFFECT','FAILED_NO_EFFECT','FAILED_AFTER_EFFECT','UNKNOWN','PENDING','PHONE_SCOPED_SITE_DISCARD'].includes(receipt.outcome))
     return stop(s,'STAGE61_CLICK_RESULT_UNKNOWN');
   }
   if(terminal&&FINAL.has(receipt.outcome)){
    if(expectedProvider==='ANDROID_WEB')s.webOutcome=receipt.outcome;
    if(expectedProvider==='ANDROID_COMPUTER_USE')s.computerOutcome=receipt.outcome;
   }
   if(expectedProvider==='ANDROID_COMPUTER_USE'&&result?.approvalConsumed===true){
    s.approval.state='CONSUMED';s.approval.grantTokenDigest=null;s.approval.lastCode='action_approval_consumed_once';
   }
   if(receipt.outcome==='VERIFIED_PASS')s.successReceiptDigest=verified.receiptDigest;
   if(STOP.has(receipt.outcome))s.stopped=true;
   s.expiresAt=now()+ttlMs;
   return Object.freeze({...view(routeToken,s),recordedOutcome:receipt.outcome,receiptDigest:verified.receiptDigest});
  },
  status({routeToken}={}){const s=get(routeToken);return s?view(routeToken,s):fail('STAGE61_ROUTE_STATE_NOT_FOUND');},
  discard({routeToken}={}){const existed=states.delete(routeToken);return Object.freeze({ok:existed,code:existed?'STAGE61_ROUTE_STATE_DISCARDED':'STAGE61_ROUTE_STATE_NOT_FOUND',replayAllowed:false,automaticReplay:false});}
 });
}
