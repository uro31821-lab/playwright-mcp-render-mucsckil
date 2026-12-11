import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {mkdtempSync,realpathSync,readFileSync,rmSync,existsSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {crc32,deflateSync} from 'node:zlib';
import {bindInfographicIntent} from './infographic-contract.mjs';
import {openInfographicLedger} from './infographic-ledger.mjs';

const key=Buffer.alloc(32,17),binding='a'.repeat(64);
const intent={operationId:'00000000-0000-4000-8000-000000000001',chatBindingSha256:binding,
  notebookId:'00000000-0000-4000-8000-000000000002',sourceSha256:'b'.repeat(64),
  preferences:{language:'ko',orientation:'portrait',detail:'standard',prompt:'Private synthetic prompt 827631'},
  expiresAt:2000};
const alternate={...intent,operationId:'00000000-0000-4000-8000-000000000003'};
const win=process.platform==='win32';
function fixture(t,capacity=1024){
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'JH infographic replay ')));
  chmodSync(dir,0o700);
  const file=join(dir,'private-infographic-replay.sqlite');
  let now=1000;
  const handles=new Set();
  t.after(()=>{for(const h of handles)h.close();rmSync(dir,{recursive:true,force:true});});
  const open=(create=false,k=key)=>{
    const h=openInfographicLedger(dir,k,{create,capacity,clock:()=>now});handles.add(h);return h;
  };
  return {dir,file,open,close(h){h.close();handles.delete(h);},tick(n){now+=n;}};
}
function safe(r,expected){
  assert.equal(r.status,expected);
  for(const k of ['startsGeneration','deliveryAuthorized','providerVerified','sourceVerified'])
    assert.equal(r[k],false);
  return r;
}
function artifact(pixel=1){
  const header=Buffer.alloc(13);header.writeUInt32BE(1,0);header.writeUInt32BE(1,4);header[8]=8;header[9]=2;
  const chunk=(type,data)=>{
    const h=Buffer.alloc(8);h.writeUInt32BE(data.length);h.write(type,4,'ascii');
    const b=Buffer.concat([h,data]),c=Buffer.alloc(4);c.writeUInt32BE(crc32(b.subarray(4)));
    return Buffer.concat([b,c]);
  };
  const bytes=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),
    chunk('IDAT',deflateSync(Buffer.from([0,pixel,20,30]))),chunk('IEND',Buffer.alloc(0))]);
  const receipt={operationId:intent.operationId,requestDigest:bindInfographicIntent(intent).requestDigest,
    notebookId:intent.notebookId,sourceSha256:intent.sourceSha256,
    artifactSha256:createHash('sha256').update(bytes).digest('hex'),byteLength:bytes.length};
  return {receipt,bytes};
}
test('ledger initialization is exclusive; missing or wrong key never silently creates another history',{skip:win},t=>{
  const f=fixture(t);
  assert.throws(()=>f.open(),/infographic_ledger_unavailable/);
  assert.equal(existsSync(f.file),false);
  const h=f.open(true);
  safe(h.prepare(intent,binding),'prepared_only');
  assert.throws(()=>f.open(true),/infographic_ledger_unavailable/);
  f.close(h);
  assert.throws(()=>f.open(false,Buffer.alloc(32,18)),/infographic_ledger_unavailable/);
  const reopened=f.open();
  safe(reopened.recover(intent,binding),'prepared_only');
  const stored=readFileSync(f.file);
  for(const text of [intent.operationId,intent.notebookId,intent.sourceSha256,binding,intent.preferences.prompt,
    bindInfographicIntent(intent).requestDigest])
    assert.equal(stored.includes(Buffer.from(text)),false,'raw request data must not be stored');
});
test('two connections and restart retain one atomic reservation, reject changed IDs, expiry and chat',{skip:win},t=>{
  const f=fixture(t);
  const a=f.open(true),b=f.open();
  safe(a.reserve(intent,binding),'operation_unavailable');
  safe(a.prepare(intent,binding),'prepared_only');
  safe(b.prepare(intent,binding),'prepared_only');
  safe(a.prepare(alternate,binding),'operation_unavailable');
  safe(a.prepare({...intent,expiresAt:2100},binding),'operation_unavailable');
  safe(a.prepare({...intent,preferences:{...intent.preferences,prompt:'changed'}},binding),'operation_unavailable');
  safe(b.recover(intent,'f'.repeat(64)),'operation_unavailable');
  safe(b.recover({...intent,chatBindingSha256:'f'.repeat(64)},'f'.repeat(64)),'operation_unavailable');
  assert.equal(safe(a.reserve(intent,binding),'reservation_recorded').reservationRecorded,true);
  assert.equal(safe(b.reserve(intent,binding),'original_generation_status_required').reservationRecorded,undefined);
  f.close(a);f.close(b);
  const c=f.open();
  safe(c.recover(intent,binding),'original_generation_status_required');
  safe(c.markUncertain(intent,binding),'original_generation_status_required');
  safe(c.reserve(intent,binding),'original_generation_status_required');
  safe(c.cancel(intent,binding),'original_generation_status_required');
  f.tick(1000);
  safe(c.recover(intent,binding),'operation_expired');
  safe(c.reserve(intent,binding),'operation_expired');
  safe(c.prepare({...alternate,expiresAt:3000},binding),'operation_unavailable');
});
test('independent processes contend for the same persisted reservation',{skip:win,timeout:30000},async t=>{
  const f=fixture(t),h=f.open(true);
  safe(h.prepare(intent,binding),'prepared_only');
  f.close(h);
  const moduleUrl=new URL('./infographic-ledger.mjs',import.meta.url).href;
  const childCode="import {readFileSync} from 'node:fs';import {openInfographicLedger} from "+JSON.stringify(moduleUrl)+";"+
    "const input=JSON.parse(readFileSync(0,'utf8'));const h=openInfographicLedger(input.dir,Buffer.from(input.key,'hex'),{clock:()=>1000});"+
    "try{console.log(JSON.stringify(h.reserve(input.intent,input.binding)));}finally{h.close();}";
  function contend(){
    return new Promise((accept,reject)=>{
      const child=spawn(process.execPath,['--input-type=module','-e',childCode],{stdio:['pipe','pipe','pipe']});
      let out='',err='';child.stdout.on('data',v=>out+=v);child.stderr.on('data',v=>err+=v);
      child.once('error',reject);
      child.once('close',code=>{
        if(code!==0){reject(Error('synthetic child failed: '+err));return;}
        try{accept(JSON.parse(out));}catch(error){reject(error);}
      });
      child.stdin.on('error',reject);
      child.stdin.end(JSON.stringify({dir:f.dir,key:key.toString('hex'),intent,binding}));
    });
  }
  const observed=await Promise.all([contend(),contend()]);
  assert.equal(observed.filter(x=>x.reservationRecorded===true).length,1);
  assert.deepEqual(observed.map(x=>x.status).sort(),['original_generation_status_required','reservation_recorded']);
  for(const r of observed)safe(r,r.status);
  safe(f.open().recover(intent,binding),'original_generation_status_required');
});
test('receipt is accepted only after a recorded reservation, matching PNG and original request; never replaced',{skip:win},t=>{
  const f=fixture(t),h=f.open(true),{receipt,bytes}=artifact();
  safe(h.prepare(intent,binding),'prepared_only');
  safe(h.recordArtifact(intent,binding,receipt,bytes),'prepared_only');
  safe(h.reserve(intent,binding),'reservation_recorded');
  safe(h.markUncertain(intent,binding),'original_generation_status_required');
  safe(h.recordArtifact(intent,binding,{...receipt,sourceSha256:'d'.repeat(64)},bytes),'receipt_unverified');
  safe(h.recordArtifact(intent,binding,receipt,Buffer.from('bad image')),'png_unverified');
  safe(h.recordArtifact(intent,'f'.repeat(64),receipt,bytes),'operation_unavailable');
  safe(h.recordArtifact(intent,binding,receipt,bytes),'original_artifact_recorded');
  f.close(h);const reopened=f.open();
  safe(reopened.recover(intent,binding),'original_artifact_required');
  safe(reopened.reserve(intent,binding),'original_artifact_required');
  safe(reopened.recordArtifact(intent,binding,receipt,bytes),'original_artifact_recorded');
  const different=artifact(2);
  safe(reopened.recordArtifact(intent,binding,different.receipt,different.bytes),'receipt_unverified');
  f.tick(1000);
  safe(reopened.recordArtifact(intent,binding,receipt,bytes),'operation_expired');
});
test('cancel and expiry never erase replay history; capacity refuses new work rather than dropping tombstones',{skip:win},t=>{
  const f=fixture(t,1),h=f.open(true);
  safe(h.prepare(intent,binding),'prepared_only');
  safe(h.cancel(intent,binding),'operation_cancelled');
  safe(h.reserve(intent,binding),'operation_cancelled');
  f.tick(1000);
  safe(h.prepare({...alternate,expiresAt:3000},binding),'operation_unavailable');
  safe(h.prepare({...alternate,expiresAt:3000,preferences:{...intent.preferences,prompt:'new'}},binding),'ledger_full');
  f.close(h);
  safe(f.open().recover(intent,binding),'operation_expired');
});
