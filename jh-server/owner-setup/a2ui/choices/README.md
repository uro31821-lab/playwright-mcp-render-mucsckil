# 메뉴·상품 옵션·일정 A2UI 선택 화면 후보 0.1.0

통합기획서 25판 §12.8 순서4의 구현이다. 글 답변은 각각 `🏴‍☠️ 먹비서:`,
`🏴‍☠️ 쇼핑비서:`, `🏴‍☠️ 예약비서:`를 유지한다. 화면은 기존 업무에서 받은 선택 목록,
비교 표, 선택 상세, 전달 전 검토를 제공한다. 배경과 선택창은 밝음·어두움 모두
흰색·검정·회색이며 정상 표시에서 이미지 파일을 생성하지 않는다.

## 기존 업무 연결

원자료는 `jh-assistant-hub/scripts/tasks.mjs`의 기존 `MENU` 사건이 만든
`task.menu`다. `activeByThread`로 현재 업무를 확인하고, 실제 `conditionRevision`,
`menu.id/threadId/createdAt/sourceRef`와 원래 선택지를 그대로 사용한다.
화면을 표시하려고 새 원장이나 가상 업무를 만들지 않는다.

| 담당 | 표시하는 기존 자료 | 선택 뒤 연결 |
| --- | --- | --- |
| 먹비서 | 현재 업무의 메뉴 선택지와 이미 제공된 비교 정보 | 같은 먹비서 업무의 선택 내용 확인 |
| 쇼핑비서 | 현재 업무의 상품 옵션과 확인된 조건 | 같은 쇼핑비서 업무의 옵션 확인 |
| 예약비서 | 현재 업무의 날짜·시간 선택지와 확인된 조건 | 같은 예약비서 업무의 일정 확인 |

메뉴 비교 계산, 쇼핑 견적 계산, 일정 비교를 새로 작성하지 않는다. 원 메뉴가 없거나
원자료를 읽을 수 없으면 기존 문자·번호 선택을 사용한다. 건강 판단, 최신 가격,
재고·좌석·예약 가능 여부를 UI가 추측하지 않는다. 미확인 표시값은 `null`이다.

`host-flow.mjs`는 기존 `validateTaskStore`와 `resolveMenuSelection`을 주입받는
순수 연결 함수다. 읽어 온 원장과 출처의 소유 범위·대화·활성 업무·버전·기록 시각을
대조하고 원래 메뉴만 투영한다. 설치 허브의 정확한 읽기 명령은 `tasks.select`이며,
이 명령은 `SELECT` 사건의 저장이나 메뉴 소비와 다르다.

```js
const request = buildChoicesRequestFromStore(currentStore, {
  domain, source, details
}, {validateTaskStore, resolveMenuSelection});

const resolution = resolveChoicesHandoffFromStore(currentStore, confirmedSelection, {
  domain, source: freshlyReadSource, details
}, {validateTaskStore, resolveMenuSelection, bindingKey});
```

두 함수는 파일·네트워크·원장 쓰기 없이 작동한다. 원래 읽기 수신자의 결과를 전체
대조하여 선택의 원값과 `host_review`/`inspect_result` 경로를 보존한다.
미확정 외부 효과가 있으면 결과 확인 경로를 유지하고 재실행을 승인하지 않는다.

## 화면에서 같은 대화까지

1. 선택지를 누르면 비교 표의 선택 상세만 바뀐다. 기존 선택을 임의로 기본 지정하지 않는다.
2. 검토 화면에서 뒤로 가거나 전달을 취소해도 선택은 유지된다. 이 동작은 원 업무 취소가 아니다.
3. 사용자가 이어가기를 누르면 현재 선택과 작업 결속을 검사하고 전송 중 상태를 먼저 저장한다.
4. 표준 `ui/update-model-context`가 성공한 뒤 `ui/message`를 한 번 보낸다.
5. 같은 대화의 다음 응답은 원장을 새로 읽고 `jh_a2ui_choice_resolve`와 기존
   `tasks.select`의 읽기 검증을 거쳐 담당 업무로 이어간다.

모델 문맥에는 `jhChoiceSelection.confirmedSelection`으로 정확한 전달 객체가 들어간다.
사용자가 보는 메시지는 선택 이름과 담당 비서 요청만 담는다. 내부 식별자·JSON을
채팅 문장으로 내보내거나 사용자가 직접 입력하도록 요구하지 않는다. 원 선택의
`value`는 화면 모델에 포함하지 않고 현재 원본과 대조한 뒤 원래 값으로 복원한다.
원값은 도구 입력 계약에는 포함된다. 표준 호스트가 도구 입력을 iframe에 통지할 수
있으므로 이 구조를 iframe로부터 원값을 숨기는 비밀 저장 경계로 취급하지 않는다.
비밀번호·인증 토큰은 입력에 넣지 않으며 화면 코드는 입력 통지의 원값을 표시하지 않는다.

메시지 전달은 메뉴 저장·주문·예약·결제 승인과 별개다. iframe은 `tools/call`을
호출하지 않으며 `sendFollowUpMessage` 등 다른 전송 방식으로 재시도하지 않는다.
표준 호스트가 `message.text`와 `updateModelContext.structuredContent`를 광고해야 한다.

| 전달 상태 | 표시·복구 동작 |
| --- | --- |
| 정상 응답 | 전달 완료를 표시하고 같은 선택을 중복 발송하지 않음 |
| 명시 거절 | 선택을 보존하고 기존 대화에서 이어갈 수 있게 안내 |
| 미지원 | 글·번호 선택으로 이어갈 수 있게 안내 |
| 시간 초과·연결 종료·알 수 없는 응답 | 전달 여부 미확정 표시, 자동 재전송 금지 |

선택과 전송 상태는 작업·원본 버전·인증된 대화 결속이 일치할 때만 복원한다.
선택 저장에는 제공되는 경우에만 `window.openai.widgetState` 호환 확장을 사용한다.
표준 MCP의 model-context 갱신만으로 재열기 복원이 보장된다고 가정하지 않는다.
전송 중이던 상태로 재열리면 전달 여부 미확정으로 바꾸고 재전송을 잠근다.

## 스키마·인증·배포 경계

- A2UI 1.0 / MCP Apps 2026-01-26 / 선택 표시부·adapter·catalog 0.1.0.
- `jh_a2ui_choices`: 엄격한 입력·출력 스키마와 화면 자원을 제공한다.
- `jh_a2ui_choice_resolve`: 화면 자원이 없는 별도 읽기 검증 도구다.
- `JH_A2UI_CHOICES_PILOT=1`일 때 두 도구와 자원을 노출하며 기본값은 OFF다.
- 기존 owner OAuth와 실제 현재 대화 메타데이터를 사용한다.
- 원 업무·원 메뉴·선택 원값·조건·상세 자료가 바뀌면 이전 전달 객체는 거부한다.
- 관계없는 원장 갱신은 같은 메뉴를 무효화하지 않지만 원장 버전 역행은 거부한다.
- 자원은 코드만 포함하며 CSP 외부 도메인은 비어 있다. 새 의존성·유료 API·키는 없다.

출력 스키마는 기존 SDK 1.25.2에 맞는 엄격한 루트 객체다. 정상 응답 필수값과
모델·화면 일치는 반환 전에 별도로 검사한다. 전체 A2UI 규격 구현을 의미하지 않는다.
검증 도구는 제공된 현재 스냅샷을 대조할 뿐 원장을 직접 가져오지 않으므로 반환 상태는
`selection_checked_against_supplied_snapshot`이다.

## 필요한 검증과 남은 인수

추가된 검사는 원값 보존·오래된 메뉴 거부·인증된 대화 결속, MCP SDK가 공개하는
입출력 계약, 기존 생성 owner HTTP 경로, 표준 메시지 순서와 중복 방지를 확인한다.
기존 필수 CI와 합성 브라우저 검사를 유지한다. 성공 시 JSON 기록만 남기며
문제가 발생한 경우에만 진단 이미지를 허용한다.

```sh
node --test jh-server/owner-setup/a2ui/choices/*.test.mjs
node jh-server/owner-setup/a2ui/browser-check/choices-run.mjs \
  --output artifacts/jh-a2ui-browser/choices
```

합성 검사는 실제 개인 원장·계정·예약·주문을 사용하지 않는다. 실제 ChatGPT와
휴대폰의 표시, 선택 후 같은 업무 복귀, 취소·재열기 복구는 별도 인수다.
소스 병합이나 CI 성공을 기능 활성화·실기기 인수 완료로 표시하지 않는다.
