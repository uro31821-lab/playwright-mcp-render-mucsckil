/** Merge-ready personal assistant coordinator. It computes views and proposed
 * ledger states only. The existing host owns retrieval, auth, CAS persistence,
 * source verification, external execution, and actual image generation. */
import {resolveEvidence, resolvePreference, projectCompletion} from './evidence.mjs';
import {buildTropicalBriefing} from './investment.mjs';
import {calculateRevenue, calculatePayroll, applyMealEntry, summarizeMealLedger,
  applyMaintenanceEntry} from './finance.mjs';
import {buildTaskReview, buildIdeaReview, buildClinicReview, buildHealthReview,
  buildReadingReview, buildLifeReview, buildConversationReview} from './reviews.mjs';
import {selectVisualLayout, buildVisualPlan, renderBriefMarkdown} from './visuals.mjs';

export const SCHEMA = 'jh.personal-assistant.v1';
export const VERSION = '1.0.0';
export const MODES = Object.freeze(['today', 'week', 'month', 'revenue', 'payroll', 'meal',
  'maintenance', 'investment', 'evidence', 'preference', 'completion', 'clinic', 'health',
  'reading', 'idea', 'life', 'conversation', 'visual']);
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const list = value => Array.isArray(value) ? value : [];
const fail = code => { throw Object.assign(new Error(code), {code}); };
const statusLabel = value => ({confirmed: '확인', estimated: '추정', unverified: '미확인'}[value] || value);
const money = value => Number.isFinite(value) ? `${new Intl.NumberFormat('ko-KR', {maximumFractionDigits: 0}).format(value)}원` : '미확인';
const display = value => value == null ? '미확인' : typeof value === 'string' ? value :
  typeof value === 'object' ? JSON.stringify(value) : String(value);
const table = (title, columns, rows) => ({title, columns: columns.map(([key, label]) => ({key, label})), rows});

function safeSourceUrl(value) {
  if (typeof value !== 'string' || /[\u0000-\u0020\u007f]/.test(value)) return false;
  try {
    const url = new URL(value);
    const sensitive = /token|secret|password|passcode|credential|api.?key|service.?key|authorization|signature/i;
    let fragment;
    try { fragment = decodeURIComponent(url.hash); } catch { return false; }
    return url.protocol === 'https:' && !url.username && !url.password &&
      ![...url.searchParams.keys()].some(key => sensitive.test(key)) && !sensitive.test(fragment);
  } catch { return false; }
}

function checkReferenceSafety(input) {
  for (const ref of collectSourceRefs(input)) {
    if (typeof ref !== 'string' || !ref.trim()) fail('PERSONAL_SOURCE_REFERENCE_INVALID');
    if (/^https?:/i.test(ref) && !safeSourceUrl(ref)) fail('PERSONAL_SOURCE_REFERENCE_UNSAFE');
  }
}

function collectSourceRefs(value, output = new Set()) {
  if (Array.isArray(value)) value.forEach(item => collectSourceRefs(item, output));
  else if (object(value)) for (const [key, item] of Object.entries(value)) {
    if ((key === 'sourceRef' || key === 'sourceUrl' || key === 'rulesSourceRef') && typeof item === 'string') output.add(item);
    else if (key === 'sourceRefs' && Array.isArray(item)) item.forEach(ref => output.add(ref));
    else collectSourceRefs(item, output);
  }
  return output;
}

function checkScope(scope) {
  if (scope == null) return;
  if (!object(scope) || scope.mode !== 'current_only' || !Array.isArray(scope.sourceRefs) ||
      !scope.sourceRefs.every(ref => typeof ref === 'string' && ref.length > 0)) fail('PERSONAL_SOURCE_SCOPE_INVALID');
}
function guardFinancialScope(input, scope) {
  if (!scope) return;
  const refs = [...collectSourceRefs(input)];
  if (!refs.length || refs.some(ref => !scope.sourceRefs.includes(ref))) fail('PERSONAL_INPUT_OUTSIDE_SOURCE_SCOPE');
}

function execute(mode, input, request) {
  const sourceScope = request.sourceScope ?? null;
  switch (mode) {
    case 'today': case 'week': case 'month': return buildTaskReview({...input, date: request.date ?? input.date, kind: mode, sourceScope});
    case 'evidence': return resolveEvidence(list(input.records), {...input.options, sourceScope});
    case 'preference': return resolvePreference(list(input.records), {...input.options, sourceScope});
    case 'completion': return projectCompletion(list(input.receipts), {...input.options, sourceScope});
    case 'investment': return buildTropicalBriefing({...input, sourceScope});
    case 'revenue': guardFinancialScope(input, sourceScope); return calculateRevenue(input);
    case 'payroll': guardFinancialScope(input, sourceScope); return calculatePayroll(input);
    case 'meal': {
      guardFinancialScope(input, sourceScope);
      if (input.entry) {
        const transition = applyMealEntry(input.state ?? null, input.entry);
        return {...transition, summary: summarizeMealLedger(transition.state, {participants: input.participants})};
      }
      return {state: input.state ?? null, summary: summarizeMealLedger(input.state, {participants: input.participants})};
    }
    case 'maintenance': guardFinancialScope(input, sourceScope); return applyMaintenanceEntry(input.state ?? null, input.entry);
    case 'clinic': return buildClinicReview({...input, sourceScope});
    case 'health': return buildHealthReview({...input, sourceScope});
    case 'reading': return buildReadingReview({...input, sourceScope});
    case 'idea': return buildIdeaReview({...input, sourceScope});
    case 'life': return buildLifeReview({...input, sourceScope});
    case 'conversation': {
      if (sourceScope && (list(input.interpretations).length || input.nextAction != null)) guardFinancialScope(input, sourceScope);
      return buildConversationReview(input);
    }
    case 'visual': {
      if (sourceScope) guardFinancialScope(input, sourceScope);
      return {content: input.content ?? {}, suppliedContent: true};
    }
    default: fail('PERSONAL_MODE_UNSUPPORTED');
  }
}

const TASK_TITLES = {today: '오늘 할 일', week: '이번 주 점검', month: '이번 달 점검'};
const DOMAIN_LABELS = {revenue: '병원 매출', investment: '투자 규칙', settlement: '지출·정산', health: '건강 기록'};
function taskBrief(mode, result) {
  const content = {title: TASK_TITLES[mode], conclusion: result.conclusion,
    actions: result.actions.map(action => ({text: action.nextAction, sourceRefs: [action.sourceRef]})), tables: [], sections: []};
  if (result.actions.length) content.tables.push(table(mode === 'week' ? '다음 주 우선순위' : '우선순위',
    [['title', '할 일'], ['dueDate', '기한'], ['overdue', '상태']], result.actions.map(row =>
      ({...row, dueDate: row.dueDate ?? '미확인', overdue: row.overdue ? '기한 지남' : '확인된 할 일'}))));
  if (mode === 'week') {
    content.sections.push({heading: '완료한 일', body: result.completed.map(row => row.title).join('\n') || '확인된 기록 없음'},
      {heading: '미룬 일', body: result.deferred.map(row => row.title).join('\n') || '확인된 기록 없음'});
  }
  if (mode === 'month') {
    content.tables.push(table('월별 점검', [['domain', '항목'], ['summary', '확인 내용']],
      result.areas.map(row => ({domain: DOMAIN_LABELS[row.domain], summary: row.summary ?? '확인 필요'}))));
    content.sections.push({heading: '다음 달 개선할 한 가지', body: result.improvement?.title ?? '확인된 개선 후보 없음'});
  }
  return content;
}

/** Presentation is derived from the actual domain result, never a caller's
 * success sentence. The full structured result remains available to the host. */
export function buildBrief(mode, result) {
  if (TASK_TITLES[mode]) return taskBrief(mode, result);
  const base = {title: '개인비서', conclusion: '확인 가능한 자료를 정리했습니다.', actions: [], tables: [], sections: []};
  if (mode === 'visual') return structuredClone(result.content);
  if (mode === 'revenue') {
    const actual = result.forecastKind === 'period_total';
    const forecastLabel = actual ? '월 집계 실적' : '월 예상 매출 (추정)';
    const values = [
      ['누적 매출', result.cumulativeRevenue], ['경과 근무일', result.elapsedWorkdays],
      ['월 전체 근무일', result.totalWorkdays], ['일평균 매출', result.dailyAverage],
      [forecastLabel, result.monthForecast]
    ];
    return {...base, title: '병원 매출', conclusion: result.monthForecast == null ?
      '월 예상 매출을 계산할 자료를 확인해야 합니다.' :
      `${actual ? '월 집계 실적' : '월 예상 매출'}은 ${money(result.monthForecast)}${actual ? '입니다.' : '으로 추정됩니다.'}`,
      tables: [table('계산 결과', [['label', '항목'], ['value', '값']], values.map(([label, value]) =>
        ({label, value: /근무일/.test(label) ? value == null ? '미확인' : `${value}일` : money(value)}))),
        table('전년 동월 비교', [['label', '항목'], ['value', '값']], [
          {label: '전년 동월 확정 실적', value: money(result.comparison?.actual)},
          {label: `${actual ? '월 실적' : '월 예상액'} 대비 증감률`, value: result.yearOnYearPercent == null ? '계산 불가·자료 확인 필요' :
            `${result.yearOnYearPercent.toFixed(2)}%`}])],
      sections: [{heading: '집계 기준', body: `집계 종료일: ${result.cutoffDate ?? '미확인'}\n${actual ?
        '해당 월의 집계 실적입니다. 전년 비교도 월 전체 실적을 기준으로 합니다.' :
        '예상치는 현재 일평균 매출이 유지된다는 가정입니다. 전년 비교는 예상액과 전년 동월 전체 실적의 비교입니다.'}`}],
      actions: result.monthForecast == null ? [] : result.comparison?.actual == null ?
        ['기존 자료에서 전년 동월 확정 매출을 확인하세요.'] : result.yearOnYearPercent < 0 ?
          ['진료일수·환자 수·진료 구성을 전년 동월 자료와 대조해 감소 원인을 확인하세요.'] : [],
      nextConditions: list(result.missing ?? result.missingFields ?? result.issues).map(display)};
  }
  if (mode === 'payroll') {
    const items = Array.isArray(result.items) ? result.items : Object.entries(result.items ?? {}).map(([key, value]) => ({key, amount: value}));
    return {...base, title: '급여 계산', conclusion: result.total == null ?
      `확인된 지급 항목의 소계는 ${money(result.knownSubtotal)}입니다. 미확인 항목이 있습니다.` :
      `총 지급액은 ${money(result.total)}입니다.`,
      tables: [table('지급 항목', [['label', '항목'], ['amount', '금액']], items.map(row =>
        ({label: row.label ?? row.key ?? row.name, amount: money(row.amount ?? row.value)})))],
      sections: [{heading: '처리 상태', body: '계산 결과입니다. 실제 지급 완료는 별도 기록으로 확인합니다.'}],
      nextConditions: list(result.missing ?? result.missingFields).map(display)};
  }
  if (mode === 'investment') {
    const rows = list(result.rows ?? result.positions ?? result.items);
    return {...base, title: '열대어 관리', conclusion: '확인된 보유 상태와 신호·실행 기록을 대조했습니다.',
      tables: [table('오늘 판단', [['name', '종목'], ['state', '현재 상태'], ['action', '오늘 행동'],
        ['reason', '이유'], ['nextCondition', '다음 확인 조건']], rows.map(row => ({
          name: row.name ?? row.assetId, state: display(row.state ?? row.currentState ?? row.currentStatus),
          action: display(row.todayAction ?? row.action), reason: display(row.reason),
          nextCondition: list(row.nextConditions).join(' · ') || display(row.nextCondition)})))],
      nextConditions: list(result.missing ?? result.warnings).map(display)};
  }
  if (mode === 'evidence' || mode === 'preference') {
    return {...base, title: mode === 'preference' ? '현재 운영 원칙' : '기록 대조',
      conclusion: `자료 상태: ${statusLabel(result.status ?? result.resolution ?? 'unverified')}`,
      tables: [table('확인 결과', [['label', '항목'], ['value', '내용']], [
        {label: '값', value: display(result.value)}, {label: '기준일', value: display(result.asOf)},
        {label: '실제 발생일', value: display(result.occurredAt)}])],
      nextConditions: list(result.missing ?? result.questions).map(display)};
  }
  if (mode === 'completion') return {...base, title: '완료 상태', conclusion: '근거가 있는 단계만 완료로 구분했습니다.',
    tables: [table('단계별 상태', [['stage', '단계'], ['state', '상태']], Object.entries(result.stages ?? {}).map(([key, value]) =>
      ({stage: ({written: '작성', saved: '저장', applied: '반영', runtime_verified: '실제 동작'})[key] ?? key,
        state: value.complete ? '완료·근거 확인' : value.state === 'failed' ? '실패·확인 필요' : '확인 필요'})))]};
  if (mode === 'clinic') return {...base, title: '병원 운영 개선',
    conclusion: result.proposals.length ? '현재 운영 방식에 맞는 개선 후보입니다.' : '추가로 확인된 개선 후보가 없습니다.',
    tables: [table('개선안', [['title', '제안'], ['owner', '담당'], ['action', '바뀌는 행동'],
      ['extraBurden', '추가 부담'], ['successMeasure', '확인 방법']], result.proposals)]};
  if (mode === 'health') return {...base, title: '건강 기록', conclusion: '같은 측정 조건끼리 기록을 묶었습니다.',
    tables: result.comparable.map(group => table(`${group.metric} · ${group.condition}`, [
      ['measuredAt', '측정 시각'], ['value', `측정값 (${group.unit})`], ['minutesAfterMeal', '식후 경과 분']], group.records)),
    sections: [{heading: '비교 조건 미확인', body: `${result.ungrouped.length}개 기록은 측정 시점 또는 조건 확인이 필요합니다.`},
      ...result.targets.map(row => ({heading: '별도 목표값', body: `${row.metric}: ${display(row.value)} ${row.unit ?? ''} · ${row.current ? '현재 목표 확인' : '현재도 같은 목표인지 확인 필요'}`}))],
    nextConditions: []};
  if (mode === 'reading') return {...base, title: '독서 안내',
    conclusion: result.status === 'available' ? '확인된 판본과 현재 읽는 위치까지 설명합니다.' : '책·판본·현재 위치 또는 해당 원문 확인이 필요합니다.',
    sections: list(result.passages).map(row => ({heading: row.kind ?? '읽는 내용', body: row.text}))};
  if (mode === 'idea') return {...base, title: '아이디어 검토', conclusion: '기대효과·부담·장애물·작게 시험할 방법을 정리했습니다.',
    tables: [table('검토 항목', [['label', '항목'], ['value', '내용']], [
      ['expectedBenefit', '기대효과'], ['timeCost', '시간'], ['moneyCost', '비용'], ['obstacles', '장애물'], ['smallTrial', '작게 시험할 방법']
    ].map(([key, label]) => ({label, value: display(result.fields[key])})))], nextConditions: result.missing};
  if (mode === 'life') return {...base, title: '생활 활용', conclusion: '이미 쓰는 방식을 제외한 확인된 활용 후보입니다.',
    sections: result.suggestions.map(row => ({heading: row.title, body: `${row.requestExample ?? '요청 문장 미확인'}${
      row.deliveryConfirmed === false ? '\n제주·도서지역 배송 가능 여부와 추가 비용 확인 필요' : ''}`}))};
  if (mode === 'conversation') return {...base, title: '대화 도움', conclusion: '상대 의도는 가능한 해석으로 구분합니다.',
    sections: result.interpretations.map(row => ({heading: '가능한 해석', body: row.text})), actions: [result.nextAction]};
  if (mode === 'meal') {
    const s = result.summary;
    return {...base, title: '식사·커피 정산', conclusion: s.complete ? `확인된 누적 합계는 ${money(s.total)}입니다.` :
      `확인된 금액의 소계는 ${money(s.knownSubtotal)}입니다. 미확인 항목은 합계에서 구분했습니다.`,
      tables: [table('모임별 지출', [['date', '모임 날짜'], ['meal', '식사비'], ['coffee', '커피값'], ['total', '당일 합계']],
        s.rows.map(row => ({date: row.date, meal: money(row.mealAmount), coffee: money(row.coffeeAmount), total: money(row.total)})))],
      sections: [{heading: '1인당 부담액', body: s.complete ?
        `${s.participants}명 · 1인당 ${money(s.perPerson.wholeWonPerPerson)}, 배분할 나머지 ${money(s.perPerson.remainderWon)}` :
        '미확인 지출 확인 후 전체 부담액을 확정합니다.'},
      {heading: '기록 상태', body: '변경안 계산 결과입니다. 원장 저장 완료는 기존 저장 경로에서 확인합니다.'}]};
  }
  if (mode === 'maintenance') return {...base, title: '관리비 기록', conclusion: '부과와 입금 기록을 구분해 변경안을 만들었습니다.',
    tables: [table('부과·입금 대조', [['party', '대상'], ['period', '정산월'], ['charged', '부과액'], ['paid', '확인된 입금 기록'], ['state', '상태']],
      list(result.result.summary).map(row => ({party: row.partyRef, period: row.period, charged: money(row.charged),
        paid: row.paymentEvidence === 'no_payment_report' ? '입금 미확인' : money(row.paid),
        state: row.paymentEvidence === 'no_payment_report' ? '입금 확인 필요' : '사용자 입금 확인 기록'})))],
    sections: [{heading: '기록 상태', body: '변경안입니다. 실제 저장 및 은행 거래 검증과 구분합니다.'}]};
  return base;
}

const purposes = {today: 'checklist', week: 'report', month: 'dashboard', revenue: 'dashboard', payroll: 'comparison',
  investment: 'comparison', health: 'dashboard', reading: 'note', clinic: 'report', idea: 'comparison', life: 'comparison'};

export function runPersonalAssistant(request, context = {}) {
  if (!object(request) || !MODES.includes(request.mode) || !object(context)) fail('PERSONAL_REQUEST_INVALID');
  if (context.ownerScope && request.ownerScope !== context.ownerScope) fail('PERSONAL_OWNER_MISMATCH');
  if (context.threadRef && request.threadRef !== context.threadRef) fail('PERSONAL_THREAD_MISMATCH');
  checkScope(request.sourceScope);
  const profile = request.sourceScope ? {} : structuredClone(context.inputs?.[request.mode] ?? {});
  const supplied = request.input ?? {};
  if (!object(profile) || !object(supplied)) fail('PERSONAL_INPUT_INVALID');
  // An explicit input field replaces the profile field, including null/empty arrays.
  // Never fill an explicit unknown from an older private snapshot.
  const input = {...profile, ...structuredClone(supplied)};
  checkReferenceSafety(input);
  const result = execute(request.mode, input, request);
  const content = buildBrief(request.mode, result);
  const refsUsed = collectSourceRefs(result);
  content.sourceLinks = list(request.sourceLinks ?? context.sourceLinks).filter(link =>
    object(link) && refsUsed.has(link.id) && safeSourceUrl(link.url) &&
    (!request.sourceScope || request.sourceScope.sourceRefs.includes(link.id)))
    .map(link => ({id: link.id, label: typeof link.label === 'string' ? link.label : '출처', url: link.url}));
  content.participatingAssistants = []; // The host may label actual participants; a plan is not participation.
  const selection = selectVisualLayout({...request.visual, purpose: request.visual?.purpose ?? purposes[request.mode] ?? 'report'});
  const visualPlan = buildVisualPlan(content, selection, request.capabilities ?? {});
  const rendered = renderBriefMarkdown(visualPlan);
  return {schema: SCHEMA, version: VERSION, mode: request.mode,
    sourceScope: structuredClone(request.sourceScope ?? null), result, content, visualPlan, ...rendered,
    effects: {persisted: false, appliedToJH: false, externalAction: false, automationConfigured: false,
      imageGenerated: false, screenControlled: false}};
}
