/** Durable GoalRun binding in an explicitly allocated Library work record.
 * The authenticated host supplies the real file ID and native CAS callbacks.
 * This module never allocates a file, falls back to disk, or invents a lease.
 */
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { fingerprint, normalizeGoal, summarizeRun } from '../host-goal-execution/model.mjs';

const SCHEMA = 'jh.library-goal-record.v1';
const fail = code => { throw Object.assign(new Error(code), { code }); };
const clone = value => { fingerprint(value); return structuredClone(value); };
const text = value => typeof value === 'string' && value.length > 0 && value.length <= 500 &&
  value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
const index = value => Number.isSafeInteger(value) && value >= 0;

/** Produces only the initial document body; the host must actually save it and
 * bind the returned persistent file ID before constructing the run store. */
export function createLibraryGoalRecord({ ownerScope, threadId, goalId, taskBinding, at } = {}) {
  if (![ownerScope, threadId, goalId, at].every(text) || !Number.isFinite(Date.parse(at)) ||
      taskBinding?.ownerScope !== ownerScope || taskBinding?.threadId !== threadId)
    fail('LIBRARY_GOAL_SCOPE_REQUIRED');
  const record = { schema: SCHEMA, ownerScope, threadId, goalId,
    taskBinding: clone(taskBinding), createdAt: at, run: null, lease: null, fence: 0 };
  return clone(record);
}

export function createLibraryRunStore({ library, fileId, trustedScope, taskBinding,
  clock = () => new Date().toISOString(), makeToken = randomUUID } = {}) {
  if (!library || ['read', 'replace'].some(name => typeof library[name] !== 'function'))
    fail('LIBRARY_GOAL_PROVIDER_REQUIRED');
  if (!text(fileId) || !trustedScope ||
      !['ownerScope', 'threadId', 'goalId'].every(key => text(trustedScope[key])) ||
      taskBinding?.ownerScope !== trustedScope.ownerScope || taskBinding?.threadId !== trustedScope.threadId)
    fail('LIBRARY_GOAL_SCOPE_REQUIRED');
  const scope = clone(trustedScope), binding = clone(taskBinding);
  let held = null, acquiring = false, uncertain = false;
  const identity = (ownerScope, goalId) => {
    if (ownerScope !== scope.ownerScope || goalId !== scope.goalId) fail('LIBRARY_GOAL_SCOPE_MISMATCH');
  };
  function validateRun(run) {
    if (!run || run.schema !== 'jh.goal-run.v1' || !index(run.revision)) fail('LIBRARY_GOAL_RUN_INVALID');
    normalizeGoal(run.goal); summarizeRun(run);
    identity(run.goal.ownerScope, run.goal.goalId);
    if (run.goal.threadId !== scope.threadId || !isDeepStrictEqual(run.jhTaskBinding, binding))
      fail('LIBRARY_GOAL_BINDING_MISMATCH');
    return run;
  }
  function validateRecord(record) {
    if (!record || record.schema !== SCHEMA || !index(record.fence) ||
        record.ownerScope !== scope.ownerScope || record.threadId !== scope.threadId ||
        record.goalId !== scope.goalId || !isDeepStrictEqual(record.taskBinding, binding))
      fail('LIBRARY_GOAL_RECORD_MISMATCH');
    if (record.run !== null) validateRun(record.run);
    if (record.lease !== null && (!text(record.lease.token) || record.lease.fence !== record.fence ||
        !text(record.lease.acquiredAt) || !Number.isFinite(Date.parse(record.lease.acquiredAt))))
      fail('LIBRARY_GOAL_LEASE_INVALID');
    return record;
  }
  async function read() {
    const snapshot = await library.read({ fileId });
    if (snapshot?.fileId !== fileId || !index(snapshot.version))
      fail('LIBRARY_GOAL_NATIVE_VERSION_REQUIRED');
    validateRecord(snapshot.state);
    return clone(snapshot);
  }
  async function write(snapshot, state, reason) {
    if (uncertain) fail('LIBRARY_GOAL_OUTCOME_INSPECTION_REQUIRED');
    validateRecord(state);
    const expected = clone(state);
    let replaceError;
    try { await library.replace({ fileId, expectedVersion: snapshot.version, state: expected, reason }); }
    catch (error) { replaceError = error; }
    let observed;
    try { observed = await read(); }
    catch { uncertain = true; fail('LIBRARY_GOAL_WRITE_OUTCOME_UNKNOWN'); }
    if (observed.version > snapshot.version && isDeepStrictEqual(observed.state, expected)) return observed;
    // Never retry this mutation, including a lost response or a version conflict.
    if (replaceError && !['VERSION_CONFLICT', 'LIBRARY_VERSION_CONFLICT'].includes(replaceError.code)) {
      uncertain = true;
      fail('LIBRARY_GOAL_WRITE_OUTCOME_UNKNOWN');
    }
    fail('LIBRARY_GOAL_CAS_CONFLICT');
  }
  const matchesLease = record => held !== null && record.lease !== null &&
    record.lease.token === held.token && record.lease.fence === held.fence;

  return Object.freeze({
    fileId,
    async inspectRecord() { return read(); },
    async load(ownerScope, goalId) {
      identity(ownerScope, goalId);
      const snapshot = await read();
      if (snapshot.state.run === null) fail('GOAL_NOT_FOUND');
      return clone(snapshot.state.run);
    },
    async create(run) {
      validateRun(run);
      if (run.revision !== 0) fail('LIBRARY_GOAL_INITIAL_REVISION_INVALID');
      const snapshot = await read();
      if (snapshot.state.run !== null) fail('GOAL_ALREADY_EXISTS');
      if (snapshot.state.lease !== null) fail('GOAL_BUSY');
      const next = { ...snapshot.state, run: clone(run) };
      return clone((await write(snapshot, next, 'Create the bound goal run')).state.run);
    },
    async save(run, expectedRevision) {
      validateRun(run);
      if (!index(expectedRevision) || run.revision !== expectedRevision + 1) fail('REVISION_CONFLICT');
      if (held === null) fail('LIBRARY_GOAL_LEASE_REQUIRED');
      const snapshot = await read();
      if (!matchesLease(snapshot.state)) fail('LIBRARY_GOAL_LEASE_LOST');
      if (snapshot.state.run?.revision !== expectedRevision) fail('REVISION_CONFLICT');
      return clone((await write(snapshot, { ...snapshot.state, run: clone(run) },
        'Save the leased goal run')).state.run);
    },
    async withLease(ownerScope, goalId, work) {
      identity(ownerScope, goalId);
      if (typeof work !== 'function') fail('LIBRARY_GOAL_WORK_REQUIRED');
      if (acquiring || held !== null) fail('GOAL_BUSY');
      if (uncertain) fail('LIBRARY_GOAL_OUTCOME_INSPECTION_REQUIRED');
      acquiring = true;
      try {
        const snapshot = await read();
        // No TTL takeover: a disconnected worker is never presumed stopped.
        if (snapshot.state.lease !== null) fail('GOAL_BUSY');
        const token = makeToken(), acquiredAt = clock();
        if (!text(token) || !text(acquiredAt) || !Number.isFinite(Date.parse(acquiredAt)))
          fail('LIBRARY_GOAL_LEASE_INVALID');
        const lease = { token, fence: snapshot.state.fence + 1, acquiredAt };
        const saved = await write(snapshot, { ...snapshot.state, lease, fence: lease.fence },
          'Acquire the bound goal run lease');
        held = clone(saved.state.lease);
      } finally { acquiring = false; }
      let value, error;
      try { value = await work(); } catch (cause) { error = cause; }
      try {
        // Unknown writes retain the durable reservation for explicit inspection.
        if (!uncertain) {
          const snapshot = await read();
          if (!matchesLease(snapshot.state)) fail('LIBRARY_GOAL_LEASE_LOST');
          await write(snapshot, { ...snapshot.state, lease: null }, 'Release the bound goal run lease');
        }
      } catch (cause) { error ??= cause; }
      finally { held = null; }
      if (error) throw error;
      return value;
    }
  });
}
