import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {existsSync,mkdtempSync,mkdirSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {assertTaskMatches,taskXml} from './install.mjs';
import {UPGRADE_BASE_FILES,UPGRADE_REQUIRED_FILES,assertUpgradeTask,buildUpgradeManifest,readUpgradeBundle,upgradeStation} from './upgrade-station.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'jh-station-upgrade-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const appData=join(root,'local'),stationState=join(appData,'JHStation'),workerDir=join(stationState,'station-web-worker');
  const runtimeDirectory=join(stationState,'public-web-runtime','a'.repeat(16)),nodeRoot=join(root,'existing Node');
  const bundleRoot=join(root,'update'),dataRoot=join(bundleRoot,'data');
  for(const dir of [workerDir,join(workerDir,'outbox'),runtimeDirectory,nodeRoot,dataRoot,join(stationState,'station-checkout','outbox'),join(stationState,'station-checkout','profiles')])mkdirSync(dir,{recursive:true,mode:0o700});
  const nodePath=join(nodeRoot,'node.exe');writeFileSync(nodePath,'synthetic existing node');
  const oldFiles=[...UPGRADE_BASE_FILES,'station-web-worker/managed-runtime.mjs'].sort().map(path=>{
    const value=Buffer.from('export const marker='+JSON.stringify('old '+path)+';\n');
    mkdirSync(dirname(join(runtimeDirectory,path)),{recursive:true});writeFileSync(join(runtimeDirectory,path),value);
    return {path,sha256:hash(value)};
  });
  for(const path of UPGRADE_REQUIRED_FILES) {
    mkdirSync(dirname(join(dataRoot,path)),{recursive:true});writeFileSync(join(dataRoot,path),'export const marker='+JSON.stringify('new '+path)+';\n');
  }
  const configurationFile=join(stationState,'station-web-config.json');
  writeFileSync(configurationFile,JSON.stringify({stationOrigin:'https://jh-secure-bridge-fix4.onrender.com',stateDirectory:stationState,playwrightRoot:nodeRoot,browserChannel:'chrome',headless:false}));
  writeFileSync(join(workerDir,'worker-id.local'),randomUUID());writeFileSync(join(workerDir,'credential.local'),'opaque private DPAPI bytes');
  writeFileSync(join(workerDir,'setup.local'),'opaque setup bytes');writeFileSync(join(workerDir,'job-'+randomUUID()),'');
  writeFileSync(join(workerDir,'outbox',randomUUID()+'.local'),'opaque public unknown receipt');
  writeFileSync(join(stationState,'station-checkout','outbox',randomUUID()+'.local'),'opaque checkout unknown receipt');
  writeFileSync(join(stationState,'station-checkout','ledger.local'),'opaque ledger');
  // This exceeds the opaque-state bound and is deliberately never inspected.
  writeFileSync(join(stationState,'station-checkout','profiles','private-cache'),Buffer.alloc(1024*1024,5));
  const manifest=buildUpgradeManifest({dataRoot,previous:[{files:oldFiles}]});
  writeFileSync(join(bundleRoot,'upgrade-manifest.json'),JSON.stringify(manifest,null,2)+'\n');
  const user={sid:'S-1-5-21-1-2-3-1001',accountName:'CI\\TestUser'};
  const expected={...user,nodePath,runtimeDirectory,arguments:`"${join(runtimeDirectory,'station-web-worker','worker.mjs')}" --watch "${configurationFile}"`};
  const originalXml=taskXml(expected);let xml=originalXml,state=3;
  const calls=[],logs=[];
  const deps={environment:{LOCALAPPDATA:appData,SystemRoot:join(root,'Windows')},platform:'win32',identity:async()=>user,
    readXml:async()=>xml,taskState:async()=>state,isAlive:()=>false,delay:async()=>{},log:value=>logs.push(value),
    native:async(executable,args)=>{
      calls.push({executable,args});assert.equal(args[1],'/TN');assert.equal(args[2],'JHStation-PublicWeb');
      if(args[0]==='/End')state=3;
      else if(args[0]==='/Run')state=4;
      else if(args[0]==='/Create') {assert.equal(args.at(-1),'/F');xml=readFileSync(args[4]).subarray(2).toString('utf16le');state=3;}
      else assert.fail('Unexpected scheduler operation');
      return {status:0,stdout:'',stderr:''};
    }};
  return {root,appData,stationState,workerDir,runtimeDirectory,nodeRoot,nodePath,bundleRoot,dataRoot,configurationFile,oldFiles,manifest,expected,originalXml,calls,logs,deps,
    get xml(){return xml;},set xml(value){xml=value;},get state(){return state;},set state(value){state=value;}};
}
function protectedFiles(f) {
  return ['station-web-config.json','station-web-worker/worker-id.local','station-web-worker/credential.local','station-web-worker/setup.local',
    'station-checkout/ledger.local','station-checkout/profiles/private-cache',
    ...readdirSync(join(f.workerDir,'outbox')).map(name=>'station-web-worker/outbox/'+name),
    ...readdirSync(join(f.stationState,'station-checkout','outbox')).map(name=>'station-checkout/outbox/'+name),
    ...readdirSync(f.workerDir).filter(name=>name.startsWith('job-')).map(name=>'station-web-worker/'+name)
  ].map(path=>[path,hash(readFileSync(join(f.stationState,path)))]);
}

test('upgrade stages the complete reviewed payload, preserves both outboxes and account state, and reuses existing Node',async t=>{
  const f=fixture(t),before=protectedFiles(f),descriptor=readUpgradeBundle(f.bundleRoot);
  const result=await upgradeStation({bundleRoot:f.bundleRoot},f.deps);
  assert.equal(result.status,'updated_start_requested');assert.equal(result.serverVerification,'NOT_RUN');
  assert.deepEqual(f.calls.map(call=>call.args[0]),['/Create','/Run']);
  assert.deepEqual(protectedFiles(f),before);assert.equal(result.protectedStatePreserved,true);
  const runtimeDirectory=join(f.stationState,'public-web-runtime',descriptor.candidateId);
  assertUpgradeTask(f.xml,{...f.expected,runtimeDirectory,arguments:`"${join(runtimeDirectory,'station-web-worker','worker.mjs')}" --watch "${f.configurationFile}"`});
  for(const item of f.manifest.files)assert.equal(hash(readFileSync(join(runtimeDirectory,item.path))),item.sha256);
  for(const item of f.oldFiles)assert.equal(hash(readFileSync(join(f.runtimeDirectory,item.path))),item.sha256);
  const backup=join(f.stationState,'upgrades',result.backupId,'previous-runtime');
  for(const item of f.oldFiles)assert.equal(hash(readFileSync(join(backup,item.path))),item.sha256);
  assert.deepEqual(result.restartOnFailure,{intervalSeconds:60,count:3});
  assert.equal(existsSync(join(f.workerDir,'receiver.lock')),false);
});

test('verified running task is ended once and restarted once after switching all source files',async t=>{
  const f=fixture(t);f.state=4;
  const result=await upgradeStation({bundleRoot:f.bundleRoot},f.deps);
  assert.equal(result.status,'updated_start_requested');assert.equal(result.previousReceiverStopped,true);
  assert.deepEqual(f.calls.map(call=>call.args[0]),['/End','/Create','/Run']);
});

test('unknown existing source hash or another owner blocks before any stop or registration',async t=>{
  for(const mutation of ['hash','owner']) {
    const f=fixture(t);f.state=4;
    if(mutation==='hash')writeFileSync(join(f.runtimeDirectory,'station-web-worker','worker.mjs'),'unreviewed');
    else f.deps.identity=async()=>({sid:'S-1-5-21-9-9-9-1002',accountName:'CI\\OtherUser'});
    const result=await upgradeStation({bundleRoot:f.bundleRoot},f.deps);
    assert.equal(result.status,'blocked');assert.equal(f.calls.length,0);
    assert.equal(result.reason,mutation==='hash'?'EXISTING_PAYLOAD_HASH_MISMATCH':'EXISTING_TASK_OWNER_MISMATCH');
  }
});

test('active manual receiver lock blocks a ready scheduled task without killing any PID',async t=>{
  const f=fixture(t);writeFileSync(join(f.workerDir,'receiver.lock'),JSON.stringify({pid:321,nonce:'b'.repeat(32)}),{mode:0o600});f.deps.isAlive=()=>true;
  const result=await upgradeStation({bundleRoot:f.bundleRoot},f.deps);
  assert.equal(result.reason,'RECEIVER_ACTIVE_RESTART_REQUIRED');assert.equal(f.calls.length,0);
  assert.equal(JSON.parse(readFileSync(join(f.workerDir,'receiver.lock'))).pid,321);
});

test('tampered or incomplete new payload never stops the current receiver',async t=>{
  for(const mutation of ['payload','staged']) {
    const f=fixture(t);f.state=4;
    if(mutation==='payload')writeFileSync(join(f.dataRoot,'station-web-worker','worker.mjs'),'changed');
    else {
      const candidate=join(f.stationState,'public-web-runtime',readUpgradeBundle(f.bundleRoot).candidateId);
      mkdirSync(join(candidate,'station-web-worker'),{recursive:true});writeFileSync(join(candidate,'station-web-worker','worker.mjs'),'incomplete');
    }
    const result=await upgradeStation({bundleRoot:f.bundleRoot},f.deps);
    assert.equal(result.status,'blocked');assert.equal(f.calls.length,0);
    assert.equal(result.reason,mutation==='payload'?'UPGRADE_PAYLOAD_HASH_MISMATCH':'UPGRADE_CANDIDATE_MISMATCH');
  }
});

test('an uncertain stop is not retried and never changes the registered task',async t=>{
  const f=fixture(t);f.state=4;f.deps.native=async(_exe,args)=>{f.calls.push({args});return {status:1,stdout:'',stderr:''};};
  const result=await upgradeStation({bundleRoot:f.bundleRoot},f.deps);
  assert.equal(result.reason,'RECEIVER_STOP_UNCONFIRMED');assert.deepEqual(f.calls.map(call=>call.args[0]),['/End']);
  assert.equal(f.xml,f.originalXml);
});

test('an ambiguous switch with verified new XML is rolled back before any receiver start',async t=>{
  const f=fixture(t),native=f.deps.native;let created=0;
  f.deps.native=async(exe,args)=>{const result=await native(exe,args);if(args[0]==='/Create'&&++created===1)return {...result,status:1};return result;};
  const result=await upgradeStation({bundleRoot:f.bundleRoot},f.deps);
  assert.equal(result.reason,'TASK_SWITCH_UNCONFIRMED');assert.equal(result.rolledBack,true);
  assert.deepEqual(f.calls.map(call=>call.args[0]),['/Create','/Create']);assertTaskMatches(f.xml,f.expected);
});

test('an uncertain start is never repeated or rolled back after work might have begun',async t=>{
  const f=fixture(t),native=f.deps.native;
  f.deps.native=async(exe,args)=>{const result=await native(exe,args);return args[0]==='/Run'?{...result,status:1}:result;};
  const result=await upgradeStation({bundleRoot:f.bundleRoot},f.deps);
  assert.equal(result.reason,'RECEIVER_START_UNCONFIRMED');assert.equal(result.startRequested,true);assert.equal(result.rolledBack,undefined);
  assert.deepEqual(f.calls.map(call=>call.args[0]),['/Create','/Run']);
});

test('re-running an already applied and running upgrade leaves the receiver and task alone',async t=>{
  const f=fixture(t);await upgradeStation({bundleRoot:f.bundleRoot},f.deps);const calls=f.calls.length;
  const result=await upgradeStation({bundleRoot:f.bundleRoot},f.deps);
  assert.equal(result.status,'already_current_running');assert.equal(f.calls.length,calls);
});

test('upgrade manifest uses an explicit source list and rejects traversal and missing required files',t=>{
  const f=fixture(t);
  assert.throws(()=>buildUpgradeManifest({dataRoot:f.dataRoot,files:[...UPGRADE_REQUIRED_FILES,'../credential.local'],previous:f.manifest.previous}),/UPGRADE_MANIFEST_INVALID/);
  const invalid={...f.manifest,files:f.manifest.files.filter(item=>item.path!=='station-web-worker/receiver-health.mjs')};
  writeFileSync(join(f.bundleRoot,'upgrade-manifest.json'),JSON.stringify(invalid));
  assert.throws(()=>readUpgradeBundle(f.bundleRoot),/UPGRADE_MANIFEST_INVALID|UPGRADE_REQUIRED_FILE_MISSING/);
});

test('upgrade bootstrap preserves proven native path handling without a Node picker or policy changes',()=>{
  const bytes=readFileSync(new URL('./upgrade-station.cmd',import.meta.url)),text=bytes.toString('ascii');
  assert.equal([...bytes].some(byte=>byte>127),false);assert.equal(text.replace(/\r\n/gu,'').includes('\n'),false);
  assert.match(text,/GetTask\('JHStation-PublicWeb'\)/u);assert.match(text,/NODE_PATH_FORMAT/u);assert.match(text,/runtimeCanonical/u);
  assert.match(text,/upgrade-station\.mjs'\) --bundle-root/u);assert.match(text,/RESULT-/u);
  assert.doesNotMatch(text,/OpenFileDialog|ExecutionPolicy|Invoke-Expression|winget|npm |nodejs\.org/u);
});
