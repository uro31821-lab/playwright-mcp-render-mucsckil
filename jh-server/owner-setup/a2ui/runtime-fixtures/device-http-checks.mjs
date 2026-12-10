/** Actual generated HTTP host: display/resolve, without creating any phone job. */
import assert from 'node:assert/strict';
import {RESOURCE_URI,TOOL_NAME,RESOLVE_TOOL_NAME} from '../device/bridge.mjs';
import {deviceFixture} from '../device/fixtures.mjs';
import {syntheticMetadata} from '../fixtures.mjs';
import {checkPilotPresentation, checkPilotChatResult, checkNumberedRecovery} from './presentation-http-checks.mjs';
const failure=status=>({status,readOnly:true,writesState:false,dispatchesTools:false,authorizesExecution:false});
const selectionFor=p=>({schema:'jh.a2ui.device-selection.v1',taskId:p.model.taskId,sourceRevision:p.model.sourceRevision,
  contextBinding:p.contextBinding,optionId:'option-a'});

export async function checkDeviceCatalog({client,tools,enabled,base,suffix,token,ownerSubject}) {
  for(const name of [TOOL_NAME,RESOLVE_TOOL_NAME])assert.equal(tools.filter(t=>t.name===name).length,enabled?1:0);
  if(!enabled){await assert.rejects(client.readResource({uri:RESOURCE_URI}));return 0;}
  const response=await fetch(base+'/mcp'+suffix,{method:'POST',headers:{Authorization:'Bearer '+token,
    'Content-Type':'application/json',Accept:'application/json, text/event-stream','MCP-Protocol-Version':'2024-11-05'},
    body:JSON.stringify({jsonrpc:'2.0',id:'device-synthetic-catalog',method:'tools/list',params:{}})});
  assert.equal(response.status,200);const wireTools=(await response.json()).result.tools;
  for(const name of [TOOL_NAME,RESOLVE_TOOL_NAME]) {
    const tool=tools.find(t=>t.name===name),wire=wireTools.find(t=>t.name===name);
    assert.equal(tool.outputSchema.type,'object');assert.equal(tool.outputSchema.additionalProperties,false);
    assert.equal(typeof client.getToolOutputValidator(name),'function');assert.equal(tool.annotations.readOnlyHint,true);
    assert.equal(tool._meta['openai/widgetAccessible'],false);assert.deepEqual(wire.securitySchemes,tool._meta.securitySchemes);
    assert(wire.securitySchemes.some(s=>s.type==='oauth2'));assert.deepEqual(wire.outputSchema,tool.outputSchema);
  }
  checkPilotPresentation(tools.find(t=>t.name===TOOL_NAME), RESOURCE_URI);
  const resource=(await client.readResource({uri:RESOURCE_URI})).contents[0];
  assert.match(resource.text,/id="jh-a2ui-device-root"/);assert.deepEqual(resource._meta.ui.csp,{connectDomains:[],resourceDomains:[]});
  for(const secret of [ownerSubject,token,syntheticMetadata['openai/session']])assert.equal(resource.text.includes(secret),false);
  const denied=await client.callTool({name:TOOL_NAME,arguments:{request:deviceFixture()},_meta:syntheticMetadata});
  assert.equal(denied.isError,true);assert.deepEqual(denied.structuredContent,failure('owner_authorization_required'));
  return 1;
}

export async function checkDeviceOwner({owner,tools,token,ownerSubject}) {
  for(const name of [TOOL_NAME,RESOLVE_TOOL_NAME])assert.equal(typeof owner.getToolOutputValidator(name),'function');
  for(const domain of ['camera','audio']) {
    const request=deviceFixture(domain),before=JSON.stringify(request);
    const missing=await owner.callTool({name:TOOL_NAME,arguments:{request},_meta:{}});
    assert.equal(missing.isError,true);assert.deepEqual(missing.structuredContent,failure('chat_session_required'));
    const result=await owner.callTool({name:TOOL_NAME,arguments:{request},_meta:syntheticMetadata});
    checkPilotChatResult(result,TOOL_NAME);
    assert.notEqual(result.isError,true,JSON.stringify(result));
    const p=result.structuredContent;assert.equal(p.status,'ready');assert.equal(p.model.domain,domain);
    assert.equal(p.model.selectedOptionId,null);assert.equal(p.model.observation.state,'not_requested');
    const selection=selectionFor(p);
    const resolved=await owner.callTool({name:RESOLVE_TOOL_NAME,arguments:{request,selection},_meta:syntheticMetadata});
    assert.notEqual(resolved.isError,true,JSON.stringify(resolved));
    assert.equal(resolved.structuredContent.resolution.externalExecutionAllowed,false);
    const numbered = await checkNumberedRecovery({owner,name:RESOLVE_TOOL_NAME,displayName:TOOL_NAME,model:p.model,request,selection,
      items:p.model.options,idField:'optionId',metadata:syntheticMetadata,original:resolved,code:'A2UI_DEVICE'});
    const wrong=await owner.callTool({name:RESOLVE_TOOL_NAME,arguments:{request,selection},_meta:{...syntheticMetadata,'openai/session':'another-device-chat'}});
    assert.equal(wrong.isError,true);assert.equal(JSON.stringify(request),before);
    const changed=structuredClone(request);
    changed.options[0].label+=' (변경된 설정)';
    const stale=await owner.callTool({name:RESOLVE_TOOL_NAME,arguments:{request:changed,selection:numbered},_meta:syntheticMetadata});
    assert.equal(stale.isError,true);assert.equal(stale.structuredContent.resolution,undefined);
    request.execution={commandId:'a'.repeat(32),optionId:'option-a'};
    const unknown=await owner.callTool({name:TOOL_NAME,arguments:{request},_meta:syntheticMetadata});
    assert.notEqual(unknown.isError,true,JSON.stringify(unknown));
    assert.equal(unknown.structuredContent.model.observation.state,'unknown');
    assert.equal(unknown.structuredContent.model.sourceRevision,p.model.sourceRevision);
    assert.equal(unknown.structuredContent.dispatchesTools,false);
    const fake={...request,receipt:{verifiedByHost:true,engineConfirmed:true}};
    const forged=await owner.callTool({name:TOOL_NAME,arguments:{request:fake},_meta:syntheticMetadata});
    assert.equal(forged.isError,true);
    for(const secret of [token,ownerSubject,syntheticMetadata['openai/session'],syntheticMetadata['openai/subject']]) {
      assert.equal(JSON.stringify(result).includes(secret),false);assert.equal(JSON.stringify(resolved).includes(secret),false);
    }
  }
  return true;
}
