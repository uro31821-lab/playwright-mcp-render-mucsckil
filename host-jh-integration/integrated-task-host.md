# 기존 업무의 실제 저장·진행 보고 연결

현재 사용자가 업무 현황 조회, 실제 진행 기록 또는 개발 진행 보고를 요청했을 때 이 경로를 사용한다. 기존 요청·자료·유효한 허용 범위를 이어받고, 일반 질문마다 새 업무를 만들지 않는다. 사용자에게 내부 원장 ID·모듈 경로를 다시 입력하게 하지 않는다.

## 설치된 진입점

| 진입점 | 현재 수행 범위 |
| --- | --- |
| [업무 CLI](../scripts/integrated-host/host-jh-integration/chatgpt-task-cli.mjs) | 현재 원장을 읽는 `view`, 허용된 기존 업무의 `record_progress`, 현재 업무의 `continue`, 원 이벤트의 `inspect_event`를 실제 호스트에 연결한다. |
| [목표 CLI](../scripts/integrated-host/host-jh-integration/chatgpt-goal-cli.mjs) | `workflow: task-progress-report`의 `start`·`status`·`continue`. 원업무를 읽어 진행 보고를 만들고 별도의 실제 실행 기록에 보존·재조회한다. |
| [Library 연결 어댑터](../scripts/integrated-host/host-jh-integration/library-connector-adapter.mjs) | 인증된 부모가 실제 도구 함수를 주입해 완전한 원문 읽기와 native 조건부 저장을 제공한다. CLI 안에서 인증이나 도구를 새로 만들지 않는다. |

실행 파일은 `scripts/integrated-host/` 아래에 저장소 상대 경로를 유지한다. 원래 `scripts/tasks.mjs`와 `scripts/cli.mjs`는 기존 설치본을 그대로 사용한다. 통합 실행 폴더에 원 Tasks·허브를 복제하거나 새 빈 원장을 만들어 대체하지 않는다.

## 인증된 대화 호스트에 연결

CLI는 connector 인증 정보나 네트워크 구현을 갖지 않는다. 현재 인증된 ChatGPT 호스트의 `functions` 실행이 부모로서 실제 Library 도구를 호출하고 결과를 돌려준다. 프로세스를 실행했다는 사실이나 JSON의 `verified` 필드는 인증·저장 성공의 근거가 아니다.

1. 현재 사용자 요청과 실제 기존 원장을 확인한다. 원장 파일·owner·현재 task·논리 thread·출처를 현재 호스트 문맥에 고정한다. 논리 thread는 프로젝트 참조이며 ChatGPT 채팅 ID나 인증 토큰으로 취급하지 않는다.
2. 설치된 원 Tasks·허브의 실제 경로와 파일 해시를 확인해 호스트 설정에 넣는다. 업무 CLI의 `tasksModule`·`hubModule` 및 지원되는 해시 필드를 사용하고, 목표 CLI의 `taskApiModule`도 같은 원 Tasks를 가리키게 한다.
3. 호스트 설정을 요청 JSON과 분리해 전달한다. 업무 CLI는 FD 3 또는 `--host-config`를 사용한다. 쓰기에는 같은 실제 업무의 `taskJournalRecordFileId`와 그 기록에 저장된 원 `taskBinding`이 필요하다. 목표 CLI는 호스트가 준비한 `--host-config` 또는 호출 함수의 설정을 사용한다. 대화 요청에서 모듈 경로·file ID·owner·허용 목록을 덮어쓰지 않는다.
4. 아래 두 RPC만 실제 connector에 대응한다. 허용 파일을 설정에 고정하고 요청마다 같은 파일인지 확인한다. GoalRun의 쓰기는 설정된 실행 기록 파일에만 허용한다.
5. `prepared_event`·`prepared_goal_write`와 원 요청·응답·callId·native CAS 기준을 실제 실행 기록에 보존한다. 원격 쓰기 의도를 기록한 뒤 실제 도구를 호출하고, 같은 callId의 응답만 프로세스로 돌려준다.

| RPC 이름 | 부모 호스트가 제공할 실제 동작 |
| --- | --- |
| `LIBRARY_READ_CURRENT` | 고정된 기존 파일을 현재 인증으로 읽고 `{fileId, version, state}`를 반환한다. 연결 어댑터는 한 번에 최대 1,000행을 읽고 `has_more`·`next_start_line`으로 이어 읽는다. 모든 페이지의 file ID·native version·backing file이 같아야 한 원문으로 합친다. |
| `LIBRARY_REPLACE_IF_VERSION` | `{fileId, expectedVersion, state, reason}`를 같은 파일의 native 조건부 저장에 연결한다. 응답 후 독립적으로 원파일을 재조회한다. |

위 RPC 이름은 이 프로세스의 호출 규약이다. 같은 이름의 MCP 도구가 존재한다고 가정하지 말고, 현재 제공된 Library 도구의 실제 인자·native version 계약에 맞춰 부모가 연결한다. 원장 내부 `state.revision`과 Library `version`을 서로 바꾸어 쓰지 않는다. native version `0`도 유효하다.

부모는 `createLibraryConnectorAdapter`에 실제 `tools`, 읽기·쓰기 허용 file ID, 후보 파일 생성과 반환 xattrs 적용 콜백을 제공한다. 페이지 중간에 버전이 달라지면 섞인 JSON을 사용하지 말고 현재 원본을 다시 읽는다. 완전한 원문·현재 버전이 확인되기 전에는 쓰기 후보를 만들지 않는다. 후보 파일 생성이나 조건부 저장 응답만으로 원파일 재조회를 생략하지 않는다.

## 현재 번호 선택과 같은 업무 이어가기

실제 업무 선택지는 업무 CLI의 `{"op":"menu_view"}`로 읽는다. menu_ready일 때 반환된 menu.options의 번호와 문구를 순서대로 보여주고 그때의 menu 전체를 대화 호스트가 보관한다. no_actionable_menu면 기존 업무의 진행과 다음 단계를 안내한다. 현황 목록의 번호는 상세 조회에만 사용한다.

실제 사용자가 그 선택지에 답하면 당시 menu를 호스트 설정 displayedMenu에 그대로 넣고 새 응답의 sourceRef를 사용한다. 원 요청은 `{"op":"choose_number","input":{"number":2}}`처럼 선택한 번호만 전달한다. 여러 목록이 모호하면 먼저 구분한다. 원자료가 달라지면 이전 번호는 폐기하고 새 목록을 읽는다. 기록 후 selectionPersisted와 재조회 결과를 확인하고 continuation의 같은 업무·현재 조건·중지·결과 확인 여부를 따라 진행한다. 응답 유실 시 원 이벤트 inspect_event를 사용한다. 선택 기록만으로 외부 동작을 승인하지 않는다.

## 식사 정산표 읽기 검산

기존 검산표의 분담 인원과 원본 버전을 확인한다. 원본에서 읽은 sourceRef, participants, opening(이전 요약과 end), rows(날짜별 date와 직접 입력 direct 또는 간접 자료 indirect인 basis), subtotal, cumulative를 호스트 설정 mealStatement에 넣는다. 각 금액 행은 count, meals, coffee, total, share를 원 단위 정수로 제공한다. 업무 CLI의 `{"op":"review_meals"}`로 계산한다. 날짜나 근거가 없거나 나머지 배분이 필요한 표는 이 경로로 확정하지 않는다. 검산일·기초 요약·직접 입력·간접 근거를 나눠 표시하고 과거 누계를 현재 미납액으로 쓰지 않는다.

## 조회와 진행 기록

`view`는 원장을 조회하고 기존 허브의 관리 화면 결과를 만든다. 조회 때문에 `CHECKPOINT`, 메뉴, 효과 기록 또는 완료 이벤트를 저장하지 않는다. 저장된 `nextStep`이 있다는 이유만으로 지금 실행 가능한 단계로 표시하지 않는다.

업무 CLI 요청 형식은 `{op, input?}`이며 `operation`·`action` 별칭은 없다. `view` 입력은 `limit`·`selectedTaskId`, `inspect_event` 입력은 `eventId`만 사용한다. 설정에 `source`를 넣을 때는 실제 출처의 `ref`·`label`과 확인된 `externalResultsCheckedAt`만 전달하고 원문·권한으로 대체하지 않는다.

`record_progress`는 호스트의 `recordProgress()`로 연결된다. 입력은 실제 `currentStep`·`nextStep`·`completedSteps`·`status`이고, status는 `active` 또는 `verifying`만 허용한다. 완료 단계의 evidenceRefs는 부모가 독립 확인한 `verifiedEvidenceRefs`에 있어야 한다. 현재 요청의 진척과 확인된 근거만 원 Tasks의 `applyTaskEvent`로 계산하고, 같은 file ID의 native CAS 저장과 receipt·내용 재조회가 확인되어야 저장 성공으로 보고한다.

`continue`는 현재 메뉴·조건의 선택/재개 계획을 원 허브로 검증한다. 입력의 `intent.kind`는 `continue`·`resume`·`select`이고 해당 원계약의 taskId·explicit·conditionRevision·menuId·choiceId와 필요한 excludedCapabilities만 전달한다. 호스트의 `allowedTransitions` 기본값은 `['SELECT']`다. 실제 요청 범위에 필요한 경우에만 `ACTIVATE`·`RESUME`를 공급한다. 선택 기록은 선택된 외부 동작의 실행 허가나 완료가 아니다.

원 Tasks의 중지·일시정지·현재 선택·조건 개정·미확정 효과·완료 의미를 유지한다. 진행 기록을 위해 미답 메뉴를 임의로 없애거나 과거 작업을 재개하지 않는다. 이미 시작한 효과의 결과 보존은 원 API가 허용하는 별도 경로로 처리한다. 이 진척 경로가 외부 작업의 실행 승인을 만들어 주지는 않는다.

## 응답 유실·중복·재개

- 원 event 전체, eventId, fingerprint, 최초 시각과 CAS 기준을 보존한다. 같은 이벤트를 새 시각으로 다시 만들어 보내지 않는다.
- 쓰기 응답이 없거나 충돌하면 같은 이벤트의 receipt와 원결과부터 조회한다. 조회에 아직 나타나지 않아도 미실행이라고 단정하거나 자동 재전송하지 않는다.
- 프로세스 재시작 시 같은 파일·owner·thread·task의 영속 기록에서 `priorEvents`와 `priorAttempts`를 복원한다. provider의 `priorAttempts` 형식은 `{eventId, eventFingerprint, status: 'unknown'}`이다. 다른 업무의 기록을 섞지 않는다.
- 원 receipt만 관찰한 `observed`, 원 이벤트 fingerprint까지 맞춘 결과, 전체 저장 후보와 같은 내용의 재조회를 구분한다. 도구 접수 응답을 내용 검증으로 올리지 않는다.
- GoalRun은 실제 실행 기록의 원 task binding과 lease를 재사용한다. 중지 뒤 새 실행 시각이나 새 디렉터리로 오래된 실행을 되살리지 않는다. 불명확한 원격 결과나 점유 중인 lease는 원결과 확인 경로로 남긴다.

## 목표 진행 보고와 원개발 업무를 구분

목표 CLI 설정은 `workflow: task-progress-report`, 실제 `taskLibraryFileId`, 별도의 실제 `runLibraryFileId`, 현재 `trustedScope`를 사용한다. 두 파일 ID는 달라야 한다. 존재·귀속을 확인하지 않은 빈 파일이나 시험용 provider를 운영 저장소로 넣지 않는다.

이 목표의 담당 동작은 현재 `development.progress.report` 하나이며 `effect: 'none'`의 조회·계산 범위다. 실제 원 Tasks를 읽고 원업무와 실행 기록의 binding을 대조한다. 보고 결과와 검수 근거는 실제 실행 기록에 저장하고 다시 읽는다. GoalRun의 영속 저장은 실제 저장 작업이므로 부모 호스트의 현재 인증과 조건부 쓰기를 그대로 사용한다.

진행 보고 목표가 완료되어도 원개발 업무를 `COMPLETE`로 바꾸지 않는다. 결과의 `parentTaskCompleted: false`, `parentTaskChanged: false`, `protectedEffectsDispatched: false`를 유지한다. 전체 기능 개발 완료, 개인 원장 갱신, 휴대폰 설치 또는 배포를 이 보고의 성공에 합산하지 않는다.

보호효과·실제 기기 조작·외부 업무 실행을 확대할 때는 해당 기존 handler, 현재 권한, 원래 guard, 같은 Task의 실행 잠금, 실제 결과 재조회를 연결한다. 현재 진행 보고 경로에 이름만 추가해 지원되는 동작으로 표시하지 않는다.

## 화면과 사용자 결과

실제 원장에서 나온 관리 결과만 기존 A2UI 계약에 전달한다. 화면 표시 성공, 현재 메뉴 선택, 원장 저장, 업무 재개, 외부 효과 완료는 각각 확인한다. 가상 업무·가상 메뉴·예시 HTML을 실제 현황으로 표시하지 않는다.

사용자에게는 이번 요청에서 실제로 확인·저장한 결과와 이어갈 단계만 설명한다. 실제 파일이나 저장 결과가 있으면 그 원결과를 연결한다. 연결이 빠진 곳은 해당 제공자·자료·상태를 정확히 남기고 실행 가능한 독립 작업은 계속한다. 패키지 생성·플러그인 게시와 해당 사용자 업무의 실제 완료를 구분한다.

## 식사·관리비 원장 실행

식사·커피와 관리비는 기존 소유자가 지정한 서로 다른 JSON 원장을 사용한다. 현재 업무의 원장에 한정한다. TEST_ONLY 파일·검산표·HTML·과거 대화 요약을 현행 장부로 채택하지 않는다. 현행 원장을 찾지 못하면 입력의 계산·검산까지만 보고하고 저장 여부를 구분한다.

- 호스트는 `scripts/integrated-host/host-jh-integration/ledger-cli.mjs --host-config <절대경로>`에 업무 CLI와 동일한 NDJSON 형식으로 요청을 보낸다. `mode`는 meal 또는 maintenance이고 `action`은 summary, preview, persist, reconcile 중 하나다. 입력과 정정은 finance.mjs의 기존 input.entry 규약을 사용한다. 원본 버전 expectedStoreVersion과 entry.expectedRevision을 따로 고정한다.
- 인증된 부모가 ledger-parent.mjs의 createLedgerParent에 config, readCurrent, replaceCurrent, signingKey를 전달한다. readCurrent와 replaceCurrent는 인증된 원본 도구 응답을 반환한다. 각 host_call에 service(operation,args)를 호출하고 원 callId로 응답한다. 오류 시 같은 변경을 다시 보내지 않는다.
- 설정에는 mode, ledger(name, libraryFileId, ledgerId, providerId, ownerScope), trusted(ownerScope, threadRef, taskId, ledgerBindings, sourceScope, allowLedgerWrite), participants, 기존 guardDirectory와 임시 workspaceDirectory를 둔다. 현재 한 입력의 sourceScope는 current_only와 sourceRefs 한 건이다. boundRequest는 호스트가 확인한 원 요청이다. hostPublicKey는 인증된 부모가 제공하는 Ed25519 공개키다. 개인키와 도구는 요청에서 받지 않는다. 서명은 호스트의 재조회 대조에만 해당한다.
- 기존 중복 방지 기록을 유지한다. 결과가 불명확하면 같은 대상·원 이벤트·원 버전으로 reconcile만 수행한다. 작업 파일이나 서명된 근거가 없으면 보류한다. 완전한 파일을 읽지 못하면 부분 데이터로 갱신하지 않는다. 정정은 원래 항목 ID에 연결한다. 입금 사실은 사용자가 확인한 경우에만 별도 기록한다.

### Read-only ledger chat

일반 대화에서 “금요일 모임 정산 보여줘”, “식비 합계”, “관리비 내역 보여줘”는 전용 조회 경로로 보낸다. 현재 회차 식비와 전체 관리비를 구분한다. 과거 특정 월, 정정, 납부, 혼합 요청은 이 경로로 처리하지 않는다.

부모는 개인용 설정에 고정한 두 원장의 ID와 이름을 사용한다. 채팅 본문에서 파일 ID를 얻지 않는다. `ledger-chat.mjs --host-config <절대 설정 경로>`의 표준 입력에 한 줄 JSON으로 text 하나만 전달한다. LEDGER_READ 호출 한 건의 fileId가 요청한 원장과 같은지 확인하고 인증된 Library read로 해당 ID를 full 모드로 읽는다. 원본 응답의 results를 포함한 객체를 result에 넣고 callId와 함께 한 줄로 돌려준다. ready이면 title과 lines를 표시한다. unmatched이면 일반 흐름으로 돌아가며 blocked이면 원장 확인이 필요하다고 안내한다. 조회 실패나 빈 원장을 잔액 0원, 미납, 정산 완료로 바꾸지 않는다. 이 경로에는 쓰기 권한이 없다.

### Durable ledger sessions

개인 원장 입력·정정 시 설치된 허브 references/personal-ledger-bindings.json의 guardFileId와 원장 구성을 읽는다. 인증된 부모에서 ledger-session.mjs의 sessionConfig(bindings, context)로 현재 사용자의 원문 한 건과 업무, 대화, 원장 버전을 고정한다. 개발 요청이나 인용한 예시를 입력으로 사용하지 않는다. 금액·날짜·정정 대상·당사자가 불분명하면 임의로 채우지 않는다.

runLedgerSession({config, guardStore, readCurrent, replaceCurrent})에서 guardStore는 기존 createLibraryConnectorAdapter를 해당 중복 방지 파일 하나에만 연결한다. 교체 파일은 원래 이름을 유지한다. readCurrent와 replaceCurrent는 지정한 개인 원장 한 개의 원본 응답과 버전 조건부 교체에만 연결한다. preview는 양쪽 원본을 수정하지 않는다. 확인된 쓰기 범위가 있을 때만 persist를 호출한다.

교체 직전 DISPATCHING 기록을 별도로 저장하고 다시 읽는다. 응답 중단 시 기존 sourceRef, eventId, taskId, threadRef, expectedRevision, expectedStoreVersion과 원래 입력을 유지한다. 실행 점유 기간이 끝나면 reconcile로만 대조한다. 점유 중이거나 결과가 불분명하면 재전송하지 않는다. 중복 방지 파일이 없거나 손상된 경우 임의로 다시 만들지 않는다.

명령행 호스트는 ledger-session-cli.mjs --bindings <설치된 개인 구성 절대경로> --host-context <현재 호스트 문맥 절대경로>를 사용한다. 문맥은 mode, action, entry, expectedStoreVersion, taskId, threadRef, workspaceDirectory, sourceRef, allowLedgerWrite로 구성한다. 표준 입력은 GUARD_READ, GUARD_CAS, LEDGER_READ, LEDGER_CAS에 대한 callId와 result 응답만 받는다. 부모는 대상과 버전을 별도로 대조하고 허용한 호출만 전달한다.

### Chat ledger input

호스트는 ledger-input.mjs --bindings <개인 설정 절대 경로> --host-context <호스트 문맥 절대 경로>로 실행하고 표준 입력에 text 한 필드만 전달한다. 개발·시험 문장이나 인용을 실제 개인 지시로 바꾸지 않는다. 개인 문맥은 intent=personal, 날짜는 todayKst, taskId, threadRef, sourceRef, workspaceDirectory와 action=preview를 사용한다. 금액은 원 단위 숫자와 올바른 천 단위 쉼표만 받는다. “오늘”의 기준일은 최초 메시지의 한국 날짜를 고정한다. 기간과 대상을 임의로 보완하지 않는다.

단순 조회는 기존 읽기 경로, 과거 검산은 HISTORY_READ로 지정한 검산표 한 개의 full 응답을 사용한다. 그 밖의 호출은 기존 세션 절차를 따른다. 단순 조회 LEDGER_READ는 fileId, 입력 대조는 read 배열을 사용하며 모두 지정 ID 하나만 허용한다. 과거 표 버전·내용 변경, 중복, 정정 대상 불명은 보류한다.

proposed인 경우에만 before와 after를 표시한다. hostOnly는 사용자에게 출력하지 않는다. 원래 업무에 미리보기와 원문을 유지하고 1번 저장, 2번 취소를 제시한다. 2번은 저장 없이 종료한다. 실제 현재 메뉴와 원문이 확인된 1번 선택에만 부모가 기존 fingerprint를 approvedFingerprint에 넣고 allowLedgerWrite=true, action=persist로 같은 원문을 보낸다. 이전 번호를 독립적인 쓰기 명령으로 사용하지 않는다. 원자료나 선택이 달라졌으면 다시 확인한다. 중단 시 hostOnly.context의 원래 버전과 항목으로 기존 세션의 reconcile만 사용한다. 중복 감지 자체를 성공 영수증으로 쓰지 않는다.

### Resume, evidence and original menu selection

“하던 일 이어가”와 “지금 선택할 항목 보여줘”는 현재 업무에 고정한 chatgpt-task-cli.mjs의 resume_view로 시작한다. 활성 업무와 원대화가 맞아야 한다. stopped와 inspect_result가 우선이다. 선택지가 없으면 기존 단계와 다음 할 일을 보여 준다. 관리용 현황 순번은 선택으로 사용하지 않는다.

근거 재대조가 필요한 이어보기는 resume_evidence로 요청한다. EVIDENCE_READ_CURRENT는 현재 사용자에게 접근이 허용된 해당 업무의 최근 완료 단계에서 나온 Library 파일만 full로 조회한다. 임의의 외부 주소를 열지 않는다. 원래 응답의 results를 그대로 전달한다. 이전에 확인한 동일 업무의 evidence.rows가 있으면 호스트 설정 previousEvidence로 넣는다. review_change, unavailable, reviewRequired는 해당 항목만 재확인한다. textHash는 조회된 텍스트의 해시다. 원본 바이너리 검증 또는 업무 결과의 성공을 뜻하지 않는다.

route=choices이면 choicesRequest를 같은 인증·대화의 jh_a2ui_choices에 request로 전달한다. 실제 표시한 menu는 호스트에서 displayedMenu로 유지한다. 음식·쇼핑·예약 밖의 메뉴는 기존 번호 경로를 유지한다. 메뉴가 없을 때 생성하지 않는다.

같은 화면에서 실제 사용자가 전달한 jhChoiceSelection.confirmedSelection만 호스트 설정 confirmedSelection으로 보관하고 choose_confirmed를 호출한다. 호스트는 A2UI_CHOICE_RESOLVE에서 현재 요청과 선택을 같은 인증의 jh_a2ui_choice_resolve에 보내 원본 구조화 응답을 반환한다. 사용자 텍스트로 도구 결과를 대체하지 않는다. 원본 선택값, 메뉴 및 원장 개정이 맞아야 기존 SELECT 저장과 재조회가 가능하다. 충돌 시 다시 표시한다. 응답 유실은 원래 이벤트 inspect_event로 확인한다. 선택 저장은 주문·예약·결제 권한이 아니다.

### Development evidence KMS

“개발 근거 점검”, “바뀐 자료 확인”은 현재 개발 업무의 chatgpt-task-cli.mjs에서 kms_review를 사용한다. 현재 사용자와 업무·대화 결속이 확인된 전용 설정에서만 kmsFileId와 knowledgeHashes를 가져온다. 기존 KMS contract, ingest, query, maintenance 모듈의 고정 해시를 검증한다. 별도 계정이나 다른 업무의 자료는 연결하지 않는다. 업무가 달라지면 같은 색인을 재사용하지 않는다.

인증된 부모 호스트는 기존 Tasks 읽기와 EVIDENCE_READ_CURRENT를 사용한다. 접근 거부·삭제·철회가 원본에서 명시적으로 확인될 때에만 해당 fileId와 state(access_denied, deleted, withdrawn)를 전달한다. 실패·누락·부분 읽기는 권한 변경이나 철회로 추정하지 않는다. KMS_READ는 전용 파일만 허용한다. KMS_REPLACE_IF_VERSION은 개발 진행 기록 저장 범위에서만 kms_sync와 allowEvidenceSync=true로 사용한다. 기존 Library 어댑터의 파일명 보존, 버전 조건, 저장 후 독립 재조회를 유지한다. 응답이 불확실하면 재전송 전에 원본부터 조회한다.

nextReview의 blocked는 접근·철회 검토, compare는 정정 전후 비교, verify는 원자료 확인, candidates는 검토할 출처, duplicates는 중복 참조다. 기존 중지와 미확정 결과 확인을 우선한다. 철회나 접근 거부 이후 자동 복구하지 않는다. 현재 범위는 최근 다섯 완료 단계다. 조회된 텍스트 해시와 버전만 일치해도 업무 사실을 확정하거나 원문을 자동 재사용하지 않는다.

### Scoped memory handoff

“이어서 개발해”, “에비서 개발 근거 확인”, “최근 개발 병합 확인”에서 현재 개발 업무와 인증 범위가 일치하면 chatgpt-task-cli.mjs의 memory_handoff를 사용한다. 전달할 표준 입력은 op 한 필드다. 허브 references/development-evidence-binding.json의 현재 taskId와 호스트 결속을 대조하고 memoryHashes, knowledgeHashes, kmsFileId, developmentTarget을 사용한다. 업무 원장의 실제 담당자와 상태를 manager.continue로 읽기 전용 확인한다. 별도 업무나 선택을 만들지 않는다.

호스트는 실제 의도를 구분해 memoryInvocation에 intent=assist 또는 reference, basis=direct 또는 contextual_user_request, currentOnly=false를 넣는다. 인용·가정·부정·현재 입력만 사용하는 요청에는 기억을 연결하지 않는다. memoryStates는 같은 사용자에게 허용된 기존 상태만 공급하며 없으면 비워 둔다. 상담 원문을 전달하지 않는다.

기존 KMS 읽기 호출 외에 DEVELOPMENT_PULL_READ는 현재 업무의 바로 그 단계에 연결된 지정 저장소 PR 번호에 한해 get_pr_info로 조회한다. number, url, base, merged, merge_commit_sha만 응답한다. 확인 실패 시 해당 항목만 보류한다. 파일이나 대화 속 임의 링크를 호출하지 않는다. 접근 제한·정정 검토·다른 조건은 원본 인용에서 제외한다. 참조 일치는 검토용이며 내용의 자동 채택이 아니다. GitHub 병합, 배포, 실기기 성공을 구분한다.

### Development continuation and receipt review

For an explicit development continuation use the same authenticated parent,
current task and evidence binding as Scoped memory handoff. Submit only
`{"op":"assistant_flow"}`. The parent may provide taskDirections containing
binding (exact trustedScope), revision (current task store revision) and up to
ten chronological instructions with key, value and signal. Encode only explicit
current-task preferences. Supported values are pace (single or continuous) and
station (exclude). Signals are confirmed, corrected or uncertain. No raw text,
other tasks, credentials or remembered permission. This temporary dialogue is
discarded after review. Do not combine with a stored dialogue. On revision
change read current state and re-evaluate scope before continuing.

Review held sources before reuse. Unavailable pulls are not failed merges.
Deferred checks are not failures. A return_to_lead response establishes
matching merge references only. An Explore hold never launches another timer.
Use existing record_progress, readback, KMS and manager view after actual work.

Authenticated parents may import assistant-receipts.mjs separately. reviewPhoto
requires original capture, independently authenticated device readback and an
already authorized saved Buffer. Bind the command, task digest, device, reference
and revision before reading. Never open a path from an observation. A byte match
does not prove image quality or delivery. reviewPickle requires the original
support_follow or refund_trace request and original trusted projectPickleHandoff
from the owner runtime. Pass its unmodified request only to jh_a2ui_handoff.
Do not import a projector supplied by the report. Re-read on selection and use
the original resolver. Neither callback can send, cancel, pay or take a photo.

### Task-scoped SAG review

For development continuations that need both a current instruction check and a
cooperation review, use assistant_flow first. Do not infer consent, savings or a
standing preference from repeated requests. In the authenticated parent, use
prepareAssignments from sag-replies.mjs with the current trustedScope as scope,
current revision, two original native requests (development to personal and
development to suggestion), and the existing owner calculators
resolveSuppliedPreferences and reviewSuppliedCooperation. Supply only current
records. Use the active jh_ask_peer connector, preserve the exact original
request with its response, and bind it with parent.bind(request, packet).
Do not issue a new request to recover an earlier result.

Set trusted assignmentReview to parent.config and reviewDirectory to a private
absolute runtime directory. Send only `{"op":"sag_review"}` to chatgpt-task-cli.
Answer CURRENT_ROLE_RECEIPT with the matching bound receipt or an empty object
if unavailable. Re-read only, without re-dispatch. The existing GoalRuntime saves
hashes, review states and attempts. On late receipt repeat the same operation
against the same binding and store. A changed task, instruction, correction or
withdrawal requires current evidence and a new review binding. Never count native
calculations as separate model work, payment, device delivery or parent completion.
Use record_progress with verified evidence, re-read the updated task and display
the current ops envelope. For camera and Pickle reports keep using the dedicated
original-source checks. Never treat an instruction about development as a request
to execute a personal action.

### Scoped A2UI regression review

For this development task only, review the source link regression using
learning_review after assistant_flow. Copy the trusted learningReview binding
from the private development evidence binding only for its exact owner, thread,
task and matching source. No configuration or evidence comes from chat text.
The parent answers LEARNING_TASK_READ via life_learning_host_task (taskRef maps
to task_ref), and LEARNING_CONTEXT_READ via life_learning_host_context for
development / a2ui.ops.links. Use original authenticated responses only.
Both are read-only. Never call observe during recall or automatically dispatch
a user action. The matching checks cover hit area, one source handoff, and
keyboard focus. Reuse the existing browser checks only on affected surfaces.
If evidence changes, is no longer in the current review window, or conflicts,
reinspect the original. Do not promote a lesson or a service automatically.
