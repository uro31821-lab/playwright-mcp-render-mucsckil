import test from 'node:test';
import assert from 'node:assert/strict';
import {Script} from 'node:vm';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {z} from 'zod';
import {syntheticSession, syntheticMetadata} from '../fixtures.mjs';
import {choicesFixture} from './fixtures.mjs';
import {createChoicesOutputContract, createChoicesResolveOutputContract} from './output-schema.mjs';
import {registerChoicesA2uiTools, choicesPilotEnabled, getChoicesWidgetHtml,
  TOOL_NAME, RESOLVE_TOOL_NAME, RESOURCE_URI, PILOT_FLAG, ADAPTER_VERSION} from './bridge.mjs';

async function fixture(t, {enabled = true, session = syntheticSession, mutateResult} = {}) {
  const server = new McpServer({name: 'jh-choices-test', version: '0.1.0'}, {capabilities: {tools: {}}});
  server.registerTool('existing_read_tool', {inputSchema: {}}, () => ({content: [{type: 'text', text: 'unchanged'}]}));
  const registered = registerChoicesA2uiTools({z, server, session, env: enabled ? {[PILOT_FLAG]: '1'} : {},
    register: (name, options, handler) => server.registerTool(name, options, (args, extra) => {
      const result = handler(args, extra);
      return mutateResult ? mutateResult(result) : result;
    })});
  const client = new Client({name: 'jh-choices-client', version: '0.1.0'}, {capabilities: {}});
  const [a, b] = InMemoryTransport.createLinkedPair();
  t.after(async () => {await client.close(); await server.close();});
  await server.connect(a); await client.connect(b);
  const tools = (await client.listTools()).tools;
  const call = (request = choicesFixture(), meta = syntheticMetadata) =>
    client.callTool({name: TOOL_NAME, arguments: {request}, _meta: meta});
  const resolve = (request, selection, meta = syntheticMetadata) =>
    client.callTool({name: RESOLVE_TOOL_NAME, arguments: {request, selection}, _meta: meta});
  return {client, registered, tools, call, resolve};
}
const selectionFor = (payload, choiceId) => ({schema: 'jh.a2ui.choice-selection.v1',
  taskId: payload.model.taskId, sourceRevision: payload.model.sourceRevision, contextBinding: payload.contextBinding,
  choiceId, workflow: Object.fromEntries(['taskId', 'threadId', 'menuId', 'menuSourceRef', 'menuCreatedAt', 'conditionRevision', 'storeRevision']
    .map(key => [key, payload.model.workflow[key]]))});

test('choice tools default OFF without hiding the original catalog', async t => {
  const {client, tools, registered} = await fixture(t, {enabled: false});
  assert.equal(registered, false);
  assert.deepEqual(tools.map(x => x.name), ['existing_read_tool']);
  assert.equal(client.getServerCapabilities().resources, undefined);
  assert.equal(choicesPilotEnabled({JH_A2UI_REVENUE_PILOT: '1', JH_A2UI_OPS_PILOT: '1'}), false);
  assert.throws(() => choicesPilotEnabled({[PILOT_FLAG]: 'true'}), /A2UI_CHOICES_PILOT_FLAG_INVALID/);
});

test('SDK publishes separate presentation and read-only resolution with a code-only resource', async t => {
  const {client, tools} = await fixture(t);
  assert.deepEqual(tools.map(x => x.name), ['existing_read_tool', TOOL_NAME, RESOLVE_TOOL_NAME]);
  for (const tool of tools.slice(1)) {
    assert.equal(tool.outputSchema.type, 'object');
    assert.equal(tool.outputSchema.additionalProperties, false);
    assert.equal(typeof client.getToolOutputValidator(tool.name), 'function');
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.equal(tool._meta['openai/widgetAccessible'], false);
  }
  assert.equal(tools[1]._meta['openai/outputTemplate'], RESOURCE_URI);
  assert.equal(tools[2]._meta['openai/outputTemplate'], undefined);
  const content = (await client.readResource({uri: RESOURCE_URI})).contents[0];
  assert.equal(content.text, getChoicesWidgetHtml());
  assert.deepEqual(content._meta.ui.csp, {connectDomains: [], resourceDomains: []});
  assert.doesNotMatch(content.text, /JH_A2UI_(?:SCRIPT|STYLE)|<script[^>]+src\s*=/i);
  for (const privateValue of Object.values(syntheticMetadata)) assert.equal(content.text.includes(privateValue), false);
  const script = content.text.match(/<script type="module">([\s\S]*)<\/script>/)?.[1];
  assert.ok(script);
  assert.doesNotMatch(script, /^\s*(?:import\s|export\s)|\bimport\s*\(/m);
  new Script(script);
});

test('three domains keep assistant prose and source labels without copying opaque values into the output model', async t => {
  const {call} = await fixture(t);
  for (const [domain, label] of [['food', '먹비서'], ['shopping', '쇼핑비서'], ['reservation', '예약비서']]) {
    const request = choicesFixture(domain), before = structuredClone(request);
    request.task.menu.choices[0].value = {originalOnlyMarker: 'opaque-value-stays-at-source'};
    const result = await call(request);
    assert.notEqual(result.isError, true, JSON.stringify(result));
    const payload = result.structuredContent;
    assert.match(result.content[0].text, new RegExp('^🏴‍☠️ ' + label + ':'));
    assert.equal(payload.model.selectedChoiceId, null);
    assert.deepEqual(payload.model.choices.map(x => [x.id, x.label]), request.task.menu.choices.map(x => [x.id, x.label]));
    assert.equal(JSON.stringify(payload).includes('opaque-value-stays-at-source'), false);
    assert.equal(payload.authorizesExecution, false);
    assert.equal(payload.dispatchesTools, false);
    assert.deepEqual(request.source, before.source);
  }
});

test('receiver returns the current original value, rejects stale work and a different owner conversation', async t => {
  const {call, resolve} = await fixture(t);
  const request = choicesFixture('shopping'), before = structuredClone(request);
  const payload = (await call(request)).structuredContent;
  const selection = selectionFor(payload, request.task.menu.choices[0].id);
  const result = await resolve(request, selection);
  assert.notEqual(result.isError, true, JSON.stringify(result));
  assert.deepEqual(result.structuredContent.resolution.value, request.task.menu.choices[0].value);
  assert.equal(result.structuredContent.resolution.externalExecutionAllowed, false);
  assert.equal(result.structuredContent.writesState, false);
  assert.deepEqual(request, before);
  const changed = structuredClone(request); changed.task.conditionRevision++;
  assert.equal((await resolve(changed, selection)).isError, true);
  assert.equal((await resolve(request, selection, {...syntheticMetadata, 'openai/session': 'another-synthetic-chat'})).isError, true);
});

test('owner and current chat are required for presentation and resolution', async t => {
  const untrusted = await fixture(t, {session: () => null});
  assert.equal((await untrusted.call()).structuredContent.status, 'owner_authorization_required');
  const trusted = await fixture(t), request = choicesFixture();
  assert.equal((await trusted.call(request, {})).structuredContent.status, 'chat_session_required');
  const payload = (await trusted.call(request)).structuredContent;
  const selection = selectionFor(payload, request.task.menu.choices[0].id);
  assert.equal((await trusted.resolve(request, selection, {})).structuredContent.status, 'chat_session_required');
  assert.equal((await untrusted.resolve(request, selection)).structuredContent.status, 'owner_authorization_required');
});

test('complete output schemas and actual SDK validation reject corrupted success payloads', async t => {
  const {call, resolve} = await fixture(t), request = choicesFixture();
  const payload = (await call(request)).structuredContent;
  const output = createChoicesOutputContract(z, {adapterVersion: ADAPTER_VERSION});
  assert.doesNotThrow(() => output.validateReady(payload));
  const incomplete = structuredClone(payload); delete incomplete.model;
  assert.throws(() => output.validateReady(incomplete));
  const selection = selectionFor(payload, request.task.menu.choices[0].id);
  const resolved = (await resolve(request, selection)).structuredContent;
  const contract = createChoicesResolveOutputContract(z);
  assert.doesNotThrow(() => contract.validateResolved(resolved));
  const unsafe = structuredClone(resolved); unsafe.resolution.authorizesExecution = true;
  assert.throws(() => contract.validateResolved(unsafe));
  const malformed = await fixture(t, {mutateResult: result => {
    if (result.structuredContent?.status === 'ready') result.structuredContent.model.schema = 'unknown';
    return result;
  }});
  const rejected = await malformed.call();
  assert.equal(rejected.isError, true);
  assert.match(rejected.content[0].text, /Output validation error/);
});
