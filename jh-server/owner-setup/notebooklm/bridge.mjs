import {timingSafeEqual,createHmac} from 'node:crypto';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {assertConfig} from '../deployment/owner-config.mjs';
import {hash,line,block,MAX_PDF,openNotebookQueue,target,driveSource,DRIVE_TRANSPORT,REUSE_TRANSPORT,REUSE_OPERATIONS} from './queue.mjs';

const DELIVERY_CAPABILITIES=Object.freeze({
  sameRequestWait:true,
  jobIdFollowup:true,
  sessionResume:true,
  serverAsyncPush:false,
  platformNotes:Object.freeze({
    mobileApp:'휴대폰 앱은 서버 비동기 푸시를 지원하지 않으므로 같은 요청 내 대기(최대 15초) 또는 "방금 결과 이어서 보여줘"(operation=resume)로 회수합니다.',
    mobileWeb:'모바일 웹도 동일한 OAuth 대화 세션에서 jobId 또는 operation=resume으로 결과를 회수하며 백그라운드 자동 푸시는 지원하지 않습니다.',
    pcWeb:'PC 웹은 동일하게 OAuth 대화 세션의 jobId 및 operation=resume 조회를 지원하며 파일 첨부·Drive 선택 흐름이 가장 안정적입니다.',
  }),
});

function formatJobMobileText(jobStatus){
  const op=jobStatus.reuseOperation;
  if(!op){
    const legacySummary={
      queued:{stageLabel:'접수 완료',lines:['접수 완료: 작업이 대기열에 등록되었습니다.','PC 수신기에서 원본 확인 및 NotebookLM 처리를 대기 중입니다.']},
      claimed:{stageLabel:'NotebookLM 처리 중',lines:['NotebookLM 처리 중: PC 수신기가 작업을 가져가 원본 확인·답변 생성·출처 검증을 진행 중입니다.','완료 후 같은 대화에서 답변과 인용 원문을 확인할 수 있습니다.']},
      completed:{stageLabel:'완료',lines:['완료: NotebookLM 실제 답변과 원문 출처 인용 검증을 마쳤습니다.']},
      unverified:{stageLabel:'사용자 확인 필요',lines:[jobStatus.reason?`사용자 확인 필요: 원본·권한 또는 출처 검증이 완료되지 않았습니다. (${jobStatus.reason})`:'사용자 확인 필요: 원본·권한 또는 출처 검증이 완료되지 않았습니다.']},
    }[jobStatus.status];
    return legacySummary?{version:1,format:'plain_text_ko',...legacySummary}:null;
  }
  if(jobStatus.status==='queued'){
    const label=op==='find_notebook'||op==='find_source'?'기존 자료 검색 중':
      op==='read_existing_answer'?'기존 답변 확인 중':'NotebookLM 분석 중';
    return {
      version:1,format:'plain_text_ko',stageLabel:label,
      lines:[
        `${label}: 작업이 대기열에 등록되었습니다.`,
        'PC 수신기에서 원본·노트북 확인을 진행 중입니다. 잠시 후 같은 대화에서 결과를 이어서 조회하세요.',
      ],
    };
  }
  if(jobStatus.status==='claimed'){
    const label=op==='find_notebook'||op==='find_source'?'기존 자료 검색 중':
      op==='read_existing_answer'?'기존 답변 확인 중':'NotebookLM 분석 중';
    return {
      version:1,format:'plain_text_ko',stageLabel:label,
      lines:[
        `${label}: PC 수신기가 소유자 계정·원본 및 원문 인용 확인 중입니다.`,
        '완료 후 같은 대화에서 jobId 또는 operation=resume으로 결과를 확인할 수 있습니다.',
      ],
    };
  }
  if(jobStatus.status==='completed'){
    if(op==='find_notebook'){
      if(jobStatus.discoveryStatus==='exact_match'){
        return {version:1,format:'plain_text_ko',stageLabel:'기존 자료 확인',
          lines:[`기존 자료 확인: '${jobStatus.selected.title}' 노트북을 찾았습니다.`]};
      }
      if(jobStatus.discoveryStatus==='candidates_found'){
        return {version:1,format:'plain_text_ko',stageLabel:'사용자 확인 필요',
          lines:['사용자 확인 필요: 여러 노트북 후보가 발견되었습니다. 번호로 선택해 주세요.',
            ...jobStatus.candidates.map(c=>`${c.number}. ${c.title}${c.sourceCount!=null?` (소스 ${c.sourceCount}개)`:''}`)]};
      }
      return {version:1,format:'plain_text_ko',stageLabel:'사용자 확인 필요',
        lines:['사용자 확인 필요: 일치하는 기존 노트북을 찾지 못했습니다. 승인 없이 새 노트북을 만들지 않았습니다.']};
    }
    if(op==='find_source'){
      const cls=jobStatus.classification;
      const stage=cls?.requiresUserConfirmation?'사용자 확인 필요':'기존 자료 확인';
      return {version:1,format:'plain_text_ko',stageLabel:stage,
        lines:[`${stage}: ${cls?.labelKo??'기존 자료 상태 확인 완료'} (${jobStatus.notebookTitle})`]};
    }
    if(op==='read_existing_answer'){
      if(jobStatus.readbackStatus==='candidates_found'){
        return {version:1,format:'plain_text_ko',stageLabel:'사용자 확인 필요',
          lines:['사용자 확인 필요: 부분 질문과 일치하는 기존 답변이 여러 건 있습니다. 선택 시 표시 번호가 아닌 해당 항목의 turnIndex와 원래 질문(expectedQuestion)을 함께 전달하세요.',
            ...jobStatus.candidates.map(c=>`[선택번호 ${c.number}] (turnIndex=${c.turnIndex}) ${c.question}`)]};
      }
      if(jobStatus.originalVerified===true){
        return {version:1,format:'plain_text_ko',stageLabel:'결과 준비 완료',
          lines:['결과 준비 완료: 기존 NotebookLM 답변과 독립 PDF 원문 대조 인용 검증을 마쳤습니다. (재질문 없음)']};
      }
      return {version:1,format:'plain_text_ko',stageLabel:'기존 답변 확인 (원문 미대조)',
        lines:['기존 답변 확인 (원문 미대조): NotebookLM 기존 답변과 클릭 인용을 회수했으나 독립 PDF 원문 대조는 수행하지 않았습니다. (재질문 없음)']};
    }
    if(op==='ask_existing_source'&&jobStatus.originalVerified!==true){
      return {version:1,format:'plain_text_ko',stageLabel:'기존 자료 답변 확인 (원문 미대조)',
        lines:['기존 자료 답변 확인 (원문 미대조): 기존 자료에 대한 새 답변과 클릭 인용을 회수했으나 독립 PDF 원문 대조는 수행하지 않았습니다.']};
    }
    return {version:1,format:'plain_text_ko',stageLabel:'결과 준비 완료',
      lines:['결과 준비 완료: NotebookLM 실제 답변과 원문 출처 인용 검증을 마쳤습니다.']};
  }
  if(jobStatus.status==='unverified'){
    if(jobStatus.reason==='candidate_selection_stale'){
      return {version:1,format:'plain_text_ko',stageLabel:'사용자 확인 필요',
        lines:['사용자 확인 필요: 기존 답변 후보 목록 순서가 변경되었거나 선택한 항목과 원래 질문이 일치하지 않습니다. 목록을 다시 조회한 뒤 선택해 주세요.']};
    }
    const isConn=['drive_owner_unverified','owner_account_unverified','google_sign_in_required','google_account_selection_required','drive_read_unavailable'].includes(jobStatus.reason);
    const label=isConn?'연결 복구 필요':'사용자 확인 필요';
    return {version:1,format:'plain_text_ko',stageLabel:label,
      lines:[jobStatus.reason?`${label}: 원본·권한 또는 출처 검증이 완료되지 않았습니다. (${jobStatus.reason})`:
        `${label}: 원본·권한 또는 출처 검증이 완료되지 않았습니다.`]};
  }
  return null;
}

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
    if(!args||typeof args!=='object'||Array.isArray(args))return {status:'invalid_drive_request'};

    if(args.operation!==undefined&&args.operation!=='submit_drive_pdf'){
      if(!REUSE_OPERATIONS.includes(args.operation))return {status:'invalid_drive_request'};
      const allowedKeys=new Set(['operation','query','notebook','source','sourceTitle','questionQuery','selectedTurnIndex','expectedQuestion','question','confirmReuse','waitSeconds']);
      if(Object.keys(args).some(k=>!allowedKeys.has(k)))return {status:'invalid_drive_request'};
      const waitSeconds=args.waitSeconds===undefined?0:args.waitSeconds;
      if(typeof waitSeconds!=='number'||!Number.isFinite(waitSeconds)||waitSeconds<0||waitSeconds>15)
        return {status:'invalid_drive_request'};
      if(!registered())return {status:'reuse_receiver_not_ready',startsNewWork:false,
        mobileText:{version:1,format:'plain_text_ko',stageLabel:'연결 복구 필요',lines:['연결 복구 필요: NotebookLM 전용 수신기가 등록되지 않았습니다.']}};
      const queue=queueFor({create:false});
      if(!queue)return {status:'reuse_receiver_not_ready',startsNewWork:false,
        mobileText:{version:1,format:'plain_text_ko',stageLabel:'연결 복구 필요',lines:['연결 복구 필요: NotebookLM 재사용 수신기가 아직 연결되지 않았습니다.']}};
      let queued;
      try{queued=queue.enqueueReuse(binding,args,workerHash());}
      catch{return {status:'submission_state_unverified',retryAuthorized:false};}
      if(queued.status!=='queued'||!queued.jobId){
        return queued.status==='reuse_receiver_not_ready'?{...queued,mobileText:{version:1,format:'plain_text_ko',
          stageLabel:'연결 복구 필요',lines:['연결 복구 필요: 기존 자료 탐색·회수를 지원하는 최신 PC 수신기 연결이 확인되지 않습니다.']}}:queued;
      }
      const observed=waitSeconds>0?await queue.waitForJob(binding,queued.jobId,Math.round(waitSeconds*1000)):queued;
      const mobileText=formatJobMobileText(observed);
      return {...observed,...(mobileText?{mobileText}:{}),asyncPushSupported:false,deliveryCapabilities:DELIVERY_CAPABILITIES};
    }

    const source=driveSource(args?.source),notebook=target(args?.notebook);
    if(!source||!notebook?.url||!notebook.title||!block(args?.question,2000)||
       Object.keys(args).some(k=>!['operation','source','notebook','question'].includes(k)))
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
      if(args.operation==='health'){
        if(Object.keys(args).length!==1)return {status:'invalid_notebook_request'};
        const configured=registered();
        const ready=configured&&queueFor({create:false})?.ready(workerHash())===true;
        const driveReady=configured&&queueFor({create:false})?.readyDrive?.(workerHash())===true;
        const reuseReady=configured&&queueFor({create:false})?.readyReuse?.(workerHash())===true;
        const state=!configured?'worker_not_configured':ready?'ready':'worker_not_connected';
        const message=!configured?'연결 복구 필요: NotebookLM 전용 수신기 등록이 확인되지 않았습니다.':
          ready&&driveReady?'PC 연결 확인: NotebookLM 및 비공개 Drive 수신기의 최근 응답을 확인했습니다.':
          ready?'PC 연결 확인: NotebookLM 전용 수신기의 최근 응답을 확인했습니다. (비공개 Drive 미연결)':
          '연결 복구 필요: NotebookLM 전용 수신기의 최근 응답이 확인되지 않습니다.';
        return {status:state,mode:'notebook_worker_readiness',workerConfigured:configured,
          recentPollObserved:ready,privateDriveReceiverReady:driveReady,reuseReceiverReady:reuseReady,
          providerAccountVerified:false,notebookVerified:false,
          readOnly:true,startsNewWork:false,asyncPushSupported:false,mobileText:{version:1,format:'plain_text_ko',
            lines:[message,'Google 계정·노트북 및 개별 작업 결과는 별도 확인이 필요합니다.',
              'PDF 제출이나 새 작업은 시작하지 않았습니다.']}};
      }
      if(args.operation==='resume'){
        if(Object.keys(args).some(k=>!['operation','jobId','limit'].includes(k)))return {status:'invalid_notebook_request'};
        if(!registered())return {status:'worker_not_configured',readOnly:true,startsNewWork:false,asyncPushSupported:false};
        const queue=queueFor({create:false});
        if(!queue)return {status:'no_active_jobs',readOnly:true,startsNewWork:false,jobs:[],asyncPushSupported:false,
          mobileText:{version:1,format:'plain_text_ko',stageLabel:'사용자 확인 필요',
            lines:['이 대화에서 재개할 수 있는 진행 중 또는 완료된 작업이 없습니다.']}};
        if(args.jobId!==undefined){
          if(!isId(args.jobId))return {status:'job_unavailable'};
          const resumed=queue.status(binding,args.jobId);
          if(resumed.status==='job_unavailable')return resumed;
          const mobileText=formatJobMobileText(resumed);
          return {...resumed,readOnly:true,startsNewWork:false,resumed:true,asyncPushSupported:false,
            deliveryCapabilities:DELIVERY_CAPABILITIES,...(mobileText?{mobileText}:{})};
        }
        const jobs=queue.listSessionJobs(binding,args.limit??5);
        return {
          status:jobs.length?'session_jobs_listed':'no_active_jobs',
          readOnly:true,startsNewWork:false,jobs,asyncPushSupported:false,
          deliveryCapabilities:DELIVERY_CAPABILITIES,
          mobileText:{version:1,format:'plain_text_ko',
            stageLabel:jobs.some(j=>j.status==='completed')?'결과 준비 완료':'PC 연결 확인',
            lines:jobs.length
              ? ['현재 대화의 NotebookLM 작업 목록입니다:',
                ...jobs.map((j,i)=>`${i+1}. [${j.status}] ${j.reuseOperation??'pdf'} (${j.jobId})`)]
              : ['이 대화에서 재개할 수 있는 진행 중 또는 완료된 작업이 없습니다.']},
        };
      }
      return {status:'invalid_notebook_request'};
    }
    if(!registered()||!isId(args?.jobId))return {status:'job_unavailable'};
    if(args.waitSeconds!==undefined){
      if(typeof args.waitSeconds!=='number'||!Number.isFinite(args.waitSeconds)||args.waitSeconds<0||args.waitSeconds>15)
        return {status:'invalid_notebook_request'};
      const q=queueFor({create:false});
      if(!q)return {status:'job_unavailable'};
      return q.waitForJob(binding,args.jobId,Math.round(args.waitSeconds*1000)).then(jobStatus=>{
        if(jobStatus.status==='job_unavailable')return jobStatus;
        const mobileText=formatJobMobileText(jobStatus);
        return {...jobStatus,asyncPushSupported:false,deliveryCapabilities:DELIVERY_CAPABILITIES,...(mobileText?{mobileText}:{})};
      });
    }
    const jobStatus=queueFor({create:false})?.status(binding,args.jobId)??{status:'job_unavailable'};
    if(jobStatus.status==='job_unavailable')return jobStatus;
    const mobileText=formatJobMobileText(jobStatus);
    return mobileText?{...jobStatus,asyncPushSupported:false,mobileText}:jobStatus;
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
      const drive=Object.keys(msg??{}).length===2&&(msg?.transport===DRIVE_TRANSPORT||msg?.transport===REUSE_TRANSPORT);
      if(msg?.operation==='ready_poll'&&(legacy||drive))
        return send(200,queueFor().observeReady(workerHash(),drive?msg.transport:null));
      if(msg?.operation==='claim'&&(legacy||drive))
        return send(200,queueFor().claim(workerHash(),drive?msg.transport:null));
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
  register('jh_notebooklm_submit_drive_pdf',{title:'기존 비공개 Drive PDF 등록·기존 노트북 탐색·기존 답변 회수·기존 자료 질문',
    description:'소유자 비공개 Google Drive PDF 등록(기본 또는 operation=submit_drive_pdf)과 기존 NotebookLM 재사용 작업(operation=find_notebook/find_source/read_existing_answer/ask_existing_source)을 같은 소유자·대화에 묶습니다. find_notebook은 승인 없이 새 노트북을 만들지 않으며 여러 후보가 있으면 번호 목록을 반환합니다. find_source는 파일명만으로 동일 원본을 단정하지 않고 6단계 재사용 판정을 반환합니다. read_existing_answer는 재질문 없이 기존 답변과 클릭 확인된 원문 인용·페이지(미확인 포함)를 읽기 전용으로 회수합니다. ask_existing_source는 확인된 기존 자료(confirmReuse=true)에만 새 질문을 보내며 재업로드하지 않습니다. waitSeconds(최대 15초)로 같은 요청 내 완료 대기가 가능하며 미완료 시 jobId를 jh_notebooklm_status로 이어서 조회합니다.',
    inputSchema:{
      operation:z.enum(['submit_drive_pdf','find_notebook','find_source','read_existing_answer','ask_existing_source']).optional(),
      source:z.object({fileId:z.string().min(1).max(256),fileName:z.string().min(1).max(255),
        byteLength:z.number().int().min(1).max(MAX_PDF),sha256:z.string().regex(/^[a-f0-9]{64}$/)}).strict().optional(),
      notebook:z.object({title:z.string().min(1).max(240).optional(),url:z.string().min(1).max(2048).optional()}).strict().optional(),
      query:z.string().min(1).max(240).optional(),
      sourceTitle:z.string().min(1).max(255).optional(),
      questionQuery:z.string().min(1).max(500).optional(),
      selectedTurnIndex:z.number().int().min(0).max(50).optional(),
      expectedQuestion:z.string().min(1).max(2000).optional(),
      question:z.string().min(1).max(2000).optional(),
      confirmReuse:z.boolean().optional(),
      waitSeconds:z.number().min(0).max(15).optional(),
    },
    annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:true}},(args,extra)=>invoke('submitDrive',args,extra));
  register('jh_notebooklm_status',{title:'개인 NotebookLM 답과 인용 확인 및 결과 재개',
    description:'같은 소유자·대화에서 접수한 작업의 상태와 확인된 답·PDF 인용을 jobId로 조회합니다(waitSeconds 최대 15초 대기 선택 가능). operation=health는 NotebookLM·비공개 Drive·재사용 수신기 연결 상태를 읽기 전용으로 확인합니다. operation=resume은 현재 대화에 속한 최근 작업 목록 또는 지정 jobId 결과를 안전하게 이어서 회수합니다. 다른 대화의 jobId나 만료된 작업은 반환하지 않으며, 서버 자동 푸시가 없으므로 mobileText.lines 안내에 따라 회수하세요.',
    inputSchema:{jobId:z.string().uuid().optional(),operation:z.enum(['health','resume']).optional(),limit:z.number().int().min(1).max(10).optional(),waitSeconds:z.number().min(0).max(15).optional()},
    annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false,idempotentHint:true}},
    (args,extra)=>invoke('status',args,extra));
}
