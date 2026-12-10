/** Synthetic loopback DOM checks. Successful runs write JSON only, no pictures. */
import assert from 'node:assert/strict';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright';
import {startHarness} from './server.mjs';
import {formatTropicalMetric} from '../tropical/presentation.mjs';

const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--output')) throw Error('Usage: node browser-check/tropical-run.mjs [--output DIRECTORY]');
const output = path.resolve(args[1] || 'artifacts/jh-a2ui-browser/tropical');
mkdirSync(output, {recursive: true});
const report = {schema: 'JH_A2UI_TROPICAL_SYNTHETIC_BROWSER_V1', startedAt: new Date().toISOString(),
  synthetic: true, realFinancialData: false, chatgptAcceptance: 'not_run', phoneAcceptance: 'not_run',
  productionChanged: false, externalNetworkRequests: 0, hostToolCalls: 0,
  theme: 'native-1', screenshotsByDefault: false, cases: [], diagnostics: []};
let server, browser;
const widget = page => page.frameLocator('#revenue-widget');
const snapshot = page => page.evaluate(() => window.__jhHarness.snapshot());
const model = page => page.evaluate(() => window.__jhHarness.result.structuredContent.model);
const poll = async (operation, predicate, message) => {
  const end = Date.now() + 8000; let last;
  do {
    last = await operation(); if (predicate(last)) return last;
    await new Promise(resolve => setTimeout(resolve, 25));
  } while (Date.now() < end);
  assert.fail(message + ': ' + JSON.stringify(last));
};
async function shown(page, instrument, fallback = false) {
  const label = fallback ? new RegExp('^\\d+\\. ' + instrument.label + '$') : instrument.label;
  const button = widget(page).getByRole('button', {name: label, exact: !fallback});
  await button.waitFor({state: 'visible', timeout: 8000});
  await poll(() => button.getAttribute('aria-pressed'), value => value === 'true', 'Selected instrument not reflected');
  assert.equal(await widget(page).locator('button[aria-pressed="true"]').count(), 1);
}
async function clickChoice(page, instrument, fallback = false) {
  const label = fallback ? new RegExp('^\\d+\\. ' + instrument.label + '$') : instrument.label;
  const button = widget(page).getByRole('button', {name: label, exact: !fallback});
  // These are raw in-frame performance.now values around an actual DOM click
  // and synchronous DOM observation. They are not server or trading latency.
  const observation = await button.evaluate(button => {
    const startedAt = performance.now(); button.click();
    const selected = button.ownerDocument.querySelector('button[aria-pressed="true"]')?.textContent;
    const tableInstrumentId = button.ownerDocument.querySelector('.jh-tropical-table')?.dataset.instrumentId || null;
    const finishedAt = performance.now();
    return {startedAt, finishedAt, elapsedMs: finishedAt - startedAt, selectedText: selected, tableInstrumentId};
  });
  await shown(page, instrument, fallback);
  assert(observation.selectedText.includes(instrument.label));
  if (!fallback) assert.equal(observation.tableInstrumentId, instrument.id);
  return {instrumentId: instrument.id, ...observation, clock: 'iframe performance.now', operation: 'DOM click and immediate selection observation'};
}
async function reviewInstrument(page, instrument) {
  await shown(page, instrument);
  const table = widget(page).locator('.jh-tropical-table'), statusTable = widget(page).locator('.jh-tropical-signals'), chart = widget(page).locator('.jh-tropical-chart');
  for (const view of [table, statusTable, chart]) assert.equal(await view.getAttribute('data-instrument-id'), instrument.id);
  assert.equal(await widget(page).locator('.jh-card, .jh-tropical-card').count(), 0, 'Current surfaces present data without decorative cards');
  assert.equal(await table.locator('tbody tr').count(), 9);
  const metrics = [];
  for (const metric of instrument.metrics) {
    const row = table.locator('tr[data-metric-id="' + metric.id + '"]'), expected = formatTropicalMetric(metric);
    assert.equal(await row.locator('.jh-quote-number').innerText(), expected);
    metrics.push({id: metric.id, sourceValue: metric.value, displayed: expected, kind: metric.kind});
  }
  const signals = {};
  for (const kind of ['alignment', 'profit', 'execution']) {
    const section = widget(page).locator('.jh-tropical-signals [data-signal-kind="' + kind + '"]');
    assert.equal(await section.getAttribute('data-status'), instrument[kind].status);
    assert.equal(await section.locator('.jh-badge').innerText(), instrument[kind].label);
    signals[kind] = await section.locator('.jh-badge').evaluate(node => ({text: node.textContent,
      foreground: getComputedStyle(node).color, background: getComputedStyle(node).backgroundColor, className: node.className}));
  }
  if (['aligned', 'new_alignment'].includes(instrument.alignment.status)) assert.equal(signals.alignment.background, 'rgb(37, 99, 235)');
  if (instrument.profit.status === 'signal') {
    assert.equal(signals.profit.background, 'rgb(220, 38, 38)');
    assert.equal(await widget(page).locator('.jh-tropical-signals [data-signal-kind]').first().getAttribute('data-signal-kind'), 'profit');
  }
  else {
    assert(!signals.profit.className.includes('jh-signal-take-profit'), 'Only an active profit signal may carry the red signal class');
    assert.notEqual(signals.profit.background, 'rgb(220, 38, 38)');
  }
  assert(!signals.execution.className.includes('jh-signal-take-profit'));
  const executionRows = statusTable.locator('.jh-execution-table tbody tr');
  assert.equal(await executionRows.count(), instrument.execution.events.length);
  for (const [index, event] of instrument.execution.events.entries()) {
    const row = executionRows.nth(index), text = await row.innerText();
    assert.equal(await row.getAttribute('data-source-ref'), event.sourceRef);
    assert(text.includes({unfilled: '미체결', partial: '부분 체결', completed: '체결 완료', unknown: '체결 상태 미확인'}[event.state]));
    assert(text.includes(event.quantity === null ? '수량 미확인' : formatTropicalMetric({value: event.quantity, unit: 'shares', kind: 'observed'})));
    assert(text.includes(event.verification === 'broker_verified' ? '증권사 기록' : '사용자 제공 기록'));
  }
  const renderedPoints = await chart.locator('.jh-series-point').evaluateAll(nodes => nodes.map(node => ({
    date: node.dataset.date, close: node.dataset.close, sourceRef: node.dataset.sourceRef, x: Number(node.getAttribute('cx')), y: Number(node.getAttribute('cy'))})));
  assert.deepEqual(renderedPoints.map(({date, close, sourceRef}) => ({date, close, sourceRef})), instrument.series.map(({date, close, sourceRef}) => ({date, close, sourceRef})));
  assert(renderedPoints.every(point => Number.isFinite(point.x) && Number.isFinite(point.y)), 'All graph coordinates must be finite');
  if (!instrument.series.length) {
    assert.equal(await chart.locator('svg').count(), 0);
    assert.match(await chart.innerText(), /그래프로 표시할 원자료가 없습니다/);
  } else {
    const raw = await chart.locator('.jh-series-values li').evaluateAll(nodes => nodes.map(node => ({date: node.dataset.date, close: node.dataset.close, text: node.textContent})));
    assert.equal(raw.length, instrument.series.length);
    for (const [index, point] of instrument.series.entries()) {
      assert.equal(raw[index].date, point.date); assert.equal(raw[index].close, point.close);
      assert(raw[index].text.includes(formatTropicalMetric({value: point.close, unit: 'KRW', kind: 'observed'})));
    }
  }
  const links = await widget(page).locator('.jh-tropical-sources a').evaluateAll(nodes => nodes.map(node => ({href: node.href, text: node.textContent})));
  for (const source of instrument.sources.filter(source => source.ref.startsWith('https://'))) assert(links.some(link => link.href === source.ref && link.text === source.label));
  const dimensions = await widget(page).locator('#jh-a2ui-tropical-root').evaluate(root => ({
    viewportWidth: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth,
    canvas: getComputedStyle(document.body).backgroundColor,
    buttons: [...root.querySelectorAll('button')].map(button => {
      const rect = button.getBoundingClientRect(); return {width: rect.width, height: rect.height, left: rect.left, right: rect.right,
        background: getComputedStyle(button).backgroundColor};
    })}));
  assert(dimensions.scrollWidth <= dimensions.viewportWidth + 1, 'Stock selection must not create page-level horizontal overflow');
  const isGray = value => {const channels = value.match(/[\d.]+/g)?.slice(0, 3).map(Number); return channels?.length === 3 && channels.every(channel => Math.abs(channel - channels[0]) < 0.5);};
  assert(isGray(dimensions.canvas), 'Canvas must remain neutral');
  for (const button of dimensions.buttons) {
    assert(isGray(button.background), 'Selection controls must remain neutral');
    assert(button.height >= 48 && button.width >= 48);
    assert(button.left >= -1 && button.right <= dimensions.viewportWidth + 1);
  }
  return {instrumentId: instrument.id, metrics, signals, seriesCount: renderedPoints.length,
    suppliedGraphValuesMatched: true, sources: links, dimensions};
}
async function sourceAction(page, transport) {
  const link = widget(page).locator('.jh-tropical-sources a[href^="https://example.invalid/jh-a2ui/synthetic/"]').first();
  await link.waitFor({state: 'visible'});
  const attributes = await link.evaluate(node => ({href: node.href, target: node.target, rel: node.rel}));
  assert.equal(attributes.target, '_blank'); assert(attributes.rel.includes('noopener')); assert(attributes.rel.includes('noreferrer'));
  const before = (await snapshot(page)).openLinks.length; await link.click();
  const host = await poll(() => snapshot(page), value => value.openLinks.length === before + 1, 'Host source handoff missing');
  const action = host.openLinks.at(-1); assert.equal(action.transport, transport);
  assert.equal(transport === 'mcp' ? action.params.url : action.options.href, attributes.href);
  return {destination: attributes.href, transport, actualNavigation: false};
}

const cases = [
  {id: 'tropical-mcp-select-signals', width: 390, params: {delay: '150'}, run: async page => {
    const data = await model(page), byId = Object.fromEntries(data.instruments.map(instrument => [instrument.id, instrument]));
    const views = [await reviewInstrument(page, byId.B)], selections = [];
    for (const id of ['A', 'C', 'D', 'B']) {selections.push(await clickChoice(page, byId[id])); views.push(await reviewInstrument(page, byId[id]));}
    const rapid = await widget(page).locator('#jh-a2ui-tropical-root').evaluate((root, labels) => {
      const clicks = [];
      for (const label of labels) {
        const button = [...root.querySelectorAll('button')].find(node => node.textContent === label);
        const startedAt = performance.now(); button.click(); const finishedAt = performance.now();
        clicks.push({label, startedAt, finishedAt, elapsedMs: finishedAt - startedAt,
          observedInstrumentId: root.querySelector('.jh-tropical-table').dataset.instrumentId});
      }
      return {clicks, selected: root.querySelector('.jh-tropical-table').dataset.instrumentId};
    }, ['A', 'C', 'D', 'B'].map(id => byId[id].label));
    assert.equal(rapid.selected, 'B'); assert.deepEqual(rapid.clicks.map(click => click.observedInstrumentId), ['A', 'C', 'D', 'B']);
    const host = await poll(() => snapshot(page), value => value.pending === 0 && value.contexts.at(-1)?.structuredContent?.jhTropicalSelection?.selectedInstrumentId === 'B', 'Latest instrument context was lost');
    for (const context of host.contexts) assert.deepEqual(Object.keys(context.structuredContent.jhTropicalSelection).sort(), ['selectedInstrumentId', 'sourceRevision', 'taskId']);
    const source = await sourceAction(page, 'mcp');
    await clickChoice(page, byId.C); await page.getByRole('button', {name: '검증 화면 다시 열기', exact: true}).click();
    await shown(page, byId.B);
    assert.match(await widget(page).locator('#jh-a2ui-tropical-root').innerText(), /화면을 다시 열면 종목을 확인해 주세요/);
    return {views, selections, rapid, source, finalContext: host.contexts.at(-1), standardReopenRestoresDefault: true, inventedStandardStateReplay: false};
  }},
  {id: 'tropical-openai-recovery-isolation', width: 360, params: {mode: 'openai'}, run: async page => {
    const data = await model(page), byId = Object.fromEntries(data.instruments.map(instrument => [instrument.id, instrument]));
    await shown(page, byId.B); const selection = await clickChoice(page, byId.C); const before = await reviewInstrument(page, byId.C);
    const saved = await snapshot(page); assert.equal(saved.widgetState.selectedInstrumentId, 'C');
    assert.deepEqual(Object.keys(saved.widgetState).sort(), ['selectedInstrumentId', 'sourceRevision', 'taskId']);
    await page.getByRole('button', {name: '검증 화면 다시 열기', exact: true}).click(); await shown(page, byId.C);
    const source = await sourceAction(page, 'openai');
    await page.evaluate(() => window.__jhHarness.saveWidgetState({...window.__jhHarness.widgetState, sourceRevision: 'synthetic-foreign-revision'}));
    await page.getByRole('button', {name: '검증 화면 다시 열기', exact: true}).click(); await shown(page, byId.B);
    const after = await reviewInstrument(page, byId.B);
    return {selection, restoredInstrumentId: 'C', foreignRevisionIgnored: true, restoredDefaultInstrumentId: 'B', before, after, source};
  }},
  {id: 'tropical-catalog-and-host-fallback', width: 1280, params: {invalidCatalog: '1'}, run: async page => {
    const data = await model(page), byId = Object.fromEntries(data.instruments.map(instrument => [instrument.id, instrument]));
    const fallback = widget(page).locator('.jh-fallback'); await fallback.waitFor({state: 'visible'});
    assert.match(await fallback.innerText(), /문자 화면/);
    const selection = await clickChoice(page, byId.D, true);
    assert((await fallback.innerText()).includes(byId.D.alignment.label));
    assert((await fallback.innerText()).includes(byId.D.execution.label));
    await clickChoice(page, byId.C, true);
    assert((await fallback.innerText()).includes(byId.C.profit.label));
    const source = await sourceAction(page, 'mcp');
    assert(byId.C.sources.some(item => item.ref === source.destination));
    await page.goto(server.origin + '/?view=tropical&mode=unsupported', {waitUntil: 'domcontentloaded'});
    await widget(page).locator('.jh-fallback').waitFor({state: 'visible', timeout: 8000});
    assert.match(await widget(page).locator('.jh-fallback').innerText(), /원자료|종목/);
    const chat = await page.locator('#chat-fallback').innerText(); assert.match(chat, /가상 B/);
    assert(!(await widget(page).locator('#jh-a2ui-tropical-root').innerText()).includes('준비하고 있습니다'));
    return {catalogRejected: true, selection, selectedSourcesPreserved: true, source, unsupportedHostLeavesLoading: true, conversationTextAvailable: true};
  }},
];

try {
  server = await startHarness(); browser = await chromium.launch({headless: true}); report.browserVersion = browser.version();
  for (const scenario of cases) {
    const startedAt = Date.now(), external = [], errors = [], allToolCalls = [];
    const context = await browser.newContext({viewport: {width: scenario.width, height: 900}, deviceScaleFactor: 1, colorScheme: 'light', locale: 'ko-KR', serviceWorkers: 'block'});
    const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
    await context.exposeBinding('__recordTropicalToolAttempt', (_source, method) => {allToolCalls.push(method);});
    await context.addInitScript(() => window.addEventListener('message', event => {
      if (event.data?.jsonrpc === '2.0' && event.data.method === 'tools/call') void window.__recordTropicalToolAttempt(event.data.method);
    }));
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === server.origin) return route.continue();
      external.push({method: route.request().method(), url: url.href}); return route.abort('blockedbyclient');
    });
    const record = {id: scenario.id, viewport: {width: scenario.width, height: 900}, status: 'running'};
    try {
      await page.goto(server.origin + '/?' + new URLSearchParams({view: 'tropical', mode: 'mcp', ...scenario.params}), {waitUntil: 'domcontentloaded'});
      record.observations = await scenario.run(page);
      const host = await snapshot(page);
      for (let index = 0; index < host.notifications.length; index += 2) {
        assert.equal(host.notifications[index].method, 'ui/notifications/tool-input');
        assert.equal(host.notifications[index + 1]?.method, 'ui/notifications/tool-result');
        assert.equal(host.notifications[index].initialized, true); assert.equal(host.notifications[index + 1].initialized, true);
      }
      assert.equal(host.toolCalls, 0); assert.equal(allToolCalls.length, 0);
      assert.equal(external.length, 0, 'No external request or source navigation is permitted');
      assert.deepEqual(errors, []); record.status = 'passed';
    } catch (error) {
      record.status = 'failed'; record.error = error.stack || String(error);
      // A failed DOM check may capture one diagnostic; successful runs never do.
      try {
        const diagnostic = scenario.id + '-failure.png';
        await page.screenshot({path: path.join(output, diagnostic), fullPage: false, animations: 'disabled'});
        record.diagnostic = diagnostic; report.diagnostics.push(diagnostic);
      } catch (captureError) {record.diagnosticError = String(captureError);}
    } finally {
      record.elapsedMs = Date.now() - startedAt; record.externalRequests = external; record.browserErrors = errors;
      record.hostToolCalls = allToolCalls.length; report.externalNetworkRequests += external.length; report.hostToolCalls += allToolCalls.length;
      report.cases.push(record); console.log(record.status.toUpperCase() + ' ' + scenario.id + ' ' + record.elapsedMs + 'ms');
      await context.close();
    }
  }
} catch (error) {report.startupError = error.stack || String(error);}
finally {
  await browser?.close(); await server?.close(); report.finishedAt = new Date().toISOString();
  report.passed = report.cases.filter(item => item.status === 'passed').length;
  report.failed = report.cases.filter(item => item.status === 'failed').length;
  report.status = report.startupError ? 'blocked' : report.passed === cases.length && report.failed === 0 ? 'passed' : 'failed';
  writeFileSync(path.join(output, 'receipt.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({status: report.status, passed: report.passed, failed: report.failed, externalNetworkRequests: report.externalNetworkRequests, hostToolCalls: report.hostToolCalls, output}));
  if (report.status !== 'passed') process.exitCode = 1;
}
