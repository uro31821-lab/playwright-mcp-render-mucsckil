import test from 'node:test';
import assert from 'node:assert/strict';
import {buildOpsModel} from './model.mjs';
import {opsFixture} from './fixtures.mjs';
import {opsText} from './presentation.mjs';
import {reviewOpsInterface,appendOpsInterfaceReview} from './interface-review.mjs';

const binding='b'.repeat(64);
const fixture=()=>{
  const model=buildOpsModel(opsFixture(),{bindingKey:'a'.repeat(64)});
  const text=opsText(model);
  const event=(id,changes={})=>({id,taskRef:model.tasks[0].id,stage:'selection',kind:'reselection',reason:'lost_selection',...changes});
  const input=events=>({taskId:model.taskId,sourceRevision:model.sourceRevision,contextBinding:binding,events});
  return {model,text,event,input,review:events=>reviewOpsInterface(model,binding,input(events)),
    append:feedback=>appendOpsInterfaceReview({model,text,contextBinding:binding,feedback})};
};
test('관찰 미제공 시 기존 화면을 유지한다',()=>{
  const f=fixture();
  assert.equal(f.append(undefined),f.text);
  assert.match(f.append(f.input([])),/관찰이 부족합니다/);
});
test('서로 다른 관찰 두 건 이상만 개선 후보로 제시한다',()=>{
  const f=fixture(),before=structuredClone(f.model);
  const events=[f.event('a'),f.event('b'),f.event('b'),f.event('c',{stage:'input',kind:'repeat_input',reason:'duplicate_prompt'})];
  const result=f.review(events);
  assert.equal(result.ok,true);
  assert.equal(result.accepted,3);
  assert.equal(result.duplicates,1);
  assert.deepEqual(result.candidates,[{stage:'selection',kind:'reselection',reason:'lost_selection',count:2}]);
  assert.equal(result.singleObservations,1);
  const text=f.append(f.input(events));
  assert.ok(text.startsWith(f.text));
  assert.match(text,/항목 선택 \/ 재선택 \/ 기존 선택 유실 2건/);
  assert.match(text,/단일 관찰 1개 유형/);
  assert.match(text,/승인 생략을 하지 않습니다/);
  assert.deepEqual(f.model,before);
});
test('필수 확인·조건 변경·인증·승인 과정은 개선 후보에 넣지 않는다',()=>{
  const f=fixture();
  const events=['authentication','approval'].flatMap(stage=>[f.event(stage+'1',{stage}),f.event(stage+'2',{stage})]);
  events.push(f.event('required1',{reason:'required_confirmation'}),f.event('required2',{reason:'required_confirmation'}),
    f.event('changed',{reason:'changed_conditions'}),f.event('unknown',{reason:'unknown'}));
  const result=f.review(events);
  assert.equal(result.protectedCount,7);
  assert.equal(result.unknown,1);
  assert.deepEqual(result.candidates,[]);
  assert.match(f.append(f.input(events)),/필수 확인 유지 7건/);
});
test('상충된 관찰 식별자와 현재 목록에 없는 업무를 제외한다',()=>{
  const f=fixture();
  const events=[f.event('same'),f.event('same',{reason:'unclear_option'}),f.event('foreign',{taskRef:'not-in-list'}),f.event('valid')];
  const result=f.review(events);
  assert.equal(result.conflicts,1);
  assert.equal(result.unmatched,1);
  assert.equal(result.accepted,1);
  assert.deepEqual(result.candidates,[]);
});
test('다른 원자료·대화 및 입력값을 포함한 기록은 적용하지 않는다',()=>{
  const f=fixture(),input=f.input([f.event('a'),f.event('b')]);
  for(const wrong of [{...input,taskId:'ops-'+'c'.repeat(64)},{...input,sourceRevision:'c'.repeat(64)},
    {...input,contextBinding:'c'.repeat(64)},{...input,events:[{...f.event('secret'),value:'합성 입력값'}]}]){
    assert.equal(reviewOpsInterface(f.model,binding,wrong).ok,false);
    const text=f.append(wrong);
    assert.ok(text.startsWith(f.text));
    assert.match(text,/개선 검토 보류/);
    assert.doesNotMatch(text,/합성 입력값/);
  }
});
