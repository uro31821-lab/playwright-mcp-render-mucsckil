import test from 'node:test';
import assert from 'node:assert/strict';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {z} from 'zod';
import {syntheticSession,syntheticMetadata} from '../fixtures.mjs';
import {stationFixture,HANDOFF_FIXTURE_NOW} from './fixtures.mjs';
import {refundTraceFixture,supportFollowFixture} from './pickle-fixtures.mjs';
import {buildHandoffModel} from './model.mjs';
import {registerHandoffA2uiTools,createHandoffToolHandler,TOOL_NAME,RESOLVE_TOOL_NAME,PILOT_FLAG} from './bridge.mjs';
import {reviewFixedPickle,JH2_PICKLE_REVIEW_FLAG as flag} from './jh2-pickle-review.mjs';
const off={[PILOT_FLAG]:'1'},on={...off,[flag]:'1'},marker='JH2 가상 피클뮤즈 검토 T03-03',key='b'.repeat(64);
const run=(request,env=on,session=syntheticSession,extra={_meta:syntheticMetadata},service,now=HANDOFF_FIXTURE_NOW)=>
  createHandoffToolHandler({session,env,service,now:()=>now})({request},extra);
const safe=r=>assert.deepEqual([r.structuredContent.readOnly,r.structuredContent.dispatchesTools,r.structuredContent.authorizesExecution],[true,false,false]);
function comparePayload(a,b){
  const norm=p=>{
    const x=structuredClone(p),s=x.a2ui[0].createSurface,id=s.surfaceId;
    assert.equal(x.a2ui.length,1);assert.match(id,/^handoff_[0-9a-f]{8}_[0-9a-f]{4}_4[0-9a-f]{3}_[89ab][0-9a-f]{3}_[0-9a-f]{12}$/);
    s.surfaceId='fresh-surface-id';return {x,id};
  };
  const x=norm(a),y=norm(b);assert.notEqual(x.id,y.id);assert.deepEqual(x.x,y.x);
}
async function sdk(t,env){
  const server=new McpServer({name:'jh2-pickle-ci',version:'0.1.0'},{capabilities:{tools:{}}});
  assert.equal(registerHandoffA2uiTools({z,server,session:syntheticSession,env,register:(n,o,h)=>server.registerTool(n,o,h)}),true);
  const client=new Client({name:'jh2-pickle-ci-client',version:'0.1.0'},{capabilities:{}});
  const [a,b]=InMemoryTransport.createLinkedPair();t.after(async()=>{await client.close();await server.close();});
  await server.connect(a);await client.connect(b);
  const catalog=(await client.listTools()).tools;
  assert.deepEqual(catalog.map(x=>x.name).sort(),[TOOL_NAME,RESOLVE_TOOL_NAME].sort());
  return {catalog,call:request=>client.callTool({name:TOOL_NAME,arguments:{request},_meta:syntheticMetadata})};
}
test('JH2 T03 fixed report: unchanged SDK catalog and payload; independent minimum-unit review',async t=>{
  const a=await sdk(t,off),b=await sdk(t,on);assert.deepEqual(a.catalog,b.catalog);
  const input=refundTraceFixture(),before=structuredClone(input);
  const x=await a.call(input),y=await b.call(input);
  assert.equal(x.structuredContent.status,'ready');assert.equal(y.structuredContent.status,'ready');safe(y);
  comparePayload(x.structuredContent,y.structuredContent);assert.deepEqual(input,before);
  assert.ok(!x.content[0].text.includes(marker));assert.ok(y.content[0].text.includes(marker));
  assert.match(y.content[0].text,/통화 합산 없음/);assert.match(y.content[0].text,/T03-01 항목 배분 및 T03-02 원거래 중복 제거 검증 보류/);
  const m=y.structuredContent.model;
  assert.equal(m.safety.currentExternalResultVerified,false);assert.equal(m.safety.automaticReplayAllowed,false);
  assert.deepEqual(m.actions.map(a=>a.intent),['inspect_result']);
  const values=(id,label)=>m.records.find(x=>x.id===id).fields.find(f=>f.label===label).value;
  assert.equal(values('refund-1','남은 환급'),'20,000원');
  assert.equal(values('refund-2','순반영 기록'),'234.00 USD');
  assert.equal(values('refund-3','처리 대기'),'1,000점');
  assert.equal(values('refund-3','순반영 기록'),'4,000점');
});
test('JH2 T03 changed pinned report is held through SDK with no ready view',async t=>{
  const s=await sdk(t,on),r=refundTraceFixture();r.report.summary+=' · 조건 변경';
  const out=await s.call(r);assert.equal(out.isError,true);safe(out);
  assert.equal(out.structuredContent.status,'A2UI_HANDOFF_JH2_PICKLE_FIXTURE_OUT_OF_SCOPE');
  assert.equal(out.structuredContent.model,undefined);assert.match(out.content[0].text,/가상 피클뮤즈 검토 보류/);
});
test('JH2 T03 flag is default-off and exact',async()=>{
  for(const env of [{},off,{...off,[flag]:'0'},{...off,[flag]:'true'},{...off,JH2_TROPICAL_REVIEW_PILOT:'1'}]){
    const r=await run(refundTraceFixture(),env);assert.equal(r.structuredContent.status,'ready');safe(r);
    assert.ok(!r.content[0].text.includes(marker));
  }
});
test('JH2 T03 unrelated support and refund requests remain unchanged',async()=>{
  const ordinary=refundTraceFixture();ordinary.source.ref='https://example.invalid/ordinary-refund';
  ordinary.source.threadId='ordinary-thread';ordinary.source.taskId='ordinary-refund';
  for(const q of [supportFollowFixture(),ordinary]){
    const a=await run(q,off),b=await run(q,on);
    assert.equal(a.structuredContent.status,'ready');assert.equal(b.structuredContent.status,'ready');safe(b);
    comparePayload(a.structuredContent,b.structuredContent);assert.deepEqual(a.content,b.content);
  }
});
test('JH2 T03 Station branch retains read-only original reads and never calls execution',async()=>{
  const a=stationFixture(),b=stationFixture();
  const x=await run(a.request,off,syntheticSession,{_meta:syntheticMetadata},a.service,a.now),
    y=await run(b.request,on,syntheticSession,{_meta:syntheticMetadata},b.service,b.now);
  assert.equal(x.structuredContent.status,'ready');assert.equal(y.structuredContent.status,'ready');safe(y);
  comparePayload(x.structuredContent,y.structuredContent);assert.deepEqual(x.content,y.content);
  assert.deepEqual(a.calls.map(c=>c.method),['status','health']);assert.deepEqual(b.calls.map(c=>c.method),['status','health']);
});
test('JH2 T03 owner and current-chat binding still required',async()=>{
  assert.equal((await run(refundTraceFixture(),on,()=>null)).structuredContent.status,'owner_authorization_required');
  assert.equal((await run(refundTraceFixture(),on,syntheticSession,{})).structuredContent.status,'chat_session_required');
});
test('JH2 T03 same original in two authenticated chats keeps source revision but not task binding',async()=>{
  const a=await run(refundTraceFixture()),b=await run(refundTraceFixture(),on,syntheticSession,{_meta:{...syntheticMetadata,'openai/session':'synthetic-other-chat'}});
  assert.equal(a.structuredContent.status,'ready');assert.equal(b.structuredContent.status,'ready');
  assert.equal(a.structuredContent.model.sourceRevision,b.structuredContent.model.sourceRevision);
  assert.notEqual(a.structuredContent.model.taskId,b.structuredContent.model.taskId);
  assert.notEqual(a.structuredContent.contextBinding,b.structuredContent.contextBinding);
});
async function pair(){
  const original=refundTraceFixture(),model=await buildHandoffModel(original,{bindingKey:key,now:HANDOFF_FIXTURE_NOW});
  return {original,model,bindingKey:key,env:on};
}
for(const [name,edit] of [
  ['revision',r=>r.source.conditionRevision++],
  ['observed time',r=>r.source.observedAt='2026-12-10T07:59:00Z'],
  ['source ref',r=>r.source.ref='https://example.invalid/changed'],
  ['same-number duplicate',r=>r.report.rows.push(structuredClone(r.report.rows[0]))],
  ['consistent changed refund amount',r=>{r.report.rows[0].creditedMinor--;r.report.rows[0].netMinor--;r.report.rows[0].remainingMinor++;}],
  ['currency',r=>r.report.rows[1].currency='EUR'],
  ['invented ledger key',r=>r.report.rows[0].originalTransactionId='invented'],
  ['invented authority',r=>r.report.authorizesPayment=true]
]){
  test('JH2 T03 fixed input refuses '+name,async()=>{
    const p=await pair();edit(p.original);
    assert.throws(()=>reviewFixedPickle(p),{code:'A2UI_HANDOFF_JH2_PICKLE_FIXTURE_OUT_OF_SCOPE'});
    const r=await run(p.original);assert.equal(r.isError,true);safe(r);assert.equal(r.structuredContent.model,undefined);
  });
}
for(const [name,edit] of [
  ['display currency',m=>m.records[3].fields.find(f=>f.label==='순반영 기록').value='234원'],
  ['display amount',m=>m.records[2].fields.find(f=>f.label==='남은 환급').value='0원'],
  ['pending mistaken as credited',m=>m.records[4].fields.find(f=>f.label==='순반영 기록').value='5,000점'],
  ['source revision',m=>m.sourceRevision='0'.repeat(64)],
  ['original text',m=>m.records[1].detail='changed'],
  ['foreign chat task',m=>m.taskId='handoff-'+'0'.repeat(64)],
  ['external result',m=>m.safety.currentExternalResultVerified=true],
  ['execution',m=>m.authorizesExecution=true],
  ['replay',m=>m.safety.automaticReplayAllowed=true],
  ['fake completion',m=>m.records[0].state='completed_record'],
  ['action',m=>m.actions[0].intent='execute_refund']
]){
  test('JH2 T03 independent output review refuses '+name,async()=>{
    const p=await pair();assert.ok(reviewFixedPickle(p).includes(marker));
    edit(p.model);assert.throws(()=>reviewFixedPickle(p),{code:'A2UI_HANDOFF_JH2_PICKLE_REVIEW_MISMATCH'});
  });
}
