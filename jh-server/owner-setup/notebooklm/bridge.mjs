import {timingSafeEqual,createHmac} from 'node:crypto';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {assertConfig} from '../deployment/owner-config.mjs';
import {hash,line,block,MAX_PDF,openNotebookQueue,target,driveSource,DRIVE_TRANSPORT} from './queue.mjs';

const path='/station/notebooklm/worker';
const isId=x=>typeof x==='string'&&/^[0-9a-f-]{36}$/.test(x);
const result=value=>({content:[{type:'text',text:JSON.stringify(value)}],structuredContent:value});
const fileName=x=>line(x,255)&&/^[^/\\]+\.pdf$/iu.test(x);
function advertisedName(header){
  // UTF-8 filenames are normally sent in filename*, including Korean filenames.
  const encoded=/(?:^|;)\s*filename\*=UTF-8'[^']*'([^;\s]+)/iu.exec(header)?.[1];
  if(encoded){try{return decodeURIComponent(encoded);}catch{return null;}}
  return /(?:^|;)\s*filename="([^"]+)"/iu.exec(header)?.[1] ??
    /(?:^|;)\s*filename=([\w.-]+)(?:;|$)/iu.exec(header)?.[1];
}
const unavailable=()=>({status:'worker_not_connected'});
// Public provider namespace evidence is not download authorization. These
// suffixes are named in OpenAI's network guidance; that guidance does NOT
// establish that every host is an approved MCP file-download origin.
// Only the explicit no-fetch owner/chat diagnostic can return a host name.
// Never return unrecognized/private domains, raw URLs, paths or signed queries.
const providerNamespaces=Object.freeze(['oaiusercontent.com','oaistatic.com','chatgpt.com','openai.com']);
function attachmentHostEvidence(raw){
  const hostname=new URL(raw).hostname;
  const dnsName=hostname.length<=253&&hostname.split('.').every(label=>
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
  if(!dnsName)return {hostFamily:'unverified'};
  const family=providerNamespaces.find(suffix=>hostname===suffix||hostname.endsWith('.'+suffix));
  if(!family)return {hostFamily:'unverified'};
  return {hostFamily:family,hostname};
}
function inspectAttachmentOrigin(file){
  const noWork={readOnly:true,startsNewWork:false,downloadAttempted:false,queueTouched:false};
  const selection=attachmentSelectionFailure(file);
  if(selection){
    const evidence=selection.reason==='attachment_origin_unverified'&&selection.originDetail==='host_not_allowed'?
      attachmentHostEvidence(file.download_url):{};
    return {...selection,...noWork,...evidence,policyAllowsDownload:false};
  }
  return {status:'attachment_origin_inspected',...noWork,
    policyAllowsDownload:true,...attachmentHostEvidence(file.download_url)};
}
function attachmentOriginDetail(raw){
  let url;
  try{url=new URL(raw);}catch{return 'invalid_url';}
  if(url.protocol!=='https:')return 'https_required';
  if(url.username||url.password)return 'credentials_present';
  if(url.port)return 'nondefault_port';
  if(url.hash)return 'fragment_present';
  if(url.href.length>8192)return 'url_too_long';
  if(url.hostname!=='files.oaiusercontent.com'&&!/^sdmntpr[a-z0-9-]+\.oaiusercontent\.com$/.test(url.hostname))
    return 'host_not_allowed';
  return null;
}

// Fixed diagnostics only; never return a filename, URL, token, raw headers,
// HTTP body, thrown provider message or account information.
function attachmentSelectionFailure(file){
  if(!file||typeof file!=='object'||Array.isArray(file))return attachmentRejected('attachment_file_object_missing');
  if(!line(file.file_id,255))return attachmentRejected('attachment_id_missing');
  if(typeof file.download_url!=='string'||!file.download_url.trim())return attachmentRejected('attachment_url_missing');
  const originDetail=attachmentOriginDetail(file.download_url);
  if(originDetail)return {...attachmentRejected('attachment_origin_unverified'),originDetail};
  if(file.mime_type!=null&&file.mime_type!=='application/pdf')return attachmentRejected('attachment_declared_type_invalid');
  if(file.file_name!=null&&!fileName(file.file_name))return attachmentRejected('attachment_name_unverified');
  return null;
}
const intakeReasons=new Set([
  'attachment_file_object_missing','attachment_id_missing','attachment_url_missing',
  'attachment_origin_unverified','attachment_declared_type_invalid','attachment_name_unverified',
  'attachment_fetch_failed','attachment_download_denied_or_missing','attachment_response_rejected',
  'attachment_type_unverified','attachment_length_invalid','attachment_body_unavailable',
  'attachment_pdf_unverified','attachment_intake_unverified'
]);
class AttachmentIntakeError extends Error {
  constructor(reason){
    super(intakeReasons.has(reason)?reason:'attachment_intake_unverified');
  }
}
function intakeFailure(reason){throw new AttachmentIntakeError(reason);}
const attachmentRejected=reason=>({status:'attachment_unavailable',
  reason:intakeReasons.has(reason)?reason:'attachment_intake_unverified',
  startsNewWork:false});
export async function fetchSelectedPdf(file,fetchOriginal=fetch){
  const selection=attachmentSelectionFailure(file);
  if(selection)intakeFailure(selection.reason);
  let response;
  try{
    response=await fetchOriginal(file.download_url,{method:'GET',redirect:'error',credentials:'omit',
      headers:{accept:'application/pdf, application/octet-stream'},signal:AbortSignal.timeout(12000)});
  }catch{intakeFailure('attachment_fetch_failed');}
  // Best-effort cancellation must not replace the bounded reason or expose
  // upstream errors. Redirects and unreviewed hosts remain blocked.
  async function reject(reason){
    try{await response?.body?.cancel();}catch{}
    intakeFailure(reason);
  }
  if(!response||response.status!==200||response.redirected||!response.body){
    return reject([401,403,404,410].includes(response?.status)?
      'attachment_download_denied_or_missing':'attachment_response_rejected');
  }
  const name=file.file_name??advertisedName(response.headers.get('content-disposition')??'');
  const mime=(response.headers.get('content-type')??'').split(';')[0].trim().toLowerCase();
  const length=response.headers.get('content-length');
  if(!fileName(name))return reject('attachment_name_unverified');
  if(!['application/pdf','application/octet-stream'].includes(mime))return reject('attachment_type_unverified');
  if(length!==null&&(!/^\d+$/.test(length)||+length>MAX_PDF))
    return reject('attachment_length_invalid');
  let reader;
  const chunks=[];let size=0;
  try{
    reader=response.body.getReader();
    for(;;){
      const {done,value}=await reader.read();if(done)break;
      size+=value.byteLength;
      if(size>MAX_PDF){try{await reader.cancel();}catch{}intakeFailure('attachment_length_invalid');}
      chunks.push(Buffer.from(value));
    }
    const bytes=Buffer.concat(chunks);
    if(length!==null&&!response.headers.get('content-encoding')&&bytes.length!==Number(length)){
      bytes.fill(0);intakeFailure('attachment_length_invalid');
    }
    if(!bytes.subarray(0,5).equals(Buffer.from('%PDF-'))||
       !bytes.subarray(-2048).includes(Buffer.from('%%EOF'))){
      bytes.fill(0);intakeFailure('attachment_pdf_unverified');
    }
    return {fileName:name,bytes};
  }catch(error){
    if(error instanceof AttachmentIntakeError)throw error;
    intakeFailure('attachment_body_unavailable');
  }finally{try{reader?.releaseLock();}catch{}for(const chunk of chunks)chunk.fill(0);}
}

export function createNotebookBridge({config,queueFor,workerHash=()=>process.env.JH_NOTEBOOKLM_WORKER_TOKEN_SHA256,
  fetchOriginal=fetch}){
  const registered=()=>typeof workerHash()==='string'&&/^[0-9a-f]{64}$/.test(workerHash());
  const sameSession=(first,second)=>!!first&&first===second;
  const scope=claims=>claims?.owner===config.accountDigest&&claims?.aud===config.serverOrigin&&[config.serverOrigin,config.serverOrigin+'/mcp',config.serverOrigin+'/mcp?catalog=103'].includes(claims?.resource)&&line(claims?.client,512)&&
    line(claims?.notebookGrant,128)?JSON.stringify([claims.owner,claims.client,claims.resource,claims.notebookGrant]):null;
  function chatBinding(grant,metadata){
    const chat=metadata?.['openai/session'],subject=metadata?.['openai/subject'];
    if(!line(chat,512)||(subject!=null&&!line(subject,512)))return null;
    return JSON.stringify([grant,chat,subject??null]);
  }
  let fetching=false;
  async function submit(args,session,metadata){
    const first=scope(session());if(!first)return {status:'owner_authorization_required'};
    // This explicit inspection is never a submission or a new fetch. It
    // requires the original authenticated owner and chat grant, but not an
    // online receiver. The existing submission branch and policy are intact.
    if(args.operation!==undefined){
      if(args.operation!=='inspect_origin')return {status:'invalid_notebook_request'};
      const binding=chatBinding(first,metadata);if(!binding)return {status:'chat_session_required'};
      if(!target(args.notebook)||!block(args.question,2000))return {status:'invalid_notebook_request'};
      return inspectAttachmentOrigin(args.file);
    }
    if(!registered())return unavailable();
    const worker=workerHash(),queue=queueFor();if(!queue.ready(worker))return unavailable();
    const binding=chatBinding(first,metadata);if(!binding)return {status:'chat_session_required'};
    const notebook=target(args.notebook);if(!notebook||!block(args.question,2000))return {status:'invalid_notebook_request'};
    const selection=attachmentSelectionFailure(args.file);
    if(selection)return selection;
    const prior=queue.locate(binding,args.file.file_id,notebook,args.question);
    if(prior)return prior;
    if(fetching)return {status:'attachment_busy'};
    fetching=true;let pdf;
    try{
      try{pdf=await fetchSelectedPdf(args.file,fetchOriginal);}
      catch(error){return attachmentRejected(error instanceof AttachmentIntakeError?
        error.message:'attachment_intake_unverified');}
      if(!sameSession(first,scope(session())))return {status:'owner_authorization_required'};
      if(worker!==workerHash()||!queue.ready(worker))return unavailable();
      // Do not misreport a possibly committed enqueue as a pre-queue file
      // failure. Require original-request reconciliation, never auto-resubmit.
      try{return queue.enqueue(binding,pdf,notebook,args.question,pdf.bytes,args.file.file_id,worker);}
      catch{return {status:'submission_state_unverified',retryAuthorized:false};}
    }finally{pdf?.bytes.fill(0);fetching=false;}
  }
  // A Drive ID is not an HTTP URL, and a model's claim of verification is
  // not a provider receipt. Queue the pinned descriptor only for an authenticated
  // receiver that has explicitly advertised the reviewed Drive transport.
  async function submitDrive(args,session,metadata){
    const current=scope(session());if(!current)return {status:'owner_authorization_required'};
    const binding=chatBinding(current,metadata);if(!binding)return {status:'chat_session_required'};
    const source=driveSource(args?.source),notebook=target(args?.notebook);
    if(!source||!notebook?.url||!notebook.title||!block(args?.question,2000)||
       Object.keys(args).some(k=>!['source','notebook','question'].includes(k)))
      return {status:'invalid_drive_request'};
    if(!registered())return {status:'drive_receiver_not_ready',startsNewWork:false};
    const queue=queueFor({create:false});
    if(!queue)return {status:'drive_receiver_not_ready',startsNewWork:false};
    try{return queue.enqueueDrive(binding,source,notebook,args.question,workerHash());}
    catch{return {status:'submission_state_unverified',retryAuthorized:false};}
  }
  function status(args,session,metadata){
    const current=scope(session());if(!current)return {status:'owner_authorization_required'};
    const binding=chatBinding(current,metadata);if(!binding)return {status:'chat_session_required'};
    // A readiness check must never initialize storage, read a job, download
    // a PDF, poll the provider, claim work or change an existing assignment.
    if(args?.operation!==undefined){
      if(args.operation!=='health'||Object.keys(args).length!==1)return {status:'invalid_notebook_request'};
      const configured=registered();
      const ready=configured&&queueFor({create:false})?.ready(workerHash())===true;
      const driveReady=configured&&queueFor({create:false})?.readyDrive?.(workerHash())===true;
      const state=!configured?'worker_not_configured':ready?'ready':'worker_not_connected';
      const message=!configured?'연결 복구 필요: NotebookLM 전용 수신기 등록이 확인되지 않았습니다.':
        ready&&driveReady?'PC 연결 확인: NotebookLM 및 비공개 Drive 수신기의 최근 응답을 확인했습니다.':
        ready?'PC 연결 확인: NotebookLM 전용 수신기의 최근 응답을 확인했습니다. (비공개 Drive 미연결)':
        '연결 복구 필요: NotebookLM 전용 수신기의 최근 응답이 확인되지 않습니다.';
      return {status:state,mode:'notebook_worker_readiness',workerConfigured:configured,
        recentPollObserved:ready,privateDriveReceiverReady:driveReady,providerAccountVerified:false,notebookVerified:false,
        readOnly:true,startsNewWork:false,mobileText:{version:1,format:'plain_text_ko',
          lines:[message,'Google 계정·노트북 및 개별 작업 결과는 별도 확인이 필요합니다.',
            'PDF 제출이나 새 작업은 시작하지 않았습니다.']}};
    }
    if(!registered()||!isId(args?.jobId))return {status:'job_unavailable'};
    const jobStatus=queueFor({create:false})?.status(binding,args.jobId)??{status:'job_unavailable'};
    if(jobStatus.status==='job_unavailable')return jobStatus;
    const stageSummary={
      queued:{stageLabel:'접수 완료',lines:['접수 완료: 작업이 대기열에 등록되었습니다.','PC 수신기에서 원본 확인 및 NotebookLM 처리를 대기 중입니다.']},
      claimed:{stageLabel:'NotebookLM 처리 중',lines:['NotebookLM 처리 중: PC 수신기가 작업을 가져가 원본 확인·답변 생성·출처 검증을 진행 중입니다.','완료 후 같은 대화에서 답변과 인용 원문을 확인할 수 있습니다.']},
      completed:{stageLabel:'완료',lines:['완료: NotebookLM 실제 답변과 원문 출처 인용 검증을 마쳤습니다.']},
      unverified:{stageLabel:'사용자 확인 필요',lines:[jobStatus.reason?`사용자 확인 필요: 원본·권한 또는 출처 검증이 완료되지 않았습니다. (${jobStatus.reason})`:'사용자 확인 필요: 원본·권한 또는 출처 검증이 완료되지 않았습니다.']},
    }[jobStatus.status];
    return stageSummary?{...jobStatus,mobileText:{version:1,format:'plain_text_ko',...stageSummary}}:jobStatus;
  }
  async function worker(req,res){
    if(req.url!==path)return false;
    const send=(code,data)=>{res.writeHead(code,{'content-type':'application/json','cache-control':'no-store',
      'x-content-type-options':'nosniff'}).end(JSON.stringify(data));return true;};
    const auth=req.headers.authorization??'';
    const authorized=()=>registered()&&/^Bearer [A-Za-z0-9_-]{32,256}$/.test(auth)&&
      timingSafeEqual(Buffer.from(hash(auth.slice(7)),'hex'),Buffer.from(workerHash(),'hex'));
    if(!authorized())return send(401,{status:'worker_unauthorized'});
    if(req.method!=='POST'||req.headers.origin||req.headers.cookie||req.headers['content-encoding']||
       req.headers['content-type']?.split(';')[0]!=='application/json')return send(400,{status:'invalid_worker_request'});
    const chunks=[];let size=0;
    const timer=setTimeout(()=>req.destroy(),15000);timer.unref();
    try{
      for await (const chunk of req){size+=chunk.length;if(size>128*1024)return send(413,{status:'invalid_worker_request'});chunks.push(chunk);}
      if(!authorized())return send(401,{status:'worker_unauthorized'});
      const msg=JSON.parse(Buffer.concat(chunks).toString());
      // Authenticated connectivity only. Never create a queue, advertise
      // browser readiness, claim a job or refresh a previous poll timestamp.
      if(msg?.operation==='probe'&&Object.keys(msg).length===1)
        return send(200,{status:'server_reachable',readOnly:true,startsNewWork:false});
      // Worker readiness may initialize the queue on first use (as legacy
      // claim did), but does not change any job or return a private payload.
      const legacy=Object.keys(msg??{}).length===1;
      const drive=Object.keys(msg??{}).length===2&&msg?.transport===DRIVE_TRANSPORT;
      if(msg?.operation==='ready_poll'&&(legacy||drive))
        return send(200,queueFor().observeReady(workerHash(),drive?DRIVE_TRANSPORT:null));
      if(msg?.operation==='claim'&&(legacy||drive))
        return send(200,queueFor().claim(workerHash(),drive?DRIVE_TRANSPORT:null));
      if(msg?.operation==='complete'&&isId(msg.jobId)&&typeof msg.lease==='string'&&/^[a-f0-9]{64}$/.test(msg.lease)&&
          ['completed','unverified'].includes(msg.outcome))return send(200,queueFor().complete(msg,workerHash()));
      return send(400,{status:'invalid_worker_request'});
    }catch{return send(400,{status:'invalid_worker_request'});}finally{clearTimeout(timer);}
  }
  return {submit,submitDrive,status,worker};
}

export function installNotebookBridge(config,ownerKey){
  assertConfig(config);
  if(!Buffer.isBuffer(ownerKey)||ownerKey.length!==32)throw Error('notebook_owner_key_required');
  const key=createHmac('sha256',ownerKey).update('JH notebooklm queue key v1').digest();
  let queue;
  const queueFor=({create=true}={})=>{
    if(!queue&&create)queue=openNotebookQueue(config,key);
    return queue;
  };
  if(existsSync(join(config.stateDir,'private-notebooklm.sqlite')))queueFor();
  const bridge=createNotebookBridge({config,queueFor});
  return {...bridge,close(){queue?.close();key.fill(0);}};
}

export function registerNotebookTools({z,register,session,service}){
  const invoke=(action,args,extra)=>Promise.resolve().then(()=>service()?.[action](args,session,extra?._meta)??unavailable())
    .then(result,()=>result({status:'service_unavailable'}));
  register('jh_notebooklm_submit_pdf',{title:'개인 NotebookLM에 첨부 PDF로 질문',
    description:'사용자가 이번 대화에서 지정한 PDF 한 개로 지정된 소유자 비공개 NotebookLM 노트북에 질문합니다. 접수 상태와 조회 번호를 반환합니다. operation=inspect_origin은 명시적인 첨부 주소 진단 요청에서만 사용하며 다운로드·작업 접수·큐 조회 없이 허용 정책과 공개 제공자 도메인만 확인합니다. 일반 제출에 이 옵션을 자동 추가하지 마세요.',
    inputSchema:{operation:z.enum(['inspect_origin']).optional(),file:z.object({download_url:z.string(),file_id:z.string(),mime_type:z.string().optional(),file_name:z.string().optional()}).strict(),
      notebook:z.object({title:z.string().max(240).optional(),url:z.string().max(2048).optional()}).strict(),question:z.string().min(1).max(2000)},
    annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:true},_meta:{'openai/fileParams':['file']}},
    (args,extra)=>invoke('submit',args,extra));
  register('jh_notebooklm_submit_drive_pdf',{title:'기존 비공개 Drive PDF로 NotebookLM 질문',
    description:'사용자가 명시적으로 선택하고 승인한 기존 비공개 Google Drive PDF 한 건의 정확한 ID, 이름, 크기, SHA-256과 지정 노트북·질문을 같은 소유자·대화에 묶습니다. Drive 파일 재업로드나 공개 공유는 하지 않습니다. 검증된 Drive 전용 실행기가 연결된 경우만 접수합니다. 파일과 소유권은 실행기가 공식 Drive 경로로 독립 검증해야 하며 접수는 답변 완료가 아닙니다. 원래 jobId를 jh_notebooklm_status로 조회하세요. 미확인 결과를 새 요청으로 재접수하지 마세요.',
    inputSchema:{source:z.object({fileId:z.string().min(1).max(256),fileName:z.string().min(1).max(255),
        byteLength:z.number().int().min(1).max(MAX_PDF),sha256:z.string().regex(/^[a-f0-9]{64}$/)}).strict(),
      notebook:z.object({title:z.string().min(1).max(240),url:z.string().min(1).max(2048)}).strict(),question:z.string().min(1).max(2000)},
    annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:true}},(args,extra)=>invoke('submitDrive',args,extra));
  register('jh_notebooklm_status',{title:'개인 NotebookLM 답과 인용 확인',
    description:'같은 소유자·대화에서 접수한 작업의 저장된 상태와 확인된 답·PDF 인용을 jobId로 조회합니다. operation=health만 보내면 PDF 제출 전에 NotebookLM 전용 수신기의 등록·최근 응답을 읽기 전용으로 확인합니다. mobileText.lines를 휴대폰에 표시하며 준비 상태와 Google 계정·노트북·실제 처리 성공을 구분합니다. jobId와 health를 함께 보내지 마세요. 저장 내용을 변경하거나 새 작업을 실행하지 않으며, 만료된 작업은 반환하지 않습니다.',
    inputSchema:{jobId:z.string().uuid().optional(),operation:z.enum(['health']).optional()},annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false,idempotentHint:true}},
    (args,extra)=>invoke('status',args,extra));
}
