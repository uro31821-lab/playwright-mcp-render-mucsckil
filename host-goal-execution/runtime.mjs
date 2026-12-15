import { normalizeGoal, fingerprint, createRun, readyTasks, summarizeRun } from './model.mjs';
import { verifyTaskResult, canRetry, failureFingerprint, summarizeMetrics, backgroundStatus } from './verification.mjs';
import { InMemoryRunStore } from './store.mjs';

const copy = value => structuredClone(value);
const fail = code => Object.assign(new Error(code), { code });
const maximumResultBytes = 512 * 1024;
function boundedResult(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw fail('GOAL_RESULT_INVALID');
  const text = JSON.stringify(value);
  if (text === undefined || Buffer.byteLength(text) > maximumResultBytes) throw fail('GOAL_RESULT_TOO_LARGE');
  return JSON.parse(text);
}

/** Runs an already-scoped host plan. Language interpretation and authorization stay with the host. */
export class GoalRuntime {
  constructor({ store = new InMemoryRunStore(), handlers = {}, review, clock = () => new Date().toISOString(),
    maxConcurrency = 3, maxAttempts = 3, backgroundReceipt = null } = {}) {
    if (!Number.isSafeInteger(maxConcurrency) || maxConcurrency < 1 || maxConcurrency > 16)
      throw fail('GOAL_CONCURRENCY_INVALID');
    if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 8)
      throw fail('GOAL_ATTEMPTS_INVALID');
    if (!store || ['create', 'load', 'save', 'withLease'].some(name => typeof store[name] !== 'function'))
      throw fail('GOAL_STORE_INVALID');
    Object.assign(this, { store, handlers, review, clock, maxConcurrency, maxAttempts, backgroundReceipt });
  }
  async create(input) {
    const goal = normalizeGoal(input);
    const run = createRun(goal, this.clock());
    return this.store.create(run);
  }
  async inspect(ownerScope, goalId) {
    return this.#report(await this.store.load(ownerScope, goalId));
  }
  #report(run) {
    return { run: copy(run), summary: summarizeRun(run), metrics: summarizeMetrics(run.events),
      background: backgroundStatus(this.backgroundReceipt) };
  }
  async execute(ownerScope, goalId, { signal } = {}) {
    return this.store.withLease(ownerScope, goalId, async () => {
      const run = await this.store.load(ownerScope, goalId);
      normalizeGoal(run.goal);
      let writes = Promise.resolve();
      const persist = () => {
        const expected = run.revision;
        run.revision++;
        run.updatedAt = this.clock();
        const snapshot = copy(run);
        writes = writes.then(() => this.store.save(snapshot, expected));
        return writes;
      };
      const event = (type, taskId = null, details = {}) => {
        run.events.push({ id: `${run.goal.goalId}:${run.events.length + 1}`, type, taskId, at: this.clock(), ...details });
      };
      let recovered = false;
      for (const task of run.goal.tasks) {
        const state = run.tasks[task.id];
        if (['running', 'verifying'].includes(state.status)) {
          state.status = 'unknown';
          state.failure = { taskId: task.id, input: copy(task.input), environmentRef: task.environmentRef,
            code: 'INTERRUPTED_OUTCOME_UNKNOWN', status: 'unknown', at: this.clock() };
          event('task_interrupted', task.id);
          recovered = true;
        }
      }
      if (recovered) await persist();
      if (run.status === 'cancelled') return this.#report(run);
      run.status = 'running';
      await persist();

      const runTask = async task => {
        const state = run.tasks[task.id];
        if (!run.goal.allowedActions.includes(task.action)) {
          state.status = 'waiting_decision';
          state.failure = { taskId: task.id, input: copy(task.input), environmentRef: task.environmentRef,
            code: 'ACTION_OUTSIDE_APPROVED_SCOPE', status: 'waiting_decision', at: this.clock() };
          event('scope_decision_required', task.id, { action: task.action });
          await persist();
          return;
        }
        const handler = this.handlers[task.action];
        const protectionMismatch = handler && ((task.effect === 'protected') !== (handler.protected === true));
        if (!handler || typeof handler.execute !== 'function' || protectionMismatch) {
          state.status = 'failed';
          state.failure = { taskId: task.id, input: copy(task.input), environmentRef: task.environmentRef,
            code: task.effect === 'protected' ? 'PROTECTED_HANDLER_REQUIRED' : protectionMismatch ?
              'TASK_EFFECT_CLASSIFICATION_MISMATCH' : 'HANDLER_UNAVAILABLE', status: 'failed', at: this.clock() };
          event('task_failed', task.id, { code: state.failure.code });
          await persist();
          return;
        }
        for (;;) {
          if (signal?.aborted) { state.status = 'cancelled'; event('task_cancelled', task.id); await persist(); return; }
          state.attempts++;
          state.fingerprint = fingerprint({ input: task.input, environmentRef: task.environmentRef });
          state.status = 'running';
          const context = { goalId: run.goal.goalId, ownerScope: run.goal.ownerScope, threadId: run.goal.threadId,
            attempt: state.attempts, fingerprint: state.fingerprint };
          event('task_started', task.id, { attempt: state.attempts, fingerprint: state.fingerprint });
          await persist();
          try {
            const dependencies = Object.fromEntries(task.dependsOn.map(id => [id, copy(run.tasks[id].result)]));
            const result = await handler.execute({ task: copy(task), context: copy(context), dependencies,
              constraints: copy(run.goal.constraints), signal });
            state.result = boundedResult(result);
            state.status = 'verifying';
            event('task_result_received', task.id, { attempt: state.attempts });
            await persist();
            state.review = await verifyTaskResult(task, state.result,
              run.goal.criteria.filter(criterion => criterion.taskId === task.id), context, this.review);
            state.status = state.review.status;
            if (state.status === 'verified') {
              state.failure = null;
              event('task_verified', task.id, { participation: state.review.participation });
              await persist();
              return;
            }
            state.failure = { taskId: task.id, input: copy(task.input), environmentRef: task.environmentRef,
              code: 'REVIEW_NOT_VERIFIED', status: state.status, at: this.clock(), failedCriteria: state.review.missing };
            event('task_failed', task.id, { code: state.failure.code });
            await persist();
            // Repairs are local, in-scope edits. Uncertain/protected effects require reconciliation.
            if (state.status !== 'needs_revision' || task.effect !== 'none' || typeof handler.repair !== 'function' ||
                state.attempts >= this.maxAttempts || signal?.aborted) return;
            const changed = await handler.repair({ task: copy(task), context: copy(context),
              result: copy(state.result), review: copy(state.review), signal });
            if (!changed || !Object.hasOwn(changed, 'input')) return;
            const nextEnvironment = changed.environmentRef ?? task.environmentRef;
            if (!canRetry({ previousFailure: state.failure, input: changed.input, environmentRef: nextEnvironment,
              code: state.failure.code, attempts: state.attempts, maxAttempts: this.maxAttempts })) return;
            const updatedGoal = normalizeGoal({ ...run.goal,
              tasks: run.goal.tasks.map(item => item.id === task.id ? { ...item, input: changed.input, environmentRef: nextEnvironment } : item) });
            run.goal = updatedGoal;
            task.input = updatedGoal.tasks.find(item => item.id === task.id).input;
            task.environmentRef = nextEnvironment;
            state.status = 'pending';
            event('task_repair', task.id, { previousFailure: failureFingerprint(state.failure) });
            await persist();
          } catch (cause) {
            const code = typeof cause?.code === 'string' ? cause.code : 'EXECUTION_FAILED';
            // Once dispatch may have happened, a protected outcome is never retried by the scheduler.
            state.status = task.effect === 'protected' ? 'unknown' : 'failed';
            state.failure = { taskId: task.id, input: copy(task.input), environmentRef: task.environmentRef,
              code, status: state.status, at: this.clock() };
            event('task_failed', task.id, { code });
            await persist();
            return;
          }
        }
      };

      // Keep each launched promise alive until completion, even after cancellation.
      const active = new Map();
      try {
        for (;;) {
          if (!signal?.aborted) {
            for (const task of readyTasks(run)) {
              if (active.size >= this.maxConcurrency) break;
              if (active.has(task.id)) continue;
              const promise = runTask(task).finally(() => active.delete(task.id));
              active.set(task.id, promise);
            }
          }
          if (!active.size) break;
          await Promise.race(active.values());
        }
      } finally {
        await Promise.allSettled(active.values());
        await writes;
      }
      if (signal?.aborted) {
        for (const task of run.goal.tasks) {
          if (run.tasks[task.id].status === 'pending') run.tasks[task.id].status = 'cancelled';
        }
        run.status = 'cancelled';
        event('goal_cancelled');
      } else run.status = summarizeRun(run).status;
      await persist();
      return this.#report(run);
    });
  }

  /** Host-authorized changed input only. A repeated failure with unchanged context is refused. */
  async resume(ownerScope, goalId, { updates = [], allowedActions, authorizationRef } = {}) {
    await this.store.withLease(ownerScope, goalId, async () => {
      const run = await this.store.load(ownerScope, goalId);
      const expected = run.revision;
      if (allowedActions !== undefined && (typeof authorizationRef !== 'string' || !authorizationRef.trim()))
        throw fail('SCOPE_AUTHORIZATION_REFERENCE_REQUIRED');
      const proposed = copy(run.goal);
      if (allowedActions !== undefined) proposed.allowedActions = allowedActions;
      const seen = new Set();
      for (const update of updates) {
        const task = proposed.tasks.find(item => item.id === update.taskId);
        if (!task || seen.has(task.id)) throw fail('GOAL_RESUME_TASK_INVALID');
        seen.add(task.id);
        const state = run.tasks[task.id];
        if (!['failed', 'needs_revision', 'waiting_decision', 'cancelled'].includes(state.status))
          throw fail('GOAL_RESUME_REQUIRES_RECONCILIATION');
        const input = Object.hasOwn(update, 'input') ? update.input : task.input;
        const environmentRef = update.environmentRef ?? task.environmentRef;
        const authorizedNow = state.status === 'waiting_decision' && proposed.allowedActions.includes(task.action);
        const cancelled = state.status === 'cancelled' && typeof authorizationRef === 'string' && authorizationRef.trim();
        const predispatchFixed = state.status === 'failed' && state.attempts === 0 &&
          ['HANDLER_UNAVAILABLE', 'PROTECTED_HANDLER_REQUIRED', 'TASK_EFFECT_CLASSIFICATION_MISMATCH'].includes(state.failure?.code) &&
          environmentRef !== task.environmentRef;
        if (state.attempts >= this.maxAttempts) throw fail('GOAL_ATTEMPTS_EXHAUSTED');
        if (!authorizedNow && !cancelled && !predispatchFixed && !canRetry({ previousFailure: state.failure, input, environmentRef,
          code: state.failure?.code, attempts: state.attempts, maxAttempts: this.maxAttempts }))
          throw fail('GOAL_RETRY_CONTEXT_UNCHANGED');
        task.input = input; task.environmentRef = environmentRef;
        state.status = 'pending';
        state.result = null; state.review = null;
      }
      run.goal = normalizeGoal(proposed);
      run.status = 'pending';
      run.events.push({ id: `${goalId}:${run.events.length + 1}`, type: 'user_intervention', taskId: null,
        at: this.clock(), reason: 'explicit_resume', authorizationRef: authorizationRef ?? null });
      run.revision++; run.updatedAt = this.clock();
      await this.store.save(run, expected);
    });
    return this.execute(ownerScope, goalId);
  }

  /** Re-read one uncertain outcome without executing its original action again. */
  async reconcile(ownerScope, goalId, taskId) {
    const report = await this.store.withLease(ownerScope, goalId, async () => {
      const run = await this.store.load(ownerScope, goalId);
      const task = run.goal.tasks.find(item => item.id === taskId);
      const state = run.tasks[taskId];
      if (!task || state.status !== 'unknown') throw fail('GOAL_RECONCILE_NOT_REQUIRED');
      const handler = this.handlers[task.action];
      if (typeof handler?.reconcile !== 'function') throw fail('GOAL_RECONCILER_UNAVAILABLE');
      const context = { goalId, ownerScope, threadId: run.goal.threadId, attempt: state.attempts, fingerprint: state.fingerprint };
      const result = boundedResult(await handler.reconcile({ task: copy(task), context, previousResult: copy(state.result) }));
      const review = await verifyTaskResult(task, result, run.goal.criteria.filter(item => item.taskId === taskId), context, this.review);
      const expected = run.revision;
      state.result = result; state.review = review;
      state.status = review.status === 'verified' ? 'verified' : 'unknown';
      if (state.status === 'verified') state.failure = null;
      run.events.push({ id: `${goalId}:${run.events.length + 1}`, type: state.status === 'verified' ? 'task_verified' : 'task_reconciled',
        taskId, at: this.clock(), participation: review.participation, reconciled: true });
      run.status = summarizeRun(run).status;
      run.revision++; run.updatedAt = this.clock();
      await this.store.save(run, expected);
      return this.#report(run);
    });
    return report.run.tasks[taskId].status === 'verified' ? this.execute(ownerScope, goalId) : report;
  }
}
