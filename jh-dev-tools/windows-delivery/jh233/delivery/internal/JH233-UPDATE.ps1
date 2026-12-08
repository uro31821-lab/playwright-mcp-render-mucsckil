param([ValidatePattern('^[a-f0-9]{32}$')][string]$RunId = [Guid]::NewGuid().ToString('N'))
# JH233 camera sequence binary patch. Original PC only; no remote key transfer.
# Pins MUST bind the reviewed unsigned binary patch and its parent provenance.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$PackageId = 'com.koreanlifehub.bridge'
$FromVersion = '232'
$FromName = 'jh232-camera-readbackv2-secure56'
$ToVersion = '233'
$ToName = 'NOT_LOADED'
$ExpectedUnsignedSha = 'NOT_LOADED'
$ExpectedUnsignedBytes = [int64]0
$ExpectedSourceLockSha = 'NOT_LOADED'
$ExpectedBinaryProvenanceSha = 'NOT_LOADED'
$ExpectedHistoryBindingSha = '7c1c00e28ff0388e21219b350b5f7f67f487fa99080604d032bf52ce9835ee7d'
$ParentUnsignedSha = '42717011242945713e80a5b2f9697ea8f01e7f346eb33ba3c2ea6d1dd113aac7'
$ParentUnsignedBytes = [int64]122965660
$ParentSourceLockSha = 'cb930936ff066f3a93e72718bb95d2c101b3fb5fb19d7871194fe22de37e2317'
$ParentEntryRecords = $null
$CandidateEntryRecords = $null
$AllowedPatchEntries = @('AndroidManifest.xml','assets/dexopt/baseline.prof','assets/jh-release.json','classes4.dex')
$AllowedPatchClasses = @('Lcom/koreanlifehub/bridge/kabiseo/contract/CameraConfigGate;','Lcom/koreanlifehub/bridge/kabiseo/contract/CameraCommandLedger;','Lcom/koreanlifehub/bridge/kabiseo/runtime/SharedPrefsCameraCommandLedger;','Lcom/koreanlifehub/bridge/kabiseo/runtime/SharedPrefsCameraCommandLedger$Companion;','Lcom/jh/photomaster/MainActivity;')
$Certificate = '7cc577efe48e865fdbe799b92aa9edf89724631361ae97979f2b8e4a940a288b'
$ExpectedCertificate = $Certificate
$CrashBaseline = [datetime]'2026-11-22T15:00:55'
$DeliveryRoot = Split-Path -Parent $PSScriptRoot
$HistoryHash=''
$EventSummary=''
$EventTimeText=''
$Status = 'BLOCKED_NOT_STARTED'
$Stage = 'INIT'
$Reason = 'NOT_STARTED'
$SignedSha = 'NOT_VERIFIED'
$SignedFile = 'NOT_CREATED'
$SignAttempted = $false
$InstallAttempted = $false
$AdbInstallStarted = $false
$InstallApproval = 'NOT_REQUESTED'
$ApprovalBinding = ''
$ApprovedFileGuard = $null
$DeviceReadback = 'NOT_RUN'
$AttemptRecord = 'NOT_CREATED'
$KeySource = 'NOT_READ'
$ScratchFolder = $null
$CreatedTempFile = $null
$RunLock = $null
$Mutex = $null
$OwnsMutex = $false
$ResultSaved = $false
$ActualResultPath = 'NOT_SAVED'
$SecretVars = @('JH231_LOCAL_KS_PASSWORD','JH231_LOCAL_KEY_PASSWORD')
$Checks = New-Object 'System.Collections.Generic.List[string]'

function Evidence([string]$Name,[string]$Value) { $script:Checks.Add($Name + ': ' + $Value) }
function AddLog([string]$Field,[string]$Value) { Evidence $Field $Value }
function Sha256([string]$File) { return (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash.ToLowerInvariant() }
function Hash256([string]$File) { return Sha256 $File }
function TextSha([string]$Value) {
    $hasher = [Security.Cryptography.SHA256]::Create()
    try { return ([BitConverter]::ToString($hasher.ComputeHash([Text.Encoding]::UTF8.GetBytes($Value)))).Replace('-','').ToLowerInvariant() }
    finally { $hasher.Dispose() }
}
function ExecNative([string]$Exe,[string[]]$Arguments) {
    $priorEap = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        $nativeLines = @(& $Exe @Arguments 2>&1 | ForEach-Object { $_.ToString() })
        $nativeExit = $LASTEXITCODE
    } finally { $ErrorActionPreference = $priorEap }
    return [pscustomobject]@{Code=$nativeExit;Output=($nativeLines -join "`n")}
}
function WriteNewUtf8([string]$Path,[string]$Text) {
    $writer = $null
    try {
        $writer = [IO.FileStream]::new($Path,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
        $bytes = ([Text.UTF8Encoding]::new($false)).GetBytes($Text)
        $writer.Write($bytes,0,$bytes.Length)
        $writer.Flush($true)
    } finally { if($null -ne $writer) { $writer.Dispose() } }
}
function ReportDirectories {
    $dirs = New-Object 'System.Collections.Generic.List[string]'
    $dirs.Add((Join-Path $DeliveryRoot ('runs\'+$RunId)))
    if($env:LOCALAPPDATA) { $dirs.Add((Join-Path $env:LOCALAPPDATA ('JH\delivery-results\'+$RunId))) }
    $dirs.Add((Join-Path ([IO.Path]::GetTempPath()) ('JH233-result-'+$RunId)))
    return $dirs.ToArray()
}
function SaveResult {
    $report = New-Object 'System.Collections.Generic.List[string]'
    foreach($line in @(
        'REPORT_KIND: JH233_SIGN_UPDATE_RESULT_V1',('RUN_ID: '+$RunId),
        ('UTC: '+[DateTime]::UtcNow.ToString('o')),('STATUS: '+$script:Status),
        ('STAGE: '+$script:Stage),('REASON: '+$script:Reason),
        ('APP_ID: '+$PackageId),('EXPECTED_FROM_VERSION: '+$FromVersion),('EXPECTED_TO_VERSION: '+$ToVersion),
        ('UNSIGNED_APK_SHA256: '+$ExpectedUnsignedSha),('SOURCE_LOCK_SHA256: '+$ExpectedSourceLockSha),
        ('EXPECTED_ORIGINAL_CERT_SHA256: '+$Certificate),('SIGNED_APK_SHA256: '+$script:SignedSha),
        ('USER_INSTALL_APPROVAL: '+$script:InstallApproval),('UPDATE_ATTEMPTS: '+[int]$script:AdbInstallStarted),
        ('SIGN_ATTEMPT_STARTED: '+$script:SignAttempted),('INSTALL_ATTEMPT_STARTED: '+$script:InstallAttempted),
        ('ADB_INSTALL_COMMAND_DISPATCHED: '+$script:AdbInstallStarted),('INSTALL_ATTEMPT_LEDGER: '+$script:AttemptRecord),
        ('DEVICE_READBACK: '+$script:DeviceReadback),'APK_REBUILD: NOT_RUN',
        'APP_UNINSTALL_OR_DATA_CLEAR: NEVER','AUTOMATIC_REPLAY: NEVER','KEY_UPLOAD: NEVER',
        'PHONE_FEATURE_E2E: NOT_RUN','SERVER_DEPLOY: NOT_RUN')) { $report.Add($line) }
    foreach($entry in $script:Checks) { $report.Add($entry) }
    $hint=switch($script:Reason) {
        'USER_DECLINED_NO_INSTALL' { '설치를 취소했습니다. 기존 앱을 그대로 유지합니다.' }
        'USB_AUTHORIZATION_REQUIRED' { '휴대폰에서 이 PC의 USB 디버깅 연결을 허용했는지 확인하세요.' }
        'REQUIRE_EXACTLY_ONE_AUTHORIZED_USB_DEVICE' { '휴대폰 한 대만 데이터 전송이 가능한 USB 케이블로 연결하세요.' }
        'USB_DEVICE_REQUIRED' { 'USB로 연결된 원래 휴대폰 한 대를 확인하세요.' }
        'ANDROID_SDK_TOOLS_NOT_FOUND' { '기존 Android SDK와 adb, aapt, apksigner가 있는 원래 PC인지 확인하세요.' }
        'EXACT_JH222_SIGNER_LOCATOR_NOT_FOUND_OR_INVALID_NO_SIGN' { '이 PC에서 기존 JH 키 위치를 확인하지 못했습니다. 원래 서명한 PC와 Windows 계정을 확인하세요.' }
        'EXACT_LOCATOR_PRESENT_BUT_LOCAL_PASSWORD_UNAVAILABLE_OR_INVALID' { '기존 키를 열 수 없습니다. 비밀번호는 해당 PC에서만 확인하세요.' }
        'NEW_WINDOWS_EVENT_AFTER_FIX1_STOP' { 'FIX1 중단 뒤 새 종료 기록이 있습니다. 설치를 멈췄습니다. 마지막 기록 시각을 확인하세요.' }
        'WINDOWS_EVENT_HISTORY_CHANGED_STOP' { '종료 기록의 건수나 내용이 달라졌습니다. 로그를 지우지 말고 이 화면을 확인하세요.' }
        'PRIOR_RUN_RECEIPT_INVALID' { '기존 FIX1 중단 기록을 대조하지 못했습니다. 이전 결과를 보존하고 이 화면을 알려주세요.' }
        'PRIOR_RUN_RECEIPT_UNAVAILABLE' { '같은 Windows 계정의 FIX1 결과 두 개를 읽지 못했습니다. 기존 결과는 지우지 마세요.' }
        'WINDOWS_EVENT_FIELDS_UNAVAILABLE' { 'Windows 종료 기록의 시각이나 번호를 확인할 수 없어 중단했습니다.' }
        'WINDOWS_EVENT_LOG_UNAVAILABLE_STOP' { 'Windows 시스템 로그를 읽을 수 없어 설치하지 않았습니다.' }
        'INSTALL_INTENT_ALREADY_EXISTS_OR_JOURNAL_FAILED_NO_RETRY' { '같은 설치 시도 기록이 있거나 기록할 수 없습니다. 기존 기록을 지우지 말고 결과부터 확인하세요.' }
        'LOCAL_APPROVAL_WINDOW_UNAVAILABLE' { 'Windows에서 승인 창을 표시할 수 없어 설치하지 않았습니다.' }
        'LOCAL_APPROVAL_EXPIRED_OR_CHANGED' { '5분이 지났거나 대상이 바뀌어 설치하지 않았습니다.' }
        'CURRENT_PHONE_VERSION_DIFFERS_NO_INSTALL' { '휴대폰에 설치된 앱이 지정된 JH 232 원본과 다릅니다.' }
        'CURRENT_PHONE_ALREADY_HAS_EXACT_SIGNED_APK' { '이 휴대폰에 같은 JH 233이 이미 설치되어 있습니다.' }
        'ONE_UPDATE_AND_EXACT_INSTALLED_APK_READBACK' { '휴대폰에서 JH 233 설치를 확인했습니다. 같은 명령의 연속 설정은 휴대폰에서 별도로 확인하세요.' }
        default { '위의 상태와 사유 코드를 확인하세요. 키나 비밀번호를 보내지 마세요.' }
    }
    if($script:Status -ceq 'UPDATE_OUTCOME_UNCONFIRMED_NO_RETRY') { $hint='설치 결과를 확인할 수 없습니다. 다시 실행하지 말고 이번 결과를 확인하세요.' }
    $report.Add('안내  '+$hint)
    $reportText = ($report.ToArray() -join "`r`n")+"`r`n"
    foreach($dir in @(ReportDirectories)) {
        try {
            if(-not (Test-Path -LiteralPath $dir -PathType Container)) { $null=New-Item -Path $dir -ItemType Directory -Force -ErrorAction Stop }
            $file = Join-Path $dir 'RESULT.txt'
            WriteNewUtf8 $file $reportText
            $script:ActualResultPath = $file
            $script:ResultSaved = $true
            Write-Host ('RESULT_PATH: '+$file)
            return
        } catch { }
    }
    Write-Host 'RESULT_WRITE_FAILED'
}
function LoadReleasePins {
    $pinPath=Join-Path $DeliveryRoot 'DELIVERY_PINS.json'
    if(-not (Test-Path -LiteralPath $pinPath -PathType Leaf)) { throw 'RELEASE_PINS_MISSING_EXTRACT_ALL' }
    $pinInfo=Get-Item -LiteralPath $pinPath -ErrorAction Stop
    if($pinInfo.Length -lt 2 -or $pinInfo.Length -gt 4096 -or ($pinInfo.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'RELEASE_PINS_TYPE_OR_SIZE_REJECTED' }
    if((Sha256 $pinPath) -cne 'd579b705e33f22878450d972ac8928da35ffa559a3eec1642b19980549a35763') { throw 'REVIEWED_PINS_MISMATCH' }
    $pins=Get-Content -LiteralPath $pinPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $pinNames=@($pins.PSObject.Properties.Name | Sort-Object)
    $expectedNames=@('schema','package','fromVersion','fromName','toVersion','toName','unsignedSha256','unsignedBytes','sourceLockSha256','binaryPatchProvenanceSha256','historyBindingSha256','certificateSha256' | Sort-Object)
    if(($pinNames -join '|') -cne ($expectedNames -join '|') -or $pins.schema -cne 'JH233_BINARY_PATCH_RELEASE_PINS_V1' -or
       $pins.package -cne $PackageId -or [string]$pins.fromVersion -cne $FromVersion -or $pins.fromName -cne $FromName -or
       [string]$pins.toVersion -cne $ToVersion -or $pins.certificateSha256 -cne $Certificate -or
       $pins.historyBindingSha256 -cne $ExpectedHistoryBindingSha -or
       [string]$pins.unsignedBytes -cnotmatch '^[1-9][0-9]{0,9}$') { throw 'CANDIDATE_PINS_NOT_FINALIZED_NO_ACTION' }
    $script:ToName=[string]$pins.toName
    $script:ExpectedUnsignedSha=[string]$pins.unsignedSha256
    $script:ExpectedUnsignedBytes=[int64]$pins.unsignedBytes
    $script:ExpectedSourceLockSha=[string]$pins.sourceLockSha256
    $script:ExpectedBinaryProvenanceSha=[string]$pins.binaryPatchProvenanceSha256
}
function AssertPinsAndInput {
    LoadReleasePins
    if($ExpectedUnsignedSha -cnotmatch '^[a-f0-9]{64}$' -or $ExpectedSourceLockSha -cnotmatch '^[a-f0-9]{64}$' -or
        $ExpectedBinaryProvenanceSha -cnotmatch '^[a-f0-9]{64}$' -or
        $ExpectedUnsignedBytes -le 0 -or $ToName -cne 'jh233-camera-sequencev1-secure56') { throw 'CANDIDATE_PINS_NOT_FINALIZED_NO_ACTION' }
    if($DeliveryRoot.Length -gt 140) { throw 'EXTRACT_PATH_TOO_LONG_USE_SHORT_LOCAL_PATH' }
    foreach($rel in @('사용안내.txt','README_FIRST.md','POWER_SHELL_ERROR_CHECKLIST.txt','data\app-release-unsigned.apk','data\SOURCE_LOCK.json','data\BINARY_PATCH_PROVENANCE.json','data\HISTORY_BINDING.json')) {
        $file = Join-Path $DeliveryRoot $rel
        if(-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw 'REQUIRED_DELIVERY_FILE_MISSING_EXTRACT_ALL' }
        if(((Get-Item -LiteralPath $file).Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'DELIVERY_REPARSE_FILE_REJECTED' }
    }
    $null=Read-Jh233HistoryBinding
    $unsigned = Join-Path $DeliveryRoot 'data\app-release-unsigned.apk'
    $sourceLock = Join-Path $DeliveryRoot 'data\SOURCE_LOCK.json'
    if((Sha256 $unsigned) -cne $ExpectedUnsignedSha -or (Get-Item -LiteralPath $unsigned).Length -ne $ExpectedUnsignedBytes -or
        (Sha256 $sourceLock) -cne $ExpectedSourceLockSha) { throw 'PINNED_UNSIGNED_APK_OR_SOURCE_LOCK_MISMATCH' }
    AssertBinaryPatchProvenance (Join-Path $DeliveryRoot 'data\BINARY_PATCH_PROVENANCE.json') $unsigned
    Evidence 'EXACT_UNSIGNED_INPUT_PARENT_LOCK_AND_BINARY_PROVENANCE' 'PASS'
    return $unsigned
}

function AssertExactProperties([object]$Value,[string[]]$Names,[string]$Reason) {
    if($null -eq $Value) { throw $Reason }
    $actual=@($Value.PSObject.Properties.Name | Sort-Object -CaseSensitive)
    $expected=@($Names | Sort-Object -CaseSensitive)
    if(($actual -join '|') -cne ($expected -join '|')) { throw $Reason }
}
function ReadEntryRecordMap([object]$Records,[string]$ReasonPrefix) {
    $items=@($Records)
    if($items.Count -lt 1 -or $items.Count -gt 4096) { throw ($ReasonPrefix+'_ENTRY_COUNT_INVALID') }
    $entryMap=[Collections.Generic.Dictionary[string,object]]::new([StringComparer]::Ordinal)
    foreach($record in $items) {
        AssertExactProperties $record @('name','bytes','sha256') ($ReasonPrefix+'_ENTRY_SCHEMA_INVALID')
        if($record.name -isnot [string] -or $record.name.Length -lt 1 -or $record.name.Length -gt 1024 -or
           $record.name.StartsWith('/') -or $record.name.EndsWith('/') -or $record.name.Contains('\') -or
           $record.name -cmatch '(^|/)\.\.?(/|$)|[\x00-\x1f\x7f]|^[A-Za-z]:' -or
           [string]$record.bytes -cnotmatch '^(0|[1-9][0-9]{0,9})$' -or
           [string]$record.sha256 -cnotmatch '^[a-f0-9]{64}$' -or $entryMap.ContainsKey($record.name)) {
            throw ($ReasonPrefix+'_ENTRY_RECORD_INVALID')
        }
        $entryMap.Add($record.name,$record)
    }
    return ,$entryMap
}
function AssertArchiveEntryMap([string]$Apk,[object]$EntryMap,[string]$ReasonPrefix) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive=$null
    try {
        $archive=[IO.Compression.ZipFile]::OpenRead($Apk)
        $entries=@($archive.Entries | Where-Object { -not $_.FullName.EndsWith('/') })
        if($entries.Count -ne $EntryMap.Count) { throw ($ReasonPrefix+'_ENTRY_SET_MISMATCH') }
        $seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
        foreach($entry in $entries) {
            if(-not $seen.Add($entry.FullName) -or -not $EntryMap.ContainsKey($entry.FullName)) {
                throw ($ReasonPrefix+'_ENTRY_SET_MISMATCH')
            }
            $expected=$EntryMap[$entry.FullName]
            if($entry.Length -ne [int64]$expected.bytes) { throw ($ReasonPrefix+'_ENTRY_SIZE_MISMATCH') }
            $stream=$null;$hasher=$null
            try {
                $stream=$entry.Open();$hasher=[Security.Cryptography.SHA256]::Create()
                $hash=[BitConverter]::ToString($hasher.ComputeHash($stream)).Replace('-','').ToLowerInvariant()
                if($hash -cne [string]$expected.sha256) { throw ($ReasonPrefix+'_ENTRY_HASH_MISMATCH') }
            } finally { if($stream){$stream.Dispose()};if($hasher){$hasher.Dispose()} }
        }
    } finally { if($archive){$archive.Dispose()} }
}
function AssertBinaryPatchProvenance([string]$Path,[string]$Unsigned) {
    $info=Get-Item -LiteralPath $Path -ErrorAction Stop
    if($info.Length -lt 2 -or $info.Length -gt 4194304 -or (Sha256 $Path) -cne $ExpectedBinaryProvenanceSha) {
        throw 'BINARY_PATCH_PROVENANCE_HASH_OR_SIZE_MISMATCH'
    }
    $provenance=Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json
    AssertExactProperties $provenance @('schema','parent','candidate','changedEntries','patch','manifest','baselineProfile','validation') 'BINARY_PATCH_PROVENANCE_SCHEMA_INVALID'
    if($provenance.schema -cne 'JH233_CAMERA_SEQUENCE_BINARY_PATCH_PROVENANCE_V1') { throw 'BINARY_PATCH_PROVENANCE_SCHEMA_INVALID' }
    # Producer evidence is retained. Its flags never replace direct input/entry verification below.
    foreach($field in @('manifest','baselineProfile','validation')) {
        if($null -eq $provenance.$field -or $provenance.$field -isnot [pscustomobject]) { throw 'BINARY_PATCH_EVIDENCE_OBJECT_INVALID' }
    }
    if([string]$provenance.manifest.versionCode -cne $ToVersion -or $provenance.manifest.versionName -cne $ToName) {
        throw 'BINARY_PATCH_MANIFEST_BINDING_MISMATCH'
    }
    $parent=$provenance.parent;$candidate=$provenance.candidate
    AssertExactProperties $parent @('package','versionCode','versionName','apkSha256','apkBytes','sourceLockSha256','entries') 'BINARY_PATCH_PARENT_SCHEMA_INVALID'
    AssertExactProperties $candidate @('package','versionCode','versionName','apkSha256','apkBytes','entries') 'BINARY_PATCH_CANDIDATE_SCHEMA_INVALID'
    if($parent.package -cne $PackageId -or [string]$parent.versionCode -cne $FromVersion -or $parent.versionName -cne $FromName -or
       $parent.apkSha256 -cne $ParentUnsignedSha -or [string]$parent.apkBytes -cne [string]$ParentUnsignedBytes -or
       $parent.sourceLockSha256 -cne $ParentSourceLockSha -or $ExpectedSourceLockSha -cne $ParentSourceLockSha) {
        throw 'BINARY_PATCH_PARENT_BINDING_MISMATCH'
    }
    if($candidate.package -cne $PackageId -or [string]$candidate.versionCode -cne $ToVersion -or $candidate.versionName -cne $ToName -or
       $candidate.apkSha256 -cne $ExpectedUnsignedSha -or [string]$candidate.apkBytes -cne [string]$ExpectedUnsignedBytes) {
        throw 'BINARY_PATCH_CANDIDATE_BINDING_MISMATCH'
    }
    $changes=@($provenance.changedEntries)
    if($changes.Count -ne $AllowedPatchEntries.Count -or
       (($changes | Sort-Object -CaseSensitive) -join '|') -cne (($AllowedPatchEntries | Sort-Object -CaseSensitive) -join '|')) {
        throw 'BINARY_PATCH_CHANGED_ENTRY_ALLOWLIST_MISMATCH'
    }
    $patch=$provenance.patch
    AssertExactProperties $patch @('classDescriptors','purpose') 'BINARY_PATCH_CLASS_IDENTITY_MISMATCH'
    $classes=@($patch.classDescriptors)
    if($patch.purpose -cne 'DISTINCT_VERIFIED_SETTINGS_WITHIN_PARENT_COMMAND' -or
       $classes.Count -ne $AllowedPatchClasses.Count -or
       (($classes | Sort-Object -CaseSensitive) -join '|') -cne (($AllowedPatchClasses | Sort-Object -CaseSensitive) -join '|')) {
        throw 'BINARY_PATCH_CLASS_IDENTITY_MISMATCH'
    }
    $parentMap=ReadEntryRecordMap $parent.entries 'BINARY_PATCH_PARENT'
    $candidateMap=ReadEntryRecordMap $candidate.entries 'BINARY_PATCH_CANDIDATE'
    if($parentMap.Count -ne $candidateMap.Count) { throw 'BINARY_PATCH_ENTRY_SET_CHANGED' }
    $actualChanges=New-Object 'System.Collections.Generic.List[string]'
    foreach($name in $parentMap.Keys) {
        if(-not $candidateMap.ContainsKey($name)) { throw 'BINARY_PATCH_ENTRY_SET_CHANGED' }
        $before=$parentMap[$name];$after=$candidateMap[$name]
        if([int64]$before.bytes -ne [int64]$after.bytes -or $before.sha256 -cne $after.sha256) { $actualChanges.Add($name) }
    }
    if((($actualChanges.ToArray() | Sort-Object -CaseSensitive) -join '|') -cne (($AllowedPatchEntries | Sort-Object -CaseSensitive) -join '|')) {
        throw 'BINARY_PATCH_UNEXPECTED_ENTRY_CHANGE'
    }
    AssertArchiveEntryMap $Unsigned $candidateMap 'CANDIDATE_APK'
    $script:ParentEntryRecords=$parentMap
    $script:CandidateEntryRecords=$candidateMap
    Evidence 'BINARY_PATCH_PROVENANCE' 'PARENT_AND_CANDIDATE_BOUND_ALL_ENTRIES_VERIFIED'
}

function AssertTargetMetadata([string]$Path,[object]$Tools) {
    $meta=ApkMetadata $Path $Tools.Aapt
    if($meta.Package -cne $PackageId -or $meta.Version -cne $ToVersion -or $meta.Name -cne $ToName) { throw 'TARGET_APK_ID_VERSION_DEBUG_MISMATCH' }
}
function AssertPayloadUnchanged([string]$Unsigned,[string]$Signed) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $left=$null; $right=$null
    try {
        $left=[IO.Compression.ZipFile]::OpenRead($Unsigned)
        $right=[IO.Compression.ZipFile]::OpenRead($Signed)
        $sourceEntries=@($left.Entries | Where-Object { -not $_.FullName.EndsWith('/') })
        $signedEntries=@($right.Entries | Where-Object { -not $_.FullName.EndsWith('/') })
        if($sourceEntries.Count -ne $signedEntries.Count -or
            @($sourceEntries.FullName | Select-Object -Unique).Count -ne $sourceEntries.Count -or
            @($signedEntries.FullName | Select-Object -Unique).Count -ne $signedEntries.Count) { throw 'SIGNED_APK_PAYLOAD_ENTRY_SET_MISMATCH' }
        foreach($entry in $sourceEntries) {
            $other=$right.GetEntry($entry.FullName)
            if($null -eq $other -or $entry.Length -ne $other.Length) { throw 'SIGNED_APK_PAYLOAD_ENTRY_MISMATCH' }
            $a=$null; $b=$null; $ha=$null; $hb=$null
            try {
                $a=$entry.Open(); $b=$other.Open()
                $ha=[Security.Cryptography.SHA256]::Create(); $hb=[Security.Cryptography.SHA256]::Create()
                if([BitConverter]::ToString($ha.ComputeHash($a)) -cne [BitConverter]::ToString($hb.ComputeHash($b))) { throw 'SIGNED_APK_PAYLOAD_BYTES_CHANGED' }
            } finally { if($a){$a.Dispose()}; if($b){$b.Dispose()}; if($ha){$ha.Dispose()}; if($hb){$hb.Dispose()} }
        }
    } finally { if($left){$left.Dispose()}; if($right){$right.Dispose()} }
}
function AssertSignedCandidate([string]$Unsigned,[string]$Signed,[object]$Tools) {
    AssertTargetMetadata $Signed $Tools
    if((ApkCertificate $Signed $Tools.Signer) -cne $Certificate) { throw 'SIGNED_CERT_NOT_ORIGINAL' }
    AssertPayloadUnchanged $Unsigned $Signed
}
# The two FIX1 records identify only a stopped run. They cannot grant installation consent.
function Read-Jh232StoppedReport([string]$BasePath,[string]$Branch,[string]$PriorId,[hashtable]$Expected) {
    $here=$BasePath
    foreach($component in @($Branch,$PriorId,'RESULT.txt')){
        $here=Join-Path $here $component
        $entry=Get-Item -LiteralPath $here -Force -ErrorAction Stop
        if(($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or
            $entry.PSIsContainer -ne ($component -cne 'RESULT.txt')){throw 'PRIOR_RUN_RECEIPT_INVALID'}
    }
    if($entry.Length -lt 20 -or $entry.Length -gt 65536){throw 'PRIOR_RUN_RECEIPT_INVALID'}
    $raw=[IO.File]::ReadAllText($here,[Text.UTF8Encoding]::new($false,$true))
    $record=@{}
    foreach($part in [regex]::Matches($raw,'(?m)^([A-Z][A-Z0-9_]*): ([^\r\n]*)\r?$')){
        $field=$part.Groups[1].Value
        if($record.ContainsKey($field)){throw 'PRIOR_RUN_RECEIPT_INVALID'}
        $record[$field]=$part.Groups[2].Value
    }
    foreach($field in $Expected.Keys){
        if(-not $record.ContainsKey($field) -or $record[$field] -cne $Expected[$field]){throw 'PRIOR_RUN_RECEIPT_INVALID'}
    }
    if($record['RUN_ID'] -cne $PriorId -or $record['UTC'] -cnotmatch '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{7}Z$'){
        throw 'PRIOR_RUN_RECEIPT_INVALID'
    }
    $stamp=[datetime]::ParseExact($record['UTC'],'o',[Globalization.CultureInfo]::InvariantCulture,[Globalization.DateTimeStyles]::RoundtripKind)
    return [pscustomobject]@{Fields=$record;Stamp=$stamp;Digest=(TextSha $raw)}
}
function Read-Jh233HistoryBinding {
    $path=Join-Path $DeliveryRoot 'data\HISTORY_BINDING.json'
    if(-not (Test-Path -LiteralPath $path -PathType Leaf)){throw 'FIXED_HISTORY_BINDING_MISSING'}
    $info=Get-Item -LiteralPath $path -Force -ErrorAction Stop
    if($info.Length -lt 2 -or $info.Length -gt 4096 -or
       ($info.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or
       (Sha256 $path) -cne $ExpectedHistoryBindingSha){throw 'FIXED_HISTORY_BINDING_MISMATCH'}
    $fixed=Get-Content -LiteralPath $path -Raw -Encoding UTF8 | ConvertFrom-Json
    AssertExactProperties $fixed @('schema','priorId','oldStageDirectory','oldRoot','oldReportKind','oldBootstrapReportKind','oldUnsignedSha256','package','certificateSha256') 'FIXED_HISTORY_BINDING_INVALID'
    if($fixed.schema -cne 'JH233_FIXED_PRIOR_STOP_BINDING_V1' -or
       $fixed.priorId -cnotmatch '^[a-f0-9]{32}$' -or $fixed.oldRoot -cnotmatch '^p-[a-f0-9]{32}$' -or
       $fixed.oldStageDirectory -cne 'J232' -or $fixed.oldReportKind -cne 'JH232_SIGN_UPDATE_RESULT_V1' -or
       $fixed.oldBootstrapReportKind -cne 'JH232_BOOTSTRAP_RESULT_V1' -or
       $fixed.oldUnsignedSha256 -cne $ParentUnsignedSha -or $fixed.package -cne $PackageId -or
       $fixed.certificateSha256 -cne $Certificate){throw 'FIXED_HISTORY_BINDING_INVALID'}
    return $fixed
}
function Get-Jh232ReviewBoundary {
    # A specific receipt from the user's screenshot, never the most recent report or the current time.
    $fixed=Read-Jh233HistoryBinding
    $priorId=[string]$fixed.priorId
    try {
        $localBase=[Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
        $stageHome=Join-Path (Join-Path $localBase 'JH') $fixed.oldStageDirectory
        $stageFolder=Get-Item -LiteralPath $stageHome -Force -ErrorAction Stop
        if(-not $stageFolder.PSIsContainer -or ($stageFolder.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw 'PRIOR_RUN_RECEIPT_INVALID'}
        $oldRoot=Join-Path $stageHome $fixed.oldRoot
        $folder=Get-Item -LiteralPath $oldRoot -Force -ErrorAction Stop
        if(-not $folder.PSIsContainer -or ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw 'PRIOR_RUN_RECEIPT_INVALID'}
        $child=Read-Jh232StoppedReport $oldRoot 'runs' $priorId @{
            REPORT_KIND=$fixed.oldReportKind; STATUS='BLOCKED_NO_INSTALL'; STAGE='EXISTING_WINDOWS_CRASH_GATE'
            REASON='NEW_WINDOWS_CRASH_SINCE_PREVIOUS_AUDIT_STOP'; APP_ID=$PackageId
            UNSIGNED_APK_SHA256=$fixed.oldUnsignedSha256; EXPECTED_ORIGINAL_CERT_SHA256=$fixed.certificateSha256
            USER_INSTALL_APPROVAL='NOT_REQUESTED'; UPDATE_ATTEMPTS='0'; SIGN_ATTEMPT_STARTED='False'
            INSTALL_ATTEMPT_STARTED='False'; ADB_INSTALL_COMMAND_DISPATCHED='False'
        }
        $outer=Read-Jh232StoppedReport $oldRoot 'bootstrap-runs' $priorId @{
            REPORT_KIND=$fixed.oldBootstrapReportKind; STATUS='BLOCKED_CHILD_REPORTED_NO_INSTALL'
            REASON='CURRENT_RUNNER_BLOCKED_SEE_CHILD_RESULT'; RUNNER_DISPATCHED='True'
            CURRENT_CHILD_RESULT='BLOCKED_NO_INSTALL'; CHILD_EXIT_CODE='2'
        }
        $reported=$child.Fields['NEW_WINDOWS_KERNELPOWER_OR_BUGCHECK']
        if($reported -cnotmatch '^[1-9][0-9]{0,7}$' -or $child.Stamp -gt $outer.Stamp -or
           $child.Stamp -lt $CrashBaseline.ToUniversalTime() -or $outer.Stamp -gt [datetime]::UtcNow){throw 'PRIOR_RUN_RECEIPT_INVALID'}
        return [pscustomobject]@{Cutoff=$child.Stamp;ExpectedCount=[int]$reported;Binding=($child.Digest+'|'+$outer.Digest)}
    } catch {
        if($_.Exception.Message -ceq 'PRIOR_RUN_RECEIPT_INVALID'){throw 'PRIOR_RUN_RECEIPT_INVALID'}
        throw 'PRIOR_RUN_RECEIPT_UNAVAILABLE'
    }
}
function Test-Jh232History([int]$PriorCount,[int]$LiveCount,[int]$NewCount,[string]$BeforeHash,[string]$LiveHash) {
    return ($PriorCount -gt 0 -and $LiveCount -eq $PriorCount -and $NewCount -eq 0 -and
        $LiveHash -cmatch '^[a-f0-9]{64}$' -and ($BeforeHash -ceq '' -or $BeforeHash -ceq $LiveHash))
}
function Assert-Jh232HistoryRules {
    $probeA='a'*64
    $probeB='b'*64
    if(-not (Test-Jh232History 2 2 0 '' $probeA) -or -not (Test-Jh232History 2 2 0 $probeA $probeA) -or
       (Test-Jh232History 2 2 1 '' $probeA) -or (Test-Jh232History 2 3 0 '' $probeA) -or
       (Test-Jh232History 2 1 0 '' $probeA) -or (Test-Jh232History 2 2 0 $probeA $probeB) -or
       (Test-Jh232History 0 0 0 '' $probeA) -or (Test-Jh232History 2 2 0 '' '')){
        throw 'WINDOWS_HISTORY_RULE_SELF_CHECK_FAILED'
    }
    Evidence 'WINDOWS_HISTORY_RULE_SELF_CHECK' 'PASS'
}
function AssertCrashGate([string]$Phase) {
    if($Phase -notin @('BEFORE_SIGN','BEFORE_DIALOG','BEFORE_INSTALL')){throw 'WINDOWS_HISTORY_PHASE_INVALID'}
    if(($Phase -ceq 'BEFORE_SIGN') -ne ($script:HistoryHash -ceq '')){throw 'WINDOWS_HISTORY_PHASE_INVALID'}
    try {
        $events=@(Get-WinEvent -FilterHashtable @{LogName='System';Id=@(41,1001);StartTime=$CrashBaseline} -ErrorAction Stop)
    } catch {
        if($_.FullyQualifiedErrorId -like 'NoMatchingEventsFound*'){ $events=@() }
        else {throw 'WINDOWS_EVENT_LOG_UNAVAILABLE_STOP'}
    }
    $relevant=@($events | Where-Object {($_.Id -eq 41 -and $_.ProviderName -match 'Kernel-Power') -or ($_.Id -eq 1001 -and $_.ProviderName -match 'WER-SystemErrorReporting')} | Sort-Object -Property RecordId)
    $rows=New-Object 'System.Collections.Generic.List[string]'
    $times=New-Object 'System.Collections.Generic.List[datetime]'
    $seenIds=@{}
    $lastUtc=[datetime]::MinValue
    $powerCount=0
    $stopCount=0
    foreach($ev in $relevant){
        if($null -eq $ev.TimeCreated -or $null -eq $ev.RecordId -or [long]$ev.RecordId -le 0){throw 'WINDOWS_EVENT_FIELDS_UNAVAILABLE'}
        $evId=[string]$ev.RecordId
        if($seenIds.ContainsKey($evId)){throw 'WINDOWS_EVENT_FIELDS_UNAVAILABLE'}
        $seenIds[$evId]=$true
        $eventUtc=([datetime]$ev.TimeCreated).ToUniversalTime()
        if($eventUtc -lt $CrashBaseline.ToUniversalTime()){throw 'WINDOWS_EVENT_FIELDS_UNAVAILABLE'}
        $rows.Add(($evId+'|'+$ev.ProviderName+'|'+$ev.Id+'|'+$eventUtc.Ticks))
        $times.Add($eventUtc)
        if($eventUtc -gt $lastUtc){$lastUtc=$eventUtc}
        if($ev.Id -eq 41){$powerCount++}else{$stopCount++}
    }
    $lastText=if($relevant.Count -gt 0){$lastUtc.ToLocalTime().ToString('yyyy-MM-dd HH:mm:ss')}else{'없음'}
    $script:EventSummary=('종료 관련 기록 '+$relevant.Count+'건  |  41번 '+$powerCount+'건, 1001번 '+$stopCount+'건')
    $script:EventTimeText=('마지막 기록  '+$lastText+'  (PC 시간)')
    Evidence ('WINDOWS_EVENT_COUNT_'+$Phase) ([string]$relevant.Count)
    Evidence ('WINDOWS_EVENT_41_'+$Phase) ([string]$powerCount)
    Evidence ('WINDOWS_EVENT_1001_'+$Phase) ([string]$stopCount)
    if($relevant.Count -gt 0){Evidence ('WINDOWS_LATEST_UTC_'+$Phase) ($lastUtc.ToString('o'))}
    $audit=Get-Jh232ReviewBoundary
    $newCount=0
    foreach($stamp in $times){if($stamp -gt $audit.Cutoff){$newCount++}}
    if($Phase -ceq 'BEFORE_SIGN'){
        Evidence 'WINDOWS_REVIEW_BASIS' 'OWNER_REPORTED_CODEX_CHECK_NO_ISSUE_NOT_INDEPENDENT_DIAGNOSIS'
        Evidence 'FIX1_STOPPED_RUN_CUTOFF_UTC' ($audit.Cutoff.ToString('o'))
        Evidence 'FIX1_LOG_COUNT' ([string]$audit.ExpectedCount)
        Evidence 'FIX1_SCOPE' 'COUNT_AND_TIMESTAMP_ONLY_NO_PRIOR_EVENT_FINGERPRINT'
    }
    Evidence ('WINDOWS_NEW_COUNT_'+$Phase) ([string]$newCount)
    $snapshot=TextSha ($RunId+'|'+$audit.Binding+'|'+($rows.ToArray() -join ';'))
    if($newCount -gt 0){throw 'NEW_WINDOWS_EVENT_AFTER_FIX1_STOP'}
    if(-not (Test-Jh232History $audit.ExpectedCount $relevant.Count $newCount $script:HistoryHash $snapshot)){
        throw 'WINDOWS_EVENT_HISTORY_CHANGED_STOP'
    }
    $script:HistoryHash=$snapshot
    Evidence ('WINDOWS_HISTORY_'+$Phase) 'MATCHED_REVIEW_SCOPE'
}

function Find-Keytool {
  $cmd = Get-Command 'keytool.exe' -ErrorAction SilentlyContinue
  if($cmd) {return $cmd.Source}
  if($env:JAVA_HOME) {
    $candidate = Join-Path $env:JAVA_HOME 'bin\keytool.exe'
    if(Test-Path -LiteralPath $candidate -PathType Leaf) {return $candidate}
  }
  $java = Get-Command 'java.exe' -ErrorAction SilentlyContinue
  if($java) {
    $candidate = Join-Path (Split-Path -Parent $java.Source) 'keytool.exe'
    if(Test-Path -LiteralPath $candidate -PathType Leaf) {return $candidate}
  }
  $jbr = Join-Path $env:ProgramFiles 'Android\Android Studio\jbr\bin\keytool.exe'
  if(Test-Path -LiteralPath $jbr -PathType Leaf) {return $jbr}
  throw 'KEYTOOL_NOT_FOUND_LOCAL_JDK'
}

function Set-TemporarySecret([string]$Name,[string]$Value) {
  [Environment]::SetEnvironmentVariable($Name,$Value,'Process')
}
function Clear-TemporarySecrets {
  foreach($name in $SecretVars) {[Environment]::SetEnvironmentVariable($name,$null,'Process')}
}
function Read-PublicSignerCert([string]$Tool,[string]$KeyStore,[string]$Alias) {
  $oldEap = $ErrorActionPreference
  try {
    $ErrorActionPreference = 'Continue'
    $out = (& $Tool '-J-Duser.language=en' '-J-Duser.country=US' -list -v -keystore $KeyStore -alias $Alias '-storepass:env' 'JH231_LOCAL_KS_PASSWORD' 2>&1 | Out-String)
    $rc = $LASTEXITCODE
  } finally {$ErrorActionPreference = $oldEap}
  if($rc -ne 0) {return 'CERT_LOOKUP_FAILED'}
  $find = [regex]::Match($out,'(?im)^\s*SHA256\s*:\s*([0-9a-f:]{64,95})\s*$')
  if(-not $find.Success) {return 'CERT_PARSE_FAILED'}
  return $find.Groups[1].Value.Replace(':','').ToLowerInvariant()
}
function Auto-FindOriginalSigner([string]$KeyTool,[string]$BuildRoot) {
  # EXACT JH222-LIB.ps1 lineage: %LOCALAPPDATA%\JH\signing\<cert>.json
  # Version V5 already completed a bounded scan. Do NOT repeat it.
  # NEVER read passwords from ChatGPT/handoff documents, scan config secrets,
  # create new keys, or accept a keystore whose certificate differs.
  $script:KeySource='EXACT_JH222_LOCATOR_RECOVERY_PENDING'
  $candidates=New-Object 'System.Collections.Generic.List[object]'
  $seen=New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
  $locatorStatus='NOT_FOUND'
  $locatorPath=$null
  if($env:LOCALAPPDATA) {
    $locatorPath=Join-Path $env:LOCALAPPDATA ('JH\signing\'+$ExpectedCertificate+'.json')
    if(Test-Path -LiteralPath $locatorPath -PathType Leaf) {
      $locatorStatus='INVALID'
      try {
        $info=Get-Item -LiteralPath $locatorPath -Force -ErrorAction Stop
        if($info.Length -gt 0 -and $info.Length -le 16384 -and
           ($info.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) {
          $record=Get-Content -LiteralPath $locatorPath -Raw -Encoding UTF8 | ConvertFrom-Json
          $p=[string]$record.path
          $sha=[string]$record.keySha256
          if($record.schema -ceq 'JH_ORIGINAL_KEY_LOCATOR_V1' -and
             $record.certificateSha256 -ceq $ExpectedCertificate -and
             $p -cmatch '^[A-Za-z]:[\\/]' -and
             $sha -cmatch '^[a-f0-9]{64}$' -and
             (Test-Path -LiteralPath $p -PathType Leaf)) {
            $f=Get-Item -LiteralPath $p -Force -ErrorAction Stop
            if($f.Length -gt 0 -and $f.Length -le 10485760 -and
               ($f.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0 -and
               (Hash256 $p) -ceq $sha) {
              [void]$candidates.Add(@{Path=$p;Source='VERIFIED_LOCAL_LOCATOR';PinnedSha=$sha})
              [void]$seen.Add($p)
              $locatorStatus='VALID_KEYFILE_SHA_MATCH'
            } else {$locatorStatus='KEYFILE_SHA_OR_TYPE_MISMATCH'}
          } else {$locatorStatus='RECORD_OR_KEY_MISSING'}
        } else {$locatorStatus='LOCATOR_SIZE_OR_LINK_REJECTED'}
      } catch {$locatorStatus='UNREADABLE_OR_INVALID'}
    }
  } else {$locatorStatus='LOCALAPPDATA_UNAVAILABLE'}
  AddLog 'JH222_EXACT_LOCATOR_STATUS' $locatorStatus
  AddLog 'JH222_EXACT_LOCATOR_USED' ([string]($locatorStatus -eq 'VALID_KEYFILE_SHA_MATCH'))
  # The previous successful signer allowed this explicit local path; never
  # print its actual value in reports. It still must match the exact cert.
  foreach($name in @('JH_ORIGINAL_KEYSTORE','JH_ORIGINAL_KEYSTORE_PATH',
     'JH230_LOCAL_KEYSTORE_PATH')) {
    $p=[Environment]::GetEnvironmentVariable($name,'Process')
    if([string]::IsNullOrWhiteSpace($p)){continue}
    if($p -notmatch '^[A-Za-z]:[\\/]'){continue}
    if(-not (Test-Path -LiteralPath $p -PathType Leaf)){continue}
    try {
      $f=Get-Item -LiteralPath $p -Force -ErrorAction Stop
      if($f.Length -le 0 -or $f.Length -gt 10485760 -or
          ($f.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){continue}
      if($seen.Add($f.FullName)){
        [void]$candidates.Add(@{Path=$f.FullName;Source='EXISTING_LOCAL_ENV_PATH'})
      }
    } catch {}
  }
  AddLog 'DIRECT_ORIGINAL_SIGNER_CANDIDATES' ([string]$candidates.Count)
  if($candidates.Count -eq 0){throw 'EXACT_JH222_SIGNER_LOCATOR_NOT_FOUND_OR_INVALID_NO_SIGN'}
  # Only the ORIGINAL JH222-LIB environment interface and its public default,
  # never a password from chat, a memory store, an arbitrary file, or a guess list.
  $store=[Environment]::GetEnvironmentVariable('JH_ORIGINAL_KEYSTORE_PASS','Process')
  $credentialSource='JH222_DEFAULT_LOCAL'
  if(-not $store){$store=[Environment]::GetEnvironmentVariable('JH218_STOREPASS','Process')}
  if($store){$credentialSource='JH222_LOCAL_ENVIRONMENT'}
  if(-not $store){$store='android'}
  $keyPass=[Environment]::GetEnvironmentVariable('JH_ORIGINAL_KEY_PASS','Process')
  if(-not $keyPass){$keyPass=[Environment]::GetEnvironmentVariable('JH218_KEYPASS','Process')}
  if(-not $keyPass){$keyPass=$store}
  AddLog 'CREDENTIAL_SOURCE' $credentialSource
  $readable=0
  foreach($item in $candidates) {
    $p=[string]$item.Path
    Set-TemporarySecret 'JH231_LOCAL_KS_PASSWORD' $store
    $txt='';$rc=1;$oldEap=$ErrorActionPreference
    try {
      $ErrorActionPreference='Continue'
      $txt=(& $KeyTool '-J-Duser.language=en' '-J-Duser.country=US' '-list' '-v' '-keystore' $p '-storepass:env' 'JH231_LOCAL_KS_PASSWORD' 2>&1 | Out-String)
      $rc=$LASTEXITCODE
    } catch {} finally {$ErrorActionPreference=$oldEap;Clear-TemporarySecrets}
    if($rc -ne 0){continue}
    $readable++
    $entries=[regex]::Split($txt,'(?im)^\s*Alias name:\s*')
    foreach($entry in ($entries | Select-Object -Skip 1)){
      $alias=($entry -split "`r?`n",2)[0].Trim()
      if(-not $alias -or $alias.Length -gt 128 -or $alias -notmatch '^[a-zA-Z0-9._-]+$') {continue}
      if($entry -notmatch '(?im)^\s*Entry type:\s*PrivateKeyEntry\s*$'){continue}
      $fp=[regex]::Match($entry,'(?im)^\s*SHA\s*-?\s*256\s*:\s*([0-9a-f:]{64,95})\s*$')
      if($fp.Success -and $fp.Groups[1].Value.Replace(':','').ToLowerInvariant() -ceq $ExpectedCertificate){
        AddLog 'DIRECT_ORIGINAL_SIGNER_CERT' 'PASS'
        return @{Path=$p;Alias=$alias;StorePassword=$store;KeyPassword=$keyPass;
           Certificate=$ExpectedCertificate;Origin=[string]$item.Source}
      }
    }
  }
  AddLog 'DIRECT_KEYSTORE_READABLE' ([string]$readable)
  if($readable -eq 0){throw 'EXACT_LOCATOR_PRESENT_BUT_LOCAL_PASSWORD_UNAVAILABLE_OR_INVALID'}
  throw 'EXACT_LOCATOR_CERTIFICATE_MISMATCH_NO_SIGN'
}


function FindAndroidTools {
    $roots = New-Object 'System.Collections.Generic.List[string]'
    foreach($r in @($env:ANDROID_SDK_ROOT,$env:ANDROID_HOME)) {
        if($r -and -not $roots.Contains($r)) { $roots.Add($r) }
    }
    if($env:LOCALAPPDATA) {
        $r = Join-Path $env:LOCALAPPDATA 'Android\Sdk'
        if(-not $roots.Contains($r)) { $roots.Add($r) }
    }
    foreach($root in $roots) {
        $adb = Join-Path $root 'platform-tools\adb.exe'
        $bt = Join-Path $root 'build-tools'
        if(-not (Test-Path -LiteralPath $adb -PathType Leaf) -or
           -not (Test-Path -LiteralPath $bt -PathType Container)) {continue}
        foreach($dir in @(Get-ChildItem -LiteralPath $bt -Directory -ErrorAction SilentlyContinue | Sort-Object Name -Descending)) {
            $aapt = Join-Path $dir.FullName 'aapt.exe'
            $signer = Join-Path $dir.FullName 'apksigner.bat'
            if((Test-Path -LiteralPath $aapt -PathType Leaf) -and (Test-Path -LiteralPath $signer -PathType Leaf)) {
                Evidence 'BUILD_TOOLS_VERSION' $dir.Name
                return [pscustomobject]@{Adb=$adb;Aapt=$aapt;Signer=$signer}
            }
        }
    }
    throw 'ANDROID_SDK_TOOLS_NOT_FOUND'
}

function ApkMetadata([string]$Apk,[string]$Aapt) {
    $r = ExecNative $Aapt @('dump','badging',$Apk)
    if($r.Code -ne 0) {throw 'AAPT_BADGING_FAILED'}
    $m = [regex]::Match($r.Output,"(?m)^package:\s+name='([^']+)'\s+versionCode='([^']+)'\s+versionName='([^']*)'")
    if(-not $m.Success) {throw 'APK_METADATA_PARSE_FAILED'}
    if($r.Output -match 'application-debuggable') {throw 'DEBUGGABLE_APK_REJECTED'}
    return [pscustomobject]@{Package=$m.Groups[1].Value;Version=$m.Groups[2].Value;Name=$m.Groups[3].Value}
}
function ApkCertificate([string]$Apk,[string]$Signer) {
    $r = ExecNative $Signer @('verify','--print-certs',$Apk)
    if($r.Code -ne 0) {throw 'APKSIGNER_VERIFY_FAILED'}
    $certs = [regex]::Matches($r.Output,'(?im)^\s*Signer\s+#\d+\s+certificate\s+SHA-256\s+digest:\s*([a-f0-9:]{64,95})\s*$')
    if($certs.Count -ne 1) {throw 'APK_SIGNER_CERTIFICATE_PARSE_OR_COUNT_FAILED'}
    return $certs[0].Groups[1].Value.Replace(':','').ToLowerInvariant()
}
function GetOneDevice([string]$Adb) {
    $r = ExecNative $Adb @('devices')
    if($r.Code -ne 0) {throw 'ADB_DEVICES_FAILED'}
    $lines = @($r.Output -split '\r?\n')
    $authorized = @($lines | Where-Object {$_ -match '^\S+\s+device\s*$'})
    $other = @($lines | Where-Object {$_ -match '^\S+\s+(unauthorized|offline|recovery|sideload)\s*$'})
    Evidence 'AUTHORIZED_DEVICE_COUNT' ([string]$authorized.Count)
    Evidence 'OTHER_DEVICE_COUNT' ([string]$other.Count)
    if($authorized.Count -eq 0 -and $other.Count -eq 1 -and $other[0] -match '\sunauthorized\s*$') { throw 'USB_AUTHORIZATION_REQUIRED' }
    if($authorized.Count -ne 1 -or $other.Count -ne 0) {throw 'REQUIRE_EXACTLY_ONE_AUTHORIZED_USB_DEVICE'}
    $serial = [regex]::Match($authorized[0],'^([^\s]+)').Groups[1].Value
    if(-not $serial) {throw 'ADB_DEVICE_PARSE_FAILED'}
    return $serial
}
function ReadInstalledApk([object]$Tools,[string]$Serial,[string]$Label) {
    $r = ExecNative $Tools.Adb @('-s',$Serial,'shell','pm','path',$PackageId)
    if($r.Code -ne 0) {throw 'DEVICE_PM_PATH_FAILED'}
    $basePaths = @($r.Output -split '\r?\n' | Where-Object {$_ -match '^package:/.*?/base\.apk\s*$'} | ForEach-Object {$_.Substring(8).Trim()})
    if($basePaths.Count -ne 1) {throw 'DEVICE_BASE_APK_PATH_NOT_UNIQUE'}
    $local = Join-Path $ScratchFolder ($Label+'-installed-base.apk')
    $pull = ExecNative $Tools.Adb @('-s',$Serial,'pull',$basePaths[0],$local)
    if($pull.Code -ne 0 -or -not (Test-Path -LiteralPath $local -PathType Leaf) -or (Get-Item -LiteralPath $local).Length -lt 5000000) {
        throw 'ADB_PULL_INSTALLED_APK_FAILED'
    }
    $meta = ApkMetadata $local $Tools.Aapt
    $cert = ApkCertificate $local $Tools.Signer
    if(($Label -eq 'AFTER' -or ($Label -eq 'BEFORE' -and $meta.Version -eq $ToVersion)) -and
       (Sha256 $local) -ne $SignedSha) {throw 'INSTALLED_232_APK_HASH_MISMATCH_NO_RETRY'}
    if($meta.Package -ne $PackageId -or $cert -ne $Certificate) {throw 'DEVICE_PACKAGE_OR_CERT_NOT_EXPECTED'}
    Evidence ($Label+'_VERSION') $meta.Version
    Evidence ($Label+'_SIGNER_MATCH') 'PASS'
    return [pscustomobject]@{Package=$meta.Package;Version=$meta.Version;Name=$meta.Name;LocalPath=$local}
}

function SignOrReuse([string]$Unsigned,[object]$Tools) {
    $outputDir=Join-Path $DeliveryRoot 'SIGNED_APK_ONLY'
    $finalApk=Join-Path $outputDir 'JH233_CAMERA_SEQUENCE_ORIGINAL_CERT_SIGNED.apk'
    if((Test-Path -LiteralPath $outputDir) -and
       ((Get-Item -LiteralPath $outputDir -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'SIGNED_OUTPUT_REPARSE_REJECTED' }
    if(Test-Path -LiteralPath $finalApk -PathType Leaf) {
        if(((Get-Item -LiteralPath $finalApk).Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'SIGNED_OUTPUT_REPARSE_REJECTED' }
        AssertSignedCandidate $Unsigned $finalApk $Tools
        Evidence 'ORIGINAL_CERT_SIGNED_APK_REUSED' 'YES_EXACT_PAYLOAD_VERIFIED'
        return $finalApk
    }
    if(Test-Path -LiteralPath $outputDir -PathType Container) {
        if(@(Get-ChildItem -LiteralPath $outputDir -Filter '*.partial.apk' -File -ErrorAction Stop).Count -gt 0) { throw 'PREVIOUS_SIGN_PARTIAL_EXISTS_REVIEW_REQUIRED' }
    } else { $null=New-Item -Path $outputDir -ItemType Directory -ErrorAction Stop }
    $keytool=Find-Keytool
    $found=Auto-FindOriginalSigner $keytool $DeliveryRoot
    if($found.Certificate -cne $Certificate) { throw 'ORIGINAL_SIGNER_CERT_PRECHECK_FAILED' }
    Set-TemporarySecret 'JH231_LOCAL_KS_PASSWORD' $found.StorePassword
    try { $repeatCert=Read-PublicSignerCert $keytool $found.Path $found.Alias }
    finally { Clear-TemporarySecrets }
    if($repeatCert -cne $Certificate) { throw 'ORIGINAL_SIGNER_CERT_INDEPENDENT_READBACK_FAILED' }
    $tempCandidate=Join-Path $outputDir ('jh233-'+$RunId+'.partial.apk')
    if(Test-Path -LiteralPath $tempCandidate) { throw 'CURRENT_SIGN_TEMP_ALREADY_EXISTS_NO_OVERWRITE' }
    # Claim a new empty file before assigning cleanup ownership.
    WriteNewUtf8 $tempCandidate ''
    $script:CreatedTempFile=$tempCandidate
    Set-TemporarySecret 'JH231_LOCAL_KS_PASSWORD' $found.StorePassword
    Set-TemporarySecret 'JH231_LOCAL_KEY_PASSWORD' $found.KeyPassword
    $script:SignAttempted=$true
    try {
        $signed=ExecNative $Tools.Signer @('sign','--ks',$found.Path,'--ks-key-alias',$found.Alias,
            '--ks-pass','env:JH231_LOCAL_KS_PASSWORD','--key-pass','env:JH231_LOCAL_KEY_PASSWORD',
            '--v1-signing-enabled','false','--v2-signing-enabled','true','--v3-signing-enabled','true',
            '--v4-signing-enabled','false','--out',$script:CreatedTempFile,$Unsigned)
    } finally { Clear-TemporarySecrets; $found=$null }
    if($signed.Code -ne 0 -or -not (Test-Path -LiteralPath $script:CreatedTempFile -PathType Leaf)) { throw 'ORIGINAL_CERT_SIGN_FAILED_NO_INSTALL' }
    AssertSignedCandidate $Unsigned $script:CreatedTempFile $Tools
    if((Sha256 $Unsigned) -cne $ExpectedUnsignedSha) { throw 'UNSIGNED_INPUT_CHANGED_DURING_SIGN' }
    $tempSha=Sha256 $script:CreatedTempFile
    [IO.File]::Move($script:CreatedTempFile,$finalApk)
    $script:CreatedTempFile=$null
    if((Sha256 $finalApk) -cne $tempSha) { throw 'SIGNED_OUTPUT_POST_MOVE_HASH_MISMATCH' }
    Evidence 'ORIGINAL_CERT_SIGNED_APK_REUSED' 'NO_NEW_ORIGINAL_CERT_SIGN_VERIFIED'
    return $finalApk
}
# The dialog result is local to this process. No switch, file, previous run or
# environment variable is accepted as an answer. The default button is No.
function Test-Jh232Decision([int]$Choice,[long]$Elapsed,[string]$Asked,[string]$Current) {
    return ($Choice -eq 6 -and $Elapsed -ge 0 -and $Elapsed -lt 300000 -and
        $Asked -cmatch '^[0-9a-f]{64}$' -and $Current -ceq $Asked)
}
function Assert-Jh232DecisionRules {
    $sampleA='a'*64
    $sampleB='b'*64
    if(-not (Test-Jh232Decision 6 0 $sampleA $sampleA)) { throw 'APPROVAL_RULE_SELF_CHECK_FAILED' }
    foreach($probe in @(0,1,2,3,4,5,7,8,-1)) {
        if(Test-Jh232Decision $probe 50 $sampleA $sampleA) { throw 'APPROVAL_RULE_SELF_CHECK_FAILED' }
    }
    if((Test-Jh232Decision 6 -1 $sampleA $sampleA) -or
       (Test-Jh232Decision 6 300000 $sampleA $sampleA) -or
       (Test-Jh232Decision 6 10 $sampleA $sampleB) -or
       (Test-Jh232Decision 6 10 '' '')) { throw 'APPROVAL_RULE_SELF_CHECK_FAILED' }
    Evidence 'APPROVAL_RULE_SELF_CHECK' 'PASS'
}
function Get-Jh232Binding([string]$Serial,[string]$InstalledHash) {
    return (TextSha ($RunId+'|'+$PackageId+'|'+$Serial+'|'+$InstalledHash+'|'+$ExpectedUnsignedSha+'|'+$script:SignedSha+'|'+$Certificate+'|'+$ToVersion+'|'+$script:HistoryHash))
}
function Request-Jh232Consent([string]$Serial,[string]$ParentHash) {
    if($script:InstallApproval -cne 'NOT_REQUESTED' -or $script:InstallAttempted) { throw 'APPROVAL_STATE_INVALID' }
    $script:InstallApproval='UNAVAILABLE'
    $asked=Get-Jh232Binding $Serial $ParentHash
    if(-not [Environment]::UserInteractive) { throw 'LOCAL_APPROVAL_WINDOW_UNAVAILABLE' }
    try {
        Add-Type -AssemblyName System.Windows.Forms -ErrorAction Stop
        $fingerprint=$script:SignedSha.Substring(0,12)
        $question=@(
            '연결한 휴대폰의 JH 앱을 업데이트할까요?','',
            '현재 232  →  카메라 연속 설정 개선판 233',
            '앱 ID, 기존 서명 인증서, 설치된 원본 확인 완료',
            ('서명 파일 확인값  '+$fingerprint),'',
            $script:EventSummary,
            $script:EventTimeText,
            'FIX1 중단 이후 새 기록이 없습니다.',
            '위 기록까지 점검받은 PC가 맞을 때만 예를 누르세요.','',
            '예를 누르면 앱과 데이터를 유지하는 업데이트를 한 번 시도합니다.',
            '아니요를 누르면 서명한 파일만 남기고 설치하지 않습니다.',
            '5분이 지나면 승인은 무효가 됩니다.'
        ) -join [Environment]::NewLine
        $watch=[Diagnostics.Stopwatch]::StartNew()
        $choice=[System.Windows.Forms.MessageBox]::Show($question,'JH 카메라  |  설치 확인',
            [System.Windows.Forms.MessageBoxButtons]::YesNo,
            [System.Windows.Forms.MessageBoxIcon]::Question,
            [System.Windows.Forms.MessageBoxDefaultButton]::Button2)
        $watch.Stop()
    } catch { throw 'LOCAL_APPROVAL_WINDOW_UNAVAILABLE' }
    if($choice -ne [System.Windows.Forms.DialogResult]::Yes) {
        $script:InstallApproval='DECLINED'
        throw 'USER_DECLINED_NO_INSTALL'
    }
    if(-not (Test-Jh232Decision ([int]$choice) $watch.ElapsedMilliseconds $asked (Get-Jh232Binding $Serial $ParentHash))) {
        $script:InstallApproval='EXPIRED_OR_CHANGED'
        throw 'LOCAL_APPROVAL_EXPIRED_OR_CHANGED'
    }
    $script:ApprovalBinding=$asked
    $script:InstallApproval='APPROVED_THIS_RUN'
}
function Assert-Jh232Usb([string]$Adb,[string]$Serial) {
    if($Serial -cnotmatch '^[a-zA-Z0-9._-]+$' -or $Serial -match '^emulator-') { throw 'USB_DEVICE_REQUIRED' }
    $usb=ExecNative $Adb @('-d','get-serialno')
    if($usb.Code -ne 0 -or $usb.Output.Trim() -cne $Serial) { throw 'USB_DEVICE_REQUIRED' }
}
function Get-Jh232InstallRecord([string]$Serial) {
    if(-not $env:LOCALAPPDATA) { throw 'LOCALAPPDATA_REQUIRED_FOR_INSTALL_JOURNAL' }
    $deviceDigest=TextSha ('JH231-device-v1|'+$Serial)
    $intent=TextSha ($PackageId+'|'+$ExpectedUnsignedSha+'|'+$Certificate+'|'+$deviceDigest)
    return (Join-Path $env:LOCALAPPDATA ('JH\install-attempts\JH231-'+$intent+'.json'))
}
function CreateInstallJournal([string]$Serial,[string]$ParentSha) {
    if($script:InstallApproval -cne 'APPROVED_THIS_RUN' -or $script:InstallAttempted -or
       $script:ApprovalBinding -cne (Get-Jh232Binding $Serial $parentSha)) { throw 'MISSING_CURRENT_LOCAL_APPROVAL' }
    if(-not $env:LOCALAPPDATA) { throw 'LOCALAPPDATA_REQUIRED_FOR_INSTALL_JOURNAL' }
    $deviceDigest=TextSha ('JH231-device-v1|'+$Serial)
    $intent=TextSha ($PackageId+'|'+$ExpectedUnsignedSha+'|'+$Certificate+'|'+$deviceDigest)
    $ledgerDir=Join-Path $env:LOCALAPPDATA 'JH\install-attempts'
    if(-not (Test-Path -LiteralPath $ledgerDir -PathType Container)) { $null=New-Item -Path $ledgerDir -ItemType Directory -Force -ErrorAction Stop }
    $ledger=Join-Path $ledgerDir ('JH231-'+$intent+'.json')
    $record=[ordered]@{
        schema='JH231_DATA_PRESERVING_INSTALL_INTENT_V1';run_id=$RunId;
        user_install_approval='APPROVED_THIS_RUN';approval_binding=$script:ApprovalBinding;
        package=$PackageId;unsigned_apk_sha256=$ExpectedUnsignedSha;signed_apk_sha256=$script:SignedSha;
        certificate_sha256=$Certificate;device_digest=$deviceDigest;from_version=$FromVersion;to_version=$ToVersion;
        created_at_utc=[DateTime]::UtcNow.ToString('o');action='SINGLE_ADB_INSTALL_R';automatic_replay=$false
    }
    try { WriteNewUtf8 $ledger ($record | ConvertTo-Json -Compress) }
    catch { throw 'INSTALL_INTENT_ALREADY_EXISTS_OR_JOURNAL_FAILED_NO_RETRY' }
    $script:AttemptRecord='DURABLE_CREATE_NEW_AND_FLUSH_BEFORE_DISPATCH'
    $script:InstallAttempted=$true
}
function Invoke-Jh232Update {
    try {
        $script:Stage='INPUT_PREFLIGHT'
        Assert-Jh232DecisionRules
        Assert-Jh232HistoryRules
        $unsigned=AssertPinsAndInput
        $script:Stage='LOCK'
        $script:Mutex=[Threading.Mutex]::new($false,'Local\JH231_ORIGINAL_CERT_SIGN_UPDATE_V1')
        try { $script:OwnsMutex=$script:Mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $script:OwnsMutex=$true }
        if(-not $script:OwnsMutex) { throw 'ANOTHER_SIGN_UPDATE_RUNNING_NO_ACTION' }
        $script:RunLock=[IO.FileStream]::new((Join-Path $DeliveryRoot '.jh231-running.lock'),[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
        $script:Stage='TOOLS'
        $tools=FindAndroidTools
        AssertTargetMetadata $unsigned $tools
        $script:Stage='EXISTING_WINDOWS_CRASH_GATE'
        AssertCrashGate 'BEFORE_SIGN'
        $script:Stage='SIGN_OR_REUSE'
        $apk=SignOrReuse $unsigned $tools
        $script:SignedSha=Sha256 $apk
        $script:SignedFile=$apk
        $script:Stage='DEVICE_PRECHECK'
        # Wait for a single newly connected phone's USB trust dialog only before any installation.
        $usbTimer=[Diagnostics.Stopwatch]::StartNew()
        while($true) {
            try {
                $serial=GetOneDevice $tools.Adb
                break
            } catch {
                if($_.Exception.Message -cne 'USB_AUTHORIZATION_REQUIRED' -or $usbTimer.Elapsed.TotalSeconds -ge 60) {throw}
                Start-Sleep -Seconds 2
            }
        }
        $usbTimer.Stop()
        Assert-Jh232Usb $tools.Adb $serial
        $scratchCandidate=Join-Path ([IO.Path]::GetTempPath()) ('JH233-device-read-'+$RunId)
        $null=New-Item -Path $scratchCandidate -ItemType Directory -ErrorAction Stop
        $script:ScratchFolder=$scratchCandidate
        $before=ReadInstalledApk $tools $serial 'BEFORE'
        if($before.Version -ceq $ToVersion -and $before.Name -ceq $ToName) {
            $script:DeviceReadback='EXACT_PACKAGE_VERSION_CERT_AND_APK_SHA_ALREADY_INSTALLED'
            $script:Status='ALREADY_INSTALLED_VERIFIED_NO_INSTALL'
            $script:Stage='DONE'
            $script:Reason='CURRENT_PHONE_ALREADY_HAS_EXACT_SIGNED_APK'
        } elseif($before.Version -cne $FromVersion -or $before.Name -cne $FromName) {
            throw 'CURRENT_PHONE_VERSION_DIFFERS_NO_INSTALL'
        } else {
            $script:Stage='PARENT_PAYLOAD_READBACK'
            AssertArchiveEntryMap $before.LocalPath $script:ParentEntryRecords 'INSTALLED_PARENT_APK'
            Evidence 'CURRENT_PARENT_PAYLOAD_MATCH' 'PASS_EXACT_PARENT_ENTRY_MAP'
            $script:Stage='FINAL_INPUT_RECHECK'
            if((Sha256 $unsigned) -cne $ExpectedUnsignedSha -or (Sha256 $apk) -cne $script:SignedSha) { throw 'APK_CHANGED_BEFORE_INSTALL_NO_ACTION' }
            AssertSignedCandidate $unsigned $apk $tools
            if((GetOneDevice $tools.Adb) -cne $serial) { throw 'DEVICE_CHANGED_BEFORE_INSTALL_NO_ACTION' }
            if(Test-Path -LiteralPath (Get-Jh232InstallRecord $serial)) { throw 'INSTALL_INTENT_ALREADY_EXISTS_OR_JOURNAL_FAILED_NO_RETRY' }
            $parentSha=Sha256 $before.LocalPath
            $script:Stage='WINDOWS_HISTORY_BEFORE_DIALOG'
            AssertCrashGate 'BEFORE_DIALOG'
            $script:Stage='LOCAL_INSTALL_APPROVAL'
            Request-Jh232Consent $serial $parentSha
            $script:Stage='RECHECK_AFTER_APPROVAL'
            if((GetOneDevice $tools.Adb) -cne $serial) { throw 'DEVICE_CHANGED_BEFORE_INSTALL_NO_ACTION' }
            Assert-Jh232Usb $tools.Adb $serial
            $confirmed=ReadInstalledApk $tools $serial 'CONFIRM'
            if($confirmed.Version -cne $FromVersion -or $confirmed.Name -cne $FromName -or
               (Sha256 $confirmed.LocalPath) -cne $parentSha) { throw 'INSTALLED_APP_CHANGED_SINCE_APPROVAL' }
            $script:ApprovedFileGuard=[IO.FileStream]::new($apk,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
            if((Sha256 $unsigned) -cne $ExpectedUnsignedSha -or (Sha256 $apk) -cne $script:SignedSha) { throw 'APK_CHANGED_AFTER_APPROVAL_NO_ACTION' }
            if((GetOneDevice $tools.Adb) -cne $serial) { throw 'DEVICE_CHANGED_BEFORE_INSTALL_NO_ACTION' }
            Assert-Jh232Usb $tools.Adb $serial
            Evidence 'CURRENT_APPROVAL_RECHECK' 'SAME_DEVICE_PARENT_AND_SIGNED_FILE'
            $script:Stage='WINDOWS_HISTORY_BEFORE_INSTALL'
            AssertCrashGate 'BEFORE_INSTALL'
            $script:Stage='ONE_SHOT_JOURNAL'
            CreateInstallJournal $serial $parentSha
            $script:Stage='ADB_INSTALL_ONCE'
            $script:AdbInstallStarted=$true
            $action=ExecNative $tools.Adb @('-s',$serial,'install','-r',$apk)
            # Always use readback once after dispatch, including a non-success return.
            # Never issue a second install. Readback can resolve a lost success response.
            Evidence 'ADB_INSTALL_RETURN_CODE' ([string]$action.Code)
            $script:Stage='POST_INSTALL_READBACK'
            $after=ReadInstalledApk $tools $serial 'AFTER'
            if($after.Version -cne $ToVersion -or $after.Name -cne $ToName) { throw 'POST_INSTALL_STATE_NOT_CONFIRMED_NO_RETRY' }
            $script:DeviceReadback='EXACT_PACKAGE_VERSION_CERT_AND_APK_SHA_VERIFIED'
            $script:Status='PASS_UPDATE_INSTALLED_VERIFIED'
            $script:Stage='DONE'
            $script:Reason='ONE_UPDATE_AND_EXACT_INSTALLED_APK_READBACK'
        }
    } catch {
        $message=$_.Exception.Message
        $script:Reason=if($message -cmatch '^[A-Z0-9_]{3,160}$') {$message} else {'LOCAL_EXCEPTION_REVIEW_REQUIRED'}
        if($script:AdbInstallStarted -or $script:InstallAttempted) { $script:Status='UPDATE_OUTCOME_UNCONFIRMED_NO_RETRY' }
        elseif($script:InstallApproval -ceq 'DECLINED') { $script:Status='CANCELLED_NO_INSTALL' }
        else { $script:Status='BLOCKED_NO_INSTALL' }
    } finally {
        try { Clear-TemporarySecrets } catch { }
        try { if($script:ApprovedFileGuard) { $script:ApprovedFileGuard.Dispose() } } catch { }
        # Clean only exact temporary paths created by this invocation.
        if($script:CreatedTempFile) {
            try { if(Test-Path -LiteralPath $script:CreatedTempFile -PathType Leaf) { Remove-Item -LiteralPath $script:CreatedTempFile -Force -ErrorAction Stop } }
            catch { Evidence 'CURRENT_SIGN_TEMP_CLEANUP' 'FAILED_REVIEW_REQUIRED' }
        }
        if($script:ScratchFolder) {
            try { if(Test-Path -LiteralPath $script:ScratchFolder -PathType Container) { Remove-Item -LiteralPath $script:ScratchFolder -Recurse -Force -ErrorAction Stop } }
            catch { Evidence 'CURRENT_READBACK_TEMP_CLEANUP' 'FAILED_REVIEW_REQUIRED' }
        }
        # Cleanup/lock-release failures must not suppress the primary report attempt.
        try { if($script:RunLock) { $script:RunLock.Dispose() } } catch { }
        try { if($script:OwnsMutex -and $script:Mutex) { $script:Mutex.ReleaseMutex() } } catch { }
        try { if($script:Mutex) { $script:Mutex.Dispose() } } catch { }
        SaveResult
        if($script:EventSummary){
            Write-Host $script:EventSummary
            Write-Host $script:EventTimeText
        }
        Write-Host ('STATUS: '+$script:Status)
        Write-Host ('REASON: '+$script:Reason)
        Write-Host ('RUN_ID: '+$RunId)
    }
    if($script:ResultSaved -and $script:Status -in @('PASS_UPDATE_INSTALLED_VERIFIED','ALREADY_INSTALLED_VERIFIED_NO_INSTALL')) { return 0 }
    if($script:ResultSaved -and $script:Status -ceq 'CANCELLED_NO_INSTALL') { return 3 }
    return 2
}
# MAIN_ENTRY - tests exercise an isolated copy before this entry; no production test flag.
exit (Invoke-Jh232Update)
