import test from 'node:test';
import assert from 'node:assert/strict';
import {buildTropicalModel} from './model.mjs';
import {tropicalFixture} from './fixtures.mjs';
import {formatTropicalMetric, tropicalText} from './presentation.mjs';

// Four synthetic instruments only. No prices, holdings or executions are fetched.
const bindingKey = 'a'.repeat(64);
const build = request => buildTropicalModel(request, {bindingKey});
const row = (model, id) => model.instruments.find(instrument => instrument.id === id);
const editB = mutation => { const request = tropicalFixture(); mutation(request.instruments[1], request); return request; };
function rejects(mutation, code) {
  assert.throws(() => build(editB(mutation)), error => error.code === 'A2UI_TROPICAL_' + code);
}

test('new alignment, partial owner report, completed broker evidence and unknown remain separate', () => {
  const request = tropicalFixture(), before = structuredClone(request), model = build(request);
  assert.equal(model.schema, 'jh.a2ui.tropical.v1');
  assert.equal(model.readOnly, true); assert.equal(model.ordersEnabled, false);
  assert.equal(row(model, 'A').alignment.status, 'new_alignment');
  assert.equal(row(model, 'A').alignment.formedOn, request.asOf);
  assert.equal(row(model, 'B').profit.status, 'signal');
  assert.equal(row(model, 'B').profit.theoreticalQuantity, '15');
  assert.equal(row(model, 'B').execution.status, 'owner_reported');
  assert.equal(row(model, 'B').execution.events[0].quantity, '10');
  assert.equal(row(model, 'C').profit.status, 'completed');
  assert.equal(row(model, 'C').execution.status, 'broker_verified');
  assert.match(row(model, 'C').profit.label, /해당 기준일 추가 익절 신호 없음/);
  assert.doesNotMatch(row(model, 'C').profit.label, /오늘/);
  const unknown = row(model, 'D');
  assert.equal(unknown.alignment.status, 'unverified'); assert.equal(unknown.profit.status, 'unverified');
  assert.equal(unknown.execution.status, 'unknown'); assert.equal(unknown.quote.value, null);
  assert.equal(unknown.profit.theoreticalQuantity, null); assert.deepEqual(unknown.series, []);
  assert.equal(unknown.metrics.find(metric => metric.id === 'sma10').value, null);
  assert.equal(model.instruments.every(instrument => instrument.metrics.length === 9), true);
  assert.deepEqual(request, before);
});

test('selection changes no source result or revision and another authenticated conversation has another task', () => {
  const request = tropicalFixture(), initial = build(request); request.selectedInstrumentId = 'C';
  const selected = build(request);
  assert.deepEqual(selected.instruments, initial.instruments);
  assert.equal(selected.sourceRevision, initial.sourceRevision); assert.equal(selected.taskId, initial.taskId);
  const other = buildTropicalModel(request, {bindingKey: 'b'.repeat(64)});
  assert.notEqual(other.taskId, selected.taskId); assert.equal(other.sourceRevision, selected.sourceRevision);
  request.selectedInstrumentId = 'not-supplied';
  assert.throws(() => build(request), error => error.code === 'A2UI_TROPICAL_SELECTION_INVALID');
  assert.throws(() => buildTropicalModel(tropicalFixture(), {bindingKey: 'caller-id'}),
    error => error.code === 'A2UI_TROPICAL_BINDING_REQUIRED');
});

test('candidate, missing evidence, incomplete MAs and an unrelated quote source cannot receive confirmed colors', () => {
  for (const change of [
    instrument => { instrument.analysis.result.status = 'candidate_only'; },
    instrument => { instrument.sources = []; },
    instrument => { instrument.marketEvidence.verified = false; },
    instrument => { instrument.marketEvidence.session = 'after_hours'; },
    instrument => { delete instrument.analysis.result.averages['200']; },
    instrument => {
      const other = {...instrument.sources[0], ref: instrument.sources[0].ref + '/separate-quote'};
      instrument.sources.push(other); instrument.quote.sourceRef = other.ref;
    }
  ]) {
    const instrument = row(build(editB(change)), 'B');
    assert.equal(instrument.alignment.status, 'unverified');
    assert.equal(instrument.profit.status, 'unverified');
    assert.doesNotMatch(tropicalText({...build(editB(change)), selectedInstrumentId: 'B'}), /🔵|🔴/);
  }
});

test('forming dates are explicit and new crosses require same-day signal evidence while pending signals can be older', () => {
  const noCycle = row(build(editB(instrument => { delete instrument.cycle; })), 'B');
  assert.equal(noCycle.alignment.status, 'aligned');
  assert.equal(noCycle.alignment.formedOn, null);
  const oldSignal = editB(instrument => { instrument.signalEvidence[0].date = '2026-12-08'; });
  assert.equal(row(build(oldSignal), 'B').profit.status, 'unverified');
  oldSignal.instruments[1].analysis.result.down_crosses = [];
  assert.equal(row(build(oldSignal), 'B').profit.status, 'signal');
  assert.equal(row(build(oldSignal), 'B').profit.signalDate, '2026-12-08');
});

test('different instruments, future dates, source kind and cross-cycle records are rejected', () => {
  rejects(instrument => { instrument.analysis.instrumentId = 'A'; }, 'SCOPE_MISMATCH');
  rejects((instrument, request) => { instrument.quote.sourceRef = request.instruments[0].sources[0].ref; }, 'SCOPE_MISMATCH');
  rejects(instrument => { instrument.sources[0].asOf = '2026-12-10'; }, 'DATE_MISMATCH');
  rejects(instrument => { instrument.analysis.result.previous_date = '2026-12-09'; }, 'DATE_MISMATCH');
  rejects(instrument => { instrument.signalEvidence[0].date = '2026-11-09'; }, 'CYCLE_MISMATCH');
  rejects(instrument => { instrument.executions[0].cycleFormedOn = '2026-11-11'; }, 'CYCLE_MISMATCH');
  rejects(instrument => { instrument.executions[0].sourceRef = instrument.sources[1].ref; }, 'SOURCE_MISMATCH');
  rejects(instrument => { instrument.sources[0].ref = 'https://example.invalid/?api_key=synthetic'; }, 'SOURCE_INVALID');
});

test('completed or contradictory stage data never produces another current sell warning', () => {
  rejects(instrument => { instrument.analysis.result.new_alignment = true; instrument.analysis.result.aligned = false; }, 'ALIGNMENT_CONFLICT');
  rejects(instrument => { instrument.profitCalculation.result.stages = [150]; }, 'STAGE_INVALID');
  rejects(instrument => { instrument.cycle.completed = [5]; }, 'COMPLETION_CONFLICT');
  rejects(instrument => { instrument.profitCalculation.result.whole_share_quantity = 16; }, 'ROUNDING_CONFLICT');
  rejects(instrument => { instrument.profitCalculation.result.theoretical_quantity = '100'; instrument.profitCalculation.result.whole_share_quantity = 100; }, 'CYCLE_QUANTITY_CONFLICT');
  rejects(instrument => { instrument.executions[0].state = 'unfilled'; }, 'EXECUTION_CONFLICT');
  const request = tropicalFixture(), completed = request.instruments[2];
  Object.assign(completed.profitCalculation.result, {stages: [5], theoretical_quantity: '25', whole_share_quantity: 25});
  assert.throws(() => build(request), error => error.code === 'A2UI_TROPICAL_COMPLETION_CONFLICT');
});

test('execution evidence is not inferred from a signal and duplicate reports are not counted twice', () => {
  const missingEvidence = row(build(editB(instrument => {
    instrument.sources = instrument.sources.filter(source => source.kind !== 'execution');
  })), 'B');
  assert.equal(missingEvidence.profit.status, 'signal');
  assert.equal(missingEvidence.execution.status, 'unknown'); assert.deepEqual(missingEvidence.execution.events, []);
  const repeated = row(build(editB(instrument => { instrument.executions.push(structuredClone(instrument.executions[0])); })), 'B');
  assert.equal(repeated.execution.events.length, 1); assert.equal(repeated.execution.events[0].quantity, '10');
  rejects(instrument => { instrument.executions.push({...instrument.executions[0], quantity: '11'}); }, 'EXECUTION_CONFLICT');
});

test('exact fractions survive display rounding and no integer execution quantity is invented', () => {
  const request = editB(instrument => {
    Object.assign(instrument.cycle, {base_quantity: '195', remaining_quantity: '195', filled: {}});
    instrument.executions = [];
    Object.assign(instrument.profitCalculation.result,
      {theoretical_quantity: '195/4', whole_share_quantity: null, requires_rounding_policy: true});
  });
  const model = build(request), selected = row(model, 'B');
  assert.equal(selected.profit.theoreticalQuantity, '195/4'); assert.equal(selected.profit.wholeShareQuantity, null);
  assert.equal(formatTropicalMetric(selected.metrics.find(metric => metric.id === 'theoreticalQuantity')), '195/4주 (계산상)');
  const fractionMetric = row(model, 'D').metrics.find(metric => metric.id === 'sma5');
  assert.equal(fractionMetric.value, '100/3');
  assert.equal(formatTropicalMetric(fractionMetric), '약 33.33원 (원값 100/3원)');
  const formatted = tropicalText(model, {includeSources: false});
  assert.ok(formatted.indexOf('🔴') < formatted.indexOf('🔵'));
  assert.doesNotMatch(formatted, /https:\/\/example\.invalid/);
  const whole = editB(instrument => { instrument.profitCalculation.result.whole_share_quantity = '30/2'; });
  assert.equal(row(build(whole), 'B').profit.wholeShareQuantity, '15');
});

test('charts contain only supplied, dated, sourced closes and conflicting last prices are rejected', () => {
  const request = tropicalFixture(), model = build(request);
  assert.deepEqual(row(model, 'B').series.map(point => point.date), request.instruments[1].series.map(point => point.date));
  assert.equal(row(model, 'B').series.length, 3);
  rejects(instrument => { instrument.series[2].close = '120001'; }, 'PRICE_CONFLICT');
  rejects(instrument => { instrument.series[2].date = '2026-12-08'; }, 'SERIES_DATE_INVALID');
  rejects(instrument => { instrument.series[2].date = '2026-12-10'; }, 'DATE_MISMATCH');
  const absent = row(build(editB(instrument => { delete instrument.series; })), 'B');
  assert.deepEqual(absent.series, []);
});
