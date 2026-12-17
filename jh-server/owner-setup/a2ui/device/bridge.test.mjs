import test from 'node:test';
import assert from 'node:assert/strict';
import {Script} from 'node:vm';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {z} from 'zod';
import {syntheticSession,syntheticMetadata} from '../fixtures.mjs';
import {deviceFixture} from './fixtures.mjs';
import {registerDeviceA2uiTools,devicePilotEnabled,getDeviceWidgetHtml,TOOL_NAME,RESOLVE_TOOL_NAME,RESOURCE_URI,PILOT_FLAG} from './bridge.mjs';

async function fixture(t,{enabled=true,session=syntheticSession,mutateResult}={}) {
  const server=new McpServer({name:'jh-device-test',version:'0.1.0'},{capabilities:{tools:{}}});
  server.registerTool('original_read_tool',{inputSchema:{}},()=>({content:[{type:'text',text:'unchanged'}]}));
  const registered=registerDeviceA2uiTools({z,server,session,env:enabled?{[PILOT_FLAG]:'1'}:{},
    register:(name,config,handler)=>server.registerTool(name,config,(args,extra)=>{
      const result=handler(args,extra);return mutateResult?mutateResult(result):result;})});
  const client=new Client({name:'jh-device-client',version:'0.1.0'},{capabilities:{}});
  const [a,b]=InMemoryTransport.createLinkedPair();
  t.after(async()=>{await client.close();await server.close();});
  await server.connect(a);await client.connect(b);
  const tools=(await client.listTools()).tools;
  return {client,tools,registered,call:(request=deviceFixture(),meta=syntheticMetadata)=>client.callTool({name:TOOL_NAME,arguments:{request},_meta:meta}),
    resolve:(request,selection,meta=syntheticMetadata)=>client.callTool({name:RESOLVE_TOOL_NAME,arguments:{request,selection},_meta:meta})};
}
const selectionFor=p=>({schema:'jh.a2ui.device-selection.v1',taskId:p.model.taskId,sourceRevision:p.model.sourceRevision,
  contextBinding:p.contextBinding,optionId:'option-a'});

test('device tools default OFF and original catalog remains available',async t=>{
  const f=await fixture(t,{enabled:false});assert.equal(f.registered,false);
  assert.deepEqual(f.tools.map(x=>x.name),['original_read_tool']);
  assert.equal(devicePilotEnabled({JH_A2UI_CHOICES_PILOT:'1'}),false);
  assert.throws(()=>devicePilotEnabled({[PILOT_FLAG]:'true'}),/PILOT_FLAG_INVALID/);
});

test('SDK publishes strict display/resolve schemas and an isolated code-only resource',async t=>{
  const f=await fixture(t);assert.deepEqual(f.tools.map(x=>x.name),['original_read_tool',TOOL_NAME,RESOLVE_TOOL_NAME]);
  for(const tool of f.tools.slice(1)) {
    assert.equal(tool.outputSchema.type,'object');assert.equal(tool.outputSchema.additionalProperties,false);
    assert.equal(tool.annotations.readOnlyHint,true);assert.equal(tool._meta['openai/widgetAccessible'],false);
    assert.equal(typeof f.client.getToolOutputValidator(tool.name),'function');
  }
  assert.equal(f.tools[1]._meta['openai/outputTemplate'],RESOURCE_URI);
  assert.equal(f.tools[2]._meta['openai/outputTemplate'],undefined);
  const resource=(await f.client.readResource({uri:RESOURCE_URI})).contents[0];
  assert.equal(resource.text,getDeviceWidgetHtml());
  assert.deepEqual(resource._meta.ui.csp,{connectDomains:[],resourceDomains:[]});
  assert.doesNotMatch(resource.text,/JH_A2UI_(?:SCRIPT|STYLE)|<script[^>]+src\s*=/i);
  const script=resource.text.match(/<script type="module">([\s\S]*)<\/script>/)?.[1];assert.ok(script);
  assert.doesNotMatch(script,/^\s*(?:import\s|export\s)|\bimport\s*\(/m);new Script(script);
  for(const secret of Object.values(syntheticMetadata))assert.equal(resource.text.includes(secret),false);
});

test('both assistants preserve prose, selection and passive unknown device status',async t=>{
  const f=await fixture(t);
  for(const [domain,label] of [['camera','카비서'],['audio','이비서']]) {
    const request=deviceFixture(domain),result=await f.call(request);
    assert.notEqual(result.isError,true,JSON.stringify(result));
    assert.match(result.content[0].text,new RegExp('^🏴‍☠️ '+label+':'));
    const p=result.structuredContent;assert.equal(p.model.selectedOptionId,null);
    assert.equal(p.model.observation.state,'not_requested');assert.equal(p.dispatchesTools,false);
    const selected=await f.resolve(request,selectionFor(p));
    assert.notEqual(selected.isError,true,JSON.stringify(selected));
    assert.equal(selected.structuredContent.resolution.authorizesExecution,false);
    request.execution={commandId:'a'.repeat(32),optionId:'option-a'};
    const updated=await f.call(request);assert.notEqual(updated.isError,true,JSON.stringify(updated));
    assert.equal(updated.structuredContent.model.observation.state,'unknown');
    assert.equal(updated.structuredContent.model.sourceRevision,p.model.sourceRevision);
  }
});

test('owner, chat and unchanged settings are required for resolution',async t=>{
  const denied=await fixture(t,{session:()=>null});assert.equal((await denied.call()).structuredContent.status,'owner_authorization_required');
  const f=await fixture(t),request=deviceFixture();assert.equal((await f.call(request,{})).structuredContent.status,'chat_session_required');
  const selection=selectionFor((await f.call(request)).structuredContent);
  assert.equal((await f.resolve(request,selection,{})).isError,true);
  assert.equal((await f.resolve(request,selection,{...syntheticMetadata,'openai/session':'other-chat'})).isError,true);
  request.target.deviceId='different-phone';assert.equal((await f.resolve(request,selection)).isError,true);
});

test('actual SDK output validation rejects corrupted ready status rather than exposing an applied claim',async t=>{
  const f=await fixture(t,{mutateResult:r=>{if(r.structuredContent?.model)r.structuredContent.model.observation.automaticReplayAllowed=true;return r;}});
  const result=await f.call();assert.equal(result.isError,true);assert.match(result.content[0].text,/Output validation error/);
});

import {DatabaseSync} from 'node:sqlite';
import {openProducer} from '../../ordinary-peer/producer-events.mjs';
test('checked device selection is separate from authorization and native application',async t=>{
 const db=new DatabaseSync(':memory:');
 const producer=openProducer(db,syntheticSession().owner,'');
 t.after(()=>{producer.close();db.close()});
 const f=await fixture(t),request=deviceFixture(),r=await f.call(request);
 const selected=selectionFor(r.structuredContent);
 await f.resolve(request,{...selected,optionId:'absent'});
 assert.deepEqual(producer.snapshot().stages,{});
 await f.resolve(request,selected);await f.resolve(request,selected);
 const summary=producer.snapshot();
 assert.equal(summary.stages.selectionChecked.count,1);
 assert.equal(summary.stages.deviceApplied,undefined);
 assert.equal(summary.grantsApproval,false);
 assert(!JSON.stringify(summary).includes(request.target.deviceId));
});
