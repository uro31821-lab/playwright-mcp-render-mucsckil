/** Convert an already-observed calendar source to a read-only revenue request.
 * The authenticated bridge supplies bindingKey; it is never a tool argument.
 * No calculation, source lookup, persistence or identity inference occurs here.
 */
import {createHash} from 'node:crypto';
import {validateRevenueCalendarSource} from './revenue-model.mjs';

const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const fail = code => { throw Object.assign(new Error(code), {code}); };
const scalar = value => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value))) return value;
  fail('A2UI_REVENUE_INPUT_INVALID');
};
function pick(source, keys) {
  const result = {};
  for (const key of keys) {
    if (own(source, key) && source[key] !== undefined) result[key] = scalar(source[key]);
  }
  return result;
}

// These existing source markers must not disappear during projection and turn
// an explicitly partial, hypothetical or unresolved corrected value into actuals.
function observedActual(source) {
  for (const key of ['partial', 'hypothetical', 'corrected']) {
    if (own(source, key) && source[key] !== false) fail('A2UI_REVENUE_ACTUAL_REQUIRED');
  }
}

function projectCalendar(calendar) {
  observedActual(calendar);
  const result = pick(calendar, ['mode', 'kind', 'month', 'date', 'through', 'cumulativeRevenue',
    'sourceRef', 'clinicRef', 'basisRef', 'currency', 'confirmed', 'complete', 'superseded']);
  result.closures = calendar.closures.map(scalar);
  if (calendar.ownerDays != null) {
    result.ownerDays = pick(calendar.ownerDays, ['date', 'confirmed', 'sourceRef', 'actualWorkdays',
      'totalWorkdays', 'clinicRef', 'basisRef', 'currency']);
  }
  if (calendar.holidays != null) {
    result.holidays = pick(calendar.holidays, ['month', 'sourceUrl', 'checkedOn', 'complete']);
    result.holidays.dates = calendar.holidays.dates.map(scalar);
  }
  if (calendar.priorYearLookup != null) {
    const prior = calendar.priorYearLookup;
    result.priorYearLookup = pick(prior, ['status', 'clinicRef', 'basisRef', 'currency']);
    if (prior.status === 'read') {
      result.priorYearLookup.records = prior.records.map(record => {
        observedActual(record);
        return pick(record, ['month', 'clinicRef', 'basisRef', 'currency', 'kind', 'amount', 'sourceRef',
          'confirmed', 'complete', 'superseded']);
      });
    }
  }
  return result;
}

// Arrays retain source order; object insertion order never changes the revision.
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}
const digest = value => createHash('sha256').update(canonical(value)).digest('hex');

/** Same authenticated conversation + clinic + basis + month identifies one task.
 * Only projected source facts identify its revision; selection/session/goal do not.
 * Legacy calculation is deliberately left to buildRevenueModel exactly once.
 */
export function buildRevenueRequestFromCalendar(calendar, options = {}) {
  const bindingKey = options?.bindingKey;
  if (typeof bindingKey !== 'string' || !/^[a-f0-9]{64}$/.test(bindingKey)) {
    fail('A2UI_REVENUE_BINDING_REQUIRED');
  }
  validateRevenueCalendarSource(calendar);
  const projected = projectCalendar(calendar);
  const month = projected.date.slice(0, 7);
  const taskId = 'revenue-' + digest(['jh.a2ui.revenue.task.v1', bindingKey,
    projected.clinicRef, projected.basisRef, month]);
  const sourceRevision = 'sha256:' + digest(['jh.a2ui.revenue.source.v1', projected]);
  return {taskId, sourceRevision, asOf: projected.date, clinicRef: projected.clinicRef,
    basisRef: projected.basisRef, selectedPeriod: month,
    periods: [{id: month, label: month.slice(0, 4) + '년 ' + Number(month.slice(5)) + '월',
      kind: 'current', calendar: projected}]};
}
