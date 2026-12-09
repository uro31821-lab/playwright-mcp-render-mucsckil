/** Shared display rules for the MCP text response and the inline revenue view.
 * Presentation only: retain raw calculator values and round once at display.
 * This module is also bundled into the widget without external module requests.
 */
const revenueMoneyFormat = new Intl.NumberFormat('ko-KR', {maximumFractionDigits: 0});
const revenueDaysFormat = new Intl.NumberFormat('ko-KR', {maximumFractionDigits: 0});
const revenuePercentFormat = new Intl.NumberFormat('ko-KR', {
  maximumFractionDigits: 2, signDisplay: 'exceptZero'
});
const revenueFinite = value => typeof value === 'number' && Number.isFinite(value);
// Avoid a negative zero when a small negative amount rounds to zero won.
const revenueWon = value => revenueMoneyFormat.format(Math.abs(value) < 0.5 ? 0 : value);

export function formatMetric(metric) {
  if (!metric || metric.kind === 'unavailable' || !revenueFinite(metric.value)) return '자료 없음';
  if (metric.unit === 'KRW') return revenueWon(metric.value) + '원';
  if (metric.unit === 'days') return revenueDaysFormat.format(metric.value) + '일';
  if (metric.unit === 'percent') return revenuePercentFormat.format(metric.value) + '%';
  return '자료 없음';
}

export function formatComparison(comparison) {
  if (!comparison) return '전년 비교 자료 없음';
  if (!revenueFinite(comparison.actual)) return comparison.label;
  const change = revenueFinite(comparison.changeRate)
    ? revenuePercentFormat.format(comparison.changeRate * 100) + '%'
    : '증감률 계산 불가';
  return `${comparison.label} · ${revenueWon(comparison.actual)}원 · ${change}`;
}

export function comparisonBasisLabel(basis) {
  return ({
    actual_vs_final_actual: '확정 월 매출과 전년 같은 달의 확정 매출을 비교했습니다.',
    forecast_vs_final_actual: '이번 달 예상 매출과 전년 같은 달의 확정 매출을 비교했습니다.',
    no_current_forecast: '이번 달 예상액이 없어 증감률을 계산하지 않았습니다.'
  })[basis] || '';
}
