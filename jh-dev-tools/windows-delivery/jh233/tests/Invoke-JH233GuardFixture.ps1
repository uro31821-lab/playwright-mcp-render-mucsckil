param([Parameter(Mandatory=$true)][string]$KitRoot,[Parameter(Mandatory=$true)][string]$CaseName)
$ErrorActionPreference='Stop'
$work=Join-Path ([IO.Path]::GetTempPath()) ('jh233-guard-'+[Guid]::NewGuid().ToString('N'))
$oldLocal=$env:LOCALAPPDATA
$exitCode=1
function Check([bool]$Condition,[string]$Message){if(-not $Condition){throw ('ASSERT_FAILED: '+$Message)}}
function Put([string]$Path,[string]$Value){[IO.File]::WriteAllText($Path,$Value,[Text.UTF8Encoding]::new($false))}
function ExpectBlock([scriptblock]$Action,[string]$Expected){
    $actual='';try{& $Action}catch{$actual=$_.Exception.Message}
    Check ($actual -ceq $Expected) ('Expected '+$Expected+'; got '+$actual)
}
try {
    foreach($rel in @('','internal','data','local')){$null=New-Item -Path (Join-Path $work $rel) -ItemType Directory -Force}
    $env:LOCALAPPDATA=Join-Path $work 'local'
    $source=Get-Content -LiteralPath (Join-Path $KitRoot 'internal\JH233-UPDATE.ps1') -Raw -Encoding UTF8
    $source=($source -split '# MAIN_ENTRY',2)[0]
    # Only the OS-known-folder boundary points at this disposable fixture.
    # All history, receipt, current event, decision and journal predicates are real.
    $osPath='[Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)'
    Check ([regex]::Matches($source,[regex]::Escape($osPath)).Count -eq 1) 'One historical local-app-data lookup'
    $source=$source.Replace($osPath,'$env:LOCALAPPDATA')
    $prelude=Join-Path $work 'internal\Fixture-Prelude.ps1'
    [IO.File]::WriteAllText($prelude,$source,[Text.UTF8Encoding]::new($true))
    . $prelude
    $DeliveryRoot=$work
    # These are public synthetic identities, never a user's stopped-run IDs.
    $ParentUnsignedSha='a'*64;$ExpectedUnsignedSha='b'*64;$SignedSha='c'*64
    $fixed=[ordered]@{schema='JH233_FIXED_PRIOR_STOP_BINDING_V1';priorId=('1'*32);oldStageDirectory='J232';
        oldRoot=('p-'+('2'*32));oldReportKind='JH232_SIGN_UPDATE_RESULT_V1';oldBootstrapReportKind='JH232_BOOTSTRAP_RESULT_V1';
        oldUnsignedSha256=$ParentUnsignedSha;package=$PackageId;certificateSha256=$Certificate}
    $historyFile=Join-Path $work 'data\HISTORY_BINDING.json'
    Put $historyFile ($fixed | ConvertTo-Json)
    $ExpectedHistoryBindingSha=Sha256 $historyFile
    $oldStage=Join-Path $env:LOCALAPPDATA 'JH\J232'
    $oldRoot=Join-Path $oldStage $fixed.oldRoot
    $childDir=Join-Path $oldRoot ('runs\'+$fixed.priorId)
    $outerDir=Join-Path $oldRoot ('bootstrap-runs\'+$fixed.priorId)
    foreach($dir in @($childDir,$outerDir)){$null=New-Item -Path $dir -ItemType Directory -Force}
    $cutoff=[datetime]::UtcNow.AddMinutes(-10)
    Check ($cutoff -gt $CrashBaseline.ToUniversalTime()) 'Synthetic history is after preserved crash baseline'
    $childLines=@('REPORT_KIND: JH232_SIGN_UPDATE_RESULT_V1',('RUN_ID: '+$fixed.priorId),('UTC: '+$cutoff.ToString('o')),
        'STATUS: BLOCKED_NO_INSTALL','STAGE: EXISTING_WINDOWS_CRASH_GATE','REASON: NEW_WINDOWS_CRASH_SINCE_PREVIOUS_AUDIT_STOP',
        ('APP_ID: '+$PackageId),('UNSIGNED_APK_SHA256: '+$ParentUnsignedSha),('EXPECTED_ORIGINAL_CERT_SHA256: '+$Certificate),
        'USER_INSTALL_APPROVAL: NOT_REQUESTED','UPDATE_ATTEMPTS: 0','SIGN_ATTEMPT_STARTED: False',
        'INSTALL_ATTEMPT_STARTED: False','ADB_INSTALL_COMMAND_DISPATCHED: False','NEW_WINDOWS_KERNELPOWER_OR_BUGCHECK: 2')
    $outerLines=@('REPORT_KIND: JH232_BOOTSTRAP_RESULT_V1',('RUN_ID: '+$fixed.priorId),('UTC: '+$cutoff.AddSeconds(1).ToString('o')),
        'STATUS: BLOCKED_CHILD_REPORTED_NO_INSTALL','REASON: CURRENT_RUNNER_BLOCKED_SEE_CHILD_RESULT','RUNNER_DISPATCHED: True',
        'CURRENT_CHILD_RESULT: BLOCKED_NO_INSTALL','CHILD_EXIT_CODE: 2')
    $childFile=Join-Path $childDir 'RESULT.txt';$outerFile=Join-Path $outerDir 'RESULT.txt'
    Put $childFile (($childLines -join "`r`n")+"`r`n")
    Put $outerFile (($outerLines -join "`r`n")+"`r`n")
    $script:FixtureEvents=@(
        [pscustomobject]@{Id=41;ProviderName='Microsoft-Windows-Kernel-Power';RecordId=101;TimeCreated=$cutoff.AddMinutes(-2)},
        [pscustomobject]@{Id=1001;ProviderName='Microsoft-Windows-WER-SystemErrorReporting';RecordId=102;TimeCreated=$cutoff.AddMinutes(-1)})
    function Get-WinEvent {
        [CmdletBinding()]param([hashtable]$FilterHashtable)
        Check ($FilterHashtable.LogName -ceq 'System' -and ($FilterHashtable.Id -join ',') -ceq '41,1001' -and
            $FilterHashtable.StartTime -eq $CrashBaseline) 'Original Windows event query preserved'
        if($CaseName -eq 'guard-event-log-unavailable'){throw 'SYNTHETIC_EVENT_LOG_UNAVAILABLE'}
        return $script:FixtureEvents
    }
    switch($CaseName){
        'guard-history-unchanged' {
            AssertCrashGate 'BEFORE_SIGN';$first=$HistoryHash
            AssertCrashGate 'BEFORE_DIALOG';AssertCrashGate 'BEFORE_INSTALL'
            Check ($first -cmatch '^[a-f0-9]{64}$' -and $HistoryHash -ceq $first) 'Same exact current snapshot at all three gates'
            Check ($ExpectedUnsignedSha -cne $fixed.oldUnsignedSha256) 'Old stop binds parent 232, not candidate 233'
        }
        'guard-history-file-missing' {Remove-Item -LiteralPath $historyFile;ExpectBlock {Read-Jh233HistoryBinding} 'FIXED_HISTORY_BINDING_MISSING'}
        'guard-history-file-tampered' {Put $historyFile ((Get-Content -LiteralPath $historyFile -Raw)+' ');ExpectBlock {Read-Jh233HistoryBinding} 'FIXED_HISTORY_BINDING_MISMATCH'}
        'guard-history-path-traversal' {$fixed.oldRoot='..\other';Put $historyFile ($fixed | ConvertTo-Json);$ExpectedHistoryBindingSha=Sha256 $historyFile;ExpectBlock {Read-Jh233HistoryBinding} 'FIXED_HISTORY_BINDING_INVALID'}
        'guard-history-wrong-stage' {$fixed.oldStageDirectory='J233';Put $historyFile ($fixed | ConvertTo-Json);$ExpectedHistoryBindingSha=Sha256 $historyFile;ExpectBlock {Read-Jh233HistoryBinding} 'FIXED_HISTORY_BINDING_INVALID'}
        'guard-history-candidate-confusion' {$fixed.oldUnsignedSha256=$ExpectedUnsignedSha;Put $historyFile ($fixed | ConvertTo-Json);$ExpectedHistoryBindingSha=Sha256 $historyFile;ExpectBlock {Read-Jh233HistoryBinding} 'FIXED_HISTORY_BINDING_INVALID'}
        'guard-history-wrong-report-kind' {Put $childFile ((Get-Content -LiteralPath $childFile -Raw).Replace('JH232_SIGN_UPDATE_RESULT_V1','JH233_SIGN_UPDATE_RESULT_V1'));ExpectBlock {Get-Jh232ReviewBoundary} 'PRIOR_RUN_RECEIPT_INVALID'}
        'guard-history-duplicate-field' {Put $childFile ((Get-Content -LiteralPath $childFile -Raw)+"UPDATE_ATTEMPTS: 0`r`n");ExpectBlock {Get-Jh232ReviewBoundary} 'PRIOR_RUN_RECEIPT_INVALID'}
        'guard-history-missing-prior' {Remove-Item -LiteralPath $outerFile;ExpectBlock {Get-Jh232ReviewBoundary} 'PRIOR_RUN_RECEIPT_UNAVAILABLE'}
        'guard-history-new-event' {
            $script:FixtureEvents+= [pscustomobject]@{Id=41;ProviderName='Microsoft-Windows-Kernel-Power';RecordId=103;TimeCreated=$cutoff.AddSeconds(1)}
            ExpectBlock {AssertCrashGate 'BEFORE_SIGN'} 'NEW_WINDOWS_EVENT_AFTER_FIX1_STOP'
        }
        'guard-history-replaced-event' {AssertCrashGate 'BEFORE_SIGN';$script:FixtureEvents[0].RecordId=105;ExpectBlock {AssertCrashGate 'BEFORE_DIALOG'} 'WINDOWS_EVENT_HISTORY_CHANGED_STOP'}
        'guard-history-changed-receipt' {AssertCrashGate 'BEFORE_SIGN';Put $childFile ((Get-Content -LiteralPath $childFile -Raw)+"synthetic changed receipt`r`n");ExpectBlock {AssertCrashGate 'BEFORE_DIALOG'} 'WINDOWS_EVENT_HISTORY_CHANGED_STOP'}
        'guard-history-count-decreased' {$script:FixtureEvents=@($script:FixtureEvents[0]);ExpectBlock {AssertCrashGate 'BEFORE_SIGN'} 'WINDOWS_EVENT_HISTORY_CHANGED_STOP'}
        'guard-event-log-unavailable' {ExpectBlock {AssertCrashGate 'BEFORE_SIGN'} 'WINDOWS_EVENT_LOG_UNAVAILABLE_STOP'}
        'guard-event-fields-unavailable' {$script:FixtureEvents[0].RecordId=$null;ExpectBlock {AssertCrashGate 'BEFORE_SIGN'} 'WINDOWS_EVENT_FIELDS_UNAVAILABLE'}
        'guard-history-phase-order' {ExpectBlock {AssertCrashGate 'BEFORE_INSTALL'} 'WINDOWS_HISTORY_PHASE_INVALID'}
        'guard-current-consent' {
            Assert-Jh232DecisionRules
            $HistoryHash='d'*64;$binding=Get-Jh232Binding 'fixture-device' ('e'*64)
            Check (Test-Jh232Decision 6 1 $binding $binding) 'Current timely yes is eligible'
            foreach($choice in @(0,1,2,3,4,5,7,8,-1)){Check (-not (Test-Jh232Decision $choice 1 $binding $binding)) 'Other choices rejected'}
            Check (-not (Test-Jh232Decision 6 300000 $binding $binding)) 'Five-minute expiry rejected'
            Check (-not (Test-Jh232Decision 6 -1 $binding $binding)) 'Invalid elapsed time rejected'
            $HistoryHash='f'*64
            Check (-not (Test-Jh232Decision 6 1 $binding (Get-Jh232Binding 'fixture-device' ('e'*64)))) 'Changed event snapshot invalidates consent'
        }
        'guard-prior-consent-not-reused' {
            $HistoryHash='d'*64;$binding=Get-Jh232Binding 'fixture-device' ('e'*64)
            $RunId=[Guid]::NewGuid().ToString('N')
            Check (-not (Test-Jh232Decision 6 1 $binding (Get-Jh232Binding 'fixture-device' ('e'*64)))) 'Another invocation cannot reuse consent'
            ExpectBlock {CreateInstallJournal 'fixture-device' ('e'*64)} 'MISSING_CURRENT_LOCAL_APPROVAL'
        }
        'guard-single-install-journal' {
            $HistoryHash='d'*64;$InstallApproval='APPROVED_THIS_RUN'
            $ApprovalBinding=Get-Jh232Binding 'fixture-device' ('e'*64)
            CreateInstallJournal 'fixture-device' ('e'*64)
            $record=Get-Jh232InstallRecord 'fixture-device';$before=Sha256 $record
            $InstallAttempted=$false;$RunId=[Guid]::NewGuid().ToString('N')
            $ApprovalBinding=Get-Jh232Binding 'fixture-device' ('e'*64)
            ExpectBlock {CreateInstallJournal 'fixture-device' ('e'*64)} 'INSTALL_INTENT_ALREADY_EXISTS_OR_JOURNAL_FAILED_NO_RETRY'
            Check ((Sha256 $record) -ceq $before) 'Existing durable intent remains byte-identical'
        }
        default {throw 'UNKNOWN_GUARD_FIXTURE'}
    }
    Write-Host ('FIXTURE_PASS: '+$CaseName);$exitCode=0
}catch{Write-Host ('FIXTURE_FAIL: '+$CaseName+' '+$_.Exception.Message);Write-Host $_.ScriptStackTrace}
finally{$env:LOCALAPPDATA=$oldLocal;if(Test-Path -LiteralPath $work){Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue}}
exit $exitCode
