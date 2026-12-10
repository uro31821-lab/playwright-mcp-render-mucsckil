/** Tropical checks through the actual generated owner server and SDK client. */
import assert from 'node:assert/strict';
import {RESOURCE_URI, RESOURCE_MIME, TOOL_NAME} from '../tropical/bridge.mjs';
import {tropicalFixture} from '../tropical/fixtures.mjs';
import {syntheticMetadata} from '../fixtures.mjs';
import {checkPilotPresentation, checkPilotChatResult, checkPilotSurface} from './presentation-http-checks.mjs';

const failure = status => ({status, readOnly: true, writesState: false,
  dispatchesTools: false, ordersEnabled: false});

export async function checkTropicalCatalog({client, tools, enabled, base, suffix, token, ownerSubject}) {
  const selected = tools.filter(tool => tool.name === TOOL_NAME);
  assert.equal(selected.length, enabled ? 1 : 0);
  if (!enabled) {
    await assert.rejects(client.readResource({uri: RESOURCE_URI}));
    const absent = await client.callTool({name: TOOL_NAME,
      arguments: {request: tropicalFixture()}, _meta: syntheticMetadata});
    assert.equal(absent.isError, true);
    return 0;
  }
  const tool = selected[0];
  checkPilotPresentation(tool, RESOURCE_URI);
  assert.equal(tool.annotations.readOnlyHint, true);
  assert.equal(tool.outputSchema?.type, 'object');
  assert.equal(tool.outputSchema.additionalProperties, false);
  for (const field of ['status', 'model', 'a2ui', 'contextBinding', 'ordersEnabled'])
    assert.ok(tool.outputSchema.properties[field], 'Tropical output schema missing ' + field);
  assert.equal(typeof client.getToolOutputValidator(TOOL_NAME), 'function');
  const response = await fetch(base + '/mcp' + suffix, {method: 'POST', headers: {
    Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2024-11-05'
  }, body: JSON.stringify({jsonrpc: '2.0', id: 'tropical-synthetic-catalog', method: 'tools/list', params: {}})});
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
  assert.match(content.text, /id="jh-a2ui-tropical-root"/);
  assert.doesNotMatch(content.text, /JH_A2UI_(?:SCRIPT|STYLE)/);
  for (const privateValue of [ownerSubject, token, syntheticMetadata['openai/session']])
    assert.equal(content.text.includes(privateValue), false, 'Widget resource contains no user or session data');
  assert.deepEqual(content._meta.ui.csp.connectDomains, []);
  assert.deepEqual(content._meta['openai/widgetCSP'].connect_domains, []);
  const denied = await client.callTool({name: TOOL_NAME,
    arguments: {request: tropicalFixture()}, _meta: syntheticMetadata});
  assert.equal(denied.isError, true);
  assert.deepEqual(denied.structuredContent, failure('owner_authorization_required'));
  return 1;
}

export async function checkTropicalOwner({owner, tools, token, ownerSubject}) {
  assert.equal(tools.find(tool => tool.name === TOOL_NAME)?.outputSchema.type, 'object');
  assert.equal(typeof owner.getToolOutputValidator(TOOL_NAME), 'function');
  const request = tropicalFixture();
  const missing = await owner.callTool({name: TOOL_NAME, arguments: {request}, _meta: {}});
  assert.equal(missing.isError, true);
  assert.deepEqual(missing.structuredContent, failure('chat_session_required'));
  const result = await owner.callTool({name: TOOL_NAME, arguments: {request}, _meta: syntheticMetadata});
  checkPilotChatResult(result,TOOL_NAME);
  assert.notEqual(result.isError, true, JSON.stringify(result));
  const payload = result.structuredContent;
  assert.equal(payload.status, 'ready');
  assert.equal(payload.readOnly, true);
  assert.equal(payload.writesState, false);
  assert.equal(payload.dispatchesTools, false);
  assert.equal(payload.ordersEnabled, false);
  assert.equal(payload.model.selectedInstrumentId, request.selectedInstrumentId);
  assert.equal(payload.model.instruments.length, request.instruments.length);
  checkPilotSurface(payload);
  assert.match(payload.contextBinding, /^[a-f0-9]{64}$/);
  assert.ok(payload.model.taskId);
  assert.ok(payload.model.sourceRevision);
  for (const secret of [token, ownerSubject, syntheticMetadata['openai/session'], syntheticMetadata['openai/subject']])
    assert.equal(JSON.stringify(result).includes(secret), false, 'Private owner/session data must not reach the widget');
  const invalid = await owner.callTool({name: TOOL_NAME,
    arguments: {request: {...request, selectedInstrumentId: 'missing-synthetic-instrument'}}, _meta: syntheticMetadata});
  assert.equal(invalid.isError, true);
  assert.equal(invalid.structuredContent.readOnly, true);
  assert.equal(invalid.structuredContent.ordersEnabled, false);
  assert.notEqual(invalid.structuredContent.status, 'ready');
  const otherChat = await owner.callTool({name: TOOL_NAME, arguments: {request},
    _meta: {...syntheticMetadata, 'openai/session': 'synthetic-tropical-other-chat'}});
  assert.equal(otherChat.structuredContent.status, 'ready');
  assert.notEqual(otherChat.structuredContent.contextBinding, payload.contextBinding);
  assert.notEqual(otherChat.structuredContent.model.taskId, payload.model.taskId);
  return true;
}
