import {analyzeRevenue} from './revenue.mjs';

const maxWon = 1_000_000_000_000;
const won = {type: 'integer', minimum: 0, maximum: maxWon};
const days = {type: 'integer', minimum: 1, maximum: 31};
export const REVENUE_SCOPE = 'jh.station.revenue.forecast';
export const REVENUE_BASE = '/station/revenue';
export const forecastTool = {
  name: 'jh_revenue_forecast',
  title: 'JH 매출비서 월말 매출 예상',
  description: 'Forecast month-end revenue in Korean won using the JH revenue assistant. Supply cumulative revenue through yesterday, elapsed working days and total working days in the month. Supply last year’s same-month total only when known. Never include patient records. Returns a daily average and an estimate at the current pace.',
  annotations: {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false},
  inputSchema: {type: 'object', additionalProperties: false,
    required: ['cumulativeRevenue','actualWorkdays','totalWorkdays'],
    properties: {
      cumulativeRevenue: {...won, description: 'Cumulative revenue through the last completed working day, in KRW.'},
      actualWorkdays: {...days, description: 'Completed working days included in that total.'},
      totalWorkdays: {...days, description: 'Working days in that month after excluding closures and holidays.'},
      previousYearRevenue: {...won, description: 'Optional confirmed revenue in the same month last year, in KRW.'}
    }}
};
export function forecast(args) {
  const valid = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;
  if (!args || typeof args !== 'object' || Array.isArray(args) ||
      Object.keys(args).some(key => !Object.hasOwn(forecastTool.inputSchema.properties, key)) ||
      !valid(args.cumulativeRevenue, 0, maxWon) || !valid(args.actualWorkdays, 1, 31) ||
      !valid(args.totalWorkdays, args.actualWorkdays, 31) ||
      (Object.hasOwn(args, 'previousYearRevenue') && !valid(args.previousYearRevenue, 0, maxWon))) {
    throw new RangeError('Use whole won and working-day counts. Elapsed days must be within total working days.');
  }
  const {metrics} = analyzeRevenue(args);
  const lastYear = args.previousYearRevenue ?? null;
  return {currency:'KRW', cumulativeRevenue:metrics.cumulativeRevenue, actualWorkdays:metrics.actualWorkdays,
    totalWorkdays:metrics.totalWorkdays, dailyAverage:Math.round(metrics.dailyAverage),
    estimatedMonthRevenue:Math.round(metrics.monthForecast), forecastBasis:'current_daily_average_continues',
    previousYearRevenue:lastYear, estimatedYearOverYearPercent:lastYear > 0
      ? Math.round((metrics.monthForecast - lastYear) / lastYear * 10000) / 100 : null};
}
