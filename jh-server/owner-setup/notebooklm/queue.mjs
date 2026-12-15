import {createHash,createHmac,createCipheriv,createDecipheriv,randomBytes,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {openSync,closeSync,constants,lstatSync} from 'node:fs';
import {join} from 'node:path';

export const MAX_PDF=64*1024*1024;
// Distinct queue state, not a generic URL or new file-host permission. An old
// server/worker can never claim a drive_queued record as an attachment.
export const DRIVE_TRANSPORT='private_drive_v1';
const publicState=state=>state==='drive_queued'?'queued':state;
const driveFailures=new Set(['drive_owner_unverified','drive_metadata_unverified','drive_bytes_unverified','drive_read_unavailable','drive_claim_unverified']);
export function driveSource(value){
  if(!value||typeof value!=='object'||Array.isArray(value)||
    Object.keys(value).length!==4||Object.keys(value).some(k=>!['fileId','fileName','byteLength','sha256'].includes(k))||
    typeof value.fileId!=='string'||!/^[A-Za-z0-9_-]{1,256}$/.test(value.fileId)||
    !line(value.fileName,255)||!/^[^/\\]+\.pdf$/iu.test(value.fileName)||
    !Number.isSafeInteger(value.byteLength)||value.byteLength<1||value.byteLength>MAX_PDF||
    typeof value.sha256!=='string'||!/^[a-f0-9]{64}$/.test(value.sha256))return null;
  return {fileId:value.fileId,fileName:value.fileName,byteLength:value.byteLength,sha256:value.sha256};
}
export const hash=value=>createHash('sha256').update(value).digest('hex');
export const line=(x,max)=>typeof x==='string' && x.length>0 && x.length<=max && x.trim()===x && !/[\u0000-\u001f\u007f]/u.test(x);
export const block=(x,max)=>typeof x==='string' && x.trim().length>0 && x.length<=max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(x);
export function notebookUrl(value){
  try {
    const url=new URL(value);
    if(!['https://notebook.google.com','https://notebooklm.google.com'].includes(url.origin)||url.username||url.password||
       !/^\/(?:u\/\d+\/)?notebook\/[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\/?$/i.test(url.pathname)) return null;
    const accounts=url.searchParams.getAll('authuser');
    return url.origin+url.pathname+(accounts.length===1 && /^\d{1,4}$/.test(accounts[0]) ? '?authuser='+accounts[0] : '');
  } catch {return null;}
}
export function target(value){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!['title','url'].includes(k))||
     (!value.title&&!value.url)||(value.title!=null&&!line(value.title,240))||(value.url!=null&&!notebookUrl(value.url)))return null;
  return {...(value.title?{title:value.title}:{}),...(value.url?{url:notebookUrl(value.url)}:{})};
}
function validResult(input,job){
  if(!block(input.answer,24000)||input.ownerMatched!==true||input.restricted!==true||input.question!==job.question||
     input.sourceSha256!==job.sha256||input.sourceTitle!==job.fileName||!line(input.notebookTitle,240)||
     !notebookUrl(input.notebookUrl)||!Array.isArray(input.citations)||!input.citations.length||input.citations.length>30||
     !input.citations.every(c=>c?.title===job.fileName&&block(c.quote,2048))||
     (job.notebook.title&&job.notebook.title!==input.notebookTitle))return null;
  if(job.driveSource){
    const p=input.driveProof;
    if(!p||Object.keys(p).length!==5||p.fileId!==job.driveSource.fileId||p.sha256!==job.sha256||
       p.ownerOnly!==true||p.originalBytesVerified!==true||p.method!=='drive.files.get_media')return null;
  }else if(input.driveProof!==undefined)return null;
  const id=url=>new URL(url).pathname.split('/').filter(Boolean).at(-1).toLowerCase();
  if(job.notebook.url && id(job.notebook.url)!==id(input.notebookUrl))return null;
  return {answer:input.answer,citations:input.citations.map(c=>({title:c.title,quote:c.quote})),
    notebookUrl:notebookUrl(input.notebookUrl),notebookTitle:input.notebookTitle,
    ...(job.driveSource?{sourceTransport:'private_drive',sourceVerified:true}:{})};
}
export function openNotebookQueue(config,key,{clock=Date.now}={}){
  const file=join(config.stateDir,'private-notebooklm.sqlite');
  const fd=openSync(file,constants.O_CREAT|constants.O_RDWR|constants.O_NOFOLLOW,0o600);closeSync(fd);
  const st=lstatSync(file);
  if(!st.isFile()||st.nlink!==1||(st.mode&0o077))throw Error('notebook_state_unavailable');
  const secret=createHmac('sha256',key).update('JH-private-notebooklm-v1/'+config.accountDigest).digest();
  const db=new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON; PRAGMA busy_timeout=4000; CREATE TABLE IF NOT EXISTS private_pdf_jobs(id TEXT PRIMARY KEY,dedupe TEXT UNIQUE,session TEXT NOT NULL,worker TEXT NOT NULL,state TEXT NOT NULL,expires INTEGER NOT NULL,lease TEXT,payload BLOB,result BLOB); CREATE TABLE IF NOT EXISTS notebooklm_attachment_aliases(locator TEXT PRIMARY KEY,job_id TEXT NOT NULL REFERENCES private_pdf_jobs(id) ON DELETE CASCADE); CREATE TABLE IF NOT EXISTS notebooklm_expired_jobs(digest TEXT PRIMARY KEY); CREATE TABLE IF NOT EXISTS notebooklm_expired_attachments(locator TEXT PRIMARY KEY)');
  let lastReady=null,lastWorker=null,lastTransport=null;
  const mac=v=>createHmac('sha256',secret).update(JSON.stringify(v)).digest('hex');
  function seal(id,value){
    const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',secret,iv);cipher.setAAD(Buffer.from(id));
    return Buffer.concat([iv,cipher.update(value),cipher.final(),cipher.getAuthTag()]);
  }
  function open(id,value){
    const b=Buffer.from(value),d=createDecipheriv('aes-256-gcm',secret,b.subarray(0,12));
    d.setAAD(Buffer.from(id));d.setAuthTag(b.subarray(-16));return Buffer.concat([d.update(b.subarray(12,-16)),d.final()]);
  }
  function prune(){
    const now=clock();
    db.exec('SAVEPOINT notebook_expire');
    try{
      db.prepare('INSERT OR IGNORE INTO notebooklm_expired_jobs SELECT dedupe FROM private_pdf_jobs WHERE expires<=?').run(now);
      db.prepare('INSERT OR IGNORE INTO notebooklm_expired_attachments SELECT a.locator FROM notebooklm_attachment_aliases a JOIN private_pdf_jobs j ON j.id=a.job_id WHERE j.expires<=?').run(now);
      db.prepare('DELETE FROM private_pdf_jobs WHERE expires<=?').run(now);
      db.exec('RELEASE notebook_expire');
    } catch(error){db.exec('ROLLBACK TO notebook_expire; RELEASE notebook_expire');throw error;}
  }
  prune();
  const cleanup=setInterval(prune,60000);cleanup.unref();
  function transaction(fn){db.exec('BEGIN IMMEDIATE');try{const result=fn();db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}}
  const ready=worker=>typeof worker==='string' && lastWorker===worker && lastReady!==null && clock()>=lastReady && clock()-lastReady<60000;
  const readyDrive=worker=>ready(worker)&&lastTransport===DRIVE_TRANSPORT;
  const notebookKey=notebook=>notebook.url?['id',new URL(notebook.url).pathname.split('/').filter(Boolean).at(-1).toLowerCase(),notebook.title??null]:['title',notebook.title];
  const locator=(session,fileId,notebook,question)=>mac(['attachment',session,fileId,notebookKey(notebook),question]);
  function locate(session,fileId,notebook,question){
    prune();
    const prior=db.prepare('SELECT j.id,j.state FROM notebooklm_attachment_aliases a JOIN private_pdf_jobs j ON j.id=a.job_id WHERE a.locator=? AND j.session=?')
      .get(locator(session,fileId,notebook,question),mac(session));
    if(prior)return {status:publicState(prior.state),jobId:prior.id};
    return db.prepare('SELECT 1 FROM notebooklm_expired_attachments WHERE locator=?').get(locator(session,fileId,notebook,question))?
      {status:'request_expired'}:null;
  }
  function enqueue(session,file,notebook,question,bytes,fileId,worker){
    if(!ready(worker))return {status:'worker_not_connected'};
    const sha256=hash(bytes),dedupe=mac([sha256,notebookKey(notebook),question]);
    const bind=id=>db.prepare('INSERT OR IGNORE INTO notebooklm_attachment_aliases VALUES(?,?)').run(locator(session,fileId,notebook,question),id);
    return transaction(()=>{
      prune();const prior=db.prepare('SELECT id,session,state FROM private_pdf_jobs WHERE dedupe=?').get(dedupe);
      if(prior){
        if(prior.session!==mac(session))return {status:'not_available_for_this_session'};
        bind(prior.id);return {status:publicState(prior.state),jobId:prior.id};
      }
      if(db.prepare('SELECT 1 FROM notebooklm_expired_jobs WHERE digest=?').get(dedupe))return {status:'request_expired'};
      if(db.prepare('SELECT count(*) AS total FROM private_pdf_jobs').get().total>=32)return {status:'queue_full'};
      const id=randomUUID(),header=Buffer.from(JSON.stringify({fileName:file.fileName,sha256,byteLength:bytes.length,notebook,question})+'\n');
      const data=Buffer.concat([header,bytes]);
      try{db.prepare('INSERT INTO private_pdf_jobs(id,dedupe,session,worker,state,expires,payload) VALUES(?,?,?,?,?,?,?)')
        .run(id,dedupe,mac(session),mac(worker),'queued',clock()+3600000,seal(id,data));}finally{data.fill(0);}
      bind(id);return {status:'queued',jobId:id};
    });
  }
  // Reconcile exact original requests before creating a new job. The Drive
  // alias is domain-separated from legacy attachment IDs; both transports
  // share the original content/notebook/question dedupe and tombstones.
  function enqueueDrive(session,source,notebook,question,worker){
    source=driveSource(source);
    notebook=target(notebook);
    if(!source||!notebook?.url||!notebook.title||!block(question,2000))return {status:'invalid_drive_request'};
    const dedupe=mac([source.sha256,notebookKey(notebook),question]);
    const alias=mac(['private-drive-attachment-v1',session,source.fileId,notebookKey(notebook),question]);
    const bind=id=>db.prepare('INSERT OR IGNORE INTO notebooklm_attachment_aliases VALUES(?,?)').run(alias,id);
    return transaction(()=>{
      prune();
      const located=db.prepare('SELECT j.id,j.dedupe,j.session,j.state FROM notebooklm_attachment_aliases a JOIN private_pdf_jobs j ON j.id=a.job_id WHERE a.locator=?').get(alias);
      if(located){
        if(located.session!==mac(session))return {status:'not_available_for_this_session'};
        if(located.dedupe!==dedupe)return {status:'drive_source_changed'};
        return {status:publicState(located.state),jobId:located.id};
      }
      if(db.prepare('SELECT 1 FROM notebooklm_expired_attachments WHERE locator=?').get(alias))return {status:'request_expired'};
      const prior=db.prepare('SELECT id,session,state FROM private_pdf_jobs WHERE dedupe=?').get(dedupe);
      if(prior){
        if(prior.session!==mac(session))return {status:'not_available_for_this_session'};
        bind(prior.id);return {status:publicState(prior.state),jobId:prior.id};
      }
      if(db.prepare('SELECT 1 FROM notebooklm_expired_jobs WHERE digest=?').get(dedupe))return {status:'request_expired'};
      if(!readyDrive(worker))return {status:'drive_receiver_not_ready',startsNewWork:false};
      if(db.prepare('SELECT count(*) AS total FROM private_pdf_jobs').get().total>=32)return {status:'queue_full'};
      const id=randomUUID(),header=Buffer.from(JSON.stringify({fileName:source.fileName,sha256:source.sha256,
        byteLength:source.byteLength,notebook,question,driveSource:source})+'\n');
      try{db.prepare('INSERT INTO private_pdf_jobs(id,dedupe,session,worker,state,expires,payload) VALUES(?,?,?,?,?,?,?)')
        .run(id,dedupe,mac(session),mac(worker),'drive_queued',clock()+3600000,seal(id,header));}finally{header.fill(0);}
      bind(id);return {status:'queued',jobId:id};
    });
  }
  function unpack(row,includeBytes=true){
    const data=open(row.id,row.payload);
    try{const cut=data.indexOf(10),header=JSON.parse(data.subarray(0,cut).toString());return {...header,
      ...(includeBytes&&!header.driveSource?{pdfBase64:data.subarray(cut+1).toString('base64')}:{})};}
    finally{data.fill(0);}
  }
  // An authenticated, owner-checked worker can advertise readiness without
  // receiving any PDF, lease or job ID. Idle observation is safe to repeat
  // across a lost HTTP response or server restart. It never prunes or claims.
  function observeReady(worker,transport=null){
    const now=clock(),drive=transport===DRIVE_TRANSPORT;
    const row=db.prepare("SELECT state FROM private_pdf_jobs WHERE worker=? AND expires>? AND (state IN ('claimed','queued') OR (?=1 AND state='drive_queued')) ORDER BY CASE state WHEN 'claimed' THEN 0 ELSE 1 END LIMIT 1").get(mac(worker),now,drive?1:0);
    lastWorker=worker;lastTransport=drive?DRIVE_TRANSPORT:null;
    lastReady=row?.state==='claimed'?null:now;
    return {status:row?.state==='claimed'?'reconciliation_required':row?'work_available':'idle',
      claimPerformed:false,startsNewWork:false};
  }
  function claim(worker,transport=null){
    const drive=transport===DRIVE_TRANSPORT;
    if(drive&&!readyDrive(worker))return {status:'drive_receiver_not_ready'};
    lastWorker=worker;lastReady=clock();lastTransport=drive?DRIVE_TRANSPORT:null;
    return transaction(()=>{
      prune();
      if(drive&&db.prepare("SELECT 1 FROM private_pdf_jobs WHERE worker=? AND state='claimed'").get(mac(worker)))
        return {status:'reconciliation_required'};
      const row=db.prepare("SELECT * FROM private_pdf_jobs WHERE (state='queued' OR (?=1 AND state='drive_queued')) AND worker=? ORDER BY rowid LIMIT 1").get(drive?1:0,mac(worker));
      if(!row)return {status:'idle'};
      const lease=randomBytes(32).toString('hex'),job=unpack(row);
      db.prepare("UPDATE private_pdf_jobs SET state='claimed',lease=? WHERE id=?").run(mac(lease),row.id);
      return {status:'claimed',jobId:row.id,lease,...job};
    });
  }
  function complete(input,worker){
    return transaction(()=>{
      prune();const row=db.prepare('SELECT * FROM private_pdf_jobs WHERE id=?').get(input.jobId);
      if(!row||row.worker!==mac(worker)||row.lease!==mac(input.lease))return {status:'job_unavailable'};
      if(['completed','unverified'].includes(row.state))return {status:row.state};
      if(row.state!=='claimed')return {status:'job_unavailable'};
      const job=unpack(row,false);
      const result=input.outcome==='completed'?validResult(input,job):null;
      if(input.outcome==='completed'&&!result)return {status:'evidence_unverified'};
      const state=result?'completed':'unverified';
      // Only a bounded local Drive failure code, never upstream error text or
      // provider identifiers. Other outcomes keep the old evidence semantics.
      const stored=result??(job.driveSource?{sourceTransport:'private_drive',sourceVerified:false,
        ...(driveFailures.has(input.driveFailure)?{reason:input.driveFailure}:{})}:null);
      db.prepare('UPDATE private_pdf_jobs SET state=?,payload=NULL,result=? WHERE id=?').run(state,
        stored?seal(row.id+'/reply',Buffer.from(JSON.stringify(stored))):null,row.id);
      return {status:state};
    });
  }
  function status(session,id){
    const row=db.prepare('SELECT id,state,result FROM private_pdf_jobs WHERE id=? AND session=? AND expires>?').get(id,mac(session),clock());
    if(!row)return {status:'job_unavailable'};
    return {status:publicState(row.state),jobId:id,...(row.result?JSON.parse(open(id+'/reply',row.result).toString()):{})};
  }
  return {ready,readyDrive,locate,enqueue,enqueueDrive,observeReady,claim,complete,status,close(){clearInterval(cleanup);secret.fill(0);db.close();}};
}
