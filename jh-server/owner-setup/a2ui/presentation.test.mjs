import test from 'node:test';
import assert from 'node:assert/strict';
import {formatMetric, formatComparison, comparisonBasisLabel} from './presentation.mjs';
import {buildRevenueModel} from './revenue-model.mjs';
import {getRevenueWidgetHtml, revenueText} from './bridge.mjs';
import {formatMetric as renderMetric, formatComparison as renderComparison,
  textFallback, ingestResult} from './renderer.js';
import {buildRevenueSurface} from './surface.mjs';

// Synthetic aggregate data; no live clinic or financial records.
function modelFixture(priorAmount = 30000000) {
  const scope = {clinicRef: 'presentation-fixture', basisRef: 'synthetic-gross'};
  return buildRevenueModel({taskId: 'presentation-fixture', sourceRevision: 'fixture-v1', asOf: '2026-12-09',
    ...scope, selectedPeriod: '2026-12', periods: [{id: '2026-12', label: '이번 달', kind: 'current', calendar: {
      date: '2026-12-09', through: '2026-12-08', ...scope, currency: 'KRW',
      cumulativeRevenue: 10000001, sourceRef: 'https://example.test/fixture/current', closures: [],
      ownerDays: {confirmed: true, date: '2026-12-09', actualWorkdays: 6, totalWorkdays: 22,
        sourceRef: 'https://example.test/fixture/workdays'},
      priorYearLookup: {status: 'read', ...scope, records: [{month: '2025-12', ...scope,
        kind: 'final_month_total', currency: 'KRW', amount: priorAmount,
        sourceRef: 'https://example.test/fixture/prior'}]}
    }}]});
}

test('display formats positive, negative, zero and unavailable values once with shared precision', () => {
  const examples = [
    [12000000.49, 'KRW', '12,000,000원'],
    [12000000.5, 'KRW', '12,000,001원'],
    [-12000000.5, 'KRW', '-12,000,001원'],
    [-0.1, 'KRW', '0원'],
    [0, 'KRW', '0원'],
    [6, 'days', '6일'],
    [10.126, 'percent', '+10.13%'],
    [-10.126, 'percent', '-10.13%'],
    [0, 'percent', '0%'],
    [-0, 'percent', '0%'],
    [-0.001, 'percent', '0%'],
    [null, 'KRW', '자료 없음']
  ];
  for (const [value, unit, expected] of examples) {
    const metric = {value, unit, kind: value === null ? 'unavailable' : 'actual'};
    assert.equal(formatMetric(metric), expected);
    assert.equal(renderMetric(metric), expected);
  }
  assert.equal(formatMetric({value: 0, unit: 'KRW', kind: 'unavailable'}), '자료 없음');
  assert.equal(formatMetric, renderMetric, 'renderer imports the shared formatter');
  assert.equal(formatComparison, renderComparison, 'renderer imports the shared comparison');
});

test('text, widget fallback and comparison use identical percentages, estimates and source references', () => {
  for (const priorAmount of [30000000, 50000000, 0]) {
    const model = modelFixture(priorAmount), original = structuredClone(model);
    const state = ingestResult(null, {model, a2ui: [buildRevenueSurface(model)]});
    const response = revenueText(model), fallback = textFallback(state), selected = state.dataModel.selected;
    for (const metric of selected.metrics) {
      const line = metric.label + ': ' + formatMetric(metric) + (metric.kind === 'estimate' ? ' (추정)' : '');
      assert.ok(response.includes(line), line);
      assert.ok(fallback.includes(line), line);
    }
    const comparison = formatComparison(selected.comparison);
    assert.ok(response.includes(comparison));
    assert.ok(fallback.includes(comparison));
    const basis = comparisonBasisLabel(selected.comparison.basis);
    assert.ok(response.includes(basis));
    assert.ok(fallback.includes(basis));
    for (const source of selected.sources) {
      assert.ok(response.includes(source.ref));
      assert.ok(fallback.includes(source.ref));
    }
    assert.deepEqual(model, original, 'formatting never changes the calculator values');
  }
});

test('workday uncertainty keeps missing values and notes visible without zero substitution', () => {
  const input = {taskId: 'missing-days', sourceRevision: 'fixture-v1', asOf: '2026-12-09',
    clinicRef: 'fixture', basisRef: 'gross', selectedPeriod: '2026-12', periods: [{id: '2026-12', kind: 'current', calendar: {
      date: '2026-12-09', through: '2026-12-08', clinicRef: 'fixture', basisRef: 'gross',
      cumulativeRevenue: 0, sourceRef: 'fixture:verified-zero', closures: []
    }}]};
  const model = buildRevenueModel(input), period = model.periods[0];
  const state = ingestResult(null, {model, a2ui: []});
  assert.equal(period.status, 'workdays_required');
  for (const output of [revenueText(model), textFallback(state, '화면 오류')]) {
    assert.ok(output.includes('전일까지 누적 매출: 0원'));
    assert.ok(output.includes('경과 진료일: 자료 없음'));
    assert.ok(output.includes('월 예상 매출: 자료 없음'));
    assert.ok(output.includes('fixture:verified-zero'));
    assert.ok(output.includes(period.notes.find(note => note.includes('진료일이 필요'))));
  }
});

test('served widget bundles the shared formatter without relative module requests', async () => {
  const html = getRevenueWidgetHtml();
  const matches = [...html.matchAll(/<script type="module">([\s\S]*?)<\/script>/g)];
  assert.equal(matches.length, 1);
  const source = matches[0][1];
  assert.doesNotMatch(source, /^\s*import\s|^\s*export\s*\{[^}]*\}\s*from\s/m);
  assert.equal((source.match(/function formatMetric\(/g) || []).length, 1);
  assert.equal((source.match(/function formatComparison\(/g) || []).length, 1);
  const widget = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  const model = modelFixture(), payload = {model, a2ui: [buildRevenueSurface(model)]};
  const embedded = widget.textFallback(widget.ingestResult(null, payload));
  const direct = textFallback(ingestResult(null, payload));
  assert.equal(embedded, direct);
  assert.ok(embedded.includes('+22.22%'));
});
