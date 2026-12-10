import test from 'node:test';
import assert from 'node:assert/strict';
import {Script} from 'node:vm';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {z} from 'zod';
import {syntheticSession, syntheticMetadata} from '../fixtures.mjs';
import {tropicalFixture} from './fixtures.mjs';
import {tropicalText} from './presentation.mjs';
import {createTropicalOutputContract} from './output-schema.mjs';
import {registerTropicalA2uiTools, tropicalPilotEnabled, getTropicalWidgetHtml,
  TOOL_NAME, RESOURCE_URI, LEGACY_RESOURCE_URI, RESOURCE_MIME, PILOT_FLAG, ADAPTER_VERSION} from './bridge.mjs';

function variants(schema, root) {
  assert.ok(schema && typeof schema === 'object');
  if (schema.$ref) {
    assert.match(schema.$ref, /^#\//);
    return variants(schema.$ref.slice(2).split('/').reduce((node, key) =>
      node[key.replace(/~1/g, '/').replace(/~0/g, '~')], root), root);
  }
  return schema.anyOf || schema.oneOf
    ? (schema.anyOf ?? schema.oneOf).flatMap(value => variants(value, root)) : [schema];
}
const props = (schema, root) => {
  const object = variants(schema, root).find(value => value.type === 'object');
  assert.ok(object?.properties, 'Model-visible nested object must have concrete fields');
  return object.properties;
};
const items = (schema, root) => {
  const array = variants(schema, root).find(value => value.type === 'array');
  assert.ok(array?.items, 'Model-visible array items must be concrete');
  return array.items;
};
async function fixture(t, {enabled = true, session = syntheticSession, mutateResult} = {}) {
  const server = new McpServer({name: 'jh-tropical-isolated-test', version: '0.1.0'}, {capabilities: {tools: {}}});
  server.registerTool('existing_read_tool', {inputSchema: {}}, () => ({content: [{type: 'text', text: 'unchanged'}]}));
  const registered = registerTropicalA2uiTools({z, server, session, env: enabled ? {[PILOT_FLAG]: '1'} : {},
    register: (name, options, handler) => server.registerTool(name, {...options,
      _meta: {...options._meta, securitySchemes: [{type: 'oauth2', scopes: ['jh.secure']}]}
    }, (args, extra) => {
      const result = handler(args, extra);
      return mutateResult ? mutateResult(result) : result;
    })});
  const client = new Client({name: 'jh-tropical-isolated-client', version: '0.1.0'}, {capabilities: {}});
  const [a, b] = InMemoryTransport.createLinkedPair();
  t.after(async () => {await client.close(); await server.close();});
  await server.connect(a); await client.connect(b);
  // Populate the real client's output-validator cache before all calls.
  const tools = (await client.listTools()).tools;
  const call = (request = tropicalFixture(), meta = syntheticMetadata) =>
    client.callTool({name: TOOL_NAME, arguments: {request}, _meta: meta});
  return {server, client, registered, tools, call};
}

test('tropical pilot defaults off and leaves existing tools and resources unchanged', async t => {
  const {client, tools, registered} = await fixture(t, {enabled: false});
  assert.equal(registered, false);
  assert.deepEqual(tools.map(tool => tool.name), ['existing_read_tool']);
  assert.equal(client.getServerCapabilities().resources, undefined);
  assert.equal((await client.callTool({name: 'existing_read_tool', arguments: {}})).content[0].text, 'unchanged');
  assert.equal(tropicalPilotEnabled({[PILOT_FLAG]: '0'}), false);
  assert.equal(tropicalPilotEnabled({JH_A2UI_REVENUE_PILOT: '1'}), false);
  assert.throws(() => tropicalPilotEnabled({[PILOT_FLAG]: 'true'}), /A2UI_TROPICAL_PILOT_FLAG_INVALID/);
});

test('SDK advertises independent UI metadata and concrete input/output objects', async t => {
  const {tools, client} = await fixture(t);
  assert.deepEqual(tools.map(tool => tool.name), ['existing_read_tool', TOOL_NAME]);
  const tool = tools[1];
  assert.equal(tool._meta.ui.resourceUri, RESOURCE_URI);
  assert.equal(tool._meta['openai/outputTemplate'], RESOURCE_URI);
  assert.deepEqual(tool._meta.ui.visibility, ['model']);
  assert.equal(tool._meta['openai/widgetAccessible'], false);
  assert.deepEqual(tool.annotations, {readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true});
  assert.deepEqual(tool._meta.securitySchemes, [{type: 'oauth2', scopes: ['jh.secure']}]);
  const input = props(tool.inputSchema.properties.request, tool.inputSchema);
  for (const key of ['asOf', 'selectedInstrumentId', 'instruments']) assert.ok(input[key]);
  for (const key of ['taskId', 'sourceRevision', 'bindingKey', 'sessionId']) assert.equal(input[key], undefined);
  const output = tool.outputSchema;
  assert.equal(output.type, 'object'); assert.equal(output.additionalProperties, false);
  assert.deepEqual(new Set(output.required), new Set(['status', 'readOnly', 'writesState', 'dispatchesTools', 'ordersEnabled']));
  const model = props(output.properties.model, output);
  const instrument = props(items(model.instruments, output), output);
  for (const key of ['quote', 'metrics', 'series', 'alignment', 'profit', 'execution', 'sources']) assert.ok(instrument[key]);
  const metric = props(items(instrument.metrics, output), output);
  assert(variants(metric.value, output).some(value => value.type === 'string'));
  assert(!variants(metric.value, output).some(value => value.type === 'number'));
  const envelope = props(items(output.properties.a2ui, output), output);
  const surface = props(envelope.createSurface, output);
  assert.equal(variants(items(surface.components, output), output).length, 11);
  assert.ok(props(surface.dataModel, output).selectedInstrumentId);
  assert.deepEqual((await client.listResources()).resources.map(resource => resource.uri), [RESOURCE_URI, LEGACY_RESOURCE_URI]);
});

test('independent resource bundles real host code without external modules or shared auto-mount', async t => {
  const {client} = await fixture(t);
  const {contents} = await client.readResource({uri: RESOURCE_URI});
  assert.equal(contents.length, 1);
  const resource = contents[0];
  assert.equal(resource.uri, RESOURCE_URI); assert.equal(resource.mimeType, RESOURCE_MIME);
  assert.equal(resource.text, getTropicalWidgetHtml());
  assert.match(resource.text, /<!doctype html>/i);
  assert.match(resource.text, /id="jh-a2ui-tropical-root"/);
  assert.doesNotMatch(resource.text, /id="jh-a2ui-root"|<!-- JH_A2UI_(?:STYLE|SCRIPT) -->|<script[^>]+\bsrc=/i);
  assert.doesNotMatch(resource.text, /example\.invalid\/jh-a2ui\/synthetic\/tropical/);
  const scripts = [...resource.text.matchAll(/<script type="module">([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 1);
  assert.doesNotMatch(scripts[0][1], /^\s*(?:import\s|export\s)|\bimport\s*\(/m);
  assert.doesNotThrow(() => new Script(scripts[0][1]), 'Bundled lexical scopes must form valid JavaScript');
  assert.match(scripts[0][1], /name:\s*['"]jh-a2ui-tropical['"]/);
  assert.deepEqual(resource._meta.ui.csp, {connectDomains: [], resourceDomains: []});
  assert.equal(resource._meta.ui.prefersBorder, false);
  assert.equal(resource._meta['openai/widgetPrefersBorder'], false);
  const legacy = (await client.readResource({uri: LEGACY_RESOURCE_URI})).contents[0];
  assert.equal(legacy.uri, LEGACY_RESOURCE_URI); assert.equal(legacy.mimeType, RESOURCE_MIME);
  assert.equal(legacy.text, resource.text);
});

test('authorized SDK result preserves exact values, source evidence and non-execution states', async t => {
  const {call} = await fixture(t);
  const request = tropicalFixture(), before = structuredClone(request), result = await call(request);
  assert.notEqual(result.isError, true, JSON.stringify(result));
  assert.ok(result.content[0].text.startsWith('🏴‍☠️ 열비서: '));
  const output = result.structuredContent;
  assert.equal(output.status, 'ready'); assert.equal(output.ordersEnabled, false);
  assert.equal(output.writesState, false); assert.equal(output.dispatchesTools, false);
  assert.equal(output.model.ordersEnabled, false); assert.equal(output.model.readOnly, true);
  const selected = output.model.instruments.find(row => row.id === output.model.selectedInstrumentId);
  assert.equal(selected.quote.value, '120000');
  assert.equal(selected.profit.status, 'signal');
  assert.equal(selected.execution.status, 'owner_reported');
  assert.equal(selected.execution.events[0].state, 'partial');
  assert.equal(selected.profit.theoreticalQuantity, '15');
  assert.equal(result.content[0].text, tropicalText(output.model));
  for (const source of selected.sources) assert.ok(result.content[0].text.includes(source.ref));
  assert.deepEqual(request, before);
  for (const privateValue of [syntheticSession().owner, syntheticSession().client,
    syntheticSession().notebookGrant, syntheticMetadata['openai/session'], syntheticMetadata['openai/subject']])
    assert.ok(!JSON.stringify(result).includes(privateValue));
});

test('server-owned task/source binding is stable across selection and isolates conversations', async t => {
  const {call} = await fixture(t);
  const request = tropicalFixture();
  const first = (await call(request)).structuredContent;
  const repeat = (await call(structuredClone(request))).structuredContent;
  assert.deepEqual(first.model, repeat.model); assert.equal(first.contextBinding, repeat.contextBinding);
  const changedSelection = structuredClone(request); changedSelection.selectedInstrumentId = request.instruments[0].id;
  const selected = (await call(changedSelection)).structuredContent;
  assert.equal(selected.model.selectedInstrumentId, changedSelection.selectedInstrumentId);
  assert.equal(selected.model.taskId, first.model.taskId); assert.equal(selected.model.sourceRevision, first.model.sourceRevision);
  const other = (await call(request, {...syntheticMetadata, 'openai/session': 'different-tropical-chat'})).structuredContent;
  assert.notEqual(other.model.taskId, first.model.taskId); assert.notEqual(other.contextBinding, first.contextBinding);
  assert.equal(other.model.sourceRevision, first.model.sourceRevision);
  const spoof = await call({...request, bindingKey: 'caller-binding', taskId: 'caller-task'});
  assert.equal(spoof.isError, true); assert.equal(spoof.structuredContent?.model, undefined);
});

test('actual SDK accepts structured authorization and domain errors without exposing a ready payload', async t => {
  const unauthorized = await fixture(t, {session: () => null});
  const ownerError = await unauthorized.call();
  assert.equal(ownerError.isError, true); assert.equal(ownerError.structuredContent.status, 'owner_authorization_required');
  const authorized = await fixture(t);
  const chatError = await authorized.call(tropicalFixture(), {});
  assert.equal(chatError.isError, true); assert.equal(chatError.structuredContent.status, 'chat_session_required');
  const mismatch = tropicalFixture(); mismatch.instruments[0].quote.instrumentId = 'OTHER';
  const domainError = await authorized.call(mismatch);
  assert.equal(domainError.isError, true);
  assert.match(domainError.structuredContent.status, /^A2UI_TROPICAL_/);
  for (const error of [ownerError, chatError, domainError]) {
    assert.equal(error.structuredContent.ordersEnabled, false);
    for (const key of ['model', 'a2ui', 'contextBinding', 'provenance']) assert.equal(error.structuredContent[key], undefined);
  }
});

test('complete-ready validation and actual SDK output validation reject incomplete or coerced results', async t => {
  const {call} = await fixture(t);
  const output = (await call()).structuredContent;
  const contract = createTropicalOutputContract(z, {adapterVersion: ADAPTER_VERSION});
  assert.ok(contract.schema instanceof z.ZodObject);
  assert.deepEqual(contract.validateReady(output), output);
  for (const key of ['model', 'a2ui', 'contextBinding', 'provenance']) {
    const missing = structuredClone(output); delete missing[key];
    assert.throws(() => contract.validateReady(missing));
  }
  const wrongSource = structuredClone(output); wrongSource.provenance.sourceRevision = 'another-source';
  assert.throws(() => contract.validateReady(wrongSource), /A2UI_TROPICAL_OUTPUT_SOURCE_MISMATCH/);
  const bad = await fixture(t, {mutateResult: result => {
    if (result.structuredContent.status === 'ready') result.structuredContent.model.instruments[0].metrics[0].value = 120000;
    return result;
  }});
  const rejected = await bad.call();
  assert.equal(rejected.isError, true);
  assert.match(rejected.content[0].text, /Output validation error/);
});
