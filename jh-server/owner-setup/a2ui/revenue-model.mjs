/** Read-only presentation adapter for the existing, pinned JH revenue calculator.
 * Input contains clinic aggregates supplied by the authorized host, never patients.
 * No network, file writes, authentication, execution, or workday inference occurs here.
 */
import {chatMonthCalendar, comparePriorYear} from './vendor/revenue-v466.mjs';

export const REVENUE_MODEL_SCHEMA = 'jh.a2ui.revenue.v1';
const DAY = 86400000;
const own = (v, k) => Object.prototype.hasOwnProperty.call(v, k);
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(v));
const whole = v => Number.isSafeInteger(v) && v >= 0;
const text = (v, max = 512) => typeof v === 'string' && v.trim().length > 0 &&
  v.length <= max && !/[\u0000-\u001f\u007f]/.test(v);
const fail = code => { throw Object.assign(new Error(code), {code}); };

function validDay(v) {
  if (!text(v, 10) || !/^\d{4}-\d{2}-\d{2}$/.test(v) || v < '1001-01-01' || v > '9998-12-31') return false;
  const time = Date.parse(v + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === v;
}
const validMonth = v => typeof v === 'string' && /^\d{4}-\d{2}$/.test(v) && validDay(v + '-01');
const previousDay = date => new Date(Date.parse(date + 'T00:00:00Z') - DAY).toISOString().slice(0, 10);
function lastDay(month) {
  const day = new Date(month + '-01T00:00:00Z');
  day.setUTCMonth(day.getUTCMonth() + 1);
  return new Date(day.getTime() - DAY).toISOString().slice(0, 10);
}
function maxWeekdays(month) {
  const end = Date.parse(lastDay(month) + 'T00:00:00Z');
  let count = 0;
  for (let t = Date.parse(month + '-01T00:00:00Z'); t <= end; t += DAY) {
    if (![0, 6].includes(new Date(t).getUTCDay())) count++;
  }
  return count;
}
function scope(row, input, required = false) {
  for (const key of ['clinicRef', 'basisRef']) {
    if ((required || own(row, key)) && row[key] !== input[key]) fail('A2UI_REVENUE_SCOPE_MISMATCH');
  }
  if (own(row, 'currency') && row.currency !== 'KRW') fail('A2UI_REVENUE_CURRENCY_UNSUPPORTED');
}
function confirmed(row) {
  if ((own(row, 'confirmed') && row.confirmed !== true) ||
      (own(row, 'complete') && row.complete !== true) || row.superseded === true ||
      ['partial', 'hypothetical', 'corrected'].some(key => own(row, key) && row[key] !== false)) {
    fail('A2UI_REVENUE_ACTUAL_REQUIRED');
  }
}
function sourceRef(ref) {
  if (!text(ref, 1024)) fail('A2UI_REVENUE_SOURCE_REQUIRED');
  // Keep opaque source references. Never carry a credential-bearing URL into a view.
  if (/^https?:/i.test(ref)) {
    let u;
    try { u = new URL(ref); } catch { fail('A2UI_REVENUE_SOURCE_INVALID'); }
    if (u.protocol !== 'https:' || u.username || u.password ||
        [...u.searchParams.keys()].some(k => /token|secret|api.?key|service.?key|password|credential/i.test(k))) {
      fail('A2UI_REVENUE_SOURCE_INVALID');
    }
  }
  return ref;
}
function lookupFor(row, input) {
  if (row == null) return undefined;
  if (!object(row) || !['not_checked', 'read', 'access_denied', 'read_failed'].includes(row.status)) {
    fail('A2UI_REVENUE_PRIOR_LOOKUP_INVALID');
  }
  scope(row, input, row.status === 'read');
  if (row.status !== 'read') return row;
  if (!Array.isArray(row.records) || row.records.length > 240) fail('A2UI_REVENUE_PRIOR_LOOKUP_INVALID');
  for (const record of row.records) {
    if (!object(record)) fail('A2UI_REVENUE_PRIOR_LOOKUP_INVALID');
    // A lookup may contain other months, but not another clinic or accounting basis.
    scope(record, input, true);
    if (!validMonth(record.month)) fail('A2UI_REVENUE_PRIOR_PERIOD_INVALID');
    if (record.sourceRef !== undefined) sourceRef(record.sourceRef);
    if (record.kind === 'final_month_total' && (!whole(record.amount) || record.currency !== 'KRW')) {
      fail('A2UI_REVENUE_PRIOR_ACTUAL_INVALID');
    }
    confirmed(record);
  }
  return row;
}
const metric = (id, label, value, unit, kind = 'actual') => ({
  id, label, value: value ?? null, unit, kind: value == null ? 'unavailable' : kind
});
function sourceList(entries) {
  const found = new Set();
  return entries.filter(v => v && !found.has(v.ref) && found.add(v.ref));
}
const priorLabels = {
  not_checked: '전년 자료 없음 · 아직 조회하지 않음',
  not_found_in_read_sources: '전년 자료 없음 · 확인한 자료에 해당 월이 없음',
  final_total_unconfirmed: '전년 확정 마감액 미확인',
  conflicting_totals: '전년 자료 상충 · 비교 보류',
  access_denied: '전년 자료 접근 불가',
  read_failed: '전년 자료 조회 실패',
  scope_unconfirmed: '전년 자료의 집계 기준 미확인',
  date_required: '전년 비교 날짜 미확인'
};
function comparison(date, lookup, amount, kind) {
  const result = comparePriorYear(date, lookup, amount);
  let status = result.status;
  let label = priorLabels[status];
  let basis = null;
  if (status === 'confirmed') {
    basis = kind === 'closed' ? 'actual_vs_final_actual' :
      amount === null ? 'no_current_forecast' : 'forecast_vs_final_actual';
    if (result.actual === 0) {
      status = 'zero_baseline';
      label = '전년 확정 매출 0원 · 증감률 계산 불가';
    } else if (amount === null) {
      label = '전년 확정 실적 확인 · 이번 달 예상액 계산 대기';
    } else {
      label = kind === 'closed' ? '확정 월 매출과 전년 동월 확정 실적 비교' :
        '이번 달 예상액과 전년 동월 확정 실적 비교';
    }
  }
  return {
    view: {status, label, month: result.month, actual: result.actual ?? null,
      changeRate: result.changeRate ?? null, basis},
    sources: (result.sourceRefs ?? []).map(ref => ({ref: sourceRef(ref), label: '전년 동월 확정 실적'}))
  };
}

function calendarInput(c, input, periodId) {
  if (!object(c)) fail('A2UI_REVENUE_CALENDAR_REQUIRED');
  scope(c, input, true);
  confirmed(c);
  if ((c.mode !== undefined && c.mode !== 'chat_month_calendar') ||
      (c.kind !== undefined && c.kind !== 'actual')) fail('A2UI_REVENUE_ACTUAL_REQUIRED');
  if (c.date !== input.asOf || c.date.slice(0, 7) !== periodId ||
      (c.month !== undefined && c.month !== periodId)) fail('A2UI_REVENUE_CURRENT_PERIOD_MISMATCH');
  if (c.through !== previousDay(input.asOf)) fail('A2UI_REVENUE_CUTOFF_MISMATCH');
  if (!whole(c.cumulativeRevenue)) fail('A2UI_REVENUE_AMOUNT_INVALID');
  sourceRef(c.sourceRef);
  if (!Array.isArray(c.closures) || c.closures.length > 31 ||
      !c.closures.every(d => validDay(d) && d.slice(0, 7) === periodId)) {
    fail('A2UI_REVENUE_CLOSURES_INVALID');
  }
  if (c.ownerDays != null) {
    if (!object(c.ownerDays)) fail('A2UI_REVENUE_WORKDAYS_INVALID');
    sourceRef(c.ownerDays.sourceRef);
    scope(c.ownerDays, input);
  }
  if (c.holidays != null) {
    if (!object(c.holidays) || !Array.isArray(c.holidays.dates) || c.holidays.dates.length > 31) {
      fail('A2UI_REVENUE_HOLIDAYS_INVALID');
    }
    sourceRef(c.holidays.sourceUrl);
  }
  return lookupFor(c.priorYearLookup, input);
}

/** Validate observed calendar input without calculating it or supplying missing facts. */
export function validateRevenueCalendarSource(calendar) {
  if (!object(calendar)) fail('A2UI_REVENUE_CALENDAR_REQUIRED');
  if (!validDay(calendar.date)) fail('A2UI_REVENUE_DATE_INVALID');
  if (!text(calendar.clinicRef, 200) || !text(calendar.basisRef, 200)) fail('A2UI_REVENUE_SCOPE_REQUIRED');
  calendarInput(calendar, {asOf: calendar.date, clinicRef: calendar.clinicRef, basisRef: calendar.basisRef},
    calendar.date.slice(0, 7));
}

function currentPeriod(row, input) {
  const c = row.calendar;
  const prior = calendarInput(c, input, row.id);
  // Goal calculations are outside this first screen. Do not let an unrelated goal
  // or a future extension change the pinned revenue computation.
  const raw = chatMonthCalendar({
    mode: 'chat_month_calendar', date: c.date, through: c.through,
    cumulativeRevenue: c.cumulativeRevenue, sourceRef: c.sourceRef,
    closures: c.closures, holidays: c.holidays, ownerDays: c.ownerDays,
    clinicRef: input.clinicRef, basisRef: input.basisRef, priorYearLookup: prior
  });
  if (raw.status === 'amount_out_of_range') fail('A2UI_REVENUE_AMOUNT_OUT_OF_RANGE');
  if (raw.status === 'actual_to_cutoff_required') fail('A2UI_REVENUE_CUTOFF_MISMATCH');
  if (!['calculated', 'not_started', 'no_workdays', 'workdays_required', 'check_workdays'].includes(raw.status)) {
    fail('A2UI_REVENUE_CALENDAR_INVALID');
  }
  const forecast = raw.monthForecast ?? null;
  const compared = comparison(c.date, prior, forecast, 'current');
  const notes = ['오늘 매출을 제외한 전일까지의 집계입니다.'];
  if (forecast !== null) notes.push(raw.forecastStatus === 'no_remaining_workdays'
    ? '남은 진료일이 없어 확인한 누계를 표시합니다. 월 마감 확정 여부는 별도입니다.'
    : '월 예상액은 전일까지의 하루 평균이 남은 진료일에도 이어진다는 추정입니다.');
  if (raw.status === 'not_started') notes.push('경과 진료일이 없어 일평균과 월 예상액은 아직 계산하지 않습니다.');
  if (raw.status === 'no_workdays') notes.push('확인한 이번 달 진료일이 없습니다. 일평균과 월 예상액을 계산하지 않습니다.');
  if (raw.status === 'workdays_required') notes.push('확인된 경과·전체 진료일이 필요합니다. 주말만 빼서 임의 계산하지 않습니다.');
  if (raw.status === 'check_workdays') notes.push('진료일 자료를 다시 확인해야 합니다. 일평균과 예상액을 보류합니다.');
  if (raw.workdays?.basis === 'owner_confirmed') notes.push('진료일 수는 사용자가 확인한 집계를 사용했습니다.');
  if (c.closures.length === 0) notes.push('알려주신 날 외에 추가 휴진이 없다는 가정입니다.');
  const revenueKind = raw.forecastStatus === 'no_remaining_workdays' ? 'actual' : 'estimate';
  return {
    id: row.id, label: row.label ?? row.id, kind: 'current', through: c.through, status: raw.status,
    metrics: [
      metric('revenue', '전일까지 누적 매출', raw.cumulativeRevenue, 'KRW'),
      metric('actualWorkdays', '경과 진료일', raw.workdays?.actualWorkdays, 'days'),
      metric('totalWorkdays', '월 전체 진료일', raw.workdays?.totalWorkdays, 'days'),
      metric('dailyAverage', '진료일당 평균', raw.dailyAverage, 'KRW'),
      metric('monthForecast', '월 예상 매출', forecast, 'KRW', revenueKind),
      metric('priorYearRevenue', '전년 동월 확정 매출', compared.view.actual, 'KRW'),
      metric('yearOnYear', '전년 동월 대비', compared.view.changeRate === null ? null : compared.view.changeRate * 100,
        'percent', revenueKind)
    ],
    comparison: compared.view,
    sources: sourceList([
      {ref: c.sourceRef, label: '전일까지 매출 원본'},
      raw.workdays && {ref: sourceRef(raw.workdays.workdaySourceRef), label: '진료일 근거'},
      ...compared.sources
    ]), notes
  };
}

function closedPeriod(row, input) {
  if (!validMonth(row.month) || row.month !== row.id || row.month >= input.asOf.slice(0, 7)) {
    fail('A2UI_REVENUE_CLOSED_PERIOD_INVALID');
  }
  if (!whole(row.amount)) fail('A2UI_REVENUE_AMOUNT_INVALID');
  sourceRef(row.sourceRef);
  const days = row.actualWorkdays ?? null;
  if (days !== null && (!whole(days) || days > maxWeekdays(row.month) || (!days && row.amount !== 0))) {
    fail('A2UI_REVENUE_WORKDAYS_INVALID');
  }
  const prior = lookupFor(row.priorYearLookup, input);
  const compared = comparison(row.month + '-01', prior, row.amount, 'closed');
  return {
    id: row.id, label: row.label ?? row.id, kind: 'closed', through: lastDay(row.month), status: 'closed',
    metrics: [
      metric('revenue', '확정 월 매출', row.amount, 'KRW'),
      metric('actualWorkdays', '실제 진료일', days, 'days'),
      metric('dailyAverage', '진료일당 평균', days ? row.amount / days : null, 'KRW'),
      metric('priorYearRevenue', '전년 동월 확정 매출', compared.view.actual, 'KRW'),
      metric('yearOnYear', '전년 동월 대비', compared.view.changeRate === null ? null : compared.view.changeRate * 100, 'percent')
    ],
    comparison: compared.view,
    sources: sourceList([{ref: row.sourceRef, label: '확정 월 매출 원본'}, ...compared.sources]),
    notes: ['마감이 확인된 월 실적입니다.',
      ...(days === null ? ['실제 진료일이 없어 일평균을 표시하지 않습니다.'] : []),
      ...(days === 0 ? ['확인된 진료일이 0일이므로 일평균을 계산하지 않습니다.'] : [])]
  };
}

export function buildRevenueModel(input) {
  if (!object(input)) fail('A2UI_REVENUE_INPUT_INVALID');
  let size;
  try { size = Buffer.byteLength(JSON.stringify(input), 'utf8'); } catch { fail('A2UI_REVENUE_INPUT_INVALID'); }
  if (size > 128 * 1024) fail('A2UI_REVENUE_INPUT_TOO_LARGE');
  if (!text(input.taskId, 128) || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/.test(input.taskId)) fail('A2UI_REVENUE_TASK_REQUIRED');
  if (!text(input.sourceRevision, 200)) fail('A2UI_REVENUE_REVISION_REQUIRED');
  if (!validDay(input.asOf)) fail('A2UI_REVENUE_DATE_INVALID');
  if (!text(input.clinicRef, 200) || !text(input.basisRef, 200)) fail('A2UI_REVENUE_SCOPE_REQUIRED');
  if (own(input, 'currency') && input.currency !== 'KRW') fail('A2UI_REVENUE_CURRENCY_UNSUPPORTED');
  if (!Array.isArray(input.periods) || input.periods.length < 1 || input.periods.length > 12) fail('A2UI_REVENUE_PERIODS_INVALID');
  const ids = new Set();
  for (const row of input.periods) {
    if (!object(row) || !validMonth(row.id) || !['current', 'closed'].includes(row.kind)) fail('A2UI_REVENUE_PERIOD_INVALID');
    if (ids.has(row.id)) fail('A2UI_REVENUE_PERIOD_DUPLICATE');
    ids.add(row.id);
    if (row.label !== undefined && !text(row.label, 80)) fail('A2UI_REVENUE_LABEL_INVALID');
    scope(row, input);
    confirmed(row);
  }
  if (!ids.has(input.selectedPeriod)) fail('A2UI_REVENUE_SELECTION_INVALID');
  const periods = input.periods.map(row => row.kind === 'current' ? currentPeriod(row, input) : closedPeriod(row, input));
  return {
    schema: REVENUE_MODEL_SCHEMA, taskId: input.taskId, sourceRevision: input.sourceRevision,
    asOf: input.asOf, selectedPeriod: input.selectedPeriod, periods, readOnly: true
  };
}
