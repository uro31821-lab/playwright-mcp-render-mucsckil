# 개인 업무와 기존 JH 허브의 연결 계약

이 문서는 분리된 병합 후보의 소스다. 사용자가 병합 전까지 진행하도록 지정했으므로 현재 설치본·운영 서버·개인 원장은 변경하지 않는다. 후보를 생성하거나 검사한 사실을 설치·병합·실기기 확인으로 보고하지 않는다.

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

## 저장과 이미지의 경계

이 읽기 진입은 장부를 쓰거나 이미지를 생성하지 않는다. 식사·관리비 저장 실행기는 별도의 `host-effects.mjs`이며, 기존 장부 공급자의 실제 read/CAS/readback 바인딩이 있어야 실행할 수 있다. 현재 저장 API 연결이 없으면 `needs_existing_ledger_binding`으로 남긴다. 새로운 저장소, 식별자, 자동화 또는 완료 영수증을 만들지 않는다. 이미지는 확인된 내용과 스타일의 요청 계획이며 실제 생성 결과는 기존 제공자에서 별도로 확인한다.

## 병합 후보 재현

`hub-source.json`의 관찰된 소스 해시가 맞는 원본에서만 `build-hub-candidate.mjs --base-skills ABSOLUTE_SOURCE_SKILLS --output ABSOLUTE_NEW_CANDIDATE_SKILLS`를 실행한다. 대상은 설치본과 분리된 새 경로여야 한다. 출력의 `personal-assistant-candidate.json`은 추가·변경한 파일 해시를 기록한다. 원본이 바뀌었으면 새 소스를 먼저 검토하고 병합 후보를 다시 만든다. 이 생성기에는 배포·설치·원본 덮어쓰기 명령이 없다.
