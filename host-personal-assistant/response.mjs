/**
 * A user-facing projection of the personal-assistant result. No retrieval,
 * persistence, question presentation, image generation, or external action runs.
 *
 * Scope/clock/confirmedChoices must come from the authenticated host, never from
 * a route's user-supplied options. The choice resolver must receive the CURRENT
 * followup retained by that host; a question object supplied in a reply is not
 * an authority to select, resume, persist, or execute anything.
 */
import {createHash} from 'node:crypto';
import {buildVisualPlan, renderBriefMarkdown} from './visuals.mjs';

export const RESPONSE_SCHEMA = 'jh.personal-assistant.response.v1';
export const FOLLOWUP_SCHEMA = 'jh.personal-assistant.followup.v1';
const HOUR = 3_600_000;
const list = value => Array.isArray(value) ? value : [];
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const own = (value, key) => object(value) && Object.hasOwn(value, key);
const clone = value => structuredClone(value);
const text = value => typeof value === 'string' && value.trim().length > 0;
const token = value => text(value) && value.length <= 512 && !/[\u0000-\u001f\u007f]/.test(value);
const fail = code => { throw Object.assign(new Error(code), {code}); };
const NO_EFFECTS = Object.freeze({persisted: false, appliedToJH: false, externalAction: false,
  automationConfigured: false, imageGenerated: false, screenControlled: false});

const LABELS = Object.freeze({
  cutoffDate: '자료의 집계 종료일', reportingPeriod: '분석 기간', accountingScope: '매출 집계 범위',
  todayRevenue: '오늘 포함된 매출', closures: '확인된 휴진일', holidays: '공식 공휴일 자료',
  workdays: '실제 근무일', hireMonth: '입사월', salaryBaseline: '기준 급여', additionalCap: '추가금 상한',
  baseSalary: '본봉', bonus: '보너스', additionalBonus: '추가보너스', transport: '교통비',
  holidayBonus: '명절보너스', education: '교육비', halfDayAllowance: '반차수당',
  annualLeaveAllowance: '연차수당', specialIncentive: '특별격려금',
  mealAmount: '식사비', coffeeAmount: '커피값', participants: '참여 인원',
  bookRef: '책 제목', editionRef: '판본', currentChapter: '현재 읽는 위치',
  idea: '검토할 아이디어', title: '제목', expectedBenefit: '기대효과', timeCost: '필요한 시간',
  moneyCost: '필요한 비용', obstacles: '현실적인 장애물', smallTrial: '작게 시험할 방법',
  owner: '담당자', action: '바뀌는 행동', extraBurden: '추가 부담', successMeasure: '효과 확인 방법',
  tasks: '현재 작업 자료', evidence: '판단 근거', assetType: '자산 종류',
  investmentRules: '확정 투자 규칙', cumulativeInvestment: '누적 투자액', cumulativeBasis: '누적 투자 집계 기준',
});

// Each message states what is missing; it never supplies a missing date/amount.
const MISSING = Object.freeze({
  reporting_period_required: ['reportingPeriod', '분석할 달과 보고 기준 날짜를 확인해야 합니다.'],
  cutoff_date_required: ['cutoffDate', '누적 매출 자료의 집계 종료일을 확인해야 합니다.'],
  accounting_scope_required: ['accountingScope', '어느 병원·집계 기준의 매출인지 확인해야 합니다.'],
  future_cutoff_not_actual: ['cutoffDate', '집계 종료일이 보고 기준일보다 뒤여서 실제 실적으로 계산할 수 없습니다.'],
  today_revenue_not_separable: ['todayRevenue', '자료에 포함된 오늘 매출을 따로 확인해야 전일까지의 실적을 계산할 수 있습니다.'],
  today_amount_exceeds_cumulative: ['todayRevenue', '오늘 매출이 누적 매출보다 크게 입력되어 원자료를 대조해야 합니다.'],
  cutoff_month_mismatch: ['cutoffDate', '집계 종료일과 분석 대상 월이 서로 달라 확인이 필요합니다.'],
  confirmed_closure_dates_required: ['closures', '별도 휴진일이 있었는지 확인된 자료가 필요합니다.'],
  verified_official_holiday_calendar_required: ['holidays', '해당 월의 공식 공휴일 일정을 확인해야 합니다.'],
  holiday_calendar_recheck_required: ['holidays', '월 전체 실적에 적용할 공휴일 자료를 다시 확인해야 합니다.'],
  revenue_without_workdays: ['workdays', '확인된 근무일이 없는데 매출이 있어 집계 기간과 근무일을 대조해야 합니다.'],
  no_workdays: ['workdays', '집계 기간의 근무일이 0일이어서 일평균을 계산할 수 없습니다.'],
  hire_month_required: ['hireMonth', '해당 직원의 입사월을 확인해야 합니다.'],
  hire_month_and_additional_cap_required: ['hireMonth', '입사월과 확정된 추가금 상한을 확인해야 합니다.'],
  confirmed_salary_baseline_and_increase_year_required: ['salaryBaseline', '기준 급여와 마지막 인상 연도·인상 규칙을 확인해야 합니다.'],
  salary_baseline_period_conflict: ['salaryBaseline', '기준 급여의 적용 시점과 인상 연도가 맞지 않아 대조가 필요합니다.'],
  additional_cap_conflict: ['additionalCap', '기준 추가금과 확정된 상한이 맞지 않아 확인이 필요합니다.'],
  verified_holiday_calendar_and_bonus_rule_required: ['holidayBonus', '공식 명절 일정과 확정된 명절보너스 규칙을 확인해야 합니다.'],
  confirmed_amount_required: [null, '확인된 지급 금액이 필요합니다.'],
  PERSONAL_TASK_STORE_UNAVAILABLE: ['tasks', '현재 작업 자료를 확인하지 못해 할 일 유무를 판단할 수 없습니다.'],
  CURRENT_TASKS_UNVERIFIED: ['tasks', '현재 제공한 자료만으로는 할 일 유무를 확정할 수 없습니다.'],
  NO_VERIFIED_EVIDENCE: ['evidence', '판단에 사용할 확인된 근거가 없습니다.'],
  SOURCE_REQUIRED: ['evidence', '이 값의 출처를 확인해야 합니다.'],
  VALUE_MISSING: ['evidence', '원자료에서 해당 값을 확인해야 합니다.'],
  CONFIRMED_SOURCE_REQUIRED: ['evidence', '확인된 사실로 사용할 수 있는 원자료가 필요합니다.'],
  ESTIMATE_ASSUMPTIONS_REQUIRED: ['evidence', '추정에 사용한 근거와 가정을 확인해야 합니다.'],
  CONFLICT: ['evidence', '같은 시점의 자료가 서로 달라 어떤 값이 맞는지 확인해야 합니다.'],
  UNDATED_CONFLICT: ['evidence', '서로 다른 값의 기준일이 불분명해 최신 상태를 정할 수 없습니다.'],
  ID_COLLISION: ['evidence', '같은 기록 식별값에 다른 내용이 연결되어 원자료 확인이 필요합니다.'],
  SUPERSESSION_CYCLE: ['evidence', '기록의 정정 관계가 서로 순환해 유효한 자료를 정할 수 없습니다.'],
  TASK_AND_TARGET_REQUIRED: ['evidence', '실행 결과가 어느 작업과 대상의 것인지 확인해야 합니다.'],
  ASSET_TYPE_REQUIRED: ['assetType', '주식인지 ETF인지 확인해야 합니다.'],
  CONFIRMED_CAP_REQUIRED: ['investmentRules', '현재 확정된 종목당 투자 한도를 확인해야 합니다.'],
  CUMULATIVE_INVESTMENT_REQUIRED: ['cumulativeInvestment', '확인된 누적 투자액이 필요합니다.'],
  CUMULATIVE_BASIS_REQUIRED: ['cumulativeBasis', '누적 투자액의 집계 기준을 확인해야 합니다.'],
  CUMULATIVE_BASIS_MISMATCH: ['cumulativeBasis', '투자 규칙과 누적 투자액의 집계 기준이 달라 대조가 필요합니다.'],
});

const ISO_PARTS = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const ISO_IN_TEXT = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})(?![\d:])/g;
function instant(value) {
  if (typeof value !== 'string') return null;
  const parts = ISO_PARTS.exec(value);
  if (!parts) return null;
  const [, year, month, day, hour, minute, second = '0'] = parts;
  const date = `${year}-${month}-${day}`;
  const midnight = new Date(`${date}T00:00:00Z`);
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || Number.isNaN(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== date ||
      Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return null;
  return {time: parsed, parts};
}

function kst(value) {
  const parsed = instant(value);
  if (!parsed) return value;
  const formatted = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(parsed.time)).map(part => [part.type, part.value]));
  const seconds = parsed.parts[6] === undefined ? '' : `:${formatted.second}${parsed.parts[7] ?? ''}`;
  return `${formatted.year}-${formatted.month}-${formatted.day} ${formatted.hour}:${formatted.minute}${seconds} (한국시간)`;
}

/** Preserve date-only/unknown-zone values and every actual link destination. */
export function formatKstDisplay(value) {
  if (typeof value !== 'string') return value;
  return value.split(/((?:https?:\/\/|sandbox:\/)[^\s<>]+)/i)
    .map(part => /^(?:https?:\/\/|sandbox:\/)/i.test(part) ? part : part.replace(ISO_IN_TEXT, kst)).join('');
}

function displayProjection(value, key = '') {
  if (['sourceRef', 'sourceRefs', 'sourceIds', 'id', 'url', 'sourceUrl', 'requestRef', 'questionId'].includes(key)) return clone(value);
  if (typeof value === 'string') return formatKstDisplay(value);
  if (Array.isArray(value)) return value.map(item => displayProjection(item, key === 'sourceLinks' ? '' : key));
  if (object(value)) return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, displayProjection(item, name)]));
  return value;
}

function missingItem(raw) {
  if (typeof raw === 'string' && raw.trim().startsWith('{')) {
    try { return missingItem(JSON.parse(raw)); } catch { /* Treat an opaque code as unknown. */ }
  }
  const code = typeof raw === 'string' ? raw : raw?.reason ?? raw?.code ?? raw?.field ?? raw?.key ?? raw?.item;
  const item = object(raw) ? raw.item ?? raw.field ?? raw.key : null;
  const known = MISSING[code];
  let field = known?.[0] ?? item ?? (LABELS[code] ? code : 'evidence');
  if (known?.[0] === 'salaryBaseline' && item) field = item;
  const label = LABELS[field] ?? '필요한 자료';
  let message = known?.[1] ?? (LABELS[code] || LABELS[item] ? `${label} 확인이 필요합니다.` :
    typeof code === 'string' && /[가-힣]/.test(code) ? code : '판단에 필요한 자료를 확인해야 합니다.');
  if (item && LABELS[item] && known) message = `${LABELS[item]}: ${message}`;
  return {code: typeof code === 'string' ? code : 'UNSPECIFIED_DATA_REQUIRED', field, label,
    message: formatKstDisplay(message), targetRef: token(raw?.entryId) ? raw.entryId : null};
}

function missingItems(output) {
  const result = output.result ?? {};
  const raw = [...list(result.missing), ...list(result.missingFields), ...list(result.summary?.missing)];
  if (!raw.length && (result.needsVerification === true || result.requiresClarification === true || result.status === 'needs_data') && text(result.reason))
    raw.push(result.reason);
  const items = raw.map(missingItem);
  return [...new Map(items.map(item => [`${item.field}:${item.targetRef ?? ''}:${item.message}`, item])).values()];
}

function checkScope(scope) {
  if (!object(scope) || !['ownerScope', 'threadRef', 'requestRef'].every(key => token(scope[key])))
    fail('PERSONAL_RESPONSE_SCOPE_REQUIRED');
  const now = instant(scope.now);
  if (!now) fail('PERSONAL_RESPONSE_TIME_REQUIRED');
  return now.time;
}

function canonical(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map(canonical);
  if (object(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value)))
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  fail('PERSONAL_FOLLOWUP_VALUE_INVALID');
}

function safeReference(ref) {
  if (!token(ref)) return false;
  if (!/^https?:/i.test(ref)) return true;
  try {
    const url = new URL(ref);
    const sensitive = /token|secret|password|passcode|credential|api.?key|service.?key|authorization|signature/i;
    return url.protocol === 'https:' && !url.username && !url.password &&
      ![...url.searchParams.keys()].some(key => sensitive.test(key)) && !sensitive.test(decodeURIComponent(url.hash));
  } catch { return false; }
}

function optionList(item, confirmedChoices, scope, sourceScope, contextExcluded) {
  const candidates = list(confirmedChoices).filter(choice => choice?.field === item.field && choice.confirmed === true &&
    (choice.targetRef ?? null) === item.targetRef &&
    // Filtering happens before reading the old option label/value. A question
    // cannot restore context explicitly excluded by the user's source scope.
    (sourceScope?.mode === 'current_only' ? list(sourceScope.sourceRefs).includes(choice.sourceRef) : !contextExcluded));
  const ids = new Set();
  const options = candidates.map(choice => {
    if (!token(choice.id) || !text(choice.label) || choice.label.length > 512 || !safeReference(choice.sourceRef) ||
        (own(choice, 'value') === own(choice, 'action')) || (own(choice, 'action') && !token(choice.action)))
      fail('PERSONAL_FOLLOWUP_CHOICE_INVALID');
    for (const key of ['ownerScope', 'threadRef', 'requestRef'])
      if (choice[key] !== undefined && choice[key] !== scope[key]) fail('PERSONAL_FOLLOWUP_CHOICE_SCOPE_MISMATCH');
    if (ids.has(choice.id)) fail('PERSONAL_FOLLOWUP_CHOICE_DUPLICATE');
    ids.add(choice.id);
    return {id: choice.id, label: formatKstDisplay(choice.label), kind: own(choice, 'value') ? 'value' : 'action',
      ...(own(choice, 'value') ? {value: canonical(choice.value)} : {action: choice.action}), sourceRef: choice.sourceRef};
  });
  if (options.length) return options;
  return [
    {id: 'inspect_source', label: item.field === 'cutoffDate' ? '자료의 집계 종료일 확인' : `${item.label} 확인`,
      kind: 'action', action: 'inspect_source', sourceRef: null},
    {id: 'view_current_material', label: '지금 확인된 자료만 보기',
      kind: 'action', action: 'view_current_material', sourceRef: null},
  ];
}

function questionManifest(question) {
  return Object.fromEntries(['schema', 'ownerScope', 'threadRef', 'requestRef', 'field', 'targetRef',
    'title', 'question', 'options', 'createdAt', 'expiresAt'].map(key => [key, question[key]]));
}
function questionId(question) {
  const digest = createHash('sha256').update(JSON.stringify(canonical(questionManifest(question)))).digest('hex');
  return `pa_question_${digest.slice(0, 32)}`;
}

function followupFor(item, scope, now, choices, sourceScope, contextExcluded) {
  const expiration = scope.expiresAt === undefined ? now + HOUR : instant(scope.expiresAt)?.time;
  if (!Number.isFinite(expiration) || expiration <= now) fail('PERSONAL_FOLLOWUP_EXPIRY_INVALID');
  const options = optionList(item, choices, scope, sourceScope, contextExcluded);
  const question = {
    schema: FOLLOWUP_SCHEMA, status: 'awaiting_answer',
    ownerScope: scope.ownerScope, threadRef: scope.threadRef, requestRef: scope.requestRef,
    field: item.field, targetRef: item.targetRef, title: `${item.label} 확인`,
    question: options.some(option => option.kind === 'value') ? `${item.label}에 적용할 자료를 선택해 주세요.` :
      `${item.message} 어떤 방법으로 이어갈까요?`,
    options: options.map((option, index) => ({...option, number: index + 1})),
    createdAt: new Date(now).toISOString(), expiresAt: new Date(expiration).toISOString(),
  };
  question.questionId = questionId(question);
  return question;
}

function publicResult(result, mode) {
  const copied = clone(result);
  // Keep the caller's original result intact; the display contract does not
  // transport a full private ledger or proposed ledger state back to the UI.
  if (['meal', 'maintenance'].includes(mode) && object(copied)) {
    delete copied.state;
    delete copied.proposedState;
  }
  return copied;
}

/** Retains original numeric/domain values; only display content is localized. */
export function buildPersonalResponse(output, host = {}) {
  if (!object(output) || !object(output.content) || !object(output.result)) fail('PERSONAL_RESPONSE_OUTPUT_INVALID');
  const now = checkScope(host);
  const content = displayProjection(output.content);
  let missing = missingItems(output);
  const taskMode = ['today', 'week', 'month'].includes(output.mode);
  const unavailable = taskMode && output.sourceStatus?.tasks?.status === 'unavailable';
  const currentOnlyUnknown = taskMode && output.sourceStatus?.context === 'excluded_by_current_only' &&
    !(output.result.recordsUsed > 0);
  if (unavailable || currentOnlyUnknown) {
    const item = missingItem(unavailable ? 'PERSONAL_TASK_STORE_UNAVAILABLE' : 'CURRENT_TASKS_UNVERIFIED');
    missing = [item, ...missing.filter(entry => entry.field !== 'tasks')];
    content.conclusion = unavailable && output.result.recordsUsed > 0 ?
      '기존 작업 목록은 미확인입니다. 현재 제공된 항목만 정리했습니다.' : item.message;
    if (!list(content.actions).length)
      content.actions = [currentOnlyUnknown ? '현재 제공한 자료에서 작업 항목을 확인하세요.' : '현재 작업 자료를 확인하세요.'];
  }

  const existingConditions = list(content.nextConditions).map(value => {
    if (typeof value === 'string' && !MISSING[value] && !LABELS[value] && /[가-힣]/.test(value)) return value;
    return missingItem(value).message;
  });
  content.nextConditions = [...new Set([...existingConditions, ...missing.map(item => item.message)])];
  if (output.mode === 'investment') {
    for (const table of list(content.tables)) for (const row of list(table.rows)) {
      if (row.state === 'open') row.state = '보유';
      else if (row.state === 'closed') row.state = '청산';
      else if (row.state === 'unverified') row.state = '미확인';
    }
  }

  const followup = missing.length ? followupFor(missing[0], host, now, host.confirmedChoices,
    output.sourceScope, output.sourceStatus?.context === 'excluded_by_current_only') : null;
  if (followup) {
    content.sections = [...list(content.sections), {heading: followup.title,
      body: `${followup.question}\n${followup.options.map(option => `${option.number}. ${option.label}`).join('\n')}`}];
  }
  const originalPlan = object(output.visualPlan) ? clone(output.visualPlan) : buildVisualPlan(content);
  const plan = {...originalPlan, content};
  if (plan.providerRequest) plan.providerRequest = {...plan.providerRequest, status: 'planned_only', autoExecute: false,
    content: clone(content)};
  const rendered = renderBriefMarkdown(plan);
  return {
    schema: RESPONSE_SCHEMA, ownerScope: host.ownerScope, threadRef: host.threadRef, requestRef: host.requestRef,
    mode: output.mode, result: publicResult(output.result, output.mode), content,
    markdown: rendered.markdown, sourceLinks: clone(list(output.content.sourceLinks)),
    sourceStatus: clone(output.sourceStatus ?? {}), timezone: 'Asia/Seoul',
    missing, followup, visualRequest: plan.providerRequest ?? null,
    renderMode: rendered.renderMode, illustrationStatus: 'not_rendered', saveStatus: 'not_requested',
    screenControlStatus: 'not_performed', effects: {...NO_EFFECTS}, validation: rendered.validation,
  };
}

/**
 * Resolve one number against the trusted CURRENT host question. The host must
 * retain/consume questionId and replace its pending question after handling a
 * selection. This pure resolver neither changes a record nor grants execution.
 */
export function resolveFollowupChoice(followup, answer, host = {}) {
  const now = checkScope(host);
  if (!object(followup) || followup.schema !== FOLLOWUP_SCHEMA || followup.status !== 'awaiting_answer')
    fail('PERSONAL_FOLLOWUP_NOT_CURRENT');
  if (!token(host.questionId) || followup.questionId !== host.questionId) fail('PERSONAL_FOLLOWUP_QUESTION_MISMATCH');
  if (['ownerScope', 'threadRef', 'requestRef'].some(key => followup[key] !== host[key]))
    fail('PERSONAL_FOLLOWUP_SCOPE_MISMATCH');
  if (questionId(followup) !== followup.questionId) fail('PERSONAL_FOLLOWUP_CHANGED');
  const created = instant(followup.createdAt)?.time, expiration = instant(followup.expiresAt)?.time;
  if (!Number.isFinite(created) || !Number.isFinite(expiration) || expiration <= created || now < created)
    fail('PERSONAL_FOLLOWUP_TIME_INVALID');
  if (now >= expiration) fail('PERSONAL_FOLLOWUP_EXPIRED');
  const match = typeof answer === 'string' ? /^\s*([1-9]\d*)\s*(?:번)?\s*$/.exec(answer) : null;
  const number = typeof answer === 'number' ? answer : match ? Number(match[1]) : NaN;
  if (!Number.isSafeInteger(number) || number < 1 || number > list(followup.options).length)
    fail('PERSONAL_FOLLOWUP_SELECTION_INVALID');
  const option = followup.options[number - 1];
  return {
    ownerScope: host.ownerScope, threadRef: host.threadRef, requestRef: host.requestRef,
    questionId: followup.questionId, field: followup.field, targetRef: followup.targetRef,
    choiceId: option.id, number, label: option.label, kind: option.kind,
    ...(option.kind === 'value' ? {value: clone(option.value)} : {action: option.action}),
    sourceRef: option.sourceRef, authorizesExecution: false, effects: {...NO_EFFECTS},
  };
}
