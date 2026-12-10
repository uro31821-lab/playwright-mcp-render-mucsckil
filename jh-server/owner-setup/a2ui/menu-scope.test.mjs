import test from 'node:test';
import assert from 'node:assert/strict';
import {menuScope,menuScopeMatches,MENU_REF_PATTERN} from './menu-scope.mjs';
import {chatFirstToolResult,CHAT_NUMBER_HINT} from './chat-first.mjs';
import {createDisplayedChoiceSchema} from './numbered-choice.mjs';
import {z} from 'zod';

const model={taskId:'original-task',sourceRevision:'a'.repeat(64),domain:'shopping'};
const binding='b'.repeat(64);
const names=['jh_a2ui_revenue','jh_a2ui_tropical','jh_a2ui_ops','jh_a2ui_choices','jh_a2ui_device','jh_a2ui_handoff'];

test('여섯 화면의 업무 구분값은 서로 다르고 재조회 시 동일하다',()=>{
  const refs=names.map(name=>menuScope(name,model,binding).ref);
  assert.equal(new Set(refs).size,names.length);
  for(const ref of refs)assert.match(ref,MENU_REF_PATTERN);
  assert.deepEqual(names.map(name=>menuScope(name,{...model},binding).ref),refs);
  assert.equal(menuScope('jh_a2ui_choices',model,binding).label,'쇼핑비서 · 상품 선택');
  assert.equal(menuScope('jh_a2ui_device',{...model,domain:'audio'},binding).label,'이비서 · 음향 설정');
  assert.equal(menuScope('jh_a2ui_handoff',{...model,domain:'pickle'},binding).label,'피클뮤즈 · 업무 이어가기');
});
test('다른 원자료 버전, 업무, 대화 구분값을 재사용하지 않는다',()=>{
  const name='jh_a2ui_choices',scope=menuScope(name,model,binding);
  const evidence={number:1,label:'검토',menuRef:scope.ref};
  assert.equal(menuScopeMatches(name,model,binding,evidence),true);
  assert.equal(menuScopeMatches('jh_a2ui_device',model,binding,evidence),false);
  assert.equal(menuScopeMatches(name,{...model,taskId:'other-task'},binding,evidence),false);
  assert.equal(menuScopeMatches(name,{...model,sourceRevision:'c'.repeat(64)},binding,evidence),false);
  assert.equal(menuScopeMatches(name,model,'d'.repeat(64),evidence),false);
  assert.equal(menuScopeMatches(name,model,binding,{number:1,label:'검토'}),true);
  assert.equal(menuScopeMatches(name,model,binding,undefined),true);
  assert.equal(menuScopeMatches(name,model,'invalid',evidence),false);
  assert.equal(menuScope('unrelated_tool',model,binding),null);
  assert.equal(menuScope(name,{},binding),null);
});
test('기존 번호 선택 계약을 유지하고 잘못된 구분값은 거부한다',()=>{
  const schema=createDisplayedChoiceSchema(z);
  const old={number:1,label:'검토'};
  assert.deepEqual(schema.parse(old),old);
  assert.equal(schema.safeParse({...old,menuRef:menuScope('jh_a2ui_choices',model,binding).ref}).success,true);
  for(const menuRef of ['',binding,'UNKNOWN-0000000000000000','CHO-abcdef0123456789',null])
    assert.equal(schema.safeParse({...old,menuRef}).success,false);
});
test('대화창에는 원본을 보존하며 업무 구분을 한 번만 추가한다',()=>{
  const name='jh_a2ui_choices';
  const source={content:[{type:'text',text:'1. 검토'}],structuredContent:{status:'ready',readOnly:true,dispatchesTools:false,contextBinding:binding,model:{...model,choices:[{id:'a',label:'검토'}]}}};
  const before=structuredClone(source),scope=menuScope(name,source.structuredContent.model,binding);
  const result=chatFirstToolResult(name,source,{});
  assert.equal(result.content[0].text,'1. 검토\n\n업무 구분: '+scope.label+'\n목록 구분값: '+scope.ref+'\n'+CHAT_NUMBER_HINT);
  assert.strictEqual(result.structuredContent,source.structuredContent);
  assert.deepEqual(source,before);
  assert.ok(!result.content[0].text.includes(binding));
  assert.strictEqual(chatFirstToolResult(name,result,{}),result);
  assert.strictEqual(chatFirstToolResult(name,source,{JH_A2UI_PRESENTATION:'widget'}),source);
});
