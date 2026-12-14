import { createHash } from 'node:crypto';

const KINDS = new Set(['artifact', 'test', 'readback', 'observation']);
const CHECK_STATUSES = new Set(['passed', 'failed', 'unknown']);
const UNRESOLVED = new Set(['unknown', 'pending', 'awaiting_role_work', 'submitted', 'running']);
// These are the current existing JH guard's actual non-success status codes.
// Some collision envelopes can contain a previously verified record, so the
// envelope's refusal must take precedence over its copied `verified` flag.
const UPSTREAM_NOT_COMPLETE = new Set([
  'INVALID_VERIFICATION_POLICY', 'INTENT_COLLISION_BLOCKED',
  'VERIFICATION_POLICY_COLLISION_BLOCKED', 'ALREADY_IN_PROGRESS',
  'OWNER_ADMISSION_BLOCKED', 'FAILED_PRE_DISPATCH', 'NEEDS_REVIEW_NO_REPLAY',
  'NOT_FOUND', 'EXTERNAL_EFFECT_REPLAY_FORBIDDEN', 'BLOCKED_BY_EXISTING_STATE'
]);
const UPSTREAM_FINAL_STATES = new Set(['VERIFIED', 'EFFECT_CONFIRMED']);
const NATIVE_ORIGINS = new Set(['native', 'server_calculation', 'local', 'single_model']);
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const reference = value => typeof value === 'string' && value.length > 0 && value.length <= 2048 &&
  value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value);

function invalid() {
  const error = new TypeError('GOAL_VERIFICATION_INPUT_INVALID');
  error.code = 'GOAL_VERIFICATION_INPUT_INVALID';
  throw error;
}

// Executors and reviewers exchange JSON data, never live accessors or instances.
function copyJSON(value, depth = 0, budget = { nodes: 0, chars: 0 }) {
  if (depth > 24 || ++budget.nodes > 100000) invalid();
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) invalid();
    return value;
  }
  if (typeof value === 'string') {
    budget.chars += value.length;
    if (budget.chars > 1024 * 1024 || !value.isWellFormed()) invalid();
    return value;
  }
  if (!Array.isArray(value) && !plain(value)) invalid();
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(descriptors).some(key => typeof key !== 'string')) invalid();
  if (Array.isArray(value)) {
    if (Object.getPrototypeOf(value) !== Array.prototype || value.length > 100000 ||
        Object.keys(descriptors).length !== value.length + 1) invalid();
    return Array.from({ length: value.length }, (_, index) => {
      const item = descriptors[String(index)];
      if (!item || !own(item, 'value') || !item.enumerable) invalid();
      return copyJSON(item.value, depth + 1, budget);
    });
  }
  const output = {};
  for (const [key, descriptor] of Object.entries(descriptors)) {
    if (['__proto__', 'prototype', 'constructor'].includes(key) ||
        !own(descriptor, 'value') || !descriptor.enumerable) invalid();
    output[key] = copyJSON(descriptor.value, depth + 1, budget);
  }
  return output;
}

function freeze(value) {
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) freeze(item);
    Object.freeze(value);
  }
  return value;
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (plain(value)) return `{${Object.keys(value).sort().map(key =>
    `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}

function failureKey(value) {
  return createHash('sha256').update(canonical(copyJSON(value))).digest('hex');
}

function participationFor(task, result, status, verifiedRefs) {
  const supplied = plain(result?.participation) ? result.participation : {};
  const actor = reference(supplied.actor) ? supplied.actor : task.role;
  const output = { mode: supplied.mode === 'peer' ? 'peer' : 'local', actor,
    actualPeerWork: false, reason: 'single_executor' };
  if (supplied.mode !== 'peer') return output;
  output.reason = 'peer_work_unverified';
  for (const key of ['requestRef', 'replyRef', 'resultRef']) {
    if (reference(supplied[key])) output[key] = supplied[key];
  }
  if (supplied.peerWorkVerifiedExternally === false || result.peerWorkVerifiedExternally === false ||
      NATIVE_ORIGINS.has(supplied.origin) || NATIVE_ORIGINS.has(result.origin)) {
    output.reason = 'upstream_peer_verification_unavailable';
    return output;
  }
  if (status === 'verified' && actor === task.role &&
      ['requestRef', 'replyRef', 'resultRef'].every(key => reference(supplied[key])) &&
      verifiedRefs.has(supplied.resultRef)) {
    output.actualPeerWork = true;
    output.reason = 'request_reply_and_result_verified';
  }
  return output;
}

function outcome(task, result, relevant, status, reason, checks = []) {
  const byId = new Map(checks.map(item => [item.criterionId, item]));
  const completed = relevant.map(criterion => byId.get(criterion.id) ?? {
    criterionId: criterion.id, status: 'unknown', evidenceRefs: [], note: reason
  });
  const required = relevant.filter(criterion => criterion.required !== false);
  const mandatory = required.length ? required : relevant;
  const missing = mandatory.filter(criterion =>
    completed.find(item => item.criterionId === criterion.id)?.status !== 'passed').map(item => item.id);
  const verifiedRefs = new Set(completed.filter(item => item.status === 'passed')
    .flatMap(item => item.evidenceRefs));
  return { status, checks: completed, missing, reason,
    participation: participationFor(task, result, status, verifiedRefs) };
}

function matchesEvidence(evidence, criterion, task, context) {
  if (!plain(evidence) || evidence.criterionId !== criterion.id || evidence.kind !== criterion.kind ||
      !reference(evidence.ref) || evidence.goalId !== context.goalId || evidence.taskId !== task.id ||
      evidence.attempt !== context.attempt || evidence.fingerprint !== context.fingerprint) return false;
  if (own(evidence, 'ownerScope') && evidence.ownerScope !== context.ownerScope) return false;
  if (own(evidence, 'threadId') && evidence.threadId !== context.threadId) return false;
  // A simulation can establish a test result, never a real readback/observation.
  if (['readback', 'observation'].includes(criterion.kind) &&
      (evidence.simulated === true || evidence.basis === 'simulation' || evidence.basis === 'fixture')) return false;
  return true;
}

/**
 * Binds independent review to this execution attempt. References are not proof
 * of file existence or an external effect: the trusted host's review callback
 * must independently read/check the actual artifact, test, or readback.
 * This module performs no network, device, storage, or delegated work itself.
 */
export async function verifyTaskResult(taskInput, resultInput, criteriaInput, contextInput, review) {
  const task = copyJSON(taskInput), context = copyJSON(contextInput), criteria = copyJSON(criteriaInput);
  if (!plain(task) || !reference(task.id) || !reference(task.role) || !plain(context) ||
      !['goalId', 'ownerScope', 'threadId', 'fingerprint'].every(key => reference(context[key])) ||
      !Number.isSafeInteger(context.attempt) || context.attempt < 1 || !Array.isArray(criteria)) invalid();
  const relevant = criteria.filter(item => plain(item) && item.taskId === task.id);
  if (relevant.some(item => !reference(item.id) || !KINDS.has(item.kind)) ||
      new Set(relevant.map(item => item.id)).size !== relevant.length) invalid();
  if (!relevant.length) return outcome(task, {}, relevant, 'unknown', 'no_completion_criteria');
  let result;
  try { result = copyJSON(resultInput); } catch { return outcome(task, {}, relevant, 'unknown', 'invalid_executor_result'); }
  if (!plain(result)) return outcome(task, {}, relevant, 'unknown', 'invalid_executor_result');
  if (result.uncertain === true || UNRESOLVED.has(result.status)) {
    return outcome(task, result, relevant, 'unknown', 'execution_outcome_unresolved');
  }
  if (result.verified === false || result.completed === false || result.ok === false ||
      UPSTREAM_NOT_COMPLETE.has(result.status) ||
      task.effect === 'protected' && (result.verified !== true ||
        plain(result.record) && own(result.record, 'state') && !UPSTREAM_FINAL_STATES.has(result.record.state))) {
    return outcome(task, result, relevant, 'unknown', 'upstream_verification_unconfirmed');
  }
  if (typeof review !== 'function') return outcome(task, result, relevant, 'unknown', 'independent_verifier_missing');
  let reviewed;
  try {
    reviewed = copyJSON(await review(freeze({ task, result, criteria: relevant, context })));
  } catch {
    return outcome(task, result, relevant, 'unknown', 'independent_verifier_failed');
  }
  if (!plain(reviewed) || !Array.isArray(reviewed.checks) ||
      reviewed.checks.some(item => !plain(item) || !reference(item.criterionId) ||
        !CHECK_STATUSES.has(item.status) || !Array.isArray(item.evidenceRefs) ||
        item.evidenceRefs.some(ref => !reference(ref)) ||
        !relevant.some(criterion => criterion.id === item.criterionId)) ||
      new Set(reviewed.checks.map(item => item.criterionId)).size !== reviewed.checks.length) {
    return outcome(task, result, relevant, 'unknown', 'invalid_independent_review');
  }
  const evidence = Array.isArray(result.evidence) ? result.evidence : [];
  const artifacts = new Set((Array.isArray(result.artifacts) ? result.artifacts : [])
    .filter(item => plain(item) && reference(item.ref)).map(item => item.ref));
  const checks = relevant.map(criterion => {
    const check = reviewed.checks.find(item => item.criterionId === criterion.id);
    if (!check) return { criterionId: criterion.id, status: 'unknown', evidenceRefs: [], note: 'review_check_missing' };
    const refs = [...new Set(check.evidenceRefs)];
    const bound = refs.length > 0 && refs.every(ref =>
      evidence.some(item => plain(item) && item.ref === ref && matchesEvidence(item, criterion, task, context)) &&
      (criterion.kind !== 'artifact' || artifacts.has(ref)));
    const normalized = { criterionId: criterion.id,
      status: check.status === 'passed' && !bound ? 'unknown' : check.status,
      evidenceRefs: bound ? refs : [] };
    if (check.status === 'passed' && !bound) normalized.note = 'evidence_not_bound_to_attempt';
    else if (typeof check.note === 'string' && check.note.length) normalized.note = check.note.slice(0, 2000);
    return normalized;
  });
  const required = relevant.filter(item => item.required !== false);
  const mandatory = new Set((required.length ? required : relevant).map(item => item.id));
  const current = checks.filter(item => mandatory.has(item.criterionId));
  if (current.some(item => item.status === 'failed')) {
    return outcome(task, result, relevant, 'needs_revision', 'required_check_failed', checks);
  }
  if (current.some(item => item.status !== 'passed')) {
    return outcome(task, result, relevant, 'unknown', 'required_evidence_unverified', checks);
  }
  return outcome(task, result, relevant, 'verified', 'required_criteria_verified', checks);
}

/** A failure identity is tied to the task, exact input, environment and code. */
export function failureFingerprint({ taskId, input, environmentRef, code }) {
  if (![taskId, environmentRef, code].every(reference) || input === undefined) invalid();
  return failureKey({ taskId, input, environmentRef, code });
}

/** A different error code alone never authorizes repeating the same input. */
export function canRetry({ previousFailure, input, environmentRef, code, attempts, maxAttempts }) {
  if (!plain(previousFailure) || previousFailure.status === 'unknown' ||
      UNRESOLVED.has(previousFailure.status) || previousFailure.uncertain === true ||
      previousFailure.externalOutcome === 'unknown' ||
      !Number.isSafeInteger(attempts) || attempts < 1 ||
      !Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || attempts >= maxAttempts ||
      ![previousFailure.taskId, previousFailure.environmentRef, previousFailure.code, environmentRef, code].every(reference) ||
      !own(previousFailure, 'input') || input === undefined) return false;
  try {
    return failureKey({ input, environmentRef }) !==
      failureKey({ input: previousFailure.input, environmentRef: previousFailure.environmentRef });
  } catch { return false; }
}

/** Counts observed events only; duplicate event IDs and verified tasks are not re-counted. */
export function summarizeMetrics(events) {
  const metrics = { observed: true, interventions: 0, repairs: 0, failures: 0,
    verifiedTasks: 0, peerReplies: 0, improvementPercent: null };
  const seen = new Set(), verifiedTasks = new Set(), replies = new Set();
  for (const event of Array.isArray(events) ? events : []) {
    if (!plain(event) || !reference(event.id) || seen.has(event.id) || event.observed === false) continue;
    seen.add(event.id);
    if (event.type === 'user_intervention') metrics.interventions++;
    if (event.type === 'task_repair') metrics.repairs++;
    if (event.type === 'task_failed') metrics.failures++;
    if (event.type !== 'task_verified' || !reference(event.taskId)) continue;
    verifiedTasks.add(event.taskId);
    const participation = event.participation;
    if (plain(participation) && participation.mode === 'peer' && participation.actualPeerWork === true &&
        ['requestRef', 'replyRef', 'resultRef'].every(key => reference(participation[key])) &&
        participation.peerWorkVerifiedExternally !== false && !NATIVE_ORIGINS.has(participation.origin)) {
      replies.add(participation.replyRef);
    }
  }
  metrics.verifiedTasks = verifiedTasks.size;
  metrics.peerReplies = replies.size;
  return metrics;
}

function checkedTimestamp(value) {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.exec(value);
  if (!match || !Number.isFinite(Date.parse(value))) return false;
  const [, year, month, day, hour, minute, second] = match.map(Number);
  if (year < 1000 || month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59 || second > 59) return false;
  return new Date(Date.UTC(year, month - 1, day)).getUTCDate() === day;
}

/** Reports the host's checked scheduler receipt; it does not start or poll a job. */
export function backgroundStatus(receipt) {
  const verified = plain(receipt) && receipt.hostVerified === true && receipt.configured === true &&
    reference(receipt.jobRef) && checkedTimestamp(receipt.checkedAt);
  if (!verified) return { mode: 'session-only', active: false, verified: false, reason: 'no_verified_scheduler_receipt' };
  return { mode: receipt.active === true ? 'background' : 'session-only',
    active: receipt.active === true, verified: true,
    reason: receipt.active === true ? 'host_verified_active_job' : 'background_job_not_active',
    jobRef: receipt.jobRef, checkedAt: receipt.checkedAt };
}
