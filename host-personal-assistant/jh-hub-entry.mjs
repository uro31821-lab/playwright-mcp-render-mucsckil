/** Read-only integration for the existing JH ordinary.route entry. The host
 * supplies meaning and a request-bound snapshot; this module never classifies
 * raw conversation text, opens a private path, saves a ledger, or publishes. */
import {isDeepStrictEqual} from 'node:util';
import {createPersonalAssistantHandler} from './host-adapter.mjs';
import {createPersonalAssistantContextReader} from './context-reader.mjs';
import {buildPersonalResponse} from './response.mjs';
import {preparePersonalFollowupMenu, continuePersonalFollowup} from './followup-host.mjs';

export const HUB_READ_MODES = Object.freeze(['today', 'week', 'month', 'revenue']);
const reviewLeads = new Set(['assistant_management', 'personal', 'general']);
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const ref = value => typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= 1024;
const fail = code => { throw Object.assign(new Error(code), {code}); };
const timestamp = value => typeof value === 'string' && /T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));

export function reportingDayKst(now) {
  if (!timestamp(now)) fail('PERSONAL_HOST_TIME_REQUIRED');
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date(now)).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** Called only with the descriptor read from the existing separate host fd.
 * It deliberately does not accept credentials, paths, commands, or providers. */
export function bindPersonalAssistantSnapshot(snapshot) {
  if (!object(snapshot)) fail('PERSONAL_HOST_SNAPSHOT_REQUIRED');
  const allowed = new Set(['personalAssistantScope', 'personalAssistantContext', 'personalAssistantChoices',
    'personalAssistantTaskId', 'personalAssistantPending', 'managementState', 'managementReview', 'inhibitionContext']);
  if (Object.keys(snapshot).some(key => !allowed.has(key))) fail('PERSONAL_HOST_SNAPSHOT_FIELD_INVALID');
  const scope = snapshot.personalAssistantScope;
  if (!object(scope) || !ref(scope.ownerScope) || !ref(scope.threadRef) || !ref(scope.requestRef))
    fail('PERSONAL_HOST_SCOPE_REQUIRED');
  reportingDayKst(scope.now);
  if (scope.expiresAt != null && (!timestamp(scope.expiresAt) || Date.parse(scope.expiresAt) <= Date.parse(scope.now)))
    fail('PERSONAL_HOST_EXPIRY_INVALID');
  return structuredClone(snapshot);
}

function eligible(plan, input, host) {
  if (input?.personalAssistant == null) return false;
  // Keep the existing development, explanation, stop, menu, provider and
  // uncertain-operation routes authoritative. No context is read on these paths.
  if (input.intent?.kind !== 'task' || input.material?.basis !== 'user' || plan?.action !== 'route' ||
      plan.ready === false || plan.requiresResultInspection ||
      (plan.metacognition?.action && plan.metacognition.action !== 'answer') ||
      (plan.chatExecution?.provider && plan.chatExecution.provider !== 'gpt') ||
      host?.singleTaskMaterialTrial || host?.managementReview?.fieldWorkChoice) return false;
  return true;
}

/** Non-personal requests retain their synchronous return value and exact plan.
 * Only an eligible personal read returns a Promise. The existing hub awaits it. */
export function attachPersonalAssistant(plan, input, host, {taskApi} = {}) {
  if (!eligible(plan, input, host)) return plan;
  return readPersonalAssistant(plan, input, host, taskApi);
}

async function readPersonalAssistant(plan, input, host, taskApi) {
  const spec = input.personalAssistant;
  const allowed = new Set(['mode', 'date', 'input', 'sourceScope', 'visual']);
  if (!object(spec) || Object.keys(spec).some(key => !allowed.has(key)) || !HUB_READ_MODES.includes(spec.mode))
    fail('PERSONAL_HUB_READ_MODE_REQUIRED');
  if (spec.mode === 'revenue' ? plan.lead !== 'revenue' : !reviewLeads.has(plan.lead))
    fail('PERSONAL_HUB_LEAD_MISMATCH');
  if (['today', 'week', 'month'].includes(spec.mode) && object(spec.input) &&
      (Object.hasOwn(spec.input, 'state') || Object.hasOwn(spec.input, 'managementState') ||
        (Object.hasOwn(spec.input, 'tasks') && spec.sourceScope?.mode !== 'current_only')))
    fail('PERSONAL_TASK_OVERRIDE_FORBIDDEN');
  const scope = host?.personalAssistantScope;
  if (!object(scope) || !ref(scope.ownerScope) || !ref(scope.threadRef) || !ref(scope.requestRef))
    fail('PERSONAL_HOST_SCOPE_REQUIRED');
  if (input.threadId !== scope.threadRef) fail('PERSONAL_THREAD_MISMATCH');
  if (input.sourceRef !== scope.requestRef) fail('PERSONAL_REQUEST_MISMATCH');
  if (input.ownerScope != null && input.ownerScope !== scope.ownerScope) fail('PERSONAL_OWNER_MISMATCH');
  if (input.state != null && !isDeepStrictEqual(input.state, host.managementState)) fail('PERSONAL_STORE_MISMATCH');
  const day = reportingDayKst(scope.now);
  const request = {...spec, ownerScope: scope.ownerScope, threadRef: scope.threadRef,
    ...(['today', 'week', 'month'].includes(spec.mode) ? {date: spec.date ?? day} : {})};
  const readContext = createPersonalAssistantContextReader({snapshot: host, trustedScope: scope, taskApi});
  let questionContext;
  const output = await createPersonalAssistantHandler({readContext: async query => {
    questionContext = await readContext(query); return questionContext;
  }})(request, scope);
  const response = buildPersonalResponse(output, {...scope, confirmedChoices: host.personalAssistantChoices ?? []});
  let followupHost = null;
  let pendingHost = null;
  if (response.followup) {
    const prepared = !host.personalAssistantTaskId || spec.sourceScope?.mode === 'current_only' ?
      {status: 'needs_existing_question_binding', event: null, nextAction: {
        type: 'use_current_host_question', message: '이 선택을 적용할 현재 질문을 확인해야 합니다.'}} :
      preparePersonalFollowupMenu({state: host.managementState, taskId: host.personalAssistantTaskId,
        personalRequest: request, followup: response.followup, context: questionContext, scope}, {taskApi});
    // A whole Tasks store or private original request is never part of the
    // user-facing result. The existing host can apply the exact proposed event
    // through its original task store and retain the bound request separately.
    followupHost = publicFollowupTransition(prepared);
    if (prepared.binding) pendingHost = {binding: prepared.binding, routeBinding: {
      ownerScope: scope.ownerScope, threadRef: scope.threadRef, requestRef: scope.requestRef,
      targetRef: input.material.targetRef, revision: input.material.revision, lead: plan.lead}};
  }
  return {...plan, personalAssistantHost: pendingHost, personalAssistant: {
    ...response,
    followupHost,
    binding: {ownerScope: scope.ownerScope, threadRef: scope.threadRef, requestRef: scope.requestRef,
      targetRef: input.material.targetRef, revision: input.material.revision, reportingDate: request.date ?? null},
    delivery: {status: 'prepared_for_existing_ordinary_reply', displayed: false, replyChecked: false},
    integration: {kind: 'read_only_candidate', merged: false, installed: false, liveVerified: false}
  }};
}

function publicFollowupTransition(value) {
  return {status: value.status, event: value.event ?? null, nextAction: value.nextAction ?? null,
    expectedRevision: value.event?.expectedRevision ?? null,
    persisted: false, consumedPersisted: false, authorizesExecution: false};
}

/** Continue only a host-bound question on an existing task. The normal router
 * still decides whether this current reply may proceed. No new task, store or
 * approval is created, and the returned SELECT event is not a saved selection. */
export async function continuePersonalAssistant(input, host, {taskApi, planRoute} = {}) {
  const scope = host?.personalAssistantScope;
  if (!object(scope) || !ref(scope.ownerScope) || !ref(scope.threadRef) || !ref(scope.requestRef))
    fail('PERSONAL_HOST_SCOPE_REQUIRED');
  if (input?.threadId !== scope.threadRef) fail('PERSONAL_THREAD_MISMATCH');
  if (input.sourceRef !== scope.requestRef) fail('PERSONAL_REQUEST_MISMATCH');
  reportingDayKst(scope.now);
  if (input.material?.basis !== 'user' || input.intent?.kind !== 'select') fail('PERSONAL_FOLLOWUP_CURRENT_SELECTION_REQUIRED');
  const pending = host.personalAssistantPending;
  if (!pending?.binding || !pending.routeBinding || !host.managementState)
    return {status: 'needs_existing_question_binding', personalAssistant: null, persisted: false, consumedPersisted: false};
  if (typeof taskApi?.validateTaskStore !== 'function' || typeof planRoute !== 'function') fail('PERSONAL_TASK_API_REQUIRED');
  const checked = taskApi.validateTaskStore(host.managementState, {ownerScope: scope.ownerScope});
  const task = checked.tasks[pending.binding.taskId];
  if (!task || task.threadId !== scope.threadRef) fail('PERSONAL_FOLLOWUP_TASK_MISMATCH');
  if (input.activeTask != null && !isDeepStrictEqual(input.activeTask, task)) fail('PERSONAL_FOLLOWUP_TASK_MISMATCH');
  if (input.state != null && !isDeepStrictEqual(input.state, checked)) fail('PERSONAL_STORE_MISMATCH');
  const original = pending.routeBinding;
  if (original.ownerScope !== scope.ownerScope || original.threadRef !== scope.threadRef ||
      original.requestRef !== pending.binding.followup?.requestRef ||
      original.targetRef !== input.material.targetRef || original.revision !== input.material.revision ||
      original.lead !== task.lead || input.intent.menuId !== pending.binding.menuId)
    fail('PERSONAL_FOLLOWUP_ROUTE_MISMATCH');
  const routeInput = {...input, activeTask: task};
  const plan = planRoute(routeInput, host.inhibitionContext);
  if (plan.action !== 'select' || plan.ready === false || plan.requiresResultInspection ||
      (plan.metacognition?.action && plan.metacognition.action !== 'answer') ||
      (plan.chatExecution?.provider && plan.chatExecution.provider !== 'gpt') ||
      host.singleTaskMaterialTrial || host.managementReview?.fieldWorkChoice)
    return {...plan, personalAssistant: null, followupHost: {status: 'existing_route_required', persisted: false, consumedPersisted: false}};
  const readContext = createPersonalAssistantContextReader({snapshot: host, trustedScope: scope, taskApi});
  const continued = await continuePersonalFollowup({state: checked, binding: pending.binding,
    answer: input.answer, answerSourceRef: input.sourceRef, scope}, {taskApi, readContext,
    confirmedChoices: host.personalAssistantChoices ?? []});
  let nextQuestion = null, pendingHost = null;
  if (continued.response?.followup && continued.transition?.state && continued.personalRequest) {
    const prepared = preparePersonalFollowupMenu({state: continued.transition.state,
      taskId: pending.binding.taskId, personalRequest: continued.personalRequest,
      followup: continued.response.followup, context: continued.context, scope}, {taskApi});
    nextQuestion = {...publicFollowupTransition(prepared),
      afterVerifiedEventId: continued.event.eventId};
    if (prepared.binding) pendingHost = {binding: prepared.binding, routeBinding: {
      ownerScope: scope.ownerScope, threadRef: scope.threadRef, requestRef: scope.requestRef,
      targetRef: input.material.targetRef, revision: input.material.revision, lead: task.lead}};
  }
  const presentation = continued.response ? {...continued.response,
    binding: {ownerScope: scope.ownerScope, threadRef: scope.threadRef, requestRef: scope.requestRef,
      targetRef: input.material.targetRef, revision: input.material.revision},
    delivery: {status: 'prepared_for_existing_ordinary_reply', displayed: false, replyChecked: false},
    integration: {kind: 'read_only_candidate', merged: false, installed: false, liveVerified: false}} : null;
  return {...plan, personalAssistant: presentation, personalAssistantHost: pendingHost,
    followupHost: {...publicFollowupTransition(continued), nextQuestion}};
}
