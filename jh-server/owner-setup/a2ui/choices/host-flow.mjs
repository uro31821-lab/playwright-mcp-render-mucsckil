/** Host-only adaptation of an already read original hub store. Pure, no IO.
 * input={domain,source,details?,selectedChoiceId?}; source is the full source
 * envelope in request-schema. deps={validateTaskStore,resolveMenuSelection};
 * the handoff receiver additionally requires deps.bindingKey from authentication.
 * Actual SELECT consumption remains the original host flow, never this adapter.
 */
import {isDeepStrictEqual} from 'node:util';
import {z} from 'zod';
import {createChoicesRequestSchema} from './request-schema.mjs';
import {assertChoicesJson, validateChoicesRequest, resolveChoicesSelection} from './model.mjs';

const inputSchema = createChoicesRequestSchema(z).omit({task: true});
const fail = code => {throw Object.assign(new Error('A2UI_CHOICES_' + code), {code: 'A2UI_CHOICES_' + code});};
function hubCall(fn, ...args) {
  try {return fn(...args);} catch (error) {
    if (/^A2UI_CHOICES_[A-Z0-9_]+$/.test(error?.code ?? '')) throw error;
    fail('HUB_' + (/^[A-Z0-9_]{1,40}$/.test(error?.code ?? '') ? error.code : 'INVALID_SOURCE'));
  }
}
function dependencies(deps) {
  if (typeof deps?.validateTaskStore !== 'function' || typeof deps?.resolveMenuSelection !== 'function') fail('HUB_READ_API_REQUIRED');
}
function selectionFor(request, choiceId) {
  return {threadId: request.task.threadId, taskId: request.task.id, menuId: request.task.menu.id, choiceId};
}
function expectedResult(request, choiceId) {
  const choice = request.task.menu.choices.find(item => item.id === choiceId);
  if (!choice) fail('CHOICE_NOT_FOUND');
  const pendingEffectIds = [...request.task.pendingEffectIds];
  return {taskId: request.task.id, menuId: request.task.menu.id, choiceId, label: choice.label,
    value: choice.value, mode: request.task.mode, requiresResultInspection: pendingEffectIds.length > 0,
    pendingEffectIds, nextAction: pendingEffectIds.length ? 'inspect_result' : 'host_review',
    authorizesExecution: false, externalExecutionAllowed: false};
}

function projection(store, input, deps) {
  dependencies(deps);
  assertChoicesJson(input);
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) fail('HOST_INPUT_INVALID');
  const checkedInput = parsed.data, source = checkedInput.source;
  const checked = hubCall(deps.validateTaskStore, store, {ownerScope: source.ownerScope});
  if (checked?.ownerScope !== source.ownerScope || checked.revision !== source.storeRevision ||
      checked.updatedAt !== source.recordedAt) fail('SOURCE_BINDING_MISMATCH');
  if (!Object.hasOwn(checked.activeByThread ?? {}, source.threadId) ||
      checked.activeByThread[source.threadId] !== source.activeTaskId ||
      !Object.hasOwn(checked.tasks ?? {}, source.activeTaskId)) fail('NOT_ACTIVE_TASK');
  const task = checked.tasks[source.activeTaskId];
  if (task.threadId !== source.threadId || task.id !== source.activeTaskId) fail('SOURCE_BINDING_MISMATCH');
  if (task.lead !== checkedInput.domain) fail('DOMAIN_MISMATCH');
  if (!task.menu || ['paused', 'canceled', 'completed'].includes(task.status)) fail('STALE_MENU');
  const pendingEffectIds = Object.values(task.effects).filter(effect => ['pending', 'unknown'].includes(effect.status)).map(effect => effect.id);
  const request = validateChoicesRequest({...checkedInput,
    task: {id: task.id, label: task.label, lead: task.lead, threadId: task.threadId,
      status: task.status, mode: task.mode, conditionRevision: task.conditionRevision,
      menu: structuredClone(task.menu), pendingEffectIds}});
  return {checked, request};
}

export function buildChoicesRequestFromStore(store, input, deps) {
  const {checked, request} = projection(store, input, deps);
  // The original resolver is read-only. A probe verifies the live MENU contract;
  // it does not choose a default: request.selectedChoiceId stays absent/null.
  const probeId = request.selectedChoiceId ?? request.task.menu.choices[0].id;
  const resolved = hubCall(deps.resolveMenuSelection, checked, selectionFor(request, probeId));
  assertChoicesJson(resolved);
  if (!isDeepStrictEqual(resolved, expectedResult(request, probeId))) fail('HUB_SELECTION_MISMATCH');
  return request;
}

export function resolveChoicesHandoffFromStore(store, selection, input, deps) {
  const {checked, request} = projection(store, input, deps);
  const result = resolveChoicesSelection(request, selection, {bindingKey: deps.bindingKey});
  const resolved = hubCall(deps.resolveMenuSelection, checked, result.resolverInput);
  assertChoicesJson(resolved);
  const {status, resolverInput, ...originalResult} = result;
  if (!isDeepStrictEqual(resolved, originalResult)) fail('HUB_SELECTION_MISMATCH');
  return {status, ...structuredClone(resolved), resolverInput};
}
