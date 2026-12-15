import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {nativeTask,reviewedLayout,taskRequest,TASK_NAME,REVIEWED_WORKER} from './auto-start.mjs';

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const windows=process.platform==='win32';
const node=realpathSync(process.execPath);
const repoDir=dirname(fileURLToPath(import.meta.url));
function fixture(t,synthetic=false){
  const app=realpathSync(mkdtempSync(join(tmpdir(),'JH 한글 NotebookLM auto ')));
  t.after(()=>rmSync(app,{recursive:true,force:true}));
  const root=join(app,'JH-STATION','notebooklm'),dir=join(root,'existing owner worker');
  mkdirSync(dir,{recursive:true});
  const pins={};
  for(const name of Object.keys(REVIEWED_WORKER)){
    // The checked out Windows worktree may use CRLF. Use exact LF source
    // bytes when constructing the synthetic reviewed payload.
    const bytes=synthetic?Buffer.from(name==='worker.mjs'?
      "import {writeFileSync} from 'node:fs';import {join,dirname} from 'node:path';\n"+
      "if(process.argv[2]!=='--watch')process.exit(3);writeFileSync(join(dirname(process.argv[3]),'synthetic-started'),'started',{flag:'wx'});setTimeout(()=>{},30000);\n":
      'export const synthetic=true;\n'):
      Buffer.from(readFileSync(join(repoDir,name),'utf8').replace(/\r\n/gu,'\n'));
    writeFileSync(join(dir,name),bytes);
    pins[name]=sha(bytes);
  }
  writeFileSync(join(dir,'owner.local.json'),'{}');
  return {app,root,dir,pins,layout:()=>reviewedLayout(dir,app,node,synthetic?pins:REVIEWED_WORKER)};
}
test('auto-start accepts only the existing expected layout and all seven pinned reviewed modules',t=>{
  const f=fixture(t);
  assert.deepEqual(f.pins,REVIEWED_WORKER);
  const layout=f.layout();
  assert.equal(layout.config,join(f.dir,'owner.local.json'));
  const request=taskRequest(layout,'enable');
  assert.equal(request.name,TASK_NAME);
  assert.equal(request.args,'"'+join(f.dir,'worker.mjs')+'" --watch "'+layout.config+'"');
  assert.throws(()=>taskRequest(layout,'enable','JHStation-PublicWeb'),/invalid_request/);
  assert.throws(()=>taskRequest({...layout,worker:join(f.dir,'other.mjs')},'enable'),/local_layout_unverified/);
  assert.throws(()=>taskRequest({...layout,nodePath:node+'%'},'enable'),/local_layout_unverified/);
  assert.throws(()=>reviewedLayout(f.root,f.app,node),/local_layout_unverified/);
  writeFileSync(join(f.dir,'worker.mjs'),'modified');
  assert.throws(()=>f.layout(),/worker_reviewed_update_required/);
});
test('native invocation is fixed, does not use a shell override, and returns no identity or secrets',t=>{
  const f=fixture(t);
  const req=taskRequest(f.layout(),'inspect');
  const ok={status:'auto_start_not_registered',registered:false,taskRunning:false,providerVerified:false};
  const spawn=(exe,args,options)=>{
    assert.equal(exe,join(f.app,'System32','WindowsPowerShell','v1.0','powershell.exe'));
    assert.equal(options.shell,false);
    assert(!args.some(x=>/ExecutionPolicy|EncodedCommand/i.test(x)));
    assert.deepEqual(JSON.parse(options.input),req);
    assert(args.at(-1).includes("RegisterTaskDefinition($r.name,$def,2,$sid,$null,3,$null)"));
    assert(args.at(-1).includes("$s.RestartCount -eq 0"));
    assert(args.at(-1).includes("$settings.MultipleInstances=2"));
    return {status:0,stdout:JSON.stringify(ok)};
  };
  assert.deepEqual(nativeTask(req,{environment:{SystemRoot:f.app},spawn}),ok);
  assert.throws(()=>nativeTask(req,{environment:{SystemRoot:f.app},spawn:()=>({status:0,stdout:JSON.stringify({...ok,token:'synthetic-secret'})})}),/native_task_unavailable/);
  assert.throws(()=>nativeTask(req,{environment:{SystemRoot:f.app},spawn:()=>({status:1,stdout:'private failure'})}),/native_task_unavailable/);
});
test('Windows registers and starts one isolated current-user logon task without replacing a conflict',
  {skip:!windows,timeout:120000},async t=>{
    const f=fixture(t,true),layout=f.layout(),name='JHStation-NotebookLM-CI-'+randomUUID();
    const taskExe=join(process.env.SystemRoot,'System32','schtasks.exe');
    const invoke=mode=>nativeTask(taskRequest(layout,mode,name));
    let created=false;
    try{
      assert.equal(invoke('inspect').status,'auto_start_not_registered');
      const result=invoke('enable');
      created=result.registered;
      assert.deepEqual(result,{status:'auto_start_requested',registered:true,taskRunning:false,providerVerified:false});
      const marker=join(f.dir,'synthetic-started');
      for(let i=0;i<40&&!existsSync(marker);i++)await pause(250);
      assert.equal(readFileSync(marker,'utf8'),'started','actual Windows task launched the exact synthetic worker');
      const active=invoke('inspect');
      assert.equal(active.registered,true);
      assert.equal(active.providerVerified,false);
      const conflict=nativeTask({...taskRequest(layout,'enable',name),args:'--different'});
      assert.equal(conflict.status,'task_conflict');
      assert.equal(invoke('inspect').registered,true);
      // If the fixture is still running, the exact same enable is idempotent.
      // Do not restart after the fixture's normal exit.
      if(active.taskRunning){
        const repeated=invoke('enable');
        assert.equal(repeated.status,'auto_start_running');
      }
    }finally{
      // Only this unique synthetic fixture name is removed, never an existing
      // real Station task. Allow the child to finish before directory cleanup.
      const query=spawnSync(taskExe,['/Query','/TN',name],{windowsHide:true,timeout:15000});
      if(created||query.status===0){
        spawnSync(taskExe,['/End','/TN',name],{windowsHide:true,timeout:15000});
        await pause(1500);
        const removal=spawnSync(taskExe,['/Delete','/TN',name,'/F'],{windowsHide:true,timeout:15000});
        assert.equal(removal.status,0,'delete only synthetic test task');
      }
    }
  });
