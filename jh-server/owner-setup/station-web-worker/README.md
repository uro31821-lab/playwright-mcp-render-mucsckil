# JH Station 병원 PC 연결 설치

최종 Windows 패키지를 **전체 압축 풀기 → 실행.cmd**로 한 번 실행합니다. 설치 창을 열어 둔 상태에서 기본 브라우저에 표시되는 등록된 Google 계정으로 로그인하고 **이 PC 연결**을 승인합니다. 설치기가 승인 대기, PC 등록, 실제 웹 읽기와 서버 결과 회수, 로그인 시 자동 시작 등록을 같은 실행에서 이어갑니다.

등록 지문 복사, 서버 환경 변수 편집, RESULT 전달, 같은 설치기의 재실행은 정상 설치 절차에 포함되지 않습니다. PC의 Windows 로그인과 브라우저에서의 소유자 승인은 실제 사용자 확인이므로 설치기가 대신 승인하지 않습니다.

## 기존 환경 재사용

설치 진입점은 기존 Node로 실행하는 `install.mjs`입니다. PowerShell `.ps1` 파일 실행에 의존하지 않습니다. 기존 Node 22.13 이상, Playwright, Chrome 또는 Edge를 사용합니다. Node나 Playwright의 위치를 자동으로 확인하지 못했을 때만 기존 파일·폴더를 선택합니다. 새 앱이나 유료 API를 설치하지 않고, 진료 프로그램과 네트워크 설정을 변경하지 않습니다.

수신기는 서버로 나가는 HTTPS 연결만 사용합니다. 공개 웹 작업은 로그인 정보를 넣지 않은 새 브라우저 세션에서 검색·페이지 읽기로 제한됩니다. 메일 정리, 로그인된 계정의 변경, 예약·결제, 임의 셸 명령, 기존 Codex·Antigravity의 권한 확장은 이 버전의 작업 범위가 아닙니다.

## 한 번의 설치에서 확인하는 범위

1. 패키지 파일의 실제 SHA-256, 기존 실행 환경 및 브라우저 바이너리를 확인합니다.
2. 전용 자격증명을 Windows 현재 사용자 DPAPI로 보호합니다. 비밀값은 화면·로그·프로세스 인수에 표시하지 않습니다.
3. 기존 JH 서버의 정확한 승인 페이지를 기본 브라우저로 엽니다. 등록된 소유자의 Google 계정 확인과 PC 연결 승인을 기다립니다. 승인 대기는 최대 약 10분이며 Ctrl+C로 취소할 수 있습니다.
4. 서버 인증을 확인하고 실제 작업 큐에 고정된 공개 Google 홈페이지 읽기 검사를 접수합니다. 현재 PC의 Playwright가 페이지를 읽고 같은 작업 번호로 결과를 회신해야 통과합니다. 요청 번호와 실행 영수증을 보존하므로 통신이 끊겨도 브라우저 작업을 다시 실행하지 않습니다.
5. 검사 결과가 확인된 뒤 현재 Windows 사용자의 로그인 시 실행되는 `JHStation-PublicWeb` 예약 작업을 등록하고 시작합니다.

이 설치 검사는 **병원 PC에서 실행한 웹 읽기와 서버 결과 회수**를 확인합니다. 휴대폰 ChatGPT 대화 안에서 실제 요청을 보내고 답을 받는 확인은 별도이며, 설치 검사 성공을 해당 대화의 완료로 표시하지 않습니다.

## 결과와 중단

진행 상황은 설치 창과 로그에 한국어로 표시합니다. 정상·실패 결과는 압축 해제 폴더의 `RESULT.txt`에 남깁니다. 이전 결과는 별도 로그 이름으로 보존합니다. 중복 클릭, 설치기 시작 실패 또는 결과 쓰기 실패는 `%LOCALAPPDATA%/JHStation/delivery-results/<실행 ID>/RESULT.txt` 또는 표시된 임시 경로를 사용합니다. 저장 자체가 실패하면 `RESULT_WRITE_FAILED`를 표시합니다.

소유자 승인이 취소·만료되거나 브라우저·웹 확인이 실패하면 자동 시작을 등록하지 않습니다. 같은 이미 접수한 작업의 결과가 불분명한 상태에서 새 작업을 만들어 재실행하지 않습니다. 기본 브라우저 로그인에 필요한 사용자의 인증을 자동화하거나 PowerShell 실행 정책을 우회하지 않습니다.

기존 예약 작업이 다른 사용자 또는 다른 후보를 가리키면 덮어쓰지 않고 중단합니다. 같은 예약 작업과 실제 검사 영수증, 현재 서버 인증이 확인되면 기존 수신기를 재사용합니다. 이미 진행 중인 작업을 강제 종료하거나 같은 웹 검사를 다시 실행하지 않습니다. 명시적인 제거 요청에는 `실행.cmd --remove`로 이 사용자의 정확히 일치하는 자동 시작 등록만 제거합니다. 실행 중인 작업을 강제 종료하지 않으며 기존 Station 앱, 자격증명, 이전 결과를 보존합니다.

## 개발·지원 명령

| 명령 | 실제 범위 |
|---|---|
| `node worker.mjs --setup <절대 설정 경로>` | 소유자 승인 → 자동 등록 → 인증 → 실제 PC 웹 읽기·서버 결과 검사를 같은 실행에서 처리 |
| `--check` | 기존 Node·설정·Playwright·브라우저 파일 확인. 실제 브라우저 실행과 서버 접속은 별도 |
| `--probe` | 작업 배정 없이 기존 등록의 인증·heartbeat 확인 |
| `--once` | 미전송 영수증 회수 또는 작업 한 건 실행 |
| `--watch` | 기본 20초 폴링. 통신 오류는 최대 5분 간격, 401/403은 즉시 종료 |
| `--enroll` | 개발·지원용 전용 자격증명 생성/재사용 및 지문 조회. 정상 설치에서는 사용자가 실행하지 않음 |

`stateDirectory/station-web-worker` 아래 전용 자격증명, worker ID, 실행 예약 표식, 암호화된 설치 상태와 미전송 영수증을 보관합니다. 기존 NotebookLM의 `credential()`·`reserve()` 코드를 전용 디렉터리에서 재사용하지만 NotebookLM 자격증명이나 로그인 프로필은 사용하지 않습니다.

`setup-client.mjs`의 `runSetup`, `runEnrollment`, `runInstallationCheck`는 통신·브라우저 열기·시각·대기를 주입할 수 있습니다. 운영과 시험은 동일한 클라이언트 경로를 사용합니다. 고정 설치 검사는 기존 `runOne`과 Playwright 실행 경로를 통과하고, 같은 worker ID·hostname·task digest·작업 번호·원 실행 시각으로 회신을 검증합니다.

## 전달 패키지

최상위 `실행.cmd`, `사용안내.txt`, `data/payload-manifest.json`이 필요합니다. `data` 아래 `station-web-worker`, `station-web`, `notebooklm-worker` 상대 경로를 유지합니다. 내부 manifest는 `{ "version": 1, "files": [{ "path": "station-web-worker/worker.mjs", "sha256": "…" }] }` 형식입니다.

필수 런타임은 worker/local/browser/setup-client, station-web contract, NotebookLM local/session의 7개 모듈입니다. `station-web-worker/install.mjs`를 포함해 최소 8개 manifest entries가 필요하고 설정 예시까지 9개를 권장합니다. 과거 `install.ps1`은 최종 패키지에 넣지 않습니다. 테스트·Windows CI harness·README·최상위 CMD·manifest 자신도 내부 payload 목록에서 제외합니다. 최상위 CMD를 ASCII/CRLF로 materialize한 뒤 실제 전달 bytes의 해시를 계산합니다. 설치기는 Node 기본 모듈만 사용하므로 manifest 누락 상태에서도 설명과 RESULT를 기록할 수 있습니다.

Windows CI에서는 실제 CMD → Node 설치기의 한글·공백 경로 실행, 전체 파일 복사와 설정 단계, 통제된 worker 실패 뒤 자동 시작 미등록을 확인합니다. 별도의 임시 CI 예약 작업으로 같은 XML의 현재 사용자·InteractiveToken·LeastPrivilege 등록과 실행을 검사하고 즉시 해당 시험 등록만 제거합니다. 운영 `JHStation-PublicWeb` 작업은 CI 시험에서 변경하지 않습니다. Windows 전용 DPAPI 검사는 실제 현재 사용자 암호화와 별도 프로세스의 복호화를 확인합니다. Linux에서 이 검사들이 건너뛰어지면 Windows 검증 완료로 보고하지 않습니다.
