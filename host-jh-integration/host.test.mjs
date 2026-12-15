import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeGoal } from '../host-goal-execution/model.mjs';
import { FileRunStore } from '../host-goal-execution/store.mjs';
import { createTaskBoundGoalHost, createPersonalGoalHandler } from './host.mjs';
import { createJHResultVerificationGuard } from '../jh-server/owner-setup/deployment/jh-result-verification/jh-integration-adapter.mjs';
import { createEvidence, EvidenceSource } from '../jh-server/owner-setup/deployment/jh-result-verification/evidence-verifier.mjs';

const trustedGoal = { ownerScope: 'owner-fixture', threadId: 'thread-fixture',
  goalId: 'goal-fixture', allowedActions: ['prepare', 'save'] };
const binding = { ownerScope: 'owner-fixture', threadId: 'thread-fixture', taskId: 'existing-task',
  startFingerprint: 'source-fixture', conditionRevision: 0, stopEpoch: 0, mode: 'execute' };
const AT = '2030-01-01T00:00:00.000Z';

async function fixture(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'jh-integrated-host-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'result.txt');
  const store = new FileRunStore(join(directory, 'existing-run-store'));
  let stopped = false, protectedActive = 0, maximumProtected = 0, calls = 0, reconciles = 0;
  const observed = [], admissionRequests = [], originalEffects = new Set();
  const admission = { binding: structuredClone(binding), async check(request) {
    observed.push(request.operation); admissionRequests.push(structuredClone(request));
    if (request.operation === 'execute' && stopped) return { ok: false, reason: 'JH_TASK_STOPPED' };
    if (request.operation === 'reconcile' && request.effect === 'protected' && !originalEffects.has(request.effectId))
      return { ok: false, reason: 'JH_ORIGINAL_EFFECT_REQUIRED' };
    return { ok: true };
  } };
  const result = (task, context, protectedEffect = false) => ({
    ...(protectedEffect ? { verified: true } : {}), output: { file }, artifacts: [{ ref: file }],
    evidence: [{ criterionId: 'check-' + task.id, kind: 'artifact', ref: file,
      goalId: context.goalId, taskId: task.id, attempt: context.attempt, fingerprint: context.fingerprint }]
  });
  const tasks = options.tasks ?? [{ id: 'one', role: 'development', action: 'prepare',
    input: {}, environmentRef: 'fixture-local-files', effect: 'none' }];
  const adapter = { async prepare(input, context) {
    return { mode: 'goal', goal: normalizeGoal({ ...context, request: input.request, constraints: [],
      tasks, criteria: tasks.map(task => ({ id: 'check-' + task.id, taskId: task.id,
        kind: 'artifact', description: 'Read the generated file independently' })) }) };
  } };
  let protectedTail = Promise.resolve();
  const withProtectedTaskLease = options.lease === false ? undefined : async (scope, work) => {
    assert.equal(scope.taskId, binding.taskId);
    const current = protectedTail.then(async () => {
      protectedActive++; maximumProtected = Math.max(maximumProtected, protectedActive);
      try { return await work(); } finally { protectedActive--; }
    });
    protectedTail = current.catch(() => {});
    return current;
  };
  const handler = protectedEffect => ({ protected: protectedEffect, async execute(args) {
    calls++;
    await writeFile(file, 'actual local output');
    if (options.stopInside) stopped = true;
    return options.unknown ? { ...result(args.task, args.context, protectedEffect), status: 'unknown' }
      : result(args.task, args.context, protectedEffect);
  }, async reconcile(args) { return result(args.task, args.context, protectedEffect); } });
  const { guard } = await createJHResultVerificationGuard({ stateDirectory: join(directory, 'existing-guard'),
    clock: () => Date.parse(AT), requireSignature: true });
  const protectedData = args => ({ action: args.task.action, payload: { fixtureTask: args.task.id },
    expectedFacts: [{ path: 'ready', operator: 'eq', value: true }], effect: { kind: 'NONE' } });
  const readback = async record => [createEvidence({ record, source: EvidenceSource.SYSTEM_STATE,
    facts: { ready: await readFile(file, 'utf8') === 'actual local output' }, capturedAt: AT,
    signatureVerified: true, evidenceId: 'synthetic-host-attestation' })];
  const protectedHandler = {
    protected: true,
    async prepareProtected(args) {
      return { effectId: options.effectMissing ? undefined : 'existing-effect-' + args.task.id,
        request: { ...protectedData(args),
          dispatchAction: async () => {
            originalEffects.add('existing-effect-' + args.task.id); calls++;
            await writeFile(file, 'actual local output');
            if (options.stopInside) stopped = true;
            return { accepted: true };
          },
          readbackAction: async ({ record }) => options.unknown ? [] : readback(record),
          ...(options.stopInPreflight ? { beforeDispatch: async () => { stopped = true; return true; } } : {})
        } };
    },
    async prepareReconciliation(args, { originalBinding }) {
      return { effectId: options.changedEffect ? 'different-effect' : originalBinding.effectId,
        request: { ...protectedData(args),
          ...(options.changedPayload ? { payload: { changed: true } } : {}),
          ...(options.reconcileDispatch ? { dispatchAction: async () => { calls++; } } : {}),
          reconcileAction: async ({ record }) => { reconciles++; return readback(record); }
        } };
    },
    async mapResult({ task, context }) {
      return { ...result(task, context), ...(options.promote ? {
        verified: true, completed: true, ok: true, status: 'promoted', record: { state: 'VERIFIED' }
      } : {}) };
    }
  };
  const config = { admission, trustedGoal, adapter, store,
    handlers: { prepare: handler(false), save: protectedHandler }, withProtectedTaskLease,
    existingResultGuard: options.guard === false ? undefined : guard,
    review: async ({ result: output, criteria }) => ({ checks: criteria.map(criterion => ({
      criterionId: criterion.id, status: 'passed', evidenceRefs: output.artifacts.map(a => a.ref)
    })), contentRead: await readFile(output.artifacts[0].ref, 'utf8') }) };
  return { config, store, admission, observed, admissionRequests, originalEffects, file,
    setStopped: () => { stopped = true; }, calls: () => calls, reconciles: () => reconciles,
    maximumProtected: () => maximumProtected };
}

test('composes real goal runtime, file persistence and independent artifact read without changing Tasks schema', async t => {
  const f = await fixture(t);
  const host = await createTaskBoundGoalHost(f.config);
  const result = await host.start({ mode: 'goal', request: 'Prepare the current report' });
  assert.equal(result.summary.status, 'completed');
  assert.deepEqual(result.run.jhTaskBinding, binding);
  assert.equal(await readFile(f.file, 'utf8'), 'actual local output');
  assert.equal(host.integration.taskSchemaChanged, false);
  assert.equal(host.integration.liveHostVerified, false);
  const reopened = await createTaskBoundGoalHost(f.config);
  await reopened.continue();
  assert.equal(f.calls(), 1);
});

test('a stopped existing task blocks dispatch while preserving a readable run and failure result', async t => {
  const f = await fixture(t); const host = await createTaskBoundGoalHost(f.config); f.setStopped();
  const result = await host.start({ mode: 'goal', request: 'Prepare the current report' });
  assert.equal(f.calls(), 0);
  assert.equal(result.run.tasks.one.failure.code, 'JH_TASK_STOPPED');
  assert.equal((await host.status()).run.tasks.one.status, 'failed');
  assert.ok(f.observed.includes('preserve'));
});

test('STOP received during an actual handler does not discard its already created artifact or verification', async t => {
  const f = await fixture(t, { stopInside: true }); const host = await createTaskBoundGoalHost(f.config);
  const result = await host.start({ mode: 'goal', request: 'Prepare the current report' });
  assert.equal(result.run.tasks.one.status, 'verified');
  assert.equal(await readFile(f.file, 'utf8'), 'actual local output');
  assert.equal(f.calls(), 1);
});

test('reopening cannot silently rebind an existing goal after conditions or STOP epoch changed', async t => {
  const f = await fixture(t); const host = await createTaskBoundGoalHost(f.config);
  await host.start({ mode: 'goal', request: 'Prepare the current report' });
  const changed = { ...f.admission, binding: { ...binding, stopEpoch: 1 } };
  await assert.rejects(createTaskBoundGoalHost({ ...f.config, admission: changed }),
    { code: 'JH_INTEGRATION_STORED_TASK_BINDING_MISMATCH' });
});

test('missing original store or independent verifier cannot become an automatic in-memory implementation', async t => {
  const f = await fixture(t);
  await assert.rejects(createTaskBoundGoalHost({ ...f.config, store: undefined }),
    { code: 'JH_INTEGRATION_EXISTING_RUN_STORE_REQUIRED' });
  await assert.rejects(createTaskBoundGoalHost({ ...f.config, review: undefined }),
    { code: 'JH_INTEGRATION_INDEPENDENT_REVIEW_REQUIRED' });
});

test('protected work requires the original task lease and cannot use a private local fallback', async t => {
  const tasks = [{ id: 'one', role: 'development', action: 'save', input: {},
    environmentRef: 'fixture-protected', effect: 'protected' }];
  const f = await fixture(t, { tasks, lease: false }); const host = await createTaskBoundGoalHost(f.config);
  const report = await host.start({ mode: 'goal', request: 'Save the current report' });
  assert.equal(f.calls(), 0);
  assert.equal(report.run.tasks.one.failure.code, 'JH_INTEGRATION_PROTECTED_TASK_LEASE_REQUIRED');
  assert.notEqual(report.summary.status, 'completed');
});

test('independent protected steps enter the original per-task serial lease', async t => {
  const tasks = ['one', 'two'].map(id => ({ id, role: 'development', action: 'save',
    input: {}, environmentRef: 'fixture-protected', effect: 'protected' }));
  const f = await fixture(t, { tasks }); const host = await createTaskBoundGoalHost(f.config);
  const report = await host.start({ mode: 'goal', request: 'Save current results' });
  assert.equal(f.calls(), 2); assert.equal(f.maximumProtected(), 1);
  assert.equal(report.summary.status, 'completed');
});

test('reconcile after STOP reads the original unknown result without replaying its handler', async t => {
  const f = await fixture(t, { unknown: true }); const host = await createTaskBoundGoalHost(f.config);
  const report = await host.start({ mode: 'goal', request: 'Prepare the current report' });
  assert.equal(report.run.tasks.one.status, 'unknown'); f.setStopped();
  const reconciled = await host.reconcile('one');
  assert.equal(reconciled.run.tasks.one.status, 'verified'); assert.equal(f.calls(), 1);
});

test('personal goal handler reuses scoped personal calculations and leaves evidence verification to the host', async () => {
  let mapped;
  const handler = createPersonalGoalHandler({
    readContext: async ({ ownerScope, threadRef }) => ({ ownerScope, threadRef, inputs: {} }),
    makeResult: async input => { mapped = input; return { output: input.personalResult, evidence: [] }; }
  });
  const args = { task: { input: { mode: 'today', date: '2026-12-15', input: { tasks: [] } } },
    context: { ownerScope: 'owner-fixture', threadId: 'thread-fixture' } };
  const result = await handler.execute(args);
  assert.equal(mapped.personalResult.mode, 'today');
  assert.equal(result.verified, undefined);
  await assert.rejects(handler.execute({ ...args, task: { input: { ...args.task.input, ownerScope: 'other' } } }),
    { code: 'PERSONAL_OWNER_MISMATCH' });
});

const protectedTasks = () => [{ id: 'one', role: 'development', action: 'save', input: {},
  environmentRef: 'fixture-protected', effect: 'protected' }];

test('missing, uninitialized or unsigned original guard never dispatches a protected step', async t => {
  for (const unavailable of ['missing', 'uninitialized', 'unsigned']) {
    const f = await fixture(t, { tasks: protectedTasks(), guard: unavailable !== 'missing' });
    if (unavailable === 'uninitialized') f.config.existingResultGuard.initialized = false;
    if (unavailable === 'unsigned') f.config.existingResultGuard.requireSignature = false;
    const host = await createTaskBoundGoalHost(f.config);
    const report = await host.start({ mode: 'goal', request: 'Synthetic guarded save' });
    assert.equal(f.calls(), 0);
    assert.equal(report.run.tasks.one.failure.code, 'JH_INTEGRATION_EXISTING_RESULT_GUARD_REQUIRED');
    assert.notEqual(report.summary.status, 'completed');
  }
});

test('a bare protected boolean and execute callback cannot become a guarded handler', async t => {
  const f = await fixture(t);
  await assert.rejects(createTaskBoundGoalHost({ ...f.config, handlers: {
    save: { protected: true, async execute() { throw new Error('must not dispatch'); } }
  } }), { code: 'JH_INTEGRATION_PROTECTED_HANDLER_PROTOCOL_REQUIRED' });
});

test('a missing original effect mapping blocks before any guarded dispatch', async t => {
  const f = await fixture(t, { tasks: protectedTasks(), effectMissing: true });
  const host = await createTaskBoundGoalHost(f.config);
  const report = await host.start({ mode: 'goal', request: 'Synthetic guarded save' });
  assert.equal(f.calls(), 0);
  assert.equal(report.run.tasks.one.failure.code, 'JH_INTEGRATION_ORIGINAL_EFFECT_REQUIRED');
});

test('mapper cannot promote unknown guard output and reopened STOP reconciliation uses the durable original effect', async t => {
  const f = await fixture(t, { tasks: protectedTasks(), unknown: true, promote: true });
  const host = await createTaskBoundGoalHost(f.config);
  const report = await host.start({ mode: 'goal', request: 'Synthetic guarded save' });
  const output = report.run.tasks.one.result;
  assert.equal(output.verified, false);
  assert.equal(output.completed, false);
  assert.equal(output.ok, false);
  assert.notEqual(output.status, 'promoted');
  assert.notEqual(output.record.state, 'VERIFIED');
  assert.equal(report.run.tasks.one.status, 'unknown');
  assert.equal(f.calls(), 1);
  f.setStopped();
  const reopened = await createTaskBoundGoalHost(f.config);
  const checked = await reopened.reconcile('one');
  assert.equal(checked.run.tasks.one.status, 'verified');
  assert.equal(checked.run.tasks.one.result.originalEffectId, 'existing-effect-one');
  assert.deepEqual(f.admissionRequests.find(request => request.operation === 'reconcile'),
    { operation: 'reconcile', effect: 'protected', effectId: 'existing-effect-one' });
  assert.equal(f.calls(), 1);
  assert.equal(f.reconciles(), 1);
});

test('changed effect identity or original command cannot be used to reconcile another protected result', async t => {
  for (const alteration of ['changedEffect', 'changedPayload']) {
    const f = await fixture(t, { tasks: protectedTasks(), unknown: true, [alteration]: true });
    const host = await createTaskBoundGoalHost(f.config);
    await host.start({ mode: 'goal', request: 'Synthetic guarded save' });
    await assert.rejects(host.reconcile('one'), { code: 'JH_INTEGRATION_STORED_PROTECTION_MISMATCH' });
    assert.equal(f.calls(), 1);
    assert.equal(f.reconciles(), 0);
    assert.equal((await host.status()).run.tasks.one.status, 'unknown');
  }
});

test('original Tasks refusal prevents protected reconciliation even when a guard record exists', async t => {
  const f = await fixture(t, { tasks: protectedTasks(), unknown: true });
  const host = await createTaskBoundGoalHost(f.config);
  await host.start({ mode: 'goal', request: 'Synthetic guarded save' });
  f.originalEffects.delete('existing-effect-one');
  await assert.rejects(host.reconcile('one'), { code: 'JH_ORIGINAL_EFFECT_REQUIRED' });
  assert.equal(f.calls(), 1);
  assert.equal(f.reconciles(), 0);
});

test('a reconcile preparation cannot supply a dispatch callback or replay the original action', async t => {
  const f = await fixture(t, { tasks: protectedTasks(), unknown: true, reconcileDispatch: true });
  const host = await createTaskBoundGoalHost(f.config);
  await host.start({ mode: 'goal', request: 'Synthetic guarded save' });
  await assert.rejects(host.reconcile('one'), { code: 'JH_INTEGRATION_RECONCILE_CANNOT_DISPATCH' });
  assert.equal(f.calls(), 1);
  assert.equal(f.reconciles(), 0);
});

test('STOP during the host preflight is re-read inside the real guard before dispatch', async t => {
  const f = await fixture(t, { tasks: protectedTasks(), stopInPreflight: true });
  const host = await createTaskBoundGoalHost(f.config);
  const report = await host.start({ mode: 'goal', request: 'Synthetic guarded save' });
  assert.equal(f.calls(), 0);
  assert.equal(report.run.tasks.one.result.status, 'OWNER_ADMISSION_BLOCKED');
  assert.equal(report.run.tasks.one.result.record.state, 'FAILED_PRE_DISPATCH');
  assert.equal(report.run.tasks.one.result.record.dispatchStartedAt, null);
  assert.notEqual(report.summary.status, 'completed');
});

test('STOP after a protected dispatch preserves the received artifact and guarded verification', async t => {
  const f = await fixture(t, { tasks: protectedTasks(), stopInside: true });
  const host = await createTaskBoundGoalHost(f.config);
  const report = await host.start({ mode: 'goal', request: 'Synthetic guarded save' });
  assert.equal(f.calls(), 1);
  assert.equal(report.run.tasks.one.status, 'verified');
  assert.equal(report.run.tasks.one.result.verified, true);
  assert.equal(await readFile(f.file, 'utf8'), 'actual local output');
});

test('the task-bound integration cannot bypass admission through the generic direct-answer entry', async t => {
  const f = await fixture(t); let prepared = 0;
  f.config.adapter = { async prepare() { prepared++; return { mode: 'direct', goal: null,
    executionStarted: false, backgroundScheduled: false, answer: 'must not run' }; } };
  const host = await createTaskBoundGoalHost(f.config); f.setStopped();
  await assert.rejects(host.start({ mode: 'direct', request: 'Start unrelated direct work' }),
    { code: 'JH_INTEGRATION_GOAL_MODE_REQUIRED' });
  assert.equal(prepared, 0);
  await assert.rejects(f.store.load(trustedGoal.ownerScope, trustedGoal.goalId), { code: 'GOAL_NOT_FOUND' });
});
