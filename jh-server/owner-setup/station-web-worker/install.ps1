param(
    [Parameter(Mandatory = $true)][string]$BundleRoot,
    [switch]$Remove
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$taskName = 'JHStation-PublicWeb'
$runId = [Guid]::NewGuid().ToString('N')
$resultLines = New-Object 'System.Collections.Generic.List[string]'
$resultLines.Add('JH Station public web receiver / ' + $runId)
$stage = 'package_check'
$exitStatus = 1
$bundlePath = [IO.Path]::GetFullPath($BundleRoot)
$logDirectory = Join-Path $bundlePath 'logs'
$resultPath = Join-Path $bundlePath 'RESULT.txt'
$installationLock = $null
$ownsInstallationLock = $false
$logPath = $null

function Record-Step([string]$Text) {
    $line = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + ' ' + $Text
    Write-Host $line
    $resultLines.Add($line)
    if ($null -ne $logPath) { Add-Content -LiteralPath $logPath -Value $line -Encoding UTF8 }
}
function Assert-NormalDirectory([string]$Path) {
    $entry = Get-Item -LiteralPath $Path -Force
    if (-not $entry.PSIsContainer -or (($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0)) {
        throw 'UNSAFE_DIRECTORY'
    }
}
function Invoke-Worker([string]$Command) {
    $nativeErrorPreference = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        $reply = & $nodeFile $workerFile $Command $configurationFile 2>&1
        $code = $LASTEXITCODE
    } finally { $ErrorActionPreference = $nativeErrorPreference }
    $lastLine = @($reply | ForEach-Object { $_.ToString() })[-1]
    $status = $null
    try { $status = $lastLine | ConvertFrom-Json } catch { throw 'WORKER_RESPONSE_UNAVAILABLE' }
    if ($code -ne 0) {
        if ($null -ne $status.PSObject.Properties['reason']) { Record-Step ('BLOCKED: ' + $status.reason) }
        return $null
    }
    return $status
}
function Has-Playwright([string]$Candidate) {
    if (-not (Test-Path -LiteralPath $Candidate -PathType Container)) { return $false }
    $probeCode = 'const {createRequire}=require("node:module"),p=require("node:path");try{const m=createRequire(p.join(process.argv[1],"package.json"))("playwright");process.exit(m.chromium&&m.chromium.launch?0:1)}catch{process.exit(1)}'
    & $nodeFile '-e' $probeCode $Candidate *> $null
    return $LASTEXITCODE -eq 0
}

try {
    if (-not (Test-Path -LiteralPath $bundlePath -PathType Container)) { throw 'EXTRACT_THE_COMPLETE_ZIP' }
    Assert-NormalDirectory $bundlePath
    New-Item -ItemType Directory -Path $logDirectory -Force | Out-Null
    Assert-NormalDirectory $logDirectory
    $logPath = Join-Path $logDirectory ($runId + '.log')
    $installationLock = [IO.File]::Open((Join-Path $bundlePath 'install.lock'), [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
    $ownsInstallationLock = $true
    if (Test-Path -LiteralPath $resultPath) {
        Move-Item -LiteralPath $resultPath -Destination (Join-Path $logDirectory ('previous-' + $runId + '-RESULT.txt'))
    }
    Record-Step 'NEW_PASS: extracted package directory and installation lock'

    $currentIdentity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $currentUser = $currentIdentity.Name
    $currentSid = $currentIdentity.User.Value
    $existingTask = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    if ($null -ne $existingTask -and $existingTask.Principal.UserId -notin @($currentUser, $currentSid)) { throw 'EXISTING_TASK_OWNER_MISMATCH' }
    if ($Remove) {
        if ($null -ne $existingTask) {
            Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
            Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
            Record-Step 'NEW_PASS: this user public web scheduled task removed; credentials and prior results retained'
        } else { Record-Step 'REUSED_PASS: scheduled task already absent' }
        $exitStatus = 0
        return
    }

    $dataDirectory = Join-Path $bundlePath 'data'
    $manifestFile = Join-Path $dataDirectory 'payload-manifest.json'
    if (-not (Test-Path -LiteralPath $manifestFile -PathType Leaf)) { throw 'PACKAGE_MANIFEST_MISSING' }
    Assert-NormalDirectory $dataDirectory
    if ($manifestFile.Length -gt 220) { throw 'PACKAGE_PATH_TOO_LONG' }
    $manifest = Get-Content -LiteralPath $manifestFile -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($manifest.version -ne 1 -or @($manifest.files).Count -lt 7 -or @($manifest.files).Count -gt 32) { throw 'PACKAGE_MANIFEST_INVALID' }
    $required = @('station-web-worker/worker.mjs','station-web-worker/local.mjs','station-web-worker/browser.mjs','station-web/contract.mjs','notebooklm-worker/local.mjs','notebooklm-worker/session.mjs')
    $seenPaths = @{}
    foreach ($item in $manifest.files) {
        $relative = [string]$item.path
        if ($relative -notmatch '^(station-web-worker|station-web|notebooklm-worker)/[A-Za-z0-9_.-]+\.(mjs|json|ps1)$' -or $seenPaths.ContainsKey($relative)) { throw 'PACKAGE_PATH_INVALID' }
        $seenPaths[$relative] = $true
        $source = Join-Path $dataDirectory $relative
        if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { throw 'PACKAGE_FILE_MISSING' }
        $sourceEntry = Get-Item -LiteralPath $source -Force
        if (($sourceEntry.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'PACKAGE_PATH_INVALID' }
        Assert-NormalDirectory (Split-Path -Parent $source)
        if ($item.sha256 -notmatch '^[a-f0-9]{64}$' -or (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash.ToLowerInvariant() -ne $item.sha256) { throw 'PACKAGE_HASH_MISMATCH' }
    }
    foreach ($requiredFile in $required) { if (-not $seenPaths.ContainsKey($requiredFile)) { throw 'PACKAGE_FILE_MISSING' } }
    Record-Step 'NEW_PASS: exact payload SHA-256 and relative path validation'

    $stage = 'existing_runtime'
    $stationState = Join-Path $env:LOCALAPPDATA 'JHStation'
    New-Item -ItemType Directory -Path $stationState -Force | Out-Null
    Assert-NormalDirectory $stationState
    $nodeSelectionFile = Join-Path $stationState 'station-web-node-path.txt'
    $nodeFile = $null
    if (Test-Path -LiteralPath $nodeSelectionFile -PathType Leaf) {
        $savedNode = (Get-Content -LiteralPath $nodeSelectionFile -Raw -Encoding UTF8).Trim()
        if ([IO.Path]::IsPathRooted($savedNode) -and [IO.Path]::GetFileName($savedNode) -eq 'node.exe' -and (Test-Path -LiteralPath $savedNode -PathType Leaf)) { $nodeFile = $savedNode }
    }
    if ($null -eq $nodeFile) {
        $nodeCommand = Get-Command 'node.exe' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($null -ne $nodeCommand) { $nodeFile = $nodeCommand.Source }
    }
    if ($null -eq $nodeFile) {
        $nodeCandidates = @((Join-Path $env:ProgramFiles 'nodejs\node.exe'), (Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe'), (Join-Path $stationState 'node.exe'), (Join-Path $stationState 'runtime\node.exe'), (Join-Path $env:USERPROFILE 'JH-STATION\node.exe'), 'C:\JH-STATION\node.exe', 'C:\JH-STATION\node\node.exe', 'C:\JH-STATION\runtime\node.exe')
        foreach ($nodeCandidate in $nodeCandidates) { if (Test-Path -LiteralPath $nodeCandidate -PathType Leaf) { $nodeFile = $nodeCandidate; break } }
    }
    if ($null -eq $nodeFile) {
        Add-Type -AssemblyName System.Windows.Forms
        $nodePicker = New-Object System.Windows.Forms.OpenFileDialog
        $nodePicker.Title = 'Select the EXISTING Node runtime (node.exe). No new program will be installed.'
        $nodePicker.Filter = 'Node runtime (node.exe)|node.exe'
        $nodePicker.CheckFileExists = $true
        try {
            if ($nodePicker.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK -or [IO.Path]::GetFileName($nodePicker.FileName) -ne 'node.exe') { throw 'EXISTING_NODE_SELECTION_REQUIRED' }
            $nodeFile = $nodePicker.FileName
        } finally { $nodePicker.Dispose() }
    }
    & $nodeFile '-e' 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)' *> $null
    if ($LASTEXITCODE -ne 0) { throw 'NODE_22_13_OR_LATER_REQUIRED' }
    [IO.File]::WriteAllText($nodeSelectionFile, $nodeFile, (New-Object System.Text.UTF8Encoding($false)))
    $configurationFile = Join-Path $stationState 'station-web-config.json'
    $candidateId = (Get-FileHash -LiteralPath $manifestFile -Algorithm SHA256).Hash.ToLowerInvariant().Substring(0,16)
    $runtimeDirectory = Join-Path (Join-Path $stationState 'public-web-runtime') $candidateId
    New-Item -ItemType Directory -Path $runtimeDirectory -Force | Out-Null
    Assert-NormalDirectory $runtimeDirectory
    foreach ($item in $manifest.files) {
        $destination = Join-Path $runtimeDirectory $item.path
        New-Item -ItemType Directory -Path (Split-Path -Parent $destination) -Force | Out-Null
        Assert-NormalDirectory (Split-Path -Parent $destination)
        if (Test-Path -LiteralPath $destination) {
            $destinationEntry = Get-Item -LiteralPath $destination -Force
            if (($destinationEntry.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or (Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash.ToLowerInvariant() -ne $item.sha256) { throw 'EXISTING_CANDIDATE_MISMATCH' }
        } else { Copy-Item -LiteralPath (Join-Path $dataDirectory $item.path) -Destination $destination }
    }
    $workerFile = Join-Path $runtimeDirectory 'station-web-worker/worker.mjs'
    Record-Step ('NEW_PASS: isolated runtime candidate ' + $candidateId)

    if (-not (Test-Path -LiteralPath $configurationFile)) {
        $playwrightDirectory = $null
        $candidates = @($stationState, (Join-Path $env:USERPROFILE 'JH-STATION'), 'C:\JH-STATION', 'C:\JHStation')
        foreach ($candidate in $candidates) { if (Has-Playwright $candidate) { $playwrightDirectory = $candidate; break } }
        if ($null -eq $playwrightDirectory) {
            Add-Type -AssemblyName System.Windows.Forms
            $picker = New-Object System.Windows.Forms.FolderBrowserDialog
            $picker.Description = 'Select the EXISTING JH-STATION folder containing Playwright. No new application will be installed.'
            $picker.ShowNewFolderButton = $false
            try {
                if ($picker.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { throw 'EXISTING_STATION_FOLDER_REQUIRED' }
                if (-not (Has-Playwright $picker.SelectedPath)) { throw 'PLAYWRIGHT_NOT_FOUND_IN_SELECTED_FOLDER' }
                $playwrightDirectory = $picker.SelectedPath
            } finally { $picker.Dispose() }
        }
        $browserChannel = 'chrome'
        $chromeRoots = @($env:ProgramFiles, $env:LOCALAPPDATA, ${env:ProgramFiles(x86)}) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }
        $chromeCandidates = @($chromeRoots | ForEach-Object { Join-Path $_ 'Google\Chrome\Application\chrome.exe' })
        $chromePresent = @($chromeCandidates | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf }).Count -gt 0
        if (-not $chromePresent) {
            $edgeFile = Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe'
            if (-not (Test-Path -LiteralPath $edgeFile -PathType Leaf)) { throw 'EXISTING_CHROME_OR_EDGE_NOT_FOUND' }
            $browserChannel = 'msedge'
        }
        $configuration = @{ stationOrigin = 'https://jh-secure-bridge-fix4.onrender.com'; stateDirectory = $stationState; playwrightRoot = $playwrightDirectory; browserChannel = $browserChannel; headless = $true }
        [IO.File]::WriteAllText($configurationFile, ($configuration | ConvertTo-Json), (New-Object System.Text.UTF8Encoding($false)))
    }
    $stage = 'local_configuration'
    $check = Invoke-Worker '--check'
    if ($null -eq $check) { throw 'LOCAL_CONFIGURATION_BLOCKED' }
    if (-not $check.browserBinaryPresent) { throw 'EXISTING_BROWSER_BINARY_NOT_FOUND' }
    Record-Step 'NEW_PASS: existing Node and Playwright configuration; browser execution NOT_RUN'
    $enrolled = Invoke-Worker '--enroll'
    if ($null -eq $enrolled -or $enrolled.sha256 -notmatch '^[a-f0-9]{64}$') { throw 'CREDENTIAL_ENROLLMENT_BLOCKED' }
    Record-Step ('Worker hostname: ' + $enrolled.worker.hostname)
    Record-Step ('JH_STATION_WORKER_HOSTNAME=' + $enrolled.worker.hostname)
    Record-Step ('JH_STATION_WORKER_TOKEN_SHA256=' + $enrolled.sha256)
    $stage = 'server_registration'
    $probe = Invoke-Worker '--probe'
    if ($null -eq $probe) {
        Record-Step 'BLOCKED: server registration or deployment is pending. Share RESULT.txt with the developer, then run the SAME entry after registration. No secret token is in this file.'
        Record-Step 'Scheduled task: NOT_RUN / Hospital PC web task: NOT_RUN'
        $exitStatus = 2
        throw 'SERVER_REGISTRATION_PENDING'
    }
    Record-Step 'NEW_PASS: dedicated worker authenticated and heartbeat returned; browser execution NOT_RUN'

    $stage = 'same_user_autostart'
    $taskArguments = '"' + $workerFile + '" --watch "' + $configurationFile + '"'
    if ($null -ne $existingTask) {
        if (@($existingTask.Actions).Count -ne 1 -or $existingTask.Actions[0].Execute -ne $nodeFile -or $existingTask.Actions[0].Arguments -ne $taskArguments) { throw 'EXISTING_TASK_CONFIGURATION_MISMATCH' }
        Record-Step 'REUSED_PASS: existing scheduled task matches this candidate'
    } else {
        $taskAction = New-ScheduledTaskAction -Execute $nodeFile -Argument $taskArguments -WorkingDirectory $runtimeDirectory
        $taskTrigger = New-ScheduledTaskTrigger -AtLogOn -User $currentUser
        $taskPrincipal = New-ScheduledTaskPrincipal -UserId $currentSid -LogonType Interactive -RunLevel Limited
        $taskSettings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
        Register-ScheduledTask -TaskName $taskName -Action $taskAction -Trigger $taskTrigger -Principal $taskPrincipal -Settings $taskSettings -Description 'JH Station public, anonymous, read-only web receiver for this Windows user.' | Out-Null
        Record-Step 'NEW_PASS: same-user logon task registered without administrator elevation'
    }
    $taskState = Get-ScheduledTask -TaskName $taskName
    if ($taskState.State -ne 'Running') { Start-ScheduledTask -TaskName $taskName }
    Start-Sleep -Milliseconds 1500
    $taskState = Get-ScheduledTask -TaskName $taskName
    if ($taskState.State -ne 'Running') { throw 'RECEIVER_START_NOT_CONFIRMED' }
    Record-Step 'NEW_PASS: scheduled receiver running. An actual submitted job and returned pages are still required for E2E verification.'
    Record-Step 'Hospital PC web task: NOT_RUN'
    $exitStatus = 0
} catch {
    $reason = $_.Exception.Message
    if ($reason -notmatch '^[A-Z0-9_]+$') { $reason = 'INSTALLATION_BLOCKED' }
    try { Record-Step ('BLOCKED at ' + $stage + ': ' + $reason) } catch { Write-Host ('BLOCKED: ' + $reason) }
} finally {
    if (-not $ownsInstallationLock) {
        $resultPath = Join-Path $env:LOCALAPPDATA ('JHStation\delivery-results\' + $runId + '\RESULT.txt')
        try { New-Item -ItemType Directory -Path (Split-Path -Parent $resultPath) -Force | Out-Null } catch {}
    }
    $resultLines.Add('Exit code: ' + $exitStatus)
    $saved = $false
    try { [IO.File]::WriteAllLines($resultPath, $resultLines, (New-Object System.Text.UTF8Encoding($true))); $saved = $true } catch {
        try {
            $fallbackDirectory = Join-Path $env:LOCALAPPDATA ('JHStation\delivery-results\' + $runId)
            New-Item -ItemType Directory -Path $fallbackDirectory -Force | Out-Null
            $resultPath = Join-Path $fallbackDirectory 'RESULT.txt'
            [IO.File]::WriteAllLines($resultPath, $resultLines, (New-Object System.Text.UTF8Encoding($true)))
            $saved = $true
        } catch { Write-Host 'RESULT_WRITE_FAILED' }
    }
    if ($saved) { Write-Host ('Result: ' + $resultPath) }
    if ($null -ne $installationLock) { $installationLock.Dispose() }
}
exit $exitStatus
