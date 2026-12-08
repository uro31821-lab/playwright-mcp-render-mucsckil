param([Parameter(Mandatory=$true)][string]$KitRoot)
$ErrorActionPreference='Stop'
if($PSVersionTable.PSVersion.Major -ne 5 -or $PSVersionTable.PSVersion.Minor -ne 1){throw 'Tests require Windows PowerShell 5.1'}
$KitRoot=(Resolve-Path -LiteralPath $KitRoot).Path
$caseRunner=Join-Path $PSScriptRoot 'Invoke-JH233Fixture.ps1'
$cmdRunner=Join-Path $PSScriptRoot 'Invoke-JH233CmdFixture.ps1'
$guardRunner=Join-Path $PSScriptRoot 'Invoke-JH233GuardFixture.ps1'
$ps=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
foreach($path in @((Join-Path $KitRoot 'internal\BOOTSTRAP.ps1'),(Join-Path $KitRoot 'internal\JH233-UPDATE.ps1'),$caseRunner,$cmdRunner,$guardRunner,$PSCommandPath)){
    $tokens=$null;$errors=$null
    $null=[Management.Automation.Language.Parser]::ParseFile($path,[ref]$tokens,[ref]$errors)
    if($errors.Count -ne 0){$errors | Format-List | Out-Host;throw ('Parser failed: '+$path)}
}
$cases=@('missing-provenance','wrong-provenance-hash','invalid-provenance-schema','wrong-provenance-parent','wrong-provenance-source-lock','wrong-provenance-candidate','wrong-provenance-entry-hash','changed-entry-not-allowed','wrong-installed-parent-payload','missing-installed-parent-entry','extra-installed-parent-entry','duplicate-installed-parent-entry',
    'single-update','nonzero-install-exact-readback','already-installed-exact','wrong-unsigned-hash','wrong-source-lock','invalid-pins-schema',
    'missing-original-key','wrong-original-cert','wrong-repeat-cert','wrong-signed-cert','signed-payload-changed',
    'no-device','multiple-devices','unauthorized-device','wrong-installed-version','wrong-installed-cert','debuggable-apk',
    'post-install-wrong-hash','uncertain-no-replay','resign-no-replay','reuse-signed-apk','preserve-existing-signed-apk',
    'preserve-current-sign-temp','preserve-readback-folder','preserve-existing-result','result-fallback','all-result-writes-fail',
    'boot-pass','boot-stale-run-id','boot-wrong-kind','boot-no-receipt','boot-child-blocked','boot-parse-failure',
    'boot-automatic-variable','boot-protected-home','boot-bad-bom','boot-hash-mismatch','boot-report-fallback','boot-all-reports-fail',
    'cmd-success','cmd-bootstrap-missing','cmd-bootstrap-nonzero','cmd-bootstrap-parse-error','cmd-fallback-local')
$cases+=@('guard-history-unchanged','guard-history-file-missing','guard-history-file-tampered','guard-history-path-traversal','guard-history-wrong-stage','guard-history-candidate-confusion','guard-history-wrong-report-kind','guard-history-duplicate-field','guard-history-missing-prior','guard-history-new-event','guard-history-replaced-event','guard-history-changed-receipt','guard-history-count-decreased','guard-event-log-unavailable','guard-event-fields-unavailable','guard-history-phase-order','guard-current-consent','guard-prior-consent-not-reused','guard-single-install-journal')
$passed=0;$failed=New-Object 'System.Collections.Generic.List[string]'
foreach($case in $cases){
    $selectedRunner=if($case -like 'cmd-*'){$cmdRunner}elseif($case -like 'guard-*'){$guardRunner}else{$caseRunner}
    $out=@(& $ps -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $selectedRunner -KitRoot $KitRoot -CaseName $case 2>&1 | ForEach-Object {$_.ToString()})
    $code=$LASTEXITCODE
    if($code -eq 0 -and ($out -contains ('FIXTURE_PASS: '+$case))){$passed++;Write-Host ('PASS '+$case)}
    else{$failed.Add($case);$out | ForEach-Object {Write-Host $_};Write-Host ('FAIL '+$case)}
}
Write-Host ('JH233_WINDOWS_51_FIXTURE_TESTS: passed='+$passed+' total='+$cases.Count+' failed='+$failed.Count)
if($failed.Count -gt 0){throw ('Failed fixtures: '+($failed -join ', '))}

