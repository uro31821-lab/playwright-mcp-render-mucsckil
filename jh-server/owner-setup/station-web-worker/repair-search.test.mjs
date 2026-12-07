import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {copyFileSync,existsSync,mkdtempSync,mkdirSync,readFileSync,readdirSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {tmpdir} from 'node:os';
import {repairSearch} from './repair-search.mjs';
import {assertTaskMatches,readTaskXml,readWindowsIdentity,runNative,taskXml} from './install.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
function fixture(t,prefix='jh-search-repair-') {
  const root=mkdtempSync(join(tmpdir(),prefix));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const appData=join(root,'local'),stationState=join(appData,'JHStation'),workerDir=join(stationState,'station-web-worker');
  const runtimeDirectory=join(stationState,'public-web-runtime','a'.repeat(16)),nodeRoot=join(stationState,'managed-runtime','b'.repeat(64));
  const patchRoot=join(root,'patch'),browserPath=join(runtimeDirectory,'station-web-worker','browser.mjs');
  for(const dir of [workerDir,dirname(browserPath),nodeRoot,patchRoot,join(workerDir,'outbox')])mkdirSync(dir,{recursive:true,mode:0o700});
  const original=Buffer.from('export const syntheticBrowser = "old";\n'),replacement=Buffer.from('export const syntheticBrowser = "fixed";\n');
  const nodePath=join(nodeRoot,'node.exe'),workerPath=join(dirname(browserPath),'worker.mjs'),configurationFile=join(stationState,'station-web-config.json');
  writeFileSync(nodePath,'synthetic node marker');writeFileSync(workerPath,'export const syntheticWorker = true;\n');writeFileSync(browserPath,original);
  writeFileSync(configurationFile,JSON.stringify({stationOrigin:'https://jh-secure-bridge-fix4.onrender.com',stateDirectory:stationState,playwrightRoot:nodeRoot,browserChannel:'chrome',headless:true}));
  writeFileSync(join(workerDir,'worker-id.local'),randomUUID());writeFileSync(join(workerDir,'credential.local'),'opaque synthetic DPAPI ciphertext');
  writeFileSync(join(workerDir,'setup.local'),'opaque synthetic setup ciphertext');writeFileSync(join(workerDir,'outbox',randomUUID()+'.local'),'opaque synthetic outbox receipt');
  writeFileSync(join(patchRoot,'browser.fixed.mjs'),replacement);
  writeFileSync(join(patchRoot,'repair-manifest.json'),JSON.stringify({version:1,operation:'replace_station_browser',taskName:'JHStation-PublicWeb',previousSha256:[hash(original)],replacementSha256:hash(replacement)}));
  const user={sid:'S-1-5-21-1-2-3-1001',accountName:'CI\\TestUser'};
  const xml=taskXml({...user,nodePath,runtimeDirectory,arguments:`"${workerPath}" --watch "${configurationFile}"`});
  const calls=[],logs=[];
  const deps={environment:{LOCALAPPDATA:appData,SystemRoot:join(root,'Windows')},platform:'win32',identity:async()=>user,readXml:async()=>xml,taskState:async()=>3,isAlive:()=>false,delay:async()=>{},
    native:async(executable,args)=>{calls.push({executable,args});assert.ok(['/Run','/End'].includes(args[0]));assert.deepEqual(args.slice(1),['/TN','JHStation-PublicWeb']);return {status:0,stdout:'',stderr:''};},log:line=>logs.push(line)};
  return {root,patchRoot,stationState,workerDir,browserPath,original,replacement,configurationFile,xml,nodePath,workerPath,runtimeDirectory,calls,logs,deps};
}
function preserved(f) {
  return ['station-web-config.json','station-web-worker/worker-id.local','station-web-worker/credential.local','station-web-worker/setup.local'].map(path=>readFileSync(join(f.stationState,path)).toString('hex'));
}

test('stopped receiver: replace only reviewed browser bytes, retain backup and identity/config/credentials, and run original task once',async t=>{
  const f=fixture(t),before=preserved(f);
  const result=await repairSearch({patchRoot:f.patchRoot},f.deps);
  assert.equal(result.status,'patched_start_requested');assert.equal(result.serverVerification,'NOT_RUN');
  assert.deepEqual(readFileSync(f.browserPath),f.replacement);assert.deepEqual(readFileSync(result.backupPath),f.original);
  assert.deepEqual(preserved(f),before);assert.equal(result.protectedStatePreserved,true);assert.equal(result.taskActionPreserved,true);
  assert.equal(f.calls.length,1);assert.equal(existsSync(join(f.workerDir,'receiver.lock')),false);
});

test('verified running task is ended once, confirmed stopped, patched and started once with opaque state preserved',async t=>{
  const f=fixture(t);let checks=0;f.deps.taskState=async()=>++checks===1?4:3;const before=preserved(f);
  const result=await repairSearch({patchRoot:f.patchRoot},f.deps);
  assert.equal(result.status,'patched_start_requested');assert.deepEqual(readFileSync(f.browserPath),f.replacement);
  assert.deepEqual(f.calls.map(call=>call.args[0]),['/End','/Run']);assert.deepEqual(preserved(f),before);assert.equal(result.stopRequested,true);
});

test('active receiver PID blocks even when scheduler still reports ready',async t=>{
  const f=fixture(t);writeFileSync(join(f.workerDir,'receiver.lock'),JSON.stringify({pid:321,nonce:'c'.repeat(32)}));f.deps.isAlive=()=>true;
  const result=await repairSearch({patchRoot:f.patchRoot},f.deps);
  assert.equal(result.reason,'RECEIVER_ACTIVE_RESTART_REQUIRED');assert.deepEqual(readFileSync(f.browserPath),f.original);assert.equal(f.calls.length,0);
  assert.equal(JSON.parse(readFileSync(join(f.workerDir,'receiver.lock'))).pid,321);
});

test('unknown existing browser hash is preserved rather than overwritten',async t=>{
  const f=fixture(t);writeFileSync(f.browserPath,'unreviewed different browser');f.deps.taskState=async()=>4;
  const result=await repairSearch({patchRoot:f.patchRoot},f.deps);
  assert.equal(result.reason,'EXISTING_BROWSER_HASH_MISMATCH');assert.equal(readFileSync(f.browserPath,'utf8'),'unreviewed different browser');assert.equal(f.calls.length,0);
});

test('uncertain stop request is never retried and cannot lead to patching or a new run',async t=>{
  const f=fixture(t);f.deps.taskState=async()=>4;let calls=0;
  f.deps.native=async(_executable,args)=>{calls++;assert.deepEqual(args,['/End','/TN','JHStation-PublicWeb']);return {status:1,stdout:'',stderr:''};};
  const result=await repairSearch({patchRoot:f.patchRoot},f.deps);
  assert.equal(result.reason,'RECEIVER_STOP_UNCONFIRMED');assert.equal(calls,1);assert.equal(result.changed,false);assert.deepEqual(readFileSync(f.browserPath),f.original);
});

test('tampered replacement or changed task definition never gets applied',async t=>{
  const f=fixture(t);writeFileSync(join(f.patchRoot,'browser.fixed.mjs'),'altered replacement');
  let result=await repairSearch({patchRoot:f.patchRoot},f.deps);assert.equal(result.reason,'REPAIR_PAYLOAD_HASH_MISMATCH');
  writeFileSync(join(f.patchRoot,'browser.fixed.mjs'),f.replacement);let reads=0;f.deps.readXml=async()=>++reads===1?f.xml:f.xml+' ';
  result=await repairSearch({patchRoot:f.patchRoot},f.deps);assert.equal(result.reason,'TASK_CHANGED_DURING_REPAIR');
  assert.deepEqual(readFileSync(f.browserPath),f.original);assert.equal(f.calls.length,0);
});

test('already repaired stopped receiver is reused without another backup or browser write',async t=>{
  const f=fixture(t);writeFileSync(f.browserPath,f.replacement);
  const result=await repairSearch({patchRoot:f.patchRoot},f.deps);
  assert.equal(result.status,'already_patched_start_requested');assert.equal(result.changed,false);assert.equal(result.backupPath,undefined);assert.equal(f.calls.length,1);
});

test('uncertain scheduler start is not retried and does not claim a running receiver',async t=>{
  const f=fixture(t);let calls=0;f.deps.native=async()=>{calls++;return {status:1,stdout:'',stderr:''};};
  const result=await repairSearch({patchRoot:f.patchRoot},f.deps);
  assert.equal(result.status,'blocked');assert.equal(result.reason,'RECEIVER_START_UNCONFIRMED');assert.equal(result.changed,true);assert.equal(calls,1);
  assert.deepEqual(readFileSync(f.browserPath),f.replacement);assert.deepEqual(readFileSync(result.backupPath),f.original);
});

test('different task owner or configured origin blocks repair and preserves state',async t=>{
  const f=fixture(t);f.deps.identity=async()=>({sid:'S-1-5-21-9-9-9-1002',accountName:'CI\\OtherUser'});
  let result=await repairSearch({patchRoot:f.patchRoot},f.deps);assert.equal(result.reason,'EXISTING_TASK_OWNER_MISMATCH');
  f.deps.identity=async()=>({sid:'S-1-5-21-1-2-3-1001',accountName:'CI\\TestUser'});
  const config=JSON.parse(readFileSync(f.configurationFile));config.stationOrigin='https://example.com';writeFileSync(f.configurationFile,JSON.stringify(config));
  result=await repairSearch({patchRoot:f.patchRoot},f.deps);assert.equal(result.reason,'REPAIR_CONFIGURATION_MISMATCH');
  assert.deepEqual(readFileSync(f.browserPath),f.original);assert.equal(f.calls.length,0);
});

test('legacy same-user task reuses its external Node and independent Playwright root, including BOM config',async t=>{
  const f=fixture(t),nodeDirectory=join(f.root,'existing-node'),playwrightRoot=join(f.root,'existing-JH-STATION');
  mkdirSync(nodeDirectory);mkdirSync(playwrightRoot);const nodePath=join(nodeDirectory,'node.exe');writeFileSync(nodePath,'synthetic existing node');
  const config=JSON.parse(readFileSync(f.configurationFile));config.playwrightRoot=playwrightRoot;config.headless=false;writeFileSync(f.configurationFile,'\uFEFF'+JSON.stringify(config));
  const xml=taskXml({sid:'S-1-5-21-1-2-3-1001',accountName:'CI\\TestUser',nodePath,runtimeDirectory:f.runtimeDirectory,arguments:`"${f.workerPath}" --watch "${f.configurationFile}"`});
  f.deps.readXml=async()=>xml;const before=readFileSync(f.configurationFile);
  const result=await repairSearch({patchRoot:f.patchRoot},f.deps);
  assert.equal(result.status,'patched_start_requested');assert.deepEqual(readFileSync(f.configurationFile),before);assert.equal(f.calls.length,1);
});

test('Windows actual repair CMD reuses only its registered Node and starts the original no-network task', {skip:process.platform!=='win32',timeout:60000},async t=>{
  const f=fixture(t,'jh 검색 복구 '),environment={...process.env,LOCALAPPDATA:dirname(f.stationState)};
  const taskExecutable=join(environment.SystemRoot,'System32','schtasks.exe');
  const existing=await runNative(taskExecutable,['/Query','/TN','JHStation-PublicWeb','/XML']);
  assert.notEqual(existing.status,0,'This isolated CI test must not replace an existing Station task.');
  const current=await readWindowsIdentity({environment}),expected={...current,nodePath:f.nodePath,runtimeDirectory:f.runtimeDirectory,arguments:`"${f.workerPath}" --watch "${f.configurationFile}"`};
  const xmlFile=join(f.root,'synthetic-task.xml');
  writeFileSync(xmlFile,Buffer.concat([Buffer.from([0xff,0xfe]),Buffer.from(taskXml(expected),'utf16le')]));
  copyFileSync(process.execPath,f.nodePath);
  const marker=join(f.root,'original-task-started.txt');
  writeFileSync(f.workerPath,`import {writeFileSync} from 'node:fs'; writeFileSync(${JSON.stringify(marker)},'synthetic original task started');\n`);
  const source=dirname(fileURLToPath(import.meta.url));
  for(const name of ['repair-search.cmd','repair-search.mjs','install.mjs','managed-runtime.mjs'])copyFileSync(join(source,name),join(f.patchRoot,name));
  let created=false;
  try {
    const registration=await runNative(taskExecutable,['/Create','/TN','JHStation-PublicWeb','/XML',xmlFile]);
    assert.equal(registration.status,0,registration.stderr);created=true;
    assertTaskMatches(await readTaskXml('JHStation-PublicWeb',{environment}),expected);
    const cleanEnvironment={...environment,PATH:join(environment.SystemRoot,'System32')+';'+environment.SystemRoot};
    delete cleanEnvironment.JH_STATION_NODE_EXE;
    const cmd=join(environment.SystemRoot,'System32','cmd.exe'),entry=join(f.patchRoot,'repair-search.cmd');
    const runCmd=()=>new Promise((accept,reject)=>{
      const child=spawn(cmd,['/d','/s','/c',`""${entry}""`],{env:cleanEnvironment,windowsVerbatimArguments:true,windowsHide:true,shell:false,stdio:['pipe','pipe','pipe']});
      let output='';const timer=setTimeout(()=>{child.kill();reject(Error('REPAIR_CMD_TIMEOUT'));},45000);
      child.stdout.on('data',chunk=>output+=chunk.toString());child.stderr.on('data',chunk=>output+=chunk.toString());
      child.once('error',error=>{clearTimeout(timer);reject(error);});child.once('close',status=>{clearTimeout(timer);accept({status,output});});child.stdin.end();
    });
    const run=await runCmd();
    assert.equal(run.status,0,run.output);assert.deepEqual(readFileSync(f.browserPath),f.replacement);
    for(let i=0;i<50&&!existsSync(marker);i++)await delay(100);
    assert.equal(readFileSync(marker,'utf8'),'synthetic original task started');
    assertTaskMatches(await readTaskXml('JHStation-PublicWeb',{environment}),expected);
    assert.equal(run.output.includes('Select the existing Node'),false);
    const resultDirectory=join(f.patchRoot,'repair-results');
    const originals=readdirSync(resultDirectory).filter(name=>/^RESULT-.*\.txt$/u.test(name));
    assert.equal(originals.length,1);const originalResult=readFileSync(join(resultDirectory,originals[0]));
    const successReport=JSON.parse(originalResult);assert.equal(successReport.stage,'NODE_FINISHED');assert.equal(successReport.reason,'NODE_EXIT_ZERO');
    renameSync(join(f.patchRoot,'browser.fixed.mjs'),join(f.patchRoot,'browser.fixed.held'));
    const missingRun=await runCmd();assert.notEqual(missingRun.status,0,missingRun.output);assert.match(missingRun.output,/stage=FILES code=REPAIR_FILE_MISSING/u);
    assert.deepEqual(readFileSync(join(resultDirectory,originals[0])),originalResult);
    const next=readdirSync(resultDirectory).filter(name=>/^RESULT-.*\.txt$/u.test(name)&&!originals.includes(name));
    assert.equal(next.length,1);const failureReport=JSON.parse(readFileSync(join(resultDirectory,next[0])));
    assert.equal(failureReport.reason,'REPAIR_FILE_MISSING');assert.equal(failureReport.state,'blocked');
    assert.ok(!JSON.stringify(failureReport).includes(f.root));assert.match(failureReport.exceptionType,/^[A-Za-z0-9_.+]+$/u);
    await delay(250);
  }finally {
    if(created) {
      assertTaskMatches(await readTaskXml('JHStation-PublicWeb',{environment}),expected);
      const removed=await runNative(taskExecutable,['/Delete','/TN','JHStation-PublicWeb','/F']);assert.equal(removed.status,0,removed.stderr);
    }
  }
});
