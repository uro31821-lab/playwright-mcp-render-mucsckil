/** Read-only projection of a supplied manager.view result. Does not validate or
 * mutate raw ledgers, plan continuation, inspect external results or dispatch. */
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {createOpsRequestSchema, OPS_MODEL_SCHEMA, OPS_STATUSES, OPS_STATUS_LABELS,
  MAX_OPS_REQUEST_BYTES} from './request-schema.mjs';

export {MAX_OPS_REQUEST_BYTES};
const schema = createOpsRequestSchema(z);
const fail = code => {throw Object.assign(new Error('A2UI_OPS_' + code), {code: 'A2UI_OPS_' + code});};
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']'
  : object(value) ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}'
    : JSON.stringify(value);
const hash = value => createHash('sha256').update(canonical(value)).digest('hex');

function checkedJson(input) {
  let nodes = 0;
  const ancestors = new Set();
  const visit = (value, depth) => {
    if (++nodes > 80000 || depth > 20) fail('DATA_LIMIT');
    if (value === null || typeof value === 'boolean') return;
    if (typeof value === 'string') {if (value.length > 65536) fail('DATA_LIMIT'); return;}
    if (typeof value === 'number') {if (!Number.isFinite(value)) fail('INVALID_JSON'); return;}
    if (!Array.isArray(value) && !object(value) || ancestors.has(value)) fail('INVALID_JSON');
    ancestors.add(value);
    for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
      if (Array.isArray(value) && key === 'length') continue;
      if (['__proto__', 'constructor', 'prototype'].includes(key) ||
          /^(?:authorization|accessToken|refreshToken|idToken|apiKey|password|secret|cookie|sessionToken)$/i.test(key) ||
          !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) fail('INVALID_JSON');
      visit(descriptor.value, depth + 1);
    }
    if (Object.getOwnPropertySymbols(value).length) fail('INVALID_JSON');
    ancestors.delete(value);
  };
  visit(input, 0);
  const serialized = JSON.stringify(input);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_OPS_REQUEST_BYTES) fail('DATA_LIMIT');
}

function timestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/u.test(value)) fail('TIME_INVALID');
  const time = Date.parse(value);
  const day = value.slice(0, 10), check = Date.parse(day + 'T00:00:00Z');
  if (!Number.isFinite(time) || !Number.isFinite(check) || new Date(check).toISOString().slice(0, 10) !== day) fail('TIME_INVALID');
  return time;
}
function sourceRef(value) {
  if (/^https?:/i.test(value)) {
    let parsed; try {parsed = new URL(value);} catch {fail('SOURCE_INVALID');}
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || [...parsed.searchParams.keys()]
      .some(key => /token|secret|api.?key|service.?key|password|credential/i.test(key))) fail('SOURCE_INVALID');
  }
}
function unique(items, key, code) {
  const ids = items.map(key);
  if (new Set(ids).size !== ids.length) fail(code);
}
function checkRefs(refs) {
  unique(refs, ref => ref, 'DUPLICATE_SOURCE');
  refs.forEach(sourceRef);
}

// A mismatch stays a hard failure. Record only fixed field names and value
// categories so a transport error can be diagnosed without disclosing values.
const cardValueKind = value => value === null ? 'absent'
  : value === 'null' ? 'null_text' : typeof value === 'string' ? 'text' : 'other';
function checkCardValue(field, cardValue, sourceValue) {
  if (cardValue !== sourceValue) throw Object.assign(new Error('A2UI_OPS_CARD_MISMATCH'), {
    code: 'A2UI_OPS_CARD_MISMATCH',
    cardMismatch: {field, cardKind: cardValueKind(cardValue), sourceKind: cardValueKind(sourceValue)}
  });
}

function checkTask(row, view, observedAt, capabilities) {
  const card = row.card, binding = card.binding, closed = ['completed', 'canceled'].includes(row.status);
  if (binding.taskId !== row.id || binding.threadId !== row.threadId ||
      binding.storeRevision !== view.scope.taskRevision || row.sameThread !== (row.threadId === view.scope.threadId) ||
      row.activeHere !== (row.sameThread && view.activeTaskId === row.id)) fail('TASK_BINDING_MISMATCH');
  checkCardValue('title', card.title, row.label);
  checkCardValue('currentStep', card.currentStep, row.currentStep);
  checkCardValue('nextStep', card.nextStep, row.nextStep);
  checkCardValue('statusLabel', card.statusLabel, OPS_STATUS_LABELS[row.status]);
  if (timestamp(row.updatedAt) > observedAt) fail('TIME_MISMATCH');
  const lead = capabilities.get(row.lead.id);
  for (const role of [row.lead, ...row.helpers]) {
    const capability = capabilities.get(role.id);
    if (role.label !== (capability?.label ?? null) ||
        role.availability !== (capability?.availability.status ?? 'unconfirmed')) fail('CAPABILITY_MISMATCH');
  }
  checkCardValue('owner', card.owner, lead?.label ?? '담당 확인 필요');
  unique(row.helpers, item => item.id, 'DUPLICATE_ROLE');
  unique(card.completedSteps, item => item.id, 'DUPLICATE_STEP');
  for (const step of card.completedSteps) {
    if (timestamp(step.completedAt) > timestamp(row.updatedAt)) fail('TIME_MISMATCH');
    checkRefs(step.evidenceRefs);
  }
  unique(card.effects, item => item.id, 'DUPLICATE_EFFECT');
  const pending = new Map();
  for (const effect of card.effects) {
    if (effect.conditionRevision > binding.conditionRevision ||
        effect.matchesCurrentConditions !== (effect.conditionRevision === binding.conditionRevision)) fail('CONDITION_MISMATCH');
    if (timestamp(effect.updatedAt) > timestamp(row.updatedAt)) fail('TIME_MISMATCH');
    sourceRef(effect.sourceRef); checkRefs(effect.evidenceRefs);
    if (['pending', 'unknown'].includes(effect.status)) pending.set(effect.id, effect.status);
    else if (!effect.evidenceRefs.length) fail('EFFECT_EVIDENCE_REQUIRED');
  }
  unique(row.pendingEffects, item => item.id, 'DUPLICATE_EFFECT');
  if (row.pendingEffects.length !== pending.size || row.pendingEffects.some(effect => pending.get(effect.id) !== effect.status) ||
      row.requiresResultInspection !== (pending.size > 0) ||
      card.resultNotice !== (row.requiresResultInspection ? '외부 결과 미확정' : null) ||
      card.reviewNotice !== (row.requiresReview ? '변경된 조건의 이전 결과 재검토 필요' : null) ||
      card.completedSteps.some(step => !step.valid) && !row.requiresReview ||
      row.receiptRecoveryOnly !== (closed && row.requiresResultInspection)) fail('CARD_SAFETY_MISMATCH');
  if (card.nextStepUsable && (!card.nextStep || !row.activeHere || closed || row.status === 'paused' ||
      row.requiresResultInspection || row.requiresReview || row.lead.availability !== 'available')) fail('CARD_SAFETY_MISMATCH');
  if (card.menuRef && (card.menuRef.threadId !== binding.threadId ||
      card.menuRef.usableHere && (closed || row.status === 'paused' || !row.activeHere ||
        row.requiresResultInspection || row.requiresReview))) fail('MENU_BINDING_MISMATCH');
  checkRefs(card.completionEvidenceRefs);
  if (row.status === 'completed' && (!card.completionEvidenceRefs.length || row.requiresReview || row.requiresResultInspection) ||
      row.status !== 'completed' && card.completionEvidenceRefs.length) fail('COMPLETION_MISMATCH');
  for (const report of card.userReports) {
    if (timestamp(report.at) > timestamp(row.updatedAt)) fail('TIME_MISMATCH');
    sourceRef(report.sourceRef);
  }
  if (card.assignmentReview && (!row.activeHere || card.assignmentReview.status === 'reviewed' &&
      (!card.assignmentReview.decision || !card.assignmentReview.assignment || !card.assignmentReview.outcome))) fail('REVIEW_BINDING_MISMATCH');
}

export function buildOpsModel(input, {bindingKey} = {}) {
  if (typeof bindingKey !== 'string' || !/^[a-f0-9]{64}$/.test(bindingKey)) fail('AUTHENTICATED_BINDING_REQUIRED');
  checkedJson(input);
  const parsed = schema.safeParse(input);
  if (!parsed.success) fail('REQUEST_INVALID');
  const {view, source, selectedTaskId} = parsed.data;
  if (source.ownerScope !== view.scope.ownerScope || source.threadId !== view.scope.threadId ||
      source.storeRevision !== view.scope.taskRevision) fail('SOURCE_BINDING_MISMATCH');
  sourceRef(source.ref);
  const observedAt = timestamp(source.observedAt);
  if (source.recordedAt !== null) {
    const dayOnly = /^\d{4}-\d{2}-\d{2}$/.test(source.recordedAt);
    const recorded = timestamp(dayOnly ? source.recordedAt + 'T00:00:00+09:00' : source.recordedAt);
    // Date precision is retained; this comparison never creates a displayed time.
    if (recorded > observedAt) fail('TIME_MISMATCH');
  }
  if (source.externalResultsCheckedAt !== null && timestamp(source.externalResultsCheckedAt) > observedAt) fail('TIME_MISMATCH');
  if ((source.latestStoreRevision === null) !== (source.latestObservedAt === null)) fail('LATEST_OBSERVATION_INCOMPLETE');
  if (source.latestObservedAt !== null && (timestamp(source.latestObservedAt) > observedAt ||
      source.latestStoreRevision < source.storeRevision)) fail('LATEST_OBSERVATION_MISMATCH');
  if (view.totalTasks !== view.tasks.length + view.omittedTasks || !view.tasks.length && view.totalTasks !== 0) fail('TASK_COUNT_MISMATCH');
  unique(view.tasks, row => row.id, 'DUPLICATE_TASK');
  unique(view.capabilities, item => item.id, 'DUPLICATE_CAPABILITY');
  const capabilities = new Map(view.capabilities.map(item => [item.id, item]));
  for (const capability of view.capabilities) {
    const a = capability.availability, o = capability.operations;
    const missing = a.missingSkills.length + a.missingCapabilities.length > 0;
    if (!view.scope.availabilityObserved && (a.status !== 'unconfirmed' || missing) ||
        view.scope.availabilityObserved && a.status !== (missing ? 'unavailable' : 'available')) fail('CAPABILITY_MISMATCH');
    if (o.evidenceState === 'confirmed' && (o.status === null || o.source === null) ||
        (o.binding === null) !== (o.source === null) || o.source === null &&
        [o.status, o.lastConfirmed, o.remainingVerification, o.verificationScope, o.recordName].some(value => value !== null)) fail('OPERATIONS_EVIDENCE_MISMATCH');
  }
  for (const row of view.tasks) checkTask(row, view, observedAt, capabilities);
  const selected = selectedTaskId ?? (view.tasks.some(row => row.id === view.activeTaskId) ? view.activeTaskId : view.tasks[0]?.id ?? null);
  if (selected !== null && !view.tasks.some(row => row.id === selected)) fail('SELECTION_INVALID');
  if (selectedTaskId === null && view.tasks.length) fail('SELECTION_INVALID');
  const freshness = source.latestStoreRevision === null ? 'snapshot_only'
    : source.latestStoreRevision === source.storeRevision ? 'revision_matched' : 'stale';
  const freshnessLabel = {snapshot_only: '기록 스냅샷 · 현재 업무 상태 재확인 안 함',
    revision_matched: '조회한 원장 버전 일치 · 외부 결과 확인과 별도',
    stale: '이전 원장 버전 스냅샷 · 현재 업무 상태로 사용할 수 없음'}[freshness];
  const tasks = view.tasks.map(({id, status, sameThread, activeHere, lead, helpers, updatedAt,
    requiresReview, requiresResultInspection, receiptRecoveryOnly, requiresUserRequest,
    nextAction, mayResume, card}) => ({id, status, sameThread, activeHere, lead, helpers, updatedAt,
      requiresReview, requiresResultInspection, receiptRecoveryOnly, requiresUserRequest,
      nextAction, mayResume, card}));
  return {schema: OPS_MODEL_SCHEMA,
    taskId: 'ops-' + hash({bindingKey, ownerScope: source.ownerScope, threadId: source.threadId, sourceRef: source.ref}),
    sourceRevision: hash({view, source}), selectedTaskId: selected,
    observedAt: source.observedAt, sourceUpdatedAt: source.recordedAt,
    source: {...source, freshness, freshnessLabel}, tasks,
    summary: {totalTasks: view.totalTasks, shownTasks: tasks.length, omittedTasks: view.omittedTasks,
      counts: OPS_STATUSES.map(status => ({status, label: OPS_STATUS_LABELS[status],
        count: tasks.filter(row => row.status === status).length}))},
    capabilities: view.capabilities, readOnly: true, authorizesExecution: false,
    dispatchesTools: false, changesPersistentState: false};
}
