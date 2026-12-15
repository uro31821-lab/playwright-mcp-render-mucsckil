import { createHash } from 'node:crypto';

const DEFAULT_LIMITS = Object.freeze({
  maxTasks: 128,
  maxCriteria: 512,
  maxJsonBytes: 256 * 1024,
  maxDepth: 32,
  maxRequestLength: 4000,
  maxDescriptionLength: 2000,
  maxConstraints: 64,
  maxConstraintLength: 2000,
  maxActions: 128,
  maxTokenLength: 128,
  maxEnvironmentRefLength: 512,
});

const TASK_STATUSES = Object.freeze([
  'pending', 'running', 'verifying', 'verified', 'needs_revision', 'failed',
  'waiting_decision', 'unknown', 'cancelled',
]);
const RESERVED_IDS = new Set(['__proto__', 'prototype', 'constructor']);
const CRITERION_KINDS = new Set(['artifact', 'test', 'readback', 'observation']);
const GOAL_KEYS = new Set([
  'goalId', 'ownerScope', 'threadId', 'request', 'constraints', 'allowedActions',
  'tasks', 'criteria',
]);
const TASK_KEYS = new Set([
  'id', 'role', 'action', 'dependsOn', 'input', 'environmentRef', 'required', 'effect',
]);
const CRITERION_KEYS = new Set(['id', 'taskId', 'description', 'kind', 'required']);

function invalid(path, message) {
  throw new TypeError(`${path}: ${message}`);
}

function plainObject(value, path) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    invalid(path, 'must be a plain object');
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    invalid(path, 'must be a plain object');
  }
}

function readLimits(overrides) {
  if (overrides === undefined) return { ...DEFAULT_LIMITS };
  plainObject(overrides, 'limits');
  const result = { ...DEFAULT_LIMITS };
  for (const key of Reflect.ownKeys(overrides)) {
    if (typeof key !== 'string' || !Object.hasOwn(DEFAULT_LIMITS, key)) {
      invalid('limits', 'contains an unsupported limit');
    }
    const descriptor = Object.getOwnPropertyDescriptor(overrides, key);
    if (!descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
      invalid(`limits.${key}`, 'must be an enumerable value');
    }
    const value = descriptor.value;
    if (!Number.isSafeInteger(value) || value < 1 || value > DEFAULT_LIMITS[key]) {
      invalid(`limits.${key}`, `must be an integer from 1 to ${DEFAULT_LIMITS[key]}`);
    }
    result[key] = value;
  }
  return result;
}

// Canonicalization rejects values which JSON.stringify would silently drop or
// transform. It never calls getters, toJSON, or other user-supplied functions.
function canonicalJson(value, limits = DEFAULT_LIMITS) {
  const active = new Set();
  let bytes = 0;
  function emit(text, path) {
    bytes += Buffer.byteLength(text);
    if (bytes > limits.maxJsonBytes) invalid(path, 'exceeds the JSON byte limit');
    return text;
  }
  function visit(item, path, depth) {
    if (depth > limits.maxDepth) invalid(path, 'exceeds the nesting depth limit');
    if (item === null) return emit('null', path);
    if (typeof item === 'string' || typeof item === 'boolean') {
      return emit(JSON.stringify(item), path);
    }
    if (typeof item === 'number') {
      if (!Number.isFinite(item)) invalid(path, 'must be a finite JSON number');
      return emit(JSON.stringify(item), path);
    }
    if (typeof item !== 'object') invalid(path, 'must contain JSON values only');
    if (active.has(item)) invalid(path, 'must not contain cycles');
    active.add(item);
    try {
      if (Array.isArray(item)) {
        const keys = Reflect.ownKeys(item);
        if (keys.length !== item.length + 1 || keys.some(key =>
          key !== 'length' && (typeof key !== 'string' || !/^(0|[1-9]\d*)$/.test(key)
            || Number(key) >= item.length))) {
          invalid(path, 'must be a dense JSON array without extra properties');
        }
        emit('[', path);
        const values = [];
        for (let index = 0; index < item.length; index += 1) {
          if (index) emit(',', path);
          const descriptor = Object.getOwnPropertyDescriptor(item, String(index));
          if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
            invalid(`${path}[${index}]`, 'must be an enumerable value');
          }
          values.push(visit(descriptor.value, `${path}[${index}]`, depth + 1));
        }
        emit(']', path);
        return `[${values.join(',')}]`;
      }
      plainObject(item, path);
      const keys = Reflect.ownKeys(item);
      if (keys.some(key => typeof key !== 'string')) invalid(path, 'must not contain symbol keys');
      keys.sort();
      emit('{', path);
      const fields = [];
      for (const key of keys) {
        const descriptor = Object.getOwnPropertyDescriptor(item, key);
        if (!descriptor.enumerable || !Object.hasOwn(descriptor, 'value')) {
          invalid(`${path}.${key}`, 'must be an enumerable value');
        }
        if (fields.length) emit(',', path);
        const field = emit(`${JSON.stringify(key)}:`, path);
        fields.push(field + visit(descriptor.value, `${path}.${key}`, depth + 1));
      }
      emit('}', path);
      return `{${fields.join(',')}}`;
    } finally {
      active.delete(item);
    }
  }
  return visit(value, 'value', 0);
}

function exactKeys(value, allowed, path) {
  plainObject(value, path);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) invalid(`${path}.${key}`, 'is not a supported field');
  }
}

function nonEmptyString(value, path, maximum) {
  if (typeof value !== 'string' || value.length === 0 || value.length > maximum
    || value !== value.trim() || value.includes('\u0000')) {
    invalid(path, `must be a nonempty string of at most ${maximum} characters without surrounding whitespace`);
  }
  return value;
}

function token(value, path, limits) {
  nonEmptyString(value, path, limits.maxTokenLength);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:@/-]*$/.test(value) || RESERVED_IDS.has(value)) {
    invalid(path, 'must be a bounded token and not a reserved object key');
  }
  return value;
}

function array(value, path, maximum) {
  if (!Array.isArray(value) || value.length > maximum) {
    invalid(path, `must be an array with at most ${maximum} entries`);
  }
  return value;
}

function boolean(value, path, fallback = true) {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') invalid(path, 'must be a boolean');
  return value;
}

function uniqueTokens(values, path, limits, maximum) {
  const result = array(values, path, maximum).map((value, index) => token(value, `${path}[${index}]`, limits));
  if (new Set(result).size !== result.length) invalid(path, 'must not contain duplicates');
  return result;
}

/** Validate an untrusted plan; ownership and allowedActions remain host inputs. */
export function normalizeGoal(input, overrides) {
  const limits = readLimits(overrides);
  // Cloning before structural validation rejects accessors and keeps the result
  // independent of mutations to a caller-owned plan or task input.
  const value = JSON.parse(canonicalJson(input, limits));
  exactKeys(value, GOAL_KEYS, 'goal');
  const goal = {
    goalId: token(value.goalId, 'goal.goalId', limits),
    ownerScope: token(value.ownerScope, 'goal.ownerScope', limits),
    threadId: token(value.threadId, 'goal.threadId', limits),
    request: nonEmptyString(value.request, 'goal.request', limits.maxRequestLength),
    constraints: array(value.constraints === undefined ? [] : value.constraints, 'goal.constraints', limits.maxConstraints)
      .map((entry, index) => nonEmptyString(entry, `goal.constraints[${index}]`, limits.maxConstraintLength)),
    allowedActions: uniqueTokens(value.allowedActions, 'goal.allowedActions', limits, limits.maxActions),
    tasks: [],
    criteria: [],
  };

  const tasks = array(value.tasks, 'goal.tasks', limits.maxTasks);
  if (tasks.length === 0) invalid('goal.tasks', 'must contain at least one task');
  const taskIds = new Set();
  for (const [index, item] of tasks.entries()) {
    const path = `goal.tasks[${index}]`;
    exactKeys(item, TASK_KEYS, path);
    const id = token(item.id, `${path}.id`, limits);
    if (taskIds.has(id)) invalid(`${path}.id`, 'duplicates a task ID');
    taskIds.add(id);
    const task = {
      id,
      role: token(item.role, `${path}.role`, limits),
      action: token(item.action, `${path}.action`, limits),
      dependsOn: uniqueTokens(item.dependsOn === undefined ? [] : item.dependsOn, `${path}.dependsOn`, limits, limits.maxTasks),
      input: item.input === undefined ? {} : item.input,
      environmentRef: nonEmptyString(item.environmentRef, `${path}.environmentRef`, limits.maxEnvironmentRefLength),
      required: boolean(item.required, `${path}.required`),
      effect: item.effect === undefined ? 'none' : item.effect,
    };
    plainObject(task.input, `${path}.input`);
    if (!['none', 'protected'].includes(task.effect)) invalid(`${path}.effect`, 'must be none or protected');
    goal.tasks.push(task);
  }
  if (!goal.tasks.some(task => task.required)) invalid('goal.tasks', 'must contain at least one required task');

  const byId = new Map(goal.tasks.map(task => [task.id, task]));
  for (const task of goal.tasks) {
    for (const dependency of task.dependsOn) {
      if (!byId.has(dependency)) invalid(`task.${task.id}.dependsOn`, `references unknown task ${dependency}`);
      if (dependency === task.id) invalid(`task.${task.id}.dependsOn`, 'must not depend on itself');
    }
  }
  const visited = new Set();
  const visiting = new Set();
  function visit(id) {
    if (visiting.has(id)) invalid('goal.tasks', 'dependency graph contains a cycle');
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dependency of byId.get(id).dependsOn) visit(dependency);
    visiting.delete(id);
    visited.add(id);
  }
  for (const task of goal.tasks) visit(task.id);

  const criteria = array(value.criteria, 'goal.criteria', limits.maxCriteria);
  if (criteria.length === 0) invalid('goal.criteria', 'must contain at least one criterion');
  const criterionIds = new Set();
  for (const [index, item] of criteria.entries()) {
    const path = `goal.criteria[${index}]`;
    exactKeys(item, CRITERION_KEYS, path);
    const criterion = {
      id: token(item.id, `${path}.id`, limits),
      taskId: token(item.taskId, `${path}.taskId`, limits),
      description: nonEmptyString(item.description, `${path}.description`, limits.maxDescriptionLength),
      kind: token(item.kind, `${path}.kind`, limits),
      required: boolean(item.required, `${path}.required`),
    };
    if (!CRITERION_KINDS.has(criterion.kind)) {
      invalid(`${path}.kind`, 'must be artifact, test, readback, or observation');
    }
    if (criterionIds.has(criterion.id)) invalid(`${path}.id`, 'duplicates a criterion ID');
    if (!taskIds.has(criterion.taskId)) invalid(`${path}.taskId`, 'references an unknown task');
    criterionIds.add(criterion.id);
    goal.criteria.push(criterion);
  }
  for (const task of goal.tasks) {
    if (task.required && !goal.criteria.some(criterion => criterion.taskId === task.id && criterion.required)) {
      invalid(`task.${task.id}`, 'required tasks need at least one required criterion');
    }
  }
  // Defaults add fields; enforce the same byte bound on the returned object.
  canonicalJson(goal, limits);
  return goal;
}

/** Stable across object-key order; arrays retain their meaningful order. */
export function fingerprint(value) {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

export function createRun(input, at) {
  const goal = normalizeGoal(input);
  if (typeof at !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(at)
    || !Number.isFinite(Date.parse(at))) {
    invalid('at', 'must be an explicit ISO timestamp with a timezone');
  }
  return {
    schema: 'jh.goal-run.v1', goal, revision: 0, status: 'pending',
    createdAt: at, updatedAt: at,
    tasks: Object.fromEntries(goal.tasks.map(task => [task.id, {
      status: 'pending', attempts: 0, fingerprint: null,
      result: null, review: null, failure: null,
    }])),
    events: [],
  };
}

function runStates(run) {
  plainObject(run, 'run');
  if (run.schema !== 'jh.goal-run.v1') invalid('run.schema', 'must be jh.goal-run.v1');
  const goal = normalizeGoal(run.goal);
  plainObject(run.tasks, 'run.tasks');
  const expected = new Set(goal.tasks.map(task => task.id));
  if (Object.keys(run.tasks).length !== expected.size || Object.keys(run.tasks).some(id => !expected.has(id))) {
    invalid('run.tasks', 'must exactly match the goal task IDs');
  }
  const states = new Map();
  for (const task of goal.tasks) {
    if (!Object.hasOwn(run.tasks, task.id)) invalid('run.tasks', 'is missing a task state');
    const state = run.tasks[task.id];
    plainObject(state, `run.tasks.${task.id}`);
    if (!TASK_STATUSES.includes(state.status)) invalid(`run.tasks.${task.id}.status`, 'is unsupported');
    states.set(task.id, state);
  }
  return { goal, states };
}

/** Return task specifications; no dispatch or state mutation occurs here. */
export function readyTasks(run) {
  const { goal, states } = runStates(run);
  if (run.status === 'cancelled') return [];
  return goal.tasks.filter(task => states.get(task.id).status === 'pending'
    && task.dependsOn.every(id => states.get(id).status === 'verified'));
}

/** Completion describes the requested required work, not unresolved optional work. */
export function summarizeRun(run) {
  const { goal, states } = runStates(run);
  const counts = Object.fromEntries(TASK_STATUSES.map(status => [status, 0]));
  for (const state of states.values()) counts[state.status] += 1;
  const requiredTasks = goal.tasks.filter(task => task.required);
  const verifiedRequiredTasks = requiredTasks.filter(task => states.get(task.id).status === 'verified').length;
  const unmetCriteria = [];
  for (const criterion of goal.criteria) {
    const state = states.get(criterion.taskId);
    const checks = Array.isArray(state.review?.checks)
      ? state.review.checks.filter(check => check && check.criterionId === criterion.id) : [];
    const check = checks.length === 1 ? checks[0] : null;
    if (state.status === 'verified' && check?.status === 'passed') continue;
    unmetCriteria.push({
      id: criterion.id, taskId: criterion.taskId, kind: criterion.kind,
      required: criterion.required, status: check?.status === 'failed' ? 'failed' : 'unknown',
    });
  }
  const unresolvedOptionalTasks = goal.tasks.filter(task => !task.required && states.get(task.id).status !== 'verified')
    .map(task => task.id);
  const blockedTasks = goal.tasks.filter(task => states.get(task.id).status === 'pending'
    && task.dependsOn.some(id => states.get(id).status !== 'verified')).map(task => task.id);
  const requiredTaskIds = new Set(requiredTasks.map(task => task.id));
  const requiredCriteriaUnmet = unmetCriteria.some(criterion => criterion.required && requiredTaskIds.has(criterion.taskId));
  let status;
  if (verifiedRequiredTasks === requiredTasks.length && !requiredCriteriaUnmet) {
    status = 'completed';
  } else if (counts.unknown) {
    status = 'unknown';
  } else if (counts.running || counts.verifying) {
    status = 'running';
  } else if (run.status === 'cancelled') {
    status = 'cancelled';
  } else if (counts.waiting_decision) {
    status = 'waiting_decision';
  } else if (counts.needs_revision) {
    status = 'needs_revision';
  } else if (counts.failed) {
    status = 'failed';
  } else if (counts.pending === goal.tasks.length) {
    status = 'pending';
  } else if (goal.tasks.some(task => states.get(task.id).status === 'pending'
    && task.dependsOn.every(id => states.get(id).status === 'verified'))) {
    status = 'running';
  } else if (counts.cancelled) {
    status = 'cancelled';
  } else {
    status = 'blocked';
  }
  return {
    status, counts, totalTasks: goal.tasks.length, requiredTasks: requiredTasks.length,
    verifiedRequiredTasks,
    allTasksCompleted: counts.verified === goal.tasks.length && !unmetCriteria.some(criterion => criterion.required),
    unresolvedOptionalTasks, unmetCriteria, blockedTasks,
  };
}
