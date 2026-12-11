/** Separate, opt-in read-only tropical view. No orders, storage or external IO. */
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {ownerSessionBinding} from '../bridge.mjs';
import {buildTropicalModel} from './model.mjs';
import {createTropicalRequestSchema} from './request-schema.mjs';
import {tropicalText} from './presentation.mjs';
import {buildTropicalSurface} from './surface.mjs';
import {createTropicalOutputContract} from './output-schema.mjs';
import {RENDERER_VERSION} from './renderer.js';
import {reviewFixedTropical} from './jh2-tropical-review.mjs';

export const RESOURCE_URI = 'ui://jh-a2ui/tropical-v0.1.1-native-1.html';
export const LEGACY_RESOURCE_URI = 'ui://jh-a2ui/tropical-v0.1.0.html';
export const RESOURCE_MIME = 'text/html;profile=mcp-app';
export const TOOL_NAME = 'jh_a2ui_tropical';
export const PILOT_FLAG = 'JH_A2UI_TROPICAL_PILOT';
export const ADAPTER_VERSION = '0.1.0';
const hash = value => createHash('sha256').update(value).digest('hex');
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');

export function tropicalPilotEnabled(env = process.env) {
  const flag = env[PILOT_FLAG];
  if (flag === undefined || flag === '' || flag === '0') return false;
  if (flag !== '1') throw new Error('A2UI_TROPICAL_PILOT_FLAG_INVALID');
  return true;
}

function removeOne(source, pattern, code) {
  if ([...source.matchAll(pattern)].length !== 1) throw new Error(code);
  return source.replace(pattern, '');
}
function declarations(source) {
  return source.replace(/^export (?=(?:const|let|function|class|async function)\s)/gm, '');
}
function noModuleRequests(source) {
  if (/^\s*(?:import\s|export\s)|\bimport\s*\(/m.test(source))
    throw new Error('A2UI_TROPICAL_WIDGET_EXTERNAL_MODULE');
  return source;
}

/** Bundle the real shared host implementation in its own lexical scope.
 * The tropical root cannot activate the revenue widget's automatic mount.
 * Resource construction never changes a shared app name or model identity.
 */
export function getTropicalWidgetHtml() {
  let html = read('./widget.html');
  if (!/\bid=["']jh-a2ui-tropical-root["']/.test(html) || /\bid=["']jh-a2ui-root["']/.test(html))
    throw new Error('A2UI_TROPICAL_WIDGET_ROOT');
  const css = read('./widget.css');
  let shared = read('../renderer.js');
  shared = removeOne(shared,
    /^import\s*\{\s*formatMetric\s*,\s*formatComparison\s*,\s*comparisonBasisLabel\s*\}\s*from\s*['"]\.\/presentation\.mjs['"];\s*$/gm,
    'A2UI_TROPICAL_SHARED_IMPORT');
  shared = removeOne(shared,
    /^export\s*\{\s*formatMetric\s*,\s*formatComparison\s*,\s*comparisonBasisLabel\s*\};\s*$/gm,
    'A2UI_TROPICAL_SHARED_EXPORT');
  const sharedBody = noModuleRequests(declarations(read('../presentation.mjs')) + '\n' + declarations(shared));
  let renderer = read('./renderer.js');
  renderer = removeOne(renderer,
    /^import\s*\{\s*createHostBridge\s*,\s*safeSourceHref\s*\}\s*from\s*['"]\.\.\/renderer\.js['"];\s*$/gm,
    'A2UI_TROPICAL_HOST_IMPORT');
  const presentationImport = /^import\s*\{\s*(formatTropicalMetric\s*,\s*tropicalText|tropicalText\s*,\s*formatTropicalMetric|formatTropicalMetric|tropicalText)\s*\}\s*from\s*['"]\.\/presentation\.mjs['"];\s*$/gm;
  if ([...renderer.matchAll(presentationImport)].length > 1) throw new Error('A2UI_TROPICAL_PRESENTATION_IMPORT');
  renderer = renderer.replace(presentationImport, '');
  const presentationBody = noModuleRequests(declarations(read('./presentation.mjs')));
  const js = 'const {createHostBridge, safeSourceHref} = (() => {\n' + sharedBody +
    '\nreturn {createHostBridge, safeSourceHref};\n})();\n' +
    'const {formatTropicalMetric, tropicalText} = (() => {\n' + presentationBody +
    '\nreturn {formatTropicalMetric, tropicalText};\n})();\n' + noModuleRequests(declarations(renderer));
  for (const [marker, value] of [
    ['<!-- JH_A2UI_STYLE -->', '<style>' + css.replace(/<\/style/gi, '<\\/style') + '</style>'],
    ['<!-- JH_A2UI_SCRIPT -->', '<script type="module">' + js.replace(/<\/script/gi, '<\\/script') + '</script>']
  ]) {
    if (html.split(marker).length !== 2) throw new Error('A2UI_TROPICAL_WIDGET_BUILD_ANCHOR');
    html = html.replace(marker, () => value);
  }
  return html;
}

const failure = (status, text) => ({isError: true, content: [{type: 'text', text: '🏴‍☠️ 열비서: ' + text}],
  structuredContent: {status, readOnly: true, writesState: false, dispatchesTools: false, ordersEnabled: false}});

export function createTropicalToolHandler({session, validateReady, env = process.env}) {
  return (args, extra = {}) => {
    const owner = ownerSessionBinding(session(), extra._meta);
    if (owner.error) return failure(owner.error, owner.error === 'chat_session_required'
      ? '현재 대화 연결을 확인한 뒤 같은 종목 자료로 이어가세요.' : '기존 JH 소유자 연결을 확인해 주세요.');
    try {
      if (!args || Object.keys(args).length !== 1 || !Object.hasOwn(args, 'request'))
        return failure('invalid_tropical_request', '현재 대화에서 확인한 종목·가격 원자료와 규칙 근거를 확인해 주세요.');
      const model = buildTropicalModel(args.request, {bindingKey: owner.digest});
      const jh2Review = reviewFixedTropical({original: args.request, model, bindingKey: owner.digest, env});
      const contextBinding = hash(owner.digest + '\n' + model.taskId + '\n' + model.sourceRevision);
      const structuredContent = {status: 'ready', model, a2ui: [buildTropicalSurface(model)], contextBinding,
        readOnly: true, writesState: false, dispatchesTools: false, ordersEnabled: false,
        provenance: {renderer: 'jh-a2ui-tropical-renderer@' + RENDERER_VERSION,
          adapter: 'jh-a2ui-tropical-adapter@' + ADAPTER_VERSION,
          protocol: 'A2UI 1.0', sourceRevision: model.sourceRevision}};
      if (validateReady) validateReady(structuredContent);
      return {content: [{type: 'text', text: tropicalText(model) + (jh2Review === null ? '' : '\n' + jh2Review)}], structuredContent,
        _meta: {'openai/widgetAccessible': false}};
    } catch (error) {
      const code = typeof error?.code === 'string' && /^A2UI_TROPICAL_[A-Z0-9_]{1,64}$/.test(error.code)
        ? error.code : 'invalid_tropical_request';
      if (typeof error?.code === 'string' && /^JH2_TROPICAL_(?:FIXTURE_OUT_OF_SCOPE|REVIEW_MISMATCH)$/.test(error.code))
        // Preserve the existing SDK error-status namespace without widening its schema.
        return failure('A2UI_TROPICAL_JH2_' + error.code.slice('JH2_TROPICAL_'.length), 'JH2 가상 검토 보류: 고정 원자료와 독립 계산을 확인해 주세요. 실제 시장·주문 검증을 수행하지 않았습니다.');
      return failure(code, '종목 자료의 기준일·정확한 수치·규칙과 체결 근거를 확인해 주세요. 미확인 상태를 체결이나 주문으로 바꾸지 않았습니다.');
    }
  };
}

export function registerTropicalA2uiTools({z, register, server, session, env = process.env}) {
  if (!tropicalPilotEnabled(env)) return false;
  const output = createTropicalOutputContract(z, {adapterVersion: ADAPTER_VERSION});
  for (const [resourceName, resourceUri] of [
    ['jh-a2ui-tropical', RESOURCE_URI], ['jh-a2ui-tropical-legacy', LEGACY_RESOURCE_URI]
  ]) server.registerResource(resourceName, resourceUri, {
    title: '열비서 종목·상태 화면', description: '제공된 종목 원자료와 규칙·체결 근거를 구분하는 읽기 전용 화면',
    mimeType: RESOURCE_MIME
  }, async () => ({contents: [{uri: resourceUri, mimeType: RESOURCE_MIME, text: getTropicalWidgetHtml(),
    _meta: {ui: {prefersBorder: false, csp: {connectDomains: [], resourceDomains: []}},
      'openai/widgetDescription': '열비서 본문은 대화에 유지하고 종목 수치·신호·체결 근거 표와 그래프를 표시합니다. 주문 기능은 없습니다.',
      'openai/widgetPrefersBorder': false,
      'openai/widgetCSP': {connect_domains: [], resource_domains: []}}}]}));
  register(TOOL_NAME, {
    title: '열비서 A2UI 종목·상태 읽기 전용 화면',
    description: '현재 대화에서 확인한 종목 원자료로 읽기 전용 화면과 같은 내용의 문자 대안을 만듭니다. ' +
      '가격·수량은 원자료의 정확한 숫자 문자열로 전달하고, 자료에 없는 가격이나 체결을 만들지 않습니다. ' +
      '규칙 신호·이론 수량·체결 근거는 구분하며 소수 수량을 임의로 반올림해 주문 수량으로 바꾸지 않습니다. ' +
      '인증된 서버가 업무·원자료 식별자를 생성하므로 사용자에게 내부 ID나 JSON 작성을 요구하지 않습니다. ' +
      '종목 선택은 이미 제공된 같은 자료의 표시만 바꾸며 가격 조회·주문·장부 저장·기기 동작을 실행하지 않습니다.',
    inputSchema: {request: createTropicalRequestSchema(z)}, outputSchema: output.schema,
    annotations: {readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true},
    _meta: {ui: {resourceUri: RESOURCE_URI, visibility: ['model']},
      'openai/outputTemplate': RESOURCE_URI, 'openai/widgetAccessible': false}
  }, createTropicalToolHandler({session, validateReady: output.validateReady, env}));
  return true;
}
