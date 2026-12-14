import assert from 'node:assert/strict';
import test from 'node:test';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {chmodSync,existsSync,linkSync,mkdtempSync,readFileSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {acquireWatchLock} from './watch-lock.mjs';

const moduleUrl=new URL('./watch-lock.mjs',import.meta.url).href;
const failWith=code=>error=>error?.message===code;
function fixture(t){
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'notebook-watch-lock-')));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));return dir;
}
const childSource=`
const {acquireWatchLock}=await import(process.argv[2]);
let release;
process.on('message',command=>{
  try{
    if(command==='acquire'){release=acquireWatchLock(process.argv[1]);process.send({status:'acquired'});}
    else if(command==='release'){const removed=release?.();release=undefined;process.send({status:'released',removed});}
    else if(command==='stop'){release?.();release=undefined;process.send({status:'stopped'},()=>process.exit(0));}
  }catch(error){process.send({status:error.message});}
});
process.on('disconnect',()=>{try{release?.();}catch{}process.exit(0);});
process.send({status:'ready'});
`;
async function contender(t,dir){
  const child=spawn(process.execPath,['--input-type=module','--eval',childSource,dir,moduleUrl],
    {stdio:['ignore','ignore','pipe','ipc']});
  let stderr='';child.stderr.on('data',data=>{stderr+=data;});
  t.after(()=>{if(child.connected)child.disconnect();});
  const [ready]=await once(child,'message');assert.equal(ready.status,'ready',stderr);
  return {child,
    async ask(command){const answer=once(child,'message');child.send(command);return (await answer)[0];},
    async stop(){const exit=once(child,'exit'),answer=once(child,'message');child.send('stop');
      assert.equal((await answer)[0].status,'stopped',stderr);assert.equal((await exit)[0],0,stderr);}
  };
}

test('real processes contend for one NotebookLM watcher and the loser can enter only after release',{timeout:10000},async t=>{
  const dir=fixture(t),a=await contender(t,dir),b=await contender(t,dir);
  const answers=await Promise.all([a.ask('acquire'),b.ask('acquire')]);
  assert.equal(answers.filter(x=>x.status==='acquired').length,1);
  assert.equal(answers.filter(x=>['worker_already_running','worker_lock_unverified'].includes(x.status)).length,1);
  const [winner,loser]=answers[0].status==='acquired'?[a,b]:[b,a];
  assert.deepEqual(await loser.ask('acquire'),{status:'worker_already_running'});
  assert.deepEqual(await winner.ask('release'),{status:'released',removed:true});
  assert.deepEqual(await loser.ask('acquire'),{status:'acquired'});
  await winner.stop();await loser.stop();assert.equal(existsSync(join(dir,'watch.lock')),false);
});

test('a confirmed exited process can be reclaimed, but a live PID and incomplete record remain blocked',{timeout:10000},async t=>{
  const dir=fixture(t),former=await contender(t,dir),deadPid=former.child.pid;
  await former.stop();
  assert.throws(()=>process.kill(deadPid,0),error=>error.code==='ESRCH');
  const path=join(dir,'watch.lock');
  writeFileSync(path,JSON.stringify({version:1,pid:deadPid,nonce:'a'.repeat(32)}),{mode:0o600});
  const release=acquireWatchLock(dir);
  assert.equal(JSON.parse(readFileSync(path,'utf8')).pid,process.pid);
  assert.throws(()=>acquireWatchLock(dir),failWith('worker_already_running'));
  assert.equal(release(),true);
  writeFileSync(path,'{"version":1,"pid":',{mode:0o600});
  assert.throws(()=>acquireWatchLock(dir),failWith('worker_lock_unverified'));
  assert.equal(readFileSync(path,'utf8'),'{"version":1,"pid":');
});

test('release is idempotent and cannot erase a replacement owner or an ambiguous recovery guard',t=>{
  const dir=fixture(t),path=join(dir,'watch.lock'),guard=join(dir,'watch-recovery.lock');
  const old=acquireWatchLock(dir);assert.equal(old(),true);
  const current=acquireWatchLock(dir),original=readFileSync(path,'utf8');
  assert.equal(old(),false);assert.equal(readFileSync(path,'utf8'),original);
  writeFileSync(guard,'',{mode:0o600});
  assert.throws(current,failWith('worker_lock_unverified'));assert.equal(readFileSync(path,'utf8'),original);
  rmSync(guard);
  const replaced={...JSON.parse(original),nonce:'b'.repeat(32)};
  writeFileSync(path,JSON.stringify(replaced));
  assert.throws(current,failWith('worker_lock_unverified'));
  assert.deepEqual(JSON.parse(readFileSync(path,'utf8')),replaced);
});

test('unsafe private directories, links and shared lock files are rejected without overwriting their targets',t=>{
  assert.throws(()=>acquireWatchLock(undefined),failWith('unsafe_worker_state'));
  const dir=fixture(t),path=join(dir,'watch.lock'),target=join(dir,'original');
  writeFileSync(target,'preserve',{mode:0o600});
  linkSync(target,path);
  assert.throws(()=>acquireWatchLock(dir),failWith('unsafe_worker_state'));
  assert.equal(readFileSync(target,'utf8'),'preserve');rmSync(path);
  if(process.platform!=='win32'){
    symlinkSync(target,path);
    assert.throws(()=>acquireWatchLock(dir),failWith('unsafe_worker_state'));
    assert.equal(readFileSync(target,'utf8'),'preserve');rmSync(path);
    chmodSync(dir,0o755);
    assert.throws(()=>acquireWatchLock(dir),failWith('unsafe_worker_state'));chmodSync(dir,0o700);
    const alias=dir+'-link';symlinkSync(dir,alias);t.after(()=>rmSync(alias,{force:true}));
    assert.throws(()=>acquireWatchLock(alias),failWith('unsafe_worker_state'));
  }
});
