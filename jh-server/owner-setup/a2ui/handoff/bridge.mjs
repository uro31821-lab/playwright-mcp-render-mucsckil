/** Existing workflow display and handoff. No authentication or payment authority. */
import {readFileSync} from 'node:fs';
import {ownerSessionBinding} from '../bridge.mjs';
import {buildHandoffModel,handoffContextBinding,resolveHandoffSelection,assertHandoffJson} from './model.mjs';
import {createHandoffRequestSchema,createHandoffSelectionSchema,createStationProgressSnapshotSchema} from './request-schema.mjs';
import {makeStationProgressSnapshot,stationProgressText} from './progress-readback.mjs';
import {handoffText} from './presentation.mjs';
import {reviewFixedPickle} from './jh2-pickle-review.mjs';
import {buildHandoffSurface} from './surface.mjs';
import {createHandoffOutputContract,createHandoffResolveOutputContract} from './output-schema.mjs';
import {RENDERER_VERSION} from './renderer.js';
export const RESOURCE_URI='ui://jh-a2ui/handoff-v'+RENDERER_VERSION+'.html';
export const MOBILE_RESOURCE_URI='ui://jh-a2ui/handoff-v0.1.1.html';
export const LEGACY_RESOURCE_URI='ui://jh-a2ui/handoff-v0.1.0.html';
export const RESOURCE_MIME='text/html;profile=mcp-app';
export const TOOL_NAME='jh_a2ui_handoff';
export const RESOLVE_TOOL_NAME='jh_a2ui_handoff_resolve';
export const PILOT_FLAG='JH_A2UI_HANDOFF_PILOT';
export const ADAPTER_VERSION='0.1.0';
const read=relative=>readFileSync(new URL(relative,import.meta.url),'utf8');
const flags={readOnly:true,dispatchesTools:false,authorizesExecution:false};
export function handoffPilotEnabled(env=process.env){
  const flag=env[PILOT_FLAG];if(flag===undefined||flag===''||flag==='0')return false;
  if(flag!=='1')throw Error('A2UI_HANDOFF_PILOT_FLAG_INVALID');return true;
}
function removeOne(source, pattern, code) {
  if ([...source.matchAll(pattern)].length !== 1) throw Error(code);
  return source.replace(pattern,'');
}
const declarations = source => source.replace(/^export (?=(?:const|let|function|class|async function)\s)/gm,'');
function noModuleRequests(source) {
  if (/^\s*(?:import\s|export\s)|\bimport\s*\(/m.test(source)) throw Error('A2UI_HANDOFF_WIDGET_EXTERNAL_MODULE');
  return source;
}

export function getHandoffWidgetHtml() {
  let html = read('./widget.html');
  if (!/\bid=["']jh-a2ui-handoff-root["']/.test(html) || /\bid=["']jh-a2ui-root["']/.test(html))
    throw Error('A2UI_HANDOFF_WIDGET_ROOT');
  let shared = read('../renderer.js');
  shared = removeOne(shared,
    /^import\s*\{\s*formatMetric\s*,\s*formatComparison\s*,\s*comparisonBasisLabel\s*\}\s*from\s*['"]\.\/presentation\.mjs['"];\s*$/gm,
    'A2UI_HANDOFF_SHARED_IMPORT');
  shared = removeOne(shared,
    /^export\s*\{\s*formatMetric\s*,\s*formatComparison\s*,\s*comparisonBasisLabel\s*\};\s*$/gm,
    'A2UI_HANDOFF_SHARED_EXPORT');
  const sharedBody = noModuleRequests(declarations(read('../presentation.mjs'))+'\n'+declarations(shared));
  let renderer = read('./renderer.js');
  renderer = removeOne(renderer,
    /^import\s*\{\s*createHostBridge\s*,\s*safeSourceHref\s*\}\s*from\s*['"]\.\.\/renderer\.js['"];\s*$/gm,
    'A2UI_HANDOFF_HOST_IMPORT');
  renderer = removeOne(renderer,
    /^import\s*\{\s*handoffText\s*,\s*handoffSelectionMessage\s*\}\s*from\s*['"]\.\/presentation\.mjs['"];\s*$/gm,
    'A2UI_HANDOFF_PRESENTATION_IMPORT');
  const js = 'const {createHostBridge,safeSourceHref}=(()=>{\n'+sharedBody+
    '\nreturn {createHostBridge,safeSourceHref};\n})();\n'+
    'const {handoffText,handoffSelectionMessage}=(()=>{\n'+noModuleRequests(declarations(read('./presentation.mjs')))+
    '\nreturn {handoffText,handoffSelectionMessage};\n})();\n'+noModuleRequests(declarations(renderer));
  for (const [marker,value] of [
    ['<!-- JH_A2UI_STYLE -->','<style>'+read('./widget.css').replace(/<\/style/gi,'<\\/style')+'</style>'],
    ['<!-- JH_A2UI_SCRIPT -->','<script type="module">'+js.replace(/<\/script/gi,'<\\/script')+'</script>']
  ]) {
    if (html.split(marker).length !== 2) throw Error('A2UI_HANDOFF_WIDGET_BUILD_ANCHOR');
    html = html.replace(marker,()=>value);
  }
  return html;
}

const failure=(status,text)=>({isError:true,content:[{type:'text',text:'🏴‍☠️ 비서관리비서: '+text}],structuredContent:{status,...flags}});
const errorCode=e=>typeof e?.code==='string'&&/^A2UI_HANDOFF_[A-Z0-9_]{1,64}$/.test(e.code)?e.code:'invalid_handoff_request';
function ownerFor(session,extra){
  const claims=typeof session==='function'?session():null;
  const owner=ownerSessionBinding(claims,extra?._meta);
  return owner.error?{failure:failure(owner.error,owner.error==='chat_session_required'
    ?'현재 대화 연결을 확인한 뒤 같은 업무로 이어가세요.':'기존 JH 소유자 연결을 확인해 주세요.')}
    :{...owner,claims};
}
function optionsFor(owner,service,extra,now){
  // Freeze this request's ordinary owner claims across every original read.
  return {bindingKey:owner.digest,service:typeof service==='function'?service():service,session:()=>owner.claims,
    metadata:extra?._meta,clock:now??Date.now};
}
export function createHandoffToolHandler({session,service,validateReady,now,env=process.env}={}){
  return async(args,extra={})=>{
    const owner=ownerFor(session,extra);if(owner.failure)return owner.failure;
    try{
      assertHandoffJson(args);
      if(!Object.hasOwn(args,'request')||Object.keys(args).some(k=>!['request','previousProgress'].includes(k)))return failure('invalid_handoff_request','같은 업무의 원 기록을 확인해 주세요.');
      const model=await buildHandoffModel(args.request,optionsFor(owner,service,extra,now));
      const jh2Review=reviewFixedPickle({original:args.request,model,bindingKey:owner.digest,env});
      const progressSnapshot=model.domain==='station'?makeStationProgressSnapshot(model,owner.digest):undefined;
      const text=progressSnapshot?stationProgressText(model,progressSnapshot,args.previousProgress,owner.digest):
        handoffText(model)+(args.previousProgress===undefined?'':'\n\nStation 진행 비교는 같은 Station 업무에만 적용합니다.');
      const structuredContent={status:'ready',model,a2ui:[buildHandoffSurface(model)],
        ...(progressSnapshot?{progressSnapshot}:{}),
        contextBinding:handoffContextBinding(owner.digest,model),...flags,
        provenance:{renderer:'jh-a2ui-handoff-renderer@'+RENDERER_VERSION,adapter:'jh-a2ui-handoff-adapter@'+ADAPTER_VERSION,
          protocol:'A2UI 1.0',sourceRevision:model.sourceRevision}};
      if(validateReady)validateReady(structuredContent);
      return {content:[{type:'text',text:text+(jh2Review===null?'':'\n'+jh2Review)}],structuredContent,_meta:{'openai/widgetAccessible':false}};
    }catch(e){if(/^A2UI_HANDOFF_JH2_PICKLE_(?:FIXTURE_OUT_OF_SCOPE|REVIEW_MISMATCH)$/.test(e?.code??''))
      return failure(errorCode(e),'JH2 가상 피클뮤즈 검토 보류: 고정 원보고서와 통화별 수치를 확인해 주세요. 외부 환급을 확인하거나 실행하지 않았습니다.');
      return failure(errorCode(e),'같은 업무의 원 기록·조건·결과를 확인할 수 없습니다. 기존 결과를 확인한 뒤 이어가세요.');}
  };
}
export function createHandoffResolveHandler({session,service,validateResolved,now}={}){
  return async(args,extra={})=>{
    const owner=ownerFor(session,extra);if(owner.failure)return owner.failure;
    try{
      assertHandoffJson(args);
      if(Object.keys(args).length!==2||!Object.hasOwn(args,'request')||!Object.hasOwn(args,'selection'))
        return failure('invalid_handoff_request','현재 원 기록과 사용자가 선택한 업무를 확인해 주세요.');
      const resolution=await resolveHandoffSelection(args.request,args.selection,optionsFor(owner,service,extra,now));
      const structuredContent={status:'selection_checked_against_current_source',resolution,...flags};
      if(validateResolved)validateResolved(structuredContent);
      return {content:[{type:'text',text:'🏴‍☠️ 비서관리비서: '+resolution.label+' 선택을 같은 업무의 원 기록과 대조했습니다. '+
        (resolution.requiresNewReview?'현재 원 기록의 조건을 검토한 뒤 기존 절차로 이어갈 수 있습니다.':
          '기존 담당 절차에 전달할 정보를 준비했습니다. 실제 실행과 결과 확인은 그 절차에서 진행합니다.')+
        (resolution.domain==='pickle'?' 제공된 원보고서 기준이며 현재 외부 상태를 새로 조회한 결과는 아닙니다.':'')}],structuredContent};
    }catch(e){return failure(errorCode(e),'업무·조건 또는 대화가 달라 이전 선택을 연결할 수 없습니다. 현재 원 기록을 다시 확인해 주세요.');}
  };
}
export function registerHandoffA2uiTools({z,register,server,session,service,env=process.env}){
  if(!handoffPilotEnabled(env))return false;
  const output=createHandoffOutputContract(z,{adapterVersion:ADAPTER_VERSION}),resolved=createHandoffResolveOutputContract(z);
  for(const [name,uri] of [['jh-a2ui-handoff',RESOURCE_URI],['jh-a2ui-handoff-mobile',MOBILE_RESOURCE_URI],
    ['jh-a2ui-handoff-compact','ui://jh-a2ui/handoff-v0.1.5.html'],
    ['jh-a2ui-handoff-delivery','ui://jh-a2ui/handoff-v0.1.4.html'],
    ['jh-a2ui-handoff-review','ui://jh-a2ui/handoff-v0.1.3.html'],
    ['jh-a2ui-handoff-cancel','ui://jh-a2ui/handoff-v0.1.2.html'],
    ['jh-a2ui-handoff-legacy',LEGACY_RESOURCE_URI]])
  server.registerResource(name,uri,{title:'Station·피클뮤즈 업무 이어가기',
    description:'기존 업무의 준비·응답·미확인 결과를 구분하는 선택 화면',mimeType:RESOURCE_MIME},
  async()=>({contents:[{uri,mimeType:RESOURCE_MIME,text:getHandoffWidgetHtml(),
    _meta:{ui:{prefersBorder:false,csp:{connectDomains:[],resourceDomains:[]}},
      'openai/widgetDescription':'휴대폰에서 핵심 상태·금액을 먼저 보고 원기록 상세를 펼치는 무채색 화면입니다.',
      'openai/widgetPrefersBorder':false,'openai/widgetCSP':{connect_domains:[],resource_domains:[]}}}]}));
  const annotations={readOnlyHint:true,destructiveHint:false,openWorldHint:false,idempotentHint:true};
  // The SDK wraps raw shapes in a stripping object. Keep the wire contract
  // and the arguments reaching each handler equally strict.
  const request=createHandoffRequestSchema(z);
  register(TOOL_NAME,{title:'Station·피클뮤즈 원 업무 이어가기',
    description:'현재 대화에 속한 기존 Station 작업 또는 피클뮤즈 원보고서를 연결합니다. '+
      '일반 설명과 결과 요약은 대화의 짧은 글·표를 우선하고, 원기록 펼침이나 업무 선택이 필요할 때 이 화면을 사용합니다. '+
      'Station 원자료는 원 jobId와 선택적인 원 channelId로 기존 checkout status·phone status·health를 읽습니다. 같은 대화의 직전 결과에 반환된 progressSnapshot 전체가 있으면 이전 진행 기록 비교용 previousProgress에 전달합니다. 비교는 현재 원 기록을 다시 읽은 뒤에만 합니다. '+
      '연결 준비 복구는 실제 휴대폰 복귀·거래 성공이 아닙니다. 바뀐 조건과 새로운 번호 선택을 확인하며 이전 비교 자료를 승인이나 실행에 쓰지 않습니다. '+
      '선택 상세의 이번 선택 범위·원 서비스에서 확인할 내용·원 기록 판매처/상품/금액/조건·관찰된 최종 버튼을 사용자에게 검토용으로 보여주세요. 누락 금액은 추측하지 않으며 이 화면에서 선택하는 것은 원 기록 조회 또는 기존 사용자 창 연결 준비일 뿐 승인이나 결제가 아닙니다. '+
      '준비 완료, 사용자 인증·직접 결제 창, 전달 접수와 실제 주문·결제 성공은 구분합니다. 기존 상태 읽기의 만료 정리는 유지됩니다. '+
      '피클뮤즈는 기존 supportFollow 또는 refundTrace의 출력 그대로와 원 출처·업무 정보를 받습니다. supplied_report는 현재 외부 상태 재검증이 아닙니다. '+
      '글은 해당 비서와 해골깃발, 선택과 바탕은 무채색이며 이미지 생성은 없습니다. 원문을 새 업무 번호로 바꾸거나 계산·초안 발송을 하지 않습니다. '+
      '사용자가 검토 후 이 업무로 이어가기를 누르면 jhHandoffSelection.confirmedSelection이 같은 대화에 전달됩니다. '+
      '현재 원 기록을 다시 읽고 jh_a2ui_handoff_resolve로 선택을 대조한 후 기존 담당 절차에서 처리합니다. '+
      '미확인·중복 가능성은 기존 결과 확인부터, 변경 금액·옵션은 새 검토부터 진행합니다. '+
      '인증·PIN·OTP·카드 정보를 이 도구에 넣지 않습니다. 기존 사용자 인증·직접 결제·승인 경로를 유지합니다.',
    inputSchema:z.object({request,previousProgress:createStationProgressSnapshotSchema(z).optional()}).strict(),outputSchema:output.schema,annotations,
    _meta:{ui:{resourceUri:RESOURCE_URI,visibility:['model']},'openai/outputTemplate':RESOURCE_URI,'openai/widgetAccessible':false}
  },createHandoffToolHandler({session,service,validateReady:output.validateReady,env}));
  register(RESOLVE_TOOL_NAME,{title:'원 업무와 이어가기 선택 대조',
    description:'jhHandoffSelection.confirmedSelection을 현재 원 업무·대화·조건·선택과 대조합니다. '+
      'Station은 기존 기록을 재조회하고, 피클뮤즈는 담당자가 새로 확인해 제공한 원보고서로 대조합니다. '+
      '결과는 원 조회 도구 인수나 사용자 창의 연결 정보만 준비하며 호출하지 않습니다. '+
      '미확인 주문·결제·문의·환급을 자동 재발급하지 않으며 실행 승인이나 외부 성공을 부여하지 않습니다.',
    inputSchema:z.object({request,selection:createHandoffSelectionSchema(z)}).strict(),outputSchema:resolved.schema,annotations,
    _meta:{ui:{visibility:['model']},'openai/widgetAccessible':false}
  },createHandoffResolveHandler({session,service,validateResolved:resolved.validateResolved}));
  return true;
}

