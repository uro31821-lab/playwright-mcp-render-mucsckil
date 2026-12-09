import {plainObject, workerInfo} from './contract.mjs';
import {PHONE_COMMAND_MS, phoneId, phoneEventId, normalizePhoneAction, normalizePhoneFrame,
  phoneReasons} from './phone-contract.mjs';

// A separate public-search protocol. Checkout sessions, profile bindings,
// payment actions and their cookies never acquire authority here.
export const PUBLIC_PHONE_PROTOCOL = 1;
export const PUBLIC_PHONE_PATH = '/station/web/phone';
export const PUBLIC_PHONE_WORKER_PATH = '/station/web/phone/worker';
export const PUBLIC_PHONE_MAX_MS = 120000;
export const publicPhoneWorker = workerInfo;
const reasons = new Set(phoneReasons);
const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
const exact = (value, required, optional = []) => plainObject(value) && required.every(key => Object.hasOwn(value,key)) &&
  Object.keys(value).every(key => required.includes(key) || optional.includes(key));

export function normalizePublicPhoneOffer(raw, now = Date.now()) {
  if (!exact(raw,['jobId','lease','taskDigest','sessionId','expiresAt']) ||
      !phoneEventId(raw.jobId) || !phoneId(raw.lease) || !phoneId(raw.taskDigest) || !phoneEventId(raw.sessionId) ||
      !integer(now,0,Number.MAX_SAFE_INTEGER) || !integer(raw.expiresAt,now+1,now+PUBLIC_PHONE_MAX_MS)) return null;
  return {...raw};
}

export function normalizePublicPhoneAction(raw) {
  if (['resume','cancel'].includes(raw?.kind)) return exact(raw,['kind']) ? {kind:raw.kind} : null;
  if (!['frame','click','text','key','scroll'].includes(raw?.kind)) return null;
  return normalizePhoneAction(raw);
}

export function normalizePublicPhoneCommand(raw, now = Date.now()) {
  if (!exact(raw,['protocol','kind','commandId','channelId','jobId','taskDigest','sessionId','revision','expiresAt','channelExpiresAt','action']) ||
      raw.protocol !== PUBLIC_PHONE_PROTOCOL || raw.kind !== 'public_web' || !phoneEventId(raw.commandId) ||
      !phoneId(raw.channelId) || !phoneEventId(raw.jobId) || !phoneId(raw.taskDigest) || !phoneEventId(raw.sessionId) ||
      !integer(raw.revision,1,Number.MAX_SAFE_INTEGER) || !integer(now,0,Number.MAX_SAFE_INTEGER) ||
      !integer(raw.expiresAt,now+1,now+PHONE_COMMAND_MS+30000) ||
      !integer(raw.channelExpiresAt,raw.expiresAt,now+PUBLIC_PHONE_MAX_MS+30000)) return null;
  const action = normalizePublicPhoneAction(raw.action);
  return action ? {...raw,action} : null;
}

export function normalizePublicPhoneResult(raw) {
  if (!exact(raw,['status'],['reason','frame']) ||
      !['frame','resumed','cancelled','unavailable','outcome_unknown'].includes(raw.status) ||
      (Object.hasOwn(raw,'reason') && !reasons.has(raw.reason))) return null;
  if (raw.status === 'frame') {
    if (Object.hasOwn(raw,'reason')) return null;
    const frame = normalizePhoneFrame(raw.frame);
    return frame ? {status:'frame',frame} : null;
  }
  if (Object.hasOwn(raw,'frame') || (['resumed','cancelled'].includes(raw.status) && Object.hasOwn(raw,'reason'))) return null;
  return {status:raw.status,...(raw.reason ? {reason:raw.reason} : {})};
}
