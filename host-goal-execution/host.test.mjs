import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGoalHost } from './host.mjs';
import { createJHGoalAdapter } from './jh-adapter.mjs';
import { GoalRuntime } from './runtime.mjs';

const trusted = () => ({ ownerScope: 'owner-fixture', threadId: 'thread-fixture',
  goalId: 'goal-fixture', allowedActions: ['prepare'] });
const request = () => ({ mode: 'goal', request: 'Create a readable report' });

function plan() {
  return {
    tasks: [{ id: 'prepare', role: 'development', action: 'prepare', input: { text: 'usable report\n' },
      environmentRef: 'local-fixture-v1', effect: 'none' }],
    criteria: [{ id: 'readable', taskId: 'prepare', kind: 'artifact', description: 'The created file is readable' }],
  };
}

async function fixture(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'jh-goal-host-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'report.txt');
  const counters = { planned: 0, executed: 0, reviewed: 0, direct: 0, reconciled: 0 };
  let actualInput;
  const resultFor = (task, context) => ({ output: { file }, artifacts: [{ ref: file }], evidence: [{
    criterionId: 'readable', kind: 'artifact', ref: file, goalId: context.goalId,
    taskId: task.id, attempt: context.attempt, fingerprint: context.fingerprint,
  }] });
  const adapter = createJHGoalAdapter({
    planner: async input => { counters.planned++; actualInput = input; return options.plan?.() ?? plan(); },
    answerDirect: async ({ request: question }) => { counters.direct++; return { text: `Answer: ${question}` }; },
  });
  const handler = {
    execute: async ({ task, context }) => {
      counters.executed++;
      await writeFile(file, task.input.text);
      if (options.unknown) return { ...resultFor(task, context), status: 'unknown' };
      return resultFor(task, context);
    },
    reconcile: async ({ task, context }) => { counters.reconciled++; return resultFor(task, context); },
  };
  const runtime = new GoalRuntime({
    handlers: { prepare: handler },
    review: async ({ result, criteria }) => {
      counters.reviewed++;
      const content = await readFile(result.artifacts[0].ref, 'utf8');
      return { checks: criteria.map(criterion => ({ criterionId: criterion.id,
        status: content === 'usable report\n' ? 'passed' : 'failed', evidenceRefs: [file] })) };
    },
  });
  return { host: createGoalHost({ adapter, runtime }), adapter, runtime, counters, file, actualInput: () => actualInput };
}

test('actual host starts adapter planning, runtime execution, file creation, and independent read verification', async t => {
  const { host, counters, file, actualInput } = await fixture(t);
  const report = await host.start(request(), trusted());
  assert.equal(report.summary.status, 'completed');
  assert.equal(report.summary.allTasksCompleted, true);
  assert.deepEqual(counters, { planned: 1, executed: 1, reviewed: 1, direct: 0, reconciled: 0 });
  assert.equal(await readFile(file, 'utf8'), 'usable report\n');
  assert.equal(actualInput().identity.threadId, trusted().threadId);
  assert.deepEqual(actualInput().allowedActions, ['prepare']);
  assert.equal((await host.status(trusted())).run.goal.ownerScope, trusted().ownerScope);
});

test('direct mode answers without a goal, planner invocation, or executor invocation', async t => {
  const { host, counters, runtime } = await fixture(t);
  const directTrust = { ownerScope: 'owner-fixture', threadId: 'thread-fixture' };
  const result = await host.start({ mode: 'direct', request: 'What is next?' }, directTrust);
  assert.equal(result.mode, 'direct');
  assert.equal(result.goal, null);
  assert.equal(result.executionStarted, false);
  assert.equal(result.backgroundScheduled, false);
  assert.equal(result.answer.text, 'Answer: What is next?');
  assert.deepEqual(counters, { planned: 0, executed: 0, reviewed: 0, direct: 1, reconciled: 0 });
  await assert.rejects(runtime.inspect('owner-fixture', 'goal-fixture'), { code: 'GOAL_NOT_FOUND' });
});

test('duplicate starts refuse to re-plan, overwrite, or replay an existing goal', async t => {
  const { host, counters } = await fixture(t);
  await host.start(request(), trusted());
  await assert.rejects(host.start({ ...request(), request: 'A changed scope' }, trusted()), { code: 'GOAL_ALREADY_EXISTS' });
  assert.equal(counters.planned, 1);
  assert.equal(counters.executed, 1);
  assert.equal((await host.status(trusted())).run.goal.request, request().request);
});

test('continue reuses the stored plan and does not execute already verified tasks again', async t => {
  const { host, counters } = await fixture(t);
  await host.start(request(), trusted());
  const continued = await host.continue(trusted());
  assert.equal(continued.summary.status, 'completed');
  assert.equal(counters.planned, 1);
  assert.equal(counters.executed, 1);
});

test('the same owner and goal ID in another thread cannot read or mutate the existing run', async t => {
  const { host, counters } = await fixture(t);
  await host.start(request(), trusted());
  const foreign = { ...trusted(), threadId: 'other-thread' };
  for (const operation of [
    () => host.status(foreign), () => host.continue(foreign),
    () => host.resume({ updates: [] }, foreign), () => host.reconcile('prepare', foreign),
    () => host.start(request(), foreign),
  ]) await assert.rejects(operation(), { code: 'GOAL_HOST_SCOPE_MISMATCH' });
  await assert.rejects(host.status({ ...trusted(), ownerScope: 'other-owner' }), { code: 'GOAL_NOT_FOUND' });
  assert.equal(counters.executed, 1);
  assert.equal(counters.planned, 1);
});

test('supplied request ownership cannot override the trusted host context', async t => {
  const { host, counters } = await fixture(t);
  for (const key of ['ownerScope', 'threadId', 'goalId']) {
    await assert.rejects(host.start({ ...request(), [key]: 'foreign' }, trusted()), { code: 'GOAL_HOST_SCOPE_MISMATCH' });
  }
  assert.equal(counters.planned, 0);
  assert.equal(counters.executed, 0);
});

test('resume changes input for a failed review and continues using the same plan', async t => {
  const { host, counters } = await fixture(t, { plan: () => {
    const value = plan(); value.tasks[0].input.text = 'incomplete\n'; return value;
  } });
  assert.equal((await host.start(request(), trusted())).summary.status, 'needs_revision');
  const result = await host.resume({ updates: [{ taskId: 'prepare', input: { text: 'usable report\n' } }] }, trusted());
  assert.equal(result.summary.status, 'completed');
  assert.equal(counters.planned, 1);
  assert.equal(counters.executed, 2);
});

test('resume cannot expand allowed actions or invent authorization references outside trusted host context', async t => {
  const { host, counters } = await fixture(t);
  const initiallyUnapproved = { ...trusted(), allowedActions: [] };
  assert.equal((await host.start(request(), initiallyUnapproved)).summary.status, 'waiting_decision');
  const changes = { updates: [{ taskId: 'prepare' }], allowedActions: ['prepare'], authorizationRef: 'authorization:fixture' };
  await assert.rejects(host.resume(changes, initiallyUnapproved), { code: 'GOAL_HOST_ACTION_SCOPE_MISMATCH' });
  await assert.rejects(host.resume(changes, trusted()), { code: 'GOAL_HOST_AUTHORIZATION_MISMATCH' });
  const authorized = { ...trusted(), authorizationRef: 'authorization:fixture' };
  assert.equal((await host.resume(changes, authorized)).summary.status, 'completed');
  assert.equal(counters.planned, 1);
  assert.equal(counters.executed, 1);
});

test('unknown outcomes are reconciled by readback without dispatching the original handler again', async t => {
  const { host, counters } = await fixture(t, { unknown: true });
  assert.equal((await host.start(request(), trusted())).summary.status, 'unknown');
  assert.equal((await host.continue(trusted())).summary.status, 'unknown');
  const report = await host.reconcile('prepare', trusted());
  assert.equal(report.summary.status, 'completed');
  assert.equal(counters.executed, 1);
  assert.equal(counters.reconciled, 1);
  assert.equal(counters.planned, 1);
});

test('a prepared plan with altered scope is rejected before runtime creation or dispatch', async t => {
  const { adapter, runtime, counters } = await fixture(t);
  const poisoned = { prepare: async (input, context) => {
    const prepared = await adapter.prepare(input, context);
    prepared.goal.threadId = 'foreign-thread';
    return prepared;
  } };
  const host = createGoalHost({ adapter: poisoned, runtime });
  await assert.rejects(host.start(request(), trusted()), { code: 'GOAL_HOST_SCOPE_MISMATCH' });
  assert.equal(counters.executed, 0);
  await assert.rejects(runtime.inspect(trusted().ownerScope, trusted().goalId), { code: 'GOAL_NOT_FOUND' });
});

test('unsupported criterion kinds fail before the real handler can produce an effect', async t => {
  const { host, counters } = await fixture(t, { plan: () => {
    const value = plan(); value.criteria[0].kind = 'unsupported'; return value;
  } });
  await assert.rejects(host.start(request(), trusted()), /artifact, test, readback, or observation/);
  assert.equal(counters.executed, 0);
});

test('the host has no startup effects and rejects missing capabilities or identities', async t => {
  assert.throws(() => createGoalHost(), { code: 'GOAL_HOST_ADAPTER_REQUIRED' });
  assert.throws(() => createGoalHost({ adapter: { prepare() {} } }), { code: 'GOAL_HOST_RUNTIME_REQUIRED' });
  const { host, counters } = await fixture(t);
  assert.deepEqual(counters, { planned: 0, executed: 0, reviewed: 0, direct: 0, reconciled: 0 });
  for (const key of ['ownerScope', 'threadId', 'goalId']) {
    const context = trusted(); delete context[key];
    await assert.rejects(host.start(request(), context), { code: 'GOAL_HOST_SCOPE_REQUIRED' });
  }
});
