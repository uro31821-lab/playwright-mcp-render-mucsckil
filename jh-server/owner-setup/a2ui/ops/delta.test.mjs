import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {buildOpsModel} from './model.mjs';
import {buildOpsChatUpdate,compareOpsRows} from './delta.mjs';
import {opsFixture} from './fixtures.mjs';
import {opsText} from './presentation.mjs';

const key='a'.repeat(64);
const build=request=>buildOpsModel(request,{bindingKey:key});
function prior(selected='synthetic-waiting') {
  const request=opsFixture();
  request.selectedTaskId=selected;
  const model=build(request);
  const contextBinding=createHash('sha256').update(key+'\n'+model.taskId+'\n'+model.sourceRevision).digest('hex');
  return {request,taskId:model.taskId,sourceRevision:model.sourceRevision,contextBinding};
}
function next(previous,revision=44) {
  const request=structuredClone(previous.request);
  delete request.selectedTaskId;
  request.view.scope.taskRevision=revision;
  for(const row of request.view.tasks)row.card.binding.storeRevision=revision;
  request.source.storeRevision=revision;
  request.source.latestStoreRevision=revision;
  request.source.observedAt='2026-12-10T10:05:00+09:00';
  request.source.latestObservedAt=request.source.observedAt;
  return request;
}

test('기존 전체 조회 응답과 권한을 유지한다',()=>{
  const request=opsFixture(),model=build(request);
  const result=buildOpsChatUpdate(request,undefined,key);
  assert.deepEqual(result.model,model);
  assert.equal(result.text,opsText(model));
  assert.equal(result.model.authorizesExecution,false);
});
test('변경 항목만 요약하고 이전 선택을 같은 식별자로 유지한다',()=>{
  const previous=prior(),current=next(previous);
  current.view.tasks[1].card.nextActionLabel='추가 자료 확인 필요';
  const originals=structuredClone({previous,current});
  const result=buildOpsChatUpdate(current,previous,key);
  assert.equal(result.model.selectedTaskId,'synthetic-waiting');
  assert.match(result.text,/추가 표시 0건 · 변경 1건 · 표시 제외 0건/);
  assert.match(result.text,/변경: 가상 작업 B/);
  assert.match(result.text,/원래 다음 안내: 추가 자료 확인 필요/);
  assert.match(result.text,/상세 선택 유지: 가상 작업 B/);
  assert.doesNotMatch(result.text,/변경: 가상 작업 A/);
  assert.match(result.text,/현재 작업 목록 \(새 선택용 전체 번호\)/);
  assert.match(result.text,/원 결과 확인 필요/);
  assert.equal(result.model.dispatchesTools,false);
  assert.equal(result.model.changesPersistentState,false);
  assert.deepEqual({previous,current},originals);
  assert.equal(result.model.sourceRevision,build(current).sourceRevision);
});
test('공통 원장 버전이나 조회 시각만 갱신되면 모든 업무를 변경으로 계산하지 않는다',()=>{
  const previous=prior(),current=next(previous);
  const result=buildOpsChatUpdate(current,previous,key);
  assert.match(result.text,/추가 표시 0건 · 변경 0건 · 표시 제외 0건/);
  assert.match(result.text,/표시 업무·상태에는 변경이 없습니다/);
  assert.equal(result.model.selectedTaskId,'synthetic-waiting');
});
test('목록 순서 변경 시 번호를 재사용하지 않고 선택 항목 식별자를 보존한다',()=>{
  const previous=prior(),current=next(previous);
  current.view.tasks.reverse();
  const result=buildOpsChatUpdate(current,previous,key);
  assert.match(result.text,/목록 순서 또는 구성 변경/);
  assert.match(result.text,/이전 번호를 새 번호로 해석하지 않습니다/);
  assert.equal(result.model.selectedTaskId,'synthetic-waiting');
  assert.match(result.text,/5\. 가상 작업 B/);
});
test('이전 선택이 목록에서 빠지거나 새 선택이 명시되면 전체 조회로 돌아간다',()=>{
  const previous=prior(),removed=next(previous);
  removed.view.tasks=removed.view.tasks.filter(r=>r.id!=='synthetic-waiting');
  removed.view.omittedTasks++;
  const result=buildOpsChatUpdate(removed,previous,key);
  assert.match(result.text,/이전 선택이 표시 목록에서 빠졌습니다/);
  assert.match(result.text,/새 선택이 필요합니다/);
  assert.notEqual(result.model.selectedTaskId,'synthetic-waiting');
  const explicit=next(previous);
  explicit.selectedTaskId='synthetic-paused';
  const changed=buildOpsChatUpdate(explicit,previous,key);
  assert.match(changed.text,/새 상세 항목을 명시적으로 선택/);
  assert.equal(changed.model.selectedTaskId,'synthetic-paused');
});
test('다른 대화 결속·변경된 이전 요청·다른 원본을 대조하지 않는다',()=>{
  const previous=prior(),current=next(previous);
  const wrong={...previous,contextBinding:'f'.repeat(64)};
  assert.match(buildOpsChatUpdate(current,wrong,key).text,/이전 기록을 대조할 수 없습니다/);
  const altered=structuredClone(previous);
  altered.request.view.tasks[1].card.nextActionLabel='다른 이전 기록';
  assert.match(buildOpsChatUpdate(current,altered,key).text,/이전 기록을 대조할 수 없습니다/);
  const other=next(previous);
  other.source.ref+='-other';
  assert.match(buildOpsChatUpdate(other,previous,key).text,/이전 기록을 대조할 수 없습니다/);
  assert.match(buildOpsChatUpdate(current,previous,'b'.repeat(64)).text,/이전 기록을 대조할 수 없습니다/);
});
test('최신 여부 미확인·과거 자료·같은 버전의 상충 내용은 부분 갱신하지 않는다',()=>{
  const previous=prior(),stale=next(previous);
  stale.source.latestStoreRevision=45;
  assert.match(buildOpsChatUpdate(stale,previous,key).text,/현재 원장 최신 버전 미확인/);
  const old=next(previous,42);
  assert.match(buildOpsChatUpdate(old,previous,key).text,/현재 자료가 이전 기록보다 오래되었습니다/);
  const conflict=next(previous,43);
  conflict.view.tasks[1].card.nextActionLabel='상충 내용';
  assert.match(buildOpsChatUpdate(conflict,previous,key).text,/같은 원장 버전의 기록 내용이 서로 다릅니다/);
});
test('표시 제외와 담당 기능 변경을 실제 완료로 오인하지 않는다',()=>{
  const previous=prior(),current=next(previous);
  current.view.tasks=current.view.tasks.filter(r=>r.id!=='synthetic-completed');
  current.view.omittedTasks++;
  current.view.capabilities[0].operations.remainingVerification='새 검증 기록 확인 필요';
  // Unconfirmed capabilities cannot carry partial operations metadata: use
  // an otherwise valid model clone to verify the display comparison itself.
  const capability=structuredClone(build(previous.request));
  capability.capabilities[0].label='다른 표시 이름';
  assert.equal(compareOpsRows(build(previous.request),capability).capabilitiesChanged,true);
  current.view.capabilities=structuredClone(previous.request.view.capabilities);
  const result=buildOpsChatUpdate(current,previous,key);
  assert.match(result.text,/표시 제외 1건/);
  assert.match(result.text,/표시 목록에서 빠짐: 가상 작업 E/);
  assert.match(result.text,/삭제나 완료를 뜻하지 않음/);
  assert.match(result.text,/생략 1건/);
});
