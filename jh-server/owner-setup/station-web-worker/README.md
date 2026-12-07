# JH Station 공개 웹 작업 수신기

기존 병원 PC의 Node, Playwright, Chrome 또는 Edge를 사용합니다. 수신기는 서버로 나가는 HTTPS 연결만 열며, PC에 외부 접속 포트를 열지 않습니다. 새 브라우저 세션에서 공개 검색·페이지 읽기를 수행하고 실제 페이지와 실행 시간을 같은 작업 번호로 반환합니다. 브라우저 로그인, 메일 정리, 예약·결제, 임의 셸 명령, 기존 Codex·Antigravity의 권한 변경은 지원하지 않습니다.

## Windows 전달

개발자가 검증된 패키지를 만들고 서버 후보를 준비한 뒤 **전체 압축 풀기 → 실행.cmd**를 사용합니다. 기존 Node와 Playwright를 재사용합니다. Playwright 위치를 자동으로 찾지 못한 경우 기존 Station 폴더만 선택합니다. 새 프로그램 설치나 소스 병합은 하지 않습니다.

첫 실행에서 별도 자격증명을 Windows 현재 사용자 DPAPI로 보호합니다. `RESULT.txt`에는 공개 가능한 SHA-256 지문과 실제 PC 이름만 표시됩니다. 서버에 다음 두 환경 변수가 등록되어 있지 않으면 예약 작업을 시작하지 않습니다.

- `JH_STATION_WORKER_TOKEN_SHA256`: 표시된 지문
- `JH_STATION_WORKER_HOSTNAME`: 표시된 실제 PC 이름

서버 등록 후 같은 `실행.cmd`를 다시 실행합니다. 인증과 heartbeat가 확인되면 같은 Windows 사용자의 로그인 시 시작되는 `JHStation-PublicWeb` 예약 작업을 등록합니다. PC 전원과 사용자 로그인 상태가 필요합니다. **예약 작업 실행과 실제 웹 작업 왕복 완료는 별도 상태**입니다. GPT에서 작업 한 건을 보내 실제 PC 결과를 회수해야 E2E가 확인됩니다.

기존 예약 작업이 다른 사용자·후보를 가리키면 덮어쓰지 않고 중단합니다. 제거는 명시적으로 요청한 경우 같은 `실행.cmd -Remove` 경로를 사용하며 이 수신기 예약 작업만 중지·제거합니다. 기존 Station 앱·자격증명·결과 파일은 보존합니다. 실행 정책·관리자 권한·백신 설정은 변경하지 않습니다.

## 개발·지원 명령

| 명령 | 실제 범위 |
|---|---|
| `node worker.mjs --enroll <절대 설정 경로>` | 전용 credential 생성 또는 재사용; 토큰 원문 대신 지문만 반환 |
| `--check` | Node 버전·설정·기존 Playwright 모듈 확인; 브라우저 실행·서버 연결은 NOT_RUN |
| `--probe` | 작업 배정 없이 인증·heartbeat 확인 |
| `--once` | 미전송 영수증 회수 또는 작업 한 건 실행 |
| `--watch` | 20초 기본 간격 폴링; 네트워크 오류는 최대 5분 간격, 401/403은 즉시 종료 |

`stateDirectory/station-web-worker` 아래 전용 자격증명, worker ID, 실행 예약 표식, 암호화된 미전송 영수증을 보관합니다. 기존 NotebookLM의 `credential()`/`reserve()` 구현을 전용 디렉터리로 재사용하지만 NotebookLM 자격증명이나 로그인 프로필은 사용하지 않습니다. 결과 전송 전에 영수증을 디스크에 기록합니다. 재시작 시 **동일 영수증만 회신**하며 브라우저 작업은 재실행하지 않습니다. 실행 중 전원이 꺼져 완료 여부가 모호하면 `outcome_unknown`을 회신합니다.

서버는 새 도구와 `/station/web/worker` 경로를 실제 운영 후보에 연결해야 합니다. 소스 파일 보관, Linux 테스트, Windows 패키지 생성만으로 병원 PC 설치나 자동 왕복이 완료되었다고 판단하지 않습니다.

## 전달 패키지 계약

최상위 `실행.cmd`, `사용안내.txt`, `data/payload-manifest.json`이 필요합니다. data 아래 `station-web-worker`, `station-web`, `notebooklm-worker` 상대 경로를 유지합니다. manifest는 `{ "version": 1, "files": [{ "path": "station-web-worker/worker.mjs", "sha256": "…" }] }` 형식이며 실행에 필요한 현재 소스 파일의 실제 해시를 포함합니다. 실행기는 매 파일을 확인하고 `%LOCALAPPDATA%/JHStation/public-web-runtime/<manifest digest>`의 독립 후보 폴더로 복사합니다.

필수 런타임 파일은 worker/local/browser, station-web contract, NotebookLM local/session입니다. 설치기·설정 예시도 manifest에 포함합니다. 브라우저와 Playwright는 기존 PC 설치에서 읽습니다. 배포본에 토큰·계정·브라우저 프로필을 넣지 않습니다.
