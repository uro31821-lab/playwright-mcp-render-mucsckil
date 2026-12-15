import {exerciseReturn} from './source-return.mjs';
/** Synthetic selection and explicit message delivery. Passing runs write JSON only. */
import assert from 'node:assert/strict';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright';
import {startHarness} from './server.mjs';

const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--output')) throw Error('Usage: node browser-check/choices-run.mjs [--output DIRECTORY]');
const output = path.resolve(args[1] || 'artifacts/jh-a2ui-browser/choices'); mkdirSync(output, {recursive: true});
const report = {schema: 'JH_A2UI_CHOICES_SYNTHETIC_BROWSER_V1', startedAt: new Date().toISOString(),
  synthetic: true, realTaskData: false, realOrderOrReservation: false, chatgptAcceptance: 'not_run', phoneAcceptance: 'not_run',
  productionChanged: false, screenshotsByDefault: false, externalNetworkRequests: 0, hostToolCalls: 0,
  hostUserMessageRequests: 0, cases: [], diagnostics: []};
let server, browser;
const widget = page => page.frameLocator('#revenue-widget');
const root = page => widget(page).locator('#jh-a2ui-choices-root');
const snapshot = page => page.evaluate(() => window.__jhHarness.snapshot());
const payload = page => page.evaluate(() => window.__jhHarness.result.structuredContent);
const buttonFor = (page, choice) => widget(page).locator('button[data-choice-id="' + choice.id + '"]');
const action = (page, name) => widget(page).locator('button[data-action="' + name + '"]');
const poll = async (operation, predicate, message) => {
  const end = Date.now() + 8000; let last;
  do {last = await operation(); if (predicate(last)) return last; await new Promise(resolve => setTimeout(resolve, 25));} while (Date.now() < end);
  assert.fail(message + ': ' + JSON.stringify(last));
};
async function load(page, parameters) {
  await page.goto(server.origin + '/?' + new URLSearchParams({view: 'choices', mode: 'mcp', ...parameters}), {waitUntil: 'domcontentloaded'});
  await widget(page).locator('.jh-choice-table').waitFor({state: 'visible', timeout: 8000});
  return payload(page);
}
async function selected(page, choice) {
  await poll(() => buttonFor(page, choice).getAttribute('aria-pressed'), value => value === 'true', 'Selected candidate missing');
  assert.equal(await widget(page).locator('button[aria-pressed="true"]').count(), 1);
  assert.equal(await widget(page).locator('.jh-choice-detail').getAttribute('data-choice-id'), choice.id);
}
async function choose(page, choice, keyboard = false) {
  if (keyboard) {
    await buttonFor(page, choice).focus(); await page.keyboard.press('Enter'); await selected(page, choice);
    assert.equal(await root(page).evaluate(node => node.ownerDocument.activeElement?.dataset.choiceId), choice.id);
    return {choiceId: choice.id, operation: 'Enter on focused candidate', focusPreserved: true};
  }
  const measurement = await buttonFor(page, choice).evaluate(button => {
    const doc = button.ownerDocument, startedAt = performance.now(); button.click();
    const selectedChoiceId = doc.querySelector('button[aria-pressed="true"]')?.dataset.choiceId;
    const detailChoiceId = doc.querySelector('.jh-choice-detail')?.dataset.choiceId, finishedAt = performance.now();
    return {startedAt, finishedAt, elapsedMs: finishedAt - startedAt, selectedChoiceId, detailChoiceId};
  });
  await selected(page, choice); assert.equal(measurement.selectedChoiceId, choice.id); assert.equal(measurement.detailChoiceId, choice.id);
  return {...measurement, clock: 'iframe performance.now', operation: 'DOM selection and immediate detail observation'};
}
async function review(page, data, choice) {
  await action(page, 'review').click(); await widget(page).locator('.jh-choice-review').waitFor({state: 'visible'});
  const preview = await widget(page).locator('.jh-message-preview').innerText();
  assert(preview.includes(data.model.assistantLabel)); assert(preview.includes(choice.label));
  assert.match(preview, /새 주문·예약·결제 실행 지시가 아닙니다/);
  for (const field of choice.fields) assert(preview.includes(field.value === null ? '미확인' : field.value));
  for (const hidden of [data.model.taskId, data.model.sourceRevision, data.contextBinding, data.model.workflow.taskId,
    data.model.workflow.threadId, data.model.workflow.menuId, 'opaqueRef', 'suppliedAmount', 'confirmedSelection', '"workflow"']) assert(!preview.includes(hidden));
  assert(!preview.includes('{') && !preview.includes('}'), 'Synthetic user prompt must be plain text, without a binding JSON dump');
  return preview;
}
async function layout(page, data) {
  const table = widget(page).locator('.jh-choice-table'); assert.equal(await table.locator('tbody tr').count(), data.model.choices.length);
  for (const choice of data.model.choices) {
    const row = table.locator('tr[data-choice-id="' + choice.id + '"]'), text = await row.innerText();
    assert(text.includes(choice.label));
    for (const field of choice.fields) {assert(text.includes(field.label)); assert(text.includes(field.value === null ? '미확인' : field.value));}
  }
  const snapshotDates = await widget(page).locator('.jh-choice-snapshot').evaluate(node => Object.fromEntries(
    [...node.querySelectorAll('dt')].map(term => [term.textContent, term.nextElementSibling.textContent])));
  assert.equal(snapshotDates['업무 기록 시각'], '2026-12-10 09:06:00 (한국 시각)');
  assert.equal(snapshotDates['자료 조회 시각'], '2026-12-10 09:10:00 (한국 시각)');
  const observed = await root(page).evaluate(node => ({width: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth, canvas: getComputedStyle(document.body).backgroundColor,
    buttons: [...node.querySelectorAll('button')].map(button => {
      const bounds = button.getBoundingClientRect(); return {width: bounds.width, height: bounds.height,
        left: bounds.left, right: bounds.right, background: getComputedStyle(button).backgroundColor};
    }).filter(button => button.height > 0)}));
  const neutral = value => {const channels = value.match(/[\d.]+/g)?.slice(0, 3).map(Number);
    return channels?.length === 3 && channels.every(channel => Math.abs(channel - channels[0]) < 0.5);};
  assert(observed.scrollWidth <= observed.width + 1); assert(neutral(observed.canvas));
  for (const button of observed.buttons) {assert(neutral(button.background)); assert(button.width >= 48 && button.height >= 48);
    assert(button.left >= -1 && button.right <= observed.width + 1);}
  const text = await root(page).innerText();
  for (const hidden of [data.model.taskId, data.model.workflow.threadId, data.model.workflow.menuId, 'synthetic-original-only', 'opaqueRef']) assert(!text.includes(hidden));
  const prose = await page.evaluate(() => window.__jhHarness.result.content.filter(item => item.type === 'text').map(item => item.text).join('\n'));
  assert(prose.startsWith('🏴‍☠️ ' + data.model.assistantLabel + ':'));
  return {snapshotDates, ...observed, unknownFieldPreserved: true, opaqueOriginalValueHidden: true};
}
async function sourceAction(page, choice) {
  const destination = choice.sources[0].ref, link = widget(page).locator('.jh-choice-sources a[href="' + destination + '"]');
  assert.equal(await link.getAttribute('target'), '_blank'); assert.match(await link.getAttribute('rel'), /noopener/);
  assert(await link.evaluate(node => node.getBoundingClientRect().height >= 48), 'Accessible source link height');
  const before = (await snapshot(page)).openLinks.length;
  const returnVerified = await exerciseReturn(page, widget(page), link, snapshot, before);
  const state = await poll(() => snapshot(page), value => value.openLinks.length === before + 1, 'Evidence source handoff missing');
  const entry = state.openLinks.at(-1); assert.equal(entry.params.url, destination);
  return {destination, returnVerified, actualNavigation: false};
}
function checkMessage(entry, data, choice, preview) {
  assert.equal(entry.params.role, 'user'); assert.deepEqual(entry.params.content, [{type: 'text', text: preview}]);
  const context = entry.contextAtSend?.structuredContent?.jhChoiceSelection;
  assert(context, 'An acknowledged selection context must exist before ui/message');
  assert.deepEqual(Object.keys(context).sort(), ['confirmedSelection', 'selectedChoiceId', 'sourceRevision', 'taskId']);
  assert.equal(context.taskId, data.model.taskId); assert.equal(context.sourceRevision, data.model.sourceRevision); assert.equal(context.selectedChoiceId, choice.id);
  const handoff = context.confirmedSelection; assert.equal(handoff.contextBinding, data.contextBinding);
  assert.equal(handoff.choiceId, choice.id); assert.equal(handoff.workflow.taskId, data.model.workflow.taskId);
  assert.equal(handoff.workflow.menuId, data.model.workflow.menuId); assert.equal(handoff.workflow.conditionRevision, data.model.workflow.conditionRevision);
  return {contextAcknowledgedBeforeMessage: true, visiblePromptContainsBindings: false, choiceId: choice.id};
}

const cases = [
  {id: 'choices-food-explicit-handoff', width: 390, parameters: {domain: 'food', widgetState: '1', delay: '200'}, run: async page => {
    const data = await payload(page), [first, second] = data.model.choices;
    assert.equal(await widget(page).locator('button[aria-pressed="true"]').count(), 0);
    const before = await layout(page, data), selections = [await choose(page, first), await choose(page, second, true)];
    await review(page, data, second); await action(page, 'back').click(); await selected(page, second);
    await review(page, data, second); await action(page, 'cancel').click(); await selected(page, second);
    const local = await snapshot(page); assert.equal(local.contexts.length, 0); assert.equal(local.userMessages.length, 0);
    const preview = await review(page, data, second);
    const immediate = await action(page, 'confirm').evaluate(button => {
      const root = button.ownerDocument.getElementById('jh-a2ui-choices-root'), startedAt = performance.now();
      button.click(); button.click(); const finishedAt = performance.now();
      return {startedAt, finishedAt, elapsedMs: finishedAt - startedAt, delivery: root.dataset.delivery};
    });
    assert.equal(immediate.delivery, 'context_pending');
    await poll(() => root(page).getAttribute('data-delivery'), value => value === 'accepted', 'Explicit handoff was not accepted');
    const host = await snapshot(page); assert.equal(host.userMessages.length, 1); assert.equal(host.contexts.length, 1);
    const handoff = checkMessage(host.userMessages[0], data, second, preview);
    assert(host.widgetWrites.some(item => item.delivery === 'sending'));
    const source = await sourceAction(page, second);
    await page.getByRole('button', {name: '검증 화면 다시 열기', exact: true}).click();
    await poll(() => root(page).getAttribute('data-delivery'), value => value === 'accepted', 'Accepted checkpoint was not restored');
    assert.equal(await action(page, 'confirm').isDisabled(), true);
    await action(page, 'confirm').evaluate(button => button.click());
    assert.equal((await snapshot(page)).userMessages.length, 1);
    return {before, selections, backAndCancelPreservedChoice: true, browsingRequests: 0, immediate, handoff, source,
      acceptedReopenNoReplay: true, expectedUserMessageRequests: 1};
  }},
  {id: 'choices-shopping-pending-reopen', width: 360, parameters: {domain: 'shopping', message: 'drop', widgetState: '1'}, run: async page => {
    const data = await payload(page), choice = data.model.choices[0], light = await layout(page, data);
    const selection = await choose(page, choice), preview = await review(page, data, choice); await action(page, 'confirm').click();
    const pending = await poll(() => snapshot(page), value => value.userMessages.length === 1, 'Synthetic dropped message was not received');
    assert.equal(await root(page).getAttribute('data-delivery'), 'sending'); assert.equal(pending.widgetState.delivery, 'sending');
    checkMessage(pending.userMessages[0], data, choice, preview);
    await page.getByRole('button', {name: '검증 화면 다시 열기', exact: true}).click();
    await poll(() => root(page).getAttribute('data-delivery'), value => value === 'unknown', 'Pending recovery did not preserve uncertainty');
    assert.equal(await action(page, 'confirm').isDisabled(), true); assert.match(await root(page).innerText(), /이 화면은 다시 보내지 않습니다/);
    await action(page, 'back').click(); await selected(page, choice); assert.equal(await buttonFor(page, data.model.choices[1]).isDisabled(), true);
    await page.emulateMedia({colorScheme: 'dark'}); const dark = await layout(page, data); assert.notEqual(light.canvas, dark.canvas);
    await review(page, data, choice); await action(page, 'confirm').evaluate(button => button.click());
    const after = await snapshot(page); assert.equal(after.userMessages.length, 1); assert.equal(after.contexts.length, 1);
    assert.equal(after.widgetState.delivery, 'unknown');
    return {light, dark, selection, pendingSavedBeforeReopen: true, recoveredDelivery: 'unknown',
      selectionRemains: choice.id, noAutomaticOrButtonReplay: true, expectedUserMessageRequests: 1};
  }},
  {id: 'choices-reservation-text-refusal', width: 1280, parameters: {domain: 'reservation', invalidCatalog: '1', message: 'unsupported'}, run: async page => {
    let data = await payload(page), choice = data.model.choices[1];
    assert.match(await widget(page).locator('.jh-fallback').innerText(), /🏴‍☠️ 예약비서: 후보 비교/);
    const selection = await choose(page, choice); await review(page, data, choice);
    assert.equal(await action(page, 'confirm').isDisabled(), true); assert.match(await root(page).innerText(), /문구나 후보 번호/);
    const source = await sourceAction(page, choice); assert.equal((await snapshot(page)).userMessages.length, 0);
    data = await load(page, {domain: 'reservation', context: 'reject'}); choice = data.model.choices[0];
    await choose(page, choice); await review(page, data, choice); await action(page, 'confirm').click();
    await poll(() => root(page).getAttribute('data-delivery'), value => value === 'rejected', 'Context refusal was not preserved');
    assert.equal((await snapshot(page)).userMessages.length, 0);
    data = await load(page, {domain: 'reservation', message: 'reject'}); choice = data.model.choices[0];
    await choose(page, choice); const rejectedPreview = await review(page, data, choice); await action(page, 'confirm').click();
    await poll(() => root(page).getAttribute('data-delivery'), value => value === 'rejected', 'Message refusal was not preserved');
    const rejected = await snapshot(page); assert.equal(rejected.userMessages.length, 1); checkMessage(rejected.userMessages[0], data, choice, rejectedPreview);
    await action(page, 'cancel').click(); await review(page, data, choice); assert.equal((await snapshot(page)).userMessages.length, 1);
    data = await load(page, {domain: 'reservation', mode: 'openai'}); choice = data.model.choices[1];
    await choose(page, choice); await review(page, data, choice); assert.equal(await action(page, 'confirm').isDisabled(), true);
    const compatibility = await snapshot(page); assert.equal(compatibility.userMessages.length, 0); assert.equal(compatibility.contexts.length, 0);
    return {selection, source, catalogTextAndSourcesPreserved: true, unsupportedHostNumberAlternative: true,
      contextRefusalBlocksMessage: true, explicitMessageRefusalNoAutoRetry: true, legacyMessageFallback: false, expectedUserMessageRequests: 1};
  }},
];

try {
  server = await startHarness(); browser = await chromium.launch({headless: true}); report.browserVersion = browser.version();
  for (const scenario of cases) {
    const startedAt = Date.now(), external = [], errors = [], methods = [];
    const context = await browser.newContext({viewport: {width: scenario.width, height: 900}, deviceScaleFactor: 1,
      colorScheme: 'light', locale: 'ko-KR', serviceWorkers: 'block'});
    const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
    await context.exposeBinding('__recordChoicesRequest', (_source, method) => {methods.push(method);});
    await context.addInitScript(() => window.addEventListener('message', event => {
      if (event.data?.jsonrpc === '2.0' && ['tools/call', 'ui/message'].includes(event.data.method))
        void window.__recordChoicesRequest(event.data.method);
    }));
    await context.route('**/*', route => {
      const url = new URL(route.request().url()); if (url.origin === server.origin) return route.continue();
      external.push({method: route.request().method(), url: url.href}); return route.abort('blockedbyclient');
    });
    const record = {id: scenario.id, viewport: {width: scenario.width, height: 900}, status: 'running'};
    try {
      await load(page, scenario.parameters); record.observations = await scenario.run(page);
      const host = await snapshot(page); assert.equal(host.toolCalls, 0); assert(!methods.includes('tools/call'));
      assert.equal(methods.filter(method => method === 'ui/message').length, record.observations.expectedUserMessageRequests);
      for (let index = 0; index < host.notifications.length; index += 2) {
        assert.equal(host.notifications[index].method, 'ui/notifications/tool-input'); assert.equal(host.notifications[index].initialized, true);
        assert.equal(host.notifications[index + 1]?.method, 'ui/notifications/tool-result'); assert.equal(host.notifications[index + 1].initialized, true);
      }
      assert.equal(external.length, 0); assert.deepEqual(errors, []); record.status = 'passed';
    } catch (error) {
      record.status = 'failed'; record.error = error.stack || String(error);
      try {const diagnostic = scenario.id + '-failure.png';
        await page.screenshot({path: path.join(output, diagnostic), fullPage: false, animations: 'disabled'});
        record.diagnostic = diagnostic; report.diagnostics.push(diagnostic);
      } catch (captureError) {record.diagnosticError = String(captureError);}
    } finally {
      record.elapsedMs = Date.now() - startedAt; record.externalRequests = external; record.browserErrors = errors;
      record.hostToolCalls = methods.filter(method => method === 'tools/call').length;
      record.hostUserMessageRequests = methods.filter(method => method === 'ui/message').length;
      report.externalNetworkRequests += external.length; report.hostToolCalls += record.hostToolCalls;
      report.hostUserMessageRequests += record.hostUserMessageRequests; report.cases.push(record);
      console.log(record.status.toUpperCase() + ' ' + scenario.id + ' ' + record.elapsedMs + 'ms'); await context.close();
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
    externalNetworkRequests: report.externalNetworkRequests, hostToolCalls: report.hostToolCalls,
    hostUserMessageRequests: report.hostUserMessageRequests, output}));
  if (report.status !== 'passed') process.exitCode = 1;
}
