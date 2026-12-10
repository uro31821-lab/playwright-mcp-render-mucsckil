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

/** Current-conversation continuity comes only from the supplied manager view.
 * A selected detail or the most recently updated row is not the active task.
 * This function never resumes, activates, approves or dispatches a task. */
export function opsContinuationLines(model) {
  const active = model.tasks.filter(row => row.sameThread && row.activeHere);
  const lines = ['','이어서 볼 업무'];
  if (active.length !== 1) {
    lines.push(active.length > 1
      ? '현재 대화에 연결된 업무 기록이 충돌함 · 원장 재확인 필요'
      : '현재 대화에 연결된 업무가 표시 목록에서 확인되지 않음');
    if (model.summary.omittedTasks > 0)
      lines.push('표시되지 않은 업무 '+model.summary.omittedTasks+'건 · 전체 원장 확인 필요');
    lines.push('다음 확인: 현재 원장을 확인하고 이어갈 업무를 명시적으로 선택해 주세요. 다른 업무를 자동으로 이어가지 않습니다.');
    return lines;
  }
  const row = active[0], card = row.card;
  const matched = model.source.freshness === 'revision_matched';
  lines.push((matched ? '원장상 현재 대화 업무: ' : '이전 또는 미확인 원장에 기록된 업무: ')+card.title,
    '담당: '+card.owner+' · '+card.statusLabel,
    '마지막 작업 기록: '+formatOpsTime(row.updatedAt));
  if (model.selectedTaskId !== null && model.selectedTaskId !== row.id)
    lines.push('현재 상세 선택은 위 업무와 다릅니다. 상세 보기만 변경되며 원장상 담당 업무는 변경되지 않습니다.');
  if (!matched) {
    lines.push('다음 확인: 최신 원장과 같은 업무인지 다시 확인해 주세요.');
    if (row.requiresResultInspection || row.receiptRecoveryOnly || row.nextAction === 'inspect_result')
      lines.push('이전 기록에도 미확정 결과가 있습니다. 원 결과 확인 전 재전송하지 않습니다.');
    return lines;
  }
  if (row.requiresResultInspection || row.receiptRecoveryOnly || row.nextAction === 'inspect_result')
    lines.push('다음 확인: 기존 요청의 원 결과부터 확인 · 중복 실행 금지');
  else if (['completed','canceled'].includes(row.status))
    lines.push('다음 확인: 완료·취소 기록은 자동 재개하지 않습니다.');
  else if (row.requiresReview)
    lines.push('다음 확인: 변경된 조건과 이전 근거를 다시 검토');
  else if (row.lead.availability !== 'available' || row.nextAction === 'check_lead_availability')
    lines.push('다음 확인: 담당 비서의 사용 가능 여부 확인');
  else if (row.status === 'paused' || row.requiresUserRequest || row.nextAction === 'explicit_resume' ||
           row.nextAction === 'activate_selected_task' || row.status === 'awaiting_user')
    lines.push('다음 확인: 사용자 요청 또는 응답 확인 · 자동 재개 없음');
  else if (card.nextStepUsable && row.nextAction === 'host_review')
    lines.push('원장에 기록된 다음 단계: '+card.nextStep,
      '다음 확인: 현재 조건과 근거를 검토한 뒤 기존 절차에서 이어가기');
  else lines.push('다음 확인: 기존 업무 기록과 다음 행동 확인 · 자동 실행 없음');
  lines.push('원장 버전 대조는 외부 실행 결과 확인이나 승인과 별개입니다.');
  return lines;
}

export function opsText(model, {includeSources = true, compact = false} = {}) {
  const source = model.source, summary = model.summary;
  const lines = ['🏴‍☠️ 비서관리비서: 작업 진행표'+(compact?' · 요약':''), source.freshnessLabel,
    '원장 기록 시각: ' + formatOpsTime(model.sourceUpdatedAt),
    '자료 조회 시각: ' + formatOpsTime(model.observedAt),
    '외부 결과 확인 기록 시각: ' + formatOpsTime(source.externalResultsCheckedAt),
    '작업 기록 전체 ' + summary.totalTasks + '건 · 표시 ' + summary.shownTasks + '건 · 생략 ' + summary.omittedTasks + '건'];
  if (source.latestObservedAt !== null)
    lines.push('원장 버전 대조 시각: ' + formatOpsTime(source.latestObservedAt));
  if(!compact)lines.push('표시된 작업 상태: ' + summary.counts.map(row => row.label + ' ' + row.count + '건').join(' · '));
  lines.push(...opsContinuationLines(model));
  if (!model.tasks.length) lines.push('기록된 작업 없음');
  else {
    lines.push('', '작업 목록');
    for (const [index, row] of model.tasks.entries()) {
      const warnings=compact?[(row.requiresResultInspection||row.receiptRecoveryOnly||row.nextAction==='inspect_result')?'원 결과 확인 필요':null,
        row.requiresReview?'조건 재검토 필요':null,row.requiresUserRequest?'사용자 요청 필요':null].filter(Boolean):[];
      lines.push((index + 1) + '. ' + (row.id === model.selectedTaskId ? '선택 · ' : '') +
        row.card.title + ' — ' + row.card.statusLabel + ' · ' + row.card.owner+(warnings.length?' · '+warnings.join(' · '):''));
    }
  }
  const row = model.tasks.find(item => item.id === model.selectedTaskId);
  const references = new Map([[source.ref, source.label]]);
  const addRefs = (refs, label) => {for (const ref of refs) if (!references.has(ref)) references.set(ref, label);};
  if (row) {
    const card = row.card;
    if(compact)lines.push('', '선택 상세: '+card.title+' — '+card.statusLabel+' · '+card.owner,
      '작업 기록 시각: '+formatOpsTime(row.updatedAt));
    else lines.push('', '선택 상세: ' + card.title, '기록 상태: ' + card.statusLabel,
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
