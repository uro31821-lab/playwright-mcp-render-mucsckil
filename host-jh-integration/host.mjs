/** Compose the two merged hosts on one existing JH task. No storage, endpoint,
 * credentials, device session or approval is created here. The owning host
 * supplies its real store, task admission, handlers and independent reviewer. */
import { isDeepStrictEqual } from 'node:util';
import { createGoalHost } from '../host-goal-execution/host.mjs';
import { GoalRuntime } from '../host-goal-execution/runtime.mjs';
import { fingerprint } from '../host-goal-execution/model.mjs';
import { createJHGoalAdapter, protectedGoalBinding } from '../host-goal-execution/jh-adapter.mjs';
import { buildCommandIdentity } from '../jh-server/owner-setup/deployment/jh-result-verification/canonical-command.mjs';
import { createPersonalAssistantHandler } from '../host-personal-assistant/host-adapter.mjs';

const fail = code => { throw Object.assign(new Error(code), { code }); };
const copy = value => { fingerprint(value); return structuredClone(value); };
const required = (value, code) => { if (typeof value !== 'function') fail(code); };
const ref = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/.test(value);
const effectRef = value => typeof value === 'string' && value.length > 0 && value.length <= 200 &&
  value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const protectionKey = 'jhTaskIntegration';

function record(value) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype) fail('JH_INTEGRATION_PROTECTED_REQUEST_INVALID');
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(descriptors).some(key => typeof key !== 'string' ||
      ['__proto__', 'constructor', 'prototype'].includes(key) || !descriptors[key].enumerable ||
      !own(descriptors[key], 'value'))) fail('JH_INTEGRATION_PROTECTED_REQUEST_INVALID');
  return Object.fromEntries(Object.entries(descriptors).map(([key, item]) => [key, item.value]));
}

/** Callback capabilities come only from a trusted host handler. Reconciliation
 * accepts no dispatch/preflight/readback callback, including an undefined one. */
function prepared(value, action, reconciling = false) {
  const outer = record(value);
  if (Object.keys(outer).some(key => !['effectId', 'request'].includes(key)) || !effectRef(outer.effectId))
    fail('JH_INTEGRATION_ORIGINAL_EFFECT_REQUIRED');
  const request = record(outer.request);
  const callbacks = reconciling ? ['reconcileAction', 'resultProjector'] :
    ['dispatchAction', 'readbackAction', 'beforeDispatch', 'reconcileAction', 'resultProjector'];
  if (reconciling && ['dispatchAction', 'beforeDispatch', 'readbackAction'].some(key => own(request, key)))
    fail('JH_INTEGRATION_RECONCILE_CANNOT_DISPATCH');
  if (Object.keys(request).some(key => !['action', 'payload', 'expectedFacts', 'effect', 'metadata', ...callbacks].includes(key)))
    fail('JH_INTEGRATION_PROTECTED_REQUEST_INVALID');
  if (request.action !== action) fail('JH_INTEGRATION_PROTECTED_ACTION_MISMATCH');
  const data = freeze(copy({ action: request.action, payload: request.payload ?? {},
    expectedFacts: request.expectedFacts ?? [], effect: request.effect ?? { kind: 'NONE' },
    metadata: request.metadata ?? {} }));
  if (!data.metadata || typeof data.metadata !== 'object' || Array.isArray(data.metadata) || own(data.metadata, protectionKey))
    fail('JH_INTEGRATION_PROTECTED_BINDING_OVERRIDE');
  for (const key of callbacks) if (own(request, key)) required(request[key], 'JH_INTEGRATION_PROTECTED_CALLBACK_REQUIRED');
  for (const key of reconciling ? ['reconcileAction'] : ['dispatchAction', 'readbackAction'])
    required(request[key], 'JH_INTEGRATION_PROTECTED_CALLBACK_REQUIRED');
  return { effectId: outer.effectId, data,
    callbacks: Object.fromEntries(callbacks.filter(key => own(request, key)).map(key => [key, request[key]])) };
}

function freeze(value) {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}

/** The passed admission is created from the original Tasks API. Its original
 * binding must be restored from run.jhTaskBinding before reopening a run. */
export async function createTaskBoundGoalHost({ admission, trustedGoal, adapter, store,
  handlers = {}, review, withProtectedTaskLease, existingResultGuard, maxConcurrency = 3, maxAttempts = 3,
  clock = () => new Date().toISOString(), readPersonalContext } = {}) {
  required(admission?.check, 'JH_INTEGRATION_TASK_ADMISSION_REQUIRED');
  const binding = freeze(copy(admission.binding));
  const trusted = freeze(copy(trustedGoal));
  if (!['ownerScope', 'threadId', 'taskId'].every(key => ref(binding?.[key])) ||
      !ref(trusted?.goalId) || binding.ownerScope !== trusted.ownerScope ||
      binding.threadId !== trusted.threadId || !Array.isArray(trusted.allowedActions))
    fail('JH_INTEGRATION_SCOPE_MISMATCH');
  if (!store || ['create', 'load', 'save', 'withLease'].some(key => typeof store[key] !== 'function'))
    fail('JH_INTEGRATION_EXISTING_RUN_STORE_REQUIRED');
  required(adapter?.prepare, 'JH_INTEGRATION_EXISTING_ADAPTER_REQUIRED');
  required(review, 'JH_INTEGRATION_INDEPENDENT_REVIEW_REQUIRED');
  if (!handlers || typeof handlers !== 'object' || Array.isArray(handlers))
    fail('JH_INTEGRATION_HANDLERS_REQUIRED');

  const identity = (ownerScope, goalId) => {
    if (ownerScope !== trusted.ownerScope || goalId !== trusted.goalId) fail('JH_INTEGRATION_SCOPE_MISMATCH');
  };
  const checkRun = run => {
    identity(run?.goal?.ownerScope, run?.goal?.goalId);
    if (run.goal.threadId !== trusted.threadId || !isDeepStrictEqual(run.jhTaskBinding, binding))
      fail('JH_INTEGRATION_STORED_TASK_BINDING_MISMATCH');
    return run;
  };
  async function admit(operation, details = {}) {
    const result = await admission.check({ operation, ...details });
    if (result?.ok !== true) fail(result?.reason || 'JH_INTEGRATION_TASK_BLOCKED');
    return result;
  }

  // This is the existing JH protected adapter and durable guard. The host does
  // not initialize a fallback guard or derive proof from handler booleans.
  const protection = createJHGoalAdapter({ guard: existingResultGuard });
  function requireGuard() {
    if (existingResultGuard?.initialized !== true || existingResultGuard.requireSignature !== true ||
        ['execute', 'reconcile'].some(key => typeof existingResultGuard[key] !== 'function') ||
        typeof existingResultGuard.store?.get !== 'function') fail('JH_INTEGRATION_EXISTING_RESULT_GUARD_REQUIRED');
  }
  const protectedContext = args => ({ ownerScope: trusted.ownerScope, threadId: trusted.threadId,
    goalId: trusted.goalId, taskId: args.task.id, allowedActions: [...trusted.allowedActions] });
  function guardIdentity(args, command = {}) {
    const { workflowId, stepId } = protectedGoalBinding(protectedContext(args));
    return buildCommandIdentity({ scope: workflowId, intentId: stepId, command });
  }
  async function originalProtection(args, requiredRecord = false) {
    requireGuard();
    const identity = guardIdentity(args);
    const saved = await existingResultGuard.store.get(identity.dedupeKey);
    if (!saved) {
      if (requiredRecord) fail('JH_INTEGRATION_ORIGINAL_PROTECTED_RECORD_REQUIRED');
      return null;
    }
    const original = saved.metadata?.[protectionKey];
    if (!original || original.schema !== 'jh.task.goal.protected.v1' ||
        saved.scope !== identity.scope || saved.intentId !== identity.intentId ||
        !isDeepStrictEqual(original.taskBinding, binding) || original.goalId !== trusted.goalId ||
        original.goalTaskId !== args.task.id || original.action !== args.task.action ||
        !effectRef(original.effectId) || !/^[a-f0-9]{64}$/.test(original.requestDigest) ||
        original.commandDigest !== saved.commandDigest) fail('JH_INTEGRATION_STORED_PROTECTION_MISMATCH');
    return freeze(copy(original));
  }
  async function mappedProtected(handler, args, guarded, original) {
    const guardResult = freeze(copy(guarded));
    const mapped = copy(await handler.mapResult({ ...args, guardResult, originalBinding: original }));
    if (!mapped || typeof mapped !== 'object' || Array.isArray(mapped)) fail('JH_INTEGRATION_PROTECTED_RESULT_INVALID');
    // The mapper contributes artifacts/evidence only. In particular an earlier
    // confirmed record inside a collision envelope cannot become new success.
    return { ...mapped, ...guardResult, originalEffectId: original.effectId };
  }
  async function reconcileProtected(handler, args, original) {
    await admit('reconcile', { effect: 'protected', effectId: original.effectId });
    const next = prepared(await handler.prepareReconciliation(args, { originalBinding: original }), args.task.action, true);
    if (next.effectId !== original.effectId || fingerprint(next.data) !== original.requestDigest)
      fail('JH_INTEGRATION_STORED_PROTECTION_MISMATCH');
    const result = await protection.reconcileProtected({ ...next.data, ...next.callbacks }, protectedContext(args));
    return mappedProtected(handler, args, result, original);
  }
  // Existing runs cannot silently acquire a fresh condition/stop binding.
  try { checkRun(await store.load(trusted.ownerScope, trusted.goalId)); }
  catch (error) { if (error.code !== 'GOAL_NOT_FOUND') throw error; }

  const boundStore = {
    async create(run) {
      identity(run?.goal?.ownerScope, run?.goal?.goalId);
      if (run.goal.threadId !== trusted.threadId) fail('JH_INTEGRATION_SCOPE_MISMATCH');
      await admit('preserve');
      const next = { ...structuredClone(run), jhTaskBinding: structuredClone(binding) };
      return checkRun(await store.create(next));
    },
    async load(ownerScope, goalId) {
      identity(ownerScope, goalId);
      await admit('inspect');
      return checkRun(await store.load(ownerScope, goalId));
    },
    async save(run, expectedRevision) {
      checkRun(run);
      // STOP or a condition change must not discard already received results.
      await admit('preserve');
      return checkRun(await store.save(structuredClone(run), expectedRevision));
    },
    async withLease(ownerScope, goalId, work) {
      identity(ownerScope, goalId);
      return store.withLease(ownerScope, goalId, work);
    }
  };

  const wrapped = {};
  for (const [action, handler] of Object.entries(handlers)) {
    if (!ref(action) || !handler || typeof handler !== 'object')
      fail('JH_INTEGRATION_HANDLER_INVALID');
    const protectedEffect = handler.protected === true;
    if (protectedEffect) {
      for (const key of ['prepareProtected', 'prepareReconciliation', 'mapResult'])
        required(handler[key], 'JH_INTEGRATION_PROTECTED_HANDLER_PROTOCOL_REQUIRED');
    } else required(handler.execute, 'JH_INTEGRATION_HANDLER_INVALID');
    const checkContext = args => {
      identity(args?.context?.ownerScope, args?.context?.goalId);
      if (args.context.threadId !== trusted.threadId || args.task.action !== action)
        fail('JH_INTEGRATION_SCOPE_MISMATCH');
    };
    const dispatch = async args => {
      checkContext(args);
      // The fresh read happens inside the original per-task protected lease.
      await admit('execute', { action, effect: protectedEffect ? 'protected' : 'none' });
      return handler.execute(args);
    };
    if (protectedEffect) {
      const protectedArguments = args => {
        checkContext(args);
        return { ...args, task: freeze(copy(args.task)), context: freeze(copy(args.context)),
          ...(args.dependencies !== undefined ? { dependencies: freeze(copy(args.dependencies)) } : {}),
          ...(args.constraints !== undefined ? { constraints: freeze(copy(args.constraints)) } : {}),
          ...(args.previousResult !== undefined ? { previousResult: freeze(copy(args.previousResult)) } : {}) };
      };
      const underOriginalLease = async (args, work) => {
        checkContext(args); requireGuard();
        required(withProtectedTaskLease, 'JH_INTEGRATION_PROTECTED_TASK_LEASE_REQUIRED');
        return withProtectedTaskLease({ ownerScope: binding.ownerScope,
          threadId: binding.threadId, taskId: binding.taskId }, work);
      };
      wrapped[action] = { protected: true,
        execute: input => {
          const args = protectedArguments(input);
          return underOriginalLease(args, async () => {
          const previous = await originalProtection(args);
          if (previous) return reconcileProtected(handler, args, previous);
          await admit('execute', { action, effect: 'protected' });
          const next = prepared(await handler.prepareProtected(args), action);
          await admit('execute', { action, effect: 'protected', effectId: next.effectId });
          const identity = guardIdentity(args, { type: action, payload: next.data.payload });
          const original = freeze({ schema: 'jh.task.goal.protected.v1', taskBinding: binding,
            goalId: trusted.goalId, goalTaskId: args.task.id, action, effectId: next.effectId,
            requestDigest: fingerprint(next.data), commandDigest: identity.commandDigest });
          const result = await protection.executeProtected({ ...next.data, ...next.callbacks,
            metadata: { ...next.data.metadata, [protectionKey]: original },
            beforeDispatch: async current => {
              if (!current.firstAttempt) return false;
              if (next.callbacks.beforeDispatch && await next.callbacks.beforeDispatch(current) !== true) return false;
              // The last admission occurs inside the original guard's durable
              // reservation and original task lease, immediately before dispatch.
              await admit('execute', { action, effect: 'protected', effectId: next.effectId });
              return true;
            }
          }, protectedContext(args));
          return mappedProtected(handler, args, result, original);
          });
        },
        reconcile: input => {
          const args = protectedArguments(input);
          return underOriginalLease(args, async () =>
            reconcileProtected(handler, args, await originalProtection(args, true)));
        }
      };
      continue;
    }
    wrapped[action] = {
      protected: false,
      execute: dispatch,
      ...(typeof handler.repair === 'function' ? { repair: async args => {
        checkContext(args);
        await admit('execute', { action, effect: protectedEffect ? 'protected' : 'none' });
        return handler.repair(args);
      } } : {}),
      ...(typeof handler.reconcile === 'function' ? { reconcile: async args => {
        checkContext(args);
        await admit('reconcile');
        return handler.reconcile(args);
      } } : {})
    };
  }

  const runtime = new GoalRuntime({ store: boundStore, handlers: wrapped,
    review: async args => { await admit('preserve'); return review(args); },
    maxConcurrency, maxAttempts, clock });
  const goals = createGoalHost({ adapter, runtime });
  const personal = typeof readPersonalContext === 'function'
    ? createPersonalAssistantHandler({ readContext: readPersonalContext }) : null;

  return Object.freeze({
    binding: structuredClone(binding),
    async start(input) {
      const request = copy(input);
      if (request?.mode !== 'goal') fail('JH_INTEGRATION_GOAL_MODE_REQUIRED');
      return goals.start(request, trusted);
    },
    status: () => goals.status(trusted),
    continue: () => goals.continue(trusted),
    resume: updates => goals.resume(updates, trusted),
    reconcile: taskId => goals.reconcile(taskId, trusted),
    async personal(request) {
      if (!personal) fail('JH_INTEGRATION_PERSONAL_READER_REQUIRED');
      await admit('inspect');
      return personal(request, { ownerScope: binding.ownerScope, threadRef: binding.threadId });
    },
    integration: Object.freeze({ source: 'existing_jh_task', taskSchemaChanged: false,
      createsStore: false, grantsAuthorization: false, liveHostVerified: false })
  });
}

/** Use the existing personal computation as one goal step. The owning host
 * maps its actual observed output to evidence; the independent reviewer still
 * has to inspect that evidence before the goal runtime can mark it complete. */
export function createPersonalGoalHandler({ readContext, makeResult } = {}) {
  required(readContext, 'JH_INTEGRATION_PERSONAL_READER_REQUIRED');
  required(makeResult, 'JH_INTEGRATION_PERSONAL_RESULT_MAPPER_REQUIRED');
  const handle = createPersonalAssistantHandler({ readContext });
  return Object.freeze({ protected: false, async execute(args) {
    const result = await handle(args.task.input, { ownerScope: args.context.ownerScope,
      threadRef: args.context.threadId });
    return makeResult({ ...args, personalResult: result });
  } });
}
