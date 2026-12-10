/** Browser-safe wording shared by the board and its text alternative. */
export function formatOpsTime(value) {
  if (value === null || value === undefined) return '미확인';
  if (typeof value !== 'string') return '미확인';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value + ' (날짜만 기록)';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '미확인';
  const parts = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Seoul', year: 'numeric',
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23'}).formatToParts(date);
  const get = type => parts.find(part => part.type === type)?.value;
  return get('year') + '-' + get('month') + '-' + get('day') + ' ' +
    get('hour') + ':' + get('minute') + ':' + get('second') + ' (한국 시각)';
}

export function opsText(model, {includeSources = true} = {}) {
  const source = model.source, summary = model.summary;
  const lines = ['🏴‍☠️ 비서관리비서: 작업 진행표', source.freshnessLabel,
    '원장 기록 시각: ' + formatOpsTime(model.sourceUpdatedAt),
    '자료 조회 시각: ' + formatOpsTime(model.observedAt),
    '외부 결과 확인 기록 시각: ' + formatOpsTime(source.externalResultsCheckedAt),
    '작업 기록 전체 ' + summary.totalTasks + '건 · 표시 ' + summary.shownTasks + '건 · 생략 ' + summary.omittedTasks + '건'];
  if (source.latestObservedAt !== null)
    lines.push('원장 버전 대조 시각: ' + formatOpsTime(source.latestObservedAt));
  lines.push('표시된 작업 상태: ' + summary.counts.map(row => row.label + ' ' + row.count + '건').join(' · '));
  if (!model.tasks.length) lines.push('기록된 작업 없음');
  else {
    lines.push('', '작업 목록');
    for (const [index, row] of model.tasks.entries()) lines.push((index + 1) + '. ' + (row.id === model.selectedTaskId ? '선택 · ' : '') +
      row.card.title + ' — ' + row.card.statusLabel + ' · ' + row.card.owner);
  }
  const row = model.tasks.find(item => item.id === model.selectedTaskId);
  const references = new Map([[source.ref, source.label]]);
  const addRefs = (refs, label) => {for (const ref of refs) if (!references.has(ref)) references.set(ref, label);};
  if (row) {
    const card = row.card;
    lines.push('', '선택 상세: ' + card.title, '기록 상태: ' + card.statusLabel,
      '담당: ' + card.owner, '작업 기록 시각: ' + formatOpsTime(row.updatedAt));
    if (card.resultNotice) lines.push(card.resultNotice);
    if (card.reviewNotice) lines.push(card.reviewNotice);
    lines.push('기록된 현재 단계: ' + (card.currentStep ?? '기록 없음'),
      '기록된 다음 단계: ' + (card.nextStep ?? '기록 없음'),
      '다음 단계의 원래 사용 가능 표시: ' + (card.nextStepUsable ? '가능' : '불가'),
      '원래 다음 안내: ' + card.nextActionLabel);
    if (row.requiresUserRequest) lines.push('새 사용자 요청 필요');
    if (row.receiptRecoveryOnly) lines.push('원 결과 확인만 필요한 기록');
    if (card.assignmentReview) lines.push('기존 배정 검토: ' + card.assignmentReview.label);
    if (card.completedSteps.length) {
      lines.push('기록된 완료 단계');
      for (const step of card.completedSteps) {
        lines.push('· ' + step.label + ' — ' + (step.valid ? '현재 조건에서 유효한 기록' : '조건 변경으로 재검토 필요') +
          ' · ' + formatOpsTime(step.completedAt));
        addRefs(step.evidenceRefs, '완료 단계 근거');
      }
    }
    if (card.effects.length) {
      const labels = {pending: '처리 결과 대기', unknown: '처리 결과 미확인', success: '성공 기록', failed: '실패 기록'};
      lines.push('외부 처리 결과 기록');
      for (const effect of card.effects) {
        lines.push('· ' + effect.description + ' — ' + labels[effect.status] +
          ' · ' + (effect.matchesCurrentConditions ? '같은 조건의 기록' : '이전 조건의 기록') +
          ' · ' + formatOpsTime(effect.updatedAt));
        addRefs([effect.sourceRef, ...effect.evidenceRefs], '외부 처리 기록 근거');
      }
    }
    if (card.menuRef) lines.push('원래 번호 메뉴: ' + (card.menuRef.usableHere ? '해당 대화에서 사용 가능한 기록' : '현재 사용할 수 없는 기록'));
    for (const report of card.userReports) {
      lines.push('사용자 보고: ' + report.summary + ' · ' + formatOpsTime(report.at));
      addRefs([report.sourceRef], '사용자 보고 원문');
    }
    addRefs(card.completionEvidenceRefs, '작업 완료 기록 근거');
    const capability = model.capabilities.find(item => item.id === row.lead.id);
    if (capability) {
      const operations = capability.operations;
      lines.push('담당 비서 기능 검증 기록: ' + (operations.status ?? '미확인') +
        ' · 근거 ' + (operations.evidenceState === 'confirmed' ? '확인 기록 있음' : '미확인'));
      if (operations.lastConfirmed) lines.push('기능 검증 마지막 기록: ' + operations.lastConfirmed);
      if (operations.verificationScope) lines.push('기능 검증 범위: ' + operations.verificationScope);
      if (operations.remainingVerification) lines.push('남은 기능 검증: ' + operations.remainingVerification);
    }
  }
  lines.push('', '읽기 전용 · 실행·재개·승인·저장 없음',
    '진행 준비는 실행 중을 뜻하지 않습니다. 작업 기록상 완료와 비서 기능 검증 완료는 별개입니다.');
  if (includeSources) for (const [ref, label] of references) lines.push('출처: ' + label + ' — ' + ref);
  return lines.join('\n');
}
