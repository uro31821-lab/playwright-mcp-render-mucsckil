import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {buildChoicesModel, resolveChoicesSelection} from './model.mjs';
import {createChoicesRequestSchema, createChoicesModelSchema, createChoicesSelectionSchema,
  createChoicesResolutionSchema, ASSISTANT_LABELS} from './request-schema.mjs';
import {buildChoicesRequestFromStore, resolveChoicesHandoffFromStore} from './host-flow.mjs';
import {choicesFixture} from './fixtures.mjs';

const bindingKey = 'a'.repeat(64), options = {bindingKey};
const hash = text => createHash('sha256').update(text).digest('hex');
function selection(model, choiceId = model.choices[0].id) {
  const {mode, pendingEffectIds, ...workflow} = model.workflow;
  return {schema: 'jh.a2ui.choice-selection.v1', taskId: model.taskId,
    sourceRevision: model.sourceRevision,
    contextBinding: hash(bindingKey + '\n' + model.taskId + '\n' + model.sourceRevision),
    workflow, choiceId};
}
const rejects = (fn, code) => assert.throws(fn, {code: 'A2UI_CHOICES_' + code});

test('three original leads share a display-only contract without revealing opaque values or choosing a default', () => {
  for (const domain of ['food', 'shopping', 'reservation']) {
    const request = choicesFixture(domain), before = structuredClone(request);
    const model = buildChoicesModel(request, options);
    createChoicesRequestSchema(z).parse(request);
    createChoicesModelSchema(z).parse(model);
    assert.equal(model.assistantLabel, ASSISTANT_LABELS[domain]);
    assert.equal(model.selectedChoiceId, null);
    assert.equal(model.choices[0].fields[2].value, null);
    assert.equal(model.source.freshness, 'snapshot_only');
    assert.equal(model.authorizesExecution, false);
    assert.equal(model.dispatchesTools, false);
    assert.equal(model.changesPersistentState, false);
    assert.doesNotMatch(JSON.stringify(model), /opaqueRef|suppliedAmount|originalFlags|synthetic-original-only/);
    assert.deepEqual(request, before);
    model.choices[0].fields[0].value = 'display copy';
    assert.deepEqual(request, before);
  }
});

test('resolving returns the exact original value and existing tasks.select input without consuming or executing', () => {
  const request = choicesFixture(), before = structuredClone(request);
  request.task.pendingEffectIds = ['synthetic-pending', 'synthetic-unknown'];
  before.task.pendingEffectIds = [...request.task.pendingEffectIds];
  const model = buildChoicesModel(request, options), handoff = selection(model, 'choice-b');
  createChoicesSelectionSchema(z).parse(handoff);
  const result = resolveChoicesSelection(request, handoff, options);
  createChoicesResolutionSchema(z).parse(result);
  assert.equal(result.status, 'selection_checked_against_supplied_snapshot');
  assert.deepEqual(result.value, request.task.menu.choices[1].value);
  assert.deepEqual(result.resolverInput, {threadId: request.task.threadId, taskId: request.task.id,
    menuId: request.task.menu.id, choiceId: 'choice-b'});
  assert.equal(result.requiresResultInspection, true);
  assert.deepEqual(result.pendingEffectIds, request.task.pendingEffectIds);
  assert.equal(result.nextAction, 'inspect_result');
  assert.equal(result.authorizesExecution, false);
  assert.equal(result.externalExecutionAllowed, false);
  assert.deepEqual(request, before);
  result.value.option.variant = 'changed returned copy';
  assert.deepEqual(request, before);
  for (const value of [null, false, 0, '100/3', ['original', {nested: null}]]) {
    const original = choicesFixture(); original.task.menu.choices[0].value = value;
    const selected = selection(buildChoicesModel(original, options));
    assert.deepEqual(resolveChoicesSelection(original, selected, options).value, value);
  }
});

test('domain, original task, active task, thread, menu and supplied dates must stay bound', () => {
  const cases = [
    [request => {request.domain = 'shopping';}, 'DOMAIN_MISMATCH'],
    [request => {request.source.activeTaskId = 'another-task';}, 'SOURCE_BINDING_MISMATCH'],
    [request => {request.task.threadId = 'another-thread';}, 'SOURCE_BINDING_MISMATCH'],
    [request => {request.task.menu.threadId = 'another-thread';}, 'SOURCE_BINDING_MISMATCH'],
    [request => {request.source.observedAt = '2026-12-09T00:00:00Z';}, 'TIME_MISMATCH'],
    [request => {request.task.menu.createdAt = '2026-02-30T00:00:00Z';}, 'TIME_INVALID']
  ];
  for (const [change, code] of cases) {
    const request = choicesFixture(); change(request);
    rejects(() => buildChoicesModel(request, options), code);
  }
  for (const status of ['paused', 'canceled', 'completed']) {
    const request = choicesFixture(); request.task.status = status;
    rejects(() => buildChoicesModel(request, options), 'REQUEST_INVALID');
  }
});

test('an old handoff rejects changed values, conditions, menu source, details and caller binding', () => {
  const original = choicesFixture(), model = buildChoicesModel(original, options), handoff = selection(model);
  for (const change of [
    request => {request.task.menu.choices[0].value.option.suppliedAmount = '0.01';},
    request => {request.task.conditionRevision++;},
    request => {request.task.menu.id += '-new';},
    request => {request.task.menu.sourceRef += '/changed';},
    request => {request.task.menu.choices[0].label += ' 수정';},
    request => {request.details[0].fields[0].value = '변경된 원자료';},
    request => {request.task.mode = 'execute';}
  ]) {
    const request = structuredClone(original); change(request);
    rejects(() => resolveChoicesSelection(request, handoff, options), 'SOURCE_REVISION_MISMATCH');
  }
  rejects(() => resolveChoicesSelection(original, handoff, {bindingKey: 'b'.repeat(64)}), 'SELECTION_BINDING_MISMATCH');
  const wrongContext = structuredClone(handoff); wrongContext.contextBinding = '0'.repeat(64);
  rejects(() => resolveChoicesSelection(original, wrongContext, options), 'CONTEXT_BINDING_MISMATCH');
  const wrongWorkflow = structuredClone(handoff); wrongWorkflow.workflow.threadId = 'other-thread';
  rejects(() => resolveChoicesSelection(original, wrongWorkflow, options), 'WORKFLOW_BINDING_MISMATCH');
  const missing = structuredClone(handoff); missing.choiceId = 'not-in-menu';
  rejects(() => resolveChoicesSelection(original, missing, options), 'CHOICE_NOT_FOUND');
});

test('unrelated record/read metadata and forward store revisions do not invalidate an unchanged menu', () => {
  const original = choicesFixture(), model = buildChoicesModel(original, options), handoff = selection(model);
  const fresh = structuredClone(original);
  fresh.source.label = '동일 원본의 바뀐 표시 이름';
  fresh.source.storeRevision += 3;
  fresh.source.recordedAt = '2026-12-10T09:07:00+09:00';
  fresh.source.observedAt = '2026-12-10T09:15:00+09:00';
  fresh.selectedChoiceId = 'choice-b';
  const next = buildChoicesModel(fresh, options);
  assert.equal(next.sourceRevision, model.sourceRevision);
  assert.equal(next.taskId, model.taskId);
  assert.deepEqual(resolveChoicesSelection(fresh, handoff, options).value, original.task.menu.choices[0].value);
  const stale = structuredClone(original); stale.source.storeRevision--;
  rejects(() => resolveChoicesSelection(stale, handoff, options), 'STALE_STORE_REVISION');
  const keysReordered = {...original, task: Object.fromEntries(Object.entries(original.task).reverse())};
  assert.equal(buildChoicesModel(keysReordered, options).sourceRevision, model.sourceRevision);
});

test('strict display data and bounded original JSON reject hidden credentials and malformed selections', () => {
  const unknown = choicesFixture(); unknown.details[0].choiceId = 'not-in-menu';
  rejects(() => buildChoicesModel(unknown, options), 'DETAIL_CHOICE_MISMATCH');
  const duplicate = choicesFixture(); duplicate.task.menu.choices[1].id = duplicate.task.menu.choices[0].id;
  rejects(() => buildChoicesModel(duplicate, options), 'DUPLICATE_CHOICE');
  const extra = choicesFixture(); extra.execute = true;
  rejects(() => buildChoicesModel(extra, options), 'REQUEST_INVALID');
  const secret = choicesFixture(); secret.task.menu.choices[0].value = {access_token: 'synthetic-secret'};
  rejects(() => buildChoicesModel(secret, options), 'SENSITIVE_FIELD');
  assert.equal(createChoicesRequestSchema(z).safeParse(secret).success, false);
  const prototype = choicesFixture(); prototype.task.menu.choices[0].value = JSON.parse('{"__proto__":{"polluted":true}}');
  rejects(() => buildChoicesModel(prototype, options), 'UNSAFE_KEY');
  const getter = choicesFixture();
  Object.defineProperty(getter.task.menu.choices[0], 'value', {enumerable: true, get() {throw new Error('must not run');}});
  rejects(() => buildChoicesModel(getter, options), 'INVALID_JSON');
  const sparse = choicesFixture(); sparse.task.menu.choices[0].value = new Array(2);
  rejects(() => buildChoicesModel(sparse, options), 'INVALID_JSON');
  rejects(() => buildChoicesModel(choicesFixture(), {bindingKey: 'caller-text'}), 'AUTHENTICATED_BINDING_REQUIRED');
});

// These doubles test the host adaptation boundary and result agreement only.
// Real installed-hub producer/receiver compatibility is checked independently.
function hostFixture() {
  const request = choicesFixture(), {task, ...input} = request;
  const store = {ownerScope: request.source.ownerScope, revision: request.source.storeRevision,
    updatedAt: request.source.recordedAt, activeByThread: {[task.threadId]: task.id},
    tasks: {[task.id]: {...structuredClone(task), effects: {}}}};
  const calls = [];
  const deps = {bindingKey,
    validateTaskStore(value, expected) {
      assert.equal(expected.ownerScope, 'personal-jh');
      calls.push({method: 'validateTaskStore'});
      return structuredClone(value);
    },
    resolveMenuSelection(value, resolverInput) {
      calls.push({method: 'resolveMenuSelection', input: structuredClone(resolverInput)});
      const row = value.tasks[resolverInput.taskId];
      const choice = row.menu.choices.find(item => item.id === resolverInput.choiceId);
      return {taskId: row.id, menuId: row.menu.id, choiceId: choice.id, label: choice.label,
        value: structuredClone(choice.value), mode: row.mode, requiresResultInspection: false,
        pendingEffectIds: [], nextAction: 'host_review', authorizesExecution: false, externalExecutionAllowed: false};
    }};
  return {store, input, deps, calls};
}

test('host adapters validate the existing store and use the original resolver with an unchanged opaque value', () => {
  const {store, input, deps, calls} = hostFixture(), before = structuredClone(store);
  const request = buildChoicesRequestFromStore(store, input, deps);
  assert.equal(request.selectedChoiceId, null);
  const handoff = selection(buildChoicesModel(request, options), 'choice-b');
  const resolved = resolveChoicesHandoffFromStore(store, handoff, input, deps);
  assert.deepEqual(resolved.value, store.tasks[input.source.activeTaskId].menu.choices[1].value);
  assert.deepEqual(calls.at(-1), {method: 'resolveMenuSelection', input: resolved.resolverInput});
  assert.equal(resolved.authorizesExecution, false);
  assert.equal(resolved.externalExecutionAllowed, false);
  assert.deepEqual(store, before);
  const wrong = hostFixture(); wrong.store.updatedAt = '2026-12-10T09:08:00+09:00';
  rejects(() => buildChoicesRequestFromStore(wrong.store, wrong.input, wrong.deps), 'SOURCE_BINDING_MISMATCH');
  const canceled = hostFixture(); canceled.store.tasks[canceled.input.source.activeTaskId].status = 'canceled';
  rejects(() => buildChoicesRequestFromStore(canceled.store, canceled.input, canceled.deps), 'STALE_MENU');
});

test('host receiver rejects stale original menus and a resolver return that changes value or authorizes execution', () => {
  const fixture = hostFixture();
  const request = buildChoicesRequestFromStore(fixture.store, fixture.input, fixture.deps);
  const handoff = selection(buildChoicesModel(request, options));
  fixture.store.tasks[request.task.id].menu.id += '-new';
  rejects(() => resolveChoicesHandoffFromStore(fixture.store, handoff, fixture.input, fixture.deps), 'SOURCE_REVISION_MISMATCH');
  const other = hostFixture();
  const otherRequest = buildChoicesRequestFromStore(other.store, other.input, other.deps);
  const otherHandoff = selection(buildChoicesModel(otherRequest, options));
  const originalResolver = other.deps.resolveMenuSelection;
  other.deps.resolveMenuSelection = (...args) => ({...originalResolver(...args), value: 'substituted'});
  rejects(() => resolveChoicesHandoffFromStore(other.store, otherHandoff, other.input, other.deps), 'HUB_SELECTION_MISMATCH');
  other.deps.resolveMenuSelection = (...args) => ({...originalResolver(...args), authorizesExecution: true});
  rejects(() => resolveChoicesHandoffFromStore(other.store, otherHandoff, other.input, other.deps), 'HUB_SELECTION_MISMATCH');
});
