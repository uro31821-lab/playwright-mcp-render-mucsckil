# 비서관리비서 A2UI 진행판 후보 0.1.0

통합기획서 25판 §12.8 순서3의 읽기 전용 후보다. 대화의 글은 기존
`🏴‍☠️ 비서관리비서:` 형식을 유지하고, 화면에는 작업 표·기록된 상태별 건수·선택한
작업의 근거 상세를 표시한다. 배경과 선택 컨트롤은 기본 무채색이다.

## 원자료와 역할

원자료는 기존 `manager.view`의 `jh.assistant-management-view.v1` 결과,
특히 `tasks[].card`다. 원장 저장소를 추가하지 않으며 task 상태를 새로 판단하지 않는다.
현재 설치본의 실제 경로는 다음과 같다.

- `jh-assistant-hub/scripts/cli.mjs`: `manager.view`를 `managerOperation`으로 연결.
- `jh-biseo-manager/scripts/management.mjs`: `buildManagementView`가 검증된 원장과
  현재 가용성·운영표로 읽기 전용 표시를 생성.
- `jh-assistant-hub/scripts/tasks.mjs`: 기존 `validateTaskStore`와 `listTasks`.
- `jh-assistant-hub/references/state-binding.json`: 기존 `JH_Assistant_Tasks_v1.json`,
  `jh.assistant-tasks.v1`과 소유 범위의 연결. 파일 ID를 소스에 고정하지 않는다.

호스트에 인증된 `managementState`가 있고 호출자의 state와 다르면 기존 CLI가
`MANAGEMENT_STORE_MISMATCH`로 차단한다. 현황 조회는 작업 활성화·재개·메뉴 소비나
외부 서비스 결과 확인 자체가 아니다. 현재 제공된 관리 원본을 전달하는 경계와,
ChatGPT의 실제 UI 표시·사용자 조작 인수는 각각 확인한다.

## 상태 의미

| 원 상태 | 표시 의미 |
| --- | --- |
| `active` | 진행 준비. 도구가 실행 중이라는 뜻이 아니다. |
| `awaiting_user` | 사용자 응답 대기. 승인이 완료됐다는 뜻이 아니다. |
| `verifying` | 검증 단계. 완료가 아니다. |
| `paused` | 중단. 조회·상세 선택으로 재개하지 않는다. |
| `canceled` | 취소. 남아 있는 미확정 외부 효과를 숨기지 않는다. |
| `completed` | 작업 기록상 완료. 비서 기능 전체의 실사용 인수를 뜻하지 않는다. |

`resultNotice`, `reviewNotice`, 유효하지 않은 완료 단계, 이전 조건의 효과,
`nextStepUsable:false`와 `nextActionLabel`을 보존한다. `pending/unknown`은 원 결과가
미확정이라는 기록이며 성공·실패를 추정하지 않는다. 사용자 보고와 실제 서비스 근거를
구분하고 `verifiesSourceTruth:false`를 유지한다. 비서 운영보드의 검증 상태는 이 작업
상태별 집계에 섞지 않는다. 임의 퍼센트 진행률을 만들지 않는다.

원장 기록 시각과 실제 결과 확인 시각을 구분한다. 원장을 오늘 읽었다고 이전의 외부
결과가 오늘 확인된 것은 아니다. 자료가 오래됐거나 현재 외부 상태를 확인할 수 없으면
그 한계와 마지막 기록을 표시한다. 원장이 없거나 읽기 실패한 경우를 빈 성공 현황으로
바꾸지 않는다.

## 연결과 권한

- 도구: `jh_a2ui_ops`
- 자원: `ui://jh-a2ui/ops-v0.1.0.html`
- 플래그: `JH_A2UI_OPS_PILOT=1`일 때만 노출, 기본 OFF
- 독립 catalog: `urn:jh:a2ui:ops:0.1.0`
- A2UI 1.0 / MCP Apps 2026-01-26 / 표시부·adapter 0.1.0

기존 owner 인증과 현재 대화 연결을 사용한다. iframe의 선택은 전달받은 같은 원자료의
상세 보기만 바꾼다. `tools/call`, 메뉴 소비, `manager.continue`, 원장 쓰기, 자동 재개,
외부 실행, 백그라운드 새로고침은 없다. 리소스는 코드만 포함하고 외부 스크립트·폰트·
네트워크 요청을 하지 않는다. 출처는 기존 호스트의 `ui/open-link` 또는 허용된
OpenAI 호환 API로 전달한다.

선택은 task/sourceRevision에 묶인다. OpenAI의 widgetState가 있는 경우에만 같은
자료의 선택 복원을 사용한다. MCP model-context 갱신을 영속 선택 저장소로 가정하지
않는다. 새 원본이나 다른 작업의 저장값을 현재 상세 선택으로 재사용하지 않는다.

## 검증

합성 자료만 사용한다. 실제 원장·계정·업무 내용을 소스나 CI 산출물에 넣지 않는다.

```bash
node --test jh-server/owner-setup/a2ui/ops/renderer.test.mjs
node jh-server/owner-setup/a2ui/browser-check/ops-run.mjs \
  --output artifacts/jh-a2ui-browser/ops
```

브라우저 검사는 실제 CI Chromium과 합성 루프백 HTTP 호스트를 사용한다. 성공 시
JSON receipt만 남기고 PNG는 만들지 않는다. 실패한 경우만 진단 캡처를 허용한다.
기존 합성 호스트의 `view=ops`에서 다음 세 사례를 실행한다.

| 사례 | 확인 범위 |
| --- | --- |
| MCP · 390px | 6개 작업 상태와 건수, 독립 시각, 미확정·재검토·완료 상세, Enter/Space 선택 후 초점, 빠른 선택의 마지막 값, 원본 전달, 표준 재열기 기본 선택 |
| OpenAI 호환 · 360px | 취소 후 미확정 결과 보존, 같은 자료 선택 복원, 다른 sourceRevision 복원 차단, 밝음/어두움의 무채색 배경·선택창 |
| 문자 대안 · 1280px | 미지원 catalog의 선택 상세·출처 보존, 미지원 호스트의 비서 이름·해골깃발 글 형식 |

`receipt.json`에는 직접 DOM 클릭 전후 `performance.now()` 원값과 상세 관찰을
기록한다. 이는 브라우저 내 표시 변경 시간이며 서버·실제 업무 처리 시간은 아니다.
외부 네트워크 요청과 호스트 도구 호출은 모두 0이어야 한다.

실제 ChatGPT 화면·휴대폰 조작·실제 작업 한 건의 접수/대기/완료 원본 대조는 별도
인수다. 소스·합성 검사 성공을 이 인수의 완료로 바꾸지 않는다.
