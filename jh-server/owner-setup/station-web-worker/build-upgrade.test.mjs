import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync,spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {buildUpgradeBundle,UPGRADE_BASE_COMMIT,UPGRADE_SEARCH_COMMIT,UPGRADE_RECEIVER_COMMIT,UPGRADE_RECEIVER_MANIFEST_SHA256,
  UPGRADE_PHONE_COMMIT,UPGRADE_PHONE_RUNTIME_ID,UPGRADE_CONTINUATION_COMMIT,UPGRADE_CONTINUATION_RUNTIME_ID,
  UPGRADE_CONTINUATION_MANIFEST_SHA256,pinnedContinuationManifest,verifyContinuationManifest} from './build-upgrade.mjs';
import {UPGRADE_REQUIRED_FILES,readUpgradeBundle} from './upgrade-station.mjs';

const repository=resolve(dirname(fileURLToPath(import.meta.url)),'../../..');
const prefix='jh-server/owner-setup/';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const git=(args,cwd=repository)=>execFileSync('git',args,{cwd,stdio:['ignore','pipe','pipe']});
const rootFor=t=>{const root=mkdtempSync(join(tmpdir(),'jh-upgrade-build-'));t.after(()=>rmSync(root,{recursive:true,force:true}));return root;};

test('continuation pins reconstruct the exact delivered 22 files and four predecessor sets',()=>{
  const manifest=pinnedContinuationManifest();
  const digest=hash(Buffer.from(JSON.stringify(manifest,null,2)+'\n'));
  assert.equal(digest,'4861b399aacdc1e5686390768240e32341d10c62530bd6df3999c032e9a9d4dd');
  assert.equal(UPGRADE_CONTINUATION_MANIFEST_SHA256,digest);
  assert.equal(UPGRADE_CONTINUATION_RUNTIME_ID,'4861b399aacdc1e5');
  assert.equal(UPGRADE_CONTINUATION_COMMIT,'0e244ae79223752e69736edda10141552d2b90e1');
  assert.deepEqual(manifest.previous.map(item=>item.files.length),[9,9,16,22]);
  assert.equal(manifest.files.length,22);
  assert.deepEqual(manifest.files.map(file=>file.path),[...UPGRADE_REQUIRED_FILES].sort());
  assert.doesNotThrow(()=>verifyContinuationManifest(manifest));
});

test('continuation rejects missing, added, reordered, substituted and partially updated files or history',()=>{
  for(const mutate of [
    data=>data.files.pop(),
    data=>data.files.push({path:'station-web-worker/unapproved.mjs',sha256:'f'.repeat(64)}),
    data=>data.files.reverse(),
    data=>{data.files.find(file=>file.path.endsWith('/checkout-profiles.json')).sha256='0'.repeat(64);},
    data=>{data.files[5]=data.previous[3].files[5];},
    data=>data.previous.shift(),
    data=>data.previous.reverse(),
    data=>{data.previous[0].files[0].sha256='0'.repeat(64);},
  ]) {
    const data=pinnedContinuationManifest();
    mutate(data);
    assert.throws(()=>verifyContinuationManifest(data),/BUILD_UPGRADE_BASELINE_MISMATCH/);
  }
  assert.doesNotThrow(()=>verifyContinuationManifest(pinnedContinuationManifest()));
});

test('continuation pins cannot replace missing source history or produce an unverified bundle',async t=>{
  const root=rootFor(t),output=join(root,'unverified');
  await assert.rejects(buildUpgradeBundle({repositoryRoot:join(root,'missing-history'),output}),/BUILD_UPGRADE_GIT_UNAVAILABLE/);
  assert.equal(existsSync(output),false);
});

test('upgrade builder packages exact candidate Git bytes and all five pinned baselines without a new runtime',async t=>{
  const root=rootFor(t),output=join(root,'delivery'),sourceCommit=git(['rev-parse','HEAD']).toString().trim();
  const result=await buildUpgradeBundle({output,expectedCommit:sourceCommit});
  const descriptor=readUpgradeBundle(output),source=JSON.parse(readFileSync(join(output,'BUILD-SOURCES.json')));
  assert.equal(result.sourceCommit,sourceCommit);assert.equal(result.candidateId,descriptor.candidateId);
  assert.equal(result.manifestSha256,descriptor.digest);assert.equal(result.runtimeIncluded,false);
  assert.equal(result.serverVerification,'NOT_RUN');assert.equal(result.pcExecution,'NOT_RUN');
  assert.deepEqual(result.previousFileCounts,[9,9,16,22,22]);
  assert.deepEqual(readdirSync(output).sort(),['BUILD-SOURCES.json','data','install.mjs','managed-runtime.mjs',
    'repair-search.mjs','upgrade-manifest.json','upgrade-station.mjs','사용안내.txt','실행.cmd'].sort());
  const launcher=readFileSync(join(output,'실행.cmd'));
  assert.deepEqual(launcher,git(['show',sourceCommit+':'+prefix+'station-web-worker/upgrade-station.cmd']));
  assert.equal([...launcher].some(byte=>byte>127),false);
  assert.equal(launcher.toString('ascii').replace(/\r\n/gu,'').includes('\n'),false);
  assert.match(launcher.toString('ascii'),/RESULT-/u);
  assert.equal(source.approvedBaseline.baseCommit,UPGRADE_BASE_COMMIT);
  assert.equal(source.approvedBaseline.searchCommit,UPGRADE_SEARCH_COMMIT);
  assert.equal(source.approvedBaseline.receiverCommit,UPGRADE_RECEIVER_COMMIT);
  assert.equal(source.approvedBaseline.receiverManifestSha256,UPGRADE_RECEIVER_MANIFEST_SHA256);
  for(const file of descriptor.manifest.files) {
    const bytes=readFileSync(join(output,'data',file.path));
    assert.deepEqual(bytes,git(['show',sourceCommit+':'+prefix+file.path]),file.path);
    assert.equal(hash(bytes),file.sha256);
  }
  assert.equal(result.payloadFileCount,UPGRADE_REQUIRED_FILES.length);
  for(const path of ['station-web-worker/phone-client.mjs','station-web/phone-contract.mjs'])
    assert.ok(descriptor.manifest.files.some(file=>file.path===path),'phone runtime is included in the reviewed upgrade: '+path);
  assert.deepEqual(JSON.parse(readFileSync(join(output,'data','station-web-worker','checkout-profiles.json'))),[]);
  for(let index=0;index<2;index++)for(const file of descriptor.manifest.previous[index].files) {
    const revision=index===1&&file.path==='station-web-worker/browser.mjs'?UPGRADE_SEARCH_COMMIT:UPGRADE_BASE_COMMIT;
    assert.equal(hash(git(['show',revision+':'+prefix+file.path])),file.sha256);
  }
  assert.notEqual(descriptor.manifest.previous[0].files.find(file=>file.path.endsWith('/browser.mjs')).sha256,
    descriptor.manifest.previous[1].files.find(file=>file.path.endsWith('/browser.mjs')).sha256);
  const released=descriptor.manifest.previous[2].files;
  assert.equal(released.length,16,'the approved predecessor remains the exact delivered sixteen-file receiver');
  assert.ok(released.every(file=>!file.path.includes('phone-')),'new phone modules cannot be promoted into the approved old baseline');
  assert.deepEqual(source.approvedBaseline.receiverFiles.map(({path,sha256})=>({path,sha256})),released);
  for(const {path,blob,sha256} of source.approvedBaseline.receiverFiles) {
    const revision=UPGRADE_RECEIVER_COMMIT+':'+prefix+path;
    assert.equal(git(['rev-parse',revision]).toString().trim(),blob,path+' Git blob');
    assert.equal(hash(git(['show',revision])),sha256,path+' Git bytes');
  }
  // This is the exact delivered manifest, including its two earlier baselines.
  // Reconstruct it without depending on a local release ZIP in Windows CI.
  const deliveredManifest={version:1,operation:'upgrade_station_receiver',taskName:'JHStation-PublicWeb',
    previous:descriptor.manifest.previous.slice(0,2),files:released};
  assert.equal(hash(Buffer.from(JSON.stringify(deliveredManifest,null,2)+'\n')),UPGRADE_RECEIVER_MANIFEST_SHA256);
  assert.notEqual(descriptor.candidateId,UPGRADE_RECEIVER_MANIFEST_SHA256.slice(0,16),
    'the next bundle has a distinct manifest identity even when its payload bytes are unchanged');
  const phone=descriptor.manifest.previous[3].files;
  assert.equal(phone.length,22,'the installed phone-ready receiver is an exact additional predecessor');
  assert.equal(source.approvedBaseline.phoneCommit,UPGRADE_PHONE_COMMIT);
  assert.equal(source.approvedBaseline.phoneRuntimeId,UPGRADE_PHONE_RUNTIME_ID);
  assert.deepEqual(source.approvedBaseline.phoneFiles.map(({path,sha256})=>({path,sha256})),phone);
  for(const {path,blob,sha256} of source.approvedBaseline.phoneFiles) {
    const revision=UPGRADE_PHONE_COMMIT+':'+prefix+path;
    assert.equal(git(['rev-parse',revision]).toString().trim(),blob,path+' phone Git blob');
    assert.equal(hash(git(['show',revision])),sha256,path+' phone Git bytes');
  }
  assert.notEqual(descriptor.candidateId,UPGRADE_PHONE_RUNTIME_ID,'the phone repair is a new exact delivery');
  const continuation=descriptor.manifest.previous[4].files;
  assert.equal(source.approvedBaseline.continuationCommit,UPGRADE_CONTINUATION_COMMIT);
  assert.equal(source.approvedBaseline.continuationRuntimeId,UPGRADE_CONTINUATION_RUNTIME_ID);
  assert.equal(source.approvedBaseline.continuationManifestSha256,UPGRADE_CONTINUATION_MANIFEST_SHA256);
  assert.deepEqual(source.approvedBaseline.continuationFiles.map(({path,sha256})=>({path,sha256})),continuation);
  assert.deepEqual({...deliveredManifest,previous:descriptor.manifest.previous.slice(0,4),files:continuation},
    pinnedContinuationManifest());
  for(const {path,blob,sha256} of source.approvedBaseline.continuationFiles) {
    const revision=UPGRADE_CONTINUATION_COMMIT+':'+prefix+path;
    assert.equal(git(['rev-parse',revision]).toString().trim(),blob,path+' continuation Git blob');
    assert.equal(hash(git(['show',revision])),sha256,path+' continuation Git bytes');
  }
  assert.notEqual(descriptor.candidateId,UPGRADE_CONTINUATION_RUNTIME_ID);
  writeFileSync(join(output,'data','station-web-worker','worker.mjs'),'tampered candidate');
  assert.throws(()=>readUpgradeBundle(output),/UPGRADE_PAYLOAD_HASH_MISMATCH/);
});

test('builder accepts only checkout EOL differences and rejects changed working source',async t=>{
  const root=rootFor(t),checkout=join(root,'checkout');
  git(['clone','--shared','--no-checkout','--quiet',repository,checkout]);
  const paths=[...new Set([...UPGRADE_REQUIRED_FILES,'station-web-worker/upgrade-station.cmd',
    'station-web-worker/upgrade-station.mjs','station-web-worker/repair-search.mjs'])];
  git(['checkout','HEAD','--',...paths.map(path=>prefix+path),prefix+'station-web-worker/.gitattributes'],checkout);
  const cmd=join(checkout,prefix+'station-web-worker/upgrade-station.cmd');
  assert.deepEqual(readFileSync(cmd),git(['show','HEAD:'+prefix+'station-web-worker/upgrade-station.cmd'],checkout));
  const status=spawnSync('git',['diff','--quiet','HEAD','--',prefix+'station-web-worker/upgrade-station.cmd'],{cwd:checkout}).status;
  t.diagnostic('Fresh checkout CMD canonical git-diff status: '+status+'; raw Git bytes are identical.');
  const worker=join(checkout,prefix+'station-web-worker/worker.mjs');
  writeFileSync(worker,readFileSync(worker,'utf8').replace(/\r?\n/gu,'\r\n'));
  const output=join(root,'crlf-delivery');
  await buildUpgradeBundle({output,repositoryRoot:checkout});
  assert.deepEqual(readFileSync(join(output,'data','station-web-worker','worker.mjs')),
    git(['show','HEAD:'+prefix+'station-web-worker/worker.mjs'],checkout));
  writeFileSync(worker,readFileSync(worker,'utf8')+'\r\n// uncommitted content change\r\n');
  await assert.rejects(buildUpgradeBundle({output:join(root,'changed-delivery'),repositoryRoot:checkout}),/BUILD_UPGRADE_SOURCE_CHANGED/);
});

test('builder refuses an existing output, wrong HEAD and caller-supplied previous installation hashes',async t=>{
  const root=rootFor(t),output=join(root,'existing');mkdirSync(output);
  writeFileSync(join(output,'keep.txt'),'original output');
  await assert.rejects(buildUpgradeBundle({output}),/BUILD_OUTPUT_ALREADY_EXISTS/);
  assert.equal(readFileSync(join(output,'keep.txt'),'utf8'),'original output');
  const wrong=join(root,'wrong-head');
  await assert.rejects(buildUpgradeBundle({output:wrong,expectedCommit:'0'.repeat(40)}),/BUILD_UPGRADE_COMMIT_MISMATCH/);
  assert.equal(existsSync(wrong),false);
  const arbitrary=join(root,'arbitrary-baseline');
  const result=spawnSync(process.execPath,[fileURLToPath(new URL('./build-upgrade.mjs',import.meta.url)),
    '--output',arbitrary,'--previous','arbitrary-installed-hashes.json'],{encoding:'utf8'});
  assert.equal(result.status,1);assert.match(result.stderr,/BUILD_UPGRADE_ARGUMENTS_INVALID/);
  assert.equal(existsSync(arbitrary),false);
});
