/** Actual host orchestration over an EXISTING Tasks file. The provider owns
 * authenticated Library CAS/readback; the original installed dispatch/reducer
 * own task semantics. No task, MENU, GoalRun, credential or approval is created.
 */
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { fingerprint } from '../host-goal-execution/model.mjs';

export const CHATGPT_TASK_HOST_SCHEMA = 'jh.chatgpt-task-host.v1';
const fail = code => { throw Object.assign(new Error(code), { code }); };
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const text = (value, maximum = 500) => typeof value === 'string' && value.trim() === value &&
  value.length > 0 && value.length <= maximum && !/[\u0000-\u001f\u007f]/u.test(value);
const scopeKeys = ['ownerScope', 'threadId', 'taskId', 'sourceRef'];
const bindingKeys = ['ownerScope', 'threadId', 'taskId', 'startFingerprint', 'conditionRevision', 'stopEpoch', 'mode'];

function data(value, depth = 0) {
  if (depth > 40) fail('TASK_HOST_DATA_LIMIT');
  if (value === null || ['string', 'boolean'].includes(typeof value)) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const array = Array.isArray(value);
  if (!(array ? Object.getPrototypeOf(value) === Array.prototype : plain(value))) fail('TASK_HOST_JSON_REQUIRED');
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Reflect.ownKeys(descriptors).filter(key => !(array && key === 'length'));
  if (keys.some(key => typeof key !== 'string' || ['__proto__', 'prototype', 'constructor'].includes(key) ||
      !descriptors[key].enumerable || !Object.hasOwn(descriptors[key], 'value')) ||
      (array && (keys.length !== value.length || keys.some((key, index) => key !== String(index)))))
    fail('TASK_HOST_JSON_REQUIRED');
  const out = array ? [] : {};
  for (const key of keys) out[key] = data(descriptors[key].value, depth + 1);
  return out;
}
function fields(value, allowed, required = [], code = 'TASK_HOST_INPUT_INVALID') {
  if (!plain(value) || Object.keys(value).some(key => !allowed.includes(key)) ||
      required.some(key => !Object.hasOwn(value, key))) fail(code);
}
function freeze(value) {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}
function timestamp(value) {
  const iso = value instanceof Date ? value.toISOString() : value;
  if (typeof iso !== 'string' || !/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(iso) || !Number.isFinite(Date.parse(iso)))
    fail('TASK_HOST_TIME_REQUIRED');
  return iso;
}
const safeCode = error => /^[A-Z][A-Z0-9_]{0,95}$/.test(error?.code ?? '') ? error.code : 'TASK_HOST_PROJECTION_FAILED';

/** Serializes the actual manager.view request exactly once. This envelope is
 * an integrity transport, never source truth, a saved selection or UI proof. */
export function createTaskViewEnvelope(request) {
  const json = JSON.stringify(data(request));
  const bytes = Buffer.from(json, 'utf8');
  const encoded = bytes.toString('base64');
  const chunks = [];
  for (let offset = 0; offset < encoded.length; offset += 8192) chunks.push(encoded.slice(offset, offset + 8192));
  return { encoding: 'utf8-base64-chunks', chunks, sha256: createHash('sha256').update(bytes).digest('hex') };
}

/**
 * trustedScope and observed capabilities come from the owning host, NOT input.
 * verifiedEvidenceRefs are references independently checked by that host. The
 * parent preserves onPreparedEvent and the real native CAS attempt durably.
 * Unknown attempts restored from its journal may only be inspected.
 */
export function createChatGPTTaskHost({ provider, taskApi, dispatch, trustedScope,
  available, operationsRegistry, source = {}, clock = () => new Date().toISOString(),
  allowedTransitions = ['SELECT'], verifiedEvidenceRefs = [], priorAttempts = [], priorEvents = [],
  onPreparedEvent = async () => {}, writesEnabled = true, taskBinding, displayedMenu, confirmedSelection, resolveChoice,
} = {}) {
  if (!provider || ['read', 'apply', 'inspectEvent'].some(key => typeof provider[key] !== 'function'))
    fail('TASK_HOST_PROVIDER_REQUIRED');
  if (!taskApi || ['validateTaskStore', 'selectedTaskStop'].some(key => typeof taskApi[key] !== 'function') ||
      typeof dispatch !== 'function') fail('TASK_HOST_ORIGINAL_API_REQUIRED');
  if (typeof clock !== 'function' || typeof onPreparedEvent !== 'function') fail('TASK_HOST_CALLBACK_REQUIRED');
  if (typeof writesEnabled !== 'boolean') fail('TASK_HOST_WRITE_BINDING_INVALID');
  const scope = freeze(data(trustedScope));
  fields(scope, scopeKeys, scopeKeys, 'TASK_HOST_SCOPE_REQUIRED');
  if (!scopeKeys.every(key => text(scope[key], key === 'sourceRef' ? 500 : 200))) fail('TASK_HOST_SCOPE_REQUIRED');
  const binding = taskBinding === undefined ? null : freeze(data(taskBinding));
  if (binding !== null) {
    fields(binding, bindingKeys, bindingKeys, 'TASK_HOST_TASK_BINDING_INVALID');
    if (['ownerScope', 'threadId', 'taskId'].some(key => binding[key] !== scope[key]) ||
        !/^[a-f0-9]{64}$/.test(binding.startFingerprint) ||
        !Number.isSafeInteger(binding.conditionRevision) || binding.conditionRevision < 0 ||
        !Number.isSafeInteger(binding.stopEpoch) || binding.stopEpoch < 0 ||
        !['explain', 'assist', 'execute'].includes(binding.mode)) fail('TASK_HOST_TASK_BINDING_INVALID');
  }
  const priorMenu = displayedMenu == null ? null : freeze(data(displayedMenu));
  const visibility = available === undefined ? undefined : freeze(data(available));
  const registry = operationsRegistry === undefined ? undefined : freeze(data(operationsRegistry));
  const projectionSource = freeze(data(source));
  fields(projectionSource, ['ref', 'label', 'externalResultsCheckedAt']);
  if (projectionSource.ref !== undefined && !text(projectionSource.ref, 2000)) fail('TASK_HOST_SOURCE_INVALID');
  if (projectionSource.label !== undefined && !text(projectionSource.label)) fail('TASK_HOST_SOURCE_INVALID');
  if (projectionSource.externalResultsCheckedAt != null) timestamp(projectionSource.externalResultsCheckedAt);
  const transitions = data(allowedTransitions);
  if (!Array.isArray(transitions) || transitions.some(type => !['SELECT', 'ACTIVATE', 'RESUME'].includes(type)))
    fail('TASK_HOST_TRANSITIONS_INVALID');
  const permitted = new Set(transitions);
  const evidence = data(verifiedEvidenceRefs);
  if (!Array.isArray(evidence) || evidence.some(ref => !text(ref))) fail('TASK_HOST_EVIDENCE_INVALID');
  const evidenceRefs = new Set(evidence);
  const uncertain = new Set();
  for (const attempt of data(priorAttempts)) {
    if (!plain(attempt) || !text(attempt.eventId, 200) || attempt.status !== 'unknown') fail('TASK_HOST_PRIOR_ATTEMPT_INVALID');
    uncertain.add(attempt.eventId);
  }
  const events = new Map();
  for (const event of data(priorEvents)) {
    if (!plain(event) || !text(event.eventId, 200) || scopeKeys.some(key => event[key] !== scope[key]) ||
        events.has(event.eventId)) fail('TASK_HOST_PRIOR_EVENT_INVALID');
    events.set(event.eventId, freeze(data(event)));
  }

  async function read() {
    const snapshot = await provider.read();
    const state = taskApi.validateTaskStore(snapshot.state, { ownerScope: scope.ownerScope });
    if (state.ownerScope !== scope.ownerScope || !state.tasks?.[scope.taskId]) fail('TASK_HOST_EXISTING_TASK_REQUIRED');
    return { fileId: snapshot.fileId, version: snapshot.version, state };
  }
  function boundTask(snapshot, active = true) {
    const task = snapshot.state.tasks[scope.taskId];
    if (!task || task.ownerScope !== scope.ownerScope ||
        (active && (task.threadId !== scope.threadId || snapshot.state.activeByThread[scope.threadId] !== scope.taskId)))
      fail('TASK_HOST_CURRENT_TASK_MISMATCH');
    return task;
  }
  function managementInput(extra = {}) {
    return { ownerScope: scope.ownerScope, threadId: scope.threadId, sourceRef: scope.sourceRef,
      ...(visibility === undefined ? {} : { available: data(visibility) }),
      ...extra };
  }
  function assertMutationBinding(snapshot, type) {
    if (!binding) fail('TASK_HOST_TASK_BINDING_REQUIRED');
    const task = boundTask(snapshot, type !== 'ACTIVATE');
    const starts = Object.values(snapshot.state.receipts).filter(row => row.type === 'START' && row.taskId === scope.taskId);
    if (starts.length !== 1 || starts[0].threadId !== task.originThreadId || starts[0].at !== task.createdAt ||
        starts[0].fingerprint !== binding.startFingerprint) fail('TASK_HOST_START_CHANGED');
    if (task.conditionRevision !== binding.conditionRevision) fail('TASK_HOST_CONDITIONS_CHANGED');
    if (task.mode !== binding.mode) fail('TASK_HOST_MODE_CHANGED');
    const stop = taskApi.selectedTaskStop(snapshot.state, scope.taskId);
    if (!stop || !Number.isSafeInteger(stop.epoch) || stop.epoch < 0) fail('TASK_HOST_STOP_STATE_INVALID');
    if (stop.epoch !== binding.stopEpoch) fail('TASK_HOST_STOP_EPOCH_CHANGED');
    if (stop.stopRef !== null && type !== 'RESUME') fail('TASK_HOST_TASK_STOPPED');
    // A newly bound old source must not borrow another request's RESUME. The
    // one exception is the original manager's explicit RESUME event itself.
    if (stop.epoch > 0 && type !== 'RESUME' && !Object.values(snapshot.state.receipts).some(row =>
      row.taskId === scope.taskId && row.threadId === scope.threadId && row.sourceRef === scope.sourceRef &&
      row.revision >= stop.epoch && row.type !== 'STOP_SELECTED')) fail('TASK_HOST_SOURCE_AFTER_STOP_REQUIRED');
    return task;
  }
  async function projection(snapshot, input = {}) {
    fields(input, ['limit', 'selectedTaskId']);
    const limit = input.limit ?? 10;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) fail('TASK_HOST_LIMIT_INVALID');
    const view = await dispatch({ op: 'manager.view', state: data(snapshot.state),
      input: managementInput({ limit, ...(registry === undefined ? {} : { operationsRegistry: data(registry) }) }) },
    { managementState: data(snapshot.state) });
    if (view?.schema !== 'jh.assistant-management-view.v1' || view.scope?.ownerScope !== scope.ownerScope ||
        view.scope?.threadId !== scope.threadId || view.scope?.taskRevision !== snapshot.state.revision ||
        ['authorizesExecution', 'dispatchesTools', 'stateChanged', 'persistentStateChanged'].some(key => view[key] !== false))
      fail('TASK_HOST_VIEW_MISMATCH');
    const selected = input.selectedTaskId ?? scope.taskId;
    if (!text(selected, 200) || !snapshot.state.tasks[selected]) fail('TASK_HOST_SELECTED_TASK_MISSING');
    const observedAt = timestamp(clock());
    const request = {
      view: data(view),
      source: {
        ref: projectionSource.ref ?? `https://chatgpt.com/library?file_id=${encodeURIComponent(snapshot.fileId)}&account_id=personal`,
        label: projectionSource.label ?? '기존 JH 작업 원장',
        ownerScope: scope.ownerScope, threadId: scope.threadId,
        storeRevision: snapshot.state.revision, recordedAt: snapshot.state.updatedAt,
        observedAt, externalResultsCheckedAt: projectionSource.externalResultsCheckedAt ?? null,
        latestStoreRevision: snapshot.state.revision, latestObservedAt: observedAt,
      },
      ...(view.tasks.some(task => task.id === selected) ? { selectedTaskId: selected } : {}),
    };
    return { view: data(view), source: request.source, requestEnvelope: createTaskViewEnvelope(request),
      displayed: false, selectionPersisted: false, dispatchesTools: false };
  }
  function summary(snapshot) {
    return { fileId: snapshot.fileId, version: snapshot.version, revision: snapshot.state.revision };
  }
  function base(status, snapshot) {
    return { schema: CHATGPT_TASK_HOST_SCHEMA, status, snapshot: summary(snapshot),
      binding: { ...scope, kind: 'host_supplied_reference', provesPlatformAuthentication: false },
      authorizesExecution: false, dispatchesExternalTools: false, workflowComplete: false };
  }
  async function view(input = {}) {
    const snapshot = await read();
    return { ...base('view_ready', snapshot), readOnly: true, writeAttempted: false,
      persistentStateChanged: false, a2ui: await projection(snapshot, data(input)) };
  }
  function eventId(type, payload) {
    return `chatgpt_task_${fingerprint({ scope, type, payload }).slice(0, 48)}`;
  }
  function prepare(snapshot, type, payload) {
    const id = eventId(type, payload);
    const previous = events.get(id);
    if (previous) {
      if (previous.type !== type || !isDeepStrictEqual(previous.payload, payload)) fail('TASK_HOST_EVENT_CHANGED');
      return data(previous);
    }
    // An uncertain write without its original event is inspection-only. In
    // particular do not generate a new timestamp and silently retry it.
    if (uncertain.has(id)) return null;
    const receipt = snapshot.state.receipts[id];
    if (receipt && (receipt.type !== type || receipt.taskId !== scope.taskId ||
        receipt.threadId !== scope.threadId || receipt.sourceRef !== scope.sourceRef)) fail('TASK_HOST_RECEIPT_SCOPE_MISMATCH');
    const event = { eventId: id, expectedRevision: snapshot.state.revision, ...scope,
      at: receipt ? timestamp(receipt.at) : timestamp(clock()), type, payload: data(payload) };
    events.set(id, freeze(data(event)));
    return event;
  }
  async function continuation(snapshot, intent, excludedCapabilities) {
    const input = managementInput({ intent: { ...data(intent), taskId: scope.taskId },
      ...(excludedCapabilities === undefined ? {} : { excludedCapabilities: data(excludedCapabilities) }) });
    return dispatch({ op: 'manager.continue', state: data(snapshot.state), input }, { managementState: data(snapshot.state) });
  }
  async function appliedResult(snapshot, event, persistence) {
    if (!persistence || typeof persistence.verified !== 'boolean') fail('TASK_HOST_PROVIDER_RESULT_INVALID');
    const current = persistence.state ? { fileId: persistence.fileId, version: persistence.version,
      state: taskApi.validateTaskStore(persistence.state, { ownerScope: scope.ownerScope }) } : await read();
    const metadata = { ...persistence }; delete metadata.state;
    const status = persistence.verified ? (persistence.status === 'already_applied' ? 'event_already_recorded'
      : event.type === 'CHECKPOINT' ? 'progress_saved' : 'transition_saved') : 'inspect_event_required';
    const result = { ...base(status, current), event: data(event), persistence: data(metadata),
      readOnly: false, writeAttempted: persistence.writeAttempted === true,
      persistentStateChanged: persistence.verified && persistence.status === 'applied',
      selectionPersisted: persistence.verified && event.type === 'SELECT' };
    try { result.a2ui = await projection(current); }
    catch (error) { result.projectionError = { code: safeCode(error) }; }
    // Saved metadata is not an authorization to execute the selected action.
    // Re-plan from the readback; a concurrent stop remains authoritative.
    if (persistence.verified && event.type !== 'CHECKPOINT') {
      result.continuation = data(await continuation(current, { kind: 'continue' }));
    }
    return result;
  }
  async function apply(snapshot, event) {
    if (!writesEnabled) fail('TASK_HOST_PERSISTENCE_BINDING_REQUIRED');
    if (!snapshot.state.receipts[event.eventId] && event.expectedRevision !== snapshot.state.revision)
      fail('TASK_HOST_SOURCE_CHANGED');
    if (!snapshot.state.receipts[event.eventId]) assertMutationBinding(snapshot, event.type);
    await onPreparedEvent({ event: data(event), base: summary(snapshot),
      previouslyRecorded: Boolean(snapshot.state.receipts[event.eventId]) });
    const result = await provider.apply(data(event));
    if (result?.verified === false) uncertain.add(event.eventId);
    return appliedResult(snapshot, event, result);
  }
  async function inspectEvent(id) {
    if (!text(id, 200)) fail('TASK_HOST_EVENT_ID_REQUIRED');
    const inspected = await provider.inspectEvent(id);
    const snapshot = inspected.state ? { fileId: inspected.fileId, version: inspected.version,
      state: taskApi.validateTaskStore(inspected.state, { ownerScope: scope.ownerScope }) } : await read();
    const metadata = { ...inspected }; delete metadata.state;
    return { ...base('event_inspected', snapshot), inspection: data(metadata), readOnly: true,
      writeAttempted: false, persistentStateChanged: false, a2ui: await projection(snapshot) };
  }
  function progressPayload(raw) {
    const payload = data(raw);
    fields(payload, ['currentStep', 'nextStep', 'completedSteps', 'status']);
    if (!Object.keys(payload).length) fail('TASK_HOST_PROGRESS_EMPTY');
    if (payload.status !== undefined && !['active', 'verifying'].includes(payload.status))
      fail('TASK_HOST_PROGRESS_STATUS_INVALID');
    if (payload.completedSteps !== undefined) {
      if (!Array.isArray(payload.completedSteps)) fail('TASK_HOST_EVIDENCE_INVALID');
      for (const step of payload.completedSteps) {
        fields(step, ['id', 'label', 'evidenceRefs'], ['id', 'evidenceRefs']);
        if (!Array.isArray(step.evidenceRefs) || !step.evidenceRefs.length ||
            step.evidenceRefs.some(ref => !evidenceRefs.has(ref))) fail('TASK_HOST_UNVERIFIED_EVIDENCE');
      }
    }
    return payload;
  }
  async function recordProgress(raw) {
    if (!writesEnabled) fail('TASK_HOST_PERSISTENCE_BINDING_REQUIRED');
    const payload = progressPayload(raw);
    const snapshot = await read();
    const id = eventId('CHECKPOINT', payload);
    // Replayed/uncertain attempts are inspected even after a task has stopped.
    // No CHECKPOINT may resume it or clear its current menu.
    if (uncertain.has(id)) return inspectEvent(id);
    const existing = snapshot.state.receipts[id];
    if (!existing) {
      const task = assertMutationBinding(snapshot, 'CHECKPOINT');
      if (['completed', 'canceled'].includes(task.status)) fail('TASK_HOST_TASK_CLOSED');
      if (task.status === 'paused' || taskApi.selectedTaskStop(snapshot.state, scope.taskId).stopRef)
        fail('TASK_HOST_TASK_STOPPED');
      if (task.menu !== null) fail('TASK_HOST_CURRENT_MENU_RETAINED');
      if (Object.values(task.effects).some(effect => ['pending', 'unknown'].includes(effect.status)))
        fail('TASK_HOST_RESULT_INSPECTION_REQUIRED');
    }
    const event = prepare(snapshot, 'CHECKPOINT', payload);
    return event ? apply(snapshot, event) : inspectEvent(id);
  }
  // Only the original task menu can be numbered. Management list numbers
  // belong to a different surface and must never be converted into SELECT.
  function currentMenu(snapshot) {
    const task = boundTask(snapshot);
    const menu = task.menu;
    if (!menu || task.status !== 'awaiting_user' || menu.threadId !== scope.threadId ||
        taskApi.selectedTaskStop(snapshot.state, task.id).stopRef !== null ||
        Object.values(task.effects).some(e => ['unknown', 'pending'].includes(e.status))) return null;
    return { schema: 'jh.task-numbered-menu.v1', ...summary(snapshot),
      ownerScope: scope.ownerScope, threadId: scope.threadId, taskId: task.id,
      conditionRevision: task.conditionRevision, mode: task.mode, menuId: menu.id,
      digest: fingerprint(menu), options: menu.choices.map(({label}, i) => ({number: i + 1, label})) };
  }
  async function menuView(input) {
    fields(input, []);
    const snapshot = await read();
    const menu = currentMenu(snapshot);
    return { ...base(menu ? 'menu_ready' : 'no_actionable_menu', snapshot), menu,
      readOnly: true, writeAttempted: false, persistentStateChanged: false };
  }
  // Only a fresh current MENU can produce a choices envelope. No implicit
  // defaults, task-list numbers or newly invented business tasks.
  function choiceRequest(snapshot, task) {
    return {domain:task.lead,source:{
      ref:'https://chatgpt.com/library?file_id='+encodeURIComponent(snapshot.fileId)+'&account_id=personal',
      label:projectionSource.label??'JH 업무 원장',ownerScope:scope.ownerScope,
      threadId:scope.threadId,activeTaskId:task.id,storeRevision:snapshot.state.revision,
      recordedAt:snapshot.state.updatedAt,observedAt:timestamp(clock())},
      task:{id:task.id,label:task.label,lead:task.lead,threadId:task.threadId,status:task.status,
        mode:task.mode,conditionRevision:task.conditionRevision,menu:data(task.menu),pendingEffectIds:[]}};
  }
  async function resumeView(input) {
    fields(input,[]);
    const snapshot=await read(), task=boundTask(snapshot), menu=currentMenu(snapshot);
    const pending=Object.values(task.effects).some(e=>['unknown','pending'].includes(e.status));
    const stopped=taskApi.selectedTaskStop(snapshot.state,task.id).stopRef!==null;
    const route=stopped?'stopped':pending?'inspect_result':menu?
      (['food','shopping','reservation'].includes(task.lead)?'choices':'numbered_menu'):
      task.status==='active'?'current_step':task.status;
    const steps=task.completedSteps.slice(-5).reverse().map(s=>({
      id:s.id,label:s.label,evidenceRefs:[...new Set(s.evidenceRefs.filter(ref=>
        /^https:\/\/chatgpt\.com\/library\?file_id=libfile_[A-Za-z0-9_-]+&account_id=personal$/.test(ref)||
        /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:pull\/\d+|commit\/[0-9a-f]{40})$/.test(ref)))]}));
    return {...base('resume_view',snapshot),route,menu,readOnly:true,writeAttempted:false,
      persistentStateChanged:false,currentStep:task.currentStep,nextStep:task.nextStep,
      conditionRevision:task.conditionRevision,recentSteps:steps,requiresReview:task.reviewStepIds,
      ...(route==='choices'?{choicesRequest:choiceRequest(snapshot,task)}:{})};
  }
  async function chooseConfirmed(input) {
    fields(input,[]);
    if(!priorMenu || !confirmedSelection || typeof resolveChoice!=='function')
      fail('TASK_HOST_CONFIRMED_SELECTION_REQUIRED');
    const snapshot=await read(), menu=currentMenu(snapshot),task=boundTask(snapshot);
    if(!menu || !isDeepStrictEqual(menu,priorMenu)||!['food','shopping','reservation'].includes(task.lead))
      fail('TASK_HOST_MENU_CHANGED');
    const selection=data(confirmedSelection);
    const index=task.menu.choices.findIndex(c=>c.id===selection.choiceId);
    if(index<0 || selection.workflow?.storeRevision!==menu.revision ||
       selection.workflow.taskId!==task.id || selection.workflow.menuId!==menu.menuId ||
       selection.workflow.threadId!==scope.threadId || selection.workflow.conditionRevision!==menu.conditionRevision)
      fail('TASK_HOST_MENU_CHANGED');
    const response=await resolveChoice({request:choiceRequest(snapshot,task),selection:data(selection)});
    const verified='selection_checked_against_supplied_snapshot';
    if(response?.status!==verified || response.readOnly!==true || response.writesState!==false ||
        response.dispatchesTools!==false || response.authorizesExecution!==false ||
        response.resolution?.status!==verified) fail('TASK_HOST_RESOLUTION_REQUIRED');
    const {resolverInput,status,...resolved}=response.resolution;
    const expected={taskId:task.id,threadId:scope.threadId,menuId:menu.menuId,choiceId:selection.choiceId};
    if(!isDeepStrictEqual(resolverInput,expected))fail('TASK_HOST_RESOLUTION_MISMATCH');
    const original=taskApi.resolveMenuSelection(snapshot.state,expected);
    if(!isDeepStrictEqual(original,resolved)||original.requiresResultInspection!==false||
        original.nextAction!=='host_review'||original.authorizesExecution!==false||
        original.externalExecutionAllowed!==false)fail('TASK_HOST_RESOLUTION_MISMATCH');
    // Re-read after awaiting the authenticated resolver. The original reducer,
    // journal, version guard and readback remain the only persistence path.
    return chooseNumber({number:index+1});
  }
  async function chooseNumber(input) {
    fields(input, ['number'], ['number']);
    if (!priorMenu || !Number.isSafeInteger(input.number) || input.number < 1)
      fail('TASK_HOST_DISPLAYED_CHOICE_REQUIRED');
    const snapshot = await read();
    const current = currentMenu(snapshot);
    if (!current || !isDeepStrictEqual(current, priorMenu)) fail('TASK_HOST_MENU_CHANGED');
    const choice = boundTask(snapshot).menu.choices[input.number - 1];
    if (!choice) fail('TASK_HOST_CHOICE_OUT_OF_RANGE');
    return continueTask({ intent: { kind: 'select', taskId: scope.taskId, explicit: true,
      menuId: current.menuId, conditionRevision: current.conditionRevision, choiceId: choice.id } }, snapshot);
  }
  async function continueTask(raw = {}, pinned) {
    const input = data(raw);
    fields(input, ['intent', 'excludedCapabilities']);
    const intent = input.intent ?? { kind: 'continue' };
    fields(intent, ['kind', 'taskId', 'explicit', 'conditionRevision', 'menuId', 'choiceId'], ['kind']);
    if (intent.taskId !== undefined && intent.taskId !== scope.taskId) fail('TASK_HOST_SCOPE_OVERRIDE');
    const snapshot = pinned ?? await read();
    // A successfully consumed menu is absent on an exact retry. Recover the
    // original SELECT receipt before asking the original manager to resolve a
    // new live selection. Changed menu/choice data produces a different ID and
    // still takes the normal original-manager validation path.
    if (intent.kind === 'select' && text(intent.menuId, 200) && text(intent.choiceId, 200)) {
      const payload = { menuId: intent.menuId, choiceId: intent.choiceId };
      const id = eventId('SELECT', payload);
      if (uncertain.has(id)) return inspectEvent(id);
      if (snapshot.state.receipts[id]) {
        if (!writesEnabled) return inspectEvent(id);
        const event = prepare(snapshot, 'SELECT', payload);
        return event ? apply(snapshot, event) : inspectEvent(id);
      }
    }
    const plan = await continuation(snapshot, intent, input.excludedCapabilities);
    if (plan?.ownerScope !== scope.ownerScope || plan?.threadId !== scope.threadId ||
        plan?.sourceRef !== scope.sourceRef || plan?.schema !== 'jh.assistant-continuation.v1')
      fail('TASK_HOST_CONTINUATION_MISMATCH');
    if (!plan.eventDraft) return { ...base('continuation_observed', snapshot), continuation: data(plan),
      readOnly: true, writeAttempted: false, persistentStateChanged: false, a2ui: await projection(snapshot) };
    const draft = plan.eventDraft;
    if (pinned && (draft.type !== 'SELECT' || draft.payload?.menuId !== intent.menuId ||
        draft.payload?.choiceId !== intent.choiceId)) fail('TASK_HOST_DRAFT_MISMATCH');
    if (!['SELECT', 'ACTIVATE', 'RESUME'].includes(draft.type) ||
        scopeKeys.some(key => draft[key] !== scope[key]) || draft.expectedRevision !== snapshot.state.revision ||
        plan.preconditions?.storeRevision !== snapshot.state.revision ||
        plan.preconditions?.conditionRevision !== boundTask(snapshot, false).conditionRevision ||
        plan.requiresResultInspection) fail('TASK_HOST_DRAFT_MISMATCH');
    if (!writesEnabled || !permitted.has(draft.type)) return { ...base(writesEnabled
      ? 'host_transition_binding_required' : 'host_persistence_binding_required', snapshot),
      continuation: data(plan), readOnly: true, writeAttempted: false, persistentStateChanged: false,
      a2ui: await projection(snapshot) };
    assertMutationBinding(snapshot, draft.type);
    const id = eventId(draft.type, draft.payload);
    if (uncertain.has(id)) return inspectEvent(id);
    const event = prepare(snapshot, draft.type, draft.payload);
    return event ? apply(snapshot, event) : inspectEvent(id);
  }
  async function run(raw) {
    const request = data(raw);
    fields(request, ['op', 'input'], ['op']);
    const input = request.input ?? {};
    switch (request.op) {
      case 'resume_view': return resumeView(input);
      case 'choose_confirmed': return chooseConfirmed(input);
      case 'menu_view': return menuView(input);
      case 'choose_number': return chooseNumber(input);
      case 'view': return view(input);
      case 'record_progress': return recordProgress(input);
      case 'continue': return continueTask(input);
      case 'inspect_event': fields(input, ['eventId'], ['eventId']); return inspectEvent(input.eventId);
      default: fail('TASK_HOST_OPERATION_UNSUPPORTED');
    }
  }
  async function reviewAssignment(){
    const snapshot=await read();
    boundTask(snapshot);
    return continuation(snapshot,{kind:'continue'});
  }
  return Object.freeze({ run, view, reviewAssignment, recordProgress, continueTask: raw => continueTask(raw), inspectEvent,
    capabilities: Object.freeze({ createsTask: false, createsMenu: false, createsGoalRun: false,
      executesSelectedAction: false, declaresWorkflowComplete: false, provesPlatformAuthentication: false }) });
}
