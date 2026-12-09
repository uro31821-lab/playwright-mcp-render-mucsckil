/** Display-only adapter for supplied tropical-engine results. No engine execution,
 * market lookup, ledger mutation, signal calculation or order authorization. */
import {createHash} from 'node:crypto';
import {exactParts} from './presentation.mjs';

export const TROPICAL_MODEL_SCHEMA = 'jh.a2ui.tropical.v1';
export const MAX_TROPICAL_REQUEST_BYTES = 1024 * 1024;
const PERIODS = [5, 10, 20, 50, 150, 200], STAGES = [5, 10, 20, 50];
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const fail = code => { throw Object.assign(new Error('A2UI_TROPICAL_' + code), {code: 'A2UI_TROPICAL_' + code}); };
const text = (value, max = 200) => typeof value === 'string' && value.trim() === value && value.length > 0 &&
  value.length <= max && !/[\u0000-\u001f\u007f]/u.test(value);
function day(value) {
  if (!text(value, 10) || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '1001-01-01' || value > '9998-12-31') return false;
  const time = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}
function date(value, asOf) {
  if (!day(value) || value > asOf) fail('DATE_MISMATCH');
  return value;
}
function list(value, max, code) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > max) fail(code);
  return value;
}
function lines(value, allowed = STAGES) {
  if (value == null) return null;
  if (!Array.isArray(value) || value.length > allowed.length || new Set(value).size !== value.length ||
      value.some(line => !allowed.includes(line))) fail('STAGE_INVALID');
  return [...value];
}
function sourceRef(value) {
  if (!text(value, 1024)) fail('SOURCE_INVALID');
  if (/^https?:/i.test(value)) {
    let url; try { url = new URL(value); } catch { fail('SOURCE_INVALID'); }
    if (url.protocol !== 'https:' || url.username || url.password || [...url.searchParams.keys()]
      .some(key => /token|secret|api.?key|service.?key|password|credential/i.test(key))) fail('SOURCE_INVALID');
  }
  return value;
}
function numericString(value) {
  if (typeof value !== 'number') return value;
  if (!Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) fail('NUMBER_INVALID');
  const string = String(value);
  if (!/[eE]/.test(string)) return string;
  const [coefficient, exponentText] = string.toLowerCase().split('e');
  const [whole, fraction = ''] = coefficient.split('.');
  const digits = whole + fraction, point = whole.length + Number(exponentText);
  return point <= 0 ? '0.' + '0'.repeat(-point) + digits : point >= digits.length
    ? digits + '0'.repeat(point - digits.length) : digits.slice(0, point) + '.' + digits.slice(point);
}
function exact(value, {positive = false, integer = false} = {}) {
  if (value == null) return null;
  let parsed; try { parsed = exactParts(numericString(value)); } catch { fail('NUMBER_INVALID'); }
  if (positive && parsed.numerator === 0n || integer && parsed.numerator % parsed.denominator !== 0n) fail('NUMBER_INVALID');
  return integer ? String(parsed.numerator / parsed.denominator) : parsed.text;
}
function compare(a, b) {
  const x = exactParts(a), y = exactParts(b), difference = x.numerator * y.denominator - y.numerator * x.denominator;
  return difference < 0n ? -1 : difference > 0n ? 1 : 0;
}
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (object(value)) return '{' + Object.keys(value).filter(key => value[key] !== undefined).sort()
    .map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  return JSON.stringify(value);
}
const hash = value => createHash('sha256').update(canonical(value)).digest('hex');
const metric = (id, label, value, unit, kind) => ({id, label, value, unit, kind: value === null ? 'unavailable' : kind});

function normalizeInstrument(input, asOf, allRefs) {
  if (!object(input) || !text(input.id, 80) || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/.test(input.id) ||
      !text(input.label, 120) || !text(input.market, 40)) fail('INSTRUMENT_INVALID');
  const notes = [], sources = list(input.sources, 40, 'SOURCES_INVALID'), refs = new Map();
  const scope = row => { if (!object(row) || row.instrumentId !== input.id) fail('SCOPE_MISMATCH'); };
  for (const source of sources) {
    scope(source); sourceRef(source.ref); date(source.asOf, asOf);
    if (!text(source.label, 120) || !['market', 'analysis', 'cycle', 'signal', 'execution'].includes(source.kind) || refs.has(source.ref)) fail('SOURCE_INVALID');
    refs.set(source.ref, source);
  }
  const linked = (ref, kind, observedOn = null) => {
    if (ref == null) return null;
    sourceRef(ref);
    const source = refs.get(ref);
    if (!source) {
      if (allRefs.get(ref)?.some(id => id !== input.id)) fail('SCOPE_MISMATCH');
      return null;
    }
    if (source.kind !== kind || observedOn && source.asOf < observedOn) fail('SOURCE_MISMATCH');
    return source;
  };
  let quote = {date: null, value: null, sourceRef: null};
  if (input.quote != null) {
    scope(input.quote); date(input.quote.date, asOf);
    if (input.quote.date !== asOf) fail('DATE_MISMATCH');
    const value = exact(input.quote.value, {positive: true});
    const source = linked(input.quote.sourceRef, 'market', input.quote.date);
    if (source && value !== null) quote = {date: input.quote.date, value, sourceRef: source.ref};
  }
  if (quote.value === null) notes.push('현재 종가 또는 그 원자료가 미확인입니다.');
  let series = [], previousDate = null, seriesComplete = true;
  for (const point of list(input.series, 260, 'SERIES_INVALID')) {
    scope(point); date(point.date, asOf);
    if (previousDate !== null && point.date <= previousDate) fail('SERIES_DATE_INVALID');
    previousDate = point.date;
    const close = exact(point.close, {positive: true}), source = linked(point.sourceRef, 'market', point.date);
    if (close === null || !source) { seriesComplete = false; continue; }
    const parts = exactParts(close), plotValue = Number(parts.numerator) / Number(parts.denominator);
    if (!Number.isFinite(plotValue) || plotValue <= 0) fail('NUMBER_INVALID');
    series.push({date: point.date, close, plotValue, sourceRef: source.ref});
  }
  if (!seriesComplete) { series = []; notes.push('일별 종가의 수치·출처가 완전하지 않아 그래프를 표시하지 않습니다.'); }
  const last = series.at(-1);
  if (last?.date === asOf && quote.value !== null && compare(last.close, quote.value) !== 0) fail('PRICE_CONFLICT');
  if (!series.length) notes.push('제공된 날짜별 종가 시계열이 없습니다.');

  let marketVerified = false, marketRefs = [];
  if (input.marketEvidence != null) {
    const evidence = input.marketEvidence; scope(evidence);
    if (evidence.asOf !== asOf || !day(evidence.asOf)) fail('DATE_MISMATCH');
    if (typeof evidence.verified !== 'boolean' || !['regular', 'intraday', 'after_hours', 'unknown'].includes(evidence.session)) fail('EVIDENCE_INVALID');
    const evidenceRefs = list(evidence.sourceRefs, 40, 'SOURCES_INVALID');
    const resolved = evidenceRefs.map(ref => linked(ref, 'market', asOf));
    marketRefs = resolved.filter(Boolean).map(source => source.ref);
    marketVerified = evidence.verified && evidence.session === 'regular' && resolved.length > 0 &&
      resolved.every(Boolean) && quote.value !== null && marketRefs.includes(quote.sourceRef);
  }
  let analysis = null, analysisSource = null, averages = {}, previousAverages = {}, downCrosses = null;
  if (input.analysis != null) {
    scope(input.analysis); analysis = input.analysis.result;
    if (!object(analysis) || analysis.as_of !== asOf || !['candidate_only', 'computed_on_caller_verified_series'].includes(analysis.status) || analysis.order_authorized !== false) fail('ANALYSIS_INVALID');
    date(analysis.previous_date, asOf);
    if (analysis.previous_date >= asOf) fail('DATE_MISMATCH');
    for (const key of ['aligned', 'new_alignment']) if (analysis[key] != null && typeof analysis[key] !== 'boolean') fail('ANALYSIS_INVALID');
    if (analysis.new_alignment === true && analysis.aligned !== true) fail('ALIGNMENT_CONFLICT');
    for (const [field, output] of [['averages', averages], ['previous_averages', previousAverages]]) {
      if (analysis[field] != null && (!object(analysis[field]) || Object.keys(analysis[field]).some(key => !PERIODS.map(String).includes(key)))) fail('ANALYSIS_INVALID');
      for (const period of PERIODS) output[period] = exact(analysis[field]?.[period], {positive: true});
    }
    downCrosses = lines(analysis.down_crosses, PERIODS);
    const up = lines(analysis.up_crosses, PERIODS); lines(analysis.above, PERIODS);
    if (downCrosses && up?.some(line => downCrosses.includes(line))) fail('CROSSING_CONFLICT');
    analysisSource = linked(input.analysis.sourceRef, 'analysis', asOf);
  }
  const six = PERIODS.every(period => averages[period] != null);
  const previousSix = PERIODS.every(period => previousAverages[period] != null);
  const verifiedAnalysis = !!(marketVerified && analysisSource && six && analysis?.status === 'computed_on_caller_verified_series');
  if (!verifiedAnalysis) notes.push('계산 후보 또는 자료 근거 미확인: 정배열·익절의 확정 색상을 사용하지 않습니다.');
  if (!six) notes.push('여섯 이동평균 중 미확인 값이 있습니다.');

  let cycle = null, cycleSource = null, formedOn = null, completed = null, pending = null, remaining = null;
  if (input.cycle != null) {
    cycle = input.cycle; scope(cycle);
    if (!['active', 'closed', 'awaiting_new_alignment', 'unknown'].includes(cycle.status)) fail('CYCLE_INVALID');
    if (cycle.formed_on != null) formedOn = date(cycle.formed_on, asOf);
    cycleSource = linked(cycle.sourceRef, 'cycle', formedOn);
    completed = lines(cycle.completed); pending = lines(cycle.pending);
    if (completed?.some(stage => pending?.includes(stage))) fail('COMPLETION_CONFLICT');
    const base = exact(cycle.base_quantity, {positive: true}); remaining = exact(cycle.remaining_quantity);
    if (base !== null && remaining !== null && compare(remaining, base) > 0) fail('CYCLE_QUANTITY_CONFLICT');
    if (cycle.filled != null) {
      if (!object(cycle.filled) || Object.keys(cycle.filled).some(key => !STAGES.map(String).includes(key))) fail('STAGE_INVALID');
      for (const value of Object.values(cycle.filled)) exact(value);
    }
  }
  const verifiedNew = verifiedAnalysis && previousSix && analysis.new_alignment === true;
  const alignment = {status: 'unverified', label: '정배열 미확인', formedOn: null, evidenceRefs: []};
  if (verifiedAnalysis && typeof analysis.aligned === 'boolean' && (analysis.new_alignment !== true || previousSix)) {
    alignment.status = verifiedNew ? 'new_alignment' : analysis.aligned ? 'aligned' : 'not_aligned';
    alignment.label = {new_alignment: '새정배열', aligned: '정배열', not_aligned: '정배열 아님'}[alignment.status];
    alignment.evidenceRefs = [...new Set([...marketRefs, analysisSource.ref])];
    if (verifiedNew) alignment.formedOn = asOf;
    else if (formedOn && cycleSource) { alignment.formedOn = formedOn; alignment.evidenceRefs.push(cycleSource.ref); }
    else if (analysis.aligned) notes.push('현재 배열은 확인됐지만 실제 정배열 발생일은 미확인입니다.');
  }

  const events = [], seenEvents = new Map();
  for (const event of list(input.executions, 100, 'EXECUTION_INVALID')) {
    scope(event);
    if (!['owner_reported', 'broker_verified'].includes(event.verification) || !['unfilled', 'partial', 'completed', 'unknown'].includes(event.state)) fail('EXECUTION_INVALID');
    if (event.stage != null && !STAGES.includes(event.stage)) fail('STAGE_INVALID');
    if (event.date != null) date(event.date, asOf);
    if (event.cycleFormedOn != null) date(event.cycleFormedOn, asOf);
    if (event.stage != null && (event.cycleFormedOn == null || formedOn && event.cycleFormedOn !== formedOn ||
        event.date != null && event.date <= event.cycleFormedOn)) fail('CYCLE_MISMATCH');
    const quantity = exact(event.quantity);
    if (quantity !== null && (event.state === 'unfilled' && compare(quantity, '0') !== 0 ||
        ['partial', 'completed'].includes(event.state) && compare(quantity, '0') <= 0)) fail('EXECUTION_CONFLICT');
    const source = linked(event.sourceRef, 'execution', event.date ?? null);
    if (!source) { notes.push('실행 보고의 원자료가 미확인입니다.'); continue; }
    const normalized = {sourceRef: source.ref, date: event.date ?? null, stage: event.stage ?? null,
      state: event.state, quantity, verification: event.verification};
    const key = canonical([source.ref, normalized.date, normalized.stage]);
    if (seenEvents.has(key)) {
      if (seenEvents.get(key) !== canonical(normalized)) fail('EXECUTION_CONFLICT');
      continue;
    }
    if (completed?.includes(event.stage) && event.state !== 'completed') fail('COMPLETION_CONFLICT');
    seenEvents.set(key, canonical(normalized)); events.push(normalized);
  }
  const verifications = new Set(events.map(event => event.verification));
  const execution = {status: !events.length ? 'unknown' : verifications.size > 1 ? 'mixed' : [...verifications][0],
    label: !events.length ? '실행 미확인' : verifications.size > 1 ? '사용자 보고·브로커 확인이 함께 있음'
      : verifications.has('broker_verified') ? '브로커 확인 자료' : '사용자 체결 보고 · 브로커 확인 아님', events};

  const signals = [];
  for (const signal of list(input.signalEvidence, 40, 'SIGNAL_INVALID')) {
    scope(signal); date(signal.date, asOf); date(signal.cycleFormedOn, asOf);
    if (!STAGES.includes(signal.stage)) fail('STAGE_INVALID');
    if (signal.date <= signal.cycleFormedOn || formedOn && signal.cycleFormedOn !== formedOn) fail('CYCLE_MISMATCH');
    const source = linked(signal.sourceRef, 'signal', signal.date);
    if (source) signals.push({...signal, sourceRef: source.ref});
  }
  const profit = {status: 'unverified', label: '익절 신호 미확인', stages: [], signalDate: null,
    theoreticalQuantity: null, wholeShareQuantity: null, requiresRoundingPolicy: null, evidenceRefs: []};
  if (input.profitCalculation != null) {
    const calculation = input.profitCalculation; scope(calculation);
    if (calculation.asOf !== asOf || !day(calculation.asOf)) fail('DATE_MISMATCH');
    const result = calculation.result;
    if (!object(result) || !['calculated', 'no_active_profit_cycle', 'unknown_cycle', 'unverified_signal', 'not_after_formation'].includes(result.status) ||
        result.order_authorized !== false || result.risk_liquidation_assessed !== false) fail('PROFIT_INVALID');
    const calculationSource = linked(calculation.sourceRef, 'analysis', asOf);
    if (result.status === 'calculated') {
      const stages = lines(result.stages);
      if (stages === null) fail('PROFIT_INVALID');
      const theoretical = exact(result.theoretical_quantity), whole = exact(result.whole_share_quantity, {integer: true});
      if (theoretical === null || typeof result.requires_rounding_policy !== 'boolean') fail('PROFIT_INVALID');
      const parts = exactParts(theoretical), fractional = parts.numerator % parts.denominator !== 0n;
      if (result.requires_rounding_policy !== fractional || fractional && whole !== null ||
          whole !== null && compare(whole, theoretical) !== 0) fail('ROUNDING_CONFLICT');
      if (remaining !== null && compare(theoretical, remaining) > 0) fail('CYCLE_QUANTITY_CONFLICT');
      if (stages.some(stage => completed?.includes(stage)) || stages.some(stage => events.some(event => event.stage === stage && event.state === 'completed'))) fail('COMPLETION_CONFLICT');
      if (!stages.length && compare(theoretical, '0') > 0) fail('PROFIT_INVALID');
      profit.theoreticalQuantity = theoretical; profit.wholeShareQuantity = whole;
      profit.requiresRoundingPolicy = fractional; profit.stages = stages;
      const activeCycle = cycle?.status === 'active' && formedOn && cycleSource?.asOf === asOf && completed !== null && pending !== null;
      const stageEvidence = signals.filter(signal => stages.includes(signal.stage) && signal.cycleFormedOn === formedOn);
      const signaled = stages.every(stage => stageEvidence.some(signal => signal.stage === stage &&
        (downCrosses?.includes(stage) ? signal.date === asOf : pending?.includes(stage))));
      const verified = verifiedAnalysis && calculationSource && activeCycle;
      if (verifiedNew && formedOn !== asOf && stages.length) fail('CYCLE_MISMATCH');
      if (verified && compare(theoretical, '0') > 0 && stages.length && signaled) {
        profit.status = 'signal'; profit.label = '익절 신호 · 실행 여부는 별도';
        profit.signalDate = stageEvidence.map(signal => signal.date).sort().at(-1);
        profit.evidenceRefs = [...new Set([calculationSource.ref, cycleSource.ref, ...stageEvidence.map(signal => signal.sourceRef)])];
      } else if (verified && !stages.length && compare(theoretical, '0') === 0) {
        const completedEvidence = completed.length > 0 && completed.every(stage => events.some(event => event.stage === stage && event.state === 'completed'));
        profit.status = completedEvidence ? 'completed' : completed.length ? 'unverified' : 'none';
        profit.label = completedEvidence ? '익절 완료 · 해당 기준일 추가 익절 신호 없음' : completed.length
          ? '완료 단계의 실행 근거 미확인' : '현재 익절 신호 없음';
        profit.evidenceRefs = [...new Set([calculationSource.ref, cycleSource.ref,
          ...events.filter(event => event.state === 'completed').map(event => event.sourceRef)])];
      }
    } else if (result.status === 'not_after_formation' && verifiedNew && formedOn === asOf && calculationSource && cycleSource) {
      profit.status = 'none'; profit.label = '새정배열 형성일 · 이전 교차 소급 없음';
      profit.evidenceRefs = [calculationSource.ref, cycleSource.ref];
    } else if (result.status === 'no_active_profit_cycle' && cycleSource && ['closed', 'awaiting_new_alignment'].includes(cycle?.status)) {
      profit.status = 'no_active_cycle'; profit.label = '활성 익절 사이클 없음'; profit.evidenceRefs = [cycleSource.ref];
    }
  }
  if (profit.requiresRoundingPolicy) notes.push('계산상 분수주입니다. 정수 배분 규칙 없이 실행 주수를 만들지 않았습니다.');
  if (profit.status === 'unverified') notes.push('익절 계산값은 제공된 참고값이며, 미확인을 추가 매도 0주로 바꾸지 않습니다.');
  notes.push('익절 신호·계산상 필요량·실제 실행 근거는 별도입니다. 이 화면은 주문을 실행하지 않습니다.');
  const metrics = [metric('close', '제공된 종가', quote.value, 'KRW', 'observed'),
    ...PERIODS.map(period => metric('sma' + period, period + '일 단순이동평균', averages[period] ?? null, 'KRW', 'calculated')),
    metric('theoreticalQuantity', '계산상 추가 필요량', profit.theoreticalQuantity, 'shares', 'theoretical'),
    metric('wholeShareQuantity', '계산상 정수 주수', profit.wholeShareQuantity, 'shares', 'theoretical')];
  return {id: input.id, label: input.label, market: input.market, quote, metrics, series, alignment, profit, execution,
    sources: sources.map(({ref, label}) => ({ref, label})), notes: [...new Set(notes)].slice(0, 20)};
}

export function buildTropicalModel(request, {bindingKey} = {}) {
  if (typeof bindingKey !== 'string' || !/^[a-f0-9]{64}$/.test(bindingKey)) fail('BINDING_REQUIRED');
  if (!object(request) || !day(request.asOf) || !Array.isArray(request.instruments) ||
      request.instruments.length < 1 || request.instruments.length > 30) fail('REQUEST_INVALID');
  let size; try { size = Buffer.byteLength(JSON.stringify(request), 'utf8'); } catch { fail('REQUEST_INVALID'); }
  if (size > MAX_TROPICAL_REQUEST_BYTES) fail('INPUT_TOO_LARGE');
  const ids = request.instruments.map(instrument => instrument?.id);
  if (new Set(ids).size !== ids.length) fail('INSTRUMENT_DUPLICATE');
  if (!ids.includes(request.selectedInstrumentId)) fail('SELECTION_INVALID');
  const allRefs = new Map();
  for (const instrument of request.instruments) {
    for (const source of list(instrument?.sources, 40, 'SOURCES_INVALID')) {
      if (source?.ref) allRefs.set(source.ref, [...(allRefs.get(source.ref) ?? []), instrument.id]);
    }
  }
  const instruments = request.instruments.map(instrument => normalizeInstrument(instrument, request.asOf, allRefs));
  const taskId = 'tropical-' + hash(['jh.a2ui.tropical.task.v1', bindingKey, request.asOf,
    instruments.map(({id, market}) => ({id, market})).sort((a, b) => a.id.localeCompare(b.id))]);
  const sourceRevision = 'sha256:' + hash(['jh.a2ui.tropical.source.v1', {asOf: request.asOf, instruments: request.instruments}]);
  return {schema: TROPICAL_MODEL_SCHEMA, taskId, sourceRevision, asOf: request.asOf,
    selectedInstrumentId: request.selectedInstrumentId, instruments, readOnly: true, ordersEnabled: false};
}
