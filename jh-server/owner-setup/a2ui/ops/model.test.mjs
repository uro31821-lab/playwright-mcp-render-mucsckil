import test from 'node:test';
import assert from 'node:assert/strict';
import {z} from 'zod';
import {buildOpsModel} from './model.mjs';
import {createOpsRequestSchema, createOpsModelSchema} from './request-schema.mjs';
import {opsFixture} from './fixtures.mjs';
import {opsText, formatOpsTime, opsContinuationLines} from './presentation.mjs';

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

function currentRevisionRequest() {
  const request=opsFixture();
  request.source.latestStoreRevision=request.source.storeRevision;
  request.source.latestObservedAt=request.source.observedAt;
  return request;
}
function setRecordedActive(request,id) {
  request.view.activeTaskId=id;
  for(const row of request.view.tasks) {
    row.activeHere=row.id===id;
    if(!row.activeHere) {
      row.card.nextStepUsable=false;
      if(row.card.menuRef)row.card.menuRef.usableHere=false;
    } else {
      row.threadId=request.view.scope.threadId;
      row.sameThread=true;
      row.card.binding.threadId=row.threadId;
      if(row.card.menuRef)row.card.menuRef.threadId=row.threadId;
      for(const effect of row.pendingEffects)effect.threadId=row.threadId;
    }
  }
  request.selectedTaskId=id??request.view.tasks[0]?.id;
  return request;
}
test('현재 업무와 별도로 선택한 상세를 혼동하지 않는다',()=>{
  const request=currentRevisionRequest();
  request.selectedTaskId='synthetic-waiting';
  const before=structuredClone(request),model=build(request);
  const lines=opsContinuationLines(model).join('\n');
  assert.match(lines,/원장상 현재 대화 업무: 가상 작업 A/);
  assert.match(lines,/현재 상세 선택은 위 업무와 다릅니다/);
  assert.match(lines,/원장에 기록된 다음 단계: 원문 조건 확인/);
  assert.doesNotMatch(lines,/원장상 현재 대화 업무: 가상 작업 B/);
  assert.match(opsText(model),/선택 상세: 가상 작업 B/);
  assert.deepEqual(request,before);
  assert.equal(model.authorizesExecution,false);
});
test('최신 원장 여부 미확인 또는 이전 버전은 현재 업무로 확정하지 않는다',()=>{
  for(const latest of [null,44]){
    const request=opsFixture();
    if(latest!==null){request.source.latestStoreRevision=latest;request.source.latestObservedAt=request.source.observedAt;}
    const lines=opsContinuationLines(build(request)).join('\n');
    assert.match(lines,/이전 또는 미확인 원장에 기록된 업무: 가상 작업 A/);
    assert.match(lines,/최신 원장과 같은 업무인지 다시 확인/);
    assert.doesNotMatch(lines,/원장상 현재 대화 업무:|원장에 기록된 다음 단계:/);
  }
});
test('현재 업무가 없거나 생략된 경우 첫 항목으로 대체하지 않는다',()=>{
  const request=setRecordedActive(currentRevisionRequest(),null);
  request.view.totalTasks++;
  request.view.omittedTasks++;
  request.selectedTaskId='synthetic-waiting';
  const lines=opsContinuationLines(build(request)).join('\n');
  assert.match(lines,/현재 대화에 연결된 업무가 표시 목록에서 확인되지 않음/);
  assert.match(lines,/표시되지 않은 업무 1건/);
  assert.match(lines,/이어갈 업무를 명시적으로 선택/);
  assert.doesNotMatch(lines,/원장상 현재 대화 업무:|원장에 기록된 다음 단계:/);
});
test('미확정 결과와 취소 후 결과 확인은 재개보다 우선한다',()=>{
  for(const id of ['synthetic-checking','synthetic-canceled']){
    const request=setRecordedActive(currentRevisionRequest(),id);
    const model=build(request),before=structuredClone(model);
    const lines=opsContinuationLines(model).join('\n');
    assert.match(lines,/기존 요청의 원 결과부터 확인 · 중복 실행 금지/);
    assert.doesNotMatch(lines,/원장에 기록된 다음 단계:/);
    assert.deepEqual(model,before);
    assert.equal(model.dispatchesTools,false);
    assert.equal(model.authorizesExecution,false);
  }
  const stale=setRecordedActive(currentRevisionRequest(),'synthetic-checking');
  stale.source.latestStoreRevision++;
  assert.match(opsContinuationLines(build(stale)).join('\n'),/원 결과 확인 전 재전송하지 않습니다/);
});
test('조건 변경과 종료 업무는 새 실행으로 연결하지 않는다',()=>{
  const review=build(setRecordedActive(currentRevisionRequest(),'synthetic-paused'));
  const closed=build(setRecordedActive(currentRevisionRequest(),'synthetic-completed'));
  const waiting=build(setRecordedActive(currentRevisionRequest(),'synthetic-waiting'));
  assert.match(opsContinuationLines(review).join('\n'),/변경된 조건과 이전 근거를 다시 검토/);
  assert.match(opsContinuationLines(closed).join('\n'),/완료·취소 기록은 자동 재개하지 않습니다/);
  assert.match(opsContinuationLines(waiting).join('\n'),/사용자 요청 또는 응답 확인 · 자동 재개 없음/);
  for(const model of [review,closed,waiting])assert.doesNotMatch(opsContinuationLines(model).join('\n'),/원장에 기록된 다음 단계:/);
});
