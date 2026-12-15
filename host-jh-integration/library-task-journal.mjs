/** Persist Tasks write intent in the explicitly bound work record BEFORE the
 * authenticated host replaces the original Tasks file. No new file is created.
 * Restored attempts are inspected by the original Tasks provider, never replayed.
 */
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { fingerprint } from '../host-goal-execution/model.mjs';

const fail = code => { throw Object.assign(new Error(code), { code }); };
const clone = value => { fingerprint(value); return structuredClone(value); };
const text = value => typeof value === 'string' && value.length > 0 && value.length <= 500;
const digest = event => { const { expectedRevision, ...identity } = event; return fingerprint(identity); };
const scopeKeys = ['ownerScope', 'threadId', 'taskId', 'sourceRef'];

export async function createJournaledTaskLibrary({ library, taskFileId, recordFileId, trustedScope,
  clock = () => new Date().toISOString(), makeToken = randomUUID } = {}) {
  if (!library || ['read', 'replace'].some(key => typeof library[key] !== 'function') ||
      !text(taskFileId) || !text(recordFileId) || taskFileId === recordFileId ||
      !scopeKeys.every(key => text(trustedScope?.[key]))) fail('TASK_JOURNAL_CONFIG_REQUIRED');
  const scope = clone(trustedScope);
  let prepared = null, uncertain = false;
  async function readRecord() {
    const snapshot = await library.read({ fileId: recordFileId });
    const state = snapshot?.state;
    if (snapshot?.fileId !== recordFileId || !Number.isSafeInteger(snapshot.version) || snapshot.version < 0 ||
        state?.schema !== 'jh.library-goal-record.v1' || state.ownerScope !== scope.ownerScope ||
        state.threadId !== scope.threadId || state.taskBinding?.ownerScope !== scope.ownerScope ||
        state.taskBinding?.threadId !== scope.threadId || state.taskBinding?.taskId !== scope.taskId ||
        !Array.isArray(state.taskWriteAttempts ?? [])) fail('TASK_JOURNAL_BINDING_INVALID');
    for (const row of state.taskWriteAttempts ?? []) {
      if (!row || row.fileId !== taskFileId || !text(row.event?.eventId) ||
          row.event.ownerScope !== scope.ownerScope || row.event.taskId !== scope.taskId ||
          row.event.threadId !== scope.threadId || row.eventFingerprint !== digest(row.event) ||
          !text(row.dispatchToken) || row.status !== 'unknown') fail('TASK_JOURNAL_RECORD_INVALID');
    }
    return clone(snapshot);
  }
  const initial = await readRecord();
  const priorAttempts = (initial.state.taskWriteAttempts ?? [])
    .filter(row => row.event.sourceRef === scope.sourceRef)
    .map(row => ({ eventId: row.event.eventId, eventFingerprint: row.eventFingerprint, status: 'unknown' }));

  return Object.freeze({
    priorAttempts: Object.freeze(priorAttempts),
    taskBinding: Object.freeze(clone(initial.state.taskBinding)),
    prepare(value) {
      const item = clone(value), event = item.event;
      if (!event || !scopeKeys.every(key => event[key] === scope[key]) || !text(event.eventId) ||
          item.base?.fileId !== taskFileId || item.base.revision !== event.expectedRevision)
        fail('TASK_JOURNAL_EVENT_MISMATCH');
      prepared = item;
    },
    library: Object.freeze({
      read(args) {
        if (args?.fileId !== taskFileId) fail('TASK_JOURNAL_FILE_OUTSIDE_SCOPE');
        return library.read(args);
      },
      async replace(args) {
        if (uncertain) fail('TASK_JOURNAL_OUTCOME_INSPECTION_REQUIRED');
        if (args?.fileId !== taskFileId || !prepared || prepared.base.version !== args.expectedVersion)
          fail('TASK_JOURNAL_PREPARED_EVENT_REQUIRED');
        const event = clone(prepared.event), eventFingerprint = digest(event);
        const receipt = args.state?.receipts?.[event.eventId];
        if (receipt?.fingerprint !== eventFingerprint || receipt.taskId !== scope.taskId ||
            receipt.threadId !== scope.threadId || receipt.sourceRef !== scope.sourceRef ||
            args.state.ownerScope !== scope.ownerScope || args.state.revision !== event.expectedRevision + 1)
          fail('TASK_JOURNAL_CANDIDATE_MISMATCH');
        const original = await readRecord(), previous = original.state.taskWriteAttempts ?? [];
        if (original.state.lease !== null) fail('TASK_JOURNAL_GOAL_BUSY');
        if (previous.some(row => row.event.eventId === event.eventId))
          fail('LIBRARY_TASK_PRIOR_OUTCOME_UNKNOWN');
        if (previous.length >= 200) fail('TASK_JOURNAL_CAPACITY_REACHED');
        const row = { fileId: taskFileId, expectedVersion: args.expectedVersion,
          event, eventFingerprint, status: 'unknown', dispatchToken: makeToken(), at: clock() };
        const next = { ...original.state, taskWriteAttempts: [...previous, row] };
        let writeError;
        try { await library.replace({ fileId: recordFileId, expectedVersion: original.version,
          state: next, reason: 'Preserve the original Tasks write intent before dispatch' }); }
        catch (error) { writeError = error; }
        let checked;
        try { checked = await readRecord(); }
        catch { uncertain = true; fail('TASK_JOURNAL_WRITE_OUTCOME_UNKNOWN'); }
        const observed = checked.state.taskWriteAttempts?.find(item => item.dispatchToken === row.dispatchToken);
        if (checked.version <= original.version || checked.state.lease !== null || !isDeepStrictEqual(observed, row)) {
          uncertain = true;
          fail(writeError ? 'TASK_JOURNAL_WRITE_OUTCOME_UNKNOWN' : 'TASK_JOURNAL_READBACK_MISMATCH');
        }
        // Mark uncertain before dispatch. A connector failure must not reopen it.
        uncertain = true;
        return library.replace(args);
      }
    })
  });
}
