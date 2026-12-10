import test from 'node:test';
import assert from 'node:assert/strict';
import {a2uiPresentation,chatFirstToolRegistration,DEFAULT_PRESENTATION,CHAT_NUMBER_HINT,chatFirstToolResult,chatFirstToolHandler} from './chat-first.mjs';

const ui = {
  title: 'Readonly pilot',
  description: 'Existing verified original-record read.',
  annotations: {readOnlyHint: true, destructiveHint: false},
  inputSchema: {request: 'original schema'},
  outputSchema: {model: 'original model'},
  _meta: {ui: {resourceUri: 'ui://jh-a2ui/handoff-v0.1.6.html', visibility: ['model']},
    'openai/outputTemplate': 'ui://jh-a2ui/handoff-v0.1.6.html',
    'openai/widgetAccessible': false, otherRuntimeFact: 'retained'}
};

test('default chat mode changes only A2UI display metadata, not the tool contract or source', () => {
  assert.equal(DEFAULT_PRESENTATION, 'text');
  assert.equal(a2uiPresentation({}), 'text');
  assert.equal(a2uiPresentation({JH_A2UI_PRESENTATION:'chat'}),'chat');
  const before = structuredClone(ui);
  for (const name of ['jh_a2ui_revenue', 'jh_a2ui_tropical', 'jh_a2ui_ops',
    'jh_a2ui_choices', 'jh_a2ui_device', 'jh_a2ui_handoff']) {
    const out = chatFirstToolRegistration(name, ui, {});
    assert.equal(out._meta.ui, undefined);
    assert.equal(out._meta['openai/outputTemplate'], undefined);
    assert.equal(out._meta['openai/widgetAccessible'], false);
    assert.equal(out._meta.otherRuntimeFact, 'retained');
    assert.deepEqual(out.inputSchema, ui.inputSchema);
    assert.deepEqual(out.outputSchema, ui.outputSchema);
    assert.deepEqual(out.annotations, ui.annotations);
    assert.match(out.description, /ChatGPT 대화창/);
    assert.match(out.description, /다시 확인/);
  }
  assert.deepEqual(ui, before, 'Input registration and original template must not be mutated');
});

test('legacy iframe UI remains available only when explicitly selected', () => {
  assert.equal(a2uiPresentation({JH_A2UI_PRESENTATION: 'widget'}), 'widget');
  assert.strictEqual(chatFirstToolRegistration('jh_a2ui_handoff', ui, {JH_A2UI_PRESENTATION: 'widget'}), ui);
});

test('ordinary JH tools, owner grants and sensitive actions are never reconfigured', () => {
  for (const name of ['jh_ask_peer', 'jh_station_phone', 'jh_a2ui_other_supplement']) {
    const options = name === 'jh_a2ui_other_supplement' ? {...ui, _meta: {'openai/widgetAccessible': false}} : ui;
    const out = chatFirstToolRegistration(name, options, {});
    assert.deepEqual(out.inputSchema, options.inputSchema);
    assert.deepEqual(out.annotations, options.annotations);
    if (!name.startsWith('jh_a2ui_')) assert.strictEqual(out, options);
  }
  const noUi = chatFirstToolRegistration('jh_a2ui_handoff_resolve',
    {description:'Original read-only same-chat validation.',_meta: {securitySchemes: [{type:'oauth2'}]}}, {});
  assert.equal(noUi.description,'Original read-only same-chat validation.');
  assert.deepEqual(noUi._meta.securitySchemes, [{type:'oauth2'}]);
});

test('invalid presentation settings fail closed instead of changing registrations silently', () => {
  for (const invalid of ['', '1', 'false', 'automatic', 'off']) {
    assert.throws(() => a2uiPresentation({JH_A2UI_PRESENTATION: invalid}), /PRESENTATION_INVALID/);
    assert.throws(() => chatFirstToolRegistration('jh_a2ui_handoff', ui,
      {JH_A2UI_PRESENTATION: invalid}), /PRESENTATION_INVALID/);
  }
});

test('reapplying metadata filter does not duplicate fallback instruction or regain a widget', () => {
  const once = chatFirstToolRegistration('jh_a2ui_handoff', ui, {});
  const again = chatFirstToolRegistration('jh_a2ui_handoff', once, {});
  assert.deepEqual(once,again);
  assert.equal((again.description.match(/ChatGPT 대화창/g)||[]).length,1);
});

const displays = [
  ['jh_a2ui_revenue','periods'], ['jh_a2ui_tropical','instruments'],
  ['jh_a2ui_ops','tasks'], ['jh_a2ui_choices','choices'],
  ['jh_a2ui_device','options'], ['jh_a2ui_handoff','actions']
];
function ready(list) {
  return {content:[{type:'text',text:'1. 원자료 확인'},{type:'text',text:'원본 상세'}],
    structuredContent:{status:'ready',readOnly:true,dispatchesTools:false,
      model:{[list]:[{id:'original-item',label:'원자료 확인'}]}},
    _meta:{retained:true}};
}
test('all six read tools keep original data and provide plain Korean numbered guidance', () => {
  for (const [name,list] of displays) {
    const old = ready(list), before = structuredClone(old);
    const out = chatFirstToolResult(name,old,{});
    assert.equal(out.content[0].text,'1. 원자료 확인\n\n'+CHAT_NUMBER_HINT);
    assert.strictEqual(out.content[1],old.content[1]);
    assert.strictEqual(out.structuredContent,old.structuredContent);
    assert.strictEqual(out._meta,old._meta);
    assert.deepEqual(old,before);
    assert.strictEqual(chatFirstToolResult(name,out,{}),out);
  }
});
test('no numbered choice is invented for errors, empty lists or unverified results', () => {
  for (const [name,list] of displays) {
    const old=ready(list);
    for (const result of [
      null, {}, {...old,isError:true},
      {...old,content:[]}, {...old,content:[{type:'image'}]},
      {...old,structuredContent:{...old.structuredContent,status:'blocked'}},
      {...old,structuredContent:{...old.structuredContent,readOnly:false}},
      {...old,structuredContent:{...old.structuredContent,dispatchesTools:true}},
      {...old,structuredContent:{...old.structuredContent,model:{[list]:[]}}}
    ]) assert.strictEqual(chatFirstToolResult(name,result,{}),result);
    assert.strictEqual(chatFirstToolResult(name,old,{JH_A2UI_PRESENTATION:'widget'}),old);
    assert.strictEqual(chatFirstToolResult('jh_a2ui_handoff_resolve',old,{}),old);
    assert.strictEqual(chatFirstToolResult('jh_ask_peer',old,{}),old);
  }
});
test('resolver guidance keeps displayed selection binding separate from current source', () => {
  for (const name of ['jh_a2ui_choice_resolve','jh_a2ui_device_resolve','jh_a2ui_handoff_resolve']) {
    const opt={...ui,description:'Original authenticated resolution.',_meta:{ui:{visibility:['model']},securitySchemes:[{type:'oauth2'}]}};
    const out=chatFirstToolRegistration(name,opt,{});
    assert.match(out.description,/직전에 실제 표시한 원결과/);
    assert.match(out.description,/새 조회의 결속으로 오래된 선택을 덮어쓰거나/);
    assert.match(out.description,/원자료를 다시 읽은 값/);
    assert.deepEqual(out._meta.securitySchemes,opt._meta.securitySchemes);
    assert.deepEqual(out.annotations,opt.annotations);
    assert.strictEqual(chatFirstToolRegistration(name,opt,{JH_A2UI_PRESENTATION:'widget'}),opt);
  }
});
test('read wrapper calls original handler exactly once with the actual owner context', async () => {
  const args={request:{}}, extra={owner:'test-owner'};
  const original=ready('actions');
  let calls=0;
  const handler=async(a,e)=>{
    calls++;
    assert.strictEqual(a,args);
    assert.strictEqual(e,extra);
    return original;
  };
  const wrapper=chatFirstToolHandler('jh_a2ui_handoff',handler,{});
  const result=await wrapper(args,extra);
  assert.equal(calls,1);
  assert.strictEqual(result.structuredContent,original.structuredContent);
  assert.match(result.content[0].text,/일반|번호/);
  assert.strictEqual(chatFirstToolHandler('jh_a2ui_handoff',handler,{JH_A2UI_PRESENTATION:'widget'}),handler);
  assert.strictEqual(chatFirstToolHandler('jh_a2ui_handoff_resolve',handler,{}),handler);
  const error=new Error('original failure');
  await assert.rejects(chatFirstToolHandler('jh_a2ui_handoff',async()=>{throw error;},{})(args,extra),e=>e===error);
});

test('문자 기본 모드는 여섯 화면의 중복 카드만 제외하고 원자료와 결속을 유지한다',()=>{
  for(const [name,list] of displays){
    const source=ready(list),p=source.structuredContent;
    p.model.taskId='synthetic-task';p.model.sourceRevision='synthetic-v1';
    p.contextBinding='a'.repeat(64);
    p.a2ui=[{version:'1.0',createSurface:{surfaceId:'synthetic',dataModel:{}}}];
    p.provenance={sourceRevision:p.model.sourceRevision};
    const before=structuredClone(source),actual=chatFirstToolResult(name,source,{});
    const {a2ui,...expected}=p;
    assert.deepEqual(actual.structuredContent,expected);
    assert.strictEqual(actual.structuredContent.model,p.model);
    assert.match(actual.content[0].text,/목록 구분값: /);
    assert.deepEqual(source,before);
    assert.strictEqual(chatFirstToolResult(name,actual,{}),actual);
    assert.strictEqual(chatFirstToolResult(name,source,{JH_A2UI_PRESENTATION:'chat'}).structuredContent,p);
    assert.strictEqual(chatFirstToolResult(name,source,{JH_A2UI_PRESENTATION:'widget'}),source);
  }
});
test('카드 없는 기존 결과·결속 미확인·실패를 정상 카드 결과로 바꾸지 않는다',()=>{
  const source=ready('actions'),p=source.structuredContent;
  p.a2ui=[{version:'1.0',createSurface:{surfaceId:'synthetic'}}];
  assert.strictEqual(chatFirstToolResult('jh_a2ui_handoff',source,{}).structuredContent,p);
  p.model.taskId='synthetic';p.model.sourceRevision='v1';p.contextBinding='a'.repeat(64);
  const failed={...source,isError:true};
  assert.strictEqual(chatFirstToolResult('jh_a2ui_handoff',failed,{}),failed);
  const empty={...source,structuredContent:{...p,model:{...p.model,actions:[]}}};
  const stripped=chatFirstToolResult('jh_a2ui_handoff',empty,{});
  assert.equal(stripped.structuredContent.a2ui,undefined);
  assert.strictEqual(stripped.content,empty.content);
  assert.equal(stripped.structuredContent.model.actions.length,0);
  const noText={...source,content:[{type:'text',text:' '}]};
  assert.strictEqual(chatFirstToolResult('jh_a2ui_handoff',noText,{}),noText);
});
