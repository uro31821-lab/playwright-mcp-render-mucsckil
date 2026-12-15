import {createHash,createHmac,createCipheriv,createDecipheriv,randomBytes,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {openSync,closeSync,constants,lstatSync} from 'node:fs';
import {join} from 'node:path';

export const MAX_PDF=64*1024*1024;
// Distinct queue state, not a generic URL or new file-host permission. An old
// server/worker can never claim a drive_queued record as an attachment.
export const DRIVE_TRANSPORT='private_drive_v1';
export const REUSE_TRANSPORT='private_drive_reuse_v2';
export const REUSE_OPERATIONS=Object.freeze(['find_notebook','find_source','read_existing_answer','ask_existing_source']);
const REUSE_CLASSIFICATIONS=new Set([
  'exact_original_verified','existing_candidate_found','new_source',
  'same_name_different_source','identity_unverifiable','user_confirmation_required'
]);
const publicState=state=>(state==='drive_queued'||state==='reuse_queued')?'queued':state;
const driveFailures=new Set([
  'drive_owner_unverified','drive_metadata_unverified','drive_bytes_unverified','drive_read_unavailable','drive_claim_unverified',
  'existing_source_not_found','existing_source_identity_unverified','existing_answer_not_found','latest_answer_unverified','candidate_selection_stale',
  'duplicate_question_detected','question_submission_failed','question_submission_unverified','answer_generation_timeout',
  'notebooklm_ui_changed','owner_account_unverified','google_sign_in_required','google_account_selection_required',
  'sharing_unverified','private_owner_unverified','notebook_title_unverified','other_provider_page'
]);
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
const uuidRe=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
function validCitationsList(list,expectedTitle=null){
  if(!Array.isArray(list)||!list.length||list.length>30)return null;
  const out=[];
  for(const c of list){
    if(!c||typeof c!=='object'||!line(c.title,255)||!block(c.quote,2048))return null;
    if(expectedTitle&&c.title!==expectedTitle)return null;
    const page=typeof c.page==='string'&&line(c.page,32)?c.page:'미확인';
    const number=Number.isSafeInteger(c.number)&&c.number>=1&&c.number<=999?c.number:undefined;
    out.push({...(number!==undefined?{number}:{}),title:c.title,quote:c.quote,page,
      ...(typeof c.verifiedAgainstOriginal==='boolean'?{verifiedAgainstOriginal:c.verifiedAgainstOriginal}:{})});
  }
  return out;
}
function validReuseResult(input,job){
  if(input.ownerMatched!==true)return null;
  const op=job.reuseOperation;
  if(op==='find_notebook'){
    if(input.createsNewNotebook!==false||!['exact_match','candidates_found','not_found'].includes(input.status)||
       !Array.isArray(input.candidates)||input.candidates.length>10)return null;
    const candidates=[];
    for(let i=0;i<input.candidates.length;i++){
      const c=input.candidates[i];
      if(!c||c.number!==i+1||!uuidRe.test(c.notebookId??'')||!line(c.title,240)||!notebookUrl(c.url))return null;
      candidates.push({number:c.number,notebookId:c.notebookId.toLowerCase(),title:c.title,url:notebookUrl(c.url),
        sourceCount:Number.isSafeInteger(c.sourceCount)&&c.sourceCount>=0?c.sourceCount:null});
    }
    const selected=input.selected?candidates.find(c=>c.notebookId===String(input.selected.notebookId??'').toLowerCase())??null:null;
    if(input.status==='exact_match'&&!selected)return null;
    return {reuseOperation:op,discoveryStatus:input.status,createsNewNotebook:false,
      requiresUserChoice:Boolean(input.requiresUserChoice),selected,candidates,
      totalNotebooks:Number.isSafeInteger(input.totalNotebooks)?input.totalNotebooks:candidates.length};
  }
  const proof=input.driveProof,source=job.driveSource;
  const verified=!!(source && proof?.ownerOnly===true && proof.originalBytesVerified===true &&
    proof.method==='drive.files.get_media' && proof.fileId===source.fileId && proof.sha256===source.sha256);
  if(source&&!verified)return null;
  const id=url=>notebookUrl(url)?.split('?')[0].split('/').filter(Boolean).at(-1)?.toLowerCase();
  if(job.notebook?.url && id(job.notebook.url)!==id(input.notebookUrl))return null;
  if(job.notebook?.title && job.notebook.title!==input.notebookTitle)return null;
  if(op==='find_source'){
    if(input.classification?.reuseAllowed===true && (!verified || input.classification.code!=='exact_original_verified'))return null;
    if(input.restricted!==true||!line(input.notebookTitle,240)||!notebookUrl(input.notebookUrl)||
       !input.classification||!REUSE_CLASSIFICATIONS.has(input.classification.code)||
       !line(input.classification.labelKo,64)||!Array.isArray(input.existingSources)||input.existingSources.length>100)return null;
    const existingSources=input.existingSources
      .filter(s=>s&&line(s.title,255))
      .map(s=>({title:s.title,sourceId:line(s.sourceId,128)?s.sourceId:null,
        sourceKind:['drive_pdf','uploaded_pdf','unknown'].includes(s.sourceKind)?s.sourceKind:'unknown',
        checked:Boolean(s.checked)}));
    return {reuseOperation:op,notebookUrl:notebookUrl(input.notebookUrl),notebookTitle:input.notebookTitle,
      existingSources,classification:{
        code:input.classification.code,labelKo:input.classification.labelKo,
        reuseAllowed:Boolean(input.classification.reuseAllowed),
        reuploadBlocked:Boolean(input.classification.reuploadBlocked),
        overwriteBlocked:Boolean(input.classification.overwriteBlocked),
        deleteBlocked:Boolean(input.classification.deleteBlocked),
        requiresUserConfirmation:Boolean(input.classification.requiresUserConfirmation),
        ...(line(input.classification.reason,120)?{reason:input.classification.reason}:{}),
      }};
  }
  if(op==='read_existing_answer'){
    if(input.restricted!==true||input.answerOrigin!=='existing_readback'||input.askedNewQuestion!==false||
       input.readOnly!==true||!line(input.notebookTitle,240)||!notebookUrl(input.notebookUrl))return null;
    if(input.readbackStatus==='candidates_found'){
      if(input.requiresUserChoice!==true||!Array.isArray(input.candidates)||input.candidates.length<2||input.candidates.length>10)return null;
      const candidates=[];
      for(let i=0;i<input.candidates.length;i++){
        const c=input.candidates[i];
        if(!c||c.number!==i+1||!Number.isSafeInteger(c.turnIndex)||c.turnIndex<0||!block(c.question,2000)||
           typeof c.answerPreview!=='string'||c.answerPreview.length>240)return null;
        candidates.push({number:c.number,turnIndex:c.turnIndex,question:c.question,answerPreview:c.answerPreview,
          sourceTitles:Array.isArray(c.sourceTitles)?c.sourceTitles.filter(t=>line(t,255)):[],
          citationCount:Number.isSafeInteger(c.citationCount)&&c.citationCount>=0?c.citationCount:0,
          verified:Boolean(c.verified)});
      }
      return {reuseOperation:op,answerOrigin:'existing_readback',readbackStatus:'candidates_found',
        requiresUserChoice:true,readOnly:true,askedNewQuestion:false,
        originalVerified:false,originalVerificationStatus:'candidates_selection_required',
        notebookUrl:notebookUrl(input.notebookUrl),notebookTitle:input.notebookTitle,
        ...(line(input.sourceTitle,255)?{sourceTitle:input.sourceTitle}:{}),
        candidates,matchedTurnCount:candidates.length};
    }
    if(!block(input.question,2000)||!block(input.answer,24000))return null;
    const citations=validCitationsList(input.citations,job.sourceTitle??null);
    if(!citations)return null;
    const allVerifiedAgainstOriginal=citations.every(c=>c.verifiedAgainstOriginal===true);
    const originalVerified=input.originalVerified===true;
    // Never mark an uncorroborated citation readback as original-verified.
    if(originalVerified&&(!verified||!allVerifiedAgainstOriginal))return null;
    if(!verified&&citations.some(c=>c.verifiedAgainstOriginal===true))return null;
    return {reuseOperation:op,answerOrigin:'existing_readback',readbackStatus:'verified_answer',
      readOnly:true,askedNewQuestion:false,
      originalVerified,
      originalVerificationStatus:originalVerified?'verified_against_original':'citation_observed_only',
      notebookUrl:notebookUrl(input.notebookUrl),notebookTitle:input.notebookTitle,
      ...(line(input.sourceTitle,255)?{sourceTitle:input.sourceTitle}:{}),
      question:input.question,answer:input.answer,citations,
      matchedTurnCount:Number.isSafeInteger(input.matchedTurnCount)&&input.matchedTurnCount>=1?input.matchedTurnCount:1};
  }
  if(op==='ask_existing_source'){
    if(input.restricted!==true||input.answerOrigin!=='newly_generated'||input.reusedExistingSource!==true||
       input.uploadedNewSource!==false||input.question!==job.question||!block(input.answer,24000)||
       !line(input.notebookTitle,240)||!notebookUrl(input.notebookUrl))return null;
    const citations=validCitationsList(input.citations,job.sourceTitle);
    if(!citations)return null;
    const allVerifiedAgainstOriginal=citations.every(c=>c.verifiedAgainstOriginal===true);
    const originalVerified=input.originalVerified===true&&allVerifiedAgainstOriginal;
    if(!verified||!originalVerified||job.confirmReuse!==true||input.sourceSha256!==source.sha256)return null;
    return {reuseOperation:op,answerOrigin:'newly_generated',reusedExistingSource:true,uploadedNewSource:false,
      originalVerified,
      originalVerificationStatus:originalVerified?'verified_against_original':'citation_observed_only',
      notebookUrl:notebookUrl(input.notebookUrl),notebookTitle:input.notebookTitle,sourceTitle:job.sourceTitle,
      question:input.question,answer:input.answer,citations};
  }
  return null;
}
function validResult(input,job){
  if(job.reuseOperation)return validReuseResult(input,job);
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
  return {answer:input.answer,answerOrigin:'newly_generated',citations:input.citations.map(c=>({title:c.title,quote:c.quote,
    ...(typeof c.page==='string'&&line(c.page,32)?{page:c.page}:{})})),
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
  const waiters=new Map();
  const notifyJob=id=>{
    const list=waiters.get(id);
    if(!list)return;
    waiters.delete(id);
    for(const resolve of list)resolve();
  };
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
  const readyDrive=worker=>ready(worker)&&(lastTransport===DRIVE_TRANSPORT||lastTransport===REUSE_TRANSPORT);
  const readyReuse=worker=>ready(worker)&&lastTransport===REUSE_TRANSPORT;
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
  // Phase 2 read-only discovery, source verification, existing answer readback, and verified reuse Q&A.
  // Every query gets a fresh jobId strictly bound to the current chat session and owner.
  function enqueueReuse(session,request,worker){
    const op=request?.operation;
    if(!REUSE_OPERATIONS.includes(op))return {status:'invalid_reuse_request'};
    const notebook=request.notebook?target(request.notebook):null;
    if(request.notebook!==undefined&&!notebook)return {status:'invalid_reuse_request'};
    const source=request.source!==undefined?driveSource(request.source):null;
    if(request.source!==undefined&&!source)return {status:'invalid_reuse_request'};
    const query=request.query!==undefined?(line(request.query,240)?request.query:null):null;
    if(request.query!==undefined&&!query)return {status:'invalid_reuse_request'};
    const sourceTitle=request.sourceTitle!==undefined?(line(request.sourceTitle,255)?request.sourceTitle:null):source?.fileName??null;
    if(request.sourceTitle!==undefined&&!sourceTitle)return {status:'invalid_reuse_request'};
    const questionQuery=request.questionQuery!==undefined?(block(request.questionQuery,500)?request.questionQuery:null):null;
    if(request.questionQuery!==undefined&&!questionQuery)return {status:'invalid_reuse_request'};
    const question=request.question!==undefined?(block(request.question,2000)?request.question:null):null;
    if(request.question!==undefined&&!question)return {status:'invalid_reuse_request'};
    const selectedTurnIndex=request.selectedTurnIndex!==undefined?request.selectedTurnIndex:null;
    if(selectedTurnIndex!==null&&(!Number.isSafeInteger(selectedTurnIndex)||selectedTurnIndex<0||selectedTurnIndex>50))
      return {status:'invalid_reuse_request'};
    const expectedQuestion=request.expectedQuestion!==undefined?(block(request.expectedQuestion,2000)?request.expectedQuestion:null):null;
    if(request.expectedQuestion!==undefined&&!expectedQuestion)return {status:'invalid_reuse_request'};
    // Selecting a candidate by index must pin the originally shown candidate question
    // so list-order drift or display-number vs turnIndex confusion can never return the wrong answer.
    if(selectedTurnIndex!==null&&!expectedQuestion)return {status:'invalid_reuse_request'};
    if(source&&sourceTitle&&source.fileName!==sourceTitle)return {status:'invalid_reuse_request'};

    if((op==='find_source'||op==='read_existing_answer')&&!notebook)return {status:'invalid_reuse_request'};
    if(op==='ask_existing_source'&&(!notebook?.url||!notebook.title||!source||!sourceTitle||!question||request.confirmReuse!==true))
      return {status:'invalid_reuse_request'};

    // Read-only queries are scoped per-session + nonce so each new conversation gets its own jobId;
    // ask_existing_source deduplicates identically within the same session to prevent duplicate questions.
    const dedupeKey=op==='ask_existing_source'
      ? ['reuse-ask-v2',session,notebookKey(notebook),sourceTitle,question]
      : ['reuse-read-v2',session,op,notebook?notebookKey(notebook):null,sourceTitle,query,questionQuery,selectedTurnIndex,randomBytes(12).toString('hex')];
    const dedupe=mac(dedupeKey);

    return transaction(()=>{
      prune();
      const prior=db.prepare('SELECT id,session,state FROM private_pdf_jobs WHERE dedupe=?').get(dedupe);
      if(prior){
        if(prior.session!==mac(session))return {status:'not_available_for_this_session'};
        return {status:publicState(prior.state),jobId:prior.id,reuseOperation:op};
      }
      if(db.prepare('SELECT 1 FROM notebooklm_expired_jobs WHERE digest=?').get(dedupe))return {status:'request_expired'};
      if(!readyReuse(worker))return {status:'reuse_receiver_not_ready',startsNewWork:false};
      if(db.prepare('SELECT count(*) AS total FROM private_pdf_jobs').get().total>=32)return {status:'queue_full'};
      const id=randomUUID();
      const body={
        reuseOperation:op,
        ...(notebook?{notebook}:{}),
        ...(source?{driveSource:source,fileName:source.fileName,sha256:source.sha256,byteLength:source.byteLength}:{}),
        ...(sourceTitle?{sourceTitle,fileName:sourceTitle}:{}),
        ...(query?{query}:{}),
        ...(questionQuery?{questionQuery}:{}),
        ...(selectedTurnIndex!==null?{selectedTurnIndex}:{}),
        ...(expectedQuestion?{expectedQuestion}:{}),
        ...(question?{question}:{}),
        ...(request.confirmReuse===true?{confirmReuse:true}:{}),
      };
      const header=Buffer.from(JSON.stringify(body)+'\n');
      try{
        db.prepare('INSERT INTO private_pdf_jobs(id,dedupe,session,worker,state,expires,payload) VALUES(?,?,?,?,?,?,?)')
          .run(id,dedupe,mac(session),mac(worker),'reuse_queued',clock()+3600000,seal(id,header));
      }finally{header.fill(0);}
      return {status:'queued',jobId:id,reuseOperation:op};
    });
  }
  function unpack(row,includeBytes=true){
    const data=open(row.id,row.payload);
    try{const cut=data.indexOf(10),header=JSON.parse(data.subarray(0,cut).toString());return {...header,
      ...(includeBytes&&!header.driveSource&&!header.reuseOperation?{pdfBase64:data.subarray(cut+1).toString('base64')}:{})};}
    finally{data.fill(0);}
  }
  // An authenticated, owner-checked worker can advertise readiness without
  // receiving any PDF, lease or job ID. Idle observation is safe to repeat
  // across a lost HTTP response or server restart. It never prunes or claims.
  function observeReady(worker,transport=null){
    const now=clock(),drive=transport===DRIVE_TRANSPORT||transport===REUSE_TRANSPORT,reuse=transport===REUSE_TRANSPORT;
    const row=db.prepare("SELECT state FROM private_pdf_jobs WHERE worker=? AND expires>? AND (state IN ('claimed','queued') OR (?=1 AND state='drive_queued') OR (?=1 AND state='reuse_queued')) ORDER BY CASE state WHEN 'claimed' THEN 0 ELSE 1 END LIMIT 1").get(mac(worker),now,drive?1:0,reuse?1:0);
    lastWorker=worker;lastTransport=reuse?REUSE_TRANSPORT:drive?DRIVE_TRANSPORT:null;
    lastReady=row?.state==='claimed'?null:now;
    return {status:row?.state==='claimed'?'reconciliation_required':row?'work_available':'idle',
      claimPerformed:false,startsNewWork:false};
  }
  function claim(worker,transport=null){
    const drive=transport===DRIVE_TRANSPORT||transport===REUSE_TRANSPORT,reuse=transport===REUSE_TRANSPORT;
    if(drive&&!readyDrive(worker))return {status:'drive_receiver_not_ready'};
    if(reuse&&!readyReuse(worker))return {status:'drive_receiver_not_ready'};
    lastWorker=worker;lastReady=clock();lastTransport=reuse?REUSE_TRANSPORT:drive?DRIVE_TRANSPORT:null;
    return transaction(()=>{
      prune();
      if(drive&&db.prepare("SELECT 1 FROM private_pdf_jobs WHERE worker=? AND state='claimed'").get(mac(worker)))
        return {status:'reconciliation_required'};
      const row=db.prepare("SELECT * FROM private_pdf_jobs WHERE (state='queued' OR (?=1 AND state='drive_queued') OR (?=1 AND state='reuse_queued')) AND worker=? ORDER BY rowid LIMIT 1").get(drive?1:0,reuse?1:0,mac(worker));
      if(!row)return {status:'idle'};
      const lease=randomBytes(32).toString('hex'),job=unpack(row);
      db.prepare("UPDATE private_pdf_jobs SET state='claimed',lease=? WHERE id=?").run(mac(lease),row.id);
      return {status:'claimed',jobId:row.id,lease,...job};
    });
  }
  function complete(input,worker){
    const out=transaction(()=>{
      prune();const row=db.prepare('SELECT * FROM private_pdf_jobs WHERE id=?').get(input.jobId);
      if(!row||row.worker!==mac(worker)||row.lease!==mac(input.lease))return {status:'job_unavailable'};
      if(['completed','unverified'].includes(row.state))return {status:row.state};
      if(row.state!=='claimed')return {status:'job_unavailable'};
      const job=unpack(row,false);
      const result=input.outcome==='completed'?validResult(input,job):null;
      if(input.outcome==='completed'&&!result)return {status:'evidence_unverified'};
      const state=result?'completed':'unverified';
      // Only a bounded local Drive/reuse failure code, never upstream error text or
      // provider identifiers. Other outcomes keep the old evidence semantics.
      const failureCode=driveFailures.has(input.driveFailure)?input.driveFailure:
        (job.reuseOperation&&driveFailures.has(input.reason)?input.reason:null);
      const stored=result??(job.reuseOperation?{reuseOperation:job.reuseOperation,...(failureCode?{reason:failureCode}:{})}:
        job.driveSource?{sourceTransport:'private_drive',sourceVerified:false,
          ...(failureCode?{reason:failureCode}:{})}:null);
      db.prepare('UPDATE private_pdf_jobs SET state=?,payload=NULL,result=? WHERE id=?').run(state,
        stored?seal(row.id+'/reply',Buffer.from(JSON.stringify(stored))):null,row.id);
      return {status:state,settledId:row.id};
    });
    if(out.settledId){notifyJob(out.settledId);delete out.settledId;}
    return out;
  }
  function status(session,id){
    const row=db.prepare('SELECT id,state,payload,result FROM private_pdf_jobs WHERE id=? AND session=? AND expires>?').get(id,mac(session),clock());
    if(!row)return {status:'job_unavailable'};
    let pendingMeta={};
    if(!row.result&&row.payload){
      try{
        const header=unpack(row,false);
        if(header.reuseOperation)pendingMeta={reuseOperation:header.reuseOperation};
      }catch{}
    }
    return {status:publicState(row.state),jobId:id,...pendingMeta,...(row.result?JSON.parse(open(id+'/reply',row.result).toString()):{})};
  }
  function listSessionJobs(session,limit=5){
    prune();
    const max=Math.min(Math.max(1,Number(limit)||5),10);
    const rows=db.prepare('SELECT id,state,payload,result,expires FROM private_pdf_jobs WHERE session=? AND expires>? ORDER BY rowid DESC LIMIT ?')
      .all(mac(session),clock(),max);
    return rows.map(row=>{
      const base={jobId:row.id,status:publicState(row.state)};
      if(row.result){
        try{
          const parsed=JSON.parse(open(row.id+'/reply',row.result).toString());
          return {...base,reuseOperation:parsed.reuseOperation??null,answerOrigin:parsed.answerOrigin??null,
            notebookTitle:parsed.notebookTitle??null,sourceTitle:parsed.sourceTitle??null,
            discoveryStatus:parsed.discoveryStatus??null,hasResult:true};
        }catch{}
      }else if(row.payload){
        try{
          const h=unpack(row,false);
          return {...base,reuseOperation:h.reuseOperation??null,notebookTitle:h.notebook?.title??null,
            sourceTitle:h.sourceTitle??h.fileName??null,hasResult:false};
        }catch{}
      }
      return {...base,hasResult:false};
    });
  }
  async function waitForJob(session,id,timeoutMs=0){
    const bounded=Math.min(Math.max(0,Number(timeoutMs)||0),15000);
    const initial=status(session,id);
    if(bounded<=0||['completed','unverified','job_unavailable'].includes(initial.status))return initial;
    await new Promise(resolve=>{
      let done=false;
      const finish=()=>{if(!done){done=true;clearTimeout(timer);resolve();}};
      const timer=setTimeout(finish,bounded);
      timer.unref?.();
      const list=waiters.get(id)??[];
      list.push(finish);
      waiters.set(id,list);
    });
    return status(session,id);
  }
  return {ready,readyDrive,readyReuse,locate,enqueue,enqueueDrive,enqueueReuse,observeReady,claim,complete,status,listSessionJobs,waitForJob,
    close(){for(const id of [...waiters.keys()])notifyJob(id);clearInterval(cleanup);secret.fill(0);db.close();}};
}
