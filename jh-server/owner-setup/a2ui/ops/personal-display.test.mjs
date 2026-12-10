import test from 'node:test';
import assert from 'node:assert/strict';
import {buildOpsModel} from './model.mjs';
import {opsFixture} from './fixtures.mjs';
import {opsText} from './presentation.mjs';
import {applyOpsDisplayPreferences} from './personal-display.mjs';
import {resolveSuppliedPreferences,resolveSuppliedPreferenceState} from '../../ordinary-peer/preference-revisions.mjs';

const context='A2UI 비서관리비서',binding='b'.repeat(64),key='a'.repeat(64);
function pref(item,value,{occasion=null,records}={}){
  return {preferenceQuery:{context,item,occasion},preferenceRecords:records??[
    {context,item,ref:'합성-기본-선호',order:1,scope:'standing',action:'set',value}
  ]};
}
function record(item,value,options={}){
  return {context,item,ref:'합성-선호-기록',order:2,scope:'standing',action:'set',value,...options};
}
const setup=()=>{
  const request=opsFixture(),model=buildOpsModel(request,{bindingKey:key});
  const text=opsText(model);
  return {request,model,text,run:(preferences,partialUpdate=false)=>applyOpsDisplayPreferences({model,text,preferences,contextBinding:binding,partialUpdate})};
};
test('선호 미제공 시 기존 출력과 모델을 유지한다',()=>{
  const f=setup();
  assert.equal(f.run(undefined),f.text);
  assert.equal(f.run([]),f.text);
});
test('실제 제공된 요약·글씨 선호와 자주 쓰는 항목만 표시한다',()=>{
  const f=setup(),before=structuredClone(f.model),row=f.model.tasks[1];
  const text=f.run([pref('출력 형식','요약'),pref('글씨 크기','작게'),pref('자주 쓰는 선택',row.card.title)]);
  assert.match(text,/작업 진행표 · 요약/);
  assert.match(text,/글씨 선호: 작게 .*지원하는 화면에서만 반영/);
  assert.ok(text.includes('자주 쓰는 선택 안내: 현재 2번 '+row.card.title));
  assert.match(text,/자동 선택 없음/);
  assert.match(text,/원 결과 확인 필요/);
  assert.match(text,/조건 재검토 필요/);
  assert.match(text,/읽기 전용 · 실행·재개·승인·저장 없음/);
  assert.equal(f.model.selectedTaskId,before.selectedTaskId);
  assert.deepEqual(f.model,before);
  assert.equal(f.model.authorizesExecution,false);
  assert.equal(f.model.dispatchesTools,false);
  const numbered=f.model.tasks.map((r,i)=>(i+1)+'. '+(r.id===f.model.selectedTaskId?'선택 · ':'')+r.card.title);
  for(const line of numbered)assert.ok(text.includes(line));
});
test('현재 회차의 일회 지시만 적용하며 기존 에비서 응답을 유지한다',()=>{
  const f=setup(),records=[
    record('출력 형식','전체',{order:1,ref:'가'}),
    record('출력 형식','요약',{scope:'once',occasion:binding,order:2,ref:'나'})
  ];
  const input=pref('출력 형식','전체',{occasion:binding,records});
  assert.equal(resolveSuppliedPreferenceState(input).effective.value,'요약');
  assert.equal(resolveSuppliedPreferences(input).text,'제공 기록 기준 '+context+'의 출력 형식. 기본 선호 전체〔가〕. '+binding+' 일회 지시 요약〔나〕. 이번 적용값 요약〔나〕.');
  assert.match(f.run([input]),/작업 진행표 · 요약/);
  const other={...input,preferenceQuery:{...input.preferenceQuery,occasion:'c'.repeat(64)}};
  assert.ok(f.run([other]).startsWith(f.text));
  assert.match(f.run([other]),/다른 문맥·회차/);
  const standing={...input,preferenceQuery:{context,item:'출력 형식',occasion:null}};
  assert.ok(f.run([standing]).startsWith(f.text));
});
test('철회·상충·순서 미확인·미지원·중복 항목에는 기존 표시를 유지한다',()=>{
  const f=setup();
  for(const records of [
    [record('출력 형식','요약'),record('출력 형식',null,{order:3,action:'withdraw'})],
    [record('출력 형식','요약'),record('출력 형식','전체',{ref:'나'})],
    [record('출력 형식','요약'),record('출력 형식','전체',{order:null,ref:'나'})],
    [record('출력 형식','지원하지 않는 값')]
  ]){
    const text=f.run([pref('출력 형식',null,{records})]);
    assert.ok(text.startsWith(f.text));
    assert.match(text,/기존 표시 유지/);
  }
  assert.ok(f.run([pref('출력 형식','요약'),pref('출력 형식','전체')]).startsWith(f.text));
  assert.ok(f.run([pref('출력 형식','요약',{records:[]})]).startsWith(f.text));
  const missingOnce=pref('출력 형식','요약',{occasion:binding,records:[record('출력 형식','요약'),record('출력 형식',null,{scope:'once',occasion:binding,action:'set'})]});
  assert.ok(f.run([missingOnce]).startsWith(f.text));
  assert.match(f.run([missingOnce]),/상충 또는 값 미확인/);
});
test('변경 기록·복구 안내를 선호 요약으로 덮지 않고 다른 업무를 자동 선택하지 않는다',()=>{
  const f=setup();
  const text=applyOpsDisplayPreferences({model:f.model,text:'합성 원자료 변경 기록',preferences:[pref('출력 형식','요약'),pref('자주 쓰는 선택','없는 업무')],contextBinding:binding,partialUpdate:true});
  assert.ok(text.startsWith('합성 원자료 변경 기록'));
  assert.match(text,/변경·복구 안내 우선 유지/);
  assert.match(text,/자동 선택 없음/);
  const invalid=f.run([{preferenceQuery:{context,item:'글씨 크기'},preferenceRecords:[],authorizesExecution:true}]);
  assert.ok(invalid.startsWith(f.text));
  assert.match(invalid,/선호 기록 형식 확인 필요/);
});
