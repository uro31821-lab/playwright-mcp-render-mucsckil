import test from 'node:test';
import assert from 'node:assert/strict';
import {buildRevenueRequestFromCalendar} from './request-builder.mjs';
import {buildRevenueModel} from './revenue-model.mjs';
import {revenueFixture} from './fixtures.mjs';
import {chatMonthCalendar} from './vendor/revenue-v466.mjs';

// Public synthetic clinic aggregates only. No owner or real financial data.
const bindingKey = '1'.repeat(64);
const source = () => revenueFixture().periods[0].calendar;
const build = calendar => buildRevenueRequestFromCalendar(calendar, {bindingKey});
const values = period => Object.fromEntries(period.metrics.map(metric => [metric.id, metric.value]));
function reverseKeys(value) {
  if (Array.isArray(value)) return value.map(reverseKeys);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).reverse().map(([key, entry]) => [key, reverseKeys(entry)]));
  }
  return value;
}
function rejects(change, code) {
  const calendar = source(); change(calendar);
  assert.throws(() => build(calendar), error => error.code === code);
}

test('observed calendar becomes one current period with exact legacy results and no source mutation', () => {
  const calendar = source(); calendar.cumulativeRevenue = 100;
  const before = structuredClone(calendar), request = build(calendar);
  const result = buildRevenueModel(request), legacy = chatMonthCalendar(calendar);
  assert.deepEqual(Object.keys(request).sort(), ['asOf', 'basisRef', 'clinicRef', 'periods',
    'selectedPeriod', 'sourceRevision', 'taskId']);
  assert.match(request.taskId, /^revenue-[a-f0-9]{64}$/);
  assert.match(request.sourceRevision, /^sha256:[a-f0-9]{64}$/);
  assert.equal(request.asOf, calendar.date);
  assert.equal(request.selectedPeriod, '2026-12');
  assert.equal(request.periods.length, 1);
  assert.equal(request.periods[0].kind, 'current');
  assert.equal(request.periods[0].label, '2026년 12월');
  assert.equal(values(result.periods[0]).dailyAverage, legacy.dailyAverage);
  assert.equal(values(result.periods[0]).monthForecast, legacy.monthForecast);
  assert.equal(result.periods[0].comparison.changeRate, legacy.priorYear.changeRate);
  assert.equal(JSON.stringify(request).includes(bindingKey), false);
  assert.deepEqual(calendar, before);
  request.periods[0].calendar.ownerDays.totalWorkdays = 1;
  request.periods[0].calendar.closures.push('2026-12-10');
  request.periods[0].calendar.priorYearLookup.records[0].amount = 1;
  assert.deepEqual(calendar, before, 'request must not share mutable source objects');
});

test('canonical revision ignores object key order, goals and calculated display values', () => {
  const calendar = source(), initial = build(calendar);
  const withNonDisplay = {...reverseKeys(calendar), goal: {amount: 99999999, status: 'owner_hypothetical'},
    dailyAverage: 1, monthForecast: 1, workdays: {actualWorkdays: 99}, taskId: 'caller-id', sourceRevision: 'caller-revision'};
  withNonDisplay.priorYearLookup.records[0].actualWorkdays = 20;
  const changed = build(withNonDisplay);
  assert.deepEqual(changed, initial);
  assert.equal(Object.hasOwn(changed.periods[0].calendar, 'goal'), false);
  assert.equal(Object.hasOwn(changed.periods[0].calendar, 'monthForecast'), false);
  assert.equal(Object.hasOwn(changed.periods[0].calendar, 'workdays'), false);
  assert.equal(Object.hasOwn(changed.periods[0].calendar.priorYearLookup.records[0], 'actualWorkdays'), false);
});

test('actual source changes revise content while same month retains its task', () => {
  const initial = build(source());
  for (const change of [
    calendar => { calendar.cumulativeRevenue += 1; },
    calendar => { calendar.sourceRef = 'synthetic:revised-source'; },
    calendar => { calendar.ownerDays.sourceRef = 'synthetic:revised-workdays'; },
    calendar => { calendar.ownerDays.totalWorkdays = 21; },
    calendar => { calendar.priorYearLookup.records[0].amount += 1; },
    calendar => { calendar.date = calendar.ownerDays.date = '2026-12-10'; calendar.through = '2026-12-09'; }
  ]) {
    const calendar = source(); change(calendar);
    const next = build(calendar);
    assert.equal(next.taskId, initial.taskId);
    assert.notEqual(next.sourceRevision, initial.sourceRevision);
  }
  const otherSession = buildRevenueRequestFromCalendar(source(), {bindingKey: '2'.repeat(64)});
  assert.notEqual(otherSession.taskId, initial.taskId);
  assert.equal(otherSession.sourceRevision, initial.sourceRevision);
  for (const key of ['clinicRef', 'basisRef']) {
    const calendar = source(); delete calendar.priorYearLookup; calendar[key] += '-other';
    const base = source(); delete base.priorYearLookup;
    assert.notEqual(build(calendar).taskId, build(base).taskId);
    assert.notEqual(build(calendar).sourceRevision, build(base).sourceRevision);
  }
  const nextMonth = source();
  nextMonth.date = nextMonth.ownerDays.date = '2027-01-11'; nextMonth.through = '2027-01-10';
  nextMonth.ownerDays.totalWorkdays = 21;
  assert.notEqual(build(nextMonth).taskId, initial.taskId);
});

test('authenticated binding and observed date, cutoff, amount, source and scope are never invented', () => {
  for (const invalid of [undefined, null, '', 'caller-conversation-id', '0'.repeat(63), 'z'.repeat(64)]) {
    assert.throws(() => buildRevenueRequestFromCalendar(source(), {bindingKey: invalid}),
      error => error.code === 'A2UI_REVENUE_BINDING_REQUIRED');
  }
  for (const [key, code] of [
    ['date', 'A2UI_REVENUE_DATE_INVALID'], ['through', 'A2UI_REVENUE_CUTOFF_MISMATCH'],
    ['cumulativeRevenue', 'A2UI_REVENUE_AMOUNT_INVALID'], ['sourceRef', 'A2UI_REVENUE_SOURCE_REQUIRED'],
    ['closures', 'A2UI_REVENUE_CLOSURES_INVALID'], ['clinicRef', 'A2UI_REVENUE_SCOPE_REQUIRED'],
    ['basisRef', 'A2UI_REVENUE_SCOPE_REQUIRED']
  ]) rejects(calendar => { delete calendar[key]; }, code);
  rejects(calendar => { calendar.date = '2026-02-30'; }, 'A2UI_REVENUE_DATE_INVALID');
  rejects(calendar => { calendar.through = calendar.date; }, 'A2UI_REVENUE_CUTOFF_MISMATCH');
  rejects(calendar => { calendar.month = '2026-11'; }, 'A2UI_REVENUE_CURRENT_PERIOD_MISMATCH');
  rejects(calendar => { calendar.ownerDays.clinicRef = 'synthetic-other'; }, 'A2UI_REVENUE_SCOPE_MISMATCH');
  rejects(calendar => { calendar.sourceRef = 'https://example.invalid/?api_key=synthetic'; }, 'A2UI_REVENUE_SOURCE_INVALID');
});

test('projection cannot promote explicitly provisional calendar or prior-year sources', () => {
  for (const [key, value, code] of [
    ['mode', 'chat_goal_date', 'A2UI_REVENUE_ACTUAL_REQUIRED'],
    ['kind', 'estimate', 'A2UI_REVENUE_ACTUAL_REQUIRED'],
    ['confirmed', false, 'A2UI_REVENUE_ACTUAL_REQUIRED'],
    ['complete', false, 'A2UI_REVENUE_ACTUAL_REQUIRED'],
    ['superseded', true, 'A2UI_REVENUE_ACTUAL_REQUIRED'],
    ['currency', 'USD', 'A2UI_REVENUE_CURRENCY_UNSUPPORTED']
  ]) rejects(calendar => { calendar[key] = value; }, code);
  for (const flag of ['partial', 'hypothetical', 'corrected']) {
    rejects(calendar => { calendar[flag] = true; }, 'A2UI_REVENUE_ACTUAL_REQUIRED');
    rejects(calendar => { calendar.priorYearLookup.records[0][flag] = true; }, 'A2UI_REVENUE_ACTUAL_REQUIRED');
    const calendar = source(); calendar[flag] = false;
    assert.equal(buildRevenueModel(build(calendar)).periods[0].status, 'calculated');
  }
});

test('not-checked, denied and failed prior lookups retain distinct missing-data states', () => {
  for (const status of ['not_checked', 'access_denied', 'read_failed']) {
    const calendar = source(); calendar.priorYearLookup = {status};
    const request = build(calendar), period = buildRevenueModel(request).periods[0];
    assert.deepEqual(request.periods[0].calendar.priorYearLookup, {status});
    assert.equal(period.comparison.status, status);
    assert.equal(period.comparison.actual, null);
    assert.equal(values(period).yearOnYear, null);
    assert.equal(values(period).monthForecast, 44000000);
  }
});

test('unknown or unconfirmed workday evidence remains unavailable rather than being filled in', () => {
  const calendar = source(); delete calendar.ownerDays;
  let period = buildRevenueModel(build(calendar)).periods[0];
  assert.equal(period.status, 'workdays_required');
  assert.equal(values(period).revenue, 12000000);
  assert.equal(values(period).dailyAverage, null);
  assert.equal(values(period).monthForecast, null);
  calendar.ownerDays = {...source().ownerDays, confirmed: false};
  period = buildRevenueModel(build(calendar)).periods[0];
  assert.equal(period.status, 'check_workdays');
  assert.equal(values(period).monthForecast, null);
  delete calendar.ownerDays;
  calendar.holidays = {month: '2026-12', dates: [], complete: false,
    checkedOn: '2026-12-09', sourceUrl: 'https://www.kasi.re.kr/synthetic'};
  period = buildRevenueModel(build(calendar)).periods[0];
  assert.equal(period.status, 'workdays_required');
  assert.equal(values(period).monthForecast, null);
  calendar.holidays.complete = true; calendar.holidays.dates = ['2026-12-25'];
  period = buildRevenueModel(build(calendar)).periods[0];
  assert.equal(period.status, 'calculated');
  assert.equal(values(period).totalWorkdays, 22);
  assert.equal(period.sources.some(row => row.ref === calendar.holidays.sourceUrl), true);
});
