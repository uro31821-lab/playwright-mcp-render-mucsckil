/** Synthetic same-task handoff only. Passing runs emit JSON, never images. */
import assert from 'node:assert/strict';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright';
import {startHarness} from './server.mjs';

const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--output')) throw Error('Usage: node browser-check/handoff-run.mjs [--output DIRECTORY]');
const output = path.resolve(args[1] || 'artifacts/jh-a2ui-browser/handoff'); mkdirSync(output, {recursive: true});
const report = {schema: 'JH_A2UI_HANDOFF_SYNTHETIC_BROWSER_V1', startedAt: new Date().toISOString(),
  synthetic: true, realTaskData: false, actualExternalQueries: 0, actualAuthenticationOrPayment: false,
  chatgptAcceptance: 'not_run', phoneAcceptance: 'not_run', productionChanged: false,
  screenshotsByDefault: false, externalNetworkRequests: 0, hostToolCalls: 0,
  hostUserMessageRequests: 0, cases: [], diagnostics: []};
let server, browser;
const widget = page => page.frameLocator('#revenue-widget');
const root = page => widget(page).locator('#jh-a2ui-handoff-root');
const snapshot = page => page.evaluate(() => window.__jhHarness.snapshot());
const payload = page => page.evaluate(() => window.__jhHarness.result.structuredContent);
const buttonFor = (page, item) => widget(page).locator('button[data-action-id="' + item.id + '"]');
const action = (page, name) => widget(page).locator('button[data-action="' + name + '"]');
const kst = value => value === null ? '원자료에 시각 없음' :
  new Date(Date.parse(value) + 9 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ') + ' (한국 시각)';
const poll = async (operation, predicate, message) => {
  const end = Date.now() + 8000; let last;
  do {last = await operation(); if (predicate(last)) return last; await new Promise(resolve => setTimeout(resolve, 25));} while (Date.now() < end);
  assert.fail(message + ': ' + JSON.stringify(last));
};
async function load(page, parameters) {
  await page.goto(server.origin + '/?' + new URLSearchParams({view: 'handoff', mode: 'mcp', ...parameters}), {waitUntil: 'domcontentloaded'});
  await widget(page).locator('.jh-handoff-table').waitFor({state: 'visible', timeout: 8000}); return payload(page);
}
async function selected(page, item) {
  await poll(() => buttonFor(page, item).getAttribute('aria-pressed'), value => value === 'true', 'Selected action missing');
  assert.equal(await widget(page).locator('button[aria-pressed="true"]').count(), 1);
  assert.equal(await widget(page).locator('.jh-handoff-detail').getAttribute('data-action-id'), item.id);
}
async function choose(page, item, keyboard = false) {
  if (keyboard) {
    await buttonFor(page, item).focus(); await page.keyboard.press('Enter'); await selected(page, item);
    assert.equal(await root(page).evaluate(node => node.ownerDocument.activeElement?.dataset.actionId), item.id);
    return {actionId: item.id, operation: 'Enter on focused action', focusPreserved: true};
  }
  const timing = await buttonFor(page, item).evaluate(button => {
    const doc = button.ownerDocument, startedAt = performance.now(); button.click();
    const selectedActionId = doc.querySelector('button[aria-pressed="true"]')?.dataset.actionId;
    const detailActionId = doc.querySelector('.jh-handoff-detail')?.dataset.actionId, finishedAt = performance.now();
    return {startedAt, finishedAt, elapsedMs: finishedAt - startedAt, selectedActionId, detailActionId};
  });
  await selected(page, item); assert.equal(timing.selectedActionId, item.id); assert.equal(timing.detailActionId, item.id);
  return {...timing, clock: 'iframe performance.now', operation: 'DOM selection and immediate detail observation'};
}
async function review(page, data, item) {
  await action(page, 'review').click(); await widget(page).locator('.jh-handoff-review').waitFor({state: 'visible'});
  const preview = await widget(page).locator('.jh-message-preview').innerText();
  assert(preview.includes(item.label)); assert(preview.includes(data.model.subject.label));
  assert(preview.includes('인증·결제 승인이나 외부 실행 권한을 부여하지 않습니다'));
  for (const hidden of [data.model.taskId, data.model.sourceRevision, data.contextBinding, 'confirmedSelection', '"resolution"']) assert(!preview.includes(hidden));
  assert(!preview.includes('{') && !preview.includes('}'));
  return preview;
}
async function records(page, data) {
  const table = widget(page).locator('.jh-handoff-records');
  assert.equal(await table.locator('tbody > tr').count(), data.model.records.length);
  const verified = [];
  for (const record of data.model.records) {
    const row = table.locator('tr[data-record-id="' + record.id + '"]');
    const observed = await row.evaluate(node => ({state: node.dataset.state,
      label: node.querySelector('th').textContent, statusLabel: node.querySelector('.jh-record-state').textContent,
      detail: node.querySelector('.jh-record-text').textContent,
      fields: [...node.querySelectorAll('.jh-field-list dt')].map(term => ({label: term.textContent, value: term.nextElementSibling.textContent})),
      times: [...node.children[2].querySelectorAll('p')].map(part => part.textContent)}));
    assert.equal(observed.state, record.state); assert.equal(observed.label, record.label); assert.equal(observed.statusLabel, record.statusLabel);
    assert.equal(observed.detail, record.detail); assert.deepEqual(observed.fields, record.fields.map(field => ({label: field.label, value: field.value === null ? '미확인' : field.value})));
    assert.deepEqual(observed.times, ['원 기록: ' + kst(record.recordedAt), '조회: ' + kst(record.checkedAt)]);
    verified.push({id: record.id, state: observed.state, originalDetailLength: observed.detail.length,
      originalRecordedAt: record.recordedAt, originalCheckedAt: record.checkedAt, exactFields: observed.fields});
  }
  assert.equal(data.model.safety.currentExternalResultVerified, false);
  return verified;
}
async function layout(page, data) {
  const actions = widget(page).locator('.jh-handoff-table'); assert.equal(await actions.locator('tbody tr').count(), data.model.actions.length);
  for (const item of data.model.actions) {
    const rowText = await actions.locator('tr[data-action-id="' + item.id + '"]').textContent();
    assert(rowText.includes(item.label)); assert(rowText.includes(item.detail));
  }
  const dates = await widget(page).locator('.jh-handoff-snapshot').evaluate(node => Object.fromEntries(
    [...node.querySelectorAll(':scope > dl > dt')].map(term => [term.textContent, term.nextElementSibling.textContent])));
  assert.equal(dates['원자료 기록 시각'], kst(data.model.source.recordedAt)); assert.equal(dates['자료 조회 시각'], kst(data.model.source.observedAt));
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
  const visible = await root(page).innerText();
  for (const hidden of [data.model.taskId, data.model.sourceRevision, data.contextBinding]) assert(!visible.includes(hidden));
  if (!data.model.source.ref.startsWith('https://')) assert(!visible.includes(data.model.source.ref));
  assert.equal(await root(page).locator('input,textarea,select,form,img,iframe').count(), 0);
  const prose = await page.evaluate(() => window.__jhHarness.result.content.filter(item => item.type === 'text').map(item => item.text).join('\n'));
  assert(prose.startsWith('🏴‍☠️ 비서관리비서:'));
  return {dates, ...measured, credentialInputs: 0, images: 0, sourceKind: data.model.source.kind};
}
async function sourceAction(page, source, transport = 'mcp') {
  const link = widget(page).locator('.jh-handoff-sources a[href="' + source.ref + '"]');
  assert.equal(await link.getAttribute('target'), '_blank'); assert.match(await link.getAttribute('rel'), /noopener/);
  const before = (await snapshot(page)).openLinks.length; await link.click();
  const state = await poll(() => snapshot(page), value => value.openLinks.length === before + 1, 'Original source handoff missing');
  const entry = state.openLinks.at(-1); assert.equal(entry.transport, transport);
  assert.equal(transport === 'mcp' ? entry.params.url : entry.options.href, source.ref);
  return {destination: source.ref, transport, actualNavigation: false};
}
function checkMessage(entry, data, item, preview) {
  assert.equal(entry.params.role, 'user'); assert.deepEqual(entry.params.content, [{type: 'text', text: preview}]);
  const context = entry.contextAtSend?.structuredContent?.jhHandoffSelection;
  assert(context, 'A complete handoff context must be acknowledged before ui/message');
  assert.deepEqual(Object.keys(context).sort(), ['confirmedSelection', 'selectedActionId', 'sourceRevision', 'taskId']);
  assert.equal(context.taskId, data.model.taskId); assert.equal(context.sourceRevision, data.model.sourceRevision); assert.equal(context.selectedActionId, item.id);
  assert.deepEqual(context.confirmedSelection, {schema: 'jh.a2ui.handoff-selection.v1', taskId: data.model.taskId,
    sourceRevision: data.model.sourceRevision, contextBinding: data.contextBinding, actionId: item.id});
  return {contextAcknowledgedBeforeMessage: true, actionId: item.id, grantsApproval: false};
}
function checkpointOnly(host) {
  assert(host.widgetWrites.length > 0);
  for (const saved of host.widgetWrites) {
    assert.deepEqual(Object.keys(saved).sort(), ['contextBinding', 'delivery', 'handoff', 'lastReadAt', 'recheckRequired',
      'retiredRevisions', 'schema', 'selectedActionId', 'sourceRevision', 'taskId', 'view']);
    for (const forbidden of ['records', 'safety', 'subject', 'fields', 'statusLabel', 'resolution', 'password', 'pin', 'otp'])
      assert(!JSON.stringify(saved).includes('"' + forbidden + '"'));
  }
}
async function deliver(page, name) {await page.evaluate(name => window.__jhHarness.deliverVariant(name), name); return payload(page);}
async function acceptedRevision(page, data) {
  await poll(() => root(page).getAttribute('data-source-revision'), value => value === data.model.sourceRevision, 'New source facts were not displayed');
}

const cases = [
  {id: 'handoff-station-changed-and-uncertain', width: 390, parameters: {domain: 'station', widgetState: '1', delay: '1000'}, run: async page => {
    const base = await payload(page), item = base.model.actions[0], initial = await layout(page, base), initialRecords = await records(page, base);
    assert.equal(await widget(page).locator('button[aria-pressed="true"]').count(), 0);
    const selection = await choose(page, item, true); await review(page, base, item); await action(page, 'back').click(); await selected(page, item);
    await review(page, base, item); await action(page, 'cancel').click(); await selected(page, item);
    const local = await snapshot(page); assert.equal(local.contexts.length, 0); assert.equal(local.userMessages.length, 0);
    await review(page, base, item);
    const immediate = await action(page, 'confirm').evaluate(button => {
      const node = button.ownerDocument.getElementById('jh-a2ui-handoff-root'), startedAt = performance.now(); button.click();
      const delivery = node.dataset.delivery; window.parent.__jhHarness.deliverVariant('changed');
      const finishedAt = performance.now(); return {startedAt, finishedAt, elapsedMs: finishedAt - startedAt, delivery};
    });
    assert.equal(immediate.delivery, 'context_pending'); const changed = await payload(page); await acceptedRevision(page, changed);
    await poll(() => root(page).getAttribute('data-delivery'), value => value === 'unknown', 'Changed source did not lock the pending delivery');
    assert.equal(await root(page).getAttribute('data-view'), 'browse'); await selected(page, item);
    const changedRecords = await records(page, changed);
    const acknowledged = await poll(() => snapshot(page), value => value.contexts.length === 1 && value.pending === 0, 'Original context ACK did not finish');
    assert.equal(acknowledged.userMessages.length, 0);
    await deliver(page, 'old'); assert.equal(await root(page).getAttribute('data-source-revision'), changed.model.sourceRevision);
    await records(page, changed);
    await deliver(page, 'equal-conflict');
    await poll(() => root(page).getAttribute('data-recheck-required'), value => value === 'true', 'Equal-time conflict did not require recheck');
    assert.equal(await root(page).getAttribute('data-source-revision'), changed.model.sourceRevision); await records(page, changed);
    assert.equal(await action(page, 'review').isDisabled(), true);
    const unknown = await deliver(page, 'unknown'); await acceptedRevision(page, unknown);
    assert.equal(await root(page).getAttribute('data-recheck-required'), 'false');
    assert.equal(await root(page).getAttribute('data-delivery'), 'unknown'); const unknownRecords = await records(page, unknown);
    await review(page, unknown, unknown.model.actions.find(action => action.id === item.id));
    assert.equal(await action(page, 'confirm').isDisabled(), true); checkpointOnly(await snapshot(page));
    await page.getByRole('button', {name: '검증 화면 다시 열기', exact: true}).click();
    await poll(() => root(page).getAttribute('data-delivery'), value => value === 'unknown', 'Uncertain delivery was not restored');
    await records(page, unknown); await action(page, 'confirm').evaluate(button => button.click());
    assert.equal((await snapshot(page)).userMessages.length, 0);
    return {initial, initialRecords, selection, immediate, changedRecords, unknownRecords,
      sourceChangeStopsOldAckMessage: true, oldRevisionIgnored: true, equalTimeConflictBlocked: true,
      unresolvedDeliverySurvivesFreshFactsAndReopen: true, expectedUserMessageRequests: 0};
  }},
  {id: 'handoff-pickle-refund-and-support', width: 1280, parameters: {domain: 'pickle', producer: 'refund_trace', widgetState: '1'}, run: async page => {
    let data = await payload(page), item = data.model.actions[0]; const desktop = await layout(page, data), refundRecords = await records(page, data);
    assert.equal(data.model.source.kind, 'supplied_report'); assert(data.model.records.some(record => record.state === 'pending'));
    const selection = await choose(page, item), preview = await review(page, data, item), original = data;
    await action(page, 'confirm').evaluate(button => {button.click(); button.click();});
    await poll(() => root(page).getAttribute('data-delivery'), value => value === 'accepted', 'Explicit report handoff missing');
    let host = await snapshot(page); assert.equal(host.userMessages.length, 1); checkMessage(host.userMessages[0], data, item, preview);
    assert(host.widgetWrites.some(saved => saved.delivery === 'sending')); const source = await sourceAction(page, data.model.source);
    const changed = await deliver(page, 'changed'); await acceptedRevision(page, changed);
    assert.equal(await root(page).getAttribute('data-view'), 'browse'); assert.equal(await root(page).getAttribute('data-delivery'), 'accepted');
    await selected(page, item); await records(page, changed);
    host = await snapshot(page); assert.equal(host.widgetState.handoff.sourceRevision, original.model.sourceRevision); checkpointOnly(host);
    await page.getByRole('button', {name: '검증 화면 다시 열기', exact: true}).click();
    await poll(() => root(page).getAttribute('data-delivery'), value => value === 'accepted', 'Accepted task lock was not restored');
    await selected(page, item); await review(page, changed, item); assert.equal(await action(page, 'confirm').isDisabled(), true);
    await action(page, 'confirm').evaluate(button => button.click()); assert.equal((await snapshot(page)).userMessages.length, 1);
    data = await load(page, {domain: 'pickle', producer: 'support_follow', message: 'drop', widgetState: '1'}); item = data.model.actions[0];
    const supportRecords = await records(page, data); await choose(page, item); const supportPreview = await review(page, data, item);
    assert(supportPreview.includes('새 외부 조회·발송 요청이 아닙니다')); await action(page, 'confirm').click();
    const pending = await poll(() => snapshot(page), value => value.userMessages.length === 1, 'Synthetic report message was not observed');
    checkMessage(pending.userMessages[0], data, item, supportPreview); assert.equal(pending.widgetState.delivery, 'sending');
    await page.getByRole('button', {name: '검증 화면 다시 열기', exact: true}).click();
    await poll(() => root(page).getAttribute('data-delivery'), value => value === 'unknown', 'Pending report delivery became replayable');
    await action(page, 'back').click(); await page.emulateMedia({colorScheme: 'dark'}); const dark = await layout(page, data);
    assert.notEqual(desktop.canvas, dark.canvas); await review(page, data, item); assert.equal(await action(page, 'confirm').isDisabled(), true);
    await action(page, 'confirm').evaluate(button => button.click()); assert.equal((await snapshot(page)).userMessages.length, 1);
    checkpointOnly(await snapshot(page));
    return {desktop, dark, refundRecords, supportRecords, selection, source, exactOriginalTextAndUnits: true,
      reportNeverPromotedToCurrentExternalVerification: true, acceptedAndPendingReopenNoReplay: true, expectedUserMessageRequests: 2};
  }},
  {id: 'handoff-text-and-legacy-alternative', width: 360, parameters: {domain: 'pickle', producer: 'support_follow', invalidCatalog: '1', message: 'unsupported'}, run: async page => {
    let data = await payload(page), item = data.model.actions[0]; const mobile = await layout(page, data);
    assert.match(await widget(page).locator('.jh-fallback').textContent(), /🏴‍☠️ 비서관리비서: 같은 업무 이어가기/);
    const original = data.model.records.find(record => record.id === 'report-original');
    if (original) assert((await widget(page).locator('.jh-fallback').textContent()).includes(original.detail));
    const selection = await choose(page, item); await review(page, data, item);
    assert.equal(await action(page, 'confirm').isDisabled(), true); assert.match(await root(page).innerText(), /문구나 선택 번호/);
    const source = await sourceAction(page, data.model.source); assert.equal((await snapshot(page)).userMessages.length, 0);
    data = await load(page, {domain: 'station', mode: 'openai'}); item = data.model.actions[0];
    await records(page, data); await choose(page, item); await review(page, data, item);
    assert.equal(await action(page, 'confirm').isDisabled(), true);
    const originalSource = data.model.records.flatMap(record => record.sources).find(source => source.ref.startsWith('https://'));
    assert(originalSource); const legacySource = await sourceAction(page, originalSource, 'openai');
    const legacy = await snapshot(page); assert.equal(legacy.contexts.length, 0); assert.equal(legacy.userMessages.length, 0);
    return {mobile, selection, source, legacySource, originalTextAndReferencesPreserved: true,
      credentialInputs: 0, legacyMessageFallback: false, expectedUserMessageRequests: 0};
  }},
];

try {
  server = await startHarness(); browser = await chromium.launch({headless: true}); report.browserVersion = browser.version();
  for (const scenario of cases) {
    const startedAt = Date.now(), external = [], errors = [], methods = [];
    const context = await browser.newContext({viewport: {width: scenario.width, height: 900}, deviceScaleFactor: 1,
      colorScheme: 'light', locale: 'ko-KR', serviceWorkers: 'block'});
    const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
    await context.exposeBinding('__recordHandoffRequest', (_source, method) => {methods.push(method);});
    await context.addInitScript(() => window.addEventListener('message', event => {
      if (event.data?.jsonrpc === '2.0' && ['tools/call', 'ui/message'].includes(event.data.method))
        void window.__recordHandoffRequest(event.data.method);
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
