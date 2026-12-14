/** Read-only review projections. Inputs are records supplied by the existing
 * authenticated JH host, not a new task, health, or memory database. */
const DAY = 86400000;
const clone = value => structuredClone(value);
const fail = code => { throw Object.assign(new Error(code), {code}); };
const array = value => Array.isArray(value) ? value : [];
const text = value => typeof value === 'string' && value.trim() ? value.trim() : null;

export function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}
const dateAt = time => new Date(time).toISOString().slice(0, 10);
const shift = (date, days) => dateAt(Date.parse(date + 'T00:00:00Z') + days * DAY);
const confirmed = row => row && (row.status === 'confirmed' || row.confirmation === 'confirmed') &&
  text(row.sourceRef) && !['memory', 'extracted', 'unverified_extraction'].includes(row.sourceKind);
const inRange = (date, start, end) => validDate(date) && date >= start && date <= end;

export function inSourceScope(row, scope) {
  if (!scope) return true;
  if (scope.mode !== 'current_only' || !Array.isArray(scope.sourceRefs) ||
      !scope.sourceRefs.every(ref => text(ref))) fail('PERSONAL_SOURCE_SCOPE_INVALID');
  const refs = [];
  const collect = value => {
    if (Array.isArray(value)) value.forEach(collect);
    else if (value && typeof value === 'object') for (const [key, child] of Object.entries(value)) {
      if (['sourceRef', 'sourceUrl'].includes(key) && text(child)) refs.push(child);
      else if (key === 'sourceRefs' && Array.isArray(child)) refs.push(...child);
      else collect(child);
    }
  };
  collect(row);
  return refs.length > 0 && refs.every(ref => scope.sourceRefs.includes(ref));
}

function relevant(rows, scope) {
  return array(rows).filter(row => confirmed(row) && inSourceScope(row, scope));
}
function rankedTasks(tasks) {
  return [...tasks].sort((a, b) =>
    (a.dueDate || '9999-12-31').localeCompare(b.dueDate || '9999-12-31') ||
    Number(b.preventsLoss === true) - Number(a.preventsLoss === true) ||
    (Number.isFinite(b.impact) ? b.impact : 0) - (Number.isFinite(a.impact) ? a.impact : 0) ||
    String(a.id).localeCompare(String(b.id)));
}
function taskSummary(task, date) {
  return {id: task.id, title: task.title, state: task.state,
    dueDate: task.dueDate ?? null, overdue: validDate(task.dueDate) && task.dueDate < date,
    sourceRef: task.sourceRef, sourceRefs: array(task.sourceRefs),
    nextAction: text(task.nextAction) || task.title};
}

export function buildTaskReview({kind = 'today', date, tasks = [], sourceScope = null,
  monthly = {}, improvements = []} = {}) {
  if (!validDate(date) || !['today', 'week', 'month'].includes(kind)) fail('PERSONAL_REVIEW_DATE_REQUIRED');
  const usable = relevant(tasks, sourceScope).filter(task => text(task.id) && text(task.title) &&
    ['open', 'done', 'deferred', 'cancelled'].includes(task.state) &&
    (task.dueDate == null || validDate(task.dueDate)) &&
    (task.startDate == null || validDate(task.startDate)));
  const current = usable.filter(task => task.state === 'open' && task.current === true);
  const base = {kind, date, timezone: 'Asia/Seoul', recordsUsed: usable.length,
    ignoredRecords: tasks.length - usable.length, actions: [], completed: [], deferred: [],
    omittedActionCount: 0, automation: 'not_configured_by_this_module',
    authored: true, persisted: false, executed: false};
  if (kind === 'today') {
    const candidates = rankedTasks(current.filter(task =>
      (!task.startDate || task.startDate <= date) &&
      (!task.dueDate || task.dueDate <= date || task.actionableToday === true)));
    return {...base, actions: candidates.slice(0, 3).map(task => taskSummary(task, date)),
      omittedActionCount: Math.max(0, candidates.length - 3),
      conclusion: candidates.length ? '확인된 할 일을 우선순위에 따라 정리했습니다.' :
        '제공된 기록에서 오늘 처리할 일을 확인하지 못했습니다.'};
  }
  if (kind === 'week') {
    const day = new Date(date + 'T00:00:00Z').getUTCDay();
    const start = shift(date, -((day + 6) % 7));
    const end = shift(start, 6), nextStart = shift(start, 7), nextEnd = shift(start, 13);
    const candidates = rankedTasks(current.filter(task => inRange(task.dueDate, nextStart, nextEnd)));
    return {...base, period: {start, end, basis: 'Monday–Sunday'}, nextPeriod: {start: nextStart, end: nextEnd},
      completed: usable.filter(task => task.state === 'done' && inRange(task.completedDate, start, end))
        .map(task => taskSummary(task, date)),
      deferred: usable.filter(task => task.state === 'deferred' && inRange(task.deferredDate, start, end))
        .map(task => taskSummary(task, date)),
      actions: candidates.slice(0, 3).map(task => taskSummary(task, date)),
      omittedActionCount: Math.max(0, candidates.length - 3),
      conclusion: '확인된 완료·미룬 일과 다음 주 우선순위를 정리했습니다.'};
  }
  const month = date.slice(0, 7);
  const areas = ['revenue', 'investment', 'settlement', 'health'].map(domain => {
    const entry = monthly[domain];
    return confirmed(entry) && inSourceScope(entry, sourceScope) && entry.month === month ?
      {domain, status: 'confirmed', summary: text(entry.summary), sourceRef: entry.sourceRef, month} :
      {domain, status: 'unverified', summary: null, sourceRef: null, month};
  });
  const proposed = relevant(improvements, sourceScope).filter(row => text(row.title) && row.accepted !== false);
  const chosen = [...proposed].sort((a, b) => (b.priority || 0) - (a.priority || 0))[0];
  return {...base, month, areas, improvement: chosen ? clone(chosen) : null,
    conclusion: '이번 달 확인된 자료와 다음 달 개선 후보를 정리했습니다.'};
}

export function buildIdeaReview({idea, sourceScope = null} = {}) {
  if (!idea || !inSourceScope(idea, sourceScope)) return {status: 'unverified', missing: ['idea'], fields: {}};
  const fields = Object.fromEntries(['title', 'expectedBenefit', 'timeCost', 'moneyCost', 'obstacles', 'smallTrial']
    .map(key => [key, idea[key] ?? null]));
  return {status: confirmed(idea) ? 'proposal' : 'unverified', fields,
    missing: Object.entries(fields).filter(([, value]) => value === null).map(([key]) => key),
    sourceRef: idea.sourceRef ?? null, executed: false};
}

export function buildClinicReview({existingMethods = [], proposals = [], sourceScope = null} = {}) {
  const existing = new Set(relevant(existingMethods, sourceScope).map(row => row.methodId));
  const included = [], excluded = [];
  for (const proposal of relevant(proposals, sourceScope)) {
    if (!text(proposal.methodId) || !['new', 'improve'].includes(proposal.changeType)) continue;
    if (existing.has(proposal.methodId) && proposal.changeType === 'new') {
      excluded.push({id: proposal.id, reason: 'already_in_use'}); continue;
    }
    const fields = ['owner', 'action', 'extraBurden', 'successMeasure'];
    included.push({id: proposal.id, title: proposal.title ?? null, methodId: proposal.methodId,
      changeType: proposal.changeType, sourceRef: proposal.sourceRef,
      ...Object.fromEntries(fields.map(key => [key, proposal[key] ?? null])),
      missing: fields.filter(key => proposal[key] == null), implemented: false});
  }
  return {proposals: included, excluded, patientLimits: null, implemented: false};
}

/** Only compare actually observed measurements with the same unit and context.
 * This is a record projection, not a medication or diagnosis recommendation. */
export function buildHealthReview({records = [], targets = [], sourceScope = null} = {}) {
  const groups = new Map(), ungrouped = [];
  for (const record of relevant(records, sourceScope)) {
    if (!text(record.metric) || !Number.isFinite(record.value) || !text(record.unit)) continue;
    const row = {id: record.id, metric: record.metric, value: record.value, unit: record.unit,
      measuredAt: record.measuredAt ?? null, condition: record.condition ?? null,
      minutesAfterMeal: record.minutesAfterMeal ?? null, sourceRef: record.sourceRef};
    const instant = typeof row.measuredAt === 'string' &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(row.measuredAt) &&
      /(?:Z|[+-]\d{2}:\d{2})$/.test(row.measuredAt) && validDate(row.measuredAt.slice(0, 10)) &&
      Number.isFinite(Date.parse(row.measuredAt));
    const hasCondition = text(row.condition);
    const timingKnown = !['post_meal', 'postprandial'].includes(row.condition) ||
      Number.isFinite(row.minutesAfterMeal) && row.minutesAfterMeal >= 0;
    if (!instant || !hasCondition || !timingKnown) { ungrouped.push({...row, comparison: 'conditions_unverified'}); continue; }
    const key = JSON.stringify([row.metric, row.unit, row.condition, row.minutesAfterMeal]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const comparable = [...groups.values()].map(values => {
    values.sort((a, b) => Date.parse(a.measuredAt) - Date.parse(b.measuredAt));
    const first = values[0], last = values.at(-1);
    const distinctTimes = new Set(values.map(row => Date.parse(row.measuredAt)));
    const conflicts = distinctTimes.size < values.length && values.some((row, i) =>
      values.some((other, j) => i !== j && Date.parse(row.measuredAt) === Date.parse(other.measuredAt) && row.value !== other.value));
    return {metric: first.metric, unit: first.unit, condition: first.condition,
      minutesAfterMeal: first.minutesAfterMeal, records: values, conflict: conflicts,
      difference: values.length > 1 && !conflicts && distinctTimes.size > 1 ? last.value - first.value : null};
  });
  return {comparable, ungrouped, targets: relevant(targets, sourceScope).map(row => ({
    metric: row.metric, value: row.value ?? null, unit: row.unit ?? null,
    asOf: row.asOf ?? null, sourceRef: row.sourceRef, current: row.current === true})),
    missingDaysInferred: false, medicationChange: null};
}

export function buildReadingReview({bookRef, editionRef, currentChapter, passages = [], sourceScope = null} = {}) {
  if (!text(bookRef) || !text(editionRef) || !Number.isInteger(currentChapter) || currentChapter < 1) {
    return {status: 'position_unverified', passages: [], missing: ['bookRef', 'editionRef', 'currentChapter']};
  }
  const visible = relevant(passages, sourceScope).filter(row => row.bookRef === bookRef &&
    row.editionRef === editionRef && Number.isInteger(row.throughChapter) && row.throughChapter <= currentChapter &&
    row.throughChapter >= 1 && text(row.text));
  return {status: visible.length ? 'available' : 'source_required', bookRef, editionRef, currentChapter,
    passages: visible.map(row => ({id: row.id, kind: row.kind ?? null, text: row.text,
      throughChapter: row.throughChapter, sourceRef: row.sourceRef})), spoilersIncluded: false};
}

export function buildLifeReview({suggestions = [], sourceScope = null, requiresIslandDelivery = false} = {}) {
  const candidates = relevant(suggestions, sourceScope).filter(row => row.alreadyUsed === false && text(row.title));
  return {suggestions: candidates.slice(0, 3).map(row => ({...clone(row),
    deliveryConfirmed: requiresIslandDelivery ? row.delivery?.confirmed === true &&
      text(row.delivery?.sourceRef) !== null && inSourceScope(row.delivery, sourceScope) : null,
    requestExample: row.requestExample ?? null})), omittedCount: Math.max(0, candidates.length - 3),
    performed: false};
}

export function buildConversationReview({interpretations = [], nextAction = null} = {}) {
  return {interpretations: array(interpretations).filter(text).map(value => ({text: value, status: 'hypothesis'})),
    nextAction: text(nextAction) || '짧게 말한 뒤 상대 의견을 묻고, 반응을 보고 이어가세요.',
    othersIntentConfirmed: false};
}
