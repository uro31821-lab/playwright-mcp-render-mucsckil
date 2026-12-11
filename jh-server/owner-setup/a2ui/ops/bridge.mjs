/** Owner-scoped, read-only display of an existing manager.view projection. */
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {ownerSessionBinding} from '../bridge.mjs';
import {buildOpsChatUpdate} from './delta.mjs';
import {createOpsDisplayPreferencesSchema,applyOpsDisplayPreferences} from './personal-display.mjs';
import {createOpsInterfaceReviewSchema,appendOpsInterfaceReview} from './interface-review.mjs';
import {createOpsRequestSchema,createOpsPreviousSchema,createOpsRequestEnvelopeSchema,
  MAX_OPS_REQUEST_BYTES, OPS_ENVELOPE_CHUNK_CHARS, MAX_OPS_ENVELOPE_ENCODED_CHARS,
  MAX_OPS_ENVELOPE_CHUNKS} from './request-schema.mjs';
import {buildOpsSurface} from './surface.mjs';
import {createOpsOutputContract} from './output-schema.mjs';
import {RENDERER_VERSION} from './renderer.js';

export const RESOURCE_URI = 'ui://jh-a2ui/ops-v0.1.0.html';
export const RESOURCE_MIME = 'text/html;profile=mcp-app';
export const TOOL_NAME = 'jh_a2ui_ops';
export const PILOT_FLAG = 'JH_A2UI_OPS_PILOT';
export const ADAPTER_VERSION = '0.1.0';
const hash = value => createHash('sha256').update(value).digest('hex');
const read = relative => readFileSync(new URL(relative, import.meta.url), 'utf8');

export function opsPilotEnabled(env = process.env) {
  const flag = env[PILOT_FLAG];
  if (flag === undefined || flag === '' || flag === '0') return false;
  if (flag !== '1') throw new Error('A2UI_OPS_PILOT_FLAG_INVALID');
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
    throw new Error('A2UI_OPS_WIDGET_EXTERNAL_MODULE');
  return source;
}

/** The same checked host transport is isolated from each app's display code.
 * Widget HTML contains code only; task data arrives through the host result.
 */
export function getOpsWidgetHtml() {
  let html = read('./widget.html');
  if (!/\bid=["']jh-a2ui-ops-root["']/.test(html) || /\bid=["']jh-a2ui-root["']/.test(html))
    throw new Error('A2UI_OPS_WIDGET_ROOT');
  let shared = read('../renderer.js');
  shared = removeOne(shared,
    /^import\s*\{\s*formatMetric\s*,\s*formatComparison\s*,\s*comparisonBasisLabel\s*\}\s*from\s*['"]\.\/presentation\.mjs['"];\s*$/gm,
    'A2UI_OPS_SHARED_IMPORT');
  shared = removeOne(shared,
    /^export\s*\{\s*formatMetric\s*,\s*formatComparison\s*,\s*comparisonBasisLabel\s*\};\s*$/gm,
    'A2UI_OPS_SHARED_EXPORT');
  const sharedBody = noModuleRequests(declarations(read('../presentation.mjs')) + '\n' + declarations(shared));
  let renderer = read('./renderer.js');
  renderer = removeOne(renderer,
    /^import\s*\{\s*createHostBridge\s*,\s*safeSourceHref\s*\}\s*from\s*['"]\.\.\/renderer\.js['"];\s*$/gm,
    'A2UI_OPS_HOST_IMPORT');
  renderer = removeOne(renderer,
    /^import\s*\{\s*(?:formatOpsTime\s*,\s*opsText|opsText\s*,\s*formatOpsTime)\s*\}\s*from\s*['"]\.\/presentation\.mjs['"];\s*$/gm,
    'A2UI_OPS_PRESENTATION_IMPORT');
  const presentation = noModuleRequests(declarations(read('./presentation.mjs')));
  const js = 'const {createHostBridge, safeSourceHref} = (() => {\n' + sharedBody +
    '\nreturn {createHostBridge, safeSourceHref};\n})();\n' +
    'const {formatOpsTime, opsText} = (() => {\n' + presentation +
    '\nreturn {formatOpsTime, opsText};\n})();\n' + noModuleRequests(declarations(renderer));
  for (const [marker, value] of [
    ['<!-- JH_A2UI_STYLE -->', '<style>' + read('./widget.css').replace(/<\/style/gi, '<\\/style') + '</style>'],
    ['<!-- JH_A2UI_SCRIPT -->', '<script type="module">' + js.replace(/<\/script/gi, '<\\/script') + '</script>']
  ]) {
    if (html.split(marker).length !== 2) throw new Error('A2UI_OPS_WIDGET_BUILD_ANCHOR');
    html = html.replace(marker, () => value);
  }
  return html;
}

const failure = (status, text) => ({isError: true,
  content: [{type: 'text', text: '🏴‍☠️ 비서관리비서: ' + text}],
  structuredContent: {status, readOnly: true, writesState: false,
    dispatchesTools: false, authorizesExecution: false}});

// Report only bounded stage names and known classifications. The host may
// discard structured error data, so retain safe diagnostics in the text.
const OPS_FAILURE_STAGES = Object.freeze({
  request: '요청 형식 확인',
  source: '원자료·업무 상태 대조',
  presentation: '문자 안내 구성',
  surface: '화면 구성',
  output: '최종 응답 검증'
});
const OPS_PUBLIC_ERRORS = new Set([
  'AUTHENTICATED_BINDING_REQUIRED', 'CAPABILITY_MISMATCH', 'CARD_MISMATCH',
  'CARD_SAFETY_MISMATCH', 'COMPLETION_MISMATCH', 'CONDITION_MISMATCH',
  'DATA_LIMIT', 'DUPLICATE_CAPABILITY', 'DUPLICATE_EFFECT', 'DUPLICATE_ROLE',
  'DUPLICATE_SOURCE', 'DUPLICATE_STEP', 'DUPLICATE_TASK',
  'EFFECT_EVIDENCE_REQUIRED', 'ENVELOPE_INVALID', 'ENVELOPE_DIGEST_MISMATCH', 'INVALID_JSON', 'LATEST_OBSERVATION_INCOMPLETE',
  'LATEST_OBSERVATION_MISMATCH', 'MENU_BINDING_MISMATCH',
  'OPERATIONS_EVIDENCE_MISMATCH', 'REQUEST_INVALID', 'REVIEW_BINDING_MISMATCH',
  'SELECTION_INVALID', 'SOURCE_BINDING_MISMATCH', 'SOURCE_INVALID',
  'TASK_BINDING_MISMATCH', 'TASK_COUNT_MISMATCH', 'TIME_INVALID',
  'TIME_MISMATCH'
].map(code => 'A2UI_OPS_' + code));
const OPS_CARD_FIELDS = Object.freeze({
  title: '제목', currentStep: '현재 단계', nextStep: '다음 단계',
  statusLabel: '업무 상태', owner: '담당 비서'
});
const OPS_CARD_VALUE_KINDS = Object.freeze({
  absent: '값 없음', null_text: '널을 뜻하는 문자', text: '문자열', other: '기타 형식'
});
function failureDetail(stage, code, mismatch) {
  const text = '\n확인 단계: ' + OPS_FAILURE_STAGES[stage] +
    '\n오류 분류: ' + (OPS_PUBLIC_ERRORS.has(code) ? code : 'invalid_ops_request');
  if (stage !== 'source' || code !== 'A2UI_OPS_CARD_MISMATCH' ||
      !mismatch || !Object.hasOwn(OPS_CARD_FIELDS, mismatch.field) ||
      !Object.hasOwn(OPS_CARD_VALUE_KINDS, mismatch.sourceKind) ||
      !Object.hasOwn(OPS_CARD_VALUE_KINDS, mismatch.cardKind)) return text;
  return text + '\n불일치 항목: ' + OPS_CARD_FIELDS[mismatch.field] +
    '\n원자료 형식: ' + OPS_CARD_VALUE_KINDS[mismatch.sourceKind] +
    ' / 카드 형식: ' + OPS_CARD_VALUE_KINDS[mismatch.cardKind];
}

// Decode a producer-generated transport copy, not a raw ledger. Keep the
// existing model's strict schema, source equality, and authorization checks.
function decodeRequestEnvelope(envelope) {
  const fail = code => {throw Object.assign(new Error('A2UI_OPS_' + code), {code: 'A2UI_OPS_' + code});};
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope) ||
      !Object.hasOwn(envelope,'sha256') || typeof envelope.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(envelope.sha256)) fail('ENVELOPE_INVALID');
  let json, bytes;
  if (Object.hasOwn(envelope,'json')) {
    if (Object.keys(envelope).length !== 2 || typeof envelope.json !== 'string')
      fail('ENVELOPE_INVALID');
    json = envelope.json;
    if (Buffer.byteLength(json,'utf8') > MAX_OPS_REQUEST_BYTES) fail('DATA_LIMIT');
    bytes = Buffer.from(json,'utf8');
  } else {
    if (Object.keys(envelope).length !== 3 || !Object.hasOwn(envelope,'encoding') ||
        !Object.hasOwn(envelope,'chunks') || envelope.encoding !== 'utf8-base64-chunks' ||
        !Array.isArray(envelope.chunks) || envelope.chunks.length === 0)
      fail('ENVELOPE_INVALID');
    const chunks = envelope.chunks;
    if (chunks.length > MAX_OPS_ENVELOPE_CHUNKS) fail('DATA_LIMIT');
    let size = 0;
    for (let i=0; i<chunks.length; i++) {
      const chunk = chunks[i], last = i===chunks.length-1;
      if (typeof chunk !== 'string' || chunk.length < 4 || chunk.length%4 !== 0 ||
          (!last && chunk.length !== OPS_ENVELOPE_CHUNK_CHARS)) fail('ENVELOPE_INVALID');
      if (chunk.length > OPS_ENVELOPE_CHUNK_CHARS) fail('DATA_LIMIT');
      // Padding is only valid at the very end; round-trip check below also
      // rejects noncanonical pad bits, whitespace and permissive decoding.
      if (!(last ? /^[A-Za-z0-9+/]+={0,2}$/ : /^[A-Za-z0-9+/]+$/).test(chunk))
        fail('ENVELOPE_INVALID');
      size += chunk.length;
      if (size > MAX_OPS_ENVELOPE_ENCODED_CHARS) fail('DATA_LIMIT');
    }
    const encoded = chunks.join('');
    bytes = Buffer.from(encoded,'base64');
    if (bytes.length > MAX_OPS_REQUEST_BYTES) fail('DATA_LIMIT');
    if (bytes.toString('base64') !== encoded) fail('ENVELOPE_INVALID');
  }
  // Check original-byte integrity before interpreting any decoded text.
  if (hash(bytes) !== envelope.sha256) fail('ENVELOPE_DIGEST_MISMATCH');
  if (json === undefined) {
    json = bytes.toString('utf8');
    if (!Buffer.from(json,'utf8').equals(bytes)) fail('ENVELOPE_INVALID');
  }
  let value;
  try { value = JSON.parse(json); }
  catch { fail('ENVELOPE_INVALID'); }
  // Require the same compact JSON.stringify representation in both modes.
  // Never repair, normalize, or accept a mismatched original document.
  if (JSON.stringify(value) !== json) fail('ENVELOPE_INVALID');
  return value;
}

export function createOpsToolHandler({session, validateReady}) {
  return (args, extra = {}) => {
    const owner = ownerSessionBinding(session(), extra._meta);
    if (owner.error) return failure(owner.error, owner.error === 'chat_session_required'
      ? '현재 대화 연결을 확인한 뒤 같은 작업 자료로 이어가세요.' : '기존 JH 소유자 연결을 확인해 주세요.');
    let stage = 'request';
    try {
      if (!args || Object.hasOwn(args,'request') === Object.hasOwn(args,'requestEnvelope') ||
          Object.keys(args).some(key=>!['request','requestEnvelope','previous','displayPreferences','interfaceFeedback'].includes(key)))
        return failure('invalid_ops_request', '기존 작업 원장의 관리 조회 결과와 자료 시각을 확인해 주세요.' + failureDetail(stage, 'invalid_ops_request'));
      const request = Object.hasOwn(args,'requestEnvelope')
        ? decodeRequestEnvelope(args.requestEnvelope) : args.request;
      stage = 'source';
      const {model,text} = buildOpsChatUpdate(request,args.previous,owner.digest);
      const contextBinding = hash(owner.digest + '\n' + model.taskId + '\n' + model.sourceRevision);
      stage = 'presentation';
      const personalizedText=applyOpsDisplayPreferences({model,text,preferences:args.displayPreferences,contextBinding,partialUpdate:args.previous!==undefined});
      const displayText=appendOpsInterfaceReview({model,text:personalizedText,contextBinding,feedback:args.interfaceFeedback});
      stage = 'surface';
      const structuredContent = {status: 'ready', model, a2ui: [buildOpsSurface(model)], contextBinding,
        readOnly: true, writesState: false, dispatchesTools: false, authorizesExecution: false,
        provenance: {renderer: 'jh-a2ui-ops-renderer@' + RENDERER_VERSION,
          adapter: 'jh-a2ui-ops-adapter@' + ADAPTER_VERSION, protocol: 'A2UI 1.0',
          sourceRevision: model.sourceRevision}};
      stage = 'output';
      if (validateReady) validateReady(structuredContent);
      return {content: [{type: 'text', text:displayText}], structuredContent,
        _meta: {'openai/widgetAccessible': false}};
    } catch (error) {
      const code = typeof error?.code === 'string' && /^A2UI_OPS_[A-Z0-9_]{1,64}$/.test(error.code)
        ? error.code : 'invalid_ops_request';
      return failure(code, '기록된 작업 상태·근거·원본 시각을 확인해 주세요. 원장 조회 실패를 빈 작업 목록이나 완료 상태로 바꾸지 않았습니다.' + failureDetail(stage, code, error?.cardMismatch));
    }
  };
}

export function registerOpsA2uiTools({z, register, server, session, env = process.env}) {
  if (!opsPilotEnabled(env)) return false;
  const output = createOpsOutputContract(z, {adapterVersion: ADAPTER_VERSION});
  server.registerResource('jh-a2ui-ops', RESOURCE_URI, {
    title: '비서관리비서 작업 진행표',
    description: '기존 관리 조회의 작업 기록·마지막 확인·미확정 결과를 보여주는 읽기 전용 표',
    mimeType: RESOURCE_MIME
  }, async () => ({contents: [{uri: RESOURCE_URI, mimeType: RESOURCE_MIME, text: getOpsWidgetHtml(),
    _meta: {ui: {prefersBorder: false, csp: {connectDomains: [], resourceDomains: []}},
      'openai/widgetDescription': '무채색 표와 건수 도형으로 작업 기록과 선택 상세를 확인합니다. 실행·재개·승인은 수행하지 않습니다.',
      'openai/widgetPrefersBorder': false,
      'openai/widgetCSP': {connect_domains: [], resource_domains: []}}}]}));
  register(TOOL_NAME, {
    title: '비서관리비서 A2UI 작업 진행표',
    description: '실제 기존 원장을 읽은 manager.view 결과와 원본 참조·시각으로 작업 표와 같은 내용의 문자 대안을 만듭니다. ' +
      '기존 비서의 글 답변은 해당 비서 이름과 해골깃발 형식을 유지하며 이 도구는 표·건수·선택 상세만 표시합니다. ' +
      '개인 맞춤 표시에는 실제로 제공된 에비서의 preferenceQuery와 preferenceRecords를 displayPreferences에 전달합니다. 문맥 A2UI 비서관리비서, 항목 글씨 크기(작게/기본/크게), 출력 형식(요약/전체), 자주 쓰는 선택(현재 작업의 정확한 제목)을 지원합니다. 일회 지시의 회차는 현재 원결과 contextBinding과 같아야 합니다. 이전 기록을 추측하거나 다른 회차의 지시를 새 회차로 옮기지 않습니다. 글씨 선호는 지원하는 화면에서만 반영하고, 자주 쓰는 선택은 안내만 하며 번호·선택·실행 권한을 변경하지 않습니다. ' +
      '인터페이스 개선 검토는 실제 제공된 반복 입력·재선택 관찰을 interfaceFeedback에 전달할 때만 진행합니다. 원결과의 taskId/sourceRevision/contextBinding 및 현재 목록의 원 업무 ID로 대조합니다. 관찰을 추정하거나 입력값·인증값·개인정보를 넣지 않습니다. 화면 개선 후보만 제시하며 필수 인증·승인·조건 재검토를 생략하지 않습니다. ' +
      '하던 일 또는 계속 요청은 원장에서 현재 대화에 등록된 업무만 이어보기 후보로 사용합니다. 마지막 수정일·첫 항목·상세 선택으로 업무를 추측하지 않으며 최신 원장 확인 전 자동 재개하지 않습니다. ' +
      '원장을 조회하지 못했으면 호출하지 말고 조회 불가를 알려주세요. 가상 작업·예시 상태를 실제 원장으로 넣지 않습니다. ' +
      '기존 request의 전달 과정에서 문자열 변형이 확인되면 원 생산자가 기존 관리 조회 요청을 JSON.stringify로 한 번 직렬화하고 정확한 UTF-8 SHA-256을 계산한 requestEnvelope를 대신 사용할 수 있습니다. 둘 중 하나만 전달합니다. 한글·긴 문자열의 무결성 전달이 불안정한 경우 같은 원 UTF-8 JSON 바이트를 표준 Base64로 변환해 순서대로 8192자씩 분할한 encoding=utf8-base64-chunks와 chunks를 대신 전달할 수 있습니다. SHA-256은 변환 전 정확한 원 바이트의 값입니다. JSON·인코딩·해시를 모델이 다시 작성·추정하거나 사용자에게 입력시키지 않습니다. 원장 자체, 인증값, 접근 불가 또는 정책상 거부된 자료는 전달하지 않습니다. 인코딩은 암호화나 권한 부여, 접근 제한 우회가 아닙니다. 서버는 동일한 원자료·업무 대조를 계속 수행하며 해시 일치가 승인이나 원자료 진실성 확인을 의미하지 않습니다. ' +
      '부분 갱신은 같은 대화의 이전 조회 요청과 당시 결과의 taskId/sourceRevision/contextBinding을 previous에 전달하고 현재 원장 요청을 새로 읽어 비교합니다. 이전 상세 선택이 남아 있고 새 선택이 없으면 상세를 유지합니다. 현재 원장 미확인·결속 불일치·이전 선택 누락이면 전체 목록에서 다시 확인합니다. 이 기능은 저장이나 재실행이 아닙니다. ' +
      '진행 준비와 도구 실행, 사용자 응답 대기와 승인, 작업 완료와 비서 기능 검증을 구분합니다. ' +
      '원자료의 상태를 그대로 보여주며 오늘 파일을 읽었다는 이유로 외부 결과 확인 시각을 갱신하지 않습니다. ' +
      '작업 선택은 상세 보기만 바꾸며 기존 번호 메뉴 소비·원장 저장·재개·승인·도구 실행을 수행하지 않습니다. ' +
      '인증된 서버가 표시 식별자를 생성하므로 사용자에게 내부 ID나 JSON 작성을 요구하지 않습니다.',
    inputSchema: {request: createOpsRequestSchema(z).optional(),requestEnvelope:createOpsRequestEnvelopeSchema(z).optional(),previous:createOpsPreviousSchema(z).optional(),displayPreferences:createOpsDisplayPreferencesSchema(z).optional(),interfaceFeedback:createOpsInterfaceReviewSchema(z).optional()}, outputSchema: output.schema,
    annotations: {readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true},
    _meta: {ui: {resourceUri: RESOURCE_URI, visibility: ['model']},
      'openai/outputTemplate': RESOURCE_URI, 'openai/widgetAccessible': false}
  }, createOpsToolHandler({session, validateReady: output.validateReady}));
  return true;
}
