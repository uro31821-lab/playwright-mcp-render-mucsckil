# JH A2UI — ChatGPT conversation-first operation (2026-12-10)

The owner selected **JH results in ChatGPT chat, not as a mandatory MCP Apps card**.
Phone/desktop observations: a native ChatGPT pale-gray grouped clickable surface is
visible and its selection reaches the same conversation. The MCP Apps iframe was
not visible in the Android chat. A native black filled action button had invisible
text in another user-observed display; use accessible neutral clickable surfaces
or numbered plain text, never rely on a black default button.

## Default behavior

In the actual owner-authenticated `ordinary-peer` runtime, 
`chatFirstToolRegistration` filters all `jh_a2ui_*` tool descriptors:
the MCP `ui.resourceUri` and `openai/outputTemplate` are **not advertised by default**.
Thus these tools are available to the model as ordinary read-only MCP tool results,
not automatic app iframe cards. Their input and output schemas, owner/chat binding,
source revision, current report and all authoritative safety flags stay untouched.
The server may still register legacy `ui://` resources for opt-in compatibility.
An A2UI array in a tool's structuredContent is **model data**, not proof the
Android app rendered an embedded UI. Changing tool metadata cannot itself install
or activate a ChatGPT plugin or fix unrelated platform UI behavior.

`JH_A2UI_PRESENTATION=widget` opt-ins to the prior embedded card tool metadata.
An invalid setting fails closed. The current default is `text`; explicit `chat` preserves the former chat-first result envelope. See P8.0 below.
This setting is presentation only, not an authentication or permission toggle;
it has no effect on non-A2UI tools.

## Owner-facing conversation

1. Assistant reads the current source using the existing JH tool and only
   displays source-verified status/figures, marking estimates, incomplete data,
   uncertainty and original timestamps. Normal prose or a short table is fine
   when selection controls don't add value.
2. If choices help, assistant authors **semantic groups** in the ChatGPT
   response with softly tinted neutral backgrounds, compact clear text, and
   strong foreground contrast. There is **no fixed three-tier layout**.
3. Use a `pressable` with an explicit foreground text color and at least a
   comfortable 44–48px touch target, or a supported choice input. Do not rely
   on a black filled default button. Include **"reply 1"** text fallback.
   Keep the owner’s chosen model and reasoning level; plain numbered text is
   the default whenever visual controls are unavailable.
4. Clicking a card sends only a **clear, short user choice** to the same chat
   through ChatGPT's native `GenUI.issueNewTurn` action. Do **not** attempt
   `GenUI.runAction('mcp__Developer_mode_MCP__...')` from DIL; this host can
   report "plugin tool not enabled" even when the assistant itself can call it.
5. Keep the exact numbered menu that was actually shown, including its
   original task, source revision, context binding and selected item. On the
   follow-up turn, read the current original record again. Submit the prior
   selection binding and the current source request to the existing resolver
   for comparison. Never replace an old selection with a new binding, map an
   old number to a different item, or infer a missing selection. If the source,
   menu, order, or conditions change, or the choice is ambiguous, present the
   current options for fresh review without executing anything.
   For a chat-number or exact-name choice, supply the optional displayedChoice
   evidence (original one-based number and exact original label) together
   with the original selection binding. The choices, device and handoff
   resolvers reject mismatches in number, label or selected ID. Legacy widget
   callers may omit the additive evidence. If the original menu is unavailable
   in the conversation, show a new menu rather than reconstructing it. This
   is read-only validation, not persistent menu storage or authorization.
   Chat-first results also carry a Korean task label and a deterministic menu
   reference derived from the display tool, task, source revision and existing
   owner/chat context binding. Keep the original menuRef alongside the original
   displayedChoice; the three selection resolvers reject a supplied reference
   from another menu. Previous clients may omit the new field. If several menus
   share a number and the intended menu is unclear, ask which task the user
   means before resolving. The short reference is a routing aid, not a secret,
   an authentication grant, proof that the user saw the menu, or durable state.
6. The same owner and actual ChatGPT chat are still authenticated by the
   underlying connector. A chat message is **not** consent to run payments,
   bookings, refunds, account modifications, orders or authentication steps.
   Ambiguous previous delivery: inspect the original result before a retry.
   Device permissions, PIN/OTP and direct final user approval stay in the
   original trusted channel. No automatic replay.

## 현재 대화 업무 이어보기 · P7.2

통합기획서 25판 §12.8의 같은 업무 유지·오류 복구와 진행 상황 표시 기준에 따른
읽기 전용 보완이다. 별도의 새로운 개발 순서나 업무 재개 권한을 만들지 않는다.

- 기존 관리 조회 결과에 기록된 현재 대화의 활성 업무만 이어보기 후보로 표시한다.
  상세 선택, 마지막 수정 시각, 첫 번째 항목으로 활성 업무를 추측하지 않는다.
- 원장 버전의 최신 여부가 미확인이거나 이전 버전이면 기록상 후보와 재확인 필요를
  표시한다. 원장에 연결된 업무가 없거나 생략되면 새로운 명시적 선택을 안내한다.
- 미확정 외부 결과는 재개보다 원 결과 확인을 우선한다. 종료·취소·조건 변경·응답 대기·
  담당 비서 사용 가능 여부 미확인도 기존 검토와 사용자 요청 절차를 유지한다.
- 원장 버전 일치는 외부 실행 결과 확인을 뜻하지 않는다. 이 표시 기능은 제공받은
  관리 조회를 해석하며 원장을 자체 조회하거나 업무를 저장·재개·실행하지 않는다.
- 대화형 화면 지원 여부와 무관한 한국어 문자 안내이며, 실제 휴대폰 인수와 정식판
  편입은 별도의 근거로 판단한다.

## 같은 업무의 부분 갱신 · P7.3

통합기획서 25판 §12.8의 공통기능 5(부분 화면 갱신)와 6·8(진행 표시·오류 복구)의
후속 읽기 전용 구현 단위다. 새로운 정식판 단계나 실행 권한을 만들지 않는다.

- 진행판의 현재 원장 요청과 이전 조회 요청, 당시 taskId·sourceRevision·contextBinding을
  대조한다. 이전 자료의 결속을 현재 조회 결과로 바꿔 끼우지 않는다.
- 동일 업무의 유효한 두 제공 기록과 현재 원장 버전 대조가 성립할 때 업무별 추가 표시,
  변경, 표시 제외를 요약한다. 전체 원장 버전 증가만으로 모든 업무를 변경으로 세지 않는다.
- 이전 상세 선택이 현재 목록에 남아 있고 명시적 새 선택이 없으면 같은 업무 식별자를
  유지한다. 목록 순서가 바뀌어도 이전 번호를 새 번호로 해석하지 않는다.
- 원본 불일치, 현재 최신 여부 미확인, 역순 조회, 같은 버전의 상충 내용, 이전 선택 누락,
  명시적 새 선택에는 전체 현재 원자료와 재확인 이유를 표시한다.
- 원장 기록·조회·외부 결과 확인 시각, 미확정 결과, 생략 건수와 원자료 링크를 보존한다.
  표시 제외는 삭제 또는 실제 완료가 아니다. 상세 선택 유지도 승인·재개·실행이 아니다.
- 이전 기록은 호출자가 제공한 자료이며 사용자 화면을 실제로 보았다는 증거나 영속 이력이
  아니다. 원래 화면의 전체 데이터 계약은 유지한다. 부분 요약은 새 대화 답변에서
  제공하며 이전 ChatGPT 메시지의 직접 변경이나 스크롤 위치 복원은 보장하지 않는다.

## 실행기 응답 단절과 마지막 확인 기록 · P7.4

통합기획서 25판 §12.8 공통기능 6·8(진행 상황 표시·오류 복구)의 후속 구현 단위다.

- 현재 소유자·대화에서 기존 Station 원 작업과 후속 작업 전체를 정상 조회한 뒤,
  실행기 연결 또는 휴대폰 상태의 보조 조회만 지원 불가·명시적 서비스 불가·확인된
  통신 오류로 끊기면 기존 원 결과 기록을 보존한다.
- 현재 단계 미확인과 마지막 실행기 결과 기록·시각을 분리한다. 수신기 마지막 연결
  시각이나 이번 조회 시각을 실제 실행 결과 시각으로 대체하지 않는다.
- 마지막 결과 기록이 없으면 미확인으로 표시한다. 기존 결과 대조 전 새 휴대폰 연결,
  재전송, 재결제를 준비하지 않는다. 읽기 전용 원 작업 조회 선택만 제공한다.
- 접근 거절, 잘못된 자료, 예기치 못한 내부 오류, 원 작업 자체의 조회 실패는
  정상 응답처럼 복구하지 않는다. 이전 대화의 별도 캐시를 가져오지 않는다.
- 단절 상태는 원자료 버전에 반영되어 단절 이전 선택이나 단절 중 선택을 바뀐 조건에
  연결하지 않는다. 기존 승인·인증·결제 권한과 화면 출력 계약은 유지한다.
- 이번 범위는 Station 읽기 전용 업무 인계이며, 다른 실행기 전체의 단절 복구나
  실제 휴대폰 인수·외부 거래 확인·영속 이력 저장을 뜻하지 않는다.

## 연결 준비 복구와 진행 기록 변경 대조 · P7.5

통합기획서 25판 §12.8 공통기능 5·6·8의 후속 읽기 전용 구현 단위다.

- Station의 정상 원자료 조회에 한해 같은 대화·업무의 진행 비교 자료를 발급한다.
  원자료 판본, 조회 시각, 연결 준비 확인 여부, 원기록별 상태·시각·상세 대조값을
  함께 보존한다. 이전 결과의 progressSnapshot을 그대로 previousProgress로 전달할
  수 있으며, 현재 결과로 이전 비교 자료를 다시 만들지 않는다.
- 기존 소유자·대화 결속에서 파생한 대조값으로 이전 자료 변조·다른 업무 연결을
  확인한다. 현재 원 작업은 기존 담당 원 조회 절차로 다시 읽는다.
  비교 자료는 승인, 인증, 사용자 화면 노출 증거 또는 원 거래 성공 증거가 아니다.
- 연결 준비가 확인되지 않던 기록에서 준비 상태가 다시 확인되면 그 사실만 표시한다.
  실제 휴대폰 채널 복귀·판매처 결제 완료·환급 완료로 판단하지 않는다.
- 원기록의 추가 표시·변경·표시 제외를 비교하고, 조회 시각이나 실행기 heartbeat만
  갱신된 것은 업무 변경으로 계산하지 않는다. 이전 선택 번호를 재사용하지 않는다.
  새 선택은 현재 원자료 및 기존 승인·결제·인증 절차를 따로 대조한다.
- 다른 대화, 대조값 불일치, 역순 조회, 같은 시각의 상충 자료에는 전체 현재 기록과
  비교 보류 사유를 표시한다. 원자료의 조회 자체가 실패하면 비교하지 않는다.
- 과거 결과를 서버에 별도로 영속 저장하거나 단절 이력을 자동 복원하지 않는다.
  이전 자료가 공급되지 않으면 기존 전체 조회를 유지한다. 현재의 정상 원자료 판본이
  단절 이전과 동일하게 되돌아오는 경우의 전역 선택 폐기 이력을 이 비교 기능만으로
  보장하지 않는다. 사용자·담당 절차에서 새 검토를 받는다.
- 이번 범위는 Station 진행 기록의 대화창 비교와 합성 자료 검증이다.
  피클뮤즈 원보고서 출력, 기존 A2UI 화면 모델, 선택 대조 계약, 외부 실행 권한은 유지한다.
  실제 휴대폰 인수·거래 확인·계정 공통 정식 편입은 별도 판단한다.

## 입력·승인 대상 명확화 · P7.6

통합기획서 25판 §12.8 공통기능 7 및 §12.1.1을 따르는 Station 읽기 전용 검토 단계다.

- 동일한 원 작업의 검증된 결과에서 이번 선택의 범위, 원 기록 단계, 다음 확인 대상,
  실제 사용자 입력·승인 위치를 제공한다. 원 기록 조회와 기존 사용자 작업창 연결 준비를
  구분한다. 어떤 대화 선택도 로그인·본인인증·결제·예약 확정·외부 실행 승인이 아니다.
- 원자료에서 확인된 판매처·상품·총액(KRW)·선택 조건·관찰된 최종 버튼을 표시한다.
  빠진 금액이나 버튼은 미확인으로 남긴다. 원래 작업창에서 사용자가 직접 확인한다.
  표시 한도로 생략한 조건 수를 안내하며 전체 원 조건은 기존 결속에 유지한다.
- 응답 단절, 불명확한 원 결과 또는 조건 변경에는 기존 원 기록 확인만 제공한다.
  검토 내용에는 역사적 원 기록과 현재 확인이 구분된다. 앞선 승인이나 금액을 재사용하지 않는다.
- 사용자가 실제 서비스에서 직접 해야 할 로그인·보안 확인·최종 결제는 별도 경로를 유지한다.
  비밀번호·OTP·카드정보·개인 입력값·실제 조작 명령을 수집하거나 전달하지 않는다.
  기존 선택 대조와 사용자 작업창 연결 조건은 완화하지 않는다.
- 기존 선택 상세 필드 계약을 사용해 대화창 문자 안내와 선택적 기존 화면에 제공한다.
  실제 서비스 입력·승인 통합 실행이나 휴대폰 인수는 이번 구현 범위가 아니다.
  합성 자료 회귀 검증과 운영 반영·정식판 인수는 별개로 기록한다.

## 개인 맞춤 진행판 · P7.7

통합기획서 25판 §12.8 공통기능 9에 따른 첫 읽기 전용 구현이다. 비서관리비서
진행판에서 기존 에비서의 제공 기록 정정·철회·회차 판단을 직접 재사용한다.
사용자의 실제 선호 원기록을 제공할 수 있을 때만 적용한다. 선호 원장을 자체 조회하거나
기록을 추측·저장하지 않는다. 문맥 A2UI 비서관리비서의 글씨 크기·출력 형식·자주 쓰는
선택을 지원한다. 일회 지시는 현재 원결과 결속과 같은 회차일 때만 적용한다.
미확인·상충·철회·중복·미지원 값은 기본 표시를 유지한다.
요약은 중복 설명을 줄이며 전체 원자료·번호·선택 상세·미확정 결과·권한을 보존한다.
부분 갱신과 복구 안내를 덮어쓰지 않는다. 글씨 선호는 지원하는 화면에만 전달하는
표시 안내이며 ChatGPT 앱의 실제 글자 크기 설정을 변경하지 않는다.
자주 쓰는 항목은 현재 목록의 정확한 제목이 하나일 때 번호를 안내할 뿐 자동 선택,
재개, 승인 또는 실행하지 않는다. 실제 에비서 저장 자료 연결과 휴대폰 인수,
다른 비서 전체의 맞춤 화면은 별도 검증한다.

## 인터페이스 개선 검토 · P7.8

통합기획서 25판 §12.8 공통기능 10의 초기 읽기 전용 구현이다.
실제로 제공된 반복 입력·재선택 관찰 자료만 현재 진행판의 원결과 및
표시 업무 식별자에 대조한다. 단계·문제·원인별로 서로 다른 관찰을
집계하고 중복 식별자, 상충 자료, 다른 업무는 제외한다.
동일 유형 두 건 이상을 개선 후보로 제시하는 것은 이번 구현의 선택이며,
사용자 행동이 실제로 반복되었다는 독립 증거가 아니다.
본인인증·승인·결제, 필수 확인 또는 변경된 조건 재검토는 개선 후보에서
제외하고 유지한다. 원인 미확인과 단일 관찰도 반복 패턴으로 확정하지 않는다.
원자료와 기존 선호 출력, 번호·선택·권한을 유지하면서 화면 개선 후보만
안내한다. 입력값·인증값·개인정보는 받지 않는다.
실제 휴대폰의 자동 행동 수집, 영속 학습, 화면 자동 변경 및 모든 비서
확대는 구현하지 않았다. 제공 자료가 없으면 기존 표시를 유지한다.
P7.7 통합검사에서는 매회 생성되는 화면 식별자만 비교에서 제외하고
모델·구성·권한·원자료 결속의 동일성 검사를 유지한다.
두 개발 단위는 기존 PR 295번에서 함께 재검증하며 검증 전 운영 배포하지 않는다.

## 문자·번호 기본 전송 · P8.0

사용자는 실제 휴대폰 카드가 늦게 나타나거나 보이지 않았고 문자·번호 선택은
잘 작동한다고 확인했다. 이후 문자·번호 기본, 상세 카드 보조 방향을 승인했다.
통합기획서 25판 §12.8의 공통기능 2·8 및 휴대폰 우선 표시·완료 판정 기준에
따라 기존 여섯 읽기 도구의 표시 전송만 보완한다.

- 기본값 text: 인증된 원 핸들러가 완전한 원결과와 카드 구성을 먼저 검증한다.
  문자 안내와 동일 업무·원자료 결속이 있는 정상 결과에서는 중복 카드 구성
  배열만 제외하고 전체 원자료 모델, 안전 상태, 근거, 비교 자료, 선택 결속을 보존한다.
  원자료 결속이 없거나 비정상·실패 결과는 정상 결과로 만들지 않는다.
  빈 선택 목록에는 새 선택을 만들지 않는다.
- 명시적 chat: 기존 문자 우선 표시와 기존 카드 구성 배열을 그대로 유지한다.
- 명시적 widget: 기존 카드 표시 등록 및 결과를 그대로 사용한다.
  기존 화면 자원과 계약은 보존하며, 서버 표시 설정은 실제 사용자 인증이나
  실행 승인 권한을 변경하지 않는다.
- 사용자에게 핵심 결과·번호 선택을 먼저 안내하고 카드·그래프는 필요할 때
  보조로 사용하도록 등록 설명을 보완한다. 서버 모드 변경은 GPT 대화 중
  카드 모드를 자동 전환하는 기능이 아니다. 기존 화면 모드는 운영 설정으로 선택한다.
- 원 핸들러의 기존 계산·화면 구성 검증을 유지하므로 이번 경량화는 중복 전송량을
  줄이는 변경이다. 계산시간 감소, 실제 앱의 카드 차단, 체감 응답 개선은 별도 검증한다.
- 실제 휴대폰 매출 카드 표시와 11월 선택·재열기·문자 복구의 사용자 보고 및
  원자료 대조는 인수 기록 #296에 보존한다. 이후 카드 미표시와 열비서 도구 미노출은
  여전히 미해결이다. 시험 가상자료를 실제 매출이나 투자 자료로 사용하지 않는다.

## Verified and outstanding

- 2026-12-10: generic phone chat button displayed, one selected test message
  delivered; later pale-gray chat card selected and reached this chat. The
  assistant invoked `jh_a2ui_handoff` and `jh_a2ui_handoff_resolve` with the
  **unmodified synthetic** Pickle `support_follow` record. The resolver
  returned `selection_checked_against_current_source`, read-only, with
  no execution authority or external transaction.
- The actual Android-host `ui://` app card never appeared to the owner.
  This remains separate GitHub issue #283.
- The invisible black default button is tracked independently as issue #285.
- Server-side chat-first metadata tests are not a phone UI acceptance test.
- No third-party backend state, transaction, PIN or OAuth scope was changed
  by presentation routing.

References:
- https://github.com/uro31821-lab/playwright-mcp-render-mucsckil/issues/283
- https://github.com/uro31821-lab/playwright-mcp-render-mucsckil/issues/285

## P8.2 진행판 오류 분류 보강

- 실제 기존 원장 변환은 읽기 전용으로 수행되었으나 운영 호출의 실패 응답은 호스트에서 일반 문자 안내만 전달되어 세부 거부 원인을 확인하기 어려웠다. 제한된 진단 환경의 원문 규칙 대조는 운영 서버 실행이나 실제 스키마 라이브러리의 검사를 대체하지 않는다.
- 이번 변경은 요청 형식, 원자료·업무 상태, 문자 안내, 화면 구성, 최종 응답 검증의 고정 단계명과 허용 목록에 있는 오류 분류만 실패 문자에 추가한다. 성공 응답, 기존 구조화 상태, 인증·검증·선택·원장·권한 계약은 그대로 유지한다. 원문 오류 메시지, 스택, 개인 원장 값, 출처 주소, 인증 정보는 새 진단 문구에 포함하지 않는다.
- 합성 반례와 오류 노출 방지 검사를 추가한다. 실제 실패 원인은 배포 후 동일 원자료를 다시 대조할 때 확인하며, 이번 변경만으로 연결 오류가 해결되었다고 판정하지 않는다. 실제 업무의 재개·실행·승인·저장은 하지 않는다.

## P8.3 업무카드 불일치 진단 보강

- P8.2 운영 배포 후 실제 원장 읽기 전용 호출에서 업무카드 일치 검사의 `A2UI_OPS_CARD_MISMATCH`를 확인했다. 원장 조회 범위를 1건, 2건으로 지정하면 정상 응답이었고, 완료 업무를 포함한 3건 요청은 거부되었다. 전송 전 원문/카드의 다섯 대조 항목은 모두 일치했고 완료 업무의 다음 단계는 양쪽 모두 값 없음이었다. 정확히 어느 값이 전송 후 달라졌는지는 아직 확인하지 못했다.
- 같은 오류 코드와 엄격한 동일성 검사를 유지하고 제목·현재 단계·다음 단계·업무 상태·담당 비서의 고정 분류 및 양쪽 값 형식(값 없음/널을 뜻하는 문자/문자열/기타)만 실패 문자에 추가한다. 실제 값, 개인 원장 내용, 업무 ID, 출처, 인증 정보를 노출하거나 값을 자동 정정하지 않는다.
- 완료 업무의 값 없음 양쪽 일치 수용, 한쪽의 문자 변형 거부, 다른 항목 불일치, 외부 단계에서 만들어진 임의 상세의 비노출을 검사한다. 기존 2건 조회 성공은 전체 3건 인수 성공이나 휴대폰 실사용 성공으로 확대하지 않는다.


## P8.4 원본 조회 결과의 무결성 전달 경로

- P8.3 배포 뒤 보관 원장의 원래 관리 조회 함수로 업무 3건을 생성했다. 전송 전 다섯 대조 항목이 각 업무에서 일치했으나 운영 응답은 현재 단계의 양쪽 문자열 불일치를 반환했다. 실제 변형 지점과 원인은 미확정이다. 원장이나 문자열을 자동 수정하거나 동일성 검사를 완화하지 않는다.
- 기존 구조화 request를 유지하고, 원 생산자가 같은 관리 조회 요청을 JSON.stringify로 한 번 직렬화한 값과 정확한 UTF-8 SHA-256을 함께 전달하는 requestEnvelope를 선택적으로 추가한다. 두 입력은 상호 배타적이다. 크기·해시·정확한 compact JSON을 검사한 뒤 기존 원자료 스키마, 업무 상태·카드 동일성, 보안·승인 경계를 그대로 적용한다. 해시는 전달 무결성 확인일 뿐 인증이나 원자료 진실성 증명이 아니다. 원장 전체 및 비공개 값, 오류 원문은 새 진단에 노출하지 않는다.
- 기존 요청과 새 경로의 모델 동일성, 긴 합성 한국어 문자열, 빈 다음 단계, 변경·중복 키·잘못된 JSON·이중 입력의 거부, 원자료 불일치 및 인증 차단을 검사한다. 실제 원장과 모바일 실증은 배포 후 별도로 확인한다.


## P8.9 긴 원자료의 ASCII 분할 무결성 전달

- P8.5/8.6에서는 새 원자료 전달 경로로 보관 원장 3건 조회·부분 갱신에 성공했으나 P8.8에서는 동일 보관 원장 전달이 두 번 해시 불일치로 거부됐다. 5,719바이트 및 36,898바이트 합성 요청은 성공했다. 길이, 문자 변형, 호스트 전달 정책 중 어느 것이 근본 원인인지는 확정하지 않았다. 원문을 자동 정정하거나 거부된 자료의 접근 제한을 우회하지 않는다.
- 기존 구조화 request 및 평문 requestEnvelope를 유지한다. 추가 후보는 같은 허용된 원 생산자 compact JSON UTF-8 바이트를 표준 Base64로 변환하고 8192자 단위로 순서대로 나누는 형식이다. SHA-256은 원 바이트에 대해 계산한다. 인코딩은 암호화나 승인 수단이 아니며 인증·자료 접근 제한은 그대로다. 자료 전체 원장·인증값을 전송하지 않는다.
- 분할 개수·크기·최종 패딩·정규 Base64·정확한 UTF-8·원 바이트 해시·compact JSON을 엄격히 확인한 다음 기존 원자료 스키마·업무 대조·권한 검사를 적용한다. 디코딩 한도 2MiB 유지. 하나라도 실패하면 원본을 보정하지 않고 차단한다. 오류에 원문·인코딩 문자열·해시를 노출하지 않는다.
- 합성 43개 기능 및 긴 한글·조합 문자·개행·인용부호를 포함한 42KB 초과 원자료의 동일 모델과 같은 결속, 순서 교체/누락/변조, 비정규 Base64 및 UTF-8, 크기 초과, 기존 인증 및 데이터 경계를 검사한다. 실제 호스트의 새 계약 노출 및 허용된 보관 원장의 안정성은 배포 이후 별도 실증한다. 기존 구조화 전달의 근본 원인 해결이나 Android 원본 카드 인수는 아직 아니다.
