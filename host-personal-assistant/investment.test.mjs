import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTropicalBriefing, calculateInvestmentCapacity } from './investment.mjs';

const evidence = (id, value, extra = {}) => ({
  id, value, status: 'confirmed', sourceKind: 'user', sourceRef: `fixture:${id}`, ...extra,
});
const position = (extra = {}) => ({
  assetId: 'SYNTHETIC-A', name: '가상 종목 A', assetType: 'stock',
  stateRecords: [evidence('state', 'open')], ...extra,
});
const signal = (extra = {}) => ({
  id: 'signal-a', assetId: 'SYNTHETIC-A', kind: 'take_profit', cycleId: 'cycle-a', stage: 'stage-a',
  ruleId: 'synthetic-rule', evaluationBasis: 'close', sourceRef: 'fixture:signal',
  status: 'confirmed', sourceKind: 'verified', ...extra,
});
const execution = (extra = {}) => ({
  id: 'execution-a', assetId: 'SYNTHETIC-A', kind: 'sell', signalId: 'signal-a',
  outcome: 'reported_executed', sourceRef: 'fixture:execution', status: 'confirmed', sourceKind: 'user', ...extra,
});
const rule = evidence('rules', { perAssetCapWon: 1000, cumulativeBasis: 'synthetic-gross-contributions', ruleId: 'synthetic-rule' });

test('confirmed closure removes the holding without inventing a sale date or current quantity', () => {
  const result = buildTropicalBriefing({ positions: [position({
    stateRecords: [evidence('old', 'open', { asOf: '2031-01-01' }),
      evidence('closure', 'closed', { receivedAt: '2031-02-01', supersedes: ['old'] })],
    quantityRecords: [evidence('past-quantity', 20, { asOf: '2031-01-01' })],
  })], signals: [signal()] });
  assert.deepEqual(result.rows, []);
  assert.deepEqual(result.excluded, [{ assetId: 'SYNTHETIC-A', reason: 'CONFIRMED_CLOSED' }]);
  assert.doesNotMatch(JSON.stringify(result), /2031-02-01|past-quantity|가상 종목 A/);
  assert.equal(result.executionEnabled, false);
});

test('an explicit new purchase state can supersede closure, preserving unknown quantities', () => {
  const result = buildTropicalBriefing({ positions: [position({ stateRecords: [
    evidence('closed', 'closed'), evidence('new-purchase', 'open', { supersedes: ['closed'] }),
  ] })] });
  assert.equal(result.rows[0].currentState, 'open');
  assert.equal(result.rows[0].remainingQuantity, null);
  assert.equal(result.rows[0].alignmentDate, null);
  assert.equal(result.rows[0].positionOccurredAt, null);
});

test('duplicate receipts suppress the same signal once without subtracting holdings again', () => {
  const held = position({ quantityRecords: [evidence('quantity', 15)] });
  const result = buildTropicalBriefing({
    positions: [held], signals: [signal(), signal()],
    executions: [execution({ quantity: 5 }), execution({ quantity: 5 })],
  });
  const row = result.rows[0];
  assert.equal(row.action, 'no_repeat');
  assert.equal(row.remainingQuantity, 15);
  assert.equal(row.signals.length, 1);
  assert.deepEqual(row.signals[0].executionIds, ['execution-a']);
  assert.equal(row.signals[0].executions[0].occurredAt, null);
  assert.equal(row.signals[0].orderQuantity, null);
});

test('same cycle-stage executions suppress regenerated signal IDs but do not block a new cycle forever', () => {
  const completed = execution({ signalId: 'previous-signal', cycleId: 'cycle-a', stage: 'stage-a' });
  const first = buildTropicalBriefing({ positions: [position()], signals: [signal()], executions: [completed] });
  assert.equal(first.rows[0].action, 'no_repeat');
  const second = buildTropicalBriefing({ positions: [position()], signals: [signal(), signal({ id: 'new-cycle', cycleId: 'cycle-b' })], executions: [completed] });
  assert.equal(second.rows[0].signals.find(item => item.id === 'new-cycle').disposition, 'needs_review');
});

test('unknown execution outcomes require receipt verification before any repeat signal', () => {
  const result = buildTropicalBriefing({ positions: [position()], signals: [signal()], executions: [execution({ outcome: 'unknown' })] });
  assert.equal(result.rows[0].action, 'verify_execution');
  assert.equal(result.rows[0].signals[0].disposition, 'pending_verification');
  assert.equal(result.rows[0].signals[0].orderQuantity, null);
});

test('an unlinked historical execution does not fabricate the next stage or remaining shares', () => {
  const result = buildTropicalBriefing({ positions: [position()], executions: [execution({ signalId: null })] });
  assert.equal(result.rows[0].action, 'verify_execution');
  assert.equal(result.rows[0].remainingQuantity, null);
  assert.match(result.rows[0].nextConditions.join(' '), /신호 연결/);
});

test('a user-confirmed sale with no ledger ID or transaction date still prevents a repeat instruction', () => {
  const result = buildTropicalBriefing({ positions: [position()], signals: [signal()], executions: [execution({ id: null })] });
  assert.equal(result.rows[0].action, 'no_repeat');
  assert.deepEqual(result.rows[0].signals[0].executionIds, []);
  assert.equal(result.rows[0].signals[0].executions[0].id, null);
  assert.equal(result.rows[0].signals[0].executions[0].occurredAt, null);
  const unlinked = buildTropicalBriefing({ positions: [position()], signals: [signal()], executions: [execution({ id: null, signalId: null })] });
  assert.equal(unlinked.rows[0].action, 'verify_execution');
});

test('different reporting dates remain attached to each field instead of becoming one snapshot', () => {
  const result = buildTropicalBriefing({ positions: [position({
    stateRecords: [evidence('state', 'open', { asOf: '2031-02-15' })],
    quantityRecords: [evidence('quantity', 15, { asOf: '2031-02-03' })],
    alignmentDateRecords: [evidence('alignment', '2031-01-20', { asOf: '2031-01-21' })],
    cumulativeInvestedRecords: [evidence('invested', 800, { asOf: '2031-02-02' })],
    cumulativeBasisRecords: [evidence('basis', 'synthetic-gross-contributions')],
  })], rules: rule });
  const row = result.rows[0];
  assert.equal(row.positionAsOf, '2031-02-15');
  assert.equal(row.quantityAsOf, '2031-02-03');
  assert.equal(row.alignmentAsOf, '2031-01-21');
  assert.equal(row.capacity.cumulativeInvestmentAsOf, '2031-02-02');
});

test('missing quantity and rules remain review conditions instead of legacy percentage defaults', () => {
  const result = buildTropicalBriefing({ positions: [position()], signals: [signal({ evaluationBasis: null })] });
  const row = result.rows[0];
  assert.equal(row.remainingQuantity, null);
  assert.equal(row.signals[0].orderQuantity, null);
  assert.match(row.nextConditions.join(' '), /잔여 수량/);
  assert.match(row.nextConditions.join(' '), /매매 규칙/);
  assert.match(row.nextConditions.join(' '), /장중·종가/);
  assert.equal(row.capacity.limitWon, null);
});

test('valuation and sale proceeds never substitute for cumulative investment', () => {
  const result = calculateInvestmentCapacity({
    assetType: 'stock', valuation: evidence('valuation', 700), saleProceeds: evidence('proceeds', 300), rules: rule,
  });
  assert.equal(result.limitWon, 1000);
  assert.equal(result.cumulativeInvestedWon, null);
  assert.equal(result.remainingCapacityWon, null);
  assert.equal(result.valuationWon, 700);
  assert.equal(result.saleProceedsWon, 300);
  assert.equal(result.immediateBuyAmountWon, null);
});

test('stock and ETF capacity use the injected cap and exact confirmed cumulative basis', () => {
  for (const assetType of ['stock', 'etf']) {
    const result = calculateInvestmentCapacity({
      assetType, cumulativeInvested: evidence('invested', 800),
      cumulativeBasis: evidence('basis', 'synthetic-gross-contributions'),
      saleProceeds: evidence('proceeds', 500), rules: rule,
    });
    assert.equal(result.remainingCapacityWon, 200);
    assert.equal(result.excessWon, 0);
    assert.equal(result.immediateBuyAmountWon, null);
  }
  const mismatch = calculateInvestmentCapacity({
    assetType: 'etf', cumulativeInvested: evidence('invested', 800),
    cumulativeBasis: evidence('basis', 'synthetic-net-cost'), rules: rule,
  });
  assert.equal(mismatch.remainingCapacityWon, null);
  assert.ok(mismatch.reasons.includes('CUMULATIVE_BASIS_MISMATCH'));
});

test('closed and unverified out-of-scope assets do not leak through broad result metadata', () => {
  const scope = { mode: 'current_only', sourceRefs: ['fixture:state'] };
  const result = buildTropicalBriefing({
    positions: [position(), position({ assetId: 'PRIVATE-OLD-ASSET', name: 'private old name', stateRecords: [evidence('old-private', 'closed')] }),
      position({ assetId: 'PRIVATE-UNKNOWN-ASSET', name: 'private unknown name', stateRecords: [evidence('unknown-private', null)] })],
    signals: [signal({ assetId: 'PRIVATE-OLD-ASSET', sourceRef: 'fixture:old-private' })],
    sourceScope: scope,
  });
  assert.equal(result.rows.length, 1);
  assert.equal(result.omittedSourceCount, 2);
  assert.deepEqual(result.excluded, []);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE-|private old|private unknown|old-private|unknown-private/);
});

test('contradictory same-source position evidence and reused signal IDs cannot authorize an action', () => {
  const result = buildTropicalBriefing({ positions: [position({
    stateRecords: [evidence('closed', 'closed', { sourceRef: 'fixture:conflict' })],
    quantityRecords: [evidence('quantity', 10, { sourceRef: 'fixture:conflict' })],
  })], signals: [signal(), signal({ stage: 'different-stage' })] });
  assert.equal(result.rows[0].currentState, 'unverified');
  assert.equal(result.rows[0].signals[0].status, 'unverified');
  assert.equal(result.rows[0].signals[0].orderQuantity, null);
  assert.ok(result.issues.some(item => item.code === 'STATE_QUANTITY_CONFLICT'));
  assert.ok(result.issues.some(item => item.code === 'EVENT_ID_CONFLICT'));
});
