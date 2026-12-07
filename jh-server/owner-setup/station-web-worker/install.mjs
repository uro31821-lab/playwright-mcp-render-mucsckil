import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {appendFileSync,closeSync,copyFileSync,existsSync,fsyncSync,lstatSync,mkdirSync,openSync,readFileSync,realpathSync,renameSync,unlinkSync,writeFileSync,constants} from 'node:fs';
import {basename,dirname,isAbsolute,join,resolve} from 'node:path';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {setTimeout as pause} from 'node:timers/promises';

export const TASK_NAME='JHStation-PublicWeb';
export const REQUIRED_PAYLOAD=Object.freeze([
  'station-web-worker/install.mjs','station-web-worker/worker.mjs','station-web-worker/local.mjs',
  'station-web-worker/browser.mjs','station-web-worker/setup-client.mjs','station-web/contract.mjs',
  'notebooklm-worker/local.mjs','notebooklm-worker/session.mjs',
]);
const ORIGIN='https://jh-secure-bridge-fix4.onrender.com';
const TASK_NAMESPACE='http://schemas.microsoft.com/windows/2004/02/mit/task';
const sidPattern=/^S-1-(?:\d+-){1,14}\d+$/;
const validTaskName=name=>name===TASK_NAME||/^JHStation-CI-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u.test(name);
const accountNameValid=value=>typeof value==='string'&&value.length>0&&value.length<=256&&value.trim()===value&&!/[\u0000-\u001f\u007f]/u.test(value);
const accountFold=value=>value.replace(/[A-Z]/gu,letter=>letter.toLowerCase());
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const hex=/^[a-f0-9]{64}$/;
const fixedProgress=Object.freeze({
  connection_retry:'서버 연결을 다시 확인합니다. 이미 접수한 요청을 그대로 이어갑니다.',
  owner_confirmation:'브라우저에서 등록된 Google 계정으로 로그인하고 이 PC 연결을 승인해 주세요. 설치 창은 그대로 두세요.',
  owner_registered:'소유자 확인과 병원 PC 등록이 완료됐습니다. 연결 검사를 이어갑니다.',
  verification_start:'이 PC에서 실제 웹 페이지를 읽고 서버 결과 회수를 확인합니다.',
  verification_complete:'PC 웹 읽기와 서버 결과 회수를 확인했습니다. 자동 시작을 등록합니다.',
});
const knownWorkerReasons=new Set([
  'setup_unauthorized','setup_unavailable','invalid_setup_request','registration_conflict','setup_conflict',
  'setup_capacity_reached','setup_response_unavailable','setup_transport_unavailable','setup_browser_unavailable',
  'setup_state_unavailable','setup_cancelled','setup_expired','setup_verification_failed','setup_verification_unconfirmed',
  'setup_verification_busy','setup_verification_timeout','invalid_verification_request','verification_unavailable',
  'credential_unavailable','credential_origin_mismatch','credential_protection_unavailable','unsafe_worker_state',
  'invalid_settings','invalid_station_origin','invalid_worker_identity','worker_already_running','worker_recovery_required',
  'server_unauthorized','worker_not_registered','outbox_unavailable','playwright_unavailable','node_version_unsupported',
  'server_not_ready','receipt_conflict','receipt_evidence_unverified','completion_unconfirmed','verification_incomplete',
  'web_authentication_required','web_challenge_required','web_page_unavailable','web_result_unverified',
  'web_navigation_blocked','web_dns_unavailable','web_private_address','web_timeout','web_cancelled',
  'browser_unavailable','browser_policy_unavailable','execution_interrupted','duplicate_job','invalid_job',
  'worker_response_unavailable','execution_failed','job_expired',
]);
const fail=reason=>{throw Error(reason);};
const sha256=value=>createHash('sha256').update(value).digest('hex');
const stat=path=>lstatSync(path,{throwIfNoEntry:false});
function normalDirectory(path,{create=false}={}) {
  if(create)mkdirSync(path,{recursive:true,mode:0o700});
  const entry=stat(path);
  if(!entry?.isDirectory()||entry.isSymbolicLink()||realpathSync(path)!==resolve(path))fail('UNSAFE_DIRECTORY');
}
function normalFile(path,max=1024*1024) {
  const entry=stat(path);
  if(!entry?.isFile()||entry.isSymbolicLink()||entry.nlink!==1||entry.size>max)fail('UNSAFE_FILE');
  return entry;
}
function writeNew(path,value) {
  let descriptor;
  try{descriptor=openSync(path,'wx',0o600);writeFileSync(descriptor,value);fsyncSync(descriptor);}
  finally{if(descriptor!=null)closeSync(descriptor);}
}
function alive(pid) {try{process.kill(pid,0);return true;}catch(error){if(error.code==='ESRCH')return false;throw error;}}
function installationLock(directory) {
  const file=join(directory,'public-web-install.lock'),guard=join(directory,'public-web-install-recovery.lock');
  const nonce=randomBytes(16).toString('hex');let descriptor;
  try{descriptor=openSync(guard,'wx',0o600);}catch{fail('INSTALLATION_ALREADY_RUNNING');}
  try {
    if(existsSync(file)) {
      normalFile(file,1024);let previous;
      try{previous=JSON.parse(readFileSync(file,'utf8'));}catch{fail('INSTALLATION_LOCK_UNVERIFIED');}
      if(!Number.isSafeInteger(previous.pid)||previous.pid<1||alive(previous.pid))fail('INSTALLATION_ALREADY_RUNNING');
      unlinkSync(file);
    }
    writeNew(file,JSON.stringify({pid:process.pid,nonce}));
  } finally{closeSync(descriptor);unlinkSync(guard);}
  return ()=>{
    normalFile(file,1024);const current=JSON.parse(readFileSync(file,'utf8'));
    if(current.pid===process.pid&&current.nonce===nonce)unlinkSync(file);
  };
}
export function decodeNative(value) {
  if(typeof value==='string')return value.replace(/^\uFEFF/u,'');
  const buffer=Buffer.from(value??'');
  return (buffer.subarray(0,2).equals(Buffer.from([0xff,0xfe]))||buffer[1]===0?buffer.toString('utf16le'):buffer.toString('utf8')).replace(/^\uFEFF/u,'');
}
export function runNative(executable,args,{timeoutMs=15000,input,signal,maxBytes=512*1024}={}) {
  return new Promise((accept,reject)=>{
    const child=spawn(executable,args,{shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']});
    let bytes=0,finished=false;const output=[],errors=[];
    const stop=reason=>{if(finished)return;finished=true;child.kill();clearTimeout(timer);signal?.removeEventListener('abort',abort);reject(Error(reason));};
    const abort=()=>stop('INSTALLATION_CANCELLED');
    const timer=setTimeout(()=>stop('NATIVE_COMMAND_TIMEOUT'),timeoutMs);
    for(const [stream,chunks]of [[child.stdout,output],[child.stderr,errors]])stream.on('data',chunk=>{
      bytes+=chunk.length;if(bytes>maxBytes)return stop('NATIVE_RESPONSE_TOO_LARGE');chunks.push(chunk);
    });
    child.once('error',()=>stop('NATIVE_COMMAND_UNAVAILABLE'));
    child.once('close',status=>{if(finished)return;finished=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);
      accept({status,stdout:decodeNative(Buffer.concat(output)),stderr:decodeNative(Buffer.concat(errors))});});
    child.stdin.on('error',()=>{});
    signal?.addEventListener('abort',abort,{once:true});
    if(signal?.aborted)abort();else child.stdin.end(input);
  });
}
function decodeEntity(text) {
  const named={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"};
  if(/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-f]+;)/iu.test(text))fail('TASK_XML_INVALID');
  return text.replace(/&([a-z]+|#\d+|#x[0-9a-f]+);/giu,(_whole,key)=>{
    if(Object.hasOwn(named,key))return named[key];
    const number=key.startsWith('#x')?parseInt(key.slice(2),16):parseInt(key.slice(1),10);
    if(!Number.isSafeInteger(number)||number<32||number>0x10ffff||(number>=0xd800&&number<=0xdfff))fail('TASK_XML_INVALID');
    return String.fromCodePoint(number);
  });
}
// Small data-only XML reader. No DTD, entity declaration, scripts, CDATA or
// namespaces that could reinterpret a task action are accepted.
export function parseTaskXml(raw) {
  const source=decodeNative(raw);
  if(source.length>128*1024||/<!|\u0000/u.test(source))fail('TASK_XML_INVALID');
  const body=source.replace(/^\s*<\?xml[^?]*\?>/u,'');
  const tokens=body.match(/<[^>]*>|[^<]+/gu)??[];
  if(tokens.join('')!==body)fail('TASK_XML_INVALID');
  const document={name:'#document',children:[],text:'',attributes:{}};const stack=[document];
  for(const token of tokens) {
    if(!token.startsWith('<')){stack.at(-1).text+=decodeEntity(token);continue;}
    const closing=/^<\/([A-Za-z][\w.-]*)\s*>$/u.exec(token);
    if(closing){if(stack.length<2||stack.pop().name!==closing[1])fail('TASK_XML_INVALID');continue;}
    const opening=/^<([A-Za-z][\w.-]*)([\s\S]*?)(\/?)>$/u.exec(token);if(!opening)fail('TASK_XML_INVALID');
    const node={name:opening[1],attributes:{},children:[],text:''};let attrs=opening[2];
    while(attrs.trim()) {
      const attribute=/^\s+([A-Za-z][\w.-]*)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/u.exec(attrs);
      if(!attribute||Object.hasOwn(node.attributes,attribute[1]))fail('TASK_XML_INVALID');
      node.attributes[attribute[1]]=decodeEntity(attribute[2]??attribute[3]);attrs=attrs.slice(attribute[0].length);
    }
    stack.at(-1).children.push(node);if(stack.length>24)fail('TASK_XML_INVALID');
    if(opening[3]!=='/')stack.push(node);
  }
  if(stack.length!==1||document.children.length!==1||document.text.trim())fail('TASK_XML_INVALID');
  const root=document.children[0];
  if(root.name!=='Task'||root.attributes.xmlns!==TASK_NAMESPACE)fail('TASK_XML_INVALID');
  return root;
}
function one(parent,name) {const found=parent.children.filter(child=>child.name===name);if(found.length!==1)fail('TASK_XML_INVALID');return found[0];}
function scalar(parent,name) {const node=one(parent,name);if(node.children.length||Object.keys(node.attributes).length)fail('TASK_XML_INVALID');return node.text.trim();}
// Task Scheduler omits values equal to its documented defaults on export.
// Missing only: duplicates, empty values and explicit alternatives stay invalid.
// https://learn.microsoft.com/windows/win32/taskschd/security-contexts-for-running-tasks
// https://learn.microsoft.com/windows/win32/taskschd/task-scheduler-schema
function defaultedScalar(parent,name,fallback) {
  return parent.children.some(child=>child.name===name)?scalar(parent,name):fallback;
}
function onlyChildren(parent,names) {if(parent.text.trim()||parent.children.some(child=>!names.includes(child.name)))fail('TASK_XML_INVALID');}
export function assertTaskMatches(xml,expected) {
  const task=parseTaskXml(xml),principals=one(task,'Principals');onlyChildren(principals,['Principal']);
  const principal=one(principals,'Principal'),actions=one(task,'Actions');onlyChildren(actions,['Exec']);
  onlyChildren(principal,['UserId','LogonType','RunLevel']);
  const action=one(actions,'Exec');onlyChildren(action,['Command','Arguments','WorkingDirectory']);
  const triggers=one(task,'Triggers');onlyChildren(triggers,['LogonTrigger']);
  const trigger=one(triggers,'LogonTrigger');
  const settings=one(task,'Settings');
  const triggerOwner=scalar(trigger,'UserId');
  // Windows exports this trigger as the current account name, even when the
  // submitted XML used its SID. Only that OS-observed account is equivalent;
  // ASCII case is insignificant, while Unicode code points remain exact.
  const triggerMatches=triggerOwner===expected.sid||(accountNameValid(expected.accountName)&&accountFold(triggerOwner)===accountFold(expected.accountName));
  if(scalar(principal,'UserId')!==expected.sid||scalar(principal,'LogonType')!=='InteractiveToken'||defaultedScalar(principal,'RunLevel','LeastPrivilege')!=='LeastPrivilege')fail('EXISTING_TASK_OWNER_MISMATCH');
  if(!principal.attributes.id||actions.attributes.Context!==principal.attributes.id||
     scalar(action,'Command')!==expected.nodePath||scalar(action,'Arguments')!==expected.arguments||scalar(action,'WorkingDirectory')!==expected.runtimeDirectory||
     !triggerMatches||defaultedScalar(trigger,'Enabled','true')!=='true'||
     defaultedScalar(settings,'MultipleInstancesPolicy','IgnoreNew')!=='IgnoreNew'||defaultedScalar(settings,'Enabled','true')!=='true'||scalar(settings,'ExecutionTimeLimit')!=='PT0S')fail('EXISTING_TASK_CONFIGURATION_MISMATCH');
  return true;
}
const xmlEscape=value=>String(value).replace(/[&<>"']/gu,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[ch]));
export function taskXml(expected,name=TASK_NAME) {
  if(!validTaskName(name))fail('TASK_CONFIGURATION_INVALID');
  if(!sidPattern.test(expected.sid)||[expected.nodePath,expected.arguments,expected.runtimeDirectory].some(value=>typeof value!=='string'||/[\u0000-\u001f]/u.test(value)))fail('TASK_CONFIGURATION_INVALID');
  return '<?xml version="1.0" encoding="UTF-16"?>\r\n'+
    `<Task version="1.2" xmlns="${TASK_NAMESPACE}"><RegistrationInfo><Description>JH Station public anonymous read-only web receiver.</Description><URI>\\${name}</URI></RegistrationInfo>`+
    `<Triggers><LogonTrigger><Enabled>true</Enabled><UserId>${xmlEscape(expected.sid)}</UserId></LogonTrigger></Triggers>`+
    `<Principals><Principal id="Author"><UserId>${xmlEscape(expected.sid)}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>`+
    '<Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries><AllowHardTerminate>false</AllowHardTerminate><StartWhenAvailable>true</StartWhenAvailable><RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable><Enabled>true</Enabled><Hidden>false</Hidden><WakeToRun>false</WakeToRun><ExecutionTimeLimit>PT0S</ExecutionTimeLimit></Settings>'+
    `<Actions Context="Author"><Exec><Command>${xmlEscape(expected.nodePath)}</Command><Arguments>${xmlEscape(expected.arguments)}</Arguments><WorkingDirectory>${xmlEscape(expected.runtimeDirectory)}</WorkingDirectory></Exec></Actions></Task>\r\n`;
}
function csvRows(raw) {
  return decodeNative(raw).trim().split(/\r?\n/u).filter(Boolean).map(line=>{
    const fields=[];let current='',quoted=false;
    for(let i=0;i<line.length;i++){
      const ch=line[i];if(ch==='"'){if(quoted&&line[i+1]==='"'){current+='"';i++;}else quoted=!quoted;}
      else if(ch===','&&!quoted){fields.push(current);current='';}else current+=ch;
    }
    if(quoted)fail('NATIVE_RESPONSE_INVALID');fields.push(current);return fields;
  });
}
export async function readWindowsIdentity({environment=process.env,native=runNative}={}) {
  if(!environment.SystemRoot)fail('CURRENT_USER_SID_UNAVAILABLE');
  const powershell=join(environment.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const command='$ErrorActionPreference="Stop"; [Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false); $identity=[Security.Principal.WindowsIdentity]::GetCurrent(); try { [Console]::Write((@{sid=$identity.User.Value;accountName=$identity.Name}|ConvertTo-Json -Compress)) } finally { $identity.Dispose() }';
  const response=await native(powershell,['-NoProfile','-NonInteractive','-Command',command],{timeoutMs:15000});
  const text=decodeNative(response.stdout);let identity;
  try{if(response.status!==0||text.length>4096)fail('CURRENT_USER_SID_UNAVAILABLE');identity=JSON.parse(text);}catch{fail('CURRENT_USER_SID_UNAVAILABLE');}
  if(!identity||Object.keys(identity).some(key=>!['sid','accountName'].includes(key))||!sidPattern.test(identity.sid)||!accountNameValid(identity.accountName))fail('CURRENT_USER_SID_UNAVAILABLE');
  return {sid:identity.sid,accountName:identity.accountName};
}
export async function readTaskXml(name=TASK_NAME,{environment=process.env,native=runNative}={}) {
  if(!validTaskName(name)||!environment.SystemRoot)fail('TASK_CONFIGURATION_INVALID');
  const powershell=join(environment.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  // Native schtasks output uses a console code page and can lose Korean paths.
  // Read the existing Task.Xml BSTR through the OS COM API and write UTF-8.
  // This fixed query never evaluates a .ps1 file or changes execution policy.
  const command='$ErrorActionPreference="Stop"; [Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false); $taskName=[Console]::In.ReadToEnd(); if($taskName -cnotmatch "\\AJHStation-(?:PublicWeb|CI-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\\z") { exit 2 }; $service=New-Object -ComObject Schedule.Service; try { $service.Connect(); $task=$service.GetFolder("\\").GetTask($taskName); [Console]::Write($task.Xml) } finally { if($null -ne $task) { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($task) }; [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($service) }';
  const response=await native(powershell,['-NoProfile','-NonInteractive','-Command',command],{timeoutMs:15000,input:name});
  const xml=decodeNative(response.stdout);
  if(response.status!==0||!xml.trim()||xml.length>128*1024)fail('TASK_QUERY_UNAVAILABLE');
  return xml;
}
async function queryTask(native,taskExecutable,environment) {
  const query=await native(taskExecutable,['/Query','/TN',TASK_NAME,'/XML'],{timeoutMs:15000});
  if(query.status===0)return readTaskXml(TASK_NAME,{environment,native});
  const list=await native(taskExecutable,['/Query','/FO','CSV','/NH'],{timeoutMs:15000});
  if(list.status!==0||csvRows(list.stdout).some(row=>row[0].replace(/^\\/u,'')===TASK_NAME))fail('TASK_QUERY_UNAVAILABLE');
  return null;
}
export function validatePayload(bundleRoot) {
  normalDirectory(bundleRoot);const dataDirectory=join(bundleRoot,'data');
  const manifestFile=join(dataDirectory,'payload-manifest.json');
  if(!existsSync(manifestFile))fail('PACKAGE_MANIFEST_MISSING');
  normalDirectory(dataDirectory);normalFile(manifestFile,65536);let manifest;
  const bytes=readFileSync(manifestFile);
  try{manifest=JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/u,''));}catch{fail('PACKAGE_MANIFEST_INVALID');}
  if(manifest?.version!==1||!Array.isArray(manifest.files)||manifest.files.length<8||manifest.files.length>32||Object.keys(manifest).some(key=>!['version','files'].includes(key)))fail('PACKAGE_MANIFEST_INVALID');
  const seen=new Set();
  for(const item of manifest.files) {
    if(!item||Object.keys(item).some(key=>!['path','sha256'].includes(key))||typeof item.path!=='string'||
       !/^(?:station-web-worker|station-web|notebooklm-worker)\/[A-Za-z0-9_.-]+\.(?:mjs|json)$/u.test(item.path)||seen.has(item.path)||!hex.test(item.sha256))fail('PACKAGE_PATH_INVALID');
    seen.add(item.path);const source=join(dataDirectory,item.path);normalDirectory(dirname(source));
    if(!existsSync(source))fail('PACKAGE_FILE_MISSING');normalFile(source,2*1024*1024);
    if(sha256(readFileSync(source))!==item.sha256)fail('PACKAGE_HASH_MISMATCH');
  }
  if(REQUIRED_PAYLOAD.some(file=>!seen.has(file)))fail('PACKAGE_FILE_MISSING');
  return {manifest,dataDirectory,candidateId:sha256(bytes).slice(0,16)};
}
function hasPlaywright(directory) {
  try{normalDirectory(directory);const module=createRequire(join(directory,'package.json'))('playwright');return typeof module.chromium?.launch==='function';}catch{return false;}
}
async function chooseFolder({environment,native}) {
  const powershell=join(environment.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  // A single OS folder picker, not an installer script or execution-policy change.
  const command='Add-Type -AssemblyName System.Windows.Forms; $picker=New-Object System.Windows.Forms.FolderBrowserDialog; $picker.Description="Select the existing JH-STATION folder containing Playwright. No program will be installed."; $picker.ShowNewFolderButton=$false; try { if($picker.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false); [Console]::Write($picker.SelectedPath) } else { exit 2 } } finally { $picker.Dispose() }';
  const reply=await native(powershell,['-NoProfile','-STA','-Command',command],{timeoutMs:300000});
  if(reply.status!==0)fail('EXISTING_STATION_FOLDER_REQUIRED');
  return decodeNative(reply.stdout).trim();
}
function browserChannel(environment) {
  const roots=[environment.ProgramFiles,environment.LOCALAPPDATA,environment['ProgramFiles(x86)']].filter(Boolean);
  for(const [channel,path]of [['chrome',['Google','Chrome','Application','chrome.exe']],['msedge',['Microsoft','Edge','Application','msedge.exe']]]){
    if(roots.some(root=>stat(join(root,...path))?.isFile()))return channel;
  }
  fail('EXISTING_CHROME_OR_EDGE_NOT_FOUND');
}
export function runWorker({nodePath,workerPath,command,configPath,report=()=>{},signal}) {
  return new Promise((accept,reject)=>{
    const child=spawn(nodePath,[workerPath,command,configPath],{shell:false,windowsHide:true,stdio:['ignore','pipe','pipe']});
    let total=0,pending='',errorPending='',last,done=false;
    const timeout=setTimeout(()=>stop('WORKER_TIMEOUT'),command==='--setup'?900000:45000);
    function stop(reason){if(done)return;done=true;child.kill();clearTimeout(timeout);signal?.removeEventListener('abort',cancel);reject(Error(reason));}
    const cancel=()=>stop('INSTALLATION_CANCELLED');
    function line(value){let event;try{event=JSON.parse(value);}catch{return;}
      if(event?.type==='progress'){const message=fixedProgress[event.code];if(message)report(message);}
      else last=event;
    }
    function data(chunk,isError){total+=chunk.length;if(total>1024*1024)return stop('WORKER_RESPONSE_TOO_LARGE');
      if(isError){errorPending+=chunk.toString('utf8');if(errorPending.length>16384)errorPending=errorPending.slice(-16384);return;}
      pending+=chunk.toString('utf8');if(pending.length>65536)return stop('WORKER_RESPONSE_TOO_LARGE');
      let end;while((end=pending.indexOf('\n'))>=0){line(pending.slice(0,end));pending=pending.slice(end+1);}
    }
    child.stdout.on('data',chunk=>data(chunk,false));child.stderr.on('data',chunk=>data(chunk,true));
    child.once('error',()=>stop('WORKER_START_FAILED'));
    child.once('close',code=>{if(done)return;done=true;clearTimeout(timeout);signal?.removeEventListener('abort',cancel);
      try {
        if(pending.trim())line(pending);
        if(code!==0) {
          let diagnosis;try{diagnosis=JSON.parse(errorPending.trim().split(/\r?\n/u).at(-1)??'');}catch{}
          if(diagnosis?.status==='worker_unavailable'&&knownWorkerReasons.has(diagnosis.reason))report('연결 중단: '+diagnosis.reason);
          reject(Error(command==='--setup'?'SETUP_OR_VERIFICATION_BLOCKED':'LOCAL_CONFIGURATION_BLOCKED'));return;
        }
        if(!last||typeof last!=='object'){reject(Error('WORKER_RESPONSE_UNAVAILABLE'));return;}accept(last);
      }catch{reject(Error('WORKER_RESPONSE_UNAVAILABLE'));}
    });
    signal?.addEventListener('abort',cancel,{once:true});if(signal?.aborted)cancel();
  });
}
async function existingEvidence({runtimeDirectory,configPath}) {
  const local=await import(pathToFileURL(join(runtimeDirectory,'station-web-worker','local.mjs')).href);
  const contract=await import(pathToFileURL(join(runtimeDirectory,'station-web','contract.mjs')).href);
  const settings=local.localSettings(configPath),token=local.credential(settings),journal=local.openSetupJournal(settings,token);
  try {
    const record=journal.read().verification,task={kind:'read',urls:['https://www.google.com/']};
    if(!uuid.test(record?.jobId)||record.taskDigest!==contract.taskDigest(task)||!Number.isSafeInteger(record.completedAt)||
       !contract.validResult(record.result,{task,taskDigest:record.taskDigest,claimedAt:record.claimedAt,expiresAt:record.expiresAt},settings.worker))fail('EXISTING_VERIFICATION_UNAVAILABLE');
    return {worker:settings.worker,verification:{status:'verified',jobId:record.jobId,taskDigest:record.taskDigest,verifiedAt:record.completedAt,
      source:'retained_local_web_receipt',chatgptConversationVerified:false}};
  }finally{journal.close();}
}
async function receiverAlive({stateDirectory,nodePath,environment,native}) {
  const file=join(stateDirectory,'station-web-worker','receiver.lock');if(!existsSync(file))return false;
  normalFile(file,1024);let lock;try{lock=JSON.parse(readFileSync(file,'utf8'));}catch{return false;}
  if(!Number.isSafeInteger(lock.pid)||lock.pid<1||typeof lock.nonce!=='string'||!alive(lock.pid))return false;
  const reply=await native(join(environment.SystemRoot,'System32','tasklist.exe'),['/FI',`PID eq ${lock.pid}`,'/FO','CSV','/NH'],{timeoutMs:10000});
  if(reply.status!==0)return false;
  return csvRows(reply.stdout).some(row=>row[0].toLowerCase()===basename(nodePath).toLowerCase()&&row[1]===String(lock.pid));
}
const sameWorker=(a,b)=>!!a&&!!b&&a.workerId===b.workerId&&a.hostname===b.hostname&&a.adapter===b.adapter;
function goodVerification(value,worker) {return value?.status==='verified'&&uuid.test(value.jobId)&&hex.test(value.taskDigest)&&sameWorker(value.worker??worker,worker)&&value.chatgptConversationVerified===false;}

export async function runInstaller({bundleRoot,remove=false,launchId=randomUUID()},deps={}) {
  const environment=deps.environment??process.env,platform=deps.platform??process.platform,nodePath=deps.nodePath??process.execPath;
  const native=deps.native??runNative,worker=deps.worker??runWorker,delay=deps.delay??pause,clock=deps.clock??Date.now;
  const inspectReceiver=deps.receiverAlive??receiverAlive,inspectEvidence=deps.existingEvidence??existingEvidence;
  const signal=deps.signal,log=deps.log??(value=>console.log(value));
  const runId=/^[A-Za-z0-9_-]{12,96}$/u.test(launchId)?launchId:randomUUID();
  const bundlePath=resolve(bundleRoot??'.'),stationState=environment.LOCALAPPDATA?resolve(environment.LOCALAPPDATA,'JHStation'):null;
  let resultPath=join(bundlePath,'RESULT.txt'),logPath,release,stage='package_check',exitCode=1,status='blocked',reason;
  const lines=[`JH Station launch: ${runId}`];
  const report=text=>{const line=new Date(clock()).toISOString()+' '+text;lines.push(line);log(line);if(logPath)appendFileSync(logPath,line+'\r\n','utf8');};
  try {
    if(platform!=='win32'||!stationState||!environment.SystemRoot||!isAbsolute(nodePath))fail('WINDOWS_NODE_REQUIRED');
    const [major,minor]=process.versions.node.split('.').map(Number);if(major<22||(major===22&&minor<13))fail('NODE_22_13_OR_LATER_REQUIRED');
    normalDirectory(bundlePath);normalDirectory(stationState,{create:true});release=installationLock(stationState);
    const logs=join(bundlePath,'logs');normalDirectory(logs,{create:true});logPath=join(logs,runId+'.log');writeNew(logPath,'');
    if(existsSync(resultPath)){normalFile(resultPath,128*1024);const archive=join(logs,'previous-'+runId+'-RESULT.txt');copyFileSync(resultPath,archive,constants.COPYFILE_EXCL);unlinkSync(resultPath);}
    report('설치를 시작합니다. 기존 프로그램 확인부터 소유자 승인과 실제 웹 작업 검사까지 한 번에 진행합니다.');
    const payload=validatePayload(bundlePath);report('확인 완료: 전달 파일 SHA-256과 상대 경로');
    normalFile(nodePath,128*1024*1024);
    const configurationFile=join(stationState,'station-web-config.json');
    const runtimeDirectory=join(stationState,'public-web-runtime',payload.candidateId);
    const workerPath=join(runtimeDirectory,'station-web-worker','worker.mjs');
    const taskExecutable=join(environment.SystemRoot,'System32','schtasks.exe');
    const {sid,accountName}=await readWindowsIdentity({environment,native});
    const expected={sid,accountName,nodePath,runtimeDirectory,arguments:`"${workerPath}" --watch "${configurationFile}"`};
    const present=await queryTask(native,taskExecutable,environment);
    if(present)assertTaskMatches(present,expected);
    if(remove) {
      stage='same_user_remove';
      if(present) {
        const removed=await native(taskExecutable,['/Delete','/TN',TASK_NAME,'/F'],{timeoutMs:15000});
        if(removed.status!==0)fail('TASK_REMOVE_FAILED');
        report('같은 사용자의 확인된 자동 시작 등록을 제거했습니다. 진행 중인 작업을 강제 종료하지 않았습니다.');
      }else report('자동 시작 등록이 이미 없습니다.');
      status='removed';exitCode=0;
    }else {
      stage='existing_runtime';
      normalDirectory(runtimeDirectory,{create:true});
      for(const item of payload.manifest.files) {
        const destination=join(runtimeDirectory,item.path);normalDirectory(dirname(destination),{create:true});
        if(existsSync(destination)){normalFile(destination,2*1024*1024);if(sha256(readFileSync(destination))!==item.sha256)fail('EXISTING_CANDIDATE_MISMATCH');}
        else copyFileSync(join(payload.dataDirectory,item.path),destination,constants.COPYFILE_EXCL);
      }
      report('확인 완료: 기존 설치와 분리된 실행 파일 준비');
      if(!existsSync(configurationFile)) {
        const checkPlaywright=deps.hasPlaywright??hasPlaywright;
        const candidates=[stationState,environment.USERPROFILE&&join(environment.USERPROFILE,'JH-STATION'),'C:\\JH-STATION','C:\\JHStation'].filter(Boolean);
        let playwrightRoot=candidates.find(candidate=>checkPlaywright(candidate));
        if(!playwrightRoot){playwrightRoot=await(deps.chooseFolder??chooseFolder)({environment,native});if(!isAbsolute(playwrightRoot)||!checkPlaywright(playwrightRoot))fail('PLAYWRIGHT_NOT_FOUND_IN_SELECTED_FOLDER');}
        const configuration={stationOrigin:ORIGIN,stateDirectory:stationState,playwrightRoot,browserChannel:browserChannel(environment),headless:true};
        writeNew(configurationFile,JSON.stringify(configuration,null,2)+'\n');
      }
      normalFile(configurationFile,16384);
      let configuration;try{configuration=JSON.parse(readFileSync(configurationFile,'utf8').replace(/^\uFEFF/u,''));}catch{fail('LOCAL_CONFIGURATION_BLOCKED');}
      if(configuration.stationOrigin!==ORIGIN||configuration.stateDirectory!==stationState)fail('EXISTING_CONFIGURATION_MISMATCH');
      stage='local_configuration';
      const invoke=command=>worker({nodePath,workerPath,command,configPath:configurationFile,report,signal});
      const check=await invoke('--check');
      if(check?.status!=='local_configuration_verified'||!check.browserBinaryPresent||!uuid.test(check.worker?.workerId))fail('LOCAL_CONFIGURATION_BLOCKED');
      report('확인 완료: 기존 Node, Playwright, 브라우저 파일');
      if(present) {
        stage='existing_installation_reuse';
        const evidence=await inspectEvidence({runtimeDirectory,configPath:configurationFile});
        if(!sameWorker(evidence.worker,check.worker)||!goodVerification(evidence.verification,check.worker))fail('EXISTING_VERIFICATION_UNAVAILABLE');
        const probe=await invoke('--probe');
        if(probe?.status!=='server_authenticated'||!sameWorker(probe.worker,check.worker))fail('EXISTING_REGISTRATION_UNVERIFIED');
        report('확인 완료: 기존 등록과 암호화된 실제 웹 검사 영수증. 진행 중인 수신기를 그대로 사용합니다.');
      }else {
        stage='owner_registration_and_verification';
        const setup=await invoke('--setup');
        if(setup?.status!=='setup_complete'||!sameWorker(setup.worker,check.worker)||!goodVerification(setup.verification,check.worker))fail('SETUP_OR_VERIFICATION_BLOCKED');
        report('확인 완료: 소유자 등록, 실제 PC 웹 읽기, 서버 결과 회수');
        stage='same_user_autostart';
        const xml=taskXml(expected);assertTaskMatches(xml,expected);
        const xmlFile=join(stationState,'public-web-task-'+runId+'.xml');
        try {
          writeNew(xmlFile,Buffer.concat([Buffer.from([0xff,0xfe]),Buffer.from(xml,'utf16le')]));
          // No /F: if another process registered this name, do not overwrite it.
          const created=await native(taskExecutable,['/Create','/TN',TASK_NAME,'/XML',xmlFile],{timeoutMs:15000});
          if(created.status!==0)fail('TASK_REGISTRATION_BLOCKED');
        }finally{if(existsSync(xmlFile))unlinkSync(xmlFile);}
        const registered=await queryTask(native,taskExecutable,environment);if(!registered)fail('TASK_REGISTRATION_UNCONFIRMED');assertTaskMatches(registered,expected);
        report('확인 완료: 현재 사용자 로그인 시 실행되는 자동 시작 등록');
      }
      stage='receiver_start';
      if(!await inspectReceiver({stateDirectory:stationState,nodePath,environment,native})) {
        const started=await native(taskExecutable,['/Run','/TN',TASK_NAME],{timeoutMs:15000});
        if(started.status!==0)fail('RECEIVER_START_BLOCKED');
      }
      let running=false;
      for(let attempt=0;attempt<12;attempt++){
        if(signal?.aborted)fail('INSTALLATION_CANCELLED');
        if(await inspectReceiver({stateDirectory:stationState,nodePath,environment,native})){running=true;break;}
        await delay(500);
      }
      if(!running)fail('RECEIVER_START_NOT_CONFIRMED');
      report('설치 완료: 이 Windows 사용자가 로그인한 동안 수신기가 웹 작업을 받을 준비가 됐습니다.');
      report('설치 검사는 PC와 서버 왕복을 확인했습니다. 휴대폰 ChatGPT 대화 내 작업 완료 확인은 별도입니다.');
      status=present?'reused':'installed';exitCode=0;
    }
  }catch(error) {
    reason=/^[A-Z][A-Z0-9_]{1,95}$/u.test(error?.message??'')?error.message:'INSTALLATION_BLOCKED';
    try{report(`BLOCKED at ${stage}: ${reason}`);}catch{log('BLOCKED: '+reason);}
  }finally {
    try{release?.();}catch{
      reason='INSTALLATION_LOCK_RELEASE_UNCONFIRMED';status='blocked';exitCode=1;
      try{report('BLOCKED: '+reason);}catch{log('BLOCKED: '+reason);}
    }
    lines.push('State: '+status,'Exit code: '+exitCode);
    const fallback=stationState?join(stationState,'delivery-results',runId,'RESULT.txt'):null;
    if(!release)resultPath=fallback??resultPath;
    let saved=false;
    for(const candidate of [...new Set([resultPath,fallback].filter(Boolean))]) {
      try{normalDirectory(dirname(candidate),{create:true});writeNew(candidate,'\uFEFF'+lines.join('\r\n')+'\r\n');resultPath=candidate;saved=true;break;}catch{}
    }
    if(saved)log('Result: '+resultPath);else log('RESULT_WRITE_FAILED');
  }
  return {exitCode,status,...(reason?{reason}:{}),resultPath,stage};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const controller=new AbortController();for(const event of ['SIGINT','SIGTERM'])process.once(event,()=>controller.abort());
  const args=process.argv.slice(2);let bundleRoot,launchId,remove=false,invalid=false;
  for(let i=0;i<args.length;i++) {
    if(args[i]==='--bundle-root')bundleRoot=args[++i];
    else if(args[i]==='--launch-id')launchId=args[++i];
    else if(['--remove','-Remove'].includes(args[i]))remove=true;
    else invalid=true;
  }
  if(invalid||!bundleRoot){console.error('INSTALLER_ARGUMENTS_INVALID');process.exitCode=2;}
  else {const result=await runInstaller({bundleRoot,launchId,remove},{signal:controller.signal});process.exitCode=result.exitCode;}
}
