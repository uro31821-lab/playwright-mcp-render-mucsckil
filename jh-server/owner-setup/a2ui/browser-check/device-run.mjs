import {exerciseReturn} from './source-return.mjs';
/** Synthetic device selection and passive response display. Passing runs emit JSON only. */
import assert from 'node:assert/strict';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright';
import {startHarness} from './server.mjs';

const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--output')) throw Error('Usage: node browser-check/device-run.mjs [--output DIRECTORY]');
const output = path.resolve(args[1] || 'artifacts/jh-a2ui-browser/device'); mkdirSync(output, {recursive: true});
const report = {schema: 'JH_A2UI_DEVICE_SYNTHETIC_BROWSER_V1', startedAt: new Date().toISOString(),
  synthetic: true, realTaskData: false, realDeviceData: false, actualDeviceCalls: 0,
  chatgptAcceptance: 'not_run', phoneAcceptance: 'not_run', productionChanged: false,
  screenshotsByDefault: false, externalNetworkRequests: 0, hostToolCalls: 0,
  hostUserMessageRequests: 0, cases: [], diagnostics: []};
let server, browser;
const widget = page => page.frameLocator('#revenue-widget');
const root = page => widget(page).locator('#jh-a2ui-device-root');
const snapshot = page => page.evaluate(() => window.__jhHarness.snapshot());
const payload = page => page.evaluate(() => window.__jhHarness.result.structuredContent);
const buttonFor = (page, option) => widget(page).locator('button[data-option-id="' + option.id + '"]');
const action = (page, name) => widget(page).locator('button[data-action="' + name + '"]');
const observationPanel = page => widget(page).locator('.jh-device-observation');
const poll = async (operation, predicate, message) => {
  const end = Date.now() + 8000; let last;
  do {last = await operation(); if (predicate(last)) return last; await new Promise(resolve => setTimeout(resolve, 25));} while (Date.now() < end);
  assert.fail(message + ': ' + JSON.stringify(last));
};
async function load(page, parameters) {
  await page.goto(server.origin + '/?' + new URLSearchParams({view: 'device', mode: 'mcp', ...parameters}), {waitUntil: 'domcontentloaded'});
  await widget(page).locator('.jh-device-table').waitFor({state: 'visible', timeout: 8000});
  return payload(page);
}
async function selected(page, option) {
  await poll(() => buttonFor(page, option).getAttribute('aria-pressed'), value => value === 'true', 'Selected option missing');
  assert.equal(await widget(page).locator('button[aria-pressed="true"]').count(), 1);
  assert.equal(await widget(page).locator('.jh-device-detail').getAttribute('data-option-id'), option.id);
}
async function choose(page, option, keyboard = false) {
  if (keyboard) {
    await buttonFor(page, option).focus(); await page.keyboard.press('Enter'); await selected(page, option);
    assert.equal(await root(page).evaluate(node => node.ownerDocument.activeElement?.dataset.optionId), option.id);
    return {optionId: option.id, operation: 'Enter on focused option', focusPreserved: true};
  }
  const measurement = await buttonFor(page, option).evaluate(button => {
    const doc = button.ownerDocument, startedAt = performance.now(); button.click();
    const selectedOptionId = doc.querySelector('button[aria-pressed="true"]')?.dataset.optionId;
    const detailOptionId = doc.querySelector('.jh-device-detail')?.dataset.optionId, finishedAt = performance.now();
    return {startedAt, finishedAt, elapsedMs: finishedAt - startedAt, selectedOptionId, detailOptionId};
  });
  await selected(page, option); assert.equal(measurement.selectedOptionId, option.id); assert.equal(measurement.detailOptionId, option.id);
  return {...measurement, clock: 'iframe performance.now', operation: 'DOM selection and immediate detail observation'};
}
async function review(page, data, option) {
  await action(page, 'review').click(); await widget(page).locator('.jh-device-review').waitFor({state: 'visible'});
  const preview = await widget(page).locator('.jh-message-preview').innerText();
  assert(preview.includes(data.model.assistantLabel)); assert(preview.includes(option.label)); assert(preview.includes(data.model.target.label));
  assert.match(preview, /접수 결과와 실제 기기 적용 응답을 구분/);
  for (const field of option.fields) assert(preview.includes(field.value === null ? '미확인' : field.value));
  for (const hidden of [data.model.taskId, data.model.sourceRevision, data.contextBinding,
    data.model.source.taskId, data.model.source.threadId, 'synthetic-phone-only', 'commandId', 'confirmedSelection', 'requestBinding']) assert(!preview.includes(hidden));
  assert(!preview.includes('{') && !preview.includes('}'), 'Visible message must not contain binding JSON');
  return preview;
}
async function layout(page, data) {
  const table = widget(page).locator('.jh-device-table'); assert.equal(await table.locator('tbody tr').count(), data.model.options.length);
  for (const option of data.model.options) {
    const rowText = await table.locator('tr[data-option-id="' + option.id + '"]').textContent();
    assert(rowText.includes(option.label));
    for (const field of option.fields) {assert(rowText.includes(field.label)); assert(rowText.includes(field.value === null ? '미확인' : field.value));}
  }
  const snapshotDates = await widget(page).locator('.jh-device-snapshot').evaluate(node => Object.fromEntries(
    [...node.querySelectorAll('dt')].map(term => [term.textContent, term.nextElementSibling.textContent])));
  assert.equal(snapshotDates['대상'], '가상 Android 기기');
  assert.equal(snapshotDates['업무 기록 시각'], '2026-12-10 10:00:00 (한국 시각)');
  assert.equal(snapshotDates['자료 조회 시각'], '2026-12-10 10:01:00 (한국 시각)');
  const measured = await root(page).evaluate(node => ({width: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth, canvas: getComputedStyle(document.body).backgroundColor,
    buttons: [...node.querySelectorAll('button')].map(button => {
      const bounds = button.getBoundingClientRect(); return {width: bounds.width, height: bounds.height,
        left: bounds.left, right: bounds.right, background: getComputedStyle(button).backgroundColor};
    }).filter(button => button.height > 0)}));
  const neutral = value => {const channels = value.match(/[\d.]+/g)?.slice(0, 3).map(Number);
    return channels?.length === 3 && channels.every(channel => Math.abs(channel - channels[0]) < 0.5);};
  assert(measured.scrollWidth <= measured.width + 1); assert(neutral(measured.canvas));
  for (const button of measured.buttons) {assert(neutral(button.background)); assert(button.width >= 48 && button.height >= 48);
    assert(button.left >= -1 && button.right <= measured.width + 1);}
  const displayed = await root(page).innerText();
  for (const hidden of [data.model.taskId, data.model.source.threadId, data.model.source.taskId, 'synthetic-phone-only', 'SYNTHETIC_ONLY']) assert(!displayed.includes(hidden));
  assert.equal(await root(page).locator('img').count(), 0, 'Reference images remain original links; no generated or fetched images');
  const prose = await page.evaluate(() => window.__jhHarness.result.content.filter(item => item.type === 'text').map(item => item.text).join('\n'));
  assert(prose.startsWith('🏴‍☠️ ' + data.model.assistantLabel + ':'));
  return {snapshotDates, ...measured, nativeIdentifiersHidden: true, imageRequests: 0};
}
async function sourceAction(page, source, transport = 'mcp') {
  const destination = source.ref, link = widget(page).locator('.jh-device-sources a[href="' + destination + '"]');
  assert.equal(await link.getAttribute('target'), '_blank'); assert.match(await link.getAttribute('rel'), /noopener/);
  assert(await link.evaluate(node => node.getBoundingClientRect().height >= 48), 'Accessible source link height');
  const before = (await snapshot(page)).openLinks.length;
  const returnVerified = await exerciseReturn(page, widget(page), link, snapshot, before);
  const state = await poll(() => snapshot(page), value => value.openLinks.length === before + 1, 'Original source handoff missing');
  const entry = state.openLinks.at(-1); assert.equal(entry.transport, transport);
  assert.equal(transport === 'mcp' ? entry.params.url : entry.options.href, destination);
  return {destination, transport, returnVerified, actualNavigation: false};
}
function checkMessage(entry, data, option, preview) {
  assert.equal(entry.params.role, 'user'); assert.deepEqual(entry.params.content, [{type: 'text', text: preview}]);
  const context = entry.contextAtSend?.structuredContent?.jhDeviceSelection;
  assert(context, 'Selection context must be acknowledged before ui/message');
  assert.deepEqual(Object.keys(context).sort(), ['confirmedSelection', 'selectedOptionId', 'sourceRevision', 'taskId']);
  assert.equal(context.taskId, data.model.taskId); assert.equal(context.sourceRevision, data.model.sourceRevision); assert.equal(context.selectedOptionId, option.id);
  assert.deepEqual(context.confirmedSelection, {schema: 'jh.a2ui.device-selection.v1', taskId: data.model.taskId,
    sourceRevision: data.model.sourceRevision, contextBinding: data.contextBinding, optionId: option.id});
  return {contextAcknowledgedBeforeMessage: true, visiblePromptContainsBindings: false, optionId: option.id};
}
function assertSelectionOnlyCheckpoint(host) {
  assert(host.widgetWrites.length > 0);
  for (const saved of host.widgetWrites) {
    assert.deepEqual(Object.keys(saved).sort(), ['contextBinding', 'delivery', 'handoff', 'schema', 'selectedOptionId', 'sourceRevision', 'taskId', 'view']);
    for (const hidden of ['observation', 'requestBinding', 'nativeCode', 'requestedAt', 'observedAt', 'checkedAt', 'commandId', 'deviceId'])
      assert(!JSON.stringify(saved).includes('"' + hidden + '"'));
  }
}
async function observation(page, data) {
  await poll(() => observationPanel(page).getAttribute('data-state'), value => value === data.model.observation.state, 'Native observation state missing');
  const observed = await observationPanel(page).evaluate(node => ({heading: node.querySelector('h2').textContent,
    caption: node.querySelector('caption').textContent, detail: node.querySelector('.jh-observation-detail').textContent,
    state: node.dataset.state, optionId: node.dataset.optionId,
    rows: Object.fromEntries([...node.querySelectorAll('tbody tr')].map(row => [row.querySelector('th').textContent, row.querySelector('td').textContent]))}));
  const expected = data.model.observation;
  assert.equal(observed.heading, '마지막 기기 응답'); assert.match(observed.caption, /조회 시각/);
  assert.equal(observed.detail, expected.detail); assert.equal(observed.rows['기기 응답 상태'], expected.label);
  assert.equal(observed.rows['응답 대상 설정'], data.model.options.find(option => option.id === expected.optionId)?.label || '미확인');
  assert.equal(observed.optionId, expected.optionId || '');
  const kst = value => value === null ? '미확인' :
    new Date(Date.parse(value) + 9 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ') + ' (한국 시각)';
  assert.equal(observed.rows['원 요청 시각'], kst(expected.requestedAt));
  assert.equal(observed.rows['기기 응답 시각'], kst(expected.observedAt));
  assert.equal(observed.rows['응답 기록 조회 시각'], kst(expected.checkedAt));
  for (const field of expected.values) assert.equal(observed.rows[field.label], field.value === null ? '미확인' : field.value);
  assert.equal(observed.rows['원 응답 코드'], undefined);
  return {...observed, originalObservedAt: expected.observedAt, originalCheckedAt: expected.checkedAt};
}
async function variant(page, name, optionId = 'option-a') {
  await page.evaluate(({name, optionId}) => window.__jhHarness.deliverVariant(name, optionId), {name, optionId});
  const data = await payload(page); return {data, observed: await observation(page, data)};
}

const cases = [
  {id: 'device-camera-response-isolation', width: 390, parameters: {domain: 'camera', widgetState: '1', delay: '200'}, run: async page => {
    const data = await payload(page), [first, second] = data.model.options;
    assert.equal(await widget(page).locator('button[aria-pressed="true"]').count(), 0);
    const before = await layout(page, data), initial = await observation(page, data);
    const selections = [await choose(page, first)], source = await sourceAction(page, first.sources[0]);
    selections.push(await choose(page, second, true));
    await review(page, data, second); await action(page, 'back').click(); await selected(page, second);
    await review(page, data, second); await action(page, 'cancel').click(); await selected(page, second);
    const local = await snapshot(page); assert.equal(local.contexts.length, 0); assert.equal(local.userMessages.length, 0);
    const preview = await review(page, data, second);
    const immediate = await action(page, 'confirm').evaluate(button => {
      const node = button.ownerDocument.getElementById('jh-a2ui-device-root'), startedAt = performance.now();
      button.click(); button.click(); const finishedAt = performance.now();
      return {startedAt, finishedAt, elapsedMs: finishedAt - startedAt, delivery: node.dataset.delivery};
    });
    assert.equal(immediate.delivery, 'context_pending');
    await poll(() => root(page).getAttribute('data-delivery'), value => value === 'accepted', 'Explicit request was not delivered');
    const host = await snapshot(page); assert.equal(host.userMessages.length, 1); assert.equal(host.contexts.length, 1);
    const handoff = checkMessage(host.userMessages[0], data, second, preview);
    assert(host.widgetWrites.some(saved => saved.delivery === 'sending'));
    assert.equal(await observationPanel(page).getAttribute('data-state'), 'not_requested', 'Chat receipt must not imply device acceptance');
    const responses = [];
    for (const name of ['applied', 'waiting', 'unknown']) {
      const next = await variant(page, name, first.id); responses.push(next.observed);
      assert.equal(next.data.model.sourceRevision, data.model.sourceRevision); await selected(page, second);
      assert.equal(await root(page).getAttribute('data-delivery'), 'accepted');
      assert.equal(next.observed.rows['응답 대상 설정'], first.label);
      assert.equal(await action(page, 'confirm').isDisabled(), true);
    }
    assertSelectionOnlyCheckpoint(await snapshot(page));
    await page.getByRole('button', {name: '검증 화면 다시 열기', exact: true}).click();
    await poll(() => root(page).getAttribute('data-delivery'), value => value === 'accepted', 'Accepted checkpoint was not restored');
    await selected(page, second); const reopenedObservation = await observation(page, await payload(page));
    assert.equal(reopenedObservation.originalCheckedAt, responses.at(-1).originalCheckedAt);
    await action(page, 'confirm').evaluate(button => button.click()); assert.equal((await snapshot(page)).userMessages.length, 1);
    return {before, initial, selections, source, localBrowsingMessages: 0, backAndCancelPreserveSelection: true,
      immediate, handoff, responses, reopenedObservation, observationIndependentOfSelectionAndDelivery: true, expectedUserMessageRequests: 1};
  }},
  {id: 'device-audio-pending-reopen', width: 360, parameters: {domain: 'audio', message: 'drop', widgetState: '1'}, run: async page => {
    const data = await payload(page), option = data.model.options[0], light = await layout(page, data);
    const selection = await choose(page, option), preview = await review(page, data, option); await action(page, 'confirm').click();
    const pending = await poll(() => snapshot(page), value => value.userMessages.length === 1, 'Synthetic dropped message was not received');
    checkMessage(pending.userMessages[0], data, option, preview); assert.equal(pending.widgetState.delivery, 'sending');
    const applied = await variant(page, 'applied', option.id);
    assert.equal(await root(page).getAttribute('data-delivery'), 'sending'); assertSelectionOnlyCheckpoint(await snapshot(page));
    await page.getByRole('button', {name: '검증 화면 다시 열기', exact: true}).click();
    await poll(() => root(page).getAttribute('data-delivery'), value => value === 'unknown', 'Pending recovery must remain uncertain');
    const reopened = await observation(page, await payload(page));
    assert.equal(reopened.originalCheckedAt, applied.observed.originalCheckedAt);
    assert.equal(reopened.originalObservedAt, applied.observed.originalObservedAt);
    assert.equal(await action(page, 'confirm').isDisabled(), true);
    const waiting = await variant(page, 'waiting', option.id), unknown = await variant(page, 'unknown', option.id);
    assert.equal(await root(page).getAttribute('data-delivery'), 'unknown');
    await action(page, 'back').click(); await selected(page, option);
    assert.equal(await buttonFor(page, data.model.options[1]).isDisabled(), true);
    await page.emulateMedia({colorScheme: 'dark'}); const dark = await layout(page, data); assert.notEqual(light.canvas, dark.canvas);
    await review(page, data, option); await action(page, 'confirm').evaluate(button => button.click());
    const after = await snapshot(page); assert.equal(after.userMessages.length, 1); assert.equal(after.contexts.length, 1);
    assert.equal(after.widgetState.delivery, 'unknown'); assertSelectionOnlyCheckpoint(after);
    return {light, dark, selection, applied: applied.observed, reopened, waiting: waiting.observed, unknown: unknown.observed,
      pendingSavedBeforeReopen: true, deliveryRemainsUnknown: true, noAutomaticOrButtonReplay: true, expectedUserMessageRequests: 1};
  }},
  {id: 'device-source-change-and-text-alternative', width: 1280, parameters: {domain: 'camera', delay: '1000'}, run: async page => {
    let data = await payload(page), option = data.model.options[0]; const desktop = await layout(page, data);
    await choose(page, option); await review(page, data, option);
    const immediate = await action(page, 'confirm').evaluate(button => {
      const node = button.ownerDocument.getElementById('jh-a2ui-device-root'); button.click();
      const delivery = node.dataset.delivery; window.parent.__jhHarness.deliverVariant('next-source', 'option-a'); return {delivery};
    });
    assert.equal(immediate.delivery, 'context_pending');
    await poll(() => root(page).getAttribute('data-source-changed'), value => value === 'true', 'Changed source did not invalidate confirmation');
    const afterAck = await poll(() => snapshot(page), value => value.contexts.length === 1 && value.pending === 0, 'Synthetic context ACK did not complete');
    assert.equal(afterAck.userMessages.length, 0); assert.equal(await root(page).getAttribute('data-delivery'), 'unknown');
    assert.equal(await action(page, 'confirm').isDisabled(), true); assert.match(await root(page).innerText(), /선택 원자료가 바뀌어/);
    await selected(page, option);
    data = await load(page, {domain: 'camera', invalidCatalog: '1', message: 'unsupported'}); option = data.model.options[0];
    assert.match(await widget(page).locator('.jh-fallback').innerText(), /🏴‍☠️ 카비서: 설정 선택과 기기 응답/);
    await choose(page, option); await review(page, data, option);
    assert.equal(await action(page, 'confirm').isDisabled(), true); assert.match(await root(page).innerText(), /문구나 설정 번호/);
    const fallbackSource = await sourceAction(page, option.sources[0]);
    assert.equal((await snapshot(page)).userMessages.length, 0);
    data = await load(page, {domain: 'camera', mode: 'openai'}); option = data.model.options[0];
    await choose(page, option); await review(page, data, option); assert.equal(await action(page, 'confirm').isDisabled(), true);
    const legacySource = await sourceAction(page, option.sources[0], 'openai'), compatibility = await snapshot(page);
    assert.equal(compatibility.userMessages.length, 0); assert.equal(compatibility.contexts.length, 0);
    return {desktop, immediate, changedSourceBlocksPendingMessage: true, retainedOldSelectionCannotExecute: true,
      fallbackSource, legacySource, catalogTextAndSourcesPreserved: true, legacyMessageFallback: false, expectedUserMessageRequests: 0};
  }},
];

try {
  server = await startHarness(); browser = await chromium.launch({headless: true}); report.browserVersion = browser.version();
  for (const scenario of cases) {
    const startedAt = Date.now(), external = [], errors = [], methods = [];
    const context = await browser.newContext({viewport: {width: scenario.width, height: 900}, deviceScaleFactor: 1,
      colorScheme: 'light', locale: 'ko-KR', serviceWorkers: 'block'});
    const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
    await context.exposeBinding('__recordDeviceRequest', (_source, method) => {methods.push(method);});
    await context.addInitScript(() => window.addEventListener('message', event => {
      if (event.data?.jsonrpc === '2.0' && ['tools/call', 'ui/message'].includes(event.data.method))
        void window.__recordDeviceRequest(event.data.method);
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
