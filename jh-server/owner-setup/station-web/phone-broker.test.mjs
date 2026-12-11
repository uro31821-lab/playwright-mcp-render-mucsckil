import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import * as checkout from '../station-checkout/contract.mjs';
import {openStationQueue} from './queue.mjs';
import {createStationPhone} from './phone-broker.mjs';
import {PHONE_WORKER_PATH,PHONE_TTL_MS,PHONE_COMMAND_MS,normalizePhoneAction,normalizePhoneCommand,normalizePhoneResult} from './phone-contract.mjs';

const digest=v=>createHash('sha256').update(v).digest('hex');
const owner=JSON.stringify(['synthetic-owner','synthetic-chat']);
const ref='r_'+'a'.repeat(32);
const profileBinding={reviewRevision:'synthetic-v1',profileDigest:'b'.repeat(64)};
const controls=[{ref,action:'select',field:'option',label:'색상',options:[{value:'blue',label:'파랑'},{value:'green',label:'초록'}]}];
const payment={summary:{merchant:'합성 상점',purpose:'합성 상품',amount:10000,currency:'KRW',selectedOptions:['파랑']},
  finalControl:{label:'결제하기',observed:true,automatable:false}};

async function fixture(t,{initial='ready',initialData={},merchantId='synthetic-merchant',
  url='https://www.example.com/selected',displayUrl=url}={}) {
  const dir=mkdtempSync(join(tmpdir(),'jh-phone-broker-')),key=randomBytes(32),token=randomBytes(32).toString('base64url');
  const workerHash=digest(token),worker={workerId:randomUUID(),hostname:'SYNTHETIC-PHONE-PC',adapter:checkout.ADAPTER};
  const config={stateDir:dir,accountDigest:'c'.repeat(64),serverOrigin:'https://phone.invalid'};
  let at=Date.now(),registration={workerHash,...worker};
  let queue=openStationQueue(config,key,{queueKind:'checkout',protocol:checkout,clock:()=>at});
  const broker=createStationPhone({config,queueFor:()=>queue,registration:()=>registration,clock:()=>at});
  const server=createServer(async(req,res)=>{if(!await broker.worker(req,res))res.writeHead(404).end();});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const post=async(payload,headers={})=>{
    const r=await fetch('http://127.0.0.1:'+server.address().port+PHONE_WORKER_PATH,{method:'POST',
      headers:{'content-type':'application/json',authorization:'Bearer '+token,...headers},body:JSON.stringify(payload)});
    return {http:r.status,...await r.json()};
  };
  const poll=(headers={})=>post({operation:'poll',protocol:1,worker},headers);
  const openTask={kind:'checkout',operation:'open',sessionId:randomUUID(),actionId:randomUUID(),
    merchantId,url,profileBinding};
  queue.heartbeat(workerHash,worker);
  const first=queue.enqueue(owner,randomUUID(),openTask,workerHash,worker.hostname);
  function completeJob(claim,state='ready',extra={},expectedStatus=checkout.receiptOutcomeForState(state)) {
    at++;
    const result={sessionId:claim.task.sessionId,actionId:claim.task.actionId,merchantId,
      revision:(claim.task.revision??0)+1,url:displayUrl,title:'합성 작업',controls:state==='ready'?controls:[],state,
      ...(state==='needs_user'?{reason:'checkout_authentication_required',handoff:{surface:'hospital_pc_window',reason:'authentication'}}:{}),
      ...(state==='ready_for_payment'?{...payment,reason:'checkout_payment_ready'}:{}),
      ...(state==='user_control'?{...payment,reason:'checkout_user_control',handoff:{surface:'hospital_pc_window',reason:'payment'}}:{}),
      ...(state==='closed'?{url:'',title:'종료'}:{}),...extra,
      execution:{...worker,startedAt:claim.claimedAt,finishedAt:at}};
    const outcome=checkout.receiptOutcomeForState(state);
    const ack=queue.complete({operation:'complete',jobId:claim.jobId,lease:claim.lease,taskDigest:claim.taskDigest,outcome,result,
      ...(result.reason?{reason:result.reason}:{})},workerHash,worker);
    assert.equal(ack.status,expectedStatus,JSON.stringify(ack));return result;
  }
  t.after(async()=>{broker.close();queue.close();key.fill(0);await new Promise(resolve=>server.close(resolve));rmSync(dir,{recursive:true,force:true});});
  completeJob(queue.claim(workerHash,worker),initial,initialData);
  return {broker,dir,post,poll,worker,workerHash,openTask,first,config,get queue(){return queue;},get at(){return at;},
    advance(ms){at+=ms;},rotate(){registration={workerHash:digest(randomBytes(32)),...worker};},
    restartQueue(){queue.close();queue=openStationQueue(config,key,{queueKind:'checkout',protocol:checkout,clock:()=>at});},
    completeJob,
    frame(){return {frameId:randomBytes(32).toString('hex'),mimeType:'image/jpeg',data:Buffer.from([255,216,1,2,3,255,217]).toString('base64'),width:390,height:844,capturedAt:at};},
    async link(){await poll();const link=broker.create(owner,first.jobId);assert.equal(link.status,'phone_link_ready',JSON.stringify(link));return link;},
    act(link,action,revision=broker.view(link.channelId).job.result.revision,requestId=randomUUID()) {
      return broker.act(link.channelId,{requestId,revision,action});
    },
    async completeCommand(command,result){return post({operation:'complete',protocol:1,worker,commandId:command.commandId,channelId:command.channelId,result});}
  };
}

test('a phone locator requires a current mobile receiver and the original conversation/job',async t=>{
  const f=await fixture(t);
  assert.equal(f.broker.create(owner,f.first.jobId).reason,'phone_receiver_update_required');
  assert.equal((await f.poll({authorization:'Bearer '+'z'.repeat(43)})).http,401);
  assert.equal((await f.poll({origin:f.config.serverOrigin})).http,400);
  assert.equal((await f.poll({cookie:'any=1'})).http,400);
  await f.poll();
  assert.equal(f.broker.create(JSON.stringify(['synthetic-owner','other-chat']),f.first.jobId).reason,'phone_session_changed');
  const link=await f.link();
  assert.equal(f.broker.create(owner,f.first.jobId).channelId,link.channelId);
  assert.equal(f.broker.summary('other-binding',link.channelId).status,'unavailable');
  assert.deepEqual(Object.keys(f.broker.describe(link.channelId)).sort(),['expiresAt','id']);
  assert.equal(JSON.stringify(link).includes(f.workerHash),false);
  assert.equal(JSON.stringify(link).includes(owner),false);
});

test('phone choice uses the same task and locks out model actions, stale choices and duplicate effects',async t=>{
  const f=await fixture(t),link=await f.link(),requestId=randomUUID();
  const input={requestId,revision:1,action:{kind:'control',ref,action:'select',value:'blue'}};
  const first=await f.broker.act(link.channelId,input);
  assert.equal(first.status,'queued');
  assert.deepEqual(await f.broker.act(link.channelId,input),first);
  assert.equal((await f.broker.act(link.channelId,{...input,action:{...input.action,value:'green'}})).status,'request_conflict');
  const blocked=f.queue.enqueue(owner,randomUUID(),{kind:'checkout',operation:'snapshot',sessionId:f.openTask.sessionId,actionId:randomUUID()},f.workerHash,f.worker.hostname);
  assert.equal(blocked.status,'phone_control_active');
  const claim=f.queue.claim(f.workerHash,f.worker);
  assert.equal(claim.jobId,first.jobId);
  assert.equal(claim.task.sessionId,f.openTask.sessionId);
  assert.equal(claim.task.value,'blue');
  f.completeJob(claim);
  assert.equal(f.broker.view(link.channelId).job.jobId,first.jobId);
  assert.equal((await f.act(link,{kind:'control',ref,action:'select',value:'green'},1)).reason,'phone_session_changed');
  assert.equal(f.queue.claim(f.workerHash,f.worker).status,'idle');
});

test('phone fences survive queue restart and cookie expiry never silently resumes automation',async t=>{
  const f=await fixture(t),link=await f.link();
  f.restartQueue();f.queue.heartbeat(f.workerHash,f.worker);
  const modelTask=()=>({kind:'checkout',operation:'snapshot',sessionId:f.openTask.sessionId,actionId:randomUUID()});
  assert.equal(f.queue.enqueue(owner,randomUUID(),modelTask(),f.workerHash,f.worker.hostname).status,'phone_control_active');
  f.advance(PHONE_TTL_MS+1);f.queue.heartbeat(f.workerHash,f.worker);
  assert.equal(f.broker.view(link.channelId).status,'expired');
  assert.equal(f.queue.enqueue(owner,randomUUID(),modelTask(),f.workerHash,f.worker.hostname).status,'phone_control_active');
  await f.poll();
  const replacement=f.broker.create(owner,f.first.jobId);
  assert.equal(replacement.status,'phone_link_ready');
  assert.notEqual(replacement.channelId,link.channelId);
});

test('private auth input crosses only the owner/receiver relay and resumes the original session',async t=>{
  const f=await fixture(t,{initial:'needs_user'}),link=await f.link();
  assert.equal((await f.act(link,{kind:'frame'})).status,'queued');
  const frameCommand=(await f.poll()).command;
  const frame=f.frame();
  assert.equal((await f.completeCommand(frameCommand,{status:'frame',frame})).status,'accepted');
  const secret='SYNTHETIC_PASSWORD_OTP_DO_NOT_PERSIST';
  const action={kind:'text',frameId:frame.frameId,text:secret};
  assert.equal((await f.act(link,action)).status,'queued');
  const input=(await f.poll()).command;
  assert.equal(input.action.text,secret);
  assert.equal((await f.poll()).status,'idle');
  assert.equal((await f.completeCommand(input,{status:'frame',frame:f.frame()})).status,'accepted');
  for(const publicValue of [f.broker.summary(owner,link.channelId),f.queue.status(owner,f.first.jobId)]) {
    assert.equal(JSON.stringify(publicValue).includes(secret),false);
    assert.equal(JSON.stringify(publicValue).includes('image/jpeg'),false);
  }
  const disk=readFileSync(join(f.dir,'private-station-checkout.sqlite'));
  assert.equal(disk.includes(Buffer.from(secret)),false);
  assert.equal(disk.includes(Buffer.from(frame.data)),false);
  assert.equal((await f.act(link,{kind:'resume'})).status,'queued');
  const release=(await f.poll()).command;
  assert.equal(release.action.kind,'release');
  assert.equal((await f.completeCommand(release,{status:'released'})).status,'accepted');
  const claim=f.queue.claim(f.workerHash,f.worker);
  assert.equal(claim.task.operation,'resume');
  assert.equal(claim.task.sessionId,f.openTask.sessionId);
  f.completeJob(claim,'ready');
  assert.equal(f.broker.view(link.channelId).status,'returned');
  assert.equal(f.broker.summary(owner,link.channelId).jobId,claim.jobId);
  assert.equal(f.queue.status(owner,f.first.jobId).phoneContinuationJobId,claim.jobId);
  f.restartQueue();f.queue.heartbeat(f.workerHash,f.worker);
  assert.equal(f.queue.status(owner,f.first.jobId).phoneContinuationJobId,claim.jobId,'continuation survives the ephemeral phone grant');
  assert.equal(f.queue.status('other-chat',f.first.jobId).phoneContinuationJobId,undefined);
  assert.equal((await f.act(link,{kind:'frame'})).reason,'phone_session_changed');
  const next=f.queue.enqueue(owner,randomUUID(),{kind:'checkout',operation:'snapshot',sessionId:f.openTask.sessionId,actionId:randomUUID()},f.workerHash,f.worker.hostname);
  assert.equal(next.status,'queued');
});

test('lost direct-input completion is uncertain and never redelivers the input',async t=>{
  const f=await fixture(t,{initial:'needs_user'}),link=await f.link();
  await f.act(link,{kind:'frame'});const frameCmd=(await f.poll()).command,frame=f.frame();
  await f.completeCommand(frameCmd,{status:'frame',frame});
  const input={kind:'text',frameId:frame.frameId,text:'synthetic-once-only'};
  await f.act(link,input);const command=(await f.poll()).command;
  f.advance(PHONE_COMMAND_MS+1);await f.poll();
  assert.equal(f.broker.view(link.channelId).status,'outcome_unknown');
  assert.equal((await f.act(link,input)).reason,'phone_outcome_unknown');
  assert.equal((await f.completeCommand(command,{status:'frame',frame:f.frame()})).status,'command_unavailable');
  assert.equal((await f.poll()).status,'idle');
  assert.equal((await f.act(link,{kind:'cancel'})).status,'queued');
  assert.equal(f.queue.claim(f.workerHash,f.worker).task.operation,'close');
});

for (const outcome of ['missing','outcome_unknown','frame']) {
  test('private input across queue restart and phone expiry, receiver reply '+outcome,async t=>{
    const manual=outcome==='outcome_unknown';
    const f=await fixture(t,{initial:manual?'ready_for_payment':'needs_user'}),link=await f.link();
    let jobId=f.first.jobId;
    if(manual) {
      const handoff=await f.act(link,{kind:'handoff'});
      assert.equal(handoff.status,'queued');
      const claim=f.queue.claim(f.workerHash,f.worker);
      assert.equal(claim.jobId,handoff.jobId);
      f.completeJob(claim,'user_control');
      jobId=claim.jobId;
    }
    async function readFrame(channel) {
      assert.equal((await f.act(channel,{kind:'frame'})).status,'queued');
      const {command}=await f.poll(),frame=f.frame();
      assert.equal(command.action.kind,'frame');
      assert.equal(command.mode,manual?'payment':'authentication');
      assert.equal((await f.completeCommand(command,{status:'frame',frame})).status,'accepted');
      assert.equal(f.broker.view(channel.channelId).frame.frameId,frame.frameId);
      return frame.frameId;
    }
    const frameId=await readFrame(link);
    const input=manual?{kind:'click',frameId,x:18,y:37}:{kind:'text',frameId,text:'synthetic-auth-once'};
    assert.equal((await f.act(link,input)).status,'queued');
    const {command}=await f.poll();
    assert.deepEqual(command.action,input);
    // Restart after dispatch and before any acknowledgement. In the missing
    // case no read or timeout callback gets to record uncertainty before expiry.
    f.restartQueue();
    if(outcome!=='missing') {
      const reply=manual?{status:'outcome_unknown',reason:'phone_outcome_unknown'}:{status:'frame',frame:f.frame()};
      assert.equal((await f.completeCommand(command,reply)).status,'accepted');
    }
    f.advance(PHONE_TTL_MS+1);
    f.restartQueue();f.queue.heartbeat(f.workerHash,f.worker);
    assert.equal((await f.poll()).status,'idle');
    const next=f.broker.create(owner,jobId);
    assert.equal(next.status,'phone_link_ready');
    assert.notEqual(next.channelId,link.channelId);
    assert.equal((await f.completeCommand(command,{status:'frame',frame:f.frame()})).status,'command_unavailable');
    const uncertain=outcome!=='frame';
    assert.equal(f.broker.view(next.channelId).status,uncertain?'outcome_unknown':'needs_user');
    assert.equal((await f.act(next,input)).reason,uncertain?'phone_outcome_unknown':'phone_stale_frame');
    const fresh=await readFrame(next);
    assert.notEqual(fresh,frameId);
    const again=await f.act(next,{...input,frameId:fresh});
    if(uncertain) {
      assert.equal(again.reason,'phone_outcome_unknown');
      assert.equal((await f.act(next,{kind:'resume'})).reason,'phone_outcome_unknown');
      assert.equal((await f.poll()).status,'idle');
    } else {
      assert.equal(again.status,'queued');
      const second=(await f.poll()).command;
      assert.equal(second.action.frameId,fresh);
      assert.equal((await f.completeCommand(second,{status:'frame',frame:f.frame()})).status,'accepted');
    }
    assert.equal((await f.act(next,{kind:'cancel'})).status,'queued');
    const close=f.queue.claim(f.workerHash,f.worker);
    assert.equal(close.task.operation,'close');
    f.completeJob(close,'closed');
  });
}

test('payment remains permanently manual and a phone resume cannot unlock or submit it',async t=>{
  const f=await fixture(t,{initial:'ready_for_payment'}),link=await f.link();
  assert.equal((await f.act(link,{kind:'handoff'})).status,'queued');
  const claim=f.queue.claim(f.workerHash,f.worker);assert.equal(claim.task.reason,'payment');
  f.completeJob(claim,'user_control');
  assert.equal(f.broker.view(link.channelId).status,'user_control');
  assert.equal((await f.act(link,{kind:'resume'})).reason,'phone_payment_manual_only');
  await f.act(link,{kind:'frame'});const cmd=(await f.poll()).command;
  assert.equal(cmd.mode,'payment');
  await f.completeCommand(cmd,{status:'frame',frame:f.frame()});
  assert.equal(f.broker.summary(owner,link.channelId).status,'user_control');
  assert.equal(f.queue.phoneRelease(owner,claim.jobId,f.workerHash,f.worker,link.channelId),false);
  assert.equal(f.queue.claim(f.workerHash,f.worker).status,'idle');
  const status=JSON.stringify(f.broker.view(link.channelId));
  assert.equal(status.includes('payment_success'),false);
  assert.equal((await f.act(link,{kind:'cancel'})).status,'queued');
  const close=f.queue.claim(f.workerHash,f.worker);assert.equal(close.task.operation,'close');
  f.completeJob(close,'closed');
});

test('phone cancellation removes an unclaimed choice rather than executing it before close',async t=>{
  const f=await fixture(t),link=await f.link();
  const choice=await f.act(link,{kind:'control',ref,action:'select',value:'green'});
  assert.equal(choice.status,'queued');
  assert.equal((await f.act(link,{kind:'cancel'},1)).status,'queued');
  assert.equal(f.queue.status(owner,choice.jobId).status,'cancelled');
  const only=f.queue.claim(f.workerHash,f.worker);assert.equal(only.task.operation,'close');
  f.completeJob(only,'closed');
  assert.equal(f.queue.claim(f.workerHash,f.worker).status,'idle');
});

test('distinct cancel taps share one queued, claimed and completed close receipt',async t=>{
  const f=await fixture(t),link=await f.link();
  const first=await f.act(link,{kind:'cancel'});
  assert.equal(first.status,'queued');
  assert.deepEqual(await f.act(link,{kind:'cancel'}),first);
  const claim=f.queue.claim(f.workerHash,f.worker);
  assert.equal(claim.jobId,first.jobId);
  assert.equal(claim.task.operation,'close');
  assert.deepEqual(await f.act(link,{kind:'cancel'}),first);
  f.completeJob(claim,'closed');
  assert.deepEqual(await f.act(link,{kind:'cancel'}),{status:'accepted',jobId:first.jobId});
  assert.equal(f.broker.view(link.channelId).job.result.state,'closed');
  assert.equal(f.queue.status(owner,f.first.jobId).phoneContinuationJobId,first.jobId);
  assert.equal(f.queue.claim(f.workerHash,f.worker).status,'idle');
});

test('changed worker, forged frame and cross-channel completion cannot acquire input authority',async t=>{
  const f=await fixture(t,{initial:'needs_user'}),link=await f.link();
  assert.equal((await f.act(link,{kind:'click',frameId:'d'.repeat(64),x:10,y:10})).reason,'phone_stale_frame');
  await f.act(link,{kind:'frame'});const command=(await f.poll()).command;
  const forged=await f.post({operation:'complete',protocol:1,worker:{...f.worker,workerId:randomUUID()},
    commandId:command.commandId,channelId:command.channelId,result:{status:'frame',frame:f.frame()}});
  assert.equal(forged.http,403);
  assert.equal((await f.completeCommand({...command,channelId:'e'.repeat(64)},{status:'frame',frame:f.frame()})).status,'command_unavailable');
  f.rotate();assert.equal(f.broker.describe(link.channelId),null);
  assert.equal((await f.completeCommand(command,{status:'frame',frame:f.frame()})).http,401);
});

// Synthetic worker receipts only. The displayed URL omits the query, as on
// the PC. The actual model must come from the original encrypted open task.
const modelCode='SM-R640NZKAKOO',displayUrl='https://www.samsung.com/sec/buds/galaxy-buds4/buy/';
const color={ref,action:'select',field:'option',label:'색상',options:[
  {value:'SM-R640NZWAKOO',label:'화이트'},{value:modelCode,label:'블랙'}]};
const review={ref:'r_'+'c'.repeat(32),action:'click',label:'주문서 확인'};
const buds={merchantId:'samsung-kr',url:displayUrl+'?modelCode='+modelCode,displayUrl,initialData:{controls:[color]}};
const summary={merchant:'삼성닷컴',purpose:'갤럭시 버즈4 프로',currency:'KRW',amount:342000,
  selectedOptions:['모델명 SM-R640NZKAKOO','색상 블랙','수량 1개','상품금액 359,000원','배송비 3,000원',
    '배송지역 제주','배송 가능','기본배송비 0원','추가배송비 3,000원','쿠폰할인 10,000원','기타할인 10,000원','할인 20,000원']};

function claimStep(f,expected) {
  const claim=f.queue.claim(f.workerHash,f.worker);
  assert.equal(claim.status,'claimed');
  assert.deepEqual(claim.task,{kind:'checkout',sessionId:f.openTask.sessionId,actionId:claim.task.actionId,...expected});
  return claim;
}
const selectBlack={operation:'action',revision:1,ref,action:'select',value:modelCode};
const handoff=revision=>({operation:'handoff',reason:'payment',revision});
const expectIdle=f=>assert.equal(f.queue.claim(f.workerHash,f.worker).status,'idle');

test('owner prepares one exact draft through private authentication, review and a manual-only payment handoff',async t=>{
  const f=await fixture(t,buds),link=await f.link(),view=()=>f.broker.view(link.channelId);
  assert.deepEqual(view().draft,{merchantId:buds.merchantId,url:buds.url,product:'갤럭시 버즈4 프로',
    modelCode,color:'블랙',quantity:1,currency:'KRW',state:'draft'});
  assert.equal(view().canPrepare,true);
  await f.poll();
  expectIdle(f);
  const requestId=randomUUID(),start=()=>f.act(link,{kind:'prepare'},1,requestId);
  const first=await start();
  assert.equal(first.status,'queued');
  assert.deepEqual(await start(),first);
  assert.notEqual((await f.act(link,{kind:'prepare'},1)).status,'queued');
  const choice=claimStep(f,selectBlack);
  assert.equal(choice.jobId,first.jobId);
  // The PC may increment once on dispatch and again on observation.
  f.completeJob(choice,'needs_user',{revision:3});
  assert.equal(view().status,'needs_user');
  assert.equal(view().preparation,'needs_user');
  assert.equal((await f.poll()).status,'idle');
  expectIdle(f);
  assert.equal((await f.act(link,{kind:'resume'})).status,'queued');
  const release=(await f.poll()).command;
  assert.equal(release.channelId,link.channelId);
  assert.equal(release.mode,'authentication');
  assert.equal(release.action.kind,'release');
  assert.equal((await f.completeCommand(release,{status:'released'})).status,'accepted');
  const resume=claimStep(f,{operation:'resume',revision:3});
  f.completeJob(resume,'ready',{controls:[{...color,ref:'r_'+'b'.repeat(32)},review]});
  assert.equal(view().status,'ready');
  assert.equal(f.broker.create(owner,f.first.jobId).channelId,link.channelId);
  assert.equal((await f.poll({authorization:'Bearer '+'z'.repeat(43)})).http,401);
  expectIdle(f);
  await f.poll();
  await f.poll();
  const order=claimStep(f,{operation:'action',action:'click',ref:review.ref,revision:4});
  f.completeJob(order,'ready_for_payment',{summary,revision:6});
  assert.deepEqual(view().job.result.summary,summary);
  expectIdle(f);
  await f.poll();
  assert.equal(view().preparation,'review_required');
  assert.equal(f.broker.summary(owner,link.channelId).preparation,'review_required');
  await f.poll();expectIdle(f);
  for(const action of [{kind:'handoff',amount:1},{kind:'frame'},{kind:'resume'},{kind:'prepare'}])
    assert.notEqual((await f.act(link,action)).status,'queued');
  expectIdle(f);
  const id=randomUUID(),accept=()=>f.act(link,{kind:'handoff'},6,id);
  const accepted=await accept();
  assert.equal(accepted.status,'queued');
  assert.deepEqual(await accept(),accepted);
  const paymentStep=claimStep(f,handoff(6));
  f.completeJob(paymentStep,'user_control',{summary});
  assert.equal(view().status,'user_control');
  assert.equal(view().preparation,'manual_payment');
  assert.equal(view().job.result.finalControl.automatable,false);
  assert.equal(f.queue.status(owner,f.first.jobId).phoneContinuationJobId,paymentStep.jobId);
  for(const kind of ['resume','prepare','handoff'])assert.notEqual((await f.act(link,{kind})).status,'queued');
  assert.equal(f.queue.phoneRelease(owner,paymentStep.jobId,f.workerHash,f.worker,link.channelId),false);
  assert.equal((await f.poll()).status,'idle');
  expectIdle(f);
});

test('an unclaimed order step expires with the phone even when the normal queue timeout is later',async t=>{
  const f=await fixture(t,buds),link=await f.link();
  f.advance(PHONE_TTL_MS-200);
  f.queue.heartbeat(f.workerHash,f.worker);
  await f.poll();
  const step=await f.act(link,{kind:'prepare'});
  assert.equal(step.status,'queued');
  f.advance(201);
  expectIdle(f);
  assert.equal(f.queue.status(owner,step.jobId).status,'expired');
  assert.equal(f.broker.view(link.channelId).status,'expired');
});

test('a different internally consistent total cannot replace the review during a payment handoff',async t=>{
  const f=await fixture(t,buds),link=await f.link();
  await f.act(link,{kind:'prepare'});
  f.completeJob(claimStep(f,selectBlack),'ready_for_payment',{summary});
  await f.poll();
  expectIdle(f);
  assert.equal((await f.act(link,{kind:'handoff'},2)).status,'queued');
  const transfer=claimStep(f,handoff(2));
  const altered={...summary,amount:343000,selectedOptions:[...summary.selectedOptions.slice(0,-2),'기타할인 9,000원','할인 19,000원']};
  f.completeJob(transfer,'user_control',{summary:altered},'evidence_unverified');
  assert.equal(f.broker.view(link.channelId).status,'working');
  expectIdle(f);
  f.completeJob(transfer,'user_control',{summary});
  assert.equal(f.broker.view(link.channelId).status,'user_control');
});

test('a draft cannot reach payment via a direct queue handoff before an owner phone exists',async t=>{
  const f=await fixture(t,{...buds,initial:'ready_for_payment',initialData:{summary}});
  const task={kind:'checkout',sessionId:f.openTask.sessionId,actionId:randomUUID(),...handoff(1)};
  assert.notEqual(f.queue.enqueue(owner,randomUUID(),task,f.workerHash,f.worker.hostname).status,'queued');
  expectIdle(f);
  const link=await f.link();
  assert.equal((await f.act(link,{kind:'handoff'})).status,'queued');
  claimStep(f,handoff(1));
});

test('draft preparation stops on a different SKU and blocks explicit payment handoff too',async t=>{
  const f=await fixture(t,buds),link=await f.link();
  assert.equal((await f.act(link,{kind:'prepare'})).status,'queued');
  const wrong={...summary,selectedOptions:['모델명 SM-R640NZWAKOO','색상 화이트',...summary.selectedOptions.slice(2)]};
  f.completeJob(claimStep(f,selectBlack),'ready_for_payment',{summary:wrong});
  await f.poll();
  assert.equal(f.broker.view(link.channelId).preparation,'selection_mismatch');
  assert.notEqual((await f.act(link,{kind:'handoff'})).status,'queued');
  await f.poll();
  expectIdle(f);
});

test('an unrecognized next control never becomes an automated click or a repeated color selection',async t=>{
  const f=await fixture(t,buds),link=await f.link();
  assert.equal((await f.act(link,{kind:'prepare'})).status,'queued');
  f.completeJob(claimStep(f,selectBlack),'ready',{controls:[{...color,ref:'r_'+'b'.repeat(32)},{...review,label:'기타'}]});
  await f.poll();
  assert.equal(f.broker.view(link.channelId).preparation,'no_safe_step');
  await f.poll();
  expectIdle(f);
});

test('a changed but matching review pauses until the owner explicitly hands off the new revision',async t=>{
  const f=await fixture(t,buds),link=await f.link();
  assert.equal((await f.act(link,{kind:'prepare'})).status,'queued');
  f.completeJob(claimStep(f,selectBlack),'ready_for_payment',{summary});
  await f.poll();
  expectIdle(f);
  assert.equal((await f.act(link,{kind:'handoff'},2)).status,'queued');
  const updated={...summary,amount:352000,selectedOptions:[...summary.selectedOptions.slice(0,-2),'기타할인 0원','할인 10,000원']};
  f.completeJob(claimStep(f,handoff(2)),'ready_for_payment',{summary:updated,reason:'checkout_review_changed'});
  await f.poll();
  assert.equal(f.broker.view(link.channelId).preparation,'review_changed');
  assert.deepEqual(f.broker.view(link.channelId).job.result.summary,updated);
  assert.notEqual((await f.act(link,{kind:'handoff'},2)).status,'queued');
  await f.poll();
  expectIdle(f);
  for(const action of [{kind:'handoff'},{kind:'handoff',confirmedRevision:2},{kind:'handoff',confirmedRevision:4},
    {kind:'handoff',confirmedRevision:'3'},{kind:'handoff',confirmedRevision:3,submit:true}])
    assert.equal((await f.act(link,action,3)).reason,'phone_input_rejected');
  expectIdle(f);
  assert.equal((await f.act(link,{kind:'handoff',confirmedRevision:3},3)).status,'queued');
  f.completeJob(claimStep(f,handoff(3)),'user_control',{summary:updated});
  assert.equal(f.broker.view(link.channelId).status,'user_control');
  await f.poll();
  expectIdle(f);
});

test('a matching draft review with a stale revision is unverified and cannot trigger handoff',async t=>{
  const f=await fixture(t,buds),link=await f.link();
  assert.equal((await f.act(link,{kind:'prepare'})).status,'queued');
  const claim=claimStep(f,selectBlack);
  f.completeJob(claim,'ready_for_payment',{summary,revision:claim.task.revision},'evidence_unverified');
  assert.equal(f.queue.status(owner,claim.jobId).status,'claimed');
  assert.notEqual((await f.act(link,{kind:'handoff'},1)).status,'queued');
  await f.poll();
  expectIdle(f);
  // An invalid receipt must not consume the lease or store its stale review.
  f.completeJob(claim,'ready_for_payment',{summary,revision:3});
  await f.poll();expectIdle(f);
  assert.equal((await f.act(link,{kind:'handoff'},3)).status,'queued');
  claimStep(f,handoff(3));
});

test('a worker failure cannot reuse an earlier ready snapshot to continue draft preparation',async t=>{
  const f=await fixture(t,buds),link=await f.link();
  assert.notEqual((await f.act(link,{kind:'prepare'},2)).status,'queued');
  expectIdle(f);
  assert.equal((await f.act(link,{kind:'prepare'})).status,'queued');
  const {jobId,lease,taskDigest}=claimStep(f,selectBlack);
  assert.equal(f.queue.complete({jobId,lease,taskDigest,outcome:'failed',reason:'execution_failed'},f.workerHash,f.worker).status,'failed');
  await f.poll();
  assert.equal(f.broker.view(link.channelId).job.status,'failed');
  assert.notEqual((await f.act(link,{kind:'prepare'},1)).status,'queued');
  await f.poll();
  expectIdle(f);
});

test('private contract has no URL, script, selector, OS shortcut or oversized text operation',()=>{
  assert.equal(normalizePhoneAction({kind:'navigate',url:'https://www.example.com/'}),null);
  assert.equal(normalizePhoneAction({kind:'click',frameId:'a'.repeat(64),x:1,y:2,selector:'#pay'}),null);
  assert.equal(normalizePhoneAction({kind:'key',frameId:'a'.repeat(64),key:'Control+L'}),null);
  assert.equal(normalizePhoneAction({kind:'text',frameId:'a'.repeat(64),text:'x'.repeat(2049)}),null);
  assert.equal(normalizePhoneResult({status:'released',password:'synthetic'}),null);
  const at=Date.now(),command={protocol:1,commandId:randomUUID(),channelId:'a'.repeat(64),sessionId:randomUUID(),
    revision:1,profileBinding,mode:'authentication',expiresAt:at+1000,channelExpiresAt:at+600000,action:{kind:'frame'}};
  assert.ok(normalizePhoneCommand(command,at));
  assert.equal(normalizePhoneCommand({...command,expiresAt:at},at),null);
  assert.equal(normalizePhoneCommand({...command,profileBinding:{...profileBinding,profileDigest:'bad'}},at),null);
});

const care={ref:'r_'+'d'.repeat(32),action:'click',label:'삼성케어플러스 신청 안 함'};
const split={ref:'r_'+'e'.repeat(32),action:'click',label:'나눠서 결제 신청 안 함'};
const choose=control=>({kind:'control',action:'click',ref:control.ref});
const clickStep=(control,revision)=>({operation:'action',revision,action:'click',ref:control.ref});
const optionalFixture=(t,items)=>fixture(t,{...buds,initialData:{controls:[...items,review]}});

test('phone choices preserve the completed color step and need another owner tap before review',async t=>{
  const f=await fixture(t,buds),link=await f.link(),view=()=>f.broker.view(link.channelId);
  await f.act(link,{kind:'prepare'});
  f.completeJob(claimStep(f,selectBlack),'ready',{controls:[color,care,review,split]});
  await f.poll();
  assert.equal(view().preparation,'owner_options');
  assert.deepEqual(view().job.result.controls,[care,split]);
  for(const bad of [choose(review),{kind:'resume'},{kind:'prepare'},{...choose(care),value:'1'}])
    assert.notEqual((await f.act(link,bad)).status,'queued');
  expectIdle(f);
  const id=randomUUID(),req=()=>f.act(link,choose(split),2,id);
  const result=await req();assert.equal(result.status,'queued');
  assert.deepEqual(await req(),result);
  assert.equal(view().preparation,'checking_options');
  assert.deepEqual(view().job.result.controls,[]);
  const refreshed={...care,ref:'r_'+'f'.repeat(32)};
  f.completeJob(claimStep(f,clickStep(split,2)),'ready',{controls:[refreshed,review,color],revision:4});
  assert.equal(view().preparation,'checking_options');
  assert.notEqual((await f.act(link,choose(refreshed))).status,'queued');
  await f.poll();
  assert.deepEqual(view().job.result.controls,[refreshed]);
  assert.deepEqual(await req(),result);
  assert.notEqual((await f.act(link,choose(care),4)).status,'queued');
  assert.notEqual((await f.act(link,choose(refreshed),2)).status,'queued');
  expectIdle(f);
  assert.equal((await f.act(link,choose(refreshed))).status,'queued');
  f.completeJob(claimStep(f,clickStep(refreshed,4)),'ready',{controls:[review,color]});
  await f.poll();await f.poll();
  assert.equal(view().preparation,'options_confirmed');
  assert.deepEqual(view().job.result.controls,[]);
  assert.equal(view().canPrepare,true);
  for(const bad of [choose(review),choose(care),{kind:'resume'},{kind:'handoff'}])
    assert.notEqual((await f.act(link,bad)).status,'queued');
  expectIdle(f);
  assert.equal((await f.act(link,{kind:'prepare'})).status,'queued');
  const last=claimStep(f,clickStep(review,5));
  f.completeJob(last,'needs_user');
  assert.equal(view().preparation,'needs_user');
  assert.equal(view().channelId,link.channelId);
  expectIdle(f);
});

test('options on the initial page hide all bypasses, wait without any automated opt-out and allow cancel',async t=>{
  const f=await optionalFixture(t,[care,split]), link=await f.link(),view=()=>f.broker.view(link.channelId);
  assert.equal(view().canPrepare,true);
  assert.deepEqual(view().job.result.controls,[]);
  for (const bad of [choose(review),choose(split),{kind:'resume'}])assert.notEqual((await f.act(link,bad)).status,'queued');
  const startId=randomUUID(),start=()=>f.act(link,{kind:'prepare'},1,startId);
  const response=await start();
  assert.equal(response.status,'accepted');
  await f.poll();assert.deepEqual(await start(),response);
  assert.equal(view().preparation,'owner_options');
  expectIdle(f);
  await f.act(link,{kind:'cancel'});
  f.completeJob(claimStep(f,{operation:'close'}),'closed');
  assert.equal(view().status,'closed');expectIdle(f);
});

test('unknown or duplicate raw labels cannot be clicked or skipped by resuming',async t=>{
  for(const items of [[{...care,label:'신청 안 함'}],[care,{...split,label:care.label}],[{...care,action:'navigate'}]]) {
    const f=await optionalFixture(t,items),link=await f.link(),view=f.broker.view(link.channelId);
    assert.equal(view.preparation,'options_blocked');assert.equal(view.canPrepare,false);
    assert.deepEqual(view.job.result.controls,[]);
    for(const a of [choose(care),choose(review),{kind:'resume'},{kind:'prepare'}])assert.notEqual((await f.act(link,a)).status,'queued');
    expectIdle(f);
  }
});

test('one owner input cannot silently resolve a second option, change the page, replay or jump to payment',async t=>{
  for(const [state,extra] of [['ready',{controls:[review]}],['ready',{controls:[care,review]}],
      ['ready',{controls:[care,split,review]}],['ready',{controls:[split,review],url:'https://www.samsung.com/sec/'}],
      ['ready',{controls:[split,review],revision:1}],['ready_for_payment',{summary}]]) {
    const f=await optionalFixture(t,[care,split]),link=await f.link();
    await f.act(link,{kind:'prepare'}); await f.act(link,choose(care));
    const click=claimStep(f,clickStep(care,1));
    if(extra.revision===1) {
      f.completeJob(click,state,extra,'evidence_unverified');
      await f.poll();
      assert.equal(f.broker.view(link.channelId).preparation,'checking_options');
      expectIdle(f);
      continue;
    }
    f.completeJob(click,state,extra);
    await f.poll();
    assert.equal(f.broker.view(link.channelId).preparation,'options_blocked');
    for(const action of [choose(review),{kind:'resume'},{kind:'prepare'},{kind:'handoff'}])
      assert.notEqual((await f.act(link,action)).status,'queued');
    expectIdle(f);
  }
});

test('delivery proof is mandatory on every path and unsafe lines stay out of ordinary status',async t=>{
  const lines=summary.selectedOptions;
  const variants=[
    ['delivery_unverified',[...lines.slice(0,5),lines[11]]],
    ['delivery_unverified',lines.with(5,'배송지역 제주 SYNTHETIC_PRIVATE_STREET')],
    ['delivery_unavailable',lines.with(6,'배송 불가')],
    ['amount_mismatch',lines.with(8,'추가배송비 0원')],
    ['amount_mismatch',lines.with(9,'쿠폰할인 20,000원')],
    ['selection_mismatch',lines.with(2,'수량 2개')],
  ];
  for (const [reason,selectedOptions] of variants) {
    const f=await fixture(t,buds),link=await f.link();
    await f.act(link,{kind:'prepare'});
    const step=claimStep(f,selectBlack);
    f.completeJob(step,'ready_for_payment',{summary:{...summary,selectedOptions}});
    for(let i=0;i<2;i++) {
      assert.equal(f.broker.view(link.channelId).preparation,reason);
      assert.equal(f.broker.summary(owner,link.channelId).preparation,reason);
      const status=f.queue.status(owner,step.jobId);
      assert.equal(status.reviewStatus,reason);assert.equal(status.result,undefined);
      assert.equal(JSON.stringify(status).includes('SYNTHETIC_PRIVATE_STREET'),false);
      await f.poll();expectIdle(f);
    }
    for(const kind of ['handoff','frame','resume','prepare'])assert.notEqual((await f.act(link,{kind})).status,'queued');
    // Even a caller with the exact phone lock cannot bypass queue validation.
    const task={kind:'checkout',sessionId:f.openTask.sessionId,actionId:randomUUID(),...handoff(2)};
    assert.equal(f.queue.enqueue(owner,randomUUID(),task,f.workerHash,f.worker.hostname,undefined,link.channelId).status,
      'checkout_selection_mismatch');
    expectIdle(f);
    assert.equal((await f.act(link,{kind:'cancel'})).status,'queued');
    f.completeJob(claimStep(f,{operation:'close'}),'closed');
  }
});

test('different shipping and coupon allocation at the same total cannot replace a phone review',async t=>{
  const f=await fixture(t,{...buds,initial:'ready_for_payment',initialData:{summary}}),link=await f.link();
  const revised={...summary,selectedOptions:summary.selectedOptions.with(4,'배송비 4,000원').with(8,'추가배송비 4,000원')
    .with(9,'쿠폰할인 11,000원').with(11,'할인 21,000원')};
  assert.equal(f.broker.view(link.channelId).preparation,'review_required');
  assert.equal((await f.act(link,{kind:'handoff',confirmedRevision:1},1)).reason,'phone_input_rejected');
  await f.act(link,{kind:'handoff'});
  const hand=claimStep(f,handoff(1));
  f.completeJob(hand,'user_control',{summary:revised},'evidence_unverified');
  f.completeJob(hand,'ready_for_payment',{summary:revised,reason:'checkout_review_changed'});
  await f.poll();expectIdle(f);
  assert.equal(f.broker.view(link.channelId).preparation,'review_changed');
  assert.notEqual((await f.act(link,{kind:'handoff'},1)).status,'queued');
  assert.equal((await f.act(link,{kind:'handoff'},2)).reason,'phone_input_rejected');
  assert.equal((await f.act(link,{kind:'handoff',confirmedRevision:1},2)).reason,'phone_input_rejected');
  await f.poll();expectIdle(f);
  const id=randomUUID(),accept=()=>f.act(link,{kind:'handoff',confirmedRevision:2},2,id);
  const accepted=await accept();
  assert.equal(accepted.status,'queued');
  assert.deepEqual(await accept(),accepted);
  assert.equal((await f.act(link,{kind:'handoff',confirmedRevision:2},2)).status,'busy');
  f.completeJob(claimStep(f,handoff(2)),'user_control',{summary:revised});
  assert.equal(f.broker.view(link.channelId).preparation,'manual_payment');
});

test('explicit review just before the next worker poll never depends on automatic handoff',async t=>{
  const f=await fixture(t,buds),link=await f.link();
  await f.act(link,{kind:'prepare'});
  const step=claimStep(f,selectBlack);
  f.completeJob(step,'ready_for_payment',{summary});
  assert.deepEqual(f.queue.status(owner,step.jobId).result.summary,summary);
  assert.equal(f.broker.view(link.channelId).preparation,'review_required');
  assert.equal((await f.act(link,{kind:'handoff'},2)).status,'queued');
  await f.poll();
  f.completeJob(claimStep(f,handoff(2)),'user_control',{summary});
  await f.poll();expectIdle(f);
  assert.equal(f.broker.view(link.channelId).preparation,'manual_payment');
});

/** JH2 T04-03: both receiver loss and revision mismatch must be injected
 * together, then checked separately. Only the existing loopback fixture and
 * synthetic receipts are used; no physical receiver or external site. */
test('JH2 T04-03 disconnected receiver and wrong revision never dispatch or silently replay',async t=>{
  const f=await fixture(t),link=await f.link();
  const first=await f.act(link,{kind:'control',ref,action:'select',value:'blue'},1);
  assert.equal(first.status,'queued');
  const claim=f.queue.claim(f.workerHash,f.worker);
  assert.equal(claim.jobId,first.jobId);
  f.completeJob(claim);
  assert.equal(f.broker.view(link.channelId).job.result.revision,2);
  f.advance(60000);
  assert.equal(f.queue.ready(f.workerHash,f.worker.hostname),false);
  assert.equal(f.broker.view(link.channelId).status,'worker_unavailable');
  const action={kind:'control',ref,action:'select',value:'green'};
  const wrong=await f.act(link,action,3);
  assert.equal(wrong.status,'unavailable');
  assert.equal(wrong.reason,'phone_session_changed');
  const offline=await f.act(link,action,2);
  assert.equal(offline.status,'unavailable');
  assert.equal(offline.reason,'phone_receiver_update_required');
  assert.equal(f.broker.view(link.channelId).job.jobId,first.jobId);
  assert.equal(f.queue.claim(f.workerHash,f.worker).status,'idle');
  // Reconnection is not approval and must not enqueue a blocked selection.
  const poll=await f.poll();
  assert.equal(poll.status,'idle');
  assert.equal(f.broker.view(link.channelId).job.result.revision,2);
  assert.equal((await f.act(link,action,3)).reason,'phone_session_changed');
  assert.equal(f.queue.claim(f.workerHash,f.worker).status,'idle');
  // Positive control: a new, explicit action with the current revision can
  // be accepted once in this isolated queue, with no actual browser action.
  const fresh=await f.act(link,action,2);
  assert.equal(fresh.status,'queued');
  assert.notEqual(fresh.jobId,first.jobId);
  const accepted=f.queue.claim(f.workerHash,f.worker);
  assert.equal(accepted.jobId,fresh.jobId);
  assert.equal(accepted.task.sessionId,f.openTask.sessionId);
  assert.equal(accepted.task.revision,2);
  assert.equal(f.queue.claim(f.workerHash,f.worker).status,'idle');
  f.completeJob(accepted);
  assert.equal(f.broker.view(link.channelId).job.result.revision,3);
});
