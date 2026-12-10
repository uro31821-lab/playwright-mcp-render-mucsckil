import test from 'node:test';
import assert from 'node:assert/strict';
import {opsFixture} from './fixtures.mjs';
import {buildOpsModel} from './model.mjs';
import {buildOpsSurface} from './surface.mjs';
import {CATALOG_ID, validateOpsModel, validateSurface, makeDataModel, resolveBinding,
  ingestResult, selectTask, selectionSnapshot, textFallback} from './renderer.js';

const clone = value => structuredClone(value);
const modelFor = (request = opsFixture(), bindingKey = 'a'.repeat(64)) => buildOpsModel(request, {bindingKey});
const resultFor = model => ({structuredContent: {status: 'ready', model, a2ui: [buildOpsSurface(model)]}});

test('ops displays the original manager card, independent timestamps and observed counts', () => {
  const request = opsFixture(), before = clone(request), model = modelFor(request);
  assert.equal(validateOpsModel(model), model);
  assert.deepEqual(request, before, 'Projection and surface construction do not mutate a manager view');
  assert.deepEqual(model.tasks.map(row => row.card), request.view.tasks.map(row => row.card));
  assert.equal(model.source.recordedAt, '2026-11-17');
  assert.equal(model.source.observedAt, '2026-12-10T10:00:00+09:00');
  assert.equal(model.source.externalResultsCheckedAt, null);
  assert.equal(model.source.freshness, 'snapshot_only');
  assert.equal(model.summary.counts.reduce((total, row) => total + row.count, 0), 6);
  assert(model.summary.counts.every(row => row.count === 1));
  const surface = buildOpsSurface(model);
  assert.equal(validateSurface(surface, model), surface.createSurface);
  assert.equal(surface.createSurface.catalogId, CATALOG_ID);
  assert.equal(surface.createSurface.sendDataModel, false);
  assert.deepEqual(surface.createSurface.components.map(component => component.component),
    ['Column', 'Text', 'OpsSnapshot', 'OpsCounts', 'OpsTaskTable', 'OpsTaskDetail', 'SourceLinks']);
  assert.equal(surface.createSurface.components.find(component => component.id === 'title').text, '작업 진행표');
  assert.deepEqual(surface.createSurface.dataModel, makeDataModel(model, model.selectedTaskId));
  assert.equal(resolveBinding({'@path': '/selected/card/title'}, surface.createSurface.dataModel), request.view.tasks[0].card.title);
  assert(model.tasks.every(row => row.mayResume === false));
});

test('detail selection preserves pending, unknown, stale-condition and completed-work meanings', () => {
  const model = modelFor(), state = ingestResult(null, resultFor(model)), original = clone(model);
  const checking = selectTask(state, 'synthetic-checking');
  assert.deepEqual(checking.dataModel.selected.card.effects.map(effect => effect.status), ['pending', 'unknown']);
  assert.equal(checking.dataModel.selected.card.resultNotice, '외부 결과 미확정');
  assert.equal(checking.dataModel.selected.card.nextStepUsable, false);
  assert.equal(checking.dataModel.selected.requiresUserRequest, true);
  assert.deepEqual(checking.dataModel.sources.map(source => source.ref), [model.source.ref,
    ...checking.dataModel.selected.card.effects.map(effect => effect.sourceRef)]);
  const paused = selectTask(state, 'synthetic-paused');
  assert.equal(paused.dataModel.selected.card.completedSteps[0].valid, false);
  assert.equal(paused.dataModel.selected.card.effects[0].matchesCurrentConditions, false);
  assert.match(textFallback(paused), /변경된 조건의 이전 결과 재검토 필요/);
  assert.match(textFallback(paused), /이전 조건의 기록/);
  const completed = selectTask(state, 'synthetic-completed');
  assert.equal(completed.dataModel.selected.card.statusLabel, '작업 기록상 완료');
  assert.equal(model.capabilities[0].operations.evidenceState, 'unconfirmed');
  assert.match(textFallback(completed), /담당 비서 기능 검증 기록: 미확인/);
  const canceled = selectTask(state, 'synthetic-canceled');
  assert.equal(canceled.dataModel.selected.card.statusLabel, '취소');
  assert.equal(canceled.dataModel.selected.receiptRecoveryOnly, true);
  assert.match(textFallback(canceled), /원 결과 확인만 필요한 기록/);
  assert.deepEqual(model, original, 'Every selection only changes the local selected detail');
  assert.equal(state.selectedTaskId, 'synthetic-ready');
});

test('selection recovery is scoped to task and source revision; new surface uses its explicit default', () => {
  const model = modelFor(), result = resultFor(model), initial = ingestResult(null, result);
  const selected = selectTask(initial, 'synthetic-paused'), snapshot = selectionSnapshot(selected);
  assert.deepEqual(Object.keys(snapshot).sort(), ['selectedTaskId', 'sourceRevision', 'taskId']);
  assert.equal(ingestResult(null, result, snapshot).selectedTaskId, 'synthetic-paused');
  assert.equal(ingestResult(selected, result).selectedTaskId, 'synthetic-paused');
  const explicit = resultFor({...model, selectedTaskId: 'synthetic-completed'});
  assert.equal(ingestResult(selected, explicit).selectedTaskId, 'synthetic-completed');
  for (const foreign of [{...snapshot, taskId: 'other-task'}, {...snapshot, sourceRevision: 'b'.repeat(64)}])
    assert.equal(ingestResult(null, result, foreign).selectedTaskId, 'synthetic-ready');
  assert.throws(() => selectTask(initial, 'synthetic-completed', {...snapshot, taskId: 'other-task'}), /SELECTION_SCOPE_MISMATCH/);
  assert.throws(() => selectTask(initial, 'missing-task'), /UNKNOWN_TASK/);
  assert.throws(() => ingestResult(initial, resultFor(modelFor(opsFixture(), 'b'.repeat(64)))), /MODEL_SCOPE_MISMATCH/);
  const changed = opsFixture(); changed.source.observedAt = '2026-12-10T10:01:00+09:00';
  assert.throws(() => ingestResult(initial, resultFor(modelFor(changed))), /MODEL_SCOPE_MISMATCH/);
});

test('unknown catalog falls back to the selected original text and sources without workflow actions', () => {
  const model = modelFor(), result = resultFor(model);
  result.structuredContent.a2ui[0].createSurface.catalogId = 'urn:unknown';
  const state = selectTask(ingestResult(null, result), 'synthetic-checking');
  assert.equal(state.surface, null); assert.equal(state.surfaceError, 'UNSUPPORTED_CATALOG');
  const fallback = textFallback(state);
  assert.match(fallback, /^🏴‍☠️ 비서관리비서: 작업 진행표/);
  assert.match(fallback, /선택 상세: 가상 작업 C · 외부 결과 미확정/);
  assert.match(fallback, /외부 결과 확인 기록 시각: 미확인/);
  assert.match(fallback, /읽기 전용 · 실행·재개·승인·저장 없음/);
  for (const source of state.dataModel.sources) assert(fallback.includes(source.ref));
  const noDuplicatedSources = textFallback(state, '', {includeSources: false});
  assert(!noDuplicatedSources.includes('https://'));
  for (const hidden of [model.taskId, model.source.threadId, state.dataModel.selected.card.binding.threadId])
    assert(!noDuplicatedSources.includes(hidden));
});

test('empty and stale views are explicit, while invalid bindings, counts and authority fail closed', () => {
  const request = opsFixture(); request.view.tasks = []; request.view.totalTasks = 0;
  request.view.activeTaskId = null; request.selectedTaskId = null;
  const empty = modelFor(request), emptyState = ingestResult(null, resultFor(empty));
  assert.equal(emptyState.dataModel.selected, null);
  assert.equal(emptyState.selectedTaskId, null);
  assert(empty.summary.counts.every(row => row.count === 0));
  assert.match(textFallback(emptyState), /기록된 작업 없음/);
  const staleRequest = opsFixture(); staleRequest.source.latestStoreRevision = 44;
  staleRequest.source.latestObservedAt = staleRequest.source.observedAt;
  const stale = modelFor(staleRequest);
  assert.equal(validateOpsModel(stale).source.freshness, 'stale');
  assert.match(textFallback(ingestResult(null, resultFor(stale))), /이전 원장 버전 스냅샷/);
  const model = modelFor(), modifiedCount = clone(model); modifiedCount.summary.counts[0].count = 2;
  assert.throws(() => validateOpsModel(modifiedCount), /INVALID_STATUS_COUNT/);
  for (const property of ['authorizesExecution', 'dispatchesTools', 'changesPersistentState'])
    assert.throws(() => validateOpsModel({...model, [property]: true}), /INVALID_OPS_MODEL/);
  const surface = buildOpsSurface(model); surface.createSurface.components[4].tasks = {'@path': '/capabilities'};
  assert.throws(() => validateSurface(surface, model), /UNSUPPORTED_BINDING/);
  const executable = buildOpsSurface(model); executable.createSurface.components[4].action = {name: 'continue'};
  assert.throws(() => validateSurface(executable, model), /UNSUPPORTED_COMPONENT_PROPERTY/);
  assert.throws(() => resolveBinding({'@path': '/__proto__/constructor'}, {}), /INVALID_BINDING_PATH/);
  const mismatched = clone(buildOpsSurface(model)); mismatched.createSurface.dataModel.selected.card.nextStepUsable = false;
  assert.throws(() => validateSurface(mismatched, model), /SURFACE_MODEL_MISMATCH/);
});
