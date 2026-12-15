import {normalizeTask, plainObject} from './contract.mjs';
import {normalizeTask as normalizeCheckoutTask} from '../station-checkout/contract.mjs';
import {normalizeSiteRequest} from '../station-checkout/sites.mjs';

export const STATION_PEER_MARKER = 'JH_STATION_WEB_V1=';
export const STATION_CHECKOUT_MARKER = 'JH_STATION_CHECKOUT_V1=';
const markerName = STATION_PEER_MARKER.slice(0, -1);
const checkoutMarkerName = STATION_CHECKOUT_MARKER.slice(0, -1);
const requestId = /^[A-Za-z0-9_-]{16,96}$/u;
const jobId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
const controls = /[\u0000-\u0009\u000b-\u001f\u007f]/u;
const exact = (value, fields) => plainObject(value) && Object.keys(value).length === fields.length &&
  fields.every(field => Object.hasOwn(value, field));
const reply = value => ({content: [{type: 'text', text: JSON.stringify(value)}], structuredContent: value});
const invalid = () => reply({status: 'invalid_station_compat_request'});

function decode(args, checkout = false) {
  const marker = checkout ? STATION_CHECKOUT_MARKER : STATION_PEER_MARKER;
  const name = checkout ? checkoutMarkerName : markerName;
  // Keep the old tool's original 2,200-character question and 240-character
  // purpose limits. Larger requests must use the dedicated Station tools.
  if (!exact(args, ['actor', 'requester', 'question', 'purpose']) ||
      args.actor !== 'development' || args.requester !== 'assistant_management' ||
      typeof args.question !== 'string' || Array.from(args.question).length > 2200 ||
      controls.test(args.question) || typeof args.purpose !== 'string' || !args.purpose.trim() ||
      Array.from(args.purpose).length > 240 || /[\u0000-\u001f\u007f]/u.test(args.purpose)) return null;
  const question = args.question;
  if (question.split(name).length !== 2 || question.includes(checkout ? markerName : checkoutMarkerName)) return null;
  const newline = question.lastIndexOf('\n');
  if (newline < 1 || !question.slice(0, newline).trim()) return null;
  const prefix = question.slice(0, newline), finalLine = question.slice(newline + 1);
  if (!finalLine.startsWith(marker) || /JH_[A-Z0-9_]+_V\d+=/u.test(prefix)) return null;
  const encoded = finalLine.slice(marker.length);
  if (!encoded || Buffer.byteLength(encoded, 'utf8') > 8192) return null;
  let input;
  try {
    input = JSON.parse(encoded);
    // A single JSON.stringify serialization is the versioned wire format. This
    // rejects duplicate keys, trailing material, hidden multiline payloads and
    // alternate encodings without adding an ambiguous second JSON parser.
    if (JSON.stringify(input) !== encoded) return null;
  } catch {return null;}
  if (input?.operation === 'health' && exact(input, ['operation'])) return {operation: 'health', args: {}};
  // Old clients can ask about readiness, never submit a PDF or read a job.
  if (!checkout && input?.operation === 'notebook_health' && exact(input,['operation']))
    return {operation:'notebook_health',args:{operation:'health'}};
  if (checkout && input?.operation === 'sites' && exact(input, ['operation', 'request'])) {
    const request = normalizeSiteRequest(input.request);
    if (request) return {operation: 'sites', args: request};
  }
  if (checkout && input?.operation === 'phone' && exact(input,['operation','request'])) {
    const request=input.request;
    if (request?.operation==='open'&&exact(request,['operation','jobId'])&&jobId.test(request.jobId??''))
      return {operation:'phone',args:request};
    if (request?.operation==='status'&&exact(request,['operation','channelId'])&&/^[a-f0-9]{64}$/u.test(request.channelId??''))
      return {operation:'phone',args:request};
  }
  if (input?.operation === 'status' && exact(input, ['operation', 'jobId']) &&
      typeof input.jobId === 'string' && jobId.test(input.jobId)) return {operation: 'status', args: {jobId: input.jobId}};
  // Existing connected jh_ask_peer already accepts a bounded versioned JSON
  // marker even when its cached dedicated Station status schema lacks the
  // newer numbered-choice arguments. Keep this bridge strictly READ-ONLY:
  // no jobId, new work, checkout operations or malformed revision claims.
  // The real Station bridge independently enforces owner/chat binding,
  // revision equality and the exact original selected job before returning.
  if (!checkout && input?.operation === 'status' &&
      exact(input,['operation','selectionNumber','selectionRevision']) &&
      Number.isInteger(input.selectionNumber) &&
      input.selectionNumber>=1 && input.selectionNumber<=3 &&
      typeof input.selectionRevision==='string' &&
      /^[a-f0-9]{64}$/u.test(input.selectionRevision))
    return {operation:'status',args:{selectionNumber:input.selectionNumber,
      selectionRevision:input.selectionRevision}};
  if (input?.operation === 'submit' && exact(input, ['operation', 'requestId', 'task']) &&
      typeof input.requestId === 'string' && requestId.test(input.requestId)) {
    const task = (checkout ? normalizeCheckoutTask : normalizeTask)(input.task);
    if (task) return {operation: 'submit', args: {requestId: input.requestId, task}};
  }
  return null;
}

// An older backend without readiness support is not a disconnected worker.
function notebookHealthReply(value) {
  if (['owner_authorization_required','chat_session_required'].includes(value?.status))
    return {status:value.status};
  if (value?.status==='job_unavailable')
    return {status:'notebook_health_unavailable',readOnly:true,startsNewWork:false,
      mobileText:{version:1,format:'plain_text_ko',lines:[
        '현재 서버의 NotebookLM 사전 연결 진단 지원이 확인되지 않았습니다.',
        'PDF 제출이나 새 작업은 시작하지 않았습니다.']}};
  const status=value?.status,ready=status==='ready',configured=status!=='worker_not_configured';
  const mobile=value?.mobileText;
  if (!['ready','worker_not_connected','worker_not_configured'].includes(status) ||
      value.mode!=='notebook_worker_readiness'||value.workerConfigured!==configured||
      value.recentPollObserved!==ready||
      (value.privateDriveReceiverReady!==undefined&&
        (typeof value.privateDriveReceiverReady!=='boolean'||(!ready&&value.privateDriveReceiverReady)))||
      (value.reuseReceiverReady!==undefined&&
        (typeof value.reuseReceiverReady!=='boolean'||(!ready&&value.reuseReceiverReady)))||
      (value.asyncPushSupported!==undefined&&typeof value.asyncPushSupported!=='boolean')||
      value.providerAccountVerified!==false||
      value.notebookVerified!==false||value.readOnly!==true||value.startsNewWork!==false||
      mobile?.version!==1||mobile.format!=='plain_text_ko'||!Array.isArray(mobile.lines)||
      mobile.lines.length!==3||mobile.lines.some(line=>typeof line!=='string'||!line.trim()||line.length>240))
    return {status:'service_unavailable'};
  return {status,mode:'notebook_worker_readiness',workerConfigured:configured,
    recentPollObserved:ready,...(value.privateDriveReceiverReady!==undefined?
      {privateDriveReceiverReady:value.privateDriveReceiverReady}:{}),
    ...(value.reuseReceiverReady!==undefined?{reuseReceiverReady:value.reuseReceiverReady}:{}),
    providerAccountVerified:false,notebookVerified:false,
    readOnly:true,startsNewWork:false,
    ...(value.asyncPushSupported!==undefined?{asyncPushSupported:value.asyncPushSupported}:{}),
    mobileText:{version:1,format:'plain_text_ko',lines:[...mobile.lines]}};
}

/** Explicit legacy-input compatibility, never natural-language dispatch.
 *
 * Register on ordinary owner OAuth only. The host wrapper must publish the
 * Station marker in the tool description and openWorldHint:true. It must also
 * supply currentNotebookSession(), rather than the weaker ordinary peer claims.
 * This does not authorize bypassing a client permission or approval decision.
 *
 * A nonmarker returns literal null synchronously so the original peer handler
 * can receive the untouched request. A malformed marker returns an error result
 * and must never fall through. Valid markers return a Promise of the ordinary
 * Station result. Task arguments cannot supply claims or ChatGPT metadata.
 */
export function createStationPeerCompat({service, session, notebookService}) {
  if (typeof service !== 'function' || typeof session !== 'function' ||
      (notebookService!==undefined&&typeof notebookService!=='function')) throw Error('station_compat_dependencies_required');
  return (args, extra) => {
    if (typeof args?.question !== 'string' || (!args.question.includes(markerName) && !args.question.includes(checkoutMarkerName))) return null;
    const checkout = args.question.includes(checkoutMarkerName);
    const request = decode(args, checkout);
    if (!request) return invalid();
    return Promise.resolve().then(async () => {
      if (request.operation==='notebook_health') {
        const notebook=notebookService?.();
        if (typeof notebook?.status!=='function') return {status:'service_unavailable'};
        // Reuse the original owner/grant/chat validation, with no new scope.
        return notebookHealthReply(await notebook.status(request.args,session,extra?._meta));
      }
      const station = service(), bridge = checkout ? station?.checkout : station;
      if (!bridge || typeof bridge[request.operation] !== 'function') return {status: 'worker_not_connected'};
      // Reuse the real bridge. It freshly reads owner claims and binds the host
      // conversation/subject to the grant; this adapter creates no new scope.
      return bridge[request.operation](request.args, session, extra?._meta);
    }).then(reply, () => reply({status: 'service_unavailable'}));
  };
}
