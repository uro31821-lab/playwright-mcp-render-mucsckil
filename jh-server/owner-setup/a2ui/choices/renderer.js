// A bounded comparison view; the original menu is resolved by the existing host flow.
import {createHostBridge, safeSourceHref} from '../renderer.js';
import {choicesText, selectionMessage} from './presentation.mjs';

export const A2UI_VERSION = '1.0';
export const CATALOG_ID = 'urn:jh:a2ui:choices:0.1.0';
export const RENDERER_VERSION = '0.1.0';
const ASSISTANTS = {food: '먹비서', shopping: '쇼핑비서', reservation: '예약비서'};
const COMPONENTS = {Column: ['children'], Text: ['text', 'variant'], ChoiceSnapshot: ['snapshot'],
  ChoiceTable: ['choices'], ChoiceDetail: ['choice'], ChoiceReview: ['choice'], SourceLinks: ['links']};
const BINDINGS = {ChoiceSnapshot: ['snapshot', '/snapshot'], ChoiceTable: ['choices', '/choices'],
  ChoiceDetail: ['choice', '/selected'], ChoiceReview: ['choice', '/selected'], SourceLinks: ['links', '/sources']};
const DELIVERY = ['idle', 'context_pending', 'sending', 'accepted', 'rejected', 'unsupported', 'unknown'];
const LOCKED = ['context_pending', 'sending', 'unknown'];
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const has = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const text = (value, max = 2000) => typeof value === 'string' && value.length > 0 && value.length <= max;
const integer = value => Number.isSafeInteger(value) && value >= 0;
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const instant = value => text(value, 48) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
const exact = (value, required, optional = []) => object(value) && required.every(key => has(value, key)) &&
  Object.keys(value).every(key => [...required, ...optional].includes(key));
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const fail = code => {throw new Error(code);};

export function validateChoicesModel(model) {
  if (!exact(model, ['schema', 'taskId', 'sourceRevision', 'domain', 'assistantLabel', 'source', 'workflow',
    'choices', 'selectedChoiceId', 'readOnly', 'authorizesExecution', 'dispatchesTools', 'changesPersistentState']) ||
    model.schema !== 'jh.a2ui.choices.v1' || !/^choices-[a-f0-9]{64}$/.test(model.taskId) || !digest(model.sourceRevision) ||
    !has(ASSISTANTS, model.domain) || model.assistantLabel !== ASSISTANTS[model.domain] ||
    model.readOnly !== true || model.authorizesExecution !== false || model.dispatchesTools !== false || model.changesPersistentState !== false) fail('INVALID_CHOICES_MODEL');
  const source = model.source, workflow = model.workflow;
  if (!exact(source, ['ref', 'label', 'ownerScope', 'threadId', 'activeTaskId', 'storeRevision', 'recordedAt', 'observedAt', 'freshness', 'freshnessLabel']) ||
    !text(source.ref, 2048) || !text(source.label, 500) || source.ownerScope !== 'personal-jh' || !text(source.threadId, 200) ||
    !text(source.activeTaskId, 200) || !integer(source.storeRevision) || !instant(source.recordedAt) || !instant(source.observedAt) ||
    Date.parse(source.recordedAt) > Date.parse(source.observedAt) || source.freshness !== 'snapshot_only' || !text(source.freshnessLabel, 300)) fail('INVALID_SOURCE');
  if (!exact(workflow, ['taskId', 'threadId', 'menuId', 'menuSourceRef', 'menuCreatedAt', 'conditionRevision', 'storeRevision', 'mode', 'pendingEffectIds']) ||
    workflow.taskId !== source.activeTaskId || workflow.threadId !== source.threadId || !text(workflow.menuId, 200) || !text(workflow.menuSourceRef, 500) ||
    !instant(workflow.menuCreatedAt) || Date.parse(workflow.menuCreatedAt) > Date.parse(source.observedAt) || !integer(workflow.conditionRevision) ||
    workflow.storeRevision !== source.storeRevision || !['explain', 'assist', 'execute'].includes(workflow.mode) ||
    !Array.isArray(workflow.pendingEffectIds) || workflow.pendingEffectIds.length > 256 ||
    workflow.pendingEffectIds.some(id => !text(id, 200)) || new Set(workflow.pendingEffectIds).size !== workflow.pendingEffectIds.length) fail('INVALID_WORKFLOW');
  if (!Array.isArray(model.choices) || !model.choices.length || model.choices.length > 20) fail('INVALID_CHOICES');
  const ids = new Set();
  for (const choice of model.choices) {
    if (!exact(choice, ['id', 'label', 'fields', 'sources']) || !text(choice.id, 200) || ids.has(choice.id) || !text(choice.label, 300) ||
      !Array.isArray(choice.fields) || choice.fields.length > 20 || !Array.isArray(choice.sources) || choice.sources.length > 20) fail('INVALID_CHOICE');
    ids.add(choice.id);
    for (const field of choice.fields) if (!exact(field, ['label', 'value']) || !text(field.label, 120) ||
      field.value !== null && !text(field.value, 2000)) fail('INVALID_CHOICE_FIELD');
    for (const link of choice.sources) if (!exact(link, ['ref', 'label']) || !text(link.ref, 2048) || !text(link.label, 500)) fail('INVALID_CHOICE_SOURCE');
  }
  if (model.selectedChoiceId !== null && !ids.has(model.selectedChoiceId)) fail('INVALID_SELECTION');
  return model;
}

export function makeDataModel(model, selectedChoiceId) {
  const selected = selectedChoiceId === null ? null : model.choices.find(choice => choice.id === selectedChoiceId);
  if (selected === undefined) fail('UNKNOWN_CHOICE');
  const sources = new Map([[model.source.ref, {ref: model.source.ref, label: model.source.label}]]);
  if (!sources.has(model.workflow.menuSourceRef)) sources.set(model.workflow.menuSourceRef, {ref: model.workflow.menuSourceRef, label: '원래 선택 메뉴'});
  for (const source of selected?.sources || []) if (!sources.has(source.ref)) sources.set(source.ref, source);
  return {taskId: model.taskId, sourceRevision: model.sourceRevision, domain: model.domain, assistantLabel: model.assistantLabel,
    snapshot: model.source, choices: model.choices, selectedChoiceId, selected, sources: [...sources.values()]};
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
  if (!same(surface.dataModel, makeDataModel(model, model.selectedChoiceId))) fail('SURFACE_MODEL_MISMATCH');
  if (!Array.isArray(surface.components) || !surface.components.length || surface.components.length > 32) fail('INVALID_COMPONENTS');
  const map = new Map();
  for (const component of surface.components) {
    if (!object(component) || !/^[A-Za-z_][A-Za-z_0-9]*$/.test(component.id) || map.has(component.id) || !has(COMPONENTS, component.component) ||
      Object.keys(component).some(key => !['id', 'component', ...COMPONENTS[component.component]].includes(key))) fail('UNSUPPORTED_COMPONENT');
    if (component.component === 'Column' && (!Array.isArray(component.children) || component.children.length > 32 || component.children.some(id => typeof id !== 'string'))) fail('INVALID_CHILDREN');
    if (component.component === 'Text' && (typeof resolveBinding(component.text, surface.dataModel) !== 'string' ||
      resolveBinding(component.text, surface.dataModel).length > 4000 || !['heading', 'subheading', 'body', 'caption'].includes(component.variant || 'body'))) fail('INVALID_TEXT');
    const binding = BINDINGS[component.component];
    if (binding && !same(component[binding[0]], {'@path': binding[1]})) fail('UNSUPPORTED_BINDING');
    map.set(component.id, component);
  }
  const visited = new Set();
  const visit = (id, depth = 0) => {
    if (!map.has(id) || visited.has(id) || depth > 10) fail('INVALID_COMPONENT_TREE');
    visited.add(id); for (const child of map.get(id).children || []) visit(child, depth + 1);
  };
  visit('root'); if (visited.size !== map.size) fail('UNREACHABLE_COMPONENT'); return surface;
}

/** Exact, hidden receiver input. No opaque original menu value is copied. */
export function selectionSnapshot(state) {
  if (state.selectedChoiceId === null) return null;
  const workflow = state.model.workflow;
  return {schema: 'jh.a2ui.choice-selection.v1', taskId: state.model.taskId,
    sourceRevision: state.model.sourceRevision, contextBinding: state.contextBinding,
    workflow: {taskId: workflow.taskId, threadId: workflow.threadId, menuId: workflow.menuId,
      menuSourceRef: workflow.menuSourceRef, menuCreatedAt: workflow.menuCreatedAt,
      conditionRevision: workflow.conditionRevision, storeRevision: workflow.storeRevision}, choiceId: state.selectedChoiceId};
}
export function widgetSnapshot(state) {
  return {schema: 'jh.a2ui.choice-widget-state.v1', taskId: state.model.taskId,
    sourceRevision: state.model.sourceRevision, contextBinding: state.contextBinding,
    selectedChoiceId: state.selectedChoiceId, view: state.view, delivery: state.delivery, handoff: selectionSnapshot(state)};
}
function validRecovery(stored, state) {
  if (!exact(stored, ['schema', 'taskId', 'sourceRevision', 'contextBinding', 'selectedChoiceId', 'view', 'delivery', 'handoff']) ||
    stored.schema !== 'jh.a2ui.choice-widget-state.v1' || stored.taskId !== state.model.taskId ||
    stored.sourceRevision !== state.model.sourceRevision || stored.contextBinding !== state.contextBinding ||
    !['browse', 'review'].includes(stored.view) || !DELIVERY.includes(stored.delivery) ||
    stored.selectedChoiceId !== null && !state.model.choices.some(choice => choice.id === stored.selectedChoiceId) ||
    stored.selectedChoiceId === null && (stored.view !== 'browse' || stored.delivery !== 'idle')) return false;
  const expected = selectionSnapshot({...state, selectedChoiceId: stored.selectedChoiceId});
  if (expected === null) return stored.handoff === null;
  if (!object(stored.handoff) || !object(stored.handoff.workflow) || !integer(stored.handoff.workflow.storeRevision) ||
    stored.handoff.workflow.storeRevision > expected.workflow.storeRevision) return false;
  // Unrelated ledger revisions do not make a sent/uncertain selection safe to
  // send again. Every semantic binding must still match the current snapshot.
  return same({...stored.handoff, workflow: {...stored.handoff.workflow, storeRevision: expected.workflow.storeRevision}}, expected);
}
export function ingestResult(previous, result, recovered = null) {
  if (!object(result) || result.isError) fail('TOOL_RESULT_ERROR');
  const payload = result.structuredContent || result, model = validateChoicesModel(payload.model);
  if (!digest(payload.contextBinding)) fail('INVALID_CONTEXT_BINDING');
  if (previous && (previous.model.taskId !== model.taskId || previous.model.sourceRevision !== model.sourceRevision ||
    previous.contextBinding !== payload.contextBinding)) fail('MODEL_SCOPE_MISMATCH');
  const surfaceId = payload.a2ui?.length === 1 ? payload.a2ui[0]?.createSurface?.surfaceId : null;
  const resultSurfaceId = text(surfaceId, 256) ? surfaceId : null;
  let state = {model, contextBinding: payload.contextBinding, selectedChoiceId: model.selectedChoiceId,
    view: 'browse', delivery: 'idle', dataModel: null, surface: null, surfaceError: null, resultSurfaceId};
  const newSurface = previous && resultSurfaceId && resultSurfaceId !== previous.resultSurfaceId;
  const keepDelivery = previous && [...LOCKED, 'accepted'].includes(previous.delivery);
  const explicitSelection = newSurface && model.selectedChoiceId !== null;
  const stored = previous ? explicitSelection && !keepDelivery ? null : widgetSnapshot(previous) : recovered;
  if (validRecovery(stored, state)) state = {...state, selectedChoiceId: stored.selectedChoiceId, view: stored.view,
    delivery: ['context_pending', 'sending'].includes(stored.delivery) ? 'unknown' : stored.delivery};
  // Same-frame replay must not turn its still-running request into a retryable state.
  if (previous && validRecovery(stored, state) && ['context_pending', 'sending'].includes(previous.delivery)) state.delivery = previous.delivery;
  state.dataModel = makeDataModel(model, state.selectedChoiceId);
  try {
    if (!Array.isArray(payload.a2ui) || payload.a2ui.length !== 1) fail('INVALID_A2UI_ENVELOPE');
    state.surface = validateSurface(payload.a2ui[0], model);
  } catch (error) {state.surfaceError = error.message;}
  return state;
}
export function selectChoice(state, choiceId) {
  if (LOCKED.includes(state.delivery)) fail('DELIVERY_LOCKED');
  if (choiceId === state.selectedChoiceId) return state;
  return {...state, selectedChoiceId: choiceId, dataModel: makeDataModel(state.model, choiceId), view: 'browse', delivery: 'idle'};
}
export function reviewChoice(state) {
  if (!state.dataModel.selected || ['context_pending', 'sending'].includes(state.delivery)) fail('REVIEW_UNAVAILABLE');
  return {...state, view: 'review'};
}
export function cancelReview(state) {
  if (['context_pending', 'sending'].includes(state.delivery)) return state;
  return {...state, view: 'browse'};
}

/** The same controller drives DOM and focused protocol-order tests. */
export function createChoicesController(bridge, {onState = () => {}} = {}) {
  let state = null, disposed = false;
  const publish = next => {
    if (disposed) return state;
    state = next; const saved = bridge.saveWidgetState(widgetSnapshot(state)); onState(state, saved); return state;
  };
  const confirm = async () => {
    if (disposed || !state || state.view !== 'review' || !state.dataModel.selected) return {status: 'not_ready'};
    if ([...LOCKED, 'accepted'].includes(state.delivery)) return {status: state.delivery};
    if (!bridge.canSendUserMessage()) {publish({...state, delivery: 'unsupported'}); return {status: 'unsupported'};}
    const handoff = selectionSnapshot(state), message = selectionMessage(state.model, handoff);
    publish({...state, delivery: 'context_pending'});
    let acknowledged = false;
    try {acknowledged = await bridge.updateModelContext({taskId: handoff.taskId, sourceRevision: handoff.sourceRevision,
      selectedChoiceId: handoff.choiceId, confirmedSelection: handoff});} catch {acknowledged = false;}
    if (disposed) return {status: 'unknown'};
    if (!acknowledged) {publish({...state, delivery: 'rejected'}); return {status: 'rejected'};}
    publish({...state, delivery: 'sending'}); // Store BEFORE a message can leave this iframe.
    let outcome;
    try {outcome = await bridge.sendUserMessage(message);} catch {outcome = {status: 'unknown'};}
    const status = ['accepted', 'rejected', 'unsupported', 'unknown'].includes(outcome?.status) ? outcome.status : 'unknown';
    if (!disposed) publish({...state, delivery: status}); return {status};
  };
  return {getState: () => state,
    accept: result => publish(ingestResult(state, result, bridge.getRecoveredSelection())),
    choose: id => publish(selectChoice(state, id)), review: () => publish(reviewChoice(state)),
    cancel: () => publish(cancelReview(state)), confirm, dispose: () => {disposed = true;}};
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
  accepted: '대화에 전달했습니다.', rejected: '선택 내용을 대화에 전달하지 못했습니다. 내용을 확인한 뒤 다시 눌러 주세요.',
  unsupported: '이 화면에서는 대화로 보낼 수 없습니다. 아래 문구나 후보 번호로 이어가 주세요.',
  unknown: '대화 전달 여부를 확인하지 못했습니다. 대화에서 전달 여부를 먼저 확인해 주세요. 이 화면은 다시 보내지 않습니다.'}[status]);

export function mountChoicesApp(win, doc, root) {
  let disposed = false, noDataTimer = null, updateBindings = null, renderedSurfaceId = null, controller;
  const content = element(doc, 'div'), live = element(doc, 'p', '', 'jh-live'), recovery = element(doc, 'p', '', 'jh-caption');
  live.setAttribute('role', 'status'); live.setAttribute('aria-live', 'polite');
  const attach = () => {if (!root.contains(content)) root.replaceChildren(content, live, recovery);};
  const openSource = async (href, link) => {if (!await bridge.openSourceFrom(link, href) && !disposed) live.textContent = `출처를 열지 못했습니다. 링크 주소를 복사해 확인해 주세요. ${href}`;};
  const renderSources = (sources, target) => {
    target.className = 'jh-choice-sources'; const list = element(doc, 'ul');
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
    const focused = doc.activeElement?.dataset?.choiceId;
    try {controller.choose(id); if (focused) [...content.querySelectorAll('button[data-choice-id]')]
      .find(button => button.dataset.choiceId === focused)?.focus({preventScroll: true});}
    catch {live.textContent = '전달 여부를 확인할 때까지 현재 선택을 유지합니다.';}
  };
  const review = () => {try {controller.review(); focus('[data-action="confirm"]');} catch {live.textContent = '먼저 후보를 선택해 주세요.';}};
  const cancel = () => {controller.cancel(); focus('[data-action="review"]');};
  const renderTable = (state, target) => {
    target.className = 'jh-table-wrap jh-choice-table'; target.hidden = state.view === 'review';
    const table = element(doc, 'table'), head = element(doc, 'thead'), header = element(doc, 'tr'), body = element(doc, 'tbody');
    table.append(element(doc, 'caption', '후보를 선택하면 같은 자료의 상세를 볼 수 있습니다.'));
    for (const label of ['후보', '제공된 비교 정보']) {const cell = element(doc, 'th', label); cell.scope = 'col'; header.append(cell);}
    head.append(header);
    state.model.choices.forEach((choice, index) => {
      const row = element(doc, 'tr'); row.dataset.choiceId = choice.id;
      const label = element(doc, 'th'), value = element(doc, 'td'); label.scope = 'row';
      const button = element(doc, 'button', `${index + 1}. ${choice.label}`); button.type = 'button'; button.dataset.choiceId = choice.id;
      button.setAttribute('aria-pressed', String(choice.id === state.selectedChoiceId)); button.disabled = LOCKED.includes(state.delivery);
      button.addEventListener('click', () => choose(choice.id)); label.append(button); value.append(fields(doc, choice)); row.append(label, value); body.append(row);
    });
    table.append(head, body); target.replaceChildren(table);
  };
  const renderDetail = (state, target) => {
    target.className = 'jh-choice-detail'; target.dataset.choiceId = state.selectedChoiceId || ''; target.hidden = state.view === 'review';
    const choice = state.dataModel.selected;
    if (!choice) {target.replaceChildren(element(doc, 'p', '아직 선택한 후보가 없습니다.')); return;}
    const button = element(doc, 'button', '선택 내용 검토'); button.type = 'button'; button.dataset.action = 'review';
    button.addEventListener('click', review); button.disabled = ['context_pending', 'sending'].includes(state.delivery);
    target.replaceChildren(element(doc, 'h2', choice.label), fields(doc, choice, true), button);
    if (state.delivery !== 'idle') target.append(element(doc, 'p', deliveryText(state.delivery), 'jh-notice'));
  };
  const renderReview = (state, target) => {
    target.className = 'jh-choice-review'; target.hidden = state.view !== 'review'; target.dataset.choiceId = state.selectedChoiceId || '';
    target.dataset.delivery = state.delivery; target.replaceChildren(); if (!state.dataModel.selected) return;
    const handoff = selectionSnapshot(state), message = selectionMessage(state.model, handoff), actions = element(doc, 'div', undefined, 'jh-actions');
    const back = element(doc, 'button', '뒤로'), cancelButton = element(doc, 'button', '검토 취소'), confirm = element(doc, 'button', '이 선택으로 이어가기');
    for (const button of [back, cancelButton, confirm]) button.type = 'button';
    back.dataset.action = 'back'; cancelButton.dataset.action = 'cancel'; confirm.dataset.action = 'confirm';
    back.addEventListener('click', cancel); cancelButton.addEventListener('click', cancelButtonEvent => {cancelButtonEvent.preventDefault(); cancel();});
    confirm.addEventListener('click', () => {void controller.confirm();});
    back.disabled = cancelButton.disabled = ['context_pending', 'sending'].includes(state.delivery);
    confirm.disabled = !bridge.canSendUserMessage() || [...LOCKED, 'accepted'].includes(state.delivery);
    actions.append(back, cancelButton, confirm);
    target.append(element(doc, 'h2', '선택 내용 검토'), element(doc, 'p', state.dataModel.selected.label),
      fields(doc, state.dataModel.selected, true), element(doc, 'p', message, 'jh-message-preview'), actions);
    if (state.model.workflow.pendingEffectIds.length) target.append(element(doc, 'p', '결과 미확정 기록이 있습니다. 이어서 원 결과를 먼저 확인합니다.', 'jh-notice'));
    const status = state.delivery === 'idle' && !bridge.canSendUserMessage() ? 'unsupported' : state.delivery;
    if (status !== 'idle') target.append(element(doc, 'p', deliveryText(status), 'jh-notice jh-delivery-status'));
  };
  const fallback = (state, reason) => {
    updateBindings = null; content.replaceChildren();
    if (!state) {content.append(element(doc, 'p', reason || '후보 자료를 받지 못했습니다. 대화의 후보 번호로 이어가 주세요.', 'jh-fallback')); return;}
    const prose = choicesText(state.model, state.selectedChoiceId).split('\n').filter(line => !line.startsWith('출처: ')).join('\n');
    const table = element(doc, 'section'), detail = element(doc, 'section'), reviewPanel = element(doc, 'section'), sources = element(doc, 'section');
    content.append(element(doc, 'p', [reason, prose].filter(Boolean).join('\n'), 'jh-fallback'), table, detail, reviewPanel, sources);
    renderTable(state, table); renderDetail(state, detail); renderReview(state, reviewPanel); renderSources(state.dataModel.sources, sources);
  };
  const draw = state => {
    renderedSurfaceId = state.surface?.surfaceId || null;
    if (!state.surface) {fallback(state, '화면 구성에 문제가 있어 같은 후보의 문자 화면으로 이어갑니다.'); return;}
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
          if (component.component === 'ChoiceSnapshot') {
            const source = resolveBinding(component.snapshot, current.dataModel), dates = element(doc, 'dl');
            node.className = 'jh-choice-snapshot'; node.dataset.freshness = source.freshness;
            definition(doc, dates, '업무 기록 시각', time(source.recordedAt)); definition(doc, dates, '자료 조회 시각', time(source.observedAt));
            node.replaceChildren(element(doc, 'p', source.freshnessLabel, 'jh-caption'), dates);
          } else if (component.component === 'ChoiceTable') renderTable(current, node);
          else if (component.component === 'ChoiceDetail') renderDetail(current, node);
          else if (component.component === 'ChoiceReview') renderReview(current, node);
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
    live.textContent = state.delivery !== 'idle' ? deliveryText(state.delivery) : state.dataModel.selected ? `${state.dataModel.selected.label} 선택됨.` : '후보를 선택해 주세요.';
    root.dataset.view = state.view; root.dataset.delivery = state.delivery; bridge.notifySize(root.scrollHeight);
  };
  const bridge = createHostBridge(win, {
    onResult: result => {
      if (disposed) return; win.clearTimeout(noDataTimer); noDataTimer = null;
      try {controller.accept(result);} catch {attach(); if (!controller.getState()) fallback(null, ''); live.textContent = '새 자료와 현재 선택의 연결을 확인하지 못했습니다. 대화에서 원 메뉴를 확인해 주세요.';}
    },
    onError: message => {win.clearTimeout(noDataTimer); noDataTimer = null; attach(); if (!controller.getState()) fallback(null, message); live.textContent = message;},
    onReady: mode => {if (controller.getState()) draw(controller.getState()); else if (mode !== 'mcp') {
      win.clearTimeout(noDataTimer); noDataTimer = null; attach(); fallback(null, '선택 화면을 연결하지 못했습니다. 대화의 후보 번호로 이어가 주세요.');}},
    onContext: context => {if (['light', 'dark'].includes(context.theme)) doc.documentElement.style.colorScheme = context.theme;},
  }, {appInfo: {name: 'jh-a2ui-choices', version: RENDERER_VERSION}, contextKey: 'jhChoiceSelection',
    selectionProject: value => value, allowUserMessages: true, cancelledMessage: '후보 조회가 취소되었습니다. 대화의 원 메뉴를 확인해 주세요.'});
  controller = createChoicesController(bridge, {onState});
  noDataTimer = win.setTimeout(() => {noDataTimer = null; if (!disposed && !controller.getState()) {
    attach(); fallback(null, '아직 후보 원자료가 도착하지 않았습니다. 도착하면 자동으로 표시됩니다.'); bridge.notifySize(root.scrollHeight);}}, 5000);
  void bridge.connect();
  const resize = typeof win.ResizeObserver === 'function' ? new win.ResizeObserver(() => bridge.notifySize(root.scrollHeight)) : null; resize?.observe(root);
  return {...controller, dispose: () => {disposed = true; controller.dispose(); win.clearTimeout(noDataTimer); resize?.disconnect(); bridge.dispose();}};
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const root = document.getElementById('jh-a2ui-choices-root'); if (root) mountChoicesApp(window, document, root);
}
