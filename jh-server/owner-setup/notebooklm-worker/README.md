# 개인 NotebookLM 실행기

개인 PC에서 JH에 배정된 PDF 한 건을 지정한 NotebookLM 노트북에 등록하고, 질문 한 건의 답변과 클릭해서 확인한 인용을 회신합니다. 기존 전용 Chrome 또는 Edge 프로필, 같은 사용자의 Gemini 로그인, 소유자 한 명에게만 제한 공유된 노트북이 필요합니다. Gemini의 모델 호출이나 API 키는 사용하지 않습니다.

## 설치와 연결

1. 기존 Station 설치에서 Node 22.13 이상과 Playwright를 확인합니다. 이 디렉터리는 기존 설치 경로의 별도 하위 폴더에 놓습니다. Node가 해당 설치의 Playwright를 찾을 수 있어야 합니다.
2. 원본 판독에는 기존 Poppler의 `pdftotext`를 사용합니다. Windows에 없으면 Mozilla가 npm에 배포한 `pdfjs-dist@5.6.205`를 별도 디렉터리에 풀고 `node setup-reader.mjs "<패키지의 절대 경로>"`를 실행합니다. 설치기는 두 브라우저 모듈과 Apache 2.0 라이선스의 해시를 확인합니다. 이후 PDF 판독은 PC 안의 별도 로그인 없는 브라우저에서 진행합니다.
3. 같은 Windows 사용자로 기존 Gemini 소유자 JSON 설정을 별도 파일에 복사하고 아래 필드 세 개를 추가합니다. `stateDirectory`, `ownerEmail`, 선택적인 `browserChannel`과 `accountSlot`은 기존 값을 사용합니다. 추가 설정과 기기 자격증명은 해당 PC에 보관합니다.

| 필드 | 의미 |
|---|---|
| `stationOrigin` | 직접 관리하는 JH 서비스의 HTTPS 원점. 예시 `https://station.example.test` |
| `notebookUrl` | 소유자가 지정한 NotebookLM 노트북 URL |
| `notebookTitle` | 실제 화면에 표시되는 노트북 제목 |
| `pdfTextExecutable` | 선택 사항. 기존 `pdftotext.exe`가 검색 경로에 없을 때의 절대 경로 |

4. `node worker.mjs --enroll "<설정 파일 절대 경로>"`를 실행합니다. 표시된 SHA-256 지문만 서버의 `JH_NOTEBOOKLM_WORKER_TOKEN_SHA256`에 등록합니다. 토큰은 기기에서 무작위로 생성되며 Windows의 현재 사용자 DPAPI로 보호됩니다. POSIX의 자격증명 파일 권한은 0600입니다. 같은 서비스에 다시 등록하면 기존 지문이 나옵니다.
5. `node worker.mjs --check "<설정 파일 절대 경로>"`에서 `private_owner_verified`를 확인합니다. 같은 전용 프로필을 연 다른 프로그램이 있으면 해당 창에서 진행 중인 작업을 마친 뒤 닫습니다.
6. `node worker.mjs --watch "<설정 파일 절대 경로>"`로 대기합니다. PC가 깨어 있고 프로세스가 실행되는 동안 정상 상태에서 20초마다 지정 서버에 확인합니다. 이 후보는 인증된 연결 사전 점검에 실패한 경우(작업 수신 요청 전)만 20~60초 간격으로 대기하며 연결 회복 뒤 소유자와 노트북을 재검증합니다. 작업 접수 또는 결과 전달이 불확실한 경우에는 기존 중복 실행 방지 경계를 그대로 유지합니다. 인증 실패나 사전 점검 미지원은 자동으로 우회하지 않습니다. 대기하는 동안 브라우저 창을 표시하지 않으며, 확인과 업무 사이에는 다른 비서가 전용 프로필을 쓸 수 있습니다. 단일 확인에는 `--once`를 사용합니다. 대기는 Ctrl+C로 종료할 수 있습니다.

진단용 `node worker.mjs --probe "<설정 파일 절대 경로>"`는 기존 설정과 등록 자격증명으로 서버의 연결 응답만 확인합니다. 디렉터리·자격증명을 생성하지 않고 브라우저를 열거나 작업을 받지 않습니다. `server_reachable`은 서버 인증 통신 성공이며 Google 계정·노트북·실행 준비를 증명하지 않습니다. 기존 `--check`로 계정과 노트북을 별도 확인합니다. 이 기능은 호환 서버에 먼저 반영한 뒤 전용 실행기 소스를 검토·적용해야 하며 현재 설치본이 자동으로 수정된 것은 아닙니다. 공개 웹 수신기는 변경하지 않습니다.

## Windows 자동 시작 (기존 설치 유지)

통합기획서의 휴대폰 입출력 원칙에 따라 매번 바로가기를 실행하지 않는 전용 자동 시작 경로를 추가합니다. 기존 PC에서 현재 사용자의 이미 등록된 단일 NotebookLM 폴더와 정확한 검토 실행기 파일을 확인한 후 `auto-start.mjs --inspect`로 상태를 읽습니다. 최초 현장 반영 승인 후에만 `auto-start.mjs --enable`을 실행합니다. `JHStation-NotebookLM` 예약 작업을 같은 Windows 사용자의 로그인 시, 일반 사용자 권한으로 실행하도록 한 번 등록하고 시작합니다. 기존 공개 웹 작업과 충돌 시 덮어쓰지 않으며 동일 예약 작업의 중복 실행을 차단합니다. Antigravity는 승인된 현장 적용과 유지보수에만 사용합니다. 일상 실행은 Antigravity에 의존하지 않습니다.

작업 접수 전 통신 장애는 #330의 대기·재확인 기능이 복구합니다. 인증 실패 또는 불확실한 작업 접수·결과에는 자동 재실행을 추가하지 않습니다. PC 전원 및 해당 사용자 로그인 상태가 필요합니다. 예약 작업 등록과 시작 요청은 실제 NotebookLM 준비 상태가 아니며 서버에서 별도로 확인해야 합니다. 적용 순서, 보안 및 복구 기준은 [현장 적용 계약](./ANTIGRAVITY_AUTO_START.md)을 따릅니다. 현재 설치본에 자동 적용됐다는 뜻은 아닙니다.

등록할 PDF에서 텍스트를 추출할 수 있으면 파일과 노트북을 대조한 뒤 질문합니다. 동일한 이름의 자료가 이미 있으면 기존 자료가 같은 PDF인지 확정할 수 없어 `existing_source_identity_unverified`로 보고합니다. 전송 결과가 불분명하면 동일 질문의 자동 재전송을 차단합니다. 서버와 PC의 일반 실행 로그에는 파일 본문, 로그인 자격증명, 답변을 기록하지 않습니다.

[Mozilla PDF.js](https://github.com/mozilla/pdf.js) · [고정된 npm 배포판](https://www.npmjs.com/package/pdfjs-dist/v/5.6.205)
