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

async function fixture(t,{initial='ready'}={}) {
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
    merchantId:'synthetic-merchant',url:'https://www.example.com/selected',profileBinding};
  queue.heartbeat(workerHash,worker);
  const first=queue.enqueue(owner,randomUUID(),openTask,workerHash,worker.hostname);
  function completeJob(claim,state='ready',extra={}) {
    at++;
    const result={sessionId:claim.task.sessionId,actionId:claim.task.actionId,merchantId:'synthetic-merchant',
      revision:(claim.task.revision??0)+1,url:openTask.url,title:'합성 작업',controls:state==='ready'?controls:[],state,
      ...(state==='needs_user'?{reason:'checkout_authentication_required',handoff:{surface:'hospital_pc_window',reason:'authentication'}}:{}),
      ...(state==='ready_for_payment'?{...payment,reason:'checkout_payment_ready'}:{}),
      ...(state==='user_control'?{...payment,reason:'checkout_user_control',handoff:{surface:'hospital_pc_window',reason:'payment'}}:{}),
      ...(state==='closed'?{url:'',title:'종료'}:{}),...extra,
      execution:{...worker,startedAt:claim.claimedAt,finishedAt:at}};
    const outcome=checkout.receiptOutcomeForState(state);
    const ack=queue.complete({operation:'complete',jobId:claim.jobId,lease:claim.lease,taskDigest:claim.taskDigest,outcome,result,
      ...(result.reason?{reason:result.reason}:{})},workerHash,worker);
    assert.equal(ack.status,outcome,JSON.stringify(ack));return result;
  }
  completeJob(queue.claim(workerHash,worker),initial);
  t.after(async()=>{broker.close();queue.close();key.fill(0);await new Promise(resolve=>server.close(resolve));rmSync(dir,{recursive:true,force:true});});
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
