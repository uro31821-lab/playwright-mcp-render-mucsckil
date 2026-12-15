/** Read-only projection of the EXISTING hub's trusted fd3 snapshot.
 * The caller supplies the original hub task validator and KST date helper.
 * This module does not read files, authenticate a caller, create a store, or
 * accept a replacement task state from a conversation-derived request.
 */
const MODES = new Set(['today', 'week', 'month', 'revenue', 'payroll', 'meal', 'maintenance', 'investment',
  'evidence', 'preference', 'completion', 'clinic', 'health', 'reading', 'idea', 'life', 'conversation', 'visual']);
const REVIEW_MODES = new Set(['today', 'week', 'month']);
const OWN = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const text = value => typeof value === 'string' && value.trim() === value && value.length > 0 &&
  value.length <= 1024 && !/[\u0000-\u001f\u007f]/u.test(value);
const fail = code => { throw Object.assign(new Error(code), {code}); };
const copy = value => {
  try { return structuredClone(value); } catch { fail('PERSONAL_CONTEXT_DATA_INVALID'); }
};
function validDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const timestamp = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
}
function matchingScope(value, scope) {
  if (!plain(value) || !text(value.ownerScope) || !text(value.threadRef)) fail('PERSONAL_HOST_SCOPE_REQUIRED');
  if (value.ownerScope !== scope.ownerScope) fail('PERSONAL_OWNER_MISMATCH');
  if (value.threadRef !== scope.threadRef) fail('PERSONAL_THREAD_MISMATCH');
}
function validateSourceScope(sourceScope) {
  if (sourceScope == null) return;
  if (!plain(sourceScope) || sourceScope.mode !== 'current_only' || !Array.isArray(sourceScope.sourceRefs) ||
      sourceScope.sourceRefs.length > 500 || !sourceScope.sourceRefs.every(text)) fail('PERSONAL_SOURCE_SCOPE_INVALID');
}

/** Reject an explicitly differently scoped nested record rather than removing
 * its scope and presenting it as if it belonged to the current conversation. */
function checkNestedScope(value, scope, depth = 0) {
  if (depth > 30) fail('PERSONAL_CONTEXT_DATA_INVALID');
  if (value === null || ['string', 'boolean'].includes(typeof value)) return;
  if (typeof value === 'number' && Number.isFinite(value)) return;
  if (Array.isArray(value)) {
    if (value.length > 10000) fail('PERSONAL_CONTEXT_DATA_INVALID');
    value.forEach(item => checkNestedScope(item, scope, depth + 1)); return;
  }
  if (!plain(value)) fail('PERSONAL_CONTEXT_DATA_INVALID');
  if (OWN(value, 'ownerScope') && value.ownerScope !== scope.ownerScope) fail('PERSONAL_OWNER_MISMATCH');
  for (const key of ['threadRef', 'threadId']) if (OWN(value, key) && value[key] !== scope.threadRef) fail('PERSONAL_THREAD_MISMATCH');
  for (const child of Object.values(value)) checkNestedScope(child, scope, depth + 1);
}
function sourceRefs(value, result = new Set()) {
  if (Array.isArray(value)) value.forEach(child => sourceRefs(child, result));
  else if (plain(value)) for (const [key, child] of Object.entries(value)) {
    if (['sourceRef', 'sourceUrl', 'rulesSourceRef'].includes(key) && text(child)) result.add(child);
    else if (key === 'sourceRefs' && Array.isArray(child)) child.filter(text).forEach(ref => result.add(ref));
    else sourceRefs(child, result);
  }
  return result;
}
function safeLink(url) {
  if (!text(url) || /\s/u.test(url)) return false;
  try {
    const parsed = new URL(url);
    const sensitive = /token|secret|password|passcode|credential|api.?key|service.?key|authorization|signature/i;
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password &&
      ![...parsed.searchParams.keys()].some(key => sensitive.test(key)) &&
      !sensitive.test(decodeURIComponent(parsed.hash));
  } catch { return false; }
}
function linksFor(links, references, scope) {
  if (links == null) return [];
  if (!Array.isArray(links) || links.length > 500) fail('PERSONAL_CONTEXT_LINKS_INVALID');
  const used = new Set();
  return links.flatMap(link => {
    if (!plain(link) || !text(link.id)) fail('PERSONAL_CONTEXT_LINKS_INVALID');
    // Unused links can identify unrelated private records, so omit them before
    // reading their display fields or including their metadata in the result.
    if (!references.has(link.id)) return [];
    checkNestedScope(link, scope);
    if (!safeLink(link.url) || (link.label != null && !text(link.label))) fail('PERSONAL_CONTEXT_LINKS_INVALID');
    if (used.has(link.id)) fail('PERSONAL_CONTEXT_LINKS_CONFLICT');
    used.add(link.id);
    return [{id: link.id, label: link.label ?? '출처', url: link.url}];
  });
}

function latestReceipt(receipts, task, types) {
  return receipts.filter(receipt => receipt.taskId === task.id && receipt.threadId === task.threadId && types.has(receipt.type))
    .sort((a, b) => b.revision - a.revision)[0] ?? null;
}
const STATUS_MAP = {active: 'open', awaiting_user: 'open', verifying: 'open', paused: 'deferred', canceled: 'cancelled', completed: 'done'};
const STATE_TRANSITIONS = new Set(['START', 'PAUSE', 'RESUME', 'ACTIVATE', 'CANCEL', 'COMPLETE', 'STOP_SELECTED']);
function taskRows(checked, scope, feedDayKst) {
  const receipts = Object.values(checked.receipts);
  return Object.values(checked.tasks).filter(task => task.threadId === scope.threadRef).map(task => {
    const completion = task.status === 'completed' ? latestReceipt(receipts, task, new Set(['COMPLETE'])) : null;
    const transition = task.status === 'paused' ? latestReceipt(receipts, task, STATE_TRANSITIONS) : null;
    const pause = transition?.type === 'PAUSE' ? transition : null;
    const dateOf = receipt => {
      if (!receipt) return null;
      const date = feedDayKst(receipt.at);
      if (!validDay(date)) fail('PERSONAL_TASK_RECEIPT_DATE_INVALID');
      return date;
    };
    const pendingEffects = Object.values(task.effects).some(effect => ['pending', 'unknown'].includes(effect.status));
    const requiresReview = task.reviewStepIds.length > 0;
    const current = checked.activeByThread[scope.threadRef] === task.id && ['active', 'awaiting_user', 'verifying'].includes(task.status);
    const nextAction = pendingEffects ? '미확정 결과를 원 기록에서 확인' : requiresReview ? '변경된 조건과 기존 결과를 대조' :
      text(task.nextStep) ? task.nextStep : task.label;
    const conditions = task.conditions;
    return {
      id: task.id, title: task.label, state: STATUS_MAP[task.status], status: 'confirmed',
      sourceKind: 'verified_owner_task_store', sourceRef: task.lastSourceRef,
      sourceRefs: [...new Set([task.lastSourceRef, completion?.sourceRef, pause?.sourceRef,
        ...(task.completionEvidenceRefs ?? [])].filter(text))],
      current, nextAction, dueDate: validDay(conditions.dueDate) ? conditions.dueDate : null,
      startDate: validDay(conditions.startDate) ? conditions.startDate : null,
      completedDate: dateOf(completion), deferredDate: dateOf(pause),
      actionableToday: conditions.actionableToday === true,
      preventsLoss: conditions.preventsLoss === true,
      impact: typeof conditions.impact === 'number' && Number.isFinite(conditions.impact) ? conditions.impact : null,
      requiresResultInspection: pendingEffects, requiresReview,
      storeRevision: checked.revision, conditionRevision: task.conditionRevision,
      authorizesExecution: false
    };
  });
}

/**
 * createPersonalAssistantContextReader({
 *   snapshot: {managementState?, personalAssistantContext?: {
 *     ownerScope, threadRef, inputs: {revenue: ...}, sourceLinks: [...] }},
 *   trustedScope: {ownerScope, threadRef},
 *   taskApi: {validateTaskStore, feedDayKst} // original installed hub functions
 * }) -> async readContext({ownerScope,threadRef,mode,sourceScope?}).
 *
 * The snapshot and scope come from the host's existing separate fd3 descriptor,
 * never from the conversation-derived request. Missing task data is distinct
 * from a verified empty store. Invalid stores are never replaced with emptiness.
 */
export function createPersonalAssistantContextReader({snapshot, trustedScope, taskApi} = {}) {
  if (!plain(snapshot)) fail('PERSONAL_HOST_SNAPSHOT_REQUIRED');
  if (!plain(trustedScope) || !text(trustedScope.ownerScope) || !text(trustedScope.threadRef)) fail('PERSONAL_HOST_SCOPE_REQUIRED');
  if (typeof taskApi?.validateTaskStore !== 'function' || typeof taskApi?.feedDayKst !== 'function') fail('PERSONAL_TASK_API_REQUIRED');
  const scope = {ownerScope: trustedScope.ownerScope, threadRef: trustedScope.threadRef};
  return async function readContext(query) {
    if (!plain(query) || Object.keys(query).some(key => !['ownerScope', 'threadRef', 'mode', 'sourceScope'].includes(key)))
      fail('PERSONAL_CONTEXT_REQUEST_INVALID');
    matchingScope(query, scope);
    if (!MODES.has(query.mode)) fail('PERSONAL_MODE_UNSUPPORTED');
    validateSourceScope(query.sourceScope);
    // Nothing in the previous snapshot is inspected here, including source IDs,
    // aggregate values, task metadata, or the original validator's error text.
    if (query.sourceScope?.mode === 'current_only') return {...scope, inputs: {}, sourceLinks: [],
      sourceStatus: {context: 'excluded_by_current_only'}};

    const supplied = snapshot.personalAssistantContext;
    let domain = {}, suppliedLinks = [];
    if (supplied != null) {
      matchingScope(supplied, scope);
      if (!plain(supplied.inputs)) fail('PERSONAL_CONTEXT_INPUTS_INVALID');
      const selected = supplied.inputs[query.mode];
      if (selected != null) {
        if (!plain(selected)) fail('PERSONAL_CONTEXT_INPUTS_INVALID');
        checkNestedScope(selected, scope);
        domain = copy(selected);
      }
      suppliedLinks = supplied.sourceLinks ?? [];
    }
    const sourceStatus = {context: supplied == null ? 'not_supplied' : 'host_scoped'};
    if (REVIEW_MODES.has(query.mode)) {
      if (OWN(domain, 'tasks') || OWN(domain, 'state') || OWN(domain, 'managementState')) fail('PERSONAL_TASK_OVERRIDE_FORBIDDEN');
      if (snapshot.managementState == null) {
        domain = {...domain, tasks: [], tasksSourceUnavailable: true, tasksSourceIssue: 'PERSONAL_TASK_STORE_UNAVAILABLE'};
        sourceStatus.tasks = {status: 'unavailable', code: 'PERSONAL_TASK_STORE_UNAVAILABLE'};
      } else {
        const checked = taskApi.validateTaskStore(snapshot.managementState, {ownerScope: scope.ownerScope});
        if (!plain(checked) || checked.ownerScope !== scope.ownerScope) fail('PERSONAL_OWNER_MISMATCH');
        domain = {...domain, tasks: taskRows(checked, scope, taskApi.feedDayKst), tasksSourceUnavailable: false, tasksSourceIssue: null};
        sourceStatus.tasks = {status: 'available', revision: checked.revision};
      }
    }
    return {...scope, inputs: {[query.mode]: domain}, sourceLinks: linksFor(suppliedLinks, sourceRefs(domain), scope), sourceStatus};
  };
}
