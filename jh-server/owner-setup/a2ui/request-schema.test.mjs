import test from 'node:test';
import assert from 'node:assert/strict';
import {z} from 'zod';
import {createRevenueRequestSchema, CALENDAR_SOURCE_UNCERTAINTY_FLAGS} from './request-schema.mjs';
import {revenueFixture} from './fixtures.mjs';
import {buildRevenueModel} from './revenue-model.mjs';
import {buildRevenueRequestFromCalendar} from './request-builder.mjs';

const schema = createRevenueRequestSchema(z);
const calendarSource = () => ({kind: 'calendar_source', calendar: revenueFixture().periods[0].calendar});
const sourceGoal = calendar => ({status: 'owner_confirmed', amount: 50000000, month: '2026-12',
  currency: 'KRW', clinicRef: calendar.clinicRef, basisRef: calendar.basisRef,
  targetRef: 'synthetic-goal-v1', sourceRef: 'synthetic-goal-source'});
const buildSource = input => buildRevenueRequestFromCalendar(schema.parse(input).calendar, {bindingKey: 'a'.repeat(64)});

test('canonical current and closed inputs retain their original values and model results', () => {
  const original = revenueFixture();
  const parsed = schema.parse(original);
  assert.deepEqual(parsed, original);
  assert.deepEqual(buildRevenueModel(parsed), buildRevenueModel(original));
  const source = schema.parse(calendarSource());
  const built = buildRevenueRequestFromCalendar(source.calendar, {bindingKey: 'a'.repeat(64)});
  assert.deepEqual(schema.parse(built), built);
  assert.deepEqual(buildRevenueModel(built).periods[0].metrics, buildRevenueModel(original).periods[0].metrics);
  const longScope = structuredClone(original);
  longScope.sourceRevision = 'v'.repeat(200);
  assert.equal(schema.parse(longScope).sourceRevision.length, 200);
  for (const taskId of ['has space', '_starts_with_underscore', 'x'.repeat(129)]) {
    assert.equal(schema.safeParse({...original, taskId}).success, false);
  }
});

test('calendar source strips unrelated top-level fields but never manufactures or confirms facts', () => {
  const input = calendarSource();
  Object.assign(input.calendar, {goal: sourceGoal(input.calendar), monthForecast: 999, dailyAverage: 999,
    workdays: {total: 99}, taskId: 'caller-task', sourceRevision: 'caller-revision', bindingKey: 'caller-binding'});
  input.calendar.confirmed = false;
  input.calendar.complete = false;
  input.calendar.superseded = true;
  for (const flag of CALENDAR_SOURCE_UNCERTAINTY_FLAGS) input.calendar[flag] = true;
  const parsed = schema.parse(input);
  for (const key of ['monthForecast', 'dailyAverage', 'workdays', 'taskId', 'sourceRevision', 'bindingKey']) assert.equal(Object.hasOwn(parsed.calendar, key), false);
  assert.deepEqual(parsed.calendar.goal, input.calendar.goal);
  assert.equal(parsed.calendar.confirmed, false);
  assert.equal(parsed.calendar.complete, false);
  assert.equal(parsed.calendar.superseded, true);
  for (const flag of CALENDAR_SOURCE_UNCERTAINTY_FLAGS) assert.equal(parsed.calendar[flag], true);
  assert.throws(() => buildRevenueRequestFromCalendar(parsed.calendar, {bindingKey: 'a'.repeat(64)}),
    error => error.code === 'A2UI_REVENUE_ACTUAL_REQUIRED');
  for (const key of ['date', 'through', 'cumulativeRevenue', 'sourceRef', 'closures', 'clinicRef', 'basisRef']) {
    const missing = calendarSource(); delete missing.calendar[key];
    assert.equal(schema.safeParse(missing).success, false, key);
  }
  assert.equal(schema.safeParse({kind: 'calendar_source', calendar: {monthForecast: 44000000}}).success, false);
});

test('legacy goal is explicit in both request forms but cannot change calculations or the source revision', () => {
  const canonical = revenueFixture(), baseline = buildRevenueModel(canonical);
  canonical.periods[0].calendar.goal = sourceGoal(canonical.periods[0].calendar);
  assert.deepEqual(schema.parse(canonical).periods[0].calendar.goal, canonical.periods[0].calendar.goal);
  assert.deepEqual(buildRevenueModel(schema.parse(canonical)), baseline);

  const input = calendarSource(), original = buildSource(input);
  input.calendar.goal = sourceGoal(input.calendar);
  assert.deepEqual(schema.parse(input).calendar.goal, input.calendar.goal);
  assert.deepEqual(buildSource(input), original);
  Object.assign(input.calendar.goal, {amount: 60000000, status: 'owner_hypothetical', superseded: true});
  assert.deepEqual(buildSource(input), original);
  input.calendar.goal = {status: 'not_confirmed'};
  assert.deepEqual(buildSource(input), original, 'known incomplete goals are not filled in or used');
  input.calendar.goal.unrecognized = 'synthetic-only';
  assert.equal(schema.safeParse(input).success, false, 'known goal fields do not enable arbitrary passthrough');
});

test('prior source metadata and false uncertainty markers remain compatible without changing the view', () => {
  const canonical = revenueFixture(), baseline = buildRevenueModel(canonical);
  const current = canonical.periods[0].calendar, record = current.priorYearLookup.records[0];
  record.actualWorkdays = 20;
  for (const flag of CALENDAR_SOURCE_UNCERTAINTY_FLAGS) {
    current[flag] = record[flag] = canonical.periods[1][flag] = false;
  }
  const parsed = schema.parse(canonical);
  assert.equal(parsed.periods[0].calendar.priorYearLookup.records[0].actualWorkdays, 20);
  assert.deepEqual(buildRevenueModel(parsed), baseline);

  const initial = buildSource(calendarSource());
  const raw = {kind: 'calendar_source', calendar: structuredClone(current)};
  assert.deepEqual(buildSource(raw), initial, 'unused prior workdays and false markers do not revise display input');
  assert.equal(Object.hasOwn(buildSource(raw).periods[0].calendar.priorYearLookup.records[0], 'actualWorkdays'), false);
  for (const flag of CALENDAR_SOURCE_UNCERTAINTY_FLAGS) {
    for (const location of ['calendar', 'prior']) {
      const candidate = structuredClone(canonical);
      const calendar = candidate.periods[0].calendar;
      (location === 'calendar' ? calendar : calendar.priorYearLookup.records[0])[flag] = true;
      assert.equal(schema.safeParse(candidate).success, true, 'schema must preserve the refusal marker');
      assert.throws(() => buildRevenueModel(schema.parse(candidate)), error => error.code === 'A2UI_REVENUE_ACTUAL_REQUIRED');
      const source = {kind: 'calendar_source', calendar};
      assert.equal(schema.safeParse(source).success, true);
      assert.throws(() => buildSource(source), error => error.code === 'A2UI_REVENUE_ACTUAL_REQUIRED');
    }
  }
});

test('nonfinal prior figures defer comparison while malformed final totals cannot use that branch', () => {
  const canonical = revenueFixture(), record = canonical.periods[0].calendar.priorYearLookup.records[0];
  record.kind = 'forecast'; record.amount = 100 / 3;
  const parsed = schema.parse(canonical);
  assert.equal(parsed.periods[0].calendar.priorYearLookup.records[0].amount, 100 / 3);
  const raw = {kind: 'calendar_source', calendar: canonical.periods[0].calendar};
  for (const model of [buildRevenueModel(parsed), buildRevenueModel(buildSource(raw))]) {
    const period = model.periods[0];
    assert.equal(period.comparison.status, 'final_total_unconfirmed');
    assert.equal(period.comparison.actual, null);
    assert.equal(period.comparison.changeRate, null);
    assert.equal(period.metrics.find(metric => metric.id === 'monthForecast').value, 44000000);
  }
  for (const amount of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const input = calendarSource();
    Object.assign(input.calendar.priorYearLookup.records[0], {kind: 'forecast', amount});
    assert.equal(schema.safeParse(input).success, false);
  }
  for (const amount of [100 / 3, -1, Number.MAX_SAFE_INTEGER + 1, null, undefined]) {
    const input = calendarSource(); input.calendar.priorYearLookup.records[0].amount = amount;
    assert.equal(schema.safeParse(input).success, false, 'final month totals require safe whole won');
  }
  for (const currency of ['USD', undefined]) {
    const input = calendarSource(); input.calendar.priorYearLookup.records[0].currency = currency;
    assert.equal(schema.safeParse(input).success, false, 'final month totals require explicit KRW');
  }
});

test('missing workday or holiday evidence remains absent and preserves deferred calculations', () => {
  const original = revenueFixture();
  delete original.periods[0].calendar.ownerDays;
  const parsed = schema.parse(original);
  assert.equal(Object.hasOwn(parsed.periods[0].calendar, 'ownerDays'), false);
  assert.equal(Object.hasOwn(parsed.periods[0].calendar, 'holidays'), false);
  assert.equal(buildRevenueModel(parsed).periods[0].status, 'workdays_required');
  const source = calendarSource();
  delete source.calendar.ownerDays;
  source.calendar.holidays = {month: '2026-12', dates: [], complete: false,
    checkedOn: '2026-12-09', sourceUrl: 'https://www.kasi.re.kr/fixture'};
  assert.equal(schema.parse(source).calendar.holidays.complete, false);
  source.calendar.ownerDays = null; source.calendar.holidays = null;
  assert.equal(schema.parse(source).calendar.ownerDays, null);
});

test('prior-year lookup distinguishes unread, failed, denied and empty successful reads', () => {
  for (const status of ['not_checked', 'access_denied', 'read_failed']) {
    const source = calendarSource(); source.calendar.priorYearLookup = {status};
    assert.deepEqual(schema.parse(source).calendar.priorYearLookup, {status});
  }
  const source = calendarSource();
  source.calendar.priorYearLookup.records = [];
  assert.equal(schema.parse(source).calendar.priorYearLookup.status, 'read');
  assert.deepEqual(schema.parse(source).calendar.priorYearLookup.records, []);
  delete source.calendar.priorYearLookup.records;
  assert.equal(schema.safeParse(source).success, false);
});

test('undefined request and nested evidence fields are rejected instead of forwarded', () => {
  for (const key of ['taskId', 'sourceRevision', 'bindingKey']) {
    assert.equal(schema.safeParse({...calendarSource(), [key]: 'caller-value'}).success, false);
  }
  const mutators = [
    input => { input.patientName = 'synthetic-only'; },
    input => { input.periods[0].patientName = 'synthetic-only'; },
    input => { input.periods[0].calendar.ownerDays.patientName = 'synthetic-only'; },
    input => { input.periods[0].calendar.priorYearLookup.records[0].patientName = 'synthetic-only'; }
  ];
  for (const mutate of mutators) { const input = revenueFixture(); mutate(input); assert.equal(schema.safeParse(input).success, false); }
});

test('amounts and confirmation flags are typed without coercion', () => {
  for (const amount of ['12000000', -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    const source = calendarSource(); source.calendar.cumulativeRevenue = amount;
    assert.equal(schema.safeParse(source).success, false);
  }
  for (const flag of ['confirmed', ...CALENDAR_SOURCE_UNCERTAINTY_FLAGS]) {
    const source = calendarSource(); source.calendar[flag] = 'true';
    assert.equal(schema.safeParse(source).success, false);
  }
  const source = calendarSource(); source.calendar.date = '2026-02-30';
  assert.equal(schema.safeParse(source).success, false);
});
