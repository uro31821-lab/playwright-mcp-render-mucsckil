import test from 'node:test';
import assert from 'node:assert/strict';
import {calculateRevenue, calculatePayroll, applyMealEntry, summarizeMealLedger,
  applyMaintenanceEntry, summarizeMaintenanceLedger} from './finance.mjs';

// Synthetic records exercise the contract; these are not owner financial data.
const revenue = () => ({asOf: '2030-01-14', month: '2030-01', cutoffDate: '2030-01-10', cumulativeRevenue: 800,
  sourceRef: 'fixture:revenue', clinicRef: 'clinic-example', basisRef: 'aggregate-example', closures: [],
  holidays: {month: '2030-01', complete: true, checkedOn: '2030-01-14', sourceUrl: 'https://www.kasi.re.kr/', dates: []}});

test('revenue keeps the source cutoff instead of extending it to yesterday', () => {
  const input = revenue(), before = structuredClone(input), r = calculateRevenue(input);
  assert.equal(r.status, 'calculated');
  assert.equal(r.cutoffDate, '2030-01-10');
  assert.equal(r.elapsedWorkdays, 8);
  assert.equal(r.totalWorkdays, 23);
  assert.equal(r.dailyAverage, 100);
  assert.equal(r.monthForecast, 2300);
  assert.equal(r.forecastKind, 'estimate');
  assert.deepEqual(input, before);
});

test('today is removed only with an explicit matching amount; unknown holiday facts block calculation', () => {
  const input = {...revenue(), cutoffDate: '2030-01-14', cumulativeRevenue: 1100};
  assert.equal(calculateRevenue(input).reason, 'today_revenue_not_separable');
  const r = calculateRevenue({...input, todayRevenue: {date: '2030-01-14', amount: 100, confirmed: true, sourceRef: 'fixture:today'}});
  assert.equal(r.cumulativeRevenue, 1000);
  assert.equal(r.cutoffDate, '2030-01-13');
  assert.equal(r.elapsedWorkdays, 9);
  assert.equal(calculateRevenue({...revenue(), holidays: null}).monthForecast, null);
  assert.equal(calculateRevenue({...revenue(), holidays: {...revenue().holidays, sourceUrl: 'https://example.com/calendar'}}).monthForecast, null);
});

test('holiday and closure overlap is excluded once, and a zero prior year never divides by zero', () => {
  const input = revenue();
  input.holidays.dates = ['2030-01-01', '2030-01-01'];
  input.closures = ['2030-01-01', '2030-01-01'];
  input.priorYear = {month: '2029-01', amount: 0, confirmed: true, kind: 'final_month_total', currency: 'KRW',
    sourceRef: 'fixture:prior', clinicRef: input.clinicRef, basisRef: input.basisRef};
  const r = calculateRevenue(input);
  assert.equal(r.elapsedWorkdays, 7);
  assert.equal(r.totalWorkdays, 22);
  assert.equal(r.comparison.status, 'zero_baseline');
  assert.equal(r.yearOnYearPercent, null);
  assert.equal(calculateRevenue({...input, priorYear: {...input.priorYear, clinicRef: 'other-clinic'}}).comparison.actual, null);
});

test('no elapsed workdays yields unknown averages; complete month is an actual period total', () => {
  const start = {...revenue(), asOf: '2030-01-01', cutoffDate: '2029-12-31', cumulativeRevenue: 0,
    holidays: {...revenue().holidays, checkedOn: '2030-01-01'}};
  assert.equal(calculateRevenue(start).dailyAverage, null);
  assert.equal(calculateRevenue(start).elapsedWorkdays, 0);
  const complete = {...revenue(), asOf: '2030-02-05', cutoffDate: '2030-01-31', cumulativeRevenue: 2300,
    holidays: {...revenue().holidays, checkedOn: '2030-02-05'}};
  const r = calculateRevenue(complete);
  assert.equal(r.forecastKind, 'period_total');
  assert.equal(r.monthForecast, 2300);
  assert.equal(r.dailyAverage, 100);
  assert.equal(r.elapsedWorkdays, 23);
});

const payroll = () => ({month: '2030-09', employeeRef: 'employee-example', hireMonth: 9,
  baseSalary: {amount: 1000, asOfMonth: '2030-08', lastIncreaseYear: 2029, confirmed: true, sourceRef: 'fixture:salary'},
  additional: {amount: 40, asOfMonth: '2030-08', lastIncreaseYear: 2029, confirmed: true, sourceRef: 'fixture:additional'},
  rules: {annualBaseIncrease: 10, annualAdditionalIncrease: 10, additionalCap: 45, holidayBonus: 7,
    bonusMonths: [3, 6, 9, 12], bonusRate: 0.5},
  holidayCalendar: {year: 2030, verified: true, complete: true, months: [2, 9, 9], sourceRef: 'https://www.kasi.re.kr/'},
  items: {transport: 20, education: 0, halfDayAllowance: 0, annualLeaveAllowance: 0, specialIncentive: 0}});

test('payroll applies an anniversary once, caps additional pay, and preserves item order', () => {
  const first = calculatePayroll(payroll());
  assert.equal(first.status, 'calculated');
  assert.deepEqual(first.items.map(v => v.amount), [1010, 505, 45, 20, 7, 0, 0, 0, 0]);
  assert.equal(first.total, 1587);
  assert.equal(first.paymentStatus, 'not_verified');
  assert.equal(first.takeHomePay, null);
  const current = payroll();
  current.baseSalary = {...current.baseSalary, amount: 1010, asOfMonth: '2030-09', lastIncreaseYear: 2030};
  current.additional = {...current.additional, amount: 45, asOfMonth: '2030-09', lastIncreaseYear: 2030};
  assert.deepEqual(calculatePayroll(current).items, first.items);
});

test('unknown pay and unverified holiday month do not become zero', () => {
  const input = payroll(); delete input.items.education;
  const r = calculatePayroll(input);
  assert.equal(r.total, null);
  assert.equal(r.knownSubtotal, 1587);
  assert.equal(r.items.find(v => v.key === 'education').amount, null);
  const h = calculatePayroll({...payroll(), holidayCalendar: {...payroll().holidayCalendar, verified: false}});
  assert.equal(h.items.find(v => v.key === 'holidayBonus').amount, null);
  assert.equal(h.total, null);
  const invalidYear = calculatePayroll({...payroll(), baseSalary: {...payroll().baseSalary, lastIncreaseYear: 2030}});
  assert.equal(invalidYear.items[0].amount, null);
});

const meal = (overrides = {}) => ({eventId: 'meal-event-1', sourceRef: 'fixture:meal-1', expectedRevision: 0,
  operation: 'record', cycleId: 'cycle-one', entryId: 'meal-one', date: '2030-01-04', mealAmount: 101, ...overrides});

test('meal additions, correction and repeated sources never duplicate a charge', () => {
  const input = meal(), first = applyMealEntry(null, input), before = structuredClone(first.state);
  assert.equal(summarizeMealLedger(first.state, {participants: 4}).total, null);
  assert.equal(applyMealEntry(first.state, input).result.duplicate, true);
  assert.equal(applyMealEntry(first.state, {...input, eventId: 'same-source-new-event'}).result.duplicate, true);
  assert.throws(() => applyMealEntry(first.state, {...input, mealAmount: 102}), {code: 'FINANCE_EVENT_CONFLICT'});
  const second = applyMealEntry(first.state, meal({eventId: 'meal-event-2', sourceRef: 'fixture:coffee', expectedRevision: 1,
    mealAmount: 101, coffeeAmount: 22}));
  const corrected = applyMealEntry(second.state, meal({eventId: 'meal-event-3', sourceRef: 'fixture:correction', expectedRevision: 2,
    operation: 'correct', mealAmount: 100}));
  const sum = summarizeMealLedger(corrected.state, {participants: 4});
  assert.equal(sum.total, 122);
  assert.equal(sum.perPerson.perPersonWon, 30.5);
  assert.equal(sum.remainderWon, 2);
  assert.equal(sum.rows.length, 1);
  assert.deepEqual(first.state, before);
});

test('meal cycle reset needs a reported settlement and retains the old ledger', () => {
  const first = applyMealEntry(null, meal({coffeeAmount: 0}));
  const next = {eventId: 'new-cycle', sourceRef: 'fixture:cycle', expectedRevision: 1, operation: 'start_cycle', cycleId: 'cycle-two', confirmed: true};
  assert.throws(() => applyMealEntry(first.state, next), {code: 'FINANCE_PREVIOUS_CYCLE_UNSETTLED'});
  const settled = applyMealEntry(first.state, {eventId: 'settlement', sourceRef: 'fixture:settlement', expectedRevision: 1,
    operation: 'settle', cycleId: 'cycle-one', confirmed: true, date: '2030-01-05'});
  const restarted = applyMealEntry(settled.state, {...next, expectedRevision: 2});
  assert.equal(summarizeMealLedger(restarted.state, {participants: 4}).rows.length, 0);
  assert.equal(summarizeMealLedger(restarted.state, {participants: 4, cycleId: 'cycle-one'}).total, 101);
  assert.equal(summarizeMealLedger(null, {participants: 4}).knownSubtotal, 0);
});

test('a reported meal settlement preserves an unknown date instead of inventing one', () => {
  const first = applyMealEntry(null, meal({coffeeAmount: 0}));
  const event = {eventId: 'undated-settlement', sourceRef: 'fixture:undated-settlement', expectedRevision: 1,
    operation: 'settle', cycleId: 'cycle-one', confirmed: true};
  for (const input of [event, {...event, date: null}]) {
    const settled = applyMealEntry(first.state, input);
    const summary = summarizeMealLedger(settled.state, {participants: 4});
    assert.equal(summary.settlement.status, 'user_reported_settled');
    assert.equal(summary.settlement.date, null);
    assert.equal(summary.total, 101);
  }
  assert.throws(() => applyMealEntry(first.state, {...event, date: '2030-02-30'}), {code: 'FINANCE_SETTLEMENT_CONFIRMATION_REQUIRED'});
});

test('financial ledger revisions and event replay reject stale or tampered balances', () => {
  const first = applyMealEntry(null, meal({coffeeAmount: 0}));
  assert.throws(() => applyMealEntry(first.state, meal({eventId: 'stale', sourceRef: 'fixture:stale', expectedRevision: 0,
    operation: 'correct', mealAmount: 20})), {code: 'FINANCE_REVISION_CONFLICT'});
  const tampered = structuredClone(first.state); tampered.entries[0].mealAmount = 999;
  assert.throws(() => summarizeMealLedger(tampered, {participants: 4}), {code: 'FINANCE_LEDGER_INVALID'});
  assert.throws(() => applyMealEntry(null, meal({mealAmount: Number.MAX_SAFE_INTEGER + 1})), {code: 'FINANCE_AMOUNT_INVALID'});
});

const charge = (overrides = {}) => ({eventId: 'charge-event-1', sourceRef: 'fixture:invoice', expectedRevision: 0,
  operation: 'record_charge', entryId: 'charge-one', partyRef: 'tenant-example', period: '2030-01', amount: 100, ...overrides});

test('an invoice stays unpaid; only an explicit matching payment changes its balance', () => {
  const first = applyMaintenanceEntry(null, charge());
  assert.equal(first.result.summary[0].paid, 0);
  assert.equal(first.result.summary[0].status, 'unpaid');
  const payment = {eventId: 'pay-event-1', sourceRef: 'fixture:payment', expectedRevision: 1, operation: 'report_payment',
    entryId: 'payment-one', chargeId: 'charge-one', partyRef: 'tenant-example', period: '2030-01', amount: 40, date: '2030-01-10', userConfirmed: true};
  assert.throws(() => applyMaintenanceEntry(first.state, {...payment, userConfirmed: false}), {code: 'FINANCE_PAYMENT_CONFIRMATION_REQUIRED'});
  assert.throws(() => applyMaintenanceEntry(first.state, {...payment, partyRef: 'other-tenant'}), {code: 'FINANCE_PAYMENT_SCOPE_MISMATCH'});
  const paid = applyMaintenanceEntry(first.state, payment);
  assert.equal(paid.result.summary[0].balance, 60);
  assert.equal(paid.result.summary[0].paymentEvidence, 'user_reported');
  assert.equal(applyMaintenanceEntry(paid.state, payment).result.duplicate, true);
  assert.equal(summarizeMaintenanceLedger(first.state)[0].paid, 0);
});

test('user-reported maintenance payment and correction may retain an unknown payment date', () => {
  const first = applyMaintenanceEntry(null, charge());
  const event = {eventId: 'undated-payment', sourceRef: 'fixture:undated-payment', expectedRevision: 1, operation: 'report_payment',
    entryId: 'payment-one', chargeId: 'charge-one', partyRef: 'tenant-example', period: '2030-01', amount: 40, userConfirmed: true};
  const paid = applyMaintenanceEntry(first.state, event);
  assert.equal(paid.state.entries.find(e => e.id === 'payment-one').date, null);
  assert.deepEqual(paid.result.summary[0].paymentDates, [null]);
  assert.equal(paid.result.summary[0].balance, 60);
  const corrected = applyMaintenanceEntry(paid.state, {...event, eventId: 'undated-payment-correction',
    sourceRef: 'fixture:undated-correction', expectedRevision: 2, operation: 'correct_payment', amount: 50, date: null});
  assert.deepEqual(corrected.result.summary[0].paymentDates, [null]);
  assert.equal(corrected.result.summary[0].balance, 50);
  assert.equal(corrected.result.summary[0].paymentEvidence, 'user_reported');
  assert.throws(() => applyMaintenanceEntry(first.state, {...event, date: 'today'}), {code: 'FINANCE_PAYMENT_CONFIRMATION_REQUIRED'});
});

test('a maintenance correction targets one row and does not migrate existing payments', () => {
  const first = applyMaintenanceEntry(null, charge());
  const second = applyMaintenanceEntry(first.state, charge({eventId: 'charge-event-2', sourceRef: 'fixture:invoice-2', expectedRevision: 1,
    entryId: 'charge-two', partyRef: 'tenant-other', period: '2030-02', amount: 200}));
  const corrected = applyMaintenanceEntry(second.state, charge({eventId: 'charge-correction', sourceRef: 'fixture:invoice-correction', expectedRevision: 2,
    operation: 'correct_charge', amount: 90}));
  assert.deepEqual(corrected.result.summary.map(v => v.charged), [90, 200]);
  const pending = applyMaintenanceEntry(null, charge({amount: null}));
  assert.equal(pending.result.summary[0].balance, null);
});
