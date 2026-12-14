# JH 목표 수행 모듈

사용자가 맡긴 하나의 목표를 작업으로 나누고, 독립 작업을 병렬로 진행하며, 실제 결과를 검수한 뒤 다음 단계로 이어가는 독립 개발본이다. JH의 기존 에비서, 동료 요청·회신, 외부 실행 결과 검증을 연결할 수 있다.

기준은 `JH_Additional_Content_Only_20261214.md`에 추출된 추가 원칙이다. 병원·급여·투자 등 공통 업무 규칙은 포함하지 않는다. 실제 운영 등록·배포·휴대폰 설치는 이 모듈의 개발 범위에 포함하지 않는다.

## 구현된 흐름

1. 인증된 호스트가 현재 요청, 소유자·대화·목표 식별자, 허용된 동작과 제약을 전달한다.
2. 주입한 planner가 작업과 완료 기준을 작성한다. 계획기가 소유자·권한·제약을 바꾸는 응답은 거부한다.
3. 선행 작업이 없는 작업을 설정된 동시 실행 수 안에서 시작한다. 후속 작업은 필요한 선행 작업이 검수 완료된 뒤 자동으로 시작한다.
4. 실행 결과마다 같은 목표·작업·시도·입력에 연결된 근거를 독립 검수 함수가 확인한다.
5. 로컬 검수 실패에는 변경된 입력으로 수정·재검수를 이어간다. 같은 입력·환경의 실패는 반복하지 않는다.
6. 결과가 불명확한 외부 실행은 기존 JH guard로 재확인한다. 재확인 성공 뒤 남은 작업을 이어가며 원래 동작을 다시 전송하지 않는다.
7. 필수 작업과 필수 완료 기준이 모두 확인돼야 목표를 완료로 표시한다. 선택 작업의 미완료는 별도로 표시한다.

단순 질문은 `mode:'direct'`로 직접 답변만 수행한다. 자연어를 이해하는 모델이나 새로운 비서를 이 모듈이 생성하지는 않는다. 실제 host의 `planner`, `answerDirect`, 작업 핸들러와 독립 verifier를 주입한다.

## 파일 구성

| 파일 | 역할 |
| --- | --- |
| `model.mjs` | 목표·작업·의존관계·완료 기준 검증과 현재 상태 요약 |
| `runtime.mjs` | 병렬 실행, 후속 진행, 수정, 취소, 복구와 재확인 |
| `verification.mjs` | 현재 시도와 근거 연결, 실패 반복 방지, 실제 협업·실측 지표·지속 실행 상태 |
| `jh-adapter.mjs` | 기존 JH context·ordinary-peer·result verification guard 연결 |
| `host.mjs` | 요청부터 계획·실행·조회·계속·재확인까지의 단일 호스트 진입점 |
| `store.mjs` | 호스트가 주입할 실행 상태 저장 계약과 메모리·파일형 참조 구현 |
| `demo.mjs`, `cli.mjs` | 실제 로컬 파일 입출력을 이용하는 실행 예시 |
| `*.test.mjs` | 신규 기능과 기존 모듈 연결 시험 |

개인 기억을 복사하는 새 데이터베이스는 만들지 않는다. production에서는 기존 작업 저장 계층에 같은 store 계약을 연결할 수 있다. 파일형 store는 목표 실행 상태만 보존하며, 원자적인 revision 갱신과 목표별 실행 잠금을 제공한다.

## 기존 JH 연결점

| 기능 | 재사용한 코드 | 유지하는 조건 |
| --- | --- | --- |
| 에비서의 현재 작업 자료 | `host-ebiseo-assist/context.mjs`의 `contextWithJH` | owner·scope·thread·task를 확인한 읽기 전용 조회 |
| 동료 요청·회신 | 기존 `ordinary-peer/peer-service.mjs`의 열린 서비스 인스턴스 | 기존 세션과 역할 ID, 요청·회신 식별자, 만료와 중복 방지 |
| 외부 실행 | `runProtectedJHAction` | 기존 승인·서명·dispatch·독립 readback |
| 미확정 결과 확인 | `reconcileProtectedJHAction` | 원 동작 재전송 없이 결과 확인 |

`preparation`의 현재 native peer 기능은 행사 자료 처리용이다. 범용 목표 계획은 host의 planner가 담당하며, 이를 기존 행사 처리기로 오인하여 연결하지 않는다. 에비서의 판단 기록 goal ID가 실행 goal ID와 다르면 `trusted.memoryGoalId`로 명시한다.

동료 호출의 `returnToken`은 어댑터 내부에만 잠시 보관한다. 응답·저장용 결과에는 포함하지 않는다. 기존 응답의 `peerWorkVerifiedExternally:false`, native origin, 미확정 상태는 그대로 유지한다. 작업 이름만 나누거나 로컬 함수를 병렬 실행한 일을 여러 AI의 실제 협업이라고 표시하지 않는다.

## 호스트 사용

```js
import { createGoalHost } from './host.mjs';
import { createJHGoalAdapter } from './jh-adapter.mjs';
import { GoalRuntime } from './runtime.mjs';

const adapter = createJHGoalAdapter({
  planner, answerDirect, readStates, runtimes, peerService, session, guard,
});
const runtime = new GoalRuntime({
  store: existingTaskRunStore,
  handlers: approvedTaskHandlers,
  review: independentlyReadAndVerify,
  maxConcurrency: 3,
});
const host = createGoalHost({ adapter, runtime });
const result = await host.start(
  { mode: 'goal', request: currentUserRequest, constraints: currentConstraints },
  trustedCurrentHostContext,
);
```

위 변수들은 운영 호스트가 실제 제공하는 의존성이다. 존재하지 않는 서비스나 확인되지 않은 인증 정보를 만들어 넣지 않는다. `trustedCurrentHostContext`에는 현재 ownerScope, threadId, goalId, allowedActions와 기억 조회에 필요한 scope·taskId·at·invocation을 전달한다. 인수시험은 이 경로를 합성 자료로 연결한다.

### 실행 핸들러와 검수

핸들러는 `execute({task,context,dependencies,constraints,signal})`를 제공한다. 로컬 작업은 필요하면 `repair(...)`로 바뀐 `input`과 `environmentRef`를 돌려준다. 보호 동작은 `protected:true` 핸들러와 `task.effect:'protected'`를 모두 사용하고 실제 JH guard 호출 결과를 보존한다.

결과에는 `output`, `artifacts:[{ref}]`, `evidence`가 있다. 각 근거는 criterionId, kind, ref, goalId, taskId, attempt, fingerprint를 현재 실행에 맞춘다. 근거 종류는 artifact, test, readback, observation이다. **참조 문자열이 존재한다는 사실은 결과 검증이 아니다.** 주입한 `review`가 실제 파일·시험 결과·readback을 독립적으로 확인한 다음 criterionId, status, evidenceRefs를 반환해야 한다.

보호 동작은 명시적으로 검증된 upstream 결과가 필요하다. `NEEDS_REVIEW_NO_REPLAY`, 진행 중, 충돌, 승인 거부 등의 상태나 `verified:false`는 검수자의 긍정 의견으로 완료가 되지 않는다. 테스트·simulation 근거로 실제 휴대폰 표시나 외부 실행 확인을 대체하지 않는다.

### 재개와 중단

- 완료된 작업은 같은 목표를 다시 실행해도 재전송하지 않는다.
- 실패를 재개하려면 입력이나 환경이 달라져야 하며 시도 한도 안이어야 한다. 오류 문구만 바꾸는 것은 새 조건이 아니다.
- 프로세스가 실행 중 종료되면 남은 running/verifying 상태는 unknown으로 바뀐다. 새 프로세스는 결과 재확인부터 수행한다.
- 파일 잠금은 같은 호스트에서 해당 PID의 종료가 실제 확인된 경우만 회수한다. 살아 있는 PID, 다른 호스트, 손상된 잠금, 중단된 잠금 회수 작업은 자동 해제하지 않는다.
- 취소하면 새로운 작업은 시작하지 않으며 이미 시작한 작업의 결과는 보존한다.
- 범위 밖 동작은 waiting_decision으로 남긴다. 새 범위의 재개는 호스트가 전달한 실제 승인 참조를 요구한다.

이 모듈은 세션 실행기다. `backgroundReceipt`에 hostVerified·configured·active·jobRef·checkedAt이 실제 확인된 경우에만 지속 실행을 활성 상태로 보고하며, 스케줄러를 만들거나 정기 실행을 설정하지 않는다.

## 실행과 시험

런타임 본체는 Node.js 24 표준 라이브러리만 사용한다. 기존 JH 서비스 연결 시험에는 저장소에 이미 고정된 의존성을 사용한다.

```sh
npm ci --prefix jh-server/owner-setup --ignore-scripts --no-audit --no-fund
npm ci --prefix jh-server/owner-setup/owner-enrollment --ignore-scripts --no-audit --no-fund
node --test host-goal-execution/*.test.mjs
node host-goal-execution/cli.mjs demo --directory /tmp/jh-goal-example
```

예시는 실제 source.txt를 읽고 outline.json·checks.json을 병렬 제작한 뒤 result.md를 조립·재확인한다. 같은 디렉터리로 다시 실행하면 완료 작업을 재전송하지 않는다. 이 결과는 로컬 개발 환경의 파일 흐름 검증이며 휴대폰·운영 세션의 실증 결과가 아니다.

`.github/workflows/jh-goal-execution.yml`은 새 모듈의 모든 시험과 직접 재사용한 기존 JH 경로의 회귀시험, CLI 실행 예시를 실행한다. 기존 workflow의 조건이나 필수 검사를 축소하지 않는다.

## 병합할 때 확인할 사항

대상은 `jh-fix3-secure-server`이며 기본 브랜치 main과는 이력이 다르다. 이 변경은 새 모듈 디렉터리와 전용 개발 CI만 추가한다. 다른 방에서 개발하는 `host-personal-assistant/`와 공통 파일을 수정하지 않는다.

운영에 연결할 때 현재 호스트의 planner·기존 Task store·허용 핸들러·독립 검수·동료 세션을 주입하고 실제 대표 요청을 확인한다. 그때의 최종 조합으로 필요한 회귀와 운영 확인을 수행한다. 범용 목표 수행 모듈의 시험 통과와 JH 운영 배포·실기기 확인은 서로 다른 단계다.
