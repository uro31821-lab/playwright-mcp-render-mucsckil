# JH232 binary patch provenance 계약

이 문서는 설치 실행기의 정확한 입력 규격이다. 부모 SOURCE_LOCK은 231 원문이며 새 APK를 전체 소스로 다시 빌드한 기록으로 사용하지 않는다.

## Delivery pins

파일: DELIVERY_PINS.json. schema는 `JH232_BINARY_PATCH_RELEASE_PINS_V1`이다. 정확한 최상위 필드는 다음 11개다.

`schema, package, fromVersion, fromName, toVersion, toName, unsignedSha256, unsignedBytes, sourceLockSha256, binaryPatchProvenanceSha256, certificateSha256`

부모는 231 / jh231-saved-post-target-secure56, 목적은 232 / jh232-camera-readbackv2-secure56다. APK SHA·크기는 실제 최종 unsigned APK에서, provenance SHA는 실제 provenance 파일에서 계산한다. 임시 production pin은 허용하지 않는다.

부모 고정값:

- APK SHA-256: `3e198708012ad2cc49dea6b8d28bf9ca7804a53ad7e0e08e76d4461aa32dcc88`
- APK 크기: 122981568 bytes
- SOURCE_LOCK SHA-256: `cb930936ff066f3a93e72718bb95d2c101b3fb5fb19d7871194fe22de37e2317`
- 원래 인증서 SHA-256: `7cc577efe48e865fdbe799b92aa9edf89724631361ae97979f2b8e4a940a288b`

## Provenance의 정확한 형태

파일: payload/BINARY_PATCH_PROVENANCE.json. schema는 `JH232_CAMERA_READBACK_BINARY_PATCH_PROVENANCE_V1`이다. 정확한 최상위 필드는 다음 8개다.

`schema, parent, candidate, changedEntries, patch, manifest, baselineProfile, validation`

| 객체 | 필드와 의미 |
| --- | --- |
| parent | package, versionCode, versionName, apkSha256, apkBytes, sourceLockSha256, entries |
| candidate | package, versionCode, versionName, apkSha256, apkBytes, entries |
| 각 entries 원소 | name, bytes, sha256 |
| patch 필수 정보 | classDescriptor, methodName, statusFields. 추가 검증 기록을 보존할 수 있다. |
| manifest | 실제 producer 증거 객체. versionCode와 versionName을 목적 앱에 대조한다. |
| baselineProfile | 실제 producer의 profile 변경 증거 객체 |
| validation | 실제 producer 검증 결과 객체 |

`manifest`, `baselineProfile`, `validation` 객체를 생략하지 않는다. 이 객체의 성공 플래그가 실행기의 직접 APK·원장 검사를 대신하지 않는다.

목표 클래스는 `Lcom/jh/photomaster/MainActivity;`, 목표 메서드는 `goalStatus$lambda$0$0`이다. statusFields는 정확히 `actualMode`, `actualStyle` 두 항목이다.

허용 변경 entry는 정확히 다음 네 개다.

- AndroidManifest.xml
- assets/dexopt/baseline.prof
- assets/jh-release.json
- classes4.dex

부모와 후보 entry 집합은 같아야 하고 네 entry는 실제로 달라야 한다. 이외의 모든 entry는 크기와 SHA가 같아야 한다. 특히 baseline.profm 및 일반 META-INF entry는 그대로 보존한다.

## 직접 검증 순서

1. pins의 정확한 schema·필드 집합·앱·버전·인증서·해시 형식을 확인한다.
2. unsigned APK와 부모 SOURCE_LOCK의 실제 SHA·크기를 확인한다.
3. provenance의 실제 SHA·크기·정확한 schema를 확인한다.
4. 부모 APK·부모 SOURCE_LOCK을 고정된 원본에 연결하고 후보를 실제 pins에 연결한다.
5. entry 중복·경로·크기·SHA 형식을 검사하고 부모/후보의 변경 집합이 네 개뿐인지 확인한다.
6. 실제 후보 APK의 전체 비디렉터리 ZIP entry를 candidate 원장과 대조한다.
7. 기존 방식으로 목적 metadata·기존 인증서·서명 전후 payload 동일성을 확인한다.
8. 현재 설치된 앱이 부모231이면, 읽어 온 BEFORE-installed-base.apk의 전체 entry를 parent 원장과 대조한다.
9. 기존 durable journal을 남긴 뒤 한 번의 install -r과 정확한 설치 APK SHA readback을 수행한다. 동일한 목적232가 이미 설치돼 있으면 기존 정확 APK 검증 후 설치를 생략한다.

원래 실행기는 V1 서명을 비활성화하고 V2/V3 서명을 사용하므로 새 서명 ZIP entry를 만들지 않는다. 따라서 원래의 전체 entry 비교 규칙을 유지한다. META-INF 전체를 제외하거나 알 수 없는 entry를 무시하지 않는다.

기존 `Local\JH231_ORIGINAL_CERT_SIGN_UPDATE_V1` named mutex, signer locator, 인증서, 임시 비밀 환경변수 정리, journal key·경로·device digest 도메인, CrashBaseline, 결과·부분 파일 보존 조건을 유지한다. 실행기의 새판 번호로 이 보안 경로를 일괄 치환하지 않는다.

## 시험 경계

Windows fixture는 서로 다른 synthetic parent231/candidate232를 만들고 기대 부모 SHA·크기·원장 SHA 변수만 synthetic 입력으로 설정한다. production validator 함수는 교체하지 않는다. 실제 키·APK·기기 대신 무해한 native handler를 사용한다.

기존 44개 사례를 유지하고 provenance 및 설치 부모 payload의 정상·실패 경계 12개를 추가했다. 실제 통과 여부는 Windows PowerShell 5.1 파서와 실행 기록으로 판정한다. Linux의 파일·해시·정적 확인을 Windows 실행 성공으로 취급하지 않는다.

