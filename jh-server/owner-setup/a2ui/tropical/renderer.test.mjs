import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildTropicalModel} from './model.mjs';
import {tropicalFixture} from './fixtures.mjs';
import {formatTropicalMetric} from './presentation.mjs';
import {buildTropicalSurface} from './surface.mjs';
import {CATALOG_ID, RENDERER_VERSION, ingestResult, selectInstrument, selectionSnapshot, signalClass, textFallback,
  validateSurface, validateTropicalModel, resolveBinding} from './renderer.js';

const payload = () => {
  const model = buildTropicalModel(tropicalFixture(), {bindingKey: 'a'.repeat(64)});
  return {structuredContent: {model, a2ui: [buildTropicalSurface(model)]}};
};

test('actual normalized fixture builds only the pinned tropical catalog and exact supplied data', () => {
  const result = payload(), state = ingestResult(null, result);
  assert.equal(state.surfaceError, null);
  assert.equal(state.selectedInstrumentId, 'B');
  assert.equal(state.surface.catalogId, CATALOG_ID);
  assert.deepEqual(state.dataModel.selected, result.structuredContent.model.instruments.find(instrument => instrument.id === 'B'));
  const catalog = JSON.parse(readFileSync(new URL('./catalog.json', import.meta.url), 'utf8'));
  assert.equal(catalog.catalogId, CATALOG_ID);
  assert.deepEqual(catalog.functions, {});
  assert(state.surface.components.every(component => Object.hasOwn(catalog.components, component.component)));
  assert.notEqual(buildTropicalSurface(state.model).createSurface.surfaceId, state.surface.surfaceId);
  assert.deepEqual(state.surface.components[0].children,
    ['title', 'instruments', 'instrument_title', 'as_of', 'table', 'signals', 'chart', 'sources', 'notes']);
  assert(!state.surface.components.some(component => ['Card', 'TropicalCard'].includes(component.component)));
  const protocol = JSON.parse(readFileSync(new URL('./protocol.json', import.meta.url), 'utf8'));
  assert.equal(protocol.rendererVersion, RENDERER_VERSION);
  assert.equal(catalog.metadata.extensions.jh_rendererVersion, RENDERER_VERSION);
  assert.equal(protocol.resourceUri, 'ui://jh-a2ui/tropical-v0.1.1-native-1.html');
  assert.deepEqual(protocol.resourceAliases, ['ui://jh-a2ui/tropical-v0.1.0.html']);
  assert.equal(protocol.theme, 'native-1');
});

test('selection, recovery and replay are bound to task, revision and explicit new surface choice', () => {
  const result = payload(), original = ingestResult(null, result), selected = selectInstrument(original, 'C');
  assert.equal(original.selectedInstrumentId, 'B');
  assert.deepEqual(Object.keys(selectionSnapshot(selected)).sort(), ['selectedInstrumentId', 'sourceRevision', 'taskId']);
  assert.equal(ingestResult(null, result, selectionSnapshot(selected)).selectedInstrumentId, 'C');
  assert.equal(ingestResult(selected, result).selectedInstrumentId, 'C');
  for (const key of ['taskId', 'sourceRevision']) {
    const stored = {...selectionSnapshot(selected), [key]: 'foreign'};
    assert.equal(ingestResult(null, result, stored).selectedInstrumentId, 'B');
    const other = structuredClone(result); other.structuredContent.model[key] = 'foreign';
    assert.throws(() => ingestResult(selected, other), /MODEL_SCOPE_MISMATCH/);
    assert.throws(() => selectInstrument(selected, 'A', stored), /SELECTION_SCOPE_MISMATCH/);
  }
  const next = structuredClone(result); next.structuredContent.a2ui = [buildTropicalSurface(next.structuredContent.model)];
  assert.equal(ingestResult(selected, next).selectedInstrumentId, 'B');
  assert.throws(() => selectInstrument(selected, 'unknown'), /UNKNOWN_INSTRUMENT/);
});

test('current signals, completed signals, execution evidence and unknowns stay independent', () => {
  const state = ingestResult(null, payload()), byId = Object.fromEntries(state.model.instruments.map(instrument => [instrument.id, instrument]));
  assert.equal(signalClass('alignment', byId.A.alignment.status), 'jh-signal-aligned');
  assert.equal(byId.A.profit.status, 'none');
  assert.equal(signalClass('profit', byId.A.profit.status), 'jh-signal-neutral');
  assert.equal(byId.B.profit.status, 'signal');
  assert.equal(signalClass('profit', byId.B.profit.status), 'jh-signal-take-profit');
  assert.equal(byId.B.execution.status, 'owner_reported');
  assert.equal(byId.C.profit.status, 'completed');
  assert.equal(signalClass('profit', byId.C.profit.status), 'jh-signal-neutral');
  assert.equal(byId.C.execution.status, 'broker_verified');
  assert.equal(signalClass('execution', 'broker_verified'), 'jh-signal-neutral');
  assert.equal(signalClass('alignment', 'not_aligned'), 'jh-signal-neutral');
  assert.equal(byId.D.quote.value, null); assert.deepEqual(byId.D.series, []);
  assert.equal(byId.D.alignment.status, 'unverified'); assert.equal(byId.D.profit.status, 'unverified');
  assert.equal(byId.D.execution.status, 'unknown');
  assert.notEqual(formatTropicalMetric({value: '0', unit: 'shares', kind: 'theoretical'}), formatTropicalMetric({value: null, unit: 'shares', kind: 'unavailable'}));
  assert.match(formatTropicalMetric({value: '100/3', unit: 'shares', kind: 'theoretical'}), /100\/3/);
});

test('catalog fallback keeps the selected instrument, exact fractional values and its own sources', () => {
  const result = payload(); result.structuredContent.a2ui[0].createSurface.catalogId = 'unsupported';
  const state = selectInstrument(ingestResult(null, result), 'C');
  assert.equal(state.surfaceError, 'UNSUPPORTED_CATALOG');
  const text = textFallback(state);
  assert.match(text, /가상 C/);
  for (const source of state.dataModel.selected.sources) assert(text.includes(source.ref));
  const withoutSourceText = textFallback(state, '', {includeSources: false});
  for (const source of state.dataModel.selected.sources) assert(!withoutSourceText.includes(source.ref));
  assert.match(withoutSourceText, /실행|체결/);
});

test('surface and model reject unknown schema, divergent source values, executable components and stale actions', () => {
  const {model, a2ui} = payload().structuredContent;
  for (const mutate of [
    value => {value.createSurface.dataModel.selected.quote.value = '999';},
    value => {value.createSurface.components[0].children.push('root');},
    value => {value.createSurface.components[1].component = 'WebView';},
    value => {value.createSurface.components.find(component => component.component === 'Button').action.event.name = 'place_order';},
    value => {value.createSurface.components.find(component => component.component === 'Button').action.event.context.sourceRevision = 'old';},
    value => {value.createSurface.sendDataModel = true;},
  ]) {
    const changed = structuredClone(a2ui[0]); mutate(changed); assert.throws(() => validateSurface(changed, model));
  }
  for (const mutate of [
    value => {value.ordersEnabled = true;},
    value => {value.instruments[0].metrics[0].unit = 'USD';},
    value => {value.instruments[0].quote.value = 123;},
    value => {value.instruments[0].metrics[0].value = '-1';},
    value => {value.instruments[0].profit.wholeShareQuantity = '1/2';},
    value => {value.instruments[0].execution.events = [{state: 'completed'}];},
  ]) {
    const changed = structuredClone(model); mutate(changed); assert.throws(() => validateTropicalModel(changed));
  }
  assert.equal(resolveBinding({'@path': '/zero'}, {zero: 0}), 0);
  for (const pointer of ['/constructor/name', '/__proto__', '/missing', '/a~2b'])
    assert.throws(() => resolveBinding({'@path': pointer}, {}));
});
