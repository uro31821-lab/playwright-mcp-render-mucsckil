import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createTaskAdmission } from './task-admission.mjs';

// Explicit local integration verification, excluded from portable *.test.mjs CI.
// Use the original installed Tasks implementation, never a look-alike reducer.
// Only synthetic state and an in-memory test journal are created by this file.
const skills = process.env.JH_BASE_SKILLS;
if (!skills || !isAbsolute(skills)) throw new Error('JH_BASE_SKILLS must identify the verified existing skills directory');
const scripts = join(skills, 'jh-assistant-hub', 'scripts');
const taskApi = await import(pathToFileURL(join(scripts, 'tasks.mjs')).href);
const { bindManagedTask } = await import(pathToFileURL(join(scripts, 'managed-task-stop.mjs')).href);

function fixture(t, mode = 'execute') {
  const scope = { ownerScope: 'synthetic-owner', threadId: 'synthetic-thread', taskId: 'synthetic-task',
    sourceRef: 'fixture:current-request', allowedActions: ['prepare', 'read', 'save'] };
  let state = taskApi.createTaskStore({ ownerScope: scope.ownerScope, at: '2030-05-08T00:00:00.000Z' });
  let sequence = 0, managedCalls = 0;
  const databases = [];
  function apply(type, payload, overrides = {}) {
    const event = { eventId: `fixture-event-${++sequence}`, expectedRevision: state.revision,
      ownerScope: scope.ownerScope, threadId: scope.threadId, taskId: scope.taskId,
      at: new Date(Date.parse('2030-05-08T00:00:00.000Z') + sequence * 1000).toISOString(),
      sourceRef: scope.sourceRef, type, payload, ...overrides };
    state = taskApi.applyTaskEvent(state, event).state;
    return event;
  }
  apply('START', { goal: 'Synthetic goal', label: 'Synthetic task', lead: 'development', mode,
    scope: { topic: 'development', project: 'synthetic-project' } });
  function originalCheck(requestScope = scope) {
    const db = new DatabaseSync(':memory:');
    databases.push(db);
    const check = bindManagedTask(db, requestScope, () => state);
    return input => { managedCalls++; return check(input); };
  }
  const checkManagedTask = originalCheck();
  t.after(() => databases.forEach(db => db.close()));
  return { scope, apply, originalCheck, checkManagedTask,
    readTaskStore: async () => state, state: () => state,
    replaceState: value => { state = value; }, calls: () => managedCalls,
    make: extra => createTaskAdmission({ taskApi, readTaskStore: async () => state,
      checkManagedTask, trustedScope: scope, ...extra }) };
}

test('original Tasks and managed checker admit current work without changing any state', async t => {
  const f = fixture(t), before = JSON.stringify(f.state());
  const admission = await f.make();
  const result = await admission.check({ operation: 'execute', action: 'prepare', effect: 'none' });
  assert.equal(admission.ready, true);
  assert.equal(result.ok, true);
  assert.equal(result.reason, 'TASK_ADMISSION_CURRENT_TASK_CHECKED');
  assert.equal(f.calls(), 1);
  assert.equal(result.authorizesExecution, false);
  assert.equal(result.writesState, false);
  assert.equal(result.dispatchesTools, false);
  assert.equal(JSON.stringify(f.state()), before);
});

test('missing real dependencies produce blocked states, never an empty replacement ledger', async t => {
  const f = fixture(t);
  for (const [extra, reason] of [
    [{ taskApi: {} }, 'TASK_ADMISSION_TASK_API_REQUIRED'],
    [{ readTaskStore: null }, 'TASK_ADMISSION_READER_REQUIRED'],
    [{ trustedScope: { ...f.scope, taskId: 'absent-task' } }, 'TASK_ADMISSION_TASK_NOT_FOUND'],
  ]) {
    const admission = await f.make(extra);
    assert.equal(admission.ready, false);
    assert.equal((await admission.check({ operation: 'inspect' })).reason, reason);
  }
  const withoutManaged = await f.make({ checkManagedTask: undefined });
  assert.equal((await withoutManaged.check({ operation: 'execute', action: 'prepare' })).reason,
    'TASK_ADMISSION_MANAGED_CHECK_REQUIRED');
  assert.equal((await withoutManaged.check({ operation: 'inspect' })).ok, true);
  assert.equal(Object.keys(f.state().tasks).length, 1);
});

test('original validator enforces owner and known-thread scope', async t => {
  const f = fixture(t);
  const foreignOwner = await f.make({ trustedScope: { ...f.scope, ownerScope: 'foreign-owner' } });
  assert.equal(foreignOwner.ready, false);
  assert.equal(foreignOwner.reason, 'TASK_ADMISSION_STORE_INVALID');
  assert.equal(foreignOwner.causeCode, 'OWNER_MISMATCH');
  const foreignThread = await f.make({ trustedScope: { ...f.scope, threadId: 'foreign-thread' } });
  assert.equal(foreignThread.reason, 'TASK_ADMISSION_THREAD_MISMATCH');
});

test('action scope is host supplied and absence does not grant an action', async t => {
  const f = fixture(t), admission = await f.make();
  assert.equal((await admission.check({ operation: 'execute', action: 'outside' })).reason,
    'TASK_ADMISSION_ACTION_OUTSIDE_SCOPE');
  assert.equal(f.calls(), 0);
  const { allowedActions, ...scope } = f.scope;
  const missing = await f.make({ trustedScope: scope });
  assert.equal((await missing.check({ operation: 'execute', action: 'prepare' })).reason,
    'TASK_ADMISSION_ACTION_SCOPE_REQUIRED');
  assert.equal((await missing.check({ operation: 'inspect' })).ok, true);
});

test('protected actions require execute mode while a permitted local calculation stays available', async t => {
  const f = fixture(t, 'assist'), admission = await f.make();
  assert.equal((await admission.check({ operation: 'execute', action: 'prepare' })).ok, true);
  assert.equal((await admission.check({ operation: 'execute', action: 'save', effect: 'protected' })).reason,
    'TASK_ADMISSION_EXECUTE_MODE_REQUIRED');
  f.apply('SET_MODE', { mode: 'execute', explicit: true });
  assert.equal((await admission.check({ operation: 'execute', action: 'prepare' })).reason,
    'TASK_ADMISSION_MODE_CHANGED');
});

test('current condition revision is re-read before dispatch, but old results remain inspectable', async t => {
  const f = fixture(t), admission = await f.make();
  f.apply('CHANGE_CONDITIONS', { changes: { requestedOutput: 'changed' }, affectedStepIds: [] });
  assert.equal((await admission.check({ operation: 'execute', action: 'prepare' })).reason,
    'TASK_ADMISSION_CONDITIONS_CHANGED');
  for (const operation of ['inspect', 'reconcile', 'preserve']) {
    assert.equal((await admission.check({ operation })).ok, true);
  }
});

test('unanswered original MENU blocks new work and remains byte-for-byte unchanged', async t => {
  const f = fixture(t), admission = await f.make();
  f.apply('MENU', { menuId: 'synthetic-menu', choices: [{ id: 'one', label: 'One', value: 'one' }] });
  const before = JSON.stringify(f.state());
  assert.equal((await admission.check({ operation: 'execute', action: 'prepare' })).reason,
    'TASK_ADMISSION_SELECTION_REQUIRED');
  assert.equal((await admission.check({ operation: 'inspect' })).ok, true);
  assert.equal(JSON.stringify(f.state()), before);
});

test('pending and unknown effects demand original result inspection and cannot be replayed', async t => {
  const f = fixture(t), admission = await f.make();
  f.apply('EFFECT_PENDING', { effectId: 'original-effect', description: 'Synthetic original effect' });
  for (const status of ['pending', 'unknown']) {
    if (status === 'unknown') f.apply('EFFECT_RESULT', { effectId: 'original-effect', status });
    assert.equal((await admission.check({ operation: 'execute', action: 'save', effect: 'protected' })).reason,
      'TASK_ADMISSION_RESULT_INSPECTION_REQUIRED');
    assert.equal((await admission.check({ operation: 'reconcile', effect: 'protected', effectId: 'original-effect' })).ok, true);
  }
  assert.equal((await admission.check({ operation: 'reconcile', effect: 'protected' })).reason,
    'TASK_ADMISSION_ORIGINAL_EFFECT_REQUIRED');
  assert.equal((await admission.check({ operation: 'preserve', effectId: 'absent-effect' })).reason,
    'TASK_ADMISSION_EFFECT_NOT_FOUND');
  f.apply('EFFECT_RESULT', { effectId: 'original-effect', status: 'success', evidenceRefs: ['fixture:independent-readback'] });
  assert.equal((await admission.check({ operation: 'execute', action: 'save', effect: 'protected', effectId: 'original-effect' })).reason,
    'TASK_ADMISSION_EXISTING_EFFECT_NO_REPLAY');
});

test('pause, cancel and complete block dispatch without blocking inspection or preservation', async t => {
  for (const [type, payload] of [
    ['PAUSE', { reason: 'Synthetic pause' }],
    ['CANCEL', { reason: 'Synthetic cancellation' }],
    ['COMPLETE', { evidenceRefs: ['fixture:verified-completion'] }],
  ]) {
    const f = fixture(t), admission = await f.make();
    f.apply(type, payload);
    const refused = await admission.check({ operation: 'execute', action: 'prepare' });
    assert.equal(refused.ok, false);
    assert.equal(refused.causeCode, 'MANAGED_TASK_INACTIVE');
    const previousCalls = f.calls();
    for (const operation of ['inspect', 'reconcile', 'preserve']) {
      assert.equal((await admission.check({ operation })).ok, true);
    }
    assert.equal(f.calls(), previousCalls);
  }
});

test('settlement retains an old effect after conditions change but cannot claim a newer effect', async t => {
  const f = fixture(t), admission = await f.make();
  f.apply('EFFECT_PENDING', { effectId: 'old-condition-effect', description: 'Original synthetic effect' });
  f.apply('CHANGE_CONDITIONS', { changes: { requestedOutput: 'changed' }, affectedStepIds: [] });
  assert.equal((await admission.check({ operation: 'preserve', effect: 'protected', effectId: 'old-condition-effect' })).ok, true);
  f.apply('EFFECT_RESULT', { effectId: 'old-condition-effect', status: 'success', evidenceRefs: ['fixture:old-readback'] });
  f.apply('EFFECT_PENDING', { effectId: 'new-condition-effect', description: 'New synthetic effect' });
  assert.equal((await admission.check({ operation: 'reconcile', effect: 'protected', effectId: 'new-condition-effect' })).reason,
    'TASK_ADMISSION_EFFECT_SCOPE_MISMATCH');
  assert.equal((await admission.check({ operation: 'inspect', effectId: 'new-condition-effect' })).ok, true);
});

test('STOP and later RESUME cannot repin an old goal window or erase its original binding', async t => {
  const f = fixture(t), admission = await f.make();
  f.apply('STOP_SELECTED', { explicit: true, project: 'synthetic-project', reason: 'Synthetic selected stop' },
    { sourceRef: 'fixture:stop-request' });
  assert.equal((await admission.check({ operation: 'execute', action: 'prepare' })).causeCode, 'SELECTED_TASK_STOPPED');
  assert.equal((await admission.check({ operation: 'preserve' })).ok, true);
  f.apply('RESUME', { explicit: true, stopRef: 'fixture:stop-request' }, { sourceRef: 'fixture:resume-request' });
  const resumedScope = { ...f.scope, sourceRef: 'fixture:resume-request' };
  const oldGoal = await f.make({ binding: admission.binding, trustedScope: resumedScope,
    checkManagedTask: f.originalCheck(resumedScope) });
  assert.equal((await oldGoal.check({ operation: 'execute', action: 'prepare' })).reason,
    'TASK_ADMISSION_STOP_EPOCH_CHANGED');
  assert.deepEqual(oldGoal.binding, admission.binding);
  assert.equal((await oldGoal.check({ operation: 'reconcile' })).ok, true);
});

test('a task handoff prevents a stale worker dispatch while preserving its original effect result', async t => {
  const f = fixture(t), admission = await f.make();
  f.apply('EFFECT_PENDING', { effectId: 'original-effect', description: 'Synthetic effect' });
  f.apply('ACTIVATE', { explicit: true }, { threadId: 'synthetic-new-thread', sourceRef: 'fixture:handoff' });
  assert.equal((await admission.check({ operation: 'execute', action: 'prepare' })).ok, false);
  assert.equal((await admission.check({ operation: 'reconcile', effect: 'protected', effectId: 'original-effect' })).ok, true);
  f.apply('EFFECT_RESULT', { effectId: 'original-effect', status: 'success', evidenceRefs: ['fixture:readback'] });
  f.apply('EFFECT_PENDING', { effectId: 'new-thread-effect', description: 'Another synthetic effect' },
    { threadId: 'synthetic-new-thread', sourceRef: 'fixture:new-thread' });
  assert.equal((await admission.check({ operation: 'reconcile', effectId: 'new-thread-effect' })).reason,
    'TASK_ADMISSION_EFFECT_SCOPE_MISMATCH');
});

test('an explicit refusal or unconfirmed managed-check result stays blocked', async t => {
  const f = fixture(t);
  const denied = await f.make({ checkManagedTask: () => { throw Object.assign(new Error('private detail'), { code: 'ORIGINAL_HOST_REFUSED' }); } });
  const response = await denied.check({ operation: 'execute', action: 'prepare' });
  assert.equal(response.ok, false);
  assert.equal(response.causeCode, 'ORIGINAL_HOST_REFUSED');
  assert.equal(JSON.stringify(response).includes('private detail'), false);
  const unconfirmed = await f.make({ checkManagedTask: () => ({ status: 'pending' }) });
  assert.equal((await unconfirmed.check({ operation: 'execute', action: 'prepare' })).causeCode,
    'MANAGED_TASK_CHECK_UNCONFIRMED');
});

test('reader errors, malformed original state and changed START identities never pass as empty state', async t => {
  const f = fixture(t);
  let unavailable = false;
  const admission = await f.make({ readTaskStore: async () => {
    if (unavailable) throw new Error('private source contents');
    return f.state();
  } });
  unavailable = true;
  const failed = await admission.check({ operation: 'inspect' });
  assert.equal(failed.reason, 'TASK_ADMISSION_STORE_UNAVAILABLE');
  assert.equal(JSON.stringify(failed).includes('private source contents'), false);
  unavailable = false;
  const original = structuredClone(f.state());
  f.replaceState({ ...original, inventedStoreField: {} });
  assert.equal((await admission.check({ operation: 'inspect' })).reason, 'TASK_ADMISSION_STORE_INVALID');
  const changed = structuredClone(original);
  Object.values(changed.receipts).find(row => row.type === 'START').fingerprint = 'f'.repeat(64);
  f.replaceState(changed);
  assert.equal((await admission.check({ operation: 'inspect' })).reason, 'TASK_ADMISSION_START_CHANGED');
});

test('input accessors and caller-supplied authority fields are rejected without invocation', async t => {
  const f = fixture(t);
  let invoked = false;
  const unsafeScope = { ...f.scope, get taskId() { invoked = true; return f.scope.taskId; } };
  assert.equal((await f.make({ trustedScope: unsafeScope })).ready, false);
  assert.equal(invoked, false);
  const actions = [];
  Object.defineProperty(actions, '0', { enumerable: true, get() { invoked = true; return 'prepare'; } });
  assert.equal((await f.make({ trustedScope: { ...f.scope, allowedActions: actions } })).ready, false);
  assert.equal(invoked, false);
  const admission = await f.make();
  assert.equal((await admission.check({ operation: 'execute', action: 'prepare', ownerScope: 'foreign-owner' })).ok, false);
  assert.equal((await admission.check({ operation: 'execute', action: 'prepare', effect: 'unchecked' })).ok, false);
});
