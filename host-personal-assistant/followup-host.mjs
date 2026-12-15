/**
 * Existing-task MENU/SELECT adapter for a trusted personal-assistant question.
 * All snapshots, bindings, choices and clocks come from the authenticated host,
 * never the reply body. The original task API validates its own store/receipts.
 * This module performs no persistence, creates no task, and grants no execution.
 * Returned transitions are proposals even when a supplied snapshot has receipts.
 */
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {FOLLOWUP_SCHEMA, buildPersonalResponse, resolveFollowupChoice} from './response.mjs';
import {createPersonalAssistantHandler} from './host-adapter.mjs';

export const FOLLOWUP_HOST_SCHEMA = 'jh.personal-assistant.followup-host.v1';
const CHOICE_SCHEMA = 'jh.personal-assistant.followup-menu-choice.v1';
const READ_MODES = new Set(['today', 'week', 'month', 'revenue']);
const REVENUE_FIELDS = new Set(['cutoffDate', 'todayRevenue', 'closures', 'holidays']);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (value, key) => object(value) && Object.hasOwn(value, key);
const clone = value => structuredClone(value);
const fail = code => { throw Object.assign(new Error(code), {code}); };
const ref = (value, max = 500) => typeof value === 'string' && value.trim() === value &&
  value.length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value) && !FORBIDDEN_KEYS.has(value);

function canonical(value, ancestors = new Set(), depth = 0) {
  if (depth > 20) fail('PERSONAL_FOLLOWUP_DATA_INVALID');
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (!object(value) && !Array.isArray(value) || ancestors.has(value)) fail('PERSONAL_FOLLOWUP_DATA_INVALID');
  if (![Object.prototype, Array.prototype, null].includes(Object.getPrototypeOf(value))) fail('PERSONAL_FOLLOWUP_DATA_INVALID');
  const keys = Object.keys(value);
  if (keys.length > 5000 || Reflect.ownKeys(value).length !== keys.length + (Array.isArray(value) ? 1 : 0))
    fail('PERSONAL_FOLLOWUP_DATA_INVALID');
  if (Array.isArray(value) && keys.length !== value.length) fail('PERSONAL_FOLLOWUP_DATA_INVALID');
  ancestors.add(value);
  const entries = keys.sort().map(key => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (FORBIDDEN_KEYS.has(key) || !own(descriptor, 'value')) fail('PERSONAL_FOLLOWUP_DATA_INVALID');
    return [key, canonical(descriptor.value, ancestors, depth + 1)];
  });
  ancestors.delete(value);
  const copy = Object.fromEntries(entries);
  return Array.isArray(value) ? Array.from({length: value.length}, (_, i) => copy[i]) : copy;
}

// The existing tasks API hashes sorted JSON keys and excludes expectedRevision.
function stable(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
}
const hash = value => createHash('sha256').update(stable(value)).digest('hex');
function eventHash(event) { const {expectedRevision, ...identity} = event; return hash(identity); }

function instant(value) {
  const match = typeof value === 'string' && /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match || !Number.isFinite(Date.parse(value)) || Number(match[2]) > 23 || Number(match[3]) > 59 || Number(match[4]) > 59)
    fail('PERSONAL_FOLLOWUP_TIME_INVALID');
  if (new Date(`${match[1]}T00:00:00Z`).toISOString().slice(0, 10) !== match[1]) fail('PERSONAL_FOLLOWUP_TIME_INVALID');
  return Date.parse(value);
}

function checkedScope(scope) {
  if (!object(scope) || !ref(scope.ownerScope, 200) || !ref(scope.threadRef, 200) || !ref(scope.requestRef))
    fail('PERSONAL_FOLLOWUP_HOST_SCOPE_REQUIRED');
  instant(scope.now);
  return scope;
}

function safeSource(value) {
  if (!ref(value)) return false;
  if (!/^https?:/i.test(value)) return true;
  try {
    const url = new URL(value);
    const sensitive = /token|secret|password|passcode|credential|api.?key|service.?key|authorization|signature/i;
    return url.protocol === 'https:' && !url.username && !url.password &&
      ![...url.searchParams.keys()].some(key => sensitive.test(key)) && !sensitive.test(decodeURIComponent(url.hash));
  } catch { return false; }
}

function checkedQuestion(followup, scope, checkRequest = true) {
  const question = canonical(followup);
  if (!object(question) || question.schema !== FOLLOWUP_SCHEMA || question.status !== 'awaiting_answer')
    fail('PERSONAL_FOLLOWUP_NOT_CURRENT');
  if (question.ownerScope !== scope.ownerScope || question.threadRef !== scope.threadRef ||
      checkRequest && question.requestRef !== scope.requestRef) fail('PERSONAL_FOLLOWUP_SCOPE_MISMATCH');
  if (!ref(question.requestRef) || !ref(question.field, 200) ||
      question.targetRef !== null && !ref(question.targetRef) ||
      !Array.isArray(question.options) || question.options.length < 1 || question.options.length > 20)
    fail('PERSONAL_FOLLOWUP_DATA_INVALID');
  const ids = new Set();
  question.options.forEach((option, i) => {
    if (!object(option) || !ref(option.id, 512) || typeof option.label !== 'string' || !option.label.trim() ||
        option.label.length > 300 || option.number !== i + 1 || ids.has(option.id) ||
        !['value', 'action'].includes(option.kind) || own(option, 'value') === own(option, 'action') ||
        option.kind === 'value' && (!own(option, 'value') || !safeSource(option.sourceRef)) ||
        option.kind === 'action' && (!ref(option.action, 200) || option.sourceRef !== null && !safeSource(option.sourceRef)))
      fail('PERSONAL_FOLLOWUP_CHOICE_INVALID');
    ids.add(option.id);
  });
  const manifest = Object.fromEntries(['schema', 'ownerScope', 'threadRef', 'requestRef', 'field', 'targetRef',
    'title', 'question', 'options', 'createdAt', 'expiresAt'].map(key => [key, question[key]]));
  const id = `pa_question_${createHash('sha256').update(JSON.stringify(canonical(manifest))).digest('hex').slice(0, 32)}`;
  if (id !== question.questionId) fail('PERSONAL_FOLLOWUP_CHANGED');
  if (instant(question.expiresAt) <= instant(question.createdAt)) fail('PERSONAL_FOLLOWUP_TIME_INVALID');
  return question;
}

function checkedRequest(value, scope) {
  const request = canonical(value);
  if (!object(request) || !READ_MODES.has(request.mode) ||
      Object.keys(request).some(key => !['ownerScope', 'threadRef', 'mode', 'date', 'input', 'sourceScope', 'sourceLinks', 'visual'].includes(key)))
    fail('PERSONAL_FOLLOWUP_REQUEST_INVALID');
  if (request.ownerScope != null && request.ownerScope !== scope.ownerScope ||
      request.threadRef != null && request.threadRef !== scope.threadRef) fail('PERSONAL_FOLLOWUP_SCOPE_MISMATCH');
  if (request.input !== undefined && !object(request.input)) fail('PERSONAL_FOLLOWUP_REQUEST_INVALID');
  if (own(request.input, 'state') || own(request.input, 'managementState') ||
      request.mode !== 'revenue' && own(request.input, 'tasks') && request.sourceScope?.mode !== 'current_only')
    fail('PERSONAL_TASK_OVERRIDE_FORBIDDEN');
  if (request.sourceScope != null && (!object(request.sourceScope) || request.sourceScope.mode !== 'current_only' ||
      !Array.isArray(request.sourceScope.sourceRefs) || !request.sourceScope.sourceRefs.every(safeSource)))
    fail('PERSONAL_SOURCE_SCOPE_INVALID');
  return request;
}

function sourceRefs(value, refs = new Set()) {
  if (Array.isArray(value)) value.forEach(item => sourceRefs(item, refs));
  else if (object(value)) for (const [key, item] of Object.entries(value)) {
    if (['sourceRef', 'sourceUrl', 'rulesSourceRef'].includes(key) && typeof item === 'string') refs.add(item);
    else if (key === 'sourceRefs' && Array.isArray(item)) item.forEach(ref => refs.add(ref));
    else sourceRefs(item, refs);
  }
  return refs;
}

/** Only the original calculation's effective mode input and evidence are bound.
 * A MENU/SELECT change to an unrelated task-store revision is not source drift. */
function contextFingerprint(request, context, scope) {
  if (!object(context) || context.ownerScope !== scope.ownerScope || context.threadRef !== scope.threadRef)
    fail('PERSONAL_FOLLOWUP_CONTEXT_SCOPE_MISMATCH');
  const checked = canonical(context);
  const profile = request.sourceScope ? {} : checked.inputs?.[request.mode] ?? {};
  if (!object(profile)) fail('PERSONAL_FOLLOWUP_CONTEXT_INVALID');
  const input = {...profile, ...request.input};
  const refs = sourceRefs(input);
  const links = request.sourceLinks ?? checked.sourceLinks ?? [];
  if (!Array.isArray(links)) fail('PERSONAL_FOLLOWUP_CONTEXT_INVALID');
  const sourceLinks = links.filter(link => object(link) && refs.has(link.id) &&
    (!request.sourceScope || request.sourceScope.sourceRefs.includes(link.id)));
  const statusKeys = ['context', request.mode, ...(['today', 'week', 'month'].includes(request.mode) ? ['tasks'] : [])];
  const sourceStatus = Object.fromEntries(statusKeys.filter(key => own(checked.sourceStatus, key))
    .map(key => [key, checked.sourceStatus[key]]));
  return hash({input, sourceLinks, sourceStatus});
}

function apiFor(taskApi) {
  if (!['validateTaskStore', 'applyTaskEvent', 'resolveMenuSelection'].every(key => typeof taskApi?.[key] === 'function'))
    fail('PERSONAL_TASK_API_REQUIRED');
  return taskApi;
}

function currentTask(state, taskId, scope, taskApi) {
  if (state == null) return {state: null, task: null};
  const checked = taskApi.validateTaskStore(state, {ownerScope: scope.ownerScope});
  if (checked.ownerScope !== scope.ownerScope) fail('PERSONAL_FOLLOWUP_SCOPE_MISMATCH');
  const activeId = checked.activeByThread?.[scope.threadRef];
  if (!activeId) return {state: checked, task: null};
  if (taskId != null && activeId !== taskId) fail('PERSONAL_FOLLOWUP_TASK_NOT_CURRENT');
  const task = checked.tasks?.[activeId];
  if (!task || task.ownerScope !== scope.ownerScope || task.threadId !== scope.threadRef ||
      ['paused', 'canceled', 'completed'].includes(task.status)) fail('PERSONAL_FOLLOWUP_TASK_NOT_CURRENT');
  return {state: checked, task};
}

function result(status, rest = {}) {
  return {schema: FOLLOWUP_HOST_SCHEMA, status, binding: null, event: null, transition: null, nextAction: null,
    ...rest, persisted: false, consumedPersisted: false, authorizesExecution: false};
}
function missingBinding(message = '현재 대화의 기존 질문 연결을 확인해야 합니다.') {
  return result('needs_existing_question_binding', {nextAction: {type: 'use_current_host_question', message}});
}
function pendingResult(task) {
  const pendingEffectIds = Object.entries(task.effects ?? {}).filter(([, effect]) =>
    ['pending', 'unknown'].includes(effect.status)).map(([id]) => id);
  return pendingEffectIds.length ? result('inspect_existing_result', {nextAction: {type: 'inspect_result',
    taskId: task.id, pendingEffectIds, message: '기존 작업의 처리 결과부터 확인해야 합니다.'}}) : null;
}

function menuChoices(binding) {
  return binding.followup.options.map(option => ({
    id: `pa_choice_${hash([binding.menuId, option.id]).slice(0, 32)}`, label: option.label,
    value: {schema: CHOICE_SCHEMA, questionId: binding.menuId, originalRequestRef: binding.followup.requestRef,
      requestFingerprint: binding.requestFingerprint, contextFingerprint: binding.contextFingerprint, field: binding.followup.field,
      targetRef: binding.followup.targetRef, optionId: option.id, optionNumber: option.number,
      optionFingerprint: hash(option)},
  }));
}
const menuEventId = binding => `pa_menu_${hash([binding.taskId, binding.followup.ownerScope,
  binding.followup.threadRef, binding.followup.requestRef, binding.menuId,
  binding.requestFingerprint, binding.contextFingerprint]).slice(0, 32)}`;
function menuEvent(binding, revision) {
  return {eventId: binding.menuEventId, expectedRevision: revision, ownerScope: binding.followup.ownerScope,
    threadId: binding.followup.threadRef, taskId: binding.taskId, at: binding.menuEventAt,
    sourceRef: binding.followup.requestRef, type: 'MENU', payload: {menuId: binding.menuId, choices: menuChoices(binding)}};
}
function checkReceipt(state, event) {
  const receipt = state.receipts?.[event.eventId];
  if (!receipt || receipt.fingerprint !== eventHash(event) || receipt.type !== event.type ||
      receipt.taskId !== event.taskId || receipt.threadId !== event.threadId || receipt.sourceRef !== event.sourceRef ||
      receipt.at !== event.at || !Number.isSafeInteger(receipt.revision) || receipt.revision > state.revision)
    fail('PERSONAL_FOLLOWUP_RECEIPT_MISMATCH');
  return receipt;
}
function checkLiveMenu(state, task, binding) {
  const event = menuEvent(binding, state.revision);
  checkReceipt(state, event);
  const expected = {id: binding.menuId, threadId: binding.followup.threadRef,
    createdAt: binding.menuEventAt, sourceRef: binding.followup.requestRef, choices: event.payload.choices};
  if (!isDeepStrictEqual(task.menu, expected)) fail('PERSONAL_FOLLOWUP_MENU_CHANGED');
}
function transitionFor(state, event, taskApi) {
  const transition = taskApi.applyTaskEvent(clone(state), event);
  const next = taskApi.validateTaskStore(transition?.state, {ownerScope: event.ownerScope});
  const receipt = checkReceipt(next, event);
  if (next.revision !== state.revision + 1 || receipt.revision !== next.revision ||
      transition.result?.revision !== next.revision || transition.result?.authorizesExecution !== false ||
      transition.result?.persistentStateChanged !== false)
    fail('PERSONAL_FOLLOWUP_TRANSITION_INVALID');
  return {state: next, result: clone(transition.result)};
}

/** Prepare a MENU on an already active task. The host still owns display and CAS. */
export function preparePersonalFollowupMenu({state, taskId, personalRequest, followup, scope, context} = {}, {taskApi} = {}) {
  checkedScope(scope);
  const question = checkedQuestion(followup, scope);
  const request = checkedRequest(personalRequest, scope);
  const now = instant(scope.now);
  if (now < instant(question.createdAt)) fail('PERSONAL_FOLLOWUP_TIME_INVALID');
  if (now >= instant(question.expiresAt)) fail('PERSONAL_FOLLOWUP_EXPIRED');
  if (context == null && question.options.some(option => option.kind === 'value'))
    return missingBinding('질문을 만든 원자료의 연결을 확인해야 합니다.');
  if (state == null) return missingBinding();
  const api = apiFor(taskApi);
  const current = currentTask(state, taskId, scope, api);
  if (!current.task) return missingBinding();
  const blocked = pendingResult(current.task);
  if (blocked) return blocked;
  if (current.task.menu && current.task.menu.id !== question.questionId)
    return missingBinding('현재 작업에 표시된 다른 질문을 먼저 확인해야 합니다.');
  const binding = {schema: FOLLOWUP_HOST_SCHEMA, taskId: current.task.id, menuId: question.questionId,
    menuEventAt: current.task.menu?.createdAt ?? scope.now, requestFingerprint: hash(request),
    contextFingerprint: context == null ? null : contextFingerprint(request, context, scope),
    personalRequest: request, followup: question};
  binding.menuEventId = menuEventId(binding);
  if (current.task.menu) {
    checkLiveMenu(current.state, current.task, binding);
    return result('menu_already_bound', {binding});
  }
  if (current.task.usedMenuIds.includes(binding.menuId)) fail('PERSONAL_FOLLOWUP_NOT_CURRENT');
  const event = menuEvent(binding, current.state.revision);
  const transition = transitionFor(current.state, event, api);
  checkLiveMenu(transition.state, transition.state.tasks[binding.taskId], binding);
  return result('menu_proposed', {binding, event, transition});
}

function checkedBinding(value, scope) {
  const binding = canonical(value);
  if (!object(binding) || binding.schema !== FOLLOWUP_HOST_SCHEMA || !ref(binding.taskId, 200))
    fail('PERSONAL_FOLLOWUP_BINDING_INVALID');
  binding.followup = checkedQuestion(binding.followup, scope, false);
  binding.personalRequest = checkedRequest(binding.personalRequest, scope);
  if (binding.menuId !== binding.followup.questionId || binding.requestFingerprint !== hash(binding.personalRequest) ||
      !(typeof binding.contextFingerprint === 'string' && /^[a-f0-9]{64}$/.test(binding.contextFingerprint) ||
        binding.contextFingerprint === null && binding.followup.options.every(option => option.kind === 'action')) ||
      binding.menuEventId !== menuEventId(binding)) fail('PERSONAL_FOLLOWUP_BINDING_CHANGED');
  const menuAt = instant(binding.menuEventAt);
  if (menuAt < instant(binding.followup.createdAt) || menuAt >= instant(binding.followup.expiresAt))
    fail('PERSONAL_FOLLOWUP_TIME_INVALID');
  return binding;
}

function sourceScopeAllows(request, selection) {
  const scope = request.sourceScope;
  if (!scope || selection.sourceRef === null) return;
  if (!scope.sourceRefs.includes(selection.sourceRef)) fail('PERSONAL_INPUT_OUTSIDE_SOURCE_SCOPE');
}
function actionFor(selection, binding, scope, unsupportedField = false) {
  const type = unsupportedField ? 'inspect_source' :
    ['inspect_source', 'view_current_material'].includes(selection.action) ? selection.action : 'existing_host_action_required';
  return {type, questionId: binding.menuId, field: selection.field, targetRef: selection.targetRef,
    originalRequestRef: binding.followup.requestRef, requestRef: scope.requestRef, sourceRef: selection.sourceRef,
    sourceScope: clone(binding.personalRequest.sourceScope ?? null),
    ...(type === 'existing_host_action_required' ? {action: selection.action} : {}),
    message: unsupportedField ? '이 항목은 원자료의 입력 연결을 확인한 뒤 이어갈 수 있습니다.' :
      type === 'inspect_source' ? '선택한 항목의 원자료를 확인합니다.' :
      type === 'view_current_material' ? '현재 확인된 자료를 기존 조회 경로에서 확인합니다.' :
      '선택한 항목은 기존 호스트 경로에서 확인해야 합니다.', authorizesExecution: false};
}

/**
 * Answer scope.requestRef is the NEW answer message reference. The original
 * request remains in the trusted binding. Receipt replay is read-only and does
 * not rerun retrieval/calculation, even after the original question expires.
 */
export async function continuePersonalFollowup({state, binding: rawBinding, answer, answerSourceRef, scope} = {},
  {taskApi, readContext, confirmedChoices = []} = {}) {
  checkedScope(scope);
  if (!safeSource(answerSourceRef) || scope.requestRef !== answerSourceRef) fail('PERSONAL_FOLLOWUP_ANSWER_SOURCE_MISMATCH');
  if (rawBinding == null || state == null) return missingBinding();
  const binding = checkedBinding(rawBinding, scope);
  if (answerSourceRef === binding.followup.requestRef) fail('PERSONAL_FOLLOWUP_ANSWER_SOURCE_REUSED');
  const api = apiFor(taskApi);
  const current = currentTask(state, binding.taskId, scope, api);
  if (!current.task) return missingBinding();
  const blocked = pendingResult(current.task);
  if (blocked) return blocked;
  const selectId = `pa_select_${hash([binding.taskId, binding.menuId, scope.ownerScope, scope.threadRef, answerSourceRef]).slice(0, 32)}`;
  const previous = current.state.receipts?.[selectId];
  const at = previous?.at ?? scope.now;
  if (instant(at) > instant(scope.now)) fail('PERSONAL_FOLLOWUP_TIME_INVALID');
  const selection = resolveFollowupChoice(binding.followup, answer, {...scope,
    requestRef: binding.followup.requestRef, questionId: binding.menuId, now: at});
  sourceScopeAllows(binding.personalRequest, selection);
  const choice = menuChoices(binding)[selection.number - 1];
  const event = {eventId: selectId, expectedRevision: current.state.revision, ownerScope: scope.ownerScope,
    threadId: scope.threadRef, taskId: binding.taskId, at, sourceRef: answerSourceRef,
    type: 'SELECT', payload: {menuId: binding.menuId, choiceId: choice.id}};
  checkReceipt(current.state, menuEvent(binding, current.state.revision));
  if (previous) {
    checkReceipt(current.state, event);
    return result('already_consumed', {selection, nextAction: {type: 'no_replay',
      message: '이 답변은 이미 선택 기록에 연결되어 다시 계산하지 않습니다.'}});
  }
  if (Object.values(current.state.receipts).some(receipt => receipt.sourceRef === answerSourceRef))
    fail('PERSONAL_FOLLOWUP_ANSWER_SOURCE_REUSED');
  checkLiveMenu(current.state, current.task, binding);
  const resolved = api.resolveMenuSelection(current.state, {taskId: binding.taskId, threadId: scope.threadRef,
    menuId: binding.menuId, choiceId: choice.id});
  if (resolved.requiresResultInspection) return result('inspect_existing_result', {nextAction: {type: 'inspect_result',
    message: '기존 작업의 처리 결과부터 확인해야 합니다.'}});
  if (resolved.taskId !== binding.taskId || resolved.menuId !== binding.menuId || resolved.choiceId !== choice.id ||
      resolved.label !== choice.label || !isDeepStrictEqual(resolved.value, choice.value))
    fail('PERSONAL_FOLLOWUP_MENU_CHANGED');
  const canRecalculate = selection.kind === 'value' && binding.personalRequest.mode === 'revenue' &&
    REVENUE_FIELDS.has(selection.field) && selection.targetRef === null;
  if (canRecalculate && typeof readContext !== 'function') fail('PERSONAL_CONTEXT_READER_REQUIRED');
  let context = null;
  if (canRecalculate) {
    context = canonical(await readContext({ownerScope: scope.ownerScope, threadRef: scope.threadRef,
      mode: binding.personalRequest.mode, sourceScope: clone(binding.personalRequest.sourceScope ?? null)}));
    if (contextFingerprint(binding.personalRequest, context, scope) !== binding.contextFingerprint)
      return result('source_changed', {selection, nextAction: {type: 'refresh_personal_question',
        questionId: binding.menuId, originalRequestRef: binding.followup.requestRef, requestRef: scope.requestRef,
        message: '질문을 만든 뒤 원자료가 바뀌어 선택한 값을 적용하지 않았습니다. 최신 자료로 질문을 다시 확인해야 합니다.'}});
  }
  const transition = transitionFor(current.state, event, api);
  const nextTask = transition.state.tasks[binding.taskId];
  if (nextTask.menu !== null || !isDeepStrictEqual(nextTask.lastSelection, {
    menuId: binding.menuId, choiceId: choice.id, label: choice.label, value: choice.value, at, sourceRef: answerSourceRef}))
    fail('PERSONAL_FOLLOWUP_TRANSITION_INVALID');
  if (!canRecalculate) return result('next_action', {selection, event, transition,
    nextAction: actionFor(selection, binding, scope, selection.kind === 'value')});
  // Only the selected field changes. No profile/date/source-scope widening and
  // no changes to the original cumulative amount or its evidence reference.
  const personalRequest = clone(binding.personalRequest);
  personalRequest.input = {...personalRequest.input, [selection.field]: clone(selection.value)};
  // Reuse this exact fresh snapshot; a second read could mix another revision.
  const output = await createPersonalAssistantHandler({readContext: async () => context})(personalRequest, scope);
  const response = buildPersonalResponse(output, {...scope, confirmedChoices});
  // context and personalRequest are host-only handoff data, like transition.state.
  return result('continued', {selection, personalRequest, context: clone(context), response, event, transition});
}
