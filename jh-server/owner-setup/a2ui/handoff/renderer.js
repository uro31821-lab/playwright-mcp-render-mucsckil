// Local handoff delivery never supplies approval or external-result evidence.
import {createHostBridge, safeSourceHref} from '../renderer.js';
import {handoffText, handoffSelectionMessage} from './presentation.mjs';

export const A2UI_VERSION = '1.0';
export const CATALOG_ID = 'urn:jh:a2ui:handoff:0.1.0';
export const RENDERER_VERSION = '0.1.6';
const COMPONENTS = {Column: ['children'], Text: ['text', 'variant'], HandoffSnapshot: ['snapshot', 'subject', 'safety'],
  HandoffRecords: ['records'], HandoffActions: ['actions'], HandoffDetail: ['action'], HandoffReview: ['action'], SourceLinks: ['links']};
const BINDINGS = {HandoffSnapshot: [['snapshot', '/snapshot'], ['subject', '/subject'], ['safety', '/safety']],
  HandoffRecords: [['records', '/records']], HandoffActions: [['actions', '/actions']], HandoffDetail: [['action', '/selected']],
  HandoffReview: [['action', '/selected']], SourceLinks: [['links', '/sources']]};
const RECORD_STATES = ['info', 'pending', 'waiting_user', 'ready', 'unconfirmed', 'closed', 'completed_record', 'partial', 'failed', 'expired'];
const INTENTS = ['inspect_result', 'open_user_surface', 'review_changed_terms', 'continue_task'];
const DELIVERY = ['idle', 'context_pending', 'sending', 'accepted', 'rejected', 'unsupported', 'unknown'];
const PENDING = ['context_pending', 'sending'];
const LOCKED = [...PENDING, 'accepted', 'unknown'];
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const has = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const text = (value, max = 2000) => typeof value === 'string' && value.length > 0 && value.length <= max;
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const instant = value => text(value, 48) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
const exact = (value, required, optional = []) => object(value) && required.every(key => has(value, key)) &&
  Object.keys(value).every(key => [...required, ...optional].includes(key));
const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']'
  : object(value) ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}' : JSON.stringify(value);
const same = (left, right) => canonical(left) === canonical(right);
const fail = code => {throw new Error(code);};
const newest = (left, right) => Date.parse(left) >= Date.parse(right) ? left : right;
const freezeDelivery = value => PENDING.includes(value) ? 'unknown' : value;

export function validateHandoffModel(model) {
  if (!exact(model, ['schema', 'taskId', 'sourceRevision', 'domain', 'assistantLabel', 'source', 'subject', 'records',
    'actions', 'selectedActionId', 'safety', 'readOnly', 'authorizesExecution', 'dispatchesTools']) ||
    model.schema !== 'jh.a2ui.handoff.v1' || !/^handoff-[a-f0-9]{64}$/.test(model.taskId) || !digest(model.sourceRevision) ||
    !['station', 'pickle'].includes(model.domain) || model.assistantLabel !== '비서관리비서' ||
    model.readOnly !== true || model.authorizesExecution !== false || model.dispatchesTools !== false) fail('INVALID_HANDOFF_MODEL');
  const source = model.source, receiptClockSkew = model.domain === 'station' ? 30000 : 0;
  if (!exact(source, ['ref', 'label', 'recordedAt', 'observedAt', 'kind', 'freshnessLabel']) || !text(source.ref, 4096) ||
    !text(source.label, 300) || source.recordedAt !== null && !instant(source.recordedAt) || !instant(source.observedAt) ||
    source.kind !== (model.domain === 'station' ? 'station_records' : 'supplied_report') || !text(source.freshnessLabel, 300)) fail('INVALID_SOURCE');
  if (source.recordedAt !== null && Date.parse(source.recordedAt) > Date.parse(source.observedAt) + receiptClockSkew) fail('INVALID_SOURCE_TIME');
  if (!exact(model.subject, ['label', 'kind']) || !text(model.subject.label, 300) ||
    !['checkout', 'support', 'refund'].includes(model.subject.kind)) fail('INVALID_SUBJECT');
  const fields = values => Array.isArray(values) && values.length <= 20 && values.every(field =>
    exact(field, ['label', 'value']) && text(field.label, 300) && (field.value === null || text(field.value, 2000)));
  const sources = values => Array.isArray(values) && values.length <= 20 && values.every(source =>
    exact(source, ['ref', 'label']) && text(source.ref, 4096) && text(source.label, 300));
  if (!Array.isArray(model.records) || !model.records.length || model.records.length > 20) fail('INVALID_RECORDS');
  const recordIds = new Set();
  for (const record of model.records) {
    if (!exact(record, ['id', 'label', 'state', 'statusLabel', 'detail', 'recordedAt', 'checkedAt', 'fields', 'sources']) ||
      !text(record.id, 200) || recordIds.has(record.id) || !text(record.label, 300) || !RECORD_STATES.includes(record.state) ||
      !text(record.statusLabel, 300) || !text(record.detail, 65536) || record.recordedAt !== null && !instant(record.recordedAt) ||
      !instant(record.checkedAt) || !fields(record.fields) || !sources(record.sources)) fail('INVALID_RECORD');
    if (Date.parse(record.checkedAt) > Date.parse(source.observedAt) || record.recordedAt !== null &&
      Date.parse(record.recordedAt) > Date.parse(record.checkedAt) + receiptClockSkew) fail('INVALID_RECORD_TIME');
    recordIds.add(record.id);
  }
  if (!Array.isArray(model.actions) || model.actions.length > 8) fail('INVALID_ACTIONS');
  const actionIds = new Set();
  for (const action of model.actions) {
    if (!exact(action, ['id', 'label', 'intent', 'detail', 'fields', 'sources']) || !text(action.id, 200) || actionIds.has(action.id) ||
      !text(action.label, 300) || !INTENTS.includes(action.intent) || !text(action.detail, 2000) ||
      !fields(action.fields) || !sources(action.sources)) fail('INVALID_ACTION');
    actionIds.add(action.id);
  }
  if (model.selectedActionId !== null && !actionIds.has(model.selectedActionId)) fail('INVALID_SELECTION');
  if (!exact(model.safety, ['requiresResultInspection', 'requiresNewReview', 'userControlsRequired',
    'currentExternalResultVerified', 'automaticReplayAllowed']) ||
    !['requiresResultInspection', 'requiresNewReview', 'userControlsRequired'].every(key => typeof model.safety[key] === 'boolean') ||
    model.safety.currentExternalResultVerified !== false || model.safety.automaticReplayAllowed !== false) fail('INVALID_SAFETY');
  return model;
}

export function makeDataModel(model, selectedActionId) {
  const selected = selectedActionId === null ? null : model.actions.find(action => action.id === selectedActionId);
  if (selected === undefined) fail('UNKNOWN_ACTION');
  const sources = new Map([[model.source.ref, {ref: model.source.ref, label: model.source.label}]]);
  for (const record of model.records) for (const source of record.sources) if (!sources.has(source.ref)) sources.set(source.ref, source);
  for (const source of selected?.sources || []) if (!sources.has(source.ref)) sources.set(source.ref, source);
  return {taskId: model.taskId, sourceRevision: model.sourceRevision, domain: model.domain, assistantLabel: model.assistantLabel,
    snapshot: model.source, subject: model.subject, safety: model.safety, records: model.records, actions: model.actions,
    selectedActionId, selected, sources: [...sources.values()]};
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
  if (!same(surface.dataModel, makeDataModel(model, model.selectedActionId))) fail('SURFACE_MODEL_MISMATCH');
  if (!Array.isArray(surface.components) || !surface.components.length || surface.components.length > 32) fail('INVALID_COMPONENTS');
  const map = new Map();
  for (const component of surface.components) {
    if (!object(component) || !/^[A-Za-z_][A-Za-z_0-9]*$/.test(component.id) || map.has(component.id) || !has(COMPONENTS, component.component) ||
      Object.keys(component).some(key => !['id', 'component', ...COMPONENTS[component.component]].includes(key))) fail('UNSUPPORTED_COMPONENT');
    if (component.component === 'Column' && (!Array.isArray(component.children) || component.children.length > 32 || component.children.some(id => typeof id !== 'string'))) fail('INVALID_CHILDREN');
    if (component.component === 'Text' && (typeof resolveBinding(component.text, surface.dataModel) !== 'string' ||
      resolveBinding(component.text, surface.dataModel).length > 4000 || !['heading', 'subheading', 'body', 'caption'].includes(component.variant || 'body'))) fail('INVALID_TEXT');
    for (const [property, pointer] of BINDINGS[component.component] || []) if (!same(component[property], {'@path': pointer})) fail('UNSUPPORTED_BINDING');
    map.set(component.id, component);
  }
  const visited = new Set();
  const visit = (id, depth = 0) => {
    if (!map.has(id) || visited.has(id) || depth > 10) fail('INVALID_COMPONENT_TREE');
    visited.add(id); for (const child of map.get(id).children || []) visit(child, depth + 1);
  };
  visit('root'); if (visited.size !== map.size) fail('UNREACHABLE_COMPONENT');
  for (const required of Object.keys(BINDINGS)) if (!surface.components.some(component => component.component === required)) fail('MISSING_RECORD_OR_REVIEW_VIEW');
  return surface;
}

export function selectionSnapshot(state) {
  if (state.selectedActionId === null) return null;
  return {schema: 'jh.a2ui.handoff-selection.v1', taskId: state.model.taskId,
    sourceRevision: state.model.sourceRevision, contextBinding: state.contextBinding, actionId: state.selectedActionId};
}
/** Only local delivery and replay barriers; original records/approval evidence are excluded. */
export function widgetSnapshot(state) {
  // A stale first render must not replace the newer checkpoint on reopen.
  if (state.waitingFor) return state.waitingFor;
  return {schema: 'jh.a2ui.handoff-widget-state.v1', taskId: state.model.taskId, sourceRevision: state.model.sourceRevision,
    contextBinding: state.contextBinding, selectedActionId: state.selectedActionId, view: state.view, delivery: state.delivery,
    handoff: state.handoff, lastReadAt: state.lastReadAt, retiredRevisions: [...state.retiredRevisions], recheckRequired: state.recheckRequired};
}
function validSelection(value, taskId) {
  return exact(value, ['schema', 'taskId', 'sourceRevision', 'contextBinding', 'actionId']) && value.schema === 'jh.a2ui.handoff-selection.v1' &&
    value.taskId === taskId && digest(value.sourceRevision) && digest(value.contextBinding) && text(value.actionId, 200);
}
function validRecovery(stored, state) {
  return exact(stored, ['schema', 'taskId', 'sourceRevision', 'contextBinding', 'selectedActionId', 'view', 'delivery',
    'handoff', 'lastReadAt', 'retiredRevisions', 'recheckRequired']) && stored.schema === 'jh.a2ui.handoff-widget-state.v1' &&
    stored.taskId === state.model.taskId && digest(stored.sourceRevision) && digest(stored.contextBinding) &&
    (stored.sourceRevision !== state.model.sourceRevision || stored.contextBinding === state.contextBinding) &&
    (stored.selectedActionId === null || text(stored.selectedActionId, 200)) && ['browse', 'review'].includes(stored.view) &&
    DELIVERY.includes(stored.delivery) && (stored.handoff === null || validSelection(stored.handoff, state.model.taskId)) &&
    (!LOCKED.includes(stored.delivery) || stored.handoff !== null) && instant(stored.lastReadAt) &&
    Array.isArray(stored.retiredRevisions) && stored.retiredRevisions.length <= 64 && stored.retiredRevisions.every(digest) &&
    new Set(stored.retiredRevisions).size === stored.retiredRevisions.length && typeof stored.recheckRequired === 'boolean';
}
function retire(revisions, revision) {
  const next = [...new Set([...revisions, revision])]; return next.length <= 64 ? next : null;
}
function recordSemantics(record, domain) {
  const {checkedAt, ...semantic} = record;
  if (domain === 'station' && record.id === 'station-receiver') delete semantic.recordedAt;
  return semantic;
}
function modelSemantics(model) {
  const {observedAt, ...source} = model.source;
  return {...model, source, selectedActionId: null, records: model.records.map(record => recordSemantics(record, model.domain))};
}
function mergeRecords(previous, incoming) {
  let conflict = false;
  const old = new Map(previous.records.map(record => [record.id, record]));
  const records = incoming.records.map(record => {
    const before = old.get(record.id); if (!before) return record;
    const earlier = Date.parse(record.checkedAt) < Date.parse(before.checkedAt), equal = Date.parse(record.checkedAt) === Date.parse(before.checkedAt);
    if ((earlier || equal) && !same(recordSemantics(before, previous.domain), recordSemantics(record, incoming.domain))) {conflict = true; return before;}
    return earlier ? before : record;
  });
  return {records, conflict};
}
function blocked(previous, observedAt = previous.lastReadAt) {
  return {...previous, view: 'browse', recheckRequired: true, delivery: freezeDelivery(previous.delivery),
    ...(previous.waitingFor ? {waitingFor: {...previous.waitingFor, recheckRequired: true}} : {}),
    lastReadAt: newest(previous.lastReadAt, observedAt)};
}

// A late checkpoint can invalidate a review. It cannot supply records,
// restore a cancelled draft or replace the handoff that was actually sent.
function lateSourceBarrier(state, current, stored) {
  const order = Date.parse(stored.lastReadAt) - Date.parse(current.lastReadAt);
  const changed = stored.sourceRevision !== current.sourceRevision;
  // A clean echo can still carry retirement history missing on first mount.
  // Merge only the barriers. Keep the local selection and the freshest clock.
  if (!changed) {
    const retiredRevisions = [...new Set([...current.retiredRevisions, ...stored.retiredRevisions])];
    if (retiredRevisions.length > 64 || retiredRevisions.includes(current.sourceRevision)) return blocked(state);
    // The checkpoint can advance ordering, never the timestamps shown on records.
    if (order > 0 || retiredRevisions.length !== current.retiredRevisions.length) {
      const lastReadAt = newest(current.lastReadAt, stored.lastReadAt);
      state = state.waitingFor
        ? {...state, lastReadAt, waitingFor: {...state.waitingFor, lastReadAt, retiredRevisions}}
        : {...state, lastReadAt, retiredRevisions};
    }
    if (!stored.recheckRequired || current.recheckRequired && order === 0) return state;
  }
  if (order < 0) return state;
  const next = blocked(state, stored.lastReadAt);
  if (next.waitingFor) next.waitingFor.lastReadAt = next.lastReadAt;
  if (!changed || order === 0 || current.retiredRevisions.includes(stored.sourceRevision)) return next;
  const retired = retire([...current.retiredRevisions, ...stored.retiredRevisions], current.sourceRevision);
  if (!retired || retired.includes(stored.sourceRevision)) return next;
  next.waitingFor = {...stored, view: 'browse', selectedActionId: state.selectedActionId,
    retiredRevisions: retired, delivery: next.delivery, handoff: next.handoff};
  return next;
}

export function ingestResult(previous, result, recovered = null) {
  if (!object(result) || result.isError) fail('TOOL_RESULT_ERROR');
  const payload = result.structuredContent || result, model = validateHandoffModel(payload.model);
  if (!digest(payload.contextBinding)) fail('INVALID_CONTEXT_BINDING');
  if (previous && (previous.model.taskId !== model.taskId || previous.model.sourceRevision === model.sourceRevision &&
    previous.contextBinding !== payload.contextBinding)) fail('MODEL_SCOPE_MISMATCH');
  if (previous?.waitingFor) {
    const saved = previous.waitingFor;
    if (Date.parse(model.source.observedAt) < Date.parse(saved.lastReadAt)) return previous;
    if (model.sourceRevision === saved.sourceRevision && payload.contextBinding !== saved.contextBinding) fail('MODEL_SCOPE_MISMATCH');
    previous = null; recovered = saved;
  }
  let surface = null, surfaceError = null;
  try {
    if (!Array.isArray(payload.a2ui) || payload.a2ui.length !== 1) fail('INVALID_A2UI_ENVELOPE');
    surface = validateSurface(payload.a2ui[0], model);
  } catch (error) {surfaceError = error.message;}
  let state = {model, contextBinding: payload.contextBinding, selectedActionId: model.selectedActionId, view: 'browse',
    delivery: 'idle', handoff: null, lastReadAt: model.source.observedAt, retiredRevisions: [], recheckRequired: false,
    surface, surfaceError, dataModel: null};
  if (previous) {
    const readOrder = Date.parse(model.source.observedAt) - Date.parse(previous.lastReadAt);
    if (readOrder < 0) return previous;
    const revisionChanged = model.sourceRevision !== previous.model.sourceRevision;
    if (previous.retiredRevisions.includes(model.sourceRevision) ||
      readOrder === 0 && (revisionChanged || !same(modelSemantics(previous.model), modelSemantics(model)))) return blocked(previous, model.source.observedAt);
    const retiredRevisions = revisionChanged ? retire(previous.retiredRevisions, previous.model.sourceRevision) : previous.retiredRevisions;
    if (!retiredRevisions) return blocked(previous, model.source.observedAt);
    const merged = mergeRecords(previous.model, model);
    if (!revisionChanged && !same(modelSemantics(previous.model), modelSemantics({...model, records: merged.records})))
      return blocked(previous, model.source.observedAt);
    const recheckRequired = merged.conflict || previous.recheckRequired && readOrder === 0;
    state = {...state, model: {...model, records: merged.records}, retiredRevisions, recheckRequired,
      selectedActionId: model.actions.some(action => action.id === previous.selectedActionId) ? previous.selectedActionId : null,
      view: revisionChanged || recheckRequired ? 'browse' : previous.view,
      delivery: revisionChanged || recheckRequired ? freezeDelivery(previous.delivery) : previous.delivery, handoff: previous.handoff};
    if (state.selectedActionId === null) state.view = 'browse';
  } else if (validRecovery(recovered, state)) {
    const revisionChanged = recovered.sourceRevision !== model.sourceRevision;
    const readOrder = Date.parse(model.source.observedAt) - Date.parse(recovered.lastReadAt);
    const stale = readOrder < 0 || revisionChanged && readOrder === 0 || recovered.retiredRevisions.includes(model.sourceRevision);
    const retired = revisionChanged ? retire(recovered.retiredRevisions, stale ? model.sourceRevision : recovered.sourceRevision) : recovered.retiredRevisions;
    state = {...state, selectedActionId: model.actions.some(action => action.id === recovered.selectedActionId) ? recovered.selectedActionId : null,
      delivery: freezeDelivery(recovered.delivery), handoff: recovered.handoff, lastReadAt: newest(model.source.observedAt, recovered.lastReadAt),
      retiredRevisions: retired || recovered.retiredRevisions,
      recheckRequired: stale || !retired || recovered.recheckRequired && readOrder <= 0,
      view: revisionChanged || stale || recovered.recheckRequired ? 'browse' : recovered.view};
    if (state.selectedActionId === null) state.view = 'browse';
    if (readOrder < 0) state.waitingFor = {...recovered, view: 'browse', delivery: state.delivery,
      retiredRevisions: state.retiredRevisions, recheckRequired: !retired || recovered.recheckRequired};
  }
  state.dataModel = makeDataModel(state.model, state.selectedActionId); return state;
}
export function selectAction(state, actionId) {
  if (state.recheckRequired) fail('RECHECK_REQUIRED');
  if ([...PENDING, 'unknown'].includes(state.delivery)) fail('DELIVERY_LOCKED');
  if (actionId === state.selectedActionId) return state;
  return {...state, selectedActionId: actionId, dataModel: makeDataModel(state.model, actionId), view: 'browse',
    delivery: state.delivery === 'accepted' ? 'accepted' : 'idle', handoff: state.delivery === 'accepted' ? state.handoff : null};
}
export function reviewAction(state) {
  if (!state.dataModel.selected || state.recheckRequired || PENDING.includes(state.delivery)) fail('REVIEW_UNAVAILABLE');
  return {...state, view: 'review'};
}
export function cancelReview(state) {
  if (LOCKED.includes(state.delivery) || state.recheckRequired) return state;
  return {...state, view: 'browse', selectedActionId: null, dataModel: makeDataModel(state.model, null),
    delivery: 'idle', handoff: null};
}

export function createHandoffController(bridge, {onState = () => {}} = {}) {
  let state = null, disposed = false, continuation = 0;
  const publish = next => {if (disposed) return state; state = next; const saved = bridge.saveWidgetState(widgetSnapshot(state)); onState(state, saved); return state;};
  const interrupt = () => {
    if (disposed || !state) return;
    continuation++;
    return publish(blocked(state));
  };
  // Source freshness and prior delivery are independent barriers, even
  // when host recovery arrives during the context acknowledgement.
  const recover = stored => {
    if (disposed || !state || !validRecovery(stored, state)) return;
    const current = widgetSnapshot(state);
    if (current.sourceRevision === stored.sourceRevision && current.contextBinding !== stored.contextBinding) return;
    let next = lateSourceBarrier(state, current, stored);
    const echo = PENDING.includes(state.delivery) && PENDING.includes(stored.delivery) &&
      (state.delivery === 'sending' || stored.delivery === 'context_pending') && same(stored.handoff, state.handoff);
    if (!echo && LOCKED.includes(stored.delivery) && !['accepted', 'unknown'].includes(state.delivery)) {
      const delivery = freezeDelivery(stored.delivery), handoff = stored.handoff;
      next = {...next, delivery, handoff};
      if (next.waitingFor) next.waitingFor = {...next.waitingFor, delivery, handoff};
    }
    if (next === state || same(widgetSnapshot(next), current)) return;
    // A history or clock merge alone must not orphan the pending ACK or send.
    // A source barrier freezes pending delivery. A prior receipt replaces it.
    if (next.recheckRequired || next.delivery !== state.delivery || next.handoff !== state.handoff) continuation++;
    return publish(next);
  };
  const confirm = async () => {
    if (disposed || !state || state.view !== 'review' || !state.dataModel.selected) return {status: 'not_ready'};
    if (state.recheckRequired) return {status: 'recheck_required'};
    if (LOCKED.includes(state.delivery)) return {status: state.delivery};
    if (!bridge.canSendUserMessage()) {publish({...state, delivery: 'unsupported'}); return {status: 'unsupported'};}
    const handoff = selectionSnapshot(state), message = handoffSelectionMessage(state.model, handoff), token = ++continuation;
    publish({...state, handoff, delivery: 'context_pending'});
    if (disposed || token !== continuation) return {status: 'unknown'};
    let acknowledged = false;
    try {acknowledged = await bridge.updateModelContext({taskId: handoff.taskId, sourceRevision: handoff.sourceRevision,
      selectedActionId: handoff.actionId, confirmedSelection: handoff});} catch {acknowledged = false;}
    if (disposed || token !== continuation) return {status: 'unknown'};
    if (!acknowledged) {publish({...state, delivery: 'rejected'}); return {status: 'rejected'};}
    publish({...state, delivery: 'sending'});
    if (disposed || token !== continuation) return {status: 'unknown'};
    let outcome; try {outcome = await bridge.sendUserMessage(message);} catch {outcome = {status: 'unknown'};}
    const status = ['accepted', 'rejected', 'unsupported', 'unknown'].includes(outcome?.status) ? outcome.status : 'unknown';
    if (disposed || token !== continuation) return {status: 'unknown'};
    publish({...state, delivery: status}); return {status};
  };
  const accept = result => {
    try {
      const next = ingestResult(state, result, bridge.getRecoveredSelection());
      if (state && (next.model.sourceRevision !== state.model.sourceRevision || next.recheckRequired && !state.recheckRequired ||
        PENDING.includes(state.delivery) && next.delivery === 'unknown')) continuation++;
      return publish(next);
    } catch (error) {
      // A new error or invalid payload cannot leave an older confirmation live.
      interrupt();
      throw error;
    }
  };
  return {getState: () => state, accept, interrupt, recover,
    choose: id => publish(selectAction(state, id)), review: () => publish(reviewAction(state)),
    back: () => PENDING.includes(state.delivery) ? state : publish({...state, view: 'browse'}),
    cancel: () => publish(cancelReview(state)), confirm, dispose: () => {disposed = true; continuation++;}};
}

function element(doc, tag, content, className) {
  const node = doc.createElement(tag); if (content !== undefined) node.textContent = content;
  if (className) node.className = className; return node;
}
function time(value) {
  if (value === null) return '원자료에 시각 없음';
  const parts = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'}).formatToParts(new Date(value));
  const get = type => parts.find(part => part.type === type).value;
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')} (한국 시각)`;
}
const exactAmount = value => typeof value === 'string' && /^[0-9,]+(?:\.[0-9]+)?(?:원(?: \(KRW\))?|엔|점|매| USD| EUR| GBP)$/.test(value);
function definition(doc, list, label, value) {
  list.append(element(doc, 'dt', label), element(doc, 'dd', value, exactAmount(value) ? 'jh-exact-value' : undefined));
}
function fields(doc, values) {
  const list = element(doc, 'dl', undefined, 'jh-field-list');
  for (const field of values) definition(doc, list, field.label, field.value === null ? '미확인' : field.value);
  return list;
}
const displayedZero = new Set(['0', '0원', '0엔', '0점', '0매', '0.00 USD', '0.00 EUR', '0.00 GBP']);
/** Select supplied display fields only. Never parse money, combine balances or infer a new state. */
export function recordPreview(record) {
  const selected = [], add = label => {const field = record.fields.find(item => item.label === label); if (field) selected.push({...field});};
  if (/^refund-\d+$/.test(record.id)) {
    add('남은 환급');
    if (record.state === 'completed_record') add('순반영 기록');
    for (const label of ['처리 대기', '가환급', '재청구·환급 취소', '진행 중인 이의제기', '예정액 초과']) {
      const field = record.fields.find(item => item.label === label);
      if (field && !displayedZero.has(field.value)) selected.push({...field});
    }
  } else if (record.id === 'report-omitted') {
    add('표에 미표시'); add('전체 항목');
  } else if (record.id === 'report-summary') {
    for (const label of ['현재 접수별 검토 묶음', '자료 제출 차례인 질문', '본인 해결 확인 필요 질문', '원보고서상 정산 종결']) add(label);
  } else add('원 기록 총액');
  return {label: record.label, status: record.statusLabel, fields: selected};
}
const recheckText = '전달을 멈췄습니다. 최신 원자료를 다시 확인한 뒤 이어가 주세요.';
const sentCurrent = state => state.delivery === 'accepted' && same(state.handoff, selectionSnapshot(state));
function deliveryText(state, status = state.delivery) {
  if (status === 'accepted' && !sentCurrent(state)) {
    const prior = state.handoff?.sourceRevision === state.model.sourceRevision &&
      state.model.actions.find(action => action.id === state.handoff.actionId);
    const receipt = prior ? '대화에 전달한 항목은 ‘' + prior.label + '’입니다.' : '이전 원자료의 선택을 대화에 전달했습니다.';
    return receipt + ' 현재 선택은 보내지 않았습니다.';
  }
  return ({idle: '', context_pending: '선택 내용을 대화에 연결하고 있습니다.', sending: '대화에 전달하고 있습니다.',
  accepted: '이 업무의 선택을 대화에 전달했습니다. 실제 승인·실행 결과는 원 기록에서 확인합니다.',
  rejected: '선택 내용을 대화에 전달하지 못했습니다. 원자료를 확인한 뒤 다시 눌러 주세요.',
  unsupported: '이 화면에서는 대화로 보낼 수 없습니다. 아래 문구나 선택 번호로 이어가 주세요.',
  unknown: '앞선 대화 전달 여부가 미확인입니다. 대화에서 결과를 먼저 확인해 주세요. 이 화면은 다시 보내지 않습니다.'}[status]);
}

export function mountHandoffApp(win, doc, root) {
  let disposed = false, noDataTimer = null, updateBindings = null, renderedSurfaceId = null, controller;
  const content = element(doc, 'div', undefined, 'jh-handoff-content'), live = element(doc, 'p', '', 'jh-live'), recovery = element(doc, 'p', '', 'jh-caption');
  live.setAttribute('role', 'status'); live.setAttribute('aria-live', 'polite');
  const attach = () => {if (!root.contains(content)) root.replaceChildren(content, live, recovery);};
  const focus = selector => content.querySelector(selector)?.focus();
  const renderSources = (sources, target, domain) => {
    if (domain === 'pickle') target.dataset.picker = 'pickle';
    else delete target.dataset.picker;
    target.className = 'jh-handoff-sources'; const list = element(doc, 'ul');
    for (const source of sources) {
      const row = element(doc, 'li'), href = safeSourceHref(source.ref);
      if (href) {
        const link = element(doc, 'a', source.label); link.href = href; link.target = '_blank'; link.rel = 'noopener noreferrer';
        link.addEventListener('click', event => {event.preventDefault(); void (domain === 'pickle' ? bridge.openSourceFrom(link, href) : bridge.openSource(href)).then(opened => {
          if (!opened && !disposed) live.textContent = `출처를 열지 못했습니다. 링크 주소를 복사해 확인해 주세요. ${href}`;
        });}); row.append(link);
      } else row.textContent = source.label;
      list.append(row);
    }
    target.replaceChildren(element(doc, 'h2', '원본과 근거'), list);
  };
  const choose = id => {
    const focused = doc.activeElement?.dataset?.actionId;
    try {controller.choose(id); if (focused) [...content.querySelectorAll('button[data-action-id]')]
      .find(button => button.dataset.actionId === focused)?.focus({preventScroll: true});}
    catch {live.textContent = '원자료와 앞선 전달 상태를 확인할 때까지 현재 선택을 유지합니다.';}
  };
  // An Enter repeat after opening review must not activate the send button.
  const review = () => {try {controller.review(); focus('.jh-review-title');} catch {live.textContent = '먼저 원자료와 선택을 확인해 주세요.';}};
  const backToChoice = () => {controller.back(); focus('[data-action="review"]');};
  const cancel = () => {
    const id = controller.getState().selectedActionId;
    controller.cancel();
    if (controller.getState().selectedActionId === null) {
      [...content.querySelectorAll('button[data-action-id]')].find(button => button.dataset.actionId === id)?.focus();
      live.textContent = '선택을 취소했습니다. 대화에 전달하지 않았습니다.';
    }
  };
  const renderSnapshot = (state, target) => {
    const source = state.model.source, dates = element(doc, 'dl'), notes = element(doc, 'ul', undefined, 'jh-safety-notes');
    target.className = 'jh-handoff-snapshot'; target.dataset.kind = source.kind;
    definition(doc, dates, '원자료 기록 시각', time(source.recordedAt)); definition(doc, dates, '자료 조회 시각', time(source.observedAt));
    if (state.model.safety.requiresResultInspection) notes.append(element(doc, 'li', '같은 업무의 원 결과를 먼저 확인합니다.'));
    if (state.model.safety.requiresNewReview) notes.append(element(doc, 'li', '현재 원 기록의 조건을 검토해 주세요.'));
    if (state.model.safety.userControlsRequired) notes.append(element(doc, 'li', state.model.domain === 'station'
      ? '인증·승인은 원 서비스 화면에서 직접 확인해 주세요.' : '제출·발송은 기존 담당 절차에서 확인해 주세요.'));
    notes.append(element(doc, 'li', '현재 외부 결과는 이 화면에서 재검증하지 않았습니다.'));
    const basis = element(doc, 'details', undefined, 'jh-source-details');
    const recorded = source.recordedAt === null ? '원 기록 시각 미확인' : time(source.recordedAt).slice(0, 16) + ' 한국 시각';
    basis.append(element(doc, 'summary', '자료 기준 · ' + recorded), element(doc, 'p', source.label),
      element(doc, 'p', source.freshnessLabel, 'jh-caption'), dates, notes);
    const freshness = source.kind === 'supplied_report'
      ? '제공된 원보고서 기준 · 외부 최신 상태 미확인' : 'Station 원 기록 기준 · 외부 최신 상태 미확인';
    target.replaceChildren(element(doc, 'h2', state.model.subject.label), element(doc, 'p', freshness, 'jh-caption'), basis);
  };
  const renderRecords = (state, target) => {
    target.className = 'jh-handoff-records'; const table = element(doc, 'table', undefined, 'jh-record-summary');
    const head = element(doc, 'thead'), body = element(doc, 'tbody'), header = element(doc, 'tr');
    table.append(element(doc, 'caption', '원자료의 상태 요약'));
    for (const label of ['항목', '결과']) {const cell = element(doc, 'th', label); cell.scope = 'col'; header.append(cell);}
    head.append(header);
    const records = state.model.records, report = records.find(record => record.id === 'report-summary');
    const refundRows = state.model.domain === 'pickle' && state.model.subject.kind === 'refund'
      ? records.filter(record => /^refund-\d+$/.test(record.id)) : [];
    const summarized = records.filter(record => record.id !== 'report-original' &&
      (!refundRows.length || record.id !== 'report-summary'));
    for (const record of summarized) {
      const preview = recordPreview(record), row = element(doc, 'tr'), label = element(doc, 'th', preview.label), result = element(doc, 'td');
      row.dataset.recordId = record.id; row.dataset.state = record.state; label.scope = 'row';
      row.dataset.stack = String(preview.fields.some(field => exactAmount(field.value) && field.value.length > 18));
      result.append(element(doc, 'p', preview.status, 'jh-record-state'));
      const values = element(doc, 'div', undefined, 'jh-record-preview');
      for (const field of preview.fields) {
        const value = field.value === null ? '미확인' : field.value, line = element(doc, 'p', undefined, 'jh-summary-field');
        line.append(element(doc, 'span', field.label + ' '), element(doc, 'strong', value, exactAmount(value) ? 'jh-exact-value' : undefined));
        values.append(line);
      }
      result.append(values); row.append(label, result); body.append(row);
    }
    table.append(head, body); target.replaceChildren();
    if (refundRows.length && report) {
      const summary = element(doc, 'p', report.detail, 'jh-report-summary');
      const settlement = report.fields.find(field => field.label === '원보고서상 정산 종결');
      if (settlement) summary.append(element(doc, 'span', ' · ' + settlement.label + ': ' +
        (settlement.value === null ? '미확인' : settlement.value), 'jh-caption'));
      target.append(summary);
      if (report.state !== 'info') target.append(element(doc, 'p', report.statusLabel, 'jh-report-status'));
    }
    target.append(table);
    const next = report?.fields.find(field => field.label === '다음 확인 · 원보고서');
    if (next?.value !== null && next?.value !== undefined) {
      const notice = element(doc, 'p', undefined, 'jh-next-check');
      notice.append(element(doc, 'strong', '다음 확인 · '), doc.createTextNode(next.value)); target.append(notice);
    }
    const originals = element(doc, 'details', undefined, 'jh-all-record-details');
    originals.append(element(doc, 'summary', '원문·세부 금액·시각 보기'));
    for (const record of records) {
      const detail = element(doc, 'details', undefined, 'jh-record-details'), dates = element(doc, 'dl', undefined, 'jh-record-times');
      detail.dataset.recordId = record.id; detail.dataset.state = record.state;
      definition(doc, dates, '원 기록', time(record.recordedAt)); definition(doc, dates, '조회', time(record.checkedAt));
      detail.append(element(doc, 'summary', record.label), element(doc, 'p', record.statusLabel, 'jh-record-state'),
        element(doc, 'div', record.detail, 'jh-record-text'), fields(doc, record.fields), dates);
      originals.append(detail);
    }
    target.append(originals);
    if (!records.length) target.append(element(doc, 'p', '현재 자료에 표시할 원 기록이 없습니다.'));
  };
  const renderActions = (state, target) => {
    target.className = 'jh-handoff-table'; target.hidden = state.view === 'review';
    const options = element(doc, 'div', undefined, 'jh-action-options');
    state.model.actions.forEach((action, index) => {
      const label = state.model.domain === 'pickle' && action.id === 'review-original' ? '원보고서 다시 검토' : action.label;
      const button = element(doc, 'button', `${index + 1}. ${label}`); button.type = 'button'; button.dataset.actionId = action.id;
      button.setAttribute('aria-label', action.label);
      button.setAttribute('aria-pressed', String(action.id === state.selectedActionId));
      button.disabled = state.recheckRequired || [...PENDING, 'unknown'].includes(state.delivery);
      button.addEventListener('click', () => choose(action.id)); options.append(button);
    });
    target.replaceChildren(element(doc, 'h2', '이어서 볼 업무'), options);
    if (!state.model.actions.length) target.append(element(doc, 'p', '현재 자료에서 제공된 후속 선택이 없습니다.'));
  };
  const renderDetail = (state, target) => {
    const action = state.dataModel.selected;
    target.className = 'jh-handoff-detail'; target.dataset.actionId = state.selectedActionId || ''; target.hidden = state.view === 'review' || !action;
    if (!action) {target.replaceChildren(); return;}
    const button = element(doc, 'button', '선택 내용 검토'); button.type = 'button'; button.dataset.action = 'review';
    button.addEventListener('click', review); button.disabled = state.recheckRequired || PENDING.includes(state.delivery);
    target.replaceChildren(element(doc, 'h2', action.label), element(doc, 'p', action.detail), fields(doc, action.fields), button);
    if (state.recheckRequired) target.append(element(doc, 'p', recheckText, 'jh-notice'));
    else if (state.delivery !== 'idle') target.append(element(doc, 'p', deliveryText(state), 'jh-notice'));
  };
  const renderReview = (state, target) => {
    target.className = 'jh-handoff-review'; target.hidden = state.view !== 'review'; target.dataset.actionId = state.selectedActionId || '';
    target.dataset.delivery = state.delivery; target.replaceChildren(); if (!state.dataModel.selected) return;
    const message = handoffSelectionMessage(state.model, selectionSnapshot(state)), actions = element(doc, 'div', undefined, 'jh-actions');
    const back = element(doc, 'button', '뒤로'), cancelButton = element(doc, 'button', '선택 취소'), confirm = element(doc, 'button', '이 업무로 이어가기');
    for (const button of [back, cancelButton, confirm]) button.type = 'button';
    back.dataset.action = 'back'; cancelButton.dataset.action = 'cancel'; confirm.dataset.action = 'confirm';
    back.addEventListener('click', backToChoice); cancelButton.addEventListener('click', cancel); confirm.addEventListener('click', () => {void controller.confirm();});
    back.disabled = PENDING.includes(state.delivery);
    cancelButton.disabled = state.recheckRequired || LOCKED.includes(state.delivery);
    confirm.disabled = state.recheckRequired || !bridge.canSendUserMessage() || LOCKED.includes(state.delivery);
    actions.append(back, cancelButton, confirm);
    const heading = sentCurrent(state) ? '대화로 보낸 내용' :
      ['accepted', 'unknown'].includes(state.delivery) ? '현재 선택 내용' : '대화로 보낼 내용';
    const title = element(doc, 'h2', heading, 'jh-review-title');
    title.tabIndex = -1;
    const details = element(doc, 'details', undefined, 'jh-review-details');
    details.append(element(doc, 'summary', '선택 내용과 근거 보기'), element(doc, 'p', state.dataModel.selected.detail),
      fields(doc, state.dataModel.selected.fields));
    target.append(title, element(doc, 'p', message, 'jh-message-preview'));
    const status = state.delivery === 'idle' && !bridge.canSendUserMessage() ? 'unsupported' : state.delivery;
    if (state.recheckRequired) target.append(element(doc, 'p', recheckText, 'jh-notice'));
    else if (status !== 'idle') target.append(element(doc, 'p', deliveryText(state, status), 'jh-notice jh-delivery-status'));
    target.append(actions, details);
  };
  const fallback = (state, reason) => {
    updateBindings = null; content.replaceChildren();
    if (!state) {content.append(element(doc, 'p', reason || '업무 자료를 받지 못했습니다. 대화의 원자료에서 이어가 주세요.', 'jh-fallback')); return;}
    const prose = handoffText(state.model, state.selectedActionId, {includeSources: false});
    const snapshot = element(doc, 'section'), records = element(doc, 'section'), actions = element(doc, 'section'),
      detail = element(doc, 'section'), reviewPanel = element(doc, 'section'), sources = element(doc, 'section');
    content.append(element(doc, 'p', [reason, prose].filter(Boolean).join('\n'), 'jh-fallback'), snapshot, records, actions, detail, reviewPanel, sources);
    renderSnapshot(state, snapshot); renderRecords(state, records); renderActions(state, actions);
    renderDetail(state, detail); renderReview(state, reviewPanel); renderSources(state.dataModel.sources, sources, state.model.domain);
  };
  const draw = state => {
    renderedSurfaceId = state.surface?.surfaceId || null;
    if (!state.surface) {fallback(state, '화면 구성에 문제가 있어 같은 업무의 문자 화면으로 이어갑니다.'); return;}
    const map = new Map(state.surface.components.map(component => [component.id, component])), updates = [];
    const drawNode = id => {
      const component = map.get(id); let node;
      if (component.component === 'Column') {node = element(doc, 'div', undefined, 'jh-column'); for (const child of component.children) node.append(drawNode(child));}
      else if (component.component === 'Text') {
        node = element(doc, component.variant === 'heading' ? 'h1' : component.variant === 'subheading' ? 'h2' : 'p');
        updates.push(current => {node.textContent = resolveBinding(component.text, current.dataModel);});
      } else {
        node = element(doc, 'section'); updates.push(current => {
          if (component.component === 'HandoffSnapshot') renderSnapshot(current, node);
          else if (component.component === 'HandoffRecords') renderRecords(current, node);
          else if (component.component === 'HandoffActions') renderActions(current, node);
          else if (component.component === 'HandoffDetail') renderDetail(current, node);
          else if (component.component === 'HandoffReview') renderReview(current, node);
          else renderSources(resolveBinding(component.links, current.dataModel), node, current.model.domain);
        });
      }
      node.dataset.componentId = id; return node;
    };
    content.replaceChildren(drawNode('root')); updateBindings = current => updates.forEach(update => update(current)); updateBindings(state);
  };
  const onState = (state, saved) => {
    attach(); if (updateBindings && state.surface && renderedSurfaceId === state.surface.surfaceId) updateBindings(state); else draw(state);
    recovery.textContent = saved ? '' : '이 화면을 다시 열면 선택과 앞선 대화 전달 여부를 확인해 주세요.';
    live.textContent = state.recheckRequired ? recheckText : state.delivery !== 'idle' ? deliveryText(state) :
      state.dataModel.selected ? `${state.dataModel.selected.label} 선택됨.` : '';
    root.dataset.view = state.view; root.dataset.delivery = state.delivery; root.dataset.recheckRequired = String(state.recheckRequired);
    root.dataset.sourceRevision = state.model.sourceRevision; bridge.notifySize(root.scrollHeight);
  };
  const bridge = createHostBridge(win, {
    onResult: result => {
      if (disposed) return; win.clearTimeout(noDataTimer); noDataTimer = null;
      try {controller.accept(result);} catch {attach(); if (!controller.getState()) fallback(null, '');
        live.textContent = '새 자료와 현재 업무의 연결을 확인하지 못했습니다. 대화에서 원자료를 확인해 주세요.';}
    },
    onWidgetState: stored => controller.recover(stored),
    onError: message => {
      if (disposed) return;
      win.clearTimeout(noDataTimer); noDataTimer = null; attach();
      if (controller.getState()) controller.interrupt(); else fallback(null, message);
      live.textContent = message;
    },
    onReady: mode => {if (controller.getState()) draw(controller.getState()); else if (mode !== 'mcp') {
      win.clearTimeout(noDataTimer); noDataTimer = null; attach(); fallback(null, '업무 화면을 연결하지 못했습니다. 대화의 원자료에서 이어가 주세요.');}},
    onContext: context => {if (['light', 'dark'].includes(context.theme)) doc.documentElement.style.colorScheme = context.theme;},
  }, {appInfo: {name: 'jh-a2ui-handoff', version: RENDERER_VERSION}, contextKey: 'jhHandoffSelection',
    selectionProject: value => value, allowUserMessages: true, conservativeMessageErrors: true,
    cancelledMessage: '업무 자료 조회가 취소되었습니다. 대화에서 원자료를 확인해 주세요.'});
  controller = createHandoffController(bridge, {onState});
  noDataTimer = win.setTimeout(() => {noDataTimer = null; if (!disposed && !controller.getState()) {
    attach(); fallback(null, '아직 원 업무 자료가 도착하지 않았습니다. 도착하면 자동으로 표시됩니다.'); bridge.notifySize(root.scrollHeight);}}, 5000);
  void bridge.connect();
  const resize = typeof win.ResizeObserver === 'function' ? new win.ResizeObserver(() => bridge.notifySize(root.scrollHeight)) : null; resize?.observe(root);
  return {...controller, dispose: () => {disposed = true; controller.dispose(); win.clearTimeout(noDataTimer); resize?.disconnect(); bridge.dispose();}};
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const root = document.getElementById('jh-a2ui-handoff-root'); if (root) mountHandoffApp(window, document, root);
}
