# 일반 대화 입력 및 응답 검사

## 지난 행사의 개선점이 이번 준비표에 있는지 물을 때

“지난번에 음향 점검은 리허설 전에 하기로 했는데 이번 준비표에 반영됐어?”라고 하면 준비비서가 지난 회고 원문과 현재 지정한 행사 준비표를 같은 답에서 대조한다. 에비서의 확인된 기억, 지금 읽은 원본, 또는 주인님이 현재 제공한 직접 진술을 쓴다. 어느 두 행사인지 이미 알면 다시 묻지 않는다. 같은 행사에서 약속이 여러 건이고 지칭한 항목을 정할 수 없을 때만 하나를 고르게 한다. 조회 결과로 준비표나 기억을 바꾸지 않는다.

- 기존 `ordinary.route`·`ordinary.reply`의 `material.projectQuestion={view:'event_lesson',projectRef,taskRef,eventRef,previousEventRef}`를 사용한다. 현재 발화와의 binding이 일치한 `host.projectEvidence.eventLesson={projectRef,taskRef,lesson,checklist}`에 읽은 근거를 담는다.
- `lesson={eventRef,sourceRef,scopeRef,status,action,before?}`는 지정한 이전 행사의 현행 회고 한 건이다. 본인이 해당 행동을 명시적으로 채택했을 때 `owner_confirmed`, 철회·대체됐을 때 `withdrawn`·`superseded`를 쓴다. AI 제안·전달·단순 호감은 확정으로 두지 않는다. `action`과 선택적인 `before`는 각각 `{key,label}`이다. 작업과 순서 조건을 모두 읽어야 한다. ‘리허설 전에 음향 점검’에서 작업은 ‘음향 점검’, 기준 작업은 ‘리허설’이다. 조건을 해석하지 못하면 그 교훈을 `owner_confirmed`로 전달하지 않는다.
- `checklist={eventRef,sourceRef,scopeRef,status:'current',complete,items}`는 이번 행사의 현재 원본이다. 두 `scopeRef`에는 교훈이 적용되는 행사 종류·장비·역할 등 원문에서 확인한 적용 조건을 연결한다. 행사 이름이 비슷하다는 이유로 조건을 맞추지 않는다. 자료가 서로 다르면 다른 범위로 표시하고 조건이 불명이면 비워 둔다.
- 항목별로 기존 준비표의 `id,status,dependencies,waiverRef?`와 실제 작업을 식별하는 `actionKey`를 전달한다. `dependencies`는 해당 작업보다 먼저 할 항목의 ID 목록이다. 같은 작업의 다른 표현은 대상·행동·조건이 일치할 때만 같은 키를 쓴다. 선후가 명시된 일정도 그 관계를 사용할 수 있다. 문서에 나열한 순서만으로 선행 관계를 만들지 않는다. 최신 준비표의 전체 항목을 읽어 미분류 행의 관련 가능성까지 해소한 경우에만 `complete:true`다. 일부만 읽어도 확인된 포함 근거는 답할 수 있다. 현재 생략 결정은 기존 `waived` 상태와 사용자 원본 `waiverRef`를 함께 사용한다.
- 답에는 `plan.projectReview.text`의 반영·누락·순서·미확인 결과를 사용한다. 실행기가 없는 일반 대화에서도 같은 근거와 기준을 적용한다. 준비표에 기재된 사실만으로 현장 작업까지 마쳤다고 답하지 않는다.

## 행사 공지 두 건의 시각이 다를 때

“어떤 공지에는 11시, 다른 공지에는 12시인데 몇 시에 모여?”라면 같은 행사의 집합 또는 시작 시각 한 항목을 고른다. 두 공지에서 어느 행사·항목인지 불명확하면 필요한 것 하나를 확인한다. 일정 변경이나 참석자에게 발송을 요청한 것으로 취급하지 않는다.

기존 `ordinary.route`·`ordinary.reply`의 `material.projectQuestion={view:'event_notices',projectRef,taskRef,eventRef,field,noticeRefs}`를 사용한다. `field`는 집합 `gather_at` 또는 시작 `start_at`, `noticeRefs`는 사용자 지정 순서의 서로 다른 두 원문 위치다. 같은 요청에 정확히 연결한 `host.projectEvidence.eventNotices`는 `{projectRef,taskRef,eventRef,field,organizerRef,notices}`다. 주최 측이나 해당 항목의 공식 발행 담당자를 출처로 확인한 경우만 `organizerRef`를 채운다.

각 공지에 같은 범위의 네 필드와 `{sourceRef,originRef,kind,issuerRef,valueAt}`를 넣는다. `sourceRef`는 읽은 자료 위치, `originRef`는 발행 원본의 식별자다. `kind`는 주최 측 원문을 읽었을 때 `issuer_original`, 전달본일 때 `forward`다. 원본을 직접 추적한 전달본만 `originVerified:true`로 둔다. 날짜·시각·시간대가 원본에서 확인돼야 `valueAt`을 채운다. 집합과 시작을 같은 시각으로 유추하지 않는다. 철회가 확인된 문서는 `withdrawn:true`로 표시한다.

정정 공지의 발행자가 같은 항목에 대해 어느 공지의 무엇을 바꿨는지 명시한 경우에만 `correction:{targetOriginRef,field,previousValueAt}`을 담는다. 읽은 시점이나 전달 순서로 정정 관계를 만들지 않는다. 두 시각이 다르고 이 관계가 없으면 두 값을 제시하고 최종 공지를 확인할 일 한 가지를 남긴다. 원문을 더 찾을 권한이 없으면 제한된 범위 그대로 답한다.

## 여행 예산과 이동 여유를 함께 비교할 때

“같은 날 둘이 가는 두 여행안 중 예산과 이동 시간이 둘 다 맞는 건?”에는 준비비서가 예산과 모든 필수 이동 구간을 함께 확인한다. 사용자가 이미 후보를 좁혔으면 그 안에서만 고른다. 예산만 묻거나 특정 두 일정 사이의 이동만 묻는 요청은 각각의 기존 계산을 사용한다.

`projectQuestion={view:'trip_options',projectRef,taskRef,scopeRef,optionRefs}`의 후보 ID는 원 견적의 `quoteRef`다. 실제 일반 대화의 `ordinary.route` 및 `ordinary.reply`에 이 질문을 넣고, 같은 요청의 `host.projectEvidence={binding,tripOptions:{scope,cap,readAt,quotes,itineraries}}`를 사용한다. 사용자가 확정한 여행 구간과 일행을 `scope={projectRef,taskRef,scopeRef,status:'current_owner_confirmed',sourceRef,startDate,throughDate,partySize,timeZone}`로 연결한다. 날짜는 사용자가 합의한 여행지 현지 날짜(YYYY-MM-DD)다. 원본의 시각과 오프셋을 확인하고, 명시된 여행지 기준 시간대(예: Asia/Tokyo)로 날짜를 대조한다. 여행지가 불명확하면 시간대를 임의 설정하지 않는다. 같은 세 ID와 날짜 범위·인원에 결합된 원화 상한 `cap` 및 전체 견적 `quotes`에 아래 예산 비교의 현행성·필수비용 기준을 그대로 적용한다.

- `itineraries[]`는 같은 ID·날짜·인원 및 `quoteRef,sourceRef,status:'current',complete:true,events,transfers`를 갖는다. 같은 안의 현행 전체 일정 원본에서 순서대로 읽은 필수 일정 전체와 그 사이 이동 전부가 있어야 complete다. 일부 일정만 제공된 경우나 장소·시각이 불일치하면 확정하지 않는다.
- `events[]`에는 해당 견적의 `quoteRef`, 해당 안의 `eventRef,status:'current',sourceRef`를 두고 첫 일정의 종료·출구부터 마지막 일정의 시작·입구까지 원문 시각과 장소를 넣는다. 중간 일정에는 시작과 종료가 모두 필요하다. `transfers[]`는 연속 일정마다 `{quoteRef,firstRef,nextRef,mode,route,preparation}` 한 건이다. 경로와 준비 시간 형식은 아래 이동 여유 계산과 같다. 여러 안에서 같은 장소를 사용하더라도 한 안의 인원·표·이동 자료를 다른 안에 대입하지 않는다.
- 모든 구간에서 느리게 이동해도 여유가 양수이고 전체 견적이 예산 이하인 안만 추천한다. 대화에서 사용자가 지정한 우선순위가 있으면 그에 맞는 후보로 범위를 먼저 좁힌다. 별도 우선순위가 없으면 총액이 낮은 안, 동가일 때는 가장 빠듯한 구간의 여유가 큰 안, 그것도 같으면 요청 순서로 한 건을 고른다. 해당 안의 남은 예산과 가장 빠듯한 구간의 보수적 여유를 표시한다. 원본이 부족한 경우와 알려진 조건 충돌을 구분하며 예약·캘린더·목표를 수정하지 않는다.

### 여행안의 세 조건 비교

“예산 안에 들고 늦지 않으면서 한 번에 15분 넘게 걷지 않는 안이 뭐야?”에는 같은 여행안 비교에서 세 조건을 함께 적용한다. 사용자가 이번 발화에서 지정한 분 단위 상한은 `projectQuestion.walkingLimit`에 정수로 넣는다. “내가 정한 도보 상한도 적용해줘”라면 `'confirmed'`를 쓴다. 도보 조건을 요청하지 않으면 이 필드를 생략한다.

- `tripOptions.walkingLimit`에 같은 여행·업무·범위·날짜·인원·시간대의 확정 기준을 전달한다. 현재 사용자가 정한 `minutes`, 그 근거 `sourceRef`, `status:'current_owner_confirmed'`, `basis:'maximum_continuous_walk_minutes'`가 필요하다. 현재 발화에 숫자가 있으면 해당 발화를 읽어 바인딩한다. 사용자의 나이·건강 정보로 상한을 추정하지 않는다.
- 각 일정에 `itineraries[i].walking`을 연결한다. 같은 세 ID·여행 조건·`quoteRef`와 `itinerarySourceRef`(같은 판의 일정 원본), `transferSourceRefs`(필수 이동 원본의 순서 있는 전체 배열), 도보 원본의 `sourceRef, status:'current', checkedAt, validThrough?, complete, legs`를 사용한다. 유효기한이 없으면 도보 원본을 이번 `readAt`에 직접 읽어야 한다. 차량 전후·시설 내부 등 전체 도보 구간을 원문 순서대로 넣고 자료가 없으면 `unknown`이나 `complete:false`를 쓴다.
- 아래 연속 도보 비교의 구간·휴식 기준으로 최장을 평가한다. 불확실한 자료로도 연속 도보 최소 시간이 상한을 넘으면 초과, 최대가 상한을 넘을 수 있으면 미확인이다. 두 조건 중 어느 하나라도 해당하면 추천에서 제외한다. 예를 들어 8분·9분을 이어 걷는 안은 15분 상한을 초과하고, 8분 후 실제 휴식을 거쳐 12분 걷는 안은 상한 안이다. 세 조건을 충족한 안끼리는 기존 총액·이동 여유·요청 순서를 따른다.

### 맞는 여행안이 없을 때

“맞는 안이 없으면 뭐가 걸려?”는 같은 후보 목록·판·예산·이동 조건과 사용자가 지정한 연속 도보 상한으로 `trip_options`를 다시 읽는다. 적격 후보가 없으면 원 견적 총액, 모든 필수 구간의 이동·준비, 요청한 도보 범위를 개별 대조한다. 다른 조건이 전부 맞고 위반 하나만 원본으로 확인된 후보 중 사용자가 제시한 순서상 첫 안에서 그 초과액·도보 초과분·부족한 이동 구간과 시간을 안내한다. 이동 부족은 가장 빠른 예상에서도 부족한 시간을 기준으로 한다. 서로 다른 단위의 손실을 점수로 환산하거나 기준을 자동 변경하지 않는다. 경계 범위, 미확인 원본이나 복수 위반은 한 가지 걸림돌로 단정하지 않는다. 해당 후보의 자료 확인이 더 필요하면 기존 조건별 결과를 표시한다.

### 여행 예산만 바꾸어 비교할 때

“다른 조건은 두고 예산만 105만 원으로 바꾸면 어떤 안이 새로 들어와?”는 이번 발화에서 금액과 원화 단위가 확실할 때 `trip_options` 질문에 `scenarioBudgetWon:1050000`을 추가한다. 예산을 낮추거나 같은 금액으로 비교할 때도 같은 경로를 쓴다. 기존 승인 예산과 후보는 제자리에 두고 같은 현재 견적에 두 금액을 적용한다. 예산의 영구 변경, 예약, 결제를 실행하지 않는다.

현재 대화에서 직전에 실제로 비교한 여행안의 식별자·순서, 인원·기간·시간대, 원화 예산과 도보 조건을 읽는다. 이전 답의 `comparisonContext`를 현재 요청 근거 `tripOptions.previousComparison`에 전달하고, 현재 발화는 새 `binding.sourceRef`로 결합한다. 이전에 적용한 도보 조건은 사용자가 이번에 되풀이하지 않아도 유지한다. 예전 형식의 대화라도 이전 질문과 당시 원본에서 같은 필드를 확인할 수 있을 때만 복구한다. 후보·예산·조건이나 이전 대화를 특정할 수 없으면 확인이 필요한 점 하나를 안내한다.

새로 적격인 안에는 총액과 새 예산의 여유를 붙인다. 원래도 맞았던 안, 낮춘 예산에서 빠지는 안, 자료가 부족한 안은 따로 표시한다. 가격만 바뀌거나 하나의 조건만 맞는 안을 예산 변경 효과로 단정하지 않는다.

## 두 일정 사이 이동할 시간이 있는지 물을 때

“행사가 끝나고 다음 모임에 제시간에 갈 수 있어?”는 준비비서가 맡는다. 사용자가 지정한 두 일정의 유효한 종료 시각, 다음 일정의 시작 또는 반드시 도착해야 할 시각, 실제 출구·입구와 이동수단을 먼저 맞춘다. 종료·집합·공연 시작을 서로 바꾸지 않는다. 현재 일정표와 경로가 있으면 다시 묻지 않는다. 모르는 값은 계산이 달라지는 것 한 가지만 밝혀도 된다.

`ordinary.route`와 `ordinary.reply`에 `material.projectQuestion={view:'transfer_margin', projectRef, taskRef, firstRef, nextRef, mode}`를 준다. `mode`는 확인된 walk, drive, transit, taxi, cycle, mixed, same_site 중 하나이며 미정이면 null이다. 정확히 같은 요청의 `host.projectEvidence.transferReview`에 아래 원본을 넣는다. 스크립트 없이 처리하는 호스트도 같은 순서로 계산한다.

| 항목 | 읽은 원본에서 담을 내용 |
|---|---|
| 일정 | `{projectRef,taskRef,first,next}`. 두 일정 각각에 `eventRef,status:'current',sourceRef`와 앞 일정의 `endAt,exitRef`, 다음 일정의 `startAt,entranceRef`를 준다. 시각은 원문에서 확인한 날짜와 UTC 오프셋을 포함한다. 충돌·철회·잠정일 때는 current를 부여하지 않는다. |
| 이동 | `route={fromRef,toRef,mode,status:'current',sourceRef,validFrom,validThrough,complete,minMinutes,maxMinutes}`. 해당 출발 시점에 적용할 수 있는 구간과 분 단위 양 끝값을 준비한다. 사용자 진술이 이번 이동에 한정되면 그 출발 시각을 양 끝에 넣을 수 있다. 출구에서 입구까지 걸음·필요한 대기·환승을 포함한 경우에만 complete다. 두 장소의 건물명이 같다는 이유로 0분을 넣지 않는다. |
| 준비 | 요청자가 확정한 준비 시간만 `preparation={kind:'confirmed',sourceRef,beforeDepartureMinutes,beforeNextMinutes}`에 배정한다. 해당하지 않는 쪽은 0이다. 출발 전 준비와 다음 일정 직전 준비를 이동에 중복 합산하지 않는다. 준비 시간을 언급하지 않았으면 `{kind:'none_specified'}`, 필요한 시간이 미정이면 `{kind:'unknown'}`이다. |

두 시각이 겹치면 겹치는 분 수부터 답한다. 비교할 수 있으면 이동·준비를 포함해 남거나 모자라는 범위를 말한다. 예상 범위가 경계에 걸치면 가장 빠를 때와 느릴 때를 함께 적는다. 선택한 일정·경로·예약을 바꾸거나 실제 도착을 보장하지 않는다.

## 한 번에 걷는 시간으로 두 여행안 고르기

“한 번에 15분 넘게 걷지 않기로 했는데, A안과 B안 중 어느 쪽이 맞아?”에는 이번 여행에 직접 확정한 연속 도보 시간 상한과 두 일정의 원본을 적용한다. ‘많이 걷기 싫다’는 선호에서 분 수를 추정하지 않는다. 하루 총 도보, 이동 총시간과 구분한다. 일정표의 도보 시간을 기준으로 응답한다.

`ordinary.route`·`ordinary.reply`에 `material.projectQuestion={view:'walking_limit',projectRef,taskRef,scopeRef,routeRefs:[a,b]}`를 준다. 요청 시점·방·업무에 결합된 `host.projectEvidence={binding:ordinaryBinding(input),walkingReview:{limit,routes}}`를 사용한다. `scopeRef`는 같은 여행 대상·날짜·인원의 현재 일정을 가리킨다. `limit`과 각 일정은 `projectRef, taskRef, scopeRef, sourceRef`를 포함한다.

- `limit`은 원본이 있는 최신 사용자 확정값 `{status:'current_owner_confirmed',basis:'maximum_continuous_walk_minutes',minutes}`다. 취소·충돌하거나 의료적 판단에서 임의로 설정한 값은 사용하지 않는다.
- 현재 일정을 읽고 `{routeRef,label,status:'current',complete,legs}`로 전달한다. 한 안에 서로 충돌하는 현행 원본이 있으면 단일안으로 합치지 않는다. 순서대로 확인한 도보 구간은 `{kind:'walk',minMinutes,maxMinutes}`로 전달한다. 단일 소요시간은 두 값이 같다. 열린 상한은 `maxMinutes:null`이다. 원본에 적힌 차량 탑승이나 실제로 쉬는 구간만 `seated_ride`·`rest_break`로 구분한다. 길 이름이나 장소가 바뀐 지점은 휴식이 아니다.
- 모든 빈 구간·불명확한 연결은 해당 위치에 `{kind:'unknown'}`을 넣고 `complete:false`로 표시한다. 읽은 일정 전체가 모든 필수 도보 구간과 연결을 포함할 때만 `complete:true`다. 원본이 없는 시간, 차량 승하차 전후 도보, 느린 걸음의 소요시간을 만들어 넣지 않는다. 범위가 상한에 걸치면 미확인, 이미 확인한 연속 구간 하나만으로 상한을 넘으면 초과다. 선택은 도보 조건에 한정되며 별도의 제약·예산·예약 상태를 변경하지 않는다.

## 행사 예산에서 추가로 쓸 수 있는 금액

“이미 낸 돈과 앞으로 꼭 낼 돈을 빼면 행사비를 얼마 더 쓸 수 있어?”는 준비비서가 같은 행사의 비용 자료를 읽고 통비서와 합산한다. 현재 대화에서 사용자가 전체 내역을 명시한 경우 그 자료도 쓸 수 있다. 서버·캘린더·은행 등 새 연결은 만들지 않는다.

호스트는 `projectQuestion`에 `{view:"remaining_budget", projectRef, taskRef, scopeRef}`를 지정한다. 이번 요청과 일치하는 `projectEvidence.binding`에 연결한 `budgetLedger`에는 기존 `goal_budget`의 확정 예산 `cap`과 확인한 `ledger`를 넣는다. 행사, 기관, 예산 항목 또는 기준이 다른 내역은 합치지 않는다.

| 자료 | 원본에서 채울 값 |
|---|---|
| 장부 | 예산과 같은 `projectRef, taskRef, scopeRef, currency:"KRW", basis:"whole_project_total"`, 읽은 `sourceRef`, 최신 자료 `status:"current"`, `contracts, entries`. 계약에 포함된 세금·수수료 등 필수 비용과 이미 낸 돈, 앞으로 낼 의무 전부를 대조한 경우에만 `complete:true`다. 빈 목록은 해당 항목이 없다고 확인했을 때만 쓴다. |
| 계약 또는 확정 약정 | 항목마다 같은 `scopeRef, currency`와 `id, sourceRef, amount, status:"final_terms"`를 준다. amount는 지급한 예약금과 잔금을 합친 현재 계약 총액이다. 원 거래·주문·계약의 고유 번호를 재사용한다. 미체결 견적은 약정에 넣지 않는다. 취소됐다면 남은 위약금 등을 포함한 최종 정산액이 확인돼야 한다. |
| 실제 지급 또는 환불 | 항목마다 같은 `scopeRef, currency`와 `id, sourceRef, amount, status:"posted", kind:"payment" 또는 "refund", contractId`를 준다. 계약에 연결되는 예약금·중도금·잔금은 같은 contractId, 별도 지출로 확인된 건은 null이다. 환불에는 실제 돌려받은 원 결제의 `paymentId`도 준다. 같은 지급을 영수증과 계약서에서 각각 본 경우 동일한 거래 ID를 쓴다. 한 거래인지 불명확하거나 취소·환불이 처리 중이면 `complete:false`로 둔다. 추정으로 지출에 넣지 않는다. |

총 실제 지출은 확인한 지급액에서 실제 환불액을 뺀 값이다. 계약별 미지급액은 현재 확정 총액에서 그 계약의 순지급액을 뺀 금액 중 0원 이상만 취한다. 남은 예산은 예산 상한에서 실제 지출과 모든 미지급액을 각각 한 번 차감한다. 예산을 넘겼으면 초과액을 표시한다. 장부 일부만 읽을 수 있으면 남은 금액을 단정하지 않는다.

## 승인한 예산 안에서 제안 비교

“오사카 여행, 이 안이면 내가 정한 예산 안에 들어?”나 “행사 제안이 예산을 넘으면 같은 조건의 다른 안을 보여줘”는 기존 프로젝트의 예산 점검이다. 요청과 비용 비교의 범위가 명확하면 같은 업무의 최근 사용자 확정 상한과 지정 견적 원본을 읽는다. 포함 항목, 인원, 일정, 필수 조건이 같은 현재 견적만 후보에 둔다. 기한이 지났거나 대체된 견적을 현재 가격으로 채택하지 않는다. 새 견적을 받기 위한 연락·예약·결제·예산 변경은 이 조회에서 수행하지 않는다. 사용자가 한도를 고쳐 달라고 명시하면 기존 변경 경로를 따른다.

`ordinary.route`·`ordinary.reply`에서 `material.projectQuestion={view:'goal_budget',projectRef,taskRef,scopeRef,quoteRef}`를 사용한다. 현재 대화·발화·대상과 결합된 `host.projectEvidence={binding:ordinaryBinding(input),budgetReview:{readAt,cap,quotes}}`를 전달한다. 원본을 실제로 읽어야 하며 답변 초안·예시·다른 프로젝트의 숫자를 증빙으로 쓰지 않는다.

- `cap`은 원본으로 확인된 최신 사용자 확정 상한이다. `{projectRef,taskRef,scopeRef,currency:'KRW',basis:'whole_project_total',amount,sourceRef,status:'current_owner_confirmed'}`다. `scopeRef`는 확인한 인원·일정·지출 범위·필수 조건을 함께 가리킨다. 취소·철회된 목표나 상충하는 상한을 현재값으로 보내지 않는다.
- `quotes[]`의 행은 같은 프로젝트·업무·범위·통화·금액 기준 및 출처와 `{quoteRef,label,amount,totalIncludesRequiredCosts,meetsRequirements,checkedAt,validThrough?}`를 갖는다. 원문에서 필수 비용과 조건이 모두 확인된 경우에만 두 확인값을 true로 설정한다. 1인당·1박당 금액이나 항공료만 있는 부분합을 총액에 넣지 않는다. 날짜는 시간대가 포함된 ISO 일시다. 판매처 유효기한이 없으면 그 원본을 현재 가격으로 직접 읽은 시점이 `readAt`과 일치해야 한다. 저장된 견적의 날짜를 현재로 덮어쓰지 않는다.
- 상한 초과 시 초과액과, 읽은 후보 중 조건을 충족하는 최저 총액의 대안 한 건을 표시한다. 비교 가능한 후보가 없으면 현재 확인한 범위를 알린다. 환산, 자동 예산 인상, 상시 감시는 수행하지 않는다.

## 맡긴 고객지원 문의를 다시 물을 때

“그 고객지원 문의 어떻게 됐어?”에는 같은 계정의 지정 스레드 한 건만 읽는다. 같은 건이 무엇인지 이미 특정됐으면 입력을 다시 요구하지 않는다. 접수번호나 제목이 비슷한 다른 건을 합치지 않는다. 현재 계정 또는 스레드를 특정할 수 없을 때만 어느 문의인지 묻는다. 조회 요청은 재발송·알림 등록·자동 감시를 시작하지 않는다.

기존 프로젝트 조회에 `material.projectQuestion={view:'support_thread',projectRef,taskRef,accountRef,threadRef}`를 전달한다. 실제로 읽은 스레드의 자료는 현재 요청에 바인딩한 `host.projectEvidence={binding:ordinaryBinding(input),supportThread}`로 제공한다. `supportThread`는 `{accountRef,threadRef,headRef,readAt,messages}`다. headRef는 해당 계정에서 읽은 최신 원본 메시지 ID이고, readAt은 조회 시점 UTC다. 읽기 도구에서 최신 메시지까지 포함했음을 알 수 없으면 상태 미확인으로 둔다. 현재 답변 초안이나 과거 인계문에서 읽기 결과를 구성하지 않는다.

메시지는 읽기 도구가 제공한 시간순으로 전달한다. 각 항목에는 `{threadRef,sourceRef,at,author,kind,excerpt?}`를 넣는다. at은 원본 UTC 시각이다. 발신자·수신 방향·스레드 원본으로 작성자가 본인(owner), 지원팀(support), 자동 시스템(automatic)인지 구분한다. 분류는 현재 작성자가 직접 한 말에 한정한다. 인용된 과거 메일·서명·초안은 제외한다. excerpt에는 최신 수신 원문에서 짧은 한 구절만 담고 연락처·인증값·개인정보는 싣지 않는다.

“그 뒤에 달라진 점만”, “지난번 이후 새 답이 왔어?”처럼 변화를 묻는 경우 같은 질문에 `comparison:'since_last_read'`를 더한다. 현재 대화에서 같은 문의를 마지막으로 실제 조회해 답한 이전 차례의 `ordinary.reply.supportRead`가 있으면 호스트가 `projectEvidence.previousSupportRead`에 넣는다. 조회 기록에는 대화와 문의의 식별값, 당시 마지막 메시지의 ID·시각, 조회 시각만 들어간다. 원문 내용은 따로 저장하지 않는다. 사용자가 적은 식별값, 답변 문장, 발송 초안이나 경로 계획 결과를 이전 조회 기록으로 쓰지 않는다.

새 메시지가 있으면 이전 메시지까지 포함해 원문을 읽는다. 지정 문의 전체를 끝까지 읽은 경우에만 `supportThread.historyComplete=true`로 두고, 지난 메시지부터 최신 원문까지 연속으로 읽은 경우에는 `supportThread.completeAfterRef`에 그 시작 ID를 둔다. 원래 순서로 새 메시지 수와 최근 세 건까지 알려준다. 마지막 새 회신에 할 일이 있을 때만 다음 행동을 한 건 덧붙인다. 마지막 원문이 같으면 변화 없음 한 문장으로 끝낸다. 이전 조회 기록이 없으면 이번 원문을 다음 비교의 기준으로 삼을 수 있다. 중간 원문이 누락되거나 다른 문의의 기록이면 비교를 보류하고 기존 기준을 유지한다. 조회 기록을 되읽을 수 없는 대화에서는 지난번 확인 여부를 추측하거나 사용자에게 별도 기록을 요구하지 않는다.

| 원문으로 확인한 사실 | kind |
|---|---|
| 본인이 문의를 발송 / 같은 문의에 추가 내용 발송 | submitted / owner_followup |
| 자동 접수 통지 / 지원 담당자의 직접 접수 통지 | acknowledged / agent_receipt |
| 지원팀 회신 / 추가 자료 요청 / 종결 안내 | responded / needs_information / provider_closed |
| 본인이 원래 문제가 해결됐다고 확인 / 문제가 계속된다고 다시 보냄 | owner_resolved / owner_reopened |

읽은 마지막 원문에서 위 사실을 판단할 수 없으면 kind를 unknown으로 둔다. 자동 수신 메일을 담당자 답변으로 분류하지 않는다. 지원팀의 “해결했습니다”는 고객 종결 안내로 기록하며, 본인이 결과를 확인한 경우만 owner_resolved로 표시한다. `ordinary.route`의 `plan.projectReview.text`를 첫 답에 쓰고 기존 `ordinary.reply` 경로로 반환한다. 실행기가 없는 대화에서도 현재 메시지에 실제로 제공된 원본과 확인 가능한 범위만 같은 방식으로 요약한다.

## 기존 프로젝트의 상태를 물을 때

기존 작업에서 무엇이 끝났고 어떤 조건에서 가능한지에 따라 답이 달라지면 첫 답 전에 인계비서와 대조한다. 상태·이유·방법·비교 질문과 “다른 방에서 들은 답과 다르다”는 지적을 포함한다. 일반 원리만 묻는 질문이나 독립된 새 업무는 평소대로 처리한다.

1. 이번 질문의 작업·대상·실행 환경·버전을 특정한다. 사용자가 지정한 자료나 방을 우선한다. 현재 대화에서 확인한 근거가 같은 항목·조건에 그대로 유효하면 재사용한다. 더 필요할 때만 현재 접근 권한 안에서 해당 작업의 최신 인계장·실행 결과와 후속 정정을 읽는다. 원문을 읽지 못한 인계는 인계문이 전하는 결과로 표시한다.
2. 같은 항목은 가장 최근 사용자 정정을 반영한다. 사용자가 보고한 상태와 서비스가 확인해 준 동작은 각각 출처를 붙인다. 예를 들어 일반 Gemini 앱, 관리형 Remote Agents, PC의 Remote Control은 환경이 다르다. PC 설치·도구 목록 조회·OAuth 인증·실제 도구 호출·재부팅 후 복구는 각 단계의 근거로만 판단한다. 동일 조건에서 이미 완료한 설치나 검사는 되풀이하지 않는다.
3. 환경이나 확인 시점이 달라 생긴 차이면 무엇이 서로 다른지 먼저 답한다. 같은 조건의 근거가 충돌하거나 조회할 수 없으면 확인한 부분과 미확인 항목을 나눠 답한다. 메뉴를 못 찾았다는 보고만으로 모든 계정이 미지원이라고 단정하지 않는다. 자료가 없으면 원문 조회나 실행 성공을 주장하지 않는다.

호스트는 자연어를 해석할 때 위 조건에 해당하는 모든 `ordinary.route` 입력에 `material.projectQuestion={projectRef,taskRef,checks}`를 넣는다. 각 `checks` 항목은 `{environment,version,step,label}`로 묻는 환경·판·단계와 표시할 이름을 구별한다. 판을 모르면 `version:null`로 둔다. 이름이 겹치는 항목은 결과에도 환경·판·단계가 표시된다. 자료가 없어도 질문의 이 필드는 유지한다.

접근 가능한 원본에서 실제로 읽은 결과만 호스트 인수 `host.projectEvidence={binding:ordinaryBinding(input),records}`로 전달한다. 각 항목은 `projectRef,taskRef,environment,version,step,order,basis,status,sourceRef`와 필요한 경우 `detail`을 담는다. `order`에는 원 관찰이나 정정의 선후를 넣는다. 인계문을 나중에 복사해도 원 관찰 순서는 그대로다. `basis`에는 실행 결과(execution), 인계문(handoff), 사용자 진술·정정(user)을 구별하고 `status`에는 confirmed, unsupported, unknown 중 근거가 뒷받침하는 상태만 넣는다. 실행 결과처럼 적힌 과거 답변을 실행 증거로 올리지 않는다. 호스트가 조회하지 못했으면 `projectEvidence`를 생략한다. 사용자 요청이나 답변 초안에서 호스트 관찰값을 복사하지 않는다.

이유나 방법을 물으면 호스트가 읽은 원본의 설명 또는 다음 확인 방법을 `projectEvidence.guidance`에 선택적으로 담는다. 각 항목은 `{kind,role,text,evidenceRefs,environment,version,step}`이다. 대상 단계에서 채택된 원본 참조를 포함하고, 나머지 참조도 현재 채택된 근거 안에 있어야 한다. 설명은 `explanation`, 미확인 단계의 다음 확인 방법은 `next_check`로 지정한다. 주담당은 `plan.projectReview.text`를 본문에 사용하고 반환된 `guidance`는 지정된 역할의 본문에 넣어, 같은 입력과 호스트 관찰로 `ordinary.reply`를 검사한다.

CLI에서는 `node skills/jh-assistant-hub/scripts/cli.mjs --project-handoff`로 조회용 `ordinary.route` 또는 `ordinary.reply` 요청 한 건을 표준 입력에 전달한다. 호스트는 파일 디스크립터 3으로 `{"projectEvidence":…}`를 별도로 제공하며 조회 근거가 없으면 `{}`를 제공한다. 실행기 연결이 없는 대화에서도 같은 근거 범위로 부분 답변을 작성하며 자동 검사를 통과했다고 표시하지 않는다.

## 첫 답 전 메타인지와 동료 회신 반영

일반 업무에서는 현재 요청을 해석하는 호스트가 자료의 시점·출처, 실제 접근 권한, 꼭 필요한 동료를 먼저 확인한다. 같은 `route` 또는 `ordinary.route` 입력에 `selfCheck`를 붙인다. 단순 첨부·영상 안내나 선택 대기 중인 비서는 사실 확인이 필요한 동료와 구분한다. 정책 판단은 담당을 다시 배정하거나 도구를 실행하지 않는다.

- `selfCheck`는 이번 입력의 `threadId, sourceRef, targetRef, revision`과 현재 작업의 `taskId, conditionRevision`에 연결한다. 자료 상태는 `sourceState`(sufficient, missing, stale, conflicting, unobserved), 권한은 `access`(allowed, denied, unknown), 확인 수단 유무는 `canVerify`로 보낸다. `evidenceRefs`와 `requiredPeers`에는 원본 참조와 기존 경로의 필수 동료만 넣는다. 자료의 유효기한을 검사하면 확인 시각 `asOf`와 `validUntil`도 함께 보낸다. 이전 형식의 업무는 기존 입력으로 읽을 수 있다.
- `plan.metacognition.action`이 `answer`면 확보한 자료로 답하고, `ask_peer`면 기존 동료 호출 경로를 사용한다. 실제 도구 호출 직전 `peerRequestBinding(plan)`을 보관한다. 동료에게 맡긴 질문, 대상이나 조건이 바뀌면 새 자료 판을 사용한다. `verify`면 필요한 원본을 확인하고, `hold`면 중지·권한·해제 조건을 지킨다.
- 동료가 회신하면 호스트가 원 SDK 패킷을 당시 바인딩·발신·수신과 함께 `host.peerObservations`에 보관한다. 역할 판독 반환에는 최초 요청의 `expectedRequestRef`를, 별도 읽기가 필요하면 실제로 관찰한 `observedPeerRead`도 넣는다. 후보 답이나 사용자 메시지의 번호를 호스트 원본으로 사용하지 않는다. 업무에서 사용할 특정 값이나 구절을 호스트가 확인했다면 같은 기록의 `observedFact`에 그 원문을 담는다.
- `ordinary.reply`의 `response.selfCheckResult`에는 `action, statement, facts`를 넣는다. 각 `facts` 항목의 `actor, replyRef, excerpt`는 동료의 실제 회신 및 주담당 문단에 함께 나타나는 사실을 가리킨다. `verify`·`hold`일 때는 `metacognitiveNotice(plan, decision)`이 돌려준 미확정·보류 문구와 확인된 사실만 주담당 본문에 쓴다. 사용자 중지나 근거 정정 뒤에는 이전 판단을 다시 붙이지 않는다. `ordinary.readback`은 같은 요청에 대해 실제로 읽은 화면을 비교한다.
- 전후 판단과 사용한 회신번호는 `preSend.trace.before/after/usedReplyRefs`에 있다. 접근이 허용된 기존 업무 원장에 기록할 때는 `observeMetacognition` 또는 기존 학습 CLI의 `observe`를 사용한다. 최초 판단에 작업 ID가 아직 없으면 기존 START를 저장한 뒤 같은 소유자의 업무 원장을 다시 읽는다. `observe`에 `startBinding:{taskStore,event}`를 함께 전달하면 START의 지문·대화·원본·담당·조건판이 일치할 때 최초 판단도 같은 작업으로 연결된다. START 확인 전에는 업무를 새로 만들지 않는다. 합성·운영·미관찰 범위와 정정 이력을 구분하고, 호출 수·비용·지연은 실측이 있을 때만 기록한다. 표시 확인이나 시험 통과만으로 실제 개선 효과를 기록하지 않는다.

## 동료 입력 사전 판정

`workInput`을 보내는 호스트는 이번 대화에서 실제 제공된 `jh_ask_peer` 정의를 `openPeerTurn({threadId,turnId,askPeer,activePeerTool})`의 `activePeerTool`로 전달한다. 서버의 최신 `tools/list`, 이 패키지의 계약 파일, 시험 fixture를 현재 대화의 도구 정의 대신 사용하지 않는다. `peer-capabilities.mjs`는 실제 정의의 수신자·자료 분기·전체 전송 인수를 검사한다. 현재 구현한 Draft-07 부분집합 밖의 조건, 해소되지 않는 참조, 불완전한 정의는 지원 여부 미확인으로 둔다.

이 문서의 모든 구형 질문 마커는 확인된 구형 입력 세대에 기존 구현 경로가 있고, **질문·회신번호 요청·개행·마커·이스케이프된 JSON을 전부 합친 question이 2,200 Unicode codepoint 이하**일 때만 사용한다. 한글과 이모지를 같은 codepoint 기준으로 센다. 일부 자료의 누락·요약·자동 분할로 제한을 맞추지 않는다. 구조화된 자료를 받을 수 있으면 전체 `workInput`을 유지한다. 구형 경로도 기존의 정확한 역할별 마커만 사용하며 다른 업무를 운반하는 범용 명령은 추가하지 않는다.

| 사전 판정 | 처리 |
| --- | --- |
| `supported_typed` | 현재 도구 규격으로 전체 `workInput`과 실제 인수 전체를 검증한 뒤 전송 |
| `supported_legacy` | 확인된 구형 세대에서 해당 역할의 기존 마커에 전체 입력을 넣고 총 길이와 실제 인수를 검증한 뒤 전송 |
| `blocked_schema_stale` | 현재 정의에 수신자 또는 사용 가능한 기존 입력 경로가 없음. 전송 보류 |
| `blocked_schema_inconclusive` | 도구 정의·분기·참조·검증 조건을 확인할 수 없음. 규격을 추측하지 않고 전송 보류 |
| `blocked_legacy_payload_limit` | 전체 구형 question이 2,200 codepoint를 넘음. 원문을 유지하고 전송 보류 |
| `blocked_question_limit` | 구조화 경로나 평문 경로에서도 question 자체가 상한을 넘음. 전송 보류 |
| `blocked_input_invalid` | 확인된 규격에 입력값 또는 실제 전송 인수가 맞지 않음. 다른 경로로 재시도하지 않고 입력 문제 표시 |

차단은 `code='PEER_PREFLIGHT_BLOCKED'` 예외이며 `preflight`에 상태·사유·`inputPreserved:true`·`callDispatched:false`가 있다. 길이 초과의 기존 오류 메시지 `PEER_QUESTION_TOO_LONG`은 유지한다. 원래 전체 요청은 같은 호출자가 읽을 수 있는 비열거·불변 `error.originalRequest`에 보존하며 일반 JSON 오류 기록에 원문을 넣지 않는다. 원문을 새 로그·원장·외부 도구로 자동 저장하지 않는다. 이 예외를 성공 응답·동료 회신번호·M4 실행 완료 기록으로 바꾸지 않는다.

장문 차단은 잘못된 전송과 원문 손실을 막는 오류 처리이며, 장문 계산의 기능 복구나 ChatGPT의 도구 목록 갱신 완료를 뜻하지 않는다. 이번 경로는 새 로컬 계산기를 실행하지 않는다. 호스트가 실제로 갱신한 도구 정의를 받은 이후, 같은 원문과 기존 중복 방지 범위로 명시적으로 다시 처리한다. 통신 실패 뒤 재시도는 첫 실제 인수와 같은 retryKey를 유지한다. 전송 여부가 불명확한 업무를 다른 경로로 자동 재실행하지 않는다. 감사용 요청 식별 계산에는 실제 호출을 가장하지 않는 순수 함수 `peerRequestKey`를 사용한다.

## 한 대화방에서 동료 업무를 마칠 때

1. 같은 방의 짧은 후속에 사용자가 플러그인 이름을 다시 쓰지 않아도, 현재 대화에서 JH 도구가 실제 제공되면 그대로 사용한다. 이번 질문의 목표가 바뀌면 현재 발화에서 주담당을 고른다. 같은 업무의 후속은 직전 대상·단위·기준일·확정된 조건을 이어받고 새 조건은 이번 발화로 갱신한다. 이전 담당이나 이전 회신을 이번 처리자로 표시하지 않는다. 실행기에서는 같은 대화·업무의 `resumeTaskRef`와 이번에 해석한 `intent.primary` 또는 사용자가 명시한 `intent.explicitAssistant`를 사용한다. 미결 거래나 권한은 새 담당에게 넘기지 않는다.
2. 자료와 계산이 충분하면 주담당이 바로 답한다. 외부 원본이나 다른 전문 기능이 꼭 필요하거나 사용자가 직접 협업을 요청하면 [역할별 기존 기능](peer-roles.md)에서 수신자를 정한다. 사용자에게 비서 이름·다른 방·메시지 복사를 요구하지 않는다. 원 질문에서 필요한 최소한의 조건으로 `jh_ask_peer(actor,requester,question,purpose)`를 호출한다. 자기 자신에게 재질문하지 않으며 같은 요청의 순환을 막는다. 한 요청에 협력 호출 최대 4회·깊이 3단계이며, 답을 받은 경로만 협업에 포함한다.
   - 사용자가 여러 동료의 회신번호를 요청하면 각 동료에게 보내는 **첫 질문** 끝에 “회신번호도 알려 주세요.”를 포함한다. 같은 사용자 메시지에서 같은 동료·같은 계산·같은 입력값으로 받은 첫 결과와 번호를 보존하고, 결론과 번호를 각각 쓰더라도 그 응답을 한 번만 사용한다. 두 단계로 문장을 작성해 돌려준 경우 사용자가 번호를 요청했으면 최종 jh_return_peer의 현재 응답에서 requestRef·actor·requester·available과 원문 일치를 먼저 확인한다. 그 패킷의 structuredContent.replyRef가 실제 UUID면 본문에 따로 적히지 않았어도 그 번호를 쓴다. 화면에서 구조화된 응답 자체를 볼 수 없고 도구 본문에도 번호가 없으면 미확인으로 표시한다. 번호 표시나 검산만을 위해 같은 입력으로 다시 호출하지 않는다. 새 사용자 질문, 변경된 입력값·기능, 다른 대화는 각각 다시 처리한다.
   - 실행기를 연결한 호스트에서는 사용자 메시지를 받을 때마다 실제 threadId·메시지 turnId와 승인된 askPeer 함수로 `openPeerTurn`을 한 번 연다. 그 메시지의 모든 `ordinary.peer_consult` 호출에 같은 host.consultPeer를 전달한다. 구조화된 계산은 자료와 주담당·동료가 같을 때 진행 중인 요청 또는 첫 SDK 응답을 재사용한다. 원래 질문의 번호 요청은 모든 해당 호출의 receiptRequested에 전달한다. 식별자를 받지 못하는 일반 대화에서는 현재 응답 작성 중 확보한 패킷으로 같은 원칙을 적용한다. 사용자에게 방 번호를 요구하거나 다른 사용자 메시지의 결과를 가져오지 않는다.
3. 두 행사 원본 조회 외에, 도구 설명과 이번 원자료에 필수 값이 모두 있으면 `workInput`으로 같은 상품 단가 비교(pricing), 재고를 반영한 포장 구매량(shopping), 매출 추정(revenue), 같은 기간의 청구비용 비교(billing), 파일 보관 분류(cleanup)를 요청할 수 있다. 기간·단위·포함 비용이 불명확한 금액, 재고나 영업일을 지어내지 않는다. 받은 실제 연산을 주담당의 이번 첫 답에 반영한다.
   - 편비서에게 이미 제공된 관찰표에서 마지막 확실한 목격을 정렬해 달라고 할 때, 현재 도구 설명이 지원하면 `actor=photo`와 `workInput.observations`를 보낸다. 각 행에는 이 대화의 비민감 참조값(ref), 원자료의 판정(match), 실제 촬영 시각(captureTimeMs) 또는 null, 확인된 관찰 설명(detail)을 쓴다. seen·possible·absent·unread를 원본대로 구분한다. 촬영 시각의 선후가 없으면 만들지 않는다. 날짜가 필요한 변환에는 사용자가 지정한 날짜와 시간대를 쓴다. 반환된 최신 후보, 동률, 시각미상과 불확실성을 그대로 전달한다. 사용자가 적은 관찰 메모가 근거면 “제공한 기록상”이라고 답한다. 원본 사진 픽셀·앨범 최종 목록이나 물건의 현재 위치를 직접 확인했다고 말하려면 그에 해당하는 자료가 필요하다.
4. `awaiting_role_work`는 동료의 작업 요청이다. 이 상태를 답이나 실행 완료로 쓰지 않는다. 현재 요청의 actor/requester를 대조하고, 같은 방에서 반환된 역할의 게시된 기능과 입력 자료를 실제 사용한다. 허브 실행기를 사용할 수 있고 이번 역할과 업무가 맞으면 `ordinary.peer_execute`에 최초 SDK 반환 패킷(result), actor, requester와 실제 확보한 입력(input)을 보낸다. 학습 계획, 관찰한 사진의 최근 순서, 날씨 출처의 구간 적합성, 대안의 제약, 가격 비교 기준, 보관조건을 반영한 구매량, 당기 비용 비교, 매출 분석의 기존 계산 함수를 필요할 때 하나만 불러온다. 결과의 불확실성·자료 범위와 원래 업무 단위를 유지한다. 예컨대 학습 계획이 반환되면 그 계획과 실제 원문을 적용하여 설명까지 작성한다. 현재 환경이 로컬 실행기를 제공하지 않으면 전문 원문과 실제 이용 가능한 승인 도구로 처리하고 로컬 코드의 실행을 주장하지 않는다. 텍스트 전문 역할은 제공된 원문을 그 역할의 기준으로 분석해 이번 업무에 고유한 산출물을 작성한다. 역할 설명이나 자료 목록을 복사하는 것만으로는 회신이 성립하지 않는다. 기기 상태·외부 원본·거래 결과 등 도구가 필요하지만 접근할 수 없으면 부족한 범위를 그대로 표시한다.
5. 현재 도구가 지원하면 역할 수행 뒤 `jh_return_peer`에 같은 호출의 requestRef·returnToken·actor·requester를 전달한다. 짧은 실제 결과와 근거 유형을 넣는다. 사용자 자료만 분석했으면 `conversation_material`, 역할 원문을 적용한 작업은 `published_role_work`, 승인된 도구의 실제 결과는 `authorized_tool_result`와 이번 결과의 비민감 참조값(sourceRef)을 쓴다. 자료를 확인하지 못했으면 `unavailable`로 구체적인 사유를 돌려준다. 토큰은 이 도구 안에서만 전달하며 사용자 답·로그·다른 비서 입력에는 쓰지 않는다. 동료에게 보낸 원본 질문, 최종 화면, 실기기·외부 서비스 실행은 각자 실제 근거가 있을 때만 확인됐다고 말한다.
6. `returned_to_model`로 돌아온 이번 동료·요청자·요청번호·텍스트를 대조한다. 실행기에서는 `ordinary.peer_return`을 사용한다. 두 단계 회신이면 최초 단계의 requestRef를 `expectedRequestRef`에 보낸다. 동료가 기기 상태나 외부 자료를 실제로 읽었다는 사실에 결론이 달려 있으면 그 도구가 현재 질문에서 반환한 원래 결과를 대조한다. 호스트 실행기에서는 `externalReadRequired:true`와 현재 관찰한 읽기 기록을 별도 호스트 인수 `observedPeerRead`로 전달한다. 이 기록은 `status:'read',requestRef,actor,requester,sourceRef`를 원래 읽기에 결합한다. 일반 대화에서 이 보조 실행기를 쓸 수 없으면 실제 열린 자료에 나타난 결과와 이번 동료 회신을 직접 비교한다. 동료가 적은 참조값, 이전 대화의 사진 번호, 파일 이름만으로 실제 읽기·저장·촬영 성공을 표시하지 않는다. 예컨대 카메라 확인 자료가 없고 사진 메모만 있어도 메모 내용은 설명할 수 있다. 기기의 현재 상태는 미확인으로 남긴다. 읽기 대조는 저장·촬영·예약·발송 완료의 증거가 되지 않는다. 해당 역할의 답임을 확인하고 주담당의 계산·판단에 필요한 값만 반영한다. 사용자가 원하는 일반 답은 한 대화에서 한 번만 표시한다. 이번 회신이 이용 불가면 주담당이 확인 가능한 부분만 답한다. 통신 재시도에는 원래 요청과 같은 키를 쓰고 중복된 실행은 반복하지 않는다.
7. 역할표와 접속은 자료 열람 권한을 부여하지 않는다. 퍼비서는 사용자가 근거·자료·증거·논문·출처·팩트체크를 명시하고 기존 무료 경로가 허용되는 때만 사용한다. 새 로그인, 비공개 원본의 임의 전송, 유료 크레딧, 실기기 조작, 발송·결제·주문을 동료 호출만으로 시작하지 않는다. 의료·금융·법률 판단 및 개인정보 보호 등 해당 역할의 기존 근거 기준을 그대로 지킨다.

## 동료에게 맡긴 사실을 확인할 때

사용자가 다른 비서에게 공유한 안내에서 사실을 찾아야 하거나 필요한 동료에게 직접 확인해 달라고 하면, 현재 앱의 도구 목록에서 `jh_ask_peer`와 지원하는 역할을 확인한다. 예를 들어 준비비서에게 맡긴 행사의 자료 수령처는 `actor=preparation`으로 묻는다. 다른 종류의 업무는 그 질문의 자료와 권한을 가진 역할이 목록에 있을 때 선택한다. 사용자가 이미 장소를 알려줬고 그 내용으로 답하기 충분하다면 동료 호출을 생략한다.

준비비서와 통비서가 서로 다른 자료를 가진 행사에서는 다음처럼 판단한다.

- 준비비서가 행사 안내물 수량을 정해야 하는데 확정 등록 인원이 빠졌다면 통비서에게 등록 원자료의 같은 행사·분반 합계를 묻는다. `requester=preparation, actor=statistics`로 조회하고, 첫 답변은 준비비서가 작성한다. 회신의 확정 인원과 사용자가 준 1인당 수량·예비분 등으로 필요한 양을 계산한다. 조건 없는 인원·예비분을 지어내지 않는다.
- 통비서가 사용자가 준 수치로 계산하면서 자료를 어디서 받는지도 알려줘야 한다면 행사 공지를 맡은 준비비서에게 묻는다. `requester=statistics, actor=preparation`으로 조회하고, 통비서가 계산 결과와 같은 호출에서 받은 수령처를 첫 답에 함께 적는다. 다른 주담당의 복합 요청에서는 아래 수령처 단독 답안으로 전체 답변을 대체하지 않는다.
- 사용자에게 어떤 동료를 부를지 묻지 않는다. 현재 도구가 해당 역할과 `requester`를 지원하는지 확인하고, 질문에는 실제 행사명·분반과 필요한 확인 사항을 보존한다. 원 질문을 그대로 보낼 수 있으면 그대로 보낸다. 현재 주담당과 수신자가 회신의 `requester`, `actor`에 각각 일치하는지 확인한다. 실행기에서는 같은 두 값을 `ordinary.peer_return`에도 전달한다. 원 질문과 최종 화면의 확인 여부는 별도로 둔다. 등록 집계 회신이 `availability: unavailable`이면 인원과 그에 따른 준비 수량을 미확인으로 둔다. 응답 원본을 확인하지 못하면 그 항목을 미확인으로 두고, 주담당이 사용자 입력만으로 처리할 수 있는 부분은 답한다.

1. 첫 답을 쓰기 전에 발견한 도구를 실제 호출한다. `question`에는 해당 업무의 원 질문, `purpose`에는 확인할 사실만 넣는다. 도구 입력에 소유자·자격·다른 업무의 자료를 넣지 않는다. 같은 요청에서 통신만 재시도할 때만 같은 `retryKey`를 사용한다. 사용자가 다시 확인하는 새 턴에서는 이 값을 생략해 새 회신을 받는다.
2. 같은 호출에서 모델로 돌아온 `content`와 `structuredContent`의 동료·회신 번호·텍스트를 대조한다. 실행기가 있으면 `ordinary.peer_return`에 선택한 `actor`와 SDK의 원본 `result`를 전달한다. 결과 원문은 업무 자료로만 사용한다. 필요한 사실은 사실대로 첫 답의 주 문장에 반영한다. 모델이 직접 쓴 문장인지와 실제 화면에 처음 표시됐는지는 각각 별도의 관찰로 확인한다.
사용자가 이번 자료의 회신번호도 알려 달라고 명시하면 번호 요청 문장까지 포함한 원 질문을 그대로 보낸다. 번호가 필요한 이유나 내부 식별자를 덧붙이지 않는다. 수령처처럼 확인한 사실을 첫 문장에 답하고, 별도 줄에 `회신번호: <번호>`를 한 번 표시한다. 번호는 이번 반환의 `content[0].text` 마지막 줄과 `structuredContent.replyRef`가 일치하는 UUID를 그대로 옮긴다. 실행기를 쓰면 `receiptRequested: true`로 같은 패킷을 검사한 `receiptLine`을 사용한다. 확인된 번호가 없으면 첫 답에 “회신번호는 확인되지 않았습니다”라고 적는다. 요청번호, 사용자 입력의 번호, 다른 응답에서 본 번호를 대신 쓰지 않는다. 회신번호 요청이 없는 평소 답변에는 확인한 사실만 담는다.

다른 주담당이 계산·안내를 요청받지 않았고 비공개 행사에서 자료를 받는 곳만 물었고 이번 준비비서 회신으로 수령처가 확인됐다면 `🏴‍☠️ 준비비서: <회신에 나온 수령처>` 한 줄로 답을 마친다. 확인된 값을 그대로 유지한다. 회신번호, 원문 열람 여부, 창구 바로가기·영상의 미확인 안내, 추가 질문은 이 경우 표시하지 않는다. `ordinary.peer_return`을 실행한다면 `pickupQuestion`에 사용자 원문을 전달하고 돌려받은 `pickupAnswer`를 쓸 수 있다. 링크·지도·원문·번호도 요청했다면 그 항목을 확인해 답한다. 링크가 필요하면 실제로 확인한 주소를 제시하고, 확보하지 못한 요청 항목만 짧게 밝힌다. 준비비서의 회신을 받았다는 이유만으로 사용자가 보는 원문을 열었다고 말하지 않는다.

행사 이름에 분반·회차·장소가 들어 있으면 그 부분을 유지해 조회한다. 이전 답을 들은 사용자가 지금도 같은 곳인지, 정정 후 어디로 가야 하는지 물으면 새 조회다. 직전의 같은 대화에서 행사명·분반·자료 종류만 이어받고, 이전 위치를 인용하더라도 그 위치는 조회 질문에서 뺀다. 어느 행사인지 하나로 정해지면 그 행사의 원래 수령처 질문을 `jh_ask_peer`에 다시 보내 현재 확인된 값을 안내한다. 출처나 회신번호도 새로 요청했다면 그 요구는 유지한다. 둘 이상의 행사가 남으면 먼저 어느 행사인지 한 번만 묻는다.

직전의 `replyRef`가 있으면 실행기의 `ordinary.peer_return`에 `previousPickupReplyRef`로 전달해 같은 회신이 재사용된 경우를 걸러낸다. 짧은 재확인에서 `pickupQuestion`은 이번 도구에 보낸 행사명 포함 질문이다. 새 회신의 수령처가 이전과 같아도 같은 위치로 답할 수 있다. 회신의 `availability: unavailable`은 특정된 행사의 현재 공지에서 수령처를 확인할 수 없다는 뜻이다. 실행기의 `pickupUnavailable`이 있으면 첫 문장에 그대로 쓴다. 과거 수령처, 다른 분반의 수령처, 예전 회신번호는 덧붙이지 않는다. 사용자가 이번 회신번호까지 요청했는데 이번 수령처 회신번호가 확인되지 않으면 번호도 확인되지 않았다고만 알린다. 회신을 받지 못한 통신 오류인 경우에는 “지금은 최신 수령처를 확인할 수 없습니다.”라고 말하고, 공지의 삭제나 행사의 취소를 추정하지 않는다. 사용자가 재확인을 요청하면 다시 현재 원문을 조회한다. 이번 정상 회신으로 확인한 위치만 안내한다. 분반까지 이미 지정한 요청에 다시 선택을 요구하지 않는다.

준비비서가 두 행사를 구별해 달라는 질문을 반환하면 그 선택 질문 한 줄만 전한다. 실행기의 `pickupClarification`이 있으면 그대로 쓴다. 사용자가 곧이어 분반만 선택하면 직전의 행사명·요청 자료와 선택한 분반을 연결한다. 회신에 정식 행사명이 있으면 그 이름을 쓰고, 앞서 확정한 행사명과 선택한 분반으로 대상을 하나로 특정할 수 있을 때 그 자료 수령처를 새로 조회한다. 앞선 호출의 재시도 번호는 새 선택에 사용하지 않는다. 여전히 둘 이상이 남을 때만 구별에 필요한 한 가지를 묻는다. 사용자가 요청한 출처·링크·회신번호는 기존 절차를 유지한다.

3. 도구가 없거나 지원하는 동료가 없으면 현재 요청의 다른 승인된 자료로 답을 확인한다. 자료까지 없으면 확인할 수 없는 사실을 밝힌다. 회신 자체가 재확인을 요청하면 필요한 한 가지를 묻는다. 사용자가 회신을 옮겨 적게 하거나 메모리·시험용 파일에서 정답을 찾는 절차는 일반 대화의 동료 호출로 집계하지 않는다.


[전체 출력 일관성 기준](stable-output.md)을 함께 적용한다. 판단·대응할 사안의 해설은 그 기준의 **나에게 유리한 점 / 나에게 불리한 점 / 일반적인 관점** 세 부분을 고정 순서로 표시하고, 끝에 지금 할 일을 짧게 붙인다. 기존 전문 표와 현재 사용자가 지정한 형식은 보존한다. 현재 업무의 확정 형식과 표·메뉴 순서를 유지하고, 기존 기여 표식·링크·증거 검사는 그대로 수행한다.


일반 대화, 인용한 대화, 사진, 여러 앱의 스크린샷, 사진과 글의 조합을 한 진입점으로 처리한다. 해석은 현재 대화와 첨부를 볼 수 있는 호스트에서 한다. 사진 해석, 자료 조회, 화면 표시를 로컬 검사 함수가 대신 수행했다고 표시하지 않는다.

1. 현재 발화·직전 선택·첨부에서 직접 요청과 인용을 구분한다. 같은 지점·제품 옵션·대화인지 확인한다. “두 번째 것으로”는 기존 메뉴 순서에 따라 최신 대상으로 갱신한다. 상호가 두 개이고 최종 선택이 없으면 현재 대상은 null로 두고 필요한 한 가지를 묻는다. 상호가 없는 동네 식당 추천처럼 요청 자체가 분명하면 이번 검색 조건을 대상으로 삼는다.
2. 같은 CLI의 `ordinary.route`에 기존 `threadId, sourceRef, intent, available, activeTask`와 `material`을 전달한다. `material={goal,basis,targetRef,revision,attachments}`다. goal은 식당·상품·예약·대화 요약·답장에 따라 place, product, booking, summary, reply를, 구체적인 결제 전 총액과 식당 예약 상태에는 quote, booking_status를, 그 밖에는 other를 사용한다. basis는 직접 요청 user, 이어지는 요청 context, 인용문 quoted다. 자료만으로 예약·결제·발송을 허용하지 않는다. 현재 지시를 예전 선호보다 우선한다. attachments는 이번 입력에서 접근 가능한 자료의 {kind,ref} 배열이다. 글만 있으면 빈 배열을 사용한다. 재시도·상태 재조회는 기존 작업의 continue를 우선하며, 새 task 형태로 들어와도 같은 작업이면 실제 원장의 기존 ID를 resumeTaskRef로 연결한다. 같은 담당의 다른 거래와 혼동하지 않는다. 현재 지시와 상충하는 예전 결과를 재사용하지 않는다.
3. 실제로 얻은 근거만 `materialObservations`에 넣는다. 각 항목은 수집 당시의 `{ref,kind,binding,url?}`로 보존한다. binding은 수집을 요청한 당시의 materialBinding, kind는 source 또는 video 등 결과 종류다. 지점·모델·옵션을 원 출처에 대조하고 서로 다르면 포함하지 않는다. 나중에 바뀐 binding을 과거 자료에 붙이지 않는다. 영상은 동일 지점의 네이버 클립을 우선한다. 찾지 못했으면 현재 조회 참조와 보이는 이유를 준다. 요약·답장에 사용자가 원문만 요청하면 기존 source/video 제외 규칙도 함께 적용한다.
4. `ordinary.reply`는 현재 근거의 주소로 복원할 수 있는 제목 줄부터 처리한 뒤 기존 `route.check_response`와 같은 검사, 자료·도메인 결과 검사를 거쳐 통과한 본문만 돌려준다. 수집 당시 각 `materialObservations`에 `label`(출력할 발행처·제목)을 URL과 함께 보존한다. 현재 binding·kind·ref·URL가 모두 맞고 담당 구간에 정확히 하나 있는 제목만의 목록 줄을 실제 Markdown 링크로 바꾼다. 중복 제목·다른 대상·코드·인용·누락된 주소는 추측해서 고치지 않는다. 원래 초안 대신 반환된 `reply` 본문을 그대로 전달하고, 검사 오류면 그 결과만 고쳐 다시 검사한다. `linkRepairs`는 이 국소 변환 기록일 뿐 조회·클릭·표시 증거가 아니다. response에 해당 materialBinding, 기존 sections, links 및 계획된 featureResults를 포함한다. 본문에 추가한 외부 링크도 현재 근거에 있어야 한다. 실패 뒤 검사되지 않은 초안을 자동 표시하지 않는다. 외부 실행의 신뢰된 고정 출력은 자동 복원 대상에서 제외한다.
5. `preSend`는 전달 전 대조용이다. trace에는 실제 검사 결과, 배정한 담당, 반환 자료 종류·상태와 근거 참조의 해시만 기록된다. 이 참조값은 외부 서비스 실행 영수증을 대신할 수 없다. 실제 호스트가 반환한 **별개**의 렌더링 결과가 있을 때만 `ordinary.readback`에 원래 input, preSend 및 observed={role:'assistant',threadId,inReplyTo,messageRef,text}를 넘긴다. 본문이 바뀌거나 실제 회신을 얻을 수 없으면 표시 미확인으로 둔다. 진단에 개인 사진이나 대화 원문을 저장하지 않는다. 사후 상태는 호스트 제공 기록 대조 범위다.

## 기존 대화에서 사진 관찰표를 보낼 때

현재 대화에서 실제 호출할 수 있는 `jh_ask_peer`의 입력 목록을 확인한다. 편비서에게 선택한 관찰표의 순서를 묻고 `workInput.observations`가 지원되면 그 필드를 사용한다. 이전 대화에서 단가·구매량·매출·비용·파일 분류의 다섯 입력만 노출되면 지원하지 않는 필드를 보내지 않고, **동일한 첫 호출**에 다음 형식을 쓴다.

1. `actor=photo`, 실제 주담당 requester와 목적을 유지한다. workInput은 생략한다. question의 첫 부분에 원래의 자연어 질문을 넣는다. 사용자가 번호를 요청한 경우에만 본문 끝에 “회신번호도 알려 주세요.”를 붙인다.
2. 본문 다음에 실제 줄바꿈 한 번을 넣고 마지막 한 줄을 `JH_PHOTO_OBSERVATIONS_V1=`에 이어 한 줄짜리 JSON 배열로 작성한다. 배열을 observations 객체로 한 번 더 감싸지 않는다. 마커는 행 첫 칸부터 쓰며 그 뒤에는 설명·빈 줄이 없다. 호스트 실행기로 연결하면 현재 호출 목록에서 받은 jh_ask_peer 도구 정의를 `openPeerTurn`의 activePeerTool로 전달한다.
3. 이번 대화에서 선택한 비민감 관찰만 최대 16행 전달한다. ref, match, 실제 captureTimeMs 또는 null, 확인된 detail만 쓴다. 본문·회신번호 요청·개행·마커·JSON을 합쳐 최대 2,200 Unicode codepoint다. 중요한 행·날짜를 잘라내거나 분할 계산한 결과를 전체 최종 목격으로 확정하지 않는다. 관찰 자료가 빠졌으면 필요한 항목을 알려주고 사용자가 요청한 경우 대화에 이미 있는 자료 범위의 설명을 제공한다. 원본 앨범 열람·기기 확인·촬영·저장으로 보고하지 않는다.
4. 기간·장소와 판정은 현재 기록에 근거한다. 도구가 반환한 native 결과·동료·연산명을 대조해 첫 답에 반영한다. 번호 요청이나 실패 확인을 이유로 두 가지 입력 방식을 같은 질문에서 연이어 실행하지 않는다. 사용자가 JSON을 만들거나 새 방을 열 필요가 없다.

## 일반 링크와 열기 요청

[오른쪽 창 공통 기준](right-pane-links.md)을 모든 링크에 적용한다. route.responseContract.linkOpening은 오른쪽 기본 선호와 일반 링크 직접 탭의 호스트 제어 경계를 함께 담는다. 기존 route.check_response는 일반 Markdown 링크를 `오른쪽 창에서 열기` 버튼처럼 표시한 응답을 거절한다. 이 구조 검사는 실제 클릭 가로채기·휴대폰 실행·현재 화면 표시 증거가 아니다. 원문 링크 의무와 기존 메뉴를 유지하며 사용자가 실제 열기를 요청할 때만 기존 JH 명령을 호출한다.

## 예약·쇼핑 및 다시 확인

- booking_status의 material.selection은 {restaurantId,startsAt,partySize}다. 시간대 포함 일시, 인원, 식당 ID를 기존 예약 도구의 fingerprint({restaurantId, startsAt:Date.parse(startsAt), partySize})로 묶는다. 예약처 조회 당시 조건에서 만들어 보존한 지문을 사용한다. bookingObservation은 {now,availability?,receipt?}다. availability에는 bookingFingerprint, available, evidence를 넣고 receipt는 기존 bookingStatus 형식을 사용한다. 제출·사용자 보고·공급자 확인을 구분한다.
- quote의 material.selection은 {modelId,optionId,sellerId,packCount,region}이다. offerObservation은 실제 관찰한 {now,offer}다. 견적 근거에 같은 modelId,optionId,region,sellerId,packCount가 있어야 한다. 제주가 실제 배송지인지 확인하고 배송비를 확인할 수 없으면 총액을 미확정으로 둔다. 판매처 결제 직전 총액이 모든 요금을 포함하고 도착지까지 확인됐을 때만 그 값을 쓴다.
- ordinaryOutcome이 있으면 해당 담당의 본문에 계산된 상태 문구를 넣는다. 결과가 불명확하면 기존 거래·기기 기록만 읽는다. 공급자 거래번호가 없어도 원장에 미결 상태가 있으면 동일 계정의 기존 내역부터 조회한다. 식별에 실패하면 미확인으로 둔다. 일반 조회를 실제 예약·결제·발송으로 전환하지 않는다.
- 장기 규칙의 저장 완료는 기존 memory-host에서 원장 재조회로 얻은 memoryReceipts를 사용한다. 이전 조건의 성공 기록은 현재 거래나 실제 화면 표시를 입증할 수 없다.

## 원래 시도의 실행 결과와 사진 번호표

예약·저장·발송처럼 외부 처리가 완료됐다고 표시할 때는 원래 시도와 같은 요청·대상의 공급자 영수증 및 독립 재조회가 필요하다. 호스트는 검증된 관찰을 별도 인수로 전달하고, 일반 입력 JSON에 관찰이나 완료 권한을 넣지 않는다. 근거가 부족하면 확인한 단계까지만 표시한다.

사용자가 분석을 허용한 현재 사진을 번호로 평가하면 원래 번호와 사진 식별자를 묶어 기존 기억 호스트에서 처리한다. 운영 원장은 모든 작성자가 쓰는 공통 잠금 또는 공급자의 원자적 버전 조건부 쓰기를 확인한 경우에만 갱신한다. 처리 후 같은 파일을 다시 읽는다. 사진 읽기는 허브의 `--photo-read google-photos` 또는 `--photo-read drive` 진입점에서 선택한 자료로 한정한다. [사진 읽기와 기억 저장](../../jh-personal-memory-capture/references/verified-host.md)


## 공문 정정이나 두 시기의 비교

현재 주담당이 동료의 자료 대조를 필요로 하면 이 대화의 원문만 그 동료에게 전달하고 첫 답에 결과를 반영한다. 별도 창을 열지 않는다. 원본에서 확인되지 않은 필드값, 정정 관계, 문장을 채워 넣지 않는다.

- 공문비서에게 제공된 안내와 정정본을 대조시킬 때는 `actor=official_document`와 `workInput={noticeId,documents:[{ref,noticeId,text}, ...]}`를 쓴다. text에는 «대상: …», «제출기한: …», «제출처: …»가 적힌 줄과 적용 조건을 원문 그대로 담는다. 임의로 붙인 필드 라벨, 요약으로 바꿔 쓴 원문, 적용 예외를 생략한 발췌문을 확인 근거로 쓰지 않는다. 정정본에는 원문이 가리키는 직전 문서 번호 `corrects`와 범위 `mode`(부분 정정 `amend`, 전체 대체 `replace`)를 넣는다. 접수 여부, 법적 의무, 제재는 이 계산의 결과가 아니다. 정정관계가 불분명하거나 조건이 복잡하면 누락 없이 역할 지침에 따라 원문을 읽고 판단 범위를 알린다.
- 역비서에게 주어진 두 서기 연대의 겹침·순서를 확인시킬 때는 `actor=history`와 `workInput={periods:[{label,start,end},{label,start,end}]}`를 쓴다. label은 기록의 이름, 연도는 1~9999의 정수이며 모르는 경계는 null로 둔다. 두 끝 연도를 모두 포함한다. 실제 역사 사실이나 다른 역법의 연대는 주어진 표만으로 확인되지 않는다.
- 동료 입력 사전 판정에서 기존 구형 경로가 허용되면 workInput을 생략하고 질문의 마지막에 줄바꿈 한 번 후 공문은 `JH_NOTICE_V1=` 뒤에 같은 안내 객체, 역사는 `JH_HISTORY_PERIODS_V1=` 뒤에 두 행의 배열을 한 줄 JSON으로 넣는다. 번호를 요청했다면 일반 질문 문장에 «회신번호도 알려 주세요.»를 먼저 적는다. 두 형식을 함께 보내지 않는다. 자료가 길면 임의로 자르지 말고 현재 가능한 원문 읽기 경로를 사용한다.
- 운영 응답의 `notice_current_terms` 또는 `compare_supplied_year_ranges`와 상태를 확인한다. 불명확한 결과는 실제 제출처·날짜·겹침이 확인됐다고 쓰지 않는다. 동료가 같은 대화에서 글을 작성한 경우에는 그 경로로 기록하고, 원본을 더 보려면 현재 허용된 실제 조회의 결과를 쓴다.

## 요구서류와 회상 기록

공문 원문에서 확인한 조건을 가지고 보유서류와 요구 목록을 비교할 때는 관비서(government_services)가 그 자료를 대조한다. 응비서(nostalgia)는 주어진 회상 기록의 시점과 출생연도를 기준으로 당시 한국 세는나이를 계산한다. 이번 주담당에게 필요한 계산만 첫 답 전에 요청한다.

- 관비서 입력은 `{requirements:[{id,document_type,subject_ref,source_ref,confirmed}],documents:[{ref,document_type,subject_ref,read_status}]}`이다. 원문 식별자와 서류의 대상을 보존한다. 사용자가 제공한 요구 목록이 전부라고 밝힌 경우만 requirements_complete, 보유 목록이 전부라고 밝힌 경우만 inventory_complete를 true로 둔다. 철저히 확인된 제공 자료에는 read_status=verified를 넣는다. 제출조건·발급일·대상기간·형식·대상자·기준일을 임의로 만들지 않는다. 대조 기준일 as_of는 YYYY-MM-DD다. 출력은 목록 대조이며 실제 접수·발급이나 기관의 판단을 증명하지 않는다.
- 응비서 입력은 `{birthYear,records:[{label,year}]}`다. 출생연도는 사용자가 제공했거나 이미 명확히 확인한 값, 각 기록의 label은 첫 방영·재방문·실제 관람 등 원문에서 확인되는 사건, year는 그 시점의 서기 연도다. 같은 작품의 방영연도와 본 해를 혼동하지 않는다. 모르면 null로 둔다. 세는나이는 해당 연도에서 출생연도를 빼고 1을 더한다. 출생연도와 같은 해는 날짜의 선후를 단정하지 않는다.
- 현재 도구의 workInput 목록에 요구서류형(requirements) 또는 회상형(birthYear와 records)이 보이면 해당 형식을 쓴다. 사전 판정에서 확인된 구형 세대의 경로가 허용되면 workInput을 생략하고, 동료에게 보내는 질문의 마지막 별도 줄에 각각 `JH_DOCUMENT_LIST_V1=` 또는 `JH_NOSTALGIA_AGES_V1=` 뒤에 전체 객체를 한 줄 JSON으로 넣는다. 회신번호 요청은 그 앞에 쓴다. 요청 자료의 일부를 누락해 길이 제한을 맞추지 않는다. 사용자는 그대로 자연어로 물으면 된다.
- 새 자료 또는 정정으로 결론이 달라질 수 있으면 그 시점의 자료로 대조한다. 서버 회신의 작업명은 각각 compare_supplied_documents와 korean_counting_age_at_record다. 정보가 부족하면 미확인 이유를 알리고 실제 준비·제출 완료나 개인의 당시 경험을 추정하지 않는다.

## 두 견적이나 협업 기록을 비교할 때

- 수리비서(repair)에게 원문 두 개를 보내 작업별 포함·제외·별도 비용·미기재를 비교한다. 입력은 `{scopeItems:[항목명],quotes:[{ref,entries:[{item,status,note?}]}]}`이며 두 견적 각각의 ref를 원문에서 보존한다. status는 included, excluded, extra 또는 unclear다. 작업이 적혀 있지 않으면 해당 견적의 entries에 억지로 넣지 않는다. 조건·수량·단서가 있으면 note에 원문을 담는다. 표기되지 않은 작업의 무료 제공·작업 발주·총액을 추정하지 않는다.
- 제안비서(suggestion)는 `{route:{from,to,context},workRecords:[{task,from,to,context,source,returned,room?,outcome?,outcomeRef?,outcomeNote?}]}`를 받아 지정한 방향과 상황의 실제 업무·중복·이득을 검토한다. from/to는 비서 ID, task는 업무 식별자, context는 원문에 주어진 같은 작업 상황이다. 방이 달라져도 같은 업무는 같은 task로 보낸다. 원문에서 확인된 업무는 field, 시험은 trial, 출처 불명은 unknown이다. 회신 도착 여부는 true/false/null이다. outcome과 확인 자료가 있을 때만 원문에 근거해 helpful/unhelpful/unconfirmed와 근거 번호·내용을 보낸다. 모르는 필드를 채워서 결론을 만들지 않는다. 가상 사례라면 그 지문 속 판정으로 설명한다. 기준에 해당하면 아이디어비서·제안비서의 공동 검토 대상이다. 이 조회로 실제 업무 기록, 제안 제출, 주인님 승인, 강화 적용을 만들지 않는다.
- 현재 workInput에 scopeItems 또는 workRecords가 있으면 해당 구조를 직접 전달한다. 사전 판정에서 해당 구형 경로가 허용되면 평문 질문 끝의 마지막 별도 줄에 각각 `JH_REPAIR_QUOTES_V1=` 또는 `JH_COOPERATION_REVIEW_V1=` 뒤에 전체 객체를 한 줄 JSON으로 보낸다. 번호를 요청하면 그 앞의 질문에 붙인다. 두 경로 중 하나로 한 번 보낸다. 원문을 임의로 잘라 길이 제한을 맞추지 않는다. 새 정정 사항은 기존 자료에 반영해 다시 대조한다.

## 메뉴 구성과 예약 가능 시간을 대조할 때

- 메뉴 두 개의 같은 항목을 비교할 때 먹비서(food)에 `{menuItems:[항목명],menus:[{ref,entries:[{item,status,quote}]}]}`를 보낸다. 각 메뉴의 ref는 메뉴명 또는 자료명이다. quote는 제공된 정확한 문구이고, status는 included(기본 포함), excluded(제외), optional(선택 가능), extra(추가 비용), conditional(조건부), unclear(원문으로 불분명) 중에서 고른다. 선택이 가능하다는 이유로 무료로 해석하지 않는다. 적혀 있지 않은 항목은 그 메뉴의 entries에서 생략한다. 인용에서 확인할 수 있는 가격·수량·선택 조건은 보존한다. 결과는 제공받은 메뉴 기준이다.
- 예약비서(reservation)에 `{window:{day,earliestStart,latestEnd,includeEarliest?,includeLatest?},slots:[{ref,day,start,end}]}`를 보내 고정 회차 전체가 요청 시간 안에 들어오는지 대조한다. day는 YYYY-MM-DD, 시각은 같은 현지 날짜의 HH:mm이다. 원문이 같은 날임을 명시하고 실제 날짜를 주지 않았으면 두 자료에 same_day를 쓴다. 모르는 날짜와 시각은 null로 보낸다. 시간 조건 ‘이상·이하’나 ‘부터·까지’는 양 끝을 포함하고, ‘초과·미만’은 해당 include 값을 false로 보낸다. 장소나 시간대를 추정해 맞추지 않는다. 현재 좌석·실시간 이용 가능 여부·예약 완료를 추론하지 않는다.
- 현재 연결의 workInput이 menuItems 또는 slots를 받으면 해당 구조를 쓴다. 사전 판정에서 해당 구형 경로가 허용되면 첫 동료 질문의 마지막 줄에 각각 `JH_MENU_TERMS_V1=` 또는 `JH_RESERVATION_TIMES_V1=` 뒤에 전체 객체를 JSON 한 줄로 보낸다. 회신번호 요청은 그 앞 평문 질문에 넣는다. 한 질문에서 같은 자료를 중복 전송하지 않는다. 후속에서 메뉴가 정정되거나 시간 조건이 바뀌면 같은 대화에서 해당 동료에게 바뀐 원문으로 새로 확인한다.

## 촬영안과 음향 설정 메모를 대조할 때

이미 제공된 두 촬영 계획을 원하는 화면과 비교할 때는 카비서(camera)에게 `{cameraCriteria:[{field,value}],plans:[{ref,settings:[{field,value,quote}]}]}`를 보낸다. orientation은 portrait(세로)와 landscape(가로), subjectPosition은 left·center·right, framing은 wide·medium·close를 쓴다. quote에는 해당 계획의 원문을 보존한다. 해당 필드가 언급되었으나 뜻이 불명확하면 설정의 value는 null, 언급 자체가 없으면 settings에서 생략한다. 가능한 해석을 임의로 고르지 않는다. 이 계산은 계획을 비교하는 기능이다. 실제 촬영을 요청한 경우 현재 카비서의 촬영 절차를 따른다.

제공된 두 음향 설정 메모의 명시된 밴드와 출력값을 비교할 때는 이비서(audio)에게 `{audioItems:[항목명],presets:[{ref,entries:[{item,value,unit}]}]}`를 보낸다. 제공된 숫자와 단위(%, dB, dBFS, 단계)를 보존하고 미상 값이나 단위는 null로 보낸다. 언급되지 않은 항목은 추가하지 않는다. 1 kHz와 1000 Hz처럼 단순 주파수 표기를 대응시킬 수 있지만 다른 단위나 채널을 환산해 비교하지 않는다. 제공 기록이 실제 기기에서 적용됐는지는 이 대조로 확인할 수 없다.

현재 연결의 workInput에 cameraCriteria 또는 audioItems가 있으면 해당 구조를 쓴다. 사전 판정에서 해당 구형 경로가 허용되면 각각 `JH_CAMERA_PLANS_V1=` 또는 `JH_AUDIO_PRESETS_V1=` 뒤에 전체 자료를 한 줄 JSON으로 담아 동료 질문의 마지막 별도 줄로 보낸다. 번호를 요청하면 그 앞의 평문 질문에 요청을 포함한다. 조건이나 메모가 정정되면 같은 방의 해당 동료에게 변경된 자료만 반영해 새로 확인한다. 촬영이나 기기 조작 지시는 이 자료에 넣지 않는다.

## 제공된 보험 약관과 선호 정정 기록을 확인할 때

보험비서(insurance)는 제공한 두 발췌문을 지정한 항목별로 대조한다. `{policyItems:[항목명],excerpts:[{ref,entries:[{item,kind,quote}]}]}`에서 ref는 발췌문 이름이고 quote는 그 항목의 원문이다. 명시된 문구는 stated, 조건·예외는 exception, 해석이 모호하면 unclear, 원문에 서로 충돌하는 문구가 있으면 conflict로 기입한다. 언급되지 않은 항목은 entries에서 생략한다. 발췌문에 없는 조건, 실제 보장 여부나 보험금 지급 여부를 추정하지 않는다.

에비서(personal)는 이번 요청으로 제공된 선호 기록에 한해 기본 선호와 해당 회차 적용값을 확인한다. `{preferenceQuery:{context,item,occasion?},preferenceRecords:[{ref,context,item,order,scope,occasion?,action,value?}]}`에 같은 맥락·항목을 식별할 표기를 쓴다. 기본 선호의 scope는 standing, 특정 회차만의 예외는 once이며 그 회차 이름을 occasion에 담는다. 기본만 묻는 경우 query의 occasion을 생략한다. order는 원문에서 확인한 순번이며 순서가 불명확하면 null로 둔다. 명시적으로 설정·정정한 값은 action=set에, 철회는 action=withdraw로 두고 value를 생략하거나 null로 둔다. 순서 또는 적용값을 확인하지 못했다면 그 사실을 그대로 전한다. 지정 회차의 일회 예외를 철회하면 확인된 기본값을 적용한다. 이 확인 요청은 선호 저장이나 계정 변경을 수행하지 않는다.

현재 도구가 해당 역할의 workInput 형식을 제공하면 구조화된 자료를 보낸다. 사전 판정에서 해당 구형 경로가 허용되면 마지막 별도 줄에 보험은 `JH_INSURANCE_EXCERPTS_V1=`, 선호는 `JH_PREFERENCE_REVISIONS_V1=` 뒤 전체 입력을 한 줄 JSON으로 붙인다. 회신번호를 요청하면 앞의 질문에 그 요청을 둔다. 정정이나 철회가 추가되면 같은 방에서 관련 원문과 후속 기록을 함께 대조하고, 확인된 동료 회신을 현재 답변에 반영한다.

## 복약 안내문과 매매일지 규칙의 원문을 확인할 때

약비서(medication)는 제공된 두 복약 안내문의 요청 항목을 대조한다. 입력은 `{leafletItems:[항목명],leaflets:[{ref,entries:[{item,kind,quote}]}]}`다. 환자 식별 정보를 제외하고, 대조할 항목에 필요한 문구와 각 문서의 구분만 전달한다. 종류는 stated(명시), exception(조건·예외), unclear(표기 불명), conflict(자료에 명시된 상충)다. 문서에서 해당 항목을 찾지 못하면 그 문서의 entries에서 생략한다. 두 안내문 자체를 받지 못했으면 해당 자료를 요청한다. 이 비교로 환자의 복약 여부·용량을 결정하지 않는다.

열비서(tropical_trading)는 사용자가 이번 업무에 제공한 규칙 원문과 그 규칙을 명시적으로 정정·철회한 자료를 확인한다. 입력은 `{ruleName,ruleRecords:[{rule,ref,action,quote,corrects?}]}`다. 최초 원문은 original, 정정은 revise, 철회는 withdraw를 쓰고 정정 또는 철회의 corrects는 원자료가 지목한 기록 ref로 둔다. 입력 배열의 순서나 최신처럼 보이는 제목만으로 유효한 규칙을 선택하지 않는다. 현재 문구, 명시적 철회, 판단에 필요한 원문 부족을 구분한다. 가상 규정 검토를 실제 보유·거래·규칙 저장에 반영하지 않는다.

현재 도구에 해당 자료 구조가 있으면 workInput을 쓴다. 사전 판정에서 해당 구형 경로가 허용되면 질문 마지막 별도 줄에 약은 JH_MEDICATION_LEAFLETS_V1=, 열은 JH_TRADING_RULE_V1= 뒤에 전체 자료를 한 줄 JSON으로 전달한다. 회신번호를 요청할 때는 그 앞의 평문 질문에 요청을 포함한다. 한 방에서 자료가 정정되면 바뀐 원문과 필요한 앞 기록을 함께 보내 확인한 내용을 주담당의 답에 반영한다.

## 억제와 공동 제안의 호스트 연결

일반 경로에서 권한이 있는 호스트가 현재 요청과 업무에 결부된 억제 관찰을 읽으면 같은 `host.inhibitionContext`를 route, peer_consult, reply, readback에 전달한다. peer_consult에는 기존 입력을 `host.routeInput`으로 함께 준다. 실제 요청의 목적·질문·수신자·계산 자료가 선택한 작업과 일치하는지 확인한 뒤 호출한다. 중복 회신은 peerRequestBinding(plan, actor)로 캡처한 동료별 작업 지문과 원래 도구 패킷으로 검증한다. 사용자가 중지한 업무는 새 요청이 있을 때까지 멈춘다.

표시를 재조회한 호스트는 접근이 허용된 기존 학습 원장에서 이번 메시지와 결과를 가리키는 확인된 사건, 관련 있는 이전 독립 업무의 사건만 고른다. `host.learningReview`에 owner 범위 원장 state, 현재 eventId, targetScope, entries, 읽어 둔 preSend와 observed, 조회한 기능 목록 features, 기존 제안 history와 현재 원장에서 다시 읽은 task를 넣는다. 각 entry에는 taskId·eventId와 원문을 확인한 annotation(목적·대상·조건, 원 업무와 재시도의 관계, 확인된 수작업·오류·협력)이 들어간다. 다음 형식은 `scripts/ordinary-learning.mjs`와 `tests/ordinary-learning.test.mjs`에서 함께 검증한다.

첫 메시지에서 업무 ID가 정해지기 전에 라우팅했다면 기존 ownerScope와 startBinding(저장 후 재조회한 작업 원장·원래 START 사건)으로 이번 업무를 연결한다.

일치하는 표시 결과에서 `learning.review.card`가 오면 현재 대화 끝에 일반 제안 한 건을 보여 줄 수 있다. `urgent`는 별도로 확인한다. 어떤 카드가 실제로 표시됐는지는 후속 표시 결과에서 확인한다. 일반 업무의 `taskChange`는 기존 작업 원장의 CHANGE_CONDITIONS에 넣고 판수 대조 후 재조회한다. 충돌이나 반환 유실 때는 같은 제안 ID를 먼저 찾는다. 합성 결과는 시험 원장에만 남긴다. 원장에 접근할 수 없으면 해당 업무의 답을 먼저 전달하고 제안은 미관찰로 남긴다.

## 비서관리비서와 같은 판단 쓰기

배정·상태표·이어가기는 현재 업무의 주담당, 필요한 동료, 선택 여부, 억제·해제 사유와 원장에 실제로 남은 결과를 함께 본다. 관리가 필요한 저장 업무에서 읽어 온 작업 원장을 `host.managementState`로, 관찰한 소유 범위·원장판·원래 입력을 `host.managementReview`로 전달한다. 일반 `ordinary.route`의 `assignmentReview`는 방금 계산한 경로를 사용한다. 전문 업무의 담당과 원래 메뉴를 유지한다. 다른 방의 역할 ID를 복사한 기록으로 사용자의 명시 선택을 대신하지 않는다.

호스트에서 `manager.view` 또는 `manager.continue`를 호출할 때도 같은 원장과 해당 턴의 관찰을 전달한다. 작업 중지·승인·현재 조건과 맞지 않는 원본은 기존 방식에 따라 확인 대상으로 표시한다. 호출이나 저장을 실행한 것은 각 원래 담당의 결과에서 확인한다. 관리 화면을 확인하는 것만으로 동료 도구를 호출하지 않는다.

명령행 호스트는 원장과 메타인지 관찰을 다시 읽은 파일을 FD 3에 연결해 다음처럼 조회할 수 있다. 표준 입력은 기존 질의만 담는다.

```bash
node skills/jh-assistant-hub/scripts/cli.mjs --management-host 3<owner-snapshot.json <manager-request.json
```

owner-snapshot.json에는 managementState, managementReview, 필요한 경우 inhibitionContext를 제공한다. 이 진입점은 route·ordinary.route·manager.view·manager.continue에 사용한다. 임시 파일은 원장을 읽을 권한이 있는 호스트의 비공개 작업 경로에 둔다.

### 승인된 출처 연결을 새 업무 한 건에서 비공개로 시험할 때

호스트는 사용자가 지정한 업무 한 건의 답 작성 전, 해당 업무에서 확인한 원문·영상 주소나 자료 없음 상태를 연결할 수 있다. 원 자료 조회와 선택이 모두 있는 경우에만 사용하며, 새로운 업무에 대한 동의가 없으면 평소 답 작성과 검사를 따른다. 전송 전 다시 검사하고, 사용자가 중지하거나 현재 자료가 바뀌면 기존 시험 자료를 사용하지 않는다.

통합 시 단건 선택 원문과 소유 원장의 `grant.materialTrialChoice`를 같은 자료판에 연결한다. `createSingleTaskMaterialTrial({journal,scope,proposal,readProposalState,readOwnerChoice,readSelected})`의 반환값을 정상 `ordinary.route`·`ordinary.reply`의 호스트 `singleTaskMaterialTrial`에 둔다. `readOwnerChoice`는 원 선택의 역할 및 결정을 돌려준다. 단건 선택은 원 승인판과 현재 검증판의 번호·내용 지문을 모두 가리킨다. 현재 제안 TaskStore를 읽는 `readProposalState`에서 원 승인·적용·검증 영수증을 확인하며, 자료를 읽는 동안 현재 제안이 바뀌어도 같은 검사를 거친다. `readSelected`는 선택한 업무와 현재 자료에 묶인 자료별 열람 기록을 돌려준다. 라우터가 반환한 `trialMaterial.display`·`links`로 초안을 구성하면 기존 전송 검사가 주소, 링크 위치와 담당 문장을 확인한다. 전체 답의 최초 표시·재열람, 재작성 횟수나 시간 절감은 별도 원본으로 관찰한다.

첫 검사를 통과한 답을 표시하기 전에 재시도하거나 인계받으면, 호스트는 해당 업무에서 보유한 자료 열람 기록을 현재 상태로 다시 읽는다. 출처 주소·철회 상태·열람번호 중 하나가 달라지면 이전 링크의 전송을 보류한다. 이 확인은 기존 열람 기록 조회이며 외부 자료를 새로 요청하지 않는다. 정정 자료가 새 사용자 입력으로 들어오면 해당 판으로 다시 라우팅하고 필요한 동료의 새 회신을 답에 연결한다. 원래 업무의 비공개 선택은 새 판에 이월하지 않는다.

이미 사용자에게 보류 답을 보냈고 같은 업무의 새 공지가 들어온 경우에는 이전 답과 당시 자료를 보존한다. 비서관리비서가 새 사용자 요청에 연결한 조건 변경과 단건 관찰 동의를 확인한 뒤, 기존 원장의 `openSourceFollowup({scope,grant,readManagedState})`로 새 턴을 연다. 새 요청과 동의에는 각각 고유 출처와 승인 참조를 부여한다. 이 경로는 동일 소유자·업무·대화·자료 대상·필수 동료의 같은 항목을 다시 읽는다. 새 턴의 동료 호출·첫 답·재열람은 새 원장에 기록하고, 앞선 보류와 조회 근거는 `prior_source_hold`에서 찾는다. 사용자에게 확인한 자료로 답한 뒤에도 자료가 철회되거나 다시 정정되면 최신 표시 답에서 이어 간다. 관리 원장의 현재 조건 변경, 새 승인과 원본 조회를 확인한다. 철회된 항목은 보류하고 대체 자료가 실제로 확인되면 새 동료 회신을 사용한다. 이전 확정 답·읽기·회신은 이력에 남는다. 최초 원장을 다시 열어도 최신 표시 답에서 이어진다. 이전판 복구 중에는 영향을 받는 업무를 보관된 읽기 전용 실행기 `m4-source-history.mjs`로 연결한다. 이 실행기는 `history.display`에 대해 원래 판과 메시지 번호가 일치하는 과거 답만 조회한다. 새 요청과 동료 호출·전송·재실행은 차단한다.

자료가 여러 번 정정된 업무의 관찰 비교에는 관리 원장의 현재 조건판과 일치하는 턴 한 건을 사용한다. 완료한 업무도 마지막 턴은 읽기 전용으로 대조할 수 있다. 이전 턴은 표시 이력으로 남기며 재실행 권한을 부여하지 않는다.

## 행사 뒤 본인이 약속한 일을 현재 답변에 붙일 때

행사 종료·그 제안에 대한 선택·사용자가 지정한 조건 변화가 현재 발화인 경우, 기존 준비 업무를 선택한 호스트가 [행사 후속 제안](../../jh-jeanbiseo/references/event-followup.md)을 처리한다. 원장을 다시 읽은 뒤 같은 대화의 기존 응답 자리 한 곳만 교체한다. 일반 답을 새 메시지로 중복 전송하거나 예약하는 경로는 사용하지 않는다.

현재 사용자 턴의 첫 일반 답을 작성하는 호스트는 [최초 답변에 포함하는 절차](../../jh-jeanbiseo/references/event-followup.md#최초-일반-답변을-작성-중일-때)를 이용할 수 있다. 허브가 검증해 반환한 하나의 `ordinary.reply` 본문을 사용한다. 기존 답변의 조건부 교체와 첫 답변 작성은 다른 진입 방식이며, 어느 경로로든 인계된 답을 새 메시지로 재전송하지 않는다.
### 시간 변경 안내에서 상대 날짜를 확인하는 방법

일반 답 검사 `ordinary.reply`는 사용자가 모임·회의 등의 시간을 바꾸고 안내문을 요청한 한국어 원문과 주담당 초안을 대조한다. 명시된 두 시각과 관계만 있는 원문에서 ‘오늘로 예정된 독서 모임’처럼 상대 날짜를 새로 단정하면 `UNSUPPORTED_NOTICE_DAY`로 표시를 보류한다. 사용자가 실제로 제시한 상대 날짜, 표현 자체의 인용, 날짜가 미정이라는 답은 구분한다. 이 검사는 ‘오늘·내일·모레·어제’ 등의 제한된 표현에 적용한다. 달력 날짜와 요일의 환산, 전체 문장의 사실성은 별도다.

사용자가 별도 옵션을 선택할 필요는 없다. 소유 호스트가 이미 읽은 현재 사용자 메시지를 `host.currentMessage={role:'user',threadId,sourceRef,text}`로 전달한다. 기존 Notebook 호스트에 동일한 범위의 `currentMessage.text`가 있으면 그 턴의 문구를 재사용한다. 첨부 목록만 있는 턴은 문구가 없는 것으로 처리한다. 일반 CLI에서는 같은 입력에 현재 사용자의 원문 문자열 `input.utterance`를 실을 수 있다. 행사 비서에서 이미 허용한 본문이 있는 경우에도 현재 사용자 턴에 실제로 속한 문구만 전달할 수 있다. 일반 답 검사 때문에 행사 원장이나 다른 대화를 열지 않는다.

이번 입력에 원문이 없으면 기존 응답 검사가 계속되며 일정의 날짜 근거는 미평가다. 모델 답 비교에서는 최초 원답과 당시 검사 결과를 보존하고, 같은 원답에 대한 후속 재검사 결과를 별도로 남긴다. 모델 작업자의 종결 응답과 작업 상태 재조회는 모델 출력의 근거이며, 실제 대화 화면의 최초 표시와 독립 재열람은 기존 M4 화면 원본에서 확인한다.

‘오늘은 공지만’이나 ‘오늘 5시까지 참석자에게 문자 작성’은 공지 시점에 관한 조건이다. 참석자용 문장에 ‘오늘 모임’을 새로 붙이지 않는다. ‘모임 10시에서 11시로, 문자 부탁해요’는 ‘변경’이라는 말이 없어도 시간 변경 안내로 읽는다. ‘오늘 10시에서 11시로 모임 변경’은 행사일 표현을 제공한 경우다. 날짜가 꼭 필요하지 않은 안내는 이미 받은 시각으로 작성할 수 있다. ‘날짜는 미정입니다’와 ‘정해지면 다시 안내드리겠습니다’는 서로 다른 사실이다. 뒤 문장은 사용자가 그 안내를 요청했거나 원문이 이미 약속한 경우에 사용한다. 작성 기한만 주어졌다면 ‘독서 모임 시간이 오전 10시에서 오전 11시로 변경되었으며, 날짜는 아직 미정입니다’로 충분하다.

개인 JH가 직접 이 대화의 첫 응답을 작성하며 원 준비표와 이후 발화를 읽을 수 있으면 [개인 대화의 행사 후속 절차](../../jh-jeanbiseo/references/event-followup.md#개인-jh-대화에서-처음-답하는-방법)를 사용한다. 답에 넣을 문장은 기존 원장에 조건부 저장한 뒤 별도 재조회까지 확인된 호출 한 번에만 나온다. 준비표가 다른 방에 있거나 원장·역할별 발화를 확인할 수 없으면 일반 답을 계속 작성한다.
