# Windows PowerShell 5.1 entry preflight. No key or phone call occurs here.
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$BootRunId=[Guid]::NewGuid().ToString('N')
$BootRoot=Split-Path -Parent $PSScriptRoot
$BootReady=$false
$CloudRead=$false
$BootLocalBase=$null
$StageGuard=$null
$BootStep='START'
$BootItem='NONE'
$BootStatus='BLOCKED_NO_RUNNER_DISPATCH'
$BootReason='NOT_STARTED'
$BootDispatched=$false
$BootChildCode='NOT_RUN'
$BootChildResult='NOT_CONFIRMED'
$BootSaved=$false
$BootChecks=New-Object 'System.Collections.Generic.List[string]'
function BootWriteNew([string]$Path,[string]$Text) {
    $stream=$null
    try {
        $stream=[IO.FileStream]::new($Path,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
        $bytes=([Text.UTF8Encoding]::new($false)).GetBytes($Text)
        $stream.Write($bytes,0,$bytes.Length);$stream.Flush($true)
    } finally { if($stream){$stream.Dispose()} }
}
function BootResultDirs {
    $dirs=@()
    if($BootReady){$dirs+=Join-Path $BootRoot ('bootstrap-runs\'+$BootRunId)}
    if($BootLocalBase){$dirs+=Join-Path $BootLocalBase ('result-'+$BootRunId)}
    $dirs+=Join-Path ([IO.Path]::GetTempPath()) ('JH233-bootstrap-'+$BootRunId)
    return $dirs
}
function SaveBootResult {
    $lines=@('REPORT_KIND: JH233_BOOTSTRAP_RESULT_V1',('RUN_ID: '+$BootRunId),
        ('UTC: '+[DateTime]::UtcNow.ToString('o')),('STATUS: '+$script:BootStatus),
        ('REASON: '+$script:BootReason),('RUNNER_DISPATCHED: '+$script:BootDispatched),
        ('CHILD_EXIT_CODE: '+$script:BootChildCode),('CURRENT_CHILD_RESULT: '+$script:BootChildResult),
        ('STEP: '+$script:BootStep),('ITEM: '+$script:BootItem),
        'PHONE_FEATURE_E2E: NOT_RUN','AUTOMATIC_REPLAY: NEVER')+@($script:BootChecks)
    foreach($dir in @(BootResultDirs)){
        try {
            $parentPath=Split-Path -Parent $dir
            if($BootReady -and $parentPath -ceq (Join-Path $BootRoot 'bootstrap-runs')){New-JhPhysicalDir $parentPath}
            Assert-JhFolderChain $parentPath $false
            $null=New-Item -Path $dir -ItemType Directory -ErrorAction Stop
            Assert-JhPathItem $dir $true $false
            $file=Join-Path $dir 'RESULT.txt'
            BootWriteNew $file (($lines -join "`r`n")+"`r`n")
            Write-Host ('BOOTSTRAP_RESULT_PATH: '+$file)
            $script:BootSaved=$true
            return
        } catch {}
    }
    Write-Host 'RESULT_WRITE_FAILED'
}
# FIX1. The extraction tree is read-only. Only the paths named here enter the local work area.
function Get-JhRequiredFiles {
    return @('실행.cmd','사용안내.txt','README_FIRST.md','POWER_SHELL_ERROR_CHECKLIST.txt','DELIVERY_PINS.json',
        'internal\BOOTSTRAP.ps1','internal\JH233-UPDATE.ps1','data\app-release-unsigned.apk','data\SOURCE_LOCK.json','data\BINARY_PATCH_PROVENANCE.json','data\HISTORY_BINDING.json')
}
function Assert-JhCloudSourceTag([string]$ItemPath) {
    # Query the actual tag, never infer it from a folder name, link display text or user-controlled environment variable.
    if(-not ('Jh232Fix1.TagReader' -as [type])){
        try {
            Add-Type -Language CSharp -ErrorAction Stop -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
namespace Jh232Fix1 {
    public static class TagReader {
        [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
        private struct FindData {
            public uint Attributes;
            public System.Runtime.InteropServices.ComTypes.FILETIME Creation, Access, Write;
            public uint SizeHigh, SizeLow, Tag, Other;
            [MarshalAs(UnmanagedType.ByValTStr,SizeConst=260)] public string Name;
            [MarshalAs(UnmanagedType.ByValTStr,SizeConst=14)] public string Alt;
        }
        [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)]
        private static extern IntPtr FindFirstFileW(string name, out FindData data);
        [DllImport("kernel32.dll", ExactSpelling=true)]
        private static extern bool FindClose(IntPtr h);
        public static bool IsCloud(string path) {
            FindData data;
            IntPtr h=FindFirstFileW(path, out data);
            if(h==new IntPtr(-1)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
            try {
                return (data.Attributes & 0x400u)!=0 && (data.Tag & 0xFFFF0FFFu)==0x9000001Au;
            } finally { FindClose(h); }
        }
    }
}
'@
        } catch { throw 'CLOUD_TAG_READER_UNAVAILABLE' }
    }
    try { $accepted=[Jh232Fix1.TagReader]::IsCloud($ItemPath) } catch { throw 'CLOUD_TAG_READ_FAILED' }
    if(-not $accepted){throw 'SOURCE_LINK_OR_UNKNOWN_REPARSE_REJECTED'}
    $script:CloudRead=$true
}
function Assert-JhPathItem([string]$ItemPath,[bool]$IsDirectory,[bool]$FromSource) {
    try { $bits=[IO.File]::GetAttributes($ItemPath) }
    catch {
        if($FromSource){throw 'SOURCE_UNAVAILABLE_EXTRACT_ALL_OR_SYNC'}
        throw 'LOCAL_STAGE_ITEM_UNAVAILABLE'
    }
    if((($bits -band [IO.FileAttributes]::Directory) -ne 0) -ne $IsDirectory){throw 'DELIVERY_ITEM_TYPE_INVALID'}
    if(($bits -band [IO.FileAttributes]::ReparsePoint) -ne 0){
        if(-not $FromSource){throw 'LOCAL_STAGE_REPARSE_REJECTED'}
        Assert-JhCloudSourceTag $ItemPath
    }
}
function Assert-JhFolderChain([string]$FolderPath,[bool]$FromSource) {
    if($FolderPath -notmatch '^[a-zA-Z]:\\' -or $FolderPath -match '[*?]'){throw 'LOCAL_DRIVE_PATH_REQUIRED'}
    $drive=[IO.DriveInfo]::new([IO.Path]::GetPathRoot($FolderPath))
    if($drive.DriveType -ne [IO.DriveType]::Fixed -and
        (-not $FromSource -or $drive.DriveType -ne [IO.DriveType]::Removable)){throw 'LOCAL_DRIVE_PATH_REQUIRED'}
    $cursor=[IO.DirectoryInfo]::new($FolderPath)
    $parts=New-Object 'System.Collections.Generic.Stack[string]'
    while($null -ne $cursor){$parts.Push($cursor.FullName); $cursor=$cursor.Parent}
    while($parts.Count -gt 0){Assert-JhPathItem ($parts.Pop()) $true $FromSource}
}
function New-JhPhysicalDir([string]$Location) {
    if(-not [IO.Directory]::Exists($Location)){[void][IO.Directory]::CreateDirectory($Location)}
    Assert-JhPathItem $Location $true $false
}
function Copy-JhStreamChecked([string]$FromFile,[string]$ToFile,[int64]$Limit,[bool]$Reuse) {
    Assert-JhPathItem $FromFile $false $true
    $src=$null
    $dst=$null
    try {
        $src=[IO.File]::Open($FromFile,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
        if($src.Length -lt 1 -or $src.Length -gt $Limit){throw 'SOURCE_SIZE_REJECTED'}
        if($Reuse){
            Assert-JhPathItem $ToFile $false $false
            $srcHash=(Get-FileHash -InputStream $src -Algorithm SHA256).Hash
        } else {
            $dst=[IO.File]::Open($ToFile,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
            $src.CopyTo($dst,1048576)
            if($dst.Length -ne $src.Length){throw 'LOCAL_COPY_LENGTH_MISMATCH'}
            $dst.Flush($true)
        }
    } catch {
        if($_.Exception.Message -cmatch '^[A-Z0-9_]{3,120}$'){throw}
        throw 'SOURCE_READ_OR_LOCAL_COPY_FAILED'
    } finally {
        if($null -ne $dst){$dst.Dispose()}
        if($null -ne $src){$src.Dispose()}
    }
    Assert-JhPathItem $ToFile $false $false
    if($Reuse -and (Get-FileHash -LiteralPath $ToFile -Algorithm SHA256).Hash -cne $srcHash){throw 'SOURCE_OR_LOCAL_CACHE_CHANGED'}
}
function Initialize-JhLocalStage {
    if($PSVersionTable.PSVersion.Major -ne 5 -or $PSVersionTable.PSVersion.Minor -ne 1){throw 'WINDOWS_POWERSHELL_51_REQUIRED'}
    $sourceRoot=[IO.Path]::GetFullPath($BootRoot)
    if($sourceRoot -match '(?i)\.zip(?:[\\/]|$)' -or $sourceRoot -match '(?i)[\\/]Temp[\\/].*(?:\.zip|Temp[0-9]+_)'){throw 'ARCHIVE_TEMP_EXTRACTION_REJECTED_EXTRACT_ALL'}
    if($sourceRoot.Length -gt 206){throw 'EXTRACT_PATH_TOO_LONG_USE_SHORT_LOCAL_PATH'}
    Write-Host 'JH 233  |  PC 내부에 업데이트 파일을 준비합니다. 동기화 중이면 잠시 기다려 주세요.'
    $script:BootStep='LOCAL_FOLDER'
    $localBase=[Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
    Assert-JhFolderChain $localBase $false
    $parent=Join-Path $localBase 'JH'
    New-JhPhysicalDir $parent
    $stageBase=Join-Path $parent 'J233'
    New-JhPhysicalDir $stageBase
    $script:BootLocalBase=$stageBase
    Set-Location -LiteralPath $stageBase
    [Environment]::CurrentDirectory=$stageBase
    $lockPath=Join-Path $stageBase 'active.lock'
    if([IO.File]::Exists($lockPath)){Assert-JhPathItem $lockPath $false $false}
    try {$script:StageGuard=[IO.File]::Open($lockPath,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)}
    catch {throw 'LOCAL_UPDATE_BUSY_OR_LOCK_UNAVAILABLE'}
    $script:BootStep='SOURCE_FOLDER'
    Assert-JhFolderChain $sourceRoot $true
    foreach($subdir in @('internal','data')){Assert-JhPathItem (Join-Path $sourceRoot $subdir) $true $true}
    $script:BootStep='SOURCE_MANIFEST'
    $indexFile=Join-Path $sourceRoot 'PACKAGE_SHA256.json'
    Assert-JhPathItem $indexFile $false $true
    if(([IO.FileInfo]::new($indexFile)).Length -gt 65536){throw 'PACKAGE_MANIFEST_TOO_LARGE'}
    $digest=(Get-FileHash -LiteralPath $indexFile -Algorithm SHA256).Hash.ToLowerInvariant()
    if($digest -cnotmatch '^[a-f0-9]{64}$'){throw 'SOURCE_MANIFEST_UNAVAILABLE'}
    $cache=Join-Path $stageBase ('p-'+$digest.Substring(0,32))
    $reuse=[IO.Directory]::Exists($cache)
    $work=if($reuse){$cache}else{Join-Path $stageBase ('w-'+$BootRunId)}
    if($work.Length -gt 140){throw 'LOCAL_STAGE_PATH_TOO_LONG'}
    if(-not $reuse){
        $null=New-Item -Path $work -ItemType Directory -ErrorAction Stop
    }
    Assert-JhPathItem $work $true $false
    foreach($subdir in @('internal','data')){
        $childDir=Join-Path $work $subdir
        if(-not $reuse){New-JhPhysicalDir $childDir}
        Assert-JhPathItem $childDir $true $false
    }
    foreach($subdir in @('runs','bootstrap-runs','SIGNED_APK_ONLY')){
        $childDir=Join-Path $work $subdir
        if([IO.Directory]::Exists($childDir)){Assert-JhPathItem $childDir $true $false}
    }
    $script:BootStep='FILES'
    $allFiles=@('PACKAGE_SHA256.json')+@(Get-JhRequiredFiles)
    foreach($rel in $allFiles){
        $script:BootItem=$rel
        $limit=1048576
        if($rel -ceq 'data\app-release-unsigned.apk'){$limit=122965832} # exact reviewed candidate bytes
        if($rel -ceq 'PACKAGE_SHA256.json'){$limit=65536}
        Copy-JhStreamChecked (Join-Path $sourceRoot $rel) (Join-Path $work $rel) $limit $reuse
    }
    $script:BootItem='NONE'
    $script:BootStep='LOCAL_VERIFY'
    if((Get-FileHash -LiteralPath (Join-Path $work 'PACKAGE_SHA256.json') -Algorithm SHA256).Hash.ToLowerInvariant() -cne $digest){throw 'MANIFEST_CHANGED_DURING_COPY'}
    $script:BootRoot=$work
    AssertBootPreflight
    if(-not $reuse){[IO.Directory]::Move($work,$cache)}
    $script:BootRoot=$cache
    Assert-JhFolderChain $cache $false
    $script:BootReady=$true
    $script:BootChecks.Add(('CLOUD_SOURCE_SEEN: '+$script:CloudRead))
    $script:BootChecks.Add(('LOCAL_VERIFIED_CACHE_REUSED: '+$reuse))
    $script:BootChecks.Add('LOCAL_WORKSPACE_VERIFIED: PASS')
    Write-Host 'PC 내부 복사본의 파일 검사를 마쳤습니다.'
}

function AssertBootPreflight {
    if($PSVersionTable.PSVersion.Major -ne 5 -or $PSVersionTable.PSVersion.Minor -ne 1){throw 'WINDOWS_POWERSHELL_51_REQUIRED'}
    if($BootRoot.Length -gt 140){throw 'EXTRACT_PATH_TOO_LONG_USE_SHORT_LOCAL_PATH'}
    # Reject common Explorer archive staging paths. Full extraction must also pass all required file hashes.
    if($BootRoot -match '(?i)\.zip(?:[\\/]|$)' -or $BootRoot -match '(?i)[\\/]Temp[\\/].*(?:\.zip|Temp[0-9]+_)') {throw 'ARCHIVE_TEMP_EXTRACTION_REJECTED_EXTRACT_ALL'}
    $required=@(Get-JhRequiredFiles)
    foreach($subdir in @('internal','data')) {
        $folder=Get-Item -LiteralPath (Join-Path $BootRoot $subdir) -Force -ErrorAction Stop
        if(-not $folder.PSIsContainer -or ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {throw 'UNSAFE_DELIVERY_DIRECTORY'}
    }
    $manifestPath=Join-Path $BootRoot 'PACKAGE_SHA256.json'
    if(-not(Test-Path -LiteralPath $manifestPath -PathType Leaf)){throw 'PACKAGE_MANIFEST_MISSING_EXTRACT_ALL'}
    if((Get-Item -LiteralPath $manifestPath).Length -gt 65536){throw 'PACKAGE_MANIFEST_TOO_LARGE'}
    $manifest=Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $trustedInputs=@{
        '실행.cmd'='d356e7cce0d8e3ecb49f71c08d26fc50f4d6ebbb81232ef49746d724fe900d5f'
        '사용안내.txt'='9c033d717fd1f14b9a2e990e8cd153f279ea35ed8dd5667997f5eada93b3dd73'
        'README_FIRST.md'='2ddf4e7716158673ea9ad815f65db16cd687901f1a771f60b774ae0ccda79d1c'
        'POWER_SHELL_ERROR_CHECKLIST.txt'='c7c483f2e74caeebcb787b5aa179c2831b50ab03574ee9e18c478733edb1b6da'
        'DELIVERY_PINS.json'='d579b705e33f22878450d972ac8928da35ffa559a3eec1642b19980549a35763'
        'internal/JH233-UPDATE.ps1'='43c2557222c345748825936c10ec7e4ef9e3df5724a5fa23584333f74490eff8'
        'data/SOURCE_LOCK.json'='cb930936ff066f3a93e72718bb95d2c101b3fb5fb19d7871194fe22de37e2317'
        'data/BINARY_PATCH_PROVENANCE.json'='04b6c096ee24922b0ac765d17951f192e3118c3fb12960ff31bf96a94002862b'
        'data/HISTORY_BINDING.json'='7c1c00e28ff0388e21219b350b5f7f67f487fa99080604d032bf52ce9835ee7d'
        'data/app-release-unsigned.apk'='343007443ac60b62730624ebd129e7b60e7fea4b9099358f3def5bf466e1de45'
    }
    foreach($rel in $required){
        $script:BootItem=$rel
        $file=Join-Path $BootRoot $rel
        if(-not(Test-Path -LiteralPath $file -PathType Leaf)){throw 'REQUIRED_DELIVERY_FILE_MISSING_EXTRACT_ALL'}
        $info=Get-Item -LiteralPath $file -Force -ErrorAction Stop
        if(($info.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw 'DELIVERY_REPARSE_FILE_REJECTED'}
        $key=$rel.Replace('\','/')
        $record=$manifest.PSObject.Properties[$key]
        if($null -eq $record -or $record.Value.sha256 -cnotmatch '^[a-f0-9]{64}$' -or
            [string]$record.Value.bytes -cnotmatch '^[1-9][0-9]*$'){throw 'PACKAGE_MANIFEST_RECORD_MISSING_OR_INVALID'}
        if($trustedInputs.ContainsKey($key) -and $record.Value.sha256 -cne $trustedInputs[$key]){throw 'UNREVIEWED_INPUT_REJECTED'}
        if($info.Length -ne [int64]$record.Value.bytes -or
            (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() -cne $record.Value.sha256){throw 'DELIVERY_FILE_HASH_OR_SIZE_MISMATCH'}
    }
    $runnerHash=(Get-FileHash -LiteralPath (Join-Path $BootRoot 'internal\JH233-UPDATE.ps1') -Algorithm SHA256).Hash.ToLowerInvariant()
    if($runnerHash -cne '43c2557222c345748825936c10ec7e4ef9e3df5724a5fa23584333f74490eff8') {throw 'RUNNER_NOT_REVIEWED'}
    $script:BootChecks.Add('EXTRACTION_REQUIRED_FILES_PATHS_MANIFEST: PASS')
    $autoNames=@('args','error','event','eventargs','eventsubscriber','foreach','home','host','input','lastexitcode','matches','myinvocation','nestedpromptlevel','pid','profile','psboundparameters','pscmdlet','pscommandpath','psculture','psdebugcontext','pshome','psitem','psscriptroot','psuiculture','psversiontable','pwd','sender','shellid','stacktrace','switch','this','true','false','null')
    foreach($rel in @('internal\BOOTSTRAP.ps1','internal\JH233-UPDATE.ps1')){
        $path=Join-Path $BootRoot $rel
        $bytes=[IO.File]::ReadAllBytes($path)
        if($bytes.Length -lt 3 -or $bytes[0] -ne 239 -or $bytes[1] -ne 187 -or $bytes[2] -ne 191){throw 'POWERSHELL_UTF8_BOM_REQUIRED'}
        $text=[Text.UTF8Encoding]::new($false,$true).GetString($bytes,3,$bytes.Length-3)
        if($text -match '(?<!\r)\n'){throw 'POWERSHELL_CRLF_REQUIRED'}
        $tokens=$null;$parseErrors=$null
        $ast=[Management.Automation.Language.Parser]::ParseFile($path,[ref]$tokens,[ref]$parseErrors)
        if($parseErrors.Count -ne 0){throw 'POWERSHELL_51_PARSE_FAILED'}
        $assignments=$ast.FindAll({param($node) $node -is [Management.Automation.Language.AssignmentStatementAst]},$true)
        foreach($assignment in $assignments){
            if($assignment.Left -is [Management.Automation.Language.VariableExpressionAst]){
                $variable=$assignment.Left.VariablePath.UserPath.ToLowerInvariant()
                # Plain $null = <command> is an output sink, not mutable application state.
                if($variable -ceq 'null' -and $assignment.Operator -eq [Management.Automation.Language.TokenKind]::Equals){continue}
                if($autoNames -contains ($variable -replace '^(?:script|global|local|private):','')){throw 'POWERSHELL_AUTOMATIC_VARIABLE_COLLISION'}
            }
        }
        $definitions=$ast.FindAll({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst]},$true)
        foreach($definition in $definitions){
            if(Get-Alias -Name $definition.Name -ErrorAction SilentlyContinue){throw 'POWERSHELL_FUNCTION_ALIAS_COLLISION'}
        }
    }
    $cmd=[IO.File]::ReadAllBytes((Join-Path $BootRoot '실행.cmd'))
    if(@($cmd | Where-Object {$_ -gt 127}).Count -gt 0 -or [Text.Encoding]::ASCII.GetString($cmd) -match '(?<!\r)\n'){throw 'CMD_ASCII_CRLF_REQUIRED'}
    $script:BootChecks.Add('POWERSHELL_51_PARSE_BOM_AUTOVARS_ALIASES_CMD_ENCODING: PASS')
}
function InvokeUpdateChild([string]$Runner,[string]$Id) {
    $ps=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    if(-not(Test-Path -LiteralPath $ps -PathType Leaf)){throw 'WINDOWS_POWERSHELL_EXECUTABLE_MISSING'}
    Write-Host 'JH 233 FIX2  |  이전 종료 기록과 현재 PC 상태를 대조하고 기존 서명과 앱을 확인합니다.'
    Write-Host '휴대폰에서 USB 디버깅 허용 요청이 뜨면 60초 안에 직접 확인하세요. 설치는 PC에서 예를 선택한 뒤에만 진행됩니다.'
    $script:BootDispatched=$true
    $prior=$ErrorActionPreference
    try {
        $ErrorActionPreference='Continue'
        $lines=@(& $ps -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $Runner -RunId $Id 2>&1 | ForEach-Object {$_.ToString()})
        $code=$LASTEXITCODE
    } finally {$ErrorActionPreference=$prior}
    foreach($line in $lines){Write-Host $line}
    return [pscustomobject]@{Code=$code}
}
function ReadCurrentChildResult {
    $dirs=@((Join-Path $BootRoot ('runs\'+$BootRunId)))
    if($env:LOCALAPPDATA){$dirs+=Join-Path $env:LOCALAPPDATA ('JH\delivery-results\'+$BootRunId)}
    $dirs+=Join-Path ([IO.Path]::GetTempPath()) ('JH233-result-'+$BootRunId)
    foreach($dir in $dirs){
        $file=Join-Path $dir 'RESULT.txt'
        if(-not(Test-Path -LiteralPath $file -PathType Leaf)){continue}
        $info=Get-Item -LiteralPath $file -ErrorAction Stop
        if($info.Length -gt 65536 -or ($info.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){continue}
        $raw=Get-Content -LiteralPath $file -Raw -Encoding UTF8
        $idFields=[regex]::Matches($raw,'(?m)^RUN_ID: ([a-f0-9]{32})\r?$')
        $kindFields=[regex]::Matches($raw,'(?m)^REPORT_KIND: ([A-Z0-9_]+)\r?$')
        $stateFields=[regex]::Matches($raw,'(?m)^STATUS: ([A-Z0-9_]+)\r?$')
        if($idFields.Count -eq 1 -and $idFields[0].Groups[1].Value -ceq $BootRunId -and
            $kindFields.Count -eq 1 -and $kindFields[0].Groups[1].Value -ceq 'JH233_SIGN_UPDATE_RESULT_V1' -and
            $stateFields.Count -eq 1){return [pscustomobject]@{Path=$file;Status=$stateFields[0].Groups[1].Value}}
    }
    throw 'CURRENT_RUN_ID_RESULT_MISSING_OR_INVALID_NO_REPLAY'
}
function InvokeJh232Bootstrap {
    try {
        Initialize-JhLocalStage
        $script:BootItem='NONE'
        $script:BootStep='RUNNER'
        $result=InvokeUpdateChild (Join-Path $BootRoot 'internal\JH233-UPDATE.ps1') $BootRunId
        $script:BootChildCode=[string]$result.Code
        $receipt=ReadCurrentChildResult
        Write-Host ('이번 실행 결과  '+$receipt.Path)
        try {
            $shortHint=Get-Content -LiteralPath $receipt.Path -Encoding UTF8 | Where-Object {$_ -cmatch '^안내  '} | Select-Object -Last 1
            if($shortHint) { Write-Host $shortHint }
        } catch { }
        $script:BootChildResult=$receipt.Status
        if($result.Code -eq 0 -and $receipt.Status -in @('PASS_UPDATE_INSTALLED_VERIFIED','ALREADY_INSTALLED_VERIFIED_NO_INSTALL')){
            $script:BootStatus='PASS_CURRENT_RUNNER_RESULT_VERIFIED'
            $script:BootReason='CURRENT_RUN_ID_AND_REPORT_KIND_MATCH'
        } elseif($result.Code -eq 3 -and $receipt.Status -ceq 'CANCELLED_NO_INSTALL'){
            $script:BootStatus='CANCELLED_NO_INSTALL'
            $script:BootReason='USER_DECLINED_NO_INSTALL'
        } elseif($result.Code -ne 0 -and $receipt.Status -eq 'BLOCKED_NO_INSTALL'){
            $script:BootStatus='BLOCKED_CHILD_REPORTED_NO_INSTALL'
            $script:BootReason='CURRENT_RUNNER_BLOCKED_SEE_CHILD_RESULT'
        } else {throw 'CURRENT_RUNNER_OUTCOME_NOT_VERIFIED_NO_REPLAY'}
    } catch {
        $message=$_.Exception.Message
        $script:BootReason=if($message -cmatch '^[A-Z0-9_]{3,160}$'){$message}else{'BOOTSTRAP_LOCAL_EXCEPTION'}
        if($script:BootDispatched){$script:BootStatus='UNKNOWN_AFTER_RUNNER_DISPATCH_NO_REPLAY'}
        else{$script:BootStatus='BLOCKED_NO_RUNNER_DISPATCH'}
    } finally {
        try {SaveBootResult} finally {if($null -ne $script:StageGuard){$script:StageGuard.Dispose()}}
        Write-Host ('BOOTSTRAP_STATUS: '+$script:BootStatus)
        Write-Host ('BOOTSTRAP_REASON: '+$script:BootReason)
    }
    if($script:BootSaved -and $script:BootStatus -eq 'PASS_CURRENT_RUNNER_RESULT_VERIFIED'){
        Write-Host 'JH 233 확인 완료'
        return 0
    }
    if($script:BootSaved -and $script:BootStatus -ceq 'CANCELLED_NO_INSTALL'){
        Write-Host '설치를 취소했습니다. 휴대폰의 앱을 변경하지 않았습니다.'
        return 3
    }
    if($script:BootSaved -and $script:BootStatus -in @('BLOCKED_CHILD_REPORTED_NO_INSTALL','BLOCKED_NO_RUNNER_DISPATCH')){
        if(-not $script:BootDispatched){
            Write-Host ('중단 단계  '+$script:BootStep+'  /  '+$script:BootItem)
            if($script:BootReason -match '^LOCAL_UPDATE_BUSY'){Write-Host '다른 업데이트 창이 열려 있는지 확인하세요.'}
            elseif($script:BootReason -match '^(CLOUD_|SOURCE_UNAVAILABLE|SOURCE_READ_|SOURCE_MANIFEST_)'){
                Write-Host '파일 다운로드를 확인하세요. 동기화가 어렵다면 ZIP을 일반 로컬 폴더에 모두 추출하세요.'
            } elseif($script:BootReason -match '^(ARCHIVE_|EXTRACT_|PACKAGE_|UNREVIEWED_|DELIVERY_FILE_)'){
                Write-Host '새 ZIP을 이전 폴더와 섞지 말고 짧은 경로에 모두 추출해 주세요.'
            } else {Write-Host '설치 전에 중단했습니다. 이 창의 사유와 중단 단계를 확인하세요.'}
        } else {Write-Host '설치 전 확인이 필요합니다. 위에 표시된 이번 실행 결과를 확인하세요.'}
        return 4
    }
    return 2
}
# BOOTSTRAP_MAIN_ENTRY - fixture tests load an isolated copy before this line.
exit (InvokeJh232Bootstrap)
