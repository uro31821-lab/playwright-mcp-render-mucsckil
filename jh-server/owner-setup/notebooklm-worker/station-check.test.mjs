import assert from 'node:assert/strict';
import test from 'node:test';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {mkdtempSync,realpathSync,readFileSync,writeFileSync,mkdirSync,rmSync,readdirSync,linkSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {Readable} from 'node:stream';
import {inspectInstallation} from './station-check.mjs';
import {REVIEWED_WORKER} from './auto-start.mjs';
import {createWatchRuntime} from './worker.mjs';

test('offline checks identify missing, changed, unsafe and multiple installs without running local code',t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'JH 검토 ')));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const dir=join(root,'private-name');mkdirSync(dir);
  const inspect=()=>inspectInstallation(root);
  writeFileSync(join(dir,'owner.local.json'),'PRIVATE invalid JSON');
  for(const name of [...Object.keys(REVIEWED_WORKER),'auto-start.mjs'])
    writeFileSync(join(dir,name),readFileSync(new URL(name,import.meta.url),'utf8').replaceAll('\r\n','\n'));
  const before=readdirSync(dir);
  assert.equal(inspect().status,'reviewed_files_match');
  assert.equal(inspect().driveClient,'unknown');assert.equal(inspect().receiverReadyVerified,false);
  assert.deepEqual(readdirSync(dir),before);
  rmSync(join(dir,'watch-lock.mjs'));writeFileSync(join(dir,'worker.mjs'),'throw Error("PRIVATE");');
  const r=inspect();assert.deepEqual(r.missing,['watch-lock.mjs']);assert.deepEqual(r.different,['worker.mjs']);
  assert.doesNotMatch(JSON.stringify(r),/private-name|PRIVATE/);
  const other=join(root,'other');mkdirSync(other);
  for(const name of ['worker.mjs','owner.local.json'])writeFileSync(join(other,name),'');
  assert.equal(inspect().status,'multiple_installations');
  rmSync(other,{recursive:true});linkSync(join(dir,'worker.mjs'),join(dir,'alias'));
  assert.equal(inspect().status,'layout_unverified');
});

const settings={ownerEmail:'owner@example.test'};
const data=Buffer.from('%PDF-1.4\nsource\n%%EOF');
const hash=alg=>createHash(alg).update(data).digest('hex');
const source={fileId:'fixture',fileName:'Private.pdf',byteLength:data.length,sha256:hash('sha256')};
function fixture(extract){
  const calls=[],owner={emailAddress:settings.ownerEmail,me:true};
  const drive={about:{get:async()=>({data:{user:owner}})},
    permissions:{list:async()=>({data:{permissions:[{type:'user',role:'owner',emailAddress:owner.emailAddress}]}})},
    files:{get:async args=>{
      calls.push(args.alt||'metadata');
      return {data:args.alt?Readable.from([Buffer.from(data)]):{id:source.fileId,name:source.fileName,
        mimeType:'application/pdf',size:data.length,sha256Checksum:source.sha256,md5Checksum:hash('md5'),
        version:'1',trashed:false,shared:false,ownedByMe:true,owners:[owner],capabilities:{canDownload:true}}};
    }}};
  const host=createWatchRuntime({settings,drive,extract,visit:async()=> 'no_exact_title_observed',
    post:async msg=>{calls.push(msg.operation);return {status:'server_reachable',readOnly:true,startsNewWork:false};}});
  return {host,calls,drive};
}
test('source preflight reads once, wipes bytes even on extraction failure and never claims or reports an import',async()=>{
  for(const readable of [true,false]){
    let seen;
    const {host,calls}=fixture(bytes=>{seen=bytes;return readable?'private text':'';});
    await assert.rejects(host.check({...source,url:'https://invalid.test'}),/drive_claim_unverified/);
    assert.deepEqual(calls,[]);
    const pending=host.check(source);
    await assert.rejects(host.check({...source,fileId:'other'}),/worker_already_running/);
    if(readable){
      const result=await pending;
      assert.equal(result.status,'source_check_verified');assert.equal(result.importVerified,false);
      assert.equal(result.privateDriveReceiverReady,false);assert.equal(result.startsNewWork,false);
      assert.doesNotMatch(JSON.stringify(result),/Private.pdf|private text|fixture|example.test/);
    }else await assert.rejects(pending,/original_text_unavailable/);
    assert.deepEqual(calls,['probe','metadata','media','metadata']);
    assert.deepEqual(seen,Buffer.alloc(data.length));
  }
});
test('a stalled authorization cannot indefinitely hold a no-work account check',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {host,drive,calls}=fixture();
  const started=Promise.withResolvers();
  drive.about.get=(_,options)=>{started.resolve(options.signal);return new Promise(()=>{});};
  const checking=host.check(),signal=await started.promise;
  t.mock.timers.tick(20000);
  await assert.rejects(checking,/drive_read_unavailable/);
  assert.equal(signal.aborted,true);assert.deepEqual(calls,['probe']);
  assert.equal(host.status().driveOwnerVerified,false);
});
