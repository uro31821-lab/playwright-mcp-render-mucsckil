import assert from 'node:assert/strict';
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {cert,jwt} from '../../owner-enrollment/integration-fixture.mjs';

const checksum=value=>createHash('sha256').update(value).digest('hex');
export const syntheticUrl='https://files.oaiusercontent.com/synthetic-private-test.pdf';
export const syntheticPdf=Buffer.from('%PDF-1.4\nSynthetic evidence only.\n%%EOF');
export async function checkCatalog({base,config,catalogClient,downloads}){
  const file={file_id:'synthetic-file',download_url:syntheticUrl,file_name:'synthetic.pdf',mime_type:'application/pdf'};
  const args={file,notebook:{title:'Synthetic Notebook'},question:'Read the fixture.'};
  const chat={'openai/session':'synthetic-chat','openai/subject':'synthetic-chat-account'};
  const call=async(client,name,args,metadata=chat)=>{
    const response=await client.callTool({name,arguments:args,_meta:metadata});
    assert.notEqual(response.isError,true,JSON.stringify(response));
    return JSON.parse(response.content[0].text);
  };
  const submit=client=>call(client,'jh_notebooklm_submit_pdf',args);
  const listed=(await catalogClient.listTools()).tools;
  assert.deepEqual(listed.filter(x=>x.name.startsWith('jh_notebooklm_')).map(x=>x.name).sort(),['jh_notebooklm_status','jh_notebooklm_submit_drive_pdf','jh_notebooklm_submit_pdf']);
  const definition=listed.find(x=>x.name==='jh_notebooklm_submit_pdf');
  assert.deepEqual(definition._meta['openai/fileParams'],['file']);
  assert.deepEqual(definition._meta.securitySchemes,definition.securitySchemes??definition._meta.securitySchemes);
  assert(definition._meta.securitySchemes.some(s=>s.type==='oauth2'));
  assert.deepEqual(definition.inputSchema.properties.file.required.sort(),['download_url','file_id']);
  assert.equal((await submit(catalogClient)).status,'owner_authorization_required');
  const reviewOperation=definition.inputSchema.properties.operation;
  assert.deepEqual(reviewOperation.enum??[reviewOperation.const],['inspect_origin']);
  assert(!definition.inputSchema.required.includes('operation'));
  const driveRequest={source:{fileId:'synthetic-drive-id',fileName:'synthetic.pdf',byteLength:syntheticPdf.length,
      sha256:checksum(syntheticPdf)},notebook:{title:'Synthetic Notebook',url:'https://notebook.google.com/notebook/'+randomUUID()},question:'Read the Drive fixture.'};
  const driveSubmit=(client,metadata)=>call(client,'jh_notebooklm_submit_drive_pdf',driveRequest,metadata);
  const driveDefinition=listed.find(x=>x.name==='jh_notebooklm_submit_drive_pdf');
  assert(driveDefinition._meta.securitySchemes.some(s=>s.type==='oauth2'));
  assert.equal(driveDefinition._meta['openai/fileParams'],undefined);
  assert.equal((await driveSubmit(catalogClient)).status,'owner_authorization_required');
  const health=client=>call(client,'jh_notebooklm_status',{operation:'health'});
  const statusDefinition=listed.find(x=>x.name==='jh_notebooklm_status');
  assert.equal(statusDefinition.annotations.readOnlyHint,true);
  assert(statusDefinition.inputSchema.properties.operation);
  assert.equal((await health(catalogClient)).status,'owner_authorization_required');
  const Google=createRequire(new URL('../../owner-enrollment/package.json',import.meta.url))('google-auth-library').OAuth2Client;
  async function ownerClient(){
    const verifier=randomBytes(32).toString('base64url');
    const params=new URLSearchParams({response_type:'code',client_id:'https://chatgpt.com/oauth/client.json',
      redirect_uri:'https://chatgpt.com/connector_platform_oauth_redirect',code_challenge_method:'S256',
      code_challenge:createHash('sha256').update(verifier).digest('base64url'),resource:config.serverOrigin+'/mcp',scope:'jh.secure'});
    const screen=await fetch(base+'/oauth/authorize?'+params);
    const cookie=screen.headers.getSetCookie()[0]?.split(';')[0],nonce=(await screen.text()).match(/data-nonce="([a-f0-9]+)"/)?.[1];
    assert(cookie&&nonce);
    const now=Math.floor(Date.now()/1000);
    params.set('peer_proof',jwt({iss:'https://accounts.google.com',aud:config.googleWebClientId,sub:config.ownerSubject,
      azp:config.googleWebClientId,nonce,iat:now,exp:now+180}));
    const original=Google.prototype.getFederatedSignonCertsAsync;
    let permission;
    try{
      Google.prototype.getFederatedSignonCertsAsync=async()=>({certs:{fixture:cert},format:'PEM'});
      permission=await fetch(base+'/oauth/authorize',{method:'POST',headers:{origin:config.serverOrigin,cookie},body:params,redirect:'manual'});
    }finally{Google.prototype.getFederatedSignonCertsAsync=original;}
    assert.equal(permission.status,302);
    const code=new URL(permission.headers.get('location')).searchParams.get('code');
    const token=await fetch(base+'/oauth/token',{method:'POST',body:new URLSearchParams({
      grant_type:'authorization_code',client_id:params.get('client_id'),redirect_uri:params.get('redirect_uri'),
      resource:params.get('resource'),code_verifier:verifier,code})});
    assert.equal(token.status,200);
    const {access_token}=await token.json();
    const client=new Client({name:'synthetic-notebooklm-client',version:'1'},{capabilities:{}});
    await client.connect(new StreamableHTTPClientTransport(new URL(base+'/mcp?catalog=103'),{
      requestInit:{headers:{authorization:'Bearer '+access_token}}}));
    return client;
  }
  const owner=await ownerClient(),other=await ownerClient();
  const token=randomBytes(36).toString('base64url');
  const worker=async(message,credential=token)=>{
    const response=await fetch(base+'/station/notebooklm/worker',{method:'POST',headers:{'content-type':'application/json',
      authorization:'Bearer '+credential},body:JSON.stringify(message)});
    return {http:response.status,...await response.json()};
  };
  try{
    assert.equal((await submit(owner)).status,'worker_not_connected');
    assert.equal(downloads(),0);
    assert.equal((await health(owner)).status,'worker_not_configured');
    assert.equal((await driveSubmit(owner)).status,'drive_receiver_not_ready');
    assert.equal((await driveSubmit(owner,{})).status,'chat_session_required');
    // Explicit inspection works before registration and never starts a job.
    const review={...args,operation:'inspect_origin',file:{...file,download_url:'https://fixture-region.oaiusercontent.com/private-synthetic.pdf?signature=synthetic-secret'}};
    const inspect=(client,metadata)=>call(client,'jh_notebooklm_submit_pdf',review,metadata);
    assert.deepEqual(await inspect(catalogClient),{status:'owner_authorization_required'});
    assert.deepEqual(await inspect(owner,{}),{status:'chat_session_required'});
    assert.deepEqual(await inspect(owner),{status:'attachment_unavailable',reason:'attachment_origin_unverified',
      originDetail:'host_not_allowed',startsNewWork:false,readOnly:true,downloadAttempted:false,queueTouched:false,
      hostFamily:'oaiusercontent.com',hostname:'fixture-region.oaiusercontent.com',policyAllowsDownload:false});
    assert.deepEqual(await call(owner,'jh_notebooklm_submit_pdf',{...args,operation:'inspect_origin'}),{
      status:'attachment_origin_inspected',readOnly:true,startsNewWork:false,downloadAttempted:false,
      queueTouched:false,policyAllowsDownload:true,hostFamily:'oaiusercontent.com',hostname:'files.oaiusercontent.com'});
    assert.equal(downloads(),0);

    assert.equal((await call(owner,'jh_notebooklm_status',{operation:'health'},{})).status,'chat_session_required');
    assert.equal((await call(owner,'jh_notebooklm_status',{operation:'health',jobId:randomUUID()})).status,'invalid_notebook_request');
    process.env.JH_NOTEBOOKLM_WORKER_TOKEN_SHA256=checksum(token);
    assert.equal((await health(owner)).status,'worker_not_connected');
    assert.equal((await submit(owner)).status,'worker_not_connected');
    assert.equal(downloads(),0);
    assert.equal((await worker({operation:'claim'},randomBytes(36).toString('hex'))).http,401);
    assert.equal((await worker({operation:'claim'})).status,'idle');
    const readiness=await health(owner);
    assert.equal(readiness.status,'ready');
    assert.equal(readiness.recentPollObserved,true);
    assert.equal(readiness.providerAccountVerified,false);
    assert.equal(readiness.notebookVerified,false);
    assert.equal(readiness.readOnly,true);assert.equal(readiness.startsNewWork,false);
    assert.equal(readiness.jobId,undefined);
    assert.equal((await worker({operation:'claim'})).status,'idle','health never queues a job');
    assert.equal((await call(owner,'jh_notebooklm_submit_pdf',args,{})).status,'chat_session_required');
    const blocked={...args,file:{...file,download_url:'https://unverified.invalid/synthetic-private.pdf?signature=synthetic'}};
    const submitBlocked=(client,metadata)=>call(client,'jh_notebooklm_submit_pdf',blocked,metadata);
    assert.deepEqual(await submitBlocked(catalogClient),{status:'owner_authorization_required'});
    assert.deepEqual(await submitBlocked(owner,{}),{status:'chat_session_required'});
    assert.deepEqual(await submitBlocked(owner),{status:'attachment_unavailable',
      reason:'attachment_origin_unverified',originDetail:'host_not_allowed',startsNewWork:false});
    assert.equal(downloads(),0);
    const afterRejection=await worker({operation:'ready_poll'});
    assert.equal(afterRejection.status,'idle');
    assert.equal(afterRejection.claimPerformed,false);
    assert.equal(afterRejection.startsNewWork,false);
    const job=await submit(owner);
    assert.equal(job.status,'queued');
    assert.equal((await submit(owner)).jobId,job.jobId);
    assert.equal(downloads(),1);
    const secondId={...args,file:{...file,file_id:'another-synthetic-file-id'}};
    assert.equal((await call(owner,'jh_notebooklm_submit_pdf',secondId)).jobId,job.jobId);
    assert.equal(downloads(),2);
    assert.equal((await call(owner,'jh_notebooklm_submit_pdf',secondId)).jobId,job.jobId);
    assert.equal(downloads(),2);
    const status=client=>call(client,'jh_notebooklm_status',{jobId:job.jobId});
    assert.equal((await status(other)).status,'job_unavailable');
    for(const metadata of [{...chat,'openai/session':'another-chat'},{...chat,'openai/subject':'another-subject'}]){
      assert.equal((await call(owner,'jh_notebooklm_status',{jobId:job.jobId},metadata)).status,'job_unavailable');
    }
    const assigned=await worker({operation:'claim'});
    assert.equal(assigned.jobId,job.jobId);assert.equal(assigned.question,args.question);
    assert.equal(assigned.sha256,checksum(syntheticPdf));
    assert.deepEqual(Buffer.from(assigned.pdfBase64,'base64'),syntheticPdf);
    assert.equal((await worker({operation:'claim'})).status,'idle');
    const done={operation:'complete',jobId:job.jobId,lease:assigned.lease,outcome:'completed',
      notebookUrl:'https://notebook.google.com/notebook/'+randomUUID()+'?authuser=1',notebookTitle:args.notebook.title,
      sourceTitle:file.file_name,sourceSha256:assigned.sha256,question:args.question,restricted:true,ownerMatched:true,
      answer:'Synthetic evidence only.',citations:[{title:file.file_name,quote:'Synthetic evidence only.'}]};
    assert.equal((await worker({...done,sourceTitle:'different.pdf'})).status,'evidence_unverified');
    assert.equal((await worker({...done,lease:checksum(randomBytes(32))})).status,'job_unavailable');
    assert.equal((await worker(done)).status,'completed');
    assert.equal((await status(owner)).answer,done.answer);
    assert.equal((await status(owner)).notebookUrl,done.notebookUrl);
    assert.equal((await status(other)).status,'job_unavailable');
    // Existing worker remains usable, but it cannot claim Drive-only work.
    assert.equal((await driveSubmit(owner)).status,'drive_receiver_not_ready');
    assert.equal((await worker({operation:'ready_poll',transport:'private_drive_v1'})).status,'idle');
    assert.equal((await health(owner)).privateDriveReceiverReady,true);
    const driveJob=await driveSubmit(owner);
    assert.equal(driveJob.status,'queued');assert.equal((await driveSubmit(owner)).jobId,driveJob.jobId);
    assert.equal((await worker({operation:'claim'})).status,'idle');
    assert.equal((await worker({operation:'ready_poll',transport:'private_drive_v1'})).status,'work_available');
    const driveAssigned=await worker({operation:'claim',transport:'private_drive_v1'});
    assert.equal(driveAssigned.jobId,driveJob.jobId);assert.deepEqual(driveAssigned.driveSource,driveRequest.source);
    assert.equal(driveAssigned.pdfBase64,undefined);
    const driveDone={...done,jobId:driveAssigned.jobId,lease:driveAssigned.lease,
      notebookUrl:driveRequest.notebook.url,notebookTitle:driveRequest.notebook.title,question:driveRequest.question,
      sourceSha256:driveRequest.source.sha256};
    assert.equal((await worker(driveDone)).status,'evidence_unverified');
    assert.equal((await worker({...driveDone,driveProof:{fileId:driveRequest.source.fileId,sha256:driveRequest.source.sha256,
      ownerOnly:true,originalBytesVerified:true,method:'drive.files.get_media'}})).status,'completed');
    const driveReceipt=await call(owner,'jh_notebooklm_status',{jobId:driveJob.jobId});
    assert.equal(driveReceipt.sourceVerified,true);assert.equal(driveReceipt.answer,done.answer);
    assert.equal((await call(other,'jh_notebooklm_status',{jobId:driveJob.jobId})).status,'job_unavailable');
  }finally{delete process.env.JH_NOTEBOOKLM_WORKER_TOKEN_SHA256;await owner.close();await other.close();}
}
