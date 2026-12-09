import test from 'node:test';
import assert from 'node:assert/strict';
import {z} from 'zod';
import {createRevenueRequestSchema, CALENDAR_SOURCE_UNCERTAINTY_FLAGS} from './request-schema.mjs';
import {revenueFixture} from './fixtures.mjs';
import {buildRevenueModel} from './revenue-model.mjs';
import {buildRevenueRequestFromCalendar} from './request-builder.mjs';

const schema = createRevenueRequestSchema(z);
const calendarSource = () => ({kind: 'calendar_source', calendar: revenueFixture().periods[0].calendar});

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
  Object.assign(input.calendar, {goal: {unrelated: 'ignored'}, monthForecast: 999, dailyAverage: 999,
    workdays: {total: 99}, taskId: 'caller-task', sourceRevision: 'caller-revision', bindingKey: 'caller-binding'});
  input.calendar.confirmed = false;
  input.calendar.complete = false;
  input.calendar.superseded = true;
  for (const flag of CALENDAR_SOURCE_UNCERTAINTY_FLAGS) input.calendar[flag] = true;
  const parsed = schema.parse(input);
  for (const key of ['goal', 'monthForecast', 'dailyAverage', 'workdays', 'taskId', 'sourceRevision', 'bindingKey']) assert.equal(Object.hasOwn(parsed.calendar, key), false);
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
