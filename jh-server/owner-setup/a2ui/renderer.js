// JH A2UI 0.1.2: a deliberately restricted, read-only A2UI 1.0 catalog.
// No remote scripts, styles, fonts, data fetches, tools/call, eval or HTML injection.
import { formatMetric, formatComparison, comparisonBasisLabel } from './presentation.mjs';
export { formatMetric, formatComparison, comparisonBasisLabel };
export const A2UI_VERSION = '1.0';
export const RENDERER_VERSION = '0.1.2';
export const CATALOG_ID = 'urn:jh:a2ui:revenue:0.1.0';
export const MCP_APPS_PROTOCOL_VERSION = '2026-01-26';
const MODEL_SCHEMA = 'jh.a2ui.revenue.v1';
const MAX_PERIODS = 12;
const COMPONENTS = new Set(['Column', 'Row', 'Card', 'Text', 'Button', 'RevenueMetrics', 'RevenueComparison', 'RevenueChart', 'RevenueTable', 'SourceLinks', 'Notes']);
const METRIC_IDS = new Set(['revenue', 'actualWorkdays', 'totalWorkdays', 'dailyAverage', 'monthForecast', 'priorYearRevenue', 'yearOnYear']);
const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const KIND_LABEL = { actual: '확인된 값', estimate: '추정', unavailable: '자료 없음' };
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const string = (value, max = 400) => typeof value === 'string' && value.length > 0 && value.length <= max;
const fail = code => { throw new Error(code); };

export function validateRevenueModel(model) {
  if (!isObject(model) || model.schema !== MODEL_SCHEMA || model.readOnly !== true) fail('INVALID_REVENUE_MODEL');
  if (!string(model.taskId, 256) || !string(model.sourceRevision, 256) || !string(model.asOf, 100)) fail('INVALID_MODEL_SCOPE');
  if (!Array.isArray(model.periods) || model.periods.length < 1 || model.periods.length > MAX_PERIODS) fail('INVALID_PERIOD_COUNT');
  const ids = new Set();
  for (const period of model.periods) {
    if (!isObject(period) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(period.id) || ids.has(period.id)) fail('INVALID_PERIOD');
    ids.add(period.id);
    if (!string(period.label, 100) || !['current', 'closed'].includes(period.kind) || !string(period.through, 100) || !string(period.status, 100)) fail('INVALID_PERIOD_DETAILS');
    if (!Array.isArray(period.metrics) || period.metrics.length > 7 || period.metrics.length < 1) fail('INVALID_METRICS');
    const metricIds = new Set();
    for (const metric of period.metrics) {
      if (!isObject(metric) || !METRIC_IDS.has(metric.id) || metricIds.has(metric.id) || !string(metric.label, 120)) fail('INVALID_METRIC');
      metricIds.add(metric.id);
      if (!['KRW', 'days', 'percent'].includes(metric.unit) || !has(KIND_LABEL, metric.kind)) fail('INVALID_METRIC_KIND');
      if (metric.value !== null && (typeof metric.value !== 'number' || !Number.isFinite(metric.value))) fail('INVALID_METRIC_VALUE');
    }
    if (!isObject(period.comparison) || !string(period.comparison.status, 100) || !string(period.comparison.label, 200)) fail('INVALID_COMPARISON');
    for (const key of ['actual', 'changeRate']) {
      if (period.comparison[key] !== null && (typeof period.comparison[key] !== 'number' || !Number.isFinite(period.comparison[key]))) fail('INVALID_COMPARISON_VALUE');
    }
    if (period.comparison.basis !== null && (typeof period.comparison.basis !== 'string' || period.comparison.basis.length > 1000)) fail('INVALID_COMPARISON_BASIS');
    if (!Array.isArray(period.sources) || period.sources.length > 30 || period.sources.some(s => !isObject(s) || !string(s.ref, 2048) || !string(s.label, 300))) fail('INVALID_SOURCES');
    if (!Array.isArray(period.notes) || period.notes.length > 30 || period.notes.some(n => typeof n !== 'string' || n.length > 1500)) fail('INVALID_NOTES');
  }
  if (!ids.has(model.selectedPeriod)) fail('INVALID_SELECTED_PERIOD');
  return model;
}

export function makeDataModel(model, selectedPeriod) {
  const selected = model.periods.find(period => period.id === selectedPeriod);
  if (!selected) fail('UNKNOWN_PERIOD');
  return { taskId: model.taskId, sourceRevision: model.sourceRevision, asOf: model.asOf, selectedPeriod, periods: model.periods, selected };
}

export function resolveBinding(value, dataModel) {
  if (!isObject(value)) return value;
  if (Object.keys(value).length !== 1 || !has(value, '@path') || typeof value['@path'] !== 'string') fail('UNSUPPORTED_BINDING');
  const pointer = value['@path'];
  if (!pointer.startsWith('/') || /~(?![01])/.test(pointer)) fail('INVALID_BINDING_PATH');
  let current = dataModel;
  for (const token of pointer.slice(1).split('/')) {
    const key = token.replaceAll('~1', '/').replaceAll('~0', '~');
    if (BLOCKED_KEYS.has(key) || current === null || typeof current !== 'object' || !has(current, key)) fail('INVALID_BINDING_PATH');
    current = current[key];
  }
  return current;
}

export function validateSurface(envelope, model) {
  if (!isObject(envelope) || envelope.version !== A2UI_VERSION || Object.keys(envelope).some(k => !['version', 'createSurface'].includes(k))) fail('UNSUPPORTED_A2UI_VERSION');
  const surface = envelope.createSurface;
  if (!isObject(surface) || surface.catalogId !== CATALOG_ID || !string(surface.surfaceId, 256)) fail('UNSUPPORTED_CATALOG');
  if (!Array.isArray(surface.components) || !surface.components.length || surface.components.length > 128) fail('INVALID_COMPONENTS');
  if (JSON.stringify(surface.dataModel) !== JSON.stringify(makeDataModel(model, model.selectedPeriod))) fail('SURFACE_MODEL_MISMATCH');
  const map = new Map();
  const allowedProps = {
    Column: ['children'], Row: ['children'], Card: ['child'], Text: ['text', 'variant'], Button: ['child', 'action'],
    RevenueMetrics: ['metrics'], RevenueComparison: ['comparison'], RevenueChart: ['period'], RevenueTable: ['metrics'], SourceLinks: ['links'], Notes: ['notes'],
  };
  for (const component of surface.components) {
    if (!isObject(component) || !/^[A-Za-z_][A-Za-z_0-9]*$/.test(component.id) || map.has(component.id) || !COMPONENTS.has(component.component)) fail('UNSUPPORTED_COMPONENT');
    if (Object.keys(component).some(k => !['id', 'component', ...allowedProps[component.component]].includes(k))) fail('UNSUPPORTED_COMPONENT_PROPERTY');
    if (['Column', 'Row'].includes(component.component) && (!Array.isArray(component.children) || component.children.length > 128 || component.children.some(c => typeof c !== 'string'))) fail('INVALID_CHILDREN');
    if (['Card', 'Button'].includes(component.component) && typeof component.child !== 'string') fail('INVALID_CHILD');
    if (component.component === 'Text') {
      const text = resolveBinding(component.text, surface.dataModel);
      if (typeof text !== 'string' || text.length > 4000 || !['heading', 'subheading', 'body', 'caption'].includes(component.variant || 'body')) fail('INVALID_TEXT');
    }
    if (component.component === 'Button') {
      const event = component.action?.event;
      const context = event?.context;
      if (!isObject(event) || event.name !== 'select_period' || !isObject(context) || context.taskId !== model.taskId || context.sourceRevision !== model.sourceRevision || !model.periods.some(p => p.id === context.periodId)) fail('UNSUPPORTED_ACTION');
      if (Object.keys(component.action).length !== 1 || Object.keys(event).some(k => !['name', 'context'].includes(k)) || Object.keys(context).some(k => !['taskId', 'sourceRevision', 'periodId'].includes(k))) fail('UNSUPPORTED_ACTION');
    }
    const fixedBindings = { RevenueMetrics: ['metrics', '/selected/metrics'], RevenueComparison: ['comparison', '/selected/comparison'], RevenueChart: ['period', '/selected'], RevenueTable: ['metrics', '/selected/metrics'], SourceLinks: ['links', '/selected/sources'], Notes: ['notes', '/selected/notes'] };
    if (fixedBindings[component.component]) {
      const [key, pointer] = fixedBindings[component.component];
      if (JSON.stringify(component[key]) !== JSON.stringify({ '@path': pointer })) fail('UNSUPPORTED_BINDING');
    }
    map.set(component.id, component);
  }
  if (!map.has('root')) fail('MISSING_ROOT');
  const visited = new Set();
  const visit = (id, stack = new Set()) => {
    if (stack.has(id) || visited.has(id) || !map.has(id) || stack.size > 20) fail('INVALID_COMPONENT_TREE');
    visited.add(id);
    const component = map.get(id);
    const next = new Set(stack).add(id);
    for (const child of component.children || (component.child ? [component.child] : [])) visit(child, next);
  };
  visit('root');
  if (visited.size !== map.size) fail('UNREACHABLE_COMPONENT');
  return surface;
}

export function selectionSnapshot(state) {
  return { taskId: state.model.taskId, sourceRevision: state.model.sourceRevision, selectedPeriod: state.selectedPeriod };
}

export function ingestResult(previous, result, recoveredSelection = null) {
  if (!isObject(result) || result.isError) fail('TOOL_RESULT_ERROR');
  const payload = result.structuredContent || result;
  const model = validateRevenueModel(payload.model);
  if (previous && (previous.model.taskId !== model.taskId || previous.model.sourceRevision !== model.sourceRevision)) fail('MODEL_SCOPE_MISMATCH');
  const incomingId = payload.a2ui?.length === 1 ? payload.a2ui[0]?.createSurface?.surfaceId : null;
  const resultSurfaceId = string(incomingId, 256) ? incomingId : null;
  // Every new surface comes from a tool request with an explicit selectedPeriod.
  // Re-delivery of the same surface and initial widget-state recovery keep local choice.
  const explicitModelSelection = previous && resultSurfaceId && resultSurfaceId !== previous.resultSurfaceId;
  const stored = explicitModelSelection ? null : previous ? selectionSnapshot(previous) : recoveredSelection;
  const canRecover = isObject(stored) && stored.taskId === model.taskId && stored.sourceRevision === model.sourceRevision && model.periods.some(p => p.id === stored.selectedPeriod);
  const selectedPeriod = canRecover ? stored.selectedPeriod : model.selectedPeriod;
  const state = { model, selectedPeriod, dataModel: makeDataModel(model, selectedPeriod), surface: null, surfaceError: null, resultSurfaceId };
  try {
    if (!Array.isArray(payload.a2ui) || payload.a2ui.length !== 1) fail('INVALID_A2UI_ENVELOPE');
    state.surface = validateSurface(payload.a2ui[0], model);
  } catch (error) {
    state.surfaceError = error.message;
  }
  return state;
}

export function selectPeriod(state, periodId, expectedScope = selectionSnapshot(state)) {
  if (expectedScope.taskId !== state.model.taskId || expectedScope.sourceRevision !== state.model.sourceRevision) fail('SELECTION_SCOPE_MISMATCH');
  return { ...state, selectedPeriod: periodId, dataModel: makeDataModel(state.model, periodId) };
}

export function safeSourceHref(ref) {
  try {
    const url = new URL(ref);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

export function textFallback(state, reason = '', { includeSources = true } = {}) {
  const selected = state.dataModel.selected;
  return [reason, `${selected.label} · 집계 기준 ${selected.through}`,
    ...selected.metrics.map(m => `${m.label}: ${formatMetric(m)}${m.kind === 'estimate' ? ' (추정)' : ''}`),
    formatComparison(selected.comparison), comparisonBasisLabel(selected.comparison.basis), ...selected.notes,
    ...(includeSources ? ['근거 자료:', ...selected.sources.map(source => `${source.label} · ${safeSourceHref(source.ref) || source.ref}`),
      ...(selected.sources.length ? [] : ['연결할 원본 링크가 없습니다.'])] : []),
    '같은 원자료로 기간 선택:',
    ...state.model.periods.map((p, i) => `${i + 1}. ${p.label}${p.id === state.selectedPeriod ? ' (선택됨)' : ''}`),
  ].filter(v => v !== '').join('\n');
}

/** Minimal host bridge. Selection never calls a server tool or executes an external action. */
export function createHostBridge(win, handlers = {}, options = {}) {
  // Per-widget identity and compact selection only. Transport, origin checks
  // and host capability handling stay identical for the revenue pilot.
  const appInfo = options.appInfo || { name: 'jh-a2ui-revenue', version: RENDERER_VERSION };
  const compactSelection = options.selectionProject || (snapshot => ({ taskId: snapshot.taskId, sourceRevision: snapshot.sourceRevision, selectedPeriod: snapshot.selectedPeriod }));
  const contextKey = options.contextKey || 'jhRevenueSelection';
  const cancelledMessage = options.cancelledMessage || '조회가 취소되었습니다. 대화의 기간과 수치를 확인해 주세요.';
  const allowUserMessages = options.allowUserMessages === true;
  const conservativeMessageErrors = options.conservativeMessageErrors === true;
  const emptyHostResult = result => isObject(result) && Object.keys(result).every(key => key === '_meta') &&
    (!has(result, '_meta') || isObject(result._meta));
  const pending = new Map();
  const prefix = `jh_revenue_${Math.random().toString(36).slice(2)}_`;
  let counter = 0;
  let ready = false;
  let stopped = false;
  let connecting = null;
  let fallbackActive = false;
  let hostCapabilities = {};
  let latestOpenaiOutput = win.openai?.toolOutput || null;
  let recoveredWidgetState = win.openai?.widgetState || null;
  let peerOrigin = null;
  let initId = null;
  const host = win.parent;
  const emit = (name, value) => handlers[name]?.(value);
  const post = value => host.postMessage(value, peerOrigin && peerOrigin !== 'null' ? peerOrigin : '*');
  const request = (method, params, timeout = 5000) => new Promise((resolve, reject) => {
    if (stopped || host === win) { reject(new Error('NO_MCP_HOST')); return; }
    const id = `${prefix}${++counter}`;
    if (method === 'ui/initialize') initId = id;
    const timer = win.setTimeout(() => { pending.delete(id); reject(new Error('HOST_RESPONSE_TIMEOUT')); }, timeout);
    pending.set(id, { resolve, reject, timer });
    try { post({ jsonrpc: '2.0', id, method, params }); }
    catch { win.clearTimeout(timer); pending.delete(id); reject(new Error('HOST_UNAVAILABLE')); }
  });
  const onMessage = event => {
    if (stopped || event.source !== host || host === win || !isObject(event.data) || event.data.jsonrpc !== '2.0') return;
    if (peerOrigin !== null && event.origin !== peerOrigin) return;
    const message = event.data;
    if (has(message, 'id') && pending.has(message.id)) {
      if (peerOrigin === null && message.id !== initId) return;
      if (has(message, 'method')) return;
      if (has(message, 'result') === has(message, 'error')) return;
      const transaction = pending.get(message.id);
      if (has(message, 'error') && (!isObject(message.error) || !Number.isInteger(message.error.code) || typeof message.error.message !== 'string')) return;
      if (message.id === initId && !message.error) {
        if (!isObject(message.result) || message.result.protocolVersion !== MCP_APPS_PROTOCOL_VERSION || !isObject(message.result.hostCapabilities)) {
          win.clearTimeout(transaction.timer); pending.delete(message.id); transaction.reject(new Error('UNSUPPORTED_HOST_PROTOCOL')); return;
        }
        peerOrigin = event.origin;
        hostCapabilities = message.result.hostCapabilities;
        fallbackActive = false;
        // Finish the validated handshake synchronously. A result delivered as
        // soon as the host sees initialized must not wait for connect's await.
        ready = true;
        if (isObject(message.result.hostContext)) emit('onContext', message.result.hostContext);
        try { post({ jsonrpc: '2.0', method: 'ui/notifications/initialized', params: {} }); }
        catch {
          ready = false; win.clearTimeout(transaction.timer); pending.delete(message.id);
          transaction.reject(new Error('HOST_UNAVAILABLE')); return;
        }
        emit('onReady', 'mcp');
      }
      win.clearTimeout(transaction.timer); pending.delete(message.id);
      if (message.error) transaction.reject(Object.assign(new Error('HOST_REQUEST_REJECTED'), { rpcCode: message.error.code }));
      else transaction.resolve(message.result);
      return;
    }
    if (!ready || has(message, 'result') || has(message, 'error')) return;
    if (has(message, 'id') && message.method !== 'ui/resource-teardown') return;
    if (message.method === 'ui/notifications/tool-result' && isObject(message.params)) emit('onResult', message.params);
    else if (message.method === 'ui/notifications/host-context-changed' && isObject(message.params)) emit('onContext', message.params);
    else if (message.method === 'ui/notifications/tool-cancelled') emit('onError', cancelledMessage);
    else if (message.method === 'ui/resource-teardown' && has(message, 'id')) { post({ jsonrpc: '2.0', id: message.id, result: {} }); dispose(); }
  };
  const onOpenAiGlobals = event => {
    const globals = event.detail?.globals;
    if (!isObject(globals) || stopped) return;
    if (has(globals, 'widgetState')) {
      recoveredWidgetState = globals.widgetState;
      emit('onWidgetState', recoveredWidgetState);
    }
    if (has(globals, 'toolOutput')) {
      latestOpenaiOutput = globals.toolOutput;
      if (fallbackActive && latestOpenaiOutput) emit('onResult', latestOpenaiOutput);
    }
  };
  const dispose = () => {
    clearReturn();
    stopped = true;
    ready = false;
    win.removeEventListener('message', onMessage);
    win.removeEventListener('openai:set_globals', onOpenAiGlobals);
    for (const transaction of pending.values()) { win.clearTimeout(transaction.timer); transaction.reject(new Error('WIDGET_CLOSED')); }
    pending.clear();
  };
  win.addEventListener('message', onMessage);
  win.addEventListener('openai:set_globals', onOpenAiGlobals);
  const activateFallback = () => {
    fallbackActive = true;
    const output = latestOpenaiOutput || win.openai?.toolOutput;
    if (output) emit('onResult', output);
    emit('onReady', win.openai ? 'openai' : 'text');
  };
  const connect = () => {
    if (stopped) return Promise.resolve(false);
    if (ready) return Promise.resolve(true);
    if (connecting) return connecting;
    if (host === win) { activateFallback(); return Promise.resolve(false); }
    fallbackActive = false;
    connecting = (async () => {
      try {
        await request('ui/initialize', { appInfo, appCapabilities: { availableDisplayModes: ['inline'] }, protocolVersion: MCP_APPS_PROTOCOL_VERSION });
        return ready && !stopped;
      } catch {
        if (!stopped) activateFallback();
        return false;
      } finally { connecting = null; }
    })();
    return connecting;
  };
  const saveWidgetState = snapshot => {
    if (stopped || typeof win.openai?.setWidgetState !== 'function') return false;
    const compact = compactSelection(snapshot);
    try {
      // The documented OpenAI extension is synchronous. Save every local
      // selection before waiting for a separate model-context acknowledgement.
      win.openai.setWidgetState(compact);
      recoveredWidgetState = compact;
      return true;
    } catch { return false; }
  };
  const updateModelContext = async snapshot => {
    if (!ready || stopped || !isObject(hostCapabilities.updateModelContext?.structuredContent)) return false;
    try {
      const result = await request('ui/update-model-context', { structuredContent: { [contextKey]: compactSelection(snapshot) } });
      return allowUserMessages ? emptyHostResult(result) : isObject(result) && result.isError !== true;
    } catch { return false; }
  };
  const persistSelection = async snapshot => {
    const stateSaved = saveWidgetState(snapshot);
    return { stateSaved, contextSaved: await updateModelContext(snapshot) };
  };
  const canSendUserMessage = () => allowUserMessages && ready && !stopped &&
    isObject(hostCapabilities.message?.text) && isObject(hostCapabilities.updateModelContext?.structuredContent);
  const sendUserMessage = async text => {
    if (!canSendUserMessage()) return { status: 'unsupported' };
    if (typeof text !== 'string' || !text.trim()) return { status: 'rejected' };
    try {
      const result = await request('ui/message', { role: 'user', content: [{ type: 'text', text }] });
      if (isObject(result) && result.isError === true) return { status: 'rejected' };
      // Only the standard empty result (with optional MCP metadata) confirms
      // acceptance. An unexpected reply cannot prove that delivery failed.
      return { status: emptyHostResult(result) ? 'accepted' : 'unknown' };
    } catch (error) {
      // Only invalid request, unknown method or invalid params establish
      // pre-dispatch rejection for a conservative host. An internal failure
      // can follow a delivered message, just like a timeout or teardown.
      const rejected = error?.message === 'HOST_REQUEST_REJECTED' &&
        (!conservativeMessageErrors || [-32600, -32601, -32602].includes(error.rpcCode));
      return { status: rejected ? 'rejected' : 'unknown' };
    }
  };
  // Only opt-in screens track a return. Never persist a URL or replay a request.
  let clearReturn = () => {};
  const activations = new WeakMap();
  const openSourceFrom = async (link, ref) => {
    if (stopped || !link.isConnected || link.href !== safeSourceHref(ref)) return false;
    const last = activations.get(link);
    const now = win.performance.now();
    if (last && (last.pending || now - last.time < 500)) return true;
    const attempt = {pending: true, time: now};
    activations.set(link, attempt);
    clearReturn();
    const doc = link.ownerDocument;
    let left = false;
    const leave = () => { left = true; };
    const resume = () => {
      if (!left || doc.hidden) return;
      cleanup();
      if (!stopped && link.isConnected && link.href === safeSourceHref(ref) &&
          (!doc.activeElement || doc.activeElement === doc.body)) link.focus({preventScroll: true});
    };
    const visibility = () => doc.hidden ? leave() : resume();
    const cleanup = () => {
      win.removeEventListener('blur', leave);
      win.removeEventListener('focus', resume);
      doc.removeEventListener('visibilitychange', visibility);
      win.clearTimeout(timer);
      if (clearReturn === cleanup) clearReturn = () => {};
    };
    const timer = win.setTimeout(cleanup, 120000);
    clearReturn = cleanup;
    win.addEventListener('blur', leave);
    win.addEventListener('focus', resume);
    doc.addEventListener('visibilitychange', visibility);
    const opened = await openSource(ref);
    attempt.pending = false;
    if (!opened) { cleanup(); activations.delete(link); }
    return opened;
  };
  const openSource = async ref => {
    const href = safeSourceHref(ref);
    if (!href || stopped) return false;
    if (ready && isObject(hostCapabilities.openLinks)) {
      try { const result = await request('ui/open-link', { url: href }); return isObject(result) && result.isError !== true; }
      catch { return false; }
    }
    if (typeof win.openai?.openExternal !== 'function') return false;
    try { await win.openai.openExternal({ href, redirectUrl: false }); return true; }
    catch { return false; }
  };
  const notifySize = height => {
    if (ready && !stopped && Number.isFinite(height) && height > 0) post({ jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { height: Math.ceil(height) } });
  };
  // MCP update-model-context is one-way model context, not a UI-state store.
  // Only the documented, optional OpenAI widgetState extension restores state.
  return { connect, persistSelection, saveWidgetState, updateModelContext, canSendUserMessage, sendUserMessage, openSource, openSourceFrom, notifySize, dispose,
    getRecoveredSelection: () => recoveredWidgetState || win.openai?.widgetState || null };
}

function element(doc, tag, text, className) {
  const node = doc.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function renderMetrics(doc, metrics, target) {
  // Retain the existing catalog entry for older surfaces, using the same data table.
  renderTable(doc, metrics.filter(m => ['revenue', 'actualWorkdays', 'dailyAverage', 'monthForecast'].includes(m.id)), target);
}

function renderTable(doc, metrics, target) {
  target.replaceChildren(); target.className = 'jh-table-wrap';
  const table = element(doc, 'table');
  const caption = element(doc, 'caption', '원본 수치와 계산 결과');
  const head = element(doc, 'thead'); const header = element(doc, 'tr');
  for (const label of ['항목', '금액·수치', '구분']) { const th = element(doc, 'th', label); th.scope = 'col'; header.append(th); }
  head.append(header); const body = element(doc, 'tbody');
  for (const metric of metrics) {
    const kind = metric.value === null ? 'unavailable' : metric.kind;
    const row = element(doc, 'tr'); row.dataset.metricId = metric.id; row.dataset.kind = kind;
    const label = element(doc, 'th', metric.label, 'jh-metric-label'); label.scope = 'row';
    const status = element(doc, 'td'); status.append(element(doc, 'span', KIND_LABEL[kind], `jh-badge jh-badge-${kind}`));
    row.append(label, element(doc, 'td', formatMetric(metric), 'jh-metric-value'), status); body.append(row);
  }
  table.append(caption, head, body); target.append(table);
}

function renderComparison(doc, comparison, target) {
  target.className = 'jh-table-wrap jh-comparison';
  const table = element(doc, 'table'), body = element(doc, 'tbody');
  table.append(element(doc, 'caption', '전년 비교'));
  for (const [name, value] of [['결과', formatComparison(comparison)], ['비교 기준', comparisonBasisLabel(comparison.basis)]]) {
    if (!value) continue;
    const row = element(doc, 'tr'), label = element(doc, 'th', name); label.scope = 'row';
    row.append(label, element(doc, 'td', value)); body.append(row);
  }
  table.append(body); target.replaceChildren(table);
}

function renderChart(doc, period, target) {
  target.replaceChildren(); target.className = 'jh-figure';
  const selectedMetrics = period.metrics.filter(m => ['revenue', 'monthForecast', 'priorYearRevenue'].includes(m.id));
  target.append(element(doc, 'h3', '실적과 예상액 비교'));
  const bars = selectedMetrics.filter(m => m.value !== null && m.kind !== 'unavailable');
  if (!bars.length) { target.append(element(doc, 'p', '그래프로 표시할 자료가 없습니다.')); return; }
  const ns = 'http://www.w3.org/2000/svg';
  const max = Math.max(1, ...bars.map(m => Math.abs(m.value)));
  bars.forEach(metric => {
    const row = element(doc, 'div', undefined, 'jh-chart-row');
    const labels = element(doc, 'div', undefined, 'jh-chart-label');
    labels.append(element(doc, 'span', `${metric.label}${metric.kind === 'estimate' ? ' · 추정' : ''}`), element(doc, 'strong', formatMetric(metric)));
    const svg = doc.createElementNS(ns, 'svg'); svg.setAttribute('viewBox', '0 0 600 28'); svg.setAttribute('class', 'jh-chart'); svg.setAttribute('aria-hidden', 'true');
    const track = doc.createElementNS(ns, 'rect'); track.setAttribute('x', '0'); track.setAttribute('y', '0'); track.setAttribute('width', '600'); track.setAttribute('height', '27'); track.setAttribute('rx', '5'); track.setAttribute('class', 'jh-bar-track');
    const bar = doc.createElementNS(ns, 'rect'); bar.setAttribute('x', '0'); bar.setAttribute('y', '0'); bar.setAttribute('width', `${Math.abs(metric.value) / max * 600}`); bar.setAttribute('height', '27'); bar.setAttribute('rx', '5'); bar.setAttribute('class', metric.kind === 'estimate' ? 'jh-bar-estimate' : 'jh-bar-actual');
    svg.append(track, bar); row.append(labels, svg); target.append(row);
  });
  target.append(element(doc, 'p', '원 단위 · 점선 막대는 추정입니다.', 'jh-caption'));
}

function renderSources(doc, sources, target, openSource) {
  target.replaceChildren(); target.append(element(doc, 'h3', '근거 자료'));
  const list = element(doc, 'ul');
  if (!sources.length) list.append(element(doc, 'li', '연결할 원본 링크가 없습니다.'));
  for (const source of sources) {
    const li = element(doc, 'li'); const href = safeSourceHref(source.ref);
    if (href) {
      const link = element(doc, 'a', source.label); link.href = href; link.target = '_blank'; link.rel = 'noopener noreferrer';
      link.addEventListener('click', event => { event.preventDefault(); void openSource(href); });
      li.append(link);
    }
    else li.textContent = `${source.label} · ${source.ref}`;
    list.append(li);
  }
  target.append(list);
}

export function mountRevenueWidget(win, doc, root) {
  let state = null;
  let disposed = false;
  let updateBindings = null;
  let selectionSequence = 0;
  let selectionInFlight = false;
  let lastAttemptedSnapshot = null;
  let contextEpoch = 0;
  let noDataTimer = null;
  const live = element(doc, 'p', '', 'jh-live'); live.setAttribute('role', 'status'); live.setAttribute('aria-live', 'polite');
  const recoveryNotice = element(doc, 'p', '', 'jh-caption');
  const content = element(doc, 'div');
  const openSource = async href => {
    if (!await bridge.openSource(href) && !disposed) live.textContent = `출처를 열지 못했습니다. 링크 주소를 복사해 확인해 주세요. ${href}`;
  };
  const attach = () => { if (!root.contains(content)) root.replaceChildren(content, live, recoveryNotice); };
  const persistLatest = async () => {
    if (disposed || !state) return;
    // Widget state is saved synchronously for every click, even while an older
    // model-context request is awaiting its response.
    const stateSaved = bridge.saveWidgetState(selectionSnapshot(state));
    recoveryNotice.textContent = stateSaved ? '' : '현재 화면의 기간 선택만 유지됩니다. 화면을 다시 열면 기간을 확인해 주세요.';
    if (selectionInFlight) return;
    selectionInFlight = true;
    try {
      while (!disposed && state && `${contextEpoch}:${JSON.stringify(selectionSnapshot(state))}` !== lastAttemptedSnapshot) {
        const snapshot = selectionSnapshot(state); const encoded = `${contextEpoch}:${JSON.stringify(snapshot)}`;
        await bridge.updateModelContext(snapshot);
        // Deduplicate attempts, including an unsupported host. The UI only
        // confirms the local selection; it never claims persistence succeeded.
        lastAttemptedSnapshot = encoded;
      }
    } finally { selectionInFlight = false; }
  };
  const showFallback = reason => {
    updateBindings = null;
    content.replaceChildren();
    if (!state) { content.append(element(doc, 'p', reason || '매출 자료를 받지 못했습니다. 대화의 수치와 기간 번호로 이어가 주세요.', 'jh-fallback')); return; }
    const buttons = element(doc, 'div', undefined, 'jh-row');
    state.model.periods.forEach((period, i) => {
      const button = element(doc, 'button', `${i + 1}. ${period.label}`); button.type = 'button'; button.setAttribute('aria-pressed', String(period.id === state.selectedPeriod));
      button.addEventListener('click', () => choose(period.id)); buttons.append(button);
    });
    const sources = element(doc, 'section');
    renderSources(doc, state.dataModel.selected.sources, sources, openSource);
    content.append(element(doc, 'p', textFallback(state, reason, { includeSources: false }), 'jh-fallback'), sources, buttons);
  };
  const buildSurface = () => {
    if (!state.surface) { showFallback('화면 구성에 문제가 있어 같은 기간의 문자 화면으로 이어갑니다.'); return; }
    const map = new Map(state.surface.components.map(c => [c.id, c]));
    const updates = [];
    const draw = id => {
      const c = map.get(id); let node;
      if (['Column', 'Row', 'Card'].includes(c.component)) {
        node = element(doc, 'div', undefined, `jh-${c.component.toLowerCase()}`);
        for (const child of c.children || [c.child]) node.append(draw(child));
      } else if (c.component === 'Text') {
        node = element(doc, c.variant === 'heading' ? 'h1' : c.variant === 'subheading' ? 'h2' : 'p', undefined, c.variant === 'caption' ? 'jh-caption' : '');
        updates.push(() => { node.textContent = resolveBinding(c.text, state.dataModel); });
      } else if (c.component === 'Button') {
        node = element(doc, 'button'); node.type = 'button'; node.append(draw(c.child));
        const context = c.action.event.context;
        node.addEventListener('click', () => choose(context.periodId, context));
        updates.push(() => node.setAttribute('aria-pressed', String(context.periodId === state.selectedPeriod)));
      } else {
        node = element(doc, 'section');
        updates.push(() => {
          if (c.component === 'RevenueMetrics') renderMetrics(doc, resolveBinding(c.metrics, state.dataModel), node);
          else if (c.component === 'RevenueTable') renderTable(doc, resolveBinding(c.metrics, state.dataModel), node);
          else if (c.component === 'RevenueChart') renderChart(doc, resolveBinding(c.period, state.dataModel), node);
          else if (c.component === 'RevenueComparison') renderComparison(doc, resolveBinding(c.comparison, state.dataModel), node);
          else if (c.component === 'SourceLinks') renderSources(doc, resolveBinding(c.links, state.dataModel), node, openSource);
          else if (c.component === 'Notes') {
            node.className = 'jh-notes';
            const details = element(doc, 'details'); details.append(element(doc, 'summary', '계산 기준·자료 한계'));
            details.append(...resolveBinding(c.notes, state.dataModel).map(note => element(doc, 'p', note))); node.replaceChildren(details);
          }
        });
      }
      node.dataset.componentId = id;
      return node;
    };
    content.replaceChildren(draw('root'));
    updateBindings = () => updates.forEach(update => update());
    updateBindings();
  };
  const choose = (periodId, scope) => {
    if (disposed || !state || periodId === state.selectedPeriod) return;
    try {
      state = selectPeriod(state, periodId, scope); selectionSequence += 1;
      if (updateBindings) updateBindings(); else showFallback('같은 기간의 문자 화면입니다.');
      live.textContent = `${state.dataModel.selected.label} 선택됨. ${state.dataModel.selected.through}까지의 자료입니다.`;
      void persistLatest(); bridge.notifySize(root.scrollHeight);
    } catch { live.textContent = '이 선택을 현재 자료에 적용할 수 없습니다. 마지막으로 확인한 기간을 유지합니다.'; }
  };
  const accept = result => {
    if (disposed) return;
    win.clearTimeout(noDataTimer); noDataTimer = null;
    try {
      state = ingestResult(state, result, bridge.getRecoveredSelection());
      attach();
      buildSurface();
      live.textContent = `${state.dataModel.selected.label} · 자료 기준 ${state.dataModel.selected.through}`;
      void persistLatest(); bridge.notifySize(root.scrollHeight);
    } catch {
      attach();
      if (!state) showFallback('');
      live.textContent = '새 응답과 현재 자료의 연결을 확인하지 못했습니다. 마지막 기간을 유지하며 대화에서 확인해 주세요.';
    }
  };
  const bridge = createHostBridge(win, {
    onResult: accept,
    onError: text => { win.clearTimeout(noDataTimer); noDataTimer = null; attach(); if (!state) showFallback(text); live.textContent = text; },
    onReady: mode => {
      if (mode === 'mcp') {
        contextEpoch += 1;
        if (state) { void persistLatest(); bridge.notifySize(root.scrollHeight); }
      } else if (!state) {
        win.clearTimeout(noDataTimer); noDataTimer = null;
        attach(); showFallback('매출 화면을 연결하지 못했습니다. 대화의 수치와 기간 번호로 이어가 주세요.');
      }
    },
    onContext: context => { if (['light', 'dark'].includes(context.theme)) doc.documentElement.style.colorScheme = context.theme; },
  });
  noDataTimer = win.setTimeout(() => {
    noDataTimer = null;
    if (!state && !disposed) {
      attach(); showFallback('아직 매출 자료가 도착하지 않았습니다. 도착하면 자동으로 표시됩니다. 대화의 수치와 기간 번호로 이어갈 수 있습니다.');
      bridge.notifySize(root.scrollHeight);
    }
  }, 5000);
  void bridge.connect();
  const resize = typeof win.ResizeObserver === 'function' ? new win.ResizeObserver(() => bridge.notifySize(root.scrollHeight)) : null;
  resize?.observe(root);
  return { getState: () => state, accept, choose,
    dispose: () => { disposed = true; win.clearTimeout(noDataTimer); resize?.disconnect(); bridge.dispose(); },
    getSelectionSequence: () => selectionSequence };
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const root = document.getElementById('jh-a2ui-root');
  if (root) mountRevenueWidget(window, document, root);
}
