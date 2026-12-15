import test from 'node:test';
import assert from 'node:assert/strict';
import { GoalRuntime } from './runtime.mjs';
import { InMemoryRunStore } from './store.mjs';
import { fingerprint } from './model.mjs';

const at = '2026-12-14T12:00:00.000Z';
const clock = () => at;
function task(id, dependsOn = [], extra = {}) {
  return { id, role: 'development', action: 'build', dependsOn, input: { value: 1 },
    environmentRef: 'fixture-v1', required: true, effect: 'none', ...extra };
}
function goal(tasks, extra = {}) {
  return { goalId: 'goal-test', ownerScope: 'owner-test', threadId: 'thread-test', request: 'Produce the requested result',
    constraints: [], allowedActions: ['build'], tasks,
    criteria: tasks.map(item => ({ id: `check-${item.id}`, taskId: item.id, kind: 'test',
      description: 'Confirm this synthetic test operation', required: true })), ...extra };
}
function result(task, context, extra = {}) {
  const ref = `test:${task.id}:${context.attempt}`;
  return { output: { value: task.input.value }, artifacts: [],
    ...(task.effect === 'protected' ? { verified: true } : {}),
    evidence: [{ criterionId: `check-${task.id}`, kind: 'test', ref, goalId: context.goalId,
      taskId: task.id, attempt: context.attempt, fingerprint: context.fingerprint }], ...extra };
}
const review = ({ result, criteria }) => ({ checks: criteria.map(item => ({ criterionId: item.id,
  status: 'passed', evidenceRefs: result.evidence.filter(evidence => evidence.criterionId === item.id).map(item => item.ref) })) });

test('independent tasks run concurrently, then their dependent task starts automatically', { timeout: 3000 }, async () => {
  const started = [], finished = [];
  let release;
  const both = new Promise(resolve => { release = resolve; });
  const runtime = new GoalRuntime({ clock, maxConcurrency: 2, review, handlers: { build: {
    async execute({ task, context, dependencies }) {
      started.push(task.id);
      if (task.id !== 'join') {
        if (started.includes('left') && started.includes('right')) release();
        await both;
      } else {
        assert.deepEqual(finished.sort(), ['left', 'right']);
        assert.deepEqual(Object.keys(dependencies).sort(), ['left', 'right']);
      }
      finished.push(task.id);
      return result(task, context);
    }
  } } });
  await runtime.create(goal([task('left'), task('right'), task('join', ['left', 'right'])]));
  const report = await runtime.execute('owner-test', 'goal-test');
  assert.equal(report.summary.status, 'completed');
  assert.deepEqual(started, ['left', 'right', 'join']);
  assert.equal(report.metrics.verifiedTasks, 3);
  assert.equal(report.metrics.interventions, 0);
  assert.equal(report.background.mode, 'session-only');
  await runtime.execute('owner-test', 'goal-test');
  assert.equal(started.length, 3, 'completed work is not dispatched again');
});

test('failed review repairs changed input and rechecks before releasing dependencies', async () => {
  const calls = [];
  const runtime = new GoalRuntime({ clock,
    review: ({ task, result: output, criteria }) => ({ checks: criteria.map(item => ({ criterionId: item.id,
      status: task.input.value === 2 ? 'passed' : 'failed', evidenceRefs: output.evidence.map(item => item.ref) })) }),
    handlers: { build: {
      execute({ task, context }) { calls.push(task.input.value); return result(task, context); },
      repair({ task }) { return { input: { ...task.input, value: 2 } }; }
    } }
  });
  await runtime.create(goal([task('draft')]));
  const report = await runtime.execute('owner-test', 'goal-test');
  assert.equal(report.summary.status, 'completed');
  assert.deepEqual(calls, [1, 2]);
  assert.equal(report.metrics.repairs, 1);
  assert.equal(report.metrics.failures, 1);
  assert.equal(report.metrics.improvementPercent, null);
  assert.equal(report.run.goal.tasks[0].input.value, 2, 'the repair is stored with the actual executed input');
});

test('unchanged failed repair is not retried and a dependent task remains blocked', async () => {
  let calls = 0;
  const runtime = new GoalRuntime({ clock,
    review: ({ criteria }) => ({ checks: criteria.map(item => ({ criterionId: item.id, status: 'failed', evidenceRefs: [] })) }),
    handlers: { build: { execute({ task, context }) { calls++; return result(task, context); },
      repair({ task }) { return { input: task.input }; } } }
  });
  await runtime.create(goal([task('draft'), task('delivery', ['draft'])]));
  const report = await runtime.execute('owner-test', 'goal-test');
  assert.equal(calls, 1);
  assert.equal(report.run.tasks.draft.status, 'needs_revision');
  assert.equal(report.run.tasks.delivery.status, 'pending');
  await assert.rejects(() => runtime.resume('owner-test', 'goal-test', { updates: [{ taskId: 'draft', input: { value: 1 } }] }),
    { code: 'GOAL_RETRY_CONTEXT_UNCHANGED' });
});

test('development scope does not dispatch a deployment action', async () => {
  let calls = 0;
  const runtime = new GoalRuntime({ clock, review, handlers: { deploy: {
    execute({ task, context }) { calls++; return result(task, context); }
  } } });
  await runtime.create(goal([task('release', [], { action: 'deploy' })]));
  const report = await runtime.execute('owner-test', 'goal-test');
  assert.equal(report.run.tasks.release.status, 'waiting_decision');
  assert.equal(calls, 0);
  await assert.rejects(() => runtime.resume('owner-test', 'goal-test', { allowedActions: ['deploy'], updates: [{ taskId: 'release' }] }),
    { code: 'SCOPE_AUTHORIZATION_REFERENCE_REQUIRED' });
  const updated = await runtime.resume('owner-test', 'goal-test', { allowedActions: ['build', 'deploy'],
    authorizationRef: 'user:explicit-synthetic-authorization', updates: [{ taskId: 'release' }] });
  assert.equal(updated.summary.status, 'completed');
  assert.equal(calls, 1);
});

test('unknown protected effect uses readback without redispatch', async () => {
  let sends = 0, reads = 0;
  const runtime = new GoalRuntime({ clock, review, handlers: { build: { protected: true,
    execute() { sends++; throw Object.assign(new Error('receipt lost'), { code: 'RECEIPT_UNKNOWN' }); },
    reconcile({ task, context }) { reads++; return result(task, context); }
  } } });
  await runtime.create(goal([task('effect', [], { effect: 'protected' })]));
  const first = await runtime.execute('owner-test', 'goal-test');
  assert.equal(first.run.tasks.effect.status, 'unknown');
  await runtime.execute('owner-test', 'goal-test');
  assert.equal(sends, 1);
  await assert.rejects(() => runtime.resume('owner-test', 'goal-test', { updates: [{ taskId: 'effect', input: { value: 2 } }] }),
    { code: 'GOAL_RESUME_REQUIRES_RECONCILIATION' });
  const final = await runtime.reconcile('owner-test', 'goal-test', 'effect');
  assert.equal(final.summary.status, 'completed');
  assert.equal(sends, 1);
  assert.equal(reads, 1);
});

test('a protected task cannot use an unguarded handler', async () => {
  let sends = 0;
  const runtime = new GoalRuntime({ clock, review, handlers: { build: { execute() { sends++; } } } });
  await runtime.create(goal([task('effect', [], { effect: 'protected' })]));
  const report = await runtime.execute('owner-test', 'goal-test');
  assert.equal(sends, 0);
  assert.equal(report.run.tasks.effect.failure.code, 'PROTECTED_HANDLER_REQUIRED');
});

test('a protected handler cannot be mislabeled as a local task', async () => {
  let sends = 0;
  const runtime = new GoalRuntime({ clock, review, handlers: { build: { protected: true, execute() { sends++; } } } });
  await runtime.create(goal([task('effect')]));
  const report = await runtime.execute('owner-test', 'goal-test');
  assert.equal(sends, 0);
  assert.equal(report.run.tasks.effect.failure.code, 'TASK_EFFECT_CLASSIFICATION_MISMATCH');
});

test('reconciled predecessor automatically releases its downstream work', async () => {
  const calls = [];
  const runtime = new GoalRuntime({ clock, review, handlers: {
    effect: { protected: true, execute() { calls.push('effect'); throw new Error('connection lost'); },
      reconcile({ task, context }) { calls.push('readback'); return result(task, context); } },
    build: { execute({ task, context }) { calls.push('downstream'); return result(task, context); } }
  } });
  await runtime.create(goal([task('first', [], { action: 'effect', effect: 'protected' }), task('last', ['first'])],
    { allowedActions: ['effect', 'build'] }));
  await runtime.execute('owner-test', 'goal-test');
  const final = await runtime.reconcile('owner-test', 'goal-test', 'first');
  assert.equal(final.summary.status, 'completed');
  assert.deepEqual(calls, ['effect', 'readback', 'downstream']);
});

test('interrupted running state becomes unknown and does not silently resume', async () => {
  const store = new InMemoryRunStore();
  let calls = 0;
  const runtime = new GoalRuntime({ store, clock, review, handlers: { build: { execute() { calls++; } } } });
  const run = await runtime.create(goal([task('interrupted')]));
  run.tasks.interrupted.status = 'running';
  run.tasks.interrupted.attempts = 1;
  run.tasks.interrupted.fingerprint = fingerprint({ input: { value: 1 }, environmentRef: 'fixture-v1' });
  run.revision++;
  await store.save(run, 0);
  const report = await runtime.execute('owner-test', 'goal-test');
  assert.equal(report.run.tasks.interrupted.status, 'unknown');
  assert.equal(calls, 0);
});

test('cancellation stops future work and retains settled results', async () => {
  const controller = new AbortController();
  const calls = [];
  const runtime = new GoalRuntime({ clock, review, maxConcurrency: 1, handlers: { build: {
    execute({ task, context }) { calls.push(task.id); controller.abort(); return result(task, context); }
  } } });
  await runtime.create(goal([task('first'), task('later', ['first'])]));
  const report = await runtime.execute('owner-test', 'goal-test', { signal: controller.signal });
  assert.equal(report.run.status, 'cancelled');
  assert.equal(report.run.tasks.first.status, 'verified');
  assert.equal(report.run.tasks.later.status, 'cancelled');
  assert.deepEqual(calls, ['first']);
});

test('two calls cannot dispatch the same running goal', async () => {
  let release, started;
  const gate = new Promise(resolve => { release = resolve; });
  const ready = new Promise(resolve => { started = resolve; });
  let calls = 0;
  const runtime = new GoalRuntime({ clock, review, handlers: { build: { async execute({ task, context }) {
    calls++; started(); await gate; return result(task, context);
  } } } });
  await runtime.create(goal([task('work')]));
  const active = runtime.execute('owner-test', 'goal-test');
  await ready;
  await assert.rejects(() => runtime.execute('owner-test', 'goal-test'), { code: 'GOAL_ALREADY_RUNNING' });
  release();
  assert.equal((await active).summary.status, 'completed');
  assert.equal(calls, 1);
});

test('verifier opinion without execution evidence cannot complete the goal', async () => {
  const runtime = new GoalRuntime({ clock, review, handlers: { build: { execute() {
    return { output: 'looks good', artifacts: [], evidence: [] };
  } } } });
  await runtime.create(goal([task('work')]));
  const report = await runtime.execute('owner-test', 'goal-test');
  assert.notEqual(report.summary.status, 'completed');
  assert.equal(report.run.tasks.work.status, 'unknown');
});
