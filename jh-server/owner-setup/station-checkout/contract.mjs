import {createHash} from 'node:crypto';

// This is deliberately a separate adapter. None of these operations changes the
// public-web adapter's read-only URL or request policy.
export const ADAPTER = 'playwright-assisted-checkout-v1';
export const CLOCK_SKEW_MS = 30000;
export const MAX_RESULT_BYTES = 128 * 1024;
export const sessionStates = Object.freeze(['new', 'ready', 'needs_user', 'ready_for_payment', 'user_control', 'outcome_unknown', 'closed']);
export const actionStates = Object.freeze(['reserved', 'dispatched', 'applied', 'needs_user', 'rejected', 'outcome_unknown']);
export const MAX_SESSION_ACTIONS = 512;
export const safeFields = Object.freeze([
  'date', 'count', 'contact_name', 'contact_email', 'contact_phone',
  'contact_address', 'contact_postcode', 'option', 'search',
]);
export const safeReasons = Object.freeze([
  'checkout_profile_review_required', 'checkout_profile_changed', 'checkout_page_review_required',
  'checkout_authentication_required', 'checkout_challenge_required', 'checkout_payment_ready', 'checkout_review_changed', 'checkout_user_control',
  'checkout_session_unavailable', 'checkout_stale_snapshot', 'checkout_control_unavailable',
  'checkout_sensitive_field_blocked', 'checkout_final_submission_blocked',
  'checkout_navigation_blocked', 'checkout_private_address', 'checkout_dns_unavailable',
  'checkout_timeout', 'checkout_cancelled', 'checkout_action_in_progress',
  'checkout_action_already_used', 'checkout_session_closed', 'checkout_session_limit', 'checkout_result_unverified',
  'browser_unavailable', 'execution_interrupted', 'invalid_job', 'job_expired',
  'execution_failed', 'verification_incomplete', 'worker_response_unavailable',
]);

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
const hex = /^[a-f0-9]{64}$/u;
const reference = /^r_[a-f0-9]{32}$/u;
const merchantId = /^[a-z0-9][a-z0-9._-]{0,79}$/u;
const controls = /[\u0000-\u001f\u007f]/u;
const hiddenParameter = /(?:auth|token|secret|password|passwd|session|cookie|csrf|xsrf|sso|credential|signature|access.?key|api.?key|client.?key|saml)|^(?:code|sid|key|sig|hmac|jwt|ticket|redirect|redirect_uri|returnurl|return_url|callback|continue|next|url)$/iu;
const sensitiveLabel = /(?:password|passcode|one[ -]?time|\botp\b|\bcvv\b|\bcvc\b|\bpin\b|card\s*(?:number|security)|비밀번호|인증\s*(?:번호|코드)|보안\s*코드|카드\s*번호|유효\s*기간)/iu;
const finalLabel = /(?:pay\s*now|buy\s*now|place\s*(?:the\s*)?order|submit\s*order|confirm\s*(?:purchase|payment|booking|reservation)|결제\s*(?:하기|완료|확정)|구매\s*(?:하기|확정)|주문\s*(?:하기|완료|확정)|예약\s*확정)/iu;
const operationFields = Object.freeze({
  open: ['merchantId', 'url'], snapshot: [],
  action: ['revision', 'ref', 'action'],
  handoff: ['revision', 'reason'], resume: ['revision'], close: [],
});

export const plainObject = value => !!value && typeof value === 'object' && !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
const exactKeys = (value, required, optional = []) => plainObject(value) &&
  required.every(key => Object.hasOwn(value, key)) &&
  Object.keys(value).every(key => required.includes(key) || optional.includes(key));
const line = (value, max, allowEmpty = false) => typeof value === 'string' &&
  value.length <= max && (allowEmpty || value.length > 0) && value.trim() === value && !controls.test(value);
const timestamp = value => Number.isSafeInteger(value) && value >= 0;
const revision = value => Number.isSafeInteger(value) && value >= 0;
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function normalizeProfileBinding(raw) {
  if (!exactKeys(raw, ['reviewRevision', 'profileDigest']) || !line(raw.reviewRevision, 160) ||
      typeof raw.profileDigest !== 'string' || !hex.test(raw.profileDigest)) return null;
  return {reviewRevision: raw.reviewRevision, profileDigest: raw.profileDigest};
}

// Only a syntax-level public HTTPS check. A reviewed local merchant profile AND
// DNS/private-address checks are still required in the PC browser before every
// request; accepting an entry URL here never approves a merchant or endpoint.
export function allowedEntryUrl(raw) {
  if (!line(raw, 4096) || raw.includes('\\')) return null;
  const authority = /^https:\/\/([^/?#]+)/iu.exec(raw)?.[1];
  if (!authority || /[:@]/u.test(authority)) return null;
  try {
    const url = new URL(raw), host = url.hostname;
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash ||
        !host.includes('.') || host.length > 253 || /^[\d.]+$/u.test(host) ||
        /(?:^|\.)(?:localhost|local|localdomain|internal)$/iu.test(host) || host.endsWith('.home.arpa') ||
        !host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(label))) return null;
    let path = url.pathname;
    for (let depth = 0; depth < 3; depth++) {
      if (controls.test(path) || path.includes('\\') || /%(?:2f|5c|00)/iu.test(path)) return null;
      const decoded = decodeURIComponent(path);
      if (decoded === path) break;
      path = decoded;
    }
    if (path.includes('%') || controls.test(path) || path.includes('\\')) return null;
    for (const [key, value] of url.searchParams) {
      if (!key || key.length > 120 || key.includes('%') || controls.test(key) || controls.test(value) || hiddenParameter.test(key)) return null;
    }
    return url.href.length <= 4096 ? url.href : null;
  } catch { return null; }
}

export function normalizeTask(raw) {
  if (!plainObject(raw) || raw.kind !== 'checkout' || !Object.hasOwn(operationFields, raw.operation) ||
      !uuid.test(raw.sessionId) || !uuid.test(raw.actionId)) return null;
  const required = ['kind', 'operation', 'sessionId', 'actionId', ...operationFields[raw.operation]];
  if (!exactKeys(raw, required, raw.operation === 'action' ? ['value'] : raw.operation === 'open' ? ['profileBinding'] : [])) return null;
  const task = {kind: 'checkout', operation: raw.operation, sessionId: raw.sessionId, actionId: raw.actionId};
  if (raw.operation === 'open') {
    const url = allowedEntryUrl(raw.url);
    if (!line(raw.merchantId, 80) || !merchantId.test(raw.merchantId) || !url) return null;
    const normalized = {...task, merchantId: raw.merchantId, url};
    // Missing binding is retained only to normalize historical tasks/receipts
    // without changing their durable digests. New admission and PC execution
    // each require the exact profile selected from a version-2 capability.
    if (Object.hasOwn(raw, 'profileBinding')) {
      const profileBinding = normalizeProfileBinding(raw.profileBinding);
      if (!profileBinding) return null;
      normalized.profileBinding = profileBinding;
    }
    return normalized;
  }
  if (['action', 'handoff', 'resume'].includes(raw.operation)) {
    if (!revision(raw.revision) || raw.revision < 1) return null;
    task.revision = raw.revision;
  }
  if (raw.operation === 'action') {
    if (!reference.test(raw.ref) || !['fill', 'select', 'click', 'navigate'].includes(raw.action)) return null;
    if (['fill', 'select'].includes(raw.action)) {
      // The actual field type/value is checked again against the current,
      // observed control by validateSnapshotAction. No caller can supply a CSS
      // selector, secret field type, form POST body or JavaScript expression.
      if (!Object.hasOwn(raw, 'value') || !line(raw.value, 500, true)) return null;
      return {...task, ref: raw.ref, action: raw.action, value: raw.value};
    }
    return Object.hasOwn(raw, 'value') ? null : {...task, ref: raw.ref, action: raw.action};
  }
  if (raw.operation === 'handoff') {
    return ['authentication', 'challenge', 'payment'].includes(raw.reason) ? {...task, reason: raw.reason} : null;
  }
  return task;
}
export const normalizeCheckoutTask = normalizeTask;
export const taskDigest = task => { const normalized = normalizeTask(task); return normalized ? digest(normalized) : null; };

export function workerInfo(raw) {
  if (!exactKeys(raw, ['workerId', 'hostname', 'adapter']) || !uuid.test(raw.workerId) ||
      !line(raw.hostname, 128) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(raw.hostname) || raw.adapter !== ADAPTER) return null;
  return {workerId: raw.workerId, hostname: raw.hostname, adapter: ADAPTER};
}

function normalizeControl(raw) {
  if (!exactKeys(raw, ['ref', 'action', 'label'], ['field', 'options']) || !reference.test(raw.ref) ||
      !line(raw.label, 160) || !['fill', 'select', 'click', 'navigate'].includes(raw.action)) return null;
  const out = {ref: raw.ref, action: raw.action, label: raw.label};
  if (raw.action === 'fill' || raw.action === 'select') {
    if (!safeFields.includes(raw.field) || sensitiveLabel.test(raw.label)) return null;
    out.field = raw.field;
    if (raw.action === 'fill') return Object.hasOwn(raw, 'options') ? null : out;
    if (!Array.isArray(raw.options) || raw.options.length < 1 || raw.options.length > 100) return null;
    const options = [], seen = new Set();
    for (const option of raw.options) {
      if (!exactKeys(option, ['value', 'label']) || !line(option.value, 200, true) || !line(option.label, 160) || seen.has(option.value)) return null;
      seen.add(option.value); options.push({value: option.value, label: option.label});
    }
    return {...out, options};
  }
  return Object.hasOwn(raw, 'field') || Object.hasOwn(raw, 'options') || finalLabel.test(raw.label) ? null : out;
}

function normalizeSummary(raw) {
  if (!exactKeys(raw, ['merchant', 'purpose', 'amount', 'currency', 'selectedOptions']) ||
      !line(raw.merchant, 160) || !line(raw.purpose, 300) || !Number.isSafeInteger(raw.amount) || raw.amount < 0 ||
      raw.currency !== 'KRW' || !Array.isArray(raw.selectedOptions) || raw.selectedOptions.length > 30 ||
      raw.selectedOptions.some(value => !line(value, 240))) return null;
  return {merchant: raw.merchant, purpose: raw.purpose, amount: raw.amount, currency: 'KRW', selectedOptions: [...raw.selectedOptions]};
}

// Form values, DOM, cookies, local selectors and account/payment credentials
// have no representation in a result. `finalControl` is observation only.
export function normalizeCheckoutResult(raw) {
  if (!exactKeys(raw, ['sessionId', 'actionId', 'state', 'revision', 'merchantId', 'url', 'title', 'controls'],
      ['summary', 'finalControl', 'reason', 'handoff']) || !uuid.test(raw.sessionId) || !uuid.test(raw.actionId) ||
      !sessionStates.includes(raw.state) || raw.state === 'new' || !revision(raw.revision) ||
      !(raw.merchantId === '' || (line(raw.merchantId, 80) && merchantId.test(raw.merchantId))) ||
      !(raw.url === '' || allowedEntryUrl(raw.url)) || !line(raw.title, 240, true) ||
      !Array.isArray(raw.controls) || raw.controls.length > 50 ||
      (Object.hasOwn(raw, 'reason') && !safeReasons.includes(raw.reason))) return null;
  const list = raw.controls.map(normalizeControl);
  if (list.some(value => !value) || new Set(list.map(value => value.ref)).size !== list.length) return null;
  if (raw.state !== 'ready' && list.length !== 0) return null;
  if (['ready', 'ready_for_payment', 'user_control'].includes(raw.state) && (!raw.merchantId || !raw.url || raw.revision < 1)) return null;
  if (['needs_user', 'outcome_unknown'].includes(raw.state) && !raw.reason) return null;
  const result = {sessionId: raw.sessionId, actionId: raw.actionId, state: raw.state, revision: raw.revision,
    merchantId: raw.merchantId, url: raw.url ? allowedEntryUrl(raw.url) : '', title: raw.title, controls: list};
  if (Object.hasOwn(raw, 'reason')) result.reason = raw.reason;
  if (Object.hasOwn(raw, 'summary')) {
    const summary = normalizeSummary(raw.summary);
    if (!summary) return null;
    result.summary = summary;
  }
  if (Object.hasOwn(raw, 'finalControl')) {
    if (!exactKeys(raw.finalControl, ['label', 'observed', 'automatable']) || !line(raw.finalControl.label, 160) ||
        raw.finalControl.observed !== true || raw.finalControl.automatable !== false) return null;
    result.finalControl = {label: raw.finalControl.label, observed: true, automatable: false};
  }
  if (Object.hasOwn(raw, 'handoff')) {
    if (!exactKeys(raw.handoff, ['surface', 'reason']) || raw.handoff.surface !== 'hospital_pc_window' ||
        !['authentication', 'challenge', 'payment'].includes(raw.handoff.reason)) return null;
    result.handoff = {surface: 'hospital_pc_window', reason: raw.handoff.reason};
  }
  if (raw.state === 'ready_for_payment' || raw.state === 'user_control') {
    if (!result.summary || !result.finalControl ||
        !(raw.state === 'ready_for_payment' ? ['checkout_payment_ready', 'checkout_review_changed'].includes(raw.reason) : raw.reason === 'checkout_user_control') ||
        (result.handoff && result.handoff.reason !== 'payment') ||
        (raw.reason === 'checkout_review_changed' && result.handoff) ||
        (raw.state === 'user_control' && result.handoff?.reason !== 'payment')) return null;
  } else if (result.finalControl || result.handoff?.reason === 'payment') return null;
  if (raw.state === 'ready' && (result.handoff || result.reason)) return null;
  if (raw.state === 'needs_user' && result.handoff) {
    const reason = result.handoff.reason === 'authentication' ? 'checkout_authentication_required' : 'checkout_challenge_required';
    if (result.reason !== reason) return null;
  }
  if (['outcome_unknown', 'closed'].includes(raw.state) && result.handoff) return null;
  return Buffer.byteLength(JSON.stringify(result), 'utf8') <= MAX_RESULT_BYTES ? result : null;
}

function validFieldValue(field, value) {
  if (!line(value, 500, true)) return false;
  if (value === '') return true; // Clearing a reviewed non-secret field is allowed.
  if (field === 'date') {
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
    const date = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }
  if (field === 'count') return /^(?:0|[1-9]\d?)$/u.test(value);
  if (field === 'contact_name') return value.length <= 120;
  if (field === 'contact_email') return value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value);
  if (field === 'contact_phone') return /^\+?[\d ()-]{7,25}$/u.test(value) && value.replace(/\D/gu, '').length <= 15;
  if (field === 'contact_postcode') return /^[\p{L}\p{N} -]{1,20}$/u.test(value);
  return safeFields.includes(field);
}

// The reference and semantic field come exclusively from the latest normalized
// snapshot, never from a caller-provided selector/type. The engine additionally
// checks the live DOM against its reviewed profile immediately before dispatch.
export function validateSnapshotAction(rawTask, rawSnapshot) {
  const task = normalizeTask(rawTask), snapshot = normalizeCheckoutResult(rawSnapshot);
  if (!task || task.operation !== 'action' || !snapshot || snapshot.state !== 'ready' ||
      task.sessionId !== snapshot.sessionId || task.revision !== snapshot.revision) return null;
  const control = snapshot.controls.find(value => value.ref === task.ref && value.action === task.action);
  if (!control) return null;
  if (task.action === 'fill' && !validFieldValue(control.field, task.value)) return null;
  if (task.action === 'select' && !control.options.some(value => value.value === task.value)) return null;
  return task;
}

export function validResult(input, job, assignedWorker) {
  const task = normalizeTask(job?.task), worker = workerInfo(assignedWorker);
  if (!task || !worker || job.taskDigest !== taskDigest(task) || !timestamp(job.claimedAt) || !timestamp(job.expiresAt) || job.claimedAt > job.expiresAt ||
      !plainObject(input) || !Object.hasOwn(input, 'execution')) return null;
  const {execution: executionInput, ...body} = input, result = normalizeCheckoutResult(body), e = executionInput;
  if (!result || result.sessionId !== task.sessionId || result.actionId !== task.actionId ||
      (task.operation === 'open' && result.merchantId !== task.merchantId) ||
      !exactKeys(e, ['workerId', 'hostname', 'adapter', 'startedAt', 'finishedAt']) ||
      e.workerId !== worker.workerId || e.hostname !== worker.hostname || e.adapter !== ADAPTER ||
      !timestamp(e.startedAt) || !timestamp(e.finishedAt) || e.startedAt > e.finishedAt ||
      e.startedAt < job.claimedAt - CLOCK_SKEW_MS || e.finishedAt > job.expiresAt + CLOCK_SKEW_MS ||
      (timestamp(job.now) && e.finishedAt > job.now + CLOCK_SKEW_MS)) return null;
  if (['action', 'resume'].includes(task.operation) && result.state === 'ready' && result.revision <= task.revision) return null;
  if (task.operation === 'close' && result.state !== 'closed' && result.state !== 'outcome_unknown') return null;
  if (task.operation !== 'close' && result.state === 'closed') return null;
  if (result.state === 'user_control' && (task.operation !== 'handoff' || task.reason !== 'payment')) return null;
  // This narrow receipt proves the payment handoff stopped BEFORE its durable
  // manual-control marker. It carries a newly observed review, not a claim that
  // the user already has control. No generic needs_user/unknown receipt can
  // release the server's conservative handoff latch.
  if (result.reason === 'checkout_review_changed' &&
      (task.operation !== 'handoff' || task.reason !== 'payment' || result.state !== 'ready_for_payment' ||
       result.revision <= task.revision || result.handoff)) return null;
  if (task.operation === 'handoff' && task.reason === 'payment' && result.state === 'ready_for_payment' &&
      result.reason !== 'checkout_review_changed') return null;
  const out = {...result, execution: {workerId: worker.workerId, hostname: worker.hostname, adapter: ADAPTER,
    startedAt: e.startedAt, finishedAt: e.finishedAt}};
  return Buffer.byteLength(JSON.stringify(out), 'utf8') <= MAX_RESULT_BYTES ? out : null;
}

export function normalizeReceipt(input) {
  if (!exactKeys(input, ['jobId', 'lease', 'taskDigest', 'outcome'], ['operation', 'reason', 'result']) ||
      (input.operation != null && input.operation !== 'complete') || !uuid.test(input.jobId) || !hex.test(input.lease) ||
      !hex.test(input.taskDigest) || !['completed', 'needs_user', 'failed', 'outcome_unknown'].includes(input.outcome) ||
      (input.reason != null && !safeReasons.includes(input.reason)) ||
      (input.outcome === 'completed' && !plainObject(input.result)) ||
      (input.outcome === 'failed' && Object.hasOwn(input, 'result')) ||
      (Object.hasOwn(input, 'result') && !plainObject(input.result))) return null;
  if (input.result && receiptOutcomeForState(input.result.state) !== input.outcome) return null;
  // needs_user and outcome_unknown may include a verified, credential-free
  // browser snapshot so the phone can explain the real PC handoff state.
  return {jobId: input.jobId, lease: input.lease, taskDigest: input.taskDigest, outcome: input.outcome,
    ...(input.reason != null ? {reason: input.reason} : {}), ...(input.result != null ? {result: input.result} : {})};
}

export function receiptOutcomeForState(state) {
  if (['ready', 'ready_for_payment', 'user_control', 'closed'].includes(state)) return 'completed';
  if (state === 'needs_user') return 'needs_user';
  return state === 'outcome_unknown' ? 'outcome_unknown' : null;
}

// Every worker/server persists these returned records atomically under its
// existing per-session lock. These pure helpers do not themselves provide a
// durable store or a distributed lock. In particular, the dispatched record
// MUST be committed before invoking the browser, and a recovered active action
// is never dispatched again.
export function createSessionRecord(rawOpenTask, now) {
  const task = normalizeTask(rawOpenTask);
  if (!task || task.operation !== 'open' || !timestamp(now)) return null;
  return {sessionId: task.sessionId, merchantId: task.merchantId, url: task.url,
    state: 'new', revision: 0, activeActionId: null, updatedAt: now, actions: []};
}

function normalizedRecord(raw) {
  if (!exactKeys(raw, ['sessionId', 'merchantId', 'url', 'state', 'revision', 'activeActionId', 'updatedAt', 'actions']) ||
      !uuid.test(raw.sessionId) || !line(raw.merchantId, 80) || !merchantId.test(raw.merchantId) || !allowedEntryUrl(raw.url) ||
      !sessionStates.includes(raw.state) || !revision(raw.revision) || !timestamp(raw.updatedAt) ||
      !(raw.activeActionId === null || uuid.test(raw.activeActionId)) || !Array.isArray(raw.actions) || raw.actions.length > MAX_SESSION_ACTIONS) return null;
  const ids = new Set(), actions = [];
  for (const value of raw.actions) {
    if (!exactKeys(value, ['actionId', 'taskDigest', 'operation', 'state', 'startedAt', 'finishedAt'], ['reason']) ||
        !uuid.test(value.actionId) || ids.has(value.actionId) || !hex.test(value.taskDigest) ||
        !Object.hasOwn(operationFields, value.operation) || !actionStates.includes(value.state) || !timestamp(value.startedAt) ||
        !(value.finishedAt === null || (timestamp(value.finishedAt) && value.finishedAt >= value.startedAt)) ||
        (Object.hasOwn(value, 'reason') && !safeReasons.includes(value.reason))) return null;
    const pending = value.state === 'reserved' || value.state === 'dispatched';
    if (pending !== (value.finishedAt === null) || (pending && value.actionId !== raw.activeActionId)) return null;
    ids.add(value.actionId); actions.push({...value});
  }
  if (raw.activeActionId !== null && !actions.some(value => value.actionId === raw.activeActionId && value.finishedAt === null)) return null;
  return {...raw, actions};
}

export function canRunTask(state, rawTask, currentRevision) {
  const task = normalizeTask(rawTask);
  if (!sessionStates.includes(state) || !task || !revision(currentRevision)) return false;
  if (state === 'closed') return false;
  if (task.operation === 'close') return true;
  if (state === 'user_control') return false;
  if (['action', 'handoff', 'resume'].includes(task.operation) && task.revision !== currentRevision) return false;
  if (state === 'new') return task.operation === 'open';
  if (task.operation === 'open') return false;
  if (state === 'ready_for_payment') return task.operation === 'handoff' && task.reason === 'payment';
  if (task.operation === 'handoff') return task.reason !== 'payment';
  if (state === 'ready') return task.operation === 'snapshot' || task.operation === 'action';
  return task.operation === 'snapshot' || task.operation === 'resume';
}

export function reserveAction(rawRecord, rawTask, now) {
  const record = normalizedRecord(rawRecord), task = normalizeTask(rawTask);
  if (!record || !task || !timestamp(now) || now < record.updatedAt || task.sessionId !== record.sessionId ||
      (task.operation === 'open' && (task.merchantId !== record.merchantId || task.url !== record.url))) return {ok: false, reason: 'invalid_job'};
  if (record.actions.some(value => value.actionId === task.actionId)) return {ok: false, reason: 'checkout_action_already_used'};
  if (record.activeActionId !== null) return {ok: false, reason: 'checkout_action_in_progress'};
  if (record.actions.length >= MAX_SESSION_ACTIONS) return {ok: false, reason: 'checkout_session_limit'};
  if (!canRunTask(record.state, task, record.revision)) {
    return {ok: false, reason: record.state === 'closed' ? 'checkout_session_closed'
      : record.state === 'user_control' ? 'checkout_user_control'
      : Object.hasOwn(task, 'revision') && task.revision !== record.revision ? 'checkout_stale_snapshot'
      : record.state === 'ready_for_payment' ? 'checkout_final_submission_blocked' : 'checkout_control_unavailable'};
  }
  return {ok: true, record: {...record, activeActionId: task.actionId, updatedAt: now,
    actions: [...record.actions, {actionId: task.actionId, taskDigest: taskDigest(task), operation: task.operation,
      state: 'reserved', startedAt: now, finishedAt: null}]}};
}

export function markActionDispatched(rawRecord, rawTask, now) {
  const record = normalizedRecord(rawRecord), task = normalizeTask(rawTask);
  if (!record || !task || !timestamp(now) || now < record.updatedAt || record.sessionId !== task.sessionId || record.activeActionId !== task.actionId) return null;
  const action = record.actions.find(value => value.actionId === task.actionId);
  if (action?.state !== 'reserved' || action.taskDigest !== taskDigest(task)) return null;
  return {...record, updatedAt: now, actions: record.actions.map(value => value.actionId === task.actionId ? {...value, state: 'dispatched'} : value)};
}

function validTransition(before, task, after) {
  if (task.operation === 'close') return after === 'closed' || after === 'outcome_unknown';
  if (task.operation === 'handoff') return task.reason === 'payment'
    ? before === 'ready_for_payment' && ['ready_for_payment', 'user_control', 'outcome_unknown'].includes(after)
    : after === 'needs_user' || after === 'outcome_unknown';
  return ['ready', 'needs_user', 'ready_for_payment', 'outcome_unknown'].includes(after);
}

export function finishAction(rawRecord, rawTask, rawResult, now) {
  const record = normalizedRecord(rawRecord), task = normalizeTask(rawTask), result = normalizeCheckoutResult(rawResult);
  if (!record || !task || !result || !timestamp(now) || now < record.updatedAt || task.sessionId !== record.sessionId ||
      record.activeActionId !== task.actionId || result.sessionId !== record.sessionId || result.actionId !== task.actionId ||
      result.merchantId !== record.merchantId || result.revision < record.revision || !validTransition(record.state, task, result.state)) return null;
  if (result.reason === 'checkout_review_changed' && (task.operation !== 'handoff' || task.reason !== 'payment')) return null;
  if (task.operation === 'handoff' && task.reason === 'payment' && result.state === 'ready_for_payment' &&
      result.reason !== 'checkout_review_changed') return null;
  const action = record.actions.find(value => value.actionId === task.actionId);
  if (action?.state !== 'dispatched' || action.taskDigest !== taskDigest(task)) return null;
  if (['ready', 'ready_for_payment'].includes(result.state) && result.revision <= record.revision) return null;
  const state = result.state === 'outcome_unknown' ? 'outcome_unknown' : result.state === 'needs_user' ? 'needs_user' : 'applied';
  return {...record, state: result.state, revision: result.revision, activeActionId: null, updatedAt: now,
    actions: record.actions.map(value => value.actionId === task.actionId ? {...value, state, finishedAt: now,
      ...(result.reason ? {reason: result.reason} : {})} : value)};
}

export function rejectReservedAction(rawRecord, rawTask, reason, now) {
  const record = normalizedRecord(rawRecord), task = normalizeTask(rawTask);
  if (!record || !task || !safeReasons.includes(reason) || !timestamp(now) || now < record.updatedAt ||
      record.sessionId !== task.sessionId || record.activeActionId !== task.actionId) return null;
  const action = record.actions.find(value => value.actionId === task.actionId);
  // After dispatch, an error may follow a merchant-side change. It must become
  // outcome_unknown through recoverInterruptedAction, never a safe-to-retry rejection.
  if (action?.state !== 'reserved' || action.taskDigest !== taskDigest(task)) return null;
  return {...record, activeActionId: null, updatedAt: now,
    actions: record.actions.map(value => value.actionId === task.actionId ? {...value, state: 'rejected', reason, finishedAt: now} : value)};
}

export function recoverInterruptedAction(rawRecord, now) {
  const record = normalizedRecord(rawRecord);
  if (!record || !timestamp(now) || now < record.updatedAt) return null;
  if (record.activeActionId === null) return record;
  return {...record, state: 'outcome_unknown', activeActionId: null, updatedAt: now,
    actions: record.actions.map(value => value.actionId === record.activeActionId
      ? {...value, state: 'outcome_unknown', reason: 'execution_interrupted', finishedAt: now} : value)};
}
