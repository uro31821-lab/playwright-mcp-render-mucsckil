# A방 목표가 없는 촬영 중의 모드·스타일 지시

사용자가 촬영 중 분위기나 모드 변경을 지시했고 이 대화에 참고사진과 기존 A방 목표가 모두 없을 때, 카비서는 JH218의 설정 전용 경로를 쓴다. 이미 발행된 A방 목표가 있으면 본 경로로 건너뛰지 않고 원래 목표의 다음 버전에서 부분 수정을 처리한다. 새 A방 목표·좌표·현장 이동 문장은 이 경로의 출력에 없다.

## 처리와 우선순위

1. 촬영 라우팅을 거친 현재 발화 전체를 `INTERPRET_SETTINGS_ONLY`로 보낸다. GPT는 의도를 요약하고 변경·보존·금지, 상대 비교 대상, 절대 강도와 각 요청의 정확성 요건을 나눈다.
2. 에비서가 기존 개인 Drive 정본에서 현재 장면에 해당하는 명시 선호와 확인된 평가를 읽는다. 조회가 실패해도 현재 요청을 해석한다. 원장은 쓰지 않는다.
3. `PROJECT_SETTINGS_ONLY`에서 GPT는 변경할 모드와 전역 스타일 효과를 선택하고 각 선택을 원래 요청 항목과 연결한다. 구도, 피사체 위치, 배율은 A·B방 자료를 필요로 한다. JH218 설정 전용 경로가 직접 다루지 않는 K, EV, 초점, 영역별 색조 등은 제한으로 남긴다. 허용된 경우에만 가까운 스타일 효과를 제안한다.
4. 지원되는 실제 명령은 기존 `prepareSettings`와 `compileSettings`에서 만든다. 사용자 발화나 저장된 예문을 Android 파서에 그대로 보내지 않는다. 준비 중 틀린 모델 출력을 한 번만 교정할 수 있다. 이 과정은 기기 쓰기를 수행하지 않는다.
5. 같은 방·기기·촬영 세션의 최근 native 관찰에 근거해 상대 변경을 적용한다. 값이 없거나 세션이 다르면 비교가 필요한 스타일을 보류한다. 별도로 요청된 모드는 독립적으로 처리할 수 있다. 일부 효과만 변경할 때는 기존 토큰에서 해당 효과를 추가·제거한다. 이 토큰은 들어간 모든 효과가 강도 하나를 공유한다.
6. 실제 전송에서는 기존 현재 Secure56 명령·작업·기기 바인딩을 재사용한다. 호스트는 동일한 실제 호출의 응답만 `verifySettingsOnly`에 전달한다. 불명확한 결과는 재전송하지 않는다.

## 프로그램 계약

`decideSettingsOnly({turn,scope,currentSettings,drive,ask})`는 계획 함수다. `turn`의 필드는 threadId, sourceRef, utterance이다. 읽기에 사용할 때 `currentSettings`에는 verifiedByHost, threadId, deviceId, cameraSessionRevision, observedAtMs와 실제 mode·styleToken을 준다. 현재 scope에 sessionId가 있으면 이 값도 일치해야 한다. 60초를 넘긴 관찰은 상대 비교 기준으로 사용하지 않는다. 모드/스타일은 각각 선택적으로 관찰할 수 있다.

| 상태 | 소비자 처리 |
|---|---|
| SETTINGS_READY | 현재 보안 바인딩에 맞게 도구 인자를 생성했다. 한 번의 실제 전송과 native 영수증 검증을 기다린다. |
| SETTINGS_PLANNED | 지원 설정은 정했지만 현재 적용에 필요한 보안 바인딩을 확인할 수 없다. |
| SETTINGS_UNCHANGED | 확인한 현재 설정과 같아 추가 쓰기 0회다. |
| NO_SUPPORTED_CHANGE | 기기에서 변경할 항목을 확정할 수 없다. 비교 가능한 다음 단계가 없을 때도 한계를 표시한다. |
| COMPARISON_BASIS_REQUIRED | 해당 비교를 할 수 있는 최신 현재 세션의 native 값이 없다. |
| INTERPRETATION_UNAVAILABLE | 의미·제약이나 지원 설정 변환을 확정하지 못했다. 오류 코드를 반환한다. |

GPT의 해석 응답은 `action, scope, summary, allowStyleReplacement, forbiddenEffects, requests`다. 요청별 `id, axis, description, policy, exact, comparison`에 선택적으로 `degree`를 붙인다. 두 번째 응답은 `{mode,style,links}`이다. `style`은 null 또는 `{method,add,remove,intensity}`이고 `links`에는 `{id,channel,explanation}`을 넣는다. 상세 열거값은 실행 모듈에 포함하며 GPT에도 같은 목록을 공급한다. 한글 입력 어휘는 제한하지 않는다.

`verifySettingsOnly(plan,receipt,scope)`는 이 바인딩을 요구한다.

```js
const receipt = {
  verifiedByHost: true,
  tool: 'life_android_camera_settings_v2',
  toolArgs: dispatchedArgs,
  scope: confirmedNativeContext,
  result: actualNativeResult
};
```

`confirmedNativeContext`에는 같은 threadId, deviceId, cameraSessionRevision 및 확인된 경우 sessionId를 넣는다. 송신한 실제 명령 ID·task digest·기기·정규 요청문을 계획과 다시 대조한다. 여러 호출 중 부착된 응답이 다른 경우 검증 실패다. 사용자나 GPT가 합성한 식별자와 성공 JSON은 이 바인딩을 만들지 못한다.

기존 `CameraConfigGate.kt`는 같은 세션·창·task·기기에 대해 요청한 모드와 스타일의 실제 재조회 값을 각각 비교한다. legacy `CAMERA_SETTINGS_APPLIED / resultVerified:true / automaticReplayAllowed:false` 응답은 원래 검증을 유지한다. `verifiedExpected`는 내부에서 대조된 요청 필드이고, `nativeReportedValues`는 실제 외부 응답에 별도로 담긴 값만 표시한다. 확인되지 않은 노출, 색온도, 배율, 현장 위치, 셔터 상태는 결과에 포함하지 않는다.

## 접수 뒤 독립 상태 확인과 연속 설정

현재 v2 서버의 정확한 접수 응답은 `{ok:true,accepted:true,code:"CAMERA_SETTINGS_ACCEPTED",userVisibleResult:false,automaticReplayAllowed:false,protocol:"kabiseo_camera_settings_v1"}`이다. 이 여섯 필드를 바꾸거나 `resultVerified`를 덧붙이지 않는다. 호스트는 접수 뒤 `life_android_camera_goal_v1(action:"status")`를 별도로 호출하고 `V2_CAMERA_UI_STATUS`의 실제 모드·스타일을 준비기의 기대값과 대조한다. 접수 응답에 붙은 임의 readback으로 새 조회를 대신하지 않는다.

기준 및 재조회에는 같은 부모 명령·task·기기·대화 연결, 호스트 확인, 최근 조회 시각, 보이는 오른쪽 창·시작된 lifecycle·연결된 카메라가 필요하다. 현재 V2의 `actualMode`, `actualStyle` 또는 `actualStyleToken`을 상대 변경 기준으로 사용한다. 두 스타일 필드가 함께 있으면 값도 같아야 한다. 순수 설정 확인에는 사진 픽셀, frame, apply, 원격 AUTO 또는 셔터가 필요하지 않다.

스타일 변경은 같은 카메라 세션과 창을 유지해야 한다. 명시적으로 요청한 모드가 기준 모드와 달라 CameraX 연결이 바뀌는 경우에만, 같은 Activity의 정확한 다음 세대와 같은 오른쪽 창을 허용한다. JH233의 독립 상태가 `settingsPredecessorSessionId`로 직전 전체 세션 ID를 확인하고 실제 모드도 요청과 같아야 한다. 다른 Activity, 세대 건너뜀, 누락된 이전 세션 증거, 창·명령 변경은 성공이 아니다. 이 예외는 읽기 확인에만 적용하며 다음 쓰기를 허용하는 증거가 아니다.

JH233 네이티브 원장은 같은 부모 명령·task 안에서 서로 다른 정규 모드·스타일 조합을 구분한다. 앞 설정의 네이티브 독립 확인과 영수증 저장이 끝나야 다음 설정을 처리한다. 기존 JH232 중복 기록, 같은 정규 조합의 재전송, 진행 중·실패·저장 실패·미확정 상태는 계속 차단한다. `WARM30 → COOL30 → AI_AUTO/NATURAL`은 서로 다른 세 단계지만 `WARM30 → COOL30 → WARM30`의 마지막 WARM은 같은 부모 안에서 다시 허용되지 않는다.

이 변경은 임의의 긴 발화를 자동으로 여러 쓰기로 분해하는 새 API를 추가하지 않는다. 기존 호출자가 사용자의 명시적인 여러 단계를 처리할 때 각각의 실제 접수와 독립 상태를 확인한다. 다음 단계 때문에 새 BEGIN이나 다른 task digest를 발급하지 않는다. 불명확한 실행은 기존 영수증과 상태만 조회하며 자동 재전송하지 않는다. 개발 모의시험과 실제 설치·휴대폰 검증 결과를 따로 보고한다.

## 재현

```sh
node --test plugin-source/skills/jh-camera-capture-flow/tests/settings-language.test.mjs
node verification/check-language-native-settings.mjs
```

두 번째 명령은 소스 ZIP의 JH218 Java 파서를 JDK에서 구동한다. 모드·효과 최대 3개·강도의 허용 조합 9,244개, 서로 다른 전송 문장 9,199개의 예상 모드·스타일과 실제 Java 해석 결과를 대조했다. 기기 적용 증거는 별도 Secure56 실행 영수증에서 확인한다.

개발 중 현재 ChatGPT가 실제 두 해석 포트에 응답하는 세 개의 별도 설정 전용 입력도 실행했다. 이 입력에는 참조사진이 없었고 물리적인 Android 쓰기는 수행하지 않았다.

| 입력 | 실행된 변환 |
|---|---|
| “스튜디오 간판 끄기 직전의 푸른 공기는 남기되, 설탕 코팅처럼 반짝이진 않았으면 해.” | GPT가 색감과 광택 회피를 분리했다. 모드 유지, `COOL_TONE+GENTLE@30`. 반사를 제거하는 실제 광원 제어는 이 스타일로 보장할 수 없다고 표시했다. |
| “아까의 필름 숨결은 남기고 차가운 기운만 한 발 물려. 화면에서 사람 비율은 건드리지 마.” | 시험용 현재 상태 `COOL_TONE+REFINED@55`에서 독립 강도를 지정할 수 없는 한계를 표시했다. 냉색 효과만 제거하고 `REFINED@55`와 인물 모드를 유지했다. |
| “처음부터 새 사진을 만들라는 얘기가 아니고, 지금 들어오는 빛의 온도를 딱 4375K로만 고정해 줘.” | 정확한 수동 WB 고정을 분류해 `NO_SUPPORTED_CHANGE`로 종료했다. 색 필터로 대체하는 설정 요청은 생성하지 않았다. |

채도·대비·밝기는 JH218의 실제 프리셋 변환 계수와 조합 강도로 확인한다. 절대 목표는 `toneGoal`로, 직전 세션 대비 변화는 해당 축의 `comparison`으로 지시한다. GPT가 선택한 효과의 계산 결과가 요청과 반대이거나 변화를 내지 못하면, 전송 전에 다시 투영한다. 끝까지 맞지 않으면 명령을 만들지 않는다. 계산을 통과해도 이 값은 전역 스타일 반응이며 독립적인 기기 노출이나 채도 슬라이더 적용값은 아니다. 세 설정 전용 발화의 실제 포트 응답 결과는 ZIP의 `verification/setting-only-language-receipt.json`에 있다.
