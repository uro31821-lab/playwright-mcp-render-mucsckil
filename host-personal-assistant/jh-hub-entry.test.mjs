import test from 'node:test';
import assert from 'node:assert/strict';
import {attachPersonalAssistant, bindPersonalAssistantSnapshot, reportingDayKst} from './jh-hub-entry.mjs';

const scope = {ownerScope: 'synthetic-owner', threadRef: 'synthetic-thread', requestRef: 'synthetic-request',
  now: '2030-01-07T16:00:00Z'};
const plan = {schema: 'jh.assistant-route.v1', lead: 'assistant_management', ready: true, action: 'route',
  helpers: ['personal'], authorizesExecution: false, dispatchesTools: false, taskId: null,
  requiresResultInspection: false, metacognition: {action: 'answer'}, chatExecution: {provider: 'gpt'}};
const request = () => ({threadId: scope.threadRef, sourceRef: scope.requestRef,
  intent: {kind: 'task', primary: 'assistant_management'},
  material: {basis: 'user', targetRef: 'synthetic-tasks', revision: 0}, personalAssistant: {mode: 'today'}});
const host = () => ({personalAssistantScope: structuredClone(scope)});
const taskApi = {validateTaskStore() { throw new Error('NO_STORE_WAS_SUPPLIED'); }, feedDayKst: reportingDayKst};

test('unrelated ordinary routes retain the same synchronous plan and read nothing', () => {
  const input = request(); delete input.personalAssistant;
  const trusted = {get personalAssistantScope() { throw new Error('UNEXPECTED_READ'); }};
  assert.equal(attachPersonalAssistant(plan, input, trusted), plan);
});

test('development, quoted, stopped, held, unknown-result and provider routes stay authoritative', () => {
  const cases = [
    [p => p, i => { i.intent.kind = 'develop'; }],
    [p => p, i => { i.intent.kind = 'stop'; }],
    [p => p, i => { i.intent.kind = 'explain_feature'; }],
    [p => p, i => { i.intent.kind = 'select'; }],
    [p => p, i => { i.material.basis = 'quoted'; }],
    [p => { p.action = 'clarify'; }, i => i],
    [p => { p.metacognition.action = 'hold'; }, i => i],
    [p => { p.metacognition.action = 'verify'; }, i => i],
    [p => { p.metacognition.action = 'ask_peer'; }, i => i],
    [p => { p.requiresResultInspection = true; }, i => i],
    [p => { p.chatExecution.provider = 'notebooklm'; }, i => i],
    [p => { p.ready = false; }, i => i]
  ];
  for (const [alterPlan, alterInput] of cases) {
    const p = structuredClone(plan), i = request(); alterPlan(p); alterInput(i);
    assert.equal(attachPersonalAssistant(p, i, {get personalAssistantScope() { throw new Error('UNEXPECTED_READ'); }}), p);
  }
});

test('Korean reporting date and an unread task store remain distinct from confirmed emptiness', async () => {
  const p = await attachPersonalAssistant(plan, request(), host(), {taskApi});
  assert.equal(p.personalAssistant.result.date, '2030-01-08');
  assert.match(p.personalAssistant.markdown, /작업.*(?:자료|기록).*확인|(?:자료|기록).*작업/);
  assert.equal(p.personalAssistant.delivery.displayed, false);
  assert.equal(p.personalAssistant.delivery.replyChecked, false);
  assert.equal(p.personalAssistant.effects.persisted, false);
  assert.equal(p.personalAssistant.integration.installed, false);
  for (const key of Object.keys(plan)) assert.deepEqual(p[key], plan[key]);
});

test('owner, thread and current request are checked before a task read', async () => {
  for (const [field, value, code] of [['ownerScope', 'another-owner', 'PERSONAL_OWNER_MISMATCH'],
    ['threadId', 'another-thread', 'PERSONAL_THREAD_MISMATCH'], ['sourceRef', 'old-request', 'PERSONAL_REQUEST_MISMATCH']]) {
    const input = request(); input[field] = value;
    await assert.rejects(attachPersonalAssistant(plan, input, host(), {taskApi}), {code});
  }
  await assert.rejects(attachPersonalAssistant(plan, request(), {}, {taskApi}), {code: 'PERSONAL_HOST_SCOPE_REQUIRED'});
});

test('current-only sources do not touch the previous task snapshot', async () => {
  const input = request();
  input.personalAssistant.sourceScope = {mode: 'current_only', sourceRefs: ['synthetic-current']};
  input.personalAssistant.input = {tasks: [{id: 'current', title: '현재 제공된 예시 작업', current: true,
    state: 'open', status: 'confirmed', sourceRef: 'synthetic-current'}]};
  const trusted = host();
  Object.defineProperty(trusted, 'managementState', {get() { throw new Error('OLD_STATE_READ'); }});
  const p = await attachPersonalAssistant(plan, input, trusted, {taskApi});
  assert.deepEqual(p.personalAssistant.result.actions.map(row => row.id), ['current']);
});

test('a review cannot replace the source ledger or hijack a specialist', async () => {
  const input = request(); input.state = {tasks: ['invented']};
  await assert.rejects(attachPersonalAssistant(plan, input, host(), {taskApi}), {code: 'PERSONAL_STORE_MISMATCH'});
  const overridden = request(); overridden.personalAssistant.input = {tasks: []};
  await assert.rejects(attachPersonalAssistant(plan, overridden, host(), {taskApi}), {code: 'PERSONAL_TASK_OVERRIDE_FORBIDDEN'});
  const revenue = request(); revenue.personalAssistant.mode = 'revenue';
  await assert.rejects(attachPersonalAssistant(plan, revenue, host(), {taskApi}), {code: 'PERSONAL_HUB_LEAD_MISMATCH'});
  const mutation = request(); mutation.personalAssistant.mode = 'meal';
  await assert.rejects(attachPersonalAssistant(plan, mutation, host(), {taskApi}), {code: 'PERSONAL_HUB_READ_MODE_REQUIRED'});
});

test('host descriptor rejects command/path/receipt injection and invalid unzoned time', () => {
  const input = host(); input.command = 'synthetic command';
  assert.throws(() => bindPersonalAssistantSnapshot(input), {code: 'PERSONAL_HOST_SNAPSHOT_FIELD_INVALID'});
  assert.throws(() => reportingDayKst('2030-01-08T01:00:00'), {code: 'PERSONAL_HOST_TIME_REQUIRED'});
  const bound = bindPersonalAssistantSnapshot(host());
  bound.personalAssistantScope.threadRef = 'changed';
  assert.equal(scope.threadRef, 'synthetic-thread');
});
