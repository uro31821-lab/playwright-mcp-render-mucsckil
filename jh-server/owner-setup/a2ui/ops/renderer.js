// Tables, observed counts and detail selection only. No workflow mutation.
import {createHostBridge, safeSourceHref} from '../renderer.js';
import {formatOpsTime, opsText} from './presentation.mjs';

export const A2UI_VERSION = '1.0';
export const RENDERER_VERSION = '0.1.0';
export const CATALOG_ID = 'urn:jh:a2ui:ops:0.1.0';
const MODEL_SCHEMA = 'jh.a2ui.ops.v1';
const TASK_LABELS = {active: '진행 준비', awaiting_user: '사용자 응답 대기', verifying: '검증 단계',
  paused: '중단', canceled: '취소', completed: '작업 기록상 완료'};
const EFFECT_LABELS = {pending: '외부 결과 대기', unknown: '외부 결과 미확인', success: '기록상 성공', failed: '해당 외부 효과 실패'};
const COMPONENTS = {Column: ['children'], Text: ['text', 'variant'], OpsSnapshot: ['snapshot'],
  OpsCounts: ['summary'], OpsTaskTable: ['tasks'], OpsTaskDetail: ['task'], SourceLinks: ['links']};
const BINDINGS = {OpsSnapshot: ['snapshot', '/snapshot'], OpsCounts: ['summary', '/summary'],
  OpsTaskTable: ['tasks', '/tasks'], OpsTaskDetail: ['task', '/selected'], SourceLinks: ['links', '/sources']};
const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const has = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const text = (value, max = 2000) => typeof value === 'string' && value.length > 0 && value.length <= max;
const nullable = (value, check) => value === null || check(value);
const bool = value => typeof value === 'boolean';
const integer = value => Number.isSafeInteger(value) && value >= 0;
const instant = value => text(value, 48) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
const recordedTime = value => instant(value) || text(value, 10) && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value));
const exact = (value, keys, optional = []) => object(value) && keys.every(key => has(value, key)) &&
  Object.keys(value).every(key => [...keys, ...optional].includes(key));
const references = value => Array.isArray(value) && value.length <= 32 && value.every(ref => text(ref, 500));
const fail = code => {throw new Error(code);};

/** Defend the display contract without recalculating workflow or verification. */
export function validateOpsModel(model) {
  if (!exact(model, ['schema', 'taskId', 'sourceRevision', 'selectedTaskId', 'observedAt', 'sourceUpdatedAt', 'source', 'tasks', 'summary',
    'capabilities', 'readOnly', 'authorizesExecution', 'dispatchesTools', 'changesPersistentState']) || model.schema !== MODEL_SCHEMA ||
    model.readOnly !== true || model.authorizesExecution !== false || model.dispatchesTools !== false || model.changesPersistentState !== false) fail('INVALID_OPS_MODEL');
  if (!text(model.taskId, 100) || !/^[a-f0-9]{64}$/.test(model.sourceRevision) || !nullable(model.selectedTaskId, value => text(value, 200)) ||
      !instant(model.observedAt) || !nullable(model.sourceUpdatedAt, recordedTime)) fail('INVALID_MODEL_SCOPE');
  const source = model.source;
  if (!exact(source, ['ref', 'label', 'ownerScope', 'threadId', 'storeRevision', 'recordedAt', 'observedAt', 'externalResultsCheckedAt',
    'latestStoreRevision', 'latestObservedAt', 'freshness', 'freshnessLabel']) || !text(source.ref, 2048) || !text(source.label, 500) ||
    source.ownerScope !== 'personal-jh' || !text(source.threadId, 200) || !integer(source.storeRevision) || !nullable(source.recordedAt, recordedTime) ||
    !instant(source.observedAt) || !nullable(source.externalResultsCheckedAt, instant) || !nullable(source.latestStoreRevision, integer) ||
    !nullable(source.latestObservedAt, instant) || !['snapshot_only', 'stale', 'revision_matched'].includes(source.freshness) || !text(source.freshnessLabel, 300) ||
    source.observedAt !== model.observedAt || source.recordedAt !== model.sourceUpdatedAt) fail('INVALID_SOURCE_SNAPSHOT');
  if (!Array.isArray(model.tasks) || model.tasks.length > 30) fail('INVALID_TASKS');
  const ids = new Set();
  for (const task of model.tasks) {
    if (!exact(task, ['id', 'status', 'lead', 'helpers', 'sameThread', 'activeHere', 'updatedAt', 'requiresReview', 'requiresResultInspection', 'receiptRecoveryOnly',
      'requiresUserRequest', 'nextAction', 'mayResume', 'card']) || !text(task.id, 200) || ids.has(task.id) || !has(TASK_LABELS, task.status) ||
      !['sameThread', 'activeHere', 'requiresReview', 'requiresResultInspection', 'receiptRecoveryOnly', 'requiresUserRequest'].every(key => bool(task[key])) ||
      !instant(task.updatedAt) || !['inspect_result', 'none', 'activate_selected_task', 'explicit_resume', 'check_lead_availability', 'host_review'].includes(task.nextAction) || task.mayResume !== false) fail('INVALID_TASK');
    const role = value => exact(value, ['id', 'label', 'availability']) && text(value.id, 200) && nullable(value.label, value => text(value, 300)) &&
      ['available', 'unavailable', 'unconfirmed'].includes(value.availability);
    if (!role(task.lead) || !Array.isArray(task.helpers) || task.helpers.length > 32 || task.helpers.some(helper => !role(helper))) fail('INVALID_TASK_ROLE');
    ids.add(task.id);
    const card = task.card;
    if (!exact(card, ['title', 'owner', 'statusLabel', 'resultNotice', 'reviewNotice', 'currentStep', 'nextStep', 'nextStepUsable', 'nextActionLabel',
      'binding', 'completedSteps', 'completionEvidenceRefs', 'effects', 'menuRef', 'userReports', 'verifiesSourceTruth', 'authorizesExecution', 'changesPersistentState'], ['assignmentReview']) ||
      !text(card.title, 200) || !text(card.owner, 300) || card.statusLabel !== TASK_LABELS[task.status] ||
      !['resultNotice', 'reviewNotice', 'currentStep', 'nextStep'].every(key => nullable(card[key], text)) || !bool(card.nextStepUsable) ||
      !text(card.nextActionLabel, 2000) || card.verifiesSourceTruth !== false || card.authorizesExecution !== false || card.changesPersistentState !== false ||
      has(card, 'assignmentReview') && !object(card.assignmentReview)) fail('INVALID_TASK_CARD');
    if (!exact(card.binding, ['taskId', 'threadId', 'conditionRevision', 'storeRevision']) || card.binding.taskId !== task.id ||
        !text(card.binding.threadId, 200) || !integer(card.binding.conditionRevision) || card.binding.storeRevision !== source.storeRevision) fail('INVALID_CARD_BINDING');
    if (!Array.isArray(card.completedSteps) || card.completedSteps.length > 256 || !references(card.completionEvidenceRefs)) fail('INVALID_COMPLETION_RECORDS');
    for (const step of card.completedSteps) {
      if (!exact(step, ['id', 'label', 'valid', 'completedAt', 'evidenceRefs']) || !text(step.id, 200) || !text(step.label, 500) || !bool(step.valid) ||
          !instant(step.completedAt) || !references(step.evidenceRefs) || !step.evidenceRefs.length) fail('INVALID_COMPLETION_RECORD');
    }
    if (!Array.isArray(card.effects) || card.effects.length > 256) fail('INVALID_EFFECTS');
    for (const effect of card.effects) {
      if (!exact(effect, ['id', 'description', 'status', 'evidenceRefs', 'sourceRef', 'conditionRevision', 'updatedAt', 'matchesCurrentConditions']) ||
          !text(effect.id, 200) || !text(effect.description, 1000) || !has(EFFECT_LABELS, effect.status) || !references(effect.evidenceRefs) ||
          !text(effect.sourceRef, 500) || !integer(effect.conditionRevision) || !instant(effect.updatedAt) || !bool(effect.matchesCurrentConditions)) fail('INVALID_EFFECT');
    }
    if (card.menuRef !== null && (!exact(card.menuRef, ['id', 'threadId', 'usableHere']) || !text(card.menuRef.id, 200) ||
      !text(card.menuRef.threadId, 200) || !bool(card.menuRef.usableHere))) fail('INVALID_MENU_REFERENCE');
    if (!Array.isArray(card.userReports) || card.userReports.length > 256 || card.userReports.some(report =>
      !exact(report, ['summary', 'at', 'sourceRef']) || !text(report.summary, 1000) || !instant(report.at) || !text(report.sourceRef, 500))) fail('INVALID_USER_REPORTS');
  }
  if (model.tasks.length ? !ids.has(model.selectedTaskId) : model.selectedTaskId !== null) fail('INVALID_SELECTED_TASK');
  const summary = model.summary;
  if (!exact(summary, ['totalTasks', 'shownTasks', 'omittedTasks', 'counts']) || !integer(summary.totalTasks) || summary.shownTasks !== model.tasks.length ||
      !integer(summary.omittedTasks) || summary.totalTasks !== summary.shownTasks + summary.omittedTasks || !Array.isArray(summary.counts) ||
      summary.counts.length !== Object.keys(TASK_LABELS).length) fail('INVALID_SUMMARY');
  const statuses = new Set();
  for (const count of summary.counts) {
    if (!exact(count, ['status', 'label', 'count']) || !has(TASK_LABELS, count.status) || statuses.has(count.status) || count.label !== TASK_LABELS[count.status] ||
        !integer(count.count) || count.count !== model.tasks.filter(task => task.status === count.status).length) fail('INVALID_STATUS_COUNT');
    statuses.add(count.status);
  }
  if (!model.tasks.length && summary.totalTasks !== 0) fail('INVALID_EMPTY_VIEW');
  // These are a separate assistant verification snapshot. This view neither
  // displays them as task statuses nor derives a workflow status from them.
  if (!Array.isArray(model.capabilities) || model.capabilities.length > 200 || model.capabilities.some(capability => !object(capability))) fail('INVALID_CAPABILITIES');
  return model;
}

function sourceLinks(task, source) {
  const links = new Map([[source.ref, {ref: source.ref, label: source.label}]]);
  const add = (ref, label) => {if (!links.has(ref)) links.set(ref, {ref, label: label.slice(0, 500)});};
  if (task) {
    for (const ref of task.card.completionEvidenceRefs) add(ref, '작업 기록상 완료 근거');
    for (const step of task.card.completedSteps) for (const ref of step.evidenceRefs) add(ref, `단계 근거 · ${step.label}`);
    for (const effect of task.card.effects) {
      add(effect.sourceRef, `외부 효과 원본 · ${effect.description}`);
      for (const ref of effect.evidenceRefs) add(ref, `외부 효과 근거 · ${effect.description}`);
    }
    for (const report of task.card.userReports) add(report.sourceRef, '사용자 보고 원본 · 실제 서비스 확인과 구분');
  }
  return [...links.values()];
}

export function makeDataModel(model, selectedTaskId) {
  const selected = selectedTaskId === null && !model.tasks.length ? null : model.tasks.find(task => task.id === selectedTaskId);
  if (selected === undefined) fail('UNKNOWN_TASK');
  return {taskId: model.taskId, sourceRevision: model.sourceRevision, selectedTaskId, snapshot: model.source,
    summary: model.summary, tasks: model.tasks, selected, sources: sourceLinks(selected, model.source)};
}

export function resolveBinding(value, dataModel) {
  if (!object(value)) return value;
  if (!exact(value, ['@path']) || typeof value['@path'] !== 'string' || !value['@path'].startsWith('/') || /~(?![01])/.test(value['@path'])) fail('UNSUPPORTED_BINDING');
  let current = dataModel;
  for (const token of value['@path'].slice(1).split('/')) {
    const key = token.replaceAll('~1', '/').replaceAll('~0', '~');
    if (BLOCKED_KEYS.has(key) || (!object(current) && !Array.isArray(current)) || !has(current, key)) fail('INVALID_BINDING_PATH');
    current = current[key];
  }
  return current;
}

export function validateSurface(envelope, model) {
  if (!exact(envelope, ['version', 'createSurface']) || envelope.version !== A2UI_VERSION) fail('UNSUPPORTED_A2UI_VERSION');
  const surface = envelope.createSurface;
  if (!exact(surface, ['surfaceId', 'catalogId', 'sendDataModel', 'components', 'dataModel']) || surface.catalogId !== CATALOG_ID ||
      !text(surface.surfaceId, 256) || surface.sendDataModel !== false) fail('UNSUPPORTED_CATALOG');
  if (!Array.isArray(surface.components) || !surface.components.length || surface.components.length > 32) fail('INVALID_COMPONENTS');
  if (JSON.stringify(surface.dataModel) !== JSON.stringify(makeDataModel(model, model.selectedTaskId))) fail('SURFACE_MODEL_MISMATCH');
  const map = new Map();
  for (const component of surface.components) {
    if (!object(component) || !/^[A-Za-z_][A-Za-z_0-9]*$/.test(component.id) || map.has(component.id) || !has(COMPONENTS, component.component)) fail('UNSUPPORTED_COMPONENT');
    if (Object.keys(component).some(key => !['id', 'component', ...COMPONENTS[component.component]].includes(key))) fail('UNSUPPORTED_COMPONENT_PROPERTY');
    if (component.component === 'Column' && (!Array.isArray(component.children) || component.children.length > 32 || component.children.some(child => typeof child !== 'string'))) fail('INVALID_CHILDREN');
    if (component.component === 'Text' && (typeof resolveBinding(component.text, surface.dataModel) !== 'string' ||
      resolveBinding(component.text, surface.dataModel).length > 4000 || !['heading', 'subheading', 'body', 'caption'].includes(component.variant || 'body'))) fail('INVALID_TEXT');
    const binding = BINDINGS[component.component];
    if (binding && JSON.stringify(component[binding[0]]) !== JSON.stringify({'@path': binding[1]})) fail('UNSUPPORTED_BINDING');
    map.set(component.id, component);
  }
  const visited = new Set();
  const visit = (id, stack = new Set()) => {
    if (!map.has(id) || visited.has(id) || stack.has(id) || stack.size > 10) fail('INVALID_COMPONENT_TREE');
    visited.add(id); const next = new Set(stack).add(id);
    for (const child of map.get(id).children || []) visit(child, next);
  };
  visit('root'); if (visited.size !== map.size) fail('UNREACHABLE_COMPONENT');
  return surface;
}

export function selectionSnapshot(state) {
  return {taskId: state.model.taskId, sourceRevision: state.model.sourceRevision, selectedTaskId: state.selectedTaskId};
}
export function ingestResult(previous, result, recoveredSelection = null) {
  if (!object(result) || result.isError) fail('TOOL_RESULT_ERROR');
  const payload = result.structuredContent || result, model = validateOpsModel(payload.model);
  if (previous && (previous.model.taskId !== model.taskId || previous.model.sourceRevision !== model.sourceRevision)) fail('MODEL_SCOPE_MISMATCH');
  const incomingId = payload.a2ui?.length === 1 ? payload.a2ui[0]?.createSurface?.surfaceId : null;
  const resultSurfaceId = text(incomingId, 256) ? incomingId : null;
  const explicitSelection = previous && resultSurfaceId && resultSurfaceId !== previous.resultSurfaceId;
  const stored = explicitSelection ? null : previous ? selectionSnapshot(previous) : recoveredSelection;
  const canRecover = object(stored) && stored.taskId === model.taskId && stored.sourceRevision === model.sourceRevision &&
    (model.tasks.length ? model.tasks.some(task => task.id === stored.selectedTaskId) : stored.selectedTaskId === null);
  const selectedTaskId = canRecover ? stored.selectedTaskId : model.selectedTaskId;
  const state = {model, selectedTaskId, dataModel: makeDataModel(model, selectedTaskId), surface: null, surfaceError: null, resultSurfaceId};
  try {
    if (!Array.isArray(payload.a2ui) || payload.a2ui.length !== 1) fail('INVALID_A2UI_ENVELOPE');
    state.surface = validateSurface(payload.a2ui[0], model);
  } catch (error) {state.surfaceError = error.message;}
  return state;
}
export function selectTask(state, taskId, scope = selectionSnapshot(state)) {
  if (scope.taskId !== state.model.taskId || scope.sourceRevision !== state.model.sourceRevision) fail('SELECTION_SCOPE_MISMATCH');
  return {...state, selectedTaskId: taskId, dataModel: makeDataModel(state.model, taskId)};
}
export function textFallback(state, reason = '', {includeSources = true} = {}) {
  return [reason, opsText({...state.model, selectedTaskId: state.selectedTaskId}, {includeSources})].filter(Boolean).join('\n');
}

function element(doc, tag, content, className) {
  const node = doc.createElement(tag); if (content !== undefined) node.textContent = content; if (className) node.className = className; return node;
}
function appendDefinition(doc, list, title, content) {
  list.append(element(doc, 'dt', title), element(doc, 'dd', content));
}
function renderSnapshot(doc, source, target) {
  target.className = 'jh-ops-snapshot'; target.dataset.freshness = source.freshness;
  const dates = element(doc, 'dl');
  appendDefinition(doc, dates, '원장 기록 시각', source.recordedAt === null ? '미확인' : formatOpsTime(source.recordedAt));
  appendDefinition(doc, dates, '자료 조회 시각', formatOpsTime(source.observedAt));
  appendDefinition(doc, dates, '외부 결과 확인 시각', source.externalResultsCheckedAt === null ? '미확인 · 자료 조회만으로 외부 결과를 확인하지 않습니다.' : formatOpsTime(source.externalResultsCheckedAt));
  target.replaceChildren(element(doc, 'p', source.freshnessLabel, 'jh-notice'), dates);
  if (source.latestObservedAt !== null) target.append(element(doc, 'p', `최신 원장 대조 시각 ${formatOpsTime(source.latestObservedAt)}`, 'jh-caption'));
}
function renderCounts(doc, summary, target) {
  target.className = 'jh-ops-counts';
  target.replaceChildren(element(doc, 'h2', '표시된 작업의 기록 상태별 건수'),
    element(doc, 'p', `전체 ${summary.totalTasks}건 중 ${summary.shownTasks}건 표시 · 생략 ${summary.omittedTasks}건`, 'jh-caption'));
  const max = Math.max(1, ...summary.counts.map(count => count.count)), ns = 'http://www.w3.org/2000/svg';
  for (const count of summary.counts) {
    const row = element(doc, 'div', undefined, 'jh-count-row'); row.dataset.status = count.status; row.dataset.count = String(count.count);
    const svg = doc.createElementNS(ns, 'svg'); svg.setAttribute('viewBox', '0 0 240 16'); svg.setAttribute('class', 'jh-count-plot'); svg.setAttribute('aria-hidden', 'true');
    const track = doc.createElementNS(ns, 'rect'), value = doc.createElementNS(ns, 'rect');
    for (const bar of [track, value]) {bar.setAttribute('x', '0'); bar.setAttribute('y', '0'); bar.setAttribute('height', '16');}
    track.setAttribute('width', '240'); track.setAttribute('class', 'jh-count-track');
    value.setAttribute('width', String(count.count / max * 240)); value.setAttribute('class', 'jh-count-value');
    svg.append(track, value); row.append(element(doc, 'span', count.label), svg, element(doc, 'strong', `${count.count}건`, 'jh-count-number')); target.append(row);
  }
}
function renderTaskTable(doc, tasks, selectedTaskId, target, choose, scope) {
  target.className = 'jh-table-wrap jh-ops-table';
  const table = element(doc, 'table'); table.append(element(doc, 'caption', '작업을 선택하면 상세 기록을 볼 수 있습니다.'));
  const head = element(doc, 'thead'), header = element(doc, 'tr'), body = element(doc, 'tbody');
  for (const title of ['작업·담당', '기록된 상태', '기록 시각']) {const th = element(doc, 'th', title); th.scope = 'col'; header.append(th);}
  head.append(header);
  for (const task of tasks) {
    const row = element(doc, 'tr'); row.dataset.taskId = task.id; row.dataset.status = task.status;
    const title = element(doc, 'th'), state = element(doc, 'td'), updated = element(doc, 'td', formatOpsTime(task.updatedAt)); title.scope = 'row';
    const button = element(doc, 'button', task.card.title); button.type = 'button'; button.dataset.taskId = task.id;
    button.setAttribute('aria-pressed', String(task.id === selectedTaskId)); button.addEventListener('click', () => choose(task.id, scope));
    title.append(button, element(doc, 'p', task.card.owner, 'jh-caption jh-owner'));
    state.append(element(doc, 'p', task.card.statusLabel));
    if (task.card.resultNotice) state.append(element(doc, 'p', task.card.resultNotice, 'jh-caption'));
    if (task.card.reviewNotice) state.append(element(doc, 'p', '재검토 필요', 'jh-caption'));
    row.append(title, state, updated); body.append(row);
  }
  table.append(head, body); target.replaceChildren(table);
  if (!tasks.length) target.append(element(doc, 'p', '이 원장에 기록된 작업이 없습니다.'));
}
function renderDetail(doc, task, target) {
  target.className = 'jh-ops-detail'; target.dataset.taskId = task?.id || ''; target.replaceChildren();
  if (!task) {target.append(element(doc, 'h2', '선택 상세'), element(doc, 'p', '표시할 작업 기록이 없습니다.')); return;}
  const card = task.card, fields = element(doc, 'dl');
  target.append(element(doc, 'h2', card.title), element(doc, 'p', `${card.owner} · ${card.statusLabel}`));
  for (const notice of [card.resultNotice, card.reviewNotice].filter(Boolean)) target.append(element(doc, 'p', notice, 'jh-notice'));
  appendDefinition(doc, fields, '현재 기록 단계', card.currentStep || '기록 없음');
  appendDefinition(doc, fields, '저장된 다음 단계', card.nextStep || '기록 없음');
  appendDefinition(doc, fields, '지금의 다음 확인', card.nextActionLabel);
  target.append(fields);
  if (card.nextStep && !card.nextStepUsable) target.append(element(doc, 'p', '저장된 다음 단계는 현재 실행할 지시로 사용할 수 없습니다.', 'jh-notice'));
  if (task.requiresUserRequest) target.append(element(doc, 'p', '별도 사용자 요청이 필요한 기록입니다. 이 상세 선택으로 재개하지 않습니다.', 'jh-caption'));
  const steps = element(doc, 'ul', undefined, 'jh-record-list');
  for (const step of card.completedSteps) {
    const row = element(doc, 'li'); row.dataset.valid = String(step.valid);
    row.append(element(doc, 'p', `${step.label} · ${step.valid ? '유효한 단계 기록' : '현재 조건에서 재검토 필요'}`),
      element(doc, 'p', `단계 기록 시각 ${formatOpsTime(step.completedAt)} · 근거 ${step.evidenceRefs.length}개`, 'jh-caption')); steps.append(row);
  }
  if (!card.completedSteps.length) steps.append(element(doc, 'li', '완료 단계 기록 없음'));
  target.append(element(doc, 'h3', '단계 기록과 재검토'), steps);
  const effects = element(doc, 'ul', undefined, 'jh-record-list');
  for (const effect of card.effects) {
    const row = element(doc, 'li'); row.dataset.effectId = effect.id; row.dataset.status = effect.status;
    row.dataset.matchesCurrentConditions = String(effect.matchesCurrentConditions);
    row.append(element(doc, 'p', `${effect.description} · ${EFFECT_LABELS[effect.status]}`),
      element(doc, 'p', `효과 기록 시각 ${formatOpsTime(effect.updatedAt)}`, 'jh-caption'));
    if (!effect.matchesCurrentConditions) row.append(element(doc, 'p', '이전 조건의 결과 · 현재 조건의 성공으로 재사용하지 않습니다.', 'jh-notice'));
    effects.append(row);
  }
  if (!card.effects.length) effects.append(element(doc, 'li', '외부 효과 기록 없음 · 현재 외부 상태 미확인'));
  target.append(element(doc, 'h3', '외부 결과 기록'), effects);
  if (card.userReports.length) {
    const reports = element(doc, 'ul', undefined, 'jh-record-list');
    for (const report of card.userReports) reports.append(element(doc, 'li', `${report.summary} · 보고 시각 ${formatOpsTime(report.at)}`));
    target.append(element(doc, 'h3', '사용자 보고 · 원 서비스 확인과 구분'), reports);
  }
  if (card.menuRef) target.append(element(doc, 'p', '원 작업의 선택 메뉴 참조가 있습니다. 이 진행판은 원 메뉴를 소비하지 않습니다.', 'jh-caption'));
  if (typeof card.assignmentReview?.label === 'string') target.append(element(doc, 'p', `담당 검토 · ${card.assignmentReview.label}`, 'jh-caption'));
  target.append(element(doc, 'p', '작업 기록의 표시입니다. 비서 전체의 검증 완료나 실행·승인 권한을 뜻하지 않습니다.', 'jh-caption'));
}
function renderSources(doc, sources, target, openSource) {
  target.className = 'jh-ops-sources'; target.replaceChildren(element(doc, 'h2', '원본과 근거'));
  const list = element(doc, 'ul');
  for (const source of sources) {
    const row = element(doc, 'li'), href = safeSourceHref(source.ref);
    if (href) {
      const link = element(doc, 'a', source.label); link.href = href; link.target = '_blank'; link.rel = 'noopener noreferrer';
      link.addEventListener('click', event => {event.preventDefault(); void openSource(href, link);}); row.append(link);
    } else row.textContent = `${source.label} · ${source.ref}`;
    list.append(row);
  }
  if (!sources.length) list.append(element(doc, 'li', '연결할 원본 근거 없음'));
  target.append(list);
}

export function mountOpsWidget(win, doc, root) {
  let state = null, disposed = false, updateBindings = null, sequence = 0, inFlight = false, lastAttempt = null, epoch = 0, noDataTimer = null;
  const content = element(doc, 'div'), live = element(doc, 'p', '', 'jh-live'), recovery = element(doc, 'p', '', 'jh-caption');
  live.setAttribute('role', 'status'); live.setAttribute('aria-live', 'polite');
  const attach = () => {if (!root.contains(content)) root.replaceChildren(content, live, recovery);};
  const openSource = async (href, link) => {if (!await bridge.openSourceFrom(link, href) && !disposed) live.textContent = `출처를 열지 못했습니다. 링크 주소를 복사해 확인해 주세요. ${href}`;};
  const persistLatest = async () => {
    if (disposed || !state) return;
    recovery.textContent = bridge.saveWidgetState(selectionSnapshot(state)) ? '' : '현재 화면의 상세 선택만 유지됩니다. 다시 열면 선택한 작업을 확인해 주세요.';
    if (inFlight) return; inFlight = true;
    try {
      while (!disposed && state && `${epoch}:${JSON.stringify(selectionSnapshot(state))}` !== lastAttempt) {
        const snapshot = selectionSnapshot(state), encoded = `${epoch}:${JSON.stringify(snapshot)}`;
        await bridge.updateModelContext(snapshot); lastAttempt = encoded;
      }
    } finally {inFlight = false;}
  };
  const fallback = reason => {
    updateBindings = null; content.replaceChildren();
    if (!state) {content.append(element(doc, 'p', reason || '진행판 자료를 받지 못했습니다. 대화의 작업 기록으로 이어가 주세요.', 'jh-fallback')); return;}
    const choices = element(doc, 'div', undefined, 'jh-choices'), sources = element(doc, 'section');
    state.model.tasks.forEach((task, index) => {
      const button = element(doc, 'button', `${index + 1}. ${task.card.title}`); button.type = 'button'; button.dataset.taskId = task.id;
      button.setAttribute('aria-pressed', String(task.id === state.selectedTaskId)); button.addEventListener('click', () => choose(task.id)); choices.append(button);
    });
    renderSources(doc, state.dataModel.sources, sources, openSource);
    content.append(element(doc, 'p', textFallback(state, reason, {includeSources: false}), 'jh-fallback'), choices, sources);
  };
  const drawSurface = () => {
    if (!state.surface) {fallback('화면 구성에 문제가 있어 같은 작업의 문자 화면으로 이어갑니다.'); return;}
    const map = new Map(state.surface.components.map(component => [component.id, component])), updates = [];
    const draw = id => {
      const component = map.get(id); let node;
      if (component.component === 'Column') {
        node = element(doc, 'div', undefined, 'jh-column'); for (const child of component.children) node.append(draw(child));
      } else if (component.component === 'Text') {
        node = element(doc, component.variant === 'heading' ? 'h1' : component.variant === 'subheading' ? 'h2' : 'p', undefined, component.variant === 'caption' ? 'jh-caption' : '');
        updates.push(selectionOnly => {if (selectionOnly) return; node.textContent = resolveBinding(component.text, state.dataModel);});
      } else {
        node = element(doc, 'section');
        updates.push(selectionOnly => {
          // Only the selected detail, links and pressed state depend on a click.
          // Retain the existing rows, keyboard focus and table scroll position.
          if (selectionOnly && component.component === 'OpsTaskTable') {
            for (const button of node.querySelectorAll('button[data-task-id]')) {
              const pressed = String(button.dataset.taskId === state.selectedTaskId);
              if (button.getAttribute('aria-pressed') !== pressed) button.setAttribute('aria-pressed', pressed);
            }
            return;
          }
          if (selectionOnly && ['OpsSnapshot', 'OpsCounts'].includes(component.component)) return;
          if (component.component === 'OpsSnapshot') renderSnapshot(doc, resolveBinding(component.snapshot, state.dataModel), node);
          else if (component.component === 'OpsCounts') renderCounts(doc, resolveBinding(component.summary, state.dataModel), node);
          else if (component.component === 'OpsTaskTable') renderTaskTable(doc, resolveBinding(component.tasks, state.dataModel), state.selectedTaskId, node, choose, selectionSnapshot(state));
          else if (component.component === 'OpsTaskDetail') renderDetail(doc, resolveBinding(component.task, state.dataModel), node);
          else renderSources(doc, resolveBinding(component.links, state.dataModel), node, openSource);
        });
      }
      node.dataset.componentId = id; return node;
    };
    content.replaceChildren(draw('root')); updateBindings = (selectionOnly = false) => updates.forEach(update => update(selectionOnly)); updateBindings();
  };
  const choose = (taskId, scope) => {
    if (disposed || !state || taskId === state.selectedTaskId) return;
    try {
      const focusedTaskId = doc.activeElement?.dataset?.taskId || null;
      state = selectTask(state, taskId, scope); sequence++;
      if (updateBindings) updateBindings(true); else fallback('같은 작업 기록의 문자 화면입니다.');
      if (focusedTaskId) [...content.querySelectorAll('button[data-task-id]')]
        .find(button => button.dataset.taskId === focusedTaskId)?.focus({preventScroll: true});
      live.textContent = `${state.dataModel.selected.card.title} 상세 선택됨.`;
      void persistLatest(); bridge.notifySize(root.scrollHeight);
    } catch {live.textContent = '이 선택을 현재 자료에 적용할 수 없습니다. 마지막 상세 선택을 유지합니다.';}
  };
  const accept = result => {
    if (disposed) return; win.clearTimeout(noDataTimer); noDataTimer = null;
    try {
      const next = ingestResult(state, result, bridge.getRecoveredSelection());
      // An identical host replay should not recreate focused controls.
      if (state?.surface && next.surface && state.selectedTaskId === next.selectedTaskId &&
          JSON.stringify(state.model) === JSON.stringify(next.model) &&
          JSON.stringify(state.surface) === JSON.stringify(next.surface)) {
        live.textContent = '현재 선택과 작업 기록을 유지했습니다.';
        bridge.notifySize(root.scrollHeight);
        return;
      }
      state = next; attach(); drawSurface();
      live.textContent = state.dataModel.selected ? `${state.dataModel.selected.card.title} · 기록된 상세` : '기록된 작업 없음';
      void persistLatest(); bridge.notifySize(root.scrollHeight);
    } catch {attach(); if (!state) fallback(''); live.textContent = '새 응답과 현재 원장 자료의 연결을 확인하지 못했습니다. 마지막 기록을 유지하며 대화에서 확인해 주세요.';}
  };
  const bridge = createHostBridge(win, {
    onResult: accept,
    onError: value => {win.clearTimeout(noDataTimer); noDataTimer = null; attach(); if (!state) fallback(value); live.textContent = value;},
    onReady: mode => {
      if (mode === 'mcp') {epoch++; if (state) {void persistLatest(); bridge.notifySize(root.scrollHeight);}}
      else if (!state) {win.clearTimeout(noDataTimer); noDataTimer = null; attach(); fallback('진행판 화면을 연결하지 못했습니다. 대화의 작업 기록으로 이어가 주세요.');}
    },
    onContext: context => {if (['light', 'dark'].includes(context.theme)) doc.documentElement.style.colorScheme = context.theme;},
  }, {
    appInfo: {name: 'jh-a2ui-ops', version: RENDERER_VERSION}, contextKey: 'jhOpsSelection',
    selectionProject: snapshot => ({taskId: snapshot.taskId, sourceRevision: snapshot.sourceRevision, selectedTaskId: snapshot.selectedTaskId}),
    cancelledMessage: '조회가 취소되었습니다. 대화의 원장 기록을 확인해 주세요.',
  });
  noDataTimer = win.setTimeout(() => {
    noDataTimer = null;
    if (!state && !disposed) {attach(); fallback('아직 진행판 원자료가 도착하지 않았습니다. 도착하면 자동으로 표시됩니다.'); bridge.notifySize(root.scrollHeight);}
  }, 5000);
  void bridge.connect();
  const resize = typeof win.ResizeObserver === 'function' ? new win.ResizeObserver(() => bridge.notifySize(root.scrollHeight)) : null; resize?.observe(root);
  return {getState: () => state, accept, choose, getSelectionSequence: () => sequence,
    dispose: () => {disposed = true; win.clearTimeout(noDataTimer); resize?.disconnect(); bridge.dispose();}};
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const root = document.getElementById('jh-a2ui-ops-root'); if (root) mountOpsWidget(window, document, root);
}
