/** Human display only. Opaque menu values and internal bindings never enter prose. */
function displayTime(value) {
  const parts = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'}).formatToParts(new Date(value));
  const get = type => parts.find(part => part.type === type).value;
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')} (한국 시각)`;
}
function displayValue(value) {return value === null ? '미확인' : value;}
function selected(model, choiceId) {return model.choices.find(choice => choice.id === choiceId) || null;}

export function choicesText(model, selectedChoiceId = model.selectedChoiceId) {
  const lines = [`🏴‍☠️ ${model.assistantLabel}: 후보 비교`, model.source.freshnessLabel,
    `업무 기록 시각: ${displayTime(model.source.recordedAt)}`,
    `자료 조회 시각: ${displayTime(model.source.observedAt)}`];
  model.choices.forEach((choice, index) => {
    lines.push('', `${index + 1}. ${choice.label}${choice.id === selectedChoiceId ? ' · 선택됨' : ''}`);
    for (const field of choice.fields) lines.push(`${field.label}: ${displayValue(field.value)}`);
    if (!choice.fields.length) lines.push('추가 비교 정보 미확인');
  });
  const choice = selected(model, selectedChoiceId);
  lines.push('', choice ? `선택 상세: ${choice.label}` : '아직 선택한 후보가 없습니다.',
    '후보를 고른 뒤 내용을 검토하고 이 선택으로 대화를 이어갈 수 있습니다.');
  if (model.workflow.pendingEffectIds.length) lines.push('이 작업에는 결과 미확정 기록이 있습니다. 이어서 원 결과를 먼저 확인합니다.');
  const sources = new Map([[model.source.ref, model.source.label], [model.workflow.menuSourceRef, '원래 선택 메뉴']]);
  for (const source of choice?.sources || []) if (!sources.has(source.ref)) sources.set(source.ref, source.label);
  for (const [ref, label] of sources) lines.push(`출처: ${label} — ${ref}`);
  return lines.join('\n');
}

export function selectionMessage(model, selection) {
  const choice = selected(model, selection.choiceId);
  if (!choice) throw new Error('UNKNOWN_CHOICE');
  const number = model.choices.findIndex(item => item.id === choice.id) + 1;
  const lines = [`${model.assistantLabel}에게: ${number}번 후보 “${choice.label}”를 선택했습니다.`,
    '표시된 선택 내용과 현재 원 메뉴의 조건을 다시 확인하고, 다음 검토를 이어가 주세요.'];
  for (const field of choice.fields) lines.push(`${field.label}: ${displayValue(field.value)}`);
  if (model.workflow.pendingEffectIds.length) lines.push('기존 작업에 결과 미확정 기록이 있으므로 원 결과 확인을 먼저 이어가 주세요.');
  lines.push('이 메시지는 선택 검토를 이어가기 위한 것이며, 새 주문·예약·결제 실행 지시가 아닙니다.');
  return lines.join('\n');
}
