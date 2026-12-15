import {randomBytes} from 'node:crypto';
import {closeSync,constants,fstatSync,lstatSync,openSync,readFileSync,realpathSync,unlinkSync,writeFileSync} from 'node:fs';
import {isAbsolute,join,resolve} from 'node:path';

const fail=reason=>{throw Error(reason);};
const privateMode=stat=>process.platform==='win32'||(stat.mode&0o077)===0;
const sameFile=(a,b)=>a.dev===b.dev&&a.ino===b.ino;

function directory(dir){
  try{
    const stat=typeof dir==='string'&&isAbsolute(dir)?lstatSync(dir):null;
    if(!stat?.isDirectory()||stat.isSymbolicLink()||!privateMode(stat)||realpathSync(dir)!==resolve(dir))
      fail('unsafe_worker_state');
  }catch{fail('unsafe_worker_state');}
}
function file(path){
  try{
    const stat=lstatSync(path);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>1024||
       !privateMode(stat)||realpathSync(path)!==resolve(path))fail('unsafe_worker_state');
    return stat;
  }catch{fail('unsafe_worker_state');}
}
function exists(path){
  try{return lstatSync(path,{throwIfNoEntry:false})!==undefined;}
  catch{fail('unsafe_worker_state');}
}
function record(path){
  const before=file(path);let fd,value;
  try{
    fd=openSync(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
    const current=fstatSync(fd);
    if(!current.isFile()||current.nlink!==1||current.size>1024||!sameFile(before,current)||!privateMode(current))
      fail('unsafe_worker_state');
    const text=readFileSync(fd,'utf8');
    try{value=JSON.parse(text);}catch{fail('worker_lock_unverified');}
  }catch(error){
    fail(error?.message==='worker_lock_unverified'?'worker_lock_unverified':'unsafe_worker_state');
  }finally{if(fd!==undefined)closeSync(fd);}
  if(!value||Object.keys(value).sort().join(',')!=='nonce,pid,version'||value.version!==1||
     !Number.isSafeInteger(value.pid)||value.pid<1||value.pid>2147483647||
     typeof value.nonce!=='string'||!/^[a-f0-9]{32}$/u.test(value.nonce))fail('worker_lock_unverified');
  return {value,identity:before};
}
function processAlive(pid){
  try{process.kill(pid,0);return true;}
  catch(error){if(error?.code==='ESRCH')return false;fail('worker_lock_unverified');}
}

// Reuse Station's exclusive recovery-guard / PID / nonce design in this
// NotebookLM-only private directory. A stale guard is ambiguous and is never
// removed automatically. Signal zero only checks liveness; no process is killed.
function guarded(dir,action){
  directory(dir);
  const guard=join(dir,'watch-recovery.lock');let fd;
  try{fd=openSync(guard,'wx',0o600);}
  catch(error){
    if(error?.code==='EEXIST'){file(guard);fail('worker_lock_unverified');}
    fail('unsafe_worker_state');
  }
  const identity=fstatSync(fd);
  try{directory(dir);return action();}
  finally{
    try{
      directory(dir);
      if(!sameFile(identity,file(guard)))fail('worker_lock_unverified');
      unlinkSync(guard);
    }finally{closeSync(fd);}
  }
}

// Only cooperating runtimes use this lock. An already deployed older worker
// does not, so actual activation must separately establish an idle, stopped
// predecessor; this helper does not stop it or change the Windows scheduler.
export function acquireWatchLock(dir){
  directory(dir);
  const path=join(dir,'watch.lock'),pid=process.pid,nonce=randomBytes(16).toString('hex');
  guarded(dir,()=>{
    if(exists(path)){
      const previous=record(path);
      if(processAlive(previous.value.pid))fail('worker_already_running');
      directory(dir);
      if(!sameFile(previous.identity,file(path)))fail('worker_lock_unverified');
      unlinkSync(path);
    }
    let fd;
    try{fd=openSync(path,'wx',0o600);writeFileSync(fd,JSON.stringify({version:1,pid,nonce}));}
    catch(error){fail(error?.code==='EEXIST'?'worker_lock_unverified':'unsafe_worker_state');}
    finally{if(fd!==undefined)closeSync(fd);}
    const written=record(path).value;
    if(written.pid!==pid||written.nonce!==nonce)fail('worker_lock_unverified');
  });
  let released=false;
  return ()=>{
    if(released)return false;
    return guarded(dir,()=>{
      if(!exists(path))fail('worker_lock_unverified');
      const current=record(path);
      if(current.value.pid!==pid||current.value.nonce!==nonce)fail('worker_lock_unverified');
      directory(dir);
      if(!sameFile(current.identity,file(path)))fail('worker_lock_unverified');
      unlinkSync(path);released=true;return true;
    });
  };
}
