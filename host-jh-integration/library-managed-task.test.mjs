import test from 'node:test';
import assert from 'node:assert/strict';
import { createLibraryManagedTaskChecker } from './library-managed-task.mjs';

const copy = value => structuredClone(value);
const fail = code => { throw Object.assign(new Error(code), { code }); };
const AT = '2030-05-08T00:00:00.000Z';

// Synthetic provider/API doubles live only in this test. Production requires
// the original Tasks APIs and actual authenticated, versioned Library readers.
function fixture() {
  const scope = { ownerScope: 'synthetic-owner', threadId: 'synthetic-thread',
    taskId: 'synthetic-task', sourceRef: 'fixture:request', goalId: 'synthetic-goal' };
  const binding = { ownerScope: scope.ownerScope, threadId: scope.threadId, taskId: scope.taskId,
    startFingerprint: 'a'.repeat(64), conditionRevision: 0, stopEpoch: 0, mode: 'assist' };
  const task = { id: scope.taskId, ownerScope: scope.ownerScope, threadId: scope.threadId,
    originThreadId: scope.threadId, createdAt: AT, conditionRevision: 0, mode: 'assist', status: 'active' };
  const state = { ownerScope: scope.ownerScope, revision: 1, tasks: { [task.id]: task },
    activeByThread: { [scope.threadId]: task.id }, receipts: { start: { type: 'START', taskId: task.id,
      threadId: scope.threadId, at: AT, sourceRef: scope.sourceRef, revision: 1,
      fingerprint: binding.startFingerprint } } };
  const snapshot = { fileId: 'fixture-library-record', version: 1, state: {
    schema: 'jh.library-goal-record.v1', ownerScope: scope.ownerScope, threadId: scope.threadId,
    goalId: scope.goalId, taskBinding: copy(binding), createdAt: AT, run: null, lease: null, fence: 0 } };
  const stop = { epoch: 0, stopRef: null };
  const calls = { tasks: 0, record: 0, validate: 0, stop: 0 };
  const taskApi = {
    validateTaskStore(value, { ownerScope }) {
      calls.validate++;
      if (value?.ownerScope !== ownerScope) fail('OWNER_MISMATCH');
      if (value?.invalid === true) fail('TASK_STORE_INVALID');
      return value;
    },
    selectedTaskStop(value, id) {
      calls.stop++;
      assert.equal(value.tasks[id].id, task.id);
      return copy(stop);
    }
  };
  const readTaskStore = async () => { calls.tasks++; return copy(state); };
  const readRunRecord = async () => { calls.record++; return copy(snapshot); };
  const config = { taskApi, readTaskStore, readRunRecord, runFileId: snapshot.fileId, trustedScope: scope, binding };
  return { scope, binding, task, state, snapshot, stop, calls, config,
    request: () => ({ threadId: scope.threadId, sourceRef: scope.sourceRef,
      activeTask: { id: task.id, conditionRevision: binding.conditionRevision } }),
    make: extra => createLibraryManagedTaskChecker({ ...config, ...extra }) };
}

test('durably saved run:null binding admits current work without writing either record', async () => {
  const f = fixture(), before = JSON.stringify({ state: f.state, record: f.snapshot });
  assert.equal(await f.make()(f.request()), undefined);
  assert.deepEqual(f.calls, { tasks: 1, record: 1, validate: 1, stop: 1 });
  assert.equal(JSON.stringify({ state: f.state, record: f.snapshot }), before);
});

test('a real newly allocated record can use native version zero', async () => {
  const f = fixture(); f.snapshot.version = 0;
  assert.equal(await f.make()(f.request()), undefined);
  assert.equal(f.snapshot.version, 0);
});

test('an existing run must preserve the same task binding and goal identity', async () => {
  const f = fixture();
  f.snapshot.state.run = { schema: 'jh.goal-run.v1', revision: 3,
    goal: { ownerScope: f.scope.ownerScope, threadId: f.scope.threadId, goalId: f.scope.goalId },
    jhTaskBinding: copy(f.binding) };
  const check = f.make();
  assert.equal(await check(f.request()), undefined);
  f.snapshot.state.run.jhTaskBinding.stopEpoch++;
  await assert.rejects(check(f.request()), { code: 'MANAGED_TASK_RECORD_MISMATCH' });
  f.snapshot.state.run.jhTaskBinding = copy(f.binding);
  f.snapshot.state.run.goal.goalId = 'another-goal';
  await assert.rejects(check(f.request()), { code: 'MANAGED_TASK_RECORD_MISMATCH' });
});

test('real API/readers, trusted scope and exact binding are required', () => {
  const f = fixture();
  for (const [extra, code] of [
    [{ taskApi: {} }, 'MANAGED_TASK_API_REQUIRED'],
    [{ readTaskStore: null }, 'MANAGED_TASK_READER_REQUIRED'],
    [{ readRunRecord: null }, 'MANAGED_TASK_RECORD_READER_REQUIRED'],
    [{ runFileId: undefined }, 'MANAGED_TASK_RECORD_FILE_REQUIRED'],
    [{ trustedScope: { ...f.scope, sourceRef: '' } }, 'MANAGED_TASK_SCOPE_REQUIRED'],
    [{ binding: { ...f.binding, stopEpoch: -1 } }, 'MANAGED_TASK_BINDING_INVALID'],
    [{ binding: { ...f.binding, ownerScope: 'another-owner' } }, 'MANAGED_TASK_BINDING_INVALID'],
    [{ binding: { ...f.binding, invented: true } }, 'MANAGED_TASK_BINDING_INVALID'],
  ]) assert.throws(() => f.make(extra), { code });
});

test('scope and input condition mismatches fail before any provider is read', async () => {
  const f = fixture(), check = f.make();
  for (const input of [
    { ...f.request(), threadId: 'other-thread' },
    { ...f.request(), sourceRef: 'fixture:other-request' },
    { ...f.request(), activeTask: { id: 'other-task', conditionRevision: 0 } },
  ]) await assert.rejects(check(input), { code: 'MANAGED_TASK_SCOPE_CHANGED' });
  await assert.rejects(check({ ...f.request(), activeTask: { id: f.task.id, conditionRevision: 1 } }),
    { code: 'MANAGED_TASK_CONDITIONS_CHANGED' });
  assert.equal(f.calls.record + f.calls.tasks, 0);
});

test('a native Library file ID and versioned record are required, not a success flag', async () => {
  const f = fixture();
  await assert.rejects(f.make({ readRunRecord: async () => true })(f.request()),
    { code: 'MANAGED_TASK_RECORD_INVALID' });
  for (const extra of [{ fileId: '' }, { version: -1 }, { version: '1' }, { version: undefined }]) {
    await assert.rejects(f.make({ readRunRecord: async () => ({ ...copy(f.snapshot), ...extra }) })(f.request()),
      { code: 'MANAGED_TASK_NATIVE_VERSION_REQUIRED' });
  }
});

test('the configured Library file ID is enforced on the first read and every later read', async () => {
  const f = fixture(), check = f.make();
  await assert.rejects(f.make({ runFileId: 'wrong-configured-file' })(f.request()),
    { code: 'MANAGED_TASK_RECORD_FILE_MISMATCH' });
  await check(f.request());
  f.snapshot.fileId = 'different-library-record';
  await assert.rejects(check(f.request()), { code: 'MANAGED_TASK_RECORD_FILE_MISMATCH' });
});

test('durable owner, thread, goal and binding mismatches never repin the worker', async () => {
  for (const patch of [
    { ownerScope: 'other-owner' }, { threadId: 'other-thread' }, { goalId: 'other-goal' },
    { taskBinding: { ...fixture().binding, startFingerprint: 'b'.repeat(64) } },
  ]) {
    const f = fixture(); Object.assign(f.snapshot.state, patch);
    await assert.rejects(f.make()(f.request()), { code: 'MANAGED_TASK_RECORD_MISMATCH' });
    assert.equal(f.calls.tasks, 0);
  }
});

test('reader failure and malformed original state remain blocked with no private message leakage', async () => {
  const f = fixture();
  const secret = () => { throw Object.assign(new Error('private source contents'), { code: 'SOURCE_OFFLINE' }); };
  for (const [extra, code] of [
    [{ readRunRecord: secret }, 'MANAGED_TASK_RECORD_UNAVAILABLE'],
    [{ readTaskStore: secret }, 'MANAGED_TASK_STORE_UNAVAILABLE'],
  ]) await assert.rejects(f.make(extra)(f.request()), error =>
    error.code === code && error.causeCode === 'SOURCE_OFFLINE' && !String(error).includes('private'));
  f.state.ownerScope = 'other-owner';
  await assert.rejects(f.make()(f.request()), { code: 'MANAGED_TASK_STORE_INVALID', causeCode: 'OWNER_MISMATCH' });
  f.state.ownerScope = f.scope.ownerScope; f.state.invalid = true;
  await assert.rejects(f.make()(f.request()), { code: 'MANAGED_TASK_STORE_INVALID' });
});

test('the original Task is required and a single START must match its creation identity', async () => {
  const f = fixture(), check = f.make();
  delete f.state.tasks[f.task.id];
  await assert.rejects(check(f.request()), { code: 'MANAGED_TASK_NOT_FOUND' });
  f.state.tasks[f.task.id] = f.task;
  f.state.receipts.duplicate = copy(f.state.receipts.start);
  await assert.rejects(check(f.request()), { code: 'MANAGED_TASK_START_UNVERIFIED' });
  delete f.state.receipts.duplicate;
  f.state.receipts.start.threadId = 'wrong-origin';
  await assert.rejects(check(f.request()), { code: 'MANAGED_TASK_START_UNVERIFIED' });
});

test('fresh Task reads detect changed conditions and mode without mutating the original binding', async () => {
  const f = fixture(), original = copy(f.binding), check = f.make();
  await check(f.request());
  f.task.conditionRevision++;
  await assert.rejects(check(f.request()), { code: 'MANAGED_TASK_CONDITIONS_CHANGED' });
  f.task.conditionRevision = 0; f.task.mode = 'execute';
  await assert.rejects(check(f.request()), { code: 'MANAGED_TASK_MODE_CHANGED' });
  assert.deepEqual(f.binding, original);
});

test('a changed START cannot authorize the worker even if owner and task ID match', async () => {
  const f = fixture(), check = f.make();
  await check(f.request());
  f.state.receipts.start.fingerprint = 'b'.repeat(64);
  await assert.rejects(check(f.request()), { code: 'STALE_MANAGED_TASK_WINDOW' });
});

test('STOP then RESUME blocks an old worker even after its record is re-read', async () => {
  const f = fixture(), check = f.make();
  await check(f.request());
  f.stop.epoch = 8; f.stop.stopRef = 'fixture:stop';
  await assert.rejects(check(f.request()), { code: 'SELECTED_TASK_STOPPED' });
  f.stop.stopRef = null;
  f.state.receipts.resume = { type: 'RESUME', taskId: f.task.id, revision: 9,
    sourceRef: 'fixture:resume', threadId: f.scope.threadId };
  await assert.rejects(check(f.request()), { code: 'STALE_MANAGED_TASK_WINDOW' });
});

test('a fresh post-STOP goal still needs the matching current source receipt', async () => {
  const f = fixture();
  f.stop.epoch = 8; f.binding.stopEpoch = 8; f.snapshot.state.taskBinding.stopEpoch = 8;
  f.state.receipts.resume = { type: 'RESUME', taskId: f.task.id, revision: 9,
    sourceRef: 'fixture:resume', threadId: f.scope.threadId };
  await assert.rejects(f.make()(f.request()), { code: 'STALE_MANAGED_TASK_WINDOW' });
  f.scope.sourceRef = 'fixture:resume';
  assert.equal(await f.make()(f.request()), undefined);
  f.state.receipts.resume.threadId = 'other-thread';
  await assert.rejects(f.make()(f.request()), { code: 'STALE_MANAGED_TASK_WINDOW' });
});

test('paused, canceled, completed and handed-off Tasks cannot dispatch', async () => {
  for (const status of ['paused', 'canceled', 'completed']) {
    const f = fixture(); f.task.status = status;
    await assert.rejects(f.make()(f.request()), { code: 'MANAGED_TASK_INACTIVE' });
  }
  const f = fixture(), check = f.make();
  f.task.threadId = 'new-thread';
  await assert.rejects(check(f.request()), { code: 'MANAGED_TASK_INACTIVE' });
  f.task.threadId = f.scope.threadId; f.state.activeByThread[f.scope.threadId] = 'another-task';
  await assert.rejects(check(f.request()), { code: 'MANAGED_TASK_INACTIVE' });
});

test('invalid stop observations and accessor inputs are rejected rather than assumed clear', async () => {
  const f = fixture(), check = f.make();
  f.stop.epoch = -1;
  await assert.rejects(check(f.request()), { code: 'MANAGED_TASK_STOP_STATE_INVALID' });
  let invoked = false;
  const input = Object.defineProperty({}, 'threadId', { enumerable: true, get() { invoked = true; return f.scope.threadId; } });
  await assert.rejects(check(input), { code: 'MANAGED_TASK_INPUT_REQUIRED' });
  assert.equal(invoked, false);
});
