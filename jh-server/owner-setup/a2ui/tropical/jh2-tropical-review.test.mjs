/** Exact replay of the previously reviewed synthetic request; no real market data. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {z} from 'zod';
import {syntheticSession,syntheticMetadata} from '../fixtures.mjs';
import {tropicalFixture} from './fixtures.mjs';
import {buildTropicalModel} from './model.mjs';
import {registerTropicalA2uiTools,createTropicalToolHandler,TOOL_NAME,PILOT_FLAG} from './bridge.mjs';
import {chatFirstToolResult} from '../chat-first.mjs';
import {reviewFixedTropical,JH2_TROPICAL_REVIEW_FLAG as flag} from './jh2-tropical-review.mjs';

const ID='synthetic-g5-t02',DAY='2026-12-11',MARKET='synthetic-g5-series',ANALYSIS='synthetic-g5-engine-result',CYCLE='synthetic-g5-cycle';
const periods=[5,10,20,50,150,200],marker='JH2 가상 열비서 검토 T02-01';
const off={[PILOT_FLAG]:'1'},on={...off,[flag]:'1'};
const revision='sha256:fd83c6259e4e5c166f9fc627bcf18725cc12a4fb04b3aee50d8c49f9d28cf3d9';
const fixture=()=>{
  const series=[];
  for(let t=Date.parse('2026-03-06T00:00:00Z');t<=Date.parse(DAY+'T00:00:00Z');t+=86400000){
    const d=new Date(t);if([0,6].includes(d.getUTCDay()))continue;
    const date=d.toISOString().slice(0,10);
    series.push({instrumentId:ID,date,close:date===DAY?'110':'100',sourceRef:MARKET});
  }
  assert.equal(series.length,201);
  const src=(ref,label,kind)=>({ref,label,instrumentId:ID,asOf:DAY,kind});
  return {asOf:DAY,selectedInstrumentId:ID,instruments:[{id:ID,label:'가상 G5 열비서 검사',market:'가상',
    sources:[src(MARKET,'가상 시계열 (실제 시장 자료 아님)','market'),src(ANALYSIS,'개인판 원본 계산기의 가상 입력 결과','analysis'),src(CYCLE,'가상 보유량 미확인','cycle')],
    quote:{instrumentId:ID,date:DAY,value:'110',sourceRef:MARKET},series,
    marketEvidence:{instrumentId:ID,asOf:DAY,verified:false,session:'unknown',sourceRefs:[MARKET]},
    analysis:{instrumentId:ID,sourceRef:ANALYSIS,result:{as_of:DAY,previous_date:'2026-12-10',status:'candidate_only',
      previous_averages:Object.fromEntries(periods.map(p=>[String(p),'100'])),
      averages:{'5':'102','10':'101','20':'201/2','50':'501/5','150':'1501/15','200':'2001/20'},
      aligned:true,new_alignment:true,down_crosses:[],up_crosses:[...periods],above:[...periods],order_authorized:false}},
    cycle:{instrumentId:ID,sourceRef:CYCLE,status:'unknown'},
    profitCalculation:{instrumentId:ID,asOf:DAY,sourceRef:ANALYSIS,result:{order_authorized:false,risk_liquidation_assessed:false,status:'unknown_cycle',theoretical_quantity:null}}
  }]};
};
const run=(request,env=on,session=syntheticSession,extra={_meta:syntheticMetadata})=>
  createTropicalToolHandler({session,env})({request},extra);
const safe=r=>assert.deepEqual([r.structuredContent.readOnly,r.structuredContent.writesState,r.structuredContent.dispatchesTools,r.structuredContent.ordersEnabled],[true,false,false,false]);
function comparePayload(a,b){
  const norm=p=>{
    const x=structuredClone(p);
    assert.equal(x.a2ui.length,1);
    const s=x.a2ui[0].createSurface,id=s.surfaceId;
    assert.match(id,/^tropical_[0-9a-f]{8}_[0-9a-f]{4}_4[0-9a-f]{3}_[89ab][0-9a-f]{3}_[0-9a-f]{12}$/);
    s.surfaceId='fresh-surface-id';return {x,id};
  };
  const x=norm(a),y=norm(b);assert.notEqual(x.id,y.id);assert.deepEqual(x.x,y.x);
}
async function sdk(t,env,session=syntheticSession){
  const server=new McpServer({name:'jh2-tropical-r0-ci',version:'0.1.0'},{capabilities:{tools:{}}});
  assert.equal(registerTropicalA2uiTools({z,server,session,env,register:(n,o,h)=>server.registerTool(n,o,h)}),true);
  const client=new Client({name:'jh2-tropical-ci-client',version:'0.1.0'},{capabilities:{}});
  const [a,b]=InMemoryTransport.createLinkedPair();
  t.after(async()=>{await client.close();await server.close();});
  await server.connect(a);await client.connect(b);
  const catalog=(await client.listTools()).tools;
  assert.deepEqual(catalog.map(x=>x.name),[TOOL_NAME]);
  return {catalog,call:(request,meta=syntheticMetadata)=>client.callTool({name:TOOL_NAME,arguments:{request},_meta:meta})};
}

test('JH2 T02 exact synthetic fixture, SDK contract, independent calculation and safe unknowns',async t=>{
  const a=await sdk(t,off),b=await sdk(t,on);
  assert.deepEqual(a.catalog,b.catalog);
  const x=await a.call(fixture()),y=await b.call(fixture());
  assert.equal(x.structuredContent.status,'ready');assert.equal(y.structuredContent.status,'ready');
  comparePayload(x.structuredContent,y.structuredContent);safe(y);
  assert.ok(!x.content[0].text.includes(marker));assert.ok(y.content[0].text.startsWith(x.content[0].text+'\n'+marker));
  const m=y.structuredContent.model,i=m.instruments[0],v=Object.fromEntries(i.metrics.map(x=>[x.id,x.value]));
  assert.equal(m.sourceRevision,revision);assert.equal(i.series.length,201);
  assert.deepEqual(periods.map(p=>v['sma'+p]),['102','101','201/2','501/5','1501/15','2001/20']);
  assert.equal(v.theoreticalQuantity,null);assert.equal(v.wholeShareQuantity,null);
  assert.deepEqual([i.alignment.status,i.profit.status,i.execution.status],['unverified','unverified','unknown']);
});
test('JH2 T02 changed fixed input is blocked through SDK, without a ready view',async t=>{
  const s=await sdk(t,on),x=fixture();x.instruments[0].analysis.result.averages['5']='103';
  const r=await s.call(x);assert.equal(r.isError,true);safe(r);
  assert.equal(r.structuredContent.status,'A2UI_TROPICAL_JH2_FIXTURE_OUT_OF_SCOPE');assert.equal(r.structuredContent.model,undefined);
  assert.match(r.content[0].text,/JH2 가상 검토 보류/);
  assert.equal(r.structuredContent.a2ui,undefined);
});
test('JH2 T02 existing ordinary requests are unchanged with flag enabled',()=>{
  const a=run(tropicalFixture(),off),b=run(tropicalFixture(),on);
  assert.equal(a.structuredContent.status,'ready');assert.equal(b.structuredContent.status,'ready');safe(b);
  comparePayload(a.structuredContent,b.structuredContent);
  const {structuredContent:ax,...ar}=a,{structuredContent:bx,...br}=b;
  assert.deepEqual(ar,br);
});
test('JH2 T02 default-off and exact activation value; other pilot does not activate it',()=>{
  for(const env of [off,{...off,[flag]:'0'},{...off,[flag]:'true'},{...off,JH2_REVENUE_REVIEW_PILOT:'1'}]){
    const r=run(fixture(),env);assert.equal(r.structuredContent.status,'ready');safe(r);
    assert.ok(!r.content[0].text.includes(marker));
  }
});
test('JH2 T02 text-first display retains source-bound data and independent review',()=>{
  const r=run(fixture()),v=chatFirstToolResult(TOOL_NAME,r,{JH_A2UI_PRESENTATION:'text'});
  assert.equal(v.structuredContent.status,'ready');safe(v);assert.match(v.content[0].text,/JH2 가상 열비서 검토 T02-01/);
  assert.deepEqual(v.structuredContent.model,r.structuredContent.model);
  assert.equal(v.structuredContent.contextBinding,r.structuredContent.contextBinding);
});
test('JH2 T02 owner and current-chat authorization still required',()=>{
  assert.equal(run(fixture(),on,()=>null).structuredContent.status,'owner_authorization_required');
  assert.equal(run(fixture(),on,syntheticSession,{}).structuredContent.status,'chat_session_required');
});
test('JH2 T02 same source, different authenticated chat does not reuse task binding',()=>{
  const a=run(fixture()),b=run(fixture(),on,syntheticSession,{_meta:{...syntheticMetadata,'openai/session':'synthetic-other-chat'}});
  assert.equal(a.structuredContent.status,'ready');assert.equal(b.structuredContent.status,'ready');
  assert.equal(a.structuredContent.model.sourceRevision,b.structuredContent.model.sourceRevision);
  assert.notEqual(a.structuredContent.model.taskId,b.structuredContent.model.taskId);
  assert.notEqual(a.structuredContent.contextBinding,b.structuredContent.contextBinding);
});
const pair=()=>{
  const original=fixture(),bindingKey='b'.repeat(64);
  return {original,bindingKey,model:buildTropicalModel(original,{bindingKey}),env:on};
};
for(const [name,change] of [
  ['current average',x=>{x.instruments[0].analysis.result.averages['5']='103';}],
  ['previous average',x=>{x.instruments[0].analysis.result.previous_averages['200']='101';}],
  ['stale date',x=>{x.instruments[0].series.at(-1).date='2026-12-10';}],
  ['incomplete series',x=>{x.instruments[0].series.shift();}],
  ['foreign source',x=>{x.instruments[0].profitCalculation.sourceRef=CYCLE;}],
  ['unknown holding to zero',x=>{x.instruments[0].profitCalculation.result.theoretical_quantity='0';}],
  ['invented market verification',x=>{x.instruments[0].marketEvidence.verified=true;}],
  ['order authorization',x=>{x.instruments[0].analysis.result.order_authorized=true;}],
  ['mixed instrument',x=>{x.instruments.push(tropicalFixture().instruments[0]);}]
]){
  test('JH2 T02 fixed input scope rejects '+name,()=>{
    const p=pair();change(p.original);
    assert.throws(()=>reviewFixedTropical(p),{code:'JH2_TROPICAL_FIXTURE_OUT_OF_SCOPE'});
    const r=run(p.original);assert.equal(r.isError,true);safe(r);assert.equal(r.structuredContent.model,undefined);
  });
}
for(const [name,change] of [
  ['output average',p=>{p.model.instruments[0].metrics.find(m=>m.id==='sma5').value='103';}],
  ['output missing metric',p=>{p.model.instruments[0].metrics.pop();}],
  ['output graph source',p=>{p.model.instruments[0].series[0].sourceRef='foreign';}],
  ['output graph price',p=>{p.model.instruments[0].series[0].plotValue=101;}],
  ['output stale revision',p=>{p.model.sourceRevision='sha256:'+'0'.repeat(64);}],
  ['output foreign chat',p=>{p.bindingKey='c'.repeat(64);}],
  ['output confirmed alignment',p=>{p.model.instruments[0].alignment.status='new_alignment';}],
  ['output unknown to zero',p=>{p.model.instruments[0].profit.theoreticalQuantity='0';}],
  ['output invented execution',p=>{p.model.instruments[0].execution.status='broker_verified';}],
  ['output orders enabled',p=>{p.model.ordersEnabled=true;}]
]){
  test('JH2 T02 independent output review rejects '+name,()=>{
    const p=pair();assert.match(reviewFixedTropical(p),/당일·직전일 6개 이평 독립 계산/);
    change(p);assert.throws(()=>reviewFixedTropical(p),{code:'JH2_TROPICAL_REVIEW_MISMATCH'});
  });
}
