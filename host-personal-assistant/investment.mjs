/** Read-only tropical-strategy projections. The existing JH evaluator owns signals and orders. */
import { isWithinSourceScope, normalizeEvidence, resolveCurrentFact } from './evidence.mjs';

function records(value) {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function resolve(value, sourceScope) {
  return resolveCurrentFact(records(value), { sourceScope, decisionRelevant: false });
}

function money(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function quantity(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function knownNumber(result, validator) {
  return result.status === 'confirmed' && validator(result.value) ? result.value : null;
}

function asRecord(result) {
  return {
    value: result.value, status: result.status, sourceRef: result.sourceRefs[0] ?? null,
    sourceKind: result.sourceKind ?? 'extracted', asOf: result.asOf, receivedAt: result.receivedAt,
    occurredAt: result.occurredAt, assumptions: result.assumptions,
  };
}

/**
 * rules is an already-approved Evidence<{perAssetCapWon,cumulativeBasis,ruleId?}>.
 * cumulativeInvested and cumulativeBasis each need their own evidence. Valuation
 * and sale proceeds remain separate display values and never replenish capacity.
 */
export function calculateInvestmentCapacity({
  assetType, cumulativeInvested = null, cumulativeBasis = null,
  valuation = null, saleProceeds = null, rules = null, sourceScope = null,
} = {}) {
  const rule = resolve(rules, sourceScope);
  const invested = resolve(cumulativeInvested, sourceScope);
  const basis = resolve(cumulativeBasis, sourceScope);
  const valuationResult = resolve(valuation, sourceScope);
  const proceedsResult = resolve(saleProceeds, sourceScope);
  const validRules = rule.status === 'confirmed' && rule.value && typeof rule.value === 'object' && !Array.isArray(rule.value);
  const limitWon = validRules && money(rule.value.perAssetCapWon) ? rule.value.perAssetCapWon : null;
  const cumulativeInvestedWon = knownNumber(invested, money);
  const expectedBasis = validRules && typeof rule.value.cumulativeBasis === 'string' && rule.value.cumulativeBasis.trim()
    ? rule.value.cumulativeBasis : null;
  const actualBasis = basis.status === 'confirmed' && typeof basis.value === 'string' ? basis.value : null;
  const reasons = [];
  if (!['stock', 'etf'].includes(assetType)) reasons.push('ASSET_TYPE_REQUIRED');
  if (limitWon === null) reasons.push('CONFIRMED_CAP_REQUIRED');
  if (cumulativeInvestedWon === null) reasons.push('CUMULATIVE_INVESTMENT_REQUIRED');
  if (!expectedBasis || !actualBasis) reasons.push('CUMULATIVE_BASIS_REQUIRED');
  else if (expectedBasis !== actualBasis) reasons.push('CUMULATIVE_BASIS_MISMATCH');
  const calculable = reasons.length === 0;
  return {
    status: calculable ? 'confirmed' : 'unverified',
    limitWon, cumulativeInvestedWon, cumulativeBasis: actualBasis,
    cumulativeInvestmentAsOf: invested.asOf,
    remainingCapacityWon: calculable ? Math.max(0, limitWon - cumulativeInvestedWon) : null,
    excessWon: calculable ? Math.max(0, cumulativeInvestedWon - limitWon) : null,
    valuationWon: knownNumber(valuationResult, money), saleProceedsWon: knownNumber(proceedsResult, money),
    immediateBuyAmountWon: null, isInstruction: false, reasons,
    sourceRefs: [...new Set([rule, invested, basis, valuationResult, proceedsResult].flatMap(item => item.sourceRefs))],
  };
}

function projectEvents(input, sourceScope, issues) {
  if (!Array.isArray(input)) throw new TypeError('signals and executions must be arrays');
  const byId = new Map();
  const collisions = new Set();
  const anonymous = [];
  for (const raw of input.filter(item => isWithinSourceScope(item, sourceScope))) {
    if (!raw || typeof raw.assetId !== 'string' || !raw.assetId.trim()) throw new TypeError('Events require assetId');
    const evidence = normalizeEvidence({
      ...raw,
      value: {
        kind: raw.kind ?? null, cycleId: raw.cycleId ?? null, stage: raw.stage ?? null,
        signalId: raw.signalId ?? null, outcome: raw.outcome ?? null, quantity: raw.quantity ?? null,
        ruleId: raw.ruleId ?? null, evaluationBasis: raw.evaluationBasis ?? null,
      },
    });
    const event = {
      id: evidence.id, assetId: raw.assetId, ...evidence.value,
      status: evidence.status, sourceKind: evidence.sourceKind, sourceRef: evidence.sourceRef,
      asOf: evidence.asOf, occurredAt: evidence.occurredAt, supersedes: evidence.supersedes,
    };
    if (!event.id) {
      // A missing ledger ID does not undo a user's confirmation that a sale
      // occurred. Preserve that report, but never make an anonymous signal actionable.
      anonymous.push(event);
      issues.push({ code: 'EVENT_ID_REQUIRED', assetId: raw.assetId });
      continue;
    }
    if (byId.has(event.id) && JSON.stringify(byId.get(event.id)) !== JSON.stringify(event)) {
      collisions.add(event.id);
      issues.push({ code: 'EVENT_ID_CONFLICT', assetId: raw.assetId, eventId: event.id });
    } else byId.set(event.id, event);
  }
  const all = [...byId.values()].map(event => collisions.has(event.id) ? { ...event, status: 'unverified' } : event);
  // Historical execution observations are not removed by a new signal carrying
  // a supersedes field. The caller's existing ledger owns correction of receipts.
  return [...all, ...anonymous];
}

function linked(execution, signal) {
  if (execution.assetId !== signal.assetId || execution.kind !== 'sell') return false;
  if (execution.signalId && execution.signalId === signal.id) return true;
  return Boolean(signal.cycleId && signal.stage && execution.cycleId === signal.cycleId && execution.stage === signal.stage);
}

function sameBasis(a, b) {
  return (a.asOf !== null && a.asOf === b.asOf) ||
    (a.asOf === null && b.asOf === null && a.sourceRefs.some(ref => b.sourceRefs.includes(ref)));
}

function isCalendarDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

const POSITION_RECORD_FIELDS = [
  'stateRecords', 'quantityRecords', 'alignmentDateRecords', 'cumulativeInvestedRecords',
  'cumulativeBasisRecords', 'valuationRecords', 'saleProceedsRecords',
];

/**
 * positions contain assetId/name/assetType plus evidence arrays for each field.
 * Signals and executions are independent caller-verified event lists. Results
 * contain no order quantities or reconstructed historical trades.
 */
export function buildTropicalBriefing({ positions = [], signals = [], executions = [], rules = null, sourceScope = null } = {}) {
  if (!Array.isArray(positions)) throw new TypeError('positions must be an array');
  const issues = [];
  const projectedSignals = projectEvents(signals, sourceScope, issues);
  const projectedExecutions = projectEvents(executions, sourceScope, issues);
  const rule = resolve(rules, sourceScope);
  const rows = [];
  const excluded = [];
  const seen = new Set();
  let omittedSourceCount = 0;
  for (const position of positions) {
    if (!position || typeof position.assetId !== 'string' || !position.assetId.trim()) throw new TypeError('Positions require assetId');
    const assetSignals = projectedSignals.filter(item => item.assetId === position.assetId);
    const assetExecutions = projectedExecutions.filter(item => item.assetId === position.assetId);
    const hasScopedEvidence = POSITION_RECORD_FIELDS.some(field => records(position[field]).some(item => isWithinSourceScope(item, sourceScope))) ||
      assetSignals.length > 0 || assetExecutions.length > 0;
    if (sourceScope?.mode === 'current_only' && !hasScopedEvidence) {
      omittedSourceCount += 1;
      continue;
    }
    if (seen.has(position.assetId)) throw new TypeError('Each assetId must have one consolidated position');
    seen.add(position.assetId);
    const state = resolve(position.stateRecords, sourceScope);
    const heldQuantity = resolve(position.quantityRecords, sourceScope);
    const alignment = resolve(position.alignmentDateRecords, sourceScope);
    const invested = resolve(position.cumulativeInvestedRecords, sourceScope);
    const basis = resolve(position.cumulativeBasisRecords, sourceScope);
    const remainingQuantity = knownNumber(heldQuantity, quantity);
    const stateKnown = state.status === 'confirmed' && ['open', 'closed'].includes(state.value);
    const contradiction = stateKnown && state.value === 'closed' && remainingQuantity !== null && remainingQuantity > 0 && sameBasis(state, heldQuantity);
    if (stateKnown && state.value === 'closed' && !contradiction) {
      excluded.push({ assetId: position.assetId, reason: 'CONFIRMED_CLOSED' });
      continue;
    }
    const currentState = stateKnown && !contradiction ? state.value : 'unverified';
    if (contradiction) issues.push({ code: 'STATE_QUANTITY_CONFLICT', assetId: position.assetId });
    const alignmentDate = alignment.status === 'confirmed' && isCalendarDate(alignment.value) ? alignment.value : null;
    const nextConditions = [];
    if (currentState === 'unverified') nextConditions.push('현재 보유 상태 확인');
    const signalRows = assetSignals.map(signal => {
      const matches = assetExecutions.filter(item => item.status === 'confirmed' && linked(item, signal));
      const completed = matches.filter(item => ['executed', 'reported_executed'].includes(item.outcome));
      const pending = matches.some(item => ['submitted', 'unknown'].includes(item.outcome));
      let disposition;
      if (completed.length) disposition = 'already_executed';
      else if (pending) disposition = 'pending_verification';
      else if (signal.status !== 'confirmed' || !signal.id) disposition = 'unverified';
      else if (signal.kind === 'take_profit') disposition = 'needs_review';
      else disposition = 'informational';
      return {
        id: signal.id, kind: signal.kind, cycleId: signal.cycleId, stage: signal.stage,
        status: signal.status, occurredAt: signal.occurredAt, evaluationBasis: signal.evaluationBasis,
        disposition, orderQuantity: null,
        executionIds: completed.map(item => item.id).filter(Boolean),
        executions: completed.map(item => ({
          id: item.id, quantity: quantity(item.quantity) ? item.quantity : null,
          occurredAt: item.occurredAt, sourceKind: item.sourceKind, sourceRef: item.sourceRef,
        })),
        sourceRef: signal.sourceRef,
      };
    });
    const active = signalRows.filter(item => item.disposition === 'needs_review');
    const pending = signalRows.some(item => item.disposition === 'pending_verification');
    const done = signalRows.some(item => item.disposition === 'already_executed');
    const unlinked = assetExecutions.some(item => item.status === 'confirmed' && item.kind === 'sell' &&
      ['executed', 'reported_executed', 'submitted', 'unknown'].includes(item.outcome) &&
      !assetSignals.some(signal => linked(item, signal)));
    if (pending || unlinked) nextConditions.push('이전 매도 실행 결과·신호 연결 확인');
    if (active.length && remainingQuantity === null) nextConditions.push('현재 잔여 수량 확인');
    if (active.length && remainingQuantity === 0) nextConditions.push('현재 보유 상태와 잔여 수량 대조');
    if (active.some(item => !item.cycleId || !item.stage)) nextConditions.push('현재 사이클·익절 단계 확인');
    if (active.some(item => !['intraday', 'close'].includes(item.evaluationBasis))) nextConditions.push('신호의 장중·종가 판정 기준 확인');
    if (active.length && (rule.status !== 'confirmed' || !rule.value?.ruleId || active.some(item =>
      assetSignals.find(signal => signal.id === item.id)?.ruleId !== rule.value.ruleId))) {
      nextConditions.push('최신 확정 매매 규칙 연결');
    }
    let action = 'no_confirmed_signal';
    let todayAction = '확인된 신호 자료 없음';
    let reason = '현재 제공된 근거만으로 새로운 매매 행동을 확정할 수 없습니다.';
    if (pending || unlinked) {
      action = 'verify_execution'; todayAction = '기존 매도 결과 확인';
      reason = '실행 여부나 연결된 신호를 확인한 뒤 중복 매도를 막습니다.';
    } else if (active.length) {
      action = currentState === 'unverified' ? 'verify_position' : 'review_signal';
      todayAction = nextConditions.length ? '익절 신호·부족한 정보 확인' : '확인된 익절 신호 검토';
      reason = '확인된 신호와 실제 매도 실행을 분리하며 주문 수량을 새로 계산하지 않습니다.';
    } else if (done) {
      action = 'no_repeat'; todayAction = '같은 익절 재지시 없음';
      reason = '연결된 매도 실행이 확인된 신호입니다.';
    }
    const capacity = calculateInvestmentCapacity({
      assetType: position.assetType, cumulativeInvested: asRecord(invested), cumulativeBasis: asRecord(basis),
      valuation: position.valuationRecords, saleProceeds: position.saleProceedsRecords, rules, sourceScope,
    });
    rows.push({
      assetId: position.assetId, name: typeof position.name === 'string' ? position.name : position.assetId,
      assetType: position.assetType ?? null, currentState, currentStatus: currentState === 'unverified' ? 'unverified' : 'confirmed',
      action, todayAction, reason, nextConditions: [...new Set(nextConditions)],
      remainingQuantity, alignmentDate,
      quantityAsOf: heldQuantity.asOf, alignmentAsOf: alignment.asOf,
      positionAsOf: state.asOf, positionReceivedAt: state.receivedAt,
      positionOccurredAt: state.occurredAt,
      signals: signalRows, capacity,
      sourceRefs: [...new Set([state, heldQuantity, alignment, invested, basis].flatMap(item => item.sourceRefs)
        .concat(assetSignals.map(item => item.sourceRef), assetExecutions.map(item => item.sourceRef), capacity.sourceRefs).filter(Boolean))],
    });
  }
  return {
    rows, excluded, omittedSourceCount, issues,
    sourceRefs: [...new Set(rows.flatMap(item => item.sourceRefs))],
    executionEnabled: false,
  };
}
