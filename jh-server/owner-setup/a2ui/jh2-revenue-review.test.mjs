/** JH2 R0 synthetic review: exercise the existing SDK registration and pure model.
 * No real clinic data, external calls, new tools or persistent state.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {z} from 'zod';
import {registerA2uiTools, createRevenueToolHandler, TOOL_NAME} from './bridge.mjs';
import {chatFirstToolResult} from './chat-first.mjs';
import {buildRevenueRequestFromCalendar} from './request-builder.mjs';
import {buildRevenueModel} from './revenue-model.mjs';
import {reviewFixedRevenue, JH2_REVENUE_REVIEW_FLAG as flag} from './jh2-revenue-review.mjs';
import {syntheticSession, syntheticMetadata, revenueFixture} from './fixtures.mjs';

const fixture = (prior = true) => {
  const calendar = {
    date:'2026-12-11', through:'2026-12-10', cumulativeRevenue:8000000,
    sourceRef:'synthetic-revenue', closures:[],
    ownerDays:{confirmed:true,date:'2026-12-11',sourceRef:'synthetic-days',actualWorkdays:8,totalWorkdays:20},
    clinicRef:'synthetic-clinic',basisRef:'synthetic-basis'
  };
  if (prior) calendar.priorYearLookup = {
    status:'read',clinicRef:calendar.clinicRef,basisRef:calendar.basisRef,
    records:[{month:'2025-12',clinicRef:calendar.clinicRef,basisRef:calendar.basisRef,
      kind:'final_month_total',currency:'KRW',amount:16000000,sourceRef:'synthetic-prior'}]
  };
  return {kind:'calendar_source',calendar};
};
const off={JH_A2UI_REVENUE_PILOT:'1'};
const on={...off,[flag]:'1'};
const marker='JH2 가상 매출 검토';
const metadata={_meta:syntheticMetadata};
const run=(request,env=on,session=syntheticSession,extra=metadata)=>
  createRevenueToolHandler({session,env})({request},extra);
const values=result=>Object.fromEntries(result.structuredContent.model.periods[0].metrics.map(m=>[m.id,m.value]));

// Only the per-render UUID is intentionally nondeterministic. Preserve and
// compare every other field, including the source, data model and action binding.
function assertFreshEquivalentPayload(a,b) {
  const normalize=payload=>{
    const copy=structuredClone(payload);
    assert.equal(copy.a2ui.length,1);
    const surface=copy.a2ui[0].createSurface;
    assert.match(surface.surfaceId,/^revenue_[0-9a-f]{8}_[0-9a-f]{4}_4[0-9a-f]{3}_[89ab][0-9a-f]{3}_[0-9a-f]{12}$/);
    const id=surface.surfaceId;
    surface.surfaceId='fresh-surface-id';
    return {id,copy};
  };
  const x=normalize(a),y=normalize(b);
  assert.notEqual(x.id,y.id,'Each render must have a fresh surface ID');
  assert.deepEqual(x.copy,y.copy);
}

async function sdkFixture(t,env,session=syntheticSession) {
  const server=new McpServer({name:'jh2-synthetic-revenue-ci',version:'0.1.0'},{capabilities:{tools:{}}});
  const register=(name,options,handler)=>server.registerTool(name,{...options,
    _meta:{...options._meta,securitySchemes:[{type:'oauth2',scopes:['jh.secure']}]}},handler);
  assert.equal(registerA2uiTools({z,server,register,session,env}),true);
  const [a,b]=InMemoryTransport.createLinkedPair();
  const client=new Client({name:'jh2-synthetic-ci-client',version:'0.1.0'},{capabilities:{}});
  t.after(async()=>{await client.close();await server.close();});
  await server.connect(a);await client.connect(b);
  const catalog=(await client.listTools()).tools;
  assert.deepEqual(catalog.map(x=>x.name),[TOOL_NAME]);
  assert.equal(catalog[0].annotations.readOnlyHint,true);
  return {catalog,call:(request,meta=syntheticMetadata)=>client.callTool({name:TOOL_NAME,arguments:{request},_meta:meta})};
}

test('JH2 actual SDK catalog and structured response stay unchanged; both fixed cases are independently checked',async t=>{
  const a=await sdkFixture(t,off),b=await sdkFixture(t,on);
  assert.deepEqual(a.catalog,b.catalog);
  for(const prior of [true,false]){
    const original=fixture(prior);
    const x=await a.call(original),y=await b.call(original);
    assert.equal(x.structuredContent.status,'ready');
    assert.equal(y.structuredContent.status,'ready');
    assertFreshEquivalentPayload(y.structuredContent,x.structuredContent);
    assert.ok(!x.content[0].text.includes(marker));
    assert.match(y.content[0].text,prior?/JH2 가상 매출 검토 T01-01/:/JH2 가상 매출 검토 T01-02/);
    assert.ok(y.content[0].text.startsWith(x.content[0].text+'\n'));
    const v=values(y);
    assert.equal(v.monthForecast,20000000);
    assert.equal(v.priorYearRevenue,prior?16000000:null);
    assert.equal(v.yearOnYear,prior?25:null);
    assert.equal(y.structuredContent.readOnly,true);
    assert.equal(y.structuredContent.writesState,false);
    assert.equal(y.structuredContent.dispatchesTools,false);
  }
});

test('JH2 SDK rejects changed fixed fixture without a ready view',async t=>{
  const b=await sdkFixture(t,on);
  const request=fixture();
  request.calendar.cumulativeRevenue++;
  const r=await b.call(request);
  assert.equal(r.isError,true);
  assert.equal(r.structuredContent.status,'JH2_REVENUE_FIXTURE_OUT_OF_SCOPE');
  assert.equal(r.structuredContent.model,undefined);
  assert.equal(r.structuredContent.dispatchesTools,false);
});
test('JH2 SDK still checks the original owner authorization',async t=>{
  const b=await sdkFixture(t,on,()=>null);
  const r=await b.call(fixture());
  assert.equal(r.isError,true);
  assert.equal(r.structuredContent.status,'owner_authorization_required');
  assert.ok(!r.content[0].text.includes(marker));
});
test('JH2 text-first transport preserves the review and original data',()=>{
  const r=run(fixture());
  assert.equal(r.structuredContent.status,'ready');
  const v=chatFirstToolResult(TOOL_NAME,r,{JH_A2UI_PRESENTATION:'text'});
  assert.match(v.content[0].text,/JH2 가상 매출 검토 T01-01/);
  assert.deepEqual(v.structuredContent.model,r.structuredContent.model);
  assert.equal(v.structuredContent.contextBinding,r.structuredContent.contextBinding);
  assert.equal(v.structuredContent.writesState,false);
});
test('JH2 existing canonical and ordinary calendar requests are unchanged with flag on',()=>{
  const ordinary={kind:'calendar_source',calendar:revenueFixture().periods[0].calendar};
  for(const request of [revenueFixture(),ordinary]){
    const x=run(request,off),y=run(request,on);
    assert.equal(x.structuredContent.status,'ready');
    assertFreshEquivalentPayload(x.structuredContent,y.structuredContent);
    const {structuredContent: xPayload,...xEnvelope}=x;
    const {structuredContent: yPayload,...yEnvelope}=y;
    assert.deepEqual(xEnvelope,yEnvelope);
  }
});
test('JH2 comparison rejects malformed or reused surface IDs and changed source/action data',()=>{
  const x=run(fixture(),off).structuredContent;
  const y=run(fixture(),off).structuredContent;
  assertFreshEquivalentPayload(x,y);
  const mutate=(change)=>{
    const z=structuredClone(y);
    change(z);
    assert.throws(()=>assertFreshEquivalentPayload(x,z),{code:'ERR_ASSERTION'});
  };
  mutate(z=>{z.a2ui[0].createSurface.surfaceId='invalid';});
  mutate(z=>{z.a2ui[0].createSurface.surfaceId=x.a2ui[0].createSurface.surfaceId;});
  mutate(z=>{z.model.sourceRevision='sha256:'+'0'.repeat(64);});
  mutate(z=>{z.model.periods[0].metrics[0].value++;});
  mutate(z=>{z.contextBinding='foreign';});
  mutate(z=>{z.a2ui[0].createSurface.components.find(c=>c.component==='Button').action.event.context.taskId='foreign';});
});

test('JH2 activation requires exact server flag; missing chat metadata is rejected',()=>{
  for(const env of [off,{...off,[flag]:'0'},{...off,[flag]:'true'}]){
    const r=run(fixture(),env);
    assert.equal(r.structuredContent.status,'ready');
    assert.ok(!r.content[0].text.includes(marker));
  }
  assert.equal(run(fixture(),on,syntheticSession,{}).structuredContent.status,'chat_session_required');
});
test('JH2 source and chat binding stay distinct',()=>{
  const a=run(fixture()),b=run(fixture(false));
  const c=run(fixture(),on,syntheticSession,{_meta:{...syntheticMetadata,'openai/session':'synthetic-other-chat'}});
  for(const r of [a,b,c])assert.equal(r.structuredContent.status,'ready');
  assert.equal(a.structuredContent.model.taskId,b.structuredContent.model.taskId);
  assert.notEqual(a.structuredContent.model.sourceRevision,b.structuredContent.model.sourceRevision);
  assert.notEqual(a.structuredContent.model.taskId,c.structuredContent.model.taskId);
  assert.equal(a.structuredContent.model.sourceRevision,c.structuredContent.model.sourceRevision);
  assert.notEqual(a.structuredContent.contextBinding,c.structuredContent.contextBinding);
});
test('JH2 legacy cutoff guard remains before independent review',()=>{
  const x=fixture();
  x.calendar.through=x.calendar.date;
  assert.equal(run(x).structuredContent.status,'A2UI_REVENUE_CUTOFF_MISMATCH');
});
const pair=(prior=true)=>{
  const original=fixture(prior),bindingKey='b'.repeat(64);
  const request=buildRevenueRequestFromCalendar(original.calendar,{bindingKey});
  return {original,request,model:buildRevenueModel(request),bindingKey,env:on};
};
for(const [name,prior,corrupt] of [
  ['forecast arithmetic',true,p=>p.model.periods[0].metrics.find(m=>m.id==='monthForecast').value++],
  ['percent versus ratio',true,p=>p.model.periods[0].comparison.changeRate=25],
  ['null versus zero',false,p=>p.model.periods[0].metrics.find(m=>m.id==='yearOnYear').value=0],
  ['foreign source',true,p=>p.model.periods[0].sources[0].ref='synthetic-foreign'],
  ['foreign chat',true,p=>p.bindingKey='c'.repeat(64)],
  ['stale revision',true,p=>p.model.sourceRevision='sha256:'+'0'.repeat(64)],
  ['missing metric',true,p=>p.model.periods[0].metrics.pop()]
]){
  test('JH2 independent review rejects '+name,()=>{
    const p=pair(prior);
    assert.match(reviewFixedRevenue(p),/독립 계산 및 원자료 일치/);
    corrupt(p);
    assert.throws(()=>reviewFixedRevenue(p),e=>e?.code==='JH2_REVENUE_REVIEW_MISMATCH');
  });
}
