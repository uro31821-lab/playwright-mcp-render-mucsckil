# 기존 Tasks에 연결하는 JH 호스트 조합

개인비서 확장 PR342와 목표 수행 확장 PR343을 같은 기존 JH 업무에 연결하는 모듈이다. 두 구현을 다시 만들지 않고, 원래 Tasks 검사·실행 저장 계층·결과 guard·독립 검수 함수를 호스트가 제공하는 방식으로 조합한다.

이 디렉터리를 가져오거나 시험한 사실은 운영 호스트 등록·개인 원장 저장·배포·휴대폰 실증 완료를 뜻하지 않는다. 실제 호스트 의존성이 없으면 해당 동작을 차단한다. 기존 Tasks 스키마·파일 ID를 유지하고, 허용된 진행·선택 이벤트만 원 API로 기록한다. 원래 조합 모듈은 저장소를 생성하지 않으며, 아래 ChatGPT 연결은 인증된 호스트가 명시적으로 저장·확인한 기존 Library 업무 기록 파일에 GoalRun을 결속한다. 새 Tasks 원장·기억 DB·계정·승인·스케줄러를 만들지 않는다.

## ChatGPT의 실제 작업·목표 실행 진입점

`chatgpt-task-cli.mjs`는 원본 설치 Tasks API와 `manager.view`를 실제 Library RPC에 연결한다. `chatgpt-goal-cli.mjs`는 같은 원작업의 진행 보고를 만들고, 기존 GoalRuntime으로 진행과 결과를 저장한 다음 실제 원장과 저장된 현재 시도를 독립적으로 다시 읽는다. 호스트가 실제 인증된 도구를 호출해야 하며, Node 프로세스에 도구 이름을 넘긴 것만으로 연결되지는 않는다.

| 구성 | 실제 책임 |
| --- | --- |
| `library-connector-adapter.mjs` | 인증된 Library 도구를 제공자 계약으로 변환. 전체 페이지의 동일 버전·원본 파일을 대조하고 실제 native CAS·파일 메타데이터 보존을 연결 |
| `library-task-provider.mjs` | 기존 파일 ID·소유 범위·원 API를 고정하고 native version CAS 후 같은 이벤트와 실제 저장 상태를 확인 |
| `chatgpt-task-host.mjs`·`chatgpt-task-cli.mjs` | 실제 진행 기록·원 메뉴 선택과 읽기 전용 현황을 구분하고 최신 원장의 A2UI 요청을 생성 |
| `library-task-journal.mjs` | 실제 Tasks 변경 전 기존 업무 기록에 원 이벤트와 CAS 시도를 저장·재조회. 재시작 후 원 결과 조회만 허용 |
| `library-run-store.mjs` | 호스트가 실제 생성·확인한 한 업무 파일의 GoalRun·고정 binding·CAS·영속 lease 관리. 새 파일을 자동 생성하거나 임시 FileRunStore로 대체하지 않음 |
| `library-managed-task.mjs` | 원 Tasks API와 영속 binding을 대조. STOP 후 옛 요청·worker의 자동 재결속을 차단 |
| `task-progress-workflow.mjs`·`chatgpt-goal-cli.mjs` | 현재 실제 작업의 진행 보고 생성 → runtime 저장 → 원자료와 현재 시도의 별도 재조회·검수 |

Library의 최초 native version `0`도 유효하다. 파일 version과 Tasks/GoalRun의 body revision은 서로 다른 값이다. GoalRun 실행 잠금은 같은 업무 파일에 저장되며, 시간이 흘렀다는 이유만으로 다른 worker가 가져가지 않는다. 연결이 끊겨 잠금이 남으면 같은 원기록과 실제 실행 상태부터 확인한다.

업무 파일의 `taskWriteAttempts`는 원 Tasks를 바꾸기 전에 보존한 전송 의도다. `unknown` 표시는 재시작 때 원 Tasks receipt를 조회하게 하는 보수적 기록이며, 그 필드만으로 실제 실패나 성공을 판정하지 않는다. 실제 성공은 같은 원 이벤트의 fingerprint와 저장 상태 재조회가 결정한다. 한 호출은 한 원장 이벤트만 변경한다.

현재 제공하는 목표 workflow는 **기존 실제 작업의 진행 보고**다. 보호효과는 이 workflow에 포함하지 않으며, 기존 guard·Task lease·효과 이벤트 연결이 필요한 다른 handler를 성공한 것처럼 취급하지 않는다. 보고 GoalRun 완료는 전체 부모 Task 완료를 만들지 않는다. A2UI envelope 생성도 실제 UI 표시나 사용자 선택의 확인을 대신하지 않는다.

플러그인 경로와 인증된 부모 호스트의 실제 RPC 순서는 [통합 작업 호스트 연결 지침](../host-client-plugin-overlay/skills/jh-assistant-hub/references/integrated-task-host.md)에 둔다. `build-plugin-overlay.py`는 최신 플러그인의 기존 파일과 설정을 유지하면서 이 진입점의 실제 의존성을 패키지에 포함한다.

## 파일과 책임

| 파일 | 역할 |
| --- | --- |
| `task-admission.mjs` | 주입된 원래 `validateTaskStore`, `selectedTaskStop`, `checkManagedTask`로 현재 업무와 실행 조건을 다시 확인한다. 조회만 수행한다. |
| `host.mjs` | 기존 `createGoalHost`·`GoalRuntime`과 개인비서 handler를 동일한 Task binding으로 조합한다. 원래 실행 store와 guard를 요구한다. |
| `host.test.mjs` | 공개 저장소의 코드와 합성 의존성·임시 로컬 파일을 사용하는 portable 통합 시험이다. |
| `verify-existing-tasks.mjs` | `JH_BASE_SKILLS`가 가리키는 실제 기존 Tasks 구현과 managed-task checker를 가져와 별도로 검사한다. 공개 CI의 시험 목록에 포함되지 않는다. |

## 원래 업무의 연결

인증된 호스트는 원래 Tasks 원장을 읽어 `createTaskAdmission`에 공급한다. 입력 본문의 owner·thread·권한·저장 성공 표시는 trusted host context를 대신할 수 없다.

```js
import { createTaskAdmission } from './task-admission.mjs';
import { createTaskBoundGoalHost } from './host.mjs';

const admission = await createTaskAdmission({
  taskApi: { validateTaskStore, selectedTaskStop }, // 원래 설치본의 exports
  readTaskStore,                                // 인증된 원래 Tasks 조회
  checkManagedTask,                             // 기존 호스트의 검사 콜백
  trustedScope: { ownerScope, threadId, taskId, sourceRef, allowedActions },
  binding: previousRun?.jhTaskBinding,           // 기존 실행을 재개할 때 보존
});

const host = await createTaskBoundGoalHost({
  admission,
  trustedGoal: { ownerScope, threadId, goalId, allowedActions },
  adapter,                 // 기존 createJHGoalAdapter 및 실제 planner/context
  store: existingRunStore,  // create/load/save/withLease를 제공하는 실제 저장 계층
  handlers,
  review: independentlyReadAndVerify,
  withProtectedTaskLease,
  existingResultGuard,
  readPersonalContext,
});

const report = await host.start({ mode: 'goal', request: currentRequest });
```

이 예시의 의존성은 실제 기존 호스트가 제공해야 한다. 코드가 해당 변수나 서비스를 찾아내거나 만들지는 않는다. `admission.ready === false` 또는 검사 결과가 `blocked`이면 원인을 먼저 유지하고, 새 빈 원장이나 허구의 binding으로 대체하지 않는다.

원래 Tasks는 `jh.assistant-tasks.v1`을 그대로 사용한다. `goalRuns` 필드나 GOAL 이벤트를 추가하지 않고, `conditions`·`CHECKPOINT`에 실행 상태를 숨기지 않는다. 따라서 작업 메뉴·선택·조건 개정의 원래 계약도 유지한다. GoalRuntime 형식의 저장 계약을 실제로 지원하는 기존 호스트 저장 계층이 없다면 그 연결은 아직 미완료다. 시험에서 사용하는 `FileRunStore`는 이 운영 연결을 대신하는 근거가 아니다.

새 목표를 처음 연결할 때 START fingerprint, task ID, owner/thread, 조건 개정, mode, 중지 epoch를 고정한다. 재개하는 실행에는 저장된 원래 `run.jhTaskBinding`을 다시 공급해야 한다. STOP 뒤 새 요청이 RESUME를 했더라도 오래된 worker가 현재 epoch로 저절로 바뀌어 계속 실행할 수 없다.

## 실행 조건 확인과 결과 보존

`admission.check`의 동작은 다음과 같이 나뉜다.

| 동작 | 확인 범위 |
| --- | --- |
| `execute` | 현재 활성 Task, 같은 조건·중지 epoch·mode, 원래 managed checker, 미답 메뉴, 미확정 효과, 허용 action을 확인한다. 보호효과는 execute mode와 남은 단계 검토 여부도 확인한다. |
| `inspect` | 같은 원래 Task의 결과를 조회한다. STOP·완료·조건 변경 뒤에도 조회를 위해 원 동작을 재실행하지 않는다. |
| `reconcile` | 이미 시작한 결과를 다시 읽는다. 보호효과는 원래 effect ID와 thread·조건 개정·mode에 결속한다. |
| `preserve` | 이미 받은 결과를 보존하는 경로의 귀속을 확인한다. 작업이 중지되었다는 이유로 이전 실행 결과를 버리지 않는다. |

이 검사는 읽기 전용 비교이며 `authorizesExecution`, `writesState`, `dispatchesTools`는 모두 false다. 검사 자체가 실제 저장, 서명, 인증, 원자적 실행 잠금 또는 실행 승인을 제공하지 않는다.

`host.mjs`는 재개하는 GoalRun의 저장된 binding이 현재 admission의 binding과 정확히 일치하는지 확인한다. 조회·저장 시에도 같은 연결을 보존하며, 완료된 작업을 새로 dispatch하지 않는다. `host.start`는 목표 실행용 `mode:'goal'`만 받는다. 단순 답변은 기존 일반 대화 경로를 유지한다.

## 보호효과는 기존 guard를 통과한다

로컬 읽기·계산과 보호효과를 구분한다. 독립 로컬 작업은 기존 GoalRuntime의 제한된 병렬 실행을 사용할 수 있다. 보호효과에는 원래 `withProtectedTaskLease`와 초기화된 `existingResultGuard`가 모두 필요하며 임시 자체 guard로 대체하지 않는다.

보호 handler는 직접 실행 결과를 만들어 `verified:true`라고 돌려주는 계약을 사용하지 않는다. 실제 준비·실행·재확인은 원래 `createJHGoalAdapter`의 `executeProtected`와 `reconcileProtected` 경로를 사용한다. handler의 역할은 다음과 같다.

- `prepareProtected(args)`: 원래 effect ID와 기존 adapter에 전달할 요청을 준비한다.
- `prepareReconciliation(args, { originalBinding })`: 이미 기록된 같은 effect ID·요청 결속에 대한 조회 요청을 준비한다. 원 동작을 보내는 callback을 포함하지 않는다.
- `mapResult(...)`: 원래 guard 결과를 현재 GoalRuntime의 산출물·근거 형식에 연결한다. 독립 verifier는 여전히 실제 산출물이나 readback을 확인해야 한다.

원래 effect ID, Task binding, 요청 digest를 기존 guard 기록에 결속한다. 미확정 결과 확인은 그 기록을 다시 사용하며 새 effect ID로 바꾸거나 원 동작을 재전송하지 않는다. 조정 요청에는 `dispatchAction`, `beforeDispatch`, `readbackAction`을 넣지 않는다. mapper가 결과를 가공하더라도 guard의 거부·충돌·미확정 상태와 확인 수준을 완료로 올릴 수 없다.

Tasks의 동작 조건 검사와 guard의 원자적 실행 보호는 서로 다른 책임이다. 실제 외부 dispatch 직전의 원래 승인·인증·중복 방지는 기존 guard가 담당한다. 본 모듈의 통과 값으로 그 보호를 생략하면 안 된다.

원래 Tasks의 `EFFECT_PENDING`·`EFFECT_RESULT` 기록도 실제 호스트가 원 동작과 연결해야 한다. 이 조합은 그 이벤트를 자동으로 생성하지 않는다. guard의 실행 기록만으로 Tasks의 효과 원장이 저장되었다고 보고하지 않는다. 미확정 효과를 미리 기록한 다음 admission을 건너뛰는 예외도 만들지 않으며, 실제 호스트 연결에서 원래 관찰·기록·dispatch 순서를 함께 검증한다.

## 개인비서 결과 연결

`host.personal(request)`는 같은 owner/thread에서 읽은 기존 개인 문맥을 사용한다. 새 원장을 만들거나 저장을 실행하지 않는다. `createPersonalGoalHandler({readContext, makeResult})`는 원래 개인비서 계산을 목표의 한 단계로 사용할 수 있게 한다.

`makeResult`는 실제 관찰한 결과를 산출물·근거에 연결하는 호스트 함수다. 이를 호출했다는 사실만으로 GoalRuntime 완료가 되지 않는다. 독립 `review`가 실제 근거를 확인해야 한다. 식사·관리비의 실제 원장 ID, 인증된 Library 읽기·조건부 저장·readback이 아직 연결되지 않았다면 해당 쓰기 기능의 미지원 상태를 유지한다.

## AI Native 운영 연결과 하네스의 여섯 실행 경계

M03은 개인비서와 목표 수행을 같은 실제 JH 업무에 연결하고, 기존 업무 조건·실행·결과 검증을 이어 주는 AI Native 운영 연결 단계다. 통합 기획서 29판 §12.9.3.3L3의 여섯 경계는 아래처럼 현재 함수의 책임에 대응한다. 여섯 영문 이름의 hook이 모두 새로 구현되었다는 뜻은 아니며, 이름을 맞추기 위한 별도 엔진이나 저장소를 추가하지 않는다.

| 기획서 경계 | 현재 소스의 실제 함수·경로 | 소스에서 확인한 책임 | 실제 호스트에서 아직 강제해야 할 위치 |
| --- | --- | --- | --- |
| `preRead` | [Task 검사](./task-admission.mjs)의 `createTaskAdmission`·`snapshot`; [M03 호스트](./host.mjs)의 `boundStore.load`·`host.personal` → `admit('inspect')`; [JH adapter](../host-goal-execution/jh-adapter.mjs)의 `readContext` → `parseRequest` | 원래 Tasks를 검증하고 owner/thread/START 귀속을 확인한다. GoalRun을 읽을 때 저장된 `jhTaskBinding`을 대조한다. 개인 문맥은 검증된 요청 범위를 공급자에게 전달한다. 중지된 업무의 기존 결과 조회는 허용한다. | 실제 원자료 접수 시 현재 사용자·자료 출처·범위를 인증하고, `readTaskStore`·`readStates`·`readPersonalContext`를 실제 원본에 연결해야 한다. 검사 함수가 공급자의 인증이나 원장 ID를 만들어 주지 않는다. |
| `preAction` | [Task 검사](./task-admission.mjs)의 `check({operation:'execute'})` → 원래 `checkManagedTask`·`selectedTaskStop`; [M03 호스트](./host.mjs)의 handler wrapper·`beforeDispatch` | 활성 Task, 조건 개정, stop epoch, mode, 미답 메뉴, pending/unknown 효과와 action 범위를 확인한다. 보호효과는 같은 Task lease 안에서 검사하며, 기존 guard의 영속 예약 뒤 dispatch 직전에 다시 검사한다. | 실제 접수 경로가 trusted context와 현재 권한을 공급하고, 모든 실제 실행 handler가 이 wrapper와 원래 승인 경로를 통과하게 해야 한다. `withProtectedTaskLease`도 실제 동일 Task 실행을 직렬화해야 한다. `prepareProtected`·`beforeDispatch`에서 원 동작을 먼저 실행하면 안 된다. |
| `onExecution` | [GoalRuntime](../host-goal-execution/runtime.mjs)의 `execute`·`runTask`·`persist`; [M03 호스트](./host.mjs)의 `underOriginalLease`; [기존 guard](../jh-server/owner-setup/deployment/jh-result-verification/result-verification-duplicate-guard.mjs)의 `execute` → `DISPATCHING`·executor | DAG 의존성과 동시 실행 한도를 지키고, 실행 상태·시도·결과를 원래 주입 store에 기록한다. 보호효과는 기존 guard의 중복 예약과 원래 effect ID에 결속하며, 결과 불명 상태를 자동 재실행하지 않는다. | 실제 실행 transport, 영속 run store, Task lease와 중지 통지를 연결해야 한다. 원래 Tasks의 `EFFECT_PENDING`은 실제 dispatch 관찰·기록 경계와 맞춰야 한다. guard 기록만으로 Tasks 효과 기록이나 외부 동작이 완료되었다고 표시할 수 없다. |
| `postAction` | [기존 JH adapter](../jh-server/owner-setup/deployment/jh-result-verification/jh-integration-adapter.mjs)의 `runProtectedJHAction` → `readbackAction`; [M03 호스트](./host.mjs)의 `mappedProtected`·`boundStore.save` → `admit('preserve')`; [GoalRuntime](../host-goal-execution/runtime.mjs)의 결과 저장·`verifyTaskResult` 호출 | dispatch 영수증과 결과 확인을 구분한다. 원래 guard의 거부·미확정 판정을 mapper가 성공으로 올릴 수 없다. 이미 받은 결과는 중지·조건 변경 뒤에도 보존하고, 같은 시도의 근거를 독립 검수로 넘긴다. | 실제 출력 파일·원장 저장·조건부 갱신·재조회 공급자와 `EFFECT_RESULT` 기록을 연결해야 한다. `mapResult`·store의 호출 성공만으로 실제 자료 저장이나 readback 성공을 인정하지 않는다. |
| `preResume` | [목표 호스트](../host-goal-execution/host.mjs)의 `resume`·`continueRun`; [GoalRuntime](../host-goal-execution/runtime.mjs)의 `resume`·`reconcile`; [M03 호스트](./host.mjs)의 `checkRun`·`originalProtection`·`reconcileProtected` | 저장된 원래 binding, 호스트가 공급한 권한과 변경 입력, 동일 실패의 반복 금지 조건을 확인한다. 실제 재실행 앞에서는 admission을 다시 적용한다. 미확정 보호효과는 원래 effect ID·요청 digest로만 재조회하며 원 동작을 보내지 않는다. | 실제 새 사용자 요청과 원래 Tasks의 RESUME·조건 변경 receipt를 인증하고, 재개 요청을 기존 작업에 연결해야 한다. `host.resume` 자체가 Tasks RESUME 이벤트를 만들지는 않는다. 원래 binding을 보존하는 조회·결과 정리와 새 실행 허가를 구분하고, 오래된 worker를 최신 epoch로 임의 재결속하지 않는다. |
| `preComplete` | [목표 verifier](../host-goal-execution/verification.mjs)의 `verifyTaskResult`; [기존 guard](../jh-server/owner-setup/deployment/jh-result-verification/result-verification-duplicate-guard.mjs)의 `#finalizeVerification`; [목표 모델](../host-goal-execution/model.mjs)의 `summarizeRun` | 독립 검수와 현재 시도에 결속한 필수 근거를 요구한다. 보호효과는 guard의 검증·실제 효과 확인도 필요하다. 필수 작업과 완료 기준을 충족해야 GoalRun을 완료로 집계한다. | 실제 독립 verifier가 실제 자료·출력·저장 결과를 읽어 확인해야 한다. 이후 원래 Tasks COMPLETE와 최종 사용자 표시/A2UI를 같은 결과에 연결해야 한다. GoalRun 완료가 원래 Tasks 완료나 화면 반영을 자동 수행하지는 않는다. |

이 작업에서 확인한 로컬 portable 검사 148개와 기존 설치본 Tasks의 별도 로컬 검사 15개는 위 구성요소의 계약 검증 근거다. 실제 원자료 접수·출력·저장 백엔드, 운영 인증 세션과 최종 표시가 연결되었다는 근거는 아니다. 따라서 현재 상태를 전 영역 운영 완료로 표시하지 않으며, 각 실제 연결에 필요한 공급자와 관찰 결과를 확보한 뒤 해당 경계의 운영 완료 여부를 별도로 판단한다.

## 검사: 공개 CI와 실제 설치본 검사 분리

### 공개 저장소에서 실행하는 portable CI

`.github/workflows/jh-host-integration.yml`은 Node.js 24에서 다음 범위를 검사한다.

1. 새 `host.test.mjs`의 호스트 조합·원래 guard 사용·binding 유지·결과 보존.
2. 직접 재사용하는 목표 host/runtime/store/verifier/JH adapter 계약.
3. 개인비서 runtime/context reader/허브 진입/선택 후속/기존 저장 보호 계약.

관련 도메인의 모든 계산, APK, 휴대폰, 전체 프로젝트 회귀를 반복하는 작업은 아니다. 설치에 쓰는 패키지는 원래 저장소의 잠금 파일을 재사용한다.

```sh
npm ci --prefix jh-server/owner-setup --ignore-scripts --no-audit --no-fund
node --test host-jh-integration/*.test.mjs \
  host-goal-execution/host.test.mjs \
  host-goal-execution/runtime.test.mjs \
  host-goal-execution/store.test.mjs \
  host-goal-execution/verification.test.mjs \
  host-goal-execution/jh-adapter.test.mjs \
  host-personal-assistant/runtime.test.mjs \
  host-personal-assistant/context-reader.test.mjs \
  host-personal-assistant/jh-hub-entry.test.mjs \
  host-personal-assistant/followup-host.test.mjs \
  host-personal-assistant/host-effects.test.mjs \
  host-personal-assistant/library-ledger-provider.test.mjs
```

합성 계정·세션·transport 및 실제 임시 로컬 파일로 검사하는 범위다. 개인 원장이나 운영 인증 세션을 조회하지 않으며, 성공한 CI를 실제 JH 운영 연결 완료로 표시하지 않는다.

### 실제 기존 Tasks 구현의 별도 로컬 통합 검사

검증된 설치본의 `skills` 디렉터리를 **`JH_BASE_SKILLS` 환경변수로 먼저 지정한 뒤** 다음 명령을 명시적으로 실행한다.

```sh
node --test host-jh-integration/verify-existing-tasks.mjs
```

이 검사는 그 디렉터리의 실제 `jh-assistant-hub/scripts/tasks.mjs`와 `managed-task-stop.mjs`를 가져온다. 환경변수가 없거나 원본을 열 수 없으면 실패하며, 가짜 Tasks 구현이나 빈 상태로 통과시키지 않는다. 원래 Tasks 소스·개인 상태를 이 공개 저장소에 복사하지 않는다.

기존 JH Secure Live 1.34.332 원본으로 확인한 이 로컬 검사의 범위는 **15개 시험**이다. owner/thread, START, 허용 action, mode, 조건 변경, MENU 보존, pending/unknown 효과, STOP→RESUME, 인계, 결과 보존, 원장 오류를 다룬다. 합성 업무 상태와 메모리 테스트 journal만 사용한다. 이 15개는 공개 Actions에서 실행하지 않으므로 **원격 CI PASS 개수에 포함하지 않는다.**

## 남아 있는 실제 호스트 연결

다음 항목은 실제 호스트에서 확인해야 한다. 없으면 그 기능을 미연결 상태로 남기며 설치된 것처럼 보고하지 않는다.

- 인증된 현재 owner/thread/task와 원래 Tasks 조회·managed checker.
- 실제 planner와 기존 Ebiseo 문맥·동료 세션.
- `create/load/save/withLease` 및 `jhTaskBinding` 보존을 지원하는 기존 영속 실행 store.
- 현재 승인된 handler, 독립 verifier, 실제 결과 파일·readback.
- 보호효과의 기존 durable guard, 같은 Task의 원자적 lease, 원래 효과 기록·인증 증거.
- 개인비서의 필요한 실제 자료와 식사·관리비 원장 공급자.
- 필요한 등록·배포 후 같은 실제 요청의 수령·실행·저장·재조회·최종 표시 확인.

저장소 병합, portable CI, 실제 설치본 API 검사, 플러그인 반영, 실제 사용자 업무 완료는 각자의 근거로 따로 기록한다. 이 조합을 추가했다는 이유로 기존 A2UI·카비서·JH234의 완료 범위를 다시 열거나 새로운 설치를 요구하지 않는다.
