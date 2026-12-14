import {createHash} from 'node:crypto';
import {MAX_PDF,digest,validJob} from './local.mjs';
import {notebookId} from './session.mjs';

const TRANSPORT='private_drive_v1';
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const SHA=/^[a-f0-9]{64}$/;
const fixedOptions=Object.freeze({timeout:20000,retry:false,maxRedirects:0});
const failures=new Set(['drive_owner_unverified','drive_metadata_unverified','drive_bytes_unverified','drive_read_unavailable','drive_claim_unverified']);
const fail=reason=>{throw Error(reason);};
const safeReason=e=>failures.has(e?.message)?e.message:'drive_read_unavailable';
const sameOwner=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const sourceKeys=['fileId','fileName','byteLength','sha256'];

function validSource(s){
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

  async function verifyAccount(){
    const result=await drive.about.get({fields:'user(emailAddress,me)'},{...fixedOptions});
    if(result?.data?.user?.me!==true||!sameOwner(result.data.user.emailAddress,ownerEmail))fail('drive_owner_unverified');
  }
  async function metadata(source){
    const result=await drive.files.get({fileId:source.fileId,fields:'id,name,mimeType,size,sha256Checksum,md5Checksum,version,trashed,shared,ownedByMe,driveId,owners(emailAddress,me),capabilities(canDownload)',supportsAllDrives:true},{...fixedOptions});
    const f=result?.data;
    if(!f||f.id!==source.fileId||f.name!==source.fileName||f.mimeType!=='application/pdf'||
       String(f.size)!==String(source.byteLength)||f.sha256Checksum!==source.sha256||
       typeof f.md5Checksum!=='string'||!/^[a-f0-9]{32}$/i.test(f.md5Checksum)||
       typeof f.version!=='string'||!/^[1-9][0-9]*$/.test(f.version)||
       f.trashed!==false||f.shared!==false||f.ownedByMe!==true||f.driveId!=null||
       f.capabilities?.canDownload!==true||!Array.isArray(f.owners)||f.owners.length!==1||
       f.owners[0].me!==true||!sameOwner(f.owners[0].emailAddress,ownerEmail))fail('drive_metadata_unverified');
    const page=await drive.permissions.list({fileId:source.fileId,fields:'nextPageToken,permissions(type,role,emailAddress,deleted,pendingOwner)',pageSize:100,supportsAllDrives:true},{...fixedOptions});
    const p=page?.data?.permissions;
    if(!Array.isArray(p)||p.length!==1||page.data.nextPageToken||
       p[0]?.type!=='user'||p[0]?.role!=='owner'||p[0].deleted===true||p[0].pendingOwner===true||
       !sameOwner(p[0].emailAddress,ownerEmail))fail('drive_owner_unverified');
    return {version:f.version,md5:f.md5Checksum.toLowerCase()};
  }
  async function read(source){
    if(!validSource(source))fail('drive_claim_unverified');
    let bytes,stream,successful=false;
    try{
      await verifyAccount();
      const before=await metadata(source);
      const response=await drive.files.get({fileId:source.fileId,alt:'media',supportsAllDrives:true},
        {...fixedOptions,responseType:'stream'});
      stream=response?.data;
      if(!stream||typeof stream[Symbol.asyncIterator]!=='function')fail('drive_read_unavailable');
      bytes=Buffer.alloc(source.byteLength);
      let size=0;
      for await(const part of stream){
        if(!(part instanceof Uint8Array)||size+part.byteLength>bytes.length)fail('drive_bytes_unverified');
        bytes.set(part,size);size+=part.byteLength;
      }
      if(size!==bytes.length||digest(bytes)!==source.sha256||
         createHash('md5').update(bytes).digest('hex')!==before.md5||
         !bytes.subarray(0,5).equals(Buffer.from('%PDF-'))||
         !bytes.subarray(-2048).includes(Buffer.from('%%EOF')))fail('drive_bytes_unverified');
      // Refuse a file changed, transferred, or shared while reading it.
      await verifyAccount();
      const after=await metadata(source);
      if(after.version!==before.version||after.md5!==before.md5)fail('drive_metadata_unverified');
      successful=true;return bytes;
    }catch(e){fail(safeReason(e));}
    finally{
      try{stream?.destroy?.();}catch{}
      if(!successful)bytes?.fill(0);
    }
  }
  return {verifyAccount,read};
}

// Wrap the existing authenticated PC worker transport, not the browser or the
// queue lease implementation. Legacy runOne still validates the bytes, reserves
// the job before notebook effects, checks exact account/target/restricted share,
// refuses an existing source title, submits exactly once, and verifies citations.
// This adapter is deliberately not enabled by the installed --watch command.
// A local host with a reviewed already-authorized Drive client must bind it
// explicitly. No extra worker, authentication flow, or deployment is created.
export function bindPrivateDriveTransport({post,drive,settings}){
  if(typeof post!=='function')fail('drive_read_unavailable');
  const reader=createPrivateDriveReader(drive,settings.ownerEmail);
  let advertised=false,pending=null;
  return async payload=>{
    if(payload?.operation==='ready_poll'){
      advertised=false;
      try{await reader.verifyAccount();}catch{return post(payload);}
      const response=await post({...payload,transport:TRANSPORT});
      advertised=response?.status==='work_available'||response?.status==='idle';
      return response;
    }
    if(payload?.operation==='claim'){
      if(pending)fail('drive_claim_unverified');
      const job=await post(advertised?{...payload,transport:TRANSPORT}:payload);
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
      if(payload.outcome==='completed'&&!pending.proof)fail('drive_claim_unverified');
      const receipt=payload.outcome==='completed'?{...payload,driveProof:pending.proof}:
        {...payload,...(pending.failure?{driveFailure:pending.failure}:{})};
      const result=await post(receipt);
      // Unknown delivery retains the same proof for runOne's identical retry.
      if(result?.status===payload.outcome)pending=null;
      return result;
    }
    return post(payload);
  };
}
