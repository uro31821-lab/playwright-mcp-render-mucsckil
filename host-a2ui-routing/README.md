# 기존 A2UI와 대화 경로 연결

현재 개인 설치본 1.34.333의 활성 허브·자연어 라우팅 지침에는 기존 A2UI 도구의 호출과 선택 후속 경로가 연결되지 않았다. 서버에 이미 구현된 여섯 표시 도구와 세 선택 resolver를 현재 업무에서 사용하는 공통 지침을 이 디렉터리에서 관리한다.

## 포함된 파일

- `reference.md`: 개인 플러그인의 `skills/jh-assistant-hub/references/a2ui-conversation-flow.md`에 적용할 공통 원문.
- `skill-links.json`: `schema: jh.a2ui.skill-links.v1`. 각 `targets[].path`는 개인 플러그인 `skills/` 기준 상대 경로이고, `appendText`는 해당 현재 원본에 한 번만 덧붙일 연결 문구다.

개인 플러그인의 전체 SKILL 본문, 실제 사용자 원장, 업무 내용, 자료 ID, 인증값은 포함하지 않는다. 이 공개 원본의 변경만으로 개인 플러그인 게시나 실제 사용자 화면 검증을 완료했다고 판단하지 않는다.

## 적용 범위

현재 검증된 개인 설치본을 별도 후보로 준비하고 reference를 해당 상대 경로에 복사한다. 두 대상 SKILL 파일의 기존 내용과 다른 연결 지침은 유지한다. 같은 제목이나 reference 링크가 이미 있으면 중복 추가하지 말고 현재 연결 내용을 대조한다. 적용 파일은 새 reference 한 개와 기존 SKILL 두 개다. 게시와 실제 호스트 적용은 기존 개인 플러그인 절차에서 따로 확인한다.

원 store나 Tasks 스키마, 원 메뉴·선택 저장, 기기 실행, 외부 거래와 서버 표시 모드를 변경하지 않는다. 기존 ChatGPT 대화 우선 `text` 모드와 응답 보호·전문 출력·기여 표시를 유지한다. 현재 원자료가 없으면 기존 글·번호 흐름을 유지한다. 선택 대조 도구는 SELECT 저장이나 실행 권한을 부여하지 않는다.

## 검증 근거와 한계

변경 전 활성 SKILL 및 실행 reference에서 A2UI 호출 지침이 없는 것을 확인했다. 원 서버의 `chat-first.mjs`, `numbered-choice.mjs`, 여섯 표시 bridge와 세 resolver, `choices/host-flow.mjs` 및 기존 허브의 `tasks.select`·`tasks.apply`·`manager.continue` 계약을 대조했다. 원 Tasks의 선택 저장·재조회 계약은 비서관리비서의 기존 host-flow reference로 연결한다.

기존 회귀를 다음 범위로 실행해 31개 모두 통과했다(실패·취소·건너뜀 0). 이 검사는 기존 서버 계약의 근거이며 새 문안의 실제 사용자 적용이나 화면 선택 왕복을 입증하지 않는다.

```sh
cd jh-server/owner-setup
node --test a2ui/chat-first.test.mjs a2ui/numbered-choice.test.mjs a2ui/choices/model.test.mjs a2ui/choices/bridge.test.mjs
```

문안 적용 시에는 대상 경로와 reference 상대 링크, 기존 도구명, 중복 링크를 확인한다. 실제 원장 read → 표시 도구 → 같은 메뉴 선택 → 원 SELECT 저장·재조회 → 원 담당 재개의 전체 호스트 연결은 현재 제공된 실제 경로와 관찰 결과에 따라 별도로 판정한다. 순수 helper나 문서가 있다는 이유로 실제 저장·장기 재개·외부 성공을 완료 처리하지 않는다.
