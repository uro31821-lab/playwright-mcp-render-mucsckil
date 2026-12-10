import test from 'node:test';
import assert from 'node:assert/strict';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {CallToolResultSchema} from '@modelcontextprotocol/sdk/types.js';
import {z} from 'zod';
import {registerA2uiTools, createRevenueToolHandler, a2uiPilotEnabled, getRevenueWidgetHtml,
  ADAPTER_VERSION, TOOL_NAME, RESOURCE_URI, SEA_RESOURCE_URI, LEGACY_RESOURCE_URI, RESOURCE_MIME} from './bridge.mjs';
import {createRevenueOutputContract} from './output-schema.mjs';
import {revenueFixture, syntheticSession, syntheticMetadata} from './fixtures.mjs';
import {buildRevenueModel} from './revenue-model.mjs';
import {chatMonthCalendar} from './vendor/revenue-v466.mjs';
import {composePeer} from '../ordinary-peer/peer-release.mjs';

const calendarSource = () => ({kind: 'calendar_source', calendar: revenueFixture().periods[0].calendar});

// Inspect what the real SDK sends to the model, including JSON Schema references
// created for reused calendar/workday schemas, rather than private Zod internals.
function schemaVariants(schema, root) {
  assert.ok(schema && typeof schema === 'object', 'Expected a visible JSON Schema');
  if (schema.$ref) {
    assert.match(schema.$ref, /^#\//);
    const target = schema.$ref.slice(2).split('/').reduce((node, part) =>
      node?.[part.replace(/~1/g, '/').replace(/~0/g, '~')], root);
    return schemaVariants(target, root);
  }
  const alternatives = schema.anyOf ?? schema.oneOf;
  return alternatives ? alternatives.flatMap(option => schemaVariants(option, root)) : [schema];
}
function objectProperties(schema, root, fields) {
  const object = schemaVariants(schema, root).find(option => option.type === 'object');
  assert.ok(object?.properties, 'Nested object fields must be visible to the model');
  for (const field of fields) assert.ok(object.properties[field], 'Missing model-visible field: ' + field);
  return object.properties;
}
function arrayItems(schema, root) {
  const array = schemaVariants(schema, root).find(option => option.type === 'array');
  assert.ok(array?.items, 'Array items must have a visible schema');
  return array.items;
}
const declares = (schema, root, value) => schemaVariants(schema, root)
  .some(option => option.const === value || option.enum?.includes(value));

async function mcpFixture(t, {enabled = true, session = syntheticSession} = {}) {
  const server = new McpServer({name: 'jh-a2ui-isolated-test', version: '0.1.0'}, {capabilities: {tools: {}}});
  server.registerTool('existing_read_tool', {inputSchema: {}}, () => ({content: [{type: 'text', text: 'unchanged'}]}));
  const registered = registerA2uiTools({z, server, session, env: enabled ? {JH_A2UI_REVENUE_PILOT: '1'} : {},
    register: (name, options, handler) => server.registerTool(name, {...options,
      _meta: {...options._meta, securitySchemes: [{type: 'oauth2', scopes: ['jh.secure']}]}}
    , handler)});
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({name: 'jh-a2ui-isolated-client', version: '0.1.0'}, {capabilities: {}});
  t.after(async () => {await client.close(); await server.close();});
  await server.connect(a); await client.connect(b);
  // The SDK caches output validators on tools/list. Every call below must use
  // the published output contract, including calls that return isError.
  await client.listTools();
  const call = (request = revenueFixture(), meta = syntheticMetadata) =>
    client.callTool({name: TOOL_NAME, arguments: {request}, _meta: meta});
  return {server, client, call, registered};
}

test('pilot is off by default and does not register a tool or UI resource', async t => {
  const {registered, client} = await mcpFixture(t, {enabled: false});
  assert.equal(registered, false);
  assert.deepEqual((await client.listTools()).tools.map(t => t.name), ['existing_read_tool']);
  assert.equal(client.getServerCapabilities().resources, undefined);
  assert.equal((await client.callTool({name: 'existing_read_tool', arguments: {}})).content[0].text, 'unchanged');
  assert.equal(a2uiPilotEnabled({JH_A2UI_REVENUE_PILOT: '0'}), false);
  assert.throws(() => a2uiPilotEnabled({JH_A2UI_REVENUE_PILOT: 'yes'}), /A2UI_PILOT_FLAG_INVALID/);
});

test('real MCP catalog carries standard UI metadata, OAuth and truthful annotations', async t => {
  const {client} = await mcpFixture(t);
  const tools = (await client.listTools()).tools;
  assert.deepEqual(tools.map(t => t.name), ['existing_read_tool', TOOL_NAME]);
  const tool = tools[1];
  assert.equal(tool._meta.ui.resourceUri, RESOURCE_URI);
  assert.deepEqual(tool._meta.ui.visibility, ['model']);
  assert.deepEqual(tool._meta.securitySchemes, [{type: 'oauth2', scopes: ['jh.secure']}]);
  assert.deepEqual(tool.annotations, {readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true});
  const schema = tool.inputSchema;
  const requests = schemaVariants(schema.properties.request, schema);
  const canonical = requests.find(option => option.properties?.periods);
  const source = requests.find(option => option.properties?.kind && declares(option.properties.kind, schema, 'calendar_source'));
  assert.ok(canonical && source, 'Both existing canonical and calendar_source requests must be exposed');
  const periods = schemaVariants(canonical.properties.periods.items, schema);
  const current = periods.find(option => declares(option.properties.kind, schema, 'current'));
  const closed = periods.find(option => declares(option.properties.kind, schema, 'closed'));
  assert.ok(current && closed, 'Periods must expose current and closed object fields');
  objectProperties(closed, schema, ['month', 'amount', 'actualWorkdays', 'sourceRef', 'priorYearLookup']);
  for (const calendar of [current.properties.calendar, source.properties.calendar]) {
    const fields = objectProperties(calendar, schema, ['mode', 'date', 'through', 'clinicRef', 'basisRef',
      'cumulativeRevenue', 'sourceRef', 'closures', 'ownerDays', 'holidays', 'priorYearLookup']);
    assert.ok(declares(fields.mode, schema, 'chat_month_calendar'));
    assert.ok(schemaVariants(fields.cumulativeRevenue, schema).some(option => ['number', 'integer'].includes(option.type)));
    objectProperties(fields.ownerDays, schema, ['confirmed', 'date', 'actualWorkdays', 'totalWorkdays', 'sourceRef']);
    objectProperties(fields.holidays, schema, ['dates', 'sourceUrl']);
    const lookups = schemaVariants(fields.priorYearLookup, schema).filter(option => option.properties);
    assert.ok(lookups.some(option => declares(option.properties.status, schema, 'not_checked')));
    const read = lookups.find(option => declares(option.properties.status, schema, 'read'));
    assert.ok(read, 'Read-source records must have a visible schema');
    objectProperties(read.properties.records.items, schema, ['month', 'clinicRef', 'basisRef', 'currency', 'kind', 'amount', 'sourceRef']);
  }
  assert.equal(source.additionalProperties, false);
  for (const key of ['taskId', 'sourceRevision', 'bindingKey', 'sessionId']) assert.equal(source.properties[key], undefined);
  const output = tool.outputSchema;
  assert.equal(output?.type, 'object', 'The actual A2UI registration must publish outputSchema');
  assert.equal(output.additionalProperties, false);
  assert.deepEqual(new Set(output.required), new Set(['status', 'readOnly', 'writesState', 'dispatchesTools']));
  const fields = objectProperties(output, output, ['status', 'readOnly', 'writesState', 'dispatchesTools',
    'model', 'a2ui', 'contextBinding', 'provenance']);
  const model = objectProperties(fields.model, output, ['schema', 'taskId', 'sourceRevision', 'asOf',
    'selectedPeriod', 'periods', 'readOnly']);
  for (const period of schemaVariants(arrayItems(model.periods, output), output)) {
    const detail = objectProperties(period, output, ['id', 'kind', 'status', 'metrics', 'comparison', 'sources', 'notes']);
    objectProperties(arrayItems(detail.metrics, output), output, ['id', 'label', 'value', 'unit', 'kind']);
    objectProperties(detail.comparison, output, ['status', 'month', 'actual', 'changeRate', 'basis']);
    objectProperties(arrayItems(detail.sources, output), output, ['ref', 'label']);
  }
  const envelope = objectProperties(arrayItems(fields.a2ui, output), output, ['version', 'createSurface']);
  const surface = objectProperties(envelope.createSurface, output, ['surfaceId', 'catalogId', 'sendDataModel', 'components', 'dataModel']);
  const components = schemaVariants(arrayItems(surface.components, output), output);
  for (const name of ['Text', 'Button', 'RevenueMetrics', 'RevenueChart', 'RevenueTable', 'SourceLinks'])
    assert.ok(components.some(component => declares(component.properties.component, output, name)));
  objectProperties(surface.dataModel, output, ['taskId', 'sourceRevision', 'selectedPeriod', 'periods', 'selected']);
  const provenance = objectProperties(fields.provenance, output, ['calculator', 'renderer', 'adapter', 'protocol', 'sourceRevision']);
  assert.ok(declares(provenance.adapter, output, 'jh-a2ui-revenue-adapter@' + ADAPTER_VERSION));
  assert.equal(typeof client.getToolOutputValidator(TOOL_NAME), 'function');
  assert.equal((await client.listResources()).resources[0].mimeType, RESOURCE_MIME);
  assert.ok(client.getServerCapabilities().resources);
});

test('real MCP resource is self contained, has no financial input and forbids external domains', async t => {
  const {client} = await mcpFixture(t);
  const {contents} = await client.readResource({uri: RESOURCE_URI});
  assert.equal(contents[0].uri, RESOURCE_URI);
  assert.equal(contents[0].mimeType, RESOURCE_MIME);
  assert.match(contents[0].text, /<html[^>]+lang="ko"/i);
  assert.match(contents[0].text, /<script type="module">/);
  assert.doesNotMatch(contents[0].text, /<!-- JH_A2UI_(?:STYLE|SCRIPT) -->/);
  assert.doesNotMatch(contents[0].text, /synthetic-a2ui-pilot|12000000|api[_-]?key/i);
  assert.deepEqual(contents[0]._meta.ui.csp, {connectDomains: [], resourceDomains: []});
  assert.equal(contents[0]._meta.ui.prefersBorder, false);
  assert.equal(contents[0]._meta['openai/widgetPrefersBorder'], false);
  assert.equal(contents[0].text, getRevenueWidgetHtml());
  // Cached descriptors may still request the previous style URI. It must keep
  // serving the same current resource under the URI that was actually requested.
  for (const uri of [SEA_RESOURCE_URI, LEGACY_RESOURCE_URI]) {
    const legacy = await client.readResource({uri});
    assert.equal(legacy.contents[0].uri, uri);
    assert.equal(legacy.contents[0].mimeType, RESOURCE_MIME);
    assert.equal(legacy.contents[0].text, contents[0].text);
  }
});

test('real MCP call uses legacy results and returns same-source A2UI plus text fallback', async t => {
  const {call} = await mcpFixture(t);
  const request = revenueFixture(), before = structuredClone(request);
  const result = await call(request);
  assert.equal(CallToolResultSchema.safeParse(result).success, true);
  assert.notEqual(result.isError, true);
  assert.ok(result.content[0].text.startsWith('🏴‍☠️ 매출비서: '));
  assert.deepEqual(result.structuredContent.model, buildRevenueModel(request));
  assert.equal(result.structuredContent.a2ui[0].version, '1.0');
  assert.ok(result.structuredContent.a2ui[0].createSurface);
  assert.match(result.content[0].text, /44,000,000원 \(추정\)/);
  assert.match(result.content[0].text, /1\. 2026년 12월 \(현재 선택\)/);
  assert.equal(result.structuredContent.writesState, false);
  assert.equal(result.structuredContent.dispatchesTools, false);
  assert.deepEqual(request, before);
});

test('real MCP calendar source needs no caller IDs and matches the existing calculator and canonical period', async t => {
  const {call} = await mcpFixture(t);
  const request = calendarSource(), before = structuredClone(request);
  const result = await call(request);
  assert.notEqual(result.isError, true, JSON.stringify(result));
  assert.equal(CallToolResultSchema.safeParse(result).success, true);
  const model = result.structuredContent.model;
  assert.equal(result.structuredContent.status, 'ready');
  assert.equal(model.selectedPeriod, '2026-12');
  assert.equal(model.asOf, request.calendar.date);
  assert.equal(model.periods.length, 1);
  assert.deepEqual(model.periods[0], buildRevenueModel(revenueFixture()).periods[0]);
  const legacy = chatMonthCalendar(request.calendar);
  const metric = id => model.periods[0].metrics.find(row => row.id === id).value;
  assert.equal(metric('revenue'), legacy.cumulativeRevenue);
  assert.equal(metric('dailyAverage'), legacy.dailyAverage);
  assert.equal(metric('monthForecast'), legacy.monthForecast);
  assert.equal(metric('priorYearRevenue'), legacy.priorYear.actual);
  assert.equal(metric('yearOnYear'), legacy.priorYear.changeRate * 100);
  assert.match(result.content[0].text, /44,000,000원 \(추정\)/);
  assert.equal(result.structuredContent.a2ui.length, 1);
  assert.equal(result.structuredContent.writesState, false);
  assert.equal(result.structuredContent.dispatchesTools, false);
  assert.deepEqual(request, before);

  const unchecked = calendarSource(); unchecked.calendar.priorYearLookup = {status: 'not_checked'};
  const pending = await call(unchecked);
  assert.notEqual(pending.isError, true, JSON.stringify(pending));
  assert.equal(pending.structuredContent.status, 'ready');
  assert.equal(pending.structuredContent.model.periods[0].comparison.status, 'not_checked');
  assert.equal(pending.structuredContent.model.periods[0].comparison.actual, null);
  assert.equal(pending.structuredContent.model.periods[0].comparison.changeRate, null);
  assert.ok(pending.structuredContent.a2ui[0].createSurface);
  assert.match(pending.content[0].text, /전년 자료 없음 · 아직 조회하지 않음/);
});

test('calendar source IDs are stable for the same source and bound to the validated chat session', async t => {
  const {call} = await mcpFixture(t);
  const request = calendarSource();
  assert.deepEqual(Object.keys(request).sort(), ['calendar', 'kind']);
  const first = await call(request), repeat = await call(structuredClone(request));
  assert.notEqual(first.isError, true, JSON.stringify(first));
  assert.notEqual(repeat.isError, true, JSON.stringify(repeat));
  const a = first.structuredContent, b = repeat.structuredContent;
  assert.ok(a.model.taskId && a.model.sourceRevision);
  assert.deepEqual(a.model, b.model);
  assert.equal(a.contextBinding, b.contextBinding);
  const other = await call(structuredClone(request), {...syntheticMetadata, 'openai/session': 'different-calendar-chat'});
  assert.notEqual(other.isError, true, JSON.stringify(other));
  const c = other.structuredContent;
  assert.notEqual(c.model.taskId, a.model.taskId);
  assert.notEqual(c.contextBinding, a.contextBinding);
  // The source revision describes the same observed input, while task identity
  // isolates conversations. Neither identifier reveals the private binding.
  assert.equal(c.model.sourceRevision, a.model.sourceRevision);
  assert.deepEqual(c.model.periods, a.model.periods);
  for (const identity of [syntheticSession().owner, syntheticSession().notebookGrant, syntheticMetadata['openai/session']])
    assert.ok(!JSON.stringify(first).includes(identity));
  const spoofed = await call({...request, taskId: 'caller-task', sourceRevision: 'caller-revision', bindingKey: 'caller-session'});
  assert.equal(spoofed.isError, true);
  assert.equal(spoofed.structuredContent?.model, undefined);
});

test('real MCP preserves compatible goal, prior-workday and uncertainty inputs without promoting a forecast', async t => {
  const {call} = await mcpFixture(t);
  for (const input of [revenueFixture(), calendarSource()]) {
    const baseline = await call(input);
    assert.notEqual(baseline.isError, true, JSON.stringify(baseline));
    const enriched = structuredClone(input);
    const calendar = enriched.kind === 'calendar_source' ? enriched.calendar : enriched.periods[0].calendar;
    calendar.goal = {month: '2026-12', currency: 'KRW', amount: 50000000, status: 'owner_confirmed',
      clinicRef: calendar.clinicRef, basisRef: calendar.basisRef,
      targetRef: 'synthetic-goal-v1', sourceRef: 'synthetic-goal-source'};
    const prior = calendar.priorYearLookup.records[0];
    prior.actualWorkdays = 20;
    const unchanged = await call(enriched);
    assert.notEqual(unchanged.isError, true, JSON.stringify(unchanged));
    // Goal and prior workday facts do not participate in this screen's amounts
    // or its projected source revision, for either input route.
    assert.deepEqual(unchanged.structuredContent.model, baseline.structuredContent.model);
    for (const row of [calendar, prior, ...(enriched.periods ? [enriched.periods[0]] : [])]) {
      for (const flag of ['partial', 'hypothetical', 'corrected']) row[flag] = false;
    }
    prior.kind = 'forecast'; prior.amount = 100 / 3;
    const before = structuredClone(enriched), unconfirmed = await call(enriched);
    assert.notEqual(unconfirmed.isError, true, JSON.stringify(unconfirmed));
    assert.equal(unconfirmed.structuredContent.status, 'ready');
    const current = unconfirmed.structuredContent.model.periods[0];
    assert.equal(current.comparison.status, 'final_total_unconfirmed');
    assert.equal(current.comparison.actual, null);
    assert.equal(current.comparison.changeRate, null);
    assert.equal(current.metrics.find(metric => metric.id === 'monthForecast').value, 44000000);
    assert.equal(current.metrics.find(metric => metric.id === 'priorYearRevenue').value, null);
    assert.deepEqual(enriched, before);
  }
  for (const flag of ['confirmed', 'complete']) {
    const input = calendarSource(); input.calendar[flag] = false;
    const refused = await call(input);
    assert.equal(refused.isError, true);
    assert.equal(refused.structuredContent.status, 'A2UI_REVENUE_ACTUAL_REQUIRED');
    assert.equal(refused.structuredContent.model, undefined);
  }
});

test('the ready guard and real SDK output validator reject malformed successful results', async t => {
  const {server, client, call} = await mcpFixture(t);
  const valid = await call();
  assert.notEqual(valid.isError, true, JSON.stringify(valid));
  const contract = createRevenueOutputContract(z, {adapterVersion: ADAPTER_VERSION});
  let readyChecks = 0;
  const guarded = createRevenueToolHandler({session: syntheticSession, validateReady: value => {
    readyChecks++;
    const missing = {...value}; delete missing.model;
    return contract.validateReady(missing);
  }});
  server.registerTool('synthetic_a2ui_malformed_output', {
    inputSchema: {mode: z.enum(['missing_ready_payload', 'invalid_metric_type'])}, outputSchema: contract.schema
  }, ({mode}) => {
    if (mode === 'missing_ready_payload') return guarded({request: revenueFixture()}, {_meta: syntheticMetadata});
    const malformed = structuredClone(valid);
    malformed.structuredContent.model.periods[0].metrics[0].value = '12000000';
    return malformed;
  });
  await client.listTools();
  const incomplete = await client.callTool({name: 'synthetic_a2ui_malformed_output', arguments: {mode: 'missing_ready_payload'}});
  assert.equal(readyChecks, 1);
  assert.equal(incomplete.isError, true);
  assert.deepEqual(incomplete.structuredContent, {status: 'invalid_revenue_request',
    readOnly: true, writesState: false, dispatchesTools: false});
  const invalid = await client.callTool({name: 'synthetic_a2ui_malformed_output', arguments: {mode: 'invalid_metric_type'}});
  assert.equal(invalid.isError, true);
  assert.equal(invalid.structuredContent, undefined);
  assert.match(invalid.content[0].text, /Output validation error/);
});

test('a selected previous month remains selected in text and never masquerades as a forecast', async t => {
  const {call} = await mcpFixture(t);
  const request = revenueFixture(); request.selectedPeriod = '2026-11';
  const result = await call(request);
  assert.equal(result.structuredContent.model.selectedPeriod, '2026-11');
  assert.match(result.content[0].text, /42,000,000원/);
  assert.match(result.content[0].text, /2\. 2026년 11월 \(현재 선택\)/);
  assert.doesNotMatch(result.content[0].text, /44,000,000|\(추정\)/);
  assert.match(result.content[0].text, /전년 자료 없음/);
});

test('repeated calls have no side effects and scopes never share the same binding', async t => {
  const {call} = await mcpFixture(t);
  const first = await call(), duplicate = await call();
  assert.deepEqual(first.structuredContent.model, duplicate.structuredContent.model);
  assert.equal(first.structuredContent.contextBinding, duplicate.structuredContent.contextBinding);
  assert.deepEqual(first.content, duplicate.content);
  // Every new A2UI surface has a lifetime-unique id; repeated read results stay identical.
  assert.notEqual(first.structuredContent.a2ui[0].createSurface.surfaceId,
    duplicate.structuredContent.a2ui[0].createSurface.surfaceId);
  const another = await call(revenueFixture(), {...syntheticMetadata, 'openai/session': 'different-chat'});
  assert.notEqual(first.structuredContent.contextBinding, another.structuredContent.contextBinding);
  for (const identity of [syntheticSession().owner, syntheticSession().notebookGrant, syntheticMetadata['openai/session']])
    assert.ok(!JSON.stringify(first).includes(identity));
});

test('missing owner claims and absent real host session fail before calculating private data', async t => {
  const unauthorized = await mcpFixture(t, {session: () => null});
  const authorized = await mcpFixture(t);
  for (const request of [revenueFixture(), calendarSource()]) {
    const a = await unauthorized.call(request);
    assert.equal(a.isError, true);
    assert.deepEqual(a.structuredContent, {status: 'owner_authorization_required',
      readOnly: true, writesState: false, dispatchesTools: false});
    const b = await authorized.call(request, {});
    assert.equal(b.isError, true);
    assert.deepEqual(b.structuredContent, {status: 'chat_session_required',
      readOnly: true, writesState: false, dispatchesTools: false});
  }
  const request = {...revenueFixture(), sessionId: 'caller-asserted-session'};
  assert.equal((await authorized.call(request, {})).isError, true);
});

test('invalid inputs return a bounded explanation without echoing input or performing work', async t => {
  const {call} = await mcpFixture(t);
  const request = revenueFixture(); request.periods[0].calendar.through = '2026-12-09';
  const result = await call(request);
  assert.equal(result.isError, true);
  assert.deepEqual(result.structuredContent, {status: 'A2UI_REVENUE_CUTOFF_MISMATCH',
    readOnly: true, writesState: false, dispatchesTools: false});
  const direct = createRevenueToolHandler({session: syntheticSession});
  const huge = revenueFixture(); huge.periods[0].label = 'x'.repeat(100000);
  assert.equal(direct({request: huge}, {_meta: syntheticMetadata}).structuredContent.status, 'invalid_revenue_request');
});

test('the existing runtime composition connects A2UI to owner session and preserves prior registrations', () => {
  // The exact composition function used by the published host is exercised; no live listener or owner setup is started.
  // Include the original authenticated job anchors now required by the passive
  // device observer. The generated-owner HTTP suite exercises the full host.
  const base = [
    '  jobs.set(id,j);',
    'if(!eqHex56(mac,hmac56(a.secret,"complete|"+sid+"|"+j.id+"|"+dev+"|"+nonce+"|"+exp+"|"+rd)))return;',
    'durableNativeHooks56?.acceptedCompletion(j,body.result);',
    '    j.status="complete";j.result=body.result;j.completedAt=new Date().toISOString();',
    '    for(const k of ["secureMac","secureNonce","securePayloadDigest"])delete j[k];',
    'function createMcp(){', '  jhAudioHost56.register({z,registerOAuthTool});', '}',
    'const server=createMcp();', '  const url=new URL(req.url||"/","http://localhost");',
    '    const html=\'<!doctype html><meta charset="utf-8">\';',
    '    const code="ac56_"+token56(24);', 'oauthCodes56.set(code,{clientId:p.client_id,more:true});',
    'function oauthTokenResponse56(){',
    'oauthAccess56.set(sha56("oauth-access|"+access),{expiresAt:now+1});',
    'oauthRefresh56.set(sha56("oauth-refresh|"+refresh),{expiresAt:now+1});', '}',
    '    res.writeHead(302,{"location":dest.toString(),"cache-control":"no-store"}).end();return;',
    'oauthCodes56.delete(String(p.code));\n      res.writeHead(200).end(JSON.stringify(oauthTokenResponse56()));return;',
    'oauthRefresh56.delete(key);\n      res.writeHead(200).end(JSON.stringify(oauthTokenResponse56()));return;'
  ].join('\n');
  const source = composePeer(base);
  assert.equal(source.split('registerA2uiTools({z,register,server,').length - 1, 1);
  assert.ok(source.includes('session:()=>peerChannel.currentNotebookSession(peerRequest,oauthAccess56,sha56,OAUTH_SCOPE56)'));
  assert.ok(source.includes('registerNotebookTools({z,register,'));
  assert.ok(source.includes('registerStationTools({z,register,'));
  assert.ok(source.includes('securitySchemes:oauthSchemes56'));
  assert.ok(source.includes('createMcp(req)'));
  assert.ok(source.includes('registerDeviceA2uiTools({z,register,server,'));
  assert.ok(source.indexOf('jobs.set(id,j);') < source.indexOf('jhDeviceObservations56?.recordJob(j)'));
  assert.ok(source.indexOf('durableNativeHooks56?.acceptedCompletion(') < source.indexOf('jhDeviceObservations56?.recordCompletion(j)'));
  assert.ok(source.indexOf('jhDeviceObservations56?.recordCompletion(j)') < source.indexOf('delete j[k]'));
  assert.throws(() => composePeer(base.replace('durableNativeHooks56?.acceptedCompletion(j,body.result);', '')),
    /A2UI_DEVICE_AUTHENTICATED_COMPLETION_REQUIRED/);
});
