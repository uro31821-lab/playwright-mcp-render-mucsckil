import { applyMealEntry, summarizeMealLedger } from '../host-personal-assistant/finance.mjs';

// Review a bounded historical statement. No account, current balance or payment state.
export function reviewMeals({ sourceRef, participants, opening, rows, subtotal, cumulative }) {
  const check = value => { if (!value) throw new Error('MEAL_STATEMENT_MISMATCH'); };
  check(typeof sourceRef === 'string' && sourceRef.trim() && Number.isSafeInteger(participants) && participants > 0);
  const verify = r => {
    check([r.meals, r.coffee, r.total, r.share, r.count].every(x => Number.isSafeInteger(x) && x >= 0));
    check(r.meals + r.coffee === r.total && r.share * participants === r.total);
  };
  verify(opening); verify(subtotal); verify(cumulative);
  check(Array.isArray(rows) && rows.length > 0 && subtotal.count === rows.length);
  let state = null, last = opening.end, direct = 0, directCount = 0, meals = 0;
  check(typeof last === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(last) &&
    new Date(last).toISOString().slice(0,10) === last);
  for (const row of rows) {
    verify(row);
    check(row.count === 1 && row.date > last && ['direct','indirect'].includes(row.basis));
    last = row.date;
    state = applyMealEntry(state, { operation: 'record', cycleId: 'review',
      entryId: last, eventId: last, expectedRevision: state?.revision ?? 0,
      sourceRef, sourceItemRef: last, date: last, mealAmount: row.meals, coffeeAmount: row.coffee }).state;
    meals += row.meals;
    if (row.basis === 'direct') { direct += row.total; directCount++; }
  }
  const details = summarizeMealLedger(state, {participants});
  check(details.complete && details.total === subtotal.total && meals === subtotal.meals);
  for (const key of ['count','meals','coffee','total','share'])
    check(opening[key] + subtotal[key] === cumulative[key]);
  return { sourceRef, through: last, participants, openingSummaryOnly: opening.count,
    detailCount: rows.length, directCount, direct, indirect: details.total - direct,
    subtotal: details.total, cumulative: cumulative.total, share: cumulative.share,
    readOnly: true, balanceDue: null, authorizesExecution: false };
}
