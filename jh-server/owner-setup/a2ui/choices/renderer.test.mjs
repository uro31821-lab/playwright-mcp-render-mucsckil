import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {choicesFixture} from './fixtures.mjs';
import {buildChoicesModel} from './model.mjs';
import {buildChoicesSurface} from './surface.mjs';
import {choicesText, selectionMessage} from './presentation.mjs';
import {validateChoicesModel, validateSurface, makeDataModel, resolveBinding, ingestResult,
  selectChoice, reviewChoice, cancelReview, selectionSnapshot, widgetSnapshot, createChoicesController} from './renderer.js';

const key = 'a'.repeat(64), clone = value => structuredClone(value);
function resultFor(request = choicesFixture(), bindingKey = key) {
  const model = buildChoicesModel(request, {bindingKey});
  const contextBinding = createHash('sha256').update(bindingKey + '\n' + model.taskId + '\n' + model.sourceRevision).digest('hex');
  return {structuredContent: {status: 'ready', model, contextBinding, a2ui: [buildChoicesSurface(model)]}};
}
function deferred() {let resolve; const promise = new Promise(done => {resolve = done;}); return {promise, resolve};}
function bridgeFixture({recovered = null, supported = true, context = async () => true, message = async () => ({status: 'accepted'})} = {}) {
  const saved = [], contexts = [], messages = [], events = [];
  const bridge = {getRecoveredSelection: () => recovered, canSendUserMessage: () => supported,
    saveWidgetState: value => {saved.push(clone(value)); events.push('save:' + value.delivery); return true;},
    updateModelContext: value => {contexts.push(clone(value)); events.push('context'); return context(value);},
    sendUserMessage: value => {messages.push(value); events.push('message'); return message(value);}};
  return {bridge, saved, contexts, messages, events};
}
function reviewedController(fixture, result = resultFor()) {
  const controller = createChoicesController(fixture.bridge); controller.accept(result);
  controller.choose(result.structuredContent.model.choices[1].id); controller.review(); return controller;
}

test('three assistants display supplied fields, unknown values and sources without original opaque values', () => {
  for (const [domain, label] of [['food', '먹비서'], ['shopping', '쇼핑비서'], ['reservation', '예약비서']]) {
    const request = choicesFixture(domain), before = clone(request), result = resultFor(request), model = result.structuredContent.model;
    assert.equal(validateChoicesModel(model), model); assert.equal(model.assistantLabel, label);
    assert.equal(model.selectedChoiceId, null); assert.equal(makeDataModel(model, null).selected, null);
    assert.equal(validateSurface(result.structuredContent.a2ui[0], model).catalogId, 'urn:jh:a2ui:choices:0.1.0');
    assert.deepEqual(model.choices[1].fields, request.details[1].fields); assert.equal(model.choices[1].fields.at(-1).value, null);
    assert.match(choicesText(model), new RegExp('^🏴‍☠️ ' + label + ': 후보 비교'));
    assert.match(choicesText(model), /추가 확인 사항: 미확인/);
    assert(choicesText(model).includes('업무 기록 시각: 2026-12-10 09:06:00 (한국 시각)'));
    const state = selectChoice(ingestResult(null, result), model.choices[1].id), prose = selectionMessage(model, selectionSnapshot(state));
    assert(prose.includes(model.choices[1].label)); assert.match(prose, /새 주문·예약·결제 실행 지시가 아닙니다/);
    for (const hidden of [model.taskId, model.sourceRevision, model.workflow.taskId, model.workflow.threadId,
      model.workflow.menuId, result.structuredContent.contextBinding, 'opaqueRef', 'suppliedAmount', 'synthetic-original-only']) {
      assert(!prose.includes(hidden));
    }
    assert(!JSON.stringify(model).includes('opaqueRef')); assert(!JSON.stringify(model).includes('suppliedAmount'));
    assert.deepEqual(state.dataModel.sources.map(item => item.ref), [model.source.ref, model.workflow.menuSourceRef, model.choices[1].sources[0].ref]);
    assert.deepEqual(request, before);
  }
  const utc = choicesFixture(); utc.source.recordedAt = '2026-12-10T00:06:00Z';
  assert(choicesText(resultFor(utc).structuredContent.model).includes('업무 기록 시각: 2026-12-10 09:06:00 (한국 시각)'));
});

test('select, review, back and cancel keep a local choice and do not send context or a user message', () => {
  const fixture = bridgeFixture(), result = resultFor(), controller = reviewedController(fixture, result);
  assert.equal(controller.getState().view, 'review'); assert.equal(controller.getState().selectedChoiceId, 'choice-b');
  controller.cancel(); assert.equal(controller.getState().view, 'browse'); assert.equal(controller.getState().selectedChoiceId, 'choice-b');
  controller.review(); controller.cancel();
  assert.equal(controller.getState().selectedChoiceId, 'choice-b'); assert.deepEqual(fixture.contexts, []); assert.deepEqual(fixture.messages, []);
  assert(fixture.saved.every(saved => saved.delivery === 'idle'));
  const state = controller.getState(), snapshot = selectionSnapshot(state);
  assert.equal(snapshot.schema, 'jh.a2ui.choice-selection.v1'); assert.equal(snapshot.choiceId, 'choice-b');
  assert.equal(snapshot.workflow.taskId, state.model.workflow.taskId);
  assert.equal(snapshot.contextBinding, result.structuredContent.contextBinding);
  assert(!Object.hasOwn(snapshot, 'value')); assert(!Object.hasOwn(snapshot.workflow, 'mode'));
});

test('recovery accepts only the same complete binding and maps pending delivery to unknown', () => {
  const result = resultFor(), selected = reviewChoice(selectChoice(ingestResult(null, result), 'choice-b'));
  const stored = widgetSnapshot(selected);
  assert.equal(ingestResult(null, result, stored).selectedChoiceId, 'choice-b');
  assert.equal(ingestResult(null, result, stored).view, 'review');
  for (const delivery of ['context_pending', 'sending', 'unknown']) {
    const recovered = ingestResult(null, result, {...stored, delivery});
    assert.equal(recovered.delivery, 'unknown'); assert.throws(() => selectChoice(recovered, 'choice-a'), /DELIVERY_LOCKED/);
    assert.equal(cancelReview(recovered).delivery, 'unknown');
  }
  for (const changed of [
    {...stored, taskId: 'foreign'}, {...stored, sourceRevision: 'b'.repeat(64)}, {...stored, contextBinding: 'b'.repeat(64)},
    {...stored, handoff: {...stored.handoff, choiceId: 'choice-a'}},
    {...stored, handoff: {...stored.handoff, workflow: {...stored.handoff.workflow, conditionRevision: 999}}},
  ]) assert.equal(ingestResult(null, result, changed).selectedChoiceId, null);
  const changed = choicesFixture(); changed.task.menu.choices[0].value.option.variant = 'changed';
  assert.equal(ingestResult(null, resultFor(changed), stored).selectedChoiceId, null);
  assert.throws(() => ingestResult(selected, resultFor(changed)), /MODEL_SCOPE_MISMATCH/);
  const newerRequest = choicesFixture(); newerRequest.source.storeRevision++;
  const newerResult = resultFor(newerRequest);
  assert.equal(newerResult.structuredContent.model.sourceRevision, selected.model.sourceRevision);
  assert.equal(ingestResult(selected, newerResult).selectedChoiceId, 'choice-b');
  for (const delivery of ['accepted', 'unknown']) {
    const previous = {...selected, delivery}, checkpoint = widgetSnapshot(previous);
    const reopened = ingestResult(null, newerResult, checkpoint), replayed = ingestResult(previous, newerResult);
    for (const restored of [reopened, replayed]) {
      assert.equal(restored.delivery, delivery); assert.equal(restored.selectedChoiceId, 'choice-b');
      assert.equal(widgetSnapshot(restored).handoff.workflow.storeRevision, newerRequest.source.storeRevision);
    }
  }
});

test('confirmation waits for context ACK, saves sending first and prevents duplicate or accepted replay', async () => {
  const ack = deferred(), sent = deferred(), fixture = bridgeFixture({context: () => ack.promise, message: () => sent.promise});
  const controller = reviewedController(fixture), first = controller.confirm();
  assert.equal(controller.getState().delivery, 'context_pending'); assert.equal(fixture.contexts.length, 1); assert.equal(fixture.messages.length, 0);
  assert.deepEqual(await controller.confirm(), {status: 'context_pending'});
  assert.throws(() => controller.choose('choice-a'), /DELIVERY_LOCKED/);
  ack.resolve(true); await Promise.resolve();
  assert.equal(fixture.messages.length, 1); assert.equal(fixture.saved.at(-1).delivery, 'sending');
  assert(fixture.events.indexOf('save:sending') < fixture.events.indexOf('message'));
  assert.deepEqual(Object.keys(fixture.contexts[0]).sort(), ['confirmedSelection', 'selectedChoiceId', 'sourceRevision', 'taskId']);
  assert.deepEqual(fixture.contexts[0].confirmedSelection, selectionSnapshot(controller.getState()));
  assert.deepEqual(await controller.confirm(), {status: 'sending'});
  sent.resolve({status: 'accepted'}); assert.deepEqual(await first, {status: 'accepted'});
  assert.equal(controller.getState().delivery, 'accepted');
  assert.deepEqual(await controller.confirm(), {status: 'accepted'}); assert.equal(fixture.messages.length, 1);
});

test('context refusal and unsupported host keep the choice; uncertain delivery is never replayed after reopen', async () => {
  for (const options of [{context: async () => false}, {supported: false}]) {
    const fixture = bridgeFixture(options), controller = reviewedController(fixture);
    const outcome = await controller.confirm(); assert(['rejected', 'unsupported'].includes(outcome.status));
    assert.equal(controller.getState().selectedChoiceId, 'choice-b'); assert.equal(fixture.messages.length, 0);
  }
  for (const status of ['unknown', 'rejected']) {
    const fixture = bridgeFixture({message: async () => ({status})}), result = resultFor(), controller = reviewedController(fixture, result);
    assert.deepEqual(await controller.confirm(), {status}); assert.equal(fixture.messages.length, 1);
    if (status === 'unknown') {
      const second = bridgeFixture({recovered: fixture.saved.at(-1)}), reopened = createChoicesController(second.bridge);
      reopened.accept(result); assert.equal(reopened.getState().delivery, 'unknown');
      assert.deepEqual(await reopened.confirm(), {status: 'unknown'});
      reopened.cancel(); reopened.review(); assert.deepEqual(await reopened.confirm(), {status: 'unknown'});
      assert.deepEqual(second.contexts, []); assert.deepEqual(second.messages, []);
    }
  }
});

test('disposal while awaiting context prevents the message and preserves a non-replayable checkpoint', async () => {
  const ack = deferred(), fixture = bridgeFixture({context: () => ack.promise}), controller = reviewedController(fixture);
  const pending = controller.confirm(); controller.dispose(); ack.resolve(true);
  assert.deepEqual(await pending, {status: 'unknown'}); assert.equal(fixture.messages.length, 0);
  assert.equal(fixture.saved.at(-1).delivery, 'context_pending');
});

test('unsupported catalog retains the selected text sources and rejects executable or mismatched surface bindings', () => {
  const result = resultFor(), model = result.structuredContent.model;
  result.structuredContent.a2ui[0].createSurface.catalogId = 'urn:unknown';
  const state = selectChoice(ingestResult(null, result), 'choice-b');
  assert.equal(state.surface, null); assert.equal(state.surfaceError, 'UNSUPPORTED_CATALOG');
  const text = choicesText(model, state.selectedChoiceId);
  assert(text.includes('선택 상세: ' + model.choices[1].label));
  for (const source of state.dataModel.sources) assert(text.includes(source.ref));
  const executable = buildChoicesSurface(model); executable.createSurface.components.find(item => item.id === 'choices').action = {name: 'tasks.select'};
  assert.throws(() => validateSurface(executable, model), /UNSUPPORTED_COMPONENT/);
  const binding = buildChoicesSurface(model); binding.createSurface.components.find(item => item.id === 'choices').choices = {'@path': '/workflow'};
  assert.throws(() => validateSurface(binding, model), /UNSUPPORTED_BINDING/);
  assert.throws(() => resolveBinding({'@path': '/__proto__/constructor'}, {}), /INVALID_BINDING_PATH/);
  for (const flag of ['authorizesExecution', 'dispatchesTools', 'changesPersistentState'])
    assert.throws(() => validateChoicesModel({...model, [flag]: true}), /INVALID_CHOICES_MODEL/);
  const opaque = clone(model); opaque.choices[0].value = {opaqueRef: 'never-render'};
  assert.throws(() => validateChoicesModel(opaque), /INVALID_CHOICE/);
});
