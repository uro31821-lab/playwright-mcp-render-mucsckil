import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const finite = (value, name, { min = 0, required = false } = {}) => {
  if (value == null) {
    if (required) throw new Error(`${name}_REQUIRED`);
    return null;
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min) throw new Error(`INVALID_${name}`);
  return value;
};

const ratio = (current, baseline) => current == null || baseline == null || baseline === 0
  ? null : (current - baseline) / baseline;

const compare = (current, baseline) => ({ current, baseline, changeRate: ratio(current, baseline) });

function validDay(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const time = Date.parse(date + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date;
}

function validPeriod(p) {
  if (!validDay(p.start) || !validDay(p.end) || p.start > p.end) return false;
  const days = (Date.parse(p.end) - Date.parse(p.start)) / 86400000 + 1;
  if (!Number.isSafeInteger(p.actualWorkdays) || p.actualWorkdays < 1 || p.actualWorkdays > days) return false;
  if (p.coverage === 'day') return p.start === p.end;
  if (p.coverage === 'workday_window') return true;
  if (!['elapsed_month', 'closed_month'].includes(p.coverage) ||
      !p.start.endsWith('-01') || p.start.slice(0, 7) !== p.end.slice(0, 7)) return false;
  return p.coverage === 'elapsed_month' || new Date(Date.parse(p.end) + 86400000).getUTCDate() === 1;
}

// Signed fractions of won, rounded once at presentation, ties away from zero.
function roundedWon(numerator,denominator) {
  const magnitude = numerator < 0n ? -numerator : numerator;
  const rounded = (magnitude + denominator / 2n) / denominator;
  return Number(numerator < 0n ? -rounded : rounded);
}

export function compareRevenueDrivers(comparison) {
  const {baseline, current} = comparison ?? {};
  const rows = [baseline, current];
  if (!rows.every(row => row?.kind === 'actual' && typeof row.sourceRef === 'string' && row.sourceRef.trim())) {
    return {status: 'actual_sources_required'};
  }
  const scope = ['clinicRef', 'basisRef', 'visitBasisRef', 'coverage'];
  if (rows.some(row => row.currency !== 'KRW') ||
      scope.some(k => typeof baseline[k] !== 'string' || !baseline[k].trim() || baseline[k] !== current[k])) {
    return {status: 'scope_mismatch'};
  }
  if (!rows.every(validPeriod) || baseline.end >= current.start) {
    return {status: 'periods_not_comparable'};
  }
  if (!rows.every(row => Number.isSafeInteger(row.revenue) && row.revenue >= 0)) return {status: 'actual_revenue_required'};
  const periods = rows.map(({start, end, actualWorkdays, sourceRef}) => ({start, end, actualWorkdays, sourceRef}));
  const totalChangeWon = current.revenue - baseline.revenue;
  const facts = {currency: 'KRW', basis: 'period_totals', periods, totalChangeWon,
    sameWorkdays: baseline.actualWorkdays === current.actualWorkdays};
  if (!rows.every(row => Number.isSafeInteger(row.visits) && row.visits > 0)) {
    return {...facts, status: 'positive_visit_counts_required'};
  }
  const n0 = BigInt(baseline.visits), n1 = BigInt(current.visits);
  const r0 = BigInt(baseline.revenue), r1 = BigInt(current.revenue);
  // The average of the two periods' realized prices splits their interaction equally.
  const numerator = (n1 - n0) * (r0 * n1 + r1 * n0);
  const denominator = 2n * n0 * n1;
  const visitsWon = roundedWon(numerator,denominator);
  const revenuePerVisitWon = totalChangeWon - visitsWon;
  if (!Number.isSafeInteger(visitsWon) || !Number.isSafeInteger(revenuePerVisitWon)) {
    return {...facts, status: 'amount_out_of_range'};
  }
  return {...facts, status: 'compared', method: 'symmetric_amount_decomposition',
    visitsWon, revenuePerVisitWon};
}

// The caller supplies observed aggregate records from the owner's permitted sources.
// A forecast and an incomplete month's running total cannot establish last year's actuals.
export function comparePriorYear(date, lookup, forecast = null) {
  if (!validDay(date)) return { status: 'date_required' };
  const day = new Date(date + 'T00:00:00Z');
  const month = (day.getUTCFullYear() - 1) + date.slice(4, 7);
  if (!lookup || !['read', 'access_denied', 'read_failed'].includes(lookup.status)) {
    return { status: 'not_checked', month };
  }
  if (lookup.status !== 'read') return { status: lookup.status, month };
  const isRef = value => typeof value === 'string' && value.trim().length > 0;
  if (!isRef(lookup.clinicRef) || !isRef(lookup.basisRef) || !Array.isArray(lookup.records)) {
    return { status: 'scope_unconfirmed', month };
  }
  const matching = lookup.records.filter(row => row?.month === month &&
    row.clinicRef === lookup.clinicRef && row.basisRef === lookup.basisRef);
  if (!matching.length) return { status: 'not_found_in_read_sources', month };
  const actuals = matching.filter(row => row.kind === 'final_month_total' && row.currency === 'KRW' &&
    isRef(row.sourceRef) && Number.isSafeInteger(row.amount) && row.amount >= 0);
  if (!actuals.length) return { status: 'final_total_unconfirmed', month };
  const amounts = new Set(actuals.map(row => row.amount));
  const sourceRefs = [...new Set(actuals.map(row => row.sourceRef))];
  if (amounts.size !== 1) {
    const conflictingAmounts = [...amounts].map(amount => ({
      amount,
      sourceRefs: [...new Set(actuals.filter(row => row.amount === amount).map(row => row.sourceRef))]
    }));
    return { status: 'conflicting_totals', month, sourceRefs, conflictingAmounts };
  }
  const actual = actuals[0].amount;
  return {
    status: 'confirmed', month, currency: 'KRW', actual, sourceRefs,
    changeRate: ratio(forecast, actual),
    changeBasis: forecast == null ? 'no_current_forecast' : actual === 0 ? 'zero_baseline' : 'forecast_vs_final_actual'
  };
}

const perVisit = (revenue, visits) => revenue == null || visits == null || visits === 0
  ? null : revenue / visits;

const classify = ({ revenueChange, visitChange, perVisitChange, hasBreakdown, oneOff }) => {
  if (oneOff) return 'one_off';
  if (revenueChange == null || visitChange == null || perVisitChange == null) return 'insufficient_data';
  const material = value => Math.abs(value) >= 0.05;
  if (material(visitChange) && material(perVisitChange)) return 'mixed';
  if (material(visitChange)) return 'patient_count';
  if (material(perVisitChange)) return hasBreakdown ? 'composition' : 'per_visit';
  return 'normal_range';
};

const actionFor = cause => ({
  patient_count: '같은 요일·시간대의 내원 감소가 반복되는지와 초진의 재진 전환 손실을 먼저 확인합니다.',
  per_visit: '환자를 더 받기보다 적정 검사·초음파·시술이 누락·지연됐는지 진료 구성을 확인합니다.',
  composition: '보험/비보험·초진/재진·검사/초음파/시술 구성 중 기준보다 낮아진 항목을 확인합니다.',
  mixed: '환자 수와 건당 매출을 따로 확인해 영향이 큰 한 가지부터 점검합니다.',
  one_off: '일회성 고매출·저매출 요인을 분리하고 반복 가능한 구조로 간주하지 않습니다.',
  normal_range: '하루 수치에 과잉 반응하지 말고 최근 5근무일 흐름을 유지 관찰합니다.',
  insufficient_data: '최근 5근무일 또는 같은 요일의 환자 수와 건당 매출을 한 가지 비교 자료로 추가 확인합니다.'
})[cause];

// The host binds an immutable target revision and reads only clinic-level aggregates.
const goalRef = value => typeof value === 'string' && value.trim().length > 0;
const whole = value => Number.isSafeInteger(value) && value >= 0;
const dayMs = 86400000;
const goalScope = ['clinicRef', 'basisRef', 'month', 'currency'];

function validGoalTerms(goal) {
  return goal && goal.currency === 'KRW' && whole(goal.amount) &&
    [goal.clinicRef, goal.basisRef, goal.targetRef, goal.sourceRef].every(goalRef) &&
    validDay(goal.month + '-01');
}

function goalCheckpoint(goal, reportDate, row, actualTargetRef = goal.targetRef) {
  if (!validDay(reportDate) || reportDate < goal.month + '-01') return {status: 'date_required'};
  const start = Date.parse(goal.month + '-01');
  const end = new Date(start);
  end.setUTCMonth(end.getUTCMonth() + 1);
  const nextMonth = end.getTime();
  const cutoff = Math.min(Date.parse(reportDate) - dayMs, nextMonth - dayMs);
  const through = new Date(cutoff).toISOString().slice(0, 10);
  if (!row || row.targetRef !== actualTargetRef || !goalScope.every(k => row[k] === goal[k]) ||
      row.kind !== 'actual' || row.through !== through || !goalRef(row.sourceRef) ||
      !whole(row.revenue) || (cutoff < start && row.revenue !== 0)) return {status: 'actual_to_cutoff_required', through};
  const remainingWon = Math.max(0, goal.amount - row.revenue);
  const facts = {through, targetWon: goal.amount, actualWon: row.revenue, remainingWon,
    sources: [goal.sourceRef, row.sourceRef]};
  const elapsed = row.actualWorkdays, remaining = row.remainingWorkdays;
  if (!goalRef(row.workdaySourceRef) || !whole(elapsed) || !whole(remaining) ||
      elapsed > (cutoff - start) / dayMs + 1 || remaining > (nextMonth - cutoff) / dayMs - 1)
    return {...facts, status: remainingWon === 0 ? 'achieved' : 'workdays_required',
      requiredDailyWon: remainingWon === 0 ? 0 : null};
  facts.sources.push(row.workdaySourceRef);
  const actualDailyWon = elapsed === 0 ? null :
    Number((BigInt(row.revenue) + BigInt(Math.floor(elapsed / 2))) / BigInt(elapsed));
  const progress = {...facts, actualWorkdays: elapsed, remainingWorkdays: remaining, actualDailyWon};
  if (remainingWon === 0) return {...progress, status: 'achieved', requiredDailyWon: 0};
  if (remaining === 0) return {...progress, status: cutoff === nextMonth - dayMs ? 'month_ended_short' : 'no_workdays_left',
    requiredDailyWon: null};
  const divisor = BigInt(remaining);
  const requiredDailyWon = Number((BigInt(remainingWon) + divisor - 1n) / divisor);
  return {...progress, status: 'in_progress', requiredDailyWon,
    gapFromActualDailyWon: actualDailyWon == null ? null : requiredDailyWon - actualDailyWon};
}

export function monthlyGoalPace({goal, date, current, previous} = {}) {
  if (goal?.status !== 'owner_confirmed' || !validGoalTerms(goal)) return {status: 'confirmed_target_required'};
  const result = goalCheckpoint(goal, date, current);
  if (!previous || result.requiredDailyWon == null) return result;
  const prior = goalCheckpoint(goal, previous.reportDate, previous);
  if (prior.requiredDailyWon == null || prior.through >= result.through ||
      (prior.actualWorkdays != null && result.actualWorkdays != null && prior.actualWorkdays > result.actualWorkdays))
    return {...result, priorComparison: {status: 'not_comparable'}};
  const plannedDaysChanged = prior.actualWorkdays == null || result.actualWorkdays == null ? null :
    prior.actualWorkdays + prior.remainingWorkdays !== result.actualWorkdays + result.remainingWorkdays;
  return {...result, priorComparison: {status: 'compared', through: prior.through,
    requiredDailyWon: prior.requiredDailyWon, changeWon: result.requiredDailyWon - prior.requiredDailyWon,
    plannedDaysChanged, sources: prior.sources}};
}

// Compare cumulative actuals to the minimum whole-won checkpoint under an even
// workday allocation. Do not multiply an already rounded daily requirement.
export function monthlyGoalProgress({goal, date, current} = {}) {
  if (goal?.status !== 'owner_confirmed' || !validGoalTerms(goal) || goal.superseded === true)
    return {status:'confirmed_target_required'};
  if (current?.superseded === true || (current?.reportDate !== undefined && current.reportDate !== date))
    return {status:'actual_to_cutoff_required'};
  const point = goalCheckpoint(goal, date, current);
  if (point.actualWon === undefined) return point;
  const {actualWorkdays: elapsed, remainingWorkdays: remaining, through} = point;
  if (elapsed === undefined) return {status:'workdays_required', through};

  // Weekdays bound, but cannot replace, a verified calendar including closures.
  const first = Date.parse(goal.month + '-01'), cutoff = Date.parse(through);
  const end = new Date(first);
  end.setUTCMonth(end.getUTCMonth() + 1);
  let past = 0, future = 0;
  for (let t = first; t < end.getTime(); t += dayMs) {
    const day = new Date(t).getUTCDay();
    if (day === 0 || day === 6) continue;
    if (t <= cutoff) past++;
    else future++;
  }
  if (elapsed > past || remaining > future || (!elapsed && point.actualWon))
    return {status:'check_workdays', through};
  const totalWorkdays = elapsed + remaining;
  if (!totalWorkdays) return {status:'no_workdays', through, point};
  if (!elapsed) return {status:'not_started', through, point, totalWorkdays};
  const plannedWon = cumulativeTarget(point.targetWon, elapsed, totalWorkdays);
  const differenceWon = point.actualWon - plannedWon;
  return {status:'compared', through, point, totalWorkdays, plannedWon, differenceWon,
    position:differenceWon > 0 ? 'ahead' : differenceWon < 0 ? 'behind' : 'on_track',
    monthEnded:cutoff + dayMs === end.getTime()};
}

function cumulativeTarget(target, elapsed, total) {
  const divisor = BigInt(total);
  return Number((BigInt(target) * BigInt(elapsed) + divisor - 1n) / divisor);
}

export function monthlyGoalProgressChange({goal, date, current, previous} = {}) {
  if ([current,previous].some(row => row?.corrected === true || row?.superseded === true))
    return {status:'check_corrections'};
  const after = monthlyGoalProgress({goal,date,current});
  if (after.status !== 'compared') return {status:after.status,after};
  if (!previous) return {status:'previous_required',after};
  const before = monthlyGoalProgress({goal,date:previous.reportDate,current:previous});
  if (before.status !== 'compared')
    return {status:'not_comparable',previousIssue:before.status,after};
  if (before.through >= after.through || previous.sourceRef.trim() === current.sourceRef.trim())
    return {status:'not_comparable',previousIssue:'distinct_checkpoints_required',after};
  const intervalRevenueWon = after.point.actualWon - before.point.actualWon;
  if (intervalRevenueWon < 0 || (current.priorRevenue !== undefined &&
      current.priorRevenue !== before.point.actualWon)) return {status:'check_corrections'};
  const additionalWorkdays = after.point.actualWorkdays - before.point.actualWorkdays;
  let weekdays = 0;
  for (let t = Date.parse(before.through) + dayMs; t <= Date.parse(after.through); t += dayMs) {
    const day = new Date(t).getUTCDay();
    if (day !== 0 && day !== 6) weekdays++;
  }
  if (additionalWorkdays < 0 || additionalWorkdays > weekdays || (!additionalWorkdays && intervalRevenueWon))
    return {status:'check_history'};
  const changeWon = after.differenceWon - before.differenceWon;
  if (!Number.isSafeInteger(changeWon)) return {status:'amount_out_of_range'};
  const facts = {status:'compared',before,after,additionalWorkdays,intervalRevenueWon,changeWon,
    direction:changeWon > 0 ? 'improved' : changeWon < 0 ? 'worsened' : 'unchanged',
    plannedDaysChanged:before.totalWorkdays !== after.totalWorkdays};
  // Never extrapolate past 100% of the earlier plan when extra workdays were added.
  if (after.point.actualWorkdays > before.totalWorkdays)
    return {...facts,breakdown:'prior_plan_exceeded'};
  const interimPlannedWon = cumulativeTarget(goal.amount, after.point.actualWorkdays, before.totalWorkdays);
  const progressWon = intervalRevenueWon - (interimPlannedWon - before.plannedWon);
  const scheduleWon = interimPlannedWon - after.plannedWon;
  return {...facts,breakdown:'available',interimPlannedWon,progressWon,scheduleWon};
}

// Hold the previous total workday count fixed first. The second difference absorbs
// the interaction with the changed schedule. Use whole won at each checkpoint.
export function monthlyPaceDrivers({goal, date, current, previous} = {}) {
  if (goal?.status !== 'owner_confirmed' || !validGoalTerms(goal)) return {status:'confirmed_target_required'};
  const after = goalCheckpoint(goal, date, current);
  if (after.requiredDailyWon == null) return {status:after.status, after};
  if (!previous) return {status:'previous_required', after};
  const before = goalCheckpoint(goal, previous.reportDate, previous);
  if (before.requiredDailyWon == null || before.through >= after.through ||
      current.sourceRef.trim() === previous.sourceRef.trim() ||
      (current.reportDate !== undefined && current.reportDate !== date))
    return {status:'not_comparable', after};
  if ([current,previous].some(row => row.superseded === true || row.corrected === true) ||
      after.actualWon < before.actualWon ||
      (current.priorRevenue !== undefined && current.priorRevenue !== before.actualWon))
    return {status:'check_corrections'};
  const dailyChangeWon = after.requiredDailyWon - before.requiredDailyWon;
  const facts = {before, after, dailyChangeWon};
  if (after.status === 'achieved') return {...facts,status:'achieved'};
  const elapsed = after.actualWorkdays - before.actualWorkdays;
  const gap = (Date.parse(after.through) - Date.parse(before.through)) / dayMs;
  const revenueWon = after.actualWon - before.actualWon;
  if (elapsed < 0 || elapsed > gap || (!elapsed && revenueWon) ||
      (!before.actualWorkdays && before.actualWon))
    return {status:'check_history'};
  const days = before.remainingWorkdays - elapsed;
  if (days <= 0) return {...facts,status:'baseline_days_exhausted'};
  const divisor = BigInt(days);
  const interimDailyWon = Number((BigInt(after.remainingWon) + divisor - 1n) / divisor);
  return {...facts,status:'explained',additionalWorkdays:elapsed,intervalRevenueWon:revenueWon,
    baselineRemainingWorkdays:days, interimDailyWon,
    progressWon:interimDailyWon - before.requiredDailyWon,
    scheduleWon:after.requiredDailyWon - interimDailyWon,
    plannedDaysChanged:days !== after.remainingWorkdays};
}

export function monthlyGoalChange({goal, replacement, date, current, mode, schedule} = {}) {
  if (goal?.status !== 'owner_confirmed' || !validGoalTerms(goal)) return {status: 'confirmed_target_required'};
  if (!['owner_hypothetical', 'owner_confirmed'].includes(replacement?.status) || !validGoalTerms(replacement))
    return {status: 'replacement_required'};
  if (replacement.previousTargetRef !== goal.targetRef || replacement.targetRef === goal.targetRef ||
      !goalScope.every(key => replacement[key] === goal[key])) return {status: 'goal_scope_mismatch'};

  // Actuals may be bound to either confirmed revision, never to a hypothetical one.
  const confirmedNewActuals = replacement.status === 'owner_confirmed' && current?.targetRef === replacement.targetRef;
  const actualTargetRef = confirmedNewActuals ? replacement.targetRef : goal.targetRef;
  const before = goalCheckpoint(goal, date, current, actualTargetRef);
  if (before.actualWon == null) return before;
  if (mode === 'monthly_plan_change') {
    if (before.remainingWorkdays == null) return {status: 'workdays_required', before};
    const result = compareRevisedSchedule(before, replacement, date, current, schedule);
    if (!result.after) return result;
    const changeKind = [replacement.status, schedule.status].includes('owner_hypothetical')
      ? 'owner_hypothetical' : 'owner_confirmed';
    return {...result, changeKind, goalChangeKind: replacement.status, scheduleChangeKind: schedule.status};
  }
  const after = goalCheckpoint(replacement, date, current, actualTargetRef);
  return compareDailyRequirement(before, after, replacement.status);
}

function compareDailyRequirement(before, after, changeKind) {
  const dailyAvailable = before.requiredDailyWon != null && after.requiredDailyWon != null;
  const status = dailyAvailable ? 'compared' :
    (before.requiredDailyWon == null ? before.status : after.status);
  return {status, changeKind, before, after,
    dailyChangeWon: dailyAvailable ? after.requiredDailyWon - before.requiredDailyWon : null};
}

function revisedDayCount(current, schedule) {
  if (schedule.kind === 'count') {
    if (schedule.closeDates !== undefined || schedule.openDates !== undefined || !whole(schedule.remainingWorkdays))
      return null;
    return schedule.remainingWorkdays;
  }
  if (schedule.kind !== 'dates' || !Array.isArray(current.plannedDates)) return null;
  const {closeDates = [], openDates = []} = schedule;
  const inPeriod = d => validDay(d) && d > current.through && d.slice(0, 7) === current.month;
  if (![current.plannedDates, closeDates, openDates].every(list => Array.isArray(list) && list.every(inPeriod)) ||
      !(closeDates.length || openDates.length)) return null;
  const planned = new Set(current.plannedDates);
  if (planned.size !== current.remainingWorkdays) return null;
  const closing = new Set(closeDates);
  if (openDates.some(day => closing.has(day))) return null;
  for (const day of closing) planned.delete(day);
  for (const day of openDates) planned.add(day);
  if (schedule.remainingWorkdays !== undefined && schedule.remainingWorkdays !== planned.size) return null;
  return planned.size;
}

export function monthlyWorkdayChange({goal, date, current, schedule} = {}) {
  if (goal?.status !== 'owner_confirmed' || !validGoalTerms(goal)) return {status: 'confirmed_target_required'};
  const before = goalCheckpoint(goal, date, current);
  if (before.actualWon == null || before.remainingWorkdays == null) return before;
  return compareRevisedSchedule(before, goal, date, current, schedule);
}

function compareRevisedSchedule(before, goal, date, current, schedule) {
  if (!['owner_hypothetical', 'owner_confirmed'].includes(schedule?.status) || !goalRef(schedule.sourceRef))
    return {status: 'schedule_change_required'};
  if (schedule.previousWorkdaySourceRef !== current.workdaySourceRef ||
      !['clinicRef','month','through'].every(key => schedule[key] === current[key]))
    return {status: 'schedule_scope_mismatch'};
  const days = revisedDayCount(current, schedule);
  if (days === null) return {status: 'schedule_days_required'};
  // Keep the validated actuals bound to their original target, even in a simulation.
  const after = goalCheckpoint(goal, date, {...current, remainingWorkdays:days}, current.targetRef);
  if (after.remainingWorkdays == null) return {status: 'schedule_days_required'};
  if (!after.sources.includes(schedule.sourceRef)) after.sources.push(schedule.sourceRef);
  return compareDailyRequirement(before, after, schedule.status);
}

// Calendar facts are supplied by the host. Never send clinic data to a holiday service.
function officialMonth(calendar, date, inMonth) {
  if (calendar?.complete !== true || calendar.month !== date.slice(0, 7) ||
      !validDay(calendar.checkedOn) || calendar.checkedOn < date ||
      !Array.isArray(calendar.dates) || !calendar.dates.every(inMonth) ||
      !goalRef(calendar.sourceUrl)) return false;
  try {
    const u = new URL(calendar.sourceUrl);
    return u.protocol === 'https:' && !u.username && !u.password && !u.port &&
      /(?:\.go\.kr|(?:^|\.)kasi\.re\.kr)$/.test(u.hostname) &&
      ![...u.searchParams.keys()].some(k => /token|secret|api.?key|service.?key/i.test(k));
  } catch { return false; }
}

function plannedWorkday(day, excluded) {
  const weekday = new Date(day).getUTCDay();
  return weekday!==0 && weekday!==6 && !excluded.has(day);
}

export function chatMonthCalendar(input) {
  const {date, through, cumulativeRevenue, sourceRef, closures, holidays, ownerDays,
    clinicRef, basisRef, priorYearLookup, goal} = input ?? {};
  if (!validDay(date) || date < '1001-01-01' || date > '9998-12-31')
    return {status:'date_required'};
  const month = date.slice(0,7), first = Date.parse(month + '-01');
  const cutoff = new Date(Date.parse(date) - dayMs).toISOString().slice(0,10);
  if (through !== cutoff || !whole(cumulativeRevenue) || !goalRef(sourceRef) ||
      (date.endsWith('-01') && cumulativeRevenue !== 0))
    return {status:'actual_to_cutoff_required',through:cutoff};
  const facts = {date, month, through, cumulativeRevenue, sourceRef};
  const inMonth = d => validDay(d) && d.slice(0,7) === month;
  if (!Array.isArray(closures) || !closures.every(inMonth))
    return {...facts,status:'closures_required'};
  const verified = officialMonth(holidays,date,inMonth);
  const excluded = new Set([...closures,...(verified ? holidays.dates : [])]);
  let elapsed = 0, total = 0;
  const end = new Date(first);
  end.setUTCMonth(end.getUTCMonth()+1);
  for (let t=first;t<end.getTime();t+=dayMs) {
    const iso = new Date(t).toISOString().slice(0,10);
    if (!plannedWorkday(iso,excluded)) continue;
    total++;
    if (iso<date) elapsed++;
  }
  if (ownerDays != null) {
    const {actualWorkdays:a,totalWorkdays:n} = ownerDays;
    if (ownerDays.confirmed!==true || ownerDays.date!==date || !goalRef(ownerDays.sourceRef) ||
        !whole(a) || !whole(n) || a>n || a>elapsed || n-a>total-elapsed ||
        (verified && (a!==elapsed || n!==total)))
      return {...facts,status:'check_workdays'};
    elapsed=a;
    total=n;
  } else if (!verified) return {...facts,status:'workdays_required'};
  if (!elapsed && cumulativeRevenue !== 0) return {...facts,status:'check_workdays'};
  const remaining = total-elapsed;
  const workdaySourceRef = verified ? holidays.sourceUrl : ownerDays.sourceRef;
  const workdays = {actualWorkdays:elapsed,totalWorkdays:total,remainingWorkdays:remaining,
    basis:verified?'official_calendar':'owner_confirmed',workdaySourceRef,
    closures:[...new Set(closures)].sort()};
  if (verified) {
    workdays.holidays=[...new Set(holidays.dates)].sort();
    workdays.checkedOn=holidays.checkedOn;
  }
  const result = {...facts,workdays,status:elapsed?'calculated':total?'not_started':'no_workdays'};
  const sameScope = row => goalRef(clinicRef) && goalRef(basisRef) &&
    row?.clinicRef===clinicRef && row.basisRef===basisRef;
  if (elapsed) {
    const {metrics} = analyzeRevenue({date,cumulativeRevenue,actualWorkdays:elapsed,totalWorkdays:total});
    if (!whole(Math.round(metrics.monthForecast))) return {...facts,status:'amount_out_of_range'};
    result.dailyAverage = metrics.dailyAverage;
    result.monthForecast = metrics.monthForecast;
    result.forecastStatus = remaining ? metrics.forecastStatus : 'no_remaining_workdays';
    if (remaining===0) result.monthForecast = cumulativeRevenue;
    if (sameScope(priorYearLookup)) {
      const prior=comparePriorYear(date,priorYearLookup,result.monthForecast);
      if (prior.status==='confirmed') result.priorYear=prior;
      else result.priorStatus=prior.status;
    }
  }
  if (sameScope(goal) && goal.month===month && goal.superseded!==true &&
      validGoalTerms(goal) && goal.status==='owner_confirmed') {
    result.pace=monthlyGoalPace({date,goal,current:{
      clinicRef,basisRef,month,currency:'KRW',kind:'actual',targetRef:goal.targetRef,
      revenue:cumulativeRevenue,through,sourceRef,actualWorkdays:elapsed,
      remainingWorkdays:remaining,workdaySourceRef
    }});
  }
  return result;
}

// Round only the final display amount. Do not use this value to decide if the goal is met.
function forecastWon(actual, elapsed, total) {
  return Number((BigInt(actual)*BigInt(total) + BigInt(Math.floor(elapsed/2))) / BigInt(elapsed));
}

// Compare two real month-to-date reports. Never reuse a rounded display average.
export function chatForecastChange({previous,current,asOf,sourceRef}={}) {
  const reports=[previous,current];
  const invalid=r=>r?.mode!=='chat_month_calendar' || !validDay(r.date) ||
    !goalRef(r.sourceRef) || !goalRef(r.clinicRef) || !goalRef(r.basisRef) ||
    r.confirmed!==true || r.complete!==true || r.currency!=='KRW' ||
    (r.kind!==undefined && r.kind!=='actual') || (r.month!==undefined && r.month!==r.date.slice(0,7)) ||
    (r.start!==undefined && r.start!==r.date.slice(0,7)+'-01') ||
    [r.partial,r.revoked,r.withdrawn,r.conflicting,r.superseded,r.hypothetical].includes(true);
  if (!goalRef(sourceRef) || reports.some(invalid) || asOf!==current.date)
    return {status:'confirmed_reports_required'};
  if (previous.date>=asOf || previous.date.slice(0,7)!==asOf.slice(0,7) ||
      previous.sourceRef.trim()===current.sourceRef.trim() ||
      previous.clinicRef!==current.clinicRef || previous.basisRef!==current.basisRef)
    return {status:'not_comparable'};
  if (reports.some(r=>r.corrected===true) ||
      (current.priorRevenue!==undefined && current.priorRevenue!==previous.cumulativeRevenue) ||
      current.cumulativeRevenue<previous.cumulativeRevenue)
    return {status:'check_corrections'};
  const pair=reports.map(r=>chatMonthCalendar({...r,goal:undefined,priorYearLookup:undefined}));
  const bad=pair.findIndex(r=>r.status!=='calculated');
  if (bad>=0) return {status:pair[bad].status,report:bad?'current':'previous'};
  const [a,b]=pair.map(r=>r.workdays);
  const days=b.actualWorkdays-a.actualWorkdays;
  const difference=current.cumulativeRevenue-previous.cumulativeRevenue;
  const excluded=w=>new Set([...w.closures,...(w.holidays??[])]);
  const oldOff=excluded(a), newOff=excluded(b);
  let possible=0;
  for (let t=Date.parse(pair[0].month+'-01');t<Date.parse(asOf);t+=dayMs) {
    const d=new Date(t).toISOString().slice(0,10);
    const open=plannedWorkday(d,newOff);
    if (d<previous.date) {
      // Do not reinterpret a revised historical calendar as newly elapsed days.
      if (plannedWorkday(d,oldOff)!==open) return {status:'check_history'};
    } else if (open) possible++;
  }
  if (days<0 || days>possible || (!days && difference) ||
      (b.basis==='official_calendar' && days!==possible)) return {status:'check_history'};
  const [before,after]=pair.map(({date,through,cumulativeRevenue,sourceRef,workdays:w})=>({
    date,through,sourceRef,cumulativeRevenue,workdaySourceRef:w.workdaySourceRef,
    actualWorkdays:w.actualWorkdays,totalWorkdays:w.totalWorkdays,
    dailyAverageWon:forecastWon(cumulativeRevenue,w.actualWorkdays,1),
    monthForecastWon:forecastWon(cumulativeRevenue,w.actualWorkdays,w.totalWorkdays)
  }));
  const fixedDaysWon=forecastWon(after.cumulativeRevenue,after.actualWorkdays,before.totalWorkdays);
  if (![before.monthForecastWon,after.monthForecastWon,fixedDaysWon].every(whole))
    return {status:'amount_out_of_range'};
  const historyConfirmed=current.priorRevenue===previous.cumulativeRevenue;
  return {status:'compared',asOf,sourceRef,before,after,
    intervalStart:previous.date,intervalEnd:current.through,additionalWorkdays:days,
    cumulativeChangeWon:difference,historyConfirmed,
    intervalDailyWon:days ? forecastWon(difference,days,1) : null,
    forecastChangeWon:after.monthForecastWon-before.monthForecastWon,
    paceWon:fixedDaysWon-before.monthForecastWon,scheduleWon:after.monthForecastWon-fixedDaysWon};
}

// Keep earned revenue fixed and extrapolate only the remaining planned workdays.
export function chatIntervalForecast(input={}) {
  const comparison=chatForecastChange(input);
  if (comparison.status!=='compared') return comparison;
  const {current,previous,asOf,sourceRef}=input;
  if (current.priorThrough!==undefined && current.priorThrough!==previous.through)
    return {status:'check_history'};
  const {after,before,additionalWorkdays:days,cumulativeChangeWon,historyConfirmed}=comparison;
  const {cumulativeRevenue:actual,actualWorkdays:elapsed,totalWorkdays:total,through}=after;
  const left=total-elapsed, g=current.goal;
  // Reuse the calendar's scope, month, and owner-confirmation checks on the active goal only.
  const pace=g && ![g.revoked,g.withdrawn,g.conflicting,g.hypothetical,g.partial,g.corrected].includes(true)
    ? chatMonthCalendar({...current,priorYearLookup:undefined}).pace : null;
  const goal=pace ? {status:pace.status,targetWon:pace.targetWon,actualDifferenceWon:actual-pace.targetWon,
    sourceRef:g.sourceRef,targetRef:g.targetRef} : {status:'confirmed_target_required'};
  const facts={asOf,sourceRef,through,actualWon:actual,actualWorkdays:elapsed,remainingWorkdays:left,
    sources:[before.sourceRef,before.workdaySourceRef,after.sourceRef,after.workdaySourceRef],goal};
  if (!left) return {...facts,status:'no_workdays_left'};
  function estimate(revenue,count) {
    const d=BigInt(count), n=BigInt(actual)*d+BigInt(revenue)*BigInt(left);
    const out={dailyWon:roundedWon(BigInt(revenue),d),forecastWon:roundedWon(n,d)};
    if (pace) {
      const gap=n-BigInt(pace.targetWon)*d;
      out.relation=gap>0n?'above':gap<0n?'below':'equal';
      out.differenceWon=out.forecastWon-pace.targetWon;
    }
    return out;
  }
  const cumulative=estimate(actual,elapsed);
  if (!days || !historyConfirmed)
    return {...facts,cumulative,status:!days?'no_new_workdays':'prior_revenue_required'};
  const recent=estimate(cumulativeChangeWon,days);
  if (!whole(recent.forecastWon)) return {status:'amount_out_of_range'};
  return {...facts,status:'estimated',cumulative,recent,additionalWorkdays:days,
    intervalStart:comparison.intervalStart,intervalEnd:comparison.intervalEnd};
}

// Non-overlapping periods: previous month-to-date vs. new workdays only.
export function chatIntervalDrivers(input={}) {
  const comparison=chatForecastChange(input);
  if (comparison.status!=='compared') return comparison;
  const {previous,current}=input;
  if (current.priorThrough!==undefined && current.priorThrough!==previous.through)
    return {status:'check_history'};
  const {before,additionalWorkdays,historyConfirmed,cumulativeChangeWon}=comparison;
  const result={...comparison,basis:'daily_actuals',currency:'KRW'};
  const hold=status=>({...result,drivers:{status}});
  if (!additionalWorkdays) return hold('no_new_workdays');
  if (!historyConfirmed) return hold('prior_revenue_required');
  const d0=BigInt(before.actualWorkdays), d1=BigInt(additionalWorkdays);
  const r0=BigInt(before.cumulativeRevenue), r1=BigInt(cumulativeChangeWon);
  result.dailyChangeWon=roundedWon(r1*d0-r0*d1,d0*d1);
  const visitBasisRef=previous.visitBasisRef;
  if (!goalRef(visitBasisRef) || visitBasisRef!==current.visitBasisRef ||
      ![previous,current].every(r=>r.visitsConfirmed===true && whole(r.visits) &&
        ![r.visitsCorrected,r.visitsConflicting,r.visitsPartial,r.visitsRevoked].includes(true) &&
        (r.visitsThrough===undefined || r.visitsThrough===r.through)))
    return hold('confirmed_visits_required');
  if (current.priorVisits!==previous.visits)
    return hold('check_prior_visits');
  const intervalVisits=current.visits-previous.visits;
  if (previous.visits<=0 || intervalVisits<=0) return hold('positive_visit_counts_required');
  const n0=BigInt(previous.visits), n1=BigInt(intervalVisits);
  // Change in visits/day × mean realized won/visit. Split the interaction equally.
  const visitsWon=roundedWon((n1*d0-n0*d1)*(r0*n1+r1*n0),2n*d0*d1*n0*n1);
  const revenuePerVisitWon=result.dailyChangeWon-visitsWon;
  if (![visitsWon,revenuePerVisitWon].every(Number.isSafeInteger)) return hold('amount_out_of_range');
  const rates=(visits,days,revenue)=>({visits,visitsPerDay:visits/days,revenuePerVisitWon:revenue/visits});
  return {...result,drivers:{status:'compared',method:'symmetric_daily_decomposition',visitBasisRef,
    baseline:rates(previous.visits,before.actualWorkdays,before.cumulativeRevenue),
    interval:rates(intervalVisits,additionalWorkdays,cumulativeChangeWon),visitsWon,revenuePerVisitWon}};
}

// A verified first-N total or an independently confirmed ordered list of the first N open days.
export function chatEqualWorkdays({calendar,asOf,sourceRef,prior}={}) {
  const stale=r=>!r || [r.withdrawn,r.revoked,r.conflicting,r.superseded].includes(true);
  if (calendar?.mode!=='chat_month_calendar' || !validDay(asOf) || asOf!==calendar.date ||
      !goalRef(sourceRef) || stale(calendar) || !goalRef(calendar.clinicRef) || !goalRef(calendar.basisRef) ||
      (calendar.currency!=null && calendar.currency!=='KRW')) return {status:'current_calendar_required'};
  const current=chatMonthCalendar({...calendar,goal:undefined,priorYearLookup:undefined});
  if (current.status!=='calculated') return {status:current.status,through:current.through};
  const n=current.workdays.actualWorkdays, month=(Number(asOf.slice(0,4))-1)+asOf.slice(4,7);
  const period=(m,end,revenue,ref)=>({start:m+'-01',end,actualWorkdays:n,revenue,sourceRef:ref,
    dailyAverageWon:forecastWon(revenue,n,1)});
  const now=period(current.month,current.through,current.cumulativeRevenue,current.sourceRef);
  const facts={asOf,sourceRef,workdaySourceRef:current.workdays.workdaySourceRef,current:now,priorMonth:month};
  const stop=status=>({...facts,status});
  const scope=r=>r?.clinicRef===calendar.clinicRef && r.basisRef===calendar.basisRef && r.currency==='KRW';
  const verified=r=>!stale(r) && r.confirmed===true && goalRef(r.sourceRef);
  const openDate=d=>validDay(d) && d.slice(0,7)===month && ![0,6].includes(new Date(d).getUTCDay());
  if (!verified(prior) || prior.complete!==true) return stop('prior_window_required');
  if (!scope(prior) || prior.month!==month) return stop('scope_mismatch');
  if (prior.actualWorkdays!==n || !openDate(prior.through)) return stop('workday_mismatch');
  let possible=0;
  for (let t=Date.parse(month+'-01');t<=Date.parse(prior.through);t+=dayMs)
    if (![0,6].includes(new Date(t).getUTCDay())) possible++;
  if (possible<n) return stop('workday_mismatch');
  let records;
  if (prior.kind==='first_workdays_total' && prior.records==null && whole(prior.amount)) {
    records=[prior];
  } else if (prior.kind==='daily_actuals' && Array.isArray(prior.records)) {
    const dates=prior.workDates;
    if (!Array.isArray(dates) || dates.length!==n || dates.at(-1)!==prior.through ||
        !dates.every((d,i)=>openDate(d) && (!i || dates[i-1]<d))) return stop('workday_mismatch');
    const byDate=new Map(),refs=new Map();
    for (const row of prior.records) {
      if (row?.superseded===true) continue;
      if (!verified(row) || row.kind!=='daily_actual' || !dates.includes(row.date) || !whole(row.amount))
        return stop('prior_window_required');
      if (!scope(row)) return stop('scope_mismatch');
      const prev=byDate.get(row.date);
      if (refs.has(row.sourceRef) && refs.get(row.sourceRef)!==row.date) return stop('conflicting_records');
      if (prev && prev.amount!==row.amount) return stop('conflicting_records');
      refs.set(row.sourceRef,row.date);
      if (prev && (prev.visits!==row.visits || prev.visitBasisRef!==row.visitBasisRef ||
          prev.visitsConfirmed!==row.visitsConfirmed)) byDate.set(row.date,{...prev,visitsConfirmed:false});
      else if (!prev) byDate.set(row.date,row);
    }
    if (byDate.size!==n) return stop('prior_window_required');
    records=dates.map(d=>byDate.get(d));
  } else return stop('prior_window_required');
  const sum=k=>records.reduce((total,r)=>total+r[k],0);
  const revenue=sum('amount');
  if (!whole(revenue)) return stop('amount_out_of_range');
  const baseline=period(month,prior.through,revenue,prior.sourceRef);
  const result={...facts,status:'compared',baseline,priorSourceRefs:records.map(r=>r.sourceRef),
    changeWon:now.revenue-revenue,changeRate:ratio(now.revenue,revenue)};
  const {clinicRef,basisRef,visitBasisRef}=calendar;
  if (goalRef(visitBasisRef) && [calendar,...records].every(r=>r.visitsConfirmed===true &&
      r.visitBasisRef===visitBasisRef && whole(r.visits)) && whole(sum('visits'))) {
    const common={clinicRef,basisRef,visitBasisRef,coverage:'elapsed_month',kind:'actual',currency:'KRW'};
    result.drivers=compareRevenueDrivers({baseline:{...common,...baseline,visits:sum('visits')},
      current:{...common,...now,visits:calendar.visits}});
  }
  return result;
}

// Compare to a closed prior month without creating, overriding or using a monthly goal.
export function chatPriorYearPace({calendar, asOf, sourceRef} = {}) {
  if (calendar?.mode!=='chat_month_calendar' || !validDay(asOf) || asOf!==calendar.date || !goalRef(sourceRef))
    return {status:'current_calendar_required'};
  const {priorYearLookup:lookup,clinicRef,basisRef}=calendar;
  const current=chatMonthCalendar({...calendar,goal:undefined,priorYearLookup:undefined});
  if (!['calculated','not_started','no_workdays'].includes(current.status))
    return {status:current.status,through:current.through};
  const {through,cumulativeRevenue:actualWon,workdays}=current;
  const {actualWorkdays:elapsed,remainingWorkdays:left,totalWorkdays:total}=workdays;
  const facts={asOf,sourceRef,through,actualWon,actualSourceRef:current.sourceRef,workdays};
  const invalid=row=>row?.superseded===true || row?.withdrawn===true || row?.revoked===true;
  if ((calendar.currency!=null && calendar.currency!=='KRW') || invalid(calendar) || calendar.conflicting===true)
    return {status:'current_calendar_required'};
  if (lookup?.status==='read' && (!goalRef(clinicRef) || !goalRef(basisRef) ||
      clinicRef!==lookup.clinicRef || basisRef!==lookup.basisRef || invalid(lookup) ||
      (lookup.currency!=null && lookup.currency!=='KRW')))
    return {...facts,status:'scope_unconfirmed'};
  const records=Array.isArray(lookup?.records) ? lookup.records.filter(r=>!invalid(r)) : undefined;
  const prior=comparePriorYear(asOf,lookup && {...lookup,records},current.monthForecast);
  if (prior.status!=='confirmed') return {...facts,status:prior.status,priorYear:prior};
  if (lookup.conflicting===true || records.some(r=>r?.month===prior.month && r.clinicRef===clinicRef &&
      r.basisRef===basisRef && r.currency==='KRW' && r.kind==='final_month_total' && r.conflicting===true))
    return {...facts,status:'conflicting_totals'};
  const remainingWon=Math.max(0,prior.actual-actualWon);
  const actualDailyWon=elapsed ? forecastWon(actualWon,elapsed,1) : null;
  const monthForecastWon=elapsed ? forecastWon(actualWon,elapsed,total) : null;
  const result={...facts,priorYear:prior,remainingWon,actualDailyWon,monthForecastWon,
    forecastGapWon:elapsed ? monthForecastWon-prior.actual : null,
    requiredDailyWon:null,gapFromActualDailyWon:null};
  if (!remainingWon) return {...result,status:'achieved',requiredDailyWon:0};
  if (!left) return {...result,status:'no_workdays_left'};
  const divisor=BigInt(left);
  const requiredDailyWon=Number((BigInt(remainingWon)+divisor-1n)/divisor);
  return {...result,status:'in_progress',requiredDailyWon,
    gapFromActualDailyWon:elapsed ? requiredDailyWon-actualDailyWon : null};
}

// Reuse the exact cutoff, clinic and workday counts used for the prior-year comparison.
export function chatDualPace(input = {}) {
  const {calendar, asOf, sourceRef, comparison} = input;
  if (!['meet','exceed'].includes(comparison)) return {status:'comparison_required'};
  const prior=chatPriorYearPace(input);
  if (!prior.workdays) return prior;
  const {actualWon, actualSourceRef, through, workdays}=prior;
  const {actualWorkdays:elapsed,remainingWorkdays:left}=workdays;
  const actualDailyWon=elapsed ? forecastWon(actualWon,elapsed,1) : null;
  const increment=comparison==='exceed' ? 1 : 0;
  function requirement(referenceWon,sources) {
    const thresholdWon=referenceWon+increment;
    if (!whole(thresholdWon)) return {status:'amount_out_of_range',referenceWon,sources};
    const remainingWon=Math.max(0,thresholdWon-actualWon);
    const facts={referenceWon,thresholdWon,remainingWon,sources};
    if (!remainingWon) return {...facts,status:'achieved',requiredDailyWon:0,gapFromActualDailyWon:null};
    if (!left) return {...facts,status:'no_workdays_left',requiredDailyWon:null,gapFromActualDailyWon:null};
    const days=BigInt(left);
    const requiredDailyWon=Number((BigInt(remainingWon)+days-1n)/days);
    return {...facts,status:'in_progress',requiredDailyWon,
      gapFromActualDailyWon:actualDailyWon===null ? null : requiredDailyWon-actualDailyWon};
  }
  const g=calendar.goal;
  const goal=validGoalTerms(g) && g.status==='owner_confirmed' && g.month===asOf.slice(0,7) &&
    g.clinicRef===calendar.clinicRef && g.basisRef===calendar.basisRef &&
    ![g.superseded,g.withdrawn,g.revoked,g.conflicting].includes(true)
    ? requirement(g.amount,[g.sourceRef]) : {status:'confirmed_target_required'};
  const priorYear=prior.priorYear?.status==='confirmed'
    ? requirement(prior.priorYear.actual,prior.priorYear.sourceRefs) : {status:prior.status};
  const facts={asOf,through,sourceRef,actualSourceRef,actualWon,actualDailyWon,workdays,comparison,goal,priorYear};
  if (goal.thresholdWon==null || priorYear.thresholdWon==null)
    return {...facts,status:'incomplete',combined:null};
  // Both benchmarks refer to the same revenue. They never add together.
  const binding=goal.thresholdWon===priorYear.thresholdWon ? 'both' :
    goal.thresholdWon>priorYear.thresholdWon ? 'goal' : 'prior_year';
  const combined={...(binding==='prior_year' ? priorYear : goal),binding};
  return {...facts,status:combined.status,combined};
}

export function chatClosureCapacity({calendar, asOf, sourceRef} = {}) {
  if (calendar?.mode!=='chat_month_calendar' || !validDay(asOf) || asOf!==calendar.date || !goalRef(sourceRef))
    return {status:'current_calendar_required'};
  const current=chatMonthCalendar(calendar);
  if (current.status!=='calculated') return {status:current.status,through:current.through};
  const {pace,workdays,cumulativeRevenue:actual}=current;
  if (!pace || calendar.goal.withdrawn===true || calendar.goal.conflicting===true ||
      calendar.goal.revoked===true || !whole(pace.remainingWon))
    return {status:'confirmed_target_required'};
  const {actualWorkdays:elapsed,remainingWorkdays:left,totalWorkdays:total}=workdays;
  const estimate=days=>forecastWon(actual,elapsed,elapsed+days);
  const plannedForecastWon=estimate(left);
  if (!whole(plannedForecastWon)) return {status:'amount_out_of_range'};
  const facts={asOf,sourceRef,pace,workdays,plannedForecastWon};
  if (pace.remainingWon===0)
    return {...facts,status:'achieved',minimumRemainingWorkdays:0,maxExtraClosures:left,limitForecastWon:actual};
  if (!left || !actual)
    return {...facts,status:!left?'no_workdays_left':'zero_average',minimumRemainingWorkdays:null,
      maxExtraClosures:0,shortfallWon:pace.remainingWon};
  // ceil((goal - actual) / (actual / elapsed)), keeping the exact daily rate.
  const days=(BigInt(pace.remainingWon)*BigInt(elapsed)+BigInt(actual)-1n)/BigInt(actual);
  if (days>BigInt(left)) {
    const gap=BigInt(pace.targetWon)*BigInt(elapsed)-BigInt(actual)*BigInt(total);
    return {...facts,status:'below_target',maxExtraClosures:0,
      minimumRemainingWorkdays:days<=BigInt(Number.MAX_SAFE_INTEGER)?Number(days):null,
      shortfallWon:Number((gap+BigInt(elapsed)-1n)/BigInt(elapsed))};
  }
  const minimum=Number(days);
  return {...facts,status:'estimated',minimumRemainingWorkdays:minimum,maxExtraClosures:left-minimum,
    limitForecastWon:estimate(minimum),oneMoreClosureForecastWon:estimate(minimum-1)};
}

// Map the exact required workday count to the verified dates of this month.
export function chatGoalDate({calendar,asOf,sourceRef}={}) {
  const unreliable=r=>r && (r.confirmed===false || r.complete===false ||
    [r.partial,r.revoked,r.withdrawn,r.conflicting,r.superseded,r.hypothetical,r.corrected].includes(true));
  if (!validDay(asOf) || calendar?.date!==asOf || calendar.mode!=='chat_month_calendar' ||
      !goalRef(sourceRef) || !goalRef(calendar.clinicRef) || !goalRef(calendar.basisRef) ||
      calendar.currency!=='KRW' || calendar.confirmed!==true || calendar.complete!==true ||
      (calendar.kind!==undefined && calendar.kind!=='actual') ||
      (calendar.month!==undefined && calendar.month!==asOf.slice(0,7)) ||
      (calendar.start!==undefined && calendar.start!==asOf.slice(0,7)+'-01') ||
      unreliable(calendar) || unreliable(calendar.ownerDays))
    return {status:'current_calendar_required'};
  if (unreliable(calendar.goal)) return {status:'confirmed_target_required'};
  if (unreliable(calendar.holidays)) return {status:'dated_calendar_required'};
  const result=chatClosureCapacity({calendar:{...calendar,priorYearLookup:undefined},asOf,sourceRef});
  const {status,pace,workdays,plannedForecastWon,minimumRemainingWorkdays,shortfallWon}=result;
  if (!workdays) return result;
  const facts={asOf,sourceRef,pace,workdays,plannedForecastWon};
  if (status==='achieved') return {...facts,status};
  if (status!=='estimated') return {...facts,status,shortfallWon};
  if (workdays.basis!=='official_calendar') return {...facts,status:'dated_calendar_required',minimumRemainingWorkdays};
  const excluded=new Set([...workdays.closures,...workdays.holidays]);
  const estimatedDate=nthOpenDate(asOf,excluded,minimumRemainingWorkdays);
  return estimatedDate ? {...facts,status,minimumRemainingWorkdays,estimatedDate} : {status:'check_workdays'};
}

function nthOpenDate(asOf,excluded,remaining) {
  for (let t=Date.parse(asOf);;t+=dayMs) {
    const day=new Date(t).toISOString().slice(0,10);
    if (day.slice(0,7)!==asOf.slice(0,7)) return null;
    if (plannedWorkday(day,excluded) && --remaining===0) return day;
  }
}

// Compare the two original projections, including the workday plan used at each cutoff.
export function chatGoalDateChange(input={}) {
  const pair=chatForecastChange(input);
  if (pair.status!=='compared') return pair;
  const {previous,current,asOf,sourceRef}=input;
  if (current.priorThrough!==undefined && current.priorThrough!==previous.through)
    return {status:'check_history'};
  const reports=[previous,current], snapshots=[];
  for (const calendar of reports) {
    const estimate=chatGoalDate({calendar,asOf:calendar.date,sourceRef});
    const report=calendar===previous?'previous':'current';
    if (!estimate.workdays) return {status:estimate.status,report};
    if (estimate.workdays.basis!=='official_calendar' || estimate.workdays.checkedOn>asOf)
      return {status:'dated_calendar_required',report};
    snapshots.push(estimate);
  }
  if (previous.goal.targetRef!==current.goal.targetRef || previous.goal.amount!==current.goal.amount)
    return {status:'target_changed'};
  const off=snapshots.map(({workdays:w})=>new Set([...w.closures,...w.holidays]));
  const changedWorkdays=[];
  for (let t=Date.parse(previous.date);;t+=dayMs) {
    const day=new Date(t).toISOString().slice(0,10);
    if (day.slice(0,7)!==asOf.slice(0,7)) break;
    if (plannedWorkday(day,off[0])!==plannedWorkday(day,off[1])) changedWorkdays.push(day);
  }
  const [before,after]=snapshots.map(({status,pace,estimatedDate,shortfallWon,plannedForecastWon})=>({
    status,through:pace.through,actualWon:pace.actualWon,actualDailyWon:pace.actualDailyWon,
    sources:pace.sources,plannedForecastWon,estimatedDate:estimatedDate??null,shortfallWon:shortfallWon??null
  }));
  const facts={status:'compared',asOf,sourceRef,targetWon:current.goal.amount,before,after,
    historyConfirmed:pair.historyConfirmed,changedWorkdays,calendarDayChange:null};
  if (after.status==='achieved')
    return {...facts,transition:before.status==='achieved'?'already_achieved':'newly_achieved'};
  if (!before.estimatedDate || !after.estimatedDate)
    return {...facts,transition:after.estimatedDate?'now_expected':before.estimatedDate?'now_short':'still_short'};
  const calendarDayChange=(Date.parse(after.estimatedDate)-Date.parse(before.estimatedDate))/dayMs;
  return {...facts,calendarDayChange,transition:calendarDayChange<0?'earlier':calendarDayChange>0?'later':'unchanged'};
}

// Both projections start with the same closed revenue and use today's calendar.
export function chatGoalDateByPace(input={}) {
  const pair=chatGoalDateChange(input);
  if (pair.status!=='compared') return pair;
  const {asOf,sourceRef,targetWon,after,before}=pair;
  const {through,actualWon}=after;
  const facts={asOf,sourceRef,through,targetWon,actualWon,calendarDayChange:null,
    sources:[...new Set([...before.sources,...after.sources])]};
  if (after.status==='achieved') return {...facts,status:'achieved'};
  if (after.status==='no_workdays_left')
    return {...facts,status:after.status,remainingWorkdays:0,shortfallWon:targetWon-actualWon};
  const interval=chatIntervalForecast(input);
  if (!['estimated','no_new_workdays','prior_revenue_required'].includes(interval.status)) return interval;
  const {remainingWorkdays,actualWorkdays,additionalWorkdays,intervalStart,intervalEnd}=interval;
  const cumulative={status:after.status,dailyWon:after.actualDailyWon,forecastWon:after.plannedForecastWon,
    estimatedDate:after.estimatedDate,shortfallWon:after.shortfallWon};
  const base={...facts,remainingWorkdays,actualWorkdays,cumulative};
  if (interval.status!=='estimated') return {...base,status:interval.status};
  const {current}=input;
  const revenue=BigInt(actualWon-before.actualWon), days=BigInt(additionalWorkdays);
  const need=BigInt(targetWon-actualWon)*days;
  const gap=need-revenue*BigInt(remainingWorkdays);
  const {dailyWon,forecastWon}=interval.recent;
  const recent={dailyWon,forecastWon,status:'estimated',estimatedDate:null,shortfallWon:null};
  if (gap>0n) {
    recent.status=revenue===0n?'zero_average':'below_target';
    recent.shortfallWon=Number((gap+days-1n)/days);
  } else {
    const excluded=new Set([...current.closures,...current.holidays.dates]);
    recent.estimatedDate=nthOpenDate(asOf,excluded,Number((need+revenue-1n)/revenue));
    if (!recent.estimatedDate) return {status:'check_workdays'};
  }
  const calendarDayChange=recent.estimatedDate && cumulative.estimatedDate ?
    (Date.parse(recent.estimatedDate)-Date.parse(cumulative.estimatedDate))/dayMs : null;
  return {...base,status:'compared',recent,additionalWorkdays,intervalStart,intervalEnd,calendarDayChange};
}

// A shorter deadline changes only the available workdays, never the monthly target.
export function chatGoalByDate({calendar,asOf,sourceRef,deadline}={}) {
  if (!validDay(asOf) || !validDay(deadline) || deadline<asOf || deadline.slice(0,7)!==asOf.slice(0,7))
    return {status:'current_month_deadline_required'};
  let current=chatGoalDate({calendar,asOf,sourceRef});
  // Before the first workday a requirement is still computable, but there is no prior average.
  if (current.status==='not_started' || current.status==='no_workdays')
    current=chatMonthCalendar({...calendar,priorYearLookup:undefined});
  const {pace,workdays}=current;
  if (!workdays) return {status:current.status};
  if (!pace || !whole(pace.remainingWon)) return {status:'confirmed_target_required'};
  const {through,targetWon,actualWon,remainingWon,actualWorkdays,actualDailyWon,sources}=pace;
  const facts={asOf,sourceRef,deadline,through,targetWon,actualWon,remainingWon,actualWorkdays,
    actualDailyWon,sources,requiredDailyWon:null,gapFromActualDailyWon:null};
  if (workdays.basis!=='official_calendar')
    return !remainingWon ? {...facts,status:'achieved',requiredDailyWon:0} : {status:'dated_calendar_required'};
  const excluded=new Set([...workdays.closures,...workdays.holidays]);
  let remainingWorkdays=0, lastWorkday=null;
  for (let t=Date.parse(asOf);t<=Date.parse(deadline);t+=dayMs) {
    const day=new Date(t).toISOString().slice(0,10);
    if (!plannedWorkday(day,excluded)) continue;
    remainingWorkdays++;
    lastWorkday=day;
  }
  const result={...facts,remainingWorkdays,lastWorkday};
  if (!remainingWon) return {...result,status:'achieved',requiredDailyWon:0};
  if (!remainingWorkdays) return {...result,status:'no_workdays_left'};
  const n=BigInt(remainingWorkdays);
  const requiredDailyWon=Number((BigInt(remainingWon)+n-1n)/n);
  return {...result,status:'in_progress',requiredDailyWon,
    gapFromActualDailyWon:actualDailyWon===null ? null : requiredDailyWon-actualDailyWon};
}

// Preserve the original forecast date, but count the workdays still open on today's calendar.
export function chatPriorGoalDatePace(input={}) {
  const comparison=chatGoalDateChange(input);
  if (comparison.status!=='compared') return comparison;
  const {before,after,asOf,sourceRef,targetWon}=comparison;
  const deadline=before.estimatedDate;
  const facts={...comparison,deadline,through:after.through,actualWon:after.actualWon,
    actualDailyWon:after.actualDailyWon,remainingWon:Math.max(0,targetWon-after.actualWon),
    requiredDailyWon:null,gapFromActualDailyWon:null};
  if (after.status==='achieved') return {...facts,status:'achieved',requiredDailyWon:0};
  if (!deadline) return {...facts,status:'previous_date_unavailable'};
  if (deadline<asOf)
    return {...facts,status:'previous_date_passed',remainingWorkdays:0,lastWorkday:null};
  const pace=chatGoalByDate({calendar:input.current,asOf,sourceRef,deadline});
  return {...comparison,...pace};
}

// Keep the observed goal status separate from the projection through the chosen deadline.
export function chatGoalByDateForecast(input={}) {
  const pace=chatGoalByDate(input);
  if (!['in_progress','achieved','no_workdays_left'].includes(pace.status)) return pace;
  const {actualWon,targetWon,actualWorkdays:elapsed,remainingWorkdays:left}=pace;
  if (left===undefined) return {...pace,forecastStatus:'dated_calendar_required'};
  if (!elapsed && left) return {...pace,forecastStatus:'no_elapsed_workdays'};
  const denominator=BigInt(elapsed || 1);
  const numerator=BigInt(actualWon)*(denominator+BigInt(left));
  const delta=numerator-BigInt(targetWon)*denominator;
  const projectedWon=roundedWon(numerator,denominator);
  if (!whole(projectedWon)) return {...pace,forecastStatus:'amount_out_of_range'};
  // A fractional difference can disappear from the displayed total. Never infer a tie from it.
  const gapUnderOneWon=delta!==0n && (delta<0n ? -delta : delta)<denominator;
  return {...pace,forecastStatus:left?'estimated':'no_remaining_workdays',projectedWon,
    comparison:delta<0n?'below':delta>0n?'above':'equal',
    gapUnderOneWon,gapWon:gapUnderOneWon?null:Math.abs(projectedWon-targetWon)};
}

// Rebuild both scenarios from the original calendar, never from rounded amounts in a reply.
export function chatClosureForecast({calendar, asOf, closeDates, sourceRef} = {}) {
  if (calendar?.mode!=='chat_month_calendar' || !validDay(asOf) || asOf!==calendar.date)
    return {status:'current_calendar_required'};
  if (!goalRef(sourceRef) || !Array.isArray(closeDates) || !closeDates.length ||
      !closeDates.every(d=>validDay(d) && d>=asOf && d.slice(0,7)===asOf.slice(0,7)))
    return {status:'closure_dates_required'};
  const before = chatMonthCalendar(calendar);
  if (before.status!=='calculated') return {status:before.status,through:before.through};
  // A verified monthly count alone cannot establish whether a specific date was open.
  const w = before.workdays;
  if (w.basis!=='official_calendar') return {status:'dated_calendar_required'};
  const excluded = new Set([...w.closures,...w.holidays]);
  const added = [], alreadyClosed = [];
  for (const day of [...new Set(closeDates)].sort())
    (plannedWorkday(day,excluded) ? added : alreadyClosed).push(day);
  // Original owner counts, if supplied, have already been checked against the baseline.
  const after = chatMonthCalendar({...calendar,ownerDays:undefined,closures:[...w.closures,...added]});
  if (after.status!=='calculated') return {status:after.status,through:after.through};
  const estimate = days => forecastWon(before.cumulativeRevenue,w.actualWorkdays,days);
  const beforeForecastWon = estimate(w.totalWorkdays);
  const afterForecastWon = estimate(after.workdays.totalWorkdays);
  if (!whole(beforeForecastWon) || !whole(afterForecastWon)) return {status:'amount_out_of_range'};
  const comparison = {status:'compared',changeKind:'owner_hypothetical',sourceRef,added,alreadyClosed,
    before,after,beforeForecastWon,afterForecastWon,forecastChangeWon:afterForecastWon-beforeForecastWon};
  if (before.pace && after.pace) {
    const a=before.pace.requiredDailyWon, b=after.pace.requiredDailyWon;
    comparison.dailyChangeWon = a==null || b==null ? null : b-a;
  }
  return comparison;
}

export function analyzeRevenue(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('INVALID_INPUT');
  if (input.mode === 'chat_goal_date_by_pace') return chatGoalDateByPace(input);
  if (input.mode === 'chat_prior_goal_date_pace') return chatPriorGoalDatePace(input);
  if (input.mode === 'chat_goal_by_date_forecast') return chatGoalByDateForecast(input);
  if (input.mode === 'chat_goal_by_date') return chatGoalByDate(input);
  if (input.mode === 'chat_goal_date') return chatGoalDate(input);
  if (input.mode === 'chat_goal_date_change') return chatGoalDateChange(input);
  if (input.mode === 'chat_interval_forecast') return chatIntervalForecast(input);
  if (input.mode === 'chat_interval_drivers') return chatIntervalDrivers(input);
  if (input.mode === 'chat_forecast_change') return chatForecastChange(input);
  if (input.mode === 'chat_equal_workdays') return chatEqualWorkdays(input);
  if (input.mode === 'chat_dual_pace') return chatDualPace(input);
  if (input.mode === 'chat_prior_year_pace') return chatPriorYearPace(input);
  if (input.mode === 'chat_month_calendar') return chatMonthCalendar(input);
  if (input.mode === 'chat_closure_capacity') return chatClosureCapacity(input);
  if (input.mode === 'chat_closure_forecast') return chatClosureForecast(input);
  if (input.mode === 'monthly_goal_progress_change') return monthlyGoalProgressChange(input);
  if (input.mode === 'monthly_goal_progress') return monthlyGoalProgress(input);
  if (input.mode === 'monthly_goal_pace') return monthlyGoalPace(input);
  if (input.mode === 'monthly_pace_drivers') return monthlyPaceDrivers(input);
  if (input.mode === 'monthly_goal_change' || input.mode === 'monthly_plan_change') return monthlyGoalChange(input);
  if (input.mode === 'monthly_workday_change') return monthlyWorkdayChange(input);
  if (input.mode === 'period_drivers') return compareRevenueDrivers(input.driverComparison);
  const dailyRevenue = finite(input.dailyRevenue, 'DAILY_REVENUE');
  const dailyVisits = finite(input.dailyVisits, 'DAILY_VISITS');
  const cumulativeRevenue = finite(input.cumulativeRevenue, 'CUMULATIVE_REVENUE', { required: true });
  const actualWorkdays = finite(input.actualWorkdays, 'ACTUAL_WORKDAYS', { min: 1, required: true });
  const totalWorkdays = finite(input.totalWorkdays, 'TOTAL_WORKDAYS', { min: 1, required: true });
  if (actualWorkdays > totalWorkdays) throw new Error('WORKDAYS_OUT_OF_RANGE');

  const baseline = input.comparison?.sameWeekday ?? input.comparison?.recent5 ?? null;
  const baselineRevenue = finite(baseline?.revenue, 'BASELINE_REVENUE');
  const baselineVisits = finite(baseline?.visits, 'BASELINE_VISITS');
  const currentPerVisit = perVisit(dailyRevenue, dailyVisits);
  const baselinePerVisit = baseline?.perVisit == null
    ? perVisit(baselineRevenue, baselineVisits)
    : finite(baseline.perVisit, 'BASELINE_PER_VISIT');
  const revenueChange = ratio(dailyRevenue, baselineRevenue);
  const visitChange = ratio(dailyVisits, baselineVisits);
  const perVisitChange = ratio(currentPerVisit, baselinePerVisit);
  const mix = input.mix?.current ?? null;
  const hasBreakdown = Boolean(mix && Object.values(mix).some(value => typeof value === 'number' && Number.isFinite(value)));
  const oneOff = Boolean(input.events?.oneOffHighRevenue || input.events?.oneOffLowRevenue || input.events?.closure || input.events?.equipmentIssue);
  const cause = classify({ revenueChange, visitChange, perVisitChange, hasBreakdown, oneOff });
  const dailyAverage = cumulativeRevenue / actualWorkdays;
  const forecast = dailyAverage * totalWorkdays;

  return {
    schema: 'jh.hospital-revenue-analysis.v1',
    date: input.date ?? null,
    metrics: {
      dailyRevenue,
      dailyVisits,
      perVisitRevenue: currentPerVisit,
      cumulativeRevenue,
      actualWorkdays,
      totalWorkdays,
      dailyAverage,
      monthForecast: forecast,
      forecastStatus: 'estimate_current_average_continues'
    },
    comparison: {
      basis: input.comparison?.sameWeekday ? 'same_weekday' : input.comparison?.recent5 ? 'recent_5_workdays' : null,
      revenue: compare(dailyRevenue, baselineRevenue),
      visits: compare(dailyVisits, baselineVisits),
      perVisit: compare(currentPerVisit, baselinePerVisit),
      ...(input.priorYearLookup ? { priorYear: comparePriorYear(input.date, input.priorYearLookup, forecast) } : {}),
      ...(input.driverComparison ? { periodDrivers: compareRevenueDrivers(input.driverComparison) } : {})
    },
    cause: { code: cause, status: cause === 'insufficient_data' ? 'unconfirmed' : 'estimated' },
    sustainability: 'doctor_and_staff_burden_must_be_reviewed_before_action',
    excluded: ['cost', 'profit', 'tax', 'forced_diagnosis_or_procedure_growth'],
    lines: {
      judgment: `💡 오늘의 매출 판단: ${cause}`,
      action: `✅ 실제 행동: ${actionFor(cause)}`
    }
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const input = JSON.parse(readFileSync(0, 'utf8'));
    const result = input.mode === 'prior_year_actual'
      ? comparePriorYear(input.date, input.priorYearLookup)
      : analyzeRevenue(input);
    process.stdout.write(JSON.stringify(result) + '\n');
  } catch (error) {
    process.stderr.write(error.message + '\n');
    process.exitCode = 1;
  }
}
