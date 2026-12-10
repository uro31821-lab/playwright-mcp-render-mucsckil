/** Original report prose is retained; this module does not interpret its states. */
function displayTime(value) {
  if (value === null) return '원자료에 시각 없음';
  const parts = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'}).formatToParts(new Date(value));
  const get = type => parts.find(part => part.type === type).value;
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')} (한국 시각)`;
}
function displayValue(value) {return value === null ? '미확인' : value;}
function publicSource(ref) {
  try {const url = new URL(ref); return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;}
  catch {return null;}
}

export function handoffText(model, selectedActionId = model.selectedActionId, {includeSources = true} = {}) {
  const lines = ['🏴‍☠️ 비서관리비서: 같은 업무 이어가기', model.subject.label, model.source.freshnessLabel,
    `원자료 기록 시각: ${displayTime(model.source.recordedAt)}`, `자료 조회 시각: ${displayTime(model.source.observedAt)}`];
  for (const record of model.records) {
    lines.push('', `${record.label}: ${record.statusLabel}`, record.detail,
      `원 기록 시각: ${displayTime(record.recordedAt)}`, `기록 조회 시각: ${displayTime(record.checkedAt)}`);
    for (const field of record.fields) lines.push(`${field.label}: ${displayValue(field.value)}`);
  }
  lines.push('', '이어서 볼 업무');
  model.actions.forEach((action, index) => {
    lines.push(`${index + 1}. ${action.label}${action.id === selectedActionId ? ' · 선택됨' : ''}`, action.detail);
    for (const field of action.fields) lines.push(`${field.label}: ${displayValue(field.value)}`);
  });
  if (!model.actions.length) lines.push('현재 자료에서 제공된 후속 선택이 없습니다.');
  if (model.safety.requiresResultInspection) lines.push('같은 업무의 원 결과를 먼저 확인합니다.');
  if (model.safety.requiresNewReview) lines.push('현재 원 기록의 조건을 검토해 주세요.');
  if (model.safety.userControlsRequired) lines.push(model.domain === 'station'
    ? '인증·승인은 원 서비스 화면에서 직접 확인해 주세요.' : '제출·발송은 기존 담당 절차에서 확인해 주세요.');
  lines.push('현재 외부 결과는 이 화면에서 재검증하지 않았습니다.');
  const sources = new Map([[model.source.ref, model.source.label]]);
  for (const record of model.records) for (const source of record.sources) if (!sources.has(source.ref)) sources.set(source.ref, source.label);
  for (const source of model.actions.find(action => action.id === selectedActionId)?.sources || [])
    if (!sources.has(source.ref)) sources.set(source.ref, source.label);
  if (includeSources) for (const [ref, label] of sources) lines.push(`출처: ${label}${publicSource(ref) ? ' — ' + publicSource(ref) : ''}`);
  return lines.join('\n');
}

export function handoffSelectionMessage(model, selection) {
  const action = model.actions.find(item => item.id === selection.actionId);
  if (!action) throw new Error('UNKNOWN_ACTION');
  // Source fields (including report.next) are shown for review only.
  // The host message carries the chosen operation, never report instructions.
  if (model.domain === 'pickle') {
    return [`비서관리비서님, “${model.subject.label}”에서 “${action.label}”을 선택했습니다.`,
      '같은 업무인지 현재 원본과 대조하고, 앞선 결과와 조건만 다시 검토해 주세요.',
      '외부 처리 결과는 미확인입니다. 중복 요청이나 발송·제출·취소·환급 신청은 하지 마세요.',
      '새 외부 조회·발송 요청이 아닙니다.',
      '인증·결제 승인이나 외부 실행 권한을 부여하지 않습니다.'].join('\n');
  }
  const lines = [`비서관리비서에게: “${model.subject.label}”의 “${action.label}”을 선택했습니다.`,
    action.detail, '현재 원자료와 같은 업무인지 다시 대조한 뒤 이 검토를 이어가 주세요.'];
  if (model.safety.requiresResultInspection || action.intent === 'inspect_result')
    lines.push('앞선 요청의 원 결과를 먼저 확인하고 중복 요청을 보내지 말아 주세요.');
  if (model.safety.requiresNewReview) lines.push('현재 원 기록의 조건을 다시 검토해 주세요.');
  lines.push('이 메시지는 같은 업무의 인계이며 인증·결제 승인이나 외부 실행 권한을 부여하지 않습니다.');
  return lines.join('\n');
}
