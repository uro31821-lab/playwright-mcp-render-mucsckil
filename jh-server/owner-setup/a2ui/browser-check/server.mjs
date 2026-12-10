/** Synthetic CI host. It never contacts ChatGPT, Google, a phone or a live account. */
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {createRevenueToolHandler, getRevenueWidgetHtml} from '../bridge.mjs';
import {revenueFixture, syntheticMetadata, syntheticSession} from '../fixtures.mjs';
import {createTropicalToolHandler, getTropicalWidgetHtml} from '../tropical/bridge.mjs';
import {tropicalFixture} from '../tropical/fixtures.mjs';
import {createOpsToolHandler, getOpsWidgetHtml} from '../ops/bridge.mjs';
import {opsFixture} from '../ops/fixtures.mjs';
import {createChoicesToolHandler, getChoicesWidgetHtml} from '../choices/bridge.mjs';
import {choicesFixture} from '../choices/fixtures.mjs';
import {createDeviceToolHandler, getDeviceWidgetHtml} from '../device/bridge.mjs';
import {deviceFixture, syntheticDeviceObservation} from '../device/fixtures.mjs';
import {getHandoffWidgetHtml} from '../handoff/bridge.mjs';
import {handoffReadyFixture} from '../handoff/fixtures.mjs';

const DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
const SOURCE_ORIGIN = 'https://example.invalid/jh-a2ui/synthetic';
const jsonForScript = value => JSON.stringify(value).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e');

export function syntheticFixture({invalidCatalog = false, view = 'revenue', domain = 'food'} = {}) {
  if (view === 'device') {
    const request = deviceFixture(domain);
    const now = () => Date.parse('2026-12-10T01:01:02.000Z');
    const handler = createDeviceToolHandler({session:syntheticSession,now});
    const result = handler({request},{_meta:syntheticMetadata});
    if (result.isError || result.structuredContent?.status !== 'ready') throw Error('SYNTHETIC_DEVICE_RESULT_UNAVAILABLE');
    const variants = {};
    for (const optionId of ['option-a','option-b']) for (const name of ['applied','waiting','unknown','next-source']) {
      const updated = structuredClone(request);
      updated.execution = {commandId:'a'.repeat(32),optionId};
      if (name === 'next-source') updated.options[0].label += ' · 변경된 원자료';
      const changed = createDeviceToolHandler({session:syntheticSession,now:()=>Date.parse('2026-12-10T01:01:06.000Z'),
        readObservation:()=>syntheticDeviceObservation(name === 'next-source' ? 'unknown' : name,optionId)})
        ({request:updated},{_meta:syntheticMetadata});
      if (changed.isError) throw Error('SYNTHETIC_DEVICE_VARIANT_UNAVAILABLE');
      variants[name+':'+optionId] = {toolInput:{arguments:{request:updated}},result:changed};
    }
    if (invalidCatalog) result.structuredContent.a2ui[0].createSurface.catalogId = 'urn:jh:a2ui:synthetic-unsupported-catalog';
    return {toolInput:{arguments:{request}},result,variants};
  }
  if (view === 'choices') {
    const request = choicesFixture(domain);
    const result = createChoicesToolHandler({session: syntheticSession})({request}, {_meta: syntheticMetadata});
    if (result.isError || result.structuredContent?.status !== 'ready') throw Error('SYNTHETIC_CHOICES_RESULT_UNAVAILABLE');
    if (invalidCatalog) result.structuredContent.a2ui[0].createSurface.catalogId = 'urn:jh:a2ui:synthetic-unsupported-catalog';
    return {toolInput: {arguments: {request}}, result};
  }
  if (view === 'ops') {
    const request = opsFixture();
    const result = createOpsToolHandler({session: syntheticSession})({request}, {_meta: syntheticMetadata});
    if (result.isError || result.structuredContent?.status !== 'ready') throw Error('SYNTHETIC_OPS_RESULT_UNAVAILABLE');
    if (invalidCatalog) result.structuredContent.a2ui[0].createSurface.catalogId = 'urn:jh:a2ui:synthetic-unsupported-catalog';
    return {toolInput: {arguments: {request}}, result};
  }
  if (view === 'tropical') {
    const request = tropicalFixture();
    const result = createTropicalToolHandler({session: syntheticSession})({request}, {_meta: syntheticMetadata});
    if (result.isError || result.structuredContent?.status !== 'ready') throw Error('SYNTHETIC_TROPICAL_RESULT_UNAVAILABLE');
    if (invalidCatalog) result.structuredContent.a2ui[0].createSurface.catalogId = 'urn:jh:a2ui:synthetic-unsupported-catalog';
    return {toolInput: {arguments: {request}}, result};
  }
  const request = revenueFixture();
  request.periods[0].calendar.sourceRef = SOURCE_ORIGIN + '/2026-12';
  request.periods[0].calendar.ownerDays.sourceRef = SOURCE_ORIGIN + '/workdays';
  request.periods[0].calendar.priorYearLookup.records[0].sourceRef = SOURCE_ORIGIN + '/2025-12';
  for (const period of request.periods.slice(1)) period.sourceRef = SOURCE_ORIGIN + '/' + period.id;
  const result = createRevenueToolHandler({session: syntheticSession})({request}, {_meta: syntheticMetadata});
  if (result.isError || result.structuredContent?.status !== 'ready') throw Error('SYNTHETIC_RESULT_UNAVAILABLE');
  if (invalidCatalog) result.structuredContent.a2ui[0].createSurface.catalogId = 'urn:jh:a2ui:synthetic-unsupported-catalog';
  return {toolInput: {arguments: {request}}, result};
}

export function syntheticResult(options) {return syntheticFixture(options).result;}

async function handoffFixture({domain,producer,invalidCatalog}) {
  const fixture=await handoffReadyFixture({domain,producer});
  fixture.variants={};
  for(const variant of ['changed','unknown','old','equal-conflict'])
    fixture.variants[variant]=await handoffReadyFixture({domain,producer,variant});
  if(invalidCatalog)fixture.result.structuredContent.a2ui[0].createSurface.catalogId='urn:jh:a2ui:synthetic-unsupported-catalog';
  return fixture;
}

function send(response, code, type, body) {
  response.writeHead(code, {'content-type': type + '; charset=utf-8', 'cache-control': 'no-store',
    'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer'});
  response.end(body);
}

function hostPage(fixture) {
  return '<!doctype html><html lang="ko"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>JH synthetic browser acceptance</title>' +
    '<style>body{margin:0;font:15px system-ui,sans-serif;background:#edf2f0;color:#263a32}' +
    'header{padding:12px 16px;display:flex;align-items:center;gap:12px;flex-wrap:wrap}' +
    'header strong{flex:1}header button{font:inherit;padding:8px 12px;min-height:44px}' +
    'iframe{display:block;width:100%;height:900px;border:0;background:white}' +
    '#chat-fallback{margin:14px;padding:16px;background:white;white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.6}' +
    '[hidden]{display:none!important}</style></head><body>' +
    '<header><strong>합성 브라우저 검증 · 실제 병원 자료 아님</strong>' +
    '<button id="reopen" type="button">검증 화면 다시 열기</button></header><div id="frame-slot"></div>' +
    '<pre id="chat-fallback" hidden></pre>' +
    '<script>window.__JH_SYNTHETIC_FIXTURE=' + jsonForScript(fixture) + ';</script>' +
    '<script src="/host.js"></script></body></html>';
}

function widgetPage(mode, view, widgetState = false) {
  const html = view === 'handoff' ? getHandoffWidgetHtml() : view === 'device' ? getDeviceWidgetHtml() : view === 'choices' ? getChoicesWidgetHtml() : view === 'ops' ? getOpsWidgetHtml() : view === 'tropical' ? getTropicalWidgetHtml() : getRevenueWidgetHtml();
  if (mode !== 'openai' && !widgetState) return html;
  // This deliberately emulates only the documented compatibility API. Pure MCP
  // mode receives no window.openai object and no invented state-recovery field.
  const bootstrap = mode === 'mcp' ? `<script>
    const harness=window.parent.__jhHarness;
    window.openai={widgetState:harness.widgetState,setWidgetState:snapshot=>harness.saveWidgetState(snapshot)};
  </script>` : `<script>
    const harness=window.parent.__jhHarness;
    window.openai={
      toolInput:harness.toolInput.arguments,
      toolOutput:harness.result.structuredContent,
      widgetState:harness.widgetState,
      setWidgetState:snapshot=>harness.saveWidgetState(snapshot),
      openExternal:options=>harness.openExternal(options)
    };
  </script>`;
  if (html.split('<head>').length !== 2) throw Error('SYNTHETIC_WIDGET_HEAD_REQUIRED');
  return html.replace('<head>', '<head>' + bootstrap);
}

export async function startHarness() {
  const requests = [];
  const server = createServer(async (request, response) => {
    const url = new URL(request.url || '/', 'http://127.0.0.1');
    requests.push({method: request.method, pathname: url.pathname});
    if (request.method !== 'GET') return send(response, 405, 'text/plain', 'Synthetic GET-only host');
    try {
      const view = url.searchParams.get('view') || 'revenue';
      if (!['revenue', 'tropical', 'ops', 'choices', 'device', 'handoff'].includes(view)) return send(response, 400, 'text/plain', 'Invalid synthetic view');
      const domain = url.searchParams.get('domain') || (view === 'handoff' ? 'station' : view === 'device' ? 'camera' : 'food');
      const producer=url.searchParams.get('producer')||'support_follow';
      if(!['support_follow','refund_trace'].includes(producer))return send(response,400,'text/plain','Invalid synthetic producer');
      if (!(view === 'handoff' ? ['station','pickle'] : view === 'device' ? ['camera','audio'] : ['food','shopping','reservation']).includes(domain)) return send(response, 400, 'text/plain', 'Invalid synthetic domain');
      if (url.pathname === '/') {
        const options={view,domain,producer,invalidCatalog:url.searchParams.get('invalidCatalog')==='1'};
        return send(response,200,'text/html',hostPage(view==='handoff'?await handoffFixture(options):syntheticFixture(options)));
      }
      if (url.pathname === '/host.js') return send(response, 200, 'text/javascript', readFileSync(path.join(DIRECTORY, 'host.js'), 'utf8'));
      if (url.pathname === '/widget') {
        const mode = url.searchParams.get('mode') || 'mcp';
        if (!['mcp', 'openai', 'unsupported'].includes(mode)) return send(response, 400, 'text/plain', 'Invalid synthetic mode');
        return send(response, 200, 'text/html', widgetPage(mode, view, url.searchParams.get('widgetState') === '1'));
      }
      if (url.pathname === '/favicon.ico') {response.writeHead(204).end(); return;}
      return send(response, 404, 'text/plain', 'Synthetic route not found');
    } catch (error) {
      send(response, 500, 'text/plain', 'Synthetic fixture unavailable: ' + error.message);
    }
  });
  await new Promise((resolve, reject) => {server.once('error', reject); server.listen(0, '127.0.0.1', resolve);});
  const address = server.address();
  if (!address || address.address !== '127.0.0.1') {server.close(); throw Error('LOOPBACK_BIND_REQUIRED');}
  return {origin: 'http://127.0.0.1:' + address.port, requests,
    close: () => new Promise((resolve, reject) => {server.close(error => error ? reject(error) : resolve()); server.closeAllConnections();})};
}
