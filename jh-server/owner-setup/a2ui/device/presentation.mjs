/** Provided display fields only; native command IDs/settings never become prose. */
function displayTime(value) {
  if (value === null) return '미확인';
  const parts = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'}).formatToParts(new Date(value));
  const get = type => parts.find(part => part.type === type).value;
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')} (한국 시각)`;
}
function displayValue(value) {return value === null ? '미확인' : value;}
function selected(model, optionId) {return model.options.find(option => option.id === optionId) || null;}

export function deviceText(model, selectedOptionId = model.selectedOptionId) {
  const lines = [`🏴‍☠️ ${model.assistantLabel}: 설정 선택과 기기 응답`, `대상: ${model.target.label}`,
    model.source.freshnessLabel, `업무 기록 시각: ${displayTime(model.source.recordedAt)}`,
    `자료 조회 시각: ${displayTime(model.source.observedAt)}`];
  model.options.forEach((option, index) => {
    lines.push('', `${index + 1}. ${option.label}${option.id === selectedOptionId ? ' · 선택됨' : ''}`);
    for (const field of option.fields) lines.push(`${field.label}: ${displayValue(field.value)}`);
    if (!option.fields.length) lines.push('추가 설정 정보 미확인');
  });
  const option = selected(model, selectedOptionId), observation = model.observation;
  lines.push('', option ? `선택 상세: ${option.label}` : '아직 선택한 설정이 없습니다.',
    '선택 내용을 검토한 뒤 적용 요청을 대화로 전달할 수 있습니다.', '',
    `마지막 기기 응답 상태: ${observation.label}`,
    `응답 대상 설정: ${selected(model, observation.optionId)?.label || '미확인'}`,
    observation.detail,
    `원 요청 시각: ${displayTime(observation.requestedAt)}`,
    `기기 응답 시각: ${displayTime(observation.observedAt)}`,
    `응답 기록 조회 시각: ${displayTime(observation.checkedAt)}`);
  for (const field of observation.values) lines.push(`${field.label}: ${displayValue(field.value)}`);
  const sources = new Map([[model.source.ref, model.source.label]]);
  for (const source of option?.sources || []) if (!sources.has(source.ref)) sources.set(source.ref, source.label);
  for (const [ref, label] of sources) lines.push(`출처: ${label} — ${ref}`);
  return lines.join('\n');
}

export function deviceSelectionMessage(model, selection) {
  const option = selected(model, selection.optionId);
  if (!option) throw new Error('UNKNOWN_OPTION');
  const number = model.options.findIndex(item => item.id === option.id) + 1;
  const lines = [`${model.assistantLabel}에게: ${number}번 설정 “${option.label}”을 선택했습니다.`,
    `대상: ${model.target.label}`, '현재 대상과 조건을 다시 확인하고 기존 실행 경로에서 이 설정의 적용을 이어가 주세요.'];
  for (const field of option.fields) lines.push(`${field.label}: ${displayValue(field.value)}`);
  lines.push('접수 결과와 실제 기기 적용 응답을 구분해 알려 주세요.');
  return lines.join('\n');
}
