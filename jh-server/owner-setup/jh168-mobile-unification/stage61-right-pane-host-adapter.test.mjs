import test from 'node:test';
import assert from 'node:assert/strict';
import {createStage61HostAdapter} from './stage61-right-pane-host-adapter.mjs';
import {STAGE61_RECEIPT_SCHEMA,STAGE61_VERSION} from './stage61-right-pane-router.mjs';

const receipt=(provider,outcome,action='CLICK')=>({schema:STAGE61_RECEIPT_SCHEMA,routerVersion:STAGE61_VERSION,provider,action,outcome,replayAllowed:false,automaticReplay:false,fixedLayout:'LEFT_GPT_RIGHT_WORK',leftGptProtected:true,rightWorkVerified:true,sameDisplay:true,chatPackage:'com.openai.chatgpt',chatWindowId:10,chatBounds:'0,0,1216,1713',chatDisplayId:0,workPackage:'com.android.chrome',workWindowId:11,workBounds:'1233,0,2448,1713',workDisplayId:0,unifiedReceiptDigest:(provider==='ANDROID_WEB'?'a':'b').repeat(64),successReceipt:outcome==='VERIFIED_PASS',verifiedUnsupportedNoEffect:outcome==='VERIFIED_UNSUPPORTED_NO_EFFECT'});
const requestToken='approval_request_token_1234567890';
const grantToken='approval_grant_token_123456789012';
const consentRequest='consent_request_token_1234567890';
const consentGrant='consent_grant_token_123456789012';
const store=new Map([
 ['receipt-snapshot-01',{stage61Router:receipt('ANDROID_WEB','READ_ONLY_VERIFIED','SNAPSHOT')}],
 ['receipt-web-unsupported-01',{stage61Router:receipt('ANDROID_WEB','VERIFIED_UNSUPPORTED_NO_EFFECT','CLICK')}],
 ['receipt-web-select-open-prepared-01',{stage61Router:receipt('ANDROID_WEB','PREPARED','SELECT_OPEN')}],
 ['receipt-cu-unsupported-01',{stage61Router:receipt('ANDROID_COMPUTER_USE','VERIFIED_UNSUPPORTED_NO_EFFECT','CLICK')}],
 ['receipt-cu-pass-01',{stage61Router:receipt('ANDROID_COMPUTER_USE','VERIFIED_PASS','SCROLL')}],
 ['receipt-cu-pass-approved-01',{approvalConsumed:true,stage61Router:receipt('ANDROID_COMPUTER_USE','VERIFIED_PASS','CLICK')}],
 ['receipt-web-unknown-01',{stage61Router:receipt('ANDROID_WEB','UNKNOWN','CLICK')}],
 ['receipt-web-predispatch-blocked-01',{ok:false,code:'OWNER_ADMISSION_BLOCKED',executed:false,
  duplicate:false,resultVerified:false,externalEffectVerified:false,resultVerification:{
   status:'OWNER_ADMISSION_BLOCKED',verified:false,effectConfirmed:false,duplicate:false,executed:false,
   state:'FAILED_PRE_DISPATCH',executionId:'exec_stage65_exact_noeffect',reason:'owner_admission_rejected_no_dispatch'}}],
 ['receipt-reversed-layout-01',{stage61Router:{...receipt('ANDROID_WEB','READ_ONLY_VERIFIED','SNAPSHOT'),chatBounds:'1233,0,2448,1713',workBounds:'0,0,1216,1713'}}],
 ['approval-request-01',{ok:true,code:'local_action_approval_required',requestToken,expiresAt:Date.now()+120000,actionDigest:'c'.repeat(64),screenDigest:'d'.repeat(64),automaticApprovalRetryAllowed:false}],
 ['approval-status-pending-01',{ok:true,code:'action_approval_pending_local_tap',approved:false,grantToken:null,grantExpiresAt:null,automaticApprovalRetryAllowed:false}],
 ['approval-status-ready-01',{ok:true,code:'action_approval_grant_ready',approved:true,grantToken,grantExpiresAt:Date.now()+120000,automaticApprovalRetryAllowed:false}],
 ['consent-request-01',{ok:true,code:'screen_consent_required',requestToken:consentRequest,expiresAt:Date.now()+120000,automaticApprovalAllowed:false}],
 ['consent-status-ready-01',{ok:true,code:'screen_consent_grant_ready',approved:true,grantToken:consentGrant,grantExpiresAt:Date.now()+120000,consentDigest:'e'.repeat(64)}],
 ['capture-pass-01',{ok:true,code:'frame_captured'}]
]);
const make=()=>createStage61HostAdapter({readOriginalSignedResult:async ref=>store.get(ref)});
async function computerReady(h,action='CLICK'){
 const b=await h.begin({originalReceiptRef:'receipt-snapshot-01'});
 await h.record({routeToken:b.routeToken,originalReceiptRef:'receipt-web-unsupported-01',expectedProvider:'ANDROID_WEB',expectedAction:'CLICK'});
 return b;
}

test('requires injected original signed result reader',()=>assert.throws(()=>createStage61HostAdapter(),/ORIGINAL_SIGNED/));
test('caller cannot begin from missing or invented receipt',async()=>assert.equal((await make().begin({originalReceiptRef:'invented-ref-123'})).ok,false));
test('initial signed snapshot fixes left GPT right Chrome scope',async()=>{const h=make(),x=await h.begin({originalReceiptRef:'receipt-snapshot-01'});assert.equal(x.ok,true);assert.equal(x.layout.chatPackage,'com.openai.chatgpt');assert.equal(x.layout.workPackage,'com.android.chrome');});
test('reversed signed layout is rejected',async()=>assert.equal((await make().begin({originalReceiptRef:'receipt-reversed-layout-01'})).ok,false));
test('web unsupported routes next action to computer use',async()=>{const h=make(),b=await h.begin({originalReceiptRef:'receipt-snapshot-01'});await h.record({routeToken:b.routeToken,originalReceiptRef:'receipt-web-unsupported-01',expectedProvider:'ANDROID_WEB',expectedAction:'CLICK'});assert.equal(h.plan({routeToken:b.routeToken,action:'CLICK'}).provider,'ANDROID_COMPUTER_USE');});
test('both Android providers unsupported expose manual fallback',async()=>{const h=make(),b=await h.begin({originalReceiptRef:'receipt-snapshot-01'});await h.record({routeToken:b.routeToken,originalReceiptRef:'receipt-web-unsupported-01',expectedProvider:'ANDROID_WEB',expectedAction:'CLICK'});await h.record({routeToken:b.routeToken,originalReceiptRef:'receipt-cu-unsupported-01',expectedProvider:'ANDROID_COMPUTER_USE',expectedAction:'CLICK'});const p=h.plan({routeToken:b.routeToken,action:'CLICK'});assert.equal(p.provider,'MANUAL');assert.equal(p.manualRequired,true);assert.equal(p.allowed,false);});
test('verified SELECT_OPEN PREPARED keeps route open for one explicit PICK',async()=>{
 const h=make(),b=await h.begin({originalReceiptRef:'receipt-snapshot-01'});
 const r=await h.record({routeToken:b.routeToken,originalReceiptRef:'receipt-web-select-open-prepared-01',
  expectedProvider:'ANDROID_WEB',expectedAction:'SELECT_OPEN'});
 assert.equal(r.stopped,false);
 assert.equal(r.webOutcome,'NOT_RUN');
 const p=h.plan({routeToken:b.routeToken,action:'SELECT_PICK'});
 assert.equal(p.provider,'ANDROID_WEB');assert.equal(p.allowed,true);
 const phone=h.phonePayload({routeToken:b.routeToken,action:'SELECT_PICK',provider:'ANDROID_WEB'});
 assert.equal(phone.stage61Action,'SELECT_PICK');
 assert.equal(phone.stage61WebOutcome,'NOT_RUN');
 assert.equal(phone.automaticReplay,false);
});
test('owner admission denial stops click without provider escalation',async()=>{
 const h=make(),b=await h.begin({originalReceiptRef:'receipt-snapshot-01'});
 const r=await h.recordVerifiedPreDispatchNoEffect({routeToken:b.routeToken,
  originalReceiptRef:'receipt-web-predispatch-blocked-01',expectedProvider:'ANDROID_WEB',expectedAction:'CLICK'});
 assert.equal(r.ok,false);assert.equal(r.code,'STAGE61_CLICK_ADMISSION_BLOCKED');
 assert.equal(h.plan({routeToken:b.routeToken,action:'CLICK'}).ok,false);
 assert.equal(h.phonePayload({routeToken:b.routeToken,action:'CLICK',provider:'ANDROID_COMPUTER_USE'}).ok,false);
});
test('predispatch fallback rejects copied or effect-ambiguous result',async()=>{
 const h=make(),b=await h.begin({originalReceiptRef:'receipt-snapshot-01'});
 store.set('receipt-bad-noeffect-01',{ok:false,code:'OWNER_ADMISSION_BLOCKED',executed:true,
  duplicate:false,resultVerified:false,externalEffectVerified:false,resultVerification:{
   status:'OWNER_ADMISSION_BLOCKED',verified:false,effectConfirmed:false,duplicate:false,executed:true,
   state:'FAILED_PRE_DISPATCH',executionId:'exec_bad',reason:'owner_admission_rejected_no_dispatch'}});
 const r=await h.recordVerifiedPreDispatchNoEffect({routeToken:b.routeToken,
  originalReceiptRef:'receipt-bad-noeffect-01',expectedProvider:'ANDROID_WEB',expectedAction:'CLICK'});
 assert.equal(r.ok,false);assert.equal(r.code,'STAGE61_SIGNED_PREDISPATCH_NO_EFFECT_REQUIRED');
});
test('unknown result permanently stops route state',async()=>{const h=make(),b=await h.begin({originalReceiptRef:'receipt-snapshot-01'});const r=await h.record({routeToken:b.routeToken,originalReceiptRef:'receipt-web-unknown-01',expectedProvider:'ANDROID_WEB',expectedAction:'CLICK'});assert.equal(r.stopped,true);assert.equal(h.plan({routeToken:b.routeToken,action:'CLICK'}).code,'STAGE61_ROUTE_STATE_STOPPED');});
test('verified pass stores one final success digest and stops repeat',async()=>{const h=make(),b=await h.begin({originalReceiptRef:'receipt-snapshot-01'});const r=await h.record({routeToken:b.routeToken,originalReceiptRef:'receipt-cu-pass-01',expectedProvider:'ANDROID_COMPUTER_USE',expectedAction:'SCROLL'});assert.match(r.successReceiptDigest,/^[0-9a-f]{64}$/);assert.equal(h.plan({routeToken:b.routeToken,action:'SCROLL'}).code,'STAGE61_ROUTE_STATE_STOPPED');});
test('phone payload carries exact prior outcomes and no replay',async()=>{const h=make(),b=await h.begin({originalReceiptRef:'receipt-snapshot-01'});await h.record({routeToken:b.routeToken,originalReceiptRef:'receipt-web-unsupported-01',expectedProvider:'ANDROID_WEB',expectedAction:'CLICK'});const p=h.phonePayload({routeToken:b.routeToken,action:'CLICK',provider:'ANDROID_COMPUTER_USE'});assert.equal(p.stage61WebOutcome,'VERIFIED_UNSUPPORTED_NO_EFFECT');assert.equal(p.stage61ComputerOutcome,'NOT_RUN');assert.equal(p.automaticReplay,false);});

test('one signed approval request creates one pending checkpoint',async()=>{const h=make(),b=await computerReady(h);const gate=h.controlPlan({routeToken:b.routeToken,control:'ACTION_APPROVAL_REQUEST',action:'CLICK',taskId:'task_click_01'});assert.equal(gate.ok,true);const r=await h.recordControl({routeToken:b.routeToken,control:'ACTION_APPROVAL_REQUEST',originalReceiptRef:'approval-request-01',action:'CLICK',taskId:'task_click_01'});assert.equal(r.approval.state,'PENDING');assert.match(r.approval.requestTokenDigest,/^[0-9a-f]{64}$/);});
test('duplicate approval prompt is blocked before phone dispatch',async()=>{const h=make(),b=await computerReady(h);await h.recordControl({routeToken:b.routeToken,control:'ACTION_APPROVAL_REQUEST',originalReceiptRef:'approval-request-01',action:'CLICK',taskId:'task_click_01'});const x=h.controlPlan({routeToken:b.routeToken,control:'ACTION_APPROVAL_REQUEST',action:'CLICK',taskId:'task_click_01'});assert.equal(x.code,'STAGE61_APPROVAL_ALREADY_PENDING');assert.equal(x.automaticReplay,false);});
test('approval status requires exact original request token',async()=>{const h=make(),b=await computerReady(h);await h.recordControl({routeToken:b.routeToken,control:'ACTION_APPROVAL_REQUEST',originalReceiptRef:'approval-request-01',action:'CLICK',taskId:'task_click_01'});assert.equal(h.controlPlan({routeToken:b.routeToken,control:'ACTION_APPROVAL_STATUS',action:'CLICK',taskId:'task_click_01',requestToken:'wrong_request_token_123'}).code,'STAGE61_APPROVAL_REQUEST_TOKEN_MISMATCH');assert.equal(h.controlPlan({routeToken:b.routeToken,control:'ACTION_APPROVAL_STATUS',action:'CLICK',taskId:'task_click_01',requestToken}).ok,true);});
test('pending status never creates a second approval',async()=>{const h=make(),b=await computerReady(h);await h.recordControl({routeToken:b.routeToken,control:'ACTION_APPROVAL_REQUEST',originalReceiptRef:'approval-request-01',action:'CLICK',taskId:'task_click_01'});const r=await h.recordControl({routeToken:b.routeToken,control:'ACTION_APPROVAL_STATUS',originalReceiptRef:'approval-status-pending-01',action:'CLICK',taskId:'task_click_01',requestToken});assert.equal(r.approval.state,'PENDING');assert.equal(h.controlPlan({routeToken:b.routeToken,control:'ACTION_APPROVAL_REQUEST',action:'CLICK',taskId:'task_click_01'}).code,'STAGE61_APPROVAL_ALREADY_PENDING');});
test('approved exact grant is reused only for same action and task',async()=>{const h=make(),b=await computerReady(h);await h.recordControl({routeToken:b.routeToken,control:'ACTION_APPROVAL_REQUEST',originalReceiptRef:'approval-request-01',action:'CLICK',taskId:'task_click_01'});await h.recordControl({routeToken:b.routeToken,control:'ACTION_APPROVAL_STATUS',originalReceiptRef:'approval-status-ready-01',action:'CLICK',taskId:'task_click_01',requestToken});assert.equal(h.approvalUsePlan({routeToken:b.routeToken,action:'CLICK',taskId:'task_click_01',grantToken}).ok,true);assert.equal(h.approvalUsePlan({routeToken:b.routeToken,action:'CLICK',taskId:'task_click_01',grantToken:'wrong_grant_token_123'}).code,'STAGE61_APPROVAL_GRANT_MISMATCH');assert.equal(h.approvalUsePlan({routeToken:b.routeToken,action:'CLICK',taskId:'other_task',grantToken}).code,'STAGE61_APPROVAL_SCOPE_MISMATCH');});
test('consumed approval is never offered for reuse',async()=>{const h=make(),b=await computerReady(h);await h.recordControl({routeToken:b.routeToken,control:'ACTION_APPROVAL_REQUEST',originalReceiptRef:'approval-request-01',action:'CLICK',taskId:'task_click_01'});await h.recordControl({routeToken:b.routeToken,control:'ACTION_APPROVAL_STATUS',originalReceiptRef:'approval-status-ready-01',action:'CLICK',taskId:'task_click_01',requestToken});const r=await h.record({routeToken:b.routeToken,originalReceiptRef:'receipt-cu-pass-approved-01',expectedProvider:'ANDROID_COMPUTER_USE',expectedAction:'CLICK'});assert.equal(r.approval.state,'CONSUMED');assert.equal(r.approval.grantTokenDigest,null);});
test('screen consent request status and capture use exact same grant',async()=>{const h=make(),b=await computerReady(h);assert.equal(h.controlPlan({routeToken:b.routeToken,control:'SCREEN_CONSENT_REQUEST',action:'CLICK',taskId:'task_click_01'}).ok,true);await h.recordControl({routeToken:b.routeToken,control:'SCREEN_CONSENT_REQUEST',originalReceiptRef:'consent-request-01',action:'CLICK',taskId:'task_click_01'});assert.equal(h.controlPlan({routeToken:b.routeToken,control:'SCREEN_CONSENT_STATUS',action:'CLICK',taskId:'task_click_01',requestToken:consentRequest}).ok,true);await h.recordControl({routeToken:b.routeToken,control:'SCREEN_CONSENT_STATUS',originalReceiptRef:'consent-status-ready-01',action:'CLICK',taskId:'task_click_01',requestToken:consentRequest});assert.equal(h.controlPlan({routeToken:b.routeToken,control:'CAPTURE_FRAME',action:'CLICK',taskId:'task_click_01',grantToken:consentGrant}).ok,true);assert.equal(h.controlPlan({routeToken:b.routeToken,control:'CAPTURE_FRAME',action:'CLICK',taskId:'task_click_01',grantToken:'other_consent_grant'}).code,'STAGE61_SCREEN_CONSENT_GRANT_MISMATCH');});

test('approval status cannot cross task scope even with the original request token',async()=>{const h=make(),b=await computerReady(h);await h.recordControl({routeToken:b.routeToken,control:'ACTION_APPROVAL_REQUEST',originalReceiptRef:'approval-request-01',action:'CLICK',taskId:'task_click_01'});assert.equal(h.controlPlan({routeToken:b.routeToken,control:'ACTION_APPROVAL_STATUS',action:'CLICK',taskId:'other_task_01',requestToken}).code,'STAGE61_APPROVAL_SCOPE_MISMATCH');});
test('screen consent status and capture cannot cross task scope',async()=>{const h=make(),b=await computerReady(h);await h.recordControl({routeToken:b.routeToken,control:'SCREEN_CONSENT_REQUEST',originalReceiptRef:'consent-request-01',action:'CLICK',taskId:'task_click_01'});assert.equal(h.controlPlan({routeToken:b.routeToken,control:'SCREEN_CONSENT_STATUS',action:'CLICK',taskId:'other_task_01',requestToken:consentRequest}).code,'STAGE61_SCREEN_CONSENT_SCOPE_MISMATCH');await h.recordControl({routeToken:b.routeToken,control:'SCREEN_CONSENT_STATUS',originalReceiptRef:'consent-status-ready-01',action:'CLICK',taskId:'task_click_01',requestToken:consentRequest});assert.equal(h.controlPlan({routeToken:b.routeToken,control:'CAPTURE_FRAME',action:'CLICK',taskId:'other_task_01',grantToken:consentGrant}).code,'STAGE61_SCREEN_CONSENT_SCOPE_MISMATCH');});

test('248 sustained burst of 64 observations preserves first live lease, bounds 65th',async()=>{
 const h=make(),start=()=>h.begin({originalReceiptRef:'receipt-snapshot-01'});
 const first=await start();
 for(let i=2;i<=64;i++)assert.equal((await start()).ok,true,'observation '+i);
 assert.equal((await start()).code,'STAGE61_ROUTE_STATE_CAPACITY');
 assert.equal(h.plan({routeToken:first.routeToken,action:'CLICK'}).provider,'ANDROID_WEB');
 h.discard({routeToken:first.routeToken});
 assert.equal((await start()).ok,true);
 assert.equal(h.plan({routeToken:first.routeToken,action:'CLICK'}).code,'STAGE61_ROUTE_STATE_NOT_FOUND');
});
test('248 concurrent signed reads cannot overbook a single slot',async()=>{
 const h=createStage61HostAdapter({maxStates:1,readOriginalSignedResult:async ref=>store.get(ref)});
 const results=await Promise.all(Array.from({length:5},()=>h.begin({originalReceiptRef:'receipt-snapshot-01'})));
 assert.equal(results.filter(x=>x.ok).length,1);
 assert.equal(results.filter(x=>x.code==='STAGE61_ROUTE_STATE_CAPACITY').length,4);
});
test('248 fresh signed observations of one context reclaim only idle predecessors',async()=>{
 const h=createStage61HostAdapter({maxStates:1,readOriginalSignedResult:async()=>({...store.get('receipt-snapshot-01'),ok:true,contextId:'ssc_'+'a'.repeat(32),items:[],capturedAt:Date.now(),expiresAt:Date.now()+60000})});
 const a=await h.begin({originalReceiptRef:'receipt-snapshot-01'});
 const b=await h.begin({originalReceiptRef:'receipt-snapshot-02'});
 assert.equal(a.ok,true);assert.equal(b.ok,true);
 assert.equal(h.status({routeToken:a.routeToken}).ok,false);
 assert.notEqual(a.routeToken,b.routeToken);
});
for(const action of ['TYPE','BACK','SELECT_OPEN','SELECT_PICK']){
 test('248 '+action+' binds signed Android-only scope',async()=>{
  const h=make(),b=await h.begin({originalReceiptRef:'receipt-snapshot-01'});
  const v=h.phonePayload({routeToken:b.routeToken,action,provider:'ANDROID_WEB'});
  assert.equal(v.stage61Action,action);assert.equal(v.stage61PlaywrightMobileAvailable,false);
  assert.equal(v.automaticReplay,false);assert.equal(v.replayAllowed,false);
 });
}
