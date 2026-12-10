// Restricted, read-only tropical catalog. Signals and execution remain distinct.
import {createHostBridge, safeSourceHref} from '../renderer.js';
import {formatTropicalMetric, tropicalText} from './presentation.mjs';

export const A2UI_VERSION = '1.0';
export const RENDERER_VERSION = '0.1.1';
export const CATALOG_ID = 'urn:jh:a2ui:tropical:0.1.0';
const MODEL_SCHEMA = 'jh.a2ui.tropical.v1';
const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const COMPONENTS = {
  Column: ['children'], Row: ['children'], Card: ['child'], Text: ['text', 'variant'], Button: ['child', 'action'],
  TropicalCard: ['instrument'], TropicalSignals: ['instrument'], TropicalTable: ['instrument'], TropicalChart: ['instrument'],
  SourceLinks: ['links'], Notes: ['notes'],
};
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const string = (value, max = 1000) => typeof value === 'string' && value.length > 0 && value.length <= max;
const fail = code => {throw new Error(code);};
const exact = (value, keys) => isObject(value) && keys.every(key => has(value, key)) && Object.keys(value).every(key => keys.includes(key));
const date = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value + 'T00:00:00Z')) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
const nullable = (value, check) => value === null || check(value);
const decimal = value => string(value, 80) && /^(?:\d+(?:\.\d+)?|\d+\/[1-9]\d*)$/.test(value);
const positive = value => decimal(value) && !/^0+(?:\.0+|\/[1-9]\d*)?$/.test(value);
const refs = value => Array.isArray(value) && value.length <= 40 && value.every(ref => string(ref, 2048));
const METRIC_IDS = ['close', 'sma5', 'sma10', 'sma20', 'sma50', 'sma150', 'sma200', 'theoreticalQuantity', 'wholeShareQuantity'];

/** Browser-safe checks of the normalized model; no signal or price calculation. */
export function validateTropicalModel(model) {
  if (!exact(model, ['schema', 'taskId', 'sourceRevision', 'asOf', 'selectedInstrumentId', 'instruments', 'readOnly', 'ordersEnabled']) ||
      model.schema !== MODEL_SCHEMA || model.readOnly !== true || model.ordersEnabled !== false) fail('INVALID_TROPICAL_MODEL');
  if (!string(model.taskId, 256) || !string(model.sourceRevision, 256) || !date(model.asOf) || !string(model.selectedInstrumentId, 100)) fail('INVALID_MODEL_SCOPE');
  if (!Array.isArray(model.instruments) || model.instruments.length < 1 || model.instruments.length > 30) fail('INVALID_INSTRUMENT_COUNT');
  const ids = new Set();
  for (const instrument of model.instruments) {
    if (!exact(instrument, ['id', 'label', 'market', 'quote', 'metrics', 'series', 'alignment', 'profit', 'execution', 'sources', 'notes']) ||
        !string(instrument.id, 100) || ids.has(instrument.id) || !string(instrument.label, 200) || !string(instrument.market, 40)) fail('INVALID_INSTRUMENT');
    ids.add(instrument.id);
    const quote = instrument.quote;
    if (!exact(quote, ['date', 'value', 'sourceRef']) || !nullable(quote.date, date) || !nullable(quote.value, positive) || !nullable(quote.sourceRef, ref => string(ref, 2048))) fail('INVALID_QUOTE');
    if (!Array.isArray(instrument.metrics) || instrument.metrics.length !== METRIC_IDS.length) fail('INVALID_METRICS');
    const metricIds = new Set();
    for (const [index, metric] of instrument.metrics.entries()) {
      if (!exact(metric, ['id', 'label', 'value', 'unit', 'kind']) || metric.id !== METRIC_IDS[index] || metricIds.has(metric.id) || !string(metric.label, 200) ||
          !nullable(metric.value, decimal) || !['KRW', 'shares'].includes(metric.unit) || !['observed', 'calculated', 'theoretical', 'unavailable'].includes(metric.kind) ||
          (metric.value === null) !== (metric.kind === 'unavailable') || metric.unit !== (index < 7 ? 'KRW' : 'shares') ||
          index < 7 && !nullable(metric.value, positive) || metric.id === 'wholeShareQuantity' && !nullable(metric.value, value => /^\d+$/.test(value))) fail('INVALID_METRIC');
      metricIds.add(metric.id);
    }
    if (!Array.isArray(instrument.series) || instrument.series.length > 260) fail('INVALID_SERIES');
    let previousDate = '';
    for (const point of instrument.series) {
      if (!exact(point, ['date', 'close', 'plotValue', 'sourceRef']) || !date(point.date) || point.date <= previousDate || !positive(point.close) ||
          !Number.isFinite(point.plotValue) || point.plotValue <= 0 || !string(point.sourceRef, 2048)) fail('INVALID_SERIES_POINT');
      previousDate = point.date;
    }
    const alignment = instrument.alignment;
    if (!exact(alignment, ['status', 'label', 'formedOn', 'evidenceRefs']) || !['aligned', 'new_alignment', 'not_aligned', 'unverified'].includes(alignment.status) ||
        !string(alignment.label, 500) || !nullable(alignment.formedOn, date) || !refs(alignment.evidenceRefs)) fail('INVALID_ALIGNMENT');
    const profit = instrument.profit;
    if (!exact(profit, ['status', 'label', 'stages', 'signalDate', 'theoreticalQuantity', 'wholeShareQuantity', 'requiresRoundingPolicy', 'evidenceRefs']) ||
        !['signal', 'completed', 'none', 'unverified', 'no_active_cycle'].includes(profit.status) || !string(profit.label, 500) ||
        !Array.isArray(profit.stages) || profit.stages.length > 4 || new Set(profit.stages).size !== profit.stages.length || profit.stages.some(stage => ![5, 10, 20, 50].includes(stage)) ||
        !nullable(profit.signalDate, date) || !nullable(profit.theoreticalQuantity, decimal) || !nullable(profit.wholeShareQuantity, value => string(value, 80) && /^\d+$/.test(value)) ||
        !nullable(profit.requiresRoundingPolicy, value => typeof value === 'boolean') || !refs(profit.evidenceRefs)) fail('INVALID_PROFIT');
    const execution = instrument.execution;
    if (!exact(execution, ['status', 'label', 'events']) || !['unknown', 'owner_reported', 'broker_verified', 'mixed'].includes(execution.status) ||
        !string(execution.label, 500) || !Array.isArray(execution.events) || execution.events.length > 100) fail('INVALID_EXECUTION');
    for (const event of execution.events) {
      if (!exact(event, ['sourceRef', 'date', 'stage', 'state', 'quantity', 'verification']) || !string(event.sourceRef, 2048) ||
          !nullable(event.date, date) || !nullable(event.stage, value => [5, 10, 20, 50].includes(value)) ||
          !['unfilled', 'partial', 'completed', 'unknown'].includes(event.state) || !nullable(event.quantity, decimal) ||
          !['owner_reported', 'broker_verified'].includes(event.verification)) fail('INVALID_EXECUTION_EVENT');
    }
    if (!Array.isArray(instrument.sources) || instrument.sources.length > 40 || instrument.sources.some(source =>
      !exact(source, ['ref', 'label']) || !string(source.ref, 2048) || !string(source.label, 300))) fail('INVALID_SOURCES');
    if (!Array.isArray(instrument.notes) || instrument.notes.length > 20 || instrument.notes.some(note => !string(note, 1500))) fail('INVALID_NOTES');
  }
  if (!ids.has(model.selectedInstrumentId)) fail('INVALID_SELECTED_INSTRUMENT');
  return model;
}

export function makeDataModel(model, selectedInstrumentId) {
  const selected = model.instruments.find(instrument => instrument.id === selectedInstrumentId);
  if (!selected) fail('UNKNOWN_INSTRUMENT');
  return {taskId: model.taskId, sourceRevision: model.sourceRevision, asOf: model.asOf,
    selectedInstrumentId, instruments: model.instruments, selected};
}

export function resolveBinding(value, dataModel) {
  if (!isObject(value)) return value;
  if (!exact(value, ['@path']) || typeof value['@path'] !== 'string') fail('UNSUPPORTED_BINDING');
  const pointer = value['@path'];
  if (!pointer.startsWith('/') || /~(?![01])/.test(pointer)) fail('INVALID_BINDING_PATH');
  let current = dataModel;
  for (const token of pointer.slice(1).split('/')) {
    const key = token.replaceAll('~1', '/').replaceAll('~0', '~');
    if (BLOCKED_KEYS.has(key) || !isObject(current) && !Array.isArray(current) || !has(current, key)) fail('INVALID_BINDING_PATH');
    current = current[key];
  }
  return current;
}

export function validateSurface(envelope, model) {
  if (!exact(envelope, ['version', 'createSurface']) || envelope.version !== A2UI_VERSION) fail('UNSUPPORTED_A2UI_VERSION');
  const surface = envelope.createSurface;
  if (!exact(surface, ['surfaceId', 'catalogId', 'sendDataModel', 'components', 'dataModel']) || surface.catalogId !== CATALOG_ID ||
      !string(surface.surfaceId, 256) || surface.sendDataModel !== false) fail('UNSUPPORTED_CATALOG');
  if (!Array.isArray(surface.components) || !surface.components.length || surface.components.length > 128) fail('INVALID_COMPONENTS');
  if (JSON.stringify(surface.dataModel) !== JSON.stringify(makeDataModel(model, model.selectedInstrumentId))) fail('SURFACE_MODEL_MISMATCH');
  const map = new Map();
  for (const component of surface.components) {
    if (!isObject(component) || !/^[A-Za-z_][A-Za-z_0-9]*$/.test(component.id) || map.has(component.id) || !has(COMPONENTS, component.component)) fail('UNSUPPORTED_COMPONENT');
    if (Object.keys(component).some(key => !['id', 'component', ...COMPONENTS[component.component]].includes(key))) fail('UNSUPPORTED_COMPONENT_PROPERTY');
    if (['Column', 'Row'].includes(component.component) && (!Array.isArray(component.children) || component.children.length > 128 || component.children.some(child => typeof child !== 'string'))) fail('INVALID_CHILDREN');
    if (['Card', 'Button'].includes(component.component) && typeof component.child !== 'string') fail('INVALID_CHILD');
    if (component.component === 'Text' && (typeof resolveBinding(component.text, surface.dataModel) !== 'string' ||
        resolveBinding(component.text, surface.dataModel).length > 4000 || !['heading', 'subheading', 'body', 'caption'].includes(component.variant || 'body'))) fail('INVALID_TEXT');
    if (component.component === 'Button') {
      const event = component.action?.event, context = event?.context;
      if (!exact(component.action, ['event']) || !exact(event, ['name', 'context']) || event.name !== 'select_instrument' ||
          !exact(context, ['taskId', 'sourceRevision', 'instrumentId']) || context.taskId !== model.taskId || context.sourceRevision !== model.sourceRevision ||
          !model.instruments.some(instrument => instrument.id === context.instrumentId)) fail('UNSUPPORTED_ACTION');
    }
    const binding = component.component.startsWith('Tropical') ? ['instrument', '/selected'] :
      component.component === 'SourceLinks' ? ['links', '/selected/sources'] : component.component === 'Notes' ? ['notes', '/selected/notes'] : null;
    if (binding && JSON.stringify(component[binding[0]]) !== JSON.stringify({'@path': binding[1]})) fail('UNSUPPORTED_BINDING');
    map.set(component.id, component);
  }
  if (!map.has('root')) fail('MISSING_ROOT');
  const visited = new Set();
  const visit = (id, stack = new Set()) => {
    if (stack.has(id) || visited.has(id) || !map.has(id) || stack.size > 20) fail('INVALID_COMPONENT_TREE');
    visited.add(id);
    const component = map.get(id), next = new Set(stack).add(id);
    for (const child of component.children || (component.child ? [component.child] : [])) visit(child, next);
  };
  visit('root');
  if (visited.size !== map.size) fail('UNREACHABLE_COMPONENT');
  return surface;
}

export function selectionSnapshot(state) {
  return {taskId: state.model.taskId, sourceRevision: state.model.sourceRevision, selectedInstrumentId: state.selectedInstrumentId};
}

export function ingestResult(previous, result, recoveredSelection = null) {
  if (!isObject(result) || result.isError) fail('TOOL_RESULT_ERROR');
  const payload = result.structuredContent || result, model = validateTropicalModel(payload.model);
  if (previous && (previous.model.taskId !== model.taskId || previous.model.sourceRevision !== model.sourceRevision)) fail('MODEL_SCOPE_MISMATCH');
  const incomingId = payload.a2ui?.length === 1 ? payload.a2ui[0]?.createSurface?.surfaceId : null;
  const resultSurfaceId = string(incomingId, 256) ? incomingId : null;
  const explicitSelection = previous && resultSurfaceId && resultSurfaceId !== previous.resultSurfaceId;
  const stored = explicitSelection ? null : previous ? selectionSnapshot(previous) : recoveredSelection;
  const canRecover = isObject(stored) && stored.taskId === model.taskId && stored.sourceRevision === model.sourceRevision &&
    model.instruments.some(instrument => instrument.id === stored.selectedInstrumentId);
  const selectedInstrumentId = canRecover ? stored.selectedInstrumentId : model.selectedInstrumentId;
  const state = {model, selectedInstrumentId, dataModel: makeDataModel(model, selectedInstrumentId), surface: null, surfaceError: null, resultSurfaceId};
  try {
    if (!Array.isArray(payload.a2ui) || payload.a2ui.length !== 1) fail('INVALID_A2UI_ENVELOPE');
    state.surface = validateSurface(payload.a2ui[0], model);
  } catch (error) {state.surfaceError = error.message;}
  return state;
}

export function selectInstrument(state, instrumentId, expectedScope = selectionSnapshot(state)) {
  if (expectedScope.taskId !== state.model.taskId || expectedScope.sourceRevision !== state.model.sourceRevision) fail('SELECTION_SCOPE_MISMATCH');
  return {...state, selectedInstrumentId: instrumentId, dataModel: makeDataModel(state.model, instrumentId)};
}

export function textFallback(state, reason = '', {includeSources = true} = {}) {
  return [reason, tropicalText({...state.model, selectedInstrumentId: state.selectedInstrumentId}, {includeSources})].filter(Boolean).join('\n');
}

export function signalClass(kind, status) {
  if (kind === 'alignment' && ['aligned', 'new_alignment'].includes(status)) return 'jh-signal-aligned';
  if (kind === 'profit' && status === 'signal') return 'jh-signal-take-profit';
  return 'jh-signal-neutral';
}

function element(doc, tag, text, className) {
  const node = doc.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
const quoteText = instrument => formatTropicalMetric({value: instrument.quote.value, unit: 'KRW', kind: instrument.quote.value === null ? 'unavailable' : 'observed'});
const kindLabel = kind => ({observed: '제공 원자료', calculated: '기존 규칙 계산', theoretical: '이론 수량 · 실행 아님', unavailable: '자료 없음'})[kind];
const executionStateLabel = state => ({unfilled: '미체결', partial: '부분 체결', completed: '체결 완료', unknown: '체결 상태 미확인'})[state];
function renderCard(doc, instrument, target) {
  // Older surfaces may still request TropicalCard; render its data without a card.
  target.className = 'jh-table-wrap jh-tropical-card'; target.dataset.instrumentId = instrument.id;
  const table = element(doc, 'table'), body = element(doc, 'tbody');
  for (const [name, value] of [['종목', `${instrument.label} · ${instrument.market}`], ['제공 가격', quoteText(instrument)], ['가격 기준일', instrument.quote.date || '미확인']]) {
    const row = element(doc, 'tr'), label = element(doc, 'th', name); label.scope = 'row';
    row.append(label, element(doc, 'td', value)); body.append(row);
  }
  table.append(body); target.replaceChildren(table);
}

function renderSignals(doc, instrument, target) {
  target.className = 'jh-table-wrap jh-tropical-signals'; target.dataset.instrumentId = instrument.id; target.replaceChildren();
  const table = element(doc, 'table'), head = element(doc, 'thead'), header = element(doc, 'tr'), body = element(doc, 'tbody');
  table.append(element(doc, 'caption', '신호·체결 근거'));
  for (const title of ['항목', '상태', '기준']) {const th = element(doc, 'th', title); th.scope = 'col'; header.append(th);}
  head.append(header);
  const signals = instrument.profit.status === 'signal'
    ? [['profit', '익절 신호'], ['alignment', '정배열'], ['execution', '실제 실행']]
    : [['alignment', '정배열'], ['profit', '익절 신호'], ['execution', '실제 실행']];
  for (const [kind, label] of signals) {
    const value = instrument[kind], row = element(doc, 'tr'), name = element(doc, 'th', label), status = element(doc, 'td'); name.scope = 'row';
    row.dataset.signalKind = kind; row.dataset.status = value.status;
    status.append(element(doc, 'span', value.label, `jh-badge ${signalClass(kind, value.status)}`));
    const basis = kind === 'alignment' ? value.formedOn || '—'
      : kind === 'profit' ? [value.signalDate, ...value.stages.map(stage => `${stage}일선`)].filter(Boolean).join(' · ') || '—'
      : value.events.length ? `기록 ${value.events.length}건` : '실행 근거 미확인';
    row.append(name, status, element(doc, 'td', basis)); body.append(row);
  }
  table.append(head, body); target.append(table);
  if (instrument.execution.events.length) {
    const executions = element(doc, 'table'), executionHead = element(doc, 'thead'), executionHeader = element(doc, 'tr'), executionBody = element(doc, 'tbody');
    executions.className = 'jh-execution-table'; executions.append(element(doc, 'caption', '제공된 체결 기록'));
    for (const title of ['일자·단계', '체결·수량', '확인 근거']) {const th = element(doc, 'th', title); th.scope = 'col'; executionHeader.append(th);}
    executionHead.append(executionHeader);
    for (const event of instrument.execution.events) {
      const row = element(doc, 'tr'), date = element(doc, 'th', event.date || '일자 미확인'); date.scope = 'row';
      if (event.stage !== null) date.append(element(doc, 'span', `${event.stage}일선`, 'jh-cell-detail'));
      const execution = element(doc, 'td', executionStateLabel(event.state));
      execution.append(element(doc, 'span', event.quantity === null ? '수량 미확인' : formatTropicalMetric({value: event.quantity, unit: 'shares', kind: 'observed'}), 'jh-cell-detail'));
      row.dataset.sourceRef = event.sourceRef;
      row.append(date, execution, element(doc, 'td', event.verification === 'broker_verified' ? '증권사 기록' : '사용자 제공 기록')); executionBody.append(row);
    }
    executions.append(executionHead, executionBody); target.append(executions);
  }
  target.append(element(doc, 'p', '신호·이론 수량·체결 기록은 별도입니다.', 'jh-caption'));
}

function renderTable(doc, instrument, target) {
  target.className = 'jh-table-wrap jh-tropical-table'; target.dataset.instrumentId = instrument.id;
  const table = element(doc, 'table'); table.append(element(doc, 'caption', `${instrument.label} · ${instrument.market} · 제공 수치와 기존 규칙 결과`));
  const header = element(doc, 'tr');
  for (const title of ['항목', '수치', '구분']) {const th = element(doc, 'th', title); th.scope = 'col'; header.append(th);}
  const head = element(doc, 'thead'); head.append(header); const body = element(doc, 'tbody');
  for (const metric of instrument.metrics) {
    const row = element(doc, 'tr'), label = element(doc, 'th', metric.label), value = element(doc, 'td'); label.scope = 'row';
    row.dataset.metricId = metric.id;
    value.append(element(doc, 'span', formatTropicalMetric(metric), 'jh-quote-number'));
    row.append(label, value, element(doc, 'td', kindLabel(metric.kind), 'jh-caption')); body.append(row);
  }
  table.append(head, body); target.replaceChildren(table);
}

function renderChart(doc, instrument, target) {
  target.className = 'jh-figure jh-tropical-chart'; target.dataset.instrumentId = instrument.id;
  target.replaceChildren(element(doc, 'h3', `${instrument.label} · 제공 종가 시계열`));
  if (!instrument.series.length) {target.append(element(doc, 'p', '그래프로 표시할 원자료가 없습니다.')); return;}
  // These coordinates only scale already supplied plotValue values. No moving
  // average, signal, return, interpolated data point or execution is calculated.
  const values = instrument.series.map(point => point.plotValue), min = Math.min(...values), max = Math.max(...values);
  const first = Date.parse(instrument.series[0].date), last = Date.parse(instrument.series.at(-1).date);
  const ns = 'http://www.w3.org/2000/svg', svg = doc.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 600 180'); svg.setAttribute('class', 'jh-chart'); svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `${instrument.label}의 제공 종가 ${values.length}개. 정확한 날짜와 원값은 바로 아래 목록에 있습니다.`);
  const points = instrument.series.map(point => ({point,
    x: first === last ? 300 : 12 + (Date.parse(point.date) - first) / (last - first) * 576,
    y: max === min ? 90 : 168 - (point.plotValue - min) / (max - min) * 156}));
  const line = doc.createElementNS(ns, 'polyline'); line.setAttribute('class', 'jh-series-line');
  line.setAttribute('points', points.map(({x, y}) => `${x},${y}`).join(' ')); svg.append(line);
  for (const {point, x, y} of points) {
    const circle = doc.createElementNS(ns, 'circle'); circle.setAttribute('cx', String(x)); circle.setAttribute('cy', String(y)); circle.setAttribute('r', '3');
    circle.setAttribute('class', 'jh-series-point'); circle.dataset.date = point.date; circle.dataset.close = point.close; circle.dataset.sourceRef = point.sourceRef;
    svg.append(circle);
  }
  const details = element(doc, 'details'), summary = element(doc, 'summary', `시계열 원값 ${values.length}개 확인`), list = element(doc, 'ul', undefined, 'jh-series-values');
  for (const point of instrument.series) {
    const metric = {value: point.close, unit: 'KRW', kind: 'observed'};
    const row = element(doc, 'li', `${point.date} · ${formatTropicalMetric(metric)}`);
    row.dataset.date = point.date; row.dataset.close = point.close; row.dataset.sourceRef = point.sourceRef; list.append(row);
  }
  details.append(summary, list);
  target.append(svg, element(doc, 'p', '제공 종가 · 정확한 날짜와 원값은 아래 목록에서 확인하세요.', 'jh-caption'), details);
}

function renderSources(doc, sources, target, openSource) {
  target.className = 'jh-tropical-sources'; target.replaceChildren(element(doc, 'h3', '근거 자료'));
  const list = element(doc, 'ul');
  if (!sources.length) list.append(element(doc, 'li', '연결할 원본 링크가 없습니다.'));
  for (const source of sources) {
    const li = element(doc, 'li'), href = safeSourceHref(source.ref);
    if (href) {
      const link = element(doc, 'a', source.label); link.href = href; link.target = '_blank'; link.rel = 'noopener noreferrer';
      link.addEventListener('click', event => {event.preventDefault(); void openSource(href);}); li.append(link);
    } else li.textContent = `${source.label} · ${source.ref}`;
    list.append(li);
  }
  target.append(list);
}

export function mountTropicalWidget(win, doc, root) {
  let state = null, disposed = false, updateBindings = null, sequence = 0, inFlight = false, lastAttempt = null, epoch = 0, noDataTimer = null;
  const content = element(doc, 'div'), live = element(doc, 'p', '', 'jh-live'), recovery = element(doc, 'p', '', 'jh-caption');
  live.setAttribute('role', 'status'); live.setAttribute('aria-live', 'polite');
  const attach = () => {if (!root.contains(content)) root.replaceChildren(content, live, recovery);};
  const openSource = async href => {if (!await bridge.openSource(href) && !disposed) live.textContent = `출처를 열지 못했습니다. 링크 주소를 복사해 확인해 주세요. ${href}`;};
  const persistLatest = async () => {
    if (disposed || !state) return;
    recovery.textContent = bridge.saveWidgetState(selectionSnapshot(state)) ? '' : '현재 화면의 종목 선택만 유지됩니다. 화면을 다시 열면 종목을 확인해 주세요.';
    if (inFlight) return;
    inFlight = true;
    try {
      while (!disposed && state && `${epoch}:${JSON.stringify(selectionSnapshot(state))}` !== lastAttempt) {
        const snapshot = selectionSnapshot(state), encoded = `${epoch}:${JSON.stringify(snapshot)}`;
        await bridge.updateModelContext(snapshot); lastAttempt = encoded;
      }
    } finally {inFlight = false;}
  };
  const fallback = reason => {
    updateBindings = null; content.replaceChildren();
    if (!state) {content.append(element(doc, 'p', reason || '열비서 자료를 받지 못했습니다. 대화의 원자료와 종목 번호로 이어가 주세요.', 'jh-fallback')); return;}
    const buttons = element(doc, 'div', undefined, 'jh-row'), sources = element(doc, 'section');
    state.model.instruments.forEach((instrument, index) => {
      const button = element(doc, 'button', `${index + 1}. ${instrument.label}`); button.type = 'button';
      button.setAttribute('aria-pressed', String(instrument.id === state.selectedInstrumentId)); button.addEventListener('click', () => choose(instrument.id)); buttons.append(button);
    });
    renderSources(doc, state.dataModel.selected.sources, sources, openSource);
    content.append(element(doc, 'p', textFallback(state, reason, {includeSources: false}), 'jh-fallback'), sources, buttons);
  };
  const drawSurface = () => {
    if (!state.surface) {fallback('화면 구성에 문제가 있어 같은 종목의 문자 화면으로 이어갑니다.'); return;}
    const map = new Map(state.surface.components.map(component => [component.id, component])), updates = [];
    const draw = id => {
      const component = map.get(id); let node;
      if (['Column', 'Row', 'Card'].includes(component.component)) {
        node = element(doc, 'div', undefined, `jh-${component.component.toLowerCase()}`);
        for (const child of component.children || [component.child]) node.append(draw(child));
      } else if (component.component === 'Text') {
        node = element(doc, component.variant === 'heading' ? 'h1' : component.variant === 'subheading' ? 'h2' : 'p', undefined, component.variant === 'caption' ? 'jh-caption' : '');
        updates.push(() => {node.textContent = resolveBinding(component.text, state.dataModel);});
      } else if (component.component === 'Button') {
        node = element(doc, 'button'); node.type = 'button'; node.append(draw(component.child)); const scope = component.action.event.context;
        node.addEventListener('click', () => choose(scope.instrumentId, scope));
        updates.push(() => node.setAttribute('aria-pressed', String(scope.instrumentId === state.selectedInstrumentId)));
      } else {
        node = element(doc, 'section');
        updates.push(() => {
          if (component.component === 'TropicalCard') renderCard(doc, resolveBinding(component.instrument, state.dataModel), node);
          else if (component.component === 'TropicalSignals') renderSignals(doc, resolveBinding(component.instrument, state.dataModel), node);
          else if (component.component === 'TropicalTable') renderTable(doc, resolveBinding(component.instrument, state.dataModel), node);
          else if (component.component === 'TropicalChart') renderChart(doc, resolveBinding(component.instrument, state.dataModel), node);
          else if (component.component === 'SourceLinks') renderSources(doc, resolveBinding(component.links, state.dataModel), node, openSource);
          else {
            node.className = 'jh-notes';
            const details = element(doc, 'details'); details.append(element(doc, 'summary', '자료 기준·미확인 항목'));
            details.append(...resolveBinding(component.notes, state.dataModel).map(note => element(doc, 'p', note))); node.replaceChildren(details);
          }
        });
      }
      node.dataset.componentId = id; return node;
    };
    content.replaceChildren(draw('root')); updateBindings = () => updates.forEach(update => update()); updateBindings();
  };
  const choose = (instrumentId, scope) => {
    if (disposed || !state || instrumentId === state.selectedInstrumentId) return;
    try {
      state = selectInstrument(state, instrumentId, scope); sequence++;
      if (updateBindings) updateBindings(); else fallback('같은 종목의 문자 화면입니다.');
      live.textContent = `${state.dataModel.selected.label} 선택됨. 기준일 ${state.model.asOf}.`;
      void persistLatest(); bridge.notifySize(root.scrollHeight);
    } catch {live.textContent = '이 선택을 현재 자료에 적용할 수 없습니다. 마지막으로 확인한 종목을 유지합니다.';}
  };
  const accept = result => {
    if (disposed) return;
    win.clearTimeout(noDataTimer); noDataTimer = null;
    try {
      state = ingestResult(state, result, bridge.getRecoveredSelection()); attach(); drawSurface();
      live.textContent = `${state.dataModel.selected.label} · 자료 기준 ${state.model.asOf}`;
      void persistLatest(); bridge.notifySize(root.scrollHeight);
    } catch {attach(); if (!state) fallback(''); live.textContent = '새 응답과 현재 자료의 연결을 확인하지 못했습니다. 마지막 종목을 유지하며 대화에서 확인해 주세요.';}
  };
  const bridge = createHostBridge(win, {
    onResult: accept,
    onError: text => {win.clearTimeout(noDataTimer); noDataTimer = null; attach(); if (!state) fallback(text); live.textContent = text;},
    onReady: mode => {
      if (mode === 'mcp') {epoch++; if (state) {void persistLatest(); bridge.notifySize(root.scrollHeight);}}
      else if (!state) {win.clearTimeout(noDataTimer); noDataTimer = null; attach(); fallback('열비서 화면을 연결하지 못했습니다. 대화의 원자료와 종목 번호로 이어가 주세요.');}
    },
    onContext: context => {if (['light', 'dark'].includes(context.theme)) doc.documentElement.style.colorScheme = context.theme;},
  }, {
    appInfo: {name: 'jh-a2ui-tropical', version: RENDERER_VERSION},
    selectionProject: snapshot => ({taskId: snapshot.taskId, sourceRevision: snapshot.sourceRevision, selectedInstrumentId: snapshot.selectedInstrumentId}),
    contextKey: 'jhTropicalSelection', cancelledMessage: '조회가 취소되었습니다. 대화의 원자료와 종목을 확인해 주세요.',
  });
  noDataTimer = win.setTimeout(() => {
    noDataTimer = null;
    if (!state && !disposed) {attach(); fallback('아직 열비서 자료가 도착하지 않았습니다. 도착하면 자동으로 표시됩니다.'); bridge.notifySize(root.scrollHeight);}
  }, 5000);
  void bridge.connect();
  const resize = typeof win.ResizeObserver === 'function' ? new win.ResizeObserver(() => bridge.notifySize(root.scrollHeight)) : null; resize?.observe(root);
  return {getState: () => state, accept, choose, getSelectionSequence: () => sequence,
    dispose: () => {disposed = true; win.clearTimeout(noDataTimer); resize?.disconnect(); bridge.dispose();}};
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const root = document.getElementById('jh-a2ui-tropical-root');
  if (root) mountTropicalWidget(window, document, root);
}
