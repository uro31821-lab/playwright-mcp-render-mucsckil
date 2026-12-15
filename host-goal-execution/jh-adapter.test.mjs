/** Local synthetic integration tests. No production service, user account,
 * external model, phone, permission grant, or real message is exercised. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createJHGoalAdapter, protectedGoalBinding } from './jh-adapter.mjs';
import { openPeerService } from '../jh-server/owner-setup/ordinary-peer/peer-service.mjs';
import { roleCatalog } from '../jh-server/owner-setup/ordinary-peer/role-catalog.mjs';
import { createJHResultVerificationGuard } from '../jh-server/owner-setup/deployment/jh-result-verification/jh-integration-adapter.mjs';
import { createEvidence, EvidenceSource } from '../jh-server/owner-setup/deployment/jh-result-verification/evidence-verifier.mjs';
import '../host-decision-learning/runtime.js';

const OWNER = 'b'.repeat(64), AT = '2026-12-14T10:00:00.000Z';
const scope = { topic: 'development', project: 'synthetic-goal' };
const invocation = { intent: 'assist', basis: 'contextual_user_request', sourceRef: 'user:synthetic-request' };
const trusted = overrides => ({ ownerScope: OWNER, threadId: 'thread-synthetic', goalId: 'goal-synthetic',
  taskId: 'task-synthetic', scope: { ...scope }, at: AT, invocation: { ...invocation }, allowedActions: ['prepare'], ...overrides });
const plan = () => ({ tasks: [{ id: 'prepare', role: 'development', action: 'prepare',
  environmentRef: 'local-synthetic-v1', input: {}, effect: 'none' }],
criteria: [{ id: 'readable', taskId: 'prepare', description: 'The synthetic output can be read', kind: 'artifact' }] });
const contextRequest = overrides => ({ taskId: 'task-synthetic', invocation: { ...invocation }, goalId: null, ...overrides });
const noStates = () => ({ dialogue: null, personal: null, decision: null });
const code = expected => error => error?.code === expected;

function peerFixture(t, options = {}) {
  const stateDir = mkdtempSync(join(tmpdir(), 'jh-goal-peer-'));
  const config = { accountDigest: OWNER, serverOrigin: 'https://synthetic-peer.invalid', stateDir };
  const peer = openPeerService({ config, noticeJson: JSON.stringify({ event: '합성 행사', pickup: '합성 자료함' }),
    statisticsJson: '[]', recordPilot() {}, recordTrial() {} });
  t.after(() => { peer.close(); rmSync(stateDir, { recursive: true, force: true }); });
  let claims = { owner: OWNER, aud: config.serverOrigin, client: 'synthetic-client', resource: config.serverOrigin + '/mcp' };
  let accepted = 0, usedToken;
  const service = {
    ask: (...args) => peer.ask(...args),
    accept: (...args) => { accepted++; usedToken = args[0].returnToken; return peer.accept(...args); }
  };
  const adapter = createJHGoalAdapter({ peerService: service, session: () => claims, ...options });
  return { adapter, get claims() { return claims; }, set claims(value) { claims = value; },
    get accepted() { return accepted; }, get usedToken() { return usedToken; } };
}
const peerRequest = overrides => ({ actor: 'book', requester: 'development', question: '합성 문장을 검토해 주세요.',
  purpose: '현재 합성 작업 확인', retryKey: 'synthetic-retry-12345', context: trusted(), ...overrides });

test('a direct question calls only the supplied answer handler and creates no goal', async () => {
  let calls = 0;
  const adapter = createJHGoalAdapter({
    answerDirect: async input => { calls++; assert.equal(input.ownerScope, OWNER); return { text: 'A synthetic answer.' }; },
    planner() { throw new Error('A simple answer must not create a plan'); },
    readStates() { throw new Error('No unnecessary private read'); }
  });
  const result = await adapter.prepare({ mode: 'direct', request: 'Explain the synthetic label.' }, trusted());
  assert.equal(calls, 1);
  assert.equal(result.goal, null);
  assert.equal(result.mode, 'direct');
  assert.deepEqual(result.answer, { text: 'A synthetic answer.' });
  assert.equal(result.executionStarted, false);
  assert.equal(result.backgroundScheduled, false);
});

test('planning uses the existing scoped Ebiseo context and preserves caller IDs, constraints, and actions', async () => {
  let read;
  const caller = trusted();
  const adapter = createJHGoalAdapter({ readStates: async request => { read = request; return noStates(); }, runtimes: {},
    planner: async input => {
      assert.equal(input.context.current.taskId, caller.taskId);
      assert.equal(input.context.referencesOnly, true);
      assert.equal(input.context.authorizesExecution, false);
      assert.deepEqual(input.allowedActions, ['prepare']);
      assert.ok(input.roles.includes('development') && roleCatalog.has('development'));
      assert.throws(() => input.allowedActions.push('publish'), TypeError);
      assert.throws(() => { input.identity.ownerScope = 'another-owner'; }, TypeError);
      return plan();
    } });
  const result = await adapter.prepare({ mode: 'goal', request: 'Prepare the synthetic artifact.', constraints: ['Keep it local.'] }, caller);
  assert.equal(read.invocation.sourceRef, invocation.sourceRef);
  assert.equal(read.threadId, caller.threadId);
  assert.equal(result.goal.goalId, caller.goalId);
  assert.equal(result.goal.ownerScope, caller.ownerScope);
  assert.deepEqual(result.goal.allowedActions, ['prepare']);
  assert.deepEqual(result.goal.constraints, ['Keep it local.']);
  assert.equal(result.goal.tasks[0].required, true); // normalizeGoal really ran.
  assert.equal(result.executionStarted, false);
});

test('a planner cannot return replacement identity, permissions, constraints, or an executable callback', async () => {
  for (const field of ['goalId', 'ownerScope', 'threadId', 'allowedActions', 'constraints', 'authorization']) {
    const adapter = createJHGoalAdapter({ planner: () => ({ ...plan(), [field]: field === 'allowedActions' ? ['publish'] : 'changed' }) });
    await assert.rejects(adapter.prepare({ mode: 'goal', request: 'Prepare a synthetic result.' }, trusted()), code('JH_GOAL_PLANNER_SCOPE_EXPANSION'));
  }
  const callbackPlan = createJHGoalAdapter({ planner: () => ({ ...plan(), execute() {} }) });
  await assert.rejects(callbackPlan.prepare({ mode: 'goal', request: 'Prepare a synthetic result.' }, trusted()), code('JH_GOAL_ADAPTER_INPUT_INVALID'));
  const disconnected = plan();
  disconnected.tasks[0].dependsOn = ['missing'];
  const badGraph = createJHGoalAdapter({ planner: () => disconnected });
  await assert.rejects(badGraph.prepare({ mode: 'goal', request: 'Prepare a synthetic result.' }, trusted()), /dependsOn/);
});

test('an empty existing action scope can prepare a reviewable plan but grants no new action', async () => {
  const adapter = createJHGoalAdapter({ planner: () => plan() });
  const result = await adapter.prepare({ mode: 'goal', request: 'Prepare a plan to review.' }, trusted({ allowedActions: [] }));
  assert.deepEqual(result.goal.allowedActions, []);
  assert.equal(result.executionStarted, false);
});

test('context reads reject scope or required evidence mismatches before state retrieval', async () => {
  let calls = 0;
  const adapter = createJHGoalAdapter({ readStates: async () => { calls++; return noStates(); }, runtimes: {} });
  for (const input of [contextRequest({ ownerScope: 'another-owner' }), contextRequest({ threadId: 'other-thread' }),
    contextRequest({ taskId: 'other-task' }), contextRequest({ scope: { topic: 'other' } }),
    contextRequest({ at: '2026-12-14T11:00:00.000Z' })]) {
    await assert.rejects(adapter.readContext(input, trusted()), code('JH_GOAL_SCOPE_MISMATCH'));
  }
  await assert.rejects(adapter.readContext(contextRequest({ invocation: { intent: 'assist', basis: 'direct' } }), trusted()));
  await assert.rejects(adapter.readContext(contextRequest({ goalId: 'other-memory-goal' }), trusted({ memoryGoalId: 'bound-memory-goal' })), code('JH_GOAL_SCOPE_MISMATCH'));
  assert.equal(calls, 0);
  const inactive = await adapter.readContext(contextRequest({ invocation: { ...invocation, basis: 'quoted' } }), trusted());
  assert.equal(inactive.active, false);
  assert.equal(calls, 0);
});

test('the real decision runtime rejects a private state owned by another account', async () => {
  const decision = globalThis.JHDecisionLearning;
  const state = decision.createState({ ownerScope: 'other-owner', now: AT });
  const adapter = createJHGoalAdapter({ readStates: async () => ({ ...noStates(), decision: state }), runtimes: { decision } });
  await assert.rejects(adapter.readContext(contextRequest(), trusted()), code('EBISEO_OWNER_MISMATCH'));
});

test('a real native peer response remains server-source work with unverified external and display flags', async t => {
  const f = peerFixture(t);
  const reply = await f.adapter.askPeer(peerRequest({ actor: 'preparation', question: '합성 행사 자료는 어디서 받아요?' }));
  assert.equal(reply.status, 'returned_to_model');
  assert.equal(reply.origin, 'native');
  assert.equal(reply.basis, 'server_source');
  assert.equal(reply.text, '합성 자료함');
  assert.equal(reply.peerWorkVerifiedExternally, false);
  assert.equal(reply.originalQuestionVerified, false);
  assert.equal(reply.finalDisplayVerified, false);
  assert.equal(Object.hasOwn(reply, 'participation'), false);
  assert.equal(Object.hasOwn(reply, 'completed'), false);
  assert.equal(JSON.stringify(reply).includes('returnToken'), false);
});

test('real role handoff keeps returnToken internal and receives an idempotent, still-unverified reply', async t => {
  const f = peerFixture(t, { maxPendingPeers: 1 });
  const waiting = await f.adapter.askPeer(peerRequest());
  assert.equal(waiting.status, 'awaiting_role_work');
  assert.equal(JSON.stringify(waiting).includes('returnToken'), false);
  assert.equal(Object.hasOwn(waiting, 'content'), false);
  assert.deepEqual(await f.adapter.askPeer(peerRequest()), waiting);
  const answer = { requestRef: waiting.requestRef, basis: 'published_role_work', text: '합성 문장을 현재 자료로 검토했습니다.', context: trusted() };
  const reply = await f.adapter.returnPeer(answer);
  assert.equal(f.accepted, 1);
  assert.match(f.usedToken, /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(reply).includes(f.usedToken), false);
  assert.equal(reply.status, 'returned_to_model');
  assert.equal(reply.origin, 'host_composed');
  assert.equal(reply.peerWorkVerifiedExternally, false);
  assert.ok(reply.requestRef && reply.replyRef);
  assert.deepEqual(await f.adapter.returnPeer(answer), reply);
  assert.equal(f.accepted, 1);
  await assert.rejects(f.adapter.returnPeer({ ...answer, text: '다른 결과' }), code('JH_GOAL_PEER_RETRY_MISMATCH'));
});

test('cross-task, cross-session, expired, and caller-supplied peer tokens cannot submit a reply', async t => {
  let now = Date.now();
  const f = peerFixture(t, { clock: () => now });
  const waiting = await f.adapter.askPeer(peerRequest());
  const answer = { requestRef: waiting.requestRef, basis: 'conversation_material', text: '합성 회신', context: trusted() };
  await assert.rejects(f.adapter.returnPeer({ ...answer, context: trusted({ taskId: 'other-task' }) }), code('JH_GOAL_SCOPE_MISMATCH'));
  await assert.rejects(f.adapter.returnPeer({ ...answer, returnToken: '0'.repeat(64) }), code('JH_GOAL_PEER_TOKEN_NOT_PUBLIC'));
  f.claims = { ...f.claims, client: 'another-client' };
  await assert.rejects(f.adapter.returnPeer(answer), code('JH_GOAL_SCOPE_MISMATCH'));
  f.claims = { ...f.claims, client: 'synthetic-client', owner: 'another-owner' };
  await assert.rejects(f.adapter.returnPeer(answer), code('JH_GOAL_PEER_OWNER_MISMATCH'));
  f.claims = { ...f.claims, owner: OWNER };
  now += 16 * 60 * 1000;
  await assert.rejects(f.adapter.returnPeer(answer), code('JH_GOAL_PEER_HANDOFF_REQUIRED'));
  assert.equal(f.accepted, 0);
});

test('the same caller retry key is isolated by task, while changed contents under one task are refused upstream', async t => {
  const f = peerFixture(t);
  const first = await f.adapter.askPeer(peerRequest());
  const second = await f.adapter.askPeer(peerRequest({ context: trusted({ taskId: 'other-task' }) }));
  assert.notEqual(first.requestRef, second.requestRef);
  await assert.rejects(f.adapter.askPeer(peerRequest({ question: '같은 번호에 다른 질문입니다.' })), code('JH_GOAL_PEER_REJECTED'));
  await assert.rejects(f.adapter.askPeer(peerRequest({ actor: 'invented-reviewer' })), code('JH_GOAL_PEER_ROLE_INVALID'));
});

test('the actual peer reply limit and required source reference are enforced before submission', async t => {
  const f = peerFixture(t);
  const waiting = await f.adapter.askPeer(peerRequest());
  const answer = { requestRef: waiting.requestRef, basis: 'published_role_work', text: '가'.repeat(513), context: trusted() };
  await assert.rejects(f.adapter.returnPeer(answer), code('JH_GOAL_PEER_INPUT_INVALID'));
  await assert.rejects(f.adapter.returnPeer({ ...answer, text: '합성 도구 결과', basis: 'authorized_tool_result' }), code('JH_GOAL_PEER_INPUT_INVALID'));
  assert.equal(f.accepted, 0);
});

async function guardFixture(t) {
  const stateDirectory = mkdtempSync(join(tmpdir(), 'jh-goal-guard-'));
  t.after(() => rmSync(stateDirectory, { recursive: true, force: true }));
  const { guard } = await createJHResultVerificationGuard({ stateDirectory, clock: () => Date.parse(AT), requireSignature: true });
  return createJHGoalAdapter({ guard });
}
function action(overrides = {}) {
  return { action: 'prepare', payload: { fixture: 'synthetic-file' },
    expectedFacts: [{ path: 'ready', operator: 'eq', value: true }], effect: { kind: 'NONE' }, context: trusted(), ...overrides };
}
const fixtureEvidence = record => [createEvidence({ record, source: EvidenceSource.SYSTEM_STATE,
  facts: { ready: true }, capturedAt: AT, signatureVerified: true, evidenceId: 'synthetic-host-attestation' })];

test('the real protected guard binds owner/thread/goal/task and prevents duplicate dispatch', async t => {
  const adapter = await guardFixture(t);
  let dispatched = 0;
  const input = action({ dispatchAction: async () => { dispatched++; return { accepted: true }; },
    readbackAction: async ({ record }) => fixtureEvidence(record) });
  const result = await adapter.executeProtected(input);
  assert.equal(result.completed, true);
  assert.equal(result.verified, true);
  assert.equal(result.record.scope, protectedGoalBinding(trusted()).workflowId);
  assert.equal(result.record.intentId, 'task:task-synthetic');
  const again = await adapter.executeProtected(input);
  assert.equal(again.duplicate, true);
  assert.equal(dispatched, 1);
  const anotherOwner = await adapter.executeProtected({ ...input, context: trusted({ ownerScope: 'other-synthetic-owner' }) });
  assert.notEqual(anotherOwner.record.scope, result.record.scope);
  assert.equal(dispatched, 2);
});

test('invocation acceptance stays unconfirmed until a real guard reconciliation, with no redispatch', async t => {
  const adapter = await guardFixture(t);
  let dispatched = 0;
  const input = action({ dispatchAction: async () => { dispatched++; return { accepted: true }; }, readbackAction: async () => [] });
  const unknown = await adapter.executeProtected(input);
  assert.equal(unknown.completed, false);
  assert.equal(unknown.verified, false);
  assert.equal(dispatched, 1);
  const checked = await adapter.reconcileProtected(action({ reconcileAction: async ({ record }) => fixtureEvidence(record) }));
  assert.equal(checked.completed, true);
  assert.equal(dispatched, 1);
});

test('protected binding overrides, scope expansion and dispatch during reconciliation are refused', async t => {
  const adapter = await guardFixture(t);
  let calls = 0;
  const input = action({ dispatchAction: async () => { calls++; return {}; }, readbackAction: async () => [] });
  for (const override of [{ workflowId: 'another-workflow' }, { stepId: 'another-step' },
    { metadata: { goalId: 'another-goal' } }, { metadata: { action: 'publish' } }]) {
    await assert.rejects(adapter.executeProtected({ ...input, ...override }), code('JH_GOAL_PROTECTED_BINDING_OVERRIDE'));
  }
  await assert.rejects(adapter.executeProtected({ ...input, goalId: 'another-goal' }), code('JH_GOAL_SCOPE_MISMATCH'));
  await assert.rejects(adapter.executeProtected({ ...input, action: 'publish' }), code('JH_GOAL_ACTION_OUTSIDE_SCOPE'));
  await assert.rejects(adapter.reconcileProtected(input), code('JH_GOAL_RECONCILE_CANNOT_DISPATCH'));
  assert.equal(calls, 0);
});
