/** Synthetic manager.view-shaped data only. No real tasks, threads or owners. */
const base = 'https://example.invalid/jh-a2ui/synthetic/ops/';
const scopeThread = 'synthetic-manager-thread';
const recorded = '2026-11-17T09:00:00+09:00';
const labels = {active: '진행 준비', awaiting_user: '사용자 응답 대기', verifying: '검증 단계',
  paused: '중단', canceled: '취소', completed: '작업 기록상 완료'};

const capability = () => ({id: 'synthetic-assistant', label: '가상 담당 비서', skill: 'synthetic-skill',
  requiresCapability: null, availability: {status: 'available', missingSkills: [], missingCapabilities: []},
  operations: {status: null, evidenceState: 'unconfirmed', lastConfirmed: null,
    remainingVerification: null, verificationScope: null, recordName: null, binding: null, source: null}});

function task(id, title, status, changes = {}) {
  const activeHere = status === 'active';
  const threadId = activeHere ? scopeThread : 'synthetic-thread-' + id;
  const closed = ['completed', 'canceled'].includes(status);
  const role = {id: 'synthetic-assistant', label: '가상 담당 비서', availability: 'available'};
  const currentStep = status === 'completed' ? '기록 정리' : '자료 검토';
  const nextStep = closed ? null : '원문 조건 확인';
  const nextAction = closed ? 'none' : activeHere ? 'host_review' : 'activate_selected_task';
  const card = {title, owner: role.label, statusLabel: labels[status], resultNotice: null, reviewNotice: null,
    currentStep, nextStep, nextStepUsable: activeHere,
    nextActionLabel: closed ? '추가 진행 없음' : activeHere ? '현재 조건으로 다음 단계 검토' : '선택한 작업 이어받기',
    binding: {taskId: id, threadId, conditionRevision: 2, storeRevision: 43}, completedSteps: [],
    completionEvidenceRefs: status === 'completed' ? [base + id + '/completion'] : [],
    effects: [], menuRef: null, userReports: [], verifiesSourceTruth: false,
    authorizesExecution: false, changesPersistentState: false};
  return {id, label: title, goal: title + '의 원자료를 읽고 확인', status, threadId,
    sameThread: activeHere, activeHere, mode: 'assist', lead: role, helpers: [],
    currentStep, nextStep, updatedAt: recorded, requiresReview: false,
    requiresResultInspection: false, pendingEffects: [], receiptRecoveryOnly: false,
    nextAction, requiresUserRequest: !activeHere && !closed, mayResume: false, card, ...changes};
}

export function opsFixture() {
  const active = task('synthetic-ready', '가상 작업 A · 자료 준비', 'active');
  active.card.menuRef = {id: 'synthetic-menu-a', threadId: active.threadId, usableHere: true};
  active.card.completedSteps.push({id: 'synthetic-step-a', label: '제공 문서 목록 확인', valid: true,
    completedAt: recorded, evidenceRefs: [base + 'ready/document-list']});
  const waiting = task('synthetic-waiting', '가상 작업 B · 응답 대기', 'awaiting_user');
  waiting.card.userReports.push({summary: '추가 자료를 준비하겠다는 가상 사용자 보고',
    at: recorded, sourceRef: base + 'waiting/user-report'});
  const checking = task('synthetic-checking', '가상 작업 C · 외부 결과 미확정', 'verifying');
  checking.requiresResultInspection = true;
  checking.nextAction = 'inspect_result'; checking.requiresUserRequest = true;
  checking.card.resultNotice = '외부 결과 미확정';
  checking.card.nextActionLabel = '요청 시 원 결과만 확인';
  for (const status of ['pending', 'unknown']) {
    const id = 'synthetic-effect-' + status;
    checking.pendingEffects.push({id, status, threadId: checking.threadId});
    checking.card.effects.push({id, description: status === 'pending' ? '가상 결과 접수 대기' : '가상 전달 결과 미확인',
      status, evidenceRefs: [], sourceRef: base + 'checking/' + status,
      conditionRevision: 2, updatedAt: recorded, matchesCurrentConditions: true});
  }
  const paused = task('synthetic-paused', '가상 작업 D · 조건 변경 재검토', 'paused');
  paused.requiresReview = true;
  paused.card.reviewNotice = '변경된 조건의 이전 결과 재검토 필요';
  paused.card.completedSteps.push({id: 'synthetic-old-step', label: '이전 조건의 문서 확인', valid: false,
    completedAt: recorded, evidenceRefs: [base + 'paused/previous-result']});
  paused.card.effects.push({id: 'synthetic-old-effect', description: '이전 조건의 성공 기록', status: 'success',
    evidenceRefs: [base + 'paused/receipt'], sourceRef: base + 'paused/original',
    conditionRevision: 1, updatedAt: recorded, matchesCurrentConditions: false});
  const completed = task('synthetic-completed', '가상 작업 E · 작업 기록상 완료', 'completed');
  completed.card.completedSteps.push({id: 'synthetic-final-step', label: '가상 자료 검토 기록', valid: true,
    completedAt: recorded, evidenceRefs: [...completed.card.completionEvidenceRefs]});
  const canceled = task('synthetic-canceled', '가상 작업 F · 취소 후 결과 미확인', 'canceled');
  canceled.requiresResultInspection = true; canceled.receiptRecoveryOnly = true;
  canceled.requiresUserRequest = true; canceled.nextAction = 'inspect_result';
  canceled.card.resultNotice = '외부 결과 미확정'; canceled.card.nextActionLabel = '요청 시 원 결과만 확인';
  canceled.pendingEffects.push({id: 'synthetic-canceled-effect', status: 'unknown', threadId: canceled.threadId});
  canceled.card.effects.push({id: 'synthetic-canceled-effect', description: '취소 전 가상 전달의 결과 미확인',
    status: 'unknown', evidenceRefs: [], sourceRef: base + 'canceled/original',
    conditionRevision: 2, updatedAt: recorded, matchesCurrentConditions: true});
  const tasks = [active, waiting, checking, paused, completed, canceled];
  return {view: {schema: 'jh.assistant-management-view.v1',
    scope: {source: 'supplied_data_only', ownerScope: 'personal-jh', threadId: scopeThread,
      taskRevision: 43, availabilityObserved: true, registryReviewedAt: null},
    capabilities: [capability()], tasks, totalTasks: tasks.length, omittedTasks: 0,
    activeTaskId: active.id, authorizesExecution: false, dispatchesTools: false,
    stateChanged: false, persistentStateChanged: false},
    source: {ref: base + 'source', label: '가상 작업 원장 · 합성 검증 자료', ownerScope: 'personal-jh',
      threadId: scopeThread, storeRevision: 43, recordedAt: '2026-11-17',
      observedAt: '2026-12-10T10:00:00+09:00', externalResultsCheckedAt: null,
      latestStoreRevision: null, latestObservedAt: null}, selectedTaskId: active.id};
}
