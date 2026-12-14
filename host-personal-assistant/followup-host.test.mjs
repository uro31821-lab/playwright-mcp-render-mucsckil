import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {runPersonalAssistant} from './runtime.mjs';
import {buildPersonalResponse} from './response.mjs';
import {preparePersonalFollowupMenu, continuePersonalFollowup} from './followup-host.mjs';

// Synthetic task-API boundary. The candidate CLI verification binds these
// adapters to the original pinned JH tasks.mjs implementation separately.
const HOST = Object.freeze({ownerScope: 'synthetic-owner', threadRef: 'synthetic-thread',
  requestRef: 'synthetic-question-message', now: '2030-02-14T00:00:00Z'});
const ANSWER = Object.freeze({...HOST, requestRef: 'synthetic-answer-message', now: '2030-02-14T00:05:00Z'});
const stable = value => value === null || typeof value !== 'object' ? JSON.stringify(value) :
  Array.isArray(value) ? `[${value.map(stable).join(',')}]` :
    `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
const fingerprint = event => {
  const {expectedRevision, ...identity} = event;
  return createHash('sha256').update(stable(identity)).digest('hex');
};
const throwCode = code => { throw Object.assign(new Error(code), {code}); };
function hostApi(onApply = () => {}) {
  const api = {
    validateTaskStore(state, expected) {
      if (state.ownerScope !== expected.ownerScope) throwCode('OWNER_MISMATCH');
      return structuredClone(state);
    },
    resolveMenuSelection(state, input) {
      const task = state.tasks[state.activeByThread[input.threadId]];
      if (!task || task.id !== input.taskId || task.menu?.id !== input.menuId) throwCode('STALE_MENU');
      const choice = task.menu.choices.find(row => row.id === input.choiceId);
      if (!choice) throwCode('CHOICE_NOT_FOUND');
      return {taskId: task.id, menuId: task.menu.id, choiceId: choice.id, label: choice.label,
        value: structuredClone(choice.value), requiresResultInspection: Object.values(task.effects).some(row =>
          ['pending', 'unknown'].includes(row.status)), authorizesExecution: false};
    },
    applyTaskEvent(original, event) {
      onApply(event);
      assert.ok(['MENU', 'SELECT'].includes(event.type), 'no START or other state operation is permitted');
      assert.equal(event.expectedRevision, original.revision);
      const state = structuredClone(original), task = state.tasks[event.taskId];
      if (event.type === 'MENU') {
        if (task.usedMenuIds.includes(event.payload.menuId)) throwCode('MENU_ID_REUSED');
        task.usedMenuIds.push(event.payload.menuId);
        task.menu = {id: event.payload.menuId, threadId: event.threadId, createdAt: event.at,
          sourceRef: event.sourceRef, choices: structuredClone(event.payload.choices)};
        task.status = 'awaiting_user';
      } else {
        const selection = api.resolveMenuSelection(state, {threadId: event.threadId, taskId: event.taskId, ...event.payload});
        task.lastSelection = {menuId: selection.menuId, choiceId: selection.choiceId, label: selection.label,
          value: selection.value, at: event.at, sourceRef: event.sourceRef};
        task.menu = null;
        task.status = 'active';
      }
      task.updatedAt = event.at;
      task.lastSourceRef = event.sourceRef;
      state.revision++;
      state.receipts[event.eventId] = {fingerprint: fingerprint(event), revision: state.revision,
        at: event.at, type: event.type, taskId: event.taskId, threadId: event.threadId, sourceRef: event.sourceRef};
      return {state, result: {taskId: task.id, eventType: event.type, revision: state.revision,
        authorizesExecution: false, persistentStateChanged: false}};
    },
  };
  return api;
}
function store(extra = {}) {
  return {ownerScope: HOST.ownerScope, revision: 0, activeByThread: {[HOST.threadRef]: 'synthetic-task'},
    tasks: {'synthetic-task': {id: 'synthetic-task', ownerScope: HOST.ownerScope, threadId: HOST.threadRef,
      status: 'active', effects: {}, menu: null, usedMenuIds: [], lastSelection: null}}, receipts: {}, ...extra};
}
function request(extra = {}) {
  return {mode: 'revenue', ownerScope: HOST.ownerScope, threadRef: HOST.threadRef,
    input: {asOf: '2030-02-14', month: '2030-02', sourceRef: 'synthetic-aggregate'}, ...extra};
}
function choices(sourceRef = 'synthetic-cutoff-source') {
  return [
    {field: 'cutoffDate', id: 'cutoff-a', label: '확인 자료 A', value: '2030-02-12', sourceRef, confirmed: true},
    {field: 'cutoffDate', id: 'cutoff-b', label: '확인 자료 B', value: '2030-02-13', sourceRef, confirmed: true},
  ];
}
function fixture({personalRequest = request(), confirmedChoices = choices(), taskApi = hostApi(),
  initial = store(), context = sourceContext()} = {}) {
  const followup = buildPersonalResponse(runPersonalAssistant(personalRequest, context), {...HOST, confirmedChoices}).followup;
  const prepared = preparePersonalFollowupMenu({state: initial, personalRequest, followup, scope: HOST, context}, {taskApi});
  return {prepared, followup, personalRequest, taskApi, initial, context};
}
function args(prepared, patch = {}) {
  return {state: prepared.transition.state, binding: prepared.binding, answer: '1번',
    answerSourceRef: ANSWER.requestRef, scope: ANSWER, ...patch};
}
function sourceContext() {
  return {ownerScope: HOST.ownerScope, threadRef: HOST.threadRef, inputs: {revenue: {
    cumulativeRevenue: 120000, sourceRef: 'synthetic-aggregate', clinicRef: 'synthetic-clinic', basisRef: 'synthetic-basis',
    closures: [], holidays: {month: '2030-02', complete: true, checkedOn: '2030-02-14',
      sourceUrl: 'https://data.go.kr/synthetic-calendar', dates: []},
  }}, sourceLinks: [{id: 'synthetic-aggregate', label: '합성 매출 자료', url: 'https://example.org/synthetic-aggregate'}],
  sourceStatus: {context: 'host_scoped'}};
}
function reader(onRead = () => {}) {
  return async query => { onRead(query); return sourceContext(); };
}

test('no existing task produces an explicit binding gap without creating a task or transition', () => {
  const personalRequest = request();
  const context = sourceContext();
  const followup = buildPersonalResponse(runPersonalAssistant(personalRequest, context), HOST).followup;
  const noState = preparePersonalFollowupMenu({personalRequest, followup, scope: HOST, context});
  assert.equal(noState.status, 'needs_existing_question_binding');
  assert.equal(noState.transition, null);
  let applied = 0;
  const empty = store({activeByThread: {}, tasks: {}}), before = structuredClone(empty);
  const response = preparePersonalFollowupMenu({state: empty, personalRequest, followup, scope: HOST, context},
    {taskApi: hostApi(() => applied++)});
  assert.equal(response.status, 'needs_existing_question_binding');
  assert.equal(applied, 0);
  assert.deepEqual(empty, before);
  assert.equal(response.persisted, false);
  assert.equal(response.consumedPersisted, false);
});

test('MENU uses the existing task and binds exact displayed choices without storing the full private request', () => {
  const initial = store(), before = structuredClone(initial);
  const {prepared, personalRequest, followup, taskApi, context} = fixture({initial});
  assert.equal(prepared.status, 'menu_proposed');
  assert.equal(prepared.event.type, 'MENU');
  assert.equal(prepared.event.taskId, 'synthetic-task');
  assert.equal(prepared.event.sourceRef, HOST.requestRef);
  assert.equal(prepared.event.expectedRevision, 0);
  assert.equal(prepared.transition.state.revision, 1);
  assert.deepEqual(prepared.event.payload.choices.map(row => row.label), followup.options.map(row => row.label));
  assert.equal(prepared.event.payload.choices[0].value.originalRequestRef, HOST.requestRef);
  assert.equal(prepared.event.payload.choices[0].value.field, 'cutoffDate');
  assert.equal(prepared.event.payload.choices[0].value.contextFingerprint, prepared.binding.contextFingerprint);
  assert.equal(prepared.event.payload.choices[0].value.personalRequest, undefined);
  assert.equal(prepared.event.payload.choices[0].value.value, undefined);
  assert.deepEqual(initial, before);
  for (const key of ['persisted', 'consumedPersisted', 'authorizesExecution']) assert.equal(prepared[key], false);
  const reused = preparePersonalFollowupMenu({state: prepared.transition.state, personalRequest, followup, context,
    scope: {...HOST, now: '2030-02-14T00:01:00Z'}}, {taskApi});
  assert.equal(reused.status, 'menu_already_bound');
  assert.deepEqual(reused.binding, prepared.binding);
  assert.equal(reused.transition, null);
});

test('a different live menu and pending/unknown effects are preserved without proposing a selection', async () => {
  const initial = store();
  initial.tasks['synthetic-task'].menu = {id: 'another-question'};
  const other = fixture({initial}).prepared;
  assert.equal(other.status, 'needs_existing_question_binding');
  assert.equal(other.event, null);
  for (const status of ['pending', 'unknown']) {
    const fixtureValue = fixture();
    const state = structuredClone(fixtureValue.prepared.transition.state);
    state.tasks['synthetic-task'].effects = {effect: {status}};
    let reads = 0;
    const blocked = await continuePersonalFollowup(args(fixtureValue.prepared, {state}), {
      taskApi: fixtureValue.taskApi, readContext: reader(() => reads++),
    });
    assert.equal(blocked.status, 'inspect_existing_result');
    assert.equal(blocked.nextAction.type, 'inspect_result');
    assert.equal(blocked.transition, null);
    assert.equal(reads, 0);
  }
});

test('a confirmed value updates only its original input field and performs one fresh scoped read', async () => {
  const {prepared, personalRequest, taskApi} = fixture();
  const original = structuredClone(personalRequest), stateBefore = structuredClone(prepared.transition.state);
  const queries = [];
  const continued = await continuePersonalFollowup(args(prepared), {taskApi, readContext: reader(query => queries.push(query))});
  assert.equal(continued.status, 'continued');
  assert.deepEqual(continued.personalRequest, {...original, input: {...original.input, cutoffDate: '2030-02-12'}});
  assert.deepEqual(personalRequest, original);
  assert.deepEqual(prepared.transition.state, stateBefore);
  assert.deepEqual(queries, [{ownerScope: HOST.ownerScope, threadRef: HOST.threadRef, mode: 'revenue', sourceScope: null}]);
  assert.equal(continued.response.result.cutoffDate, '2030-02-12');
  assert.equal(continued.response.result.cumulativeRevenue, 120000);
  assert.equal(continued.response.result.sourceRef, 'synthetic-aggregate');
  assert.equal(continued.response.requestRef, ANSWER.requestRef);
  assert.equal(continued.response.sourceLinks[0].id, 'synthetic-aggregate');
  assert.deepEqual(continued.context, sourceContext());
  assert.equal(continued.event.type, 'SELECT');
  assert.equal(continued.event.sourceRef, ANSWER.requestRef);
  assert.equal(continued.transition.state.tasks['synthetic-task'].menu, null);
  assert.equal(continued.transition.state.tasks['synthetic-task'].lastSelection.sourceRef, ANSWER.requestRef);
  for (const key of ['persisted', 'consumedPersisted', 'authorizesExecution']) assert.equal(continued[key], false);
  assert.ok(Object.values(continued.response.effects).every(value => value === false));
});

test('an action choice returns a source lookup, never a fabricated value or a data read', async () => {
  const {prepared, taskApi} = fixture({confirmedChoices: []});
  let reads = 0;
  const continued = await continuePersonalFollowup(args(prepared), {taskApi, readContext: reader(() => reads++)});
  assert.equal(continued.status, 'next_action');
  assert.equal(continued.nextAction.type, 'inspect_source');
  assert.equal(continued.nextAction.originalRequestRef, HOST.requestRef);
  assert.equal(continued.nextAction.requestRef, ANSWER.requestRef);
  assert.equal(continued.personalRequest, undefined);
  assert.equal(continued.response, undefined);
  assert.equal(reads, 0);
  assert.equal(continued.event.type, 'SELECT');
  assert.equal(continued.consumedPersisted, false);
});

test('a repeated answer is receipt-checked and never reruns even after expiry; a changed answer cannot reuse its receipt', async () => {
  const {prepared, taskApi} = fixture();
  let reads = 0;
  const continued = await continuePersonalFollowup(args(prepared), {taskApi, readContext: reader(() => reads++)});
  const replayArgs = args(prepared, {state: continued.transition.state,
    scope: {...ANSWER, now: '2030-02-14T02:00:00Z'}});
  const replay = await continuePersonalFollowup(replayArgs, {taskApi, readContext: reader(() => reads++)});
  assert.equal(replay.status, 'already_consumed');
  assert.equal(replay.event, null);
  assert.equal(replay.transition, null);
  assert.equal(replay.response, undefined);
  assert.equal(reads, 1);
  assert.equal(replay.consumedPersisted, false);
  await assert.rejects(continuePersonalFollowup({...replayArgs, answer: '2번'}, {taskApi}),
    {code: 'PERSONAL_FOLLOWUP_RECEIPT_MISMATCH'});
  await assert.rejects(continuePersonalFollowup(args(prepared, {state: continued.transition.state,
    answerSourceRef: 'synthetic-new-answer', scope: {...ANSWER, requestRef: 'synthetic-new-answer'}}), {taskApi}),
    {code: 'PERSONAL_FOLLOWUP_MENU_CHANGED'});
});

test('owner/thread/original request mutations and reused or mismatched answer sources are rejected before reading', async () => {
  const {prepared, taskApi} = fixture();
  for (const key of ['ownerScope', 'threadRef']) {
    await assert.rejects(continuePersonalFollowup(args(prepared, {scope: {...ANSWER, [key]: 'different-scope'}}), {taskApi}),
      {code: 'PERSONAL_FOLLOWUP_SCOPE_MISMATCH'});
  }
  const changed = structuredClone(prepared.binding);
  changed.personalRequest.input.cumulativeRevenue = 999;
  await assert.rejects(continuePersonalFollowup(args(prepared, {binding: changed}), {taskApi}),
    {code: 'PERSONAL_FOLLOWUP_BINDING_CHANGED'});
  const changedQuestion = structuredClone(prepared.binding);
  changedQuestion.followup.requestRef = 'another-original-request';
  await assert.rejects(continuePersonalFollowup(args(prepared, {binding: changedQuestion}), {taskApi}),
    {code: 'PERSONAL_FOLLOWUP_CHANGED'});
  await assert.rejects(continuePersonalFollowup(args(prepared, {answerSourceRef: 'different-message'}), {taskApi}),
    {code: 'PERSONAL_FOLLOWUP_ANSWER_SOURCE_MISMATCH'});
  await assert.rejects(continuePersonalFollowup(args(prepared, {answerSourceRef: HOST.requestRef,
    scope: {...ANSWER, requestRef: HOST.requestRef}}), {taskApi}), {code: 'PERSONAL_FOLLOWUP_ANSWER_SOURCE_REUSED'});
});

test('expiry, changed displayed options, and missing or mismatched original MENU receipts cannot consume', async () => {
  const {prepared, taskApi} = fixture();
  await assert.rejects(continuePersonalFollowup(args(prepared, {scope: {...ANSWER, now: '2030-02-14T01:00:00Z'}}), {taskApi}),
    {code: 'PERSONAL_FOLLOWUP_EXPIRED'});
  const changed = structuredClone(prepared.binding);
  changed.followup.options[0].value = '2030-02-11';
  await assert.rejects(continuePersonalFollowup(args(prepared, {binding: changed}), {taskApi}),
    {code: 'PERSONAL_FOLLOWUP_CHANGED'});
  for (const change of [state => { delete state.receipts[prepared.event.eventId]; },
    state => { state.receipts[prepared.event.eventId].fingerprint = '0'.repeat(64); },
    state => { state.tasks['synthetic-task'].menu.choices[0].label = '다른 표시값'; }]) {
    const state = structuredClone(prepared.transition.state);
    change(state);
    await assert.rejects(continuePersonalFollowup(args(prepared, {state}), {taskApi}), error =>
      ['PERSONAL_FOLLOWUP_RECEIPT_MISMATCH', 'PERSONAL_FOLLOWUP_MENU_CHANGED'].includes(error.code));
  }
});

test('the original current-only source scope cannot be widened by a confirmed choice', async () => {
  const personalRequest = request({sourceScope: {mode: 'current_only', sourceRefs: ['synthetic-aggregate']}});
  const context = sourceContext(), taskApi = hostApi();
  // A stale host question produced before the common response source filter
  // must still fail at selection; it cannot widen a newer request's scope.
  const followup = buildPersonalResponse(runPersonalAssistant(request(), context), {...HOST, confirmedChoices: choices()}).followup;
  const prepared = preparePersonalFollowupMenu({state: store(), personalRequest, followup, scope: HOST, context}, {taskApi});
  let reads = 0;
  await assert.rejects(continuePersonalFollowup(args(prepared), {taskApi, readContext: reader(() => reads++)}),
    {code: 'PERSONAL_INPUT_OUTSIDE_SOURCE_SCOPE'});
  assert.equal(reads, 0);
  assert.deepEqual(prepared.binding.personalRequest.sourceScope, personalRequest.sourceScope);
});

test('composite fields are not spread into unrelated inputs and unsupported actions never dispatch', async () => {
  const personalRequest = request({input: {asOf: '2030-02-14', month: '2030-02', cutoffDate: '2030-02-12',
    cumulativeRevenue: 1000, sourceRef: 'synthetic-aggregate'}});
  const fact = fixture({personalRequest, context: {ownerScope: HOST.ownerScope, threadRef: HOST.threadRef,
    inputs: {}, sourceLinks: [], sourceStatus: {context: 'not_supplied'}},
    confirmedChoices: [{field: 'accountingScope', id: 'scope-choice',
    label: '확인된 집계 자료', value: {clinicRef: 'synthetic-clinic', basisRef: 'synthetic-basis'},
    sourceRef: 'synthetic-scope-source', confirmed: true}]});
  const selected = await continuePersonalFollowup(args(fact.prepared), {taskApi: fact.taskApi});
  assert.equal(selected.status, 'next_action');
  assert.equal(selected.nextAction.type, 'inspect_source');
  assert.equal(selected.personalRequest, undefined);
  const action = fixture({confirmedChoices: [{field: 'cutoffDate', id: 'outside-action', label: '기존 호스트에서 확인',
    action: 'external_operation', sourceRef: 'synthetic-action-source', confirmed: true}]});
  const actionResult = await continuePersonalFollowup(args(action.prepared), {taskApi: action.taskApi});
  assert.equal(actionResult.nextAction.type, 'existing_host_action_required');
  assert.equal(actionResult.nextAction.action, 'external_operation');
  assert.equal(actionResult.nextAction.authorizesExecution, false);
});

test('missing context reader and paused/inactive tasks cannot advance a value selection', async () => {
  const {prepared, taskApi} = fixture();
  await assert.rejects(continuePersonalFollowup(args(prepared), {taskApi}), {code: 'PERSONAL_CONTEXT_READER_REQUIRED'});
  const paused = structuredClone(prepared.transition.state);
  paused.tasks['synthetic-task'].status = 'paused';
  await assert.rejects(continuePersonalFollowup(args(prepared, {state: paused}), {taskApi}),
    {code: 'PERSONAL_FOLLOWUP_TASK_NOT_CURRENT'});
  const inactive = structuredClone(prepared.transition.state);
  inactive.activeByThread[HOST.threadRef] = 'another-task';
  await assert.rejects(continuePersonalFollowup(args(prepared, {state: inactive}), {taskApi}),
    {code: 'PERSONAL_FOLLOWUP_TASK_NOT_CURRENT'});
});

test('a changed aggregate or source invalidates the question before SELECT or recalculation', async () => {
  const events = [], taskApi = hostApi(event => events.push(event.type));
  const personalRequest = request({input: {asOf: '2030-02-14', month: '2030-02'}});
  const {prepared} = fixture({personalRequest, taskApi});
  const before = structuredClone(prepared.transition.state);
  const changed = sourceContext();
  changed.inputs.revenue.cumulativeRevenue = 900000;
  changed.inputs.revenue.sourceRef = 'synthetic-new-aggregate';
  let reads = 0;
  const refused = await continuePersonalFollowup(args(prepared), {taskApi, readContext: async () => { reads++; return changed; }});
  assert.equal(refused.status, 'source_changed');
  assert.equal(refused.nextAction.type, 'refresh_personal_question');
  assert.equal(refused.event, null);
  assert.equal(refused.transition, null);
  assert.equal(refused.personalRequest, undefined);
  assert.equal(refused.response, undefined);
  assert.deepEqual(events, ['MENU']);
  assert.equal(reads, 1);
  assert.deepEqual(prepared.transition.state, before);
  assert.equal(refused.persisted, false);
  assert.equal(refused.consumedPersisted, false);
});
