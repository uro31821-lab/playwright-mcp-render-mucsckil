#!/usr/bin/env node
/** Authenticated ChatGPT host entry for the current task's progress-report goal.
 * The parent host supplies config separately from task requests and fulfills
 * Library RPC calls with its real authorized connector. No network credentials,
 * phone commands, placeholder providers or background jobs are created here.
 */
import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRpc } from './chatgpt-task-cli.mjs';
import { createLibraryTaskProvider } from './library-task-provider.mjs';
import { createLibraryRunStore } from './library-run-store.mjs';
import { createLibraryManagedTaskChecker } from './library-managed-task.mjs';
import { createTaskAdmission } from './task-admission.mjs';
import { createTaskBoundGoalHost } from './host.mjs';
import { createJHGoalAdapter } from '../host-goal-execution/jh-adapter.mjs';
import { createTaskProgressWorkflow } from './task-progress-workflow.mjs';

const fail = code => { throw Object.assign(new Error(code), { code }); };
export async function runGoalCli({ argv = process.argv.slice(2), input = process.stdin,
  output = process.stdout, config: suppliedConfig } = {}) {
  const rpc = createRpc(input, output);
  try {
    let config = suppliedConfig;
    if (!config) {
      if (argv.length !== 2 || argv[0] !== '--host-config' || !isAbsolute(argv[1])) fail('GOAL_HOST_CONFIG_REQUIRED');
      config = JSON.parse(await readFile(argv[1], 'utf8'));
    }
    if (!config || !isAbsolute(config.taskApiModule ?? '') || config.workflow !== 'task-progress-report' ||
        typeof config.taskLibraryFileId !== 'string' || typeof config.runLibraryFileId !== 'string' ||
        config.taskLibraryFileId === config.runLibraryFileId) fail('GOAL_HOST_CONFIG_INVALID');
    const request = await rpc.receive();
    if (!request || !['start', 'status', 'continue'].includes(request.operation) ||
        Object.keys(request).some(key => !['operation', 'request'].includes(key)) ||
        request.operation === 'start' && (typeof request.request !== 'string' || !request.request.trim()))
      fail('GOAL_HOST_REQUEST_INVALID');
    const taskApi = await import(pathToFileURL(config.taskApiModule).href);
    const allowedFiles = new Set([config.taskLibraryFileId, config.runLibraryFileId]);
    const library = {
      async read(args) {
        if (!allowedFiles.has(args.fileId)) fail('GOAL_HOST_FILE_OUTSIDE_SCOPE');
        return rpc.call('LIBRARY_READ_CURRENT', args);
      },
      async replace(args) {
        // GoalRun storage is the only mutation exposed to this read/compute workflow.
        if (args.fileId !== config.runLibraryFileId) fail('GOAL_HOST_FILE_OUTSIDE_SCOPE');
        rpc.notify('prepared_goal_write', { fileId: args.fileId, expectedVersion: args.expectedVersion,
          goalId: args.state.goalId, runRevision: args.state.run?.revision ?? null });
        return rpc.call('LIBRARY_REPLACE_IF_VERSION', args);
      }
    };
    const trusted = { ...config.trustedScope, allowedActions: ['development.progress.report'] };
    const provider = createLibraryTaskProvider({ taskApi, library, fileId: config.taskLibraryFileId,
      trustedScope: { ownerScope: trusted.ownerScope, threadId: trusted.threadId,
        taskId: trusted.taskId, sourceRef: trusted.sourceRef } });
    const originalRecord = await library.read({ fileId: config.runLibraryFileId });
    const binding = originalRecord.state?.taskBinding;
    const store = createLibraryRunStore({ library, fileId: config.runLibraryFileId, trustedScope: trusted, taskBinding: binding });
    const checkManagedTask = createLibraryManagedTaskChecker({ taskApi,
      readTaskStore: async () => (await provider.read()).state,
      readRunRecord: () => store.inspectRecord(), runFileId: config.runLibraryFileId,
      trustedScope: trusted, binding });
    const admission = await createTaskAdmission({ taskApi, readTaskStore: async () => (await provider.read()).state,
      checkManagedTask, trustedScope: trusted, binding });
    if (!admission.ready) fail(admission.reason || 'GOAL_HOST_ADMISSION_UNAVAILABLE');
    const workflow = createTaskProgressWorkflow({ provider, readRunRecord: () => store.inspectRecord(),
      taskId: trusted.taskId, runFileId: config.runLibraryFileId });
    const host = await createTaskBoundGoalHost({ admission,
      trustedGoal: { ownerScope: trusted.ownerScope, threadId: trusted.threadId, goalId: trusted.goalId,
        allowedActions: trusted.allowedActions }, store,
      adapter: createJHGoalAdapter({ planner: workflow.planner }), handlers: workflow.handlers,
      review: workflow.review, maxConcurrency: 1, maxAttempts: 1 });
    const result = request.operation === 'start' ? await host.start({ mode: 'goal', request: request.request }) :
      request.operation === 'continue' ? await host.continue() : await host.status();
    rpc.sendResult({ workflow: config.workflow, parentTaskCompleted: false,
      parentTaskChanged: false, protectedEffectsDispatched: false, result });
    return result;
  } catch (error) {
    rpc.sendResult({ status: 'blocked', reason: error.code || 'GOAL_HOST_FAILED',
      parentTaskCompleted: false, parentTaskChanged: false, protectedEffectsDispatched: false });
    throw error;
  } finally { rpc.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runGoalCli().catch(error => { process.stderr.write(`${error.code || 'GOAL_HOST_FAILED'}\n`); process.exitCode = 1; });
}
