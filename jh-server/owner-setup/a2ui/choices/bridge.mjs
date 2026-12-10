/** Owner-scoped original-menu display and read-only selection review. */
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {ownerSessionBinding} from '../bridge.mjs';
import {buildChoicesModel, resolveChoicesSelection} from './model.mjs';
import {ASSISTANT_LABELS, createChoicesRequestSchema, createChoicesSelectionSchema} from './request-schema.mjs';
import {choicesText} from './presentation.mjs';
import {buildChoicesSurface} from './surface.mjs';
import {createChoicesOutputContract, createChoicesResolveOutputContract} from './output-schema.mjs';
import {RENDERER_VERSION} from './renderer.js';

export const RESOURCE_URI = 'ui://jh-a2ui/choices-v0.1.0.html';
export const RESOURCE_MIME = 'text/html;profile=mcp-app';
export const TOOL_NAME = 'jh_a2ui_choices';
export const RESOLVE_TOOL_NAME = 'jh_a2ui_choice_resolve';
export const PILOT_FLAG = 'JH_A2UI_CHOICES_PILOT';
export const ADAPTER_VERSION = '0.1.0';
const read = relative => readFileSync(new URL(relative, import.meta.url), 'utf8');
const hash = text => createHash('sha256').update(text).digest('hex');
const flags = {readOnly: true, writesState: false, dispatchesTools: false, authorizesExecution: false};
const assistant = request => ASSISTANT_LABELS[request?.domain] || '비서관리비서';

export function choicesPilotEnabled(env = process.env) {
  const flag = env[PILOT_FLAG];
  if (flag === undefined || flag === '' || flag === '0') return false;
  if (flag !== '1') throw new Error('A2UI_CHOICES_PILOT_FLAG_INVALID');
  return true;
}

function removeOne(source, pattern, code) {
  if ([...source.matchAll(pattern)].length !== 1) throw new Error(code);
  return source.replace(pattern, '');
}
const declarations = source => source.replace(/^export (?=(?:const|let|function|class|async function)\s)/gm, '');
function noModuleRequests(source) {
  if (/^\s*(?:import\s|export\s)|\bimport\s*\(/m.test(source))
    throw new Error('A2UI_CHOICES_WIDGET_EXTERNAL_MODULE');
  return source;
}

export function getChoicesWidgetHtml() {
  let html = read('./widget.html');
  if (!/\bid=["']jh-a2ui-choices-root["']/.test(html) || /\bid=["']jh-a2ui-root["']/.test(html))
    throw new Error('A2UI_CHOICES_WIDGET_ROOT');
  let shared = read('../renderer.js');
  shared = removeOne(shared,
    /^import\s*\{\s*formatMetric\s*,\s*formatComparison\s*,\s*comparisonBasisLabel\s*\}\s*from\s*['"]\.\/presentation\.mjs['"];\s*$/gm,
    'A2UI_CHOICES_SHARED_IMPORT');
  shared = removeOne(shared,
    /^export\s*\{\s*formatMetric\s*,\s*formatComparison\s*,\s*comparisonBasisLabel\s*\};\s*$/gm,
    'A2UI_CHOICES_SHARED_EXPORT');
  const sharedBody = noModuleRequests(declarations(read('../presentation.mjs')) + '\n' + declarations(shared));
  let renderer = read('./renderer.js');
  renderer = removeOne(renderer,
    /^import\s*\{\s*createHostBridge\s*,\s*safeSourceHref\s*\}\s*from\s*['"]\.\.\/renderer\.js['"];\s*$/gm,
    'A2UI_CHOICES_HOST_IMPORT');
  renderer = removeOne(renderer,
    /^import\s*\{\s*choicesText\s*,\s*selectionMessage\s*\}\s*from\s*['"]\.\/presentation\.mjs['"];\s*$/gm,
    'A2UI_CHOICES_PRESENTATION_IMPORT');
  const presentation = noModuleRequests(declarations(read('./presentation.mjs')));
  const js = 'const {createHostBridge, safeSourceHref} = (() => {\n' + sharedBody +
    '\nreturn {createHostBridge, safeSourceHref};\n})();\n' +
    'const {choicesText, selectionMessage} = (() => {\n' + presentation +
    '\nreturn {choicesText, selectionMessage};\n})();\n' + noModuleRequests(declarations(renderer));
  for (const [marker, value] of [
    ['<!-- JH_A2UI_STYLE -->', '<style>' + read('./widget.css').replace(/<\/style/gi, '<\\/style') + '</style>'],
    ['<!-- JH_A2UI_SCRIPT -->', '<script type="module">' + js.replace(/<\/script/gi, '<\\/script') + '</script>']
  ]) {
    if (html.split(marker).length !== 2) throw new Error('A2UI_CHOICES_WIDGET_BUILD_ANCHOR');
    html = html.replace(marker, () => value);
  }
  return html;
}

const failure = (status, text, request) => ({isError: true,
  content: [{type: 'text', text: '🏴‍☠️ ' + assistant(request) + ': ' + text}],
  structuredContent: {status, ...flags}});
const exceptionCode = error => typeof error?.code === 'string' && /^A2UI_CHOICES_[A-Z0-9_]{1,64}$/.test(error.code)
  ? error.code : 'invalid_choices_request';

function ownerFor(session, extra, request) {
  const owner = ownerSessionBinding(session(), extra._meta);
  return owner.error ? {failure: failure(owner.error, owner.error === 'chat_session_required'
    ? '현재 대화 연결을 확인한 뒤 같은 선택 목록으로 이어가세요.'
    : '기존 JH 소유자 연결을 확인해 주세요.', request)} : owner;
}

export function createChoicesToolHandler({session, validateReady}) {
  return (args, extra = {}) => {
    const owner = ownerFor(session, extra, args?.request);
    if (owner.failure) return owner.failure;
    try {
      if (!args || Object.keys(args).length !== 1 || !Object.hasOwn(args, 'request'))
        return failure('invalid_choices_request', '현재 업무의 실제 선택 목록과 자료 시각을 확인해 주세요.', args?.request);
      const model = buildChoicesModel(args.request, {bindingKey: owner.digest});
      const contextBinding = hash(owner.digest + '\n' + model.taskId + '\n' + model.sourceRevision);
      const structuredContent = {status: 'ready', model, a2ui: [buildChoicesSurface(model)], contextBinding,
        ...flags, provenance: {renderer: 'jh-a2ui-choices-renderer@' + RENDERER_VERSION,
          adapter: 'jh-a2ui-choices-adapter@' + ADAPTER_VERSION, protocol: 'A2UI 1.0',
          sourceRevision: model.sourceRevision}};
      if (validateReady) validateReady(structuredContent);
      return {content: [{type: 'text', text: choicesText(model)}], structuredContent,
        _meta: {'openai/widgetAccessible': false}};
    } catch (error) {
      return failure(exceptionCode(error), '현재 업무·대화·선택 목록과 조건이 같은지 원자료를 확인해 주세요. 이전 선택을 새 주문이나 예약으로 실행하지 않았습니다.', args?.request);
    }
  };
}

export function createChoicesResolveHandler({session, validateResolved}) {
  return (args, extra = {}) => {
    const owner = ownerFor(session, extra, args?.request);
    if (owner.failure) return owner.failure;
    try {
      if (!args || Object.keys(args).length !== 2 || !Object.hasOwn(args, 'request') || !Object.hasOwn(args, 'selection'))
        return failure('invalid_choices_request', '현재 원 메뉴를 다시 읽어 선택 내용과 대조해 주세요.', args?.request);
      const resolution = resolveChoicesSelection(args.request, args.selection, {bindingKey: owner.digest});
      const structuredContent = {status: 'selection_checked_against_supplied_snapshot', resolution, ...flags};
      if (validateResolved) validateResolved(structuredContent);
      const text = '🏴‍☠️ ' + assistant(args.request) + ': ' + resolution.label + ' 선택을 제공된 현재 목록과 대조했습니다. ' +
        (resolution.requiresResultInspection ? '앞선 처리 결과 확인부터 이어갑니다.' : '같은 업무에서 선택 내용 확인을 이어갑니다.');
      return {content: [{type: 'text', text}], structuredContent};
    } catch (error) {
      return failure(exceptionCode(error), '목록·조건·대화가 달라졌거나 선택을 확인할 수 없습니다. 현재 원자료를 다시 확인한 뒤 같은 업무에서 이어가세요.', args?.request);
    }
  };
}

export function registerChoicesA2uiTools({z, register, server, session, env = process.env}) {
  if (!choicesPilotEnabled(env)) return false;
  const output = createChoicesOutputContract(z, {adapterVersion: ADAPTER_VERSION});
  const resolved = createChoicesResolveOutputContract(z);
  server.registerResource('jh-a2ui-choices', RESOURCE_URI, {
    title: '메뉴·상품 옵션·일정 선택',
    description: '기존 업무의 선택 목록을 비교하고 같은 대화에서 선택 확인을 이어가는 화면',
    mimeType: RESOURCE_MIME
  }, async () => ({contents: [{uri: RESOURCE_URI, mimeType: RESOURCE_MIME, text: getChoicesWidgetHtml(),
    _meta: {ui: {prefersBorder: false, csp: {connectDomains: [], resourceDomains: []}},
      'openai/widgetDescription': '무채색 비교 표와 선택 상세입니다. 사용자가 검토 후 누르면 선택 내용을 같은 대화로 전달합니다.',
      'openai/widgetPrefersBorder': false,
      'openai/widgetCSP': {connect_domains: [], resource_domains: []}}}]}));
  const annotations = {readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true};
  register(TOOL_NAME, {
    title: '먹비서·쇼핑비서·예약비서 선택 화면',
    description: '현재 업무 원장에서 읽은 실제 task.menu의 선택지를 그대로 표시합니다. domain은 기존 담당 food/shopping/reservation입니다. ' +
      'source와 task는 기존 원장과 현재 activeByThread에서 투영하고 details는 이미 확인한 원문 비교 정보만 넣습니다. ' +
      '이 화면을 만들려고 가상 원장·업무·후보·가격·좌석·건강 판단을 만들지 않습니다. 원 메뉴가 없으면 기존 대화의 문자·번호 선택을 유지합니다. ' +
      '글 답변은 담당 비서와 해골깃발 형식을 유지하며 표와 선택만 이 화면으로 보냅니다. ' +
      '선택은 미리 고르지 않으며 사용자가 검토 후 이어가기 버튼을 누를 때만 같은 대화에 전달합니다. ' +
      '후속 대화의 jhChoiceSelection.confirmedSelection을 받으면 현재 원장을 다시 읽고 jh_a2ui_choice_resolve로 같은 메뉴를 대조한 뒤 기존 tasks.select 읽기 검증/담당 업무로 이어갑니다. ' +
      '화면 선택·대화 전달은 원 메뉴 SELECT 저장이나 주문·예약·결제 승인이 아닙니다. 미확정 외부 결과가 있으면 먼저 원결과를 확인합니다. ' +
      '사용자에게 내부 식별자나 JSON 입력을 요구하지 않습니다.',
    inputSchema: {request: createChoicesRequestSchema(z)}, outputSchema: output.schema, annotations,
    _meta: {ui: {resourceUri: RESOURCE_URI, visibility: ['model']},
      'openai/outputTemplate': RESOURCE_URI, 'openai/widgetAccessible': false}
  }, createChoicesToolHandler({session, validateReady: output.validateReady}));
  register(RESOLVE_TOOL_NAME, {
    title: '같은 업무의 선택 내용 대조',
    description: '선택 화면에서 사용자가 명시적으로 전달한 jhChoiceSelection.confirmedSelection만 받습니다. ' +
      'request는 같은 원장·현재 active task·현재 menu를 새로 읽은 투영이어야 하며 오래된 화면 입력을 최신이라고 다시 넣지 않습니다. ' +
      '소유자·현재 대화 결속, task/menu/choice, 조건 버전과 정확한 원값의 해시를 대조하고 현재 원 메뉴의 value와 기존 tasks.select resolverInput을 돌려줍니다. ' +
      '이 도구는 원장을 직접 가져오거나 SELECT를 저장하지 않습니다. 반환을 실제 기존 tasks.select 읽기 검증과 담당 비서의 host_review/inspect_result 경로로 연결합니다. ' +
      '원자료 조회가 실패했거나 메뉴가 바뀌면 옛 선택을 재전송하지 말고 현재 목록을 안내합니다. 주문·예약·결제를 실행하지 않습니다.',
    inputSchema: {request: createChoicesRequestSchema(z), selection: createChoicesSelectionSchema(z)},
    outputSchema: resolved.schema, annotations,
    _meta: {ui: {visibility: ['model']}, 'openai/widgetAccessible': false}
  }, createChoicesResolveHandler({session, validateResolved: resolved.validateResolved}));
  return true;
}
