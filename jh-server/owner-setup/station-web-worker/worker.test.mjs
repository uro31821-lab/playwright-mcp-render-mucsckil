import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {acquireLock,credential,digest,localSettings,openOutbox,privateDirectory,reserve} from './local.mjs';
import {recoverOutbox,runOne,safeReason,transport,validatedClaim,watch,watchReceiver} from './worker.mjs';
import {openReceiverHealth,HEARTBEAT_INTERVAL_MS} from './receiver-health.mjs';
import {taskDigest} from '../station-web/contract.mjs';
import {createPhoneClient} from './phone-client.mjs';

function fixture(t) {
  const state=mkdtempSync(join(tmpdir(),'jh-station-web-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const dir=join(state,'worker');privateDirectory(dir);
  const now=1900000000000,task={kind:'read',urls:['https://www.koreanair.com/']};
  const settings={dir,stationOrigin:'https://station.example.test',worker:{workerId:randomUUID(),hostname:'HOSPITAL-PC',adapter:'playwright-public-web-v1'}};
  const token='X'.repeat(43),outbox=openOutbox(settings,token);
  t.after(()=>outbox.close());
  const job={status:'claimed',jobId:randomUUID(),lease:'b'.repeat(64),task,taskDigest:taskDigest(task),
    worker:settings.worker,claimedAt:now-100,expiresAt:now+119900};
  const page={requestedUrl:task.urls[0],url:task.urls[0],title:'Official page',text:'Observed public text',capturedAt:now,links:[]};
  return {state,settings,token,outbox,now,task,job,page};
}

test('general worker configuration is independent of NotebookLM login and has a stable local identity',t=>{
  const {state}=fixture(t),file=join(state,'settings.json');
  writeFileSync(file,JSON.stringify({stateDirectory:state,stationOrigin:'https://station.example.test'}));
  const first=localSettings(file),second=localSettings(file);
  assert.equal(first.worker.workerId,second.worker.workerId);
  assert.equal(first.browserChannel,'chrome');
  assert.equal(first.headless,true);
  assert.equal(first.ownerEmail,undefined);
  assert.throws(()=>{writeFileSync(file,JSON.stringify({stateDirectory:state,stationOrigin:'https://station.example.test/path'}));localSettings(file);},/invalid_station_origin/);
});

test('the credential is dedicated to its own directory and configured origin',t=>{
  const {settings}=fixture(t);
  const token=credential(settings,true);
  assert.equal(token,credential(settings,true));
  assert.match(digest(token),/^[a-f0-9]{64}$/);
  assert.throws(()=>credential({...settings,stationOrigin:'https://other.example.test'}),/credential_origin_mismatch/);
});

test('one active receiver is enforced and only a proven exited PID is reclaimed',t=>{
  const {settings}=fixture(t);
  const release=acquireLock(settings.dir,{pid:123,alive:()=>true});
  assert.throws(()=>acquireLock(settings.dir,{alive:()=>true}),/worker_already_running/);
  release();
  writeFileSync(join(settings.dir,'receiver.lock'),JSON.stringify({pid:456,nonce:'stale'}),{mode:0o600});
  acquireLock(settings.dir,{alive:()=>false})();
  assert.equal(readdirSync(settings.dir).includes('receiver.lock'),false);
});

test('concurrent processes cannot replace another receiver while recovering a stale PID lock',{timeout:15000},async t=>{
  const f=fixture(t),start=join(f.state,'start'),finish=join(f.state,'finish');
  writeFileSync(join(f.settings.dir,'receiver.lock'),JSON.stringify({pid:900000000,nonce:'old'}),{mode:0o600});
  const moduleUrl=new URL('./local.mjs',import.meta.url).href;
  const source=`import {existsSync} from 'node:fs';import {setTimeout as pause} from 'node:timers/promises';
    import {acquireLock} from ${JSON.stringify(moduleUrl)};
    console.log('ready');while(!existsSync(process.argv[2]))await pause(5);
    let release;try{release=acquireLock(process.argv[1]);console.log('acquired');}
    catch(error){console.log('blocked');}
    if(release){while(!existsSync(process.argv[3]))await pause(5);release();}`;
  const children=Array.from({length:6},()=>{
    const child=spawn(process.execPath,['--input-type=module','-e',source,f.settings.dir,start,finish],{stdio:['ignore','pipe','pipe']});
    const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
    const closed=once(child,'close');
    t.after(()=>{if(child.exitCode===null)child.kill();});
    return {child,lines,closed};
  });
  const ready=await Promise.all(children.map(async child=>(await child.lines.next()).value));
  assert.deepEqual(ready,Array(6).fill('ready'));
  writeFileSync(start,'go');
  const decisions=await Promise.all(children.map(async child=>(await child.lines.next()).value));
  assert.equal(decisions.filter(value=>value==='acquired').length,1);
  assert.equal(decisions.filter(value=>value==='blocked').length,5);
  writeFileSync(finish,'stop');
  const closed=await Promise.all(children.map(child=>child.closed));
  assert.equal(closed.every(([code])=>code===0),true);
});

test('forged or expired assignments never reach the browser',async t=>{
  const f=fixture(t);let calls=0;
  for(const mutation of [
    {taskDigest:'a'.repeat(64)}, {worker:{...f.settings.worker,hostname:'OTHER-PC'}},
    {lease:'bad'}, {expiresAt:f.now}, {claimedAt:f.now+31000},
    {task:{kind:'read',urls:['http://127.0.0.1/']}}
  ]) {
    await assert.rejects(runOne({...f,clock:()=>f.now,post:async()=>({...f.job,...mutation}),run:async()=>{calls++;}}),/invalid_job/);
  }
  assert.equal(calls,0);
  assert.equal(f.outbox.list().length,0);
});

test('a completed receipt is encrypted before delivery and a lost reply never repeats browser work',async t=>{
  const f=fixture(t);let runs=0,claimed=0,completed=0,firstReceipt;
  const post=async body=>{
    if(body.operation==='claim'){claimed++;return f.job;}
    completed++;
    assert.equal(f.outbox.list().length,1);
    firstReceipt=JSON.stringify(body);
    throw Error('worker_response_unavailable');
  };
  await assert.rejects(runOne({...f,clock:()=>f.now,post,run:async()=>{runs++;return {pages:[f.page]};}}),/worker_response_unavailable/);
  const files=readdirSync(join(f.settings.dir,'outbox'));
  const stored=readFileSync(join(f.settings.dir,'outbox',files[0]));
  assert.equal(stored.includes(Buffer.from(f.page.text)),false);
  assert.equal(stored.includes(Buffer.from(f.job.lease)),false);
  const reopened=openOutbox(f.settings,f.token);t.after(()=>reopened.close());
  const reply=await runOne({...f,outbox:reopened,clock:()=>f.now,run:async()=>{runs++;},post:async body=>{
    assert.equal(body.operation,'complete');assert.equal(JSON.stringify(body),firstReceipt);return {status:'completed',jobId:body.jobId,taskDigest:body.taskDigest};
  }});
  assert.equal(reply.status,'receipts_recovered');
  assert.equal(runs,1);assert.equal(claimed,1);assert.equal(completed,1);assert.equal(reopened.list().length,0);
});

test('an unrelated acknowledgement cannot erase the encrypted execution receipt',async t=>{
  const f=fixture(t);let runs=0;
  await assert.rejects(runOne({...f,clock:()=>f.now,run:async()=>{runs++;return {pages:[f.page]};},
    post:async body=>body.operation==='claim'?f.job:{status:'completed',jobId:randomUUID(),taskDigest:body.taskDigest}}),/completion_unconfirmed/);
  assert.equal(runs,1);assert.equal(f.outbox.list().length,1);
  await assert.rejects(watch({poll:()=>runOne({...f,clock:()=>f.now,run:async()=>{runs++;},
    post:async()=>({status:'receipt_conflict'})}),delay:async()=>assert.fail('permanent rejection must stop'),maxPolls:2}),/receipt_conflict/);
  assert.equal(runs,1);assert.equal(f.outbox.list().length,1);
});

test('explicit evidence rejection stops recovery without discarding the original receipt',async t=>{
  const f=fixture(t);
  await assert.rejects(watch({poll:()=>runOne({...f,clock:()=>f.now,run:async()=>({pages:[f.page]}),
    post:async body=>body.operation==='claim'?f.job:{status:'evidence_unverified'}}),
    delay:async()=>assert.fail('permanent rejection must stop'),maxPolls:2}),/receipt_evidence_unverified/);
  assert.equal(f.outbox.list().length,1);
});

test('bound expiry acknowledgements retire a preserved receipt without rerunning its browser work',async t=>{
  for(const status of ['outcome_unknown','result_expired']) {
    const f=fixture(t);
    f.outbox.save({version:1,jobId:f.job.jobId,phase:'receipt',receipt:{operation:'complete',jobId:f.job.jobId,lease:f.job.lease,
      taskDigest:f.job.taskDigest,outcome:'failed',reason:'web_timeout'}});
    let runs=0;
    const reply=await runOne({...f,run:async()=>{runs++;},post:async body=>{
      assert.equal(body.operation,'complete');return {status,jobId:body.jobId,taskDigest:body.taskDigest};
    }});
    assert.equal(reply.status,'receipts_recovered');assert.equal(reply.results[0].status,status);assert.equal(runs,0);
    assert.equal(f.outbox.list().length,0);
  }
});

test('an interrupted reservation is reported unknown without executing again',async t=>{
  const f=fixture(t);reserve(f.settings.dir,f.job.jobId);
  f.outbox.save({version:1,jobId:f.job.jobId,phase:'reserved',claim:{jobId:f.job.jobId,lease:f.job.lease,taskDigest:f.job.taskDigest,
    worker:f.job.worker,expiresAt:f.job.expiresAt}});
  let calls=0;
  const response=await runOne({...f,clock:()=>f.now,post:async receipt=>{
    assert.equal(receipt.outcome,'outcome_unknown');assert.equal(receipt.reason,'execution_interrupted');return {status:'outcome_unknown',jobId:receipt.jobId,taskDigest:receipt.taskDigest};
  },run:async()=>{calls++;}});
  assert.equal(response.status,'receipts_recovered');assert.equal(calls,0);
});

test('a repeated server assignment cannot reuse the completed browser execution',async t=>{
  const f=fixture(t);reserve(f.settings.dir,f.job.jobId);let count=0;
  const response=await runOne({...f,clock:()=>f.now,post:async body=>body.operation==='claim'?f.job:{status:body.outcome,jobId:body.jobId,taskDigest:body.taskDigest},
    run:async()=>{count++;return {pages:[f.page]};}});
  assert.equal(response.status,'outcome_unknown');assert.equal(response.reason,'duplicate_job');assert.equal(count,0);
});

test('login and CAPTCHA pause as needs_user and arbitrary error details never reach receipts',async t=>{
  for(const [reason,outcome,safe] of [['web_authentication_required','needs_user','web_authentication_required'],
    ['web_challenge_required','needs_user','web_challenge_required'],['password=SECRET','failed','verification_incomplete']]) {
    const f=fixture(t);let receipt;
    const result=await runOne({...f,clock:()=>f.now,post:async body=>{
      if(body.operation==='claim')return f.job;receipt=body;return {status:body.outcome,jobId:body.jobId,taskDigest:body.taskDigest};
    },run:async()=>{throw Error(reason);}});
    assert.equal(result.status,outcome);assert.equal(receipt.reason,safe);assert.equal(JSON.stringify(receipt).includes('SECRET'),false);
  }
});

test('unexpected result provenance is rejected before it can be marked complete',async t=>{
  const f=fixture(t);let receipt;
  const reply=await runOne({...f,clock:()=>f.now,post:async body=>body.operation==='claim'?f.job:(receipt=body,{status:body.outcome,jobId:body.jobId,taskDigest:body.taskDigest}),
    run:async()=>({pages:[{...f.page,url:'https://www.agoda.com/'}]})});
  assert.equal(reply.status,'failed');assert.equal(receipt.reason,'web_result_unverified');assert.equal(receipt.result,undefined);
});

test('corrupted encrypted recovery state fails closed before claiming another job',async t=>{
  const f=fixture(t);f.outbox.save({version:1,jobId:f.job.jobId,phase:'reserved',claim:{jobId:f.job.jobId}});
  const file=join(f.settings.dir,'outbox',f.job.jobId+'.local');const bytes=readFileSync(file);bytes[15]^=1;writeFileSync(file,bytes);
  let posted=0;
  await assert.rejects(recoverOutbox({outbox:f.outbox,post:async()=>{posted++;}}),/outbox_unavailable/);
  assert.equal(posted,0);
});

test('transport uses one origin, no redirect or cookies, bounded input and immediate authentication failure',async t=>{
  const f=fixture(t);let seen;
  const post=transport(f.settings,f.token,async(url,options)=>{seen={url,options};return new Response('{"status":"idle"}',{headers:{'content-type':'application/json'}});});
  assert.deepEqual(await post({operation:'claim',worker:f.settings.worker}),{status:'idle'});
  assert.equal(seen.url,'https://station.example.test/station/web/worker');assert.equal(seen.options.redirect,'error');assert.equal(seen.options.credentials,'omit');
  assert.equal(seen.options.headers.Authorization,'Bearer '+f.token);
  for(const code of [401,403])await assert.rejects(transport(f.settings,f.token,async()=>new Response('',{status:code}))({operation:'claim'}),/server_unauthorized/);
  await assert.rejects(transport(f.settings,f.token,async()=>new Response('x'.repeat(400000),{headers:{'content-type':'application/json'}}))({operation:'claim'}),/worker_response_unavailable/);
});

test('watch stops on authentication rejection and backs off without exposing remote errors',async()=>{
  let calls=0;
  await assert.rejects(watch({poll:async()=>{calls++;throw Error('server_unauthorized');},delay:async()=>assert.fail('must not wait'),maxPolls:3}),/server_unauthorized/);
  assert.equal(calls,1);
  const waits=[],reports=[];
  await watch({poll:async()=>{throw Error('network secret token');},delay:async ms=>waits.push(ms),report:value=>reports.push(value),maxPolls:5});
  assert.deepEqual(waits,[5000,10000,20000,30000]);assert.equal(reports[0].reason,'verification_incomplete');
  assert.equal(safeReason(Error('private content')),'verification_incomplete');
});

test('a completed failure receipt for unavailable browser policy pauses the receiver before another claim',async()=>{
  let calls=0;
  await assert.rejects(watch({poll:async()=>{calls++;return {status:'failed',reason:'browser_policy_unavailable'};},
    delay:async()=>assert.fail('unsafe browser policy must stop'),maxPolls:3}),/browser_policy_unavailable/);
  assert.equal(calls,1);
});

function manualDelay() {
  const pending=[],consumers=[];
  return {
    delay:(ms,_value,{signal}={})=>new Promise((resolve,reject)=>{
      const cleanup=()=>signal?.removeEventListener('abort',aborted);
      const aborted=()=>{cleanup();reject(Error('interrupted'));};
      if(signal?.aborted)return aborted();
      signal?.addEventListener('abort',aborted,{once:true});
      const item={ms,release(){cleanup();resolve();}};
      const consume=consumers.shift();if(consume)consume(item);else pending.push(item);
    }),
    next:()=>pending.length?Promise.resolve(pending.shift()):new Promise(resolve=>consumers.push(resolve))
  };
}

test('heartbeats continue while a browser task is pending and publish working phase without executing again',
  {timeout:5000},async t=>{
    const f=fixture(t),health=openReceiverHealth(f.settings.dir,{clock:()=>f.now}),waits=manualDelay();
    const browser=Promise.withResolvers(),started=Promise.withResolvers(),sent=[];let executions=0,completions=0;
    const stop=new AbortController();t.after(()=>stop.abort());
    const post=async body=>{
      if(body.operation==='heartbeat'){sent.push(body);return {status:'ready',worker:f.settings.worker};}
      if(body.operation==='claim')return f.job;
      completions++;return {status:body.outcome,jobId:body.jobId,taskDigest:body.taskDigest};
    };
    const result=watchReceiver({settings:f.settings,post,health,signal:stop.signal,once:true,heartbeatDelay:waits.delay,
      poll:options=>runOne({...f,clock:()=>f.now,post,...options,run:async()=>{
        executions++;started.resolve();return browser.promise;
      }})});
    await started.promise;
    for(let n=0;n<3;n++) {
      const pending=await waits.next();assert.equal(pending.ms,HEARTBEAT_INTERVAL_MS);pending.release();
      // Waiting for the next scheduled beat proves the previous request ended.
      // The task remains blocked until all these independent beats are checked.
      await Promise.resolve();
    }
    const pending=await waits.next();
    assert.equal(sent.length,4);assert.equal(sent[1].health.phase,'working');assert.equal(sent[3].health.phase,'working');
    assert.equal(completions,0);assert.equal(executions,1);
    browser.resolve({pages:[f.page]});
    assert.equal((await result).status,'completed');
    assert.equal(completions,1);assert.equal(f.outbox.list().length,0);
    assert.equal(sent.at(-1).health.phase,'stopping');
    assert.equal(JSON.parse(readFileSync(join(f.settings.dir,'receiver-health.local'),'utf8')).phase,'stopping');
    assert.equal(pending.ms,HEARTBEAT_INTERVAL_MS);
  });

test('permanent heartbeat rejection cancels the active task and preserves its unknown receipt without replay',
  {timeout:5000},async t=>{
    const f=fixture(t),health=openReceiverHealth(f.settings.dir,{clock:()=>f.now}),waits=manualDelay();
    const started=Promise.withResolvers();let beats=0,executions=0,claims=0;
    const post=async body=>{
      if(body.operation==='heartbeat') {
        if(++beats>1)throw Error('server_unauthorized');
        return {status:'ready',worker:f.settings.worker};
      }
      if(body.operation==='claim'){claims++;return f.job;}
      throw Error('server_unauthorized');
    };
    const result=watchReceiver({settings:f.settings,post,health,once:true,heartbeatDelay:waits.delay,
      poll:options=>runOne({...f,clock:()=>f.now,post,...options,run:async(_task,{signal})=>{
        executions++;started.resolve();
        return new Promise((_resolve,reject)=>{
          if(signal.aborted)reject(Error('web_cancelled'));
          else signal.addEventListener('abort',()=>reject(Error('web_cancelled')),{once:true});
        });
      }})});
    const rejected=assert.rejects(result,/server_unauthorized/);
    await started.promise;(await waits.next()).release();await rejected;
    assert.equal(beats,2);assert.equal(claims,1);assert.equal(executions,1);
    const record=f.outbox.list()[0];assert.equal(record.phase,'receipt');assert.equal(record.receipt.outcome,'outcome_unknown');
    const saved=JSON.parse(readFileSync(join(f.settings.dir,'receiver-health.local'),'utf8'));
    assert.equal(saved.phase,'paused');assert.equal(saved.reason,'server_unauthorized');
    await runOne({...f,clock:()=>f.now,run:async()=>{executions++;},post:async body=>{
      assert.deepEqual(body,record.receipt);return {status:'outcome_unknown',jobId:body.jobId,taskDigest:body.taskDigest};
    }});
    assert.equal(executions,1);assert.equal(f.outbox.list().length,0);
  });

test('phone input runs beside receiver heartbeats and shutdown waits for its aborted cleanup', {timeout:5000}, async t=>{
  const f=fixture(t),health=openReceiverHealth(f.settings.dir,{clock:()=>f.now}),waits=manualDelay();
  const entered=Promise.withResolvers(),aborted=Promise.withResolvers(),finish=Promise.withResolvers(),task=Promise.withResolvers();
  const stop=new AbortController(),beats=[];let phonePolls=0,phoneInputs=0,completions=0,claims=0,finished=false;
  t.after(()=>{stop.abort();finish.resolve();task.resolve({status:'idle'});});
  const phoneClient=createPhoneClient({worker:{...f.settings.worker,adapter:'playwright-assisted-checkout-v1'},clock:()=>f.now,
    post:async body=>{
      if(body.operation==='complete'){completions++;return {status:'accepted',commandId:body.commandId};}
      phonePolls++;
      return {status:'command',command:{protocol:1,commandId:randomUUID(),channelId:'a'.repeat(64),
        sessionId:randomUUID(),revision:1,profileBinding:{reviewRevision:'synthetic-v1',profileDigest:'b'.repeat(64)},
        mode:'authentication',expiresAt:f.now+20000,channelExpiresAt:f.now+60000,
        action:{kind:'text',frameId:'c'.repeat(64),text:'SYNTHETIC_PRIVATE_PHONE_INPUT'}}};
    },human:async(_command,{signal})=>{
      phoneInputs++;entered.resolve();
      signal.addEventListener('abort',()=>aborted.resolve(),{once:true});
      await finish.promise;finished=true;return {status:'unavailable',reason:'phone_cancelled'};
    }});
  const result=watchReceiver({settings:f.settings,health,signal:stop.signal,once:true,heartbeatDelay:waits.delay,phoneClient,
    post:async body=>{beats.push(body);return {status:'ready',worker:f.settings.worker};},
    poll:async options=>{claims++;options.onPhase('working');return task.promise;}});
  await entered.promise;(await waits.next()).release();await waits.next();
  assert.equal(beats.length,2);assert.equal(beats[1].health.phase,'working');
  assert.equal(claims,1);assert.equal(phonePolls,1);assert.equal(phoneInputs,1);
  let settled=false;result.then(()=>{settled=true;});task.resolve({status:'idle'});
  await aborted.promise;assert.equal(settled,false);assert.equal(finished,false);
  finish.resolve();assert.deepEqual(await result,{status:'idle'});
  assert.equal(finished,true);assert.equal(completions,0);
  assert.equal(JSON.stringify(beats).includes('SYNTHETIC_PRIVATE_PHONE_INPUT'),false);
  assert.equal(health.snapshot().phase,'stopping');
});

test('cancellation received with a claim records uncertainty before any browser execution',async t=>{
  const f=fixture(t),controller=new AbortController();let executions=0;
  const result=await runOne({...f,clock:()=>f.now,signal:controller.signal,run:async()=>{executions++;return {pages:[f.page]};},
    post:async body=>{
      if(body.operation==='claim'){controller.abort();return f.job;}
      assert.equal(body.outcome,'outcome_unknown');return {status:body.outcome,jobId:body.jobId,taskDigest:body.taskDigest};
    }});
  assert.equal(executions,0);assert.equal(result.status,'outcome_unknown');assert.equal(result.reason,'web_cancelled');
});

test('Windows delivery entry is ASCII CRLF and does not weaken PowerShell policy or ask for admin',()=>{
  const base=new URL('.',import.meta.url);
  const cmd=readFileSync(new URL('실행.cmd',base));
  assert.equal([...cmd].some(byte=>byte>127),false);
  assert.equal(cmd.toString('ascii').replace(/\r\n/g,'').includes('\n'),false);
  assert.match(cmd.toString('ascii'),/data\\station-web-worker\\install\.mjs/);
  assert.doesNotMatch(cmd.toString('ascii'),/-File\s|ExecutionPolicy|Invoke-Expression/);
  const source=readFileSync(new URL('install.mjs',base),'utf8');
  assert.doesNotMatch(source,/Set-ExecutionPolicy|ExecutionPolicy\s+Bypass|RunLevel\s+Highest|Verb\s+RunAs/);
  assert.match(source,/--setup/);assert.match(source,/setup_complete/);
  assert.doesNotMatch(source,/Share RESULT\.txt|JH_STATION_WORKER_TOKEN_SHA256=/);
});

test('Windows DPAPI stores a nonplaintext credential and decrypts only for its configured origin',
  {skip:process.platform!=='win32'},t=>{
    const f=fixture(t),token=credential(f.settings,true);
    const stored=readFileSync(join(f.settings.dir,'credential.local'),'utf8');
    assert.equal(stored.includes(token),false);
    assert.equal(stored.includes(f.settings.stationOrigin),false);
    assert.equal(credential(f.settings),token);
    assert.throws(()=>credential({...f.settings,stationOrigin:'https://different.example.test'}),/credential_origin_mismatch/);
  });
