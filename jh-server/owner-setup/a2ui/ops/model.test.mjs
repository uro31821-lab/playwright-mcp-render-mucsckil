import test from 'node:test';
import assert from 'node:assert/strict';
import {z} from 'zod';
import {buildOpsModel} from './model.mjs';
import {createOpsRequestSchema, createOpsModelSchema} from './request-schema.mjs';
import {opsFixture} from './fixtures.mjs';
import {opsText, formatOpsTime} from './presentation.mjs';

const bindingKey = 'a'.repeat(64);
const build = request => buildOpsModel(request, {bindingKey});
const rejects = (request, code) => assert.throws(() => build(request), {code: 'A2UI_OPS_' + code});

test('existing cards, uncertainty and operations evidence remain separate and unchanged', () => {
  const request = opsFixture(), before = structuredClone(request), model = build(request);
  assert.equal(createOpsRequestSchema(z).safeParse(request).success, true);
  assert.equal(createOpsModelSchema(z).safeParse(model).success, true);
  assert.deepEqual(request, before);
  for (const row of model.tasks) assert.deepEqual(row.card, request.view.tasks.find(original => original.id === row.id).card);
  const waiting = model.tasks.find(row => row.status === 'awaiting_user');
  assert.equal(waiting.card.statusLabel, '사용자 응답 대기');
  assert.equal(waiting.card.nextStepUsable, false);
  const inspecting = model.tasks.find(row => row.id === 'synthetic-checking');
  assert.deepEqual(inspecting.card.effects.map(effect => effect.status), ['pending', 'unknown']);
  assert.equal(inspecting.card.resultNotice, '외부 결과 미확정');
  assert.equal(inspecting.card.nextStepUsable, false);
  const changed = model.tasks.find(row => row.status === 'paused');
  assert.equal(changed.card.completedSteps[0].valid, false);
  assert.equal(changed.card.effects[0].matchesCurrentConditions, false);
  assert.equal(changed.card.reviewNotice, '변경된 조건의 이전 결과 재검토 필요');
  const completed = model.tasks.find(row => row.status === 'completed');
  assert.equal(completed.card.statusLabel, '작업 기록상 완료');
  assert.equal(model.capabilities[0].operations.status, null);
  assert.equal(model.capabilities[0].operations.evidenceState, 'unconfirmed');
  assert.equal(model.authorizesExecution, false);
  assert.equal(model.dispatchesTools, false);
  assert.equal(model.changesPersistentState, false);
  model.tasks[0].card.title = 'isolated display copy';
  assert.deepEqual(request, before);
});

test('record, read and external-result timestamps never substitute for each other', () => {
  const request = opsFixture(), model = build(request);
  assert.equal(model.sourceUpdatedAt, '2026-11-17');
  assert.equal(model.observedAt, '2026-12-10T10:00:00+09:00');
  assert.equal(model.source.externalResultsCheckedAt, null);
  assert.equal(model.source.freshness, 'snapshot_only');
  assert.match(model.source.freshnessLabel, /재확인 안 함/);
  assert.equal(formatOpsTime(model.sourceUpdatedAt), '2026-11-17 (날짜만 기록)');
  assert.equal(formatOpsTime(null), '미확인');
  const text = opsText(model);
  assert.match(text, /외부 결과 확인 기록 시각: 미확인/);
  assert.match(text, /작업 기록상 완료와 비서 기능 검증 완료는 별개/);
  request.source.latestStoreRevision = 44;
  request.source.latestObservedAt = request.source.observedAt;
  const stale = build(request);
  assert.equal(stale.source.freshness, 'stale');
  assert.match(stale.source.freshnessLabel, /현재 업무 상태로 사용할 수 없음/);
  assert.deepEqual(stale.tasks, model.tasks);
  request.source.latestStoreRevision = 43;
  const matched = build(request);
  assert.equal(matched.source.freshness, 'revision_matched');
  assert.match(matched.source.freshnessLabel, /원장 버전 일치.*외부 결과 확인과 별도/);
  assert.equal(matched.source.externalResultsCheckedAt, null);
  const future = opsFixture(); future.source.externalResultsCheckedAt = '2026-12-11T00:00:00+09:00';
  rejects(future, 'TIME_MISMATCH');
});

test('source, task, thread and condition bindings cannot silently cross scopes', () => {
  const source = opsFixture(); source.source.storeRevision++;
  rejects(source, 'SOURCE_BINDING_MISMATCH');
  const thread = opsFixture(); thread.view.tasks[0].card.binding.threadId = 'other-thread';
  rejects(thread, 'TASK_BINDING_MISMATCH');
  const task = opsFixture(); task.view.tasks[0].card.binding.taskId = task.view.tasks[1].id;
  rejects(task, 'TASK_BINDING_MISMATCH');
  const condition = opsFixture(); condition.view.tasks.find(row => row.status === 'paused').card.effects[0].matchesCurrentConditions = true;
  rejects(condition, 'CONDITION_MISMATCH');
  const usable = opsFixture(); usable.view.tasks.find(row => row.id === 'synthetic-checking').card.nextStepUsable = true;
  rejects(usable, 'CARD_SAFETY_MISMATCH');
  const missingNotice = opsFixture(); missingNotice.view.tasks.find(row => row.id === 'synthetic-checking').card.resultNotice = null;
  rejects(missingNotice, 'CARD_SAFETY_MISMATCH');
});

test('stopped old menu references stay inert while pending result inspection is preserved', () => {
  for (const status of ['paused', 'canceled']) {
    const request = opsFixture(), row = request.view.tasks.find(task => task.status === status);
    row.card.menuRef = {id: 'synthetic-preserved-old-menu', threadId: row.threadId, usableHere: false};
    if (status === 'paused') {
      row.requiresResultInspection = true; row.nextAction = 'inspect_result'; row.requiresUserRequest = true;
      row.card.resultNotice = '외부 결과 미확정'; row.card.nextActionLabel = '요청 시 원 결과만 확인';
      row.pendingEffects.push({id: 'synthetic-paused-pending', status: 'pending', threadId: row.threadId});
      row.card.effects.push({id: 'synthetic-paused-pending', description: '중단 이전 결과 확인 대기', status: 'pending',
        evidenceRefs: [], sourceRef: request.source.ref + '/paused', conditionRevision: 2,
        updatedAt: row.updatedAt, matchesCurrentConditions: true});
    }
    request.selectedTaskId = row.id;
    const model = build(request), normalized = model.tasks.find(task => task.id === row.id);
    assert.deepEqual(normalized.card, row.card);
    assert.equal(normalized.mayResume, false);
    assert.equal(normalized.card.nextStepUsable, false);
    assert.match(opsText(model), /요청 시 원 결과만 확인/);
    assert.match(opsText(model), /현재 사용할 수 없는 기록/);
    row.card.menuRef.usableHere = true;
    rejects(request, 'MENU_BINDING_MISMATCH');
  }
});

test('selection has no state effect, is scoped to supplied tasks and does not change source identity', () => {
  const request = opsFixture(), first = build(request);
  request.selectedTaskId = 'synthetic-completed';
  const selected = build(request);
  assert.equal(selected.taskId, first.taskId);
  assert.equal(selected.sourceRevision, first.sourceRevision);
  assert.deepEqual(selected.tasks, first.tasks);
  assert.match(opsText(selected), /담당 비서 기능 검증 기록: 미확인 · 근거 미확인/);
  assert.doesNotMatch(opsText(selected, {includeSources: false}), /https:\/\/example\.invalid/);
  assert.doesNotMatch(opsText(selected), /synthetic-manager-thread|personal-jh/);
  request.selectedTaskId = 'not-in-view'; rejects(request, 'SELECTION_INVALID');
  const otherOwner = buildOpsModel(opsFixture(), {bindingKey: 'b'.repeat(64)});
  assert.notEqual(otherOwner.taskId, first.taskId);
  assert.equal(otherOwner.sourceRevision, first.sourceRevision);
  const reordered = Object.fromEntries(Object.entries(opsFixture()).reverse());
  assert.equal(build(reordered).sourceRevision, first.sourceRevision);
  const changed = opsFixture(); changed.view.tasks[0].card.nextActionLabel = '기존 관리자 검토 안내';
  assert.notEqual(build(changed).sourceRevision, first.sourceRevision);
});

test('a valid empty source is displayed as empty; failed or missing source is never converted to empty', () => {
  const request = opsFixture();
  request.view.tasks = []; request.view.totalTasks = 0; request.view.omittedTasks = 0;
  request.view.activeTaskId = null; request.selectedTaskId = null;
  const model = build(request);
  assert.equal(model.selectedTaskId, null);
  assert.equal(model.summary.totalTasks, 0);
  assert.ok(model.summary.counts.every(row => row.count === 0));
  assert.match(opsText(model), /기록된 작업 없음/);
  const missing = structuredClone(request); delete missing.source;
  rejects(missing, 'REQUEST_INVALID');
  const failed = structuredClone(request); failed.view = {error: 'read_failed'};
  rejects(failed, 'REQUEST_INVALID');
  const omitted = structuredClone(request); omitted.view.totalTasks = 1; omitted.view.omittedTasks = 1;
  rejects(omitted, 'TASK_COUNT_MISMATCH');
});

test('assignment review remains an inert original record and non-JSON input is rejected before parsing', () => {
  const request = opsFixture();
  request.view.tasks[0].card.assignmentReview = {status: 'unobserved', reason: 'STALE_TASK_CONDITIONS',
    label: '현재 업무의 판단 근거를 다시 확인', authorizesExecution: false};
  request.view.tasks[0].card.nextStepUsable = false;
  request.view.tasks[0].card.nextActionLabel = '현재 업무의 판단 근거를 다시 확인';
  const model = build(request);
  assert.deepEqual(model.tasks[0].card.assignmentReview, request.view.tasks[0].card.assignmentReview);
  assert.match(opsText(model), /기존 배정 검토: 현재 업무의 판단 근거를 다시 확인/);
  const bad = opsFixture(); Object.defineProperty(bad, 'hidden', {get() {throw new Error('must not execute');}, enumerable: true});
  rejects(bad, 'INVALID_JSON');
  assert.throws(() => buildOpsModel(opsFixture(), {bindingKey: 'unverified'}), {code: 'A2UI_OPS_AUTHENTICATED_BINDING_REQUIRED'});
  const exceeded = opsFixture(); exceeded.view.tasks = Array.from({length: 31}, () => structuredClone(exceeded.view.tasks[0]));
  rejects(exceeded, 'REQUEST_INVALID');
});
