param([Parameter(Mandatory=$true)][string]$KitRoot,[Parameter(Mandatory=$true)][string]$CaseName)
$ErrorActionPreference='Stop'
$work=Join-Path ([IO.Path]::GetTempPath()) ('jh231-test-'+[Guid]::NewGuid().ToString('N'))
$null=New-Item -Path $work -ItemType Directory
$oldLocal=$env:LOCALAPPDATA;$oldTemp=$env:TEMP;$oldTmp=$env:TMP
$exitCode=1
function Check([bool]$Condition,[string]$Message){if(-not $Condition){throw ('ASSERT_FAILED: '+$Message)}}
function FixtureText([string]$Path,[string]$Value){[IO.File]::WriteAllText($Path,$Value,[Text.UTF8Encoding]::new($false))}
function FixtureManifest {
    $record=[ordered]@{}
    foreach($rel in @('실행.cmd','사용안내.txt','README_FIRST.md','POWER_SHELL_ERROR_CHECKLIST.txt','DELIVERY_PINS.json','internal/BOOTSTRAP.ps1','internal/JH233-UPDATE.ps1','data/app-release-unsigned.apk','data/SOURCE_LOCK.json','data/BINARY_PATCH_PROVENANCE.json','data/HISTORY_BINDING.json')){
        $file=Join-Path $fixtureRoot $rel
        $record[$rel]=[ordered]@{bytes=(Get-Item -LiteralPath $file).Length;sha256=(Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()}
    }
    FixtureText (Join-Path $fixtureRoot 'PACKAGE_SHA256.json') ($record | ConvertTo-Json -Depth 4)
}

function FixtureApk([string]$Path,[int]$Version) {
    $archive=[IO.Compression.ZipFile]::Open($Path,[IO.Compression.ZipArchiveMode]::Create)
    try {
        $parts=[ordered]@{
            'classes.dex'=(New-Object byte[] 5000100)
            'classes4.dex'=[Text.Encoding]::UTF8.GetBytes('SYNTHETIC DEX '+$Version)
            'AndroidManifest.xml'=[Text.Encoding]::UTF8.GetBytes('SYNTHETIC MANIFEST '+$Version)
            'assets/jh-release.json'=[Text.Encoding]::UTF8.GetBytes('{"synthetic":true,"versionCode":'+$Version+'}')
            'assets/dexopt/baseline.prof'=[Text.Encoding]::UTF8.GetBytes('SYNTHETIC PROFILE '+$Version)
            'assets/dexopt/baseline.profm'=[Text.Encoding]::UTF8.GetBytes($(if($script:FixtureChangedProfm){'SYNTHETIC PROFILE METADATA '+$Version}else{'UNCHANGED PROFILE METADATA'}))
        }
        foreach($name in $parts.Keys) {
            $entry=$archive.CreateEntry($name,[IO.Compression.CompressionLevel]::NoCompression)
            $stream=$entry.Open()
            try { $bytes=$parts[$name];$stream.Write($bytes,0,$bytes.Length) } finally { $stream.Dispose() }
        }
    } finally { $archive.Dispose() }
}
function FixtureEntryRecords([string]$Path) {
    $archive=[IO.Compression.ZipFile]::OpenRead($Path)
    $records=New-Object 'System.Collections.Generic.List[object]'
    try {
        foreach($entry in $archive.Entries) {
            if($entry.FullName.EndsWith('/')) { continue }
            $stream=$entry.Open();$hasher=[Security.Cryptography.SHA256]::Create()
            try {
                $hash=[BitConverter]::ToString($hasher.ComputeHash($stream)).Replace('-','').ToLowerInvariant()
                $records.Add([pscustomobject]@{name=$entry.FullName;bytes=$entry.Length;sha256=$hash})
            } finally { $hasher.Dispose();$stream.Dispose() }
        }
    } finally { $archive.Dispose() }
    return $records.ToArray()
}
function FixtureWritePinsAndProvenance {
    $path=Join-Path $fixtureRoot 'data\BINARY_PATCH_PROVENANCE.json'
    FixtureText $path ($fixtureProvenance | ConvertTo-Json -Depth 12)
    $fixturePins.binaryPatchProvenanceSha256=(Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant()
    FixtureText (Join-Path $fixtureRoot 'DELIVERY_PINS.json') ($fixturePins | ConvertTo-Json -Depth 4)
}
function FixtureChangeEntry([string]$Path,[string]$Name,[byte[]]$Bytes,[string]$Action) {
    $archive=[IO.Compression.ZipFile]::Open($Path,[IO.Compression.ZipArchiveMode]::Update)
    try {
        if($Action -ne 'append') {
            $old=$archive.GetEntry($Name)
            if($old) { $old.Delete() }
        }
        if($Action -eq 'delete') { return }
        $entry=$archive.CreateEntry($Name,[IO.Compression.CompressionLevel]::NoCompression)
        $stream=$entry.Open()
        try { $stream.Write($Bytes,0,$Bytes.Length) } finally { $stream.Dispose() }
    } finally { $archive.Dispose() }
}

try {
    $fixtureRoot=Join-Path $work 'kit'
    foreach($dir in @($fixtureRoot,(Join-Path $fixtureRoot 'internal'),(Join-Path $fixtureRoot 'data'),(Join-Path $work 'local'),(Join-Path $work 'temp'))){$null=New-Item -Path $dir -ItemType Directory -Force}
    $env:LOCALAPPDATA=Join-Path $work 'local';$env:TEMP=Join-Path $work 'temp';$env:TMP=$env:TEMP
    foreach($rel in @('실행.cmd','사용안내.txt','README_FIRST.md','POWER_SHELL_ERROR_CHECKLIST.txt','internal\BOOTSTRAP.ps1','internal\JH233-UPDATE.ps1')){Copy-Item -LiteralPath (Join-Path $KitRoot $rel) -Destination (Join-Path $fixtureRoot $rel)}
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem

    # Only literal reviewed allowlists are read here; no production script is executed.
    $publishedRunner=Get-Content -LiteralPath (Join-Path $KitRoot 'internal\JH233-UPDATE.ps1') -Raw -Encoding UTF8
    $entryDeclaration=[regex]::Match($publishedRunner,'(?m)^\$AllowedPatchEntries = @\(([^\r\n]+)\)').Groups[1].Value
    Check ($entryDeclaration.Length -gt 0) 'Reviewed changed-entry declaration exists'
    $fixtureAllowedChanges=@([regex]::Matches($entryDeclaration,'''([^'']+)''') | ForEach-Object {$_.Groups[1].Value})
    $script:FixtureChangedProfm=$fixtureAllowedChanges -contains 'assets/dexopt/baseline.profm'
    # Synthetic parent and candidate contain no runnable Android code or credentials.
    $parentFixture=Join-Path $work 'parent232-synthetic.apk'
    $unsignedFixture=Join-Path $fixtureRoot 'data\app-release-unsigned.apk'
    FixtureApk $parentFixture 232
    FixtureApk $unsignedFixture 233
    FixtureText (Join-Path $fixtureRoot 'data\SOURCE_LOCK.json') '{"synthetic":true,"files":[]}'
    $fixtureCertificate='7cc577efe48e865fdbe799b92aa9edf89724631361ae97979f2b8e4a940a288b'
    $fixtureParentSha=(Get-FileHash -LiteralPath $parentFixture -Algorithm SHA256).Hash.ToLowerInvariant()
    $fixtureParentBytes=(Get-Item -LiteralPath $parentFixture).Length
    $fixtureSourceLockSha=(Get-FileHash -LiteralPath (Join-Path $fixtureRoot 'data\SOURCE_LOCK.json') -Algorithm SHA256).Hash.ToLowerInvariant()
    $fixtureHistory=[ordered]@{schema='JH233_FIXED_PRIOR_STOP_BINDING_V1';priorId=('1'*32);oldStageDirectory='J232';oldRoot=('p-'+('2'*32));oldReportKind='JH232_SIGN_UPDATE_RESULT_V1';oldBootstrapReportKind='JH232_BOOTSTRAP_RESULT_V1';oldUnsignedSha256=$fixtureParentSha;package='com.koreanlifehub.bridge';certificateSha256=$fixtureCertificate}
    FixtureText (Join-Path $fixtureRoot 'data\HISTORY_BINDING.json') ($fixtureHistory | ConvertTo-Json)
    $fixtureHistorySha=(Get-FileHash -LiteralPath (Join-Path $fixtureRoot 'data\HISTORY_BINDING.json') -Algorithm SHA256).Hash.ToLowerInvariant()
    $fixturePins=[ordered]@{schema='JH233_BINARY_PATCH_RELEASE_PINS_V1';package='com.koreanlifehub.bridge';fromVersion='232';fromName='jh232-camera-readbackv2-secure56';toVersion='233';toName='jh233-camera-sequencev1-secure56';unsignedSha256=(Get-FileHash -LiteralPath $unsignedFixture -Algorithm SHA256).Hash.ToLowerInvariant();unsignedBytes=(Get-Item -LiteralPath $unsignedFixture).Length;sourceLockSha256=$fixtureSourceLockSha;binaryPatchProvenanceSha256=$null;historyBindingSha256=$fixtureHistorySha;certificateSha256=$fixtureCertificate}
    $fixtureProvenance=[ordered]@{
        schema='JH233_CAMERA_SEQUENCE_BINARY_PATCH_PROVENANCE_V1'
        parent=[ordered]@{package='com.koreanlifehub.bridge';versionCode=232;versionName='jh232-camera-readbackv2-secure56';apkSha256=$fixtureParentSha;apkBytes=$fixtureParentBytes;sourceLockSha256=$fixtureSourceLockSha;entries=@(FixtureEntryRecords $parentFixture)}
        candidate=[ordered]@{package='com.koreanlifehub.bridge';versionCode=233;versionName='jh233-camera-sequencev1-secure56';apkSha256=$fixturePins.unsignedSha256;apkBytes=$fixturePins.unsignedBytes;entries=@(FixtureEntryRecords $unsignedFixture)}
        changedEntries=@($fixtureAllowedChanges)
        patch=[ordered]@{classDescriptors=@(
            'Lcom/koreanlifehub/bridge/kabiseo/contract/CameraConfigGate;',
            'Lcom/koreanlifehub/bridge/kabiseo/contract/CameraCommandLedger;',
            'Lcom/koreanlifehub/bridge/kabiseo/runtime/SharedPrefsCameraCommandLedger;',
            'Lcom/koreanlifehub/bridge/kabiseo/runtime/SharedPrefsCameraCommandLedger$Companion;',
            'Lcom/jh/photomaster/MainActivity;');purpose='DISTINCT_VERIFIED_SETTINGS_WITHIN_PARENT_COMMAND'}
        manifest=[ordered]@{versionCode=233;versionName='jh233-camera-sequencev1-secure56';changed_byte_offsets=@();only_version_fields_changed=$true;size_unchanged=$true}
        baselineProfile=[ordered]@{entries=@([ordered]@{key='classes4.dex';checksum_body_offset=0;old_crc32=0;new_crc32=1;method_ids=0;class_count=0;hot_method_region_bytes=0});only_checksum_changed_in_body=$true;uncompressed_size=0;method_and_type_indices_preserved=$true;profm_preserved=$true}
        validation=[ordered]@{zipCrc='SYNTHETIC_FIXTURE';alignment16k='SYNTHETIC_FIXTURE';aaptMetadata='SYNTHETIC_FIXTURE';unchangedApkEntries=2;changedApkEntries=4;wholeAndroidSourceBuild=$false;signed=$false;installed=$false;phoneReadbackVerified=$false}
    }
    FixtureWritePinsAndProvenance
    $mainSource=Get-Content -LiteralPath (Join-Path $fixtureRoot 'internal\JH233-UPDATE.ps1') -Raw -Encoding UTF8
    $mainPrelude=($mainSource -split '# MAIN_ENTRY',2)[0]
    # Only the reviewed literal fixture identity is substituted. The actual
    # hash comparison, schema, certificate and payload validators stay intact.
    # Use a single-quoted regex to keep PowerShell variable interpolation out.
    $pinPattern='(?m)(if\(\(Sha256 \$pinPath\) -cne )''[a-f0-9]{64}''(\) \{ throw ''REVIEWED_PINS_MISMATCH'' \})'
    Check ([regex]::Matches($mainPrelude,$pinPattern).Count -eq 1) 'One fixed pins comparison'
    $mainPrelude=[regex]::Replace($mainPrelude,$pinPattern,'${1}$script:FixturePinsDigest${2}')
    $fixtureMainPrelude=Join-Path $fixtureRoot 'internal\Fixture-Main-Prelude.ps1'
    [IO.File]::WriteAllText($fixtureMainPrelude,$mainPrelude,[Text.UTF8Encoding]::new($true))
    . $fixtureMainPrelude
    $DeliveryRoot=$fixtureRoot
    # Change only the expected fixture identities; the production validation functions are not replaced.
    $ParentUnsignedSha=$fixtureParentSha
    $ParentUnsignedBytes=[int64]$fixtureParentBytes
    $ParentSourceLockSha=$fixtureSourceLockSha
    $ExpectedHistoryBindingSha=$fixtureHistorySha
    $script:FixtureInstallCalls=0;$script:FixtureSignCalls=0;$script:FixtureNativeCalls=0
    $script:FixtureBeforeVersion='232';$script:FixtureAfterVersion='233'
    $script:FixtureChildCalls=0
    function FindAndroidTools {return [pscustomobject]@{Adb='FIXTURE_ADB';Aapt='FIXTURE_AAPT';Signer='FIXTURE_SIGNER'}}
    function Find-Keytool {return 'FIXTURE_KEYTOOL'}
    # Other cases mock the Windows event source; dedicated history cases execute
    # the real FIX2 gate and private-binding reader against synthetic records.
    function AssertCrashGate([string]$Phase){$script:HistoryHash=TextSha ('fixture-history|'+$RunId);Evidence ('WINDOWS_HISTORY_'+$Phase) 'FIXTURE_EXTERNAL_BOUNDARY'}
    function Request-Jh232Consent([string]$Serial,[string]$ParentHash){
        # Harmless UI boundary only. Production has no command-line approval.
        $asked=Get-Jh232Binding $Serial $ParentHash
        Check (Test-Jh232Decision 6 1 $asked (Get-Jh232Binding $Serial $ParentHash)) 'Actual current-run approval predicate'
        $script:ApprovalBinding=$asked;$script:InstallApproval='APPROVED_THIS_RUN'
    }
    function Auto-FindOriginalSigner([string]$Tool,[string]$BuildRoot){
        if($CaseName -eq 'missing-original-key'){throw 'EXACT_JH222_SIGNER_LOCATOR_NOT_FOUND_OR_INVALID_NO_SIGN'}
        if($CaseName -eq 'preserve-current-sign-temp'){
            $path=Join-Path $DeliveryRoot ('SIGNED_APK_ONLY\jh233-'+$RunId+'.partial.apk')
            FixtureText $path 'PREEXISTING_PARTIAL_MUST_SURVIVE'
        }
        $cert=$Certificate;if($CaseName -eq 'wrong-original-cert'){$cert=('0'*64)}
        return @{Path=(Join-Path $work 'synthetic-not-a-key.fixture');Alias='fixture';StorePassword='fixture-only';KeyPassword='fixture-only';Certificate=$cert}
    }
    function Read-PublicSignerCert([string]$Tool,[string]$KeyStore,[string]$Alias){if($CaseName -eq 'wrong-repeat-cert'){return ('0'*64)};return $Certificate}
    function ExecNative([string]$Exe,[string[]]$Arguments){
        $script:FixtureNativeCalls++
        if($Exe -eq 'FIXTURE_AAPT'){
            Check ($Arguments[0] -eq 'dump' -and $Arguments[1] -eq 'badging') 'Only aapt metadata reads allowed'
            $name=Split-Path -Leaf $Arguments[2]
            $version=$ToVersion;$versionName=$ToName
            if($name -in @('BEFORE-installed-base.apk','CONFIRM-installed-base.apk')){$version=$script:FixtureBeforeVersion}
            if($name -eq 'AFTER-installed-base.apk'){$version=$script:FixtureAfterVersion}
            if($version -eq $FromVersion){$versionName=$FromName}
            $output="package: name='$PackageId' versionCode='$version' versionName='$versionName'"
            if($CaseName -eq 'debuggable-apk'){$output+="`napplication-debuggable"}
            return [pscustomobject]@{Code=0;Output=$output}
        }
        if($Exe -eq 'FIXTURE_SIGNER'){
            if($Arguments[0] -eq 'verify'){
                $cert=$Certificate;$path=$Arguments[$Arguments.Length-1]
                if($CaseName -eq 'wrong-signed-cert' -or ($CaseName -eq 'wrong-installed-cert' -and (Split-Path -Leaf $path) -eq 'BEFORE-installed-base.apk')){$cert=('0'*64)}
                return [pscustomobject]@{Code=0;Output=('Signer #1 certificate SHA-256 digest: '+$cert)}
            }
            Check ($Arguments[0] -eq 'sign') 'Only sign or verify fixture operation allowed'
            $script:FixtureSignCalls++
            $outIndex=[Array]::IndexOf($Arguments,'--out')
            Check ($outIndex -gt 0) 'Signer out parameter'
            $outPath=$Arguments[$outIndex+1]
            Copy-Item -LiteralPath $Arguments[$Arguments.Length-1] -Destination $outPath -Force
            if($CaseName -eq 'signed-payload-changed'){
                $opened=[IO.Compression.ZipFile]::Open($outPath,[IO.Compression.ZipArchiveMode]::Update)
                try{$entry=$opened.CreateEntry('unexpected.txt');$s=$entry.Open();try{$s.WriteByte(1)}finally{$s.Dispose()}}finally{$opened.Dispose()}
            }
            return [pscustomobject]@{Code=0;Output='FIXTURE SIGNER'}
        }
        Check ($Exe -eq 'FIXTURE_ADB') 'All native calls must hit harmless fixture tools'
        if($Arguments[0] -eq 'devices'){
            $text="List of devices attached`nfixture-device device"
            if($CaseName -eq 'no-device'){$text='List of devices attached'}
            if($CaseName -eq 'multiple-devices'){$text+="`nfixture-two device"}
            if($CaseName -eq 'unauthorized-device'){$text="List of devices attached`nfixture-device unauthorized"}
            return [pscustomobject]@{Code=0;Output=$text}
        }
        if($Arguments[0] -eq '-d'){
            Check ($Arguments.Length -eq 2 -and $Arguments[1] -eq 'get-serialno') 'Only USB identity read'
            return [pscustomobject]@{Code=0;Output='fixture-device'}
        }
        Check ($Arguments[0] -eq '-s' -and $Arguments[1] -eq 'fixture-device') 'Exact fixture device only'
        if($Arguments[2] -eq 'shell'){
            Check (($Arguments[3..5] -join ' ') -eq ('pm path '+$PackageId)) 'Only package path read allowed'
            return [pscustomobject]@{Code=0;Output='package:/data/app/fixture/base.apk'}
        }
        if($Arguments[2] -eq 'pull'){
            $target=$Arguments[4]
            $from=Join-Path $DeliveryRoot 'SIGNED_APK_ONLY\JH233_CAMERA_SEQUENCE_ORIGINAL_CERT_SIGNED.apk'
            $isBefore=(Split-Path -Leaf $target) -in @('BEFORE-installed-base.apk','CONFIRM-installed-base.apk')
            if($isBefore -and $script:FixtureBeforeVersion -ne $ToVersion) { $from=$parentFixture }
            Copy-Item -LiteralPath $from -Destination $target
            if($isBefore) {
                if($CaseName -eq 'wrong-installed-parent-payload') { FixtureChangeEntry $target 'classes4.dex' ([Text.Encoding]::UTF8.GetBytes('SYNTHETIC DEX BAD')) 'replace' }
                if($CaseName -eq 'missing-installed-parent-entry') { FixtureChangeEntry $target 'assets/jh-release.json' ([byte[]]@()) 'delete' }
                if($CaseName -eq 'extra-installed-parent-entry') { FixtureChangeEntry $target 'unexpected.txt' ([byte[]]@(1)) 'append' }
                if($CaseName -eq 'duplicate-installed-parent-entry') { FixtureChangeEntry $target 'classes4.dex' ([byte[]]@(1)) 'append' }
            }
            if($CaseName -eq 'post-install-wrong-hash' -and (Split-Path -Leaf $target) -eq 'AFTER-installed-base.apk'){
                $s=[IO.File]::OpenWrite($target);try{$s.Position=100;$s.WriteByte(77)}finally{$s.Dispose()}
            }
            return [pscustomobject]@{Code=0;Output='FIXTURE PULL'}
        }
        Check ($Arguments[2] -eq 'install' -and $Arguments[3] -eq '-r' -and $Arguments.Length -eq 5) 'Only one data-preserving fixture update allowed'
        $script:FixtureInstallCalls++
        Check (Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA 'JH\install-attempts')) 'Durable intent directory exists before dispatch'
        $journal=@(Get-ChildItem -LiteralPath (Join-Path $env:LOCALAPPDATA 'JH\install-attempts') -File)
        Check ($journal.Count -eq 1) 'Exactly one durable journal before dispatch'
        $j=Get-Content -LiteralPath $journal[0].FullName -Raw | ConvertFrom-Json
        Check ($j.run_id -ceq $RunId -and $j.unsigned_apk_sha256 -ceq $ExpectedUnsignedSha) 'Current intent saved before dispatch'
        $rc=0;if($CaseName -eq 'nonzero-install-exact-readback'){$rc=1}
        return [pscustomobject]@{Code=$rc;Output='FIXTURE INSTALL'}
    }
    $finalFixture=Join-Path $fixtureRoot 'SIGNED_APK_ONLY\JH233_CAMERA_SEQUENCE_ORIGINAL_CERT_SIGNED.apk'
    if($CaseName -in @('reuse-signed-apk','preserve-existing-signed-apk','already-installed-exact','uncertain-no-replay','resign-no-replay')){
        $null=New-Item -Path (Split-Path -Parent $finalFixture) -ItemType Directory
        Copy-Item -LiteralPath $unsignedFixture -Destination $finalFixture
    }

    if($CaseName -eq 'invalid-provenance-schema') { $fixtureProvenance.schema='WRONG';FixtureWritePinsAndProvenance }
    if($CaseName -eq 'wrong-provenance-parent') { $fixtureProvenance.parent.apkSha256='0'*64;FixtureWritePinsAndProvenance }
    if($CaseName -eq 'wrong-provenance-source-lock') { $fixtureProvenance.parent.sourceLockSha256='0'*64;FixtureWritePinsAndProvenance }
    if($CaseName -eq 'wrong-provenance-candidate') { $fixtureProvenance.candidate.apkSha256='0'*64;FixtureWritePinsAndProvenance }
    if($CaseName -eq 'wrong-provenance-entry-hash') {
        ($fixtureProvenance.candidate.entries | Where-Object {$_.name -ceq 'classes4.dex'}).sha256='0'*64
        FixtureWritePinsAndProvenance
    }
    if($CaseName -eq 'changed-entry-not-allowed') {
        FixtureChangeEntry $unsignedFixture 'classes.dex' ([Text.Encoding]::UTF8.GetBytes('UNALLOWED PRIMARY DEX CHANGE')) 'replace'
        $fixturePins.unsignedSha256=(Get-FileHash -LiteralPath $unsignedFixture -Algorithm SHA256).Hash.ToLowerInvariant()
        $fixturePins.unsignedBytes=(Get-Item -LiteralPath $unsignedFixture).Length
        $fixtureProvenance.candidate.apkSha256=$fixturePins.unsignedSha256
        $fixtureProvenance.candidate.apkBytes=$fixturePins.unsignedBytes
        $fixtureProvenance.candidate.entries=@(FixtureEntryRecords $unsignedFixture)
        FixtureWritePinsAndProvenance
    }
    if($CaseName -eq 'wrong-provenance-hash') { $fixturePins.binaryPatchProvenanceSha256='0'*64;FixtureText (Join-Path $fixtureRoot 'DELIVERY_PINS.json') ($fixturePins | ConvertTo-Json) }
    if($CaseName -eq 'missing-provenance') { Remove-Item -LiteralPath (Join-Path $fixtureRoot 'data\BINARY_PATCH_PROVENANCE.json') }

    if($CaseName -eq 'wrong-unsigned-hash'){$fixturePins.unsignedSha256='0'*64;FixtureText (Join-Path $fixtureRoot 'DELIVERY_PINS.json') ($fixturePins | ConvertTo-Json)}
    if($CaseName -eq 'wrong-source-lock'){$fixturePins.sourceLockSha256='0'*64;FixtureText (Join-Path $fixtureRoot 'DELIVERY_PINS.json') ($fixturePins | ConvertTo-Json)}
    if($CaseName -eq 'invalid-pins-schema'){$fixturePins.schema='WRONG';FixtureText (Join-Path $fixtureRoot 'DELIVERY_PINS.json') ($fixturePins | ConvertTo-Json)}
    if($CaseName -eq 'wrong-installed-version'){$script:FixtureBeforeVersion='229'}
    if($CaseName -eq 'already-installed-exact'){$script:FixtureBeforeVersion='233'}
    if($CaseName -in @('uncertain-no-replay','resign-no-replay')){$script:FixtureAfterVersion='232'}
    if($CaseName -eq 'preserve-readback-folder'){
        $preexistingScratch=Join-Path ([IO.Path]::GetTempPath()) ('JH233-device-read-'+$RunId)
        $null=New-Item -Path $preexistingScratch -ItemType Directory
        FixtureText (Join-Path $preexistingScratch 'keep.txt') 'PREEXISTING_READBACK_MUST_SURVIVE'
    }
    if($CaseName -eq 'preserve-existing-result'){
        $preexistingResult=Join-Path $fixtureRoot ('runs\'+$RunId+'\RESULT.txt')
        $null=New-Item -Path (Split-Path -Parent $preexistingResult) -ItemType Directory -Force
        FixtureText $preexistingResult 'PREEXISTING_RESULT_MUST_SURVIVE'
    }
    if($CaseName -eq 'result-fallback'){FixtureText (Join-Path $fixtureRoot 'runs') 'BLOCKER'}
    if($CaseName -eq 'all-result-writes-fail'){
        FixtureText (Join-Path $work 'not-directory') 'BLOCKER'
        function ReportDirectories {return @((Join-Path $work 'not-directory\child'))}
    }
    $script:FixturePinsDigest=(Get-FileHash -LiteralPath (Join-Path $fixtureRoot 'DELIVERY_PINS.json') -Algorithm SHA256).Hash.ToLowerInvariant()
    if($CaseName -like 'boot-*'){
        # Staging and every preflight validator run unchanged. Resolve the OS
        # local-app-data boundary only to this disposable fixture directory.
        $bootSource=Get-Content -LiteralPath (Join-Path $fixtureRoot 'internal\BOOTSTRAP.ps1') -Raw -Encoding UTF8
        if($CaseName -eq 'boot-parse-failure'){
            [IO.File]::AppendAllText((Join-Path $fixtureRoot 'internal\JH233-UPDATE.ps1'),"`r`nfunction Incomplete {",[Text.UTF8Encoding]::new($false))
        }
        if($CaseName -eq 'boot-automatic-variable'){
            [IO.File]::AppendAllText((Join-Path $fixtureRoot 'internal\JH233-UPDATE.ps1'),"`r`n`$Matches='fixture'`r`n",[Text.UTF8Encoding]::new($false))
        }
        if($CaseName -eq 'boot-protected-home'){
            [IO.File]::AppendAllText((Join-Path $fixtureRoot 'internal\JH233-UPDATE.ps1'),"`r`n`$HOME='fixture'`r`n",[Text.UTF8Encoding]::new($false))
        }
        if($CaseName -eq 'boot-bad-bom'){
            $path=Join-Path $fixtureRoot 'internal\JH233-UPDATE.ps1';$bytes=[IO.File]::ReadAllBytes($path);[IO.File]::WriteAllBytes($path,$bytes[3..($bytes.Length-1)])
        }
        $osPath='[Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)'
        Check ([regex]::Matches($bootSource,[regex]::Escape($osPath)).Count -eq 1) 'One local-app-data OS boundary'
        $bootSource=$bootSource.Replace($osPath,'$env:LOCALAPPDATA')
        # Replace only the literal hashes of our synthetic fixture inputs,
        # including intentionally malformed scripts for parser-negative cases.
        FixtureManifest
        $manifest=Get-Content -LiteralPath (Join-Path $fixtureRoot 'PACKAGE_SHA256.json') -Raw | ConvertFrom-Json
        foreach($property in $manifest.PSObject.Properties){
            $rel=$property.Name;$hash=[string]$property.Value.sha256
            $pattern='(?m)('''+[regex]::Escape($rel)+'''='')[^'']+('')'
            if([regex]::Matches($bootSource,$pattern).Count -eq 1){$bootSource=[regex]::Replace($bootSource,$pattern,('${1}'+$hash+'${2}'))}
        }
        $runnerHash=[string]$manifest.PSObject.Properties['internal/JH233-UPDATE.ps1'].Value.sha256
        $runnerPattern='(?m)(if\(\$runnerHash -cne '')[a-f0-9]{64}(''\) \{throw ''RUNNER_NOT_REVIEWED''\})'
        Check ([regex]::Matches($bootSource,$runnerPattern).Count -eq 1) 'One reviewed runner comparison'
        $bootSource=[regex]::Replace($bootSource,$runnerPattern,('${1}'+$runnerHash+'${2}'))
        $limitPattern='(?m)(if\(\$rel -ceq ''data\\app-release-unsigned\.apk''\)\{\$limit=)[0-9]+(\})'
        Check ([regex]::Matches($bootSource,$limitPattern).Count -eq 1) 'One exact synthetic APK copy limit'
        $bootSource=[regex]::Replace($bootSource,$limitPattern,('${1}'+$fixturePins.unsignedBytes+'${2}'))
        [IO.File]::WriteAllText((Join-Path $fixtureRoot 'internal\BOOTSTRAP.ps1'),$bootSource,[Text.UTF8Encoding]::new($true))
        $fixtureBootPrelude=Join-Path $fixtureRoot 'internal\Fixture-Boot-Prelude.ps1'
        [IO.File]::WriteAllText($fixtureBootPrelude,($bootSource -split '# BOOTSTRAP_MAIN_ENTRY',2)[0],[Text.UTF8Encoding]::new($true))
        . $fixtureBootPrelude
        $BootRoot=$fixtureRoot
        function InvokeUpdateChild([string]$Runner,[string]$Id){
            $script:FixtureChildCalls++;$script:BootDispatched=$true
            if($CaseName -eq 'boot-report-fallback'){FixtureText (Join-Path $BootRoot 'bootstrap-runs') 'BLOCKER'}
            if($CaseName -eq 'boot-no-receipt'){return [pscustomobject]@{Code=0}}
            $kind='JH233_SIGN_UPDATE_RESULT_V1';$idValue=$Id;$status='PASS_UPDATE_INSTALLED_VERIFIED';$code=0
            if($CaseName -eq 'boot-wrong-kind'){$kind='JH230_RESULT'}
            if($CaseName -eq 'boot-stale-run-id'){$idValue=[Guid]::NewGuid().ToString('N')}
            if($CaseName -eq 'boot-child-blocked'){$status='BLOCKED_NO_INSTALL';$code=2}
            $dir=Join-Path $BootRoot ('runs\'+$Id);$null=New-Item -Path $dir -ItemType Directory -Force
            FixtureText (Join-Path $dir 'RESULT.txt') ("REPORT_KIND: $kind`r`nRUN_ID: $idValue`r`nSTATUS: $status`r`n")
            return [pscustomobject]@{Code=$code}
        }
        FixtureManifest
        if($CaseName -eq 'boot-hash-mismatch'){FixtureText (Join-Path $fixtureRoot 'README_FIRST.md') 'CHANGED'}
        if($CaseName -eq 'boot-all-reports-fail'){
            FixtureText (Join-Path $work 'not-directory') 'BLOCKER'
            function BootResultDirs {return @((Join-Path $work 'not-directory\child'))}
        }
        $resultCode=InvokeJh232Bootstrap
        if($CaseName -in @('boot-pass','boot-report-fallback')){Check ($resultCode -eq 0 -and $BootStatus -eq 'PASS_CURRENT_RUNNER_RESULT_VERIFIED') 'Bootstrap current success receipt'}
        elseif($CaseName -eq 'boot-child-blocked'){Check ($resultCode -eq 4 -and $BootStatus -eq 'BLOCKED_CHILD_REPORTED_NO_INSTALL') 'Bootstrap current blocked receipt'}
        elseif($CaseName -in @('boot-parse-failure','boot-automatic-variable','boot-protected-home','boot-bad-bom','boot-hash-mismatch')){Check ($resultCode -eq 4 -and $FixtureChildCalls -eq 0 -and $BootStatus -eq 'BLOCKED_NO_RUNNER_DISPATCH') 'Bootstrap preflight no dispatch'}
        elseif($CaseName -eq 'boot-all-reports-fail'){Check ($resultCode -eq 2 -and -not $BootSaved) 'Bootstrap cannot claim result saved'}
        else{Check ($resultCode -eq 2 -and $BootStatus -eq 'UNKNOWN_AFTER_RUNNER_DISPATCH_NO_REPLAY') 'Untrusted/missing current receipt is unknown'}
        $expectedBootReasons=@{
            'boot-pass'='CURRENT_RUN_ID_AND_REPORT_KIND_MATCH';'boot-report-fallback'='CURRENT_RUN_ID_AND_REPORT_KIND_MATCH';
            'boot-all-reports-fail'='CURRENT_RUN_ID_AND_REPORT_KIND_MATCH';'boot-child-blocked'='CURRENT_RUNNER_BLOCKED_SEE_CHILD_RESULT';
            'boot-parse-failure'='POWERSHELL_51_PARSE_FAILED';'boot-automatic-variable'='POWERSHELL_AUTOMATIC_VARIABLE_COLLISION';
            'boot-protected-home'='POWERSHELL_AUTOMATIC_VARIABLE_COLLISION';'boot-bad-bom'='POWERSHELL_UTF8_BOM_REQUIRED';
            'boot-hash-mismatch'='DELIVERY_FILE_HASH_OR_SIZE_MISMATCH';'boot-stale-run-id'='CURRENT_RUN_ID_RESULT_MISSING_OR_INVALID_NO_REPLAY';
            'boot-wrong-kind'='CURRENT_RUN_ID_RESULT_MISSING_OR_INVALID_NO_REPLAY';'boot-no-receipt'='CURRENT_RUN_ID_RESULT_MISSING_OR_INVALID_NO_REPLAY'
        }
        Check ($BootReason -ceq $expectedBootReasons[$CaseName]) ('Exact bootstrap reason for '+$CaseName+': '+$BootReason)
        Check ($FixtureInstallCalls -eq 0 -and $FixtureSignCalls -eq 0) 'Bootstrap test never touches sign/install'
    } else {
        $resultCode=Invoke-Jh232Update
        $expectedBlock=@('missing-provenance','wrong-provenance-hash','invalid-provenance-schema','wrong-provenance-parent','wrong-provenance-source-lock','wrong-provenance-candidate','wrong-provenance-entry-hash','changed-entry-not-allowed','wrong-installed-parent-payload','missing-installed-parent-entry','extra-installed-parent-entry','duplicate-installed-parent-entry','wrong-unsigned-hash','wrong-source-lock','invalid-pins-schema','missing-original-key','wrong-original-cert','wrong-repeat-cert','wrong-signed-cert','signed-payload-changed','no-device','multiple-devices','unauthorized-device','wrong-installed-version','wrong-installed-cert','debuggable-apk','preserve-current-sign-temp','preserve-readback-folder')
        if($CaseName -in $expectedBlock){Check ($resultCode -eq 2 -and $FixtureInstallCalls -eq 0 -and $Status -eq 'BLOCKED_NO_INSTALL') 'Blocked before install'}
        elseif($CaseName -eq 'already-installed-exact'){Check ($resultCode -eq 0 -and $FixtureInstallCalls -eq 0 -and $Status -eq 'ALREADY_INSTALLED_VERIFIED_NO_INSTALL') 'Already installed skip'}
        elseif($CaseName -eq 'all-result-writes-fail'){Check ($resultCode -eq 2 -and -not $ResultSaved) 'No false saved result'}
        elseif($CaseName -in @('post-install-wrong-hash','uncertain-no-replay','resign-no-replay')){Check ($resultCode -eq 2 -and $FixtureInstallCalls -eq 1 -and $Status -eq 'UPDATE_OUTCOME_UNCONFIRMED_NO_RETRY') 'Unconfirmed update no replay'}
        else{Check ($resultCode -eq 0 -and $FixtureInstallCalls -eq 1 -and $Status -eq 'PASS_UPDATE_INSTALLED_VERIFIED') 'Single update exact readback'}
        if($CaseName -in @('wrong-unsigned-hash','wrong-source-lock','invalid-pins-schema','missing-original-key','wrong-original-cert','wrong-repeat-cert','debuggable-apk')){Check ($FixtureSignCalls -eq 0) 'No signing before preconditions'}

        if($CaseName -in @('missing-provenance','wrong-provenance-hash','invalid-provenance-schema','wrong-provenance-parent','wrong-provenance-source-lock','wrong-provenance-candidate','wrong-provenance-entry-hash','changed-entry-not-allowed')) {
            Check ($FixtureSignCalls -eq 0 -and $FixtureNativeCalls -eq 0) 'Invalid provenance is rejected before any signing or native dispatch'
        }
        if($CaseName -in @('wrong-installed-parent-payload','missing-installed-parent-entry','extra-installed-parent-entry','duplicate-installed-parent-entry')) {
            Check ($FixtureInstallCalls -eq 0 -and (Sha256 $parentFixture) -ceq $fixtureParentSha) 'Different installed parent is blocked; original synthetic parent is preserved'
            $expectedParentReason=if($CaseName -eq 'wrong-installed-parent-payload'){'INSTALLED_PARENT_APK_ENTRY_HASH_MISMATCH'}else{'INSTALLED_PARENT_APK_ENTRY_SET_MISMATCH'}
            Check ($Reason -ceq $expectedParentReason) 'Parent entry validator rejects the actual changed installed payload'
        }
        if($CaseName -in @('reuse-signed-apk','preserve-existing-signed-apk','already-installed-exact')){Check ($FixtureSignCalls -eq 0) 'Exact existing signed APK reused'}
        if($CaseName -eq 'preserve-existing-signed-apk'){Check ((Sha256 $finalFixture) -ceq $fixturePins.unsignedSha256) 'Existing signed fixture unmodified'}
        if($CaseName -eq 'preserve-current-sign-temp'){Check ((Get-Content -LiteralPath (Join-Path $DeliveryRoot ('SIGNED_APK_ONLY\jh233-'+$RunId+'.partial.apk')) -Raw) -ceq 'PREEXISTING_PARTIAL_MUST_SURVIVE') 'Preexisting partial never cleaned'}
        if($CaseName -eq 'preserve-readback-folder'){Check ((Get-Content -LiteralPath (Join-Path $preexistingScratch 'keep.txt') -Raw) -ceq 'PREEXISTING_READBACK_MUST_SURVIVE') 'Preexisting scratch never cleaned'}
        if($CaseName -eq 'preserve-existing-result'){Check ((Get-Content -LiteralPath $preexistingResult -Raw) -ceq 'PREEXISTING_RESULT_MUST_SURVIVE') 'Existing result never overwritten';Check ($ActualResultPath -cne $preexistingResult) 'New report uses fallback'}
        if($CaseName -eq 'result-fallback'){Check ($ActualResultPath.StartsWith($env:LOCALAPPDATA)) 'LocalAppData report fallback'}
        if($CaseName -in @('uncertain-no-replay','resign-no-replay')){
            if($CaseName -eq 'resign-no-replay'){
                $beforeHash=Sha256 $finalFixture
                $bytes=[IO.File]::ReadAllBytes($finalFixture);$extra=[Text.Encoding]::ASCII.GetBytes('fixture-new-signature-identity')
                $bytes[$bytes.Length-2]=[byte]$extra.Length;$bytes[$bytes.Length-1]=0
                [IO.File]::WriteAllBytes($finalFixture,($bytes+$extra))
                Check ((Sha256 $finalFixture) -cne $beforeHash) 'Synthetic resign hash changed'
                AssertPayloadUnchanged $unsignedFixture $finalFixture
            }
            $RunId=[Guid]::NewGuid().ToString('N');$Status='NOT_STARTED';$Reason='NOT_STARTED';$Stage='INIT'
            $InstallAttempted=$false;$AdbInstallStarted=$false;$ResultSaved=$false;$CreatedTempFile=$null;$ScratchFolder=$null;$OwnsMutex=$false;$RunLock=$null;$Mutex=$null
            $InstallApproval='NOT_REQUESTED';$ApprovalBinding='';$HistoryHash=''
            $resultCode=Invoke-Jh232Update
            Check ($resultCode -eq 2 -and $FixtureInstallCalls -eq 1 -and $Reason -eq 'INSTALL_INTENT_ALREADY_EXISTS_OR_JOURNAL_FAILED_NO_RETRY') 'New run and changed signature cannot replay same unsigned intent'
        }
        if($CaseName -ne 'all-result-writes-fail'){
            Check ($ResultSaved -and (Test-Path -LiteralPath $ActualResultPath)) 'Current RESULT saved'
            $report=Get-Content -LiteralPath $ActualResultPath -Raw
            Check ($report.Contains('RUN_ID: '+$RunId) -and $report.Contains('REPORT_KIND: JH233_SIGN_UPDATE_RESULT_V1')) 'Current report identity'
            Check (-not $report.Contains('fixture-only') -and -not $report.Contains('synthetic-not-a-key')) 'No credential or key path in reports'
        }
    }
    Write-Host ('FIXTURE_PASS: '+$CaseName)
    $exitCode=0
} catch {
    Write-Host ('FIXTURE_FAIL: '+$CaseName+' '+$_.Exception.Message)
    Write-Host $_.ScriptStackTrace
} finally {
    $env:LOCALAPPDATA=$oldLocal;$env:TEMP=$oldTemp;$env:TMP=$oldTmp
    if(Test-Path -LiteralPath $work){Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue}
}
exit $exitCode

