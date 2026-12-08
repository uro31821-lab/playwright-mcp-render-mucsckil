# A·B·C 촬영 자연어 호스트

현재 참고사진을 받는 일반 촬영은 [예시 선행 카비서](../../jh-camera-reference-first-v3/SKILL.md)를 우선한다. 아래의 A·B·C 현장 프레임·정렬 설명은 그 구형 경로를 별도로 검토할 때만 적용하며, 현재 참고사진의 예시·세 줄 출력에 프레임 읽기를 추가하지 않는다.

## 같은 예시의 세 줄만 다시 출력

현재 대화의 GPT가 “세 줄 지시는?”, “안내만 다시”를 기존 예시의 안내 재요청으로 해석하면 `handleShootingTurn`의 `operation:"guide-only"`를 사용한다. 기존 촬영/설정/이미지 편집 요청으로 다시 보내지 않는다. 이 분기는 현재 원본·생성 예시·검수된 세 줄을 확인하는 신뢰된 `referenceGuide` 콜백에서만 이전 결과와 현재 바인딩을 받으며, `recallReferenceSampleGuide`로 같은 자료인지 검사한다. 사용자 입력 JSON의 성공 플래그를 전달 영수증으로 채택하지 않는다.

반환된 `finalReply`는 `channel:"final"`의 준비된 세 줄이며 실제 발송 완료는 아니다. 같은 텍스트를 최종 답변에 넣고, 이미 표시된 이미지를 재생성하지 않는다. 이미지·BEGIN·MCP·기기 writer·새 원장 저장은 이 출력 전용 경로에서 실행하지 않는다. 기본 JSON-lines CLI는 [실제 코드모드 실행기](code-mode-execution.md)의 bridge를 통해 `CAMERA_REFERENCE_CURRENT_RESULT`를 요청한다. 같은 사진의 검증된 보관 결과가 없으면 `REFERENCE_GUIDE_CURRENT_RESULT_REQUIRED`로 끝나며, 코드 존재나 검사 통과를 결과 회수·최종 전달 완료로 보고하지 않는다.

## 등록된 진입점

```sh
node plugin-source/skills/jh-assistant-hub/scripts/cli.mjs --shooting-host /absolute/private/account-goals
```

Node의 표준입출력으로 첫 줄에 하나의 JSON 객체를 보낸다. `--shooting-host`의 인자는 A가 사용 중인 계정별 목표 디렉터리다. 기존 `ReferenceGoalV1` 파일을 그대로 읽는다. 개발 검증이나 해석·변환만 요청한 경우에는 `operation:"plan"`을 사용한다.

```json
{
  "operation":"plan",
  "turn":{
    "threadId":"example-thread",
    "sourceRef":"example-message",
    "requestedLead":"camera",
    "utterance":"이 분위기는 유지하면서 배경만 넓게",
    "attachments":[]
  },
  "currentGoal":{
    "goalId":"<existing 32 hex>",
    "version":1,
    "digest":"<existing 64 hex>"
  }
}
```

처음 A 목표를 만들 때는 `currentGoal`을 생략하고 사용자가 제공한 실제 참고사진 1~10개의 불투명 핸들을 `attachments:[{role:"REFERENCE",id:"..."}]`에 넣는다. 이후에는 기존 목표 키를 넘기고 새 사진이 있을 때만 핸들을 추가한다. 촬영으로 분류되면 현재 업로드된 사진이 편집 가능한 형식이어도 A에서 참고사진으로 사용한다. 이전 방의 활성 촬영이나 마지막 편집 이미지는 자동 승계하지 않는다. 호스트가 확인한 현재 대화의 촬영 문맥과 작업을 사용한다.

## 대화·모델·기기 경계

| 표준입출력 operation | 인증 호스트의 구현 |
|---|---|
| `INTERPRET_SHOOTING_ROUTE` | 현재 발화·해당 방의 세션·실제 첨부로 촬영, 기존 사진의 직접 편집 요청, 다른 과제, 판별 보류를 구분한다. 인용·부정·예문·일반 동의를 편집 요청으로 처리하지 않는다. |
| `INTERPRET_SHOOTING_LANGUAGE` → `DESIGN_CANDIDATES` | 현재 대화의 GPT에 원문과 실제 참고사진 또는 검증된 기존 사진 관찰을 보여준다. 먼저 변경 범위·요구·금지·비교 대상을 정한다. 다음으로 에비서의 최신 읽기 결과를 포함해 사진 후보와 근거를 낸다. |
| `DRIVE_SEARCH_OWNED`, `DRIVE_READ_POINTER`, `DRIVE_METADATA`, `DRIVE_READ_JSON` | 기존 비공개 사진 원장만 읽는다. 참조 범위에서 확인한 선언과 좋아한 사례를 분리한다. 파일 찾기·원문 대조에 실패하면 이번 판단에 개인 취향을 쓰지 않는다. |
| `INTERPRET_SETTINGS_ONLY` → `PROJECT_SETTINGS_ONLY` | 초기 참고사진과 A 목표가 모두 없을 때 현재 사용자 요청과 실제 세션 기준으로 모드와 프리셋 조합을 정한다. 각각의 의미 항목을 지원/근사/미지원으로 구분한다. |
| `CURRENT_SHOOTING_SCOPE` | 기존 서버·작업의 현재 기기, 명령, 실행 대화 및 카메라 세션을 실제 확인한다. 응답은 `verifiedByHost:true` 및 요청과 일치하는 scope 필드다. 제품에서는 사용자 발화 또는 모델 출력을 이 영수증으로 받지 않는다. |
| `life_android_camera_goal_v1` | 기존 Secure56 연결의 실제 frame / apply / status에 대응한다. 현재 `command_id`와 `camera_command_id`는 동일하며, `device_id`와 `task_digest`를 바인딩한다. frame은 실제 픽셀을 인증 호스트가 수신한 경우에만 `{verifiedByHost:true,imageReceived:true,result:<native frame metadata>}`로 전달한다. apply/status는 원 기기의 결과 객체를 전달한다. |
| `MEASURE_CONFIRMED_SUBJECT` | 호스트가 방금 읽은 화면에서 피사체의 현재 정규화 사각형을 측정한다. 다른 피사체도 실제 source를 반환하고, 측정할 대상이 없으면 subjectMatched=false와 source=null을 반환한다. 응답 필드는 goalId, version, digest, frameId, sessionId, subjectMatched, source다. B가 이 측정과 A의 목표 좌표로 3줄을 계산한다. 구형 측정기의 movementLines는 폐기한다. |
| `life_android_camera_settings_v2` | 기존 설정 전용 요청을 한 번 전달한다. 모드만, 스타일만, 또는 둘 다 설정할 수 있다. legacy `CAMERA_SETTINGS_APPLIED / resultVerified`를 보존하며, 현재 v2의 `CAMERA_SETTINGS_ACCEPTED`는 같은 호출 바인딩과 별도 `status`의 실제 값을 대조해야 한다. 접수만으로 적용을 확인하지 않는다. |
| `READ_EXISTING_SETTINGS_RECEIPT` | 해당 원 명령의 인증된 기존 영수증이 제공될 때만 검사한다. 없는 경우 미확정으로 반환한다. 새 Android API나 설정 쓰기 명령을 뜻하지 않는다. |
| `DELIVER_MOVEMENT_GUIDANCE`, `EDIT_EXISTING_PHOTO` | 첫째는 같은 검증 목표의 이동 3줄을 전달하고 확인한다. 둘째는 현존 사진을 사용자가 명시적으로 편집해 달라고 한 경우에만 원 편비서에 넘긴다. `EDIT_DISPATCHED`는 인계 결과이며 이미지 완성 영수증은 편비서가 확인한다. |

모델·Drive·현장 측정 포트는 모두 신뢰된 호스트가 응답하는 콜백이다. 별도 LLM 키나 개인 원장 사본이 필요하지 않다. 각 줄의 `{callId,operation,payload}`에 같은 callId의 `{callId,result}` 또는 `{callId,error:{code}}` 한 줄을 돌려준다. 계정·주소·서명 URL·기기 사진을 로그에 기록하지 않는다.

## 촬영 적용과 복구

- 실제 촬영은 `operation:"shoot"`와 현재 확인된 `scope`가 필요하다. `scope={threadId,sourceRef,deviceId,taskDigest,commandId,cameraSessionRevision,sceneRevision}`이며, 사용 중인 네이티브 sessionId가 있으면 함께 확인한다. 현재 기기 근거가 없으면 A 목표 또는 설정안 단계에서 끝난다.
- 확인된 A 목표의 B·C 패킷 전체와 활성 키를 대조한다. B는 최초 목표 또는 부모의 어떤 속성이 바뀌었는지 비교하고, 현재 네이티브 관측과 일치하는지를 따로 검사한다. 필요한 원 코드 경로만 사용한다. 모델이 “적용”이라고 답한 내용은 readback으로 사용할 수 없다.
- 획득한 현장 프레임은 카메라의 기존 활성 목표와 AUTO 대기에 영향을 줄 수 있다. 같은 호스트에서 같은 기기에 접근하는 작업은 실제 OS 잠금 안에서 진행한다. Python 3 표준 라이브러리의 POSIX 또는 Windows 잠금을 사용하고 프로세스 종료 시 운영체제가 해제한다. 모든 방이 같은 인증 호스트·같은 계정별 디렉터리를 재사용한다.
- 원래 계정 목표 디렉터리의 `.camera-commands`에는 물리적 명령 전 획득한 시도 식별 정보와 예상 모드·스타일·배율 또는 내용 해시만 보존한다. 같은 입력이나 재시작 뒤의 미확정 쓰기는 기존 status/영수증으로 확인한다. 새 BEGIN 자동 발급, 같은 명령 재전송, 원격 AUTO arm, 셔터·촬영 파일 생성은 이 경로에 없다.
- 기존 기기가 모드·배율 전환을 분명히 확인해 `GOAL_REFRESH_FRAME_REQUIRED`를 보낸 경우 같은 A 목표에 대해 새 화면과 현장 측정으로 진행한다. A goalId·version·digest는 유지한다. 필드 일부만 지원되고 원래 목표를 적용할 수 없으면 가능한 모드·스타일 값만 별도로 대조하고 AUTO·화살표로 넘기지 않는다.
- `operation:"status"`는 모델 재판별·새 설계·기기 설정·이미지 편집을 호출하지 않는다. A가 있으면 검증할 `currentGoal`을, 설정 전용인 경우 `originalSourceRef`를 지정한다. 원 명령과 현재 세션 연결을 확인할 수 없으면 미확정이다.
- 모델 전용 설계는 `GOAL_READY`, 동일 A 유지·직접 제어 미지원은 `GOAL_UNCHANGED` 또는 `NO_SUPPORTED_CHANGE`로 반환한다. 모드·스타일의 설정 전용 계획은 `SETTINGS_PLANNED` 또는 `SETTINGS_READY`다. 실제 기기 영수증이 있어야 `NATIVE_SETTINGS_VERIFIED`·검증된 B 결과로 넘어가고, 이동 안내가 성공한 경우에만 기존 AUTO 버튼 대기 상태를 표시한다.

A의 상세 규칙은 [목표·버전 계약](reference-goal.md), B·C의 현장 규칙은 [카메라 목표 계약](goal-workflow.md), 참고사진 없는 설정의 검증은 [설정 전용 계약](settings-language.md)에서 확인한다.


## A방에서 이미 선택한 목표를 적용하는 요청

`operation:"apply-handoff"`에 현재 촬영의 `turn`·인증 `scope`, A가 준 `handoff:{B,C}`, 동일한 `currentGoal:{goalId,version,digest}`를 넣는다. A가 만든 `application`이 있으면 함께 넘겨 현재 발화의 미지원·근사 항목도 보존한다. `application`이 생략된 경우 동일 계정의 봉인된 부모 버전에서 지원 설정의 차이를 계산한다. 사용자는 메뉴에서 설정을 고를 필요가 없다. 이미 정한 목표에 대한 재설계나 취향 원장 재요청도 발생하지 않는다.

`cHandoff`는 현재 A 버전·기기·프레임과 연결된다. `GUIDANCE_READY`는 설정과 화면 안내 검증, `WAITING_USER_AUTO_BUTTON`은 사용자 버튼 대기다. 실제 로컬 터치 이후에만 `AIMING_SEARCHING`, `AIMING_ACTIVE`, `AIMING_BACKGROUND`, `AIMING_HOLD`로 넘어간다. `FREEZE_PENDING`은 프리즈가 진행 중임을 나타낸다. `CAPTURE_ATTEMPTED_RECEIPT_REQUIRED` 이후에는 저장 영수증을 대조한다. [현장 목표 계약](goal-workflow.md)
