/** Real generated HTTP host; synthetic reports and missing Station job only. */
import assert from 'node:assert/strict';
import {RESOURCE_URI,TOOL_NAME,RESOLVE_TOOL_NAME} from '../handoff/bridge.mjs';
import {pickleFixture} from '../handoff/pickle-fixtures.mjs';
import {syntheticMetadata} from '../fixtures.mjs';
import {checkPilotPresentation, checkPilotChatResult, checkNumberedRecovery} from './presentation-http-checks.mjs';
const failure=status=>({status,readOnly:true,dispatchesTools:false,authorizesExecution:false});
const selectionFor=p=>({schema:'jh.a2ui.handoff-selection.v1',taskId:p.model.taskId,sourceRevision:p.model.sourceRevision,
  contextBinding:p.contextBinding,actionId:p.model.actions[0].id});
export async function checkHandoffCatalog({client,tools,enabled,base,suffix,token,ownerSubject}){
  for(const name of [TOOL_NAME,RESOLVE_TOOL_NAME])assert.equal(tools.filter(t=>t.name===name).length,enabled?1:0);
  if(!enabled){await assert.rejects(client.readResource({uri:RESOURCE_URI}));return 0;}
  const response=await fetch(base+'/mcp'+suffix,{method:'POST',headers:{Authorization:'Bearer '+token,
    'Content-Type':'application/json',Accept:'application/json, text/event-stream','MCP-Protocol-Version':'2024-11-05'},
    body:JSON.stringify({jsonrpc:'2.0',id:'handoff-synthetic-catalog',method:'tools/list',params:{}})});
  assert.equal(response.status,200);const wireTools=(await response.json()).result.tools;
  for(const name of [TOOL_NAME,RESOLVE_TOOL_NAME]){
    const tool=tools.find(t=>t.name===name),wire=wireTools.find(t=>t.name===name);
    assert.deepEqual(wire.inputSchema,tool.inputSchema);
    assert.equal(wire.inputSchema.additionalProperties,false);
    assert.equal(tool.outputSchema.type,'object');assert.equal(tool.outputSchema.additionalProperties,false);
    assert.equal(typeof client.getToolOutputValidator(name),'function');assert.equal(tool.annotations.readOnlyHint,true);
    assert.equal(tool._meta['openai/widgetAccessible'],false);assert.deepEqual(wire.securitySchemes,tool._meta.securitySchemes);
    assert(wire.securitySchemes.some(s=>s.type==='oauth2'));assert.deepEqual(wire.outputSchema,tool.outputSchema);
    assert.equal(tool.outputSchema.properties.writesState,undefined);
  }
  checkPilotPresentation(tools.find(t=>t.name===TOOL_NAME), RESOURCE_URI);
  const resource=(await client.readResource({uri:RESOURCE_URI})).contents[0];
  assert.match(resource.text,/id="jh-a2ui-handoff-root"/);assert.deepEqual(resource._meta.ui.csp,{connectDomains:[],resourceDomains:[]});
  for(const secret of [ownerSubject,token,syntheticMetadata['openai/session']])assert.equal(resource.text.includes(secret),false);
  const denied=await client.callTool({name:TOOL_NAME,arguments:{request:pickleFixture()},_meta:syntheticMetadata});
  assert.equal(denied.isError,true);assert.deepEqual(denied.structuredContent,failure('owner_authorization_required'));return 1;
}
export async function checkHandoffOwner({owner,token,ownerSubject}){
  for(const name of [TOOL_NAME,RESOLVE_TOOL_NAME])assert.equal(typeof owner.getToolOutputValidator(name),'function');
  for(const producer of ['support_follow','refund_trace']){
    const request=pickleFixture(producer),before=JSON.stringify(request);
    const missing=await owner.callTool({name:TOOL_NAME,arguments:{request},_meta:{}});
    assert.equal(missing.isError,true);assert.deepEqual(missing.structuredContent,failure('chat_session_required'));
    const result=await owner.callTool({name:TOOL_NAME,arguments:{request},_meta:syntheticMetadata});
    checkPilotChatResult(result,TOOL_NAME);
    assert.notEqual(result.isError,true,JSON.stringify(result));const p=result.structuredContent;
    assert.equal(p.status,'ready');assert.equal(p.model.domain,'pickle');assert.equal(p.model.source.kind,'supplied_report');
    assert.equal(p.model.safety.currentExternalResultVerified,false);const selection=selectionFor(p);
    const resolved=await owner.callTool({name:RESOLVE_TOOL_NAME,arguments:{request,selection},_meta:syntheticMetadata});
    assert.notEqual(resolved.isError,true,JSON.stringify(resolved));assert.equal(resolved.structuredContent.resolution.externalExecutionAllowed,false);
    const numbered = await checkNumberedRecovery({owner,name:RESOLVE_TOOL_NAME,displayName:TOOL_NAME,model:p.model,request,selection,
      items:p.model.actions,idField:'actionId',metadata:syntheticMetadata,original:resolved,code:'A2UI_HANDOFF'});
    const wrong=await owner.callTool({name:RESOLVE_TOOL_NAME,arguments:{request,selection},_meta:{...syntheticMetadata,'openai/session':'another-handoff-chat'}});
    assert.equal(wrong.isError,true);assert.equal(JSON.stringify(request),before);
    const changed=structuredClone(request);changed.source.conditionRevision++;
    const stale=await owner.callTool({name:RESOLVE_TOOL_NAME,arguments:{request:changed,selection:numbered},_meta:syntheticMetadata});
    assert.equal(stale.isError,true);
    const forged=await owner.callTool({name:TOOL_NAME,arguments:{request:{...request,paymentConfirmed:true}},_meta:syntheticMetadata});
    assert.equal(forged.isError,true);
    const crossed={...request,producer:producer==='support_follow'?'refund_trace':'support_follow'};
    for(const [name,args] of [[TOOL_NAME,{request}],[RESOLVE_TOOL_NAME,{request,selection}]]){
      for(const invalid of [{...args,paymentConfirmed:true},{...args,request:crossed}]){
        const denied=await owner.callTool({name,arguments:invalid,_meta:syntheticMetadata});
        assert.equal(denied.isError,true);
        assert.equal(denied.structuredContent,undefined);
        assert.match(denied.content[0].text,/Input validation error/);
      }
    }
    for(const secret of [token,ownerSubject,syntheticMetadata['openai/session'],syntheticMetadata['openai/subject']]){
      assert.equal(JSON.stringify(result).includes(secret),false);assert.equal(JSON.stringify(resolved).includes(secret),false);
    }
  }
  // Uses the actual original Station getter under current owner metadata. A
  // missing job must not manufacture a ready record, payment or phone channel.
  const absent=await owner.callTool({name:TOOL_NAME,arguments:{request:{domain:'station',jobId:'00000000-0000-4000-8000-000000000001'}},_meta:syntheticMetadata});
  assert.equal(absent.isError,true);assert.match(absent.structuredContent.status,/^A2UI_HANDOFF_/);
  assert.equal(absent.structuredContent.model,undefined);return true;
}
