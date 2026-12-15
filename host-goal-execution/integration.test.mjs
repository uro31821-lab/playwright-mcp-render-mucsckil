import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runLocalDemo } from './demo.mjs';
import { FileRunStore } from './store.mjs';
import { GoalRuntime } from './runtime.mjs';

test('real source → parallel products → checked deliverable survives runtime reconstruction', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'jh-goal-e2e-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const first = await runLocalDemo(directory);
  assert.equal(first.summary.status, 'completed');
  assert.equal(first.summary.allTasksCompleted, true);
  assert.equal(first.metrics.verifiedTasks, 4);
  assert.equal(first.metrics.peerReplies, 0, 'local parallel tasks are not invented peer model work');
  const body = await readFile(first.deliverable, 'utf8');
  assert.match(body, /Source lines: 4/);
  assert.match(body, /# Completion/);
  const before = (await stat(first.deliverable)).mtimeMs;
  const second = await runLocalDemo(directory);
  assert.equal(second.metrics.verifiedTasks, 4);
  assert.equal((await stat(first.deliverable)).mtimeMs, before, 'completed effects are not replayed');
  const fresh = new GoalRuntime({ store: new FileRunStore(join(directory, 'state')) });
  const persisted = await fresh.inspect('demo-owner', 'local-demo');
  assert.equal(persisted.summary.status, 'completed');
  assert.equal(persisted.run.tasks.deliver.attempts, 1);
  assert.equal(persisted.background.active, false);
});

test('server processing alone cannot satisfy a required phone display criterion', async () => {
  let calls = 0;
  const runtime = new GoalRuntime({
    handlers: { process: { execute({ task, context }) {
      calls++;
      return { output: 'processing done', artifacts: [], evidence: [{ criterionId: 'processed', kind: 'test',
        ref: 'test:actual-processing-result', taskId: task.id, goalId: context.goalId,
        attempt: context.attempt, fingerprint: context.fingerprint }] };
    } } },
    review: () => ({ checks: [
      { criterionId: 'processed', status: 'passed', evidenceRefs: ['test:actual-processing-result'] },
      { criterionId: 'phone-display', status: 'unknown', evidenceRefs: [], note: 'Device readback not supplied' }
    ] })
  });
  await runtime.create({ goalId: 'display-goal', ownerScope: 'owner-example', threadId: 'thread-example',
    request: 'Process input and show the result on the phone', constraints: [], allowedActions: ['process'],
    tasks: [{ id: 'end-to-end', role: 'development', action: 'process', dependsOn: [], input: {},
      environmentRef: 'development-only', effect: 'none', required: true }],
    criteria: [
      { id: 'processed', taskId: 'end-to-end', description: 'Processing verified', kind: 'test', required: true },
      { id: 'phone-display', taskId: 'end-to-end', description: 'The actual phone displays the result', kind: 'readback', required: true }
    ] });
  const report = await runtime.execute('owner-example', 'display-goal');
  assert.equal(calls, 1);
  assert.notEqual(report.summary.status, 'completed');
  assert.equal(report.run.tasks['end-to-end'].status, 'unknown');
  assert.ok(report.summary.unmetCriteria.some(item => item.id === 'phone-display'));
});
