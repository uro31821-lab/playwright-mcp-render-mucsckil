import test from 'node:test';
import assert from 'node:assert/strict';
import {Script} from 'node:vm';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {AjvJsonSchemaValidator} from '@modelcontextprotocol/sdk/validation/ajv';
import {z} from 'zod';
import {syntheticSession,syntheticMetadata} from '../fixtures.mjs';
import {pickleFixture} from './pickle-fixtures.mjs';
import {stationFixture} from './fixtures.mjs';
import {chatFirstToolResult,CHAT_NUMBER_HINT} from '../chat-first.mjs';
import {menuScope} from '../menu-scope.mjs';
import {registerHandoffA2uiTools,handoffPilotEnabled,getHandoffWidgetHtml,TOOL_NAME,RESOLVE_TOOL_NAME,RESOURCE_URI,LEGACY_RESOURCE_URI,PILOT_FLAG} from './bridge.mjs';

async function fixture(t,{enabled=true,session=syntheticSession,mutateResult,service}={}){
  const handlerCalls=[];
  const server=new McpServer({name:'jh-handoff-test',version:'0.1.0'},{capabilities:{tools:{}}});
  server.registerTool('original_read_tool',{inputSchema:{}},()=>({content:[{type:'text',text:'unchanged'}]}));
  const registered=registerHandoffA2uiTools({z,server,session,service,env:enabled?{[PILOT_FLAG]:'1'}:{},
    register:(name,config,handler)=>server.registerTool(name,config,async(args,extra)=>{
      handlerCalls.push(name);
      const result=await handler(args,extra);return mutateResult?mutateResult(result):result;})});
  const client=new Client({name:'jh-handoff-client',version:'0.1.0'},{capabilities:{}});
  const [a,b]=InMemoryTransport.createLinkedPair();t.after(async()=>{await client.close();await server.close();});
  await server.connect(a);await client.connect(b);const tools=(await client.listTools()).tools;
  return {client,tools,registered,handlerCalls,call:(request=pickleFixture(),meta=syntheticMetadata)=>client.callTool({name:TOOL_NAME,arguments:{request},_meta:meta}),
    resolve:(request,selection,meta=syntheticMetadata)=>client.callTool({name:RESOLVE_TOOL_NAME,arguments:{request,selection},_meta:meta})};
}
const selectionFor=p=>({schema:'jh.a2ui.handoff-selection.v1',taskId:p.model.taskId,sourceRevision:p.model.sourceRevision,
  contextBinding:p.contextBinding,actionId:p.model.actions[0].id});
const listedInput=(f,name)=>new AjvJsonSchemaValidator().getValidator(f.tools.find(tool=>tool.name===name).inputSchema);

test('handoff default OFF, original catalog preserved and own flag is strict',async t=>{
  const f=await fixture(t,{enabled:false});assert.equal(f.registered,false);assert.deepEqual(f.tools.map(x=>x.name),['original_read_tool']);
  assert.equal(handoffPilotEnabled({JH_A2UI_DEVICE_PILOT:'1'}),false);
  assert.throws(()=>handoffPilotEnabled({[PILOT_FLAG]:'true'}),/PILOT_FLAG_INVALID/);
});
test('SDK publishes strict contracts and code-only isolated resource without storage immutability claim',async t=>{
  const f=await fixture(t);assert.deepEqual(f.tools.map(x=>x.name),['original_read_tool',TOOL_NAME,RESOLVE_TOOL_NAME]);
  for(const tool of f.tools.slice(1)){
    assert.equal(tool.outputSchema.type,'object');assert.equal(tool.outputSchema.additionalProperties,false);
    assert.equal(tool.outputSchema.properties.writesState,undefined);assert.equal(tool.annotations.readOnlyHint,true);
    assert.equal(tool._meta['openai/widgetAccessible'],false);assert.equal(typeof f.client.getToolOutputValidator(tool.name),'function');
  }
  assert.equal(f.tools[1]._meta['openai/outputTemplate'],RESOURCE_URI);assert.equal(f.tools[2]._meta['openai/outputTemplate'],undefined);
  const resource=(await f.client.readResource({uri:RESOURCE_URI})).contents[0];assert.equal(resource.text,getHandoffWidgetHtml());
  assert.equal(resource.uri,RESOURCE_URI);
  assert.equal(RESOURCE_URI,'ui://jh-a2ui/handoff-v0.1.6.html');
  for(const uri of [LEGACY_RESOURCE_URI,'ui://jh-a2ui/handoff-v0.1.1.html','ui://jh-a2ui/handoff-v0.1.2.html',
    'ui://jh-a2ui/handoff-v0.1.3.html','ui://jh-a2ui/handoff-v0.1.4.html','ui://jh-a2ui/handoff-v0.1.5.html']){
    const legacy=(await f.client.readResource({uri})).contents[0];
    assert.equal(legacy.uri,uri);assert.equal(legacy.mimeType,resource.mimeType);
    assert.equal(legacy.text,resource.text);
  }
  assert.deepEqual(resource._meta.ui.csp,{connectDomains:[],resourceDomains:[]});
  assert.doesNotMatch(resource.text,/JH_A2UI_(?:SCRIPT|STYLE)|<script[^>]+src\s*=/i);
  const script=resource.text.match(/<script type="module">([\s\S]*)<\/script>/)?.[1];assert.ok(script);
  assert.doesNotMatch(script,/^\s*(?:import\s|export\s)|\bimport\s*\(/m);new Script(script);
  for(const secret of Object.values(syntheticMetadata))assert.equal(resource.text.includes(secret),false);
});
test('listed and SDK inputs preserve Station references with omitted, null and supplied channels',async t=>{
  const station=stationFixture();
  t.mock.method(Date,'now',()=>station.now);
  station.service.checkout.phone=args=>{
    assert.deepEqual(args,{operation:'status',channelId:'a'.repeat(64)});
    return {status:'unavailable',reason:'phone_expired'};
  };
  const f=await fixture(t,{service:station.service}),show=listedInput(f,TOOL_NAME),resolve=listedInput(f,RESOLVE_TOOL_NAME);
  for(const request of [station.request,{...station.request,channelId:null},{...station.request,channelId:'a'.repeat(64)}]){
    assert.equal(show({request}).valid,true);
    const result=await f.call(request);assert.equal(result.structuredContent?.status,'ready');
    const selection=selectionFor(result.structuredContent);
    assert.equal(resolve({request,selection}).valid,true);
    assert.equal((await f.resolve(request,selection)).structuredContent?.status,'selection_checked_against_current_source');
  }
});
test('Station rechecks channel expiry after the last read for display and resolve',async t=>{
  const station=stationFixture(),channelId='c'.repeat(64),expiresAt=station.now+1000;
  const request={...station.request,channelId};
  let clock=station.now,healthAt=clock;
  t.mock.method(Date,'now',()=>clock);
  station.service.checkout.phone=args=>{
    assert.deepEqual(args,{operation:'status',channelId});
    assert.ok(clock<expiresAt);
    return {status:'ready_for_payment',channelId,jobId:request.jobId,jobStatus:'completed',expiresAt};
  };
  station.service.checkout.health=async()=>{clock=healthAt;return structuredClone(station.health);};
  const f=await fixture(t,{service:station.service});
  const initial=(await f.call(request)).structuredContent;
  const selection={...selectionFor(initial),actionId:'open-user-surface'};
  for(const offset of [-1,0,1]){
    healthAt=expiresAt+offset;clock=station.now;
    const display=(await f.call(request)).structuredContent;
    assert.equal(display.status,'ready');
    const expired=offset>=0;
    assert.equal(display.model.safety.requiresResultInspection,expired);
    assert.deepEqual(display.model.actions.map(a=>a.id),expired?['inspect-record']:['inspect-record','open-user-surface']);
    clock=station.now;
    const result=await f.resolve(request,selection);
    if(expired){
      assert.equal(result.isError,true);
      assert.equal(result.structuredContent.status,'A2UI_HANDOFF_SELECTION_BINDING_MISMATCH');
      assert.equal(result.structuredContent.resolution,undefined);
    }else{
      assert.equal(result.structuredContent.resolution.resolution.kind,'station_phone');
      assert.equal(result.structuredContent.resolution.externalExecutionAllowed,false);
    }
  }
});
test('listed and SDK inputs reject unexpected arguments and crossed report types before either handler',async t=>{
  const f=await fixture(t),support=pickleFixture(),refund=pickleFixture('refund_trace');
  const selection=selectionFor((await f.call(support)).structuredContent);
  for(const name of [TOOL_NAME,RESOLVE_TOOL_NAME]){
    const validate=listedInput(f,name);
    const valid=name===TOOL_NAME?{request:support}:{request:support,selection};
    for(const args of [{...valid,authorizesExecution:true},
      {...valid,request:{...support,producer:refund.producer}},
      {...valid,request:{...refund,producer:support.producer}}]){
      assert.equal(validate(args).valid,false,name);
      const result=await f.client.callTool({name,arguments:args,_meta:syntheticMetadata});
      assert.equal(result.isError,true);assert.match(result.content[0].text,/Input validation error/);
      assert.deepEqual(f.handlerCalls,[TOOL_NAME]);
    }
  }
});
test('supplied original reports cross SDK with snapshot scope and nonexecuting resolution',async t=>{
  const f=await fixture(t);
  const show=listedInput(f,TOOL_NAME),resolve=listedInput(f,RESOLVE_TOOL_NAME);
  for(const producer of ['support_follow','refund_trace']){
    const request=pickleFixture(producer),result=await f.call(request);assert.notEqual(result.isError,true,JSON.stringify(result));
    assert.equal(show({request}).valid,true);
    assert.match(result.content[0].text,/^🏴‍☠️ 비서관리비서:/);const p=result.structuredContent;
    assert.equal(p.model.source.kind,'supplied_report');assert.equal(p.model.safety.currentExternalResultVerified,false);
    const selection=selectionFor(p);assert.equal(resolve({request,selection}).valid,true);
    const resolved=await f.resolve(request,selection);assert.notEqual(resolved.isError,true,JSON.stringify(resolved));
    assert.equal(resolved.structuredContent.resolution.resolution.kind,'pickle_source_review');
    assert.equal(resolved.structuredContent.resolution.authorizesExecution,false);
    assert.match(resolved.content[0].text,/제공된 원보고서 기준/);assert.doesNotMatch(resolved.content[0].text,/바뀐 조건/);
  }
});
test('missing owner/chat, changed source and foreign selection cannot resolve',async t=>{
  const denied=await fixture(t,{session:()=>null});assert.equal((await denied.call()).structuredContent.status,'owner_authorization_required');
  const f=await fixture(t),request=pickleFixture();assert.equal((await f.call(request,{})).structuredContent.status,'chat_session_required');
  const selection=selectionFor((await f.call(request)).structuredContent);
  assert.equal((await f.resolve(request,selection,{})).isError,true);
  assert.equal((await f.resolve(request,selection,{...syntheticMetadata,'openai/session':'other-chat'})).isError,true);
  request.source.conditionRevision++;assert.equal((await f.resolve(request,selection)).isError,true);
});
test('real SDK output validation rejects fabricated external-success and extra authority fields',async t=>{
  for(const mutateResult of [r=>{if(r.structuredContent?.model)r.structuredContent.model.safety.currentExternalResultVerified=true;return r;},
    r=>{if(r.structuredContent?.model)r.structuredContent.model.paymentApproved=true;return r;}]){
    const f=await fixture(t,{mutateResult}),result=await f.call();assert.equal(result.isError,true);assert.match(result.content[0].text,/Output validation error/);
  }
});

test('단절 이후 같은 원 작업의 변경 기록과 연결 준비를 대조한다',async t=>{
  let station=stationFixture(),clock=station.now;
  t.mock.method(Date,'now',()=>clock);
  station.service.checkout.health=()=>({status:'service_unavailable'});
  const f=await fixture(t,{service:()=>station.service});
  const earlier=await f.call(station.request),prior=earlier.structuredContent.progressSnapshot;
  assert.equal(earlier.structuredContent.status,'ready');
  assert.equal(prior.connectionConfirmed,false);
  assert.equal(prior.taskId,earlier.structuredContent.model.taskId);
  assert.ok(prior.records.some(r=>r.id==='station-progress-gap'));
  station=stationFixture('changed');clock=station.now;
  const result=await f.client.callTool({name:TOOL_NAME,arguments:{request:station.request,previousProgress:prior},_meta:syntheticMetadata});
  assert.notEqual(result.isError,true,JSON.stringify(result));
  const current=result.structuredContent,text=result.content[0].text;
  assert.equal(current.progressSnapshot.connectionConfirmed,true);
  assert.equal(current.model.taskId,prior.taskId);
  assert.match(text,/실행기 연결 준비 상태가 다시 확인됐습니다/);
  assert.match(text,/실제 휴대폰 채널 복귀나 거래 성공을 뜻하지 않습니다/);
  assert.match(text,/새로 표시: 후속 작업 기록 1/);
  assert.match(text,/250,000원/);
  assert.match(text,/표시 목록에서 빠짐: 현재 진행 상황/);
  assert.match(text,/이전 선택을 재사용하지 않고 다시 확인/);
  assert.equal(current.model.safety.requiresNewReview,true);
  assert.deepEqual(current.model.actions.map(a=>a.id),['inspect-record']);
  assert.equal(current.authorizesExecution,false);
  assert.equal(current.dispatchesTools,false);
  assert.deepEqual(station.calls.map(c=>c.method),['status','status','health']);
  for(const secret of Object.values(syntheticMetadata))assert.equal(JSON.stringify(current).includes(secret),false);
});

test('조회 시각과 연결 확인 시각만 바뀌면 원업무 변경으로 계산하지 않는다',async t=>{
  const station=stationFixture();let clock=station.now;
  t.mock.method(Date,'now',()=>clock);
  const f=await fixture(t,{service:station.service});
  const earlier=await f.call(station.request),prior=earlier.structuredContent.progressSnapshot;
  clock+=1000;station.health.lastSeenAt=clock-100;station.health.phoneControl.observedAt=clock-100;
  const result=await f.client.callTool({name:TOOL_NAME,arguments:{request:station.request,previousProgress:prior},_meta:syntheticMetadata});
  assert.notEqual(result.isError,true,JSON.stringify(result));
  assert.match(result.content[0].text,/추가 기록 0건 · 변경 0건 · 표시 제외 0건/);
  assert.match(result.content[0].text,/비교한 표시 기록에는 변경이 없습니다/);
  assert.equal(result.structuredContent.model.sourceRevision,prior.sourceRevision);
  assert.notEqual(result.structuredContent.progressSnapshot.observedAt,prior.observedAt);
});

test('변조된 이전 기록과 다른 대화는 현재 원자료 전체 표시로 복구한다',async t=>{
  const station=stationFixture();let clock=station.now;
  t.mock.method(Date,'now',()=>clock);
  const f=await fixture(t,{service:station.service});
  const earlier=await f.call(station.request),prior=earlier.structuredContent.progressSnapshot;
  clock+=1000;
  const tampered=structuredClone(prior);tampered.records[0].statusLabel='다른 결과';
  for(const [previousProgress,meta] of [[tampered,syntheticMetadata],
    [prior,{...syntheticMetadata,'openai/session':'different-synthetic-chat'}]]){
    const result=await f.client.callTool({name:TOOL_NAME,arguments:{request:station.request,previousProgress},_meta:meta});
    assert.notEqual(result.isError,true,JSON.stringify(result));
    assert.match(result.content[0].text,/진행 기록 비교 보류/);
    assert.match(result.content[0].text,/현재 원자료를 전체 표시/);
    assert.doesNotMatch(result.content[0].text,/다른 결과/);
    assert.equal(result.structuredContent.authorizesExecution,false);
  }
  const resolved=await f.client.callTool({name:RESOLVE_TOOL_NAME,arguments:{request:station.request,
    selection:selectionFor(earlier.structuredContent),previousProgress:prior},_meta:syntheticMetadata});
  assert.equal(resolved.isError,true);
  assert.match(resolved.content[0].text,/Input validation error/);
});

test('역순 자료와 같은 조회 시각의 상충 기록은 복구로 판정하지 않는다',async t=>{
  let station=stationFixture(),clock=station.now+4000;
  t.mock.method(Date,'now',()=>clock);
  const f=await fixture(t,{service:()=>station.service});
  const first=await f.call(station.request),prior=first.structuredContent.progressSnapshot;
  station=stationFixture('changed');
  const conflict=await f.client.callTool({name:TOOL_NAME,arguments:{request:station.request,previousProgress:prior},_meta:syntheticMetadata});
  assert.notEqual(conflict.isError,true,JSON.stringify(conflict));
  assert.match(conflict.content[0].text,/같은 조회 시각의 원자료가 서로 다릅니다/);
  station=stationFixture();clock=station.now;
  const old=await f.client.callTool({name:TOOL_NAME,arguments:{request:station.request,previousProgress:prior},_meta:syntheticMetadata});
  assert.notEqual(old.isError,true,JSON.stringify(old));
  assert.match(old.content[0].text,/시간 순서를 확인할 수 없습니다/);
  assert.equal(old.structuredContent.authorizesExecution,false);
  const pickle=await f.client.callTool({name:TOOL_NAME,arguments:{request:pickleFixture(),previousProgress:prior},_meta:syntheticMetadata});
  assert.notEqual(pickle.isError,true,JSON.stringify(pickle));
  assert.match(pickle.content[0].text,/Station 진행 비교는 같은 Station 업무에만 적용/);
  assert.equal(pickle.structuredContent.progressSnapshot,undefined);
});

/** JH2 T05 uses the existing read-only handoff contract; the Station source
 * here is a synthetic fixture, not a real PC, order or execution channel. */
function jh2HandoffNumber(result,number=1){
  const raw=result.structuredContent;
  assert.equal(raw.status,'ready');
  assert.equal(raw.a2ui.length,1);
  const text=chatFirstToolResult(TOOL_NAME,result,{JH_A2UI_PRESENTATION:'text'});
  const p=text.structuredContent,action=p.model.actions[number-1];
  assert.equal(p.a2ui,undefined);
  assert.deepEqual(p.model,raw.model);
  assert.equal(p.contextBinding,raw.contextBinding);
  assert.ok(text.content[0].text.split('\n').includes(number+'. '+action.label));
  const menuRef=text.content[0].text.match(/^목록 구분값: (HOF-[A-F0-9]{16})$/m)?.[1];
  assert.equal(menuRef,menuScope(TOOL_NAME,p.model,p.contextBinding).ref);
  assert.ok(text.content[0].text.endsWith(CHAT_NUMBER_HINT));
  assert.equal(p.authorizesExecution,false);
  return {...selectionFor(p),actionId:action.id,displayedChoice:{number,label:action.label,menuRef}};
}

test('JH2 T05-03 Station unknown outcome permits original read only in card-free mode',async t=>{
  const station=stationFixture('unknown');
  t.mock.method(Date,'now',()=>station.now);
  const f=await fixture(t,{service:station.service}),request=structuredClone(station.request);
  const displayed=await f.call(request);
  const p=displayed.structuredContent;
  assert.equal(p.model.safety.requiresResultInspection,true);
  assert.equal(p.model.safety.currentExternalResultVerified,false);
  assert.deepEqual(p.model.actions.map(a=>a.id),['inspect-record']);
  const selection=jh2HandoffNumber(displayed);
  const before=station.calls.length;
  const resolved=await f.resolve(structuredClone(request),selection);
  assert.notEqual(resolved.isError,true,JSON.stringify(resolved));
  assert.equal(resolved.structuredContent.status,'selection_checked_against_current_source');
  assert.equal(resolved.structuredContent.authorizesExecution,false);
  assert.equal(resolved.structuredContent.dispatchesTools,false);
  const out=resolved.structuredContent.resolution;
  assert.equal(out.resolution.kind,'station_status');
  assert.equal(out.externalExecutionAllowed,false);
  assert.equal(out.automaticReplayAllowed,false);
  assert.equal(out.requiresResultInspection,true);
  const reread=station.calls.slice(before);
  assert.ok(reread.some(c=>c.method==='status'&&c.args.jobId===request.jobId));
  assert.ok(reread.every(c=>['status','health'].includes(c.method)));
  assert.deepEqual(request,station.request);
});

test('JH2 T05-02 handoff text selection cannot be reused after original Station conditions or chat change',async t=>{
  let station=stationFixture();
  t.mock.method(Date,'now',()=>station.now);
  const f=await fixture(t,{service:()=>station.service});
  const first=await f.call(station.request),old=jh2HandoffNumber(first);
  const same=await f.resolve(station.request,old);
  assert.notEqual(same.isError,true,JSON.stringify(same));
  assert.equal(same.structuredContent.authorizesExecution,false);
  const crossed=await f.resolve(station.request,old,{...syntheticMetadata,'openai/session':'other-synthetic-chat'});
  assert.equal(crossed.isError,true);
  assert.equal(crossed.structuredContent.resolution,undefined);
  station=stationFixture('changed');
  const stale=await f.resolve(station.request,old);
  assert.equal(stale.isError,true);
  assert.equal(stale.structuredContent.resolution,undefined);
  assert.equal(stale.structuredContent.dispatchesTools,false);
  const fresh=await f.call(station.request),next=jh2HandoffNumber(fresh);
  assert.notEqual(fresh.structuredContent.model.sourceRevision,first.structuredContent.model.sourceRevision);
  assert.notEqual(next.displayedChoice.menuRef,old.displayedChoice.menuRef);
  assert.ok(station.calls.every(c=>['status','health'].includes(c.method)));
  // No new selection is inferred or resolved from the old number.
});
