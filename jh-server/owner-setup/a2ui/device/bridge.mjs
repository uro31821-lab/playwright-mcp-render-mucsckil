import {deviceTrace} from '../../ordinary-peer/source-flow.mjs';
import {observeStage} from '../../ordinary-peer/producer-events.mjs';
/** Owner/chat-scoped display and selection resolution. Never invokes a device. */
import {readFileSync} from 'node:fs';
import {ownerSessionBinding} from '../bridge.mjs';
import {buildDeviceModel, deviceContextBinding, resolveDeviceSelection} from './model.mjs';
import {ASSISTANT_LABELS, createDeviceRequestSchema, createDeviceSelectionSchema} from './request-schema.mjs';
import {deviceText} from './presentation.mjs';
import {buildDeviceSurface} from './surface.mjs';
import {createDeviceOutputContract, createDeviceResolveOutputContract} from './output-schema.mjs';
import {RENDERER_VERSION} from './renderer.js';

export const RESOURCE_URI = 'ui://jh-a2ui/device-v0.1.0.html';
export const RESOURCE_MIME = 'text/html;profile=mcp-app';
export const TOOL_NAME = 'jh_a2ui_device';
export const RESOLVE_TOOL_NAME = 'jh_a2ui_device_resolve';
export const PILOT_FLAG = 'JH_A2UI_DEVICE_PILOT';
export const ADAPTER_VERSION = '0.1.0';
const read = relative => readFileSync(new URL(relative, import.meta.url), 'utf8');
const flags = {readOnly:true,writesState:false,dispatchesTools:false,authorizesExecution:false};

export function devicePilotEnabled(env = process.env) {
  const flag = env[PILOT_FLAG];
  if (flag === undefined || flag === '' || flag === '0') return false;
  if (flag !== '1') throw Error('A2UI_DEVICE_PILOT_FLAG_INVALID');
  return true;
}

function removeOne(source, pattern, code) {
  if ([...source.matchAll(pattern)].length !== 1) throw Error(code);
  return source.replace(pattern,'');
}
const declarations = source => source.replace(/^export (?=(?:const|let|function|class|async function)\s)/gm,'');
function noModuleRequests(source) {
  if (/^\s*(?:import\s|export\s)|\bimport\s*\(/m.test(source)) throw Error('A2UI_DEVICE_WIDGET_EXTERNAL_MODULE');
  return source;
}

export function getDeviceWidgetHtml() {
  let html = read('./widget.html');
  if (!/\bid=["']jh-a2ui-device-root["']/.test(html) || /\bid=["']jh-a2ui-root["']/.test(html))
    throw Error('A2UI_DEVICE_WIDGET_ROOT');
  let shared = read('../renderer.js');
  shared = removeOne(shared,
    /^import\s*\{\s*formatMetric\s*,\s*formatComparison\s*,\s*comparisonBasisLabel\s*\}\s*from\s*['"]\.\/presentation\.mjs['"];\s*$/gm,
    'A2UI_DEVICE_SHARED_IMPORT');
  shared = removeOne(shared,
    /^export\s*\{\s*formatMetric\s*,\s*formatComparison\s*,\s*comparisonBasisLabel\s*\};\s*$/gm,
    'A2UI_DEVICE_SHARED_EXPORT');
  const sharedBody = noModuleRequests(declarations(read('../presentation.mjs'))+'\n'+declarations(shared));
  let renderer = read('./renderer.js');
  renderer = removeOne(renderer,
    /^import\s*\{\s*createHostBridge\s*,\s*safeSourceHref\s*\}\s*from\s*['"]\.\.\/renderer\.js['"];\s*$/gm,
    'A2UI_DEVICE_HOST_IMPORT');
  renderer = removeOne(renderer,
    /^import\s*\{\s*deviceText\s*,\s*deviceSelectionMessage\s*\}\s*from\s*['"]\.\/presentation\.mjs['"];\s*$/gm,
    'A2UI_DEVICE_PRESENTATION_IMPORT');
  const js = 'const {createHostBridge,safeSourceHref}=(()=>{\n'+sharedBody+
    '\nreturn {createHostBridge,safeSourceHref};\n})();\n'+
    'const {deviceText,deviceSelectionMessage}=(()=>{\n'+noModuleRequests(declarations(read('./presentation.mjs')))+
    '\nreturn {deviceText,deviceSelectionMessage};\n})();\n'+noModuleRequests(declarations(renderer));
  for (const [marker,value] of [
    ['<!-- JH_A2UI_STYLE -->','<style>'+read('./widget.css').replace(/<\/style/gi,'<\\/style')+'</style>'],
    ['<!-- JH_A2UI_SCRIPT -->','<script type="module">'+js.replace(/<\/script/gi,'<\\/script')+'</script>']
  ]) {
    if (html.split(marker).length !== 2) throw Error('A2UI_DEVICE_WIDGET_BUILD_ANCHOR');
    html = html.replace(marker,()=>value);
  }
  return html;
}

const failure = (status,text,request) => ({isError:true,
  content:[{type:'text',text:'🏴‍☠️ '+(ASSISTANT_LABELS[request?.domain] || '비서관리비서')+': '+text}],
  structuredContent:{status,...flags}});
const errorCode = e => typeof e?.code === 'string' && /^A2UI_DEVICE_[A-Z0-9_]{1,64}$/.test(e.code)
  ? e.code : 'invalid_device_request';
function ownerFor(session,extra,request) {
  const claims=session();
  const owner = ownerSessionBinding(claims,extra?._meta);
  if(!owner.error)owner.observerOwner=claims.owner;
  return owner.error ? {failure:failure(owner.error,owner.error === 'chat_session_required'
    ? '현재 대화 연결을 확인한 뒤 같은 설정 선택으로 이어가세요.' : '기존 JH 소유자 연결을 확인해 주세요.',request)} : owner;
}

export function createDeviceToolHandler({session,readObservation,validateReady,now} = {}) {
  return (args,extra = {}) => {
    const owner = ownerFor(session,extra,args?.request);
    if (owner.failure) return owner.failure;
    try {
      if (!args || Object.keys(args).length !== 1 || !Object.hasOwn(args,'request'))
        return failure('invalid_device_request','현재 업무의 대상 기기와 설정안을 확인해 주세요.',args?.request);
      const model = buildDeviceModel(args.request,{bindingKey:owner.digest,readObservation,
        ...(now ? {now:now()} : {})});
      const structuredContent = {status:'ready',model,a2ui:[buildDeviceSurface(model)],
        contextBinding:deviceContextBinding(owner.digest,model),...flags,
        provenance:{renderer:'jh-a2ui-device-renderer@'+RENDERER_VERSION,adapter:'jh-a2ui-device-adapter@'+ADAPTER_VERSION,
          protocol:'A2UI 1.0',sourceRevision:model.sourceRevision}};
      if (validateReady) validateReady(structuredContent);
      const o=model.observation;
      if(o?.source==='host_jobs' && o.requestBinding && ['applied','failed'].includes(o.state))
        observeStage(owner.observerOwner,o.state==='applied'?'deviceApplied':'deviceFailed',[owner.digest,model.source.taskId,model.sourceRevision,o.optionId],[o.requestBinding,o.state,o.requestedAt,o.observedAt]);
      return {content:[{type:'text',text:deviceText(model)}],structuredContent,
        _meta:{'openai/widgetAccessible':false,...deviceTrace(owner.digest,model)}};
    } catch (e) {
      return failure(errorCode(e),'대상 기기·설정안·원 요청의 연결을 확인할 수 없습니다. 기존 요청 결과부터 확인해 주세요.',args?.request);
    }
  };
}

export function createDeviceResolveHandler({session,validateResolved} = {}) {
  return (args,extra = {}) => {
    const owner = ownerFor(session,extra,args?.request);
    if (owner.failure) return owner.failure;
    try {
      if (!args || Object.keys(args).length !== 2 || !Object.hasOwn(args,'request') || !Object.hasOwn(args,'selection'))
        return failure('invalid_device_request','현재 원 설정안과 사용자가 고른 항목을 확인해 주세요.',args?.request);
      const resolution = resolveDeviceSelection(args.request,args.selection,{bindingKey:owner.digest});
      const structuredContent = {status:'selection_checked_against_supplied_snapshot',resolution,...flags};
      if (validateResolved) validateResolved(structuredContent);
      observeStage(owner.observerOwner,'selectionChecked',[owner.digest,resolution.taskId,resolution.sourceRevision,resolution.optionId],[resolution.domain,resolution.nativeArguments.task_digest]);
      return {content:[{type:'text',text:'🏴‍☠️ '+ASSISTANT_LABELS[args.request.domain]+': '+resolution.label+' 선택을 대조했습니다. '+
        (resolution.requiresResultInspection ? '이미 보낸 요청의 기기 응답부터 확인합니다.' : '기존 기기 설정 절차로 적용 요청을 이어갑니다.')}],structuredContent,_meta:deviceTrace(owner.digest,resolution)};
    } catch (e) {
      return failure(errorCode(e),'대상·설정안 또는 대화가 달라 선택을 연결할 수 없습니다. 같은 업무의 현재 자료를 확인해 주세요.',args?.request);
    }
  };
}

export function registerDeviceA2uiTools({z,register,server,session,readObservation,env = process.env}) {
  if (!devicePilotEnabled(env)) return false;
  const output = createDeviceOutputContract(z,{adapterVersion:ADAPTER_VERSION});
  const resolved = createDeviceResolveOutputContract(z);
  server.registerResource('jh-a2ui-device',RESOURCE_URI,{title:'카메라·음향 설정과 기기 응답',
    description:'기존 설정을 선택하고 같은 Android 요청의 응답을 확인하는 화면',mimeType:RESOURCE_MIME},
  async()=>({contents:[{uri:RESOURCE_URI,mimeType:RESOURCE_MIME,text:getDeviceWidgetHtml(),
    _meta:{ui:{prefersBorder:false,csp:{connectDomains:[],resourceDomains:[]}},
      'openai/widgetDescription':'카비서·이비서의 무채색 선택 화면과 실제 기기 응답 표입니다.',
      'openai/widgetPrefersBorder':false,'openai/widgetCSP':{connect_domains:[],resource_domains:[]}}}]}));
  const annotations = {readOnlyHint:true,destructiveHint:false,openWorldHint:false,idempotentHint:true};
  register(TOOL_NAME,{title:'카비서·이비서 설정 선택과 응답',
    description:'기존 업무의 촬영 모드·색감 또는 EQ 설정안을 명시적으로 확인된 Android 기기에 연결해 표시합니다. '+
      '카메라는 기존 compileSettings의 mode/effects/intensity, 음향은 기존 구조화 command만 사용합니다. '+
      '글 답변은 해당 비서와 해골깃발 형식을 유지합니다. 바탕과 선택은 무채색이며 이미지를 생성하지 않습니다. '+
      '사용자가 검토 후 적용 요청을 누르면 jhDeviceSelection.confirmedSelection이 같은 대화에 전달됩니다. '+
      '현재 원 설정안을 다시 확인하고 jh_a2ui_device_resolve로 대조한 뒤 기존 카비서·이비서의 승인된 실행 절차를 이어갑니다. '+
      '새 기기 실행 지시에서만 기존 BEGIN_COMMAND를 사용합니다. 이 표시 도구를 만들려고 BEGIN이나 상태 조회를 하지 않습니다. '+
      '실행 후에는 원 commandId와 optionId를 execution에 넣어 같은 화면을 갱신합니다. 서버가 보유한 인증된 원 job만 적용 근거로 읽습니다. '+
      '실제 독립 상태 재조회가 필요하면 기존 life_android_camera_goal_v1(action=status) 또는 life_android_audio_status를 같은 명령·작업·기기로 사용합니다. '+
      '선택·대화 전달·접수·설정 저장·재생 대기와 실제 적용을 구분합니다. 미확인 요청을 자동 재발급하지 않습니다. '+
      'source/target/taskDigest/options는 현재 실제 작업 자료이며 사용자에게 내부 ID나 JSON 입력을 요구하지 않습니다. '+
      '참고사진은 기존 원본 링크를 보존하며 촬영·사진 생성·앱 실행·음악 재생 제어를 추가하지 않습니다.',
    inputSchema:{request:createDeviceRequestSchema(z)},outputSchema:output.schema,annotations,
    _meta:{ui:{resourceUri:RESOURCE_URI,visibility:['model']},'openai/outputTemplate':RESOURCE_URI,'openai/widgetAccessible':false}
  },createDeviceToolHandler({session,readObservation,validateReady:output.validateReady}));
  register(RESOLVE_TOOL_NAME,{title:'같은 기기 설정 선택 대조',
    description:'화면에서 사용자가 명시적으로 확인한 jhDeviceSelection.confirmedSelection을 현재 원 설정안과 대조합니다. '+
      '원자료를 새로 읽고 같은 대상·업무·대화·옵션인지 확인합니다. 결과는 기존 카메라 또는 오디오 도구의 인수만 준비하며 실행하지 않습니다. '+
      '실제 기존 BEGIN_COMMAND ID가 필요한 단계는 원 실행 경로가 담당합니다. 앞선 execution이 있으면 먼저 해당 요청의 결과를 확인하고 재실행하지 않습니다.',
    inputSchema:{request:createDeviceRequestSchema(z),selection:createDeviceSelectionSchema(z)},
    outputSchema:resolved.schema,annotations,
    _meta:{ui:{visibility:['model']},'openai/widgetAccessible':false}
  },createDeviceResolveHandler({session,validateResolved:resolved.validateResolved}));
  return true;
}
