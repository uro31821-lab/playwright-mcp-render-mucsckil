import assert from 'node:assert/strict';
import test from 'node:test';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes,randomUUID} from 'node:crypto';
import {createHash} from 'node:crypto';
import {crc32,deflateSync} from 'node:zlib';
import {inspectInfographicPng,PNG_LIMITS} from './infographic-png.mjs';
import {DatabaseSync} from 'node:sqlite';
import {createNotebookBridge,fetchSelectedPdf,installNotebookBridge} from './bridge.mjs';
import {hash,MAX_PDF,notebookUrl,openNotebookQueue,target} from './queue.mjs';
import {EXPECTED_CATALOG,EXPECTED_ORIGIN,validateOwnerConfiguration} from '../deployment/owner-config.mjs';

const bytes=Buffer.from('%PDF-1.4\nSynthetic appointment record.\n%%EOF');
const title='Fixture.pdf',notebook={title:'Test notebook'},question='Read the fixture.';
const file={file_id:'synthetic-file',download_url:'https://files.oaiusercontent.com/one?test=1',file_name:title};
const worker=hash('first synthetic registration'),replacement=hash('replacement synthetic registration');
function fixture(t){
  const d=mkdtempSync(join(tmpdir(),'jh-notebook-')),key=randomBytes(32);
  let now=10;
  const config={accountDigest:'owner',serverOrigin:'https://issuer.invalid',stateDir:d};
  let queue=openNotebookQueue(config,key,{clock:()=>now});
  t.after(()=>{queue.close();key.fill(0);rmSync(d,{recursive:true,force:true});});
  return {config,get queue(){return queue;},restart(){queue.close();queue=openNotebookQueue(config,key,{clock:()=>now});},
    tick(ms){now+=ms;},put(session='first',id=file.file_id,who=worker){return queue.enqueue(session,{fileName:title},notebook,question,bytes,id,who);}};
}

test('an unnamed official file uses its UTF-8 attachment filename and the original bytes',async()=>{
  const attached={...file};delete attached.file_name;
  const result=await fetchSelectedPdf(attached,async(url,options)=>{
    assert.equal(url,file.download_url);assert.equal(options.redirect,'error');assert.equal(options.credentials,'omit');
    assert.deepEqual(Object.keys(options.headers),['accept']);
    return new Response(bytes,{headers:{'content-type':'application/octet-stream',
      'content-disposition':"attachment; filename*=UTF-8''"+encodeURIComponent('한글 자료.pdf')}});
  });
  assert.equal(result.fileName,'한글 자료.pdf');assert.deepEqual(result.bytes,bytes);
});
test('only selected HTTPS attachments and bounded PDF responses can be read',async()=>{
  let reads=0;const count=async()=>{reads++;return new Response(bytes);};
  for(const bad of ['http://files.oaiusercontent.com/a','https://files.oaiusercontent.com.example.org/a',
    'https://files.oaiusercontent.com:444/a','https://files.oaiusercontent.com/a#anchor','https://example.org/a']){
    await assert.rejects(fetchSelectedPdf({...file,download_url:bad},count));
  }
  await assert.rejects(fetchSelectedPdf({...file,file_name:'subdir/other.pdf'},count));
  assert.equal(reads,0);
  for(const response of [
    new Response(bytes,{status:302,headers:{location:'https://example.org'}}),
    new Response(bytes,{headers:{'content-type':'text/html'}}),
    new Response(bytes,{headers:{'content-type':'application/pdf','content-length':String(MAX_PDF+1)}}),
    new Response(bytes,{headers:{'content-type':'application/pdf','content-length':'10'}}),
    new Response('invalid',{headers:{'content-type':'application/pdf'}})
  ])await assert.rejects(fetchSelectedPdf(file,async()=>response));
  assert.equal(MAX_PDF,64*1024*1024);
});
test('owner session, audience, heartbeat expiry or token change stop acquisition',async t=>{
  const f=fixture(t);let calls=0;let active=worker;
  const session={owner:'owner',aud:f.config.serverOrigin,resource:f.config.serverOrigin+'/mcp',client:'synthetic-client',notebookGrant:'synthetic-grant'};
  const bridge=createNotebookBridge({config:f.config,workerHash:()=>active,queueFor:()=>f.queue,
    fetchOriginal:async()=>{calls++;return new Response(bytes,{headers:{'content-type':'application/pdf'}});}});
  const args={file,notebook,question};
  for(const binding of [null,{...session,owner:'elsewhere'},{...session,resource:'https://other.invalid'},{...session,notebookGrant:''}]){
    assert.equal((await bridge.submit(args,()=>binding)).status,'owner_authorization_required');
  }
  assert.equal((await bridge.submit(args,()=>session)).status,'worker_not_connected');
  f.queue.claim(active);f.tick(60000);
  assert.equal((await bridge.submit(args,()=>session)).status,'worker_not_connected');
  f.queue.claim(active);active=replacement;
  assert.equal((await bridge.submit(args,()=>session)).status,'worker_not_connected');
  assert.equal(calls,0);
  f.queue.claim(active);
  let authorizations=0;
  assert.equal((await bridge.submit(args,()=>++authorizations===1?session:null,{'openai/session':'fixture-chat'})).status,'owner_authorization_required');
  assert.equal(calls,1);assert.equal(f.queue.claim(active).status,'idle');
});
test('NotebookLM health observes only the registered worker without queue writes or downloads',t=>{
  const f=fixture(t);let active,reads=0;
  const session={owner:'owner',aud:f.config.serverOrigin,resource:f.config.serverOrigin+'/mcp',
    client:'synthetic-client',notebookGrant:'synthetic-grant'};
  const meta={'openai/session':'fixture-chat'},args={operation:'health'};
  const bridge=createNotebookBridge({config:f.config,workerHash:()=>active,
    queueFor:options=>{assert.deepEqual(options,{create:false});return f.queue;},
    fetchOriginal:async()=>{reads++;throw Error('unexpected download');}});
  const check=()=>bridge.status(args,()=>session,meta);
  const safe=(result,status,configured,ready)=>{
    assert.equal(result.status,status);
    assert.equal(result.workerConfigured,configured);assert.equal(result.recentPollObserved,ready);
    assert.equal(result.providerAccountVerified,false);assert.equal(result.notebookVerified,false);
    assert.equal(result.readOnly,true);assert.equal(result.startsNewWork,false);
    assert.equal(result.mobileText.lines.length,3);assert.equal(result.jobId,undefined);
    for(const privateValue of [worker,replacement,question,title])assert(!JSON.stringify(result).includes(privateValue));
  };
  assert.deepEqual(bridge.status(args,()=>null,meta),{status:'owner_authorization_required'});
  assert.deepEqual(bridge.status(args,()=>session,{}),{status:'chat_session_required'});
  assert.deepEqual(bridge.status({...args,jobId:randomUUID()},()=>session,meta),{status:'invalid_notebook_request'});
  assert.deepEqual(bridge.status({operation:'unknown'},()=>session,meta),{status:'invalid_notebook_request'});
  safe(check(),'worker_not_configured',false,false);
  active=worker;safe(check(),'worker_not_connected',true,false);
  f.queue.claim(worker);
  const dbFile=join(f.config.stateDir,'private-notebooklm.sqlite'),saved=readFileSync(dbFile);
  safe(check(),'ready',true,true);
  f.tick(59999);safe(check(),'ready',true,true);
  f.tick(1);safe(check(),'worker_not_connected',true,false);
  assert.deepEqual(readFileSync(dbFile),saved);
  f.queue.claim(worker);safe(check(),'ready',true,true);
  // A server restart must not reuse the previous process's readiness proof.
  // Health cannot restore a claim, start a job or initialize a new worker.
  f.restart();
  const restartedBytes=readFileSync(dbFile);
  safe(check(),'worker_not_connected',true,false);
  assert.deepEqual(readFileSync(dbFile),restartedBytes);
  assert.equal(f.queue.claim(worker).status,'idle');
  safe(check(),'ready',true,true);
  active=replacement;safe(check(),'worker_not_connected',true,false);
  assert.equal(reads,0);
  assert.equal(f.queue.claim(active).status,'idle');
});
test('private jobs survive restart, expire without raw data and are never reassigned',t=>{
  const f=fixture(t);
  f.queue.claim(worker);
  const original=f.put();
  assert.equal(f.put('another').status,'not_available_for_this_session');
  assert.equal(f.queue.status('another',original.jobId).status,'job_unavailable');
  assert.equal(f.queue.claim(replacement).status,'idle');
  assert.equal(f.queue.ready(worker),false);
  const job=f.queue.claim(worker);
  assert.equal(job.jobId,original.jobId);
  assert.equal(f.queue.complete({jobId:job.jobId,lease:job.lease,outcome:'unverified'},replacement).status,'job_unavailable');
  f.restart();assert.equal(f.queue.ready(worker),false);
  assert.equal(f.queue.claim(worker).status,'idle');
  assert.equal(f.queue.locate('first',file.file_id,notebook,question).status,'claimed');
  const second=f.put('first','second-reference');
  assert.equal(second.jobId,original.jobId);
  assert.equal(f.queue.complete({jobId:job.jobId,lease:job.lease,outcome:'unverified'},worker).status,'unverified');
  const dbFile=join(f.config.stateDir,'private-notebooklm.sqlite');
  const encoded=readFileSync(dbFile);
  for(const text of [file.download_url,file.file_id,notebook.title,question,bytes.toString()])assert.equal(encoded.includes(Buffer.from(text)),false);
  f.tick(3600000);f.restart();
  const check=new DatabaseSync(dbFile,{readOnly:true});
  assert.equal(check.prepare('SELECT count(*) n FROM private_pdf_jobs').get().n,0);check.close();
  f.queue.claim(worker);
  assert.equal(f.queue.locate('first',file.file_id,notebook,question).status,'request_expired');
  assert.equal(f.put('first','third-reference').status,'request_expired');
});
test('status preserves database bytes and hides jobs exactly at expiry without pruning',t=>{
  const f=fixture(t);
  f.queue.claim(worker);
  const original=f.put(),claimed=f.queue.claim(worker);
  const completed={jobId:original.jobId,lease:claimed.lease,outcome:'completed',ownerMatched:true,restricted:true,
    question,sourceSha256:hash(bytes),sourceTitle:title,notebookTitle:notebook.title,
    notebookUrl:'https://notebook.google.com/notebook/'+randomUUID(),answer:'A synthetic appointment record.',
    citations:[{title,quote:'Synthetic appointment record.'}]};
  assert.deepEqual(f.queue.complete(completed,worker),{status:'completed'});
  f.tick(1000);
  const later=f.queue.enqueue('first',{fileName:title},notebook,'Read the later fixture.',bytes,'later-file',worker);
  assert.equal(later.status,'queued');
  const dbFile=join(f.config.stateDir,'private-notebooklm.sqlite'),saved=readFileSync(dbFile);
  assert.equal(f.queue.status('first',original.jobId).answer,completed.answer);
  assert.deepEqual(f.queue.status('another',original.jobId),{status:'job_unavailable'});
  assert.deepEqual(readFileSync(dbFile),saved);
  f.tick(3598999);
  assert.equal(f.queue.status('first',original.jobId).status,'completed');
  assert.deepEqual(readFileSync(dbFile),saved);
  f.tick(1);
  assert.deepEqual(f.queue.status('first',original.jobId),{status:'job_unavailable'});
  assert.deepEqual(f.queue.status('first',later.jobId),{status:'queued',jobId:later.jobId});
  assert.deepEqual(f.queue.status('another',later.jobId),{status:'job_unavailable'});
  assert.deepEqual(readFileSync(dbFile),saved);
  const check=new DatabaseSync(dbFile,{readOnly:true});
  try{
    assert.equal(check.prepare('SELECT count(*) n FROM private_pdf_jobs').get().n,2);
    assert.equal(check.prepare('SELECT count(*) n FROM notebooklm_expired_jobs').get().n,0);
    assert.equal(check.prepare('SELECT count(*) n FROM notebooklm_expired_attachments').get().n,0);
  }finally{check.close();}
  // A write-path cleanup still expires the same request and preserves replay protection.
  assert.deepEqual(f.queue.locate('first',file.file_id,notebook,question),{status:'request_expired'});
});
test('installed status never creates an absent queue and preserves owner and chat checks',t=>{
  const dir=mkdtempSync(join(tmpdir(),'jh-notebook-status-')),key=randomBytes(32);
  const client='synthetic-status.apps.googleusercontent.com';
  const config=validateOwnerConfiguration({version:1,serverOrigin:EXPECTED_ORIGIN,catalogDigest:EXPECTED_CATALOG,
    googleWebClientId:client,allowedPresenterClientIds:[client],ownerSubject:'synthetic-status-owner',
    ownerLabel:'Synthetic status owner',storageMount:dir,storageEpoch:'synthetic-status-epoch'});
  mkdirSync(config.stateDir,{mode:0o700});
  const previous=process.env.JH_NOTEBOOKLM_WORKER_TOKEN_SHA256;
  process.env.JH_NOTEBOOKLM_WORKER_TOKEN_SHA256=worker;
  let bridge;
  t.after(()=>{
    bridge?.close();key.fill(0);
    if(previous===undefined)delete process.env.JH_NOTEBOOKLM_WORKER_TOKEN_SHA256;
    else process.env.JH_NOTEBOOKLM_WORKER_TOKEN_SHA256=previous;
    rmSync(dir,{recursive:true,force:true});
  });
  bridge=installNotebookBridge(config,key);
  const session={owner:config.accountDigest,aud:config.serverOrigin,resource:config.serverOrigin+'/mcp',
    client:'synthetic-client',notebookGrant:'synthetic-grant'};
  const args={jobId:randomUUID()},metadata={'openai/session':'synthetic-chat'};
  assert.deepEqual(bridge.status(args,()=>session,metadata),{status:'job_unavailable'});
  const health=bridge.status({operation:'health'},()=>session,metadata);
  assert.equal(health.status,'worker_not_connected');
  assert.equal(health.readOnly,true);
  assert.equal(health.startsNewWork,false);
  assert.equal(health.providerAccountVerified,false);
  for(const denied of [null,{...session,owner:'another-owner'},{...session,aud:'https://other.invalid'},
    {...session,resource:'https://other.invalid/mcp'},{...session,notebookGrant:''}]){
    assert.deepEqual(bridge.status(args,()=>denied,metadata),{status:'owner_authorization_required'});
  }
  assert.deepEqual(bridge.status(args,()=>session,{}),{status:'chat_session_required'});
  assert.deepEqual(bridge.status(args,()=>session,{'openai/session':'','openai/subject':'synthetic-subject'}),{status:'chat_session_required'});
  assert.deepEqual(readdirSync(config.stateDir),[]);
  assert.equal(existsSync(join(config.stateDir,'private-notebooklm.sqlite')),false);
});
test('NotebookLM URL keeps observed numeric account selection and only official notebook targets',()=>{
  const uuid=randomUUID(),url='https://notebook.google.com/notebook/'+uuid;
  assert.equal(notebookUrl(url+'?authuser=2&other=query'),url+'?authuser=2');
  assert.equal(notebookUrl(url+'?authuser=2&authuser=3'),url);
  assert.equal(target({url:'https://gemini.google.com/app/'+uuid}),null);
  assert.equal(target({}),null);
});

test('offline infographic intake verifies a bounded PNG structure, not provider provenance',()=>{
  const sig=Buffer.from([137,80,78,71,13,10,26,10]);
  const chunk=(type,data)=>{
    const header=Buffer.alloc(8);header.writeUInt32BE(data.length);header.write(type,4,'ascii');
    const body=Buffer.concat([header,data]),tail=Buffer.alloc(4);
    tail.writeUInt32BE(crc32(body.subarray(4)));
    return Buffer.concat([body,tail]);
  };
  const make=({width=2,height=1,raw=Buffer.from([0,255,0,0,0,255,0]),extra=[],compressed}={})=>{
    const h=Buffer.alloc(13);h.writeUInt32BE(width);h.writeUInt32BE(height,4);h[8]=8;h[9]=2;
    return Buffer.concat([sig,chunk('IHDR',h),...extra,chunk('IDAT',compressed??deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
  };
  const png=make(),report=inspectInfographicPng(png);
  assert.equal(report.status,'png_structure_verified');
  assert.equal(report.mimeType,'image/png');assert.equal(report.width,2);assert.equal(report.height,1);
  assert.equal(report.byteLength,png.length);assert.equal(report.sha256,createHash('sha256').update(png).digest('hex'));
  assert.equal(report.providerVerified,false);assert.equal(report.sourceVerified,false);
  assert.equal(report.deliveryAuthorized,false);
  const corrupted=Buffer.from(png);corrupted[corrupted.length-1]^=1;
  const zip=deflateSync(Buffer.from([0,255,0,0,0,255,0]));
  for(const input of [null,'not bytes',Buffer.from('<html>sign in</html>'),corrupted,
    png.subarray(0,-1),Buffer.concat([png,Buffer.from([1])]),make({width:4097}),
    make({width:4096,height:4096}),make({raw:Buffer.alloc(6)}),
    make({raw:Buffer.alloc(8)}),make({raw:Buffer.from([5,0,0,0,0,0,0])}),
    make({extra:[chunk('acTL',Buffer.alloc(8))]}),make({extra:[chunk('iCCP',Buffer.alloc(16))]}),
    make({compressed:Buffer.concat([zip,Buffer.from([0])])}),
    Buffer.alloc(PNG_LIMITS.bytes+1)]) {
    const denied=inspectInfographicPng(input);
    assert.equal(denied.status,'png_unverified');
    assert.equal(denied.deliveryAuthorized,false);assert.equal(denied.sha256,undefined);
  }
});
