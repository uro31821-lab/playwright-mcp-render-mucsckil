import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {crc32,deflateSync} from 'node:zlib';
import {bindInfographicIntent,classifyInfographicRecovery,inspectBoundInfographic} from './infographic-contract.mjs';

const binding='a'.repeat(64);
const now=1000;
const input={operationId:'00000000-0000-4000-8000-000000000001',chatBindingSha256:binding,
  notebookId:'00000000-0000-4000-8000-000000000002',sourceSha256:'b'.repeat(64),
  preferences:{language:'ko',orientation:'portrait',detail:'standard',prompt:'Synthetic source only'},expiresAt:2000};
function fixture(state='artifact_received'){
  const bound=bindInfographicIntent(input);
  assert(bound);
  const record={...bound,state};
  const header=Buffer.alloc(13);header.writeUInt32BE(1,0);header.writeUInt32BE(1,4);header[8]=8;header[9]=2;
  const chunk=(type,data)=>{
    const h=Buffer.alloc(8);h.writeUInt32BE(data.length);h.write(type,4,'ascii');
    const b=Buffer.concat([h,data]);const crc=Buffer.alloc(4);crc.writeUInt32BE(crc32(b.subarray(4)));
    return Buffer.concat([b,crc]);
  };
  const bytes=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),
    chunk('IDAT',deflateSync(Buffer.from([0,20,30,40]))),chunk('IEND',Buffer.alloc(0))]);
  const receipt={operationId:input.operationId,requestDigest:bound.requestDigest,notebookId:input.notebookId,
    sourceSha256:input.sourceSha256,artifactSha256:createHash('sha256').update(bytes).digest('hex'),byteLength:bytes.length};
  return {record,receipt,bytes,bound};
}
function noAuthority(report){
  assert.equal(report.startsGeneration,false);
  assert.equal(report.deliveryAuthorized,false);
  assert.equal(report.providerVerified,false);
  assert.equal(report.sourceVerified,false);
}
test('request digest binds exact notebook, original source, chat, settings and expiry',()=>{
  const base=bindInfographicIntent(input);assert(base);
  assert.deepEqual(bindInfographicIntent({...input,preferences:{prompt:input.preferences.prompt,
    detail:'standard',orientation:'portrait',language:'ko'}}),base);
  for(const changed of [{chatBindingSha256:'c'.repeat(64)},{sourceSha256:'d'.repeat(64)},
    {operationId:input.notebookId},{notebookId:input.operationId},{expiresAt:2001},
    {preferences:{...input.preferences,orientation:'square'}},{preferences:{...input.preferences,prompt:'different'}}]){
    const next=bindInfographicIntent({...input,...changed});assert(next);assert.notEqual(next.requestDigest,base.requestDigest);
  }
  assert(Object.isFrozen(base.intent));assert(Object.isFrozen(base.intent.preferences));
  for(const changed of [{sourceSha256:'bad'},{chatBindingSha256:''},{expiresAt:-1},{expiresAt:2.5},
    {notebookId:'https://example.test/notebook'},{operationId:[input.operationId]},
    {sourceSha256:[input.sourceSha256]},{chatBindingSha256:[binding]},{preferences:{...input.preferences,detail:'unknown'}},
    {preferences:{...input.preferences,prompt:'x'.repeat(2001)}},{extra:true}])
    assert.equal(bindInfographicIntent({...input,...changed}),null);
});
test('original request recovery never authorizes another generation, even with missing or uncertain history',()=>{
  const pairs=[['prepared','prepared_only'],['generation_started','original_generation_status_required'],
    ['generation_uncertain','original_generation_status_required'],['artifact_received','original_artifact_required'],
    ['cancelled','operation_cancelled']];
  for(const [state,expected] of pairs){
    const {record}=fixture(state);const r=classifyInfographicRecovery(record,binding,input.operationId,now);
    assert.equal(r.status,expected);noAuthority(r);
  }
  const {record}=fixture();
  for(const r of [classifyInfographicRecovery(null,binding,input.operationId,now),
    classifyInfographicRecovery(record,'f'.repeat(64),input.operationId,now),
    classifyInfographicRecovery(record,binding,input.notebookId,now),
    classifyInfographicRecovery({...record,requestDigest:'0'.repeat(64)},binding,input.operationId,now)]){
    assert.equal(r.status,'operation_unavailable');noAuthority(r);
  }
  const expired=classifyInfographicRecovery(record,binding,input.operationId,2000);
  assert.equal(expired.status,'operation_expired');noAuthority(expired);
});
test('a matching original PNG receipt verifies only structure and binding, never provider or delivery',()=>{
  const {record,receipt,bytes}=fixture();
  const report=inspectBoundInfographic(record,binding,receipt,bytes,now);
  assert.equal(report.status,'bound_png_structure_verified');assert.equal(report.sha256,receipt.artifactSha256);
  assert.equal(report.width,1);assert.equal(report.height,1);assert.equal(report.byteLength,bytes.length);
  assert.equal(report.receiptBindingVerified,true);noAuthority(report);
  assert.deepEqual(inspectBoundInfographic(record,binding,receipt,bytes,now),report);
  for(const changed of [{operationId:input.notebookId},{notebookId:input.operationId},{sourceSha256:'c'.repeat(64)},
    {requestDigest:'0'.repeat(64)},{artifactSha256:'e'.repeat(64)},{artifactSha256:[receipt.artifactSha256]},{byteLength:bytes.length+1},{providerVerified:true}]){
    const r=inspectBoundInfographic(record,binding,{...receipt,...changed},bytes,now);
    assert.equal(r.status,'receipt_unverified');noAuthority(r);assert.equal(r.sha256,undefined);
  }
  const wrongChat=inspectBoundInfographic(record,'f'.repeat(64),receipt,bytes,now);
  assert.equal(wrongChat.status,'operation_unavailable');noAuthority(wrongChat);
  const old=inspectBoundInfographic(record,binding,receipt,bytes,2000);
  assert.equal(old.status,'operation_expired');noAuthority(old);
  const early=inspectBoundInfographic({...record,state:'generation_uncertain'},binding,receipt,bytes,now);
  assert.equal(early.status,'original_artifact_required');noAuthority(early);
  const invalid=inspectBoundInfographic(record,binding,receipt,Buffer.from('<html>not a PNG</html>'),now);
  assert.equal(invalid.status,'png_unverified');noAuthority(invalid);
  const altered=Buffer.from(bytes);altered[altered.length-1]^=1;
  assert.equal(inspectBoundInfographic(record,binding,receipt,altered,now).status,'png_unverified');
});
