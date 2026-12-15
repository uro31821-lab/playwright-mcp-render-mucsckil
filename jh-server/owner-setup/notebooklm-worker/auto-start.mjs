import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {lstatSync,readFileSync,realpathSync} from 'node:fs';
import {basename,dirname,isAbsolute,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

// Local, owner-approved Windows configuration only. Not a server RPC.
// No new credentials, remote commands, downloads or generic task runner.
export const TASK_NAME='JHStation-NotebookLM';
export const REVIEWED_WORKER=Object.freeze({
  "worker.mjs": "ea381de3cbbe203767226f447984c3a82adbb10beabeae1e82820d1476aa56ee",
  "local.mjs": "77c1aab4fecaad4701393604ce7bbda2d1d422cb08ff6d09d7ea6e11a0af03da",
  "session.mjs": "2098fa8e62299287a725d8b51302006392f39a2a5bfa912abb8ce6dfc2a941a0",
  "pdf-reader.mjs": "969cc6da2f1ff9db350bb64058b2b66c2e432af8b7babf0a46ed739167207dac",
  "drive-handoff.mjs": "3034aeeef2b542d8c14fd9f9ea1e4672f2ca1c8eb87981bbd3f9f13850175914",
  "drive-oauth.mjs": "166dfeb6b7ead17d563a7260b96f5da3393da290ac1853e17b820376ee597adc",
  "watch-lock.mjs": "33e8caccbe2ef2c56ea6a8b560620c5e028399ab80754bccf0273a28355ade0b",
  "account-resolver.mjs": "632c56f31fa65c3c040133e9731259d70f34001ac85805675118e25590cc1585",
  "notebook-reuse.mjs": "4323fb34b9bad962c9e914c266201d1bc4906f76712e3cef8bbe633269652fec"
});
const fixedStatuses=new Set(['auto_start_not_registered','auto_start_registered','auto_start_requested',
  'auto_start_running','task_conflict','worker_already_running','process_state_unverified',
  'native_task_unavailable','unsupported_platform','worker_reviewed_update_required','local_layout_unverified',
  'local_prerequisites_unverified','invalid_request','node_version_unsupported']);
const fail=status=>{throw Error(status);};
const stat=path=>lstatSync(path,{throwIfNoEntry:false});
const safePath=p=>typeof p==='string'&&isAbsolute(p)&&!(/[\u0000-\u001f"%]/u.test(p));
function plainDirectory(p){
  if(!safePath(p)||!stat(p)?.isDirectory()||stat(p).isSymbolicLink()||realpathSync(p)!==resolve(p))
    fail('local_layout_unverified');
}
function plainFile(p,max){
  const s=stat(p);
  if(!s?.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>max||realpathSync(p)!==resolve(p))
    fail('local_layout_unverified');
}
export function reviewedLayout(directory,localAppData,nodePath=process.execPath,pins=REVIEWED_WORKER){
  if(!safePath(directory)||!safePath(localAppData)||!safePath(nodePath))fail('local_layout_unverified');
  const root=join(localAppData,'JH-STATION','notebooklm');
  for(const p of [localAppData,join(localAppData,'JH-STATION'),root,directory])plainDirectory(p);
  if(dirname(directory)!==root)fail('local_layout_unverified');
  if(!stat(nodePath)?.isFile()||realpathSync(nodePath)!==resolve(nodePath))fail('local_layout_unverified');
  if(process.platform==='win32'&&basename(nodePath).toLowerCase()!=='node.exe')fail('local_layout_unverified');
  const config=join(directory,'owner.local.json');
  plainFile(config,16384);
  for(const [name,digest] of Object.entries(pins)){
    if(!Object.hasOwn(REVIEWED_WORKER,name)||!(/^[a-f0-9]{64}$/u.test(digest)))fail('local_layout_unverified');
    const file=join(directory,name);
    plainFile(file,1024*1024);
    if(createHash('sha256').update(readFileSync(file)).digest('hex')!==digest)fail('worker_reviewed_update_required');
  }
  if(Object.keys(pins).length!==Object.keys(REVIEWED_WORKER).length)fail('local_layout_unverified');
  const worker=join(directory,'worker.mjs');
  return {root,directory,nodePath,worker,config};
}
const testTaskName=/^JHStation-NotebookLM-CI-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
export function taskRequest(layout,mode,name=TASK_NAME){
  if(!['inspect','enable'].includes(mode)||(name!==TASK_NAME&&!testTaskName.test(name)))fail('invalid_request');
  if(![layout.root,layout.directory,layout.nodePath,layout.worker,layout.config].every(safePath)||
     dirname(layout.directory)!==layout.root||layout.worker!==join(layout.directory,'worker.mjs')||
     layout.config!==join(layout.directory,'owner.local.json'))fail('local_layout_unverified');
  return {name,mode,root:layout.root,directory:layout.directory,nodePath:layout.nodePath,
    worker:layout.worker,args:'"'+layout.worker+'" --watch "'+layout.config+'"'};
}
const NATIVE=String.raw`$ErrorActionPreference='Stop'
[Console]::InputEncoding=New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false)
$r=[Console]::In.ReadToEnd() | ConvertFrom-Json
function Reply($status,$registered=$false,$running=$false){
  [Console]::Write((@{status=$status;registered=[bool]$registered;taskRunning=[bool]$running;providerVerified=$false}|ConvertTo-Json -Compress))
}
function Sid($value){
  if($value -match '^S-1-(\d+-)+\d+$'){return $value}
  return (New-Object System.Security.Principal.NTAccount($value)).Translate([System.Security.Principal.SecurityIdentifier]).Value
}
function Matches($task,$r,$sid){
  $d=$task.Definition
  if($d.Actions.Count -ne 1 -or $d.Triggers.Count -ne 1){return $false}
  $a=$d.Actions.Item(1);$t=$d.Triggers.Item(1);$s=$d.Settings
  return ($a.Type -eq 0 -and $a.Path -ceq $r.nodePath -and $a.Arguments -ceq $r.args -and
    $a.WorkingDirectory -ceq $r.directory -and $t.Type -eq 9 -and $t.Enabled -and
    (Sid $t.UserId) -eq $sid -and (Sid $d.Principal.UserId) -eq $sid -and
    $d.Principal.LogonType -eq 3 -and $d.Principal.RunLevel -eq 0 -and
    [string]::IsNullOrEmpty($t.EndBoundary) -and
    ([string]::IsNullOrEmpty($t.Repetition.Interval) -or $t.Repetition.Interval -eq 'PT0S') -and
    $s.Enabled -and $s.AllowDemandStart -and $s.MultipleInstances -eq 2 -and
    $s.ExecutionTimeLimit -eq 'PT0S' -and $s.RestartCount -eq 0 -and
    $s.StartWhenAvailable -and -not $s.WakeToRun -and -not $s.DisallowStartIfOnBatteries -and
    -not $s.StopIfGoingOnBatteries -and -not $s.RunOnlyIfNetworkAvailable)
}
try{
  if($r.name -cnotmatch '^JHStation-NotebookLM(?:-CI-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})?$' -or
     $r.mode -cnotin @('inspect','enable')){Reply 'invalid_request';exit}
  $identity=[Security.Principal.WindowsIdentity]::GetCurrent()
  try{$sid=$identity.User.Value}finally{$identity.Dispose()}
  $svc=New-Object -ComObject Schedule.Service
  $svc.Connect()
  $folder=$svc.GetFolder('\')
  $task=$null
  foreach($existing in $folder.GetTasks(1)){
    if($existing.Name -ieq $r.name){$task=$existing;break}
  }
  if($null -ne $task){
    if(-not (Matches $task $r $sid)){Reply 'task_conflict';exit}
    if($task.State -eq 4){Reply 'auto_start_running' $true $true;exit}
  }
  if($r.mode -eq 'inspect'){
    if($null -eq $task){Reply 'auto_start_not_registered'}
    else{Reply 'auto_start_registered' $true}
    exit
  }
  # Do not start beside a manually launched NotebookLM process or an
  # unreadable node process. Existing task definitions are never replaced.
  $nodes=@(Get-CimInstance -ClassName Win32_Process -Filter "Name = 'node.exe'")
  if(@($nodes|Where-Object{-not $_.CommandLine}).Count -gt 0){Reply 'process_state_unverified' ($null -ne $task);exit}
  $matches=@($nodes|Where-Object{$_.CommandLine -and
    $_.CommandLine.IndexOf(($r.root+'\'),[StringComparison]::OrdinalIgnoreCase) -ge 0 -and
    $_.CommandLine -match '(?i)worker\.mjs(?:\s|\x22|$)'})
  if($matches.Count -gt 0){Reply 'worker_already_running' ($null -ne $task);exit}
  if($null -eq $task){
    $def=$svc.NewTask(0)
    $def.RegistrationInfo.Description='JH Station private NotebookLM receiver (owner-approved, logon only).'
    $def.Principal.UserId=$sid
    $def.Principal.LogonType=3
    $def.Principal.RunLevel=0
    $def.Principal.Id='NotebookOwner'
    $def.Actions.Context='NotebookOwner'
    $trigger=$def.Triggers.Create(9)
    $trigger.UserId=$sid
    $trigger.Enabled=$true
    $settings=$def.Settings
    $settings.Enabled=$true
    $settings.AllowDemandStart=$true
    $settings.MultipleInstances=2
    $settings.ExecutionTimeLimit='PT0S'
    # Default RestartCount=0; verify the OS readback rather than setting a
    # restart policy that some scheduler versions reject when the count is zero.
    $settings.StartWhenAvailable=$true
    $settings.WakeToRun=$false
    $settings.DisallowStartIfOnBatteries=$false
    $settings.StopIfGoingOnBatteries=$false
    $settings.RunOnlyIfNetworkAvailable=$false
    $action=$def.Actions.Create(0)
    $action.Path=$r.nodePath
    $action.Arguments=$r.args
    $action.WorkingDirectory=$r.directory
    # TASK_CREATE only: a concurrent name collision is never overwritten.
    [void]$folder.RegisterTaskDefinition($r.name,$def,2,$sid,$null,3,$null)
    $task=$folder.GetTask($r.name)
    if(-not (Matches $task $r $sid)){Reply 'task_conflict';exit}
  }
  if($task.State -eq 4){Reply 'auto_start_running' $true $true;exit}
  [void]$task.Run($null)
  # A run request is not a verified process, provider login or actual job.
  Reply 'auto_start_requested' $true
}catch{Reply 'native_task_unavailable';exit}
`;
export function nativeTask(request,{environment=process.env,spawn=spawnSync}={}){
  if(process.platform!=='win32'&&spawn===spawnSync)fail('unsupported_platform');
  if(!safePath(environment.SystemRoot))fail('local_layout_unverified');
  const shell=join(environment.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const out=spawn(shell,['-NoLogo','-NoProfile','-NonInteractive','-Command',NATIVE],
    {input:JSON.stringify(request),encoding:'utf8',windowsHide:true,timeout:45000,maxBuffer:16384,shell:false});
  if(out.error||out.status!==0)fail('native_task_unavailable');
  let value;
  try{value=JSON.parse(out.stdout.replace(/^\uFEFF/u,''));}catch{fail('native_task_unavailable');}
  if(!value||Object.keys(value).sort().join(',')!=='providerVerified,registered,status,taskRunning'||
    !fixedStatuses.has(value.status)||typeof value.registered!=='boolean'||
    typeof value.taskRunning!=='boolean'||value.providerVerified!==false)fail('native_task_unavailable');
  return value;
}
export async function main(mode){
  if(process.platform!=='win32')fail('unsupported_platform');
  if(!['--inspect','--enable'].includes(mode))fail('invalid_request');
  const [major,minor]=process.versions.node.split('.').map(Number);
  if(major<22||(major===22&&minor<13))fail('node_version_unsupported');
  const layout=reviewedLayout(dirname(fileURLToPath(import.meta.url)),process.env.LOCALAPPDATA);
  if(mode==='--enable'){
    // Check only the already-enrolled local settings, owner profile and reader.
    // No secret is returned, no browser starts before the verified task runs.
    try{
      const {localSettings,credential,checkProfile}=await import('./local.mjs');
      const {checkPdfReader}=await import('./pdf-reader.mjs');
      const settings=localSettings(layout.config,{createState:false});
      if(settings.stationOrigin!=='https://jh-secure-bridge-fix4.onrender.com')fail('local_prerequisites_unverified');
      checkProfile(settings);credential(settings);checkPdfReader(settings);
    }catch{fail('local_prerequisites_unverified');}
  }
  return nativeTask(taskRequest(layout,mode==='--inspect'?'inspect':'enable'));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{
    if(process.argv.length!==3)fail('invalid_request');
    const answer=await main(process.argv[2]);
    console.log(JSON.stringify(answer));
    if(!['auto_start_not_registered','auto_start_registered','auto_start_running','auto_start_requested'].includes(answer.status))process.exitCode=2;
  }catch(error){
    console.log(JSON.stringify({status:fixedStatuses.has(error?.message)?error.message:'local_prerequisites_unverified',
      providerVerified:false}));process.exitCode=2;
  }
}
