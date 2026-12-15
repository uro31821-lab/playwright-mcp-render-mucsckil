/**
 * A read-only boundary around the ORIGINAL JH Tasks APIs. The authenticated
 * host supplies the reader, current request scope and managed-task checker.
 * This module creates no task, lease, credential, permission or storage file.
 * An admitted comparison is not authorization to perform an external action;
 * the existing action guard and atomic dispatch boundary remain mandatory.
 */
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const plain = value => value !== null && typeof value === 'object' &&
  !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const forbidden = new Set(['__proto__', 'prototype', 'constructor']);
const operations = new Set(['execute', 'inspect', 'reconcile', 'preserve']);
const modes = new Set(['explain', 'assist', 'execute']);
const text = (value, maximum = 200) => typeof value === 'string' && value.length > 0 &&
  value.length <= maximum && value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value) && !forbidden.has(value);
const actionName = value => text(value, 128) && /^[A-Za-z0-9][A-Za-z0-9._:@/-]*$/.test(value);
const index = value => Number.isSafeInteger(value) && value >= 0;
const codeOf = cause => typeof cause?.code === 'string' && /^[A-Z][A-Z0-9_]{2,99}$/.test(cause.code)
  ? cause.code : null;
const error = code => Object.assign(new Error(code), { code });

// Host inputs are still data: do not invoke an accessor while inspecting them.
function dataRecord(value) {
  if (!plain(value)) throw error('TASK_ADMISSION_INPUT_INVALID');
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(descriptors).some(key => typeof key !== 'string' || forbidden.has(key) ||
    !descriptors[key].enumerable || !own(descriptors[key], 'value'))) {
    throw error('TASK_ADMISSION_INPUT_INVALID');
  }
  return Object.fromEntries(Object.entries(descriptors).map(([key, descriptor]) => [key, descriptor.value]));
}

function scopeOf(input) {
  const scope = dataRecord(input);
  if (!['ownerScope', 'threadId', 'taskId'].every(key => text(scope[key])) || !text(scope.sourceRef, 500)) {
    throw error('TASK_ADMISSION_SCOPE_REQUIRED');
  }
  let allowedActions = null;
  if (own(scope, 'allowedActions')) {
    const entries = Array.isArray(scope.allowedActions) ? Object.getOwnPropertyDescriptors(scope.allowedActions) : null;
    if (!entries || Object.getPrototypeOf(scope.allowedActions) !== Array.prototype || scope.allowedActions.length > 128 ||
      Reflect.ownKeys(entries).length !== scope.allowedActions.length + 1 ||
      Array.from({ length: scope.allowedActions.length }, (_, i) => entries[i])
        .some(item => !item || !own(item, 'value') || !item.enumerable || !actionName(item.value))) {
      throw error('TASK_ADMISSION_ACTION_SCOPE_INVALID');
    }
    allowedActions = Array.from({ length: scope.allowedActions.length }, (_, i) => entries[i].value);
    if (new Set(allowedActions).size !== allowedActions.length) throw error('TASK_ADMISSION_ACTION_SCOPE_INVALID');
    Object.freeze(allowedActions);
  }
  return Object.freeze({ ownerScope: scope.ownerScope, threadId: scope.threadId,
    taskId: scope.taskId, sourceRef: scope.sourceRef, allowedActions });
}

function bound(value, scope) {
  const binding = dataRecord(value);
  const keys = ['ownerScope', 'threadId', 'taskId', 'startFingerprint', 'conditionRevision', 'stopEpoch', 'mode'];
  if (Object.keys(binding).length !== keys.length || !keys.every(key => own(binding, key)) ||
    !['ownerScope', 'threadId', 'taskId'].every(key => binding[key] === scope[key]) ||
    typeof binding.startFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(binding.startFingerprint) ||
    !index(binding.conditionRevision) || !index(binding.stopEpoch) || !modes.has(binding.mode)) {
    throw error('TASK_ADMISSION_BINDING_INVALID');
  }
  return Object.freeze({ ...binding });
}

function result(ok, operation, reason, extra = {}) {
  return Object.freeze({ ok, status: ok ? 'admitted' : 'blocked', operation, reason,
    readOnly: true, writesState: false, dispatchesTools: false, authorizesExecution: false, ...extra });
}

function requestOf(value) {
  const request = dataRecord(value);
  if (!operations.has(request.operation) || Object.keys(request).some(key =>
    !['operation', 'action', 'effect', 'effectId'].includes(key)) ||
    own(request, 'effect') && !['none', 'protected'].includes(request.effect) ||
    own(request, 'action') && !actionName(request.action) ||
    own(request, 'effectId') && !text(request.effectId)) {
    throw error('TASK_ADMISSION_REQUEST_INVALID');
  }
  return { ...request, effect: request.effect ?? 'none' };
}

/**
 * readTaskStore() returns the original raw Tasks state, read by the host.
 * taskApi contains the installed validateTaskStore and selectedTaskStop exports.
 * checkManagedTask(input) is the existing host callback: throw to refuse, return
 * undefined (the original contract) or true after checking the current task.
 *
 * A new goal can omit binding and capture it once. A resumed goal MUST receive
 * its original returned binding; silently repinning a stopped worker is unsafe.
 * The caller owns durable storage of that binding in its existing run store.
 */
export async function createTaskAdmission({ taskApi, readTaskStore, checkManagedTask,
  trustedScope, binding: suppliedBinding } = {}) {
  let scope, binding, unavailable = null;
  async function snapshot() {
    let raw;
    try { raw = await readTaskStore(); }
    catch (cause) {
      throw Object.assign(error('TASK_ADMISSION_STORE_UNAVAILABLE'), { causeCode: codeOf(cause) });
    }
    let state;
    try { state = await taskApi.validateTaskStore(raw, { ownerScope: scope.ownerScope }); }
    catch (cause) {
      throw Object.assign(error('TASK_ADMISSION_STORE_INVALID'), { causeCode: codeOf(cause) });
    }
    const task = state?.tasks?.[scope.taskId];
    if (!task || task.ownerScope !== scope.ownerScope) throw error('TASK_ADMISSION_TASK_NOT_FOUND');
    const starts = Object.values(state.receipts).filter(row => row.type === 'START' && row.taskId === task.id);
    if (starts.length !== 1 || !/^[a-f0-9]{64}$/.test(starts[0].fingerprint) ||
      starts[0].threadId !== task.originThreadId || starts[0].at !== task.createdAt) {
      throw error('TASK_ADMISSION_START_UNVERIFIED');
    }
    const knownThread = task.threadId === scope.threadId || task.originThreadId === scope.threadId ||
      Object.values(state.receipts).some(row => row.taskId === task.id && row.threadId === scope.threadId);
    if (!knownThread) throw error('TASK_ADMISSION_THREAD_MISMATCH');
    const stop = await taskApi.selectedTaskStop(state, task.id);
    if (!stop || !index(stop.epoch) || stop.stopRef !== null && !text(stop.stopRef, 500)) {
      throw error('TASK_ADMISSION_STOP_STATE_INVALID');
    }
    return { state, task, startFingerprint: starts[0].fingerprint, stop };
  }

  try {
    scope = scopeOf(trustedScope);
    if (!taskApi || ['validateTaskStore', 'selectedTaskStop'].some(key => typeof taskApi[key] !== 'function')) {
      throw error('TASK_ADMISSION_TASK_API_REQUIRED');
    }
    if (typeof readTaskStore !== 'function') throw error('TASK_ADMISSION_READER_REQUIRED');
    const initial = await snapshot();
    binding = suppliedBinding === undefined ? bound({ ownerScope: scope.ownerScope,
      threadId: scope.threadId, taskId: scope.taskId, startFingerprint: initial.startFingerprint,
      conditionRevision: initial.task.conditionRevision, stopEpoch: initial.stop.epoch,
      mode: initial.task.mode }, scope) : bound(suppliedBinding, scope);
    if (binding.startFingerprint !== initial.startFingerprint) throw error('TASK_ADMISSION_START_CHANGED');
  } catch (cause) {
    unavailable = { reason: codeOf(cause) ?? 'TASK_ADMISSION_INITIALIZATION_FAILED',
      ...(cause?.causeCode ? { causeCode: cause.causeCode } : {}) };
  }

  async function check(input) {
    let request;
    try { request = requestOf(input); }
    catch (cause) { return result(false, null, codeOf(cause) ?? 'TASK_ADMISSION_REQUEST_INVALID'); }
    const { operation } = request;
    if (unavailable) return result(false, operation, unavailable.reason,
      unavailable.causeCode ? { causeCode: unavailable.causeCode } : {});
    if (operation === 'execute') {
      if (typeof checkManagedTask !== 'function') return result(false, operation, 'TASK_ADMISSION_MANAGED_CHECK_REQUIRED');
      if (!scope.allowedActions) return result(false, operation, 'TASK_ADMISSION_ACTION_SCOPE_REQUIRED');
      if (!request.action || !scope.allowedActions.includes(request.action)) {
        return result(false, operation, 'TASK_ADMISSION_ACTION_OUTSIDE_SCOPE');
      }
      try {
        const checked = await checkManagedTask({ threadId: scope.threadId, sourceRef: scope.sourceRef,
          activeTask: { id: scope.taskId, conditionRevision: binding.conditionRevision } });
        if (checked !== undefined && checked !== true) throw error('MANAGED_TASK_CHECK_UNCONFIRMED');
      } catch (cause) {
        return result(false, operation, 'TASK_ADMISSION_MANAGED_CHECK_BLOCKED',
          codeOf(cause) ? { causeCode: codeOf(cause) } : {});
      }
    }

    let current;
    try { current = await snapshot(); }
    catch (cause) { return result(false, operation, codeOf(cause) ?? 'TASK_ADMISSION_STORE_UNAVAILABLE',
      cause?.causeCode ? { causeCode: cause.causeCode } : {}); }
    const { state, task, stop, startFingerprint } = current;
    if (startFingerprint !== binding.startFingerprint) return result(false, operation, 'TASK_ADMISSION_START_CHANGED');
    const unresolvedEffectIds = Object.values(task.effects)
      .filter(effect => ['pending', 'unknown'].includes(effect.status)).map(effect => effect.id);
    const view = Object.freeze({ taskId: task.id, threadId: task.threadId, status: task.status, mode: task.mode,
      conditionRevision: task.conditionRevision, stopEpoch: stop.epoch, storeRevision: state.revision,
      menuPending: task.menu !== null, unresolvedEffectIds: Object.freeze(unresolvedEffectIds) });
    const finish = (ok, reason) => result(ok, operation, reason, { current: view });

    if (operation !== 'execute') {
      // Settlement/inspection is allowed after stop, completion, a handoff or
      // changed conditions. It cannot send the original action again.
      if (request.effectId !== undefined) {
        const effect = task.effects[request.effectId];
        if (!effect) return finish(false, 'TASK_ADMISSION_EFFECT_NOT_FOUND');
        if (effect.threadId !== binding.threadId) return finish(false, 'TASK_ADMISSION_EFFECT_SCOPE_MISMATCH');
        if (operation !== 'inspect' && (effect.conditionRevision !== binding.conditionRevision || effect.mode !== binding.mode)) {
          return finish(false, 'TASK_ADMISSION_EFFECT_SCOPE_MISMATCH');
        }
      } else if (request.effect === 'protected' && operation !== 'inspect') {
        return finish(false, 'TASK_ADMISSION_ORIGINAL_EFFECT_REQUIRED');
      }
      return finish(true, 'TASK_ADMISSION_ORIGINAL_RESULT_ACCESS');
    }

    if (task.threadId !== binding.threadId || state.activeByThread[binding.threadId] !== task.id) {
      return finish(false, 'TASK_ADMISSION_NOT_CURRENT_TASK');
    }
    if (stop.stopRef !== null) return finish(false, 'TASK_ADMISSION_TASK_STOPPED');
    if (stop.epoch !== binding.stopEpoch) return finish(false, 'TASK_ADMISSION_STOP_EPOCH_CHANGED');
    if (['paused', 'canceled', 'completed'].includes(task.status)) return finish(false, 'TASK_ADMISSION_TASK_INACTIVE');
    if (task.conditionRevision !== binding.conditionRevision) return finish(false, 'TASK_ADMISSION_CONDITIONS_CHANGED');
    if (task.mode !== binding.mode) return finish(false, 'TASK_ADMISSION_MODE_CHANGED');
    if (task.menu !== null || task.status === 'awaiting_user') return finish(false, 'TASK_ADMISSION_SELECTION_REQUIRED');
    if (unresolvedEffectIds.length) return finish(false, 'TASK_ADMISSION_RESULT_INSPECTION_REQUIRED');
    if (request.effect === 'protected' && (task.mode !== 'execute' || task.reviewStepIds.length > 0)) {
      return finish(false, task.mode !== 'execute' ? 'TASK_ADMISSION_EXECUTE_MODE_REQUIRED' : 'TASK_ADMISSION_STEP_REVIEW_REQUIRED');
    }
    if (request.effectId !== undefined && own(task.effects, request.effectId)) {
      return finish(false, 'TASK_ADMISSION_EXISTING_EFFECT_NO_REPLAY');
    }
    return finish(true, 'TASK_ADMISSION_CURRENT_TASK_CHECKED');
  }

  return Object.freeze({ ready: unavailable === null, binding: binding ?? null,
    ...(unavailable ? { status: 'blocked', ...unavailable } : { status: 'bound' }), check });
}
