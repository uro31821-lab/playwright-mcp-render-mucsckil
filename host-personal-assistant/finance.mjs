/** Pure aggregate calculations and in-memory ledgers for an authorized host.
 * No account lookup, storage, scheduling, payment, or order execution occurs here.
 * All owner-specific amounts, salary rules and participant counts are inputs.
 */
import {chatMonthCalendar, comparePriorYear, analyzeRevenue} from '../jh-server/owner-setup/a2ui/vendor/revenue-v466.mjs';

const DAY = 86400000;
const own = (v, k) => Object.prototype.hasOwnProperty.call(v, k);
const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(v));
const fail = code => { throw Object.assign(new Error('FINANCE_' + code), {code: 'FINANCE_' + code}); };
const text = v => typeof v === 'string' && v.trim() === v && v.length > 0 && v.length <= 512 && !/[\u0000-\u001f\u007f]/u.test(v);
const money = v => Number.isSafeInteger(v) && v >= 0;
const clone = v => structuredClone(v);
const canonical = v => JSON.stringify(Array.isArray(v) ? v.map(x => JSON.parse(canonical(x))) :
  plain(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, JSON.parse(canonical(v[k]))])) : v);
function day(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || v < '1001-01-01' || v > '9998-12-31') return false;
  const n = Date.parse(v + 'T00:00:00Z');
  return Number.isFinite(n) && new Date(n).toISOString().slice(0, 10) === v;
}
const month = v => typeof v === 'string' && /^\d{4}-\d{2}$/.test(v) && day(v + '-01');
const shiftDay = (v, n) => new Date(Date.parse(v + 'T00:00:00Z') + DAY * n).toISOString().slice(0, 10);
function source(v) {
  if (!text(v)) fail('SOURCE_REQUIRED');
  if (/^https?:/i.test(v)) {
    let u; try { u = new URL(v); } catch { fail('SOURCE_INVALID'); }
    if (u.protocol !== 'https:' || u.username || u.password || [...u.searchParams.keys()].some(k => /token|secret|password|api.?key|service.?key/i.test(k))) fail('SOURCE_INVALID');
  }
  return v;
}
function officialUrl(v) {
  try { const u = new URL(source(v)); return u.protocol === 'https:' && !u.port && /(?:\.go\.kr|(?:^|\.)kasi\.re\.kr)$/.test(u.hostname); }
  catch { return false; }
}
function total(values) {
  let n = 0;
  for (const value of values) { if (!money(value) || !Number.isSafeInteger(n += value)) fail('AMOUNT_OUT_OF_RANGE'); }
  return n;
}
const unavailable = (reason, facts = {}) => ({status: 'needs_data', reason, missing: [reason], ...facts,
  dailyAverage: null, monthForecast: null, yearOnYearPercent: null, authorizesExecution: false});

/**
 * calculateRevenue({asOf,month,cutoffDate,cumulativeRevenue,sourceRef,clinicRef,
 * basisRef,holidays:{month,complete,checkedOn,sourceUrl,dates},closures:[],
 * todayRevenue?:{date,amount,confirmed,sourceRef},priorYear?:{month,amount,
 * confirmed,kind:'final_month_total',currency:'KRW',sourceRef,clinicRef,basisRef}}).
 * Dates are explicitly supplied local civil dates; receipt time never sets cutoff.
 * holidays are host-attested official facts, not independently fetched by this code.
 */
export function calculateRevenue(input = {}) {
  if (!plain(input)) fail('INPUT_INVALID');
  if (!day(input.asOf) || !month(input.month) || input.month > input.asOf.slice(0, 7)) return unavailable('reporting_period_required');
  const facts = {asOf: input.asOf, month: input.month, currency: 'KRW', cutoffDate: input.cutoffDate ?? null,
    cumulativeRevenue: input.cumulativeRevenue ?? null, sourceRef: input.sourceRef ?? null};
  if (!day(input.cutoffDate)) return unavailable('cutoff_date_required', facts);
  if (!money(input.cumulativeRevenue) || input.currency && input.currency !== 'KRW') fail('AMOUNT_INVALID');
  source(input.sourceRef);
  if (!text(input.clinicRef) || !text(input.basisRef)) return unavailable('accounting_scope_required', facts);
  if (input.cutoffDate > input.asOf) return unavailable('future_cutoff_not_actual', facts);
  let cutoff = input.cutoffDate, amount = input.cumulativeRevenue;
  const adjustments = [];
  if (cutoff === input.asOf) {
    const today = input.todayRevenue;
    if (!plain(today) || today.confirmed !== true || today.date !== input.asOf || !money(today.amount) || !text(today.sourceRef))
      return unavailable('today_revenue_not_separable', facts);
    source(today.sourceRef);
    if (today.amount > amount) return unavailable('today_amount_exceeds_cumulative', facts);
    amount -= today.amount; cutoff = shiftDay(cutoff, -1);
    adjustments.push({kind: 'exclude_today', amount: today.amount, sourceRef: today.sourceRef});
  }
  const first = input.month + '-01';
  if (cutoff.slice(0, 7) !== input.month && !(cutoff === shiftDay(first, -1) && amount === 0))
    return unavailable('cutoff_month_mismatch', facts);
  const adjustedFacts = {...facts, cutoffDate: cutoff, cumulativeRevenue: amount, adjustments};
  if (!Array.isArray(input.closures) || !input.closures.every(v => day(v) && v.slice(0, 7) === input.month))
    return unavailable('confirmed_closure_dates_required', adjustedFacts);
  const h = input.holidays;
  if (!plain(h) || h.complete !== true || h.month !== input.month || !day(h.checkedOn) || h.checkedOn > input.asOf ||
      !officialUrl(h.sourceUrl) || !Array.isArray(h.dates) || !h.dates.every(v => day(v) && v.slice(0, 7) === input.month))
    return unavailable('verified_official_holiday_calendar_required', adjustedFacts);
  const valuationDate = shiftDay(cutoff, 1);
  // The original calculator accepts an open-month cutoff. A complete-month
  // source is an actual period, and uses its existing aggregate calculator.
  let raw;
  const completeMonth = valuationDate.slice(0, 7) !== input.month && cutoff >= first;
  if (completeMonth) {
    if (h.checkedOn < cutoff) return unavailable('holiday_calendar_recheck_required', adjustedFacts);
    const excluded = new Set([...h.dates, ...input.closures]);
    let days = 0;
    for (let date = first; date <= cutoff; date = shiftDay(date, 1))
      if (![0, 6].includes(new Date(date + 'T00:00:00Z').getUTCDay()) && !excluded.has(date)) days++;
    if (!days) return unavailable(amount ? 'revenue_without_workdays' : 'no_workdays', adjustedFacts);
    const calculated = analyzeRevenue({date: cutoff, cumulativeRevenue: amount, actualWorkdays: days, totalWorkdays: days});
    raw = {status: 'calculated', dailyAverage: calculated.metrics.dailyAverage, monthForecast: amount,
      workdays: {actualWorkdays: days, totalWorkdays: days, remainingWorkdays: 0, workdaySourceRef: h.sourceUrl}};
  } else {
    raw = chatMonthCalendar({date: valuationDate, through: cutoff, cumulativeRevenue: amount, sourceRef: input.sourceRef,
      closures: [...new Set(input.closures)], holidays: clone(h), clinicRef: input.clinicRef, basisRef: input.basisRef});
  }
  if (raw.status !== 'calculated') return {...unavailable(raw.status, adjustedFacts),
    elapsedWorkdays: raw.workdays?.actualWorkdays ?? null, totalWorkdays: raw.workdays?.totalWorkdays ?? null};
  let comparison = {status: 'not_checked', actual: null, changeRate: null};
  if (input.priorYear != null) {
    const p = input.priorYear;
    if (!plain(p) || p.confirmed !== true || p.kind !== 'final_month_total' || p.currency !== 'KRW' ||
        p.clinicRef !== input.clinicRef || p.basisRef !== input.basisRef || !month(p.month) || !money(p.amount) || !text(p.sourceRef)) {
      comparison = {status: 'prior_year_final_total_unconfirmed', actual: null, changeRate: null};
    } else {
      source(p.sourceRef);
      comparison = comparePriorYear(first, {status: 'read', clinicRef: input.clinicRef, basisRef: input.basisRef, records: [p]}, raw.monthForecast);
      if (comparison.actual === 0) comparison = {...comparison, status: 'zero_baseline', changeRate: null};
    }
  }
  return {...adjustedFacts, status: 'calculated', elapsedWorkdays: raw.workdays.actualWorkdays,
    totalWorkdays: raw.workdays.totalWorkdays, dailyAverage: raw.dailyAverage, monthForecast: raw.monthForecast,
    forecastKind: completeMonth ? 'period_total' : 'estimate',
    forecastAssumption: completeMonth ? null : '확인한 기간의 일평균이 월말까지 유지된다는 가정',
    comparison, yearOnYearPercent: comparison.changeRate == null ? null : comparison.changeRate * 100,
    sourceRefs: [...new Set([input.sourceRef, h.sourceUrl, ...adjustments.map(v => v.sourceRef), ...(comparison.sourceRefs ?? [])])],
    missing: [], authorizesExecution: false};
}

export const PAYROLL_ITEM_ORDER = Object.freeze(['baseSalary', 'bonus', 'additionalBonus', 'transport', 'holidayBonus',
  'education', 'halfDayAllowance', 'annualLeaveAllowance', 'specialIncentive']);
const PAYROLL_LABELS = {baseSalary: '본봉', bonus: '보너스', additionalBonus: '추가보너스', transport: '교통비',
  holidayBonus: '명절보너스', education: '교육비', halfDayAllowance: '반차수당', annualLeaveAllowance: '연차수당', specialIncentive: '특별격려금'};
const dueYear = (period, hireMonth) => Number(period.slice(0, 4)) - (Number(period.slice(5, 7)) < hireMonth ? 1 : 0);
function salaryAt(record, period, hireMonth, increment, cap = null) {
  if (!plain(record) || record.confirmed !== true || !money(record.amount) || !month(record.asOfMonth) ||
      !Number.isInteger(record.lastIncreaseYear) || !text(record.sourceRef) || !money(increment))
    return {amount: null, reason: 'confirmed_salary_baseline_and_increase_year_required'};
  source(record.sourceRef);
  if (record.asOfMonth > period || record.lastIncreaseYear < 1000 || record.lastIncreaseYear > dueYear(record.asOfMonth, hireMonth))
    return {amount: null, reason: 'salary_baseline_period_conflict'};
  if (cap !== null && (!money(cap) || record.amount > cap)) return {amount: null, reason: 'additional_cap_conflict'};
  const count = dueYear(period, hireMonth) - record.lastIncreaseYear;
  const amount = record.amount + count * increment;
  if (!money(amount)) fail('AMOUNT_OUT_OF_RANGE');
  return {amount: cap === null ? amount : Math.min(cap, amount), increasesApplied: count,
    lastIncreaseYear: dueYear(period, hireMonth), sourceRef: record.sourceRef};
}

/** Unknown payment items remain null; knownSubtotal is never called take-home pay.
 * rules supplies annualBaseIncrease, annualAdditionalIncrease, additionalCap,
 * holidayBonus and optional complete bonusMonths/bonusRate. An official verified
 * year calendar supplies holidayCalendar.months (duplicates are one month).
 * items amounts are explicit host-provided facts; absent is not zero.
 */
export function calculatePayroll(input = {}) {
  if (!plain(input) || !month(input.month) || !text(input.employeeRef)) fail('PAYROLL_SCOPE_REQUIRED');
  const rules = plain(input.rules) ? input.rules : {}, supplied = plain(input.items) ? input.items : {};
  const missing = [];
  const hireKnown = Number.isInteger(input.hireMonth) && input.hireMonth >= 1 && input.hireMonth <= 12;
  const base = hireKnown ? salaryAt(input.baseSalary, input.month, input.hireMonth, rules.annualBaseIncrease) : {amount: null, reason: 'hire_month_required'};
  const additional = hireKnown && money(rules.additionalCap) ? salaryAt(input.additional, input.month, input.hireMonth,
    rules.annualAdditionalIncrease, rules.additionalCap) : {amount: null, reason: 'hire_month_and_additional_cap_required'};
  if (base.amount === null) missing.push({item: 'baseSalary', reason: base.reason});
  if (additional.amount === null) missing.push({item: 'additionalBonus', reason: additional.reason});
  const values = {baseSalary: base.amount, additionalBonus: additional.amount};
  for (const item of ['bonus', 'transport', 'education', 'halfDayAllowance', 'annualLeaveAllowance', 'specialIncentive']) {
    const value = supplied[item] ?? null;
    if (value !== null && !money(value)) fail('PAYROLL_AMOUNT_INVALID');
    values[item] = value;
  }
  if (values.bonus === null && Array.isArray(rules.bonusMonths) && rules.bonusMonths.every(m => Number.isInteger(m) && m >= 1 && m <= 12) &&
      typeof rules.bonusRate === 'number' && Number.isFinite(rules.bonusRate) && rules.bonusRate >= 0) {
    const due = rules.bonusMonths.includes(Number(input.month.slice(5, 7)));
    const bonus = due ? base.amount === null ? null : base.amount * rules.bonusRate : 0;
    if (bonus !== null && money(bonus)) values.bonus = bonus;
  }
  const h = input.holidayCalendar;
  const calendarConfirmed = plain(h) && h.verified === true && h.complete === true && h.year === Number(input.month.slice(0, 4)) &&
    Array.isArray(h.months) && h.months.every(m => Number.isInteger(m) && m >= 1 && m <= 12) && officialUrl(h.sourceRef);
  values.holidayBonus = calendarConfirmed && money(rules.holidayBonus)
    ? h.months.includes(Number(input.month.slice(5, 7))) ? rules.holidayBonus : 0 : null;
  for (const item of PAYROLL_ITEM_ORDER) if (values[item] === null && !missing.some(v => v.item === item))
    missing.push({item, reason: item === 'holidayBonus' ? 'verified_holiday_calendar_and_bonus_rule_required' : 'confirmed_amount_required'});
  const knownSubtotal = total(PAYROLL_ITEM_ORDER.flatMap(k => values[k] === null ? [] : [values[k]]));
  return {status: missing.length ? 'partial' : 'calculated', month: input.month, employeeRef: input.employeeRef, currency: 'KRW',
    items: PAYROLL_ITEM_ORDER.map(item => ({key: item, item, label: PAYROLL_LABELS[item], amount: values[item], status: values[item] === null ? 'unknown' : 'calculated'})),
    knownSubtotal, total: missing.length ? null : knownSubtotal, missing,
    salaryAdjustments: {baseSalary: base, additionalBonus: additional},
    totalLabel: '총 지급항목 합계', takeHomePay: null, paymentStatus: 'not_verified',
    sourceRefs: [...new Set([base.sourceRef, additional.sourceRef, calendarConfirmed ? h.sourceRef : null, input.sourceRef].filter(v => v != null))],
    authorizesExecution: false};
}

function ledger(state, schema) {
  if (state === null || state === undefined) return {schema, revision: 0, events: [], entries: [], cycles: [], currentCycleId: null};
  if (!plain(state) || state.schema !== schema || !Number.isSafeInteger(state.revision) || state.revision < 0 ||
      !Array.isArray(state.events) || state.events.length !== state.revision || !Array.isArray(state.entries) ||
      !Array.isArray(state.cycles) || state.events.length > 5000 || state.entries.length > 2000) fail('LEDGER_INVALID');
  return clone(state);
}
function normalizedEvent(input) {
  if (!plain(input) || !text(input.eventId) || !text(input.operation)) fail('EVENT_REQUIRED');
  source(input.sourceRef);
  const validate = (value, depth = 0) => {
    if (depth > 8) fail('EVENT_INVALID');
    if (value === null || ['string', 'boolean'].includes(typeof value)) return;
    if (typeof value === 'number' && Number.isFinite(value)) return;
    if (Array.isArray(value)) { if (value.length > 2000) fail('EVENT_INVALID'); for (const v of value) validate(v, depth + 1); return; }
    if (plain(value)) { for (const v of Object.values(value)) validate(v, depth + 1); return; }
    fail('EVENT_INVALID');
  };
  validate(input);
  const event = clone(input); delete event.expectedRevision;
  return event;
}
function eventGate(state, input, event) {
  const previous = state.events.find(v => v.eventId === event.eventId);
  if (previous) { if (canonical(previous) !== canonical(event)) fail('EVENT_CONFLICT'); return true; }
  const sourceItem = event.sourceItemRef ?? '';
  const sameSource = state.events.find(v => v.sourceRef === event.sourceRef && (v.sourceItemRef ?? '') === sourceItem);
  if (sameSource) {
    const strip = v => { const out = {...v}; delete out.eventId; return out; };
    if (canonical(strip(sameSource)) !== canonical(strip(event))) fail('SOURCE_CONFLICT');
    return true;
  }
  if (input.expectedRevision !== state.revision) fail('REVISION_CONFLICT');
  if (state.events.length >= 5000) fail('LEDGER_CAPACITY');
  return false;
}
const commitEvent = (state, event) => { state.events.push(event); state.revision++; return state; };
function optionalAmount(value) { if (value !== null && !money(value)) fail('AMOUNT_INVALID'); return value; }
function replayLedger(original, schema, mutate) {
  const state = ledger(original, schema);
  if (!state.events.length) {
    if (state.entries.length || state.cycles.length || state.currentCycleId !== null) fail('LEDGER_INVALID');
    return state;
  }
  let rebuilt = null;
  for (let i = 0; i < state.events.length; i++) {
    const event = normalizedEvent({...state.events[i], expectedRevision: i});
    rebuilt = mutate(rebuilt, {...event, expectedRevision: i}).state;
  }
  if (canonical(state) !== canonical(rebuilt)) fail('LEDGER_INVALID');
  return state;
}

/** state=null starts the first explicitly named cycle. Mutations require
 * eventId/sourceRef/expectedRevision and operation record|correct|settle|start_cycle.
 * record fills missing mealAmount/coffeeAmount; correct explicitly replaces them.
 * All cycles survive settlement. No date-triggered balance reset exists.
 */
function mutateMealEntry(original, input) {
  const state = ledger(original, 'jh.personal.meals.v1'), event = normalizedEvent(input);
  if (eventGate(state, input, event)) return {state, result: {duplicate: true, changed: false, revision: state.revision}};
  if (!text(input.cycleId)) fail('CYCLE_REQUIRED');
  if (input.operation === 'start_cycle') {
    if (input.confirmed !== true || state.cycles.some(c => c.id === input.cycleId)) fail('CYCLE_INVALID');
    const current = state.cycles.find(c => c.id === state.currentCycleId);
    if (current && current.settled !== true) fail('PREVIOUS_CYCLE_UNSETTLED');
    state.cycles.push({id: input.cycleId, settled: false, settlement: null}); state.currentCycleId = input.cycleId;
  } else {
    if (!['record', 'correct', 'settle'].includes(input.operation)) fail('OPERATION_INVALID');
    if (state.currentCycleId === null && input.operation === 'record') {
      state.currentCycleId = input.cycleId; state.cycles.push({id: input.cycleId, settled: false, settlement: null});
    }
    if (state.currentCycleId !== input.cycleId) fail('CYCLE_MISMATCH');
    const cycle = state.cycles.find(c => c.id === input.cycleId);
    if (!cycle || cycle.settled) fail('CYCLE_SETTLED');
    if (input.operation === 'settle') {
      if (input.confirmed !== true || (input.date != null && !day(input.date))) fail('SETTLEMENT_CONFIRMATION_REQUIRED');
      cycle.settled = true; cycle.settlement = {date: input.date ?? null, sourceRef: input.sourceRef, status: 'user_reported_settled'};
    } else {
      if (!text(input.entryId) || !day(input.date)) fail('ENTRY_REQUIRED');
      const entry = state.entries.find(e => e.id === input.entryId);
      if (entry && entry.cycleId !== input.cycleId) fail('ENTRY_SCOPE_MISMATCH');
      if (!entry && input.operation === 'correct') fail('ENTRY_NOT_FOUND');
      if (state.entries.some(e => e.id !== input.entryId && e.cycleId === input.cycleId && e.date === input.date)) fail('MEAL_DATE_ALREADY_EXISTS');
      const next = entry ? {...entry} : {id: input.entryId, cycleId: input.cycleId, date: input.date, mealAmount: null, coffeeAmount: null, sourceRefs: []};
      if (entry && input.operation === 'record' && entry.date !== input.date) fail('CORRECTION_REQUIRED');
      if (!own(input, 'mealAmount') && !own(input, 'coffeeAmount')) fail('AMOUNT_REQUIRED');
      for (const key of ['mealAmount', 'coffeeAmount']) if (own(input, key)) {
        const amount = optionalAmount(input[key]);
        if (entry && input.operation === 'record' && entry[key] !== null && entry[key] !== amount) fail('CORRECTION_REQUIRED');
        next[key] = amount;
      }
      next.date = input.date; next.sourceRefs = [...new Set([...next.sourceRefs, input.sourceRef])];
      if (entry) state.entries[state.entries.indexOf(entry)] = next;
      else { if (state.entries.length >= 2000) fail('LEDGER_CAPACITY'); state.entries.push(next); }
    }
  }
  commitEvent(state, event);
  return {state, result: {duplicate: false, changed: true, revision: state.revision, authorizesExecution: false}};
}

export function applyMealEntry(original, input) {
  return mutateMealEntry(replayLedger(original, 'jh.personal.meals.v1', mutateMealEntry), input);
}

function splitAmount(amount, participants) {
  return {numeratorWon: amount, participants, perPersonWon: amount / participants,
    wholeWonPerPerson: Math.floor(amount / participants), remainderWon: amount % participants};
}
export function summarizeMealLedger(original, {participants, cycleId} = {}) {
  if (!Number.isInteger(participants) || participants < 1 || participants > 1000) fail('PARTICIPANTS_REQUIRED');
  const state = replayLedger(original, 'jh.personal.meals.v1', mutateMealEntry);
  const selected = cycleId ?? state.currentCycleId;
  if (selected !== null && !state.cycles.some(c => c.id === selected)) fail('CYCLE_NOT_FOUND');
  const rows = state.entries.filter(e => e.cycleId === selected).map(e => {
    const knownSubtotal = total([e.mealAmount, e.coffeeAmount].filter(v => v !== null));
    const complete = e.mealAmount !== null && e.coffeeAmount !== null;
    return {...e, knownSubtotal, total: complete ? knownSubtotal : null, perPerson: complete ? splitAmount(knownSubtotal, participants) : null};
  });
  const knownSubtotal = total(rows.map(e => e.knownSubtotal));
  const complete = rows.length > 0 && rows.every(e => e.total !== null);
  const missing = rows.flatMap(e => ['mealAmount', 'coffeeAmount'].filter(k => e[k] === null).map(key => ({entryId: e.id, key})));
  return {cycleId: selected, participants, rows, knownSubtotal, total: complete ? knownSubtotal : null,
    perPerson: complete ? splitAmount(knownSubtotal, participants) : null, knownPerPerson: splitAmount(knownSubtotal, participants),
    complete, missing, hasMissing: !complete, remainderWon: complete ? knownSubtotal % participants : null,
    settlement: state.cycles.find(c => c.id === selected)?.settlement ?? null, authorizesExecution: false};
}

/** Charges and user-reported payments are separate rows. report_payment and
 * correct_payment require userConfirmed:true. An unreported payment date remains
 * null; receiving the confirmation does not establish when the payment occurred.
 * Corrections target one existing entry; no other party or period is rewritten.
 */
function mutateMaintenanceEntry(original, input) {
  const state = ledger(original, 'jh.personal.maintenance.v1'), event = normalizedEvent(input);
  if (eventGate(state, input, event)) return {state, result: {duplicate: true, changed: false, revision: state.revision}};
  if (!['record_charge', 'correct_charge', 'report_payment', 'correct_payment'].includes(input.operation)) fail('OPERATION_INVALID');
  if (!text(input.entryId) || !text(input.partyRef) || !month(input.period)) fail('ENTRY_REQUIRED');
  const isPayment = input.operation.endsWith('payment'), correction = input.operation.startsWith('correct');
  const amount = optionalAmount(input.amount);
  if (isPayment && (input.userConfirmed !== true || (input.date != null && !day(input.date)) || amount === null || !text(input.chargeId))) fail('PAYMENT_CONFIRMATION_REQUIRED');
  const existing = state.entries.find(e => e.id === input.entryId);
  if (correction && !existing) fail('ENTRY_NOT_FOUND');
  if (!correction && existing) fail('CORRECTION_REQUIRED');
  if (existing && existing.kind !== (isPayment ? 'payment' : 'charge')) fail('ENTRY_KIND_MISMATCH');
  if (isPayment) {
    const charge = state.entries.find(e => e.id === input.chargeId && e.kind === 'charge');
    if (!charge || charge.partyRef !== input.partyRef || charge.period !== input.period) fail('PAYMENT_SCOPE_MISMATCH');
  } else if (existing && state.entries.some(e => e.kind === 'payment' && e.chargeId === existing.id &&
      (e.partyRef !== input.partyRef || e.period !== input.period))) fail('PAYMENT_RECONCILIATION_REQUIRED');
  const next = {id: input.entryId, kind: isPayment ? 'payment' : 'charge', partyRef: input.partyRef, period: input.period, amount,
    sourceRefs: [...new Set([...(existing?.sourceRefs ?? []), input.sourceRef])],
    ...(isPayment ? {chargeId: input.chargeId, date: input.date ?? null, status: 'user_reported_paid'} : {})};
  if (existing) state.entries[state.entries.indexOf(existing)] = next;
  else { if (state.entries.length >= 2000) fail('LEDGER_CAPACITY'); state.entries.push(next); }
  commitEvent(state, event);
  return {state, result: {duplicate: false, changed: true, revision: state.revision,
    summary: maintenanceSummary(state), authorizesExecution: false}};
}

export function applyMaintenanceEntry(original, input) {
  return mutateMaintenanceEntry(replayLedger(original, 'jh.personal.maintenance.v1', mutateMaintenanceEntry), input);
}

function maintenanceSummary(state) {
  return state.entries.filter(e => e.kind === 'charge').map(charge => {
    const payments = state.entries.filter(e => e.kind === 'payment' && e.chargeId === charge.id);
    const paid = total(payments.map(e => e.amount)), charged = charge.amount;
    return {chargeId: charge.id, partyRef: charge.partyRef, period: charge.period, charged, paid,
      balance: charged === null ? null : charged - paid,
      status: charged === null ? 'unknown' : charged === 0 && paid === 0 ? 'no_payment_due' : paid > charged ? 'overpaid' : paid === charged ? 'settled' : paid ? 'partial' : 'unpaid',
      paymentEvidence: payments.length ? 'user_reported' : 'no_payment_report',
      paymentDates: payments.map(e => e.date), sourceRefs: [...new Set([...charge.sourceRefs, ...payments.flatMap(p => p.sourceRefs)])]};
  });
}

export function summarizeMaintenanceLedger(original) {
  return maintenanceSummary(replayLedger(original, 'jh.personal.maintenance.v1', mutateMaintenanceEntry));
}
