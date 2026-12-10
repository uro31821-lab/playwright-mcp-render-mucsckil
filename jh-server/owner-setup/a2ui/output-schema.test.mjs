import test from 'node:test';
import assert from 'node:assert/strict';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {z} from 'zod';
import {createRevenueOutputContract} from './output-schema.mjs';
import {buildRevenueModel} from './revenue-model.mjs';
import {buildRevenueSurface} from './surface.mjs';
import {revenueFixture} from './fixtures.mjs';
import {RENDERER_VERSION} from './renderer.js';

const adapterVersion = '0.1.3';
const {schema, validateReady} = createRevenueOutputContract(z, {adapterVersion});
const common = {readOnly: true, writesState: false, dispatchesTools: false};
function ready(request = revenueFixture()) {
  const model = buildRevenueModel(request);
  return {status: 'ready', ...common, model, a2ui: [buildRevenueSurface(model)],
    contextBinding: 'c'.repeat(64), provenance: {calculator: 'JH revenue 466',
      renderer: 'jh-a2ui-renderer@' + RENDERER_VERSION, adapter: 'jh-a2ui-revenue-adapter@' + adapterVersion,
      protocol: 'A2UI 1.0', sourceRevision: model.sourceRevision}};
}
function variants(schema, root) {
  if (schema.$ref) {
    assert.match(schema.$ref, /^#\//);
    return variants(schema.$ref.slice(2).split('/').reduce((value, key) =>
      value[key.replace(/~1/g, '/').replace(/~0/g, '~')], root), root);
  }
  return schema.anyOf || schema.oneOf
    ? (schema.anyOf ?? schema.oneOf).flatMap(value => variants(value, root)) : [schema];
}
function properties(schema, root) {
  const result = variants(schema, root).find(value => value.type === 'object');
  assert.ok(result?.properties, 'Concrete output object properties must be advertised');
  return result.properties;
}
function items(schema, root) {
  const result = variants(schema, root).find(value => value.type === 'array');
  assert.ok(result?.items, 'Concrete output array items must be advertised');
  return result.items;
}

test('SDK publishes a strict object output schema with concrete nested model and A2UI fields', async t => {
  assert.ok(schema instanceof z.ZodObject);
  const server = new McpServer({name: 'jh-a2ui-output-schema-test', version: '0.1.0'});
  server.registerTool('output_contract_probe', {inputSchema: {fail: z.boolean()}, outputSchema: schema},
    ({fail}) => fail
      ? {isError: true, content: [{type: 'text', text: 'synthetic unavailable'}],
        structuredContent: {status: 'chat_session_required', ...common}}
      : {content: [{type: 'text', text: 'synthetic ready'}], structuredContent: validateReady(ready())});
  const client = new Client({name: 'jh-a2ui-output-schema-client', version: '0.1.0'});
  const [a, b] = InMemoryTransport.createLinkedPair();
  t.after(async () => {await client.close(); await server.close();});
  await server.connect(a); await client.connect(b);
  const output = (await client.listTools()).tools[0].outputSchema;
  assert.equal(output.type, 'object');
  assert.equal(output.additionalProperties, false);
  assert.deepEqual(new Set(output.required), new Set(['status', 'readOnly', 'writesState', 'dispatchesTools']));
  const model = properties(output.properties.model, output);
  const periodVariants = variants(items(model.periods, output), output);
  assert.equal(periodVariants.length, 2);
  for (const period of periodVariants) {
    for (const key of ['kind', 'status', 'metrics', 'comparison', 'sources']) assert.ok(period.properties[key]);
    const metrics = properties(items(period.properties.metrics, output), output);
    for (const key of ['id', 'label', 'value', 'unit', 'kind']) assert.ok(metrics[key]);
    const compared = properties(period.properties.comparison, output);
    for (const key of ['status', 'month', 'actual', 'changeRate', 'basis']) assert.ok(compared[key]);
    assert.ok(properties(items(period.properties.sources, output), output).ref);
  }
  const envelope = properties(items(output.properties.a2ui, output), output);
  const surface = properties(envelope.createSurface, output);
  assert.equal(variants(items(surface.components, output), output).length, 11);
  assert.ok(properties(surface.dataModel, output).selected);
  assert.equal((await client.callTool({name: 'output_contract_probe', arguments: {fail: false}})).structuredContent.status, 'ready');
  const failure = await client.callTool({name: 'output_contract_probe', arguments: {fail: true}});
  assert.equal(failure.isError, true);
  assert.equal(failure.structuredContent.status, 'chat_session_required');
});

test('valid current, closed and unavailable values survive without coercion or rounding', () => {
  const requests = [revenueFixture()];
  const missing = revenueFixture();
  delete missing.periods[0].calendar.ownerDays;
  missing.periods[0].calendar.priorYearLookup = {status: 'not_checked'};
  requests.push(missing);
  const fractional = revenueFixture();
  fractional.periods[0].calendar.cumulativeRevenue = 12000001;
  requests.push(fractional);
  const zero = revenueFixture();
  zero.periods[0].calendar.priorYearLookup.records[0].amount = 0;
  requests.push(zero);
  for (const request of requests) {
    const output = ready(request);
    assert.deepEqual(validateReady(output), output);
    assert.equal(schema.safeParse(output).success, true);
  }
  const deferred = validateReady(ready(missing)).model.periods[0];
  assert.equal(deferred.status, 'workdays_required');
  assert.equal(deferred.metrics.find(metric => metric.id === 'monthForecast').value, null);
  assert.equal(deferred.comparison.basis, null);
  assert.equal(validateReady(ready(zero)).model.periods[0].comparison.actual, 0);
});

test('server ready validation requires all successful fields and does not accept an error as ready', () => {
  for (const key of ['model', 'a2ui', 'contextBinding', 'provenance']) {
    const output = ready(); delete output[key];
    assert.throws(() => validateReady(output));
  }
  for (const status of ['owner_authorization_required', 'chat_session_required', 'invalid_revenue_request',
    'A2UI_REVENUE_WORKDAYS_INVALID']) {
    const failure = {status, ...common};
    assert.deepEqual(schema.parse(failure), failure);
    assert.throws(() => validateReady(failure));
  }
});

test('nested schema rejects malformed values and unknown fields instead of exposing them', () => {
  const mutations = [
    output => { output.patientName = 'synthetic-only'; },
    output => { output.model.periods[0].sources[0].patientName = 'synthetic-only'; },
    output => { delete output.model.periods[0].comparison.month; },
    output => { output.model.periods[0].metrics[0].value = '12000000'; },
    output => { output.model.periods[0].metrics[0].value = Number.NaN; },
    output => { output.a2ui[0].version = '0.9'; },
    output => { output.a2ui[0].createSurface.catalogId = 'urn:untrusted:catalog'; },
    output => { output.a2ui[0].createSurface.components[0].component = 'Unknown'; },
    output => { output.a2ui[0].createSurface.components.find(row => row.component === 'RevenueTable').metrics['@path'] = '/private'; },
    output => { output.provenance.adapter = 'jh-a2ui-revenue-adapter@0.0.0'; }
  ];
  for (const mutate of mutations) {
    const output = ready(); mutate(output);
    assert.equal(schema.safeParse(output).success, false);
    assert.throws(() => validateReady(output));
  }
});

test('ready validation preserves model, surface and provenance agreement', () => {
  const mismatch = ready();
  mismatch.a2ui[0].createSurface.dataModel.selectedPeriod = '2026-11';
  assert.throws(() => validateReady(mismatch), /SURFACE_MODEL_MISMATCH/);
  const revision = ready(); revision.provenance.sourceRevision = 'different-revision';
  assert.throws(() => validateReady(revision), /A2UI_OUTPUT_SOURCE_REVISION_MISMATCH/);
});
