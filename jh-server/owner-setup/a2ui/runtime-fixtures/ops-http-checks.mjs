/** Board checks through the real generated owner server, with synthetic data. */
import assert from 'node:assert/strict';
import {RESOURCE_URI, RESOURCE_MIME, TOOL_NAME} from '../ops/bridge.mjs';
import {opsFixture} from '../ops/fixtures.mjs';
import {syntheticMetadata} from '../fixtures.mjs';
import {checkPilotPresentation, checkPilotChatResult, checkPilotSurface} from './presentation-http-checks.mjs';

const failure = status => ({status, readOnly: true, writesState: false,
  dispatchesTools: false, authorizesExecution: false});

export async function checkOpsCatalog({client, tools, enabled, base, suffix, token, ownerSubject}) {
  const selected = tools.filter(tool => tool.name === TOOL_NAME);
  assert.equal(selected.length, enabled ? 1 : 0);
  if (!enabled) {
    await assert.rejects(client.readResource({uri: RESOURCE_URI}));
    const absent = await client.callTool({name: TOOL_NAME,
      arguments: {request: opsFixture()}, _meta: syntheticMetadata});
    assert.equal(absent.isError, true);
    return 0;
  }
  const tool = selected[0];
  checkPilotPresentation(tool, RESOURCE_URI);
  assert.equal(tool.annotations.readOnlyHint, true);
  assert.equal(tool.outputSchema?.type, 'object');
  assert.equal(tool.outputSchema.additionalProperties, false);
  for (const field of ['status', 'model', 'a2ui', 'contextBinding', 'authorizesExecution'])
    assert.ok(tool.outputSchema.properties[field], 'Board output schema missing ' + field);
  assert.equal(typeof client.getToolOutputValidator(TOOL_NAME), 'function');
  const response = await fetch(base + '/mcp' + suffix, {method: 'POST', headers: {
    Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2024-11-05'
  }, body: JSON.stringify({jsonrpc: '2.0', id: 'ops-synthetic-catalog', method: 'tools/list', params: {}})});
  assert.equal(response.status, 200);
  const wireTool = (await response.json()).result.tools.find(item => item.name === TOOL_NAME);
  assert.deepEqual(wireTool.securitySchemes, tool._meta.securitySchemes);
  assert.ok(wireTool.securitySchemes.some(scheme => scheme.type === 'oauth2'));
  assert.deepEqual(wireTool.outputSchema, tool.outputSchema);
  const listed = await client.listResources();
  assert.equal(listed.resources.filter(resource => resource.uri === RESOURCE_URI).length, 1);
  const {contents} = await client.readResource({uri: RESOURCE_URI});
  assert.equal(contents.length, 1);
  const content = contents[0];
  assert.equal(content.uri, RESOURCE_URI);
  assert.equal(content.mimeType, RESOURCE_MIME);
  assert.match(content.text, /id="jh-a2ui-ops-root"/);
  assert.doesNotMatch(content.text, /JH_A2UI_(?:SCRIPT|STYLE)/);
  for (const privateValue of [ownerSubject, token, syntheticMetadata['openai/session']])
    assert.equal(content.text.includes(privateValue), false, 'Resource contains no private session data');
  assert.deepEqual(content._meta.ui.csp.connectDomains, []);
  assert.deepEqual(content._meta['openai/widgetCSP'].connect_domains, []);
  const denied = await client.callTool({name: TOOL_NAME,
    arguments: {request: opsFixture()}, _meta: syntheticMetadata});
  assert.equal(denied.isError, true);
  assert.deepEqual(denied.structuredContent, failure('owner_authorization_required'));
  return 1;
}

export async function checkOpsOwner({owner, tools, token, ownerSubject}) {
  assert.equal(tools.find(tool => tool.name === TOOL_NAME)?.outputSchema.type, 'object');
  assert.equal(typeof owner.getToolOutputValidator(TOOL_NAME), 'function');
  const request = opsFixture(), before = JSON.stringify(request);
  const missing = await owner.callTool({name: TOOL_NAME, arguments: {request}, _meta: {}});
  assert.equal(missing.isError, true);
  assert.deepEqual(missing.structuredContent, failure('chat_session_required'));
  const result = await owner.callTool({name: TOOL_NAME, arguments: {request}, _meta: syntheticMetadata});
  checkPilotChatResult(result,TOOL_NAME);
  assert.notEqual(result.isError, true, JSON.stringify(result));
  const payload = result.structuredContent;
  assert.equal(payload.status, 'ready');
  for (const [key, value] of Object.entries(failure('ready'))) assert.equal(payload[key], value);
  assert.match(result.content[0].text, /^🏴‍☠️ 비서관리비서:/);
  assert.ok(payload.model.tasks.length > 0);
  checkPilotSurface(payload);
  assert.match(payload.contextBinding, /^[a-f0-9]{64}$/);
  assert.ok(payload.model.taskId);
  assert.ok(payload.model.sourceRevision);
  assert.equal(JSON.stringify(request), before);
  for (const secret of [token, ownerSubject, syntheticMetadata['openai/session'], syntheticMetadata['openai/subject']])
    assert.equal(JSON.stringify(result).includes(secret), false, 'Private transport identity must not reach the widget');
  const current=structuredClone(request);
  current.source.latestStoreRevision=current.source.storeRevision;
  current.source.latestObservedAt=current.source.observedAt;
  current.selectedTaskId='synthetic-waiting';
  const continued=await owner.callTool({name:TOOL_NAME,arguments:{request:current},_meta:syntheticMetadata});
  assert.notEqual(continued.isError,true,JSON.stringify(continued));
  assert.match(result.content[0].text,/최신 원장과 같은 업무인지 다시 확인/);
  assert.match(continued.content[0].text,/원장상 현재 대화 업무: 가상 작업 A/);
  assert.match(continued.content[0].text,/현재 상세 선택은 위 업무와 다릅니다/);
  assert.equal(continued.structuredContent.model.selectedTaskId,'synthetic-waiting');
  assert.equal(continued.structuredContent.authorizesExecution,false);
  assert.equal(continued.structuredContent.dispatchesTools,false);
  const previous={request:current,taskId:continued.structuredContent.model.taskId,
    sourceRevision:continued.structuredContent.model.sourceRevision,contextBinding:continued.structuredContent.contextBinding};
  const refreshed=structuredClone(current);
  delete refreshed.selectedTaskId;
  refreshed.view.scope.taskRevision++;
  refreshed.source.storeRevision++;
  refreshed.source.latestStoreRevision=refreshed.source.storeRevision;
  refreshed.source.observedAt='2026-12-10T10:05:00+09:00';
  refreshed.source.latestObservedAt=refreshed.source.observedAt;
  for(const row of refreshed.view.tasks)row.card.binding.storeRevision=refreshed.source.storeRevision;
  refreshed.view.tasks[1].card.nextActionLabel='추가 자료 확인 필요';
  const delta=await owner.callTool({name:TOOL_NAME,arguments:{request:refreshed,previous},_meta:syntheticMetadata});
  assert.notEqual(delta.isError,true,JSON.stringify(delta));
  assert.match(delta.content[0].text,/추가 표시 0건 · 변경 1건 · 표시 제외 0건/);
  assert.match(delta.content[0].text,/상세 선택 유지: 가상 작업 B/);
  assert.match(delta.content[0].text,/변경: 가상 작업 B/);
  assert.equal(delta.structuredContent.model.selectedTaskId,'synthetic-waiting');
  assert.equal(delta.structuredContent.authorizesExecution,false);
  assert.equal(delta.structuredContent.dispatchesTools,false);
  const wrongPrevious={...previous,contextBinding:'f'.repeat(64)};
  const fallback=await owner.callTool({name:TOOL_NAME,arguments:{request:refreshed,previous:wrongPrevious},_meta:syntheticMetadata});
  assert.notEqual(fallback.isError,true,JSON.stringify(fallback));
  assert.match(fallback.content[0].text,/부분 갱신 보류: 같은 대화·업무의 이전 기록을 대조할 수 없습니다/);
  assert.equal(fallback.structuredContent.authorizesExecution,false);
  const displayPreferences=[{preferenceQuery:{context:'A2UI 비서관리비서',item:'출력 형식'},
    preferenceRecords:[{context:'A2UI 비서관리비서',item:'출력 형식',ref:'합성-선호',order:1,scope:'standing',action:'set',value:'요약'}]}];
  const personal=await owner.callTool({name:TOOL_NAME,arguments:{request,displayPreferences},_meta:syntheticMetadata});
  assert.notEqual(personal.isError,true,JSON.stringify(personal));
  assert.match(personal.content[0].text,/작업 진행표 · 요약/);
  assert.match(personal.content[0].text,/개인 맞춤 표시 · 제공된 에비서 기록 기준/);
  // 화면마다 새 식별자를 발급하되 원자료, 구성, 번호, 결속 및 권한은 동일해야 한다.
  const withoutSurfaceId=value=>{
    const copy=structuredClone(value);
    for(const envelope of copy.a2ui??[]){
      assert.match(envelope.createSurface.surfaceId,/^ops_[0-9a-f_]+$/);
      delete envelope.createSurface.surfaceId;
    }
    return copy;
  };
  checkPilotSurface(personal.structuredContent);
  if(payload.a2ui)assert.notEqual(personal.structuredContent.a2ui[0].createSurface.surfaceId,payload.a2ui[0].createSurface.surfaceId);
  assert.deepEqual(withoutSurfaceId(personal.structuredContent),withoutSurfaceId(payload));
  const personalDelta=await owner.callTool({name:TOOL_NAME,arguments:{request:refreshed,previous,displayPreferences},_meta:syntheticMetadata});
  assert.notEqual(personalDelta.isError,true,JSON.stringify(personalDelta));
  assert.match(personalDelta.content[0].text,/추가 표시 0건 · 변경 1건 · 표시 제외 0건/);
  assert.match(personalDelta.content[0].text,/변경·복구 안내 우선 유지/);
  assert.deepEqual(withoutSurfaceId(personalDelta.structuredContent),withoutSurfaceId(delta.structuredContent));
  const interfaceFeedback={taskId:payload.model.taskId,sourceRevision:payload.model.sourceRevision,
    contextBinding:payload.contextBinding,events:[
      {id:'synthetic-1',taskRef:payload.model.tasks[0].id,stage:'selection',kind:'reselection',reason:'lost_selection'},
      {id:'synthetic-2',taskRef:payload.model.tasks[0].id,stage:'selection',kind:'reselection',reason:'lost_selection'},
      {id:'synthetic-3',taskRef:payload.model.tasks[0].id,stage:'approval',kind:'repeat_input',reason:'required_confirmation'}
    ]};
  const reviewed=await owner.callTool({name:TOOL_NAME,arguments:{request,interfaceFeedback,displayPreferences},_meta:syntheticMetadata});
  assert.notEqual(reviewed.isError,true,JSON.stringify(reviewed));
  assert.match(reviewed.content[0].text,/작업 진행표 · 요약/);
  assert.match(reviewed.content[0].text,/항목 선택 \/ 재선택 \/ 기존 선택 유실 2건/);
  assert.match(reviewed.content[0].text,/필수 확인 유지 1건/);
  assert.deepEqual(withoutSurfaceId(reviewed.structuredContent),withoutSurfaceId(payload));
  const rejectedFeedback=await owner.callTool({name:TOOL_NAME,arguments:{request,interfaceFeedback:{...interfaceFeedback,contextBinding:'f'.repeat(64)}},_meta:syntheticMetadata});
  assert.notEqual(rejectedFeedback.isError,true,JSON.stringify(rejectedFeedback));
  assert.match(rejectedFeedback.content[0].text,/인터페이스 개선 검토 보류/);
  assert.deepEqual(withoutSurfaceId(rejectedFeedback.structuredContent),withoutSurfaceId(payload));
  const invalid = await owner.callTool({name: TOOL_NAME,
    arguments: {request: {...request, selectedTaskId: 'missing-synthetic-task'}}, _meta: syntheticMetadata});
  assert.equal(invalid.isError, true);
  assert.equal(invalid.structuredContent.readOnly, true);
  assert.equal(invalid.structuredContent.authorizesExecution, false);
  assert.notEqual(invalid.structuredContent.status, 'ready');
  const otherChat = await owner.callTool({name: TOOL_NAME, arguments: {request},
    _meta: {...syntheticMetadata, 'openai/session': 'synthetic-board-other-chat'}});
  assert.equal(otherChat.structuredContent.status, 'ready');
  assert.notEqual(otherChat.structuredContent.contextBinding, payload.contextBinding);
  assert.notEqual(otherChat.structuredContent.model.taskId, payload.model.taskId);
  return true;
}
