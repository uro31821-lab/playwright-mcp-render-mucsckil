import test from 'node:test';
import assert from 'node:assert/strict';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fingerprint } from '../host-goal-execution/model.mjs';
import { createLibraryTaskProvider } from './library-task-provider.mjs';

const scope = Object.freeze({ ownerScope: 'fixture-owner', threadId: 'fixture-thread',
  taskId: 'existing-task', sourceRef: 'fixture:current-user-request' });
const FILE = 'fixture-existing-library-file';
const AT = '2030-01-02T03:04:05.000Z';
const copy = value => structuredClone(value);
const problem = code => Object.assign(new Error('private provider details must not escape'), { code });
function eventHash(event) { const { expectedRevision, ...identity } = event; return fingerprint(identity); }
function event(overrides = {}) {
  return { ...scope, eventId: 'existing-task-checkpoint', expectedRevision: 2,
    at: AT, type: 'CHECKPOINT', payload: { currentStep: 'actual supplied progress', nextStep: 'next real step' }, ...overrides };
}
function receipt(input, revision) {
  return { fingerprint: eventHash(input), revision, at: input.at, type: input.type,
    taskId: input.taskId, threadId: input.threadId, sourceRef: input.sourceRef };
}
function initialState() {
  const first = event({ eventId: 'old-start', type: 'START', at: '2030-01-01T00:00:00.000Z', payload: {} });
  const other = event({ eventId: 'other-start', taskId: 'other-task', threadId: 'other-thread',
    type: 'START', at: '2030-01-01T00:00:01.000Z', payload: {} });
  return { schema: 'fixture-tasks-contract', revision: 2, ownerScope: scope.ownerScope,
    createdAt: first.at, updatedAt: other.at,
    tasks: { [scope.taskId]: { id: scope.taskId, ownerScope: scope.ownerScope, threadId: scope.threadId,
      status: 'active', currentStep: 'old progress', nextStep: null },
    'other-task': { id: 'other-task', ownerScope: scope.ownerScope, threadId: 'other-thread', status: 'active', untouched: true } },
    activeByThread: { [scope.threadId]: scope.taskId, 'other-thread': 'other-task' },
    receipts: { [first.eventId]: receipt(first, 1), [other.eventId]: receipt(other, 2) } };
}

// Test-local dependency double: tests the adapter's I/O/CAS contract only. It is
// NOT the private Tasks implementation or evidence of its domain correctness.
const contractApi = {
  validateTaskStore(raw, options) {
    if (!raw || raw.ownerScope !== options.ownerScope) throw problem('OWNER_MISMATCH');
    if (!raw.tasks || !raw.receipts) throw problem('INVALID_STORE');
    return copy(raw);
  },
  applyTaskEvent(raw, input) {
    if (!['CHECKPOINT', 'EFFECT_RESULT', 'RESUME'].includes(input.type)) throw problem('INVALID_EVENT');
    const state = copy(raw);
    if (state.receipts[input.eventId]) {
      if (state.receipts[input.eventId].fingerprint !== eventHash(input)) throw problem('EVENT_CONFLICT');
      return { state, result: { duplicate: true, authorizesExecution: false } };
    }
    if (input.expectedRevision !== state.revision) throw problem('REVISION_CONFLICT');
    const task = state.tasks[input.taskId];
    if (task.status === 'paused' && input.type !== 'EFFECT_RESULT' && input.type !== 'RESUME') throw problem('TASK_PAUSED');
    if (task.status === 'completed' && input.type !== 'EFFECT_RESULT') throw problem('TASK_CLOSED');
    if (input.type === 'RESUME' && input.payload.explicit !== true) throw problem('EXPLICIT_INTENT_REQUIRED');
    Object.assign(task, input.payload);
    state.revision++;
    state.updatedAt = input.at;
    state.receipts[input.eventId] = receipt(input, state.revision);
    return { state, result: { duplicate: false, authorizesExecution: false } };
  },
};

function fixture(options = {}) {
  let current = { fileId: FILE, version: options.version ?? 0, state: options.state ?? initialState() };
  let reads = 0, writes = 0;
  const sent = [];
  const taskApi = options.taskApi ?? contractApi;
  const library = {
    async read(request) {
      assert.deepEqual(request, { fileId: FILE });
      reads++;
      if (options.read) return options.read({ request, reads, writes, current: copy(current) });
      return copy(current);
    },
    async replace(request) {
      writes++;
      sent.push(copy(request));
      assert.equal(request.fileId, FILE);
      assert.equal(request.reason, 'JH_EXISTING_TASK_EVENT_CAS');
      if (options.replace) return options.replace({ request, writes, current: copy(current),
        set(value) { current = copy(value); } });
      if (request.expectedVersion !== current.version) throw problem('VERSION_CONFLICT');
      current = { fileId: FILE, version: typeof current.version === 'number' ? current.version + 1
        : String(BigInt(current.version) + 1n), state: copy(request.state) };
      return { accepted: true };
    },
  };
  const make = extra => createLibraryTaskProvider({ taskApi, library, trustedScope: scope, fileId: FILE, ...extra });
  return { make, provider: make(options.provider), library, snapshot: () => copy(current), sent,
    set(value) { current = copy(value); }, counts: () => ({ reads, writes }) };
}

test('existing raw Tasks state round-trips with native version zero separate from body revision', async () => {
  const f = fixture(), original = f.snapshot();
  const read = await f.provider.read();
  assert.equal(read.version, 0);
  assert.equal(read.state.revision, 2);
  const result = await f.provider.apply(event());
  assert.equal(result.status, 'applied');
  assert.equal(result.verified, true);
  assert.equal(result.readbackVerified, true);
  assert.equal(result.verification, 'receipt_and_exact_state');
  assert.equal(result.version, 1);
  assert.equal(result.state.revision, 3);
  assert.equal(f.sent[0].expectedVersion, 0);
  assert.deepEqual(result.state.tasks['other-task'], original.state.tasks['other-task']);
  assert.deepEqual(result.state.receipts['other-start'], original.state.receipts['other-start']);
  assert.equal(result.result.authorizesExecution, false);
  assert.equal(f.provider.capabilities.providesExecutionLease, false);
  assert.equal(f.counts().writes, 1);
});

test('native string versions are preserved without treating them as task revisions', async () => {
  const f = fixture({ version: '22' });
  const result = await f.provider.apply(event());
  assert.equal(f.sent[0].expectedVersion, '22');
  assert.equal(result.version, '23');
  assert.equal(result.state.revision, 3);
});

test('constructing the provider creates nothing and rejects absent dependencies', () => {
  const f = fixture();
  assert.deepEqual(f.counts(), { reads: 0, writes: 0 });
  assert.throws(() => f.make({ taskApi: {} }), { code: 'LIBRARY_TASK_API_REQUIRED' });
  assert.throws(() => f.make({ library: {} }), { code: 'LIBRARY_TASK_IO_REQUIRED' });
  assert.throws(() => f.make({ fileId: '' }), { code: 'LIBRARY_TASK_FILE_REQUIRED' });
  assert.throws(() => f.make({ trustedScope: { ...scope, taskId: '' } }), { code: 'LIBRARY_TASK_SCOPE_REQUIRED' });
});

test('START and all mismatched event scope fields are rejected before I/O', async () => {
  const f = fixture();
  await assert.rejects(f.provider.apply(event({ type: 'START' })), { code: 'LIBRARY_TASK_CREATION_FORBIDDEN' });
  for (const key of ['ownerScope', 'threadId', 'taskId', 'sourceRef'])
    await assert.rejects(f.provider.apply(event({ [key]: 'different' })), { code: 'LIBRARY_TASK_EVENT_SCOPE_MISMATCH' });
  assert.deepEqual(f.counts(), { reads: 0, writes: 0 });
});

test('file identity, native version, owner and existing task are required on every read', async () => {
  for (const [change, code] of [
    [snapshot => { snapshot.fileId = 'another-file'; }, 'LIBRARY_TASK_FILE_MISMATCH'],
    [snapshot => { delete snapshot.version; }, 'LIBRARY_TASK_NATIVE_VERSION_REQUIRED'],
    [snapshot => { snapshot.state.ownerScope = 'another-owner'; }, 'OWNER_MISMATCH'],
    [snapshot => { delete snapshot.state.tasks[scope.taskId]; }, 'LIBRARY_TASK_EXISTING_TASK_REQUIRED'],
  ]) {
    const f = fixture(); const snapshot = f.snapshot(); change(snapshot); f.set(snapshot);
    await assert.rejects(f.provider.apply(event()), { code });
    assert.equal(f.counts().writes, 0);
  }
});

test('original reducer refusal and explicit resume semantics are not overridden', async () => {
  const state = initialState(); state.tasks[scope.taskId].status = 'paused';
  const f = fixture({ state });
  await assert.rejects(f.provider.apply(event()), { code: 'TASK_PAUSED' });
  await assert.rejects(f.provider.apply(event({ type: 'RESUME', payload: { explicit: false } })), { code: 'EXPLICIT_INTENT_REQUIRED' });
  assert.equal(f.counts().writes, 0);
  const preserved = await f.provider.apply(event({ type: 'EFFECT_RESULT', payload: { observedResult: 'original effect' } }));
  assert.equal(preserved.verified, true);
});

test('committed duplicate uses original fingerprint validation without a second write', async () => {
  const f = fixture(); await f.provider.apply(event());
  const restarted = f.make();
  const duplicate = await restarted.apply(event({ expectedRevision: 999 }));
  assert.equal(duplicate.status, 'already_applied');
  assert.equal(duplicate.writeAttempted, false);
  assert.equal(duplicate.verified, true);
  assert.equal(f.counts().writes, 1);
  await assert.rejects(restarted.apply(event({ payload: { currentStep: 'changed intent' } })), { code: 'EVENT_CONFLICT' });
  assert.equal(f.counts().writes, 1);
});

test('lost acknowledgement after a real commit is resolved by receipt and full state readback', async () => {
  const f = fixture({ replace({ request, set }) {
    set({ fileId: FILE, version: 1, state: request.state });
    throw problem('RESPONSE_LOST');
  } });
  const result = await f.provider.apply(event());
  assert.equal(result.status, 'applied');
  assert.equal(result.writeResponseCode, 'RESPONSE_LOST');
  assert.equal(result.verification, 'receipt_and_exact_state');
  assert.equal(f.counts().writes, 1);
});

test('acknowledgement without an observed commit is unknown and never retransmitted', async () => {
  const f = fixture({ replace: async () => ({ accepted: true, verified: true }) });
  const first = await f.provider.apply(event());
  assert.equal(first.status, 'unknown');
  assert.equal(first.verified, false);
  assert.equal(first.nextAction, 'inspect_event');
  const again = await f.provider.apply(event());
  assert.equal(again.code, 'LIBRARY_TASK_PRIOR_OUTCOME_UNKNOWN');
  assert.equal(again.writeAttempted, false);
  assert.equal(f.counts().writes, 1);
});

test('native CAS conflict is not automatically rebased or resent', async () => {
  const f = fixture({ replace: async () => { throw problem('VERSION_CONFLICT'); } });
  const result = await f.provider.apply(event());
  assert.equal(result.status, 'conflict');
  assert.equal(result.code, 'LIBRARY_TASK_CAS_CONFLICT');
  await f.provider.apply(event({ expectedRevision: 2 }));
  assert.equal(f.counts().writes, 1);
  assert.equal((await f.provider.inspectEvent(event().eventId)).status, 'missing');
});

test('readback failure preserves no-replay and a later read can settle the original write', async () => {
  let failReadback = true;
  const f = fixture({ read({ writes, current }) {
    if (writes && failReadback) throw problem('PROVIDER_UNAVAILABLE');
    return current;
  } });
  const result = await f.provider.apply(event());
  assert.equal(result.status, 'unknown');
  assert.equal(result.writeAttempted, true);
  failReadback = false;
  const inspected = await f.provider.inspectEvent(event().eventId);
  assert.equal(inspected.status, 'verified');
  assert.equal(inspected.eventContentVerified, true);
  assert.equal(f.counts().writes, 1);
});

test('readback detects a different receipt or altered projected content', async () => {
  for (const alter of [state => { state.receipts[event().eventId].fingerprint = 'a'.repeat(64); },
    state => { state.tasks[scope.taskId].currentStep = 'tampered projection'; },
    state => { state.receipts['old-start'].at = AT; }]) {
    const f = fixture({ replace({ request, set }) {
      const state = copy(request.state); alter(state); set({ fileId: FILE, version: 1, state });
    } });
    const result = await f.provider.apply(event());
    assert.equal(result.status, 'conflict');
    assert.equal(result.verified, false);
    assert.equal(f.counts().writes, 1);
  }
});

test('a native version that did not advance cannot prove a new committed body', async () => {
  const f = fixture({ replace({ request, set }) { set({ fileId: FILE, version: 0, state: request.state }); } });
  const result = await f.provider.apply(event());
  assert.equal(result.status, 'conflict');
  assert.equal(result.code, 'LIBRARY_TASK_READBACK_MISMATCH');
});

test('a later valid event is distinguished from exact candidate state while preserving the receipt history', async () => {
  const f = fixture({ replace({ request, set }) {
    const later = contractApi.applyTaskEvent(request.state, event({ eventId: 'later-event', expectedRevision: 3,
      at: '2030-01-02T03:04:06.000Z', payload: { currentStep: 'later observed step' } }));
    set({ fileId: FILE, version: 2, state: later.state });
  } });
  const result = await f.provider.apply(event());
  assert.equal(result.verified, true);
  assert.equal(result.verification, 'receipt_and_preserved_history');
  assert.equal(result.state.revision, 4);
});

test('inspection with an ID alone reports receipt observation without inventing event content verification', async () => {
  const f = fixture(); await f.provider.apply(event());
  const inspected = await f.make().inspectEvent(event().eventId);
  assert.equal(inspected.status, 'observed');
  assert.equal(inspected.receiptFound, true);
  assert.equal(inspected.verified, false);
  assert.equal(inspected.eventContentVerified, false);
  assert.equal(f.counts().writes, 1);
});

test('restored unknown attempts never resend even when the receipt is absent after restart', async () => {
  const priorAttempts = [{ eventId: event().eventId, eventFingerprint: eventHash(event()), status: 'unknown' }];
  const f = fixture({ provider: { priorAttempts } });
  const result = await f.provider.apply(event());
  assert.equal(result.code, 'LIBRARY_TASK_PRIOR_OUTCOME_UNKNOWN');
  assert.equal(result.writeAttempted, false);
  assert.equal((await f.provider.inspectEvent(event().eventId)).status, 'missing');
  await assert.rejects(f.provider.apply(event({ at: '2030-01-02T03:04:07.000Z' })), { code: 'EVENT_CONFLICT' });
  assert.equal(f.counts().writes, 0);
});

test('restored original fingerprint can verify an observed receipt without dispatch', async () => {
  const f = fixture(); await f.provider.apply(event());
  const restored = f.make({ priorAttempts: [{ eventId: event().eventId, eventFingerprint: eventHash(event()), status: 'unknown' }] });
  const result = await restored.inspectEvent(event().eventId);
  assert.equal(result.status, 'verified');
  assert.equal(result.verification, 'bound_receipt');
  assert.equal(result.writeAttempted, false);
  assert.equal(f.counts().writes, 1);
});

test('same-instance concurrent apply calls send exactly one CAS request', async () => {
  const f = fixture();
  const results = await Promise.all([f.provider.apply(event()), f.provider.apply(event()), f.provider.apply(event())]);
  assert.deepEqual(results.map(result => result.status), ['applied', 'already_applied', 'already_applied']);
  assert.equal(f.counts().writes, 1);
});

test('scope/event snapshots cannot be mutated during I/O and getters are never invoked', async () => {
  const mutableScope = copy(scope), input = event();
  const f = fixture({ provider: { trustedScope: mutableScope } });
  const applying = f.provider.apply(input);
  mutableScope.taskId = 'another-task'; input.payload.currentStep = 'changed after apply';
  const result = await applying;
  assert.equal(result.state.tasks[scope.taskId].currentStep, 'actual supplied progress');
  let getterCalls = 0;
  const hostile = event(); Object.defineProperty(hostile, 'payload', { enumerable: true, get() { getterCalls++; return {}; } });
  await assert.rejects(f.provider.apply(hostile), { code: 'LIBRARY_TASK_JSON_REQUIRED' });
  assert.equal(getterCalls, 0);
});

test('reducer cannot create a new task or alter preexisting receipts through the adapter', async () => {
  for (const alter of [state => { state.tasks.unexpected = { ownerScope: scope.ownerScope }; },
    state => { state.receipts['old-start'].sourceRef = 'rewritten'; }]) {
    const taskApi = { ...contractApi, applyTaskEvent(state, input) {
      const output = contractApi.applyTaskEvent(state, input); alter(output.state); return output;
    } };
    const f = fixture({ taskApi });
    await assert.rejects(f.provider.apply(event()), { code: 'LIBRARY_TASK_REDUCER_CONTRACT_INVALID' });
    assert.equal(f.counts().writes, 0);
  }
});

test('errors expose only stable codes, never provider messages or input content', async () => {
  const f = fixture({ read() { throw new Error('SECRET contents and private URL'); } });
  await assert.rejects(f.provider.read(), cause => {
    assert.equal(cause.message, 'LIBRARY_TASK_READ_FAILED');
    assert.equal(cause.code, 'LIBRARY_TASK_READ_FAILED');
    assert.equal(JSON.stringify(cause).includes('SECRET'), false);
    return true;
  });
});

// Optional LOCAL integration, explicitly enabled by the authenticated operator.
// No private source is copied into the public repository; portable CI runs the
// adapter tests above, not these original-Tasks assertions.
if (process.env.JH_BASE_SKILLS) {
  if (!isAbsolute(process.env.JH_BASE_SKILLS)) throw new Error('JH_BASE_SKILLS must be an absolute verified skills directory');
  const original = await import(pathToFileURL(join(process.env.JH_BASE_SKILLS, 'jh-assistant-hub/scripts/tasks.mjs')).href);
  test('LOCAL original Tasks: scope, native CAS, receipt fingerprint and exact readback', async () => {
    let state = original.createTaskStore({ ownerScope: scope.ownerScope, at: '2030-01-01T00:00:00.000Z' });
    state = original.applyTaskEvent(state, event({ type: 'START', eventId: 'real-api-fixture-start',
      expectedRevision: 0, at: '2030-01-01T00:00:01.000Z', payload: { goal: 'Synthetic local integration task',
        label: 'Synthetic task', lead: 'development', mode: 'execute', scope: { topic: 'development' } } })).state;
    const f = fixture({ state, taskApi: original, version: '22' });
    const update = event({ expectedRevision: 1 });
    const result = await f.provider.apply(update);
    assert.equal(result.verified, true);
    assert.equal(result.version, '23');
    assert.equal(result.state.revision, 2);
    assert.equal(result.receipt.fingerprint, eventHash(update));
    assert.equal(result.result.authorizesExecution, false);
    assert.equal((await f.make().apply(update)).status, 'already_applied');
    assert.equal(f.counts().writes, 1);
  });
  test('LOCAL original Tasks: paused task refusal is preserved without changing the source', async () => {
    let state = original.createTaskStore({ ownerScope: scope.ownerScope, at: '2030-01-01T00:00:00.000Z' });
    state = original.applyTaskEvent(state, event({ type: 'START', eventId: 'real-api-paused-start',
      expectedRevision: 0, at: '2030-01-01T00:00:01.000Z', payload: { goal: 'Synthetic local integration task',
        label: 'Synthetic task', lead: 'development', mode: 'execute', scope: { topic: 'development' } } })).state;
    state = original.applyTaskEvent(state, event({ type: 'PAUSE', eventId: 'real-api-paused-event',
      expectedRevision: 1, at: '2030-01-01T00:00:02.000Z', payload: { reason: 'fixture pause' } })).state;
    const f = fixture({ state, taskApi: original });
    await assert.rejects(f.provider.apply(event()), { code: 'TASK_PAUSED' });
    assert.deepEqual(f.snapshot().state, state);
    assert.equal(f.counts().writes, 0);
  });
}
