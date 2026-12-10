import test from 'node:test';
import assert from 'node:assert/strict';
import {Script} from 'node:vm';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {z} from 'zod';
import {syntheticSession,syntheticMetadata} from '../fixtures.mjs';
import {pickleFixture} from './pickle-fixtures.mjs';
import {stationFixture} from './fixtures.mjs';
import {registerHandoffA2uiTools,handoffPilotEnabled,getHandoffWidgetHtml,TOOL_NAME,RESOLVE_TOOL_NAME,RESOURCE_URI,LEGACY_RESOURCE_URI,PILOT_FLAG} from './bridge.mjs';

async function fixture(t,{enabled=true,session=syntheticSession,mutateResult,service}={}){
  const server=new McpServer({name:'jh-handoff-test',version:'0.1.0'},{capabilities:{tools:{}}});
  server.registerTool('original_read_tool',{inputSchema:{}},()=>({content:[{type:'text',text:'unchanged'}]}));
  const registered=registerHandoffA2uiTools({z,server,session,service,env:enabled?{[PILOT_FLAG]:'1'}:{},
    register:(name,config,handler)=>server.registerTool(name,config,async(args,extra)=>{
      const result=await handler(args,extra);return mutateResult?mutateResult(result):result;})});
  const client=new Client({name:'jh-handoff-client',version:'0.1.0'},{capabilities:{}});
  const [a,b]=InMemoryTransport.createLinkedPair();t.after(async()=>{await client.close();await server.close();});
  await server.connect(a);await client.connect(b);const tools=(await client.listTools()).tools;
  return {client,tools,registered,call:(request=pickleFixture(),meta=syntheticMetadata)=>client.callTool({name:TOOL_NAME,arguments:{request},_meta:meta}),
    resolve:(request,selection,meta=syntheticMetadata)=>client.callTool({name:RESOLVE_TOOL_NAME,arguments:{request,selection},_meta:meta})};
}
const selectionFor=p=>({schema:'jh.a2ui.handoff-selection.v1',taskId:p.model.taskId,sourceRevision:p.model.sourceRevision,
  contextBinding:p.contextBinding,actionId:p.model.actions[0].id});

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
  const legacy=(await f.client.readResource({uri:LEGACY_RESOURCE_URI})).contents[0];
  assert.equal(legacy.uri,LEGACY_RESOURCE_URI);assert.equal(legacy.mimeType,resource.mimeType);
  assert.equal(legacy.text,resource.text);
  assert.deepEqual(resource._meta.ui.csp,{connectDomains:[],resourceDomains:[]});
  assert.doesNotMatch(resource.text,/JH_A2UI_(?:SCRIPT|STYLE)|<script[^>]+src\s*=/i);
  const script=resource.text.match(/<script type="module">([\s\S]*)<\/script>/)?.[1];assert.ok(script);
  assert.doesNotMatch(script,/^\s*(?:import\s|export\s)|\bimport\s*\(/m);new Script(script);
  for(const secret of Object.values(syntheticMetadata))assert.equal(resource.text.includes(secret),false);
});
test('supplied original reports cross SDK with snapshot scope and nonexecuting resolution',async t=>{
  const f=await fixture(t);
  for(const producer of ['support_follow','refund_trace']){
    const request=pickleFixture(producer),result=await f.call(request);assert.notEqual(result.isError,true,JSON.stringify(result));
    assert.match(result.content[0].text,/^🏴‍☠️ 비서관리비서:/);const p=result.structuredContent;
    assert.equal(p.model.source.kind,'supplied_report');assert.equal(p.model.safety.currentExternalResultVerified,false);
    const resolved=await f.resolve(request,selectionFor(p));assert.notEqual(resolved.isError,true,JSON.stringify(resolved));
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
