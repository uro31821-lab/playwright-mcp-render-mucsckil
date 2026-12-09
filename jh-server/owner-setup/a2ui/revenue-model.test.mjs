import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {buildRevenueModel} from './revenue-model.mjs';
import {chatMonthCalendar} from './vendor/revenue-v466.mjs';

// Synthetic clinic aggregates only: these are not the owner's financial records.
const scope = {clinicRef: 'synthetic-clinic', basisRef: 'synthetic-gross'};
function prior(amount = 80000000, overrides = {}) {
  return {status: 'read', ...scope, records: [{month: '2025-12', ...scope,
    currency: 'KRW', kind: 'final_month_total', amount, sourceRef: 'fixture:2025-12-final', ...overrides}]};
}
function fixture() {
  return {taskId: 'synthetic-revenue-task', sourceRevision: 'fixture-v1', asOf: '2026-12-09', ...scope,
    selectedPeriod: '2026-12', periods: [{id: '2026-12', label: '이번 달', kind: 'current', calendar: {
      mode: 'chat_month_calendar', date: '2026-12-09', through: '2026-12-08', ...scope,
      currency: 'KRW', confirmed: true, complete: true, cumulativeRevenue: 24000000,
      sourceRef: 'fixture:2026-12-through-08', closures: [],
      ownerDays: {confirmed: true, date: '2026-12-09', actualWorkdays: 6, totalWorkdays: 22, sourceRef: 'fixture:workdays'},
      priorYearLookup: prior()
    }}, {id: '2026-11', label: '지난달', kind: 'closed', month: '2026-11', amount: 70000000,
      actualWorkdays: 20, sourceRef: 'fixture:2026-11-final'}]};
}
const values = period => Object.fromEntries(period.metrics.map(m => [m.id, m.value]));
function rejects(change, code) {
  const data = fixture(); change(data);
  assert.throws(() => buildRevenueModel(data), error => error.code === code);
}

test('vendor calculator bytes match the pinned first-party receipt', () => {
  const receipt = JSON.parse(readFileSync(new URL('./vendor/source.json', import.meta.url), 'utf8'));
  const bytes = readFileSync(new URL('./vendor/revenue-v466.mjs', import.meta.url));
  assert.equal(bytes.length, receipt.sizeBytes);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), receipt.sha256);
  assert.equal(receipt.release, 466);
  assert.deepEqual(receipt.dependenciesAdded, []);
});

test('current-period view exactly reuses legacy calculation and preserves input', () => {
  const input = fixture(), before = structuredClone(input);
  const result = buildRevenueModel(input), current = result.periods[0];
  const legacy = chatMonthCalendar(input.periods[0].calendar), v = values(current);
  assert.equal(result.schema, 'jh.a2ui.revenue.v1');
  assert.equal(result.readOnly, true);
  assert.equal(result.taskId, input.taskId);
  assert.equal(result.sourceRevision, input.sourceRevision);
  assert.equal(current.through, '2026-12-08');
  assert.equal(v.revenue, legacy.cumulativeRevenue);
  assert.equal(v.dailyAverage, legacy.dailyAverage);
  assert.equal(v.monthForecast, legacy.monthForecast);
  assert.equal(current.comparison.changeRate, legacy.priorYear.changeRate);
  assert.equal(v.yearOnYear, legacy.priorYear.changeRate * 100);
  assert.equal(v.monthForecast, 88000000);
  assert.equal(current.metrics.find(m => m.id === 'monthForecast').kind, 'estimate');
  assert.deepEqual(input, before);
});

test('period selection changes only selectedPeriod and preserves all precomputed values', () => {
  const input = fixture(), initial = buildRevenueModel(input);
  input.selectedPeriod = '2026-11';
  const selected = buildRevenueModel(input);
  assert.equal(selected.selectedPeriod, '2026-11');
  assert.deepEqual(selected.periods, initial.periods);
  const closed = selected.periods[1];
  assert.equal(closed.through, '2026-11-30');
  assert.equal(values(closed).revenue, 70000000);
  assert.equal(values(closed).dailyAverage, 3500000);
  assert.equal(closed.metrics.some(m => m.id === 'monthForecast'), false);
});

test('do not round a daily average before calculating the monthly forecast', () => {
  const input = fixture(); input.periods[0].calendar.cumulativeRevenue = 100;
  const p = buildRevenueModel(input).periods[0], v = values(p);
  assert.equal(v.dailyAverage, 100 / 6);
  assert.equal(v.monthForecast, (100 / 6) * 22);
  assert.notEqual(v.monthForecast, Math.round(100 / 6) * 22);
});

test('zero revenue remains zero, missing workdays remain null', () => {
  const input = fixture(); input.periods[0].calendar.cumulativeRevenue = 0;
  assert.equal(values(buildRevenueModel(input).periods[0]).monthForecast, 0);
  delete input.periods[0].calendar.ownerDays;
  const p = buildRevenueModel(input).periods[0], v = values(p);
  assert.equal(p.status, 'workdays_required');
  assert.equal(v.revenue, 0);
  assert.equal(v.actualWorkdays, null);
  assert.equal(v.dailyAverage, null);
  assert.equal(v.monthForecast, null);
  assert.equal(p.comparison.actual, 80000000);
  assert.equal(p.comparison.changeRate, null);
});

test('calendar without holiday verification is not silently treated as official', () => {
  const input = fixture(); const c = input.periods[0].calendar;
  delete c.ownerDays;
  c.holidays = {month: '2026-12', dates: [], complete: false,
    checkedOn: '2026-12-09', sourceUrl: 'https://www.kasi.re.kr/fixture'};
  assert.equal(buildRevenueModel(input).periods[0].status, 'workdays_required');
  c.holidays.complete = true;
  c.holidays.dates = ['2026-12-25'];
  const p = buildRevenueModel(input).periods[0];
  assert.equal(p.status, 'calculated');
  assert.equal(values(p).totalWorkdays, 22);
  assert.equal(p.sources.some(s => s.ref === c.holidays.sourceUrl), true);
});

test('first day cannot reuse last month cumulative revenue', () => {
  const input = fixture(), c = input.periods[0].calendar;
  input.asOf = c.date = c.ownerDays.date = '2026-12-01'; c.through = '2026-11-30';
  c.ownerDays.actualWorkdays = 0; c.cumulativeRevenue = 0;
  const p = buildRevenueModel(input).periods[0];
  assert.equal(p.status, 'not_started');
  assert.equal(values(p).revenue, 0);
  assert.equal(values(p).monthForecast, null);
  c.cumulativeRevenue = 70000000;
  assert.throws(() => buildRevenueModel(input), e => e.code === 'A2UI_REVENUE_CUTOFF_MISMATCH');
});

test('missing, conflicting, inaccessible and zero prior-year totals remain distinct', () => {
  const input = fixture(), c = input.periods[0].calendar;
  delete c.priorYearLookup;
  assert.equal(buildRevenueModel(input).periods[0].comparison.status, 'not_checked');
  c.priorYearLookup = {...prior(), records: []};
  assert.equal(buildRevenueModel(input).periods[0].comparison.status, 'not_found_in_read_sources');
  c.priorYearLookup = {status: 'access_denied'};
  assert.equal(buildRevenueModel(input).periods[0].comparison.status, 'access_denied');
  c.priorYearLookup = {status: 'read_failed'};
  assert.equal(buildRevenueModel(input).periods[0].comparison.status, 'read_failed');
  c.priorYearLookup = prior();
  c.priorYearLookup.records.push({...c.priorYearLookup.records[0], amount: 80000001, sourceRef: 'fixture:conflict'});
  const conflict = buildRevenueModel(input).periods[0];
  assert.equal(conflict.comparison.status, 'conflicting_totals');
  assert.equal(conflict.comparison.actual, null);
  assert.equal(values(conflict).yearOnYear, null);
  c.priorYearLookup = prior(0);
  const zero = buildRevenueModel(input).periods[0];
  assert.equal(zero.comparison.status, 'zero_baseline');
  assert.equal(zero.comparison.actual, 0);
  assert.equal(zero.comparison.changeRate, null);
});

test('closed-month comparison uses final actuals with an explicit basis', () => {
  const input = fixture(), closed = input.periods[1];
  closed.priorYearLookup = prior(50000000, {month: '2025-11'});
  const p = buildRevenueModel(input).periods[1];
  assert.equal(p.comparison.basis, 'actual_vs_final_actual');
  assert.equal(p.comparison.changeRate, 0.4);
  assert.equal(values(p).yearOnYear, 40);
  delete closed.actualWorkdays;
  assert.equal(values(buildRevenueModel(input).periods[1]).dailyAverage, null);
  closed.amount = 0; closed.actualWorkdays = 0;
  assert.equal(values(buildRevenueModel(input).periods[1]).revenue, 0);
  assert.equal(values(buildRevenueModel(input).periods[1]).dailyAverage, null);
});

test('explicit legacy not_checked is valid for current and closed canonical requests', () => {
  const input = fixture();
  input.periods[0].calendar.priorYearLookup = {status: 'not_checked'};
  input.periods[1].priorYearLookup = {status: 'not_checked'};
  const result = buildRevenueModel(input);
  for (const period of result.periods) {
    assert.equal(period.comparison.status, 'not_checked');
    assert.equal(period.comparison.label, '전년 자료 없음 · 아직 조회하지 않음');
    assert.equal(period.comparison.actual, null);
    assert.equal(period.comparison.changeRate, null);
    assert.equal(values(period).yearOnYear, null);
  }
  assert.equal(values(result.periods[0]).monthForecast, 88000000);
  assert.equal(values(result.periods[1]).revenue, 70000000);
  input.periods[0].calendar.priorYearLookup.clinicRef = 'different';
  assert.throws(() => buildRevenueModel(input), error => error.code === 'A2UI_REVENUE_SCOPE_MISMATCH');
});

test('today, future, duplicate and unlisted periods are rejected', () => {
  rejects(d => { d.periods[0].calendar.through = '2026-12-09'; }, 'A2UI_REVENUE_CUTOFF_MISMATCH');
  rejects(d => { d.periods[0].calendar.date = '2026-12-10'; }, 'A2UI_REVENUE_CURRENT_PERIOD_MISMATCH');
  rejects(d => { d.periods[1].id = d.periods[1].month = '2027-01'; }, 'A2UI_REVENUE_CLOSED_PERIOD_INVALID');
  rejects(d => { d.periods.push(structuredClone(d.periods[1])); }, 'A2UI_REVENUE_PERIOD_DUPLICATE');
  rejects(d => { d.selectedPeriod = '2025-01'; }, 'A2UI_REVENUE_SELECTION_INVALID');
  rejects(d => { d.asOf = '2026-02-30'; }, 'A2UI_REVENUE_DATE_INVALID');
});

test('scope, currency and explicitly provisional aggregates are rejected', () => {
  rejects(d => { d.periods[0].calendar.clinicRef = 'different'; }, 'A2UI_REVENUE_SCOPE_MISMATCH');
  rejects(d => { d.periods[1].basisRef = 'different'; }, 'A2UI_REVENUE_SCOPE_MISMATCH');
  rejects(d => { d.periods[0].calendar.priorYearLookup.records[0].clinicRef = 'different'; }, 'A2UI_REVENUE_SCOPE_MISMATCH');
  rejects(d => { d.periods[0].calendar.currency = 'USD'; }, 'A2UI_REVENUE_CURRENCY_UNSUPPORTED');
  rejects(d => { d.periods[0].calendar.confirmed = false; }, 'A2UI_REVENUE_ACTUAL_REQUIRED');
  rejects(d => { d.periods[0].calendar.complete = false; }, 'A2UI_REVENUE_ACTUAL_REQUIRED');
  rejects(d => { d.periods[1].superseded = true; }, 'A2UI_REVENUE_ACTUAL_REQUIRED');
  for (const flag of ['partial', 'hypothetical', 'corrected']) {
    rejects(d => { d.periods[0].calendar[flag] = true; }, 'A2UI_REVENUE_ACTUAL_REQUIRED');
    rejects(d => { d.periods[0].calendar.priorYearLookup.records[0][flag] = true; }, 'A2UI_REVENUE_ACTUAL_REQUIRED');
    rejects(d => { d.periods[1][flag] = true; }, 'A2UI_REVENUE_ACTUAL_REQUIRED');
  }
});

test('fractional, unsafe, missing and overflowing financial values are rejected', () => {
  for (const amount of [undefined, -1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
    rejects(d => { d.periods[0].calendar.cumulativeRevenue = amount; }, 'A2UI_REVENUE_AMOUNT_INVALID');
  }
  rejects(d => { d.periods[0].calendar.cumulativeRevenue = Number.MAX_SAFE_INTEGER; }, 'A2UI_REVENUE_AMOUNT_OUT_OF_RANGE');
  rejects(d => { d.periods[1].amount = 12.5; }, 'A2UI_REVENUE_AMOUNT_INVALID');
  rejects(d => { d.periods[1].actualWorkdays = 99; }, 'A2UI_REVENUE_WORKDAYS_INVALID');
  rejects(d => { d.periods[1].actualWorkdays = 0; }, 'A2UI_REVENUE_WORKDAYS_INVALID');
});

test('credential-bearing links and oversized data cannot enter the view', () => {
  rejects(d => { d.periods[1].sourceRef = 'https://name:secret@example.com/source'; }, 'A2UI_REVENUE_SOURCE_INVALID');
  rejects(d => { d.periods[1].sourceRef = 'https://example.com/?api_key=secret'; }, 'A2UI_REVENUE_SOURCE_INVALID');
  rejects(d => { d.sourceRevision = 'x\nnot-a-revision'; }, 'A2UI_REVENUE_REVISION_REQUIRED');
  rejects(d => { d.extra = 'x'.repeat(128 * 1024); }, 'A2UI_REVENUE_INPUT_TOO_LARGE');
  rejects(d => { d.periods = Array(13).fill(d.periods[0]); }, 'A2UI_REVENUE_PERIODS_INVALID');
});
