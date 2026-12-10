/**
 * JH A2UI ChatGPT conversation-first tool presentation.
 *
 * A host attaches an MCP Apps iframe when the tool advertises its widget
 * resource. The user opted to present the same *verified* tool results in
 * ChatGPT chat instead, with model-authored numbered/tappable choices.
 * This changes tool presentation metadata only: owner auth, handler,
 * input/output schema, immutable original source and execution gates survive.
 */
export const PRESENTATION_FLAG = 'JH_A2UI_PRESENTATION';
export const DEFAULT_PRESENTATION = 'chat';

export function a2uiPresentation(env = process.env) {
  const value = env[PRESENTATION_FLAG] ?? DEFAULT_PRESENTATION;
  if (value !== 'chat' && value !== 'widget') throw Error('JH_A2UI_PRESENTATION_INVALID');
  return value;
}

export function chatFirstToolRegistration(name, options, env = process.env) {
  // Never alter ordinary JH tools or unrelated plugin registration.
  if (!name.startsWith('jh_a2ui_')) return options;
  if (a2uiPresentation(env) === 'widget') return options;
  const old = options._meta ?? {};
  const meta = {...old};
  const previouslyAdvertisedUi = Object.hasOwn(meta, 'ui') ||
    Object.hasOwn(meta, 'openai/outputTemplate');
  delete meta.ui;
  delete meta['openai/outputTemplate'];
  // The tool is still callable by the assistant, not directly by an in-chat
  // button. Do not advertise a fake host-managed action or remove OAuth.
  const suffix = ' 기본 표시는 ChatGPT 대화창의 짧은 요약·연한 배경의 내용별 묶음·번호 선택입니다. ' +
    '클라이언트에서 플러그인 도구를 직접 호출하지 말고 사용자의 선택을 이 대화에 전달한 후 ' +
    '담당 비서가 같은 소유자·대화의 원자료를 다시 확인하고 기존 도구를 호출합니다. ' +
    '표시 실패 시 동일한 번호를 일반 글자로 선택할 수 있습니다. ' +
    '실제 실행·결제·환급·인증 승인 권한은 기존 절차를 따릅니다.';
  return {...options,
    description: previouslyAdvertisedUi ? options.description + suffix : options.description,
    _meta: meta};
}
