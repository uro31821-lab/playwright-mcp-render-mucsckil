import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {taskDigest} from '../station-web/contract.mjs';
import {createPublicPhoneClient,publicPhoneTransport} from './public-phone-client.mjs';

function fixture(t,{human = async () => ({status:'resumed'}),complete} = {}) {
  let now=1900000000000;
  const worker={workerId:randomUUID(),hostname:'fixture-pc',adapter:'playwright-public-web-v1'};
  const task={kind:'search',provider:'google',query:'test',limit:1};
  const job={jobId:randomUUID(),lease:'a'.repeat(64),taskDigest:taskDigest(task),worker,expiresAt:now+120000};
  const sessionId=randomUUID(),expiresAt=now+60000,posts=[],pending=[];
  let humanCalls=0,accepted=0,offerFail=false;
  const post=async input=>{
    posts.push(structuredClone(input));
    if(input.operation==='offer'){if(offerFail)throw Error('fixture');return {status:'offered',jobId:input.jobId,sessionId:input.sessionId,expiresAt:input.expiresAt};}
    if(input.operation==='poll')return pending.shift()??{status:'idle'};
    if(input.operation==='complete')return complete?complete(input):{status:'accepted',commandId:input.commandId};
    if(input.operation==='close')return {status:'closed'};
    assert.fail('unexpected operation');
  };
  const client=createPublicPhoneClient({worker,post,clock:()=>now});t.after(()=>client.close());
  const command=(overrides={})=>({protocol:1,kind:'public_web',commandId:randomUUID(),channelId:'b'.repeat(64),
    jobId:job.jobId,taskDigest:job.taskDigest,sessionId,revision:1,expiresAt:now+20000,channelExpiresAt:expiresAt,action:{kind:'resume'},...overrides});
  const offer=(options={})=>client.offer({job,sessionId,expiresAt},async(...args)=>{humanCalls++;return human(...args);},{onAccepted:()=>{accepted++;},...options});
  return {client,offer,command,posts,pending,job,sessionId,expiresAt,get humanCalls(){return humanCalls;},get accepted(){return accepted;},
    advance:ms=>{now+=ms;},failOffer:()=>{offerFail=true;}};
}

test('offered Google job uses original binding and acknowledged owner Resume only',async t=>{
  const f=fixture(t),registration=await f.offer();f.pending.push({status:'command',command:f.command()});
  assert.deepEqual(await f.client.one(),{status:'accepted'});assert.equal(f.humanCalls,1);assert.equal(f.accepted,1);
  const offer=f.posts.find(p=>p.operation==='offer');assert.equal(offer.jobId,f.job.jobId);assert.equal(offer.lease,f.job.lease);
  for(const post of f.posts.filter(p=>['poll','complete'].includes(p.operation)))assert(!Object.hasOwn(post,'lease'));
  await registration.close();await registration.close();assert.equal(f.posts.filter(p=>p.operation==='close').length,1);
});

for(const [name,override] of [['different job',()=>({jobId:randomUUID()})],['different task',()=>({taskDigest:'d'.repeat(64)})],
  ['different session',()=>({sessionId:randomUUID()})],['stale revision',()=>({revision:2})],
  ['extended expiry',f=>({channelExpiresAt:f.job.expiresAt})]])
test('private worker command refuses '+name,async t=>{
  const f=fixture(t);await f.offer();f.pending.push({status:'command',command:f.command(override(f))});
  assert.deepEqual(await f.client.one(),{status:'accepted'});assert.equal(f.humanCalls,0);
  assert.deepEqual(f.posts.at(-1).result,{status:'unavailable',reason:'phone_session_changed'});
});

for(const [kind,status] of [['resume','resumed'],['cancel','cancelled']])
test('lost '+kind+' ACK re-confirms only the original control receipt',async t=>{
  let completions=0;
  const f=fixture(t,{human:async()=>({status}),complete:input=>{
    if(++completions===1)throw Error('lost ACK');return {status:'accepted',commandId:input.commandId};
  }});await f.offer();const command=f.command({action:{kind}});f.pending.push({status:'command',command});
  assert.equal((await f.client.one()).status,'outcome_unknown');assert.equal(f.humanCalls,1);assert.equal(f.accepted,0);
  assert.equal((await f.client.one()).status,'accepted');assert.equal(f.humanCalls,1);assert.equal(f.accepted,1);
  const receipts=f.posts.filter(p=>p.operation==='complete');assert.equal(receipts.length,2);assert.deepEqual(receipts[1],receipts[0]);
  assert.equal(receipts[0].commandId,command.commandId);assert.equal(receipts[0].channelId,command.channelId);
  assert.deepEqual(receipts[0].result,{status});assert.equal(f.posts.filter(p=>p.operation==='poll').length,1);
  assert.equal((await f.client.one()).status,'idle');assert.equal(f.posts.filter(p=>p.operation==='offer').length,1);
});

test('a malformed or rejected Resume ACK never authorizes continuation',async t=>{
  let completions=0;
  const f=fixture(t,{complete:input=>++completions===1?{status:'accepted',commandId:randomUUID()}:
    {status:'command_unavailable',commandId:input.commandId}});await f.offer();f.pending.push({status:'command',command:f.command()});
  assert.equal((await f.client.one()).status,'outcome_unknown');assert.equal(f.accepted,0);
  assert.equal((await f.client.one()).status,'command_unavailable');assert.equal(f.accepted,0);assert.equal(f.humanCalls,1);
  assert.equal((await f.client.one()).status,'idle');assert.equal(completions,2);
});

for(const kind of ['frame','click','resume','cancel'])
test('lost '+kind+' observation or unknown outcome is never retransmitted',async t=>{
  const frame={frameId:'c'.repeat(64),mimeType:'image/jpeg',data:Buffer.from([255,216,1,255,217]).toString('base64'),
    width:800,height:600,capturedAt:1900000000000};
  const result=['resume','cancel'].includes(kind)?{status:'outcome_unknown',reason:'phone_outcome_unknown'}:{status:'frame',frame};
  const f=fixture(t,{human:async()=>result,complete:()=>{throw Error('lost private response');}});await f.offer();
  f.pending.push({status:'command',command:f.command({action:kind==='click'?{kind,frameId:frame.frameId,x:1,y:1}:{kind}})});
  assert.equal((await f.client.one()).status,'outcome_unknown');assert.equal(f.humanCalls,1);assert.equal(f.accepted,0);
  assert.equal((await f.client.one()).status,'idle');assert.equal(f.posts.filter(p=>p.operation==='complete').length,1);
});

for(const ending of ['expires','aborts','closes'])
test('saved Resume confirmation is discarded when the original handoff '+ending,async t=>{
  const stop=new AbortController(),f=fixture(t,{complete:()=>{throw Error('lost ACK');}}),offered=await f.offer({signal:stop.signal});
  f.pending.push({status:'command',command:f.command()});assert.equal((await f.client.one()).status,'outcome_unknown');
  if(ending==='expires')f.advance(60000);else if(ending==='aborts')stop.abort();else await offered.close();
  assert.equal((await f.client.one()).status,'idle');assert.equal(f.accepted,0);assert.equal(f.humanCalls,1);
  assert.equal(f.posts.filter(p=>p.operation==='complete').length,1);assert.equal(f.posts.filter(p=>p.operation==='offer').length,1);
});

test('an accepted receipt may be confirmed after its command deadline without rerunning the callback',async t=>{
  let completions=0;
  const f=fixture(t,{complete:input=>{if(++completions===1)throw Error('lost ACK');return {status:'accepted',commandId:input.commandId};}});
  await f.offer();f.pending.push({status:'command',command:f.command()});assert.equal((await f.client.one()).status,'outcome_unknown');
  f.advance(20001);assert.equal((await f.client.one()).status,'accepted');assert.equal(f.humanCalls,1);assert.equal(f.accepted,1);
});

test('Cancel completion settles before concurrent callback revocation and never repeats physical close',async t=>{
  let offered,closing,completions=0,physicalCloses=0;
  const f=fixture(t,{human:async()=>{physicalCloses++;closing=offered.close();return {status:'cancelled'};},
    complete:input=>{if(++completions===1)throw Error('lost Cancel ACK');return {status:'accepted',commandId:input.commandId};}});
  offered=await f.offer();f.pending.push({status:'command',command:f.command({action:{kind:'cancel'}})});
  assert.equal((await f.client.one()).status,'outcome_unknown');await closing;
  assert.equal(physicalCloses,1);assert.equal(f.humanCalls,1);
  assert.deepEqual(f.posts.map(p=>p.operation),['offer','poll','complete','complete','close']);
  assert.deepEqual(f.posts[2],f.posts[3]);assert.equal((await f.client.one()).status,'idle');
});

test('lost offer response does not re-offer or retain a local command target',async t=>{
  const f=fixture(t);f.failOffer();await assert.rejects(f.offer(),/phone_unavailable/);
  f.pending.push({status:'command',command:f.command()});await f.client.one();
  assert.equal(f.humanCalls,0);assert.equal(f.posts.filter(p=>p.operation==='offer').length,1);
});

test('expired original handoff cannot invoke a saved local human callback',async t=>{
  const f=fixture(t);await f.offer();f.advance(60001);f.pending.push({status:'command',command:f.command({channelExpiresAt:f.job.expiresAt})});
  await f.client.one();assert.equal(f.humanCalls,0);assert.equal(f.posts.at(-1).result.reason,'phone_session_changed');
});

test('checkout commands are not accepted through the public phone client',async t=>{
  const f=fixture(t);await f.offer();const command=f.command();delete command.kind;command.profileBinding={reviewRevision:'reviewed',profileDigest:'e'.repeat(64)};
  f.pending.push({status:'command',command});assert.equal((await f.client.one()).status,'unavailable');
  assert.equal(f.humanCalls,0);assert.equal(f.posts.filter(p=>p.operation==='complete').length,0);
});

test('offer cannot extend the original lease or register a checkout worker',async t=>{
  const f=fixture(t);
  await assert.rejects(f.client.offer({job:f.job,sessionId:f.sessionId,expiresAt:f.job.expiresAt},async()=>({status:'resumed'})),/phone_input_rejected/);
  assert.throws(()=>createPublicPhoneClient({worker:{...f.job.worker,adapter:'playwright-assisted-checkout-v1'},post:async()=>{}}),/phone_unavailable/);
  assert.equal(f.posts.length,0);
});

test('public private transport pins endpoint, suppresses redirects and clears transmitted private bytes',async()=>{
  const settings={stationOrigin:'https://station.example.test'},token='fixture-token';let sent;
  const post=publicPhoneTransport(settings,token,async(url,options)=>{
    assert.equal(url,'https://station.example.test/station/web/phone/worker');assert.equal(options.redirect,'error');assert.equal(options.credentials,'omit');
    assert.equal(options.headers.Authorization,'Bearer '+token);sent=options.body;
    return new Response(JSON.stringify({status:'idle'}),{headers:{'content-type':'application/json'}});
  });
  assert.deepEqual(await post({operation:'complete',result:{status:'frame',frame:{data:'private-fixture'}}}),{status:'idle'});
  assert(sent.every(value=>value===0));
  for(const stationOrigin of ['http://station.example.test','https://station.example.test/path','https://user@station.example.test'])
    assert.throws(()=>publicPhoneTransport({stationOrigin},token),/phone_unavailable/);
});
