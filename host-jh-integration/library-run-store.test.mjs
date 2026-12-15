import test from 'node:test';
import assert from 'node:assert/strict';
import { createRun } from '../host-goal-execution/model.mjs';
import { createLibraryGoalRecord, createLibraryRunStore } from './library-run-store.mjs';

function fixture() {
  const trustedScope = { ownerScope: 'test-owner', threadId: 'test-thread', goalId: 'test-goal' };
  const taskBinding = { ownerScope: trustedScope.ownerScope, threadId: trustedScope.threadId,
    taskId: 'test-task', startFingerprint: 'a'.repeat(64), conditionRevision: 0, stopEpoch: 0, mode: 'execute' };
  const at = '2030-01-01T00:00:00.000Z', fileId = 'test-library-record';
  let snapshot = { fileId, version: 0, state: createLibraryGoalRecord({ ...trustedScope, taskBinding, at }) };
  let writes = 0, afterReplace = null, failRead = false;
  const library = {
    async read() { if (failRead) throw new Error('offline'); return structuredClone(snapshot); },
    async replace({ expectedVersion, state }) {
      writes++;
      if (expectedVersion !== snapshot.version) throw Object.assign(new Error('conflict'), { code: 'VERSION_CONFLICT' });
      snapshot = { ...snapshot, version: snapshot.version + 1, state: structuredClone(state) };
      if (afterReplace) await afterReplace();
    }
  };
  const options = { library, fileId, trustedScope, taskBinding, clock: () => at };
  const run = { ...createRun({ ...trustedScope, request: 'Inspect a synthetic source', constraints: [],
    allowedActions: ['read'], tasks: [{ id: 'read', role: 'development', action: 'read', dependsOn: [],
      input: {}, environmentRef: 'synthetic-source', required: true, effect: 'none' }],
    criteria: [{ id: 'observed', taskId: 'read', description: 'Source inspected', kind: 'artifact', required: true }] }, at),
    jhTaskBinding: taskBinding };
  return { options, run, make: () => createLibraryRunStore(options), writes: () => writes,
    snapshot: () => structuredClone(snapshot), mutate: fn => { snapshot = fn(snapshot); },
    afterReplace: fn => { afterReplace = fn; }, failRead: value => { failRead = value; } };
}

test('explicit existing file binding is required and no fallback file is allocated', async () => {
  const f = fixture(), store = f.make();
  await assert.rejects(store.load('test-owner', 'test-goal'), { code: 'GOAL_NOT_FOUND' });
  assert.equal(f.writes(), 0);
  assert.throws(() => createLibraryRunStore({ ...f.options, fileId: null }), { code: 'LIBRARY_GOAL_SCOPE_REQUIRED' });
});

test('create is conditional and duplicate goal creation never replaces the original run', async () => {
  const f = fixture(), store = f.make();
  await store.create(f.run);
  await assert.rejects(store.create(f.run), { code: 'GOAL_ALREADY_EXISTS' });
  assert.equal(f.writes(), 1);
  assert.deepEqual(await store.load('test-owner', 'test-goal'), f.run);
});

test('save requires the persisted holder, run revision, and native CAS version', async () => {
  const f = fixture(), store = f.make();
  await store.create(f.run);
  const next = { ...f.run, revision: 1, status: 'running' };
  await assert.rejects(store.save(next, 0), { code: 'LIBRARY_GOAL_LEASE_REQUIRED' });
  await store.withLease('test-owner', 'test-goal', async () => {
    assert.ok(f.snapshot().state.lease.token);
    await store.save(next, 0);
    await assert.rejects(store.save({ ...next, revision: 2 }, 0), { code: 'REVISION_CONFLICT' });
  });
  assert.equal(f.snapshot().state.lease, null);
  assert.equal(f.snapshot().state.run.revision, 1);
});

test('a separate worker cannot enter an active lease or save under its holder', async () => {
  const f = fixture(), first = f.make(), second = f.make();
  await first.create(f.run);
  await first.withLease('test-owner', 'test-goal', async () => {
    await assert.rejects(second.withLease('test-owner', 'test-goal', () => assert.fail('must not execute')),
      { code: 'GOAL_BUSY' });
    await assert.rejects(second.save({ ...f.run, revision: 1 }, 0), { code: 'LIBRARY_GOAL_LEASE_REQUIRED' });
  });
});

test('a stale holder cannot save after a persisted fencing change', async () => {
  const f = fixture(), store = f.make();
  await store.create(f.run);
  await assert.rejects(store.withLease('test-owner', 'test-goal', async () => {
    f.mutate(s => ({ ...s, version: s.version + 1, state: { ...s.state, fence: 2,
      lease: { ...s.state.lease, token: 'different-worker', fence: 2 } } }));
    await store.save({ ...f.run, revision: 1 }, 0);
  }), { code: 'LIBRARY_GOAL_LEASE_LOST' });
  assert.equal(f.snapshot().state.lease.token, 'different-worker');
  assert.equal(f.snapshot().state.run.revision, 0);
});

test('a lost mutation response is recovered by the same file readback without replay', async () => {
  const f = fixture(), store = f.make();
  f.afterReplace(() => { throw new Error('response lost'); });
  await store.create(f.run);
  assert.equal(f.writes(), 1);
  assert.deepEqual(await store.load('test-owner', 'test-goal'), f.run);
});

test('unknown write outcome retains its durable lease and never auto takes it over', async () => {
  const f = fixture(), store = f.make();
  await store.create(f.run);
  await assert.rejects(store.withLease('test-owner', 'test-goal', async () => {
    f.afterReplace(() => { f.failRead(true); throw new Error('transport lost'); });
    await store.save({ ...f.run, revision: 1 }, 0);
  }), { code: 'LIBRARY_GOAL_WRITE_OUTCOME_UNKNOWN' });
  f.failRead(false);
  const before = f.writes();
  await assert.rejects(store.withLease('test-owner', 'test-goal', () => assert.fail()),
    { code: 'LIBRARY_GOAL_OUTCOME_INSPECTION_REQUIRED' });
  await assert.rejects(f.make().withLease('test-owner', 'test-goal', () => assert.fail()), { code: 'GOAL_BUSY' });
  assert.equal(f.writes(), before);
  assert.ok(f.snapshot().state.lease);
});

test('foreign owner and changed original task binding are rejected', async () => {
  const f = fixture(), store = f.make();
  await store.create(f.run);
  await assert.rejects(store.load('another-owner', 'test-goal'), { code: 'LIBRARY_GOAL_SCOPE_MISMATCH' });
  f.mutate(s => ({ ...s, state: { ...s.state, taskBinding: { ...s.state.taskBinding, stopEpoch: 1 } } }));
  await assert.rejects(store.load('test-owner', 'test-goal'), { code: 'LIBRARY_GOAL_RECORD_MISMATCH' });
});
