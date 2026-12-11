/** Read-only A2UI pilot. No job queues, device controls, storage or network IO. */
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {buildRevenueModel} from './revenue-model.mjs';
import {buildRevenueSurface} from './surface.mjs';
import {formatMetric, formatComparison, comparisonBasisLabel} from './presentation.mjs';
import {createRevenueRequestSchema} from './request-schema.mjs';
import {buildRevenueRequestFromCalendar} from './request-builder.mjs';
import {createRevenueOutputContract} from './output-schema.mjs';
import {RENDERER_VERSION} from './renderer.js';
import {reviewFixedRevenue} from './jh2-revenue-review.mjs';

// New renderer delivery, with previous URI aliases retained for older descriptors.
export const RESOURCE_URI = 'ui://jh-a2ui/revenue-v0.1.2-native-1.html';
export const SEA_RESOURCE_URI = 'ui://jh-a2ui/revenue-v0.1.1-sea-1.html';
export const LEGACY_RESOURCE_URI = 'ui://jh-a2ui/revenue-v0.1.1.html';
export const RESOURCE_MIME = 'text/html;profile=mcp-app';
export const TOOL_NAME = 'jh_a2ui_revenue';
export const PILOT_FLAG = 'JH_A2UI_REVENUE_PILOT';
export const ADAPTER_VERSION = '0.1.3';
const hash = value => createHash('sha256').update(value).digest('hex');
const line = (value, max = 512) => typeof value === 'string' && value.length > 0 &&
  value.length <= max && value.trim() === value && !/[\u0000-\u001f\u007f]/u.test(value);

export function a2uiPilotEnabled(env = process.env) {
  const flag = env[PILOT_FLAG];
  if (flag === undefined || flag === '' || flag === '0') return false;
  if (flag !== '1') throw new Error('A2UI_PILOT_FLAG_INVALID');
  return true;
}

/** The resource contains only code. Private aggregates arrive through the tool result. */
export function getRevenueWidgetHtml() {
  let html = readFileSync(new URL('./widget.html', import.meta.url), 'utf8');
  const css = readFileSync(new URL('./widget.css', import.meta.url), 'utf8');
  let js = readFileSync(new URL('./renderer.js', import.meta.url), 'utf8');
  const presentation = readFileSync(new URL('./presentation.mjs', import.meta.url), 'utf8');
  // Keep the normal ESM import for tests/server use, but inline this exact local
  // module in the resource. A sandboxed ui:// page must not fetch relative files.
  const imports = /^import\s*\{\s*formatMetric\s*,\s*formatComparison\s*,\s*comparisonBasisLabel\s*\}\s*from\s*['"]\.\/presentation\.mjs['"];\s*$/gm;
  const exports = /^export\s*\{\s*formatMetric\s*,\s*formatComparison\s*,\s*comparisonBasisLabel\s*\}(?:\s*from\s*['"]\.\/presentation\.mjs['"])?;\s*$/gm;
  if ([...js.matchAll(imports)].length !== 1 || [...js.matchAll(exports)].length !== 1)
    throw new Error('A2UI_PRESENTATION_BUILD_ANCHOR');
  js = presentation.replace(/^export function /gm, 'function ') + '\n' + js.replace(imports, '').replace(exports, '');
  if (/^\s*import\s|^\s*export\s*\{[^}]*\}\s*from\s/m.test(js))
    throw new Error('A2UI_WIDGET_EXTERNAL_MODULE');
  for (const [marker, value] of [
    ['<!-- JH_A2UI_STYLE -->', '<style>' + css.replace(/<\/style/gi, '<\\/style') + '</style>'],
    ['<!-- JH_A2UI_SCRIPT -->', '<script type="module">' + js.replace(/<\/script/gi, '<\\/script') + '</script>']
  ]) {
    if (html.split(marker).length !== 2) throw new Error('A2UI_WIDGET_BUILD_ANCHOR');
    html = html.replace(marker, () => value);
  }
  return html;
}

export function revenueText(model) {
  const period = model.periods.find(row => row.id === model.selectedPeriod);
  const lines = ['🏴‍☠️ 매출비서: ' + period.label, '기준일 ' + model.asOf + ' · 자료 마감 ' + period.through];
  for (const metric of period.metrics) {
    lines.push(metric.label + ': ' + formatMetric(metric) + (metric.kind === 'estimate' ? ' (추정)' : ''));
  }
  if (period.comparison?.label) lines.push(formatComparison(period.comparison), comparisonBasisLabel(period.comparison.basis));
  lines.push(...period.notes);
  if (period.sources.length) lines.push('근거 자료:', ...period.sources.map(source => source.label + ' · ' + source.ref));
  lines.push('기간 선택: ' + model.periods.map((row, index) => (index + 1) + '. ' + row.label +
    (row.id === model.selectedPeriod ? ' (현재 선택)' : '')).join(' / '));
  lines.push('화면이 열리지 않으면 위 번호로 같은 자료의 기간을 선택해 주세요.');
  return lines.filter(value => value !== '').join('\n');
}

export function ownerSessionBinding(claims, meta) {
  if (!claims || !/^[a-f0-9]{64}$/.test(claims.owner ?? '') || !line(claims.aud) ||
      !line(claims.client) || !line(claims.notebookGrant, 128) ||
      ![claims.aud, claims.aud + '/mcp', claims.aud + '/mcp?catalog=103'].includes(claims.resource))
    return {error: 'owner_authorization_required'};
  if (!line(meta?.['openai/session']) ||
      (meta['openai/subject'] != null && !line(meta['openai/subject']))) return {error: 'chat_session_required'};
  return {digest: hash(JSON.stringify([claims.owner, claims.client, claims.resource,
    claims.notebookGrant, meta['openai/session'], meta['openai/subject'] ?? null]))};
}

const failure = (code, message) => ({isError: true,
  content: [{type: 'text', text: '🏴‍☠️ 매출비서: ' + message}],
  structuredContent: {status: code, readOnly: true, writesState: false, dispatchesTools: false}});

export function createRevenueToolHandler({session, validateReady, env = process.env}) {
  return (args, extra = {}) => {
    const owner = ownerSessionBinding(session(), extra._meta);
    if (owner.error) return failure(owner.error, owner.error === 'chat_session_required' ?
      '현재 대화 연결을 확인한 뒤 같은 매출 자료로 이어가세요.' : '기존 JH 소유자 연결을 확인해 주세요.');
    try {
      if (!args || Object.keys(args).length !== 1 || !Object.hasOwn(args, 'request') ||
          Buffer.byteLength(JSON.stringify(args.request), 'utf8') > 96 * 1024)
        return failure('invalid_revenue_request', '이번 대화의 월별 매출 집계와 선택 기간을 확인해 주세요.');
      const request = args.request?.kind === 'calendar_source'
        ? buildRevenueRequestFromCalendar(args.request.calendar, {bindingKey: owner.digest})
        : args.request;
      const model = buildRevenueModel(request);
      const jh2Review = reviewFixedRevenue({original: args.request, request, model, bindingKey: owner.digest, env});
      // No raw identity, credential or conversation identifier is returned to the iframe.
      const contextBinding = hash(owner.digest + '\n' + model.taskId + '\n' + model.sourceRevision);
      const structuredContent = {model, a2ui: [buildRevenueSurface(model)], contextBinding,
          status: 'ready', readOnly: true, writesState: false, dispatchesTools: false,
          provenance: {calculator: 'JH revenue 466', renderer: 'jh-a2ui-renderer@' + RENDERER_VERSION,
            adapter: 'jh-a2ui-revenue-adapter@' + ADAPTER_VERSION,
            protocol: 'A2UI 1.0', sourceRevision: model.sourceRevision}};
      // SDK 1.25.2 needs an object at the output-schema root. Its client also
      // validates structured error results, so successful payload completeness
      // is enforced here while the advertised object covers both outcomes.
      if (validateReady) validateReady(structuredContent);
      return {content: [{type: 'text', text: revenueText(model) + (jh2Review === null ? '' : '\n' + jh2Review)}], structuredContent,
        _meta: {'openai/widgetAccessible': false}};
    } catch (error) {
      const code = typeof error?.code === 'string' && /^[A-Z0-9_]{3,80}$/.test(error.code) ?
        error.code : 'invalid_revenue_request';
      if (code.startsWith('JH2_REVENUE_')) return failure(code, 'JH2 가상 검토를 보류했습니다. 고정 시험 원자료와 독립 결과를 확인해 주세요. 실제 매출 또는 실행 완료를 판단하지 않았습니다.');
      return failure(code, '매출 자료의 날짜·집계 기준·진료일 또는 선택 기간을 확인해 주세요. 확인되지 않은 값을 채우지 않았습니다.');
    }
  };
}

/** Called by the existing owner-authenticated MCP composition, only when explicitly enabled. */
export function registerA2uiTools({z, register, server, session, env = process.env}) {
  if (!a2uiPilotEnabled(env)) return false;
  const output = createRevenueOutputContract(z, {adapterVersion: ADAPTER_VERSION});
  for (const [resourceName, resourceUri] of [
    ['jh-a2ui-revenue', RESOURCE_URI],
    ['jh-a2ui-revenue-sea-1', SEA_RESOURCE_URI],
    ['jh-a2ui-revenue-legacy', LEGACY_RESOURCE_URI]
  ]) server.registerResource(resourceName, resourceUri, {
    title: '매출비서 기간 선택 화면', description: '선택한 기간의 확인된 매출과 추정치를 보여주는 읽기 전용 화면',
    mimeType: RESOURCE_MIME
  }, async () => ({contents: [{uri: resourceUri, mimeType: RESOURCE_MIME, text: getRevenueWidgetHtml(),
    _meta: {ui: {prefersBorder: false, csp: {connectDomains: [], resourceDomains: []}},
      'openai/widgetDescription': '매출비서 본문은 대화에 유지하고 같은 원자료의 수치·전년 비교 표, 그래프와 근거를 표시합니다.',
      'openai/widgetPrefersBorder': false,
      'openai/widgetCSP': {connect_domains: [], resource_domains: []}}}]}));
  register(TOOL_NAME, {
    title: '매출비서 A2UI 기간 선택 화면',
    description: '현재 대화에서 확인한 병원 단위 월별 집계로 읽기 전용 화면과 문자 대안을 만듭니다. ' +
      '이번 달은 request.kind=calendar_source와 request.calendar에 기존 매출비서의 chat_month_calendar 원입력을 그대로 사용합니다. ' +
      '계산 결과나 반올림한 표시값을 원입력으로 바꾸지 않습니다. 이 경로의 작업·자료 식별자는 인증된 서버가 만들므로 사용자에게 JSON이나 내부 식별자를 요구하지 않습니다. ' +
      '여러 달을 함께 확인할 때는 기존 request의 taskId, sourceRevision, asOf(한국 날짜), clinicRef, basisRef, selectedPeriod와 periods(최대 12개)를 사용합니다. ' +
      '당월 current와 마감월 closed의 필드 및 진료일·전년 자료는 입력 스키마의 정의를 따릅니다. 아직 조회하지 않은 전년 자료는 not_checked로 표시하고 추측하지 않습니다. ' +
      '환자별 정보는 전달하지 않습니다. 기간 선택은 같은 자료의 표시만 바꾸며 장부·예약·결제·기기 상태를 변경하지 않습니다.',
    inputSchema: {request: createRevenueRequestSchema(z)},
    outputSchema: output.schema,
    annotations: {readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true},
    _meta: {ui: {resourceUri: RESOURCE_URI, visibility: ['model']},
      'openai/outputTemplate': RESOURCE_URI, 'openai/widgetAccessible': false}
  }, createRevenueToolHandler({session, validateReady: output.validateReady, env}));
  return true;
}
