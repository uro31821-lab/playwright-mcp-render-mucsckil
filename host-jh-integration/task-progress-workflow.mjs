/** A usable first goal: read the current real task, assemble its progress
 * report, and verify the runtime-persisted report by independent readback.
 * It never completes the parent task or performs a hidden external effect. */
import { isDeepStrictEqual } from 'node:util';
import { fingerprint } from '../host-goal-execution/model.mjs';

const ACTION = 'development.progress.report';
const fail = code => { throw Object.assign(new Error(code), { code }); };
const clone = value => structuredClone(value);
const fileRef = id => `https://chatgpt.com/library?file_id=${encodeURIComponent(id)}&account_id=personal`;
const line = value => String(value ?? '—').replace(/[\r\n]+/gu, ' ');

function project(snapshot, taskId) {
  const task = snapshot.state.tasks[taskId];
  if (!task) fail('PROGRESS_SOURCE_TASK_MISSING');
  return { taskId: task.id, label: task.label, goal: task.goal, status: task.status,
    currentStep: task.currentStep, nextStep: task.nextStep, conditionRevision: task.conditionRevision,
    completedSteps: clone(task.completedSteps), reviewStepIds: clone(task.reviewStepIds),
    source: { fileId: snapshot.fileId, libraryVersion: snapshot.version,
      storeRevision: snapshot.state.revision, taskFingerprint: fingerprint(task) },
    scopeNote: '원 작업에 기록된 진행 상태입니다. 이 보고서의 완료는 전체 프로젝트의 완료를 뜻하지 않습니다.' };
}
function markdown(output) {
  const lines = [`# ${line(output.label)} — 진행 보고`, '',
    `- 업무 상태: ${line(output.status)}`, `- 현재 단계: ${line(output.currentStep)}`,
    `- 다음 단계: ${line(output.nextStep)}`, '', '## 기록된 완료 단계', '',
    ...output.completedSteps.map(row => `- ${row.valid ? '확인 기록' : '재검토 필요'}: ${line(row.label)}`),
    '', '## 원본', '', `[현재 작업 기록](${fileRef(output.source.fileId)})`,
    `기록 개정 ${output.source.storeRevision}, 저장 파일 버전 ${output.source.libraryVersion}.`,
    '', output.scopeNote];
  return lines.join('\n');
}

export function createTaskProgressWorkflow({ provider, readRunRecord, taskId, runFileId } = {}) {
  if (typeof provider?.read !== 'function' || typeof readRunRecord !== 'function' ||
      typeof taskId !== 'string' || typeof runFileId !== 'string') fail('PROGRESS_HOST_DEPENDENCIES_REQUIRED');
  return Object.freeze({
    action: ACTION,
    async planner({ allowedActions }) {
      if (!allowedActions.includes(ACTION)) fail('PROGRESS_ACTION_OUTSIDE_SCOPE');
      const snapshot = await provider.read(), source = project(snapshot, taskId).source;
      return { tasks: [{ id: 'progress-report', role: 'development', action: ACTION,
        dependsOn: [], input: { source }, environmentRef: `tasks-revision:${source.storeRevision}`,
        required: true, effect: 'none' }],
        criteria: [
          { id: 'current-source', taskId: 'progress-report', kind: 'readback', required: true,
            description: 'The actual current task still matches the source used for this report' },
          { id: 'saved-report', taskId: 'progress-report', kind: 'artifact', required: true,
            description: 'The report is independently read from its bound persistent goal record' }
        ] };
    },
    handlers: { [ACTION]: { protected: false,
      async execute({ task, context }) {
        const snapshot = await provider.read(), output = project(snapshot, taskId);
        if (!isDeepStrictEqual(output.source, task.input.source)) fail('PROGRESS_SOURCE_CHANGED');
        output.markdown = markdown(output);
        const refs = { 'current-source': fileRef(snapshot.fileId), 'saved-report': fileRef(runFileId) };
        return { output, artifacts: [{ ref: refs['saved-report'] }],
          evidence: Object.entries(refs).map(([criterionId, ref]) => ({ criterionId,
            kind: criterionId === 'saved-report' ? 'artifact' : 'readback', ref,
            goalId: context.goalId, taskId: task.id, attempt: context.attempt, fingerprint: context.fingerprint })) };
      }
    } },
    async review({ task, result, context, criteria }) {
      // Re-read both providers; do not accept an executor success boolean or URL.
      const [source, stored] = await Promise.all([provider.read(), readRunRecord()]);
      const actual = source.state.tasks[taskId], output = result.output;
      const currentMatches = actual && output.taskId === actual.id && output.label === actual.label &&
        output.goal === actual.goal && output.status === actual.status &&
        output.currentStep === actual.currentStep && output.nextStep === actual.nextStep &&
        output.conditionRevision === actual.conditionRevision &&
        isDeepStrictEqual(output.completedSteps, actual.completedSteps) &&
        isDeepStrictEqual(output.reviewStepIds, actual.reviewStepIds) &&
        source.fileId === output.source.fileId && source.version === output.source.libraryVersion &&
        source.state.revision === output.source.storeRevision && fingerprint(actual) === output.source.taskFingerprint;
      const run = stored.state?.run, savedTask = run?.tasks?.[task.id];
      const savedMatches = stored.fileId === runFileId && Number.isSafeInteger(stored.version) && stored.version >= 0 &&
        run?.goal?.goalId === context.goalId && run.goal.ownerScope === context.ownerScope &&
        run.goal.threadId === context.threadId && savedTask?.attempts === context.attempt &&
        savedTask.fingerprint === context.fingerprint && savedTask.status === 'verifying' &&
        isDeepStrictEqual(savedTask.result, result) && output.markdown === markdown(output);
      return { checks: criteria.map(criterion => ({ criterionId: criterion.id,
        status: (criterion.id === 'current-source' ? currentMatches : savedMatches) ? 'passed' : 'failed',
        evidenceRefs: [criterion.id === 'current-source' ? fileRef(source.fileId) : fileRef(runFileId)],
        note: criterion.id === 'current-source' ? 'Compared to a fresh original Tasks read' :
          'Compared to the persisted current goal attempt; parent task remains separate' })) };
    }
  });
}
