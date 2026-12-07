import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {copyFileSync,existsSync,mkdtempSync,mkdirSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as pause} from 'node:timers/promises';
import {assertTaskMatches,readTaskXml,readWindowsIdentity,runNative,taskXml} from './install.mjs';
import {readRepairTaskState} from './repair-search.mjs';
import {UPGRADE_BASE_FILES,UPGRADE_REQUIRED_FILES,assertUpgradeTask,buildUpgradeManifest,readUpgradeBundle} from './upgrade-station.mjs';

// Run this file in its own sequential Windows CI step: the production-name
// fixture must never overlap the repair CMD's production-name fixture.
test('actual Windows update CMD switches the same-owner task, reuses registered Node and applies bounded restart policy',
  {skip:process.platform!=='win32',timeout:60000},async t=>{
    const root=mkdtempSync(join(tmpdir(),'jh 수신기 업데이트 '));t.after(()=>rmSync(root,{recursive:true,force:true}));
    const stationState=join(root,'local','JHStation'),workerDir=join(stationState,'station-web-worker');
    const runtimeDirectory=join(stationState,'public-web-runtime','a'.repeat(16)),nodeRoot=join(root,'existing Node');
    const bundleRoot=join(root,'update'),dataRoot=join(bundleRoot,'data'),configurationFile=join(stationState,'station-web-config.json');
    for(const path of [workerDir,runtimeDirectory,nodeRoot,dataRoot])mkdirSync(path,{recursive:true,mode:0o700});
    const nodePath=join(nodeRoot,'node.exe');copyFileSync(process.execPath,nodePath);
    const hash=value=>createHash('sha256').update(value).digest('hex');
    const oldFiles=[...UPGRADE_BASE_FILES,'station-web-worker/managed-runtime.mjs'].map(path=>{
      const content='export const synthetic=true;\n';mkdirSync(dirname(join(runtimeDirectory,path)),{recursive:true});writeFileSync(join(runtimeDirectory,path),content);
      return {path,sha256:hash(content)};
    });
    for(const path of UPGRADE_REQUIRED_FILES){mkdirSync(dirname(join(dataRoot,path)),{recursive:true});writeFileSync(join(dataRoot,path),'export const syntheticNew=true;\n');}
    const marker=join(root,'updated-task-started.txt');
    writeFileSync(join(dataRoot,'station-web-worker','worker.mjs'),`import {writeFileSync} from 'node:fs';writeFileSync(${JSON.stringify(marker)},'updated registered task');await new Promise(resolve=>setTimeout(resolve,5000));\n`);
    writeFileSync(configurationFile,JSON.stringify({stationOrigin:'https://jh-secure-bridge-fix4.onrender.com',stateDirectory:stationState,playwrightRoot:nodeRoot,browserChannel:'chrome',headless:true}));
    writeFileSync(join(workerDir,'worker-id.local'),randomUUID());writeFileSync(join(workerDir,'credential.local'),'opaque synthetic DPAPI ciphertext');
    const manifest=buildUpgradeManifest({dataRoot,previous:[{files:oldFiles}]});writeFileSync(join(bundleRoot,'upgrade-manifest.json'),JSON.stringify(manifest,null,2)+'\n');
    const source=dirname(fileURLToPath(import.meta.url));
    for(const name of ['upgrade-station.cmd','upgrade-station.mjs','repair-search.mjs','install.mjs','managed-runtime.mjs'])copyFileSync(join(source,name),join(bundleRoot,name));
    const environment=Object.fromEntries(Object.entries(process.env).filter(([key])=>key.toUpperCase()!=='LOCALAPPDATA'));
    environment.LOCALAPPDATA=dirname(stationState);
    const taskExecutable=join(environment.SystemRoot,'System32','schtasks.exe');
    assert.notEqual((await runNative(taskExecutable,['/Query','/TN','JHStation-PublicWeb','/XML'])).status,0,
      'The isolated update fixture must never replace an existing Station task.');
    const identity=await readWindowsIdentity({environment});
    const expected={...identity,nodePath,runtimeDirectory,arguments:`"${join(runtimeDirectory,'station-web-worker','worker.mjs')}" --watch "${configurationFile}"`};
    const nextRuntime=join(stationState,'public-web-runtime',readUpgradeBundle(bundleRoot).candidateId);
    const nextExpected={...expected,runtimeDirectory:nextRuntime,arguments:`"${join(nextRuntime,'station-web-worker','worker.mjs')}" --watch "${configurationFile}"`};
    const xmlFile=join(root,'original-task.xml');writeFileSync(xmlFile,Buffer.concat([Buffer.from([0xff,0xfe]),Buffer.from(taskXml(expected),'utf16le')]));
    const before=readFileSync(configurationFile);let created=false;
    try {
      const registration=await runNative(taskExecutable,['/Create','/TN','JHStation-PublicWeb','/XML',xmlFile]);assert.equal(registration.status,0,registration.stderr);created=true;
      assertTaskMatches(await readTaskXml('JHStation-PublicWeb',{environment}),expected);
      const cleanEnvironment={...environment,PATH:join(environment.SystemRoot,'System32')+';'+environment.SystemRoot};
      delete cleanEnvironment.JH_STATION_NODE_EXE;
      const entry=join(bundleRoot,'upgrade-station.cmd'),cmd=join(environment.SystemRoot,'System32','cmd.exe');
      const result=await new Promise((accept,reject)=>{
        const child=spawn(cmd,['/d','/s','/c',`""${entry}""`],{env:cleanEnvironment,windowsVerbatimArguments:true,windowsHide:true,shell:false,stdio:['pipe','pipe','pipe']});
        let output='';const timer=setTimeout(()=>{child.kill();reject(Error('UPGRADE_CMD_TIMEOUT'));},45000);
        child.stdout.on('data',chunk=>output+=chunk.toString());child.stderr.on('data',chunk=>output+=chunk.toString());
        child.once('error',error=>{clearTimeout(timer);reject(error);});child.once('close',status=>{clearTimeout(timer);accept({status,output});});child.stdin.end();
      });
      assert.equal(result.status,0,result.output);
      assertUpgradeTask(await readTaskXml('JHStation-PublicWeb',{environment}),nextExpected);
      for(let n=0;n<40&&!existsSync(marker);n++)await pause(100);
      assert.equal(readFileSync(marker,'utf8'),'updated registered task');assert.deepEqual(readFileSync(configurationFile),before);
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
          const stopped=await runNative(taskExecutable,['/End','/TN','JHStation-PublicWeb']);assert.equal(stopped.status,0,stopped.stderr);
          for(let attempt=0;attempt<20&&await readRepairTaskState({environment})===4;attempt++)await pause(100);
        }
        const removed=await runNative(taskExecutable,['/Delete','/TN','JHStation-PublicWeb','/F']);assert.equal(removed.status,0,removed.stderr);
      }
    }
  });
