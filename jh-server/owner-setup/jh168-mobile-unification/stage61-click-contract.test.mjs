import test from 'node:test';
import assert from 'node:assert/strict';
import {patchStage61MobileRuntime56} from './stage61-mobile-runtime-patch.mjs';
import {createStage61HostAdapter} from './stage61-right-pane-host-adapter.mjs';
import {STAGE61_RECEIPT_SCHEMA,STAGE61_VERSION} from './stage61-right-pane-router.mjs';
import {mobile13DurableJobPolicy} from './mobile13-action-policy.mjs';

// Exercise the generated producer, not a hand-written substitute for the five route fields.
const source=patchStage61MobileRuntime56(`import x from "x";
function token56(){}
function secureResult56(){}
function textResult(){}
function mk(){}
function waitJob(){}
function exactEnvelope56(){}
const z={string(){return {optional(){}}}};
const cuSchema56={action:z.string()};
function secureCall56(device,mcpToolName,args={}){
    if(device?.error)return Promise.resolve(textResult(device));
    const x=exactEnvelope56(device,mcpToolName,args);
    if(x.error)return Promise.resolve(textResult(x));
    const j=mk(x.type,x.payload,device.deviceId);
    return waitJob(j,x.waitMs).then(secureResult56);
  }
  let jhMobileWebCapture56=null;
  async function jhMobileWebFollow56(args,action,command){
    const bound={contextId:args.context_id,itemRef:args.target_item_ref};
    const requestId=args?.request_id;
    const payload={contextId:bound.contextId,requestId,command,targetItemRef:bound.itemRef,action};
    const result=await jhSplitScreenJob56("split_screen_session_followup",payload,
      "REVERSIBLE_WRITE","life_android_execute_computer_action",43000);
    return textResult({route:"android_right",automaticReplay:false,...result,
      ...(action==="BACK"?{browserHistoryNavigationVerified:false}:{} )});
  }
  async function jhMobileWebRead56(args={}){
    if(args.context_id!==undefined){
      const result=await jhSplitScreenJob56("split_screen_session_status",
        {contextId:args.context_id},"READ_ONLY","life_android_capture_work_window");
      return textResult({route:"android_right",automaticReplay:false,...result});
    }
    if(args.goal!==undefined&&(typeof args.goal!=="string"||args.goal.length>2000))return null;
    const payload={};
    const result=await jhSplitScreenJob56("split_screen_session_start",payload,
      "READ_ONLY","life_android_capture_work_window");
    return textResult({route:"android_right",automaticReplay:false,...result});
  }

  registerOAuthTool("life_web_navigate",{});
  registerOAuthTool("life_web_press_key",{
    title:"Supported RIGHT-pane navigation key",
    description:"Only explicit Android BACK is currently bridged. Enter, Tab, Escape, Arrow keys require verified native action contracts and never silently use server Playwright.",
    inputSchema:{key:z.string(),context_id:z.string().optional(),request_id:z.string().optional()}
  },async(args)=>{
    if(!["BACK","AndroidBack"].includes(args.key))
      return jhMobileWebReject56("MOBILE_KEY_NOT_VERIFIED",{requestedKey:args.key});
    return jhMobileWebFollow56(args,"BACK","오른쪽 화면에서 Android 뒤로 가기 1회");
  });
`);
const between=(start,end)=>{const i=source.indexOf(start), j=source.indexOf(end,i);
 assert(i>=0&&j>i);return source.slice(i,j)};
const bind=new Function('jhStage61Host56','jhStage61ContextRoute56',
 between('function jhStage61WebAction56','function jhStage61OwnerNote56')+
 between('async function jhStage61BeforeWeb56','async function jhStage61AfterAction56')+
 'return jhStage61BeforeWeb56');
const snapshot={schema:STAGE61_RECEIPT_SCHEMA,routerVersion:STAGE61_VERSION,provider:'ANDROID_WEB',
 action:'SNAPSHOT',outcome:'READ_ONLY_VERIFIED',replayAllowed:false,automaticReplay:false,
 fixedLayout:'LEFT_GPT_RIGHT_WORK',leftGptProtected:true,rightWorkVerified:true,sameDisplay:true,
 chatPackage:'com.openai.chatgpt',chatWindowId:10,chatBounds:'0,0,500,900',chatDisplayId:0,
 workPackage:'com.android.chrome',workWindowId:11,workBounds:'510,0,1000,900',workDisplayId:0,
 unifiedReceiptDigest:'a'.repeat(64),successReceipt:false,verifiedUnsupportedNoEffect:false};
const contextId='ssc_'+'a'.repeat(32);
async function produce(command='오른쪽 창 도움말 열기',override){
 const host=createStage61HostAdapter({readOriginalSignedResult:async()=>({stage61Router:snapshot,contextId,ok:true,capturedAt:Date.now()-2000,
  items:[{itemRef:'item_'+'d'.repeat(16),clickable:true}],expiresAt:Date.now()+20000})});
 const begin=await host.begin({originalReceiptRef:'receipt-snapshot-01'});
 assert.equal(begin.ok,true);
 const payload={contextId,command,action:'CLICK',requestId:'b'.repeat(32),targetItemRef:'item_'+'d'.repeat(16)};
 const before=bind(override?override(host):host,new Map([[contextId,begin.routeToken]]));
 const result=await before({context_id:contextId},payload,'CLICK',command);
 Object.assign(payload,{mcpToolName:'life_android_execute_computer_action',secureRequestedEffect:'REVERSIBLE_WRITE',
  taskDigest:'e'.repeat(64),targetDeviceDigest:'a'.repeat(64),secureInvocationExpiresAt:Date.now()+30000,
  containsCredential:false,dataClass:'NON_SENSITIVE',commandId:'d'.repeat(32)});
 return {result,payload,job:{...payload,type:'split_screen_session_followup',secureSessionId:'test-only',targetDeviceId:'fixture'}};
}
test('ordinary right web click reaches journal only, without an approval grant',async()=>{
 const {job,payload,result}=await produce();assert.equal(result.ok,true);
 const decision=mobile13DurableJobPolicy(job,payload);
 assert.equal(decision.kind,'JOURNAL',decision.code);
 assert.equal(decision.approvalGranted,false);assert.equal(decision.screenConsentGranted,false);
 assert.equal(payload.stage61PlaywrightMobileAvailable,false);assert(!('routeToken' in payload));
});
test('unexpected field, missing binding, expiry and target drift are denied',async()=>{
 const {job,payload}=await produce();
 for(const [j,p] of [[job,{...payload,extra:1}],[job,{...payload,stage61PlaywrightMobileAvailable:true}],
  [{...job,targetItemRef:'item_'+'e'.repeat(16)},payload],[{...job,secureInvocationExpiresAt:1},{...payload,secureInvocationExpiresAt:1}]]){
  assert.equal(mobile13DurableJobPolicy(j,p).kind,'DENY');
 }
 delete payload.stage61PlaywrightMobileAvailable;
 assert.equal(mobile13DurableJobPolicy(job,payload).code,'DURABLE_EXACT_MOBILE13_ACTION_SCOPE_REQUIRED');
});
test('select open and pick retain their separate contracts',async()=>{
 for(const command of ['선택 메뉴 열기','옵션 선택']){
  const {payload}=await produce(command);assert.notEqual(payload.stage61Action,'CLICK');
  assert(!Object.hasOwn(payload,'stage61PlaywrightMobileAvailable'));
 }
});
test('mixed adapter versions and conflicting declarations stop before dispatch',async()=>{
 for(const flag of [undefined,true,null]){
  const {result,payload}=await produce(undefined,h=>({...h,phonePayload(args){
   const p={...h.phonePayload(args)};
   if(flag===undefined)delete p.stage61PlaywrightMobileAvailable;else p.stage61PlaywrightMobileAvailable=flag;
   return p;
  }}));
  assert.equal(result.ok,false);assert.equal(result.automaticReplay,false);
  assert(!Object.hasOwn(payload,'stage61PlaywrightMobileAvailable'));
 }
});

// Exercise the code actually generated for right-pane requests with synthetic phone results.
function harness(){
 let i=0;
 return new Function('createStage61HostAdapter','token56',
  between('const jhStage61OriginalResult56=new Map();','function secureCall56(')+
  'return {begin:jhStage61BeginRead56,read:jhStage61ReadStatus56,before:jhStage61BeforeWeb56,after:jhStage61AfterAction56,host:jhStage61Host56}')
  (createStage61HostAdapter,()=>String(++i).padStart(24,'0'));
}
const itemRef='item_'+'d'.repeat(16);
const screen=(extra={})=>({ok:true,contextId,capturedAt:Date.now()-2000,expiresAt:Date.now()+25000,stage61Router:{...snapshot},
 items:[{itemRef,clickable:true,label:'도움말'}],...extra});
const click=(h,ref=itemRef)=>h.before({context_id:contextId},{contextId,requestId:'9'.repeat(32),targetItemRef:ref,action:'CLICK'},'CLICK','도움말');
const finish=(h,routeToken,outcome,extra={})=>h.after({ok:outcome==='VERIFIED_PASS',contextId,
 action:'CLICK',requestId:'9'.repeat(32),targetItemRef:itemRef,completedAt:Date.now()-1000,
 resultVerified:outcome==='VERIFIED_PASS',stage61Router:{...snapshot,unifiedReceiptDigest:'b'.repeat(64),action:'CLICK',outcome,successReceipt:outcome==='VERIFIED_PASS'},...extra},
 routeToken,'ANDROID_WEB','CLICK',true);
for(const [name,extra] of Object.entries({
 stale:{capturedAt:Date.now()-40000},expired:{expiresAt:Date.now()-2},missing:{items:[]},
 duplicate:{items:[{itemRef,clickable:true},{itemRef,clickable:true}]},
 disabled:{items:[{itemRef,clickable:true,enabled:false}]},hidden:{items:[{itemRef,clickable:true,visible:false}]},
 sensitive:{items:[{itemRef,clickable:true,sensitive:true}]},invalidPassword:{items:[{itemRef,clickable:true,password:"true"}]},
 credential:{items:[{itemRef,clickable:true,password:true}]},wrongApp:{packageName:'other'},wrongWindow:{windowId:99},
 wrongDisplay:{displayId:3},ambiguous:{context_id:'ssc_'+'b'.repeat(32)}
}))test('no dispatch for '+name,async()=>{
 const h=harness(); await h.begin(screen(extra));assert.equal((await click(h)).ok,false);
});
test('concurrent clicks reserve once, including repeated snapshot',async()=>{
 const h=harness();await h.begin(screen());
 const pair=await Promise.all([click(h),click(h)]);assert.equal(pair.filter(v=>v.ok).length,1);
 assert.equal((await h.begin(screen())).stage61RouterHost.ok,false);
 assert.equal((await click(h)).ok,false);
});
for(const [name,extra] of Object.entries({workWindowId:19,chatWindowId:14,workPackage:'com.example.app',workBounds:'512,0,1000,900'})){
 test('changed '+name+' closes previous route',async()=>{
 const h=harness();await h.begin(screen());await h.read(screen({stage61Router:{...snapshot,[name]:extra}}),contextId);
 assert.equal((await click(h)).ok,false);
 });
}
test('same ref with different label cannot be used',async()=>{
 const h=harness();await h.begin(screen());await h.read(screen({items:[{itemRef,clickable:true,label:'다른 항목'}]}),contextId);
 assert.equal((await click(h)).ok,false);
});
test('fresh read retains exact target',async()=>{
 const h=harness();await h.begin(screen());await h.read(screen(),contextId);assert.equal((await click(h)).ok,true);
});
for(const outcome of ['PENDING','UNKNOWN','FAILED_AFTER_EFFECT','PREPARED','PHONE_SCOPED_SITE_DISCARD']){
 test('no replay after '+outcome,async()=>{
 const h=harness();await h.begin(screen());const x=await click(h);assert(x.ok);
 const end=await finish(h,x.routeToken,outcome);assert.equal(end.stage61NextProvider,'STOP_NO_REPLAY');
 assert.equal(end.ok,false);assert.equal(end.stage61ClickReview,'HOLD_NO_REPLAY');assert.equal((await click(h)).ok,false);
 });
}
for(const code of ['DURABLE_EXACT_MOBILE13_ACTION_SCOPE_REQUIRED','OWNER_ADMISSION_BLOCKED']){
 test('never escalate '+code,async()=>{
 const h=harness();await h.begin(screen());const x=await click(h);const end=await finish(h,x.routeToken,'FAILED_NO_EFFECT',{code});
 assert.equal(end.stage61NextProvider,'STOP_NO_REPLAY');assert.equal((await click(h)).ok,false);
 });
}
test('verified click is not business completion',async()=>{
 const h=harness();await h.begin(screen());const x=await click(h);const end=await finish(h,x.routeToken,'VERIFIED_PASS');
 assert.equal(end.stage61GoalVerified,false);assert.equal(end.stage61ClickReview,'CHECK_ORIGINAL_GOAL');
 assert.equal((await click(h)).ok,false);
});
test('same-window review only for verified no effect',async()=>{
 const h=harness();await h.begin(screen());const x=await click(h);const end=await finish(h,x.routeToken,'FAILED_NO_EFFECT');
 assert.equal(end.stage61ClickReview,'REVIEW_SAME_WINDOW_ONLY');assert.equal(end.automaticReplay,false);
 assert.equal((await click(h)).ok,false);
});
test('conflicting receipt stops click',async()=>{
 const h=harness();await h.begin(screen());const x=await click(h);const end=await finish(h,x.routeToken,'VERIFIED_PASS',{resultVerified:false});
 assert.equal(end.ok,false);assert.equal(end.stage61ClickReview,'HOLD_NO_REPLAY');
});
import {reviewSameWindow} from './same-window-review.mjs';
function sample(){
 const parentRef='item_'+'f'.repeat(16),now=Date.now();
 const safe={visible:true,enabled:true,sensitive:false,intent:'OPEN_HELP',label:'도움말'};
 const before=screen({capturedAt:now-5000,documentDigest:'d'.repeat(64),items:[
  {...safe,itemRef,parentRef,bounds:[610,200,680,230]},
  {...safe,itemRef:parentRef,clickable:true,role:'button',bounds:[600,190,700,240]}]});
 const after=structuredClone(before);after.capturedAt=now-1000;after.stage61Router.unifiedReceiptDigest='b'.repeat(64);
 return {before,after,now,targetItemRef:itemRef,review:{contextId,targetItemRef:itemRef,executed:false,
  completedAt:now-2500,externalEffectVerified:false,stage61ClickReview:'REVIEW_SAME_WINDOW_ONLY',
  stage61RouterHost:{ok:true,stopped:false,recordedOutcome:'FAILED_NO_EFFECT'},stage61NextProvider:'ANDROID_COMPUTER_USE',automaticReplay:false}};
}
test('same-window help parent is a candidate only',()=>{
 const r=reviewSameWindow(sample());assert.equal(r.status,'REVIEW_HELP_PARENT');assert(!r.authorizesExecution);assert(!r.automaticReplay);
});
for(const [key,change] of Object.entries({
 login:x=>x.after.items[1].intent='LOGIN',payment:x=>x.after.items[0].intent='PAY',
 app:x=>x.after.stage61Router.workPackage='another',tab:x=>x.after.documentDigest='f'.repeat(64),
 sibling:x=>x.after.items.push({...x.after.items[0],itemRef:'item_'+'c'.repeat(16)}),
 crossing:x=>x.after.items[1].bounds[0]=100,stale:x=>x.after.capturedAt=x.before.capturedAt,
 unknown:x=>delete x.review.executed,private:x=>x.after.items[1].sensitive=true,
 context:x=>x.after.contextId='ssc_'+'b'.repeat(32),missing:x=>delete x.after.documentDigest,wrong:x=>x.review.targetItemRef='item_'+'c'.repeat(16),
 replay:x=>x.review.automaticReplay=true
}))test('hold parent for '+key,()=>{const input=sample();change(input);assert.equal(reviewSameWindow(input).status,'HOLD')});

for(const [key,extra] of Object.entries({
 request:{requestId:'7'.repeat(32)},target:{targetItemRef:'item_'+'e'.repeat(16)},missing:{action:undefined},
 stale:{completedAt:Date.now()-60000},future:{completedAt:Date.now()+60000},noTime:{completedAt:undefined},
 alias:{request_id:'f'.repeat(32)},pending:{jobStatus:'queued'}
}))test('reject unrelated successful click '+key,async()=>{
 const h=harness();await h.begin(screen());const x=await click(h);assert(x.ok)
 const end=await finish(h,x.routeToken,'VERIFIED_PASS',extra)
 assert.equal(end.ok,false);assert.equal(end.stage61RouterHost.ok,false);assert.equal((await click(h)).ok,false)
})
test('missing capture time cannot authorize click',async()=>{
 const h=harness();await h.begin(screen({capturedAt:undefined}));assert.equal((await click(h)).ok,false)
})
for(const kind of ['fresh','old','same digest','other context','race'])test('terminal evidence only '+kind,async()=>{
 const h=harness();await h.begin(screen());const x=await click(h)
 await finish(h,x.routeToken,'VERIFIED_PASS')
 const post=screen({capturedAt:Date.now()-(kind==='old'?1500:0),contextId:kind==='other context'?'ssc_'+'f'.repeat(32):contextId,
  stage61Router:{...snapshot,unifiedReceiptDigest:(kind==='same digest'?'a':'c').repeat(64)}})
 const reads=await Promise.all(Array.from({length:kind==='race'?2:1},()=>h.read(post,contextId)))
 assert.equal(reads.filter(r=>r.stage61RouterHost.ok).length,['fresh','race'].includes(kind)?1:0)
 assert.equal((await h.read(post,contextId)).stage61RouterHost.ok,false)
 assert.equal((await click(h)).ok,false)
})
