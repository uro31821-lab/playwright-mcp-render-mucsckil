import { fingerprint, normalizeGoal } from './model.mjs';

const identityKeys = ['ownerScope', 'threadId', 'goalId'];
const forbidden = new Set(['__proto__', 'prototype', 'constructor']);
const fail = code => { throw Object.assign(new Error(code), { code }); };
const token = value => typeof value === 'string' && value.length <= 128 &&
  /^[A-Za-z0-9][A-Za-z0-9._:@/-]*$/.test(value) && !forbidden.has(value);

function jsonCopy(value) {
  // The model's canonicalizer rejects non-JSON data and accessor properties.
  fingerprint(value);
  return JSON.parse(JSON.stringify(value));
}

function hostContext(trusted, needsGoal = true) {
  if (!trusted || typeof trusted !== 'object' || Array.isArray(trusted)) fail('GOAL_HOST_SCOPE_REQUIRED');
  const context = jsonCopy(trusted);
  const fields = needsGoal ? identityKeys : identityKeys.slice(0, 2);
  if (!fields.every(key => token(context[key]))) fail('GOAL_HOST_SCOPE_REQUIRED');
  return context;
}

function boundGoal(goal, context) {
  if (!goal || identityKeys.some(key => goal[key] !== context[key])) fail('GOAL_HOST_SCOPE_MISMATCH');
}

function suppliedIdentity(input, context) {
  for (const key of identityKeys) {
    if (Object.hasOwn(input, key) && input[key] !== context[key]) fail('GOAL_HOST_SCOPE_MISMATCH');
  }
}

/** Explicit host entry point. Importing it creates no runtime or external work.
 * Authentication and the trusted context are supplied by the existing host.
 */
export function createGoalHost({ adapter, runtime } = {}) {
  if (!adapter || typeof adapter.prepare !== 'function') fail('GOAL_HOST_ADAPTER_REQUIRED');
  if (!runtime || ['create', 'inspect', 'execute', 'resume', 'reconcile']
    .some(name => typeof runtime[name] !== 'function')) fail('GOAL_HOST_RUNTIME_REQUIRED');

  async function existing(context) {
    const report = await runtime.inspect(context.ownerScope, context.goalId);
    boundGoal(report?.run?.goal, context);
    return report;
  }

  async function start(input, trusted) {
    const request = jsonCopy(input);
    if (!request || typeof request !== 'object' || Array.isArray(request) ||
      !['direct', 'goal'].includes(request.mode)) fail('GOAL_HOST_INPUT_INVALID');
    const context = hostContext(trusted, request.mode === 'goal');
    suppliedIdentity(request, context);
    if (request.mode === 'direct') {
      const prepared = await adapter.prepare(request, context);
      if (prepared?.mode !== 'direct' || prepared.goal !== null || prepared.executionStarted !== false ||
        prepared.backgroundScheduled !== false) fail('GOAL_HOST_DIRECT_RESULT_INVALID');
      return prepared;
    }
    // Duplicate starts are not resumptions. Check before invoking the planner;
    // the store's atomic create also handles two simultaneous first starts.
    let previous = null;
    try { previous = await existing(context); }
    catch (cause) { if (cause?.code !== 'GOAL_NOT_FOUND') throw cause; }
    if (previous) fail('GOAL_ALREADY_EXISTS');
    const prepared = await adapter.prepare(request, context);
    if (prepared?.mode !== 'goal') fail('GOAL_HOST_PLAN_INVALID');
    const goal = normalizeGoal(prepared.goal);
    boundGoal(goal, context);
    if (fingerprint(goal.allowedActions) !== fingerprint(context.allowedActions)) {
      fail('GOAL_HOST_ACTION_SCOPE_MISMATCH');
    }
    const created = await runtime.create(goal);
    boundGoal(created?.goal, context);
    return runtime.execute(context.ownerScope, context.goalId);
  }

  async function status(trusted) {
    return existing(hostContext(trusted));
  }

  async function continueRun(trusted) {
    const context = hostContext(trusted);
    await existing(context);
    return runtime.execute(context.ownerScope, context.goalId);
  }

  async function resume(changes, trusted) {
    const context = hostContext(trusted);
    const updates = jsonCopy(changes);
    if (!updates || typeof updates !== 'object' || Array.isArray(updates)) fail('GOAL_HOST_RESUME_INVALID');
    suppliedIdentity(updates, context);
    if (Object.keys(updates).some(key => !['updates', 'allowedActions', 'authorizationRef'].includes(key))) {
      fail('GOAL_HOST_RESUME_INVALID');
    }
    await existing(context);
    if (Object.hasOwn(updates, 'allowedActions') &&
      (!Array.isArray(context.allowedActions) || fingerprint(updates.allowedActions) !== fingerprint(context.allowedActions))) {
      fail('GOAL_HOST_ACTION_SCOPE_MISMATCH');
    }
    if (Object.hasOwn(updates, 'authorizationRef') && updates.authorizationRef !== context.authorizationRef) {
      fail('GOAL_HOST_AUTHORIZATION_MISMATCH');
    }
    if (context.authorizationRef !== undefined) updates.authorizationRef = context.authorizationRef;
    return runtime.resume(context.ownerScope, context.goalId, updates);
  }

  async function reconcile(taskId, trusted) {
    const context = hostContext(trusted);
    if (!token(taskId)) fail('GOAL_HOST_TASK_ID_INVALID');
    await existing(context);
    return runtime.reconcile(context.ownerScope, context.goalId, taskId);
  }

  return Object.freeze({ start, continue: continueRun, status, resume, reconcile });
}
