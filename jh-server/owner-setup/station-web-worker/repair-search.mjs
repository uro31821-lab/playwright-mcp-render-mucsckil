import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {closeSync,existsSync,fsyncSync,lstatSync,mkdirSync,openSync,readFileSync,readdirSync,realpathSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {basename,dirname,isAbsolute,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as pause} from 'node:timers/promises';
import {TASK_NAME,assertTaskMatches,decodeNative,parseTaskXml,readTaskXml,readWindowsIdentity,runNative} from './install.mjs';

const ORIGIN='https://jh-secure-bridge-fix4.onrender.com';
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
const hex=/^[a-f0-9]{64}$/u,uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
const fail=reason=>{throw Error(reason);};
const localAbsolute=path=>typeof path==='string'&&isAbsolute(path)&&!/^\\\\|^\/\//u.test(path)&&(process.platform!=='win32'||/^[A-Za-z]:[\\/]/u.test(path));
function directory(path,{create=false}={}) {
  if(create)mkdirSync(path,{recursive:true,mode:0o700});
  const st=lstatSync(path,{throwIfNoEntry:false});
  if(!st?.isDirectory()||st.isSymbolicLink()||realpathSync(path)!==resolve(path))fail('UNSAFE_REPAIR_DIRECTORY');
}
function fileBytes(path,max=2*1024*1024) {
  const st=lstatSync(path,{throwIfNoEntry:false});
  if(!st?.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>max)fail('UNSAFE_REPAIR_FILE');
  return readFileSync(path);
}
function writeNew(path,value) {
  let fd;try{fd=openSync(path,'wx',0o600);writeFileSync(fd,value);fsyncSync(fd);}finally{if(fd!=null)closeSync(fd);}
}
function one(parent,name) {const children=parent.children.filter(child=>child.name===name);if(children.length!==1)fail('REPAIR_TASK_INVALID');return children[0];}
function text(parent,name) {const child=one(parent,name);if(child.children.length)fail('REPAIR_TASK_INVALID');return child.text.trim();}
function alive(pid) {try{process.kill(pid,0);return true;}catch(error){if(error.code==='ESRCH')return false;throw error;}}

export function repairTaskPaths(xml,{stationState,sid,accountName}) {
  const task=parseTaskXml(xml),action=one(one(task,'Actions'),'Exec');
  const nodePath=text(action,'Command'),runtimeDirectory=text(action,'WorkingDirectory');
  const configurationFile=join(stationState,'station-web-config.json');
  if(!localAbsolute(nodePath)||basename(nodePath).toLowerCase()!=='node.exe'||!localAbsolute(runtimeDirectory)||
     !/^[a-f0-9]{16}$/u.test(basename(runtimeDirectory))||resolve(runtimeDirectory)!==join(stationState,'public-web-runtime',basename(runtimeDirectory)))fail('REPAIR_TASK_PATH_INVALID');
  // Existing, owner-registered external Node installations are valid too.
  // If it is the managed layout, retain its exact content-addressed path check.
  const managed=join(stationState,'managed-runtime');
  if(resolve(nodePath).startsWith(managed+'\\')||resolve(nodePath).startsWith(managed+'/')) {
    if(!hex.test(basename(dirname(nodePath)))||resolve(nodePath)!==join(managed,basename(dirname(nodePath)),'node.exe'))fail('REPAIR_TASK_PATH_INVALID');
  }
  const workerPath=join(runtimeDirectory,'station-web-worker','worker.mjs');
  const expected={sid,accountName,nodePath,runtimeDirectory,arguments:`"${workerPath}" --watch "${configurationFile}"`};
  assertTaskMatches(xml,expected);
  return {...expected,configurationFile,workerPath,browserPath:join(runtimeDirectory,'station-web-worker','browser.mjs')};
}

export async function readRepairTaskState({environment=process.env,native=runNative}={}) {
  const script='$ErrorActionPreference="Stop"; [Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false); $service=New-Object -ComObject Schedule.Service; try { $service.Connect(); $task=$service.GetFolder("\\").GetTask("JHStation-PublicWeb"); [Console]::Write([string]$task.State) } finally { if($null -ne $task) { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($task) }; [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($service) }';
  const response=await native(join(environment.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),['-NoProfile','-NonInteractive','-Command',script],{timeoutMs:15000});
  const state=decodeNative(response.stdout).trim();
  if(response.status!==0||!['0','1','2','3','4'].includes(state))fail('REPAIR_TASK_STATE_UNAVAILABLE');
  return Number(state);
}

function lockRecord(path,max=1024) {
  let record;try{record=JSON.parse(fileBytes(path,max));}catch{fail('REPAIR_LOCK_UNVERIFIED');}
  if(!Number.isSafeInteger(record.pid)||record.pid<1||typeof record.nonce!=='string'||!/^[a-f0-9]{32}$/u.test(record.nonce))fail('REPAIR_LOCK_UNVERIFIED');
  return record;
}
// Preserve the receiver's existing lock protocol. Holding this PID lock prevents
// another receiver from claiming work while the single browser module is replaced.
export function acquireRepairLocks(stationState,{isAlive=alive,pid=process.pid}={}) {
  const workerDirectory=join(stationState,'station-web-worker');directory(workerDirectory);
  const installGuard=join(stationState,'public-web-install-recovery.lock');let installFd,receiverGuardFd;
  const receiverGuard=join(workerDirectory,'receiver-recovery.lock'),receiverLock=join(workerDirectory,'receiver.lock');
  const nonce=randomBytes(16).toString('hex');let owned=false;
  try {
    try{installFd=openSync(installGuard,'wx',0o600);}catch{fail('INSTALLATION_OR_REPAIR_ACTIVE');}
    const installLock=join(stationState,'public-web-install.lock');
    if(existsSync(installLock)&&isAlive(lockRecord(installLock).pid))fail('INSTALLATION_OR_REPAIR_ACTIVE');
    try{receiverGuardFd=openSync(receiverGuard,'wx',0o600);}catch{fail('RECEIVER_RECOVERY_REQUIRED');}
    if(existsSync(receiverLock)) {
      if(isAlive(lockRecord(receiverLock).pid))fail('RECEIVER_ACTIVE_RESTART_REQUIRED');
      unlinkSync(receiverLock);
    }
    writeNew(receiverLock,JSON.stringify({pid,nonce}));owned=true;
  }catch(error) {
    if(receiverGuardFd!=null){closeSync(receiverGuardFd);unlinkSync(receiverGuard);}
    if(installFd!=null){closeSync(installFd);unlinkSync(installGuard);}
    throw error;
  }
  closeSync(receiverGuardFd);unlinkSync(receiverGuard);
  return ()=>{
    try {
      if(owned) {
        const current=lockRecord(receiverLock);
        if(current.pid!==pid||current.nonce!==nonce)fail('REPAIR_LOCK_RELEASE_UNCONFIRMED');
        unlinkSync(receiverLock);owned=false;
      }
    }finally{if(installFd!=null){closeSync(installFd);installFd=null;unlinkSync(installGuard);}}
  };
}

function protectedState(stationState) {
  const workerDirectory=join(stationState,'station-web-worker');
  const required=[join(stationState,'station-web-config.json'),join(workerDirectory,'worker-id.local'),join(workerDirectory,'credential.local')];
  const files=[...required];
  const setup=join(workerDirectory,'setup.local');if(existsSync(setup))files.push(setup);
  const outbox=join(workerDirectory,'outbox');
  if(existsSync(outbox)) {
    directory(outbox);const names=readdirSync(outbox).sort();if(names.length>128)fail('OUTBOX_STATE_UNVERIFIED');
    for(const name of names){if(!/^[a-f0-9-]{36}\.local$/u.test(name))fail('OUTBOX_STATE_UNVERIFIED');files.push(join(outbox,name));}
  }
  // Hash only opaque bytes; credentials and outbox records are never decrypted,
  // logged, sent elsewhere, removed or rewritten by this repair.
  return JSON.stringify(files.map(path=>[path,sha256(fileBytes(path,512*1024))]));
}

export function repairDescriptor(patchRoot) {
  directory(patchRoot);let manifest;
  try{manifest=JSON.parse(fileBytes(join(patchRoot,'repair-manifest.json'),16384));}catch{fail('REPAIR_MANIFEST_INVALID');}
  if(manifest?.version!==1||manifest.operation!=='replace_station_browser'||manifest.taskName!==TASK_NAME||
     !Array.isArray(manifest.previousSha256)||manifest.previousSha256.length<1||manifest.previousSha256.length>4||
     manifest.previousSha256.some(value=>!hex.test(value))||new Set(manifest.previousSha256).size!==manifest.previousSha256.length||
     !hex.test(manifest.replacementSha256)||Object.keys(manifest).some(key=>!['version','operation','taskName','previousSha256','replacementSha256'].includes(key)))fail('REPAIR_MANIFEST_INVALID');
  const replacement=fileBytes(join(patchRoot,'browser.fixed.mjs'));
  if(sha256(replacement)!==manifest.replacementSha256)fail('REPAIR_PAYLOAD_HASH_MISMATCH');
  return {manifest,replacement};
}

export async function repairSearch({patchRoot},deps={}) {
  const environment=deps.environment??process.env,platform=deps.platform??process.platform,native=deps.native??runNative;
  const identity=deps.identity??readWindowsIdentity,readXml=deps.readXml??readTaskXml,taskState=deps.taskState??readRepairTaskState;
  const log=deps.log??(line=>console.log(line)),isAlive=deps.isAlive??alive,delay=deps.delay??pause;
  let release,temporary,status='blocked',reason,changed=false,backupPath;
  const runId=randomUUID(),root=resolve(patchRoot??'.');
  const report={version:1,runId,status,changed,taskName:TASK_NAME,serverVerification:'NOT_RUN'};
  try {
    if(platform!=='win32'||!environment.LOCALAPPDATA||!environment.SystemRoot)fail('WINDOWS_REQUIRED');
    const descriptor=repairDescriptor(root),stationState=resolve(environment.LOCALAPPDATA,'JHStation');directory(stationState);
    const user=await identity({environment,native}),originalXml=await readXml(TASK_NAME,{environment,native});
    const paths=repairTaskPaths(originalXml,{stationState,...user});
    directory(paths.runtimeDirectory);directory(dirname(paths.browserPath));directory(dirname(paths.nodePath));
    fileBytes(paths.workerPath); // Existing executable files must be ordinary local files.
    const nodeStat=lstatSync(paths.nodePath,{throwIfNoEntry:false});
    if(!nodeStat?.isFile()||nodeStat.isSymbolicLink()||nodeStat.nlink!==1)fail('REGISTERED_NODE_UNAVAILABLE');
    let config;try{config=JSON.parse(fileBytes(paths.configurationFile,16384).toString('utf8').replace(/^\uFEFF/u,''));}catch{fail('REPAIR_CONFIGURATION_INVALID');}
    if(config.stationOrigin!==ORIGIN||config.stateDirectory!==stationState||(config.playwrightRoot!=null&&!localAbsolute(config.playwrightRoot))||
       (config.browserChannel!=null&&!['chrome','msedge'].includes(config.browserChannel))||(config.headless!=null&&typeof config.headless!=='boolean')||
       Object.keys(config).some(key=>!['stationOrigin','stateDirectory','playwrightRoot','browserChannel','headless'].includes(key)))fail('REPAIR_CONFIGURATION_MISMATCH');
    if(config.playwrightRoot!=null)directory(config.playwrightRoot);
    const workerId=fileBytes(join(stationState,'station-web-worker','worker-id.local'),128).toString('utf8');
    if(!uuid.test(workerId))fail('EXISTING_WORKER_ID_REQUIRED');
    const initialBrowserHash=sha256(fileBytes(paths.browserPath));
    if(initialBrowserHash!==descriptor.manifest.replacementSha256&&!descriptor.manifest.previousSha256.includes(initialBrowserHash))fail('EXISTING_BROWSER_HASH_MISMATCH');
    const initialState=await taskState({environment,native});
    if(initialState===4) {
      // Only the already verified, same-owner registered task can be ended.
      // Its reserved/outbox records are untouched; the existing worker recovers
      // interrupted reads as outcome_unknown without executing them again.
      const installLock=join(stationState,'public-web-install.lock');
      if(existsSync(join(stationState,'public-web-install-recovery.lock'))||(existsSync(installLock)&&isAlive(lockRecord(installLock).pid)))fail('INSTALLATION_OR_REPAIR_ACTIVE');
      if(await readXml(TASK_NAME,{environment,native})!==originalXml||sha256(fileBytes(paths.browserPath))!==initialBrowserHash)fail('TASK_CHANGED_DURING_REPAIR');
      report.stopRequested=true;report.interruptedReadWorkPossible=true;
      const stopped=await native(join(environment.SystemRoot,'System32','schtasks.exe'),['/End','/TN',TASK_NAME],{timeoutMs:15000});
      if(stopped.status!==0)fail('RECEIVER_STOP_UNCONFIRMED');
      let confirmed=false;
      for(let attempt=0;attempt<20;attempt++) {
        const lock=join(stationState,'station-web-worker','receiver.lock');
        if(await taskState({environment,native})===3&&(!existsSync(lock)||!isAlive(lockRecord(lock).pid))){confirmed=true;break;}
        await delay(500);
      }
      if(!confirmed)fail('RECEIVER_STOP_UNCONFIRMED');
    }else if(initialState!==3)fail('RECEIVER_ACTIVE_OR_NOT_READY');
    release=acquireRepairLocks(stationState,{isAlive});
    const protectedBefore=protectedState(stationState),original=fileBytes(paths.browserPath),oldHash=sha256(original);
    if(oldHash!==descriptor.manifest.replacementSha256&&!descriptor.manifest.previousSha256.includes(oldHash))fail('EXISTING_BROWSER_HASH_MISMATCH');
    if(await readXml(TASK_NAME,{environment,native})!==originalXml)fail('TASK_CHANGED_DURING_REPAIR');
    if(await taskState({environment,native})!==3)fail('RECEIVER_ACTIVE_OR_NOT_READY');
    if(oldHash!==descriptor.manifest.replacementSha256) {
      const backupDirectory=join(stationState,'repairs','search');directory(backupDirectory,{create:true});
      backupPath=join(backupDirectory,oldHash+'-browser.mjs');
      if(existsSync(backupPath)){if(sha256(fileBytes(backupPath))!==oldHash)fail('REPAIR_BACKUP_MISMATCH');}
      else writeNew(backupPath,original);
      temporary=paths.browserPath+'.repair-'+runId+'.tmp';writeNew(temporary,descriptor.replacement);
      if(sha256(fileBytes(temporary))!==descriptor.manifest.replacementSha256||sha256(fileBytes(paths.browserPath))!==oldHash)fail('REPAIR_COPY_UNVERIFIED');
      renameSync(temporary,paths.browserPath);temporary=null;changed=true;
      if(sha256(fileBytes(paths.browserPath))!==descriptor.manifest.replacementSha256)fail('REPAIR_REPLACEMENT_UNVERIFIED');
    }
    if(protectedState(stationState)!==protectedBefore)fail('PROTECTED_STATE_CHANGED');
    if(await readXml(TASK_NAME,{environment,native})!==originalXml)fail('TASK_CHANGED_DURING_REPAIR');
    release();release=null;
    // Run the original registered task only when it is still stopped/ready.
    // Never kill a PID, change a task action, or retry an uncertain start.
    if(await taskState({environment,native})!==3)fail('RECEIVER_STATE_CHANGED_BEFORE_START');
    const started=await native(join(environment.SystemRoot,'System32','schtasks.exe'),['/Run','/TN',TASK_NAME],{timeoutMs:15000});
    if(started.status!==0)fail('RECEIVER_START_UNCONFIRMED');
    status=changed?'patched_start_requested':'already_patched_start_requested';
    report.protectedStatePreserved=true;report.taskActionPreserved=true;
    log('검색 모듈을 확인했고 기존 작업 수신기에 시작을 요청했습니다. 서버 응답 확인은 아직 하지 않았습니다.');
  }catch(error) {
    reason=/^[A-Z][A-Z0-9_]{1,100}$/u.test(error?.message??'')?error.message:'SEARCH_REPAIR_BLOCKED';
    log('복구 중단: '+reason);
    if(['RECEIVER_ACTIVE_RESTART_REQUIRED','RECEIVER_ACTIVE_OR_NOT_READY'].includes(reason))log('등록된 작업 외의 실행 또는 시작 대기 상태가 확인돼 중단했습니다. 임의의 Node·브라우저 프로세스는 종료하지 않았습니다.');
  }finally {
    if(temporary&&existsSync(temporary))unlinkSync(temporary);
    try{release?.();}catch{reason='REPAIR_LOCK_RELEASE_UNCONFIRMED';status='blocked';}
    Object.assign(report,{status,changed,...(reason?{reason}:{}),...(backupPath?{backupPath}:{})});
    try {
      const reports=join(root,'repair-results');directory(reports,{create:true});
      writeNew(join(reports,runId+'.json'),JSON.stringify(report,null,2)+'\n');
    }catch{log('REPAIR_RESULT_WRITE_FAILED');}
  }
  return report;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const args=process.argv.slice(2);
  if(args.length!==2||args[0]!=='--patch-root'){console.error('REPAIR_ARGUMENTS_INVALID');process.exitCode=2;}
  else{const result=await repairSearch({patchRoot:args[1]});console.log(JSON.stringify(result));process.exitCode=result.status==='blocked'?1:0;}
}
