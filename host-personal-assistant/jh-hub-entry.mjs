/** Read-only integration for the existing JH ordinary.route entry. The host
 * supplies meaning and a request-bound snapshot; this module never classifies
 * raw conversation text, opens a private path, saves a ledger, or publishes. */
import {isDeepStrictEqual} from 'node:util';
import {createPersonalAssistantHandler} from './host-adapter.mjs';
import {createPersonalAssistantContextReader} from './context-reader.mjs';
import {buildPersonalResponse} from './response.mjs';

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
    'managementState', 'managementReview', 'inhibitionContext']);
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
  const output = await createPersonalAssistantHandler({readContext})(request, scope);
  const response = buildPersonalResponse(output, {...scope, confirmedChoices: host.personalAssistantChoices ?? []});
  return {...plan, personalAssistant: {
    ...response,
    binding: {ownerScope: scope.ownerScope, threadRef: scope.threadRef, requestRef: scope.requestRef,
      targetRef: input.material.targetRef, revision: input.material.revision, reportingDate: request.date ?? null},
    delivery: {status: 'prepared_for_existing_ordinary_reply', displayed: false, replyChecked: false},
    integration: {kind: 'read_only_candidate', merged: false, installed: false, liveVerified: false}
  }};
}
