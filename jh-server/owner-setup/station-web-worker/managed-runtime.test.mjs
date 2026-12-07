import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {linkSync,mkdirSync,mkdtempSync,readFileSync,renameSync,rmSync,statSync,symlinkSync,utimesSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {provisionBundledRuntime,RUNTIME_VERSIONS,validateBundledRuntime} from './managed-runtime.mjs';

const sha=value=>createHash('sha256').update(value).digest('hex');
function fixture(t) {
  const base=mkdtempSync(join(tmpdir(),'jh-runtime-'));t.after(()=>rmSync(base,{recursive:true,force:true}));
  const bundle=join(base,'다운로드 한글','설치본'),runtime=join(bundle,'runtime'),stationState=join(base,'사용자 앱','JHStation');
  mkdirSync(runtime,{recursive:true});mkdirSync(stationState,{recursive:true});
  const entries=new Map([
    ['node.exe',Buffer.from('MZ-synthetic-node-fixture-not-an-executable')],
    ['package.json',Buffer.from(JSON.stringify({name:'jh-station-runtime',private:true,dependencies:{playwright:RUNTIME_VERSIONS.playwright,'playwright-core':RUNTIME_VERSIONS.playwright}}))],
    ['NODE-LICENSE.txt',Buffer.from('synthetic license fixture')],
    ['node_modules/playwright/package.json',Buffer.from(JSON.stringify({name:'playwright',version:RUNTIME_VERSIONS.playwright,main:'index.js'}))],
    ['node_modules/playwright/index.js',Buffer.from('module.exports={chromium:{launch(){}}};\n')],
    ['node_modules/playwright-core/package.json',Buffer.from(JSON.stringify({name:'playwright-core',version:RUNTIME_VERSIONS.playwright,main:'index.js'}))],
    ['node_modules/playwright-core/index.js',Buffer.from('module.exports={};\n')],
  ]);
  for(const [relative,bytes]of entries){const target=join(runtime,relative);mkdirSync(dirname(target),{recursive:true});writeFileSync(target,bytes);}
  const manifest={version:1,platform:'win32',arch:'x64',nodeVersion:RUNTIME_VERSIONS.node,playwrightVersion:RUNTIME_VERSIONS.playwright,
    files:[...entries].map(([path,bytes])=>({path,sha256:sha(bytes),size:bytes.length})).sort((a,b)=>a.path.localeCompare(b.path))};
  const writeManifest=()=>writeFileSync(join(runtime,'runtime-manifest.json'),JSON.stringify(manifest,null,2)+'\n');writeManifest();
  return {base,bundle,runtime,stationState,entries,manifest,writeManifest};
}

test('complete bundled runtime persists beneath user state and survives moving the downloaded bundle',t=>{
  const f=fixture(t),description=validateBundledRuntime(f.bundle),installed=provisionBundledRuntime({bundleRoot:f.bundle,stationState:f.stationState});
  assert.match(description.runtimeDigest,/^[a-f0-9]{64}$/u);
  assert.equal(installed.playwrightRoot,join(f.stationState,'managed-runtime',description.runtimeDigest));
  assert.equal(installed.nodePath,join(installed.playwrightRoot,'node.exe'));
  const moved=join(f.base,'moved-download');renameSync(f.bundle,moved);
  for(const [name,bytes]of f.entries)assert.deepEqual(readFileSync(join(installed.playwrightRoot,name)),bytes);
  assert.deepEqual(provisionBundledRuntime({bundleRoot:moved,stationState:f.stationState,verifyOnly:true}),installed);
});

test('matching persistent runtime is reused without rewriting existing files',t=>{
  const f=fixture(t),first=provisionBundledRuntime({bundleRoot:f.bundle,stationState:f.stationState});
  const past=new Date('2020-01-01T00:00:00Z');utimesSync(first.nodePath,past,past);
  const before=statSync(first.nodePath).mtimeMs;
  assert.deepEqual(provisionBundledRuntime({bundleRoot:f.bundle,stationState:f.stationState}),first);
  assert.equal(statSync(first.nodePath).mtimeMs,before);
});

test('incomplete matching copy can finish while conflicting bytes are never overwritten',t=>{
  const f=fixture(t),description=validateBundledRuntime(f.bundle),target=join(f.stationState,'managed-runtime',description.runtimeDigest);
  mkdirSync(target,{recursive:true});writeFileSync(join(target,'node.exe'),f.entries.get('node.exe'));
  const result=provisionBundledRuntime({bundleRoot:f.bundle,stationState:f.stationState});
  assert.equal(result.playwrightRoot,target);
  writeFileSync(result.nodePath,'unrelated existing bytes');
  assert.throws(()=>provisionBundledRuntime({bundleRoot:f.bundle,stationState:f.stationState}),/MANAGED_RUNTIME_HASH_MISMATCH/);
  assert.equal(readFileSync(result.nodePath,'utf8'),'unrelated existing bytes');
});

test('tampered bundled executable and unlisted files are rejected before copying',t=>{
  const f=fixture(t);writeFileSync(join(f.runtime,'node.exe'),'changed executable');
  assert.throws(()=>provisionBundledRuntime({bundleRoot:f.bundle,stationState:f.stationState}),/MANAGED_RUNTIME_HASH_MISMATCH/);
  writeFileSync(join(f.runtime,'node.exe'),f.entries.get('node.exe'));writeFileSync(join(f.runtime,'unexpected.cmd'),'echo unexpected');
  assert.throws(()=>validateBundledRuntime(f.bundle),/MANAGED_RUNTIME_UNEXPECTED_FILE/);
});

test('manifest traversal, Windows alias collisions, missing files and wrong pinned versions fail closed',t=>{
  const f=fixture(t),original=structuredClone(f.manifest);
  for(const path of ['../node.exe','node_modules/playwright/../escape.js','node_modules/playwright/CON.js','node_modules/playwright/unsafe.','node_modules\\playwright\\index.js']) {
    f.manifest.files=[...original.files,{path,sha256:'0'.repeat(64),size:0}];f.writeManifest();
    assert.throws(()=>validateBundledRuntime(f.bundle),/BUNDLED_RUNTIME_PATH_INVALID/);
  }
  f.manifest.files=[...original.files,{path:'node_modules/Playwright/other.js',sha256:'0'.repeat(64),size:0}];f.writeManifest();
  assert.throws(()=>validateBundledRuntime(f.bundle),/BUNDLED_RUNTIME_PATH_INVALID/);
  f.manifest.files=original.files;f.manifest.nodeVersion='1.0.0';f.writeManifest();
  assert.throws(()=>validateBundledRuntime(f.bundle),/BUNDLED_RUNTIME_MANIFEST_INVALID/);
  f.manifest.nodeVersion=original.nodeVersion;f.writeManifest();rmSync(join(f.runtime,'node_modules/playwright/index.js'));
  assert.throws(()=>validateBundledRuntime(f.bundle),/BUNDLED_RUNTIME_FILE_MISSING/);
});

test('unexpected persistent content blocks provisioning and verify-only never creates a runtime',t=>{
  const f=fixture(t),description=validateBundledRuntime(f.bundle);
  assert.throws(()=>provisionBundledRuntime({bundleRoot:f.bundle,stationState:f.stationState,verifyOnly:true}),/MANAGED_RUNTIME_NOT_INSTALLED/);
  const target=join(f.stationState,'managed-runtime',description.runtimeDigest);mkdirSync(target,{recursive:true});
  writeFileSync(join(target,'unknown-file.txt'),'keep');
  assert.throws(()=>provisionBundledRuntime({bundleRoot:f.bundle,stationState:f.stationState}),/MANAGED_RUNTIME_UNEXPECTED_FILE/);
  assert.equal(readFileSync(join(target,'unknown-file.txt'),'utf8'),'keep');
});

test('runtime hardlinks are rejected instead of sharing mutable bytes',t=>{
  const f=fixture(t);linkSync(join(f.runtime,'node.exe'),join(f.base,'node-link.exe'));
  assert.throws(()=>validateBundledRuntime(f.bundle),/MANAGED_RUNTIME_UNSAFE_FILE/);
});

test('directory links cannot redirect bundled or persistent runtime paths',t=>{
  const f=fixture(t),outside=join(f.base,'outside');mkdirSync(outside);
  const modules=join(f.runtime,'node_modules');renameSync(modules,join(outside,'modules'));
  symlinkSync(join(outside,'modules'),modules,process.platform==='win32'?'junction':'dir');
  assert.throws(()=>validateBundledRuntime(f.bundle),/MANAGED_RUNTIME_UNSAFE_FILE/);
  rmSync(modules);renameSync(join(outside,'modules'),modules);
  symlinkSync(outside,join(f.stationState,'managed-runtime'),process.platform==='win32'?'junction':'dir');
  assert.throws(()=>provisionBundledRuntime({bundleRoot:f.bundle,stationState:f.stationState}),/MANAGED_RUNTIME_UNSAFE_DIRECTORY/);
});

test('manifest hash consistency cannot disguise a different JavaScript package identity',t=>{
  const f=fixture(t),relative='node_modules/playwright/package.json',bytes=Buffer.from(JSON.stringify({name:'other-package',version:RUNTIME_VERSIONS.playwright}));
  writeFileSync(join(f.runtime,relative),bytes);const row=f.manifest.files.find(item=>item.path===relative);row.sha256=sha(bytes);row.size=bytes.length;f.writeManifest();
  assert.throws(()=>validateBundledRuntime(f.bundle),/BUNDLED_RUNTIME_PACKAGE_INVALID/);
});
