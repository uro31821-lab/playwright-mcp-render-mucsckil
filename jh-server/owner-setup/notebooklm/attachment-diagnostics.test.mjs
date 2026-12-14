import assert from 'node:assert/strict';
import test from 'node:test';
import {createNotebookBridge} from './bridge.mjs';
import {hash,MAX_PDF} from './queue.mjs';

const config={accountDigest:'synthetic-owner',serverOrigin:'https://issuer.invalid'};
const claims={owner:config.accountDigest,aud:config.serverOrigin,resource:config.serverOrigin+'/mcp',
  client:'fixture-client',notebookGrant:'fixture-grant'};
const meta={'openai/session':'fixture-chat'};
const file={file_id:'synthetic-file-id',download_url:'https://files.oaiusercontent.com/fixture?secret=SYNTHETIC_SIGNED_URL',
  file_name:'Synthetic test (2).pdf',mime_type:'application/pdf'};
const notebook={title:'Synthetic notebook'},question='Read only the synthetic fixture.';
const bytes=Buffer.from('%PDF-1.4\nSynthetic text only.\n%%EOF');
const worker=hash('synthetic-worker-secret');
const validResponse=()=>new Response(bytes,{headers:{'content-type':'application/pdf','content-length':String(bytes.length)}});
function fixture({fetcher=async()=>validResponse(),enqueue,locate=()=>null,ready=()=>true}={}){
  let fetches=0,enqueues=0,locates=0;
  const queue={ready,locate(...args){locates++;return locate(...args);},enqueue(...args){
    enqueues++;return enqueue?enqueue(...args):{status:'queued',jobId:'synthetic-job'};
  }};
  const bridge=createNotebookBridge({config,queueFor:()=>queue,workerHash:()=>worker,
    fetchOriginal:async(...args)=>{fetches++;return fetcher(...args);}});
  return {submit:(selected=file,session=()=>claims,metadata=meta)=>bridge.submit({file:selected,notebook,question},session,metadata),
    inspect:(selected=file,session=()=>claims,metadata=meta,operation='inspect_origin')=>
      bridge.submit({file:selected,notebook,question,operation},session,metadata),
    counts:()=>({fetches,enqueues,locates})};
}
function reject(report,reason,originDetail){
  assert.deepEqual(report,{status:'attachment_unavailable',reason,startsNewWork:false,
    ...(originDetail?{originDetail}:{})});
  for(const privateValue of [file.file_id,file.download_url,file.file_name,claims.notebookGrant,
    question,worker,'SYNTHETIC_SIGNED_URL','SECRET_PROVIDER_BODY'])
    assert(!JSON.stringify(report).includes(privateValue));
}
test('file object and metadata errors are distinguished before any file fetch or queue lookup',async()=>{
  const f=fixture();
  const examples=[
    ['file_abc','attachment_file_object_missing'],
    [null,'attachment_file_object_missing'],
    [[file],'attachment_file_object_missing'],
    [{...file,file_id:''},'attachment_id_missing'],
    [{...file,download_url:null},'attachment_url_missing'],
    [{...file,mime_type:'image/png'},'attachment_declared_type_invalid'],
    [{...file,file_name:'../file.pdf'},'attachment_name_unverified']
  ];
  for(const [selected,reason] of examples)reject(await f.submit(selected),reason);
  assert.deepEqual(f.counts(),{fetches:0,enqueues:0,locates:0});
});
test('blocked origins return only fixed details before any fetch or queue lookup',async()=>{
  const f=fixture();
  const variants=[
    ['/synthetic-relative','invalid_url'],
    ['http://files.oaiusercontent.com/synthetic','https_required'],
    ['https://synthetic-user:synthetic-password@files.oaiusercontent.com/synthetic','credentials_present'],
    ['https://files.oaiusercontent.com:444/synthetic','nondefault_port'],
    ['https://files.oaiusercontent.com/synthetic#synthetic-fragment','fragment_present'],
    ['https://files.oaiusercontent.com/'+('x'.repeat(8192)),'url_too_long'],
    ['https://files.oaiusercontent.com.example.invalid/synthetic','host_not_allowed'],
    ['https://other.oaiusercontent.com/synthetic','host_not_allowed']
  ];
  for(const [url,detail] of variants){
    const download_url=url.includes('#')?url:url+'?secret=SYNTHETIC_SIGNED_URL';
    reject(await f.submit({...file,download_url}),'attachment_origin_unverified',detail);
  }
  assert.deepEqual(f.counts(),{fetches:0,enqueues:0,locates:0});
});
test('download failures have fixed reasons and never reveal upstream messages, headers or URLs',async()=>{
  for(const [fetcher,reason] of [
    [async()=>{throw Error('SECRET_PROVIDER_BODY '+file.download_url)},'attachment_fetch_failed'],
    ...[401,403,404,410].map(status=>[async()=>new Response('SECRET_PROVIDER_BODY',{status}),'attachment_download_denied_or_missing']),
    [async()=>new Response('',{status:302,headers:{location:'https://example.invalid/private'}}),'attachment_response_rejected'],
    [async()=>new Response('private HTML',{headers:{'content-type':'text/html'}}),'attachment_type_unverified'],
    [async()=>new Response(bytes,{headers:{'content-type':'application/pdf','content-length':String(MAX_PDF+1)}}),'attachment_length_invalid'],
    [async()=>new Response(bytes,{headers:{'content-type':'application/pdf','content-length':String(bytes.length+1)}}),'attachment_length_invalid'],
    [async()=>new Response('not PDF',{headers:{'content-type':'application/pdf'}}),'attachment_pdf_unverified'],
    [async()=>new Response(new ReadableStream({start(controller){controller.error(Error('SECRET_PROVIDER_BODY'));}}),{headers:{'content-type':'application/pdf'}}),'attachment_body_unavailable']
  ]){
    const f=fixture({fetcher});reject(await f.submit(),reason);
    assert.deepEqual(f.counts(),{fetches:1,enqueues:0,locates:1});
  }
  const noName=fixture({fetcher:async()=>new Response(bytes,{headers:{'content-type':'application/pdf'}})});
  const selected={...file};delete selected.file_name;
  reject(await noName.submit(selected),'attachment_name_unverified');
  assert.equal(noName.counts().enqueues,0);
});
test('official file object with optional metadata omitted still works, and original receipt lookup never downloads again',async()=>{
  const selected={file_id:file.file_id,download_url:file.download_url};
  const f=fixture({fetcher:async(url,options)=>{
    assert.equal(url,file.download_url);
    assert.equal(options.redirect,'error');assert.equal(options.credentials,'omit');
    assert.deepEqual(options.headers,{accept:'application/pdf, application/octet-stream'});
    return new Response(bytes,{headers:{'content-type':'application/octet-stream',
      'content-disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(file.file_name)}});
  },enqueue(...args){
    assert.equal(args[1].fileName,file.file_name);
    assert.deepEqual(args[4],bytes);
    return {status:'queued',jobId:'synthetic-job'};
  }});
  assert.deepEqual(await f.submit(selected),{status:'queued',jobId:'synthetic-job'});
  assert.deepEqual(f.counts(),{fetches:1,enqueues:1,locates:1});
  const existing=fixture({locate:()=>({status:'claimed',jobId:'original-job'})});
  assert.deepEqual(await existing.submit(),{status:'claimed',jobId:'original-job'});
  assert.deepEqual(existing.counts(),{fetches:0,enqueues:0,locates:1});
});
test('possible enqueue commit is not reported as a pre-queue attachment failure or permission to retry',async()=>{
  const f=fixture({enqueue:()=>{throw Error('SECRET_PROVIDER_BODY')}});
  assert.deepEqual(await f.submit(),{status:'submission_state_unverified',retryAuthorized:false});
  assert.deepEqual(f.counts(),{fetches:1,enqueues:1,locates:1});
});
test('owner, chat and ready worker requirements still precede attachment diagnostics and acquisition',async()=>{
  const f=fixture();
  const blocked={...file,download_url:'https://unverified.invalid/synthetic'};
  assert.deepEqual(await f.submit(blocked,()=>null),{status:'owner_authorization_required'});
  assert.deepEqual(await f.submit(blocked,()=>({...claims,owner:'other-owner'})),{status:'owner_authorization_required'});
  assert.deepEqual(await f.submit(blocked,()=>claims,{}),{status:'chat_session_required'});
  assert.deepEqual(f.counts(),{fetches:0,enqueues:0,locates:0});
  const offline=fixture({ready:()=>false});
  assert.deepEqual(await offline.submit(blocked),{status:'worker_not_connected'});
  assert.deepEqual(offline.counts(),{fetches:0,enqueues:0,locates:0});
  let reads=0;
  const revoked=fixture();
  assert.deepEqual(await revoked.submit(file,()=>++reads===1?claims:null),{status:'owner_authorization_required'});
  assert.equal(revoked.counts().enqueues,0);
});

test('explicit origin review needs the same owner and chat but never initializes or consults the queue',async()=>{
  let touches=0,fetches=0,registrationReads=0;
  const bridge=createNotebookBridge({config,
    workerHash:()=>{registrationReads++;throw Error('unexpected registration read');},
    queueFor:()=>{touches++;throw Error('unexpected queue');},
    fetchOriginal:async()=>{fetches++;throw Error('unexpected download');}});
  const args={file,notebook,question,operation:'inspect_origin'};
  const inspect=(input=args,session=()=>claims,metadata=meta)=>bridge.submit(input,session,metadata);
  assert.deepEqual(await inspect(args,()=>null),{status:'owner_authorization_required'});
  assert.deepEqual(await inspect(args,()=>({...claims,owner:'different-owner'})),{status:'owner_authorization_required'});
  assert.deepEqual(await inspect(args,()=>claims,{}),{status:'chat_session_required'});
  assert.deepEqual(await inspect({...args,operation:'unknown'}),{status:'invalid_notebook_request'});
  assert.deepEqual(await inspect({...args,notebook:{title:''}}),{status:'invalid_notebook_request'});
  assert.deepEqual(await inspect({...args,question:''}),{status:'invalid_notebook_request'});
  assert.deepEqual(await inspect(),{status:'attachment_origin_inspected',readOnly:true,startsNewWork:false,
    downloadAttempted:false,queueTouched:false,policyAllowsDownload:true,
    hostFamily:'oaiusercontent.com',hostname:'files.oaiusercontent.com'});
  assert.deepEqual([touches,fetches,registrationReads],[0,0,0]);
});

test('origin review reveals only a canonical documented provider namespace host and never grants a blocked host',async()=>{
  const f=fixture();
  const noWork={readOnly:true,startsNewWork:false,downloadAttempted:false,queueTouched:false,policyAllowsDownload:false};
  const base={status:'attachment_unavailable',reason:'attachment_origin_unverified',originDetail:'host_not_allowed',...noWork};
  const examples=[
    ['https://FILE-REGION.oaiusercontent.com/private-file?signature=SECRET_PROVIDER_BODY','oaiusercontent.com','file-region.oaiusercontent.com'],
    ['https://files.oaistatic.com/private-file?signature=SECRET_PROVIDER_BODY','oaistatic.com','files.oaistatic.com'],
    ['https://files.chatgpt.com/private-file?signature=SECRET_PROVIDER_BODY','chatgpt.com','files.chatgpt.com'],
    ['https://files.openai.com/private-file?signature=SECRET_PROVIDER_BODY','openai.com','files.openai.com'],
    ['https://unverified.example.invalid/private-file?signature=SECRET_PROVIDER_BODY','unverified',null],
    ['https://files.oaiusercontent.com.attacker.invalid/private-file?signature=SECRET_PROVIDER_BODY','unverified',null],
    ['https://not-oaiusercontent.com/private-file','unverified',null],
    ['https://files.oaiusercontent.com./private-file','unverified',null],
    ['https://127.0.0.1/private-file','unverified',null],
    ['https://[::1]/private-file','unverified',null]
  ];
  for(const [download_url,hostFamily,hostname] of examples){
    const result=await f.inspect({...file,download_url});
    assert.deepEqual(result,{...base,hostFamily,...(hostname?{hostname}:{})});
    for(const privateValue of [download_url,'SECRET_PROVIDER_BODY','private-file','signature','attacker.invalid','unverified.example.invalid'])
      assert(!JSON.stringify(result).includes(privateValue));
    // Production submission remains exactly as before; never return host details.
    reject(await f.submit({...file,download_url}),'attachment_origin_unverified','host_not_allowed');
  }
  for(const [download_url,originDetail] of [
    ['http://files.oaiusercontent.com/a','https_required'],
    ['https://private-user:private-password@files.oaiusercontent.com/a','credentials_present'],
    ['https://files.oaiusercontent.com:444/a','nondefault_port'],
    ['https://files.oaiusercontent.com/a#private-fragment','fragment_present'],
    ['/private-relative','invalid_url']
  ]){
    assert.deepEqual(await f.inspect({...file,download_url}),{status:'attachment_unavailable',
      reason:'attachment_origin_unverified',originDetail,...noWork});
  }
  assert.deepEqual(f.counts(),{fetches:0,enqueues:0,locates:0});
});
