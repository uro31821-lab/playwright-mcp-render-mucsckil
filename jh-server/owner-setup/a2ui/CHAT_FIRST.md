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
An invalid setting fails closed. Unspecified means `chat`.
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
