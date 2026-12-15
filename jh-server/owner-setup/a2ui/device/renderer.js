// Selection delivery and authenticated native observations are independent.
import {createHostBridge, safeSourceHref} from '../renderer.js';
import {deviceText, deviceSelectionMessage} from './presentation.mjs';

export const A2UI_VERSION = '1.0';
export const CATALOG_ID = 'urn:jh:a2ui:device:0.1.0';
export const RENDERER_VERSION = '0.1.0';
const ASSISTANTS = {camera: '카비서', audio: '이비서'};
const COMPONENTS = {Column: ['children'], Text: ['text', 'variant'], DeviceSnapshot: ['snapshot', 'target'],
  DeviceOptions: ['options'], DeviceDetail: ['option'], DeviceReview: ['option'], DeviceObservation: ['observation'], SourceLinks: ['links']};
const BINDINGS = {DeviceSnapshot: [['snapshot', '/snapshot'], ['target', '/target']], DeviceOptions: [['options', '/options']],
  DeviceDetail: [['option', '/selected']], DeviceReview: [['option', '/selected']],
  DeviceObservation: [['observation', '/observation']], SourceLinks: [['links', '/sources']]};
const OBSERVATION_STATES = ['not_requested', 'requested', 'accepted', 'waiting', 'applied', 'failed', 'unknown'];
const DELIVERY = ['idle', 'context_pending', 'sending', 'accepted', 'rejected', 'unsupported', 'unknown'];
const LOCKED = ['context_pending', 'sending', 'unknown'];
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const has = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const text = (value, max = 2000) => typeof value === 'string' && value.length > 0 && value.length <= max;
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const instant = value => text(value, 48) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
const exact = (value, required, optional = []) => object(value) && required.every(key => has(value, key)) &&
  Object.keys(value).every(key => [...required, ...optional].includes(key));
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const fail = code => {throw new Error(code);};

export function validateDeviceModel(model) {
  if (!exact(model, ['schema', 'taskId', 'sourceRevision', 'domain', 'assistantLabel', 'source', 'target',
    'options', 'selectedOptionId', 'observation', 'readOnly', 'authorizesExecution', 'dispatchesTools', 'changesPersistentState']) ||
    model.schema !== 'jh.a2ui.device.v1' || !/^device-[a-f0-9]{64}$/.test(model.taskId) || !digest(model.sourceRevision) ||
    !has(ASSISTANTS, model.domain) || model.assistantLabel !== ASSISTANTS[model.domain] ||
    model.readOnly !== true || model.authorizesExecution !== false || model.dispatchesTools !== false || model.changesPersistentState !== false) fail('INVALID_DEVICE_MODEL');
  const source = model.source;
  if (!exact(source, ['ref', 'label', 'ownerScope', 'threadId', 'taskId', 'recordedAt', 'observedAt', 'freshness', 'freshnessLabel']) ||
    !text(source.ref, 2048) || !text(source.label, 500) || source.ownerScope !== 'personal-jh' || !text(source.threadId, 200) ||
    !text(source.taskId, 200) || !instant(source.recordedAt) || !instant(source.observedAt) ||
    Date.parse(source.recordedAt) > Date.parse(source.observedAt) || source.freshness !== 'snapshot_only' || !text(source.freshnessLabel, 300)) fail('INVALID_SOURCE');
  if (!exact(model.target, ['platform', 'label']) || model.target.platform !== 'android' || !text(model.target.label, 200)) fail('INVALID_TARGET');
  const displayFields = values => Array.isArray(values) && values.length <= 20 && values.every(field =>
    exact(field, ['label', 'value']) && text(field.label, 120) && (field.value === null || text(field.value, 2000)));
  if (!Array.isArray(model.options) || !model.options.length || model.options.length > 20) fail('INVALID_OPTIONS');
  const ids = new Set();
  for (const choice of model.options) {
    if (!exact(choice, ['id', 'label', 'fields', 'sources']) || !text(choice.id, 200) || ids.has(choice.id) || !text(choice.label, 300) ||
      !displayFields(choice.fields) || !Array.isArray(choice.sources) || choice.sources.length > 20) fail('INVALID_OPTION');
    ids.add(choice.id);
    for (const field of choice.fields) if (!exact(field, ['label', 'value']) || !text(field.label, 120) ||
      field.value !== null && !text(field.value, 2000)) fail('INVALID_OPTION_FIELD');
    for (const link of choice.sources) if (!exact(link, ['ref', 'label']) || !text(link.ref, 2048) || !text(link.label, 500)) fail('INVALID_OPTION_SOURCE');
  }
  if (model.selectedOptionId !== null && !ids.has(model.selectedOptionId)) fail('INVALID_SELECTION');
  const observation = model.observation;
  if (!exact(observation, ['state', 'label', 'detail', 'optionId', 'requestBinding', 'requestedAt', 'observedAt', 'checkedAt',
    'values', 'nativeCode', 'source', 'automaticReplayAllowed']) || !OBSERVATION_STATES.includes(observation.state) ||
    !text(observation.label, 200) || !text(observation.detail, 1000) || observation.optionId !== null && !ids.has(observation.optionId) ||
    observation.requestBinding !== null && !digest(observation.requestBinding) ||
    !['requestedAt', 'observedAt'].every(key => observation[key] === null || instant(observation[key])) ||
    !instant(observation.checkedAt) || !displayFields(observation.values) ||
    observation.nativeCode !== null && (!text(observation.nativeCode, 100) || !/^[A-Za-z0-9_:-]+$/.test(observation.nativeCode)) ||
    !['host_jobs', 'none'].includes(observation.source) || observation.automaticReplayAllowed !== false) fail('INVALID_OBSERVATION');
  if (observation.state === 'applied' && (observation.source !== 'host_jobs' || observation.requestBinding === null ||
    observation.requestedAt === null || observation.observedAt === null)) fail('INVALID_APPLIED_OBSERVATION');
  return model;
}

export function makeDataModel(model, selectedOptionId) {
  const selected = selectedOptionId === null ? null : model.options.find(choice => choice.id === selectedOptionId);
  if (selected === undefined) fail('UNKNOWN_OPTION');
  const sources = new Map([[model.source.ref, {ref: model.source.ref, label: model.source.label}]]);
  for (const source of selected?.sources || []) if (!sources.has(source.ref)) sources.set(source.ref, source);
  return {taskId: model.taskId, sourceRevision: model.sourceRevision, domain: model.domain, assistantLabel: model.assistantLabel,
    snapshot: model.source, target: model.target, options: model.options, selectedOptionId, selected,
    observation: model.observation, sources: [...sources.values()]};
}

export function resolveBinding(value, dataModel) {
  if (!object(value)) return value;
  if (!exact(value, ['@path']) || typeof value['@path'] !== 'string' || !value['@path'].startsWith('/') || /~(?![01])/.test(value['@path'])) fail('UNSUPPORTED_BINDING');
  let current = dataModel;
  for (const token of value['@path'].slice(1).split('/')) {
    const key = token.replaceAll('~1', '/').replaceAll('~0', '~');
    if (['__proto__', 'constructor', 'prototype'].includes(key) || (!object(current) && !Array.isArray(current)) || !has(current, key)) fail('INVALID_BINDING_PATH');
    current = current[key];
  }
  return current;
}

export function validateSurface(envelope, model) {
  if (!exact(envelope, ['version', 'createSurface']) || envelope.version !== A2UI_VERSION) fail('UNSUPPORTED_A2UI_VERSION');
  const surface = envelope.createSurface;
  if (!exact(surface, ['surfaceId', 'catalogId', 'sendDataModel', 'components', 'dataModel']) ||
    !text(surface.surfaceId, 256) || surface.catalogId !== CATALOG_ID || surface.sendDataModel !== false) fail('UNSUPPORTED_CATALOG');
  if (!same(surface.dataModel, makeDataModel(model, model.selectedOptionId))) fail('SURFACE_MODEL_MISMATCH');
  if (!Array.isArray(surface.components) || !surface.components.length || surface.components.length > 32) fail('INVALID_COMPONENTS');
  const map = new Map();
  for (const component of surface.components) {
    if (!object(component) || !/^[A-Za-z_][A-Za-z_0-9]*$/.test(component.id) || map.has(component.id) || !has(COMPONENTS, component.component) ||
      Object.keys(component).some(key => !['id', 'component', ...COMPONENTS[component.component]].includes(key))) fail('UNSUPPORTED_COMPONENT');
    if (component.component === 'Column' && (!Array.isArray(component.children) || component.children.length > 32 || component.children.some(id => typeof id !== 'string'))) fail('INVALID_CHILDREN');
    if (component.component === 'Text' && (typeof resolveBinding(component.text, surface.dataModel) !== 'string' ||
      resolveBinding(component.text, surface.dataModel).length > 4000 || !['heading', 'subheading', 'body', 'caption'].includes(component.variant || 'body'))) fail('INVALID_TEXT');
    for (const [property, pointer] of BINDINGS[component.component] || [])
      if (!same(component[property], {'@path': pointer})) fail('UNSUPPORTED_BINDING');
    map.set(component.id, component);
  }
  const visited = new Set();
  const visit = (id, depth = 0) => {
    if (!map.has(id) || visited.has(id) || depth > 10) fail('INVALID_COMPONENT_TREE');
    visited.add(id); for (const child of map.get(id).children || []) visit(child, depth + 1);
  };
  visit('root'); if (visited.size !== map.size) fail('UNREACHABLE_COMPONENT'); return surface;
}

/** Exact hidden selection only. Native commands and observations are excluded. */
export function selectionSnapshot(state) {
  if (state.selectedOptionId === null) return null;
  return {schema: 'jh.a2ui.device-selection.v1', taskId: state.model.taskId,
    sourceRevision: state.model.sourceRevision, contextBinding: state.contextBinding,
    optionId: state.selectedOptionId};
}
export function widgetSnapshot(state) {
  return {schema: 'jh.a2ui.device-widget-state.v1', taskId: state.model.taskId,
    sourceRevision: state.model.sourceRevision, contextBinding: state.contextBinding,
    selectedOptionId: state.selectedOptionId, view: state.view, delivery: state.delivery, handoff: selectionSnapshot(state)};
}
function validRecovery(stored, state) {
  if (!exact(stored, ['schema', 'taskId', 'sourceRevision', 'contextBinding', 'selectedOptionId', 'view', 'delivery', 'handoff']) ||
    stored.schema !== 'jh.a2ui.device-widget-state.v1' || stored.taskId !== state.model.taskId ||
    stored.sourceRevision !== state.model.sourceRevision || stored.contextBinding !== state.contextBinding ||
    !['browse', 'review'].includes(stored.view) || !DELIVERY.includes(stored.delivery) ||
    stored.selectedOptionId !== null && !state.model.options.some(choice => choice.id === stored.selectedOptionId) ||
    stored.selectedOptionId === null && (stored.view !== 'browse' || stored.delivery !== 'idle')) return false;
  return same(stored.handoff, selectionSnapshot({...state, selectedOptionId: stored.selectedOptionId}));
}
function latestObservation(previous, incoming) {
  if (!previous) return incoming;
  const before = Date.parse(previous.checkedAt), after = Date.parse(incoming.checkedAt);
  if (after < before) return previous;
  if (after > before || same(previous, incoming)) return incoming;
  // Conflicting snapshots at the same check time cannot establish success.
  // This local uncertainty is never saved as native evidence in widget state.
  return {state: 'unknown', label: '기기 적용 미확인',
    detail: '같은 확인 시각의 기기 응답이 일치하지 않습니다. 기존 결과를 다시 확인해 주세요.',
    optionId: null, requestBinding: null, requestedAt: null, observedAt: null,
    checkedAt: previous.checkedAt, values: [], nativeCode: null, source: 'none', automaticReplayAllowed: false};
}
export function ingestResult(previous, result, recovered = null) {
  if (!object(result) || result.isError) fail('TOOL_RESULT_ERROR');
  const payload = result.structuredContent || result, model = validateDeviceModel(payload.model);
  if (!digest(payload.contextBinding)) fail('INVALID_CONTEXT_BINDING');
  if (previous && (previous.model.taskId !== model.taskId || previous.model.sourceRevision !== model.sourceRevision ||
    previous.contextBinding !== payload.contextBinding)) fail('MODEL_SCOPE_MISMATCH');
  const surfaceId = payload.a2ui?.length === 1 ? payload.a2ui[0]?.createSurface?.surfaceId : null;
  const resultSurfaceId = text(surfaceId, 256) ? surfaceId : null;
  let state = {model, contextBinding: payload.contextBinding, selectedOptionId: model.selectedOptionId,
    view: 'browse', delivery: 'idle', sourceChanged: previous?.sourceChanged === true,
    dataModel: null, surface: null, surfaceError: null, resultSurfaceId};
  // New observations/surface IDs do not replace the user's current selection
  // or release a delivery lock. Only the incoming model supplies observation.
  const stored = previous ? widgetSnapshot(previous) : recovered;
  if (validRecovery(stored, state)) state = {...state, selectedOptionId: stored.selectedOptionId, view: stored.view,
    delivery: ['context_pending', 'sending'].includes(stored.delivery) ? 'unknown' : stored.delivery};
  // Same-frame replay must not turn its still-running request into a retryable state.
  if (previous && validRecovery(stored, state) && ['context_pending', 'sending'].includes(previous.delivery)) state.delivery = previous.delivery;
  try {
    if (!Array.isArray(payload.a2ui) || payload.a2ui.length !== 1) fail('INVALID_A2UI_ENVELOPE');
    state.surface = validateSurface(payload.a2ui[0], model);
  } catch (error) {state.surfaceError = error.message;}
  // Validate the original server surface first; then project the latest observed
  // record and the user's current selection independently for this live frame.
  state.model = {...model, observation: latestObservation(previous?.model.observation, model.observation)};
  state.dataModel = makeDataModel(state.model, state.selectedOptionId);
  return state;
}
export function selectOption(state, optionId) {
  if (state.sourceChanged) fail('SOURCE_CHANGED');
  if (LOCKED.includes(state.delivery)) fail('DELIVERY_LOCKED');
  if (optionId === state.selectedOptionId) return state;
  return {...state, selectedOptionId: optionId, dataModel: makeDataModel(state.model, optionId), view: 'browse', delivery: 'idle'};
}
export function reviewOption(state) {
  if (!state.dataModel.selected || ['context_pending', 'sending'].includes(state.delivery)) fail('REVIEW_UNAVAILABLE');
  return {...state, view: 'review'};
}
export function cancelReview(state) {
  if (['context_pending', 'sending'].includes(state.delivery)) return state;
  return {...state, view: 'browse'};
}

/** The same controller drives DOM and focused protocol-order tests. */
export function createDeviceController(bridge, {onState = () => {}} = {}) {
  let state = null, disposed = false, continuation = 0;
  const publish = next => {
    if (disposed) return state;
    state = next; const saved = bridge.saveWidgetState(widgetSnapshot(state)); onState(state, saved); return state;
  };
  const confirm = async () => {
    if (disposed || !state || state.view !== 'review' || !state.dataModel.selected) return {status: 'not_ready'};
    if (state.sourceChanged) return {status: 'unknown'};
    if ([...LOCKED, 'accepted'].includes(state.delivery)) return {status: state.delivery};
    if (!bridge.canSendUserMessage()) {publish({...state, delivery: 'unsupported'}); return {status: 'unsupported'};}
    const handoff = selectionSnapshot(state), message = deviceSelectionMessage(state.model, handoff), token = ++continuation;
    publish({...state, delivery: 'context_pending'});
    let acknowledged = false;
    try {acknowledged = await bridge.updateModelContext({taskId: handoff.taskId, sourceRevision: handoff.sourceRevision,
      selectedOptionId: handoff.optionId, confirmedSelection: handoff});} catch {acknowledged = false;}
    if (disposed || token !== continuation) return {status: 'unknown'};
    if (!acknowledged) {publish({...state, delivery: 'rejected'}); return {status: 'rejected'};}
    publish({...state, delivery: 'sending'}); // Store BEFORE a message can leave this iframe.
    let outcome;
    try {outcome = await bridge.sendUserMessage(message);} catch {outcome = {status: 'unknown'};}
    const status = ['accepted', 'rejected', 'unsupported', 'unknown'].includes(outcome?.status) ? outcome.status : 'unknown';
    if (disposed || token !== continuation) return {status: 'unknown'};
    publish({...state, delivery: status}); return {status};
  };
  const accept = result => {
    try {return publish(ingestResult(state, result, bridge.getRecoveredSelection()));}
    catch (error) {
      if (state && error.message === 'MODEL_SCOPE_MISMATCH') {
        continuation++;
        publish({...state, sourceChanged: true,
          delivery: ['context_pending', 'sending'].includes(state.delivery) ? 'unknown' : state.delivery});
      }
      throw error;
    }
  };
  return {getState: () => state,
    accept,
    choose: id => publish(selectOption(state, id)), review: () => publish(reviewOption(state)),
    cancel: () => publish(cancelReview(state)), confirm, dispose: () => {disposed = true; continuation++;}};
}

function element(doc, tag, content, className) {
  const node = doc.createElement(tag); if (content !== undefined) node.textContent = content;
  if (className) node.className = className; return node;
}
function time(value) {
  const parts = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'}).formatToParts(new Date(value));
  const get = type => parts.find(part => part.type === type).value;
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')} (한국 시각)`;
}
function definition(doc, list, label, value) {list.append(element(doc, 'dt', label), element(doc, 'dd', value));}
function fields(doc, choice, table = false) {
  if (!table) {
    const list = element(doc, 'dl', undefined, 'jh-field-list');
    for (const field of choice.fields) definition(doc, list, field.label, field.value === null ? '미확인' : field.value);
    if (!choice.fields.length) list.append(element(doc, 'dd', '추가 비교 정보 미확인')); return list;
  }
  const result = element(doc, 'table'), body = element(doc, 'tbody');
  for (const field of choice.fields) {
    const row = element(doc, 'tr'), label = element(doc, 'th', field.label); label.scope = 'row';
    row.append(label, element(doc, 'td', field.value === null ? '미확인' : field.value)); body.append(row);
  }
  if (!choice.fields.length) {const row = element(doc, 'tr'); row.append(element(doc, 'td', '추가 비교 정보 미확인')); body.append(row);}
  result.append(body); return result;
}
const deliveryText = status => ({idle: '', context_pending: '선택 내용을 확인하고 있습니다.', sending: '대화에 전달하고 있습니다.',
  accepted: '적용 요청을 대화에 전달했습니다. 기기 응답은 아래 표에서 별도로 확인합니다.', rejected: '선택 내용을 대화에 전달하지 못했습니다. 내용을 확인한 뒤 다시 눌러 주세요.',
  unsupported: '이 화면에서는 대화로 보낼 수 없습니다. 아래 문구나 설정 번호로 이어가 주세요.',
  unknown: '대화 전달 여부를 확인하지 못했습니다. 대화에서 전달 여부를 먼저 확인해 주세요. 이 화면은 다시 보내지 않습니다.'}[status]);
const sourceChangedText = '선택 원자료가 바뀌어 이전 요청을 이어가지 않습니다. 대화에서 새 설정 자료를 확인해 주세요.';

export function mountDeviceApp(win, doc, root) {
  let disposed = false, noDataTimer = null, updateBindings = null, renderedSurfaceId = null, controller;
  const content = element(doc, 'div'), live = element(doc, 'p', '', 'jh-live'), recovery = element(doc, 'p', '', 'jh-caption');
  live.setAttribute('role', 'status'); live.setAttribute('aria-live', 'polite');
  const attach = () => {if (!root.contains(content)) root.replaceChildren(content, live, recovery);};
  const openSource = async (href, link) => {if (!await bridge.openSourceFrom(link, href) && !disposed) live.textContent = `출처를 열지 못했습니다. 링크 주소를 복사해 확인해 주세요. ${href}`;};
  const renderSources = (sources, target) => {
    target.className = 'jh-device-sources'; const list = element(doc, 'ul');
    for (const source of sources) {
      const row = element(doc, 'li'), href = safeSourceHref(source.ref);
      if (href) {
        const link = element(doc, 'a', source.label); link.href = href; link.target = '_blank'; link.rel = 'noopener noreferrer';
        link.addEventListener('click', event => {event.preventDefault(); void openSource(href, link);}); row.append(link);
      } else row.textContent = `${source.label} · ${source.ref}`;
      list.append(row);
    }
    target.replaceChildren(element(doc, 'h2', '원본과 근거'), list);
  };
  const focus = selector => content.querySelector(selector)?.focus({preventScroll: true});
  const choose = id => {
    const focused = doc.activeElement?.dataset?.optionId;
    try {controller.choose(id); if (focused) [...content.querySelectorAll('button[data-option-id]')]
      .find(button => button.dataset.optionId === focused)?.focus({preventScroll: true});}
    catch {live.textContent = '전달 여부를 확인할 때까지 현재 선택을 유지합니다.';}
  };
  const review = () => {try {controller.review(); focus('[data-action="confirm"]');} catch {live.textContent = '먼저 설정을 선택해 주세요.';}};
  const cancel = () => {controller.cancel(); focus('[data-action="review"]');};
  const renderTable = (state, target) => {
    target.className = 'jh-table-wrap jh-device-table'; target.hidden = state.view === 'review';
    const table = element(doc, 'table'), head = element(doc, 'thead'), header = element(doc, 'tr'), body = element(doc, 'tbody');
    table.append(element(doc, 'caption', '설정을 선택하면 상세를 볼 수 있습니다.'));
    for (const label of ['설정', '제공된 설정 내용']) {const cell = element(doc, 'th', label); cell.scope = 'col'; header.append(cell);}
    head.append(header);
    state.model.options.forEach((choice, index) => {
      const row = element(doc, 'tr'); row.dataset.optionId = choice.id;
      const label = element(doc, 'th'), value = element(doc, 'td'); label.scope = 'row';
      const button = element(doc, 'button', `${index + 1}. ${choice.label}`); button.type = 'button'; button.dataset.optionId = choice.id;
      button.setAttribute('aria-pressed', String(choice.id === state.selectedOptionId)); button.disabled = state.sourceChanged || LOCKED.includes(state.delivery);
      button.addEventListener('click', () => choose(choice.id)); label.append(button); value.append(fields(doc, choice)); row.append(label, value); body.append(row);
    });
    table.append(head, body); target.replaceChildren(table);
  };
  const renderDetail = (state, target) => {
    target.className = 'jh-device-detail'; target.dataset.optionId = state.selectedOptionId || ''; target.hidden = state.view === 'review';
    const choice = state.dataModel.selected;
    if (!choice) {target.replaceChildren(element(doc, 'p', '아직 선택한 설정이 없습니다.')); return;}
    const button = element(doc, 'button', '선택 내용 검토'); button.type = 'button'; button.dataset.action = 'review';
    button.addEventListener('click', review); button.disabled = state.sourceChanged || ['context_pending', 'sending'].includes(state.delivery);
    target.replaceChildren(element(doc, 'h2', choice.label), fields(doc, choice, true), button);
    if (state.sourceChanged) target.append(element(doc, 'p', sourceChangedText, 'jh-notice'));
    else if (state.delivery !== 'idle') target.append(element(doc, 'p', deliveryText(state.delivery), 'jh-notice'));
  };
  const renderReview = (state, target) => {
    target.className = 'jh-device-review'; target.hidden = state.view !== 'review'; target.dataset.optionId = state.selectedOptionId || '';
    target.dataset.delivery = state.delivery; target.replaceChildren(); if (!state.dataModel.selected) return;
    const handoff = selectionSnapshot(state), message = deviceSelectionMessage(state.model, handoff), actions = element(doc, 'div', undefined, 'jh-actions');
    const back = element(doc, 'button', '뒤로'), cancelButton = element(doc, 'button', '검토 취소'), confirm = element(doc, 'button', '이 설정으로 적용 요청');
    for (const button of [back, cancelButton, confirm]) button.type = 'button';
    back.dataset.action = 'back'; cancelButton.dataset.action = 'cancel'; confirm.dataset.action = 'confirm';
    back.addEventListener('click', cancel); cancelButton.addEventListener('click', cancelButtonEvent => {cancelButtonEvent.preventDefault(); cancel();});
    confirm.addEventListener('click', () => {void controller.confirm();});
    back.disabled = cancelButton.disabled = ['context_pending', 'sending'].includes(state.delivery);
    confirm.disabled = state.sourceChanged || !bridge.canSendUserMessage() || [...LOCKED, 'accepted'].includes(state.delivery);
    actions.append(back, cancelButton, confirm);
    target.append(element(doc, 'h2', '선택 내용 검토'), element(doc, 'p', state.dataModel.selected.label),
      fields(doc, state.dataModel.selected, true), element(doc, 'p', message, 'jh-message-preview'), actions);
    const status = state.delivery === 'idle' && !bridge.canSendUserMessage() ? 'unsupported' : state.delivery;
    if (state.sourceChanged) target.append(element(doc, 'p', sourceChangedText, 'jh-notice jh-delivery-status'));
    else if (status !== 'idle') target.append(element(doc, 'p', deliveryText(status), 'jh-notice jh-delivery-status'));
  };
  const renderObservation = (state, target) => {
    const observation = state.model.observation;
    const option = state.model.options.find(item => item.id === observation.optionId);
    target.className = 'jh-device-observation'; target.dataset.state = observation.state;
    target.dataset.optionId = observation.optionId || '';
    const table = element(doc, 'table'), body = element(doc, 'tbody');
    const row = (label, value) => {
      const line = element(doc, 'tr'), heading = element(doc, 'th', label); heading.scope = 'row';
      line.append(heading, element(doc, 'td', value)); body.append(line);
    };
    table.append(element(doc, 'caption', '표시된 조회 시각에 확인한 마지막 응답 기록'));
    row('응답 대상 설정', option?.label || '미확인');
    row('기기 응답 상태', observation.label);
    row('원 요청 시각', observation.requestedAt === null ? '미확인' : time(observation.requestedAt));
    row('기기 응답 시각', observation.observedAt === null ? '미확인' : time(observation.observedAt));
    row('응답 기록 조회 시각', time(observation.checkedAt));
    for (const field of observation.values) row(field.label, field.value === null ? '미확인' : field.value);
    table.append(body);
    target.replaceChildren(element(doc, 'h2', '마지막 기기 응답'), element(doc, 'p', observation.detail, 'jh-observation-detail'), table);
  };
  const fallback = (state, reason) => {
    updateBindings = null; content.replaceChildren();
    if (!state) {content.append(element(doc, 'p', reason || '설정 자료를 받지 못했습니다. 대화의 설정 번호로 이어가 주세요.', 'jh-fallback')); return;}
    const prose = deviceText(state.model, state.selectedOptionId).split('\n').filter(line => !line.startsWith('출처: ')).join('\n');
    const table = element(doc, 'section'), detail = element(doc, 'section'), reviewPanel = element(doc, 'section'),
      observation = element(doc, 'section'), sources = element(doc, 'section');
    content.append(element(doc, 'p', [reason, prose].filter(Boolean).join('\n'), 'jh-fallback'), table, detail, reviewPanel, observation, sources);
    renderTable(state, table); renderDetail(state, detail); renderReview(state, reviewPanel);
    renderObservation(state, observation); renderSources(state.dataModel.sources, sources);
  };
  const draw = state => {
    renderedSurfaceId = state.surface?.surfaceId || null;
    if (!state.surface) {fallback(state, '화면 구성에 문제가 있어 같은 설정의 문자 화면으로 이어갑니다.'); return;}
    const map = new Map(state.surface.components.map(component => [component.id, component])), updates = [];
    const drawNode = id => {
      const component = map.get(id); let node;
      if (component.component === 'Column') {node = element(doc, 'div', undefined, 'jh-column'); for (const child of component.children) node.append(drawNode(child));}
      else if (component.component === 'Text') {
        node = element(doc, component.variant === 'heading' ? 'h1' : component.variant === 'subheading' ? 'h2' : 'p');
        updates.push(current => {node.textContent = resolveBinding(component.text, current.dataModel);});
      } else {
        node = element(doc, 'section');
        updates.push(current => {
          if (component.component === 'DeviceSnapshot') {
            const source = resolveBinding(component.snapshot, current.dataModel), target = resolveBinding(component.target, current.dataModel), dates = element(doc, 'dl');
            node.className = 'jh-device-snapshot'; node.dataset.freshness = source.freshness;
            definition(doc, dates, '대상', target.label);
            definition(doc, dates, '업무 기록 시각', time(source.recordedAt)); definition(doc, dates, '자료 조회 시각', time(source.observedAt));
            node.replaceChildren(element(doc, 'p', source.freshnessLabel, 'jh-caption'), dates);
          } else if (component.component === 'DeviceOptions') renderTable(current, node);
          else if (component.component === 'DeviceDetail') renderDetail(current, node);
          else if (component.component === 'DeviceReview') renderReview(current, node);
          else if (component.component === 'DeviceObservation') renderObservation(current, node);
          else renderSources(resolveBinding(component.links, current.dataModel), node);
        });
      }
      node.dataset.componentId = id; return node;
    };
    content.replaceChildren(drawNode('root')); updateBindings = current => updates.forEach(update => update(current)); updateBindings(state);
  };
  const onState = (state, saved) => {
    attach(); if (updateBindings && state.surface && renderedSurfaceId === state.surface.surfaceId) updateBindings(state); else draw(state);
    recovery.textContent = saved ? '' : '이 화면을 다시 열면 선택과 대화 전달 여부를 확인해 주세요.';
    live.textContent = state.sourceChanged ? sourceChangedText : state.delivery !== 'idle' ? deliveryText(state.delivery) :
      state.dataModel.selected ? `${state.dataModel.selected.label} 선택됨.` : '설정을 선택해 주세요.';
    root.dataset.view = state.view; root.dataset.delivery = state.delivery; root.dataset.sourceChanged = String(state.sourceChanged);
    bridge.notifySize(root.scrollHeight);
  };
  const bridge = createHostBridge(win, {
    onResult: result => {
      if (disposed) return; win.clearTimeout(noDataTimer); noDataTimer = null;
      try {controller.accept(result);} catch {attach(); if (!controller.getState()) fallback(null, '');
        live.textContent = controller.getState()?.sourceChanged ? sourceChangedText : '새 자료와 현재 선택의 연결을 확인하지 못했습니다. 대화에서 원 설정을 확인해 주세요.';}
    },
    onError: message => {win.clearTimeout(noDataTimer); noDataTimer = null; attach(); if (!controller.getState()) fallback(null, message); live.textContent = message;},
    onReady: mode => {if (controller.getState()) draw(controller.getState()); else if (mode !== 'mcp') {
      win.clearTimeout(noDataTimer); noDataTimer = null; attach(); fallback(null, '선택 화면을 연결하지 못했습니다. 대화의 설정 번호로 이어가 주세요.');}},
    onContext: context => {if (['light', 'dark'].includes(context.theme)) doc.documentElement.style.colorScheme = context.theme;},
  }, {appInfo: {name: 'jh-a2ui-device', version: RENDERER_VERSION}, contextKey: 'jhDeviceSelection',
    selectionProject: value => value, allowUserMessages: true, cancelledMessage: '설정 조회가 취소되었습니다. 대화의 원 설정을 확인해 주세요.'});
  controller = createDeviceController(bridge, {onState});
  noDataTimer = win.setTimeout(() => {noDataTimer = null; if (!disposed && !controller.getState()) {
    attach(); fallback(null, '아직 설정 원자료가 도착하지 않았습니다. 도착하면 자동으로 표시됩니다.'); bridge.notifySize(root.scrollHeight);}}, 5000);
  void bridge.connect();
  const resize = typeof win.ResizeObserver === 'function' ? new win.ResizeObserver(() => bridge.notifySize(root.scrollHeight)) : null; resize?.observe(root);
  return {...controller, dispose: () => {disposed = true; controller.dispose(); win.clearTimeout(noDataTimer); resize?.disconnect(); bridge.dispose();}};
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const root = document.getElementById('jh-a2ui-device-root'); if (root) mountDeviceApp(window, document, root);
}
