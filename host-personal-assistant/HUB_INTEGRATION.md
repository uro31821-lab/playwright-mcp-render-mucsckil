# 개인 업무와 기존 JH 허브의 연결 계약

이 문서는 기존 JH 호스트의 개인 업무 연결 계약이다. 과거의 병합 보류는 최신 통합기획서에서 해제되어 PR342가 병합됐다. 실제 소스 병합, 플러그인 게시, 인증된 실행 호스트 연결과 실사용 확인은 각각 해당 실행 기록으로 확인한다. 모듈은 자신의 병합·설치 상태를 고정된 참/거짓 값으로 주장하지 않는다. 후보 생성이나 검사 자체로 개인 원장 저장·휴대폰 표시 완료를 보고하지 않는다.

## 현재 요청부터 결과까지

현재 대화 호스트가 뜻을 해석하고 기존 `ordinary.route` 입력에 `personalAssistant`를 넣는다. 정규식으로 사용자 발화를 다시 분류하지 않는다. 오늘/주간/월간 점검의 기존 주담당은 비서관리비서·에비서·일반이며 매출 분석은 매출비서다. `develop`, `explain_feature`, `stop`, 인용, 다른 전문 업무의 후속, 결과 미확인 실행, Gemini/NotebookLM, 단일 비교 시험은 기존 경로를 유지한다.

```json
{
  "op": "ordinary.route",
  "input": {
    "threadId": "synthetic-thread",
    "sourceRef": "synthetic-current-request",
    "intent": {"kind": "task", "primary": "assistant_management"},
    "material": {"targetRef": "synthetic-task-review", "revision": 0, "goal": "other", "basis": "user", "attachments": []},
    "available": {"skills": ["jh-biseo-manager", "jh-yeongbiseo"], "capabilities": []},
    "personalAssistant": {"mode": "today"}
  }
}
```

## 원래 자료의 조회와 범위

기존 호스트가 현재 사용자·대화·요청을 확인하고 원래 작업 장부와 필요한 업무 자료를 읽는다. 기존 management 경로와 같이 요청은 stdin, 호스트 snapshot은 별도 fd 3으로 전달한다. 사용자 본문에 있는 경로·계정·owner·시간·저장 성공 표시는 호스트 권한의 근거가 아니다.

```js
// fd 3: values obtained by the existing authenticated host, not copied from stdin.
{
  personalAssistantScope: {ownerScope, threadRef, requestRef, now},
  managementState, // original validated JH Tasks store, when actually available
  personalAssistantContext: {ownerScope, threadRef, inputs: {revenue}, sourceLinks}
}
```

후보의 기존 허브 CLI를 `--personal-assistant-host`로 호출한다. 원본 스냅샷이 없으면 `managementState`를 생략해 미확인으로 유지한다. 조회 실패를 새 빈 장부로 만들지 않는다. 실제 빈 장부와 미조회는 `sourceStatus`가 다르다. `current_only`는 과거 작업 검증기·문맥 수치를 읽기 전에 기존 자료 경로를 제외한다.

작업은 현재 대화의 검증된 원장 항목을 쓴다. 완료일·미룬 날짜는 같은 작업의 실제 COMPLETE/PAUSE 영수증에 기록된 시각에서 한국 날짜로 계산하며 updatedAt으로 대신하지 않는다. 매출은 기존 확인된 집계 종료일·공식 달력·동일 병원과 회계 기준의 비교자료를 전달한다. 원래 날짜와 계산값은 구조화 결과에 보존한다.

`personalAssistantScope.now`는 현재 요청에 호스트가 결속한 시간이다. today/week/month의 요청 날짜가 없으면 이 시간의 Asia/Seoul 날짜를 사용한다. 매출 기준일이나 사건 날짜는 현재 날짜로 채우지 않는다.

## 사용자 응답

반환한 route의 기존 주담당·배정·권한 필드는 그대로 유지하고 `personalAssistant`에 결과가 추가된다. 그 안의 Markdown을 기존 `ordinary.reply`의 실제 전문 본문으로 사용해 원래 역할·링크·선택·최종 답변 검사를 통과시킨다. 추가 협력이나 영상의 실제 결과가 필요하면 원래 호스트가 해당 부분을 수행한다. 이 모듈의 계산만으로 다른 비서의 참여, 답변 검사 통과, 실제 화면 표시를 주장하지 않는다.

내부 누락 코드는 한국어 설명과 현재 값으로 가능한 선택 질문으로 바꾼다. 숫자 응답은 호스트가 보관한 동일 owner/thread/request/question/options/만료시각의 현재 질문에만 적용한다. 수치·날짜를 추측해 선택지로 만들지 않는다. 원문 출처는 실제 사용한 안전한 URL만 보여주며 표의 측정 시각도 한국시간으로 표시한다.

## 번호 선택 뒤 같은 업무 이어가기

기존 저장된 작업이 현재 질문을 담당하는 경우만 호스트가 `personalAssistantTaskId`를 추가한다. `ordinary.route`는 기존 Tasks API의 MENU 이벤트를 제안하고, 별도 `personalAssistantHost`에 원질문·원요청과 결속한 이어가기 정보를 반환한다. 이 호스트 정보는 사용자 본문에 표시하지 않는다. 원래 작업 장부의 저장·재조회가 끝난 MENU 상태를 보존한 후 질문을 보여준다. 제안 이벤트만으로 저장이나 질문 표시가 완료됐다고 보고하지 않는다.

답변이 오면 기존 상태와 `personalAssistantHost`를 각각 snapshot의 `managementState`, `personalAssistantPending`으로 전달하고 `ordinary.personal_followup`을 호출한다. stdin의 현재 입력은 원래 대화·대상·자료 리비전, `intent:{kind:'select',menuId}`, 현재 답변의 `sourceRef`, `answer:'1번'`을 가진다. fd 3의 scope.requestRef는 새 답변의 원본이다. 원질문의 requestRef는 pending 안에 별도로 보존한다.

이 경로는 기존 ordinaryBinding·checkManagedTask·assignmentPlan을 거친다. 기존 판단이 재확인·중지·결과 조회를 요구하면 새 계산을 시작하지 않는다. 기존 MENU/SELECT 원장, 원질문과 선택지·원요청의 지문, 만료시각을 대조한다. 원질문에 사용한 실제 입력·출처 지문도 현재 자료와 대조한다. 자료가 바뀌었으면 `source_changed`로 반환하고 SELECT·재계산을 제안하지 않는다. 일치한 경우만 확인된 값으로 허용된 입력 필드 하나를 바꾸고 동일한 재조회 결과를 사용해 계산한다. ‘원자료 확인’ 같은 행동 선택은 다음 자료 조회 행동으로 반환하며 금액·날짜·권한을 만들어 넣지 않는다. current_only 범위 밖의 과거 값·이름·출처는 선택지에서도 제외한다.

SELECT도 제안 이벤트이므로 `persisted:false`, `consumedPersisted:false`를 유지한다. 전체 Tasks 상태와 원래 비공개 입력은 사용자 응답에서 제외한다. 기존 저장 경로에서 선택이 실제 반영됐다면 같은 답변을 다시 계산하지 않는다. 연결할 기존 작업이 없거나 current_only 요청이면 자동으로 새 작업을 만들지 않는다. 기존 대화의 질문 연결이 필요하다는 상태를 유지한다.

다른 누락 항목이 남으면 `followupHost.nextQuestion`에 다음 MENU 제안과 `afterVerifiedEventId`를, `personalAssistantHost`에 새 질문 연결을 반환한다. 기존 호스트는 먼저 SELECT를 저장·재조회하고, 그 상태가 다음 MENU의 expectedRevision과 일치할 때 MENU를 저장·재조회한 뒤 새 질문을 표시한다. 현재 SELECT와 다음 MENU 모두 제안일 뿐이며 한 단계의 저장 실패를 다음 단계 완료로 넘기지 않는다. 이 순서를 통해 집계 종료일 답변 뒤 공휴일 확인 등 여러 번호 질문을 같은 기존 작업에서 이어간다.

## 저장과 이미지의 경계

이 읽기 진입은 장부를 쓰거나 이미지를 생성하지 않는다. 식사·관리비 저장 실행기는 별도의 `host-effects.mjs`이며, 기존 장부 공급자의 실제 read/CAS/readback 바인딩이 있어야 실행할 수 있다. 현재 저장 API 연결이 없으면 `needs_existing_ledger_binding`으로 남긴다. 새로운 저장소, 식별자, 자동화 또는 완료 영수증을 만들지 않는다. 이미지는 확인된 내용과 스타일의 요청 계획이며 실제 생성 결과는 기존 제공자에서 별도로 확인한다.

독립 `library-ledger-provider.mjs`는 실제 Library read·동일 버전 materialize·조건부 replace 호출을 기존 제공자 계약으로 연결한다. 실제 조회로 확인한 기존 파일 ID와 도메인 스키마, 소유 호스트의 기존 실행 가드·검증된 결과 증거가 필요하다. 새 파일이나 새 실행 기록 DB를 만들지 않고, 필요한 제공자가 없으면 쓰기를 열지 않는다. HTML 정산 화면, 예시 파일, 다른 형식의 표를 실제 원장으로 바꾸거나 빈 원장으로 대체하지 않는다. 이 제공자 코드는 현재 읽기 전용 허브 후보에 자동 설치되거나 실행되지 않는다.

## 병합 후보 재현

`hub-source.json`의 관찰된 소스 해시가 맞는 원본에서만 `build-hub-candidate.mjs --base-skills ABSOLUTE_SOURCE_SKILLS --output ABSOLUTE_NEW_CANDIDATE_SKILLS`를 실행한다. 대상은 설치본과 분리된 새 경로여야 한다. 출력의 `personal-assistant-candidate.json`은 추가·변경한 파일 해시를 기록한다. 원본이 바뀌었으면 새 소스를 먼저 검토하고 병합 후보를 다시 만든다. 이 생성기에는 배포·설치·원본 덮어쓰기 명령이 없다.
