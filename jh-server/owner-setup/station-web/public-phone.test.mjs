import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStationQueue} from './queue.mjs';
import {createPublicStationPhone} from './public-phone-broker.mjs';
import {createStationBridge,registerStationTools} from './bridge.mjs';
import {PUBLIC_PHONE_WORKER_PATH,normalizePublicPhoneCommand,normalizePublicPhoneOffer,normalizePublicPhoneResult} from './public-phone-contract.mjs';
import {normalizePhoneCommand} from './phone-contract.mjs';
import {z} from 'zod';

const hash=value=>createHash('sha256').update(value).digest('hex');
const task={kind:'search',query:'synthetic public information',provider:'google',limit:2};
async function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'jh-public-phone-')),key=randomBytes(32),token=randomBytes(32).toString('base64url');
  let at=Date.now();
  const worker={workerId:randomUUID(),hostname:'SYNTHETIC-PUBLIC-PC',adapter:'playwright-public-web-v1'},workerHash=hash(token);
  let registration={workerHash,...worker};
  const config={stateDir:dir,accountDigest:hash('synthetic owner'),serverOrigin:'https://station.invalid'};
  const queue=openStationQueue(config,key,{clock:()=>at});
  const broker=createPublicStationPhone({config,queueFor:()=>queue,registration:()=>registration,clock:()=>at});
  const bridge=createStationBridge({config,queueFor:()=>queue,registration:()=>registration,phoneService:()=>broker});
  const grant={owner:config.accountDigest,aud:config.serverOrigin,resource:config.serverOrigin+'/mcp',client:'synthetic-client',notebookGrant:randomUUID()};
  const meta={'openai/session':'synthetic-chat','openai/subject':'synthetic-subject'};
  queue.heartbeat(workerHash,worker);
  const first=bridge.submit({requestId:'synthetic_public_phone_'+randomUUID(),task},()=>grant,meta);
  assert.equal(first.status,'queued');
  const claim=queue.claim(workerHash,worker),offer={jobId:claim.jobId,lease:claim.lease,taskDigest:claim.taskDigest,sessionId:randomUUID(),expiresAt:at+85000};
  const server=createServer(async(req,res)=>{if(!await broker.worker(req,res))res.writeHead(404).end();});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const post=async(payload,headers={})=>{
    const r=await fetch('http://127.0.0.1:'+server.address().port+PUBLIC_PHONE_WORKER_PATH,{method:'POST',
      headers:{'content-type':'application/json',authorization:'Bearer '+token,...headers},body:JSON.stringify(payload)});
    return {http:r.status,...await r.json()};
  };
  const poll=()=>post({operation:'poll',protocol:1,worker});
  t.after(async()=>{broker.close();queue.close();key.fill(0);server.closeAllConnections();await new Promise(resolve=>server.close(resolve));rmSync(dir,{recursive:true,force:true});});
  return {dir,queue,broker,bridge,worker,workerHash,claim,offer,grant,meta,config,post,poll,get at(){return at;},advance(ms){at+=ms;},
    rotate(){registration={workerHash:hash(randomBytes(32)),...worker};},
    async publish(overrides={}){return post({operation:'offer',protocol:1,worker,...offer,...overrides});},
    async link(){assert.equal((await this.publish()).status,'offered');const link=bridge.phone({operation:'open',jobId:claim.jobId},()=>grant,meta);
      assert.equal(link.status,'phone_link_ready',JSON.stringify(link));return link;},
    status(){return bridge.status({jobId:claim.jobId},()=>grant,meta);},
    act(link,action,revision=1,requestId=randomUUID()){return broker.act(link.channelId,{requestId,revision,action});},
    frame(){return {frameId:randomBytes(32).toString('hex'),mimeType:'image/jpeg',data:Buffer.from([255,216,1,2,255,217]).toString('base64'),width:640,height:480,capturedAt:at};},
    complete(command,result,extra={}){return post({operation:'complete',protocol:1,worker,commandId:command.commandId,channelId:command.channelId,result,...extra});},
    finish(){at++;const url='https://www.google.com/search?q='+encodeURIComponent(task.query);
      return queue.complete({operation:'complete',jobId:claim.jobId,lease:claim.lease,taskDigest:claim.taskDigest,outcome:'completed',
        result:{pages:[{requestedUrl:url,url,title:'Synthetic results',text:'Synthetic result, no live search.',capturedAt:at,links:[]}],
          execution:{...worker,startedAt:claim.claimedAt,finishedAt:at}}},workerHash,worker);}
  };
}

test('same claimed Google job is offered only to its authenticated owner and original chat',async t=>{
  const f=await fixture(t),link=await f.link();
  assert.equal(f.status().status,'needs_user');assert.equal(f.status().executionStatus,'claimed');
  assert.equal(f.status().handoff.kind,'public_web');
  assert.equal(f.bridge.phone({operation:'open',jobId:f.claim.jobId},()=>null,f.meta).status,'owner_authorization_required');
  assert.equal(f.bridge.phone({operation:'open',jobId:f.claim.jobId},()=>({...f.grant,owner:'wrong'}),f.meta).status,'owner_authorization_required');
  assert.equal(f.bridge.phone({operation:'open',jobId:f.claim.jobId},()=>f.grant,{...f.meta,'openai/session':'other'}).reason,'phone_session_changed');
  assert.equal(f.bridge.phone({operation:'open',jobId:randomUUID()},()=>f.grant,f.meta).reason,'phone_session_changed');
  assert.equal(f.bridge.phone({operation:'open',jobId:f.claim.jobId},()=>f.grant,f.meta).channelId,link.channelId);
  const encoded=JSON.stringify(link)+JSON.stringify(f.status());
  assert(!encoded.includes(f.claim.lease));assert(!encoded.includes(f.workerHash));assert(!encoded.includes('frameId'));
  assert.equal(f.queue.claim(f.workerHash,f.worker).status,'idle');
});

test('offer cannot change job, lease, digest, worker or extend its original expiry',async t=>{
  const f=await fixture(t);
  for(const change of [{jobId:randomUUID()},{lease:'b'.repeat(64)},{taskDigest:'c'.repeat(64)},
    {worker:{...f.worker,workerId:randomUUID()}},{worker:{...f.worker,adapter:'playwright-assisted-checkout-v1'}},
    {expiresAt:f.claim.expiresAt},{expiresAt:f.at-1}])assert.notEqual((await f.publish(change)).status,'offered');
  assert.equal((await f.publish()).status,'offered');
  assert.equal((await f.publish()).status,'offered');
  assert.equal((await f.publish({sessionId:randomUUID()})).reason,'phone_session_changed');
  assert.equal(f.queue.publicPhoneContext(f.offer,f.workerHash,f.worker).expiresAt,f.claim.expiresAt);
});

test('phone receiver uses only the registered public adapter and rejects browser credentials',async t=>{
  const f=await fixture(t);
  const payload={operation:'poll',protocol:1,worker:f.worker};
  for(const headers of [{authorization:'Bearer '+'z'.repeat(43)},{cookie:'secret=1'},{origin:f.config.serverOrigin}])
    assert.notEqual((await f.post(payload,headers)).http,200);
  assert.equal((await f.post({...payload,worker:{...f.worker,adapter:'playwright-assisted-checkout-v1'}})).http,403);
  assert.equal((await f.post({...payload,unexpected:'input'})).http,400);
});

test('phone frame and input stay private and original task remains claimed until explicit resume',async t=>{
  const f=await fixture(t),link=await f.link(),frame=f.frame();
  await f.act(link,{kind:'frame'});let {command}=await f.poll();
  assert.equal(command.jobId,f.claim.jobId);assert.equal(command.taskDigest,f.claim.taskDigest);assert.equal(command.sessionId,f.offer.sessionId);
  assert.equal((await f.complete(command,{status:'frame',frame})).status,'accepted');
  assert.equal(f.broker.view(link.channelId).frame.frameId,frame.frameId);
  assert.equal(f.status().status,'needs_user');
  assert(!JSON.stringify(f.status()).includes(frame.data));
  assert(!readFileSync(join(f.dir,'private-station-web.sqlite')).includes(Buffer.from(frame.data)));
  await f.act(link,{kind:'resume'});({command}=await f.poll());
  assert.equal(command.action.kind,'resume');
  assert.equal((await f.complete(command,{status:'resumed'})).status,'accepted');
  assert.equal(f.status().status,'claimed');assert.equal(f.broker.view(link.channelId).status,'working');
  assert.equal(f.finish().status,'completed');assert.equal(f.status().status,'completed');
  assert.equal(f.status().jobId,f.claim.jobId);assert.equal(f.broker.view(link.channelId).status,'returned');
  assert.equal(f.queue.claim(f.workerHash,f.worker).status,'idle');
});

test('same action request and completion acknowledgement cannot replay a phone input',async t=>{
  const f=await fixture(t),link=await f.link(),frame=f.frame();
  await f.act(link,{kind:'frame'});let {command}=await f.poll();await f.complete(command,{status:'frame',frame});
  const input={requestId:randomUUID(),revision:1,action:{kind:'text',frameId:frame.frameId,text:'synthetic challenge answer'}};
  const first=await f.broker.act(link.channelId,input);
  assert.deepEqual(await f.broker.act(link.channelId,input),first);
  assert.equal((await f.broker.act(link.channelId,{...input,action:{...input.action,text:'changed'}})).status,'request_conflict');
  ({command}=await f.poll());assert.equal(command.action.text,input.action.text);
  assert.equal((await f.poll()).status,'idle');
  const result={status:'frame',frame:f.frame()};
  assert.equal((await f.complete(command,result)).status,'accepted');
  assert.equal((await f.complete(command,result)).status,'accepted');
  assert.equal((await f.poll()).status,'idle');
  assert(!readFileSync(join(f.dir,'private-station-web.sqlite')).includes(Buffer.from(input.action.text)));
});

test('Resume ACK replay requires the same live original lease and cannot revive a completed job or revoked callback',async t=>{
  for(const ending of ['completed','revoked']) {
    const f=await fixture(t),link=await f.link(),requestId=randomUUID();
    const queued=await f.act(link,{kind:'resume'},1,requestId);
    assert.deepEqual(await f.act(link,{kind:'resume'},1,requestId),queued);
    const {command}=await f.poll(),result={status:'resumed'};
    assert.equal((await f.complete(command,result)).status,'accepted');
    f.advance(25001);
    assert.equal((await f.complete(command,result)).status,'accepted');
    assert.equal((await f.poll()).status,'idle');
    if(ending==='completed')assert.equal(f.finish().status,'completed');
    else {const {expiresAt,...binding}=f.offer;await f.post({operation:'close',protocol:1,worker:f.worker,...binding});}
    assert.equal((await f.complete(command,result)).status,'command_unavailable');
    assert.equal(f.queue.claim(f.workerHash,f.worker).status,'idle');
  }
});

test('an unaccepted expired Resume receipt is not promoted by a later confirmation attempt',async t=>{
  const f=await fixture(t),link=await f.link();await f.act(link,{kind:'resume'});const {command}=await f.poll();
  f.advance(25001);assert.equal((await f.complete(command,{status:'resumed'})).status,'command_unavailable');
  assert.equal(f.status().status,'needs_user');assert.equal(f.broker.view(link.channelId).status,'outcome_unknown');
  assert.equal((await f.act(link,{kind:'resume'})).reason,'phone_outcome_unknown');
  const queued=await f.act(link,{kind:'cancel'});assert.equal(queued.status,'queued');
  assert.equal((await f.act(link,{kind:'cancel'})).status,'accepted');
  const cancelled=await f.poll();assert.equal(cancelled.command.commandId,queued.commandId);
  assert.equal((await f.complete(cancelled.command,{status:'cancelled'})).status,'accepted');
  assert.equal(f.broker.view(link.channelId).status,'closed');assert.equal((await f.poll()).status,'idle');
});

test('stale frame/revision and checkout/payment commands are refused',async t=>{
  const f=await fixture(t),link=await f.link(),frame=f.frame();
  await f.act(link,{kind:'frame'});const {command}=await f.poll();await f.complete(command,{status:'frame',frame});
  assert.equal((await f.act(link,{kind:'click',frameId:'d'.repeat(64),x:1,y:1})).reason,'phone_stale_frame');
  assert.equal((await f.act(link,{kind:'resume'},2)).reason,'phone_session_changed');
  for(const kind of ['handoff','control','payment','release','navigate'])assert.equal((await f.act(link,{kind})).reason,'phone_input_rejected');
  f.advance(10001);assert.equal((await f.act(link,{kind:'click',frameId:frame.frameId,x:1,y:1})).reason,'phone_stale_frame');
});

test('cancel is shown as pending until receiver acknowledges and clears all frame authority',async t=>{
  const f=await fixture(t),link=await f.link();
  await f.act(link,{kind:'cancel'});
  assert.equal(f.broker.view(link.channelId).status,'working');
  assert.equal((await f.act(link,{kind:'resume'})).reason,'phone_session_changed');
  const {command}=await f.poll();assert.equal(command.action.kind,'cancel');
  assert.equal((await f.complete(command,{status:'cancelled'})).status,'accepted');
  assert.equal(f.broker.view(link.channelId).status,'closed');
  assert.equal((await f.act(link,{kind:'frame'})).reason,'phone_session_changed');
  assert.equal((await f.poll()).status,'idle');
});

test('expired command with unknown input cannot resume or replay; only frame and cancel remain',async t=>{
  const f=await fixture(t),link=await f.link(),frame=f.frame();
  await f.act(link,{kind:'frame'});let {command}=await f.poll();await f.complete(command,{status:'frame',frame});
  await f.act(link,{kind:'click',frameId:frame.frameId,x:1,y:1});({command}=await f.poll());
  f.advance(25001);await f.poll();
  assert.equal(f.broker.view(link.channelId).status,'outcome_unknown');
  assert.equal((await f.act(link,{kind:'resume'})).reason,'phone_outcome_unknown');
  assert.equal((await f.complete(command,{status:'frame',frame:f.frame()})).status,'command_unavailable');
  assert.equal((await f.poll()).status,'idle');
  assert.equal((await f.act(link,{kind:'cancel'})).status,'queued');
});

test('logical receiver release is not a physical browser-cancel acknowledgement',async t=>{
  const f=await fixture(t),link=await f.link();
  const {expiresAt,...binding}=f.offer;
  const reply=await f.post({operation:'close',protocol:1,worker:f.worker,...binding});
  assert.equal(reply.status,'closed');
  assert.equal(f.broker.view(link.channelId).status,'unavailable');
  assert.equal((await f.act(link,{kind:'resume'})).reason,'phone_session_changed');
});

test('failed physical close remains unknown after receiver callback revocation',async t=>{
  const f=await fixture(t),link=await f.link();await f.act(link,{kind:'cancel'});const {command}=await f.poll();
  assert.equal((await f.complete(command,{status:'outcome_unknown',reason:'phone_outcome_unknown'})).status,'accepted');
  assert.equal(f.broker.view(link.channelId).status,'outcome_unknown');
  const {expiresAt,...binding}=f.offer;await f.post({operation:'close',protocol:1,worker:f.worker,...binding});
  assert.equal(f.broker.view(link.channelId).status,'outcome_unknown');assert(!f.broker.view(link.channelId).frame);
});

test('channel expiry and worker replacement destroy private authority without new work',async t=>{
  const f=await fixture(t),link=await f.link();
  await f.act(link,{kind:'frame'});const {command}=await f.poll();
  f.advance(85000);assert.equal(f.broker.view(link.channelId).status,'expired');
  assert.equal((await f.complete(command,{status:'frame',frame:f.frame()})).status,'command_unavailable');
  assert.equal((await f.act(link,{kind:'resume'})).reason,'phone_expired');
  assert.equal(f.queue.claim(f.workerHash,f.worker).status,'idle');
  f.rotate();assert.equal(f.broker.describe(link.channelId),null);
});

test('private reply must correlate channel, command and still-current job',async t=>{
  const f=await fixture(t),link=await f.link();await f.act(link,{kind:'frame'});const {command}=await f.poll();
  for(const extra of [{channelId:'f'.repeat(64)},{commandId:randomUUID()},{worker:{...f.worker,workerId:randomUUID()}}])
    assert.notEqual((await f.complete(command,{status:'frame',frame:f.frame()},extra)).status,'accepted');
  assert.equal(f.finish().status,'completed');
  assert.equal((await f.complete(command,{status:'frame',frame:f.frame()})).status,'command_unavailable');
  assert(!f.broker.view(link.channelId).frame);
});

test('public and checkout wire contracts reject each other and preserve original maximum expiry',async t=>{
  const f=await fixture(t),link=await f.link();await f.act(link,{kind:'frame'});const {command}=await f.poll();
  assert(normalizePublicPhoneCommand(command,f.at));assert.equal(normalizePhoneCommand(command,f.at),null);
  for(const change of [{kind:'checkout'},{profileBinding:{reviewRevision:'fake',profileDigest:'a'.repeat(64)}},
    {channelExpiresAt:f.at+600000},{action:{kind:'release'}},{action:{kind:'payment'}}])
    assert.equal(normalizePublicPhoneCommand({...command,...change},f.at),null);
  assert.equal(normalizePublicPhoneOffer({...f.offer,expiresAt:f.at+120001},f.at),null);
  assert.equal(normalizePublicPhoneResult({status:'resumed',pages:[]}),null);
  assert.equal(normalizePublicPhoneResult({status:'released'}),null);
});

test('MCP exposes metadata-only public handoff separately from checkout, with no input tool',async t=>{
  const f=await fixture(t),registered=new Map();
  registerStationTools({z,register:(name,definition,handler)=>registered.set(name,{definition,handler}),session:()=>f.grant,service:()=>f.bridge});
  assert(registered.has('jh_station_web_phone'));assert(registered.has('jh_station_phone'));
  const pub=registered.get('jh_station_web_phone'),description=pub.definition.description;
  assert.match(description,/같은 Google/);assert.match(description,/기한 연장/);assert.match(description,/자동 재실행/);
  assert.deepEqual(Object.keys(pub.definition.inputSchema).sort(),['channelId','jobId','operation']);
  const unavailable=await pub.handler({operation:'open',jobId:f.claim.jobId},{_meta:f.meta});
  assert.equal(unavailable.structuredContent.status,'unavailable');
  await f.publish();
  const linked=await pub.handler({operation:'open',jobId:f.claim.jobId},{_meta:f.meta});
  assert.equal(linked.structuredContent.status,'phone_link_ready');
  assert.equal(linked.structuredContent.jobId,f.claim.jobId);
});
