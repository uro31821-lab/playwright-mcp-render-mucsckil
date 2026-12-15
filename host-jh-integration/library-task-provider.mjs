/** Bind the ORIGINAL Tasks reducer to one existing authenticated Library file.
 * The owning host supplies I/O, scope and any durable uncertain-write history.
 * No ledger, task, database, credential, approval or execution lease is created.
 * A successful Tasks write records state; it never authorizes an external action.
 */
import { isDeepStrictEqual } from 'node:util';
import { fingerprint } from '../host-goal-execution/model.mjs';

const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const plain = value => value !== null && typeof value === 'object' &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const text = (value, maximum = 500) => typeof value === 'string' && value.length > 0 &&
  value.length <= maximum && value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
const fail = code => { throw Object.assign(new Error(code), { code }); };
const safeCode = (cause, fallback) => typeof cause?.code === 'string' &&
  /^[A-Z][A-Z0-9_]{2,99}$/.test(cause.code) ? cause.code : fallback;
const version = value => Number.isSafeInteger(value) && value >= 0 || text(value, 200);
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

// Read only data descriptors. Neither request JSON nor provider JSON may invoke
// accessors, toJSON methods, prototype setters or a custom structured clone.
function data(value) {
  const active = new Set();
  let nodes = 0;
  function visit(item, depth) {
    if (++nodes > 500000 || depth > 40) fail('LIBRARY_TASK_DATA_LIMIT');
    if (item === null || ['string', 'boolean'].includes(typeof item)) return item;
    if (typeof item === 'number' && Number.isFinite(item)) return item;
    if (!item || typeof item !== 'object' || active.has(item)) fail('LIBRARY_TASK_JSON_REQUIRED');
    const array = Array.isArray(item);
    if (array ? Object.getPrototypeOf(item) !== Array.prototype : !plain(item)) fail('LIBRARY_TASK_JSON_REQUIRED');
    const descriptors = Object.getOwnPropertyDescriptors(item);
    const keys = Reflect.ownKeys(descriptors).filter(key => !(array && key === 'length'));
    if (keys.some(key => typeof key !== 'string' || ['__proto__', 'constructor', 'prototype'].includes(key) ||
        !descriptors[key].enumerable || !own(descriptors[key], 'value'))) fail('LIBRARY_TASK_JSON_REQUIRED');
    if (array && (keys.length !== item.length || keys.some((key, i) => key !== String(i))))
      fail('LIBRARY_TASK_JSON_REQUIRED');
    active.add(item);
    const output = array ? [] : {};
    for (const key of keys) output[key] = visit(descriptors[key].value, depth + 1);
    active.delete(item);
    return output;
  }
  const output = visit(value, 0);
  if (Buffer.byteLength(JSON.stringify(output)) > 8 * 1024 * 1024) fail('LIBRARY_TASK_DATA_LIMIT');
  return output;
}

function freeze(value) {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}

/** The original Tasks receipt excludes expectedRevision from event identity.
 * The public stable JSON hash is reused; the original reducer remains the
 * authority for validation and for duplicate-event comparison.
 */
function eventFingerprint(event) {
  const { expectedRevision, ...identity } = event;
  try { return fingerprint(identity); } catch { fail('LIBRARY_TASK_EVENT_INVALID'); }
}

/**
 * library.read({fileId}) -> {fileId, version, state}
 * library.replace({fileId, expectedVersion, state, reason}) -> acknowledgement
 * The acknowledgement is never accepted as readback evidence.
 *
 * Native version is an opaque CAS token, separate from state.revision. Zero is
 * valid. taskApi must be the original validateTaskStore/applyTaskEvent exports.
 *
 * priorAttempts is restored by the host from its durable dispatch journal for
 * THIS file and scope: [{eventId,eventFingerprint,status:'unknown'}]. Restored
 * and in-process attempted events can only be inspected, never retransmitted.
 * The host must record its dispatch intent BEFORE calling the real replace.
 */
export function createLibraryTaskProvider({ taskApi, library, trustedScope, fileId,
  priorAttempts = [] } = {}) {
  if (!taskApi || ['validateTaskStore', 'applyTaskEvent'].some(key => typeof taskApi[key] !== 'function'))
    fail('LIBRARY_TASK_API_REQUIRED');
  if (!library || ['read', 'replace'].some(key => typeof library[key] !== 'function'))
    fail('LIBRARY_TASK_IO_REQUIRED');
  if (!text(fileId)) fail('LIBRARY_TASK_FILE_REQUIRED');
  const scope = freeze(data(trustedScope));
  const scopeKeys = ['ownerScope', 'threadId', 'taskId', 'sourceRef'];
  if (!plain(scope) || Object.keys(scope).length !== scopeKeys.length ||
      !scopeKeys.every(key => text(scope[key], key === 'sourceRef' ? 500 : 200)))
    fail('LIBRARY_TASK_SCOPE_REQUIRED');
  const validate = taskApi.validateTaskStore.bind(taskApi);
  const reduce = taskApi.applyTaskEvent.bind(taskApi);
  const fetch = library.read.bind(library), replace = library.replace.bind(library);
  const attempts = new Map();
  const restored = data(priorAttempts);
  if (!Array.isArray(restored) || restored.length > 5000) fail('LIBRARY_TASK_PRIOR_ATTEMPTS_INVALID');
  for (const item of restored) {
    if (!plain(item) || Object.keys(item).length !== 3 || !text(item.eventId, 200) ||
        !hash(item.eventFingerprint) || item.status !== 'unknown' || attempts.has(item.eventId))
      fail('LIBRARY_TASK_PRIOR_ATTEMPTS_INVALID');
    attempts.set(item.eventId, { eventId: item.eventId, fingerprint: item.eventFingerprint,
      restored: true, attempted: true, status: 'unknown' });
  }

  async function checkedState(raw) {
    let state;
    try { state = data(await validate(data(raw), { ownerScope: scope.ownerScope })); }
    catch (cause) { fail(safeCode(cause, 'LIBRARY_TASK_STATE_INVALID')); }
    if (state.ownerScope !== scope.ownerScope) fail('LIBRARY_TASK_OWNER_MISMATCH');
    if (!plain(state.tasks) || !own(state.tasks, scope.taskId) ||
        state.tasks[scope.taskId]?.ownerScope !== scope.ownerScope) fail('LIBRARY_TASK_EXISTING_TASK_REQUIRED');
    if (!plain(state.receipts) || !Number.isSafeInteger(state.revision) || state.revision < 0)
      fail('LIBRARY_TASK_STATE_INVALID');
    return state;
  }

  async function read() {
    let response;
    try { response = data(await fetch(Object.freeze({ fileId }))); }
    catch (cause) { fail(safeCode(cause, 'LIBRARY_TASK_READ_FAILED')); }
    if (!plain(response) || response.fileId !== fileId) fail('LIBRARY_TASK_FILE_MISMATCH');
    if (!own(response, 'version') || !version(response.version)) fail('LIBRARY_TASK_NATIVE_VERSION_REQUIRED');
    const state = await checkedState(response.state);
    return freeze({ fileId, version: response.version, state });
  }

  function checkEvent(input) {
    const event = data(input);
    if (!plain(event) || !text(event.eventId, 200)) fail('LIBRARY_TASK_EVENT_INVALID');
    if (!scopeKeys.every(key => event[key] === scope[key])) fail('LIBRARY_TASK_EVENT_SCOPE_MISMATCH');
    if (event.type === 'START') fail('LIBRARY_TASK_CREATION_FORBIDDEN');
    return freeze(event);
  }

  async function applyOriginal(state, event) {
    try { return data(await reduce(data(state), data(event))); }
    catch (cause) { fail(safeCode(cause, 'LIBRARY_TASK_EVENT_REJECTED')); }
  }

  function receiptAt(snapshot, eventId, attempt) {
    const receipt = snapshot.state.receipts[eventId];
    if (receipt === undefined) return null;
    if (!plain(receipt) || !hash(receipt.fingerprint) || receipt.taskId !== scope.taskId ||
        receipt.threadId !== scope.threadId || receipt.sourceRef !== scope.sourceRef)
      fail('LIBRARY_TASK_RECEIPT_SCOPE_MISMATCH');
    if (attempt && receipt.fingerprint !== attempt.fingerprint) fail('EVENT_CONFLICT');
    if (attempt?.event && (receipt.at !== attempt.event.at || receipt.type !== attempt.event.type))
      fail('LIBRARY_TASK_RECEIPT_MISMATCH');
    return receipt;
  }

  function unchangedHistory(before, after) {
    return Object.entries(before.receipts).every(([id, receipt]) =>
      own(after.receipts, id) && isDeepStrictEqual(receipt, after.receipts[id]));
  }

  async function inspect(eventId, attempt, snapshot) {
    let receipt;
    try { receipt = receiptAt(snapshot, eventId, attempt); }
    catch (cause) { return freeze({ ...snapshot, status: 'conflict', verified: false,
      receiptFound: true, eventContentVerified: false, receipt: null, eventId,
      writeAttempted: false, nextAction: 'review_conflict', code: safeCode(cause, 'LIBRARY_TASK_RECEIPT_MISMATCH') }); }
    if (!receipt) return freeze({ ...snapshot, status: 'missing', verified: false,
      receiptFound: false, eventContentVerified: false, receipt: null, eventId,
      writeAttempted: false, nextAction: attempt?.attempted ? 'inspect_event' : 'none' });
    if (attempt?.candidate) {
      const candidate = attempt.candidate;
      if (snapshot.state.revision < candidate.revision || !unchangedHistory(candidate, snapshot.state) ||
          snapshot.state.revision === candidate.revision && !isDeepStrictEqual(snapshot.state, candidate) ||
          attempt.baseVersion !== undefined && String(snapshot.version) === String(attempt.baseVersion)) {
        return freeze({ ...snapshot, status: 'conflict', verified: false, receiptFound: true,
          eventContentVerified: false, receipt, eventId, writeAttempted: false,
          nextAction: 'review_conflict', code: 'LIBRARY_TASK_READBACK_MISMATCH' });
      }
    }
    let result = null;
    if (attempt?.event) {
      const duplicate = await applyOriginal(snapshot.state, attempt.event);
      if (duplicate.result?.duplicate !== true || !isDeepStrictEqual(duplicate.state, snapshot.state))
        fail('LIBRARY_TASK_DUPLICATE_CONTRACT_INVALID');
      result = duplicate.result;
    }
    const verified = Boolean(attempt);
    if (attempt) attempt.status = 'confirmed';
    return freeze({ ...snapshot, status: verified ? 'verified' : 'observed', verified,
      receiptFound: true, eventContentVerified: verified, receipt, eventId, result,
      writeAttempted: false, readbackVerified: verified,
      verification: attempt?.candidate ? snapshot.state.revision === attempt.candidate.revision
        ? 'receipt_and_exact_state' : 'receipt_and_preserved_history' : verified ? 'bound_receipt' : 'receipt_only',
      nextAction: 'none' });
  }

  async function inspectEvent(eventId) {
    if (!text(eventId, 200)) fail('LIBRARY_TASK_EVENT_ID_INVALID');
    return inspect(eventId, attempts.get(eventId), await read());
  }

  function unresolved(eventId, snapshot, writeAttempted, code, conflict = false) {
    return freeze({ ...(snapshot ?? { fileId }), status: conflict ? 'conflict' : 'unknown',
      verified: false, readbackVerified: false, receiptFound: false, eventContentVerified: false,
      receipt: null, eventId, writeAttempted, nextAction: 'inspect_event', code });
  }

  async function applyEvent(event) {
    const eventId = event.eventId, digest = eventFingerprint(event);
    let attempt = attempts.get(eventId);
    if (attempt && attempt.fingerprint !== digest) fail('EVENT_CONFLICT');
    const before = await read();
    if (attempt) {
      attempt.event ??= event;
      const observed = await inspect(eventId, attempt, before);
      if (observed.verified) return freeze({ ...observed, status: 'already_applied' });
      if (observed.status === 'conflict') return observed;
      // An earlier dispatch is not retried even when the current read is absent.
      return unresolved(eventId, before, false, 'LIBRARY_TASK_PRIOR_OUTCOME_UNKNOWN');
    }
    const applied = await applyOriginal(before.state, event);
    const candidate = await checkedState(applied.state);
    const expectedReceipt = candidate.receipts[eventId];
    if (!hash(expectedReceipt?.fingerprint) || expectedReceipt.fingerprint !== digest)
      fail('LIBRARY_TASK_RECEIPT_CONTRACT_INVALID');
    attempt = { eventId, fingerprint: digest, event, attempted: false, status: 'prepared' };
    if (own(before.state.receipts, eventId)) {
      if (applied.result?.duplicate !== true || !isDeepStrictEqual(candidate, before.state))
        fail('LIBRARY_TASK_DUPLICATE_CONTRACT_INVALID');
      attempts.set(eventId, attempt);
      const observed = await inspect(eventId, attempt, before);
      return freeze({ ...observed, status: observed.verified ? 'already_applied' : observed.status });
    }
    if (candidate.revision !== before.state.revision + 1 || applied.result?.duplicate !== false ||
        candidate.schema !== before.state.schema || candidate.createdAt !== before.state.createdAt ||
        !isDeepStrictEqual(Object.keys(candidate.tasks).sort(), Object.keys(before.state.tasks).sort()) ||
        Object.keys(candidate.receipts).length !== Object.keys(before.state.receipts).length + 1 ||
        !unchangedHistory(before.state, candidate)) fail('LIBRARY_TASK_REDUCER_CONTRACT_INVALID');
    receiptAt({ state: candidate }, eventId, attempt);
    Object.assign(attempt, { candidate: freeze(candidate), baseVersion: before.version, attempted: true, status: 'dispatching' });
    attempts.set(eventId, attempt); // Record BEFORE crossing the host's I/O boundary.
    let failure = null;
    try { await replace(freeze({ fileId, expectedVersion: before.version, state: data(candidate),
      reason: 'JH_EXISTING_TASK_EVENT_CAS' })); }
    catch (cause) { failure = safeCode(cause, 'LIBRARY_TASK_WRITE_UNCONFIRMED'); }
    attempt.status = 'unknown';
    let after;
    try { after = await read(); }
    catch (cause) { return unresolved(eventId, null, true,
      safeCode(cause, 'LIBRARY_TASK_READBACK_UNAVAILABLE')); }
    const observed = await inspect(eventId, attempt, after);
    if (observed.verified) return freeze({ ...observed, status: 'applied', writeAttempted: true,
      ...(failure ? { writeResponseCode: failure } : {}) });
    if (observed.status === 'conflict') return freeze({ ...observed, writeAttempted: true });
    const conflict = failure !== null && /CONFLICT|PRECONDITION|VERSION_MISMATCH/.test(failure);
    return unresolved(eventId, after, true, conflict ? 'LIBRARY_TASK_CAS_CONFLICT'
      : failure ?? 'LIBRARY_TASK_WRITE_UNCONFIRMED', conflict);
  }

  // Serialize this instance's calls only. This is NOT an interprocess Task lease.
  let tail = Promise.resolve();
  function apply(input) {
    let event;
    try { event = checkEvent(input); } catch (cause) { return Promise.reject(cause); }
    const work = tail.then(() => applyEvent(event));
    tail = work.catch(() => {});
    return work;
  }
  return Object.freeze({ read, apply, inspectEvent, fileId,
    capabilities: Object.freeze({ createsLedger: false, createsTask: false, grantsAuthorization: false,
      nativeVersionSeparate: true, readbackRequired: true, providesExecutionLease: false,
      restoresUnknownAttempts: true, hostMustPersistDispatchIntent: true }) });
}
