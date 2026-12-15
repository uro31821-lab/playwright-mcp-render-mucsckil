import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyTaskResult, failureFingerprint, canRetry, summarizeMetrics, backgroundStatus } from './verification.mjs';

const task = { id: 'prepare', role: 'development', action: 'prepare', effect: 'none' };
const context = { goalId: 'goal-one', ownerScope: 'owner-one', threadId: 'thread-one', attempt: 1, fingerprint: 'a'.repeat(64) };
const criterion = { id: 'usable', taskId: task.id, description: 'Read the actual deliverable', kind: 'artifact', required: true };
function resultFor(ref = 'artifact:prepared') {
  return { output: { title: 'Prepared' }, artifacts: [{ ref }], evidence: [{
    criterionId: criterion.id, kind: criterion.kind, ref,
    goalId: context.goalId, taskId: task.id, attempt: context.attempt, fingerprint: context.fingerprint
  }] };
}
function pass(ref = 'artifact:prepared') {
  return { checks: [{ criterionId: criterion.id, status: 'passed', evidenceRefs: [ref] }] };
}

test('an independent verifier reads a real deliverable before artifact completion', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'jh-goal-verification-'));
  try {
    const file = join(directory, 'prepared.txt');
    await writeFile(file, 'usable result\n');
    const result = resultFor(file);
    let actualReads = 0;
    const verified = await verifyTaskResult(task, result, [criterion], context, async ({ result: current }) => {
      const contents = await readFile(current.artifacts[0].ref, 'utf8');
      actualReads++;
      return { checks: [{ criterionId: criterion.id,
        status: contents === 'usable result\n' ? 'passed' : 'failed', evidenceRefs: [file] }] };
    });
    assert.equal(actualReads, 1);
    assert.equal(verified.status, 'verified');
    assert.deepEqual(verified.missing, []);
    assert.equal(verified.participation.actualPeerWork, false);
    await rm(file);
    const missing = await verifyTaskResult(task, result, [criterion], context,
      async () => { await readFile(file); return pass(file); });
    assert.equal(missing.status, 'unknown');
    assert.equal(missing.reason, 'independent_verifier_failed');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('positive opinion, missing reviewer, and artifact lists alone cannot complete a task', async () => {
  assert.equal((await verifyTaskResult(task, resultFor(), [criterion], context)).status, 'unknown');
  assert.equal((await verifyTaskResult(task, resultFor(), [criterion], context, async () => ({ approved: true }))).status, 'unknown');
  const noEvidence = { output: {}, artifacts: [{ ref: 'artifact:prepared' }], evidence: [] };
  const outcome = await verifyTaskResult(task, noEvidence, [criterion], context, async () => pass());
  assert.equal(outcome.status, 'unknown');
  assert.deepEqual(outcome.missing, ['usable']);
  const notListed = resultFor();
  notListed.artifacts = [];
  assert.equal((await verifyTaskResult(task, notListed, [criterion], context, async () => pass())).status, 'unknown');
  const invalidEvidence = { ...resultFor(), evidence: [null, 7, 'unverified claim'] };
  assert.equal((await verifyTaskResult(task, invalidEvidence, [criterion], context, async () => pass())).status, 'unknown');
});

test('evidence must match the current goal, task, attempt, input and optional owner/thread scope', async () => {
  for (const [field, value] of Object.entries({ goalId: 'another-goal', taskId: 'another-task',
    attempt: 2, fingerprint: 'b'.repeat(64), ownerScope: 'another-owner', threadId: 'another-thread', kind: 'test' })) {
    const result = resultFor();
    result.evidence[0][field] = value;
    const reviewed = await verifyTaskResult(task, result, [criterion], context, async () => pass());
    assert.equal(reviewed.status, 'unknown', field);
  }
});

test('unknown dispatch outcomes remain unknown even when a verifier would approve', async () => {
  for (const status of ['unknown', 'pending', 'awaiting_role_work', 'submitted', 'running']) {
    let called = false;
    const reviewed = await verifyTaskResult(task, { ...resultFor(), status }, [criterion], context,
      async () => { called = true; return pass(); });
    assert.equal(reviewed.status, 'unknown');
    assert.equal(called, false);
  }
});

test('actual JH guard failure and collision statuses cannot be promoted by a positive review', async () => {
  const protectedTask = { ...task, effect: 'protected' };
  const statuses = ['INVALID_VERIFICATION_POLICY', 'INTENT_COLLISION_BLOCKED',
    'VERIFICATION_POLICY_COLLISION_BLOCKED', 'ALREADY_IN_PROGRESS', 'OWNER_ADMISSION_BLOCKED',
    'FAILED_PRE_DISPATCH', 'NEEDS_REVIEW_NO_REPLAY', 'NOT_FOUND',
    'EXTERNAL_EFFECT_REPLAY_FORBIDDEN', 'BLOCKED_BY_EXISTING_STATE'];
  for (const status of statuses) {
    for (const verified of [false, true]) {
      let reviews = 0;
      const reviewed = await verifyTaskResult(protectedTask, { ...resultFor(), status, verified },
        [criterion], context, async () => { reviews++; return pass(); });
      assert.equal(reviewed.status, 'unknown', `${status}, verified=${verified}`);
      assert.equal(reviews, 0);
    }
  }
  const unverifiedLocal = await verifyTaskResult(task, { ...resultFor(), verified: false },
    [criterion], context, async () => pass());
  assert.equal(unverifiedLocal.status, 'unknown');
});

test('protected work requires explicit upstream verification plus independently bound evidence', async () => {
  const protectedTask = { ...task, effect: 'protected' };
  assert.equal((await verifyTaskResult(protectedTask, resultFor(), [criterion], context, async () => pass())).status, 'unknown');
  for (const status of ['EXECUTED_AND_VERIFIED', 'EXECUTED_EFFECT_CONFIRMED', 'DUPLICATE_ALREADY_CONFIRMED']) {
    const reviewed = await verifyTaskResult(protectedTask, { ...resultFor(), status, verified: true },
      [criterion], context, async () => pass());
    assert.equal(reviewed.status, 'verified', status);
  }
  const missingEvidence = await verifyTaskResult(protectedTask,
    { ...resultFor(), verified: true, evidence: [] }, [criterion], context, async () => pass());
  assert.equal(missingEvidence.status, 'unknown');
  for (const conflict of [{ record: { state: 'NEEDS_REVIEW' } }, { record: { state: 'EFFECT_UNKNOWN' } },
    { completed: false }, { ok: false }]) {
    const reviewed = await verifyTaskResult(protectedTask, { ...resultFor(), verified: true, ...conflict },
      [criterion], context, async () => pass());
    assert.equal(reviewed.status, 'unknown');
  }
});

test('a failed required check requests repair; optional missing checks cannot invent success evidence', async () => {
  const failed = await verifyTaskResult(task, resultFor(), [criterion], context,
    async () => ({ checks: [{ criterionId: 'usable', status: 'failed', evidenceRefs: [], note: 'Missing required text' }] }));
  assert.equal(failed.status, 'needs_revision');
  assert.deepEqual(failed.missing, ['usable']);
  const optional = { ...criterion, id: 'optional-layout', required: false };
  const passed = await verifyTaskResult(task, resultFor(), [criterion, optional], context, async () => pass());
  assert.equal(passed.status, 'verified');
  assert.equal(passed.checks.find(check => check.criterionId === optional.id).status, 'unknown');
});

test('duplicate or unrelated review checks are invalid and reviewer mutation cannot change evidence', async () => {
  for (const checks of [[...pass().checks, ...pass().checks], [{ criterionId: 'another', status: 'passed', evidenceRefs: ['artifact:prepared'] }]]) {
    const reviewed = await verifyTaskResult(task, resultFor(), [criterion], context, async () => ({ checks }));
    assert.equal(reviewed.status, 'unknown');
    assert.equal(reviewed.reason, 'invalid_independent_review');
  }
  const original = resultFor();
  const mutation = await verifyTaskResult(task, original, [criterion], context, async ({ result }) => {
    result.evidence[0].attempt = 2;
    return pass();
  });
  assert.equal(mutation.status, 'unknown');
  assert.equal(original.evidence[0].attempt, 1);
});

test('test or explicitly simulated evidence cannot establish real readback', async () => {
  const readback = { ...criterion, kind: 'readback' };
  const result = resultFor();
  result.evidence[0].kind = 'test';
  assert.equal((await verifyTaskResult(task, result, [readback], context, async () => pass())).status, 'unknown');
  result.evidence[0].kind = 'readback';
  result.evidence[0].basis = 'simulation';
  assert.equal((await verifyTaskResult(task, result, [readback], context, async () => pass())).status, 'unknown');
});

test('actual peer work requires verified request/reply/result references and preserves native limits', async () => {
  const result = resultFor();
  result.participation = { mode: 'peer', actor: task.role,
    requestRef: 'peer:request', replyRef: 'peer:reply', resultRef: 'artifact:prepared' };
  assert.equal((await verifyTaskResult(task, result, [criterion], context, async () => pass())).participation.actualPeerWork, true);
  for (const change of [{ resultRef: 'artifact:unrelated' }, { requestRef: null }, { actor: 'another-role' },
    { origin: 'server_calculation' }, { peerWorkVerifiedExternally: false }]) {
    const reviewed = await verifyTaskResult(task, { ...result, participation: { ...result.participation, ...change } },
      [criterion], context, async () => pass());
    assert.equal(reviewed.participation.actualPeerWork, false, JSON.stringify(change));
  }
  const native = await verifyTaskResult(task, { ...result, peerWorkVerifiedExternally: false }, [criterion], context, async () => pass());
  assert.equal(native.participation.actualPeerWork, false);
  const labelsOnly = await verifyTaskResult(task, { ...result, participation: { mode: 'local', actor: task.role,
    requestRef: 'peer:request', replyRef: 'peer:reply', resultRef: 'artifact:prepared' } }, [criterion], context, async () => pass());
  assert.equal(labelsOnly.participation.actualPeerWork, false);
});

test('failure identity is stable across JSON key order and changes with inputs or environment', () => {
  const first = failureFingerprint({ taskId: 'prepare', input: { a: 1, b: 2 }, environmentRef: 'env-one', code: 'READ_FAILED' });
  const reordered = failureFingerprint({ taskId: 'prepare', input: { b: 2, a: 1 }, environmentRef: 'env-one', code: 'READ_FAILED' });
  assert.equal(first, reordered);
  assert.notEqual(first, failureFingerprint({ taskId: 'prepare', input: { a: 2, b: 2 }, environmentRef: 'env-one', code: 'READ_FAILED' }));
  assert.notEqual(first, failureFingerprint({ taskId: 'prepare', input: { a: 1, b: 2 }, environmentRef: 'env-two', code: 'READ_FAILED' }));
});

test('retry requires changed input or environment and cannot repeat unresolved effects or exceed budget', () => {
  const previousFailure = { taskId: 'prepare', input: { a: 1 }, environmentRef: 'env-one', code: 'READ_FAILED', status: 'failed' };
  const options = { previousFailure, input: { a: 1 }, environmentRef: 'env-one', code: 'READ_FAILED', attempts: 1, maxAttempts: 2 };
  assert.equal(canRetry(options), false);
  assert.equal(canRetry({ ...options, code: 'DIFFERENT_ERROR' }), false);
  assert.equal(canRetry({ ...options, input: { a: 2 } }), true);
  assert.equal(canRetry({ ...options, environmentRef: 'env-two' }), true);
  assert.equal(canRetry({ ...options, input: { a: 2 }, attempts: 2 }), false);
  for (const status of ['unknown', 'pending', 'submitted', 'running']) {
    assert.equal(canRetry({ ...options, previousFailure: { ...previousFailure, status }, input: { a: 2 } }), false);
  }
  assert.equal(canRetry({ ...options, previousFailure: { ...previousFailure, externalOutcome: 'unknown' }, input: { a: 2 } }), false);
});

test('metrics count actual events, deduplicate receipts and do not manufacture improvement rates', () => {
  const participation = { mode: 'peer', actualPeerWork: true, requestRef: 'peer:req', replyRef: 'peer:reply', resultRef: 'artifact:verified' };
  const events = [
    { id: 'e1', type: 'user_intervention' }, { id: 'e1', type: 'user_intervention' },
    { id: 'e2', type: 'task_repair' }, { id: 'e3', type: 'task_failed' },
    { id: 'e4', type: 'task_verified', taskId: 'prepare', participation },
    { id: 'e5', type: 'task_verified', taskId: 'prepare', participation },
    { id: 'e6', type: 'task_verified', taskId: 'review', participation: { mode: 'local', actualPeerWork: false } },
    { id: 'e7', type: 'user_intervention', observed: false }
  ];
  assert.deepEqual(summarizeMetrics(events), { observed: true, interventions: 1, repairs: 1, failures: 1,
    verifiedTasks: 2, peerReplies: 1, improvementPercent: null });
  assert.equal(summarizeMetrics([]).improvementPercent, null);
});

test('only a checked host receipt can report active background execution', () => {
  assert.deepEqual(backgroundStatus(), { mode: 'session-only', active: false, verified: false, reason: 'no_verified_scheduler_receipt' });
  const receipt = { hostVerified: true, configured: true, active: true, jobRef: 'scheduler:job-one', checkedAt: '2026-12-14T12:00:00Z' };
  assert.equal(backgroundStatus(receipt).active, true);
  for (const change of [{ hostVerified: false }, { configured: false }, { jobRef: '' },
    { checkedAt: 'invalid' }, { checkedAt: '2026-02-30T12:00:00Z' }, { checkedAt: '2026-12-14T24:00:00Z' }]) {
    assert.equal(backgroundStatus({ ...receipt, ...change }).active, false);
  }
  assert.equal(backgroundStatus({ ...receipt, active: false }).mode, 'session-only');
});

test('accessor results are refused without invoking application-defined getters', async () => {
  let calls = 0;
  const result = { ...resultFor() };
  Object.defineProperty(result, 'output', { enumerable: true, get() { calls++; return {}; } });
  const reviewed = await verifyTaskResult(task, result, [criterion], context, async () => pass());
  assert.equal(reviewed.status, 'unknown');
  assert.equal(calls, 0);
});
