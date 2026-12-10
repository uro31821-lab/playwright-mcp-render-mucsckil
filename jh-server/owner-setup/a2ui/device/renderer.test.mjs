import test from 'node:test';
import assert from 'node:assert/strict';
import {deviceFixture, syntheticDeviceObservation} from './fixtures.mjs';
import {buildDeviceModel, deviceContextBinding} from './model.mjs';
import {buildDeviceSurface} from './surface.mjs';
import {deviceText, deviceSelectionMessage} from './presentation.mjs';
import {validateDeviceModel, validateSurface, makeDataModel, resolveBinding, ingestResult,
  selectOption, reviewOption, cancelReview, selectionSnapshot, widgetSnapshot, createDeviceController} from './renderer.js';

const key = 'a'.repeat(64), now = Date.parse('2026-12-10T01:01:02.000Z'), clone = value => structuredClone(value);
function resultFor(request = deviceFixture(), observationState = null, optionId = 'option-a') {
  const input = clone(request);
  if (observationState) input.execution = {commandId: 'd'.repeat(32), optionId};
  const model = buildDeviceModel(input, {bindingKey: key, now: observationState ? now + 4000 : now,
    ...(observationState ? {readObservation: () => syntheticDeviceObservation(observationState, optionId)} : {})});
  return {structuredContent: {status: 'ready', model, contextBinding: deviceContextBinding(key, model), a2ui: [buildDeviceSurface(model)]}};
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
  const controller = createDeviceController(fixture.bridge); controller.accept(result);
  controller.choose('option-b'); controller.review(); return controller;
}
function noObservationInSnapshot(snapshot) {
  assert.deepEqual(Object.keys(snapshot).sort(), ['contextBinding', 'delivery', 'handoff', 'schema', 'selectedOptionId', 'sourceRevision', 'taskId', 'view']);
  assert.deepEqual(Object.keys(snapshot.handoff).sort(), ['contextBinding', 'optionId', 'schema', 'sourceRevision', 'taskId']);
  for (const hidden of ['observation', 'requestBinding', 'nativeCode', 'requestedAt', 'observedAt', 'checkedAt', 'commandId', 'deviceId'])
    assert(!JSON.stringify(snapshot).includes('"' + hidden + '"'));
}

test('camera and audio show supplied settings and timestamps without native IDs, commands or default selection', () => {
  for (const [domain, label] of [['camera', '카비서'], ['audio', '이비서']]) {
    const request = deviceFixture(domain), before = clone(request), result = resultFor(request), model = result.structuredContent.model;
    assert.equal(validateDeviceModel(model), model); assert.equal(model.assistantLabel, label);
    assert.equal(model.selectedOptionId, null); assert.equal(makeDataModel(model, null).selected, null);
    assert.equal(model.observation.state, 'not_requested');
    assert.equal(validateSurface(result.structuredContent.a2ui[0], model).catalogId, 'urn:jh:a2ui:device:0.1.0');
    const state = selectOption(ingestResult(null, result), 'option-a');
    const prose = deviceSelectionMessage(model, selectionSnapshot(state)), fallback = deviceText(model, 'option-a');
    assert(fallback.startsWith('🏴‍☠️ ' + label + ': 설정 선택과 기기 응답'));
    assert(fallback.includes('업무 기록 시각: 2026-12-10 10:00:00 (한국 시각)'));
    assert(fallback.includes('마지막 기기 응답 상태: 설정 선택 대기'));
    assert(prose.includes(model.options[0].label)); assert(prose.includes(model.target.label));
    assert(prose.includes('접수 결과와 실제 기기 적용 응답을 구분'));
    for (const field of model.options[0].fields) {assert(prose.includes(field.value)); assert(fallback.includes(field.value));}
    for (const hidden of [model.taskId, model.sourceRevision, model.source.taskId, model.source.threadId,
      result.structuredContent.contextBinding, request.target.deviceId, '"settings"', '"command"']) {
      assert(!prose.includes(hidden)); assert(!fallback.includes(hidden));
    }
    assert(!JSON.stringify(model).includes(request.target.deviceId));
    for (const source of state.dataModel.sources) assert(fallback.includes(source.ref));
    assert.deepEqual(request, before);
    const invalid = clone(model); invalid.target.deviceId = 'must-not-enter-display';
    assert.throws(() => validateDeviceModel(invalid), /INVALID_TARGET/);
  }
  const model = resultFor().structuredContent.model; model.options[0].fields.push({label: '추가 확인', value: null});
  assert.equal(validateDeviceModel(model), model); assert(deviceText(model).includes('추가 확인: 미확인'));
});

test('option, review, back and cancel stay local and persist only selection and delivery', () => {
  const fixture = bridgeFixture(), controller = reviewedController(fixture);
  assert.equal(controller.getState().view, 'review'); controller.cancel();
  assert.equal(controller.getState().selectedOptionId, 'option-b'); assert.equal(controller.getState().view, 'browse');
  controller.review(); controller.cancel();
  assert.deepEqual(fixture.contexts, []); assert.deepEqual(fixture.messages, []);
  assert(fixture.saved.every(saved => saved.delivery === 'idle'));
  noObservationInSnapshot(widgetSnapshot(controller.getState()));
  assert.equal(selectionSnapshot(controller.getState()).schema, 'jh.a2ui.device-selection.v1');
});

test('explicit confirmation waits for context ACK, checkpoints sending first and suppresses duplicate delivery', async () => {
  const ack = deferred(), sent = deferred(), fixture = bridgeFixture({context: () => ack.promise, message: () => sent.promise});
  const controller = reviewedController(fixture), pending = controller.confirm();
  assert.equal(controller.getState().delivery, 'context_pending'); assert.equal(fixture.contexts.length, 1); assert.equal(fixture.messages.length, 0);
  assert.deepEqual(await controller.confirm(), {status: 'context_pending'}); assert.throws(() => controller.choose('option-a'), /DELIVERY_LOCKED/);
  ack.resolve(true); await Promise.resolve();
  assert.equal(fixture.messages.length, 1); assert.equal(fixture.saved.at(-1).delivery, 'sending');
  assert(fixture.events.indexOf('save:sending') < fixture.events.indexOf('message'));
  assert.deepEqual(Object.keys(fixture.contexts[0]).sort(), ['confirmedSelection', 'selectedOptionId', 'sourceRevision', 'taskId']);
  assert.deepEqual(fixture.contexts[0].confirmedSelection, selectionSnapshot(controller.getState()));
  sent.resolve({status: 'accepted'}); assert.deepEqual(await pending, {status: 'accepted'});
  assert.equal(controller.getState().model.observation.state, 'not_requested', 'A message receipt must not claim native application');
  assert.deepEqual(await controller.confirm(), {status: 'accepted'}); assert.equal(fixture.messages.length, 1);
});

test('same-source native updates keep local option and accepted or unknown locks independently of the response target', async () => {
  for (const delivery of ['accepted', 'unknown']) {
    const fixture = bridgeFixture({message: async () => ({status: delivery})}), controller = reviewedController(fixture);
    await controller.confirm();
    for (const observationState of ['applied', 'waiting', 'unknown']) {
      const incoming = resultFor(deviceFixture(), observationState, 'option-a');
      assert.equal(incoming.structuredContent.model.selectedOptionId, 'option-a');
      controller.accept(incoming); const state = controller.getState();
      assert.equal(state.selectedOptionId, 'option-b'); assert.equal(state.delivery, delivery);
      assert.equal(state.surfaceError, null, 'Validate the incoming server surface before projecting the local selection');
      assert.deepEqual(state.dataModel.observation, incoming.structuredContent.model.observation);
      assert.equal(state.model.observation.optionId, 'option-a');
      assert(deviceText(state.model, state.selectedOptionId).includes('응답 대상 설정: ' + state.model.options[0].label));
      assert(!deviceText(state.model).includes('SYNTHETIC_ONLY')); noObservationInSnapshot(fixture.saved.at(-1));
      assert.deepEqual(await controller.confirm(), {status: delivery}); assert.equal(fixture.messages.length, 1);
    }
  }
});

test('reopen maps pending to unknown and reads native evidence solely from the current result', () => {
  const original = resultFor(), selected = reviewOption(selectOption(ingestResult(null, original), 'option-b'));
  for (const delivery of ['context_pending', 'sending', 'unknown', 'accepted']) {
    const stored = widgetSnapshot({...selected, delivery});
    const applied = resultFor(deviceFixture(), 'applied');
    const reopened = ingestResult(null, applied, stored);
    assert.equal(reopened.selectedOptionId, 'option-b');
    assert.equal(reopened.delivery, delivery === 'accepted' ? 'accepted' : 'unknown');
    assert.equal(reopened.model.observation.state, 'applied');
    assert.equal(reopened.model.observation.checkedAt, '2026-12-10T01:01:03.000Z');
    const oldResult = ingestResult(null, original, widgetSnapshot(reopened));
    assert.equal(oldResult.model.observation.state, 'not_requested', 'An applied observation cannot come from widget state');
    noObservationInSnapshot(widgetSnapshot(reopened));
    if (delivery !== 'accepted') {
      assert.throws(() => selectOption(reopened, 'option-a'), /DELIVERY_LOCKED/);
      assert.equal(cancelReview(reopened).delivery, 'unknown');
    }
  }
  const stored = widgetSnapshot(selected);
  assert.equal(ingestResult(null, original, {...stored, observation: syntheticDeviceObservation('applied')}).selectedOptionId, null);
  const changed = deviceFixture(); changed.taskDigest = 'e'.repeat(64);
  assert.equal(ingestResult(null, resultFor(changed), stored).selectedOptionId, null);
  assert.equal(ingestResult(null, original, {...stored, contextBinding: 'e'.repeat(64)}).selectedOptionId, null);
});

test('older or equal-time conflicting native snapshots cannot resurrect applied status', () => {
  const base = resultFor(), selected = {...reviewOption(selectOption(ingestResult(null, base), 'option-b')), delivery: 'unknown'};
  const applied = resultFor(deviceFixture(), 'applied'), unknown = resultFor(deviceFixture(), 'unknown');
  const confirmed = ingestResult(selected, applied), latest = ingestResult(confirmed, unknown);
  assert.equal(latest.model.observation.state, 'unknown');
  const delayed = ingestResult(latest, applied);
  assert.deepEqual(delayed.model.observation, latest.model.observation);
  assert.equal(delayed.selectedOptionId, 'option-b'); assert.equal(delayed.delivery, 'unknown'); assert.equal(delayed.surfaceError, null);
  const equal = clone(applied); equal.structuredContent.model.observation.checkedAt = latest.model.observation.checkedAt;
  equal.structuredContent.model.observation.requestBinding = 'e'.repeat(64);
  equal.structuredContent.a2ui = [buildDeviceSurface(equal.structuredContent.model)];
  const conflict = ingestResult(latest, equal);
  assert.equal(conflict.model.observation.state, 'unknown'); assert.equal(conflict.model.observation.requestBinding, null);
  assert.equal(conflict.model.observation.checkedAt, latest.model.observation.checkedAt);
  assert.equal(conflict.selectedOptionId, 'option-b'); assert.equal(conflict.delivery, 'unknown');
  assert.equal(ingestResult(conflict, equal).model.observation.state, 'unknown');
  const contradictory = clone(applied); contradictory.structuredContent.model.observation.requestBinding = 'e'.repeat(64);
  contradictory.structuredContent.a2ui = [buildDeviceSurface(contradictory.structuredContent.model)];
  assert.equal(ingestResult(confirmed, contradictory).model.observation.state, 'unknown');
  noObservationInSnapshot(widgetSnapshot(conflict));
});

test('source replacement or teardown during ACK prevents old-message delivery; unsupported and refused hosts send nothing', async () => {
  for (const reason of ['source', 'dispose']) {
    const ack = deferred(), fixture = bridgeFixture({context: () => ack.promise}), controller = reviewedController(fixture);
    const pending = controller.confirm();
    if (reason === 'source') {
      const changed = deviceFixture(); changed.taskDigest = 'e'.repeat(64);
      assert.throws(() => controller.accept(resultFor(changed)), /MODEL_SCOPE_MISMATCH/);
      assert.equal(controller.getState().sourceChanged, true); assert.equal(controller.getState().delivery, 'unknown');
      assert.throws(() => controller.choose('option-a'), /SOURCE_CHANGED/);
    } else controller.dispose();
    ack.resolve(true); assert.deepEqual(await pending, {status: 'unknown'}); assert.deepEqual(fixture.messages, []);
    assert(['context_pending', 'unknown'].includes(fixture.saved.at(-1).delivery));
  }
  for (const options of [{supported: false}, {context: async () => false}]) {
    const fixture = bridgeFixture(options), controller = reviewedController(fixture);
    assert(['unsupported', 'rejected'].includes((await controller.confirm()).status));
    assert.equal(controller.getState().selectedOptionId, 'option-b'); assert.deepEqual(fixture.messages, []);
  }
});

test('unsupported catalog preserves text and sources while executable or mismatched surface bindings are rejected', () => {
  const result = resultFor(), model = result.structuredContent.model;
  result.structuredContent.a2ui[0].createSurface.catalogId = 'urn:unknown';
  const state = selectOption(ingestResult(null, result), 'option-a');
  assert.equal(state.surface, null); assert.equal(state.surfaceError, 'UNSUPPORTED_CATALOG');
  const prose = deviceText(model, state.selectedOptionId);
  for (const source of state.dataModel.sources) assert(prose.includes(source.ref));
  const surface = buildDeviceSurface(model); surface.createSurface.components[2].target = {'@path': '/options'};
  assert.throws(() => validateSurface(surface, model), /UNSUPPORTED_BINDING/);
  const executable = buildDeviceSurface(model); executable.createSurface.components[3].action = {tool: 'life_android_camera_settings_v2'};
  assert.throws(() => validateSurface(executable, model), /UNSUPPORTED_COMPONENT/);
  assert.throws(() => resolveBinding({'@path': '/__proto__'}, state.dataModel), /INVALID_BINDING_PATH/);
  assert.throws(() => validateDeviceModel({...model, dispatchesTools: true}), /INVALID_DEVICE_MODEL/);
});
