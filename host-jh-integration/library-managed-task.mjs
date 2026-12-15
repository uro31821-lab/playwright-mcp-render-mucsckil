/**
 * Read-only managed-task checks backed by the authenticated host's real Tasks
 * reader and a pinned, durable Library GoalRun record. This is a host adapter
 * around the original Tasks APIs, not a replacement task reducer or an SQLite
 * journal shim. A successful comparison does not authorize an external effect.
 */
import { isDeepStrictEqual } from 'node:util';

const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const plain = value => value !== null && typeof value === 'object' &&
  !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const forbidden = new Set(['__proto__', 'prototype', 'constructor']);
const text = (value, maximum = 500) => typeof value === 'string' && value.length > 0 &&
  value.length <= maximum && value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value) &&
  !forbidden.has(value);
const index = value => Number.isSafeInteger(value) && value >= 0;
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const bindingKeys = ['ownerScope', 'threadId', 'taskId', 'startFingerprint',
  'conditionRevision', 'stopEpoch', 'mode'];

function fail(code, cause) {
  const error = Object.assign(new Error(code), { code });
  if (typeof cause?.code === 'string' && /^[A-Z][A-Z0-9_]{2,99}$/.test(cause.code)) {
    error.causeCode = cause.code;
  }
  throw error;
}

function data(value, code) {
  if (!plain(value)) fail(code);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(descriptors).some(key => typeof key !== 'string' || forbidden.has(key) ||
    !descriptors[key].enumerable || !own(descriptors[key], 'value'))) fail(code);
  return Object.fromEntries(Object.entries(descriptors).map(([key, item]) => [key, item.value]));
}

function checkedBinding(value, scope) {
  const binding = data(value, 'MANAGED_TASK_BINDING_INVALID');
  if (Object.keys(binding).length !== bindingKeys.length ||
    !bindingKeys.every(key => own(binding, key)) ||
    !['ownerScope', 'threadId', 'taskId'].every(key => binding[key] === scope[key]) ||
    !hash(binding.startFingerprint) || !index(binding.conditionRevision) ||
    !index(binding.stopEpoch) || !['explain', 'assist', 'execute'].includes(binding.mode)) {
    fail('MANAGED_TASK_BINDING_INVALID');
  }
  return Object.freeze({ ...binding });
}

/**
 * readRunRecord() must read the host's fixed, already allocated Library file and
 * return {fileId, version, state}, as createLibraryRunStore.inspectRecord does.
 * Its real native version and taskBinding must have been saved and read back by
 * that provider. run:null is allowed only for this durably pinned initial record.
 * The callback cannot prove a caller-provided JSON value was actually persisted;
 * authenticating and fixing the reader/file ID remain responsibilities of the host.
 *
 * The returned checker throws on refusal and returns undefined only after all
 * checks, matching the original managed-check callback contract. It writes no
 * state, creates no file/DB/permission, and never refreshes an old worker binding.
 */
export function createLibraryManagedTaskChecker({ taskApi, readTaskStore,
  readRunRecord, runFileId, trustedScope, binding: suppliedBinding } = {}) {
  if (!taskApi || ['validateTaskStore', 'selectedTaskStop']
    .some(key => typeof taskApi[key] !== 'function')) fail('MANAGED_TASK_API_REQUIRED');
  if (typeof readTaskStore !== 'function') fail('MANAGED_TASK_READER_REQUIRED');
  if (typeof readRunRecord !== 'function') fail('MANAGED_TASK_RECORD_READER_REQUIRED');
  if (!text(runFileId)) fail('MANAGED_TASK_RECORD_FILE_REQUIRED');
  const inputScope = data(trustedScope, 'MANAGED_TASK_SCOPE_REQUIRED');
  if (!['ownerScope', 'threadId', 'taskId', 'sourceRef'].every(key => text(inputScope[key])) ||
    own(inputScope, 'goalId') && !text(inputScope.goalId)) fail('MANAGED_TASK_SCOPE_REQUIRED');
  const scope = Object.freeze({ ownerScope: inputScope.ownerScope, threadId: inputScope.threadId,
    taskId: inputScope.taskId, sourceRef: inputScope.sourceRef,
    ...(own(inputScope, 'goalId') ? { goalId: inputScope.goalId } : {}) });
  const binding = checkedBinding(suppliedBinding, scope);

  async function readBinding() {
    let observed;
    try { observed = await readRunRecord(); }
    catch (cause) { fail('MANAGED_TASK_RECORD_UNAVAILABLE', cause); }
    const snapshot = data(observed, 'MANAGED_TASK_RECORD_INVALID');
    // Newly allocated native Library files can start at version 0.
    if (!text(snapshot.fileId) || !index(snapshot.version)) {
      fail('MANAGED_TASK_NATIVE_VERSION_REQUIRED');
    }
    if (snapshot.fileId !== runFileId) fail('MANAGED_TASK_RECORD_FILE_MISMATCH');
    const record = data(snapshot.state, 'MANAGED_TASK_RECORD_INVALID');
    if (record.schema !== 'jh.library-goal-record.v1' || record.ownerScope !== scope.ownerScope ||
      record.threadId !== scope.threadId || !text(record.goalId) ||
      own(scope, 'goalId') && record.goalId !== scope.goalId ||
      !isDeepStrictEqual(checkedBinding(record.taskBinding, scope), binding) || !own(record, 'run')) {
      fail('MANAGED_TASK_RECORD_MISMATCH');
    }
    if (record.run !== null) {
      const run = data(record.run, 'MANAGED_TASK_RECORD_INVALID');
      const goal = data(run.goal, 'MANAGED_TASK_RECORD_INVALID');
      if (run.schema !== 'jh.goal-run.v1' || !index(run.revision) ||
        goal.ownerScope !== scope.ownerScope || goal.threadId !== scope.threadId ||
        goal.goalId !== record.goalId ||
        !isDeepStrictEqual(checkedBinding(run.jhTaskBinding, scope), binding)) {
        fail('MANAGED_TASK_RECORD_MISMATCH');
      }
    }
  }

  return async function checkManagedTask(input) {
    const request = data(input, 'MANAGED_TASK_INPUT_REQUIRED');
    const active = data(request.activeTask, 'MANAGED_TASK_SCOPE_CHANGED');
    if (request.threadId !== scope.threadId || request.sourceRef !== scope.sourceRef ||
      active.id !== scope.taskId) fail('MANAGED_TASK_SCOPE_CHANGED');
    if (active.conditionRevision !== binding.conditionRevision) fail('MANAGED_TASK_CONDITIONS_CHANGED');

    // A freshly read durable record, not a boolean or a new in-memory journal,
    // is the evidence that this exact worker binding was pinned by the host.
    await readBinding();
    let raw, state;
    try { raw = await readTaskStore(); }
    catch (cause) { fail('MANAGED_TASK_STORE_UNAVAILABLE', cause); }
    try { state = await taskApi.validateTaskStore(raw, { ownerScope: scope.ownerScope }); }
    catch (cause) { fail('MANAGED_TASK_STORE_INVALID', cause); }
    if (!plain(state) || !plain(state.tasks) || !plain(state.receipts) || !plain(state.activeByThread)) {
      fail('MANAGED_TASK_STORE_INVALID');
    }
    const task = own(state.tasks, scope.taskId) ? state.tasks[scope.taskId] : null;
    if (!task || task.id !== scope.taskId || task.ownerScope !== scope.ownerScope) fail('MANAGED_TASK_NOT_FOUND');
    const starts = Object.values(state.receipts).filter(row => row?.type === 'START' && row.taskId === task.id);
    if (starts.length !== 1 || !hash(starts[0].fingerprint) ||
      starts[0].threadId !== task.originThreadId || starts[0].at !== task.createdAt) {
      fail('MANAGED_TASK_START_UNVERIFIED');
    }
    let stop;
    try { stop = await taskApi.selectedTaskStop(state, task.id); }
    catch (cause) { fail('MANAGED_TASK_STOP_STATE_INVALID', cause); }
    if (!plain(stop) || !index(stop.epoch) || stop.stopRef !== null && !text(stop.stopRef)) {
      fail('MANAGED_TASK_STOP_STATE_INVALID');
    }
    if (stop.stopRef !== null) fail('SELECTED_TASK_STOPPED');
    if (starts[0].fingerprint !== binding.startFingerprint || stop.epoch !== binding.stopEpoch) {
      fail('STALE_MANAGED_TASK_WINDOW');
    }
    // Preserve bindManagedTask's post-STOP source check: creating a fresh goal
    // cannot turn a pre-STOP message into permission for the resumed task.
    if (stop.epoch && !Object.values(state.receipts).some(row => row?.taskId === task.id &&
      index(row.revision) && row.revision >= stop.epoch && row.sourceRef === scope.sourceRef &&
      row.threadId === scope.threadId)) fail('STALE_MANAGED_TASK_WINDOW');
    if (task.threadId !== scope.threadId || state.activeByThread[scope.threadId] !== task.id ||
      ['paused', 'completed', 'canceled'].includes(task.status)) fail('MANAGED_TASK_INACTIVE');
    if (task.conditionRevision !== binding.conditionRevision) fail('MANAGED_TASK_CONDITIONS_CHANGED');
    if (task.mode !== binding.mode) fail('MANAGED_TASK_MODE_CHANGED');
    // Undefined is the existing successful-check contract, not a granted action.
  };
}
