/** Browser-safe display helpers. Exact values are never replaced by rounded text. */
export function exactParts(value) {
  if (typeof value !== 'string' || value.length > 80 || !/^(?:\d+(?:\.\d+)?|\d+\/[1-9]\d*)$/.test(value)) {
    throw new Error('TROPICAL_VALUE_INVALID');
  }
  let numerator, denominator;
  if (value.includes('/')) [numerator, denominator] = value.split('/').map(BigInt);
  else {
    const [whole, fraction = ''] = value.split('.');
    numerator = BigInt(whole + fraction); denominator = 10n ** BigInt(fraction.length);
  }
  return {text: value, numerator, denominator};
}

const grouped = value => value.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
function wonText(parts) {
  const {numerator: n, denominator: d} = parts;
  if (n % d === 0n) return grouped(String(n / d)) + '원';
  const cents = (n * 200n + d) / (d * 2n);
  const remainder = String(cents % 100n).padStart(2, '0').replace(/0+$/, '');
  const value = grouped(String(cents / 100n)) + (remainder ? '.' + remainder : '');
  return n * 100n % d === 0n ? value + '원' : '약 ' + value + '원 (원값 ' + parts.text + '원)';
}

export function formatTropicalMetric(metric) {
  if (metric?.value == null || metric.kind === 'unavailable') return '미확인';
  let parts;
  try { parts = exactParts(metric.value); } catch { return '미확인'; }
  if (metric.unit === 'KRW') return wonText(parts);
  if (metric.unit === 'shares') {
    const value = parts.numerator % parts.denominator === 0n
      ? grouped(String(parts.numerator / parts.denominator)) : parts.text;
    return value + '주' + (metric.kind === 'theoretical' ? ' (계산상)' : '');
  }
  return '미확인';
}

export function tropicalText(model, {includeSources = true} = {}) {
  const instrument = model?.instruments?.find(row => row.id === model.selectedInstrumentId);
  if (!instrument) return '🏴‍☠️ 열비서: 선택한 종목의 자료를 확인해 주세요.';
  const alignmentMark = ['aligned', 'new_alignment'].includes(instrument.alignment.status) ? '🔵 ' : '';
  const profitMark = instrument.profit.status === 'signal' ? '🔴 ' : '';
  const alignmentLine = alignmentMark + instrument.alignment.label + (instrument.alignment.formedOn ? ' · 발생일 ' + instrument.alignment.formedOn : '');
  const profitLine = profitMark + instrument.profit.label;
  const lines = ['🏴‍☠️ 열비서: ' + instrument.label, '자료 기준 ' + model.asOf,
    ...(instrument.profit.status === 'signal' ? [profitLine, alignmentLine] : [alignmentLine, profitLine]),
    ...(instrument.profit.signalDate ? ['익절 신호일 ' + instrument.profit.signalDate] : []),
    ...(instrument.profit.stages.length ? ['확인한 익절 단계: ' + instrument.profit.stages.map(stage => stage + '일선').join(', ')] : []),
    ...instrument.metrics.map(metric => metric.label + ': ' + formatTropicalMetric(metric)),
    instrument.execution.label];
  for (const event of instrument.execution.events) {
    const source = event.verification === 'broker_verified' ? '브로커 확인' : '사용자 보고';
    const state = {unfilled: '미체결', partial: '부분 체결', completed: '실행 완료', unknown: '실행 상태 미확인'}[event.state];
    lines.push(source + ' · ' + state + ' · ' + (event.date ?? '일자 미확인') + ' · ' +
      formatTropicalMetric({value: event.quantity, unit: 'shares', kind: event.quantity == null ? 'unavailable' : 'observed'}));
  }
  lines.push(...instrument.notes);
  if (includeSources && instrument.sources.length) {
    lines.push('근거 자료:', ...instrument.sources.map(source => source.label + ' · ' + source.ref));
  }
  lines.push('종목 선택: ' + model.instruments.map((row, index) => (index + 1) + '. ' + row.label +
    (row.id === model.selectedInstrumentId ? ' (현재 선택)' : '')).join(' / '));
  return lines.join('\n');
}
