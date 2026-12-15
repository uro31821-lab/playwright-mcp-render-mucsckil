import {exerciseReturn} from './source-return.mjs';
/** Synthetic same-task handoff only. Passing runs emit JSON, never images. */
import assert from 'node:assert/strict';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright';
import {startHarness} from './server.mjs';
import {syntheticMetadata, syntheticSession} from '../fixtures.mjs';
import {createHandoffResolveHandler} from '../handoff/bridge.mjs';

const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--output')) throw Error('Usage: node browser-check/handoff-run.mjs [--output DIRECTORY]');
const output = path.resolve(args[1] || 'artifacts/jh-a2ui-browser/handoff'); mkdirSync(output, {recursive: true});
const report = {schema: 'JH_A2UI_HANDOFF_SYNTHETIC_BROWSER_V1', startedAt: new Date().toISOString(),
  nodeVersion: process.versions.node,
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
async function actionDetails(page, item, detail = widget(page).locator('.jh-handoff-detail')) {
  const observed = await detail.evaluate(node => ({text: node.textContent,
    fields: [...node.querySelectorAll('.jh-field-list dt')].map(term => ({label: term.textContent, value: term.nextElementSibling.textContent}))}));
  assert(observed.text.includes(item.detail), 'Selected action retains its original explanation');
  assert.deepEqual(observed.fields, item.fields.map(field => ({label: field.label, value: field.value === null ? '미확인' : field.value})));
}
async function choose(page, item, keyboard = false) {
  if (keyboard) {
    await buttonFor(page, item).focus(); await page.keyboard.press('Enter'); await selected(page, item);
    await actionDetails(page, item);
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
  await actionDetails(page, item);
  return {...timing, clock: 'iframe performance.now', operation: 'DOM selection and immediate detail observation'};
}
async function review(page, data, item, activation = 'click') {
  if (activation === 'keyboard') await action(page, 'review').press('Enter');
  else if (activation === 'touch') await action(page, 'review').tap();
  else await action(page, 'review').click();
  await widget(page).locator('.jh-handoff-review').waitFor({state: 'visible'});
  const preview = await widget(page).locator('.jh-message-preview').innerText();
  assert(preview.includes(item.label)); assert(preview.includes(data.model.subject.label));
  assert(preview.includes('인증·결제 승인이나 외부 실행 권한을 부여하지 않습니다'));
  for (const hidden of [data.model.taskId, data.model.sourceRevision, data.contextBinding, 'confirmedSelection', '"resolution"']) assert(!preview.includes(hidden));
  assert(!preview.includes('{') && !preview.includes('}'));
  return preview;
}
async function expanded(details, operation) {
  const wasOpen = await details.getAttribute('open') !== null;
  if (!wasOpen) await details.locator(':scope > summary').click();
  try {return await operation();}
  finally {if (!wasOpen) await details.locator(':scope > summary').click();}
}
async function records(page, data) {
  const section = widget(page).locator('.jh-handoff-records');
  assert.equal(await section.locator('.jh-record-details[data-record-id]').count(), data.model.records.length);
  const verified = [];
  await expanded(section.locator('.jh-all-record-details'), async () => {
    for (const record of data.model.records) {
      const row = section.locator('tr[data-record-id="' + record.id + '"]');
      if (await row.count()) {
        assert.equal(await row.getAttribute('data-state'), record.state);
        assert.equal(await row.locator('th').textContent(), record.label);
        assert.equal(await row.locator('.jh-record-state').textContent(), record.statusLabel);
      }
      const detail = section.locator('.jh-record-details[data-record-id="' + record.id + '"]');
      await expanded(detail, async () => {
        await detail.locator('.jh-record-text').waitFor({state: 'visible'});
        const observed = await detail.evaluate(node => ({
          detail: node.querySelector('.jh-record-text').textContent,
          fields: [...node.querySelectorAll('.jh-field-list dt')].map(term => ({label: term.textContent, value: term.nextElementSibling.textContent})),
          times: [...node.querySelectorAll('.jh-record-times dt')].map(term => term.textContent + ': ' + term.nextElementSibling.textContent)}));
        assert.equal(observed.detail, record.detail);
        assert.deepEqual(observed.fields, record.fields.map(field => ({label: field.label, value: field.value === null ? '미확인' : field.value})));
        assert.deepEqual(observed.times, ['원 기록: ' + kst(record.recordedAt), '조회: ' + kst(record.checkedAt)]);
        verified.push({id: record.id, state: record.state, originalDetailLength: observed.detail.length,
          originalRecordedAt: record.recordedAt, originalCheckedAt: record.checkedAt, exactFields: observed.fields,
          originalReadAfterDisclosure: true});
      });
    }
  });
  assert.equal(data.model.safety.currentExternalResultVerified, false);
  return verified;
}
async function layout(page, data) {
  const actions = widget(page).locator('.jh-handoff-table');
  assert.equal(await actions.locator('button[data-action-id]').count(), data.model.actions.length);
  for (const item of data.model.actions) {
    assert.equal(await buttonFor(page, item).getAttribute('aria-label'), item.label);
  }
  const source = widget(page).locator('.jh-handoff-snapshot');
  const dates = await expanded(source.locator('.jh-source-details'), async () => source.evaluate(node => Object.fromEntries(
    [...node.querySelectorAll('dl > dt')].map(term => [term.textContent, term.nextElementSibling.textContent]))));
  assert.equal(dates['원자료 기록 시각'], kst(data.model.source.recordedAt)); assert.equal(dates['자료 조회 시각'], kst(data.model.source.observedAt));
  const measured = await root(page).evaluate(node => ({width: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth, canvas: getComputedStyle(document.body).backgroundColor,
    buttons: [...node.querySelectorAll('button')].map(button => {
      const bounds = button.getBoundingClientRect(); return {width: bounds.width, height: bounds.height,
        left: bounds.left, right: bounds.right, background: getComputedStyle(button).backgroundColor};
    }).filter(button => button.height > 0),
    groupedPanels: [...node.querySelectorAll('.jh-handoff-snapshot,.jh-handoff-records,.jh-handoff-table,.jh-handoff-sources')]
      .map(panel => ({className: panel.className, background: getComputedStyle(panel).backgroundColor,
        borderRadius: parseFloat(getComputedStyle(panel).borderTopLeftRadius), padding: parseFloat(getComputedStyle(panel).paddingLeft)}))}));
  const neutral = value => {const channels = value.match(/[\d.]+/g)?.slice(0, 3).map(Number);
    return channels?.length === 3 && channels.every(channel => Math.abs(channel - channels[0]) < 0.5);};
  assert(measured.scrollWidth <= measured.width + 1); assert(neutral(measured.canvas));
  assert(measured.groupedPanels.length >= 4, 'Semantic source, records, choices and evidence groups are separate');
  for (const panel of measured.groupedPanels) {
    assert(neutral(panel.background) && panel.background !== measured.canvas,
      'Every related group uses a neutral, softly tinted panel rather than bare white');
    assert(panel.borderRadius >= 8 && panel.padding >= 10, 'Groups have a visibly bounded, compact card surface');
  }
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
async function compactRefund(page, data) {
  const section = widget(page).locator('.jh-handoff-records'), table = section.locator('table.jh-record-summary');
  const refunds = data.model.records.filter(record => /^refund-\d+$/.test(record.id));
  assert.equal(refunds.length, 3, 'Mobile fixture keeps all three original currency rows');
  assert.equal(await table.locator('thead th').count(), 2, 'Initial record summary has at most two meaningful columns');
  assert.equal(await table.locator('tbody > tr').count(), 3, 'Original report prose does not become duplicate summary rows');
  assert.equal(await section.locator('.jh-all-record-details').getAttribute('open'), null);
  assert.equal(await section.locator('.jh-record-details[open]').count(), 0);
  assert.equal(await widget(page).locator('.jh-source-details').getAttribute('open'), null);
  const visible = await root(page).innerText();
  assert(!/\b\d{2}:\d{2}:\d{2}\b/.test(visible), 'Second-level original times start inside closed details');
  const summary = data.model.records.find(record => record.id === 'report-summary');
  assert(visible.includes(summary.detail), 'Synthetic/source report summary and original total count remain visible');
  const settlement = summary.fields.find(field => field.label === '원보고서상 정산 종결');
  assert(visible.includes(settlement.value === null ? '미확인' : settlement.value));
  const rows = [];
  for (const record of refunds) {
    const row = table.locator('tr[data-record-id="' + record.id + '"]');
    assert.equal(await row.locator(':scope > th, :scope > td').count(), 2);
    assert.equal(await row.getAttribute('data-state'), record.state);
    assert.equal(await row.locator('.jh-record-state').innerText(), record.statusLabel);
    const preview = await row.locator('.jh-record-preview').innerText();
    const remaining = record.fields.find(field => field.label === '남은 환급');
    assert(remaining); assert(preview.includes(remaining.value === null ? '미확인' : remaining.value));
    assert(preview.includes('남은 환급'), 'Remaining amount has a visible meaning, not a bare number');
    if (record.state === 'completed_record') {
      const net = record.fields.find(field => field.label === '순반영 기록');
      assert(preview.includes(net.value)); assert.equal(record.statusLabel, '원보고서상 대조 완료');
    }
    if (record.id === 'refund-3') {
      assert.equal(record.state, 'pending'); assert.equal(record.statusLabel, '대기·가환급 확인 필요');
      assert(preview.includes('처리 대기')); assert(preview.includes('1,000점'));
    }
    for (const label of ['미매입 가승인', '가승인 취소 · 입금 제외', '재청구·환급 취소'])
      assert(!preview.includes(label), 'Unnecessary zero-valued field stays in disclosure: ' + label);
    rows.push({id: record.id, originalState: record.state, statusLabel: record.statusLabel, remaining: remaining.value, preview});
  }
  for (const record of data.model.records) {
    const detail = section.locator('.jh-record-details[data-record-id="' + record.id + '"]');
    assert.equal(await detail.locator('.jh-record-text').isVisible(), false);
    assert.equal(await detail.locator('.jh-field-list').isVisible(), false);
    assert.equal(await detail.locator('.jh-record-times').isVisible(), false);
  }
  assert.equal(data.model.safety.currentExternalResultVerified, false);
  return {summaryColumns: 2, refundRows: rows, fullOriginalFieldsInitiallyClosed: true,
    secondPrecisionTimesInitiallyClosed: true, noExternalSuccessPromotion: true};
}
async function mobileTypography(page, data, scale) {
  const values = data.model.records.filter(record => /^refund-\d+$/.test(record.id)).map(record => ({
    id: record.id, value: record.fields.find(field => field.label === '남은 환급').value}));
  const measured = await root(page).evaluate((node, values) => {
    const doc = node.ownerDocument, win = doc.defaultView, table = node.querySelector('table.jh-record-summary');
    const fontSize = parseFloat(win.getComputedStyle(doc.documentElement).fontSize);
    function textRange(container, text) {
      const walker = doc.createTreeWalker(container, 4); let part;
      while ((part = walker.nextNode())) {
        const start = part.textContent.indexOf(text); if (start < 0) continue;
        const range = doc.createRange(); range.setStart(part, start); range.setEnd(part, start + text.length);
        const rects = [...range.getClientRects()].filter(rect => rect.width && rect.height);
        const lines = [];
        for (const rect of rects) {const y = rect.top + rect.height / 2;
          if (!lines.some(previous => Math.abs(previous - y) < fontSize / 2)) lines.push(y);}
        return {text, lineCount: lines.length, left: Math.min(...rects.map(rect => rect.left)),
          right: Math.max(...rects.map(rect => rect.right))};
      }
      return null;
    }
    const amounts = values.map(({id, value}) => {
      const row = [...table.tBodies[0].rows].find(row => row.dataset.recordId === id), cell = row.cells[1];
      const bounds = cell.getBoundingClientRect();
      return {id, ...textRange(row.querySelector('.jh-record-preview'), value), cellLeft: bounds.left, cellRight: bounds.right};
    });
    // A typography-only synthetic label probe; no model, source revision or
    // handoff context is changed. Restore the exact original DOM text afterward.
    const label = table.tBodies[0].rows[2].cells[0], original = label.textContent;
    label.textContent = '장기 환급 확인이 필요한 포인트 원결제 3';
    let words, labelWidth, wordBreak;
    try {
      words = ['장기', '환급', '확인이', '필요한', '포인트', '원결제'].map(word => textRange(label, word));
      labelWidth = label.getBoundingClientRect().width; wordBreak = win.getComputedStyle(label).wordBreak;
    } finally {label.textContent = original;}
    return {width: doc.documentElement.clientWidth, scrollWidth: doc.documentElement.scrollWidth,
      fontSize, tableWidth: table.getBoundingClientRect().width, recordAreaWidth: node.querySelector('.jh-handoff-records').clientWidth,
      rows: [...table.tBodies[0].rows].map(row => ({cells: row.cells.length,
        widths: [...row.cells].map(cell => cell.getBoundingClientRect().width)})), amounts,
      longLabelProbe: {text: '장기 환급 확인이 필요한 포인트 원결제 3', labelWidth, wordBreak, words, scope: 'synthetic DOM typography only'}};
  }, values);
  assert(measured.fontSize >= 15.9 * scale && measured.fontSize <= 16.1 * scale, 'User-requested 16px base typography must survive proportional accessibility enlargement');
  assert(measured.scrollWidth <= measured.width + 1, 'No document horizontal scroll');
  assert(measured.tableWidth <= measured.recordAreaWidth + 1, 'Summary table itself fits, without a nested horizontal scroller');
  for (const row of measured.rows) {assert.equal(row.cells, 2); assert(row.widths[1] > row.widths[0], 'Result column gets more space than the label');}
  for (const amount of measured.amounts) {
    assert.equal(amount.lineCount, 1, 'Remaining amount and currency stay on one line: ' + JSON.stringify(amount));
    assert(amount.left >= amount.cellLeft - 1 && amount.right <= amount.cellRight + 1, 'Exact amount is not clipped');
  }
  for (const word of measured.longLabelProbe.words)
    assert.equal(word?.lineCount, 1, 'Korean words do not split character by character: ' + JSON.stringify(word));
  const longField = await expanded(widget(page).locator('.jh-all-record-details'), async () =>
    expanded(widget(page).locator('.jh-record-details[data-record-id="refund-3"]'), async () => {
      const term = widget(page).locator('.jh-record-details[data-record-id="refund-3"] dt').filter({hasText: '가승인 취소 · 입금 제외'});
      return term.evaluate(node => {
        const rect = node.getBoundingClientRect(), style = getComputedStyle(node);
        return {text: node.textContent, width: rect.width, fontSize: parseFloat(style.fontSize),
          wordBreak: style.wordBreak, scrollWidth: node.scrollWidth, clientWidth: node.clientWidth};
      });
    }));
  assert(longField.width >= longField.fontSize * 3, 'A long original field label has room for complete Korean words');
  assert(longField.scrollWidth <= longField.clientWidth + 1, 'Expanded original label remains unclipped');
  return {...measured, expandedLongField: longField, scale,
    scalingMethod: scale === 1 ? 'default CSS text size' : 'CSS root font enlarged to 125%; not an Android system-setting observation',
    scope: 'DOM geometry and original-data checks; visual review remains separate'};
}
async function sourceAction(page, source, transport = 'mcp') {
  const link = widget(page).locator('.jh-handoff-sources a[href="' + source.ref + '"]');
  assert.equal(await link.getAttribute('target'), '_blank'); assert.match(await link.getAttribute('rel'), /noopener/);
  if (transport === 'mcp') assert(await link.evaluate(node => node.getBoundingClientRect().height >= 48), 'Accessible source link height');
  const before = (await snapshot(page)).openLinks.length;
  const returnVerified = await exerciseReturn(page, widget(page), link, snapshot, before);
  const state = await poll(() => snapshot(page), value => value.openLinks.length === before + 1, 'Original source handoff missing');
  const entry = state.openLinks.at(-1); assert.equal(entry.transport, transport);
  assert.equal(transport === 'mcp' ? entry.params.url : entry.options.href, source.ref);
  return {destination: source.ref, transport, returnVerified, actualNavigation: false};
}
function checkMessage(entry, data, item, preview) {
  assert.equal(entry.params.role, 'user'); assert.deepEqual(entry.params.content, [{type: 'text', text: preview}]);
  if (data.model.domain === 'pickle') {
    for (const detail of [item.detail, ...item.fields.flatMap(field => [field.label, field.value])])
      if (detail) assert(!preview.includes(detail), 'Report details must stay in the disclosure');
  }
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

async function unselected(page) {
  assert.equal(await root(page).getAttribute('data-view'), 'browse');
  assert.equal(await widget(page).locator('button[aria-pressed="true"]').count(), 0);
  assert.equal(await widget(page).locator('.jh-handoff-detail').isHidden(), true);
  const state = (await snapshot(page)).widgetState;
  assert.equal(state.selectedActionId, null); assert.equal(state.handoff, null);
}
async function browseSummary(page) {
  for (const selector of ['.jh-handoff-snapshot', '.jh-handoff-records', '.jh-handoff-table'])
    assert.equal(await widget(page).locator(selector).isVisible(), true, selector + ' missing after review');
}
async function mobileReview(page, item) {
  const geometry = await widget(page).locator('.jh-handoff-review').evaluate(panel => {
    const title = panel.querySelector('.jh-review-title'), message = panel.querySelector('.jh-message-preview');
    if (!title || !message) throw Error('Review heading and message preview must both be present');
    const bounds = node => {
      const {top, bottom, left, right, height, width} = node.getBoundingClientRect();
      return {top: top + scrollY, bottom: bottom + scrollY, left, right, height, width,
        visible: node.checkVisibility({visibilityProperty: true, opacityProperty: true}),
        clipped: node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1};
    };
    return {focusOnHeading: title === document.activeElement && title.tabIndex === -1,
      width: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth,
      heading: bounds(title), preview: bounds(message),
      controls: [...panel.querySelectorAll('button[data-action]')].map(node => ({action: node.dataset.action, ...bounds(node)}))};
  });
  assert(geometry.focusOnHeading, 'Review must focus its heading before explicit navigation to confirm');
  assert.equal(geometry.width, page.viewportSize().width); assert.equal(geometry.scrollWidth, geometry.width);
  assert.deepEqual(geometry.controls.map(b => b.action).sort(), ['back', 'cancel', 'confirm']);
  assert(geometry.heading.bottom <= geometry.preview.top);
  for (const box of [geometry.heading, geometry.preview, ...geometry.controls]) {
    assert(box.visible && !box.clipped && box.height > 0 && box.width > 0);
    assert(box.left >= 0 && box.right <= geometry.width && box.top >= 0 && box.bottom <= 740, JSON.stringify(box));
    if (box.action) assert(box.top >= geometry.preview.bottom && box.width >= 48 && box.height >= 48);
  }
  await page.keyboard.press('Enter');
  assert.equal(await root(page).getAttribute('data-view'), 'review');
  assert.equal(await root(page).getAttribute('data-delivery'), 'idle');
  const tabOrder = [];
  for (const expected of ['back', 'cancel', 'confirm']) {
    await page.keyboard.press('Tab');
    const focused = await root(page).evaluate(node => node.ownerDocument.activeElement?.dataset.action);
    assert.equal(focused, expected); tabOrder.push(focused);
  }
  const details = widget(page).locator('.jh-review-details');
  assert.equal(await details.getAttribute('open'), null);
  await expanded(details, async () => {
    const explanation = details.locator(':scope > p');
    assert(await explanation.isVisible()); assert.equal(await explanation.textContent(), item.detail);
    await actionDetails(page, item, details);
  });
  const host = await snapshot(page);
  assert.equal(host.pending, 0); assert.equal(host.contexts.length, 0); assert.equal(host.userMessages.length, 0);
  return {...geometry, enterDidNotSend: true, tabOrder, originalDisclosureVerified: true};
}
async function reopenByTouch(page) {
  const before = await snapshot(page);
  await page.locator('#reopen').tap();
  await poll(() => snapshot(page), host => host.ready === before.ready + 1 && host.widgetWrites.length > before.widgetWrites.length,
    'Reopened frame did not process its source');
}
async function checkCapturedSelection(page, entry) {
  // Pass the actual conversation context through the resolver in Node. The
  // widget has no tool access, even in this synthetic host.
  const selection = entry.contextAtSend.structuredContent.jhHandoffSelection.confirmedSelection;
  const request = await page.evaluate(() => window.__jhHarness.toolInput.arguments.request);
  const resolve = createHandoffResolveHandler({session: syntheticSession, now: () => Date.parse(request.source.observedAt)});
  const result = await resolve({request, selection}, {_meta: syntheticMetadata});
  assert.equal(result.structuredContent.status, 'selection_checked_against_current_source');
  const checked = result.structuredContent.resolution;
  assert.equal(checked.taskId, selection.taskId); assert.equal(checked.actionId, selection.actionId);
  assert.equal(checked.sourceRevision, selection.sourceRevision); assert.equal(checked.resolution.kind, 'pickle_source_review');
  assert.equal(checked.externalExecutionAllowed, false); assert.equal(checked.authorizesExecution, false);
  const changed = structuredClone(request); changed.report.summary += ' · 가상 원문 수정';
  const other = structuredClone(request); other.source.taskId += '-other';
  for (const [source, metadata] of [[changed, syntheticMetadata], [other, syntheticMetadata],
    [request, {...syntheticMetadata, 'openai/session': 'another-synthetic-chat'}]]) {
    const denied = await resolve({request: source, selection}, {_meta: metadata});
    assert.equal(denied.isError, true); assert.equal(denied.structuredContent.status, 'A2UI_HANDOFF_SELECTION_BINDING_MISMATCH');
  }
}

const cases = [
  {id: 'handoff-station-changed-and-uncertain', width: 390, parameters: {domain: 'station', widgetState: '1', delay: '1000'}, run: async page => {
    const base = await payload(page), item = base.model.actions[0], initial = await layout(page, base), initialRecords = await records(page, base);
    assert.equal(await widget(page).locator('button[aria-pressed="true"]').count(), 0);
    const selection = await choose(page, item, true); await review(page, base, item); await action(page, 'back').click(); await selected(page, item);
    await review(page, base, item); await action(page, 'cancel').click(); await unselected(page);
    const local = await snapshot(page); assert.equal(local.contexts.length, 0); assert.equal(local.userMessages.length, 0);
    await choose(page, item); await review(page, base, item);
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
  {id: 'handoff-mobile-touch-roundtrip', width: 360, touch: true,
    parameters: {domain: 'pickle', producer: 'support_follow', widgetState: '1'}, run: async page => {
      const data = await payload(page), item = data.model.actions[0];
      await buttonFor(page, item).tap(); await selected(page, item); await review(page, data, item, 'touch');
      const touchReview = await mobileReview(page, item);
      await action(page, 'back').tap(); await selected(page, item); await browseSummary(page);
      await review(page, data, item, 'keyboard'); const keyboardReview = await mobileReview(page, item);
      await action(page, 'cancel').tap(); await unselected(page); await browseSummary(page);
      await reopenByTouch(page); await unselected(page); await browseSummary(page);
      const local = await snapshot(page); assert.equal(local.contexts.length, 0); assert.equal(local.userMessages.length, 0);
      await buttonFor(page, item).tap(); const preview = await review(page, data, item, 'touch');
      await action(page, 'confirm').tap();
      const sent = await poll(() => snapshot(page), host => host.widgetState?.delivery === 'accepted', 'Expected one explicit handoff');
      assert.equal(sent.contexts.length, 1); assert.equal(sent.userMessages.length, 1);
      checkMessage(sent.userMessages[0], data, item, preview); await checkCapturedSelection(page, sent.userMessages[0]);
      await reopenByTouch(page); assert.equal(await root(page).getAttribute('data-delivery'), 'accepted');
      assert.equal(await action(page, 'confirm').isDisabled(), true);
      await action(page, 'confirm').evaluate(button => button.click());
      // On the final reopen, defer the host's saved checkpoint until after a
      // local review is already visible. A late lock must prevent a repeat.
      await page.evaluate(() => Object.defineProperty(window.__jhHarness, 'widgetState', {value: null}));
      await reopenByTouch(page); await unselected(page);
      await buttonFor(page, item).tap(); await review(page, data, item, 'touch');
      await root(page).evaluate((node, widgetState) => window.dispatchEvent(new CustomEvent('openai:set_globals',
        {detail: {globals: {widgetState}}})), sent.widgetState);
      assert.equal(await root(page).getAttribute('data-delivery'), 'accepted');
      assert.equal(await action(page, 'confirm').isDisabled(), true);
      await action(page, 'confirm').evaluate(button => button.click());
      const end = await snapshot(page); checkpointOnly(end);
      assert.equal(end.contexts.length, 1); assert.equal(end.userMessages.length, 1);
      return {touch: true, touchReview, keyboardReview, backKeepsDraft: true, cancelClearsOnReopen: true, capturedSelectionResolved: true,
        changedSourceRejected: true, otherTaskRejected: true, otherChatRejected: true,
        acceptedAndLateRecoveryNoReplay: true, expectedUserMessageRequests: 1};
    }},
  {id: 'handoff-mobile-host-cancel-before-ack', width: 390, touch: true,
    parameters: {domain: 'pickle', producer: 'support_follow', widgetState: '1', delay: '1000'}, run: async page => {
      const data = await payload(page), item = data.model.actions[0];
      await buttonFor(page, item).tap(); await review(page, data, item, 'touch');
      const touchReview = await mobileReview(page, item);
      await page.evaluate(() => {
        const frame = document.querySelector('#revenue-widget').contentWindow;
        window.addEventListener('message', function cancel(event) {
          if (event.source !== frame || event.data?.method !== 'ui/update-model-context') return;
          window.removeEventListener('message', cancel);
          frame.postMessage({jsonrpc: '2.0', method: 'ui/notifications/tool-cancelled', params: {}}, location.origin);
        });
      });
      await action(page, 'confirm').tap();
      await poll(() => snapshot(page), host => host.widgetState?.recheckRequired, 'Cancellation left the prior confirmation live');
      const after = await poll(() => snapshot(page), host => host.pending === 0 && host.contexts.length === 1, 'Delayed ACK did not finish');
      assert.equal(after.userMessages.length, 0); assert.equal(after.widgetState.delivery, 'unknown');
      assert.equal(await root(page).getAttribute('data-view'), 'browse');
      await reopenByTouch(page);
      assert.equal(await root(page).getAttribute('data-recheck-required'), 'true');
      assert.equal(await buttonFor(page, item).isDisabled(), true);
      const end = await snapshot(page); checkpointOnly(end);
      assert.equal(end.userMessages.length, 0);
      return {touch: true, touchReview, hostCancellationBlocksLateAck: true, recheckRequiredOnReopen: true, expectedUserMessageRequests: 0};
    }},
  {id: 'handoff-mobile-newer-checkpoint-before-ack', width: 360, touch: true,
    parameters: {domain: 'pickle', producer: 'support_follow', widgetState: '1'}, run: async page => {
      // Capture a genuine newer checkpoint, without a delivery or a selection.
      // A fresh mount still shows the old result when this checkpoint arrives.
      const changed = await deliver(page, 'changed'); await acceptedRevision(page, changed);
      const newer = (await snapshot(page)).widgetState;
      assert.equal(newer.delivery, 'idle'); assert.equal(newer.sourceRevision, changed.model.sourceRevision);
      const data = await load(page, {domain: 'pickle', producer: 'support_follow', widgetState: '1', delay: '1000'});
      assert.equal(data.model.taskId, newer.taskId); assert.notEqual(data.model.sourceRevision, newer.sourceRevision);
      assert(Date.parse(data.model.source.observedAt) < Date.parse(newer.lastReadAt));
      const item = data.model.actions[0];
      await buttonFor(page, item).tap(); await review(page, data, item, 'touch');
      await page.evaluate(widgetState => {
        const frame = document.querySelector('#revenue-widget').contentWindow;
        window.addEventListener('message', function restore(event) {
          if (event.source !== frame || event.data?.method !== 'ui/update-model-context') return;
          window.removeEventListener('message', restore);
          frame.dispatchEvent(new frame.CustomEvent('openai:set_globals', {detail: {globals: {widgetState}}}));
        });
      }, newer);
      await action(page, 'confirm').tap();
      const after = await poll(() => snapshot(page), host => host.pending === 0 && host.contexts.length === 1 &&
        ['unknown', 'accepted'].includes(host.widgetState.delivery), 'Delayed confirmation did not settle');
      assert.equal(after.userMessages.length, 0); assert.equal(after.widgetState.delivery, 'unknown');
      assert(after.widgetWrites.some(state => state.delivery === 'context_pending' && state.sourceRevision === data.model.sourceRevision));
      assert.equal(after.widgetState.sourceRevision, newer.sourceRevision);
      assert.equal(after.widgetState.handoff.sourceRevision, data.model.sourceRevision);
      for (const reopen of [false, true]) {
        if (reopen) await reopenByTouch(page);
        assert.equal(await root(page).getAttribute('data-view'), 'browse');
        assert.equal(await root(page).getAttribute('data-recheck-required'), 'true');
        assert.equal(await root(page).getAttribute('data-delivery'), 'unknown');
        assert.equal(await buttonFor(page, item).isDisabled(), true);
        assert.equal((await snapshot(page)).widgetState.sourceRevision, newer.sourceRevision);
      }
      await deliver(page, 'changed'); await acceptedRevision(page, changed);
      assert.equal(await root(page).getAttribute('data-recheck-required'), 'false');
      assert.equal(await root(page).getAttribute('data-delivery'), 'unknown');
      assert.equal(await buttonFor(page, item).isDisabled(), true);
      const end = await snapshot(page); checkpointOnly(end);
      assert.equal(end.contexts.length, 1); assert.equal(end.userMessages.length, 0);
      return {touch: true, lateNewerCheckpointBlocksAck: true, newerRevisionPreservedOnReopen: true,
        currentResultKeepsReplayLock: true, expectedUserMessageRequests: 0};
    }},
  {id: 'handoff-mobile-same-source-history-before-ack', width: 390, touch: true,
    parameters: {domain: 'pickle', producer: 'support_follow', widgetState: '1', delay: '1000'}, run: async page => {
      // Reopen on the same source, withholding only the earlier revision history
      // until the host receives the context request, before its delayed ACK.
      const base = await payload(page), data = await deliver(page, 'changed'); await acceptedRevision(page, data);
      const saved = (await snapshot(page)).widgetState, item = data.model.actions[0];
      assert.equal(saved.delivery, 'idle'); assert.equal(saved.recheckRequired, false);
      assert.deepEqual(saved.retiredRevisions, [base.model.sourceRevision]);
      await page.evaluate(state => window.__jhHarness.saveWidgetState({...state, retiredRevisions: []}), saved);
      await reopenByTouch(page);
      const fresh = (await snapshot(page)).widgetState;
      assert.deepEqual(fresh, {...saved, retiredRevisions: []});
      await buttonFor(page, item).tap(); const preview = await review(page, data, item, 'touch');
      await page.evaluate(widgetState => {
        const frame = document.querySelector('#revenue-widget').contentWindow;
        window.addEventListener('message', function restore(event) {
          if (event.source !== frame || event.data?.method !== 'ui/update-model-context') return;
          window.removeEventListener('message', restore);
          frame.dispatchEvent(new frame.CustomEvent('openai:set_globals', {detail: {globals: {widgetState}}}));
        });
      }, saved);
      await action(page, 'confirm').tap();
      const sent = await poll(() => snapshot(page), host => host.widgetState?.delivery === 'accepted',
        'Same-source history interrupted the pending handoff');
      assert(sent.widgetWrites.some(state => state.delivery === 'context_pending' && state.view === 'review' &&
        state.selectedActionId === item.id && state.retiredRevisions.includes(base.model.sourceRevision)));
      assert.equal(sent.pending, 0); assert.equal(sent.contexts.length, 1); assert.equal(sent.userMessages.length, 1);
      checkMessage(sent.userMessages[0], data, item, preview);
      for (const reopen of [false, true]) {
        if (reopen) await reopenByTouch(page);
        assert.equal(await root(page).getAttribute('data-view'), 'review');
        assert.equal(await root(page).getAttribute('data-delivery'), 'accepted');
        assert.equal(await root(page).getAttribute('data-recheck-required'), 'false');
        assert.equal(await widget(page).locator('.jh-message-preview').innerText(), preview);
        assert.equal(await action(page, 'confirm').isDisabled(), true);
        await action(page, 'confirm').evaluate(button => button.click());
      }
      const end = await snapshot(page); checkpointOnly(end);
      assert.deepEqual(end.widgetState.retiredRevisions, saved.retiredRevisions);
      assert.equal(end.contexts.length, 1); assert.equal(end.userMessages.length, 1);
      return {touch: true, sameSourceHistoryMergedDuringAck: true, acceptedWithoutReplayOnReopen: true,
        expectedUserMessageRequests: 1};
    }},
  {id: 'handoff-mobile-station-delivery-attribution', width: 390, touch: true,
    parameters: {domain: 'station', widgetState: '1'}, run: async page => {
      const data = await payload(page), [original, other] = data.model.actions;
      assert.notEqual(original.id, other.id);
      await buttonFor(page, original).tap(); const preview = await review(page, data, original, 'touch');
      await action(page, 'confirm').tap();
      const sent = await poll(() => snapshot(page), host => host.widgetState?.delivery === 'accepted', 'Station handoff missing');
      checkMessage(sent.userMessages[0], data, original, preview);
      await action(page, 'back').tap(); await buttonFor(page, other).tap(); await selected(page, other);
      await action(page, 'review').tap();
      const panel = widget(page).locator('.jh-handoff-review');
      for (const reopen of [false, true]) {
        if (reopen) await reopenByTouch(page);
        const receipt = await panel.locator('.jh-delivery-status').innerText();
        assert(receipt.includes(original.label)); assert(!receipt.includes(other.label));
        assert(receipt.includes('현재 선택은 보내지 않았습니다.'));
        assert.equal(await panel.locator('.jh-review-title').innerText(), '현재 선택 내용');
        assert.equal(await panel.getAttribute('data-action-id'), other.id);
        assert.equal(await action(page, 'confirm').isDisabled(), true);
        await action(page, 'confirm').evaluate(button => button.click());
      }
      const end = await snapshot(page); checkpointOnly(end);
      assert.equal(end.widgetState.handoff.actionId, original.id); assert.equal(end.widgetState.selectedActionId, other.id);
      assert.equal(end.contexts.length, 1); assert.equal(end.userMessages.length, 1);
      return {touch: true, priorActionIdentified: true, newChoiceUnsentAfterReopen: true, expectedUserMessageRequests: 1};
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
  ...[360, 390].map(width => ({id: 'handoff-refund-mobile-compact-' + width, width,
    parameters: {domain: 'pickle', producer: 'refund_trace'}, run: async page => {
      const data = await payload(page), before = structuredClone(data.model);
      const initial = await compactRefund(page, data), defaultText = await mobileTypography(page, data, 1);
      const exactOriginalRecords = await records(page, data), normalLayout = await layout(page, data);
      const originalFont = await root(page).evaluate(node => {
        const element = node.ownerDocument.documentElement, original = element.style.fontSize;
        element.style.fontSize = parseFloat(getComputedStyle(element).fontSize) * 1.25 + 'px'; return original;
      });
      let enlargedText;
      try {enlargedText = await mobileTypography(page, data, 1.25);}
      finally {await root(page).evaluate((node, original) => {node.ownerDocument.documentElement.style.fontSize = original;}, originalFont);}
      await compactRefund(page, data);
      assert.deepEqual((await payload(page)).model, before, 'Opening details and typography probes do not alter any source data');
      const host = await snapshot(page); assert.equal(host.contexts.length, 0); assert.equal(host.userMessages.length, 0);
      assert.equal(await widget(page).locator('button[aria-pressed="true"]').count(), 0);
      return {initial, defaultText, enlargedText, exactOriginalRecords, normalLayout,
        disclosureDoesNotSelectOrSend: true, originalModelUnchanged: true, expectedUserMessageRequests: 0};
    }})),
];

try {
  server = await startHarness(); browser = await chromium.launch({headless: true}); report.browserVersion = browser.version();
  for (const scenario of cases) {
    const startedAt = Date.now(), external = [], errors = [], methods = [];
    const context = await browser.newContext({viewport: {width: scenario.width, height: 900}, deviceScaleFactor: 1,
      isMobile: !!scenario.touch, hasTouch: !!scenario.touch,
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
