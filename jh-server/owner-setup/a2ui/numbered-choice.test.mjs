import test from 'node:test';
import assert from 'node:assert/strict';
import {z} from 'zod';
import {createDisplayedChoiceSchema,displayedChoiceMatches} from './numbered-choice.mjs';

const items=[{id:'a',label:'원자료 확인'},{id:'b',label:'원자료 다시 읽기'}];
const receipt={number:2,label:items[1].label};
test('원 번호와 정확한 항목이 모두 일치해야 한다',()=>{
  assert.equal(displayedChoiceMatches(items,'b',receipt),true);
  assert.equal(displayedChoiceMatches(items,'a',receipt),false);
  assert.equal(displayedChoiceMatches([...items].reverse(),'b',receipt),false);
  assert.equal(displayedChoiceMatches(items,'b',{...receipt,label:'변경된 항목'}),false);
  assert.equal(displayedChoiceMatches(items,'b',{...receipt,number:1}),false);
  assert.equal(displayedChoiceMatches(items,'b',{...receipt,number:3}),false);
  assert.equal(displayedChoiceMatches(items,'b',{...receipt,number:'2'}),false);
  assert.equal(displayedChoiceMatches([], 'b',receipt),false);
  assert.equal(displayedChoiceMatches(items,'b',null),false);
});
test('같은 이름의 항목도 번호와 식별자까지 대조한다',()=>{
  const duplicate=[{id:'a',label:'검토'},{id:'b',label:'검토'}];
  assert.equal(displayedChoiceMatches(duplicate,'b',{number:1,label:'검토'}),false);
  assert.equal(displayedChoiceMatches(duplicate,'b',{number:2,label:'검토'}),true);
});
test('기존 위젯 입력과 호환하되 불완전한 추가 증거는 거부한다',()=>{
  const schema=createDisplayedChoiceSchema(z);
  assert.deepEqual(schema.parse(receipt),receipt);
  assert.equal(displayedChoiceMatches(items,'b',undefined),true);
  for(const invalid of [null,{}, {number:0,label:'검토'}, {number:1.5,label:'검토'},
    {number:'1',label:'검토'}, {number:1,label:''}, {number:1,label:'  '},
    {number:1}, {label:'검토'}, {number:1,label:'검토',approved:true}])
    assert.equal(schema.safeParse(invalid).success,false);
});
