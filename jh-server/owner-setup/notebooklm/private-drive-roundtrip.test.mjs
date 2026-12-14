import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync,rmSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {Readable} from 'node:stream';
import {openNotebookQueue,hash,DRIVE_TRANSPORT,driveSource} from './queue.mjs';
import {createNotebookBridge} from './bridge.mjs';
import {bindPrivateDriveTransport} from '../notebooklm-worker/drive-handoff.mjs';
import {runOne,observeWorkerReady} from '../notebooklm-worker/worker.mjs';

const bytes=Buffer.from('%PDF-1.4\nSynthetic test evidence only.\n%%EOF');
const original='Synthetic test evidence only.';
const source={fileId:'synthetic-drive-id',fileName:'Fixture.pdf',byteLength:bytes.length,sha256:hash(bytes)};
const notebook={url:'https://notebook.google.com/notebook/00000000-0000-4000-8000-000000000001?authuser=1',title:'Synthetic private notebook'};
const question='What is the fixture evidence?';
const worker=hash('synthetic-worker-secret');
const account='owner@example.test';
const config={accountDigest:'synthetic-owner',serverOrigin:'https://issuer.invalid'};
const claims={owner:config.accountDigest,aud:config.serverOrigin,resource:config.serverOrigin+'/mcp',
  client:'synthetic-client',notebookGrant:'synthetic-grant'};
const chat={'openai/session':'synthetic-chat','openai/subject':'synthetic-subject'};
const otherChat={...chat,'openai/session':'other-chat'};
function fixture(t){
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'private-drive-roundtrip-')));
  let now=100000,fetches=0;
  const q=openNotebookQueue({...config,stateDir:dir},randomBytes(32),{clock:()=>now});
  t.after(()=>{q.close();rmSync(dir,{recursive:true,force:true});});
  const bridge=createNotebookBridge({config,queueFor:()=>q,workerHash:()=>worker,fetchOriginal:async()=>{
    fetches++;throw Error('Unexpected original URL fetch');
  }});
  return {q,bridge,dir,advance:ms=>{now+=ms;},fetches:()=>fetches,
    submit:(input={source,notebook,question},session=()=>claims,metadata=chat)=>bridge.submitDrive(input,session,metadata),
    status:(jobId,metadata=chat,session=()=>claims)=>bridge.status({jobId},session,metadata),
    post:async msg=>{
      if(msg.operation==='ready_poll')return q.observeReady(worker,msg.transport);
      if(msg.operation==='claim')return q.claim(worker,msg.transport);
      if(msg.operation==='complete')return q.complete(msg,worker);
      throw Error('Unexpected worker operation');
    }
  };
}
function provider({differentOwner=false,shared=false,changed=false,changedPermission=false,wrongBytes=false,extraPermission=false,nextPage=false,badHash=false,notPdf=false}={}){
  const calls=[];let metaCount=0,permissionCount=0;
  const drive={
    about:{get:async(args,opts)=>{calls.push('account');assert.equal(opts.maxRedirects,0);
      return {data:{user:{emailAddress:differentOwner?'other@example.test':account,me:true}}};}},
    files:{get:async(args,opts)=>{
      assert.equal(args.fileId,source.fileId);assert.equal(opts.maxRedirects,0);
      if(args.alt==='media'){
        calls.push('media');assert.equal(opts.responseType,'stream');
        return {data:Readable.from([wrongBytes?Buffer.alloc(bytes.length,1):notPdf?Buffer.alloc(bytes.length,2):Buffer.from(bytes)])};
      }
      calls.push('metadata');metaCount++;
      return {data:{id:source.fileId,name:source.fileName,mimeType:'application/pdf',size:String(bytes.length),
        sha256Checksum:badHash?'a'.repeat(64):source.sha256,md5Checksum:createHash('md5').update(bytes).digest('hex'),
        version:changed&&metaCount>1?'2':'1',trashed:false,shared,ownedByMe:true,
        owners:[{emailAddress:account,me:true}],capabilities:{canDownload:true}}};
    }},
    permissions:{list:async(args,opts)=>{
      calls.push('permissions');permissionCount++;assert.equal(args.fileId,source.fileId);assert.equal(opts.maxRedirects,0);
      return {data:{...(nextPage?{nextPageToken:'unexpected'}:{}),
        permissions:[{type:'user',role:'owner',emailAddress:account},
          ...(extraPermission||(changedPermission&&permissionCount>1)?[{type:'anyone',role:'reader'}]:[])]}};
    }}
  };
  return {drive,calls};
}
const settings=f=>({dir:f.dir,ownerEmail:account,notebookUrl:notebook.url,notebookTitle:notebook.title});
const completed=(job,answer=original)=>({outcome:'completed',notebookUrl:notebook.url,notebookTitle:notebook.title,
  question:job.question,sourceTitle:job.fileName,sourceSha256:job.sha256,ownerMatched:true,restricted:true,
  answer,citations:[{title:job.fileName,quote:original}]});

function deferred(){
  let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};
}
async function pendingMediaRun(t,media){
  const f=fixture(t),p=provider(),get=p.drive.files.get,started=deferred();
  const state={media:0,effects:0,extracts:0,signal:null};
  p.drive.files.get=(args,opts)=>{
    if(args.alt!=='media')return get(args,opts);
    p.calls.push('media');state.media++;state.signal=opts.signal;
    assert.equal(opts.timeout,20000);assert.equal(opts.retry,false);assert.equal(opts.maxRedirects,0);
    assert.equal(opts.responseType,'stream');started.resolve();return media(opts);
  };
  const post=bindPrivateDriveTransport({post:f.post,drive:p.drive,settings:settings(f)});
  await observeWorkerReady(post);const request=await f.submit();await observeWorkerReady(post);
  const running=runOne({settings:settings(f),post,ready:async()=>{},
    extract:()=>{state.extracts++;return original;},run:job=>{state.effects++;return completed(job);}});
  return {f,p,state,request,running,started:started.promise};
}
async function assertTimedOut(c){
  assert.equal((await c.running).status,'unverified');
  assert.equal(c.state.signal.aborted,true);
  assert.equal(c.state.extracts,0);assert.equal(c.state.effects,0);assert.equal(c.state.media,1);
  const receipt=c.f.status(c.request.jobId);
  assert.equal(receipt.status,'unverified');assert.equal(receipt.reason,'drive_read_unavailable');
  assert.equal(receipt.sourceVerified,false);assert.equal(Object.hasOwn(receipt,'answer'),false);
  const again=await c.f.submit();assert.equal(again.jobId,c.request.jobId);assert.equal(again.status,'unverified');
  assert.equal(c.state.media,1);assert.equal(c.f.fetches(),0);
}

test('old worker cannot queue or claim a Drive descriptor; exact authenticated chat and source required',async t=>{
  const f=fixture(t);
  assert.equal((await f.submit(undefined,()=>null)).status,'owner_authorization_required');
  assert.equal((await f.submit(undefined,()=>claims,{})).status,'chat_session_required');
  assert.equal((await f.submit()).status,'drive_receiver_not_ready');
  assert.equal(f.q.observeReady(worker).status,'idle');
  assert.equal((await f.submit()).status,'drive_receiver_not_ready');
  for(const bad of [{...source,fileId:'https://drive.google.com/file/d/a/view'},{...source,fileName:'../Fixture.pdf'},
    {...source,byteLength:0},{...source,sha256:'abc'},{...source,download_url:'https://unknown.invalid'}]){
    assert.equal(driveSource(bad),null);assert.equal((await f.submit({source:bad,notebook,question})).status,'invalid_drive_request');
  }
  assert.equal(f.q.observeReady(worker,DRIVE_TRANSPORT).status,'idle');
  const request=await f.submit();assert.equal(request.status,'queued');
  assert.deepEqual(await f.submit(),request);
  assert.equal((await f.submit({source:{...source,sha256:'a'.repeat(64)},notebook,question})).status,'drive_source_changed');
  assert.equal((await f.submit(undefined,()=>claims,otherChat)).status,'not_available_for_this_session');
  assert.equal(f.status(request.jobId,otherChat).status,'job_unavailable');
  assert.deepEqual(f.q.claim(worker),{status:'idle'});
  assert.equal(f.q.claim(worker,DRIVE_TRANSPORT).status,'drive_receiver_not_ready');
  assert.equal(f.q.observeReady(worker,DRIVE_TRANSPORT).status,'work_available');
  const assigned=f.q.claim(worker,DRIVE_TRANSPORT);
  assert.equal(assigned.jobId,request.jobId);assert.deepEqual(assigned.driveSource,source);
  assert.equal(Object.hasOwn(assigned,'pdfBase64'),false);
  assert.equal(f.q.observeReady(worker,DRIVE_TRANSPORT).status,'reconciliation_required');
  assert.equal(f.q.claim(worker,DRIVE_TRANSPORT).status,'drive_receiver_not_ready');
  assert.equal(f.q.complete({jobId:assigned.jobId,lease:assigned.lease,...completed(assigned)},worker).status,'evidence_unverified');
  assert.equal(f.fetches(),0);
});

test('official Drive adapter streams original bytes once into existing worker, and only the original chat receives verified answer and citations',async t=>{
  const f=fixture(t),p=provider(),post=bindPrivateDriveTransport({post:f.post,drive:p.drive,settings:settings(f)});
  assert.equal(await observeWorkerReady(post),'idle');
  const request=await f.submit();assert.equal(request.status,'queued');
  assert.equal(await observeWorkerReady(post),'work_available');
  let effects=0;
  const result=await runOne({settings:settings(f),post,ready:async()=>{},extract:async b=>{
    assert.deepEqual(b,bytes);return original;
  },run:async(job,b,extracted)=>{
    effects++;assert.equal(job.jobId,request.jobId);assert.deepEqual(b,bytes);assert.equal(extracted,original);
    return completed(job);
  }});
  assert.equal(result.status,'completed');
  assert.equal(effects,1);assert.equal(p.calls.filter(x=>x==='media').length,1);
  assert.equal(p.calls.filter(x=>x==='metadata').length,2);assert.equal(p.calls.filter(x=>x==='permissions').length,2);
  const receipt=f.status(request.jobId);
  assert.equal(receipt.status,'completed');assert.equal(receipt.answer,original);
  assert.deepEqual(receipt.citations,[{title:source.fileName,quote:original}]);
  assert.equal(receipt.sourceTransport,'private_drive');assert.equal(receipt.sourceVerified,true);
  assert.equal(f.status(request.jobId,otherChat).status,'job_unavailable');
  assert.equal((await f.submit()).jobId,request.jobId);
  assert.equal(await observeWorkerReady(post),'idle');
  assert.equal(f.fetches(),0);
});

test('private Drive metadata, complete permissions, bytes and post-read revision checks fail closed',async t=>{
  for(const flags of [{shared:true},{badHash:true},{extraPermission:true},{nextPage:true},{wrongBytes:true},{changed:true},{changedPermission:true}]){
    const f=fixture(t),p=provider(flags),post=bindPrivateDriveTransport({post:f.post,drive:p.drive,settings:settings(f)});
    assert.equal(await observeWorkerReady(post),'idle');
    const request=await f.submit();assert.equal(request.status,'queued');
    assert.equal(await observeWorkerReady(post),'work_available');
    const result=await runOne({settings:settings(f),post,ready:async()=>{},
      extract:()=>assert.fail('Rejected source must not be extracted'),run:()=>assert.fail('Rejected source must not reach NotebookLM')});
    assert.equal(result.status,'unverified');
    const receipt=f.status(request.jobId);
    assert.equal(receipt.status,'unverified');assert.equal(receipt.sourceVerified,false);
    assert.match(receipt.reason,/^drive_(owner|metadata|bytes)_unverified$/);
    assert.equal(Object.hasOwn(receipt,'answer'),false);
    assert.equal((await f.submit()).status,'unverified');
    assert.equal(p.calls.filter(x=>x==='media').length,flags.shared||flags.badHash||flags.extraPermission||flags.nextPage?0:1);
  }
  const f=fixture(t),p=provider({differentOwner:true}),post=bindPrivateDriveTransport({post:f.post,drive:p.drive,settings:settings(f)});
  assert.equal(await observeWorkerReady(post),'idle');
  assert.equal((await f.submit()).status,'drive_receiver_not_ready');
  assert.deepEqual(p.calls,['account']);
});

test('Drive and attachment transports share semantic dedupe and expiration, while a lost receipt never repeats a source effect',async t=>{
  const f=fixture(t),p=provider(),receipts=[];let lose=true,effects=0;
  const post=bindPrivateDriveTransport({settings:settings(f),drive:p.drive,post:async msg=>{
    const response=await f.post(msg);
    if(msg.operation==='complete'){receipts.push(structuredClone(msg));if(lose){lose=false;throw Error('Synthetic lost ACK');}}
    return response;
  }});
  await observeWorkerReady(post);
  const request=await f.submit();
  const binding=JSON.stringify([JSON.stringify([claims.owner,claims.client,claims.resource,claims.notebookGrant]),chat['openai/session'],chat['openai/subject']]);
  assert.equal(f.q.enqueue(binding,{fileName:source.fileName},notebook,question,bytes,'legacy-file-id',worker).jobId,request.jobId);
  await observeWorkerReady(post);
  const result=await runOne({settings:settings(f),post,ready:async()=>{},extract:()=>original,run:async job=>{
    effects++;return completed(job);
  }});
  assert.equal(result.status,'completed');assert.equal(effects,1);
  assert.equal(receipts.length,2);assert.deepEqual(receipts[0],receipts[1]);
  assert.equal(p.calls.filter(x=>x==='media').length,1);
  f.advance(3600001);f.q.observeReady(worker,DRIVE_TRANSPORT);
  assert.equal((await f.submit()).status,'request_expired');
  assert.equal(f.q.enqueue(binding,{fileName:source.fileName},notebook,question,bytes,'another-legacy-id',worker).status,'request_expired');
});

test('a fixed total read deadline cancels Node and WHATWG media streams stalled after response headers',async t=>{
  for(const kind of ['node','whatwg'])await t.test(kind,async t=>{
    t.mock.timers.enable({apis:['setTimeout']});
    const waiting=deferred(),chunk=Buffer.from(bytes.subarray(0,8));let reads=0,cancelled=false;
    let body;
    if(kind==='node'){
      body=new Readable({read(){}});body.push(chunk);
      const iterate=body[Symbol.asyncIterator].bind(body);
      body[Symbol.asyncIterator]=()=>{
        const original=iterate();return {next(){const result=original.next();if(++reads===2)waiting.resolve();return result;}};
      };
    }else{
      body=new ReadableStream({start(controller){controller.enqueue(chunk);},cancel(){cancelled=true;}});
      const getReader=body.getReader.bind(body);
      body.getReader=()=>{
        const original=getReader();return {
          read(){const result=original.read();if(++reads===2)waiting.resolve();return result;},
          cancel:()=>original.cancel(),releaseLock:()=>original.releaseLock()
        };
      };
    }
    const c=await pendingMediaRun(t,()=>({data:body}));await waiting.promise;
    assert.equal(chunk.every(value=>value===0),true);
    t.mock.timers.tick(120001);
    await assertTimedOut(c);
    assert.equal(kind==='node'?body.destroyed:cancelled,true);
    assert.equal(c.p.calls.filter(x=>x==='metadata').length,1);
    assert.equal(c.p.calls.filter(x=>x==='permissions').length,1);
  });
});

test('a Drive media response resolving after the deadline is disposed without follow-up reads or source effects',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const response=deferred(),c=await pendingMediaRun(t,()=>response.promise);
  await c.started;t.mock.timers.tick(120001);await assertTimedOut(c);
  const body=Readable.from([Buffer.from(bytes)]),closed=new Promise(resolve=>body.once('close',resolve));
  response.resolve({data:body});await closed;
  assert.equal(body.destroyed,true);assert.equal(c.state.media,1);assert.equal(c.state.effects,0);
  assert.equal(c.p.calls.filter(x=>x==='metadata').length,1);
  assert.equal(c.p.calls.filter(x=>x==='permissions').length,1);
});

test('a chunk resolving after cancellation is wiped and an unresponsive iterator return cannot hold the original receipt',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const pending=deferred(),waiting=deferred(),wiped=deferred();let reads=0,returns=0;
  const iterator={next(){reads++;waiting.resolve();return pending.promise;},
    return(){returns++;return new Promise(()=>{});}};
  const body={[Symbol.asyncIterator]:()=>iterator};
  const c=await pendingMediaRun(t,()=>({data:body}));await waiting.promise;
  t.mock.timers.tick(120001);await assertTimedOut(c);
  const chunk=Buffer.from(bytes),fill=chunk.fill.bind(chunk);
  chunk.fill=value=>{const result=fill(value);wiped.resolve();return result;};
  pending.resolve({done:false,value:chunk});await wiped.promise;
  assert.equal(chunk.every(value=>value===0),true);assert.equal(reads,1);assert.equal(returns,1);
  assert.equal(c.p.calls.filter(x=>x==='metadata').length,1);
  assert.equal(c.state.extracts,0);assert.equal(c.state.effects,0);
});
