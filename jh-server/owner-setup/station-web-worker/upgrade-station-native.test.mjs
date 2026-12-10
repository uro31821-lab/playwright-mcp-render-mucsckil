import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {execFileSync,spawn} from 'node:child_process';
import {constants,copyFileSync,existsSync,lstatSync,mkdtempSync,mkdirSync,readFileSync,readdirSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as pause} from 'node:timers/promises';
import {assertTaskMatches,readTaskXml,readWindowsIdentity,runNative,taskXml} from './install.mjs';
import {readRepairTaskState} from './repair-search.mjs';
import {assertUpgradeTask,readUpgradeBundle,UPGRADE_REQUIRED_FILES} from './upgrade-station.mjs';
import {buildUpgradeBundle,UPGRADE_BASE_COMMIT,UPGRADE_RECEIVER_COMMIT,UPGRADE_RECEIVER_MANIFEST_SHA256,
  UPGRADE_PHONE_COMMIT,UPGRADE_PHONE_RUNTIME_ID,UPGRADE_CONTINUATION_COMMIT,UPGRADE_CONTINUATION_RUNTIME_ID} from './build-upgrade.mjs';

// Match the already exercised bundled-installer fixture's explicit copy across
// the runner's D: build/C: temp volumes, retaining Korean paths and exact bytes.
function copyDeliveryTree(source,destination) {
  const stat=lstatSync(source);
  assert(stat.isDirectory()&&!stat.isSymbolicLink(),'built release root must be a regular directory: '+source);
  mkdirSync(destination);
  const entries=readdirSync(source,{withFileTypes:true});
  for(const entry of entries) {
    const from=join(source,entry.name),to=join(destination,entry.name);
    assert(!entry.isSymbolicLink(),'release fixture must not contain links: '+from);
    if(entry.isDirectory())copyDeliveryTree(from,to);
    else {
      assert(entry.isFile(),'release fixture must contain only regular files: '+from);
      copyFileSync(from,to,constants.COPYFILE_EXCL);
      assert.deepEqual(readFileSync(to),readFileSync(from),'release fixture copy must preserve exact bytes: '+from);
    }
  }
  assert.deepEqual(readdirSync(destination).sort(),entries.map(entry=>entry.name).sort(),'release fixture copy must preserve every entry: '+destination);
}

function copyUpgradeDelivery(built,destination,t) {
  const source=realpathSync(built),original=readUpgradeBundle(source);
  assert.deepEqual(original.manifest.files.map(file=>file.path).sort(),[...UPGRADE_REQUIRED_FILES].sort());
  for(const name of ['BUILD-SOURCES.json','install.mjs','managed-runtime.mjs','repair-search.mjs','upgrade-station.mjs','upgrade-manifest.json','사용안내.txt','실행.cmd'])
    assert(lstatSync(join(source,name),{throwIfNoEntry:false})?.isFile(),'built upgrade is missing a required file: '+name);
  t.diagnostic('Verified source upgrade '+original.digest+' ('+original.manifest.files.length+' payload files); copying '+source+' to '+destination);
  copyDeliveryTree(source,destination);
  const copiedRoot=realpathSync(destination);
  assert.equal(copiedRoot,resolve(destination),'release fixture must use its canonical directory');
  const descriptor=readUpgradeBundle(copiedRoot);
  assert.deepEqual(descriptor.raw,original.raw,'copied upgrade must retain the exact validated manifest');
  return descriptor;
}

function runUpdateEntry(entry,environment) {
  const cmd=join(environment.SystemRoot,'System32','cmd.exe');
  return new Promise((accept,reject)=>{
    const child=spawn(cmd,['/d','/s','/c',`""${entry}""`],{env:environment,windowsVerbatimArguments:true,windowsHide:true,shell:false,stdio:['pipe','pipe','pipe']});
    let output='';const timer=setTimeout(()=>{child.kill();reject(Error('UPGRADE_CMD_TIMEOUT'));},45000);
    child.stdout.on('data',chunk=>output+=chunk.toString());child.stderr.on('data',chunk=>output+=chunk.toString());
    child.once('error',error=>{clearTimeout(timer);reject(error);});child.once('close',status=>{clearTimeout(timer);accept({status,output});});child.stdin.end();
  });
}

// Run this file in its own sequential Windows CI step: the production-name
// fixture must never overlap the repair CMD's production-name fixture.
for(const previous of [
  {name:'original nine-file receiver',revision:UPGRADE_BASE_COMMIT,index:0,count:9,runtimeId:'a'.repeat(16)},
  {name:'released sixteen-file receiver',revision:UPGRADE_RECEIVER_COMMIT,index:2,count:16,runtimeId:UPGRADE_RECEIVER_MANIFEST_SHA256.slice(0,16)},
  {name:'released phone-ready twenty-two-file receiver',revision:UPGRADE_PHONE_COMMIT,index:3,count:22,runtimeId:UPGRADE_PHONE_RUNTIME_ID},
  {name:'released 4861 phone continuation receiver',revision:UPGRADE_CONTINUATION_COMMIT,index:4,count:22,runtimeId:UPGRADE_CONTINUATION_RUNTIME_ID},
]) {
test('built release CMD upgrades the '+previous.name+' and starts exact payload before synthetic credential rejection',
  {skip:process.platform!=='win32',timeout:60000},async t=>{
    const root=realpathSync(mkdtempSync(join(tmpdir(),'jh 수신기 업데이트 ')));t.after(()=>rmSync(root,{recursive:true,force:true}));
    const stationState=join(root,'local','JHStation'),workerDir=join(stationState,'station-web-worker');
    const runtimeDirectory=join(stationState,'public-web-runtime',previous.runtimeId),nodeRoot=join(root,'existing Node');
    const bundleRoot=join(root,'update'),configurationFile=join(stationState,'station-web-config.json');
    for(const path of [workerDir,runtimeDirectory,nodeRoot])mkdirSync(path,{recursive:true,mode:0o700});
    const source=dirname(fileURLToPath(import.meta.url)),repository=resolve(source,'../../..');
    const built=process.env.JH_STATION_UPGRADE_TEST_ROOT??join(root,'built-delivery');
    if(!process.env.JH_STATION_UPGRADE_TEST_ROOT)await buildUpgradeBundle({output:built});
    const sourceRecord=JSON.parse(readFileSync(join(built,'BUILD-SOURCES.json')));
    assert.equal(sourceRecord.sourceCommit,execFileSync('git',['rev-parse','HEAD'],{cwd:repository,encoding:'utf8'}).trim());
    const descriptor=copyUpgradeDelivery(built,bundleRoot,t),dataRoot=join(bundleRoot,'data');
    const nodePath=join(nodeRoot,'node.exe');copyFileSync(process.execPath,nodePath);
    const hash=value=>createHash('sha256').update(value).digest('hex');
    const oldFiles=descriptor.manifest.previous[previous.index].files;
    assert.equal(oldFiles.length,previous.count);
    assert.notEqual(descriptor.candidateId,previous.runtimeId,'this fixture must switch to the next manifest identity');
    for(const {path,sha256} of oldFiles) {
      const content=execFileSync('git',['show',previous.revision+':jh-server/owner-setup/'+path],{cwd:repository});
      assert.equal(hash(content),sha256);mkdirSync(dirname(join(runtimeDirectory,path)),{recursive:true});writeFileSync(join(runtimeDirectory,path),content);
    }
    writeFileSync(configurationFile,JSON.stringify({stationOrigin:'https://jh-secure-bridge-fix4.onrender.com',stateDirectory:stationState,playwrightRoot:nodeRoot,browserChannel:'chrome',headless:true}));
    writeFileSync(join(workerDir,'worker-id.local'),randomUUID());
    // Upgrader accepts this opaque file under its 16-KiB preservation bound.
    // The actual worker rejects >8192 bytes before DPAPI or transport creation,
    // so this fixture cannot send a synthetic credential to the live origin.
    const credential=Buffer.alloc(8193,33);writeFileSync(join(workerDir,'credential.local'),credential);
    const healthFile=join(workerDir,'receiver-health.local');assert.equal(existsSync(healthFile),false);
    const environment=Object.fromEntries(Object.entries(process.env).filter(([key])=>key.toUpperCase()!=='LOCALAPPDATA'));
    environment.LOCALAPPDATA=dirname(stationState);
    const taskExecutable=join(environment.SystemRoot,'System32','schtasks.exe');
    assert.notEqual((await runNative(taskExecutable,['/Query','/TN','JHStation-PublicWeb','/XML'])).status,0,
      'The isolated update fixture must never replace an existing Station task.');
    const identity=await readWindowsIdentity({environment});
    const expected={...identity,nodePath,runtimeDirectory,arguments:`"${join(runtimeDirectory,'station-web-worker','worker.mjs')}" --watch "${configurationFile}"`};
    const nextRuntime=join(stationState,'public-web-runtime',descriptor.candidateId);
    const nextExpected={...expected,runtimeDirectory:nextRuntime,arguments:`"${join(nextRuntime,'station-web-worker','worker.mjs')}" --watch "${configurationFile}"`};
    const xmlFile=join(root,'original-task.xml');writeFileSync(xmlFile,Buffer.concat([Buffer.from([0xff,0xfe]),Buffer.from(taskXml(expected),'utf16le')]));
    const before=readFileSync(configurationFile);let created=false;
    try {
      const registration=await runNative(taskExecutable,['/Create','/TN','JHStation-PublicWeb','/XML',xmlFile]);assert.equal(registration.status,0,registration.stderr);created=true;
      assertTaskMatches(await readTaskXml('JHStation-PublicWeb',{environment}),expected);
      const cleanEnvironment={...environment,PATH:join(environment.SystemRoot,'System32')+';'+environment.SystemRoot};
      delete cleanEnvironment.JH_STATION_NODE_EXE;
      const result=await runUpdateEntry(join(bundleRoot,'실행.cmd'),cleanEnvironment);
      assert.equal(result.status,0,result.output);
      assertUpgradeTask(await readTaskXml('JHStation-PublicWeb',{environment}),nextExpected);
      let health;
      for(let n=0;n<100;n++) {
        if(existsSync(healthFile))health=JSON.parse(readFileSync(healthFile,'utf8'));
        if(health?.phase==='paused')break;
        await pause(100);
      }
      assert.equal(health?.phase,'paused');assert.equal(health.reason,'credential_unavailable');
      assert.equal(health.lastHeartbeatAt,null,'the exact candidate stopped before any server connection');
      for(let attempt=0;attempt<100;attempt++) {
        if(await readRepairTaskState({environment})===3&&!existsSync(join(workerDir,'receiver.lock')))break;
        await pause(100);
      }
      assert.equal(await readRepairTaskState({environment}),3);
      assert.equal(existsSync(join(workerDir,'receiver.lock')),false);
      assert.deepEqual(readFileSync(configurationFile),before);
      assert.deepEqual(readFileSync(join(workerDir,'credential.local')),credential);
      for(const {path,sha256} of descriptor.manifest.files) {
        assert.equal(hash(readFileSync(join(nextRuntime,path))),sha256);
        assert.deepEqual(readFileSync(join(nextRuntime,path)),readFileSync(join(dataRoot,path)));
      }
      for(const {path,sha256} of oldFiles)assert.equal(hash(readFileSync(join(runtimeDirectory,path))),sha256);
      assert.equal(result.output.includes('Select the existing Node'),false);
      const reports=readdirSync(join(bundleRoot,'upgrade-results')).filter(name=>/^RESULT-.*\.txt$/u.test(name));
      assert.equal(reports.length,1);const bootstrap=JSON.parse(readFileSync(join(bundleRoot,'upgrade-results',reports[0])));
      assert.equal(bootstrap.stage,'NODE_FINISHED');assert.equal(bootstrap.reason,'NODE_EXIT_ZERO');assert.equal(bootstrap.serverVerification,'NOT_RUN');
      assert.equal(JSON.stringify(bootstrap).includes(root),false);
    }finally {
      if(created) {
        const current=await readTaskXml('JHStation-PublicWeb',{environment});
        try{assertUpgradeTask(current,nextExpected);}catch{assertTaskMatches(current,expected);}
        if(await readRepairTaskState({environment})===4) {
          const stopped=await runNative(taskExecutable,['/End','/TN','JHStation-PublicWeb']);
          if(stopped.status!==0)assert.equal(await readRepairTaskState({environment}),3,stopped.stderr);
          for(let attempt=0;attempt<20&&await readRepairTaskState({environment})===4;attempt++)await pause(100);
        }
        const removed=await runNative(taskExecutable,['/Delete','/TN','JHStation-PublicWeb','/F']);assert.equal(removed.status,0,removed.stderr);
      }
    }
  });
}

test('built release CMD preserves a failure RESULT for incomplete extraction before task access',
  {skip:process.platform!=='win32',timeout:60000},async t=>{
    const root=realpathSync(mkdtempSync(join(tmpdir(),'jh 업데이트 파일 누락 ')));t.after(()=>rmSync(root,{recursive:true,force:true}));
    const built=process.env.JH_STATION_UPGRADE_TEST_ROOT??join(root,'built-delivery');
    if(!process.env.JH_STATION_UPGRADE_TEST_ROOT)await buildUpgradeBundle({output:built});
    const bundleRoot=join(root,'incomplete');copyUpgradeDelivery(built,bundleRoot,t);
    rmSync(join(bundleRoot,'upgrade-manifest.json'));
    const environment=Object.fromEntries(Object.entries(process.env).filter(([key])=>key.toUpperCase()!=='LOCALAPPDATA'));
    environment.LOCALAPPDATA=join(root,'local');
    const result=await runUpdateEntry(join(bundleRoot,'실행.cmd'),environment);
    assert.equal(result.status,1,result.output);
    const reports=readdirSync(join(bundleRoot,'upgrade-results')).filter(name=>/^RESULT-.*\.txt$/u.test(name));
    assert.equal(reports.length,1);
    const report=JSON.parse(readFileSync(join(bundleRoot,'upgrade-results',reports[0])));
    assert.equal(report.state,'blocked');assert.equal(report.stage,'FILES');assert.equal(report.reason,'UPGRADE_FILE_MISSING');
    assert.equal(report.serverVerification,'NOT_RUN');assert.equal(report.exitCode,1);
    assert.equal(existsSync(join(environment.LOCALAPPDATA,'JHStation')),false,'no registered Station state was read or changed');
  });
