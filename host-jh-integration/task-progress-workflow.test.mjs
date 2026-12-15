import test from 'node:test';
import assert from 'node:assert/strict';
import { createTaskProgressWorkflow } from './task-progress-workflow.mjs';

function fixture() {
  let source = { fileId: 'synthetic-tasks', version: 6, state: { revision: 10, tasks: {
    'synthetic-task': { id: 'synthetic-task', label: 'Synthetic development work', goal: 'Complete the approved work',
      status: 'active', currentStep: 'Source implemented', nextStep: 'Verify application', conditionRevision: 0,
      completedSteps: [{ id: 'source', label: 'Source checked', valid: true, evidenceRefs: ['test:source'] }], reviewStepIds: [] }
  } } };
  const context = { goalId: 'synthetic-goal', ownerScope: 'synthetic-owner', threadId: 'synthetic-thread',
    attempt: 1, fingerprint: 'a'.repeat(64) };
  let stored = { fileId: 'synthetic-run', version: 4, state: { run: {
    goal: { goalId: context.goalId, ownerScope: context.ownerScope, threadId: context.threadId }, tasks: {}
  } } };
  const workflow = createTaskProgressWorkflow({ provider: { read: async () => structuredClone(source) },
    readRunRecord: async () => structuredClone(stored), taskId: 'synthetic-task', runFileId: 'synthetic-run' });
  return { workflow, context, source, stored,
    async prepare() {
      const plan = await workflow.planner({ allowedActions: [workflow.action] });
      const task = plan.tasks[0];
      const result = await workflow.handlers[workflow.action].execute({ task, context });
      stored.state.run.tasks[task.id] = { attempts: 1, fingerprint: context.fingerprint,
        status: 'verifying', result: structuredClone(result) };
      return { task, result, context, criteria: plan.criteria };
    }
  };
}

test('current work report uses real source fields without completing its parent', async () => {
  const f = fixture(), args = await f.prepare(), result = await f.workflow.review(args);
  assert.equal(result.checks.length, 2);
  assert.ok(result.checks.every(check => check.status === 'passed'));
  assert.equal(args.result.output.status, 'active');
  assert.match(args.result.output.markdown, /Source implemented/);
  assert.equal(f.source.state.tasks['synthetic-task'].status, 'active');
});

test('changed current task is not accepted as the same report source', async () => {
  const f = fixture(), args = await f.prepare();
  f.source.state.tasks['synthetic-task'].nextStep = 'A changed instruction';
  const result = await f.workflow.review(args);
  assert.equal(result.checks.find(row => row.criterionId === 'current-source').status, 'failed');
});

test('artifact reference without matching saved attempt does not verify', async () => {
  const f = fixture(), args = await f.prepare();
  f.stored.state.run.tasks[args.task.id].attempts = 2;
  const result = await f.workflow.review(args);
  assert.equal(result.checks.find(row => row.criterionId === 'saved-report').status, 'failed');
});

test('unsupported action cannot be planned and a stale source is not executed', async () => {
  const f = fixture();
  await assert.rejects(f.workflow.planner({ allowedActions: [] }), { code: 'PROGRESS_ACTION_OUTSIDE_SCOPE' });
  const plan = await f.workflow.planner({ allowedActions: [f.workflow.action] });
  f.source.version++;
  await assert.rejects(f.workflow.handlers[f.workflow.action].execute({ task: plan.tasks[0], context: f.context }),
    { code: 'PROGRESS_SOURCE_CHANGED' });
});
