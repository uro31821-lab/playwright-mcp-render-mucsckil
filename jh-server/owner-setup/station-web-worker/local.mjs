import {createCipheriv,createDecipheriv,createHmac,randomBytes,randomUUID} from 'node:crypto';
import {closeSync,existsSync,fsyncSync,lstatSync,mkdirSync,openSync,readFileSync,readdirSync,realpathSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {isAbsolute,join,resolve} from 'node:path';
import {hostname} from 'node:os';
import {credential,digest,reserve} from '../notebooklm-worker/local.mjs';
import {workerInfo} from '../station-web/contract.mjs';

export {credential,digest,reserve};
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const fail=reason=>{throw Error(reason);};
const privateMode=stat=>process.platform==='win32'||!(stat.mode&0o077);

export function privateDirectory(path) {
  mkdirSync(path,{recursive:true,mode:0o700});
  const stat=lstatSync(path);
  if(!stat.isDirectory()||realpathSync(path)!==path||!privateMode(stat))fail('unsafe_worker_state');
}
function checkedFile(path,max=32768) {
  const stat=lstatSync(path,{throwIfNoEntry:false});
  if(!stat?.isFile()||stat.nlink!==1||stat.size>max||!privateMode(stat))fail('unsafe_worker_state');
  return stat;
}
function writeNew(path,value) {
  let fd;
  try{fd=openSync(path,'wx',0o600);writeFileSync(fd,value);fsyncSync(fd);}
  finally{if(fd!=null)closeSync(fd);}
}
function atomicFile(path,value) {
  if(existsSync(path))checkedFile(path,512*1024);
  const temporary=path+'.'+randomBytes(12).toString('hex')+'.tmp';
  try{writeNew(temporary,value);renameSync(temporary,path);}
  finally{if(existsSync(temporary))unlinkSync(temporary);}
}
export function localSettings(file) {
  if(!isAbsolute(file)||!lstatSync(file,{throwIfNoEntry:false})?.isFile()||lstatSync(file).size>16384)fail('invalid_settings');
  let config;
  try{config=JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/u,''));}catch{fail('invalid_settings');}
  const keys=['stationOrigin','stateDirectory','browserChannel','playwrightRoot','headless'];
  if(!config||Array.isArray(config)||Object.keys(config).some(k=>!keys.includes(k))||
     typeof config.stateDirectory!=='string'||!isAbsolute(config.stateDirectory)||
     (config.playwrightRoot!=null&&(!isAbsolute(config.playwrightRoot)||!lstatSync(config.playwrightRoot,{throwIfNoEntry:false})?.isDirectory()))||
     (config.browserChannel!=null&&!['chrome','msedge'].includes(config.browserChannel))||
     (config.headless!=null&&typeof config.headless!=='boolean'))fail('invalid_settings');
  let origin;
  try{origin=new URL(config.stationOrigin);}catch{fail('invalid_station_origin');}
  if(origin.protocol!=='https:'||origin.port||origin.username||origin.password||origin.search||origin.hash||origin.pathname!=='/')fail('invalid_station_origin');
  const state=resolve(config.stateDirectory);
  privateDirectory(state);
  const dir=join(state,'station-web-worker');
  privateDirectory(dir);
  const idFile=join(dir,'worker-id.local');
  if(!existsSync(idFile)) {
    try{writeNew(idFile,randomUUID());}catch(error){if(error.code!=='EEXIST')throw error;}
  }
  checkedFile(idFile,128);
  const info=workerInfo({workerId:readFileSync(idFile,'utf8'),hostname:hostname(),adapter:'playwright-public-web-v1'});
  if(!info)fail('invalid_worker_identity');
  return {...config,stationOrigin:origin.origin,stateDirectory:state,dir,worker:info,
    browserChannel:config.browserChannel??'chrome',headless:config.headless??true};
}

// A stale lock is reclaimed only when the recorded process demonstrably no longer
// exists. A reused PID or unreadable lock stays blocked; no process is terminated.
export function acquireLock(dir,{pid=process.pid,alive=pid=>{try{process.kill(pid,0);return true;}catch(error){if(error.code==='ESRCH')return false;throw error;}}}={}) {
  const file=join(dir,'receiver.lock'),guard=join(dir,'receiver-recovery.lock'),nonce=randomBytes(16).toString('hex');
  let guardFd;
  // All contenders must hold this exclusive guard before inspecting, removing
  // or replacing the PID lock. A crash while holding the guard fails closed.
  try{guardFd=openSync(guard,'wx',0o600);}
  catch(error){if(error.code==='EEXIST')fail('worker_recovery_required');throw error;}
  try {
    if(existsSync(file)) {
      checkedFile(file,1024);
      const raw=readFileSync(file,'utf8');let old;
      try{old=JSON.parse(raw);}catch{fail('worker_already_running');}
      if(!Number.isSafeInteger(old.pid)||old.pid<1||typeof old.nonce!=='string'||alive(old.pid))fail('worker_already_running');
      unlinkSync(file);
    }
    writeNew(file,JSON.stringify({pid,nonce}));
  } finally{closeSync(guardFd);unlinkSync(guard);}
  return ()=>{
    checkedFile(file,1024);
    const current=JSON.parse(readFileSync(file,'utf8'));
    if(current.pid===pid&&current.nonce===nonce)unlinkSync(file);
  };
}

// Execution recovery retains only encrypted receipts and the minimum lease
// metadata. Queries and page text never appear in the filename or ordinary log.
export function openOutbox(settings,token,{namespace='public'}={}) {
  if(!['public','checkout'].includes(namespace))fail('outbox_unavailable');
  const dir=join(settings.dir,'outbox');privateDirectory(dir);
  const prefix=namespace==='public'?'JH public web outbox v1\0':'JH assisted checkout outbox v1\0';
  const key=createHmac('sha256',token).update(prefix+settings.stationOrigin+'\0'+settings.worker.workerId).digest();
  const path=id=>{if(!uuid.test(id))fail('invalid_job');return join(dir,id+'.local');};
  function save(record) {
    const file=path(record.jobId),bytes=Buffer.from(JSON.stringify(record));
    if(bytes.length>384*1024)fail('outbox_unavailable');
    const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
    cipher.setAAD(Buffer.from(record.jobId));
    try{atomicFile(file,Buffer.concat([iv,cipher.update(bytes),cipher.final(),cipher.getAuthTag()]));}
    finally{bytes.fill(0);}
  }
  function read(id) {
    const file=path(id);checkedFile(file,512*1024);
    const value=readFileSync(file);let plain;
    try {
      if(value.length<29)fail('outbox_unavailable');
      const cipher=createDecipheriv('aes-256-gcm',key,value.subarray(0,12));
      cipher.setAAD(Buffer.from(id));cipher.setAuthTag(value.subarray(-16));
      plain=Buffer.concat([cipher.update(value.subarray(12,-16)),cipher.final()]);
      const record=JSON.parse(plain.toString('utf8'));
      if(record?.version!==1||record.jobId!==id||!['reserved','receipt'].includes(record.phase))fail('outbox_unavailable');
      return record;
    }catch{fail('outbox_unavailable');}finally{value.fill(0);plain?.fill(0);}
  }
  function list() {
    const names=readdirSync(dir).filter(n=>n.endsWith('.local'));
    if(names.length>128)fail('outbox_unavailable');
    return names.sort().map(name=>read(name.slice(0,-6)));
  }
  function settle(id) {const file=path(id);checkedFile(file,512*1024);unlinkSync(file);}
  return {save,read,list,settle,close(){key.fill(0);}};
}

// Setup contains only enrollment/verification references and an optional public
// verification receipt. Bind it to the same local credential and machine.
export function openSetupJournal(settings,token) {
  const file=join(settings.dir,'setup.local');
  const key=createHmac('sha256',token).update('JH public web setup v1\0'+settings.stationOrigin+'\0'+settings.worker.workerId).digest();
  const aad=Buffer.from('JH-Station-setup-v1');
  function read() {
    if(!existsSync(file))return {version:1};
    checkedFile(file,256*1024);
    const value=readFileSync(file);let plain;
    try {
      if(value.length<29)fail('setup_state_unavailable');
      const decipher=createDecipheriv('aes-256-gcm',key,value.subarray(0,12));
      decipher.setAAD(aad);decipher.setAuthTag(value.subarray(-16));
      plain=Buffer.concat([decipher.update(value.subarray(12,-16)),decipher.final()]);
      const record=JSON.parse(plain.toString('utf8'));
      if(record?.version!==1||Array.isArray(record)||Object.keys(record).some(k=>!['version','enrollment','verification'].includes(k)))fail('setup_state_unavailable');
      return record;
    } catch{fail('setup_state_unavailable');}finally{value.fill(0);plain?.fill(0);}
  }
  function save(record) {
    const bytes=Buffer.from(JSON.stringify(record));
    try {
      if(record?.version!==1||bytes.length>240*1024)fail('setup_state_unavailable');
      const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(aad);
      atomicFile(file,Buffer.concat([iv,cipher.update(bytes),cipher.final(),cipher.getAuthTag()]));
    } finally{bytes.fill(0);}
  }
  return {read,save,close(){key.fill(0);}};
}
