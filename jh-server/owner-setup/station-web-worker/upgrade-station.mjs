import {createHash,randomUUID} from 'node:crypto';
import {closeSync,existsSync,fsyncSync,lstatSync,mkdirSync,openSync,readFileSync,readdirSync,realpathSync,renameSync,writeFileSync} from 'node:fs';
import {basename,dirname,isAbsolute,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as pause} from 'node:timers/promises';
import {TASK_NAME,assertTaskMatches,parseTaskXml,readTaskXml,readWindowsIdentity,runNative} from './install.mjs';
import {acquireRepairLocks,readRepairTaskState,repairTaskPaths} from './repair-search.mjs';

const ORIGIN='https://jh-secure-bridge-fix4.onrender.com';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const hex=/^[a-f0-9]{64}$/u,uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
const fail=reason=>{throw Error(reason);};
const localAbsolute=path=>typeof path==='string'&&isAbsolute(path)&&!/^\\\\|^\/\//u.test(path)&&
  (process.platform!=='win32'||/^[A-Za-z]:[\\/]/u.test(path));
export const UPGRADE_BASE_FILES=Object.freeze([
  'station-web-worker/install.mjs','station-web-worker/worker.mjs','station-web-worker/local.mjs',
  'station-web-worker/browser.mjs','station-web-worker/setup-client.mjs','station-web/contract.mjs',
  'notebooklm-worker/local.mjs','notebooklm-worker/session.mjs'
]);
export const UPGRADE_REQUIRED_FILES=Object.freeze([...UPGRADE_BASE_FILES,
  'station-web-worker/managed-runtime.mjs','station-web-worker/receiver-health.mjs',
  'station-web-worker/checkout-client.mjs','station-web-worker/checkout-browser.mjs',
  'station-web-worker/phone-client.mjs','station-web/phone-contract.mjs',
  'station-web-worker/public-phone-client.mjs','station-web-worker/public-google-session.mjs','station-web/public-phone-contract.mjs',
  'station-web-worker/interactive-google.mjs',
  'station-web-worker/checkout-profiles.json',
  'station-web/health.mjs','station-checkout/contract.mjs','station-checkout/capabilities.mjs'
]);
function directory(path,{create=false}={}) {
  if(create)mkdirSync(path,{recursive:true,mode:0o700});
  const stat=lstatSync(path,{throwIfNoEntry:false});
  if(!stat?.isDirectory()||stat.isSymbolicLink()||realpathSync(path)!==resolve(path))fail('UNSAFE_UPGRADE_DIRECTORY');
}
function bytes(path,max=2*1024*1024) {
  const stat=lstatSync(path,{throwIfNoEntry:false});
  if(!stat?.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>max)fail('UNSAFE_UPGRADE_FILE');
  return readFileSync(path);
}
function writeNew(path,value) {
  let fd;try{fd=openSync(path,'wx',0o600);writeFileSync(fd,value);fsyncSync(fd);}finally{if(fd!=null)closeSync(fd);}
}
function one(parent,name) {
  const values=parent.children.filter(value=>value.name===name);
  if(values.length!==1)fail('UPGRADE_TASK_INVALID');return values[0];
}
function scalar(parent,name) {const value=one(parent,name);if(value.children.length)fail('UPGRADE_TASK_INVALID');return value.text.trim();}
function alive(pid) {try{process.kill(pid,0);return true;}catch(error){if(error.code==='ESRCH')return false;throw error;}}
function pidLock(path) {
  let value;try{value=JSON.parse(bytes(path,1024));}catch{fail('UPGRADE_LOCK_UNVERIFIED');}
  if(!Number.isSafeInteger(value.pid)||value.pid<1||typeof value.nonce!=='string'||!/^[a-f0-9]{32}$/u.test(value.nonce))fail('UPGRADE_LOCK_UNVERIFIED');
  return value;
}
const filePath=path=>typeof path==='string'&&/^(?:station-web-worker|station-web|station-checkout|notebooklm-worker)\/[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(?:mjs|json)$/u.test(path)&&!path.endsWith('.test.mjs');
function validateFiles(files,required) {
  if(!Array.isArray(files)||files.length<required.length||files.length>48)fail('UPGRADE_MANIFEST_INVALID');
  const seen=new Set();
  for(const item of files) {
    if(!item||Object.keys(item).length!==2||!Object.hasOwn(item,'path')||!Object.hasOwn(item,'sha256')||
      !filePath(item.path)||!hex.test(item.sha256)||seen.has(item.path.toLowerCase()))fail('UPGRADE_MANIFEST_INVALID');
    seen.add(item.path.toLowerCase());
  }
  if(required.some(path=>!seen.has(path)))fail('UPGRADE_REQUIRED_FILE_MISSING');
  return files;
}

// Release tooling supplies baseline digests from reviewed git revisions. This
// builder reads only an explicit payload list, never an entire repository.
export function buildUpgradeManifest({dataRoot,files=UPGRADE_REQUIRED_FILES,previous}) {
  const manifest={version:1,operation:'upgrade_station_receiver',taskName:TASK_NAME,previous,
    files:[...files].sort().map(path=>{
      if(!filePath(path))fail('UPGRADE_MANIFEST_INVALID');
      directory(dirname(join(dataRoot,path)));return {path,sha256:hash(bytes(join(dataRoot,path)))};
    })};
  validateManifest(manifest);return manifest;
}
function validateManifest(manifest) {
  if(!manifest||Object.keys(manifest).length!==5||manifest.version!==1||manifest.operation!=='upgrade_station_receiver'||
    manifest.taskName!==TASK_NAME||!Array.isArray(manifest.previous)||manifest.previous.length<1||manifest.previous.length>6||
    Object.keys(manifest).some(key=>!['version','operation','taskName','previous','files'].includes(key)))fail('UPGRADE_MANIFEST_INVALID');
  validateFiles(manifest.files,UPGRADE_REQUIRED_FILES);
  for(const previous of manifest.previous) {
    if(!previous||Object.keys(previous).length!==1||!Object.hasOwn(previous,'files'))fail('UPGRADE_MANIFEST_INVALID');
    validateFiles(previous.files,UPGRADE_BASE_FILES);
  }
}
export function readUpgradeBundle(root) {
  directory(root);const raw=bytes(join(root,'upgrade-manifest.json'),65536);let manifest;
  try{manifest=JSON.parse(raw.toString('utf8'));}catch{fail('UPGRADE_MANIFEST_INVALID');}
  validateManifest(manifest);
  const dataRoot=join(root,'data');directory(dataRoot);
  for(const item of manifest.files) {
    directory(dirname(join(dataRoot,item.path)));
    if(hash(bytes(join(dataRoot,item.path)))!==item.sha256)fail('UPGRADE_PAYLOAD_HASH_MISMATCH');
  }
  return {manifest,raw,dataRoot,digest:hash(raw),candidateId:hash(raw).slice(0,16)};
}
function inventory(root) {
  directory(root);const result=[];
  for(const folder of readdirSync(root).sort()) {
    if(!['station-web-worker','station-web','station-checkout','notebooklm-worker'].includes(folder))fail('EXISTING_PAYLOAD_UNREVIEWED');
    directory(join(root,folder));
    for(const name of readdirSync(join(root,folder)).sort()) {
      const path=folder+'/'+name;if(!filePath(path))fail('EXISTING_PAYLOAD_UNREVIEWED');
      result.push({path,sha256:hash(bytes(join(root,path)))});
    }
  }
  return result.sort((a,b)=>a.path.localeCompare(b.path));
}
const fileSet=files=>JSON.stringify([...files].sort((a,b)=>a.path.localeCompare(b.path)));
function assertFiles(root,files,reason='EXISTING_PAYLOAD_HASH_MISMATCH') {
  if(fileSet(inventory(root))!==fileSet(files))fail(reason);
}
function snapshotProtected(stationState) {
  const items=[];let count=0;
  const add=(path,relative)=>{
    if(++count>20000)fail('PROTECTED_STATE_UNVERIFIED');
    items.push([relative,hash(bytes(path,512*1024))]);
  };
  add(join(stationState,'station-web-config.json'),'station-web-config.json');
  function walk(root,relative,depth=0) {
    directory(root);if(depth>3)fail('PROTECTED_STATE_UNVERIFIED');
    for(const name of readdirSync(root).sort()) {
      if(relative==='station-web-worker'&&['receiver.lock','receiver-recovery.lock'].includes(name))continue;
      const path=join(root,name),next=relative+'/'+name,stat=lstatSync(path);
      if(stat.isDirectory()&&!stat.isSymbolicLink())walk(path,next,depth+1);else add(path,next);
    }
  }
  walk(join(stationState,'station-web-worker'),'station-web-worker');
  const checkout=join(stationState,'station-checkout');
  if(existsSync(checkout)) {
    directory(checkout);
    // Chrome profiles can contain credentials and large caches. They are never
    // traversed, copied, removed or changed. Only opaque checkout ledger/outbox
    // files belong to this preservation check.
    for(const name of readdirSync(checkout).sort()) {
      const path=join(checkout,name),stat=lstatSync(path);
      if(name==='outbox')walk(path,'station-checkout/outbox');
      else if(!stat.isDirectory())add(path,'station-checkout/'+name);
    }
  }
  return hash(Buffer.from(JSON.stringify(items)));
}
function immutableState(stationState) {
  return hash(Buffer.from(JSON.stringify(['station-web-config.json','station-web-worker/worker-id.local','station-web-worker/credential.local']
    .map(path=>[path,hash(bytes(join(stationState,path),16384))]))));
}
function verifyConfiguration(paths,stationState) {
  let config;try{config=JSON.parse(bytes(paths.configurationFile,16384).toString('utf8').replace(/^\uFEFF/u,''));}catch{fail('UPGRADE_CONFIGURATION_INVALID');}
  if(config.stationOrigin!==ORIGIN||config.stateDirectory!==stationState||
    (config.playwrightRoot!=null&&!localAbsolute(config.playwrightRoot))||
    (config.browserChannel!=null&&!['chrome','msedge'].includes(config.browserChannel))||
    (config.headless!=null&&typeof config.headless!=='boolean')||
    Object.keys(config).some(key=>!['stationOrigin','stateDirectory','playwrightRoot','browserChannel','headless'].includes(key)))fail('UPGRADE_CONFIGURATION_MISMATCH');
  if(config.playwrightRoot!=null)directory(config.playwrightRoot);
  if(!uuid.test(bytes(join(stationState,'station-web-worker','worker-id.local'),128).toString('utf8')))fail('EXISTING_WORKER_ID_REQUIRED');
  bytes(join(stationState,'station-web-worker','credential.local'),16384);
  directory(dirname(paths.nodePath));
  const node=lstatSync(paths.nodePath,{throwIfNoEntry:false});
  if(!node?.isFile()||node.isSymbolicLink()||node.nlink!==1)fail('REGISTERED_NODE_UNAVAILABLE');
}
const escapeXml=value=>String(value).replace(/[&<>"']/gu,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[ch]));
const serialize=node=>'<'+node.name+Object.entries(node.attributes).map(([key,value])=>' '+key+'="'+escapeXml(value)+'"').join('')+'>'+escapeXml(node.text)+node.children.map(serialize).join('')+'</'+node.name+'>';
const leaf=(name,text)=>({name,attributes:{},children:[],text});
export function upgradeTaskXml(original,expected) {
  const task=parseTaskXml(original),action=one(one(task,'Actions'),'Exec'),settings=one(task,'Settings');
  one(action,'Arguments').text=expected.arguments;one(action,'WorkingDirectory').text=expected.runtimeDirectory;
  if(settings.children.filter(node=>node.name==='RestartOnFailure').length>1)fail('UPGRADE_TASK_INVALID');
  settings.children=settings.children.filter(node=>node.name!=='RestartOnFailure');
  settings.children.push({name:'RestartOnFailure',attributes:{},text:'',children:[leaf('Interval','PT1M'),leaf('Count','3')]});
  const xml='<?xml version="1.0" encoding="UTF-16"?>\r\n'+serialize(task)+'\r\n';
  assertUpgradeTask(xml,expected);return xml;
}
export function assertUpgradeTask(xml,expected) {
  assertTaskMatches(xml,expected);
  const retry=one(one(parseTaskXml(xml),'Settings'),'RestartOnFailure');
  if(retry.children.length!==2||scalar(retry,'Interval')!=='PT1M'||scalar(retry,'Count')!=='3')fail('UPGRADE_RESTART_POLICY_UNCONFIRMED');
  return true;
}
function stagePayload(descriptor,runtimeParent) {
  directory(runtimeParent);const destination=join(runtimeParent,descriptor.candidateId);
  if(existsSync(destination)){assertFiles(destination,descriptor.manifest.files,'UPGRADE_CANDIDATE_MISMATCH');return destination;}
  const staging=join(runtimeParent,'.upgrade-stage-'+randomUUID());directory(staging,{create:true});
  // A crash leaves only an unreferenced staging folder. The live task never
  // points into it, and a later attempt verifies/copies the complete set again.
  for(const item of descriptor.manifest.files) {
    const target=join(staging,item.path);directory(dirname(target),{create:true});
    const source=bytes(join(descriptor.dataRoot,item.path));if(hash(source)!==item.sha256)fail('UPGRADE_PAYLOAD_HASH_MISMATCH');
    writeNew(target,source);
  }
  assertFiles(staging,descriptor.manifest.files,'UPGRADE_COPY_UNVERIFIED');renameSync(staging,destination);
  assertFiles(destination,descriptor.manifest.files,'UPGRADE_COPY_UNVERIFIED');return destination;
}
function saveBackup(stationState,paths,xml,files,descriptor,runId) {
  const root=join(stationState,'upgrades',descriptor.candidateId,runId);directory(root,{create:true});
  const xmlFile=join(root,'original-task.xml');writeNew(xmlFile,Buffer.concat([Buffer.from([0xff,0xfe]),Buffer.from(xml,'utf16le')]));
  writeNew(join(root,'upgrade-manifest.json'),descriptor.raw);
  for(const item of files) {
    const target=join(root,'previous-runtime',item.path);directory(dirname(target),{create:true});
    const content=bytes(join(paths.runtimeDirectory,item.path));if(hash(content)!==item.sha256)fail('EXISTING_PAYLOAD_HASH_MISMATCH');writeNew(target,content);
  }
  return {root,xmlFile};
}

export async function upgradeStation({bundleRoot},deps={}) {
  const environment=deps.environment??process.env,platform=deps.platform??process.platform,native=deps.native??runNative;
  const identity=deps.identity??readWindowsIdentity,readXml=deps.readXml??readTaskXml,taskState=deps.taskState??readRepairTaskState;
  const isAlive=deps.isAlive??alive,delay=deps.delay??pause,log=deps.log??(line=>console.log(line));
  const root=resolve(bundleRoot??'.'),runId=randomUUID();
  const report={version:1,runId,status:'blocked',taskName:TASK_NAME,serverVerification:'NOT_RUN',nodeReused:false};
  let release,originalXml,paths,expected,backup,switched=false,startRequested=false,stopped=false,protectedBefore,stationState,immutableBefore;
  let stage='package',reason;
  const taskExe=environment.SystemRoot?join(environment.SystemRoot,'System32','schtasks.exe'):'';
  const unchanged=async()=>{if(await readXml(TASK_NAME,{environment,native})!==originalXml)fail('TASK_CHANGED_DURING_UPGRADE');};
  try {
    if(platform!=='win32'||!environment.LOCALAPPDATA||!environment.SystemRoot)fail('WINDOWS_REQUIRED');
    const descriptor=readUpgradeBundle(root);report.candidateId=descriptor.candidateId;
    stationState=resolve(environment.LOCALAPPDATA,'JHStation');directory(stationState);
    stage='existing_task';
    const user=await identity({environment,native});originalXml=await readXml(TASK_NAME,{environment,native});
    paths=repairTaskPaths(originalXml,{stationState,...user});verifyConfiguration(paths,stationState);
    report.nodeReused=true;immutableBefore=immutableState(stationState);
    const currentFiles=inventory(paths.runtimeDirectory),currentSet=fileSet(currentFiles);
    const isCurrent=currentSet===fileSet(descriptor.manifest.files)&&basename(paths.runtimeDirectory)===descriptor.candidateId;
    if(!isCurrent&&!descriptor.manifest.previous.some(base=>currentSet===fileSet(base.files)))fail('EXISTING_PAYLOAD_HASH_MISMATCH');
    stage='stage_payload';
    const runtimeDirectory=stagePayload(descriptor,dirname(paths.runtimeDirectory));
    expected={...paths,runtimeDirectory,arguments:`"${join(runtimeDirectory,'station-web-worker','worker.mjs')}" --watch "${paths.configurationFile}"`};
    const nextXml=upgradeTaskXml(originalXml,expected);
    const initialState=await taskState({environment,native});
    if(isCurrent&&initialState===4) {
      assertUpgradeTask(originalXml,expected);
      report.status='already_current_running';report.protectedStatePreserved=true;
      log('같은 업데이트가 이미 적용된 수신기가 실행 중입니다. 기존 실행을 유지했습니다.');return report;
    }
    if(![3,4].includes(initialState))fail('RECEIVER_ACTIVE_OR_NOT_READY');
    if(existsSync(join(stationState,'public-web-install-recovery.lock')))fail('INSTALLATION_OR_REPAIR_ACTIVE');
    const installationLock=join(stationState,'public-web-install.lock');
    if(existsSync(installationLock)&&isAlive(pidLock(installationLock).pid))fail('INSTALLATION_OR_REPAIR_ACTIVE');
    await unchanged();assertFiles(paths.runtimeDirectory,currentFiles);
    backup=saveBackup(stationState,paths,originalXml,currentFiles,descriptor,runId);
    report.backupId=descriptor.candidateId+'/'+runId;
    if(initialState===4) {
      await unchanged();assertFiles(paths.runtimeDirectory,currentFiles);
      if(immutableState(stationState)!==immutableBefore)fail('PROTECTED_STATE_CHANGED');
      stage='stop_receiver';report.stopRequested=true;
      const response=await native(taskExe,['/End','/TN',TASK_NAME],{timeoutMs:15000});
      if(response.status!==0)fail('RECEIVER_STOP_UNCONFIRMED');
      let confirmed=false;
      for(let attempt=0;attempt<20;attempt++) {
        const lock=join(stationState,'station-web-worker','receiver.lock');
        if(await taskState({environment,native})===3&&(!existsSync(lock)||!isAlive(pidLock(lock).pid))){confirmed=true;break;}
        await delay(500);
      }
      if(!confirmed)fail('RECEIVER_STOP_UNCONFIRMED');stopped=true;
    }
    stage='lock_and_preserve';release=acquireRepairLocks(stationState,{isAlive});
    if(immutableState(stationState)!==immutableBefore)fail('PROTECTED_STATE_CHANGED');
    protectedBefore=snapshotProtected(stationState);
    await unchanged();assertFiles(paths.runtimeDirectory,currentFiles);assertFiles(runtimeDirectory,descriptor.manifest.files);
    if(await taskState({environment,native})!==3)fail('RECEIVER_ACTIVE_OR_NOT_READY');
    stage='switch_task';
    const nextXmlFile=join(backup.root,'replacement-task.xml');writeNew(nextXmlFile,Buffer.concat([Buffer.from([0xff,0xfe]),Buffer.from(nextXml,'utf16le')]));
    const registration=await native(taskExe,['/Create','/TN',TASK_NAME,'/XML',nextXmlFile,'/F'],{timeoutMs:15000});
    // Even a failed/ambiguous native return is not retried. Read back the task
    // before deciding whether a bounded rollback is safe.
    const registered=await readXml(TASK_NAME,{environment,native});
    try{assertUpgradeTask(registered,expected);switched=true;}catch{if(registration.status!==0)fail('TASK_SWITCH_UNCONFIRMED');throw Error('TASK_SWITCH_UNVERIFIED');}
    if(registration.status!==0)fail('TASK_SWITCH_UNCONFIRMED');
    if(snapshotProtected(stationState)!==protectedBefore)fail('PROTECTED_STATE_CHANGED');
    report.protectedStatePreserved=true;report.runtimeSwitched=true;report.restartOnFailure={intervalSeconds:60,count:3};
    release();release=null;
    stage='start_receiver';
    assertUpgradeTask(await readXml(TASK_NAME,{environment,native}),expected);
    if(await taskState({environment,native})!==3)fail('RECEIVER_STATE_CHANGED_BEFORE_START');
    startRequested=true;report.startRequested=true;
    const start=await native(taskExe,['/Run','/TN',TASK_NAME],{timeoutMs:15000});
    if(start.status!==0)fail('RECEIVER_START_UNCONFIRMED');
    report.status='updated_start_requested';
    log('기존 Node와 계정 설정을 유지한 채 수신기를 업데이트하고 시작을 요청했습니다. 연결 상태는 서버 응답으로 별도 확인합니다.');
  }catch(error) {
    reason=/^[A-Z][A-Z0-9_]{1,100}$/u.test(error?.message??'')?error.message:'STATION_UPGRADE_BLOCKED';
    // Rollback is allowed only before any start request, while holding the same
    // receiver lock, and only if the exact new task and all opaque state still
    // match. Never overwrite an unknown task or replay an uncertain start.
    if(switched&&!startRequested&&release&&backup&&expected) {
      try {
        assertUpgradeTask(await readXml(TASK_NAME,{environment,native}),expected);
        if(await taskState({environment,native})!==3||snapshotProtected(stationState)!==protectedBefore)fail('UPGRADE_ROLLBACK_BLOCKED');
        const restored=await native(taskExe,['/Create','/TN',TASK_NAME,'/XML',backup.xmlFile,'/F'],{timeoutMs:15000});
        if(restored.status!==0)fail('UPGRADE_ROLLBACK_UNCONFIRMED');
        assertTaskMatches(await readXml(TASK_NAME,{environment,native}),paths);
        switched=false;report.rolledBack=true;
      }catch{report.rollbackUnconfirmed=true;}
    }
    log('업데이트 중단: '+reason);
  }finally {
    try{release?.();}catch{reason='UPGRADE_LOCK_RELEASE_UNCONFIRMED';report.status='blocked';}
    Object.assign(report,{stage,...(reason?{reason}:{}),...(stopped?{previousReceiverStopped:true}:{})});
    try {
      const results=join(root,'upgrade-results');directory(results,{create:true});
      writeNew(join(results,runId+'.json'),JSON.stringify(report,null,2)+'\n');
    }catch{log('UPGRADE_RESULT_WRITE_FAILED');}
  }
  return report;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const args=process.argv.slice(2);
  if(args.length!==2||args[0]!=='--bundle-root'){console.error('UPGRADE_ARGUMENTS_INVALID');process.exitCode=2;}
  else{const result=await upgradeStation({bundleRoot:args[1]});console.log(JSON.stringify(result));process.exitCode=result.status==='blocked'?1:0;}
}
