import {displayedChoiceMatches} from '../numbered-choice.mjs';
import {menuScopeMatches} from '../menu-scope.mjs';
/** Existing MENU display/selection projection. No SELECT event, IO or execution. */
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {ASSISTANT_LABELS, CHOICES_MODEL_SCHEMA, createChoicesRequestSchema, createChoicesSelectionSchema,
  MAX_CHOICES_REQUEST_BYTES, CHOICES_JSON_FORBIDDEN_KEYS, CHOICES_JSON_SENSITIVE_KEY} from './request-schema.mjs';

export {MAX_CHOICES_REQUEST_BYTES};
const requestSchema = createChoicesRequestSchema(z), selectionSchema = createChoicesSelectionSchema(z);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const fail = code => {throw Object.assign(new Error('A2UI_CHOICES_' + code), {code: 'A2UI_CHOICES_' + code});};
const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']'
  : object(value) ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}'
    : JSON.stringify(value);
const hash = value => createHash('sha256').update(canonical(value)).digest('hex');
const binding = (key, model) => createHash('sha256').update(key + '\n' + model.taskId + '\n' + model.sourceRevision).digest('hex');

export function assertChoicesJson(input, maxBytes = MAX_CHOICES_REQUEST_BYTES) {
  let nodes = 0;
  const ancestors = new Set();
  const visit = (value, depth) => {
    if (++nodes > 80000 || depth > 20) fail('DATA_LIMIT');
    if (value === null || typeof value === 'boolean') return;
    if (typeof value === 'string') {if (value.length > 65536) fail('DATA_LIMIT'); return;}
    if (typeof value === 'number') {if (!Number.isFinite(value)) fail('INVALID_JSON'); return;}
    if (!Array.isArray(value) && !object(value) || ancestors.has(value)) fail('INVALID_JSON');
    ancestors.add(value);
    if (Array.isArray(value)) {
      if (value.length > 5000 || Object.keys(value).length !== value.length || Reflect.ownKeys(value).length !== value.length + 1) fail('INVALID_JSON');
      for (let index = 0; index < value.length; index++) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (!descriptor || !Object.hasOwn(descriptor, 'value')) fail('INVALID_JSON');
        visit(descriptor.value, depth + 1);
      }
    } else {
      if (Reflect.ownKeys(value).length !== Object.keys(value).length) fail('INVALID_JSON');
      if (Object.keys(value).length > 5000) fail('DATA_LIMIT');
      for (const key of Object.keys(value)) {
        if (CHOICES_JSON_FORBIDDEN_KEYS.includes(key)) fail('UNSAFE_KEY');
        if (CHOICES_JSON_SENSITIVE_KEY.test(key)) fail('SENSITIVE_FIELD');
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (!descriptor || !Object.hasOwn(descriptor, 'value')) fail('INVALID_JSON');
        visit(descriptor.value, depth + 1);
      }
    }
    ancestors.delete(value);
  };
  visit(input, 0);
  if (Buffer.byteLength(JSON.stringify(input), 'utf8') > maxBytes) fail('DATA_LIMIT');
}

function timestamp(value) {
  const parsed = Date.parse(value), day = value.slice(0, 10), midnight = Date.parse(day + 'T00:00:00Z');
  if (!Number.isFinite(parsed) || !Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== day) fail('TIME_INVALID');
  return parsed;
}
function sourceRef(value) {
  if (/^https?:/i.test(value)) {
    let url; try {url = new URL(value);} catch {fail('SOURCE_INVALID');}
    if (url.protocol !== 'https:' || url.username || url.password || [...url.searchParams.keys()]
      .some(key => /token|secret|api.?key|service.?key|password|credential/i.test(key))) fail('SOURCE_INVALID');
  }
}
function unique(values, code) {if (new Set(values).size !== values.length) fail(code);}
export function validateChoicesRequest(input) {
  assertChoicesJson(input);
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) fail('REQUEST_INVALID');
  const request = parsed.data, {source, task} = request, menu = task.menu;
  if (request.domain !== task.lead) fail('DOMAIN_MISMATCH');
  if (source.activeTaskId !== task.id || source.threadId !== task.threadId ||
      menu.threadId !== task.threadId) fail('SOURCE_BINDING_MISMATCH');
  const observed = timestamp(source.observedAt), recorded = timestamp(source.recordedAt), created = timestamp(menu.createdAt);
  if (observed < recorded || observed < created || recorded < created) fail('TIME_MISMATCH');
  sourceRef(source.ref); sourceRef(menu.sourceRef);
  unique(menu.choices.map(choice => choice.id), 'DUPLICATE_CHOICE');
  unique(task.pendingEffectIds, 'DUPLICATE_EFFECT');
  const ids = new Set(menu.choices.map(choice => choice.id));
  const details = request.details ?? [];
  unique(details.map(detail => detail.choiceId), 'DUPLICATE_DETAIL');
  for (const detail of details) {
    if (!ids.has(detail.choiceId)) fail('DETAIL_CHOICE_MISMATCH');
    unique(detail.fields.map(field => field.label), 'DUPLICATE_FIELD');
    unique(detail.sources.map(item => item.ref), 'DUPLICATE_SOURCE');
    detail.sources.forEach(item => sourceRef(item.ref));
  }
  if (request.selectedChoiceId != null && !ids.has(request.selectedChoiceId)) fail('SELECTION_INVALID');
  return {...request, details};
}
function checkedBindingKey(bindingKey) {
  if (typeof bindingKey !== 'string' || !/^[a-f0-9]{64}$/.test(bindingKey)) fail('AUTHENTICATED_BINDING_REQUIRED');
}
function makeModel(request, bindingKey) {
  const {domain, source, task, details} = request, menu = task.menu;
  const identity = {ref: source.ref, ownerScope: source.ownerScope, threadId: source.threadId, activeTaskId: source.activeTaskId};
  const byChoice = new Map(details.map(detail => [detail.choiceId, detail]));
  return {schema: CHOICES_MODEL_SCHEMA, taskId: 'choices-' + hash({bindingKey, domain, identity, taskId: task.id}),
    sourceRevision: hash({domain, identity, task, details}), domain, assistantLabel: ASSISTANT_LABELS[domain],
    source: {...source, freshness: 'snapshot_only', freshnessLabel: '원 메뉴 기록 스냅샷 · 현재 조건은 선택 전달 시 다시 확인'},
    workflow: {taskId: task.id, threadId: task.threadId, menuId: menu.id, menuSourceRef: menu.sourceRef,
      menuCreatedAt: menu.createdAt, conditionRevision: task.conditionRevision, storeRevision: source.storeRevision,
      mode: task.mode, pendingEffectIds: [...task.pendingEffectIds]},
    choices: menu.choices.map(choice => {const detail = byChoice.get(choice.id);
      return {id: choice.id, label: choice.label, fields: detail?.fields ?? [], sources: detail?.sources ?? []};}),
    selectedChoiceId: request.selectedChoiceId ?? null, readOnly: true, authorizesExecution: false,
    dispatchesTools: false, changesPersistentState: false};
}

export function buildChoicesModel(input, {bindingKey} = {}) {
  checkedBindingKey(bindingKey);
  return makeModel(validateChoicesRequest(input), bindingKey);
}

export function resolveChoicesSelection(input, selectionInput, {bindingKey} = {}) {
  checkedBindingKey(bindingKey);
  const request = validateChoicesRequest(input), model = makeModel(request, bindingKey);
  assertChoicesJson(selectionInput, 16384);
  const parsed = selectionSchema.safeParse(selectionInput);
  if (!parsed.success) fail('SELECTION_INVALID');
  const selection = parsed.data;
  if (selection.taskId !== model.taskId) fail('SELECTION_BINDING_MISMATCH');
  if (selection.sourceRevision !== model.sourceRevision) fail('SOURCE_REVISION_MISMATCH');
  if (selection.contextBinding !== binding(bindingKey, model)) fail('CONTEXT_BINDING_MISMATCH');
  for (const key of ['taskId', 'threadId', 'menuId', 'menuSourceRef', 'menuCreatedAt', 'conditionRevision'])
    if (selection.workflow[key] !== model.workflow[key]) fail('WORKFLOW_BINDING_MISMATCH');
  if (selection.workflow.storeRevision > model.workflow.storeRevision) fail('STALE_STORE_REVISION');
  if (!displayedChoiceMatches(model.choices, selection.choiceId, selection.displayedChoice)) fail('DISPLAYED_CHOICE_MISMATCH');
  if (!menuScopeMatches('jh_a2ui_choices',model,binding(bindingKey, model),selection.displayedChoice)) fail('MENU_SCOPE_MISMATCH');
  const choice = request.task.menu.choices.find(item => item.id === selection.choiceId);
  if (!choice) fail('CHOICE_NOT_FOUND');
  const pendingEffectIds = [...request.task.pendingEffectIds];
  return {status: 'selection_checked_against_supplied_snapshot', taskId: request.task.id,
    menuId: request.task.menu.id, choiceId: choice.id, label: choice.label, value: structuredClone(choice.value),
    mode: request.task.mode, requiresResultInspection: pendingEffectIds.length > 0, pendingEffectIds,
    nextAction: pendingEffectIds.length ? 'inspect_result' : 'host_review', authorizesExecution: false,
    externalExecutionAllowed: false,
    resolverInput: {threadId: request.task.threadId, taskId: request.task.id, menuId: request.task.menu.id, choiceId: choice.id}};
}
