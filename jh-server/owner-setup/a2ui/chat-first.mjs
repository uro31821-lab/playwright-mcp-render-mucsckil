/**
 * JH A2UI conversation-first presentation.
 *
 * Presentation never changes the user's chosen model or reasoning level,
 * authenticates an owner, writes original data, or grants execution authority.
 * Native interactive controls are optional; plain chat is always sufficient.
 */
import {menuScope} from './menu-scope.mjs';

export const PRESENTATION_FLAG = 'JH_A2UI_PRESENTATION';
export const DEFAULT_PRESENTATION = 'text';

const DISPLAY_LISTS = new Map([
  ['jh_a2ui_revenue', 'periods'],
  ['jh_a2ui_tropical', 'instruments'],
  ['jh_a2ui_ops', 'tasks'],
  ['jh_a2ui_choices', 'choices'],
  ['jh_a2ui_device', 'options'],
  ['jh_a2ui_handoff', 'actions']
]);
const RESOLVERS = new Set(['jh_a2ui_choice_resolve', 'jh_a2ui_device_resolve', 'jh_a2ui_handoff_resolve']);
export const CHAT_NUMBER_HINT = '화면이나 버튼이 없어도 위 목록의 번호 또는 정확한 항목명으로 같은 업무를 이어갈 수 있습니다. 선택은 자료 확인·검토 요청이며 실행이나 승인이 아닙니다.';
const DISPLAY_GUIDANCE = ' 기본 표시는 ChatGPT 대화창의 짧은 한글 요약·연한 배경의 내용별 묶음·번호 선택입니다. 핵심 결과와 다음 선택을 먼저 표시하고 카드·그래프는 요청했거나 실제 도움이 될 때만 보조로 사용합니다. ' +
  '현재 선택한 GPT 모델과 사고 수준을 유지합니다. 화면 요소를 지원하지 않으면 일반 글자 번호 목록으로 표시하며 모델 변경을 요구하지 않습니다. ' +
  '클라이언트에서 플러그인 도구를 직접 호출하지 말고 사용자의 선택을 이 대화에 전달한 후 담당 비서가 같은 소유자·대화의 원자료를 다시 확인합니다. ' +
  '직전 표시 목록의 담당 비서와 업무 구분, 번호, 정확한 항목 및 원자료 버전을 함께 보존합니다. 여러 목록이 열려 번호가 모호하면 어느 업무인지 먼저 확인합니다. ' +
  '원자료·조건·목록이 바뀌면 다시 검토받으며 옛 선택을 새 번호로 치환하지 않습니다. ' +
  '실제 실행·결제·환급·인증 승인 권한은 기존 절차를 따릅니다.';
const RESOLVE_GUIDANCE = ' 대화창 모드에서는 직전 실제 표시 메뉴에 대한 사용자의 명시적 번호·항목명 선택도 기존 선택 대조 경로를 사용할 수 있습니다. ' +
  'selection의 taskId/sourceRevision/contextBinding/항목 식별자 및 원 메뉴 결속은 반드시 직전에 실제 표시한 원결과에서 복원합니다. ' +
  '번호·항목명 선택인 경우 displayedChoice의 number, label, menuRef를 직전 실제 표시 목록과 원결과에서 복원하여 전달합니다. 목록 구분값은 사용자에게 입력을 강요하지 않습니다. ' +
  '여러 담당 업무에서 같은 번호가 겹치면 원 목록을 먼저 확인합니다. 다른 업무 목록의 구분값을 붙이거나 새 구분값으로 이전 선택을 바꾸지 않습니다. ' +
  '이전 목록을 복원할 수 없으면 새 선택을 받습니다. 기존 위젯 호환 경로에서는 이 추가 증거를 생략할 수 있습니다. ' +
  'request는 현재 원자료를 다시 읽은 값으로 준비하고 기존 resolver가 양쪽을 대조하도록 합니다. ' +
  '새 조회의 결속으로 오래된 선택을 덮어쓰거나 사용자 선택을 추정하지 않습니다. ' +
  '번호가 모호하거나 변경·미확인·대조 실패이면 기존 실행 없이 현재 메뉴를 새로 안내합니다. 이 경로는 실행이나 승인을 뜻하지 않습니다.';

export function a2uiPresentation(env = process.env) {
  const value = env[PRESENTATION_FLAG] ?? DEFAULT_PRESENTATION;
  if (value !== 'text' && value !== 'chat' && value !== 'widget') throw Error('JH_A2UI_PRESENTATION_INVALID');
  return value;
}

export function chatFirstToolRegistration(name, options, env = process.env) {
  if (!name.startsWith('jh_a2ui_')) return options;
  if (a2uiPresentation(env) === 'widget') return options;
  const old = options._meta ?? {};
  const meta = {...old};
  const previouslyAdvertisedUi = Object.hasOwn(meta, 'ui') ||
    Object.hasOwn(meta, 'openai/outputTemplate');
  delete meta.ui;
  delete meta['openai/outputTemplate'];
  let description = options.description;
  if (previouslyAdvertisedUi) {
    const suffix = RESOLVERS.has(name) ? RESOLVE_GUIDANCE : DISPLAY_GUIDANCE;
    description = (description ?? '') + suffix;
  }
  return {...options, description, _meta: meta};
}

/** 읽기 전용 원결과를 유지하면서 문자·번호를 우선한다.
 * text 모드는 원 도구가 구성·검증한 카드 데이터의 중복 전송만 제거한다.
 * chat 및 widget 호환 모드와 원자료 모델·권한·선택 결속은 유지한다. */
export function chatFirstToolResult(name, result, env = process.env) {
  const list = DISPLAY_LISTS.get(name);
  if (!list) return result;
  const mode=a2uiPresentation(env);
  if (mode==='widget') return result;
  const payload = result?.structuredContent;
  if (result?.isError || payload?.status !== 'ready' || payload?.readOnly !== true ||
      payload?.dispatchesTools !== false || !Array.isArray(payload?.model?.[list]) ||
      !Array.isArray(result.content)) return result;
  const index = result.content.findIndex(part => part?.type === 'text' && typeof part.text === 'string' && part.text.trim().length);
  if (index === -1) return result;
  const scope=menuScope(name,payload.model,payload.contextBinding);
  let next=result;
  if(payload.model[list].length&&!result.content[index].text.endsWith(CHAT_NUMBER_HINT)){
    const routing=scope ? '업무 구분: '+scope.label+'\n목록 구분값: '+scope.ref+'\n' : '';
    const content=result.content.map((part,i)=>i===index?{...part,text:part.text+'\n\n'+routing+CHAT_NUMBER_HINT}:part);
    next={...result,content};
  }
  // 원 핸들러의 엄격한 ready 검증은 이 래퍼 전에 수행된다.
  // 원자료 결속·카드 구조가 없는 비정상 결과는 추측하여 축소하지 않는다.
  if(mode==='text'&&scope&&Array.isArray(payload.a2ui)&&payload.a2ui.length===1&&
    payload.a2ui[0]?.version==='1.0'&&payload.a2ui[0]?.createSurface){
    const {a2ui:_surface,...retained}=payload;
    next={...next,structuredContent:retained};
  }
  return next;
}

/** Install only on the six read-only presentation tools, not their resolvers. */
export function chatFirstToolHandler(name, handler, env = process.env) {
  if (!DISPLAY_LISTS.has(name) || a2uiPresentation(env) === 'widget') return handler;
  return async (args, extra) => chatFirstToolResult(name, await handler(args, extra), env);
}
