import {normalizeProfileBinding, plainObject} from '../station-checkout/contract.mjs';

// Private owner-browser/receiver wire contract. Never register these commands
// as model tools or serialize frames/typed text in the ordinary job ledger.
export const PHONE_PROTOCOL = 1;
export const PHONE_PATH = '/station/phone';
export const PHONE_WORKER_PATH = '/station/phone/worker';
export const PHONE_TTL_MS = 10 * 60 * 1000;
export const PHONE_COMMAND_MS = 25 * 1000;
export const PHONE_READY_MS = 30000;
export const MAX_FRAME_BYTES = 768 * 1024;
export const PHONE_MAX_BODY = 1200 * 1024;
export const phoneReasons = Object.freeze([
  'phone_unavailable', 'phone_expired', 'phone_busy', 'phone_stale_frame',
  'phone_input_rejected', 'phone_outcome_unknown', 'phone_receiver_update_required',
  'phone_worker_changed', 'phone_profile_changed', 'phone_session_changed',
  'phone_action_already_used', 'phone_payment_manual_only', 'phone_not_in_user_control',
  'phone_frame_unavailable', 'phone_command_expired', 'phone_cancelled',
]);
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
const hex = /^[a-f0-9]{64}$/u;
const reasonSet = new Set(phoneReasons);
const integer = (v, min, max) => Number.isSafeInteger(v) && v >= min && v <= max;
const exact = (v, required, optional = []) => plainObject(v) && required.every(k => Object.hasOwn(v, k)) &&
  Object.keys(v).every(k => required.includes(k) || optional.includes(k));
export const phoneId = v => typeof v === 'string' && hex.test(v);
export const phoneEventId = v => typeof v === 'string' && uuid.test(v);
export const safePhoneReason = error => reasonSet.has(error?.message) ? error.message : 'phone_unavailable';

export function normalizePhoneAction(raw) {
  if (!plainObject(raw)) return null;
  if (['frame', 'release'].includes(raw.kind)) return exact(raw, ['kind']) ? {kind: raw.kind} : null;
  if (!phoneId(raw.frameId)) return null;
  if (raw.kind === 'click' && exact(raw, ['kind','frameId','x','y']) && integer(raw.x,0,4095) && integer(raw.y,0,4095))
    return {kind:raw.kind,frameId:raw.frameId,x:raw.x,y:raw.y};
  if (raw.kind === 'text' && exact(raw, ['kind','frameId','text']) && typeof raw.text === 'string' &&
      raw.text.length > 0 && raw.text.length <= 2048 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(raw.text))
    return {kind:raw.kind,frameId:raw.frameId,text:raw.text};
  if (raw.kind === 'key' && exact(raw, ['kind','frameId','key']) &&
      ['Backspace','Delete','Tab','Enter','ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(raw.key))
    return {kind:raw.kind,frameId:raw.frameId,key:raw.key};
  if (raw.kind === 'scroll' && exact(raw, ['kind','frameId','deltaY']) && integer(raw.deltaY,-1200,1200) && raw.deltaY !== 0)
    return {kind:raw.kind,frameId:raw.frameId,deltaY:raw.deltaY};
  return null;
}

export function normalizePhoneCommand(raw, now = Date.now()) {
  if (!exact(raw,['protocol','commandId','channelId','sessionId','revision','profileBinding','mode','expiresAt','channelExpiresAt','action']) ||
      raw.protocol !== PHONE_PROTOCOL || !phoneEventId(raw.commandId) || !phoneId(raw.channelId) || !phoneEventId(raw.sessionId) ||
      !integer(raw.revision,1,Number.MAX_SAFE_INTEGER) || !['authentication','challenge','payment'].includes(raw.mode) ||
      !integer(now,0,Number.MAX_SAFE_INTEGER) || !integer(raw.expiresAt,now+1,now+PHONE_COMMAND_MS+30000) ||
      !integer(raw.channelExpiresAt,raw.expiresAt,now+PHONE_TTL_MS+30000)) return null;
  const action = normalizePhoneAction(raw.action), profileBinding = normalizeProfileBinding(raw.profileBinding);
  return action && profileBinding ? {...raw,action,profileBinding} : null;
}

export function normalizePhoneFrame(raw) {
  if (!exact(raw,['frameId','mimeType','data','width','height','capturedAt']) || !phoneId(raw.frameId) || raw.mimeType !== 'image/jpeg' ||
      !integer(raw.width,1,4096) || !integer(raw.height,1,4096) || !integer(raw.capturedAt,0,Number.MAX_SAFE_INTEGER) ||
      typeof raw.data !== 'string' || raw.data.length > Math.ceil(MAX_FRAME_BYTES/3)*4 ||
      raw.data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(raw.data)) return null;
  const bytes = Buffer.from(raw.data,'base64');
  try {
    if (bytes.length < 4 || bytes.length > MAX_FRAME_BYTES || bytes.toString('base64') !== raw.data ||
        bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) return null;
  } finally {bytes.fill(0);}
  return {frameId:raw.frameId,mimeType:raw.mimeType,data:raw.data,width:raw.width,height:raw.height,capturedAt:raw.capturedAt};
}

export function normalizePhoneResult(raw) {
  if (!exact(raw,['status'],['reason','frame']) || !['frame','released','unavailable','outcome_unknown'].includes(raw.status) ||
      (Object.hasOwn(raw,'reason') && !reasonSet.has(raw.reason))) return null;
  if (raw.status === 'frame') {
    const frame = normalizePhoneFrame(raw.frame);
    return frame ? {status:'frame',frame} : null;
  }
  if (Object.hasOwn(raw,'frame')) return null;
  return {status:raw.status,...(raw.reason ? {reason:raw.reason} : {})};
}
