import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildRevenueModel } from './revenue-model.mjs';
import { revenueFixture } from './fixtures.mjs';
import { buildRevenueSurface } from './surface.mjs';
import { CATALOG_ID, MCP_APPS_PROTOCOL_VERSION, RENDERER_VERSION, createHostBridge, formatComparison, formatMetric,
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
  const initialize = (overrides = {}) => {
    const id = sent.findLast(s => s.message.method === 'ui/initialize').message.id;
    emit({ jsonrpc: '2.0', id, result: { protocolVersion: MCP_APPS_PROTOCOL_VERSION, hostCapabilities: { openLinks: {}, updateModelContext: { structuredContent: {} } }, hostInfo: { name: 'test', version: '1' }, hostContext: { theme: 'light' }, ...overrides } });
  };
  const setGlobals = globals => listeners.get('openai:set_globals')?.({ detail: { globals } });
  const expireTimers = () => { for (const [id, fn] of [...timers]) { timers.delete(id); fn(); } };
  return { win, sent, timers, emit, initialize, setGlobals, expireTimers };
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
  assert.deepEqual(state.surface.components[0].children,
    ['title', 'periods', 'period_title', 'through', 'table', 'comparison', 'chart', 'sources', 'notes']);
  assert(!state.surface.components.some(component => ['Card', 'RevenueMetrics'].includes(component.component)));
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

test('every new surface applies the explicitly requested period, including a repeated server month', () => {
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
  assert.equal(ingestResult(selected, requery).selectedPeriod, '2026-12');
  assert.equal(ingestResult(selected, original).selectedPeriod, '2026-11');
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
  const withSeparateLinks = textFallback(selectPeriod(ingestResult(null, result), '2026-11'), '', { includeSources: false });
  assert.doesNotMatch(withSeparateLinks, /november-source|example\.invalid\/november/);
  assert.match(withSeparateLinks, /42,000,000원/);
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
  assert.equal(formatMetric({ value: 10, unit: 'percent', kind: 'estimate' }), '+10%');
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
  assert.equal(first.params.appInfo.version, RENDERER_VERSION);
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

test('the validated initialization boundary accepts an immediate result without an await gap', async () => {
  const fixture = windowFixture(); const received = [];
  const bridge = createHostBridge(fixture.win, { onResult: result => received.push(result) });
  const connection = bridge.connect();
  assert.equal(bridge.connect(), connection);
  fixture.initialize();
  assert.equal(fixture.sent.at(-1).message.method, 'ui/notifications/initialized');
  fixture.emit({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: payload() });
  assert.equal(received.length, 1);
  assert.equal(await connection, true);
  assert.equal(await bridge.connect(), true);
  assert.equal(fixture.sent.filter(s => s.message.method === 'ui/initialize').length, 1);
  bridge.dispose();
});

test('a standard host takes precedence over stale OpenAI outputs while widget state remains available', async () => {
  const fixture = windowFixture(); const received = [];
  const result = payload();
  const stale = structuredClone(result.structuredContent); stale.model.taskId = 'old-task';
  const recovered = { taskId: result.structuredContent.model.taskId, sourceRevision: result.structuredContent.model.sourceRevision, selectedPeriod: '2026-11' };
  fixture.win.openai = { toolOutput: stale, widgetState: recovered };
  const bridge = createHostBridge(fixture.win, { onResult: r => received.push(r) });
  const connection = bridge.connect(); assert.equal(received.length, 0);
  fixture.setGlobals({ toolOutput: stale });
  fixture.initialize(); await connection;
  fixture.emit({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: result });
  fixture.setGlobals({ toolOutput: stale });
  assert.deepEqual(received, [result]);
  assert.equal(ingestResult(null, received[0], bridge.getRecoveredSelection()).selectedPeriod, '2026-11');
  bridge.dispose();
});

test('unsupported MCP falls back to the latest OpenAI output and its matching snapshot', async () => {
  const fixture = windowFixture(); const received = [];
  fixture.win.openai = {};
  const bridge = createHostBridge(fixture.win, { onResult: r => received.push(r) });
  const connection = bridge.connect(); const result = payload();
  const snapshot = { taskId: result.structuredContent.model.taskId, sourceRevision: result.structuredContent.model.sourceRevision, selectedPeriod: '2026-10' };
  fixture.setGlobals({ toolOutput: result.structuredContent, widgetState: snapshot });
  assert.equal(received.length, 0);
  fixture.initialize({ protocolVersion: 'unsupported' });
  assert.equal(await connection, false);
  assert.equal(ingestResult(null, received[0], bridge.getRecoveredSelection()).selectedPeriod, '2026-10');
  bridge.dispose();
});

test('a timed-out initialization announces fallback and can be retried without retaining its request', async () => {
  const fixture = windowFixture(); const modes = [];
  const bridge = createHostBridge(fixture.win, { onReady: mode => modes.push(mode) });
  const first = bridge.connect(); const firstId = fixture.sent[0].message.id;
  fixture.expireTimers(); assert.equal(await first, false);
  assert.deepEqual(modes, ['text']); assert.equal(fixture.timers.size, 0);
  const second = bridge.connect();
  assert.notEqual(fixture.sent.at(-1).message.id, firstId);
  fixture.emit({ jsonrpc: '2.0', id: firstId, result: { protocolVersion: MCP_APPS_PROTOCOL_VERSION, hostCapabilities: {} } });
  assert.deepEqual(modes, ['text']);
  fixture.initialize(); assert.equal(await second, true);
  assert.deepEqual(modes, ['text', 'mcp']); bridge.dispose();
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

test('widget snapshots update synchronously while a previous context acknowledgement is pending', async () => {
  const fixture = windowFixture(); const snapshots = [];
  fixture.win.openai = { setWidgetState: value => { snapshots.push(value); } };
  const bridge = createHostBridge(fixture.win);
  const connected = bridge.connect(); fixture.initialize(); await connected;
  const first = { taskId: 'task', sourceRevision: 'v1', selectedPeriod: '2026-12' };
  const inFlight = bridge.persistSelection(first);
  assert.equal(snapshots.at(-1).selectedPeriod, '2026-12');
  assert.equal(bridge.saveWidgetState({ ...first, selectedPeriod: '2026-11' }), true);
  assert.equal(bridge.saveWidgetState({ ...first, selectedPeriod: '2026-10' }), true);
  assert.equal(snapshots.at(-1).selectedPeriod, '2026-10');
  const request = fixture.sent.find(s => s.message.method === 'ui/update-model-context').message;
  fixture.emit({ jsonrpc: '2.0', id: request.id, result: {} }); await inFlight;
  assert.equal(bridge.getRecoveredSelection().selectedPeriod, '2026-10');
  bridge.dispose();
});

test('standard context is not treated as a widget-state store and missing capabilities are respected', async () => {
  const fixture = windowFixture(); const bridge = createHostBridge(fixture.win);
  const snapshot = { taskId: 'task', sourceRevision: 'v1', selectedPeriod: '2026-11' };
  const connected = bridge.connect();
  fixture.initialize({ hostCapabilities: {}, hostContext: { theme: 'light', jhRevenueSelection: snapshot } }); await connected;
  assert.equal(bridge.getRecoveredSelection(), null);
  assert.deepEqual(await bridge.persistSelection(snapshot), { stateSaved: false, contextSaved: false });
  assert.equal(fixture.sent.some(s => s.message.method === 'ui/update-model-context'), false);
  bridge.dispose();
});

test('user messages require explicit opt-in and standard text plus structured-context capabilities', async () => {
  const supported = { message: { text: {} }, updateModelContext: { structuredContent: {} } };
  for (const [options, hostCapabilities] of [
    [{}, supported],
    [{ allowUserMessages: true }, { message: { text: {} } }],
    [{ allowUserMessages: true }, { updateModelContext: { structuredContent: {} } }],
    [{ allowUserMessages: true }, { message: { text: true }, updateModelContext: { structuredContent: {} } }],
  ]) {
    const fixture = windowFixture(); const legacyMessages = [];
    fixture.win.openai = { sendFollowUpMessage: message => legacyMessages.push(message) };
    const bridge = createHostBridge(fixture.win, {}, options);
    assert.equal(bridge.canSendUserMessage(), false);
    const connected = bridge.connect(); fixture.initialize({ hostCapabilities }); await connected;
    assert.equal(bridge.canSendUserMessage(), false);
    assert.deepEqual(await bridge.sendUserMessage('선택한 항목을 같은 업무에서 검토해 주세요.'), { status: 'unsupported' });
    assert.equal(fixture.sent.some(s => s.message.method === 'ui/message'), false);
    assert.equal(legacyMessages.length, 0);
    bridge.dispose();
  }
  const fixture = windowFixture(); fixture.win.parent = fixture.win;
  const legacyMessages = [];
  fixture.win.openai = { sendFollowUpMessage: message => legacyMessages.push(message) };
  const bridge = createHostBridge(fixture.win, {}, { allowUserMessages: true });
  await bridge.connect();
  assert.equal(bridge.canSendUserMessage(), false);
  assert.deepEqual(await bridge.sendUserMessage('선택을 검토해 주세요.'), { status: 'unsupported' });
  assert.equal(legacyMessages.length, 0); bridge.dispose();
});

test('user message acceptance requires the standard empty acknowledgement and uses a text content array', async () => {
  for (const [result, expected] of [
    [{}, 'accepted'], [{ _meta: { receipt: 'synthetic' } }, 'accepted'],
    [{ unexpected: true }, 'unknown'], [{ isError: false }, 'unknown'],
    [null, 'unknown'], [{ _meta: null }, 'unknown'],
  ]) {
    const fixture = windowFixture();
    const bridge = createHostBridge(fixture.win, {}, { allowUserMessages: true });
    const connected = bridge.connect();
    fixture.initialize({ hostCapabilities: { message: { text: {} }, updateModelContext: { structuredContent: {} } } });
    await connected;
    assert.equal(bridge.canSendUserMessage(), true);
    const contextUpdate = bridge.updateModelContext({ taskId: 'synthetic-task', sourceRevision: 'synthetic-source', selectedPeriod: '2026-12' });
    const contextRequest = fixture.sent.at(-1).message;
    assert.equal(contextRequest.method, 'ui/update-model-context');
    fixture.emit({ jsonrpc: '2.0', id: contextRequest.id, result });
    assert.equal(await contextUpdate, expected === 'accepted');
    assert.equal(fixture.sent.some(s => s.message.method === 'ui/message'), false);
    const text = '선택한 항목을 같은 업무에서 검토해 주세요. 주문·예약·결제 요청이 아닙니다.';
    const sent = bridge.sendUserMessage(text); const request = fixture.sent.at(-1).message;
    assert.equal(request.method, 'ui/message');
    assert.deepEqual(request.params, { role: 'user', content: [{ type: 'text', text }] });
    fixture.emit({ jsonrpc: '2.0', id: request.id, result });
    assert.deepEqual(await sent, { status: expected });
    assert.equal(fixture.sent.some(s => s.message.method === 'tools/call'), false);
    bridge.dispose();
  }
});

test('an explicit user-message denial is rejected without a legacy retry', async () => {
  for (const denial of ['rpc_error', 'isError']) {
    const fixture = windowFixture(); const legacyMessages = [];
    fixture.win.openai = { sendFollowUpMessage: message => legacyMessages.push(message) };
    const bridge = createHostBridge(fixture.win, {}, { allowUserMessages: true });
    const connected = bridge.connect();
    fixture.initialize({ hostCapabilities: { message: { text: {} }, updateModelContext: { structuredContent: {} } } });
    await connected;
    const sent = bridge.sendUserMessage('선택을 검토해 주세요.'); const request = fixture.sent.at(-1).message;
    fixture.emit(denial === 'rpc_error'
      ? { jsonrpc: '2.0', id: request.id, error: { code: -32000, message: 'Denied' } }
      : { jsonrpc: '2.0', id: request.id, result: { isError: true } });
    assert.deepEqual(await sent, { status: 'rejected' });
    assert.equal(fixture.sent.filter(s => s.message.method === 'ui/message').length, 1);
    assert.equal(legacyMessages.length, 0); bridge.dispose();
  }
});

test('conservative message errors distinguish pre-dispatch rejection from uncertain delivery without replay', async () => {
  const rpc = code => ({ error: { code, message: 'Synthetic host error' } });
  for (const [reply, expected] of [
    [rpc(-32600), 'rejected'], [rpc(-32601), 'rejected'], [rpc(-32602), 'rejected'],
    [rpc(-32603), 'unknown'], [rpc(-32000), 'unknown'], [rpc(42), 'unknown'],
    [rpc('-32602'), 'unknown'], [{ ...rpc(-32601), result: {} }, 'unknown'],
    [{ result: { isError: true } }, 'rejected'], [{ result: { unexpected: true } }, 'unknown'],
    [{ result: {} }, 'accepted']
  ]) {
    const fixture = windowFixture();
    const bridge = createHostBridge(fixture.win, {}, { allowUserMessages: true, conservativeMessageErrors: true });
    const connected = bridge.connect();
    fixture.initialize({ hostCapabilities: { message: { text: {} }, updateModelContext: { structuredContent: {} } } });
    await connected;
    const sent = bridge.sendUserMessage('가상 업무의 원자료를 검토해 주세요.');
    const request = fixture.sent.at(-1).message;
    assert.equal(request.method, 'ui/message');
    fixture.emit({ jsonrpc: '2.0', id: request.id, ...reply });
    fixture.expireTimers(); // Ignore malformed envelopes until the request times out.
    assert.deepEqual(await sent, { status: expected }, JSON.stringify(reply));
    assert.equal(fixture.sent.filter(s => s.message.method === 'ui/message').length, 1);
    assert.equal(fixture.timers.size, 0);
    bridge.dispose();
  }
});

test('conservative delivery handling leaves context acknowledgement and default hosts unchanged', async () => {
  for (const conservativeMessageErrors of [false, true]) {
    const fixture = windowFixture();
    const bridge = createHostBridge(fixture.win, {}, { allowUserMessages: true, conservativeMessageErrors });
    const connected = bridge.connect();
    fixture.initialize({ hostCapabilities: { message: { text: {} }, updateModelContext: { structuredContent: {} } } });
    await connected;
    const failLatest = () => fixture.emit({ jsonrpc: '2.0', id: fixture.sent.at(-1).message.id,
      error: { code: -32603, message: 'Synthetic internal error' } });
    const context = bridge.updateModelContext({ taskId: 'synthetic-task', sourceRevision: 'synthetic-source', selectedPeriod: '2026-12' });
    failLatest();
    assert.equal(await context, false);
    assert.equal(fixture.sent.some(s => s.message.method === 'ui/message'), false);
    if (!conservativeMessageErrors) {
      const sent = bridge.sendUserMessage('가상 전달 검사');
      failLatest();
      assert.deepEqual(await sent, { status: 'rejected' });
    }
    bridge.dispose();
  }
});

test('user-message timeout, teardown and post exception preserve an unknown delivery outcome', async () => {
  for (const interruption of ['timeout', 'teardown', 'post_exception']) {
    const fixture = windowFixture(); const legacyMessages = [];
    fixture.win.openai = { sendFollowUpMessage: message => legacyMessages.push(message) };
    const bridge = createHostBridge(fixture.win, {}, { allowUserMessages: true });
    const connected = bridge.connect();
    fixture.initialize({ hostCapabilities: { message: { text: {} }, updateModelContext: { structuredContent: {} } } });
    await connected;
    if (interruption === 'post_exception') {
      const post = fixture.win.parent.postMessage;
      fixture.win.parent.postMessage = (message, origin) => { post(message, origin); throw new Error('Delivery uncertain'); };
    }
    const sent = bridge.sendUserMessage('선택을 검토해 주세요.');
    if (interruption === 'timeout') fixture.expireTimers();
    else if (interruption === 'teardown') fixture.emit({ jsonrpc: '2.0', id: 'close-widget', method: 'ui/resource-teardown', params: {} });
    assert.deepEqual(await sent, { status: 'unknown' });
    assert.equal(fixture.sent.filter(s => s.message.method === 'ui/message').length, 1);
    assert.equal(legacyMessages.length, 0);
    assert.equal(fixture.timers.size, 0); bridge.dispose();
  }
});

test('source opening uses the declared standard capability only for safe HTTPS URLs', async () => {
  const fixture = windowFixture(); const bridge = createHostBridge(fixture.win);
  const connected = bridge.connect(); fixture.initialize(); await connected;
  assert.equal(fixture.sent.some(s => s.message.method === 'ui/open-link'), false);
  assert.equal(await bridge.openSource('javascript:alert(1)'), false);
  const opened = bridge.openSource('https://example.invalid/source');
  const request = fixture.sent.at(-1).message;
  assert.equal(request.method, 'ui/open-link');
  assert.deepEqual(request.params, { url: 'https://example.invalid/source' });
  fixture.emit({ jsonrpc: '2.0', id: request.id, result: {} });
  assert.equal(await opened, true); bridge.dispose();
});

test('a denied or timed-out standard source request never retries through a compatibility path', async () => {
  for (const denial of ['error', 'isError', 'timeout']) {
    const fixture = windowFixture(); const externalCalls = [];
    fixture.win.openai = { openExternal: options => externalCalls.push(options) };
    const bridge = createHostBridge(fixture.win);
    const connected = bridge.connect(); fixture.initialize(); await connected;
    const opened = bridge.openSource('https://example.invalid/source');
    const request = fixture.sent.at(-1).message;
    if (denial === 'error') fixture.emit({ jsonrpc: '2.0', id: request.id, error: { code: -32000, message: 'Denied' } });
    else if (denial === 'isError') fixture.emit({ jsonrpc: '2.0', id: request.id, result: { isError: true } });
    else fixture.expireTimers();
    assert.equal(await opened, false);
    assert.equal(externalCalls.length, 0);
    assert.equal(fixture.sent.filter(s => s.message.method === 'ui/open-link').length, 1);
    bridge.dispose();
  }
});

test('OpenAI source opening is a capability fallback, with redirects disabled', async () => {
  const fixture = windowFixture(); const externalCalls = [];
  fixture.win.openai = { openExternal: options => { externalCalls.push(options); } };
  const bridge = createHostBridge(fixture.win);
  const connected = bridge.connect(); fixture.initialize({ hostCapabilities: {} }); await connected;
  assert.equal(await bridge.openSource('https://example.invalid/source'), true);
  assert.deepEqual(externalCalls, [{ href: 'https://example.invalid/source', redirectUrl: false }]);
  assert.equal(fixture.sent.some(s => s.message.method === 'ui/open-link'), false);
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
  assert.equal(protocol.rendererVersion, RENDERER_VERSION);
  assert.equal(catalog.protocolVersion, '1.0');
  assert.deepEqual(catalog.$defs.anyComponent.oneOf.map(r => r.$ref.split('/').at(-1)), Object.keys(catalog.components));
  assert.equal(protocol.mcpAppsProtocolVersion, MCP_APPS_PROTOCOL_VERSION);
  assert.equal(catalog.metadata.extensions.jh_rendererVersion, RENDERER_VERSION);
  assert.equal(protocol.resourceUri, 'ui://jh-a2ui/revenue-v0.1.2-native-1.html');
  assert.deepEqual(protocol.resourceAliases, ['ui://jh-a2ui/revenue-v0.1.1-sea-1.html', 'ui://jh-a2ui/revenue-v0.1.1.html']);
  assert.equal(protocol.theme, 'native-1');
  assert.equal(protocol.mimeType, 'text/html;profile=mcp-app');
});
