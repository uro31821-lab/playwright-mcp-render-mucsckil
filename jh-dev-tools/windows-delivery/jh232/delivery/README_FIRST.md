# JH232 카메라 설정 회신 수정 — 원래 PC에서 업데이트

JH 카메라가 현재 적용된 모드와 색감 값을 돌려주도록 보완한 업데이트입니다. 대상은 `jh231-saved-post-target-secure56`가 설치된 휴대폰이며, 목적 버전은 **232 / jh232-camera-readbackv2-secure56**입니다.

## 실행

1. 기존 JH 앱을 서명했던 원래 Windows PC에서 ZIP 전체를 짧은 로컬 폴더(예: `C:\JH232`)에 압축 해제합니다.
2. 원래 휴대폰 한 대만 USB로 연결하고 휴대폰에서 USB 디버깅 연결을 허용합니다. 기존 앱과 앱 데이터는 유지합니다.
3. `실행.cmd`를 한 번 실행합니다. 준비된 APK를 원래 PC의 기존 서명키로 서명한 뒤, 현재 설치된 231 앱의 버전·인증서·내용을 대조하고 업데이트를 한 번 시도합니다.
4. 화면에 표시된 `RESULT_PATH`와 `BOOTSTRAP_RESULT_PATH`에서 이번 실행 결과를 확인합니다.
5. 설치 확인 뒤 JH 카메라를 열어 현재 설정값 회신을 확인합니다. 설치 성공과 실제 카메라 설정 적용 확인은 각각 기록합니다.

## 결과의 의미

- `PASS_UPDATE_INSTALLED_VERIFIED`: 업데이트 후 앱 ID·버전232·기존 인증서·설치 APK SHA-256을 확인했습니다.
- `ALREADY_INSTALLED_VERIFIED_NO_INSTALL`: 같은 APK가 이미 설치되어 추가 설치를 하지 않았습니다.
- `BLOCKED_NO_INSTALL`: 설치 전에 조건이 맞지 않아 중단했습니다. 이번 결과의 `REASON`을 확인합니다.
- `UPDATE_OUTCOME_UNCONFIRMED_NO_RETRY` 또는 `UNKNOWN...`: 결과가 확정되지 않았습니다. 실행을 반복하지 말고 이번 결과 파일로 이어서 확인합니다.

같은 231 이름이어도 설치된 앱 내용이 원본과 다르면 업데이트하지 않습니다. 기존 키를 찾지 못하면 새 키를 생성하지 않습니다. 기존 앱을 삭제하거나 데이터를 지우지 않습니다.

## 검증 자료

원본 231 APK를 기준으로 카메라 상태 반환 메서드, 앱 버전 정보, release 정보, 변경된 DEX에 대응하는 baseline profile checksum을 보완했습니다. 원래 소스 원장은 `SOURCE_LOCK.json`에 그대로 보존합니다. 바이너리 수정의 부모·후보·전체 APK entry 해시와 검증 기록은 `BINARY_PATCH_PROVENANCE.json`에 있습니다. 이 원장은 새로운 전체 Android 소스 빌드가 수행됐다는 뜻이 아닙니다.

실행기는 지정된 네 entry 외의 내용 보존, 후보 APK 전체 entry 원장, 현재 설치된 부모 APK 원장, 원래 인증서를 대조합니다. 도구가 필요로 하는 입력 규격은 `BINARY_PATCH_PROVENANCE_FORMAT.md`에 정리했습니다.

## 기존 자료와 환경

각 실행은 새 RUN_ID와 새 결과 경로를 사용하며 기존 결과·서명 APK·부분 파일을 덮어쓰지 않습니다. 정확히 일치하는 기존 서명 APK는 검증 후 재사용합니다. 설치 시도 기록은 기존 JH 기록 위치와 식별 규칙을 유지해 같은 입력의 자동 재시도를 막습니다.

Windows PowerShell 5.1, 원래 PC의 JDK/keytool, Android SDK의 adb/aapt/apksigner, 기존 JH 서명키 위치 기록이 필요합니다. 비밀번호·개인키는 전송하지 않습니다. 기존 Windows 오류 점검 기준 이후 Kernel-Power 또는 Bugcheck가 있으면 원래 검사에 따라 중단합니다.

