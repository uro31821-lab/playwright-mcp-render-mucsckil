import {exerciseReturn} from './source-return.mjs';
/** Synthetic manager-view DOM checks. Passing runs write JSON, no screenshots. */
import assert from 'node:assert/strict';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright';
import {startHarness} from './server.mjs';
import {formatOpsTime} from '../ops/presentation.mjs';

const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--output')) throw Error('Usage: node browser-check/ops-run.mjs [--output DIRECTORY]');
const output = path.resolve(args[1] || 'artifacts/jh-a2ui-browser/ops');
mkdirSync(output, {recursive: true});
const report = {schema: 'JH_A2UI_OPS_SYNTHETIC_BROWSER_V1', startedAt: new Date().toISOString(),
  synthetic: true, realTaskData: false, actualManagerInvocation: false,
  chatgptAcceptance: 'not_run', phoneAcceptance: 'not_run', productionChanged: false,
  externalNetworkRequests: 0, hostToolCalls: 0, screenshotsByDefault: false, cases: [], diagnostics: []};
let server, browser;
const widget = page => page.frameLocator('#revenue-widget');
const root = page => widget(page).locator('#jh-a2ui-ops-root');
const snapshot = page => page.evaluate(() => window.__jhHarness.snapshot());
const model = page => page.evaluate(() => window.__jhHarness.result.structuredContent.model);
const choice = (page, row) => widget(page).locator('button[data-task-id="' + row.id + '"]');
const poll = async (operation, predicate, message) => {
  const end = Date.now() + 8000; let last;
  do {
    last = await operation(); if (predicate(last)) return last;
    await new Promise(resolve => setTimeout(resolve, 25));
  } while (Date.now() < end);
  assert.fail(message + ': ' + JSON.stringify(last));
};
async function shown(page, row, fallback = false) {
  const button = choice(page, row); await button.waitFor({state: 'visible', timeout: 8000});
  await poll(() => button.getAttribute('aria-pressed'), value => value === 'true', 'Task selection missing');
  assert.equal(await widget(page).locator('button[aria-pressed="true"]').count(), 1);
  if (!fallback) assert.equal(await widget(page).locator('.jh-ops-detail').getAttribute('data-task-id'), row.id);
}
async function clickChoice(page, row, fallback = false) {
  const observation = await choice(page, row).evaluate(button => {
    const doc = button.ownerDocument, table = button.closest('.jh-table-wrap');
    const scroll = table?.scrollLeft, startedAt = performance.now(); button.click();
    if (table && (!button.isConnected || !table.isConnected || table.scrollLeft !== scroll))
      throw Error('Task selection replaced the table or reset horizontal scrolling');
    const selectedTaskId = doc.querySelector('button[aria-pressed="true"]')?.dataset.taskId;
    const detailTaskId = doc.querySelector('.jh-ops-detail')?.dataset.taskId || null;
    const finishedAt = performance.now();
    return {startedAt, finishedAt, elapsedMs: finishedAt - startedAt, selectedTaskId, detailTaskId};
  });
  await shown(page, row, fallback); assert.equal(observation.selectedTaskId, row.id);
  if (!fallback) assert.equal(observation.detailTaskId, row.id);
  return {...observation, clock: 'iframe performance.now', operation: 'DOM click and immediate detail observation'};
}
async function keyboardChoice(page, row, key) {
  await choice(page, row).focus(); await page.keyboard.press(key); await shown(page, row);
  const focusedTaskId = await root(page).evaluate(node => node.ownerDocument.activeElement?.dataset.taskId || null);
  assert.equal(focusedTaskId, row.id, 'Re-rendering the table must preserve keyboard focus on the selected row');
  return {key, selectedTaskId: row.id, focusedTaskId, focusPreserved: true};
}
async function reviewDetail(page, row) {
  await shown(page, row); const detail = widget(page).locator('.jh-ops-detail'), body = await detail.innerText();
  for (const value of [row.card.title, row.card.owner, row.card.statusLabel, row.card.nextActionLabel,
    row.card.resultNotice, row.card.reviewNotice, row.card.currentStep, row.card.nextStep].filter(Boolean)) assert(body.includes(value));
  if (row.card.nextStep && !row.card.nextStepUsable) assert.match(body, /저장된 다음 단계는 현재 실행할 지시로 사용할 수 없습니다/);
  if (row.requiresUserRequest) assert.match(body, /별도 사용자 요청/);
  const steps = await detail.locator('li[data-valid]').evaluateAll(nodes => nodes.map(node => ({valid: node.dataset.valid, text: node.textContent})));
  assert.equal(steps.length, row.card.completedSteps.length);
  for (const [index, step] of row.card.completedSteps.entries()) {
    assert.equal(steps[index].valid, String(step.valid)); assert(steps[index].text.includes(step.label));
    if (!step.valid) assert(steps[index].text.includes('재검토 필요'));
  }
  const effects = await detail.locator('li[data-effect-id]').evaluateAll(nodes => nodes.map(node => ({
    id: node.dataset.effectId, status: node.dataset.status,
    matchesCurrentConditions: node.dataset.matchesCurrentConditions, text: node.textContent})));
  assert.equal(effects.length, row.card.effects.length);
  for (const [index, effect] of row.card.effects.entries()) {
    assert.equal(effects[index].id, effect.id); assert.equal(effects[index].status, effect.status);
    assert.equal(effects[index].matchesCurrentConditions, String(effect.matchesCurrentConditions));
    if (effect.status === 'pending') assert(effects[index].text.includes('외부 결과 대기'));
    if (effect.status === 'unknown') assert(effects[index].text.includes('외부 결과 미확인'));
    if (!effect.matchesCurrentConditions) assert(effects[index].text.includes('현재 조건의 성공으로 재사용하지 않습니다'));
  }
  assert.match(body, /비서 전체의 검증 완료나 실행·승인 권한을 뜻하지 않습니다/);
  const links = await widget(page).locator('.jh-ops-sources a').evaluateAll(nodes => nodes.map(node => ({href: node.href, label: node.textContent})));
  const expectedRefs = [...row.card.completionEvidenceRefs, ...row.card.completedSteps.flatMap(step => step.evidenceRefs),
    ...row.card.effects.flatMap(effect => [effect.sourceRef, ...effect.evidenceRefs]), ...row.card.userReports.map(item => item.sourceRef)];
  for (const ref of expectedRefs) assert(links.some(link => link.href === ref), 'Selected detail evidence source missing');
  return {taskId: row.id, status: row.status, resultNotice: row.card.resultNotice, reviewNotice: row.card.reviewNotice,
    nextStepUsable: row.card.nextStepUsable, requiresUserRequest: row.requiresUserRequest, steps, effects, sources: links};
}
async function reviewBoard(page, data) {
  const counts = await widget(page).locator('.jh-count-row').evaluateAll(nodes => nodes.map(node => ({
    status: node.dataset.status, count: Number(node.dataset.count), label: node.querySelector('span')?.textContent,
    displayedCount: node.querySelector('strong')?.textContent, graphicWidth: Number(node.querySelector('.jh-count-value')?.getAttribute('width'))})));
  assert.deepEqual(counts.map(({status, label, count}) => ({status, label, count})), data.summary.counts);
  for (const item of counts) {assert.equal(item.displayedCount, item.count + '건'); assert(Number.isFinite(item.graphicWidth));}
  const table = widget(page).locator('.jh-ops-table'); assert.equal(await table.locator('tbody tr').count(), data.tasks.length);
  for (const row of data.tasks) {
    const rendered = table.locator('tbody tr[data-task-id="' + row.id + '"]');
    assert.equal(await rendered.getAttribute('data-status'), row.status);
    const text = await rendered.innerText();
    for (const field of [row.card.title, row.card.owner, row.card.statusLabel, row.card.resultNotice].filter(Boolean))
      assert(text.includes(field), 'Task table field missing: ' + field);
    // The table uses a short review label; the selected detail below checks
    // the complete original reviewNotice without shortening its meaning.
    if (row.card.reviewNotice) assert(text.includes('재검토 필요'), 'Task table review marker missing');
  }
  const observed = await widget(page).locator('.jh-ops-snapshot').evaluate(node => ({freshness: node.dataset.freshness,
    text: node.textContent, dates: Object.fromEntries([...node.querySelectorAll('dt')].map(term => [term.textContent, term.nextElementSibling.textContent]))}));
  assert.equal(observed.freshness, data.source.freshness);
  assert(observed.text.includes(data.source.freshnessLabel));
  assert.equal(observed.dates['원장 기록 시각'], formatOpsTime(data.source.recordedAt));
  assert.equal(observed.dates['자료 조회 시각'], formatOpsTime(data.source.observedAt));
  assert.match(observed.dates['외부 결과 확인 시각'], /^미확인/);
  const body = await root(page).innerText();
  assert(!body.includes('%'), 'Observed counts must not become an invented progress percentage');
  assert.equal(await root(page).getByRole('progressbar').count(), 0);
  for (const id of [data.taskId, data.source.threadId, ...data.tasks.flatMap(row =>
    [row.id, row.card.binding.threadId, row.card.menuRef?.id].filter(Boolean))]) assert(!body.includes(id), 'Internal binding references are not display text');
  const dimensions = await root(page).evaluate(node => ({viewportWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth, canvas: getComputedStyle(document.body).backgroundColor,
    buttons: [...node.querySelectorAll('button')].map(button => {
      const rect = button.getBoundingClientRect(); return {width: rect.width, height: rect.height,
        left: rect.left, right: rect.right, background: getComputedStyle(button).backgroundColor};
    })}));
  const isGray = value => {const channels = value.match(/[\d.]+/g)?.slice(0, 3).map(Number);
    return channels?.length === 3 && channels.every(channel => Math.abs(channel - channels[0]) < 0.5);};
  assert(dimensions.scrollWidth <= dimensions.viewportWidth + 1, 'Board must stay inside the viewport');
  assert(isGray(dimensions.canvas), 'Background must remain neutral');
  for (const button of dimensions.buttons) {
    assert(isGray(button.background), 'Selection backgrounds must remain neutral');
    assert(button.height >= 48 && button.width >= 48);
    assert(button.left >= -1 && button.right <= dimensions.viewportWidth + 1);
  }
  return {counts, snapshot: observed, dimensions, internalBindingsHidden: true, inventedProgress: false};
}
async function sourceAction(page, transport, destination) {
  const link = widget(page).locator('.jh-ops-sources a[href="' + destination + '"]');
  const attributes = await link.evaluate(node => ({href: node.href, target: node.target, rel: node.rel}));
  assert.equal(attributes.target, '_blank'); assert(attributes.rel.includes('noopener')); assert(attributes.rel.includes('noreferrer'));
  const before = (await snapshot(page)).openLinks.length;
  const returnVerified = await exerciseReturn(page, widget(page), link, snapshot, before);
  const host = await poll(() => snapshot(page), value => value.openLinks.length === before + 1, 'Selected evidence source handoff missing');
  const action = host.openLinks.at(-1); assert.equal(action.transport, transport);
  assert.equal(transport === 'mcp' ? action.params.url : action.options.href, destination);
  return {destination, transport, hostDeliveries: 1, returnVerified, actualNavigation: false};
}

const cases = [
  {id: 'ops-mcp-counts-detail-keyboard', width: 390, params: {delay: '150'}, run: async page => {
    const data = await model(page), rows = Object.fromEntries(data.tasks.map(row => [row.id, row]));
    await shown(page, rows['synthetic-ready']); const board = await reviewBoard(page, data);
    const selection = await clickChoice(page, rows['synthetic-checking']), details = [await reviewDetail(page, rows['synthetic-checking'])];
    const keys = [await keyboardChoice(page, rows['synthetic-paused'], 'Enter')];
    details.push(await reviewDetail(page, rows['synthetic-paused']));
    keys.push(await keyboardChoice(page, rows['synthetic-completed'], 'Space'));
    details.push(await reviewDetail(page, rows['synthetic-completed']));
    assert.equal(data.capabilities[0].operations.evidenceState, 'unconfirmed');
    const ids = ['synthetic-waiting', 'synthetic-canceled', 'synthetic-checking'];
    const rapid = await root(page).evaluate((node, ids) => ids.map(id => {
      const button = [...node.querySelectorAll('button')].find(button => button.dataset.taskId === id);
      const startedAt = performance.now(); button.click();
      const selectedTaskId = node.querySelector('button[aria-pressed="true"]').dataset.taskId;
      const detailTaskId = node.querySelector('.jh-ops-detail').dataset.taskId, finishedAt = performance.now();
      return {id, startedAt, finishedAt, elapsedMs: finishedAt - startedAt, selectedTaskId, detailTaskId};
    }), ids);
    assert.deepEqual(rapid.map(item => item.selectedTaskId), ids); assert.deepEqual(rapid.map(item => item.detailTaskId), ids);
    const host = await poll(() => snapshot(page), value => value.pending === 0 &&
      value.contexts.at(-1)?.structuredContent?.jhOpsSelection?.selectedTaskId === 'synthetic-checking', 'Latest detail context was lost');
    for (const context of host.contexts) assert.deepEqual(Object.keys(context.structuredContent.jhOpsSelection).sort(), ['selectedTaskId', 'sourceRevision', 'taskId']);
    const source = await sourceAction(page, 'mcp', rows['synthetic-checking'].card.effects[0].sourceRef);
    const afterSelection = await reviewBoard(page, data); assert.deepEqual(afterSelection.counts, board.counts);
    await page.getByRole('button', {name: '검증 화면 다시 열기', exact: true}).click(); await shown(page, rows['synthetic-ready']);
    assert.match(await root(page).innerText(), /다시 열면 선택한 작업을 확인해 주세요/);
    return {board, selection, details, keyboard: keys, rapid, source, countsUnchangedBySelection: true,
      finalContext: host.contexts.at(-1), standardReopenUsesServerDefault: true, inventedStateReplay: false};
  }},
  {id: 'ops-openai-reopen-scope-neutral', width: 360, params: {mode: 'openai'}, run: async page => {
    const data = await model(page), rows = Object.fromEntries(data.tasks.map(row => [row.id, row]));
    await shown(page, rows['synthetic-ready']); const light = await reviewBoard(page, data);
    const selection = await clickChoice(page, rows['synthetic-canceled']), detail = await reviewDetail(page, rows['synthetic-canceled']);
    const saved = await snapshot(page); assert.equal(saved.widgetState.selectedTaskId, 'synthetic-canceled');
    assert.deepEqual(Object.keys(saved.widgetState).sort(), ['selectedTaskId', 'sourceRevision', 'taskId']);
    await page.getByRole('button', {name: '검증 화면 다시 열기', exact: true}).click(); await shown(page, rows['synthetic-canceled']);
    const source = await sourceAction(page, 'openai', rows['synthetic-canceled'].card.effects[0].sourceRef);
    await page.evaluate(() => window.__jhHarness.saveWidgetState({...window.__jhHarness.widgetState, sourceRevision: 'b'.repeat(64)}));
    await page.getByRole('button', {name: '검증 화면 다시 열기', exact: true}).click(); await shown(page, rows['synthetic-ready']);
    await page.emulateMedia({colorScheme: 'dark'}); const dark = await reviewBoard(page, data);
    assert.notEqual(light.dimensions.canvas, dark.dimensions.canvas, 'Both neutral theme states must be observed');
    return {light, dark, selection, detail, source, restoredTaskId: 'synthetic-canceled',
      foreignRevisionIgnored: true, finalTaskId: 'synthetic-ready'};
  }},
  {id: 'ops-catalog-and-host-text-fallback', width: 1280, params: {invalidCatalog: '1'}, run: async page => {
    const data = await model(page), row = data.tasks.find(row => row.id === 'synthetic-paused');
    const fallback = widget(page).locator('.jh-fallback'); await fallback.waitFor({state: 'visible', timeout: 8000});
    assert.match(await fallback.innerText(), /문자 화면/);
    const selection = await clickChoice(page, row, true), text = await fallback.innerText();
    assert(text.includes('🏴‍☠️ 비서관리비서: 작업 진행표'));
    assert(text.includes('선택 상세: ' + row.card.title)); assert(text.includes(row.card.reviewNotice));
    assert.match(text, /이전 조건의 기록/); assert.match(text, /외부 결과 확인 기록 시각: 미확인/);
    assert(!text.includes(data.source.threadId)); assert(!text.includes(row.card.binding.threadId));
    const source = await sourceAction(page, 'mcp', row.card.effects[0].sourceRef);
    await page.goto(server.origin + '/?view=ops&mode=unsupported', {waitUntil: 'domcontentloaded'});
    await widget(page).locator('.jh-fallback').waitFor({state: 'visible', timeout: 8000});
    const unavailable = await widget(page).locator('.jh-fallback').innerText(); assert.match(unavailable, /진행판|지원하지 않/);
    const chat = await page.locator('#chat-fallback').innerText();
    assert.match(chat, /🏴‍☠️ 비서관리비서: 작업 진행표/); assert(chat.includes(data.tasks[0].card.title));
    assert(!(await root(page).innerText()).includes('불러오고 있습니다'));
    return {catalogRejected: true, selection, selectedEvidenceRetained: true, source,
      unsupportedHostLeavesLoading: true, originalAssistantTextAvailable: true};
  }},
];

try {
  server = await startHarness(); browser = await chromium.launch({headless: true}); report.browserVersion = browser.version();
  for (const scenario of cases) {
    const startedAt = Date.now(), external = [], errors = [], allToolCalls = [];
    const context = await browser.newContext({viewport: {width: scenario.width, height: 900}, deviceScaleFactor: 1,
      colorScheme: 'light', locale: 'ko-KR', serviceWorkers: 'block'});
    const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
    await context.exposeBinding('__recordOpsToolAttempt', (_source, method) => {allToolCalls.push(method);});
    await context.addInitScript(() => window.addEventListener('message', event => {
      if (event.data?.jsonrpc === '2.0' && event.data.method === 'tools/call') void window.__recordOpsToolAttempt(event.data.method);
    }));
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === server.origin) return route.continue();
      external.push({method: route.request().method(), url: url.href}); return route.abort('blockedbyclient');
    });
    const record = {id: scenario.id, viewport: {width: scenario.width, height: 900}, status: 'running'};
    try {
      await page.goto(server.origin + '/?' + new URLSearchParams({view: 'ops', mode: 'mcp', ...scenario.params}), {waitUntil: 'domcontentloaded'});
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
  console.log(JSON.stringify({status: report.status, passed: report.passed, failed: report.failed,
    externalNetworkRequests: report.externalNetworkRequests, hostToolCalls: report.hostToolCalls, output}));
  if (report.status !== 'passed') process.exitCode = 1;
}
