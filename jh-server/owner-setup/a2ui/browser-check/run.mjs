/** Synthetic loopback DOM/contrast acceptance. Success writes JSON only. */
import assert from 'node:assert/strict';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {chromium} from 'playwright';
import {startHarness} from './server.mjs';

const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--output')) throw Error('Usage: node browser-check/run.mjs [--output DIRECTORY]');
const output = path.resolve(args[1] || 'artifacts/jh-a2ui-browser');
mkdirSync(output, {recursive: true});
const report = {schema: 'JH_A2UI_SYNTHETIC_BROWSER_V1', startedAt: new Date().toISOString(),
  synthetic: true, realClinicData: false, chatgptAcceptance: 'not_run', phoneAcceptance: 'not_run',
  productionChanged: false, externalNetworkRequests: 0, hostToolCalls: 0,
  theme: 'native-1', screenshotsByDefault: false,
  contrastThresholds: {text: 4.5, chart: 3, focus: 3}, themeReviews: [], cases: [], screenshots: []};
let server, browser;

const periodLabels = {'2026-12': '2026년 12월', '2026-11': '2026년 11월', '2026-10': '2026년 10월'};
const widget = page => page.frameLocator('#revenue-widget');
const state = page => page.evaluate(() => window.__jhHarness.snapshot());
const poll = async (operation, predicate, message, timeout = 8000) => {
  const end = Date.now() + timeout;
  let last;
  do {
    last = await operation();
    if (predicate(last)) return last;
    await new Promise(resolve => setTimeout(resolve, 30));
  } while (Date.now() < end);
  assert.fail(message + ': ' + JSON.stringify(last));
};
async function shown(page, id) {
  const label = periodLabels[id];
  await widget(page).getByRole('button', {name: label, exact: true}).waitFor({state: 'visible', timeout: 8000});
  await poll(() => widget(page).getByRole('button', {name: label, exact: true}).getAttribute('aria-pressed'), value => value === 'true', 'Selected month not reflected');
  assert.equal(await widget(page).locator('button[aria-pressed="true"]').count(), 1);
}
async function choose(page, id) {
  await widget(page).getByRole('button', {name: periodLabels[id], exact: true}).click();
  await shown(page, id);
}
async function layout(page, width) {
  const dimensions = await widget(page).locator('#jh-a2ui-root').evaluate(root => {
    const bounds = root.getBoundingClientRect();
    const table = root.querySelector('table'), wrap = root.querySelector('.jh-table-wrap');
    const wrapperBounds = wrap?.getBoundingClientRect();
    const numericCells = [...(table?.querySelectorAll('tbody tr') || [])].map(row => row.cells[1])
      .filter(cell => cell && /^[+\-]?\d[\d,.]*(?:원|일|%)$/.test(cell.textContent.replace(/\s+/g, '')))
      .map(cell => {
        const cellBounds = cell.getBoundingClientRect();
        const visibleLeft = Math.max(0, bounds.left, wrapperBounds.left, cellBounds.left);
        const visibleRight = Math.min(document.documentElement.clientWidth, bounds.right, wrapperBounds.right, cellBounds.right);
        const lineTops = [], characters = [];
        let invisibleCharacters = 0, clippedCharacters = 0;
        const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const node = walker.currentNode;
          let offset = 0;
          for (const character of node.data) {
            const next = offset + character.length;
            if (/\S/u.test(character)) {
              const range = document.createRange();
              range.setStart(node, offset); range.setEnd(node, next);
              const rectangles = [...range.getClientRects()].filter(rect => rect.width > 0.1 && rect.height > 0.1);
              if (rectangles.length === 0) invisibleCharacters++;
              for (const rect of rectangles) {
                if (!lineTops.some(top => Math.abs(top - rect.top) <= 1)) lineTops.push(rect.top);
                if (rect.left < visibleLeft - 1 || rect.right > visibleRight + 1 ||
                    rect.top < cellBounds.top - 1 || rect.bottom > cellBounds.bottom + 1) clippedCharacters++;
              }
              characters.push(character);
            }
            offset = next;
          }
        }
        return {text: cell.textContent.trim(), measuredCharacters: characters.join(''),
          renderedLineCount: lineTops.length, invisibleCharacters, clippedCharacters,
          clientWidth: cell.clientWidth, scrollWidth: cell.scrollWidth};
      });
    return {rootWidth: bounds.width, documentWidth: document.documentElement.clientWidth,
      documentScrollWidth: document.documentElement.scrollWidth,
      tableWidth: table?.getBoundingClientRect().width, tableWrapWidth: wrap?.clientWidth,
      numericCells,
      buttons: [...root.querySelectorAll('button')].map(button => {
        const rect = button.getBoundingClientRect();
        return {width: rect.width, height: rect.height, left: rect.left, right: rect.right,
          clientWidth: button.clientWidth, scrollWidth: button.scrollWidth};
      })};
  });
  assert.equal(dimensions.documentWidth, width);
  assert(dimensions.documentScrollWidth <= width + 1, 'Widget must not overflow the viewport horizontally');
  assert(dimensions.tableWidth <= dimensions.tableWrapWidth + 1, 'Table must fit its visible container');
  assert(dimensions.numericCells.length >= 2, 'The fixture must expose real numeric cells to measure');
  for (const cell of dimensions.numericCells) {
    assert.equal(cell.measuredCharacters, cell.text.replace(/\s+/g, ''), 'Measure the complete number and its unit');
    assert.equal(cell.renderedLineCount, 1, cell.text + ': number and unit must occupy one rendered line');
    assert.equal(cell.invisibleCharacters, 0, cell.text + ': no number or unit character may disappear');
    assert.equal(cell.clippedCharacters, 0, cell.text + ': every character must remain inside its visible cell');
    assert(cell.scrollWidth <= cell.clientWidth + 1, cell.text + ': numeric content must fit without clipping or scrolling');
  }
  assert.equal(dimensions.buttons.length, 3);
  for (const button of dimensions.buttons) {
    assert(button.width >= 48 && button.height >= 48, 'Every period button needs a 48px target');
    assert(button.left >= -1 && button.right <= width + 1, 'Button remains inside the viewport');
    assert(button.scrollWidth <= button.clientWidth + 1, 'Period label must not be clipped');
  }
  return dimensions;
}
async function capture(page, file, metadata = {}, fullPage = true) {
  mkdirSync(path.dirname(path.join(output, file)), {recursive: true});
  const bytes = await page.screenshot({path: path.join(output, file), fullPage, animations: 'disabled'});
  const record = {file, ...metadata, sha256: createHash('sha256').update(bytes).digest('hex')};
  const existing = report.screenshots.findIndex(item => item.file === file);
  if (existing < 0) report.screenshots.push(record); else report.screenshots[existing] = record;
  return file;
}
// Measure rendered colors, not CSS custom-property names. The widget currently
// uses solid backgrounds; fail rather than claim a contrast ratio for an image,
// gradient, or unaccounted element opacity.
function contrastSamples(root, {focusSelector} = {}) {
  const color = value => {
    const match = value.match(/^rgba?\(([^)]+)\)$/);
    if (!match) throw Error('Unsupported computed color: ' + value);
    const channels = match[1].trim().split(/[\s,/]+/).map(Number);
    if (![3, 4].includes(channels.length) || !channels.every(Number.isFinite)) throw Error('Invalid computed color: ' + value);
    return channels.length === 3 ? [...channels, 1] : channels;
  };
  const over = (front, back) => front.slice(0, 3).map((value, index) => value * front[3] + back[index] * (1 - front[3])).concat(1);
  const background = element => {
    const layers = [];
    for (let node = element; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.backgroundImage !== 'none' || Number(style.opacity) !== 1) throw Error('Contrast needs an opaque solid ancestor background');
      const layer = color(style.backgroundColor); layers.push(layer);
      if (layer[3] === 1) break;
    }
    if (layers.at(-1)?.[3] !== 1) throw Error('No observed opaque background for contrast');
    let result = layers.pop();
    while (layers.length) result = over(layers.pop(), result);
    return result;
  };
  const luminance = rgba => rgba.slice(0, 3).map(value => {
    const srgb = value / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  }).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
  const ratio = (foreground, backdrop) => {
    const first = luminance(over(foreground, backdrop)), second = luminance(backdrop);
    return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
  };
  if (focusSelector) {
    const target = root.querySelector(focusSelector), style = getComputedStyle(target);
    // outline-offset leaves a gap around the control; its adjacent canvas is
    // the surrounding ancestor background, not the selected button fill.
    const backdrop = background(target.parentElement);
    return {text: target.textContent.trim(), active: document.activeElement === target,
      focusVisible: target.matches(':focus-visible'), style: style.outlineStyle,
      width: Number.parseFloat(style.outlineWidth), offset: Number.parseFloat(style.outlineOffset),
      foreground: style.outlineColor, background: backdrop, ratio: ratio(color(style.outlineColor), backdrop)};
  }
  const selectors = {
    heading: 'h1, h2, h3', label: '.jh-metric-label', actualValue: 'tr[data-kind="actual"] .jh-metric-value',
    estimateValue: 'tr[data-kind="estimate"] .jh-metric-value', actualBadge: '.jh-badge-actual',
    estimateBadge: '.jh-badge-estimate', unavailableBadge: '.jh-badge-unavailable',
    selectedButton: 'button[aria-pressed="true"]', otherButton: 'button[aria-pressed="false"]',
    link: 'a[href]', muted: '.jh-caption, .jh-notes summary, .jh-live', comparison: '.jh-comparison td',
    table: 'th, td', chartLabel: '.jh-chart-label > *'
  };
  const text = Object.entries(selectors).flatMap(([role, selector]) => [...root.querySelectorAll(selector)].map(element => {
    const style = getComputedStyle(element), backdrop = background(element);
    return {role, text: element.textContent.trim().slice(0, 120), foreground: style.color,
      background: backdrop, ratio: ratio(color(style.color), backdrop)};
  }));
  const charts = [...root.querySelectorAll('.jh-bar-actual, .jh-bar-estimate')].map(bar => {
    const style = getComputedStyle(bar), track = bar.ownerSVGElement.querySelector('.jh-bar-track');
    const backdrop = over(color(getComputedStyle(track).fill), background(track));
    return {kind: bar.classList.contains('jh-bar-estimate') ? 'estimate' : 'actual',
      foreground: style.fill, background: backdrop, ratio: ratio(color(style.fill), backdrop), dash: style.strokeDasharray};
  });
  return {colorScheme: document.documentElement.style.colorScheme, mediaDark: matchMedia('(prefers-color-scheme: dark)').matches,
    canvas: background(document.body), text, charts};
}
async function applyTheme(page, theme) {
  await page.emulateMedia({colorScheme: theme});
  await page.evaluate(theme => document.getElementById('revenue-widget').contentWindow.postMessage({
    jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: {theme}
  }, location.origin), theme);
  await poll(() => widget(page).locator('#jh-a2ui-root').evaluate(root => root.ownerDocument.documentElement.style.colorScheme),
    value => value === theme, 'Synthetic host theme was not applied');
}
async function keyboardFocus(page, selector, link = false) {
  await widget(page).locator(selector).first().focus();
  for (const key of link ? ['Shift+Tab', 'Tab'] : ['Tab', 'Shift+Tab']) await page.keyboard.press(key);
  const result = await widget(page).locator('#jh-a2ui-root').evaluate(contrastSamples, {focusSelector: selector});
  assert(result.active && result.focusVisible, 'Keyboard focus must be visible on ' + selector);
  assert(!['none', 'hidden'].includes(result.style) && result.width >= 2 && result.offset > 0, 'Keyboard focus outline must be visible outside the control');
  assert(result.ratio >= report.contrastThresholds.focus, 'Focus/canvas contrast below 3:1: ' + JSON.stringify(result));
  return result;
}
async function reviewThemes(page, id, width, hasEstimate) {
  const reviews = [];
  for (const theme of ['light', 'dark']) {
    const review = {case: id, width, theme};
    report.themeReviews.push(review); reviews.push(review);
    await applyTheme(page, theme);
    review.layout = await layout(page, width);
    review.contrast = await widget(page).locator('#jh-a2ui-root').evaluate(contrastSamples, {});
    assert.equal(review.contrast.mediaDark, theme === 'dark');
    const gray = rgba => rgba.slice(0, 3).every(channel => Math.abs(channel - rgba[0]) < 0.5);
    assert(gray(review.contrast.canvas), 'Native canvas must remain neutral');
    for (const sample of review.contrast.text.filter(sample => ['selectedButton', 'otherButton'].includes(sample.role)))
      assert(gray(sample.background), 'Selection controls must remain neutral');
    review.neutralCanvasAndControls = true;
    for (const role of ['actualValue', 'actualBadge', 'selectedButton', 'otherButton', 'link',
      ...(hasEstimate ? ['estimateValue', 'estimateBadge'] : [])])
      assert(review.contrast.text.some(sample => sample.role === role), 'Missing contrast sample: ' + role);
    for (const sample of review.contrast.text)
      assert(sample.ratio >= report.contrastThresholds.text, 'Text contrast below 4.5:1: ' + JSON.stringify(sample));
    for (const sample of review.contrast.charts) {
      assert(sample.ratio >= report.contrastThresholds.chart, 'Bar/track contrast below 3:1: ' + JSON.stringify(sample));
      if (sample.kind === 'estimate') assert.notEqual(sample.dash, 'none', 'Estimate bars retain their dashed cue');
    }
    assert(review.contrast.charts.some(sample => sample.kind === 'actual'));
    if (hasEstimate) assert(review.contrast.charts.some(sample => sample.kind === 'estimate'));
    review.focus = {button: await keyboardFocus(page, 'button[aria-pressed="true"]'),
      link: await keyboardFocus(page, 'a[href]', true)};
    review.minimumContrast = {text: Math.min(...review.contrast.text.map(sample => sample.ratio)),
      chart: Math.min(...review.contrast.charts.map(sample => sample.ratio)),
      focus: Math.min(review.focus.button.ratio, review.focus.link.ratio)};
    await widget(page).locator('button[aria-pressed="true"]').focus();
    review.passed = true;
  }
  assert.notDeepEqual(reviews[0].contrast.canvas, reviews[1].contrast.canvas, 'Light and dark must render different canvases');
  await applyTheme(page, 'light');
  return reviews;
}
async function assertSourceAction(page, transport) {
  const link = widget(page).locator('a[href^="https://example.invalid/jh-a2ui/synthetic/"]').first();
  await link.waitFor({state: 'visible'});
  const attributes = await link.evaluate(anchor => ({href: anchor.href, target: anchor.target, rel: anchor.rel}));
  assert.equal(attributes.target, '_blank');
  assert(attributes.rel.split(/\s+/).includes('noopener'));
  assert(attributes.rel.split(/\s+/).includes('noreferrer'));
  await link.click();
  const saved = await poll(() => state(page), value => value.openLinks.length === 1, 'Source must be handed to its host without network navigation');
  const action = saved.openLinks[0];
  assert.equal(action.transport, transport);
  assert.equal(transport === 'mcp' ? action.params.url : action.options.href, attributes.href);
  return {transport, destination: attributes.href, actualNavigation: false};
}

const cases = [
  {id: 'mcp-360-immediate', width: 360, params: {immediate: '1'}, run: async page => {
    await shown(page, '2026-12');
    assert.match(await widget(page).locator('[data-component-id="table"] table').innerText(), /12,000,000원/);
    assert.match(await widget(page).locator('[data-component-id="table"] table').innerText(), /44,000,000원/);
    const themes = await reviewThemes(page, 'mcp-360-immediate', 360, true);
    return {layout: themes[0].layout, themes: themes.map(review => review.theme), initialization: 'intentional robustness boundary: tool-input and tool-result immediately follow initialize response, before initialized notification'};
  }},
  {id: 'mcp-390-select', width: 390, run: async page => {
    await shown(page, '2026-12'); await choose(page, '2026-11');
    const text = await widget(page).locator('[data-component-id="table"] table').innerText();
    assert.match(text, /42,000,000원/); assert(!text.includes('44,000,000원'));
    const graph = await widget(page).locator('.jh-figure').innerText();
    for (const [view, rendered] of [['table', text], ['graph', graph]]) {
      assert.match(rendered, /42,000,000원/, view + ' must use the selected month');
      assert(!rendered.includes('44,000,000원'), view + ' must remove the previous forecast');
    }
    const themes = await reviewThemes(page, 'mcp-390-select', 390, false);
    return {layout: themes[0].layout, themes: themes.map(review => review.theme), selectedPeriod: '2026-11', confirmedRevenue: 42000000,
      synchronizedViews: ['table', 'graph']};
  }},
  {id: 'mcp-1280-source', width: 1280, run: async page => {
    await shown(page, '2026-12');
    const themes = await reviewThemes(page, 'mcp-1280-source', 1280, true);
    return {layout: themes[0].layout, themes: themes.map(review => review.theme), source: await assertSourceAction(page, 'mcp')};
  }},
  {id: 'openai-reopen', width: 390, params: {mode: 'openai'}, run: async page => {
    await shown(page, '2026-12'); await choose(page, '2026-10');
    await poll(() => state(page), value => value.widgetState?.selectedPeriod === '2026-10' && value.pending === 0, 'Compatibility widget state not saved');
    const source = await assertSourceAction(page, 'openai');
    await page.getByRole('button', {name: '검증 화면 다시 열기', exact: true}).click();
    await shown(page, '2026-10');
    assert.match(await widget(page).locator('[data-component-id="table"] table').innerText(), /38,000,000원/);
    return {restoredPeriod: '2026-10', mechanism: 'window.openai.widgetState synthetic compatibility', source};
  }},
  {id: 'mcp-rapid-last-choice', width: 390, params: {delay: '200'}, run: async page => {
    await shown(page, '2026-12');
    await poll(() => state(page), value => value.contexts.length > 0 && value.pending === 0, 'Initial model context did not settle');
    for (const id of ['2026-11', '2026-10', '2026-12', '2026-11']) await choose(page, id);
    const saved = await poll(() => state(page), value => value.pending === 0 && value.contexts.at(-1)?.structuredContent?.jhRevenueSelection?.selectedPeriod === '2026-11', 'Last selection lost after delayed persistence');
    for (const context of saved.contexts) {
      const selection = context.structuredContent.jhRevenueSelection;
      assert.deepEqual(Object.keys(selection).sort(), ['selectedPeriod', 'sourceRevision', 'taskId']);
    }
    await shown(page, '2026-11');
    return {selectedPeriod: '2026-11', savedPeriod: saved.contexts.at(-1).structuredContent.jhRevenueSelection.selectedPeriod,
      contextWrites: saved.contexts.length, noRevenueInSavedContext: true};
  }},
  {id: 'catalog-fallback-sources', width: 390, params: {invalidCatalog: '1'}, run: async page => {
    const fallback = widget(page).locator('.jh-fallback'); await fallback.waitFor({state: 'visible'});
    assert.match(await fallback.innerText(), /문자 화면/);
    assert.match(await fallback.innerText(), /12,000,000원/);
    await widget(page).locator('a[href="https://example.invalid/jh-a2ui/synthetic/2026-12"]').waitFor({state: 'visible'});
    await widget(page).getByRole('button', {name: '2. 2026년 11월', exact: true}).click();
    await poll(() => fallback.innerText(), text => text.includes('42,000,000원'), 'Fallback month did not update');
    const text = await fallback.innerText();
    await widget(page).locator('a[href="https://example.invalid/jh-a2ui/synthetic/2026-11"]').waitFor({state: 'visible'});
    assert.match(text, /2\. 2026년 11월 \(선택됨\)/);
    const source = await assertSourceAction(page, 'mcp');
    assert.equal(source.destination, 'https://example.invalid/jh-a2ui/synthetic/2026-11');
    return {invalidCatalogRejected: true, selectedPeriod: '2026-11', sourcePreserved: true,
      sourceClickable: true, source};
  }},
  {id: 'unsupported-host-fallback', width: 390, params: {mode: 'unsupported'}, run: async page => {
    const fallback = widget(page).locator('.jh-fallback'); await fallback.waitFor({state: 'visible', timeout: 9000});
    assert.match(await fallback.innerText(), /대화|기간 번호|자료/);
    assert(!(await widget(page).locator('#jh-a2ui-root').innerText()).includes('준비하고 있습니다'));
    const chat = await page.locator('#chat-fallback').innerText();
    assert.match(chat, /12,000,000원/); assert.match(chat, /기간 선택:/);
    return {widgetLeavesLoading: true, noUnreceivedDataInvented: true, conversationTextAvailable: true};
  }},
  {id: 'mcp-reopen-without-state', width: 390, run: async page => {
    await shown(page, '2026-12'); await choose(page, '2026-10');
    await poll(() => state(page), value => value.contexts.at(-1)?.structuredContent?.jhRevenueSelection?.selectedPeriod === '2026-10', 'Old selection was not written to model context');
    await page.getByRole('button', {name: '검증 화면 다시 열기', exact: true}).click();
    await shown(page, '2026-12');
    assert.match(await widget(page).locator('#jh-a2ui-root').innerText(), /화면을 다시 열면 기간을 확인해 주세요/);
    return {initialPeriod: '2026-12', earlierChoice: '2026-10', restorationGuaranteed: false,
      note: 'Standard model-context update is not a widget-state getter'};
  }}
];

try {
  server = await startHarness();
  browser = await chromium.launch({headless: true});
  report.browserVersion = browser.version();
  for (const scenario of cases) {
    const started = Date.now(), external = [], errors = [];
    const context = await browser.newContext({viewport: {width: scenario.width, height: 900},
      deviceScaleFactor: 1, colorScheme: 'light', locale: 'ko-KR', serviceWorkers: 'block'});
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === server.origin) return route.continue();
      external.push({method: route.request().method(), url: url.href});
      return route.abort('blockedbyclient');
    });
    const result = {id: scenario.id, viewport: {width: scenario.width, height: 900}, status: 'running'};
    try {
      const params = new URLSearchParams({mode: 'mcp', ...scenario.params});
      await page.goto(server.origin + '/?' + params, {waitUntil: 'domcontentloaded'});
      result.observations = await scenario.run(page);
      const host = await state(page);
      if ((scenario.params?.mode || 'mcp') === 'mcp') {
        assert(host.notifications.length >= 2 && host.notifications.length % 2 === 0);
        for (let index = 0; index < host.notifications.length; index += 2) {
          assert.equal(host.notifications[index].method, 'ui/notifications/tool-input');
          assert.equal(host.notifications[index + 1].method, 'ui/notifications/tool-result');
          assert.equal(host.notifications[index].mount, host.notifications[index + 1].mount);
          if (scenario.params?.immediate !== '1') {
            assert.equal(host.notifications[index].initialized, true, 'Normal host input waits for initialized');
            assert.equal(host.notifications[index + 1].initialized, true, 'Normal host result waits for initialized');
          }
        }
      }
      assert.equal(host.toolCalls, 0, 'Period UI must not execute server tools');
      assert.equal(external.length, 0, 'No external request is allowed, including source navigation');
      assert.deepEqual(errors, [], 'Unexpected browser exception');
      report.hostToolCalls += host.toolCalls;
      result.status = 'passed';
    } catch (error) {
      result.status = 'failed'; result.error = error.stack || String(error);
    } finally {
      result.elapsedMs = Date.now() - started;
      result.externalRequests = external; result.browserErrors = errors;
      report.externalNetworkRequests += external.length;
      if (result.status === 'failed') try {
        const theme = await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
        const file = 'screenshots/' + scenario.id + (theme === 'dark' ? '-dark' : '') + '-failure.png';
        result.screenshot = await capture(page, file, {case: scenario.id, theme, viewportWidth: scenario.width, diagnostic: true}, false);
      } catch (error) {result.screenshotError = String(error);}
      report.cases.push(result);
      console.log(result.status.toUpperCase() + ' ' + scenario.id + ' ' + result.elapsedMs + 'ms');
      await context.close();
    }
  }
} catch (error) {
  report.startupError = error.stack || String(error);
} finally {
  await browser?.close();
  await server?.close();
  report.finishedAt = new Date().toISOString();
  report.passed = report.cases.filter(item => item.status === 'passed').length;
  report.failed = report.cases.filter(item => item.status === 'failed').length;
  report.status = report.startupError ? 'blocked' : report.passed === cases.length && report.failed === 0 ? 'passed' : 'failed';
  writeFileSync(path.join(output, 'receipt.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({status: report.status, passed: report.passed, failed: report.failed,
    externalNetworkRequests: report.externalNetworkRequests, output}));
  if (report.status !== 'passed') process.exitCode = 1;
}
