/** Choice presentation/receiver through the actual generated owner HTTP server. */
import assert from 'node:assert/strict';
import {RESOURCE_URI, RESOURCE_MIME, TOOL_NAME, RESOLVE_TOOL_NAME} from '../choices/bridge.mjs';
import {choicesFixture} from '../choices/fixtures.mjs';
import {syntheticMetadata} from '../fixtures.mjs';
import {checkPilotPresentation, checkPilotChatResult, checkNumberedRecovery, checkPilotSurface} from './presentation-http-checks.mjs';

const failure = status => ({status, readOnly: true, writesState: false, dispatchesTools: false, authorizesExecution: false});
const selectionFor = (payload, choiceId) => ({schema: 'jh.a2ui.choice-selection.v1',
  taskId: payload.model.taskId, sourceRevision: payload.model.sourceRevision,
  contextBinding: payload.contextBinding, choiceId,
  workflow: Object.fromEntries(['taskId', 'threadId', 'menuId', 'menuSourceRef', 'menuCreatedAt', 'conditionRevision', 'storeRevision']
    .map(key => [key, payload.model.workflow[key]]))});

export async function checkChoicesCatalog({client, tools, enabled, base, suffix, token, ownerSubject}) {
  for (const name of [TOOL_NAME, RESOLVE_TOOL_NAME]) {
    assert.equal(tools.filter(t => t.name === name).length, enabled ? 1 : 0);
    if (!enabled) {
      const absent = await client.callTool({name, arguments: {request: choicesFixture()}, _meta: syntheticMetadata});
      assert.equal(absent.isError, true);
    }
  }
  if (!enabled) {
    await assert.rejects(client.readResource({uri: RESOURCE_URI}));
    return 0;
  }
  const response = await fetch(base + '/mcp' + suffix, {method: 'POST', headers: {
    Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2024-11-05'
  }, body: JSON.stringify({jsonrpc: '2.0', id: 'choices-synthetic-catalog', method: 'tools/list', params: {}})});
  assert.equal(response.status, 200);
  const wireTools = (await response.json()).result.tools;
  for (const name of [TOOL_NAME, RESOLVE_TOOL_NAME]) {
    const tool = tools.find(t => t.name === name), wire = wireTools.find(t => t.name === name);
    assert.equal(tool.outputSchema.type, 'object');
    assert.equal(tool.outputSchema.additionalProperties, false);
    assert.equal(typeof client.getToolOutputValidator(name), 'function');
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.equal(tool._meta['openai/widgetAccessible'], false);
    assert.deepEqual(wire.securitySchemes, tool._meta.securitySchemes);
    assert(wire.securitySchemes.some(s => s.type === 'oauth2'));
    assert.deepEqual(wire.outputSchema, tool.outputSchema);
  }
  checkPilotPresentation(tools.find(t => t.name === TOOL_NAME), RESOURCE_URI);
  assert.equal(tools.find(t => t.name === RESOLVE_TOOL_NAME)._meta['openai/outputTemplate'], undefined);
  assert.equal((await client.listResources()).resources.filter(r => r.uri === RESOURCE_URI).length, 1);
  const {contents} = await client.readResource({uri: RESOURCE_URI});
  assert.equal(contents.length, 1);
  const content = contents[0];
  assert.equal(content.mimeType, RESOURCE_MIME);
  assert.match(content.text, /id="jh-a2ui-choices-root"/);
  assert.doesNotMatch(content.text, /JH_A2UI_(?:SCRIPT|STYLE)/);
  assert.deepEqual(content._meta.ui.csp.connectDomains, []);
  assert.deepEqual(content._meta['openai/widgetCSP'].resource_domains, []);
  for (const secret of [ownerSubject, token, syntheticMetadata['openai/session']])
    assert.equal(content.text.includes(secret), false, 'Static resource contains code only');
  const denied = await client.callTool({name: TOOL_NAME, arguments: {request: choicesFixture()}, _meta: syntheticMetadata});
  assert.equal(denied.isError, true);
  assert.deepEqual(denied.structuredContent, failure('owner_authorization_required'));
  return 1;
}

export async function checkChoicesOwner({owner, tools, token, ownerSubject}) {
  for (const name of [TOOL_NAME, RESOLVE_TOOL_NAME]) {
    assert.equal(tools.find(t => t.name === name).outputSchema.type, 'object');
    assert.equal(typeof owner.getToolOutputValidator(name), 'function');
  }
  const request = choicesFixture('reservation'), before = JSON.stringify(request);
  const missing = await owner.callTool({name: TOOL_NAME, arguments: {request}, _meta: {}});
  assert.equal(missing.isError, true);
  assert.deepEqual(missing.structuredContent, failure('chat_session_required'));
  const result = await owner.callTool({name: TOOL_NAME, arguments: {request}, _meta: syntheticMetadata});
  checkPilotChatResult(result,TOOL_NAME);
  assert.notEqual(result.isError, true, JSON.stringify(result));
  const payload = result.structuredContent;
  assert.equal(payload.status, 'ready');
  assert.equal(payload.model.domain, 'reservation');
  assert.equal(payload.model.selectedChoiceId, null);
  checkPilotSurface(payload);
  assert.match(result.content[0].text, /^🏴‍☠️ 예약비서:/);
  const choiceId = request.task.menu.choices[0].id, selection = selectionFor(payload, choiceId);
  const noChat = await owner.callTool({name: RESOLVE_TOOL_NAME, arguments: {request, selection}, _meta: {}});
  assert.equal(noChat.isError, true);
  assert.deepEqual(noChat.structuredContent, failure('chat_session_required'));
  const resolved = await owner.callTool({name: RESOLVE_TOOL_NAME, arguments: {request, selection}, _meta: syntheticMetadata});
  assert.notEqual(resolved.isError, true, JSON.stringify(resolved));
  assert.equal(resolved.structuredContent.status, 'selection_checked_against_supplied_snapshot');
  const r = resolved.structuredContent.resolution;
  assert.deepEqual(r.value, request.task.menu.choices[0].value);
  assert.deepEqual(r.resolverInput, {threadId: request.task.threadId, taskId: request.task.id,
    menuId: request.task.menu.id, choiceId});
  assert.equal(r.authorizesExecution, false);
  assert.equal(r.externalExecutionAllowed, false);
  const numbered = await checkNumberedRecovery({owner,name:RESOLVE_TOOL_NAME,displayName:TOOL_NAME,model:payload.model,request,selection,
    items:payload.model.choices,idField:'choiceId',metadata:syntheticMetadata,original:resolved,code:'A2UI_CHOICES'});
  assert.equal(JSON.stringify(request), before);
  const wrongThread = await owner.callTool({name: RESOLVE_TOOL_NAME, arguments: {request, selection},
    _meta: {...syntheticMetadata, 'openai/session': 'synthetic-choice-other-chat'}});
  assert.equal(wrongThread.isError, true);
  const changed = structuredClone(request);
  changed.task.menu.choices[0].value = {changedOriginal: true};
  const stale = await owner.callTool({name: RESOLVE_TOOL_NAME, arguments: {request: changed, selection: numbered}, _meta: syntheticMetadata});
  assert.equal(stale.isError, true);
  for (const secret of [token, ownerSubject, syntheticMetadata['openai/session'], syntheticMetadata['openai/subject']]) {
    assert.equal(JSON.stringify(result).includes(secret), false);
    assert.equal(JSON.stringify(resolved).includes(secret), false);
  }
  return true;
}
