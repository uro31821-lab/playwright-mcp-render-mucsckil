/** Portable host-orchestration tests with synthetic data. The original private
 * Tasks reducer and authenticated Library are verified separately; these
 * fixtures do not claim a real user click, ledger write or installed workflow.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import { createChatGPTTaskHost } from './chatgpt-task-host.mjs';
import { createRpc } from './chatgpt-task-cli.mjs';

const at = '2026-01-02T03:04:05.000Z';
const scope = { ownerScope: 'personal-jh', threadId: 'synthetic-thread', taskId: 'synthetic-task', sourceRef: 'synthetic-request' };
const copy = value => structuredClone(value);
const fail = code => { throw Object.assign(new Error(code), { code }); };

function fixture(options = {}) {
  let state = { schema: 'jh.assistant-tasks.v1', ownerScope: scope.ownerScope, revision: 5, updatedAt: at,
    activeByThread: { [scope.threadId]: scope.taskId }, receipts: { start: {
      type: 'START', taskId: scope.taskId, threadId: scope.threadId, sourceRef: scope.sourceRef,
      at, fingerprint: 'a'.repeat(64), revision: 1,
    } }, tasks: {
      [scope.taskId]: { id: scope.taskId, ownerScope: scope.ownerScope, threadId: scope.threadId,
        originThreadId: scope.threadId, createdAt: at, mode: 'execute',
        status: 'active', conditionRevision: 0, menu: null, effects: {}, currentStep: 'before', nextStep: 'next' },
      old: { id: 'old', ownerScope: scope.ownerScope, threadId: 'other', status: 'completed', menu: null, effects: {} },
    } };
  let version = 0;
  let observedStop = { epoch: 0, stopRef: null };
  const counts = { read: 0, apply: 0, inspect: 0, writes: 0 };
  const applied = [], notices = [], order = [];
  const taskApi = {
    validateTaskStore(value, expected = {}) {
      if (value.ownerScope !== scope.ownerScope || (expected.ownerScope && expected.ownerScope !== value.ownerScope))
        fail('OWNER_MISMATCH');
      return copy(value);
    },
    selectedTaskStop() { return copy(observedStop); },
  };
  const snapshot = () => ({ fileId: 'synthetic-library-file', version, state: copy(state) });
  const provider = {
    async read() { counts.read++; return snapshot(); },
    async apply(event) {
      counts.apply++; applied.push(copy(event)); order.push('apply');
      if (options.apply) return options.apply(event, snapshot, value => { state = value; });
      const duplicate = Boolean(state.receipts[event.eventId]);
      if (!duplicate) {
        if (event.expectedRevision !== state.revision) fail('REVISION_CONFLICT');
        const task = state.tasks[scope.taskId];
        if (task.status === 'paused') fail('TASK_PAUSED');
        if (event.type === 'CHECKPOINT') Object.assign(task, copy(event.payload));
        else if (event.type === 'SELECT') { task.menu = null; task.lastSelection = copy(event.payload); task.status = 'active'; }
        else fail('UNEXPECTED_TEST_EVENT');
        state.revision++; state.updatedAt = event.at; version++; counts.writes++;
        state.receipts[event.eventId] = { at: event.at, type: event.type, taskId: scope.taskId,
          threadId: scope.threadId, sourceRef: scope.sourceRef, revision: state.revision };
      }
      if (options.afterApply) options.afterApply(state);
      return { ...snapshot(), status: duplicate ? 'already_applied' : 'applied', verified: true,
        readbackVerified: true, writeAttempted: !duplicate, eventId: event.eventId,
        receipt: copy(state.receipts[event.eventId]), result: { duplicate, authorizesExecution: false } };
    },
    async inspectEvent(eventId) {
      counts.inspect++;
      return { ...snapshot(), status: state.receipts[eventId] ? 'observed' : 'missing',
        eventContentVerified: false, receiptFound: Boolean(state.receipts[eventId]), receipt: state.receipts[eventId] ?? null };
    },
  };
  async function dispatch(request, host) {
    assert.deepEqual(request.state, host.managementState);
    assert.equal(request.input.ownerScope, scope.ownerScope);
    assert.equal(request.input.threadId, scope.threadId);
    assert.equal(request.input.sourceRef, scope.sourceRef);
    const current = request.state.tasks[scope.taskId];
    if (request.op === 'manager.view') return {
      schema: 'jh.assistant-management-view.v1',
      scope: { ownerScope: scope.ownerScope, threadId: scope.threadId, taskRevision: request.state.revision },
      tasks: Object.values(request.state.tasks).map(row => ({ id: row.id, status: row.status, currentStep: row.currentStep ?? null })),
      totalTasks: 2, omittedTasks: 0, activeTaskId: scope.taskId, capabilities: [],
      authorizesExecution: false, dispatchesTools: false, stateChanged: false, persistentStateChanged: false,
    };
    assert.equal(request.op, 'manager.continue');
    const intent = request.input.intent;
    const common = { schema: 'jh.assistant-continuation.v1', ...scope,
      preconditions: { storeRevision: request.state.revision, conditionRevision: current.conditionRevision },
      eventDraft: null, ready: false, requiresResultInspection: false, authorizesExecution: false };
    if (current.status === 'paused') return { ...common, action: 'await_resume', reason: 'SELECTED_TASK_STOPPED' };
    if (options.continuation) return options.continuation(request, common);
    if (intent.kind === 'select') {
      if (!current.menu || intent.menuId !== current.menu.id || !current.menu.choices.includes(intent.choiceId))
        return { ...common, action: 'blocked', reason: 'STALE_MENU' };
      return { ...common, action: 'select_choice', eventDraft: { ...scope, expectedRevision: request.state.revision,
        type: 'SELECT', payload: { menuId: intent.menuId, choiceId: intent.choiceId } } };
    }
    return { ...common, action: 'continue', ready: true };
  }
  const make = overrides => createChatGPTTaskHost({ provider, taskApi, dispatch, trustedScope: scope,
    taskBinding: { ownerScope: scope.ownerScope, threadId: scope.threadId, taskId: scope.taskId,
      startFingerprint: 'a'.repeat(64), conditionRevision: 0, stopEpoch: 0, mode: 'execute' },
    clock: () => at, verifiedEvidenceRefs: ['synthetic-evidence'],
    onPreparedEvent: notice => { notices.push(copy(notice)); order.push('prepared'); }, ...overrides });
  return { provider, taskApi, dispatch, counts, applied, notices, order, make,
    get state() { return state; }, set state(value) { state = value; },
    set stop(value) { observedStop = copy(value); }, snapshot };
}

test('read-only view retains the actual snapshot and exact A2UI envelope without a write', async () => {
  const f = fixture(); const before = f.snapshot();
  const result = await f.make().run({ op: 'view' });
  assert.equal(result.status, 'view_ready'); assert.equal(result.readOnly, true);
  assert.equal(f.counts.apply, 0); assert.deepEqual(f.snapshot(), before);
  const envelope = result.a2ui.requestEnvelope;
  const bytes = Buffer.from(envelope.chunks.join(''), 'base64');
  assert.equal(createHash('sha256').update(bytes).digest('hex'), envelope.sha256);
  const request = JSON.parse(bytes);
  assert.deepEqual(request.view, result.a2ui.view);
  assert.equal(request.source.storeRevision, 5);
  assert.equal(request.source.externalResultsCheckedAt, null);
  assert.equal(result.snapshot.version, 0);
  assert.equal(result.a2ui.displayed, false);
  assert.equal(result.binding.provesPlatformAuthentication, false);
});

test('request cannot inject scope, provider paths, permissions or a COMPLETE event', async () => {
  const f = fixture(); const host = f.make();
  for (const input of [{ ownerScope: 'other' }, { trustedScope: scope }, { type: 'COMPLETE' }, { fileId: 'other' }])
    await assert.rejects(host.run({ op: 'record_progress', input }), { code: 'TASK_HOST_INPUT_INVALID' });
  await assert.rejects(host.run({ op: 'view', trustedScope: scope }), { code: 'TASK_HOST_INPUT_INVALID' });
  assert.equal(f.counts.apply, 0); assert.equal(f.counts.read, 0);
});

test('progress preserves other work and emits its exact event/base before native persistence', async () => {
  const f = fixture(); const old = copy(f.state.tasks.old);
  const result = await f.make().recordProgress({ currentStep: 'actual report saved', nextStep: 'read it',
    completedSteps: [{ id: 'report', label: 'report file', evidenceRefs: ['synthetic-evidence'] }] });
  assert.equal(result.status, 'progress_saved'); assert.equal(result.workflowComplete, false);
  assert.equal(f.applied[0].type, 'CHECKPOINT'); assert.equal(f.applied[0].sourceRef, scope.sourceRef);
  assert.deepEqual(f.state.tasks.old, old); assert.equal(f.state.tasks[scope.taskId].status, 'active');
  assert.deepEqual(f.order, ['prepared', 'apply']);
  assert.deepEqual(f.notices[0].event, f.applied[0]);
  assert.equal(f.notices[0].base.version, 0); assert.equal(f.notices[0].base.revision, 5);
  assert.equal(result.a2ui.source.storeRevision, 6);
});

test('unverified evidence cannot be promoted to a completed checkpoint step', async () => {
  const f = fixture();
  await assert.rejects(f.make().recordProgress({ completedSteps: [{ id: 'made-up', evidenceRefs: ['unread-file'] }] }),
    { code: 'TASK_HOST_UNVERIFIED_EVIDENCE' });
  assert.equal(f.counts.read, 0); assert.equal(f.counts.apply, 0);
});

test('a host without a durable write binding can view and plan but cannot write progress or SELECT', async () => {
  const f = fixture(); f.state.tasks[scope.taskId].menu = { id: 'actual-menu', choices: ['actual-choice'] };
  const host = f.make({ writesEnabled: false });
  assert.equal((await host.view()).readOnly, true);
  await assert.rejects(host.recordProgress({ currentStep: 'new' }), { code: 'TASK_HOST_PERSISTENCE_BINDING_REQUIRED' });
  const choice = await host.continueTask({ intent: { kind: 'select', menuId: 'actual-menu', choiceId: 'actual-choice' } });
  assert.equal(choice.status, 'host_persistence_binding_required');
  assert.equal(f.counts.apply, 0); assert.equal(f.state.tasks[scope.taskId].menu.id, 'actual-menu');
});

test('a progress write cannot clear a current real menu', async () => {
  const f = fixture(); f.state.tasks[scope.taskId].menu = { id: 'current', choices: ['one'] };
  const before = f.snapshot();
  await assert.rejects(f.make().recordProgress({ currentStep: 'next' }), { code: 'TASK_HOST_CURRENT_MENU_RETAINED' });
  assert.deepEqual(f.snapshot(), before); assert.equal(f.counts.apply, 0);
});

test('stopped or unresolved work blocks new progress while views still work', async () => {
  for (const condition of ['paused', 'pending']) {
    const f = fixture();
    if (condition === 'paused') f.state.tasks[scope.taskId].status = 'paused';
    else f.state.tasks[scope.taskId].effects.e = { status: 'unknown' };
    const host = f.make();
    await assert.rejects(host.recordProgress({ currentStep: 'new' }), { code: condition === 'paused'
      ? 'TASK_HOST_TASK_STOPPED' : 'TASK_HOST_RESULT_INSPECTION_REQUIRED' });
    assert.equal((await host.view()).readOnly, true); assert.equal(f.counts.apply, 0);
  }
});

test('no durable Task binding permits views but not new progress', async () => {
  const f = fixture(); const host = f.make({ taskBinding: undefined });
  assert.equal((await host.view()).readOnly, true);
  await assert.rejects(host.recordProgress({ currentStep: 'new' }), { code: 'TASK_HOST_TASK_BINDING_REQUIRED' });
  assert.equal(f.counts.apply, 0);
});

test('STOP then another source RESUME cannot reactivate an old bound host', async () => {
  const f = fixture(); const oldHost = f.make();
  f.state.receipts.stop = { type: 'STOP_SELECTED', taskId: scope.taskId, threadId: scope.threadId,
    sourceRef: 'stop-request', revision: 6 };
  f.state.receipts.resume = { type: 'RESUME', taskId: scope.taskId, threadId: scope.threadId,
    sourceRef: 'new-request', revision: 7 };
  f.stop = { epoch: 7, stopRef: null };
  f.state.revision = 7;
  await assert.rejects(oldHost.recordProgress({ currentStep: 'old work' }), { code: 'TASK_HOST_STOP_EPOCH_CHANGED' });
  const repinned = f.make({ taskBinding: { ownerScope: scope.ownerScope, threadId: scope.threadId,
    taskId: scope.taskId, startFingerprint: 'a'.repeat(64), conditionRevision: 0, stopEpoch: 7, mode: 'execute' } });
  await assert.rejects(repinned.recordProgress({ currentStep: 'old source' }), { code: 'TASK_HOST_SOURCE_AFTER_STOP_REQUIRED' });
  assert.equal((await oldHost.view()).readOnly, true); assert.equal(f.counts.apply, 0);
});

test('changed conditions cannot revalidate an old completed step using an old evidence allowlist', async () => {
  const f = fixture(); const host = f.make();
  f.state.tasks[scope.taskId].conditionRevision = 1;
  f.state.tasks[scope.taskId].completedSteps = [{ id: 'old-step', valid: false, evidenceRefs: ['synthetic-evidence'] }];
  f.state.tasks[scope.taskId].reviewStepIds = ['old-step'];
  const before = f.snapshot();
  await assert.rejects(host.recordProgress({ completedSteps: [{ id: 'old-step', evidenceRefs: ['synthetic-evidence'] }] }),
    { code: 'TASK_HOST_CONDITIONS_CHANGED' });
  assert.deepEqual(f.snapshot(), before); assert.equal(f.counts.apply, 0);
  assert.equal((await host.view()).readOnly, true);
});

test('original START identity and execution mode are pinned for new mutations', async () => {
  for (const changed of ['start', 'mode']) {
    const f = fixture(); const host = f.make();
    if (changed === 'start') f.state.receipts.start.fingerprint = 'b'.repeat(64);
    else f.state.tasks[scope.taskId].mode = 'explain';
    await assert.rejects(host.recordProgress({ currentStep: 'new' }), { code: changed === 'start'
      ? 'TASK_HOST_START_CHANGED' : 'TASK_HOST_MODE_CHANGED' });
    assert.equal(f.counts.apply, 0);
  }
});

test('CAS conflict preserves a concurrent stop and never retries the write', async () => {
  const f = fixture({ apply: (event, snapshot, set) => {
    const stopped = snapshot().state; stopped.tasks[scope.taskId].status = 'paused'; stopped.revision++;
    set(stopped);
    return { ...snapshot(), status: 'conflict', verified: false, readbackVerified: false,
      writeAttempted: true, code: 'VERSION_CONFLICT', nextAction: 'inspect_event' };
  } });
  const result = await f.make().recordProgress({ currentStep: 'changed' });
  assert.equal(result.status, 'inspect_event_required'); assert.equal(f.counts.apply, 1);
  assert.equal(result.persistentStateChanged, false);
  assert.equal(result.a2ui.view.tasks.find(t => t.id === scope.taskId).status, 'paused');
});

test('uncertain result is only inspected on an exact repeat, including restored attempts', async () => {
  const f = fixture({ apply: (_event, snapshot) => ({ ...snapshot(), status: 'unknown', verified: false,
    readbackVerified: false, writeAttempted: true, nextAction: 'inspect_event' }) });
  const host = f.make();
  const first = await host.recordProgress({ currentStep: 'changed' });
  await host.recordProgress({ currentStep: 'changed' });
  assert.equal(f.counts.apply, 1); assert.equal(f.counts.inspect, 1);
  const restored = f.make({ priorAttempts: [{ eventId: first.event.eventId, status: 'unknown' }] });
  const result = await restored.recordProgress({ currentStep: 'changed' });
  assert.equal(result.readOnly, true); assert.equal(f.counts.apply, 1); assert.equal(f.counts.inspect, 2);
});

test('an exact checkpoint retry reuses the original time and only recovers the receipt', async () => {
  const f = fixture(); const host = f.make();
  const first = await host.recordProgress({ currentStep: 'changed' });
  f.state.tasks[scope.taskId].status = 'paused';
  const result = await f.make({ clock: () => '2026-02-01T00:00:00Z' }).recordProgress({ currentStep: 'changed' });
  assert.equal(result.persistence.status, 'already_applied'); assert.equal(f.counts.writes, 1);
  assert.equal(result.event.at, first.event.at); assert.equal(f.state.tasks[scope.taskId].status, 'paused');
});

test('SELECT consumes only the original manager draft and exact retries do not consume again', async () => {
  const f = fixture(); f.state.tasks[scope.taskId].menu = { id: 'actual-menu', choices: ['actual-choice'] };
  const host = f.make();
  const input = { intent: { kind: 'select', menuId: 'actual-menu', choiceId: 'actual-choice', conditionRevision: 0 } };
  const first = await host.continueTask(input);
  assert.equal(first.selectionPersisted, true); assert.equal(first.continuation.ready, true);
  assert.equal(f.applied[0].type, 'SELECT'); assert.equal(f.state.tasks[scope.taskId].menu, null);
  const replay = await host.continueTask(input);
  assert.equal(replay.persistence.status, 'already_applied'); assert.equal(f.counts.writes, 1);
  assert.equal(replay.dispatchesExternalTools, false);
});

test('stale selection and unbound RESUME cannot mutate the original task', async () => {
  const f = fixture(); f.state.tasks[scope.taskId].menu = { id: 'actual-menu', choices: ['actual-choice'] };
  const stale = await f.make().continueTask({ intent: { kind: 'select', menuId: 'stale', choiceId: 'actual-choice' } });
  assert.equal(stale.continuation.reason, 'STALE_MENU'); assert.equal(f.counts.apply, 0);
  const g = fixture({ continuation: (request, common) => ({ ...common, action: 'resume_task',
    eventDraft: { ...scope, type: 'RESUME', expectedRevision: request.state.revision, payload: { explicit: true } } }) });
  const resume = await g.make().continueTask({ intent: { kind: 'resume', explicit: true } });
  assert.equal(resume.status, 'host_transition_binding_required'); assert.equal(g.counts.apply, 0);
});

test('a stop observed during SELECT readback remains stopped in subsequent continuation', async () => {
  const f = fixture({ afterApply: state => { state.tasks[scope.taskId].status = 'paused'; } });
  f.state.tasks[scope.taskId].menu = { id: 'actual-menu', choices: ['actual-choice'] };
  const result = await f.make().continueTask({ intent: { kind: 'select', menuId: 'actual-menu', choiceId: 'actual-choice' } });
  assert.equal(result.selectionPersisted, true); assert.equal(result.continuation.ready, false);
  assert.equal(result.continuation.reason, 'SELECTED_TASK_STOPPED'); assert.equal(f.counts.writes, 1);
});

test('RPC distinguishes initial input, calls, prepared events and final results; concurrent calls serialize', async () => {
  const input = new PassThrough(), output = new PassThrough();
  const rpc = createRpc(input, output);
  const lines = createInterface({ input: output, crlfDelay: Infinity });
  const rows = lines[Symbol.asyncIterator]();
  try {
    input.write(JSON.stringify({ op: 'view' }) + '\n');
    assert.deepEqual(await rpc.receive(), { op: 'view' });
    rpc.notify('prepared_event', { event: { type: 'CHECKPOINT' }, base: { version: 0 } });
    assert.equal(JSON.parse((await rows.next()).value).type, 'prepared_event');
    const one = rpc.call('LIBRARY_READ_CURRENT', { fileId: 'one' });
    const two = rpc.call('LIBRARY_READ_CURRENT', { fileId: 'two' });
    const call1 = JSON.parse((await rows.next()).value);
    assert.equal(call1.type, 'host_call'); assert.equal(call1.args.fileId, 'one');
    input.write(JSON.stringify({ callId: call1.callId, result: { version: 0 } }) + '\n');
    assert.deepEqual(await one, { version: 0 });
    const call2 = JSON.parse((await rows.next()).value);
    assert.equal(call2.args.fileId, 'two'); assert.notEqual(call2.callId, call1.callId);
    input.write(JSON.stringify({ callId: call2.callId, result: { version: 1 } }) + '\n');
    assert.deepEqual(await two, { version: 1 });
    rpc.sendResult({ ok: true });
    assert.deepEqual(JSON.parse((await rows.next()).value), { type: 'result', result: { ok: true } });
  } finally { rpc.close(); lines.close(); input.destroy(); output.destroy(); }
});

test('RPC rejects a mismatched callId instead of accepting another request as a tool response', async () => {
  const input = new PassThrough(), output = new PassThrough();
  const rpc = createRpc(input, output);
  try {
    const call = rpc.call('LIBRARY_READ_CURRENT', { fileId: 'bound' });
    input.write(JSON.stringify({ callId: 'different', result: { version: 99 } }) + '\n');
    await assert.rejects(call, { code: 'HOST_RPC_REPLY_MISMATCH' });
  } finally { rpc.close(); input.destroy(); output.destroy(); }
});
