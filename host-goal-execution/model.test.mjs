import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeGoal, fingerprint, createRun, readyTasks, summarizeRun } from './model.mjs';

const AT = '2026-12-14T10:00:00.000Z';

function goal() {
  return {
    goalId: 'goal-synthetic', ownerScope: 'test-owner', threadId: 'test-thread',
    request: 'Prepare a readable synthetic report', allowedActions: ['prepare', 'verify'],
    tasks: [{ id: 'prepare', role: 'development', action: 'prepare', environmentRef: 'local-fixture-v1' }],
    criteria: [{ id: 'report-readable', taskId: 'prepare', description: 'The generated report is readable', kind: 'artifact' }],
  };
}

function appendTask(value, id, { dependsOn = [], required = true, effect = 'none' } = {}) {
  value.tasks.push({ id, role: 'reviewer', action: 'verify', dependsOn, required, effect, environmentRef: 'local-fixture-v1' });
  value.criteria.push({ id: `${id}-checked`, taskId: id, description: 'The real output passes its check', kind: 'test', required });
  return value;
}

function verify(run, id) {
  run.tasks[id].status = 'verified';
  run.tasks[id].review = {
    status: 'verified',
    checks: run.goal.criteria.filter(criterion => criterion.taskId === id)
      .map(criterion => ({ criterionId: criterion.id, status: 'passed', evidenceRefs: [`fixture:${id}`] })),
  };
}

test('normalization supplies operational defaults without inventing references or changing ownership', () => {
  const input = goal();
  input.tasks[0].input = { nested: { amount: 3 } };
  const normalized = normalizeGoal(input);
  assert.deepEqual(normalized.constraints, []);
  assert.deepEqual(normalized.tasks[0].dependsOn, []);
  assert.equal(normalized.tasks[0].required, true);
  assert.equal(normalized.tasks[0].effect, 'none');
  assert.equal(normalized.criteria[0].required, true);
  assert.equal(normalized.ownerScope, input.ownerScope);
  assert.equal(normalized.threadId, input.threadId);
  assert.equal(Object.hasOwn(normalized.tasks[0], 'inputRef'), false);
  normalized.tasks[0].input.nested.amount = 9;
  assert.equal(input.tasks[0].input.nested.amount, 3);
});

test('missing ownership, caller action scope, and environment references fail explicitly', () => {
  for (const field of ['goalId', 'ownerScope', 'threadId', 'request', 'allowedActions']) {
    const input = goal();
    delete input[field];
    assert.throws(() => normalizeGoal(input), TypeError, field);
  }
  const input = goal();
  delete input.tasks[0].environmentRef;
  assert.throws(() => normalizeGoal(input), /environmentRef/);
});

test('unsupported planner ownership or input-reference fields are rejected', () => {
  const input = goal();
  input.tasks[0].ownerScope = 'someone-else';
  assert.throws(() => normalizeGoal(input), /ownerScope.*supported field/);
  delete input.tasks[0].ownerScope;
  input.tasks[0].inputRef = 'guessed-reference';
  assert.throws(() => normalizeGoal(input), /inputRef.*supported field/);
});

test('normalization does not extend trusted allowedActions to authorize a planned action', () => {
  const input = goal();
  input.allowedActions = [];
  input.tasks[0].action = 'publish';
  input.tasks[0].effect = 'protected';
  const result = normalizeGoal(input);
  assert.deepEqual(result.allowedActions, []);
  assert.equal(result.tasks[0].action, 'publish');
  assert.equal(result.tasks[0].effect, 'protected');
});

test('IDs and action/role tokens are bounded and safe as lookup keys', () => {
  for (const id of ['', 'has space', '__proto__', 'constructor', 'prototype', 'a'.repeat(129)]) {
    const input = goal();
    input.tasks[0].id = id;
    input.criteria[0].taskId = id;
    assert.throws(() => normalizeGoal(input), TypeError, id);
  }
  for (const field of ['action', 'role']) {
    const input = goal();
    input.tasks[0][field] = 'not a token';
    assert.throws(() => normalizeGoal(input), TypeError);
  }
});

test('task and criterion IDs must be independently unique', () => {
  const taskDuplicate = goal();
  taskDuplicate.tasks.push({ ...taskDuplicate.tasks[0] });
  assert.throws(() => normalizeGoal(taskDuplicate), /duplicates a task ID/);
  const criterionDuplicate = goal();
  criterionDuplicate.criteria.push({ ...criterionDuplicate.criteria[0] });
  assert.throws(() => normalizeGoal(criterionDuplicate), /duplicates a criterion ID/);
});

test('dependency references reject missing targets, self-reference, and duplicates', () => {
  for (const dependencies of [['missing'], ['prepare'], ['missing', 'missing']]) {
    const input = goal();
    input.tasks[0].dependsOn = dependencies;
    assert.throws(() => normalizeGoal(input), /dependsOn/);
  }
});

test('cycles are rejected even in disconnected optional task branches', () => {
  const input = appendTask(appendTask(goal(), 'extra-a', { required: false }), 'extra-b', { required: false });
  input.tasks[1].dependsOn = ['extra-b'];
  input.tasks[2].dependsOn = ['extra-a'];
  assert.throws(() => normalizeGoal(input), /cycle/);
});

test('a diamond graph is valid without changing the specified task order', () => {
  const input = appendTask(appendTask(appendTask(goal(), 'left', { dependsOn: ['prepare'] }),
    'right', { dependsOn: ['prepare'] }), 'join', { dependsOn: ['left', 'right'] });
  assert.deepEqual(normalizeGoal(input).tasks.map(task => task.id), ['prepare', 'left', 'right', 'join']);
});

test('every required task needs a required criterion, and all criterion task references resolve', () => {
  const input = goal();
  input.criteria[0].required = false;
  assert.throws(() => normalizeGoal(input), /required criterion/);
  input.criteria[0].required = true;
  input.criteria[0].taskId = 'missing';
  assert.throws(() => normalizeGoal(input), /unknown task/);
  input.criteria = [];
  assert.throws(() => normalizeGoal(input), /at least one criterion/);
});

test('an empty or optional-only goal cannot report vacuous success', () => {
  const input = goal();
  input.tasks = [];
  assert.throws(() => normalizeGoal(input), /at least one task/);
  const optional = goal();
  optional.tasks[0].required = false;
  assert.throws(() => normalizeGoal(optional), /at least one required task/);
});

test('unsupported criterion kinds are rejected before any executor can run', () => {
  const input = goal();
  input.criteria[0].kind = 'unsupported';
  assert.throws(() => normalizeGoal(input), /artifact, test, readback, or observation/);
  for (const kind of ['artifact', 'test', 'readback', 'observation']) {
    input.criteria[0].kind = kind;
    assert.equal(normalizeGoal(input).criteria[0].kind, kind);
  }
});

test('null collections and invalid booleans, inputs, or effect classifications are not coerced', () => {
  for (const mutate of [
    input => { input.constraints = null; },
    input => { input.tasks[0].dependsOn = null; },
    input => { input.tasks[0].required = 'true'; },
    input => { input.criteria[0].required = 1; },
    input => { input.tasks[0].input = []; },
    input => { input.tasks[0].input = null; },
    input => { input.tasks[0].effect = 'write'; },
  ]) {
    const input = goal();
    mutate(input);
    assert.throws(() => normalizeGoal(input), TypeError);
  }
});

test('non-JSON numbers, classes, functions, undefined, BigInt, and sparse arrays are rejected', () => {
  for (const bad of [NaN, Infinity, undefined, () => 1, 1n, new Date(AT), [, 1]]) {
    const input = goal();
    input.tasks[0].input = { bad };
    assert.throws(() => normalizeGoal(input), TypeError);
  }
  const cyclic = {};
  cyclic.self = cyclic;
  assert.throws(() => fingerprint(cyclic), /cycles/);
});

test('input validation never invokes an accessor or toJSON', () => {
  let calls = 0;
  const input = goal();
  Object.defineProperty(input, 'request', { enumerable: true, get() { calls += 1; return 'unexpected'; } });
  assert.throws(() => normalizeGoal(input), /enumerable value/);
  assert.equal(calls, 0);
  const transformable = { toJSON() { calls += 1; return 'unexpected'; } };
  assert.throws(() => fingerprint(transformable), /JSON values only/);
  assert.equal(calls, 0);
});

test('invisible or extra JSON properties cannot evade the fingerprint', () => {
  const symbol = { [Symbol('hidden')]: 1 };
  assert.throws(() => fingerprint(symbol), /symbol/);
  const hidden = Object.defineProperty({}, 'hidden', { value: 1 });
  assert.throws(() => fingerprint(hidden), /enumerable value/);
  const array = [1];
  array.extra = 2;
  assert.throws(() => fingerprint(array), /extra properties/);
});

test('lower limits are enforced and cannot be raised by the caller', () => {
  const input = appendTask(goal(), 'second');
  assert.throws(() => normalizeGoal(input, { maxTasks: 1 }), /at most 1 entries/);
  assert.throws(() => normalizeGoal(input, { maxCriteria: 1 }), /at most 1 entries/);
  assert.throws(() => normalizeGoal(input, { maxJsonBytes: 100 }), /byte limit/);
  assert.throws(() => normalizeGoal(input, { maxDepth: 2 }), /depth limit/);
  assert.throws(() => normalizeGoal(input, { maxTasks: 129 }), /from 1 to 128/);
  assert.throws(() => normalizeGoal(input, { maxTasks: 0 }), /from 1 to 128/);
  assert.throws(() => normalizeGoal(input, { unrelated: 1 }), /unsupported limit/);
  assert.throws(() => normalizeGoal(input, { maxTasks: 1.1 }), /integer/);
});

test('canonical fingerprints ignore object key order but retain arrays, values, and environment changes', () => {
  assert.equal(fingerprint({ z: { b: 2, a: 1 }, a: [1, 2] }), fingerprint({ a: [1, 2], z: { a: 1, b: 2 } }));
  assert.notEqual(fingerprint([1, 2]), fingerprint([2, 1]));
  assert.notEqual(fingerprint({ input: 1, environmentRef: 'v1' }), fingerprint({ input: 1, environmentRef: 'v2' }));
  assert.equal(fingerprint({}), '44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a');
  assert.match(fingerprint(goal()), /^[0-9a-f]{64}$/);
});

test('createRun initializes independent task state and preserves caller-supplied time', () => {
  const input = appendTask(goal(), 'second');
  const run = createRun(input, AT);
  assert.equal(run.schema, 'jh.goal-run.v1');
  assert.equal(run.revision, 0);
  assert.equal(run.status, 'pending');
  assert.equal(run.createdAt, AT);
  assert.equal(run.updatedAt, AT);
  assert.deepEqual(run.events, []);
  assert.deepEqual(run.tasks.prepare, {
    status: 'pending', attempts: 0, fingerprint: null, result: null, review: null, failure: null,
  });
  run.tasks.prepare.attempts = 1;
  assert.equal(run.tasks.second.attempts, 0);
  assert.equal(Object.hasOwn(input.tasks[0], 'dependsOn'), false);
  assert.throws(() => createRun(input, undefined), /ISO timestamp/);
  assert.throws(() => createRun(input, '2026-12-14'), /ISO timestamp/);
});

test('readyTasks releases independent work immediately and joins only after all dependencies verify', () => {
  const input = appendTask(appendTask(goal(), 'independent'), 'join', { dependsOn: ['prepare', 'independent'] });
  const run = createRun(input, AT);
  assert.deepEqual(readyTasks(run).map(task => task.id), ['prepare', 'independent']);
  verify(run, 'prepare');
  run.tasks.independent.status = 'running';
  assert.deepEqual(readyTasks(run), []);
  verify(run, 'independent');
  assert.deepEqual(readyTasks(run).map(task => task.id), ['join']);
  assert.equal(run.tasks.join.status, 'pending');
});

test('needs_revision, unknown, failed, or cancelled dependencies never release dependent work', () => {
  for (const status of ['needs_revision', 'unknown', 'failed', 'cancelled', 'verifying']) {
    const run = createRun(appendTask(goal(), 'dependent', { dependsOn: ['prepare'] }), AT);
    run.tasks.prepare.status = status;
    assert.deepEqual(readyTasks(run), []);
  }
  const cancelled = createRun(goal(), AT);
  cancelled.status = 'cancelled';
  assert.deepEqual(readyTasks(cancelled), []);
});

test('run queries reject missing, foreign, or unsupported task states', () => {
  for (const mutate of [
    run => { delete run.tasks.prepare; },
    run => { run.tasks.foreign = { status: 'verified' }; },
    run => { run.tasks.prepare.status = 'invented-success'; },
    run => { run.schema = 'unrelated'; },
  ]) {
    const run = createRun(goal(), AT);
    mutate(run);
    assert.throws(() => readyTasks(run), TypeError);
    assert.throws(() => summarizeRun(run), TypeError);
  }
});

test('summary reports blocked dependencies and does not mutate a pending run', () => {
  const run = createRun(appendTask(goal(), 'dependent', { dependsOn: ['prepare'] }), AT);
  const before = structuredClone(run);
  const summary = summarizeRun(run);
  assert.equal(summary.status, 'pending');
  assert.equal(summary.counts.pending, 2);
  assert.equal(summary.totalTasks, 2);
  assert.equal(summary.requiredTasks, 2);
  assert.equal(summary.verifiedRequiredTasks, 0);
  assert.deepEqual(summary.blockedTasks, ['dependent']);
  assert.equal(summary.unmetCriteria.length, 2);
  assert.deepEqual(run, before);
});

test('completion requires required verification checks, not task status or reviewer endorsement alone', () => {
  const run = createRun(goal(), AT);
  run.tasks.prepare.status = 'verified';
  run.tasks.prepare.review = { status: 'verified', checks: [] };
  assert.equal(summarizeRun(run).status, 'blocked');
  assert.equal(summarizeRun(run).allTasksCompleted, false);
  assert.equal(summarizeRun(run).unmetCriteria[0].status, 'unknown');
  verify(run, 'prepare');
  assert.equal(summarizeRun(run).status, 'completed');
  assert.equal(summarizeRun(run).allTasksCompleted, true);
  assert.deepEqual(summarizeRun(run).unmetCriteria, []);
  run.tasks.prepare.review.checks.push({ criterionId: 'report-readable', status: 'passed' });
  assert.equal(summarizeRun(run).status, 'blocked');
});

test('a required result can complete while optional work is explicitly still unresolved', () => {
  const input = appendTask(goal(), 'optional', { required: false });
  const run = createRun(input, AT);
  verify(run, 'prepare');
  run.tasks.optional.status = 'unknown';
  const summary = summarizeRun(run);
  assert.equal(summary.status, 'completed');
  assert.equal(summary.allTasksCompleted, false);
  assert.deepEqual(summary.unresolvedOptionalTasks, ['optional']);
  assert.equal(summary.counts.unknown, 1);
  assert.equal(summary.unmetCriteria[0].taskId, 'optional');
});

test('summary surfaces actionable unresolved statuses without claiming all work finished', () => {
  for (const [taskStatus, expected] of [
    ['running', 'running'], ['verifying', 'running'], ['needs_revision', 'needs_revision'],
    ['failed', 'failed'], ['waiting_decision', 'waiting_decision'], ['unknown', 'unknown'], ['cancelled', 'cancelled'],
  ]) {
    const run = createRun(goal(), AT);
    run.tasks.prepare.status = taskStatus;
    assert.equal(summarizeRun(run).status, expected);
    assert.equal(summarizeRun(run).allTasksCompleted, false);
  }
});
