import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildRevenueModel } from './revenue-model.mjs';
import { revenueFixture } from './fixtures.mjs';
import { buildRevenueSurface } from './surface.mjs';
import { CATALOG_ID, MCP_APPS_PROTOCOL_VERSION, createHostBridge, formatComparison, formatMetric,
  ingestResult, resolveBinding, safeSourceHref, selectPeriod, selectionSnapshot,
  textFallback, validateSurface } from './renderer.js';

const payload = () => {
  const model = buildRevenueModel(revenueFixture());
  return { structuredContent: { model, a2ui: [buildRevenueSurface(model)] } };
};
function windowFixture() {
  const listeners = new Map();
  const sent = []; const timers = new Map(); let nextTimer = 0;
  const parent = { postMessage: (message, origin) => sent.push({ message, origin }) };
  const win = {
    parent,
    addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: (name, fn) => { if (listeners.get(name) === fn) listeners.delete(name); },
    setTimeout: fn => { const id = ++nextTimer; timers.set(id, fn); return id; },
    clearTimeout: id => timers.delete(id),
  };
  const emit = (data, source = parent, origin = 'https://chat-host.example.invalid') => listeners.get('message')?.({ data, source, origin });
  const initialize = () => {
    const id = sent.find(s => s.message.method === 'ui/initialize').message.id;
    emit({ jsonrpc: '2.0', id, result: { protocolVersion: MCP_APPS_PROTOCOL_VERSION, hostCapabilities: { serverTools: {} }, hostInfo: { name: 'test', version: '1' }, hostContext: { theme: 'light' } } });
  };
  return { win, sent, timers, emit, initialize };
}

test('the live model fixture builds a pinned A2UI surface including null comparison basis', () => {
  const result = payload(); const { model, a2ui } = result.structuredContent;
  const state = ingestResult(null, result);
  assert.equal(state.surfaceError, null);
  assert.equal(a2ui[0].version, '1.0');
  assert.equal(a2ui[0].createSurface.catalogId, CATALOG_ID);
  assert.equal(state.dataModel.selected.id, '2026-12');
  assert.equal(model.periods[1].comparison.basis, null);
  assert.notEqual(buildRevenueSurface(model).createSurface.surfaceId, a2ui[0].createSurface.surfaceId);
});

test('selection and restoration retain only exact task and source revision', () => {
  const result = payload();
  const original = ingestResult(null, result);
  const selected = selectPeriod(original, '2026-11');
  assert.equal(selected.dataModel.selected.id, '2026-11');
  assert.equal(original.dataModel.selected.id, '2026-12');
  assert.deepEqual(Object.keys(selectionSnapshot(selected)).sort(), ['selectedPeriod', 'sourceRevision', 'taskId']);
  assert.equal(ingestResult(null, result, selectionSnapshot(selected)).selectedPeriod, '2026-11');
  assert.equal(ingestResult(selected, result).selectedPeriod, '2026-11');
  assert.equal(ingestResult(null, result, { ...selectionSnapshot(selected), sourceRevision: 'old' }).selectedPeriod, '2026-12');
  assert.throws(() => selectPeriod(original, '2026-11', { taskId: 'different', sourceRevision: original.model.sourceRevision }), /SCOPE_MISMATCH/);
  assert.throws(() => selectPeriod(original, '2024-01'), /UNKNOWN_PERIOD/);
});

test('a new surface with an explicit server period change overrides local choice', () => {
  const original = payload();
  const selected = selectPeriod(ingestResult(null, original), '2026-11');
  const next = structuredClone(original);
  next.structuredContent.model.selectedPeriod = '2026-10';
  next.structuredContent.a2ui = [buildRevenueSurface(next.structuredContent.model)];
  assert.equal(ingestResult(selected, next).selectedPeriod, '2026-10');
  next.structuredContent.a2ui[0].createSurface.surfaceId = selected.resultSurfaceId;
  assert.equal(ingestResult(selected, next).selectedPeriod, '2026-11');
  const requery = structuredClone(original);
  requery.structuredContent.a2ui = [buildRevenueSurface(requery.structuredContent.model)];
  assert.equal(ingestResult(selected, requery).selectedPeriod, '2026-11');
});

test('a different task or revision never overwrites the current result', () => {
  const current = selectPeriod(ingestResult(null, payload()), '2026-11');
  for (const key of ['taskId', 'sourceRevision']) {
    const other = payload(); other.structuredContent.model[key] += '_different';
    assert.throws(() => ingestResult(current, other), /MODEL_SCOPE_MISMATCH/);
  }
  assert.equal(current.selectedPeriod, '2026-11');
});

test('unrecognized catalog falls back using the same selected period and exact numbers', () => {
  const result = payload();
  result.structuredContent.a2ui[0].createSurface.catalogId = 'https://untrusted.invalid/catalog';
  const state = selectPeriod(ingestResult(null, result), '2026-11');
  assert.equal(state.surfaceError, 'UNSUPPORTED_CATALOG');
  assert.match(textFallback(state), /42,000,000원/);
  assert.match(textFallback(state), /2\. 2026년 11월 \(선택됨\)/);
  assert.match(textFallback(state), /전년 자료 없음/);
});

test('text fallback keeps sources from the selected period with URLs and plain refs', () => {
  const result = payload(); const { model } = result.structuredContent;
  model.periods.find(p => p.id === '2026-12').sources = [{ label: '12월 자료', ref: 'december-source' }];
  model.periods.find(p => p.id === '2026-11').sources = [
    { label: '11월 원본', ref: 'https://example.invalid/november' },
    { label: '11월 집계', ref: 'november-source' },
  ];
  result.structuredContent.a2ui = [buildRevenueSurface(model)];
  result.structuredContent.a2ui[0].createSurface.catalogId = 'unsupported';
  const text = textFallback(selectPeriod(ingestResult(null, result), '2026-11'));
  assert.match(text, /11월 원본 · https:\/\/example\.invalid\/november/);
  assert.match(text, /11월 집계 · november-source/);
  assert.doesNotMatch(text, /december-source/);
});

test('surface values cannot diverge from the canonical calculated model', () => {
  const result = payload();
  result.structuredContent.a2ui[0].createSurface.dataModel = structuredClone(result.structuredContent.a2ui[0].createSurface.dataModel);
  result.structuredContent.a2ui[0].createSurface.dataModel.selected.metrics[0].value = 999;
  const state = ingestResult(null, result);
  assert.equal(state.surfaceError, 'SURFACE_MODEL_MISMATCH');
  assert.equal(state.dataModel.selected.metrics[0].value, 12000000);
});

test('unknown events, components, cycles and old protocol versions are rejected', () => {
  const { model, a2ui } = payload().structuredContent;
  for (const mutate of [
    e => { e.version = 'v0.9'; },
    e => { e.createSurface.components[0].children.push('root'); },
    e => { e.createSurface.components[1].component = 'WebView'; },
    e => { e.createSurface.components.find(c => c.component === 'Button').action.event.name = 'purchase'; },
    e => { e.createSurface.components.find(c => c.component === 'Button').action.event.context.sourceRevision = 'old'; },
  ]) {
    const changed = structuredClone(a2ui[0]); mutate(changed);
    assert.throws(() => validateSurface(changed, model));
  }
});

test('only own JSON pointer properties can be bound', () => {
  assert.equal(resolveBinding({ '@path': '/a~1b/~0' }, { 'a/b': { '~': 0 } }), 0);
  assert.throws(() => resolveBinding({ '@path': '/constructor/name' }, {}), /INVALID_BINDING/);
  assert.throws(() => resolveBinding({ '@path': '/__proto__' }, {}), /INVALID_BINDING/);
  assert.throws(() => resolveBinding({ '@call': 'eval' }, {}), /UNSUPPORTED_BINDING/);
  assert.throws(() => resolveBinding({ '@path': '/a~2b' }, {}), /INVALID_BINDING/);
});

test('zero, unavailable values, percentages and estimates remain distinct', () => {
  assert.equal(formatMetric({ value: 0, unit: 'KRW', kind: 'actual' }), '0원');
  assert.equal(formatMetric({ value: null, unit: 'KRW', kind: 'unavailable' }), '자료 없음');
  assert.equal(formatMetric({ value: 12000000.49, unit: 'KRW', kind: 'actual' }), '12,000,000원');
  assert.equal(formatMetric({ value: 10, unit: 'percent', kind: 'estimate' }), '10%');
  assert.match(formatComparison({ actual: 40000000, label: '전년 비교', changeRate: .1 }), /\+10%/);
  assert.match(formatComparison({ actual: 0, label: '전년 비교', changeRate: null }), /0원 · 증감률 계산 불가/);
  const state = ingestResult(null, payload());
  assert.match(textFallback(state), /44,000,000원 \(추정\)/);
  assert.doesNotMatch(textFallback(state), /forecast_vs_final_actual/);
});

test('source links allow only credential-free HTTPS; other refs remain plain text', () => {
  assert.equal(safeSourceHref('https://chatgpt.com/library?file_id=example'), 'https://chatgpt.com/library?file_id=example');
  for (const ref of ['javascript:alert(1)', 'data:text/html,hello', 'http://example.test', 'https://user:secret@example.test', '원본 집계']) assert.equal(safeSourceHref(ref), null);
});

test('MCP Apps handshake validates parent, protocol, correlation and subsequent origin', async () => {
  const fixture = windowFixture(); const received = [];
  const bridge = createHostBridge(fixture.win, { onResult: r => received.push(r) });
  const connection = bridge.connect();
  const first = fixture.sent[0].message;
  assert.equal(first.method, 'ui/initialize');
  assert.equal(first.params.protocolVersion, '2026-01-26');
  assert.equal(first.params.appInfo.version, '0.1.0');
  assert.deepEqual(first.params.appCapabilities, { availableDisplayModes: ['inline'] });
  fixture.emit({ jsonrpc: '2.0', id: first.id, result: { protocolVersion: MCP_APPS_PROTOCOL_VERSION, hostCapabilities: {} } }, {});
  assert.equal(fixture.sent.length, 1);
  fixture.initialize(); assert.equal(await connection, true);
  assert.equal(fixture.sent[1].message.method, 'ui/notifications/initialized');
  const result = payload();
  fixture.emit({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: result }, {}, 'https://chat-host.example.invalid');
  fixture.emit({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: result }, fixture.win.parent, 'https://wrong.example.invalid');
  assert.equal(received.length, 0);
  fixture.emit({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: result });
  assert.equal(received.length, 1);
  bridge.dispose(); assert.equal(fixture.timers.size, 0);
});

test('context and widget-state persistence exclude all revenue values', async () => {
  const fixture = windowFixture(); const stored = [];
  fixture.win.openai = { setWidgetState: value => stored.push(value) };
  const bridge = createHostBridge(fixture.win);
  const connected = bridge.connect(); fixture.initialize(); await connected;
  const snapshot = { taskId: 'task', sourceRevision: 'revision', selectedPeriod: '2026-11', revenue: 80000000, token: 'do-not-save' };
  const persisted = bridge.persistSelection(snapshot);
  await Promise.resolve();
  const request = fixture.sent.find(s => s.message.method === 'ui/update-model-context').message;
  assert.deepEqual(request.params, { structuredContent: { jhRevenueSelection: { taskId: 'task', sourceRevision: 'revision', selectedPeriod: '2026-11' } } });
  fixture.emit({ jsonrpc: '2.0', id: request.id, result: {} });
  assert.deepEqual(await persisted, { stateSaved: true, contextSaved: true });
  assert.deepEqual(stored[0], { taskId: 'task', sourceRevision: 'revision', selectedPeriod: '2026-11' });
  assert.ok(fixture.sent.every(s => s.message.method !== 'tools/call'));
  bridge.dispose();
});

test('host rejection and no-host fallback preserve readable local selection', async () => {
  const fixture = windowFixture(); const modes = [];
  const bridge = createHostBridge(fixture.win, { onReady: mode => modes.push(mode) });
  const connection = bridge.connect(); const id = fixture.sent[0].message.id;
  fixture.emit({ jsonrpc: '2.0', id, result: { protocolVersion: 'unexpected', hostCapabilities: {} } });
  assert.equal(await connection, false); assert.deepEqual(modes, ['text']);
  assert.deepEqual(await bridge.persistSelection({ taskId: 'task', sourceRevision: 'v1', selectedPeriod: '2026-12' }), { stateSaved: false, contextSaved: false });
  bridge.dispose();
});

test('OpenAI compatibility bridge renders supplied results and recovers its compact state', async () => {
  const fixture = windowFixture(); fixture.win.parent = fixture.win;
  const result = payload(); const recovered = { taskId: result.structuredContent.model.taskId, sourceRevision: result.structuredContent.model.sourceRevision, selectedPeriod: '2026-11' };
  fixture.win.openai = { toolOutput: result.structuredContent, widgetState: recovered };
  const received = []; const bridge = createHostBridge(fixture.win, { onResult: r => received.push(r) });
  await bridge.connect();
  assert.equal(received.length, 1);
  assert.equal(ingestResult(null, received[0], bridge.getRecoveredSelection()).selectedPeriod, '2026-11');
  assert.equal(fixture.sent.length, 0); bridge.dispose();
});

test('resource metadata, renderer and catalog version pins agree', async () => {
  const protocol = JSON.parse(await readFile(new URL('./protocol.json', import.meta.url), 'utf8'));
  const catalog = JSON.parse(await readFile(new URL('./catalog.json', import.meta.url), 'utf8'));
  assert.equal(protocol.catalogId, CATALOG_ID); assert.equal(catalog.catalogId, CATALOG_ID);
  assert.equal(catalog.protocolVersion, '1.0');
  assert.deepEqual(catalog.$defs.anyComponent.oneOf.map(r => r.$ref.split('/').at(-1)), Object.keys(catalog.components));
  assert.equal(protocol.mcpAppsProtocolVersion, MCP_APPS_PROTOCOL_VERSION);
  assert.equal(protocol.resourceUri, 'ui://jh-a2ui/revenue-v0.1.0.html');
  assert.equal(protocol.mimeType, 'text/html;profile=mcp-app');
});
