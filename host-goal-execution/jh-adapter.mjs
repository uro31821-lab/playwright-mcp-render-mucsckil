/** Opt-in host adapters. No server registration, authentication, background
 * work, new memory store, or external connection is created on import.
 *
 * The authenticated host owns every `trusted`/`context` argument and supplies
 * existing capabilities. Returned-to-model receipts are not independent
 * verification. Protected action results are returned without promotion; a
 * runtime handler must preserve their unconfirmed/unknown status when it maps
 * them into a task result.
 */
import { createHash } from 'node:crypto';
import { normalizeGoal } from './model.mjs';
import { contextWithJH, parseRequest } from '../host-ebiseo-assist/context.mjs';
import { roleCatalog } from '../jh-server/owner-setup/ordinary-peer/role-catalog.mjs';
import {
  runProtectedJHAction, reconcileProtectedJHAction
} from '../jh-server/owner-setup/deployment/jh-result-verification/jh-integration-adapter.mjs';

const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const forbidden = new Set(['__proto__', 'prototype', 'constructor']);
const peerBases = new Set(['conversation_material', 'published_role_work', 'authorized_tool_result', 'unavailable']);
const identityFields = ['ownerScope', 'threadId', 'goalId', 'taskId'];
const protectedIdentityFields = [...identityFields, 'workflowId', 'stepId', 'action'];
const fail = code => { throw Object.assign(new Error(code), { code }); };
const requireCondition = (value, code = 'JH_GOAL_ADAPTER_INPUT_INVALID') => { if (!value) fail(code); };
const text = (value, maximum = 240) => typeof value === 'string' && value.trim().length > 0 &&
  Array.from(value).length <= maximum && !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(value);
const token = value => text(value, 128) && /^[A-Za-z0-9][A-Za-z0-9._:@/-]*$/.test(value) && !forbidden.has(value);

// JSON data only: do not invoke getters supplied as planner or request data.
function json(value, depth = 0, budget = { nodes: 0 }) {
  requireCondition(depth <= 24 && ++budget.nodes <= 100000);
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') { requireCondition(Number.isFinite(value)); return value; }
  requireCondition(value && typeof value === 'object');
  const array = Array.isArray(value), proto = Object.getPrototypeOf(value);
  requireCondition(array ? proto === Array.prototype : proto === Object.prototype || proto === null);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  requireCondition(Reflect.ownKeys(descriptors).every(key => typeof key === 'string'));
  if (array) {
    requireCondition(value.length <= 10000 && Object.keys(descriptors).length === value.length + 1);
    return Array.from({ length: value.length }, (_, index) => {
      const d = descriptors[index];
      requireCondition(d && own(d, 'value') && d.enumerable);
      return json(d.value, depth + 1, budget);
    });
  }
  const copy = {};
  for (const [key, d] of Object.entries(descriptors)) {
    requireCondition(!forbidden.has(key) && own(d, 'value') && d.enumerable);
    copy[key] = json(d.value, depth + 1, budget);
  }
  return copy;
}
function frozen(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(frozen);
    Object.freeze(value);
  }
  return value;
}
function canonical(value) {
  return Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
}
const digest = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
function identity(context, needsGoal = true, needsTask = true) {
  requireCondition(context && typeof context === 'object', 'JH_GOAL_HOST_SCOPE_REQUIRED');
  const fields = ['ownerScope', 'threadId', ...(needsGoal ? ['goalId'] : []), ...(needsTask ? ['taskId'] : [])];
  requireCondition(fields.every(key => token(context[key])), 'JH_GOAL_HOST_SCOPE_REQUIRED');
  return Object.fromEntries(fields.map(key => [key, context[key]]));
}
function matchSuppliedIdentity(input, trusted) {
  for (const key of identityFields) if (own(input, key) && input[key] !== trusted[key]) {
    fail('JH_GOAL_SCOPE_MISMATCH');
  }
}
function scoped(input, trusted, needsTask = true) {
  const selected = trusted ?? input?.context;
  const result = identity(selected, true, needsTask);
  if (input?.context && trusted) matchSuppliedIdentity(input.context, result);
  if (input) matchSuppliedIdentity(input, result);
  return result;
}
function requireFunction(value, code) { requireCondition(typeof value === 'function', code); return value; }

export function protectedGoalBinding(context) {
  const bound = identity(context);
  return { workflowId: 'jh-goal:' + digest({ ownerScope: bound.ownerScope, threadId: bound.threadId, goalId: bound.goalId }),
    stepId: 'task:' + bound.taskId };
}

/**
 * planner receives {request,constraints,allowedActions,identity,context,roles}
 * and may return only {tasks,criteria}. readStates receives a validated existing
 * Ebiseo envelope. No adapter operation claims that a goal run has been started.
 */
export function createJHGoalAdapter({ planner, answerDirect, readStates, runtimes,
  peerService, session, guard, clock = Date.now, maxPendingPeers = 128 } = {}) {
  requireCondition(typeof clock === 'function' && Number.isInteger(maxPendingPeers) &&
    maxPendingPeers >= 1 && maxPendingPeers <= 1024);
  const pending = new Map(), completed = new Map();

  async function readContext(input, trusted) {
    const host = identity(trusted, false, false);
    const supplied = json(input);
    matchSuppliedIdentity(supplied, { ...host, taskId: trusted.taskId, goalId: supplied.goalId });
    if (own(trusted, 'memoryGoalId') && (supplied.goalId ?? null) !== (trusted.memoryGoalId ?? null)) {
      fail('JH_GOAL_SCOPE_MISMATCH');
    }
    if (supplied.scope && digest(supplied.scope) !== digest(trusted.scope)) fail('JH_GOAL_SCOPE_MISMATCH');
    if (supplied.at && supplied.at !== trusted.at) fail('JH_GOAL_SCOPE_MISMATCH');
    const request = { ...supplied, ...host, scope: json(trusted.scope), at: trusted.at };
    // Validate every required existing field, including taskId and invocation's
    // real sourceRef, before reading any private state.
    const parsed = parseRequest(request);
    if (trusted.taskId != null && parsed.taskId !== trusted.taskId) fail('JH_GOAL_SCOPE_MISMATCH');
    if (!parsed.active) return contextWithJH(null, request, null);
    const states = await requireFunction(readStates, 'JH_GOAL_CONTEXT_READER_REQUIRED')(frozen(json(request)));
    return contextWithJH(states, request, runtimes);
  }

  async function prepare(input, trusted) {
    const host = identity(trusted, false, false), request = json(input);
    matchSuppliedIdentity(request, trusted);
    requireCondition(['direct', 'goal'].includes(request.mode) && text(request.request, 12000));
    if (request.mode === 'direct') {
      const answer = await requireFunction(answerDirect, 'JH_GOAL_DIRECT_HANDLER_REQUIRED')(
        frozen({ request: request.request, ...host }));
      return { mode: 'direct', answer: json(answer), goal: null, executionStarted: false, backgroundScheduled: false };
    }
    const bound = identity(trusted, true, false);
    requireCondition(Array.isArray(trusted.allowedActions) && trusted.allowedActions.length <= 128 &&
      trusted.allowedActions.every(token), 'JH_GOAL_ALLOWED_ACTIONS_REQUIRED');
    const allowedActions = [...trusted.allowedActions];
    const constraints = request.constraints === undefined ? [] : json(request.constraints);
    requireCondition(Array.isArray(constraints));
    let context = null;
    if (readStates) context = await readContext({ taskId: trusted.taskId,
      invocation: trusted.invocation, goalId: trusted.memoryGoalId ?? null }, trusted);
    const candidate = json(await requireFunction(planner, 'JH_GOAL_PLANNER_REQUIRED')(frozen({
      request: request.request, constraints: json(constraints), allowedActions: [...allowedActions],
      identity: { ...bound }, context: json(context), roles: [...roleCatalog.keys()]
    })));
    requireCondition(candidate && typeof candidate === 'object' && !Array.isArray(candidate), 'JH_GOAL_PLAN_INVALID');
    requireCondition(Object.keys(candidate).every(key => ['tasks', 'criteria'].includes(key)), 'JH_GOAL_PLANNER_SCOPE_EXPANSION');
    const goal = normalizeGoal({ ...bound, request: request.request, constraints,
      allowedActions, tasks: candidate.tasks, criteria: candidate.criteria });
    return { mode: 'goal', goal, context, executionStarted: false, backgroundScheduled: false };
  }

  function currentSession(context, expected = null) {
    const claims = requireFunction(session, 'JH_GOAL_PEER_SESSION_REQUIRED')();
    requireCondition(claims && claims.owner === context.ownerScope && text(claims.aud, 2048), 'JH_GOAL_PEER_OWNER_MISMATCH');
    const binding = digest({ owner: claims.owner, aud: claims.aud, client: claims.client ?? null, resource: claims.resource ?? null });
    requireCondition(expected === null || expected === binding, 'JH_GOAL_PEER_SESSION_CHANGED');
    return { claims, binding };
  }
  function expirePending() {
    for (const [ref, row] of pending) if (row.expiresAt <= clock()) pending.delete(ref);
  }
  function peerResult(raw, actor, requester) {
    requireCondition(!raw?.isError, 'JH_GOAL_PEER_REJECTED');
    const source = raw?.structuredContent;
    requireCondition(source && ['awaiting_role_work', 'returned_to_model'].includes(source.status) &&
      source.actor === actor && (source.requester === requester || source.requester === undefined) &&
      text(source.requestRef, 160), 'JH_GOAL_PEER_RESULT_INVALID');
    // A whitelist deliberately drops raw MCP content: awaiting_role_work's
    // content may itself contain JSON with the internal returnToken.
    const result = {};
    for (const key of ['status', 'scope', 'requestRef', 'replyRef', 'actor', 'requester', 'origin', 'basis',
      'availability', 'text', 'sourceRef', 'operation', 'skill', 'capability', 'expiresAt',
      'peerWorkVerifiedExternally', 'originalQuestionVerified', 'finalDisplayVerified']) {
      if (source[key] !== undefined) result[key] = json(source[key]);
    }
    if (source.status === 'returned_to_model') requireCondition(text(source.replyRef, 160), 'JH_GOAL_PEER_RESULT_INVALID');
    return result;
  }

  async function askPeer(input, trusted) {
    const context = scoped(input, trusted), args = json(input);
    requireFunction(peerService?.ask, 'JH_GOAL_PEER_SERVICE_REQUIRED');
    requireCondition(roleCatalog.has(args.actor) && roleCatalog.has(args.requester) && args.actor !== args.requester,
      'JH_GOAL_PEER_ROLE_INVALID');
    requireCondition(text(args.question, 2200) && text(args.purpose, 240), 'JH_GOAL_PEER_INPUT_INVALID');
    if (args.retryKey !== undefined) requireCondition(typeof args.retryKey === 'string' &&
      /^[A-Za-z0-9_-]{16,96}$/.test(args.retryKey), 'JH_GOAL_PEER_INPUT_INVALID');
    expirePending();
    const before = currentSession(context), scopeHash = digest(context);
    // Keep caller retry identity, namespaced by owner/thread/goal/task; changing
    // the question under an existing caller key still reaches upstream's guard.
    const request = { actor: args.actor, requester: args.requester, question: args.question, purpose: args.purpose,
      retryKey: digest({ scope: context, key: args.retryKey ?? 'default' }),
      ...(own(args, 'workInput') ? { workInput: args.workInput } : {}) };
    requireCondition(pending.size < maxPendingPeers ||
      [...pending.values()].some(row => row.requestKey === request.retryKey), 'JH_GOAL_PEER_CAPACITY');
    const raw = await peerService.ask(request, () => currentSession(context, before.binding).claims);
    currentSession(context, before.binding);
    const result = peerResult(raw, args.actor, args.requester);
    if (result.status === 'awaiting_role_work') {
      const secret = raw.structuredContent.returnToken, expiresAt = Date.parse(result.expiresAt);
      requireCondition(typeof secret === 'string' && /^[a-f0-9]{64}$/.test(secret) && Number.isFinite(expiresAt) &&
        expiresAt > clock(), 'JH_GOAL_PEER_RESULT_INVALID');
      const previous = pending.get(result.requestRef);
      requireCondition(!previous || previous.scopeHash === scopeHash && previous.sessionBinding === before.binding,
        'JH_GOAL_SCOPE_MISMATCH');
      pending.set(result.requestRef, { scopeHash, sessionBinding: before.binding, actor: args.actor,
        requester: args.requester, token: secret, expiresAt, requestKey: request.retryKey });
    }
    return result;
  }

  async function returnPeer(input, trusted) {
    const context = scoped(input, trusted), args = json(input);
    requireCondition(!own(args, 'returnToken'), 'JH_GOAL_PEER_TOKEN_NOT_PUBLIC');
    requireFunction(peerService?.accept, 'JH_GOAL_PEER_SERVICE_REQUIRED');
    requireCondition(text(args.requestRef, 160) && peerBases.has(args.basis) && text(args.text, 512) &&
      (args.sourceRef === undefined || text(args.sourceRef, 192)) &&
      (args.basis !== 'authorized_tool_result' || text(args.sourceRef, 192)), 'JH_GOAL_PEER_INPUT_INVALID');
    expirePending();
    const before = currentSession(context), scopeHash = digest(context);
    const answer = { basis: args.basis, text: args.text, ...(own(args, 'sourceRef') ? { sourceRef: args.sourceRef } : {}) };
    const replyHash = digest(answer), old = completed.get(args.requestRef);
    if (old) {
      requireCondition(old.scopeHash === scopeHash && old.sessionBinding === before.binding && old.replyHash === replyHash,
        'JH_GOAL_PEER_RETRY_MISMATCH');
      for (const key of ['actor', 'requester']) if (args[key] !== undefined && args[key] !== old.result[key]) {
        fail('JH_GOAL_SCOPE_MISMATCH');
      }
      return json(old.result);
    }
    const row = pending.get(args.requestRef);
    requireCondition(row, 'JH_GOAL_PEER_HANDOFF_REQUIRED');
    requireCondition(row.scopeHash === scopeHash && row.sessionBinding === before.binding, 'JH_GOAL_SCOPE_MISMATCH');
    for (const key of ['actor', 'requester']) if (args[key] !== undefined && args[key] !== row[key]) fail('JH_GOAL_SCOPE_MISMATCH');
    const raw = await peerService.accept({ requestRef: args.requestRef, actor: row.actor, requester: row.requester,
      returnToken: row.token, ...answer }, () => currentSession(context, before.binding).claims);
    currentSession(context, before.binding);
    const result = peerResult(raw, row.actor, row.requester);
    requireCondition(result.status === 'returned_to_model', 'JH_GOAL_PEER_RESULT_INVALID');
    pending.delete(args.requestRef);
    if (completed.size >= maxPendingPeers) completed.delete(completed.keys().next().value);
    completed.set(args.requestRef, { scopeHash, sessionBinding: before.binding, replyHash, result });
    return json(result);
  }

  function protectedInput(input, trusted) {
    const context = scoped(input, trusted);
    requireCondition(guard && typeof guard.execute === 'function' && typeof guard.reconcile === 'function',
      'JH_GOAL_RESULT_GUARD_REQUIRED');
    requireCondition(!own(input, 'workflowId') && !own(input, 'stepId') && !own(input, 'guard'), 'JH_GOAL_PROTECTED_BINDING_OVERRIDE');
    requireCondition(token(input.action), 'JH_GOAL_PROTECTED_ACTION_INVALID');
    const suppliedContext = trusted ?? input.context;
    if (suppliedContext.allowedActions !== undefined) requireCondition(Array.isArray(suppliedContext.allowedActions) &&
      suppliedContext.allowedActions.includes(input.action), 'JH_GOAL_ACTION_OUTSIDE_SCOPE');
    const metadata = input.metadata === undefined ? {} : json(input.metadata);
    requireCondition(metadata && !Array.isArray(metadata) && typeof metadata === 'object' &&
      !Object.keys(metadata).some(key => protectedIdentityFields.includes(key)), 'JH_GOAL_PROTECTED_BINDING_OVERRIDE');
    return { context, options: { guard, ...protectedGoalBinding(context), action: input.action,
      payload: input.payload === undefined ? {} : json(input.payload),
      expectedFacts: input.expectedFacts === undefined ? [] : json(input.expectedFacts),
      effect: input.effect === undefined ? { kind: 'NONE' } : json(input.effect), metadata: { ...metadata, ...context } } };
  }
  async function executeProtected(input, trusted) {
    const { options } = protectedInput(input, trusted);
    return runProtectedJHAction({ ...options, dispatchAction: input.dispatchAction,
      beforeDispatch: input.beforeDispatch, readbackAction: input.readbackAction,
      reconcileAction: input.reconcileAction, resultProjector: input.resultProjector });
  }
  async function reconcileProtected(input, trusted) {
    requireCondition(!own(input, 'dispatchAction'), 'JH_GOAL_RECONCILE_CANNOT_DISPATCH');
    const { options } = protectedInput(input, trusted);
    return reconcileProtectedJHAction({ ...options, reconcileAction: input.reconcileAction,
      resultProjector: input.resultProjector });
  }
  return Object.freeze({ prepare, readContext, askPeer, returnPeer, executeProtected, reconcileProtected });
}
