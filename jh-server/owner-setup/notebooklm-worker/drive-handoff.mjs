import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {MAX_PDF,digest,validJob} from './local.mjs';
import {notebookId} from './session.mjs';

const TRANSPORT='private_drive_v1';
export const REUSE_TRANSPORT='private_drive_reuse_v2';
const REUSE_KINDS=new Set(['find_notebook','find_source','read_existing_answer','ask_existing_source']);
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const SHA=/^[a-f0-9]{64}$/;
const fixedOptions=Object.freeze({timeout:20000,retry:false,maxRedirects:0});
const READ_DEADLINE_MS=120000;
const failures=new Set(['drive_owner_unverified','drive_metadata_unverified','drive_bytes_unverified','drive_read_unavailable','drive_claim_unverified']);
const fail=reason=>{throw Error(reason);};
const safeReason=e=>failures.has(e?.message)?e.message:'drive_read_unavailable';
const sameOwner=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const sourceKeys=['fileId','fileName','byteLength','sha256'];

const quiet=action=>{try{Promise.resolve(action()).catch(()=>{});}catch{}};
const wipeChunk=result=>{if(result?.value instanceof Uint8Array)result.value.fill(0);};
function stopStream(stream,reader,iterator){
  if(reader){
    quiet(async()=>{try{await reader.cancel();}finally{try{reader.releaseLock();}catch{}}});
  }else if(typeof stream?.destroy==='function')quiet(()=>stream.destroy());
  else if(typeof stream?.cancel==='function')quiet(()=>stream.cancel());
  else if(typeof iterator?.return==='function')quiet(()=>iterator.return());
}

// Older official SDKs may stop their request timeout at the response headers.
// Bound the entire owner/metadata/media/recheck read locally, including a stalled
// raw stream or an SDK promise that ignores cancellation. This fixed limit is
// neither an MCP argument nor an owner configuration setting.
function readDeadline(stop,limit=READ_DEADLINE_MS){
  const controller=new AbortController(),until=performance.now()+limit;
  let active=true,expired=false,pendingReject=null;
  const expire=()=>{
    if(!active||expired)return;
    expired=true;
    controller.abort(Error('drive_read_unavailable'));
    stop();
    const reject=pendingReject;pendingReject=null;
    reject?.(Error('drive_read_unavailable'));
  };
  const timer=setTimeout(expire,limit);
  const check=()=>{
    if(active&&!expired&&performance.now()>=until)expire();
    if(!active||expired)fail('drive_read_unavailable');
  };
  return {signal:controller.signal,check,
    run(start,discard=()=>{}){
      check();
      if(pendingReject)fail('drive_read_unavailable');
      return new Promise((resolve,reject)=>{
        // Exactly one pending operation, with no per-chunk reactions retained
        // on a shared timeout promise during a large successful transfer.
        const cancel=error=>{if(pendingReject===cancel)pendingReject=null;reject(error);};
        const finish=value=>{if(pendingReject===cancel)pendingReject=null;resolve(value);};
        pendingReject=cancel;
        Promise.resolve().then(()=>{check();return start();}).then(value=>{
          try{check();}catch(error){quiet(()=>discard(value));cancel(error);return;}
          finish(value);
        },cancel);
      });
    },
    close(){active=false;clearTimeout(timer);}
  };
}

export function validSource(s){
  return !!s&&typeof s==='object'&&!Array.isArray(s)&&Object.keys(s).length===4&&
    Object.keys(s).every(k=>sourceKeys.includes(k))&&
    typeof s.fileId==='string'&&/^[A-Za-z0-9_-]{1,256}$/.test(s.fileId)&&
    typeof s.fileName==='string'&&s.fileName.length<=255&&s.fileName.trim()===s.fileName&&
    /^[^/\\\u0000-\u001f\u007f]+\.pdf$/iu.test(s.fileName)&&
    Number.isSafeInteger(s.byteLength)&&s.byteLength>=1&&s.byteLength<=MAX_PDF&&
    typeof s.sha256==='string'&&SHA.test(s.sha256);
}

function sourceOf(job,settings){
  const s=job?.driveSource;
  if(!validSource(s)||job.fileName!==s.fileName||job.byteLength!==s.byteLength||job.sha256!==s.sha256||
     Object.hasOwn(job,'pdfBase64')||!job.notebook?.url||!job.notebook.title||
     notebookId(job.notebook.url)!==notebookId(settings.notebookUrl)||!notebookId(job.notebook.url)||
     job.notebook.title!==settings.notebookTitle||typeof job.question!=='string'||
     !job.question.trim()||job.question.length>2000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(job.question))
    fail('drive_claim_unverified');
  return s;
}

// A reviewed LOCAL host must supply its existing authorized Google Drive API
// client. Never accept a client, access token, URL or filesystem path in an MCP
// argument, queue job or configuration file. This module neither obtains nor
// stores credentials and never calls Drive create/update/share/delete methods.
export function createPrivateDriveReader(drive,ownerEmail){
  if(typeof ownerEmail!=='string'||!ownerEmail.trim()||typeof drive?.about?.get!=='function'||
     typeof drive?.files?.get!=='function'||typeof drive?.permissions?.list!=='function')
    fail('drive_owner_unverified');

  async function readAccount(boundary){
    const request=()=>drive.about.get({fields:'user(emailAddress,me)'},
      {...fixedOptions,...(boundary?{signal:boundary.signal}:{})});
    const result=await (boundary?boundary.run(request):request());
    if(result?.data?.user?.me!==true||!sameOwner(result.data.user.emailAddress,ownerEmail))fail('drive_owner_unverified');
  }
  // The client may stall during authorization before the HTTP timer starts.
  async function verifyAccount(){
    const boundary=readDeadline(()=>{},fixedOptions.timeout);
    try{await readAccount(boundary);boundary.check();}
    catch(error){fail(safeReason(error));}
    finally{boundary.close();}
  }
  async function metadata(source,boundary){
    const result=await boundary.run(()=>drive.files.get({fileId:source.fileId,fields:'id,name,mimeType,size,sha256Checksum,md5Checksum,version,trashed,shared,ownedByMe,driveId,owners(emailAddress,me),capabilities(canDownload)',supportsAllDrives:true},{...fixedOptions,signal:boundary.signal}));
    const f=result?.data;
    if(!f||f.id!==source.fileId||f.name!==source.fileName||f.mimeType!=='application/pdf'||
       String(f.size)!==String(source.byteLength)||f.sha256Checksum!==source.sha256||
       typeof f.md5Checksum!=='string'||!/^[a-f0-9]{32}$/i.test(f.md5Checksum)||
       typeof f.version!=='string'||!/^[1-9][0-9]*$/.test(f.version)||
       f.trashed!==false||f.shared!==false||f.ownedByMe!==true||f.driveId!=null||
       f.capabilities?.canDownload!==true||!Array.isArray(f.owners)||f.owners.length!==1||
       f.owners[0].me!==true||!sameOwner(f.owners[0].emailAddress,ownerEmail))fail('drive_metadata_unverified');
    const page=await boundary.run(()=>drive.permissions.list({fileId:source.fileId,fields:'nextPageToken,permissions(type,role,emailAddress,deleted,pendingOwner)',pageSize:100,supportsAllDrives:true},{...fixedOptions,signal:boundary.signal}));
    const p=page?.data?.permissions;
    if(!Array.isArray(p)||p.length!==1||page.data.nextPageToken||
       p[0]?.type!=='user'||p[0]?.role!=='owner'||p[0].deleted===true||p[0].pendingOwner===true||
       !sameOwner(p[0].emailAddress,ownerEmail))fail('drive_owner_unverified');
    return {version:f.version,md5:f.md5Checksum.toLowerCase()};
  }
  async function read(source){
    if(!validSource(source))fail('drive_claim_unverified');
    let bytes,stream,reader,iterator,successful=false,stopped=false;
    const stop=()=>{if(!stopped){stopped=true;stopStream(stream,reader,iterator);}};
    const boundary=readDeadline(stop);
    try{
      await readAccount(boundary);
      const before=await metadata(source,boundary);
      const response=await boundary.run(()=>drive.files.get({fileId:source.fileId,alt:'media',supportsAllDrives:true},
        {...fixedOptions,responseType:'stream',signal:boundary.signal}),value=>stopStream(value?.data));
      stream=response?.data;
      if(typeof stream?.getReader==='function')reader=stream.getReader();
      else if(typeof stream?.[Symbol.asyncIterator]==='function')iterator=stream[Symbol.asyncIterator]();
      else fail('drive_read_unavailable');
      bytes=Buffer.alloc(source.byteLength);
      let size=0;
      for(;;){
        const result=await boundary.run(()=>reader?reader.read():iterator.next(),wipeChunk);
        if(result?.done)break;
        const part=result?.value;
        try{
          boundary.check();
          if(!(part instanceof Uint8Array)||size+part.byteLength>bytes.length)fail('drive_bytes_unverified');
          bytes.set(part,size);size+=part.byteLength;
        }finally{if(part instanceof Uint8Array)part.fill(0);}
      }
      boundary.check();
      if(size!==bytes.length||digest(bytes)!==source.sha256||
         createHash('md5').update(bytes).digest('hex')!==before.md5||
         !bytes.subarray(0,5).equals(Buffer.from('%PDF-'))||
         !bytes.subarray(-2048).includes(Buffer.from('%%EOF')))fail('drive_bytes_unverified');
      // Refuse a file changed, transferred, or shared while reading it.
      await readAccount(boundary);
      const after=await metadata(source,boundary);
      if(after.version!==before.version||after.md5!==before.md5)fail('drive_metadata_unverified');
      boundary.check();
      successful=true;return bytes;
    }catch(e){fail(safeReason(e));}
    finally{
      boundary.close();stop();
      if(!successful)bytes?.fill(0);
    }
  }
  return {verifyAccount,read};
}

// Wrap the existing authenticated PC worker transport, not the browser or the
// queue lease implementation. Legacy runOne still validates the bytes, reserves
// the job before notebook effects, checks exact account/target/restricted share,
// refuses an existing source title, submits exactly once, and verifies citations.
// The shared watch runtime binds this only when its trusted in-process host
// supplies an already-authorized client. The ordinary CLI remains legacy-only.
// No extra worker, authentication flow, or deployment is created.
export function bindPrivateDriveTransport({post,drive,settings,onReadiness=()=>{},transport=TRANSPORT}){
  if(typeof post!=='function')fail('drive_read_unavailable');
  let activeTransport=transport===REUSE_TRANSPORT?REUSE_TRANSPORT:TRANSPORT;
  const reader=createPrivateDriveReader(drive,settings.ownerEmail);
  let advertised=false,pending=null;
  return async payload=>{
    if(payload?.operation==='ready_poll'){
      advertised=false;
      onReadiness({ownerVerified:false,receiverReady:false});
      try{await reader.verifyAccount();}catch{return post(payload);}
      onReadiness({ownerVerified:true,receiverReady:false});
      let response;
      try{
        response=await post({...payload,transport:activeTransport});
      }catch(error){
        // Graceful downgrade when a Phase 2 worker talks to an older PR #341 server.
        if(activeTransport===REUSE_TRANSPORT&&error?.message==='worker_poll_rejected'){
          activeTransport=TRANSPORT;
          response=await post({...payload,transport:activeTransport});
        }else throw error;
      }
      advertised=!!response&&Object.keys(response).length===3&&response.claimPerformed===false&&
        response.startsNewWork===false&&['work_available','idle'].includes(response.status);
      onReadiness({ownerVerified:true,receiverReady:advertised,transport:activeTransport});
      return response;
    }
    if(payload?.operation==='claim'){
      if(pending)fail('drive_claim_unverified');
      const job=await post(advertised?{...payload,transport:activeTransport}:payload);
      if(job?.reuseOperation&&REUSE_KINDS.has(job.reuseOperation)){
        if(!advertised||job.status!=='claimed'||!UUID.test(job.jobId??'')||!SHA.test(job.lease??''))
          fail('drive_claim_unverified');
        // Reuse operations may optionally attach a pinned Drive source to corroborate original bytes/text.
        if(job.driveSource===undefined)return job;
        pending={jobId:job.jobId,lease:job.lease,proof:null,failure:null,reuse:true};
        let bytes;
        try{
          if(!validSource(job.driveSource))fail('drive_claim_unverified');
          bytes=await reader.read(job.driveSource);
          pending.proof={fileId:job.driveSource.fileId,sha256:job.driveSource.sha256,ownerOnly:true,originalBytesVerified:true,method:'drive.files.get_media'};
          return {...job,pdfBase64:bytes.toString('base64')};
        }catch(e){
          pending.failure=safeReason(e);
          const rejected={...job};delete rejected.pdfBase64;
          return {...rejected,driveVerificationError:pending.failure};
        }finally{bytes?.fill(0);}
      }
      if(job?.driveSource===undefined)return job;
      if(!advertised||job.status!=='claimed'||!UUID.test(job.jobId??'')||!SHA.test(job.lease??''))
        fail('drive_claim_unverified');
      pending={jobId:job.jobId,lease:job.lease,proof:null,failure:null};
      let bytes,validated;
      try{
        const source=sourceOf(job,settings);
        bytes=await reader.read(source);
        const material={...job,pdfBase64:bytes.toString('base64')};
        validated=validJob(material,settings);
        pending.proof={fileId:source.fileId,sha256:source.sha256,ownerOnly:true,originalBytesVerified:true,method:'drive.files.get_media'};
        return material;
      }catch(e){
        pending.failure=safeReason(e);
        // Feed the original claimed ID/lease into runOne's existing unverified
        // completion path. Never return partial bytes or start another job.
        const rejected={...job};delete rejected.pdfBase64;
        return rejected;
      }finally{bytes?.fill(0);validated?.fill(0);}
    }
    if(payload?.operation==='complete'&&pending){
      if(payload.jobId!==pending.jobId||payload.lease!==pending.lease||
         Object.hasOwn(payload,'driveProof')||Object.hasOwn(payload,'driveFailure'))
        fail('drive_claim_unverified');
      if(payload.outcome==='completed'&&!pending.proof&&!pending.reuse)fail('drive_claim_unverified');
      const receipt=payload.outcome==='completed'?{...payload,...(pending.proof?{driveProof:pending.proof}:{})}:
        {...payload,...(pending.failure?{driveFailure:pending.failure}:{})};
      const result=await post(receipt);
      // Unknown delivery retains the same proof for runOne's identical retry.
      if(result?.status===payload.outcome)pending=null;
      return result;
    }
    return post(payload);
  };
}
