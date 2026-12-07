import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {openSetupJournal,openOutbox,privateDirectory} from './local.mjs';
import {runOne} from './worker.mjs';
import {INSTALLATION_TASK,openOwnerBrowser,runEnrollment,runInstallationCheck,runSetup,setupTransport,validatedVerificationUrl} from './setup-client.mjs';
import {taskDigest} from '../station-web/contract.mjs';

function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'jh-station-setup-'));privateDirectory(dir);
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const settings={dir,stationOrigin:'https://station.example.test',worker:{workerId:randomUUID(),hostname:'HOSPITAL-PC',adapter:'playwright-public-web-v1'}};
  const token='K'.repeat(43),journal=openSetupJournal(settings,token),outbox=openOutbox(settings,token);
  t.after(()=>{journal.close();outbox.close();});
  let now=1900000000000;
  const id='a'.repeat(64),pending={status:'pending',requestId:id,verificationUrl:settings.stationOrigin+'/station/web/setup/approve?id='+id,
    expiresAt:now+600000,pollIntervalMs:1500,worker:settings.worker};
  return {dir,settings,token,journal,outbox,pending,clock:()=>now,advance:ms=>{now+=ms;},delay:async ms=>{now+=ms;}};
}
const registered=f=>({status:'registered',worker:f.settings.worker});

test('one setup session opens the exact owner page and runs the real worker receipt path before success',async t=>{
  const f=fixture(t);let opened=0,enrollmentCalls=0,executed=0,state='queued',receipt,claim;
  const jobId=randomUUID(),digest=taskDigest(INSTALLATION_TASK),events=[];
  const workerPost=async body=>{
    if(body.operation==='heartbeat')return {status:'ready',worker:f.settings.worker};
    if(body.operation==='claim') {
      if(state!=='queued')return {status:'idle'};
      state='claimed';claim={status:'claimed',jobId,lease:'b'.repeat(64),task:INSTALLATION_TASK,taskDigest:digest,
        worker:f.settings.worker,claimedAt:f.clock(),expiresAt:f.clock()+120000};return claim;
    }
    receipt=body;state=body.outcome;return {status:state,jobId,taskDigest:digest};
  };
  const result=await runSetup({...f,report:event=>events.push(event),enrollmentPost:async body=>{
    enrollmentCalls++;return body.operation==='start'?f.pending:registered(f);
  },openBrowser:async url=>{opened++;assert.equal(url,f.pending.verificationUrl);},workerPost,
    verifyPost:async body=>({status:state,jobId,taskDigest:digest,worker:f.settings.worker,...(body.operation==='status'&&receipt?.result?{result:receipt.result}:{})}),
    pollWorker:options=>runOne({...f,...options,post:workerPost,run:async()=>{
      executed++;return {pages:[{requestedUrl:'https://www.google.com/',url:'https://www.google.com/',title:'Google',text:'Observed public homepage',capturedAt:f.clock(),links:[]}]};
    }})});
  assert.equal(result.status,'setup_complete');assert.equal(opened,1);assert.equal(executed,1);assert.equal(enrollmentCalls,2);
  assert.equal(result.verification.chatgptConversationVerified,false);
  assert.equal(events.at(-1).code,'verification_complete');
  assert.equal(JSON.stringify(result).includes('Observed public homepage'),false);
  assert.equal(f.journal.read().verification.jobId,jobId);
});

test('a foreign or expanded approval URL never opens a browser',async t=>{
  for(const change of [
    {verificationUrl:'https://evil.example/setup'},
    {verificationUrl:'https://station.example.test/elsewhere?id='+'a'.repeat(64)},
    {verificationUrl:'https://station.example.test/station/web/setup/approve?id='+'a'.repeat(64)+'&next=https://evil.example'},
    {verificationUrl:'https://station.example.test/station/web/setup/approve?id='+'b'.repeat(64)},
    {verificationUrl:'http://station.example.test/station/web/setup/approve?id='+'a'.repeat(64)}
  ]) {
    const f=fixture(t);let opened=0;
    await assert.rejects(runEnrollment({...f,post:async()=>({...f.pending,...change}),openBrowser:async()=>{opened++;}}),/setup_response_unavailable/);
    assert.equal(opened,0);
  }
});

test('resuming encrypted pending enrollment polls the same request without another start',async t=>{
  const f=fixture(t);f.journal.save({version:1,enrollment:{requestId:f.pending.requestId,expiresAt:f.pending.expiresAt,pollIntervalMs:1500}});
  const stored=readFileSync(join(f.dir,'setup.local'));
  assert.equal(stored.includes(Buffer.from(f.pending.requestId)),false);
  assert.equal(stored.includes(Buffer.from(f.token)),false);
  let called;
  const result=await runEnrollment({...f,post:async body=>{called=body;return registered(f);},openBrowser:async()=>assert.fail('already registered')});
  assert.equal(result.status,'registered');assert.deepEqual(called,{operation:'poll',requestId:f.pending.requestId});
  assert.equal(f.journal.read().enrollment,undefined);
});

test('an ambiguous start retries the same credential-bound request and opens one approval page',async t=>{
  const f=fixture(t);const calls=[];let opened=0;
  const result=await runEnrollment({...f,post:async body=>{
    calls.push(structuredClone(body));
    if(calls.length===1)throw Error('setup_transport_unavailable');
    return body.operation==='start'?f.pending:registered(f);
  },openBrowser:async()=>{opened++;}});
  assert.equal(result.status,'registered');assert.deepEqual(calls[0],calls[1]);assert.equal(opened,1);
});

test('cancellation only cancels the same pending enrollment and preserves a completed registration',async t=>{
  for(const lateRegistered of [false,true]) {
    const f=fixture(t),controller=new AbortController(),calls=[];
    await assert.rejects(runEnrollment({...f,signal:controller.signal,post:async body=>{
      calls.push(body);
      if(body.operation==='cancel')return lateRegistered?registered(f):{status:'cancelled',requestId:f.pending.requestId};
      return f.pending;
    },openBrowser:async()=>controller.abort(),delay:async()=>{throw Error('aborted');}}),/setup_cancelled/);
    assert.deepEqual(calls.at(-1),{operation:'cancel',requestId:f.pending.requestId});
    assert.equal(f.journal.read().enrollment,undefined);
  }
});

test('an owner approval at the local expiry boundary is recovered by a final authenticated poll',async t=>{
  const f=fixture(t);const pending={...f.pending,expiresAt:f.clock()+1500};let polls=0;
  const result=await runEnrollment({...f,post:async body=>{if(body.operation==='start')return pending;polls++;return registered(f);},openBrowser:async()=>{}});
  assert.equal(result.status,'registered');assert.equal(polls,1);
});

test('a lost verification begin response reuses its persisted request and does not invent a new task',async t=>{
  const f=fixture(t),id=randomUUID(),calls=[];let phase='queued',claim;
  const request=async body=>{
    calls.push(body);
    if(body.operation==='begin'&&calls.length===1)throw Error('setup_transport_unavailable');
    if(body.operation==='begin')return {status:'queued',jobId:id,taskDigest:taskDigest(INSTALLATION_TASK),worker:f.settings.worker};
    return {status:phase,jobId:id,taskDigest:taskDigest(INSTALLATION_TASK),worker:f.settings.worker,...(phase==='completed'?{result:{pages:[{
      requestedUrl:'https://www.google.com/',url:'https://www.google.com/',title:'Google',text:'Homepage',capturedAt:claim.claimedAt,links:[]}],
      execution:{...f.settings.worker,startedAt:claim.claimedAt,finishedAt:claim.claimedAt}}}:{})};
  };
  await runInstallationCheck({...f,post:request,pollWorker:async({onClaim})=>{
    claim={jobId:id,taskDigest:taskDigest(INSTALLATION_TASK),claimedAt:f.clock(),expiresAt:f.clock()+120000};
    onClaim(claim);phase='completed';
  }});
  assert.equal(calls[0].requestId,calls[1].requestId);
  assert.equal(f.journal.read().verification.requestId,calls[0].requestId);
});

test('a claimed verification with failed result cannot create setup_complete',async t=>{
  const f=fixture(t),id=randomUUID();
  await assert.rejects(runInstallationCheck({...f,post:async body=>({status:body.operation==='begin'?'queued':'failed',
    jobId:id,taskDigest:taskDigest(INSTALLATION_TASK),worker:f.settings.worker}),pollWorker:async()=>assert.fail('must not execute failed job')}),/setup_verification_failed/);
});

test('a worker-less expired result reuses only a previously validated same-job local receipt',async t=>{
  const f=fixture(t),id=randomUUID(),digest=taskDigest(INSTALLATION_TASK),at=f.clock()-3700000;
  const record={requestId:'original-request-12345',jobId:id,taskDigest:digest,claimedAt:at,expiresAt:at+120000,completedAt:at+1000,
    result:{pages:[{requestedUrl:'https://www.google.com/',url:'https://www.google.com/',title:'Google',text:'Observed homepage',capturedAt:at+500,links:[]}],
      execution:{...f.settings.worker,startedAt:at,finishedAt:at+1000}}};
  f.journal.save({version:1,verification:record});
  const result=await runInstallationCheck({...f,post:async()=>({status:'result_expired',jobId:id,taskDigest:digest,outcome:'completed'}),
    pollWorker:async()=>assert.fail('never repeat completed browser work')});
  assert.equal(result.status,'verified');assert.equal(result.source,'retained_local_web_receipt');assert.equal(result.verifiedAt,record.completedAt);
});

test('setup transport sends credentials only to its exact nonredirecting origin',async t=>{
  const f=fixture(t);let seen;
  const post=setupTransport(f.settings,f.token,'/station/web/setup',async(url,options)=>{
    seen={url,options};return new Response(JSON.stringify(registered(f)),{headers:{'content-type':'application/json'}});
  });
  await post({operation:'start',worker:f.settings.worker});
  assert.equal(seen.url,f.settings.stationOrigin+'/station/web/setup');assert.equal(seen.options.redirect,'error');assert.equal(seen.options.credentials,'omit');
  assert.equal(seen.options.headers.Authorization,'Bearer '+f.token);
  assert.throws(()=>setupTransport(f.settings,f.token,'https://evil.example/'),/invalid_setup_request/);
  await assert.rejects(setupTransport(f.settings,f.token,'/station/web/setup',async()=>new Response('{"status":"registration_conflict"}',{
    status:409,headers:{'content-type':'application/json'}}))({operation:'start'}),/registration_conflict/);
});

test('default-browser launch uses a fixed trusted Windows command and URL stdin without policy changes',t=>{
  const f=fixture(t);let seen;
  const url=validatedVerificationUrl(f.settings,f.pending);
  openOwnerBrowser(url,{platform:'win32',environment:{SystemRoot:'C:\\Windows'},spawn:(file,args,options)=>{seen={file,args,options};return {status:0};}});
  assert.match(seen.file,/powershell\.exe$/);assert.equal(seen.options.input,url);
  assert.equal(seen.args.includes(url),false);assert.equal(seen.args.join(' ').includes('ExecutionPolicy'),false);
});
