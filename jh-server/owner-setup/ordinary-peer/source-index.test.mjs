import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {openPeerService} from './peer-service.mjs';

import {sourceIndex} from './source-index.mjs';
const now='2026-12-15T00:00:00.000Z';
const query={domain:'orchestration',operation:'jh_source_index_v1'};
test('only scoped, recent receipts; index never attests a successful outcome',()=>{
 const e={source:'host_verified',engine:'jh-agent',taskId:'host-task-1',eventId:'hidden',timestamp:now,outcome:'observed',operation:'jh_src_06_'+'b'.repeat(64)};
 const events={a:e,b:{...e,timestamp:'2026-10-01T00:00:00Z'},c:{...e,outcome:'blocked'},d:{...e,source:'unknown'}};
 const {sourceIndex:v}=sourceIndex({events},query,now);
 assert.equal(v.groups['06'].attestations,1);
 assert.equal(v.excluded,1);assert(!v.independentlyVerified);assert(!JSON.stringify(v).includes('hidden'));
 assert.deepEqual(sourceIndex({events},{...query,domain:'device'},now),{});

});
test('server reads retained peer results on demand, authenticates, and exposes only summary',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'owner-index-'));
 const previous=process.env.JH_HOST_MEMORY_BRIDGE;
 process.env.JH_HOST_MEMORY_BRIDGE='EXPLICIT_OWNER_HOST_MEMORY_V1';
 const config={stateDir:dir,accountDigest:'test-owner',serverOrigin:'https://example.invalid'};
 const create=()=>openPeerService({config,noticeJson:JSON.stringify({event:'fixture',pickup:'private'}),recordPilot(){}});
 let c=create();
 t.after(async()=>{c.close();if(previous===undefined)delete process.env.JH_HOST_MEMORY_BRIDGE;else process.env.JH_HOST_MEMORY_BRIDGE=previous;await rm(dir,{recursive:true,force:true})});
 const session=()=>({owner:config.accountDigest,aud:config.serverOrigin,client:'test'});
 const request={actor:'assistant_management',requester:'development',question:'운영 증거 수집 현황',purpose:'test'};
 assert.ok((await c.ask(request,()=>({}))).isError);
 assert.equal((await c.ask(request,session)).structuredContent.summary.retainedPeerResults,0);
 const x={...request,actor:'preparation',question:'필요 10개, 실입고 4개, 예정 2개면 지금 부족량은?',retryKey:'test-retry-123456789'};
 await c.ask(x,session);await c.ask(x,session);
 assert.equal((await c.ask(request,session)).structuredContent.summary.retainedPeerResults,1);
 c.close();c=create();
 const summary=(await c.ask(request,session)).structuredContent.summary;
 assert.equal(summary.retainedPeerResults,1);
 assert(!JSON.stringify(summary).includes('실입고'));
 assert.equal(summary.independentlyVerified,false);
});
test('one case, release and two distinct source digests required for each group',()=>{
 for(const group of ['04','06','07','08','09','11']){
  const a={engine:'jh-agent',taskId:'host-task-1',source:'host_verified',operation:'jh_src_'+group+'_'+'1'.repeat(64),
    timestamp:now,outcome:'observed',domain:'orchestration',evidenceRefs:['source:a_'+'2'.repeat(64),'sha256:'+'3'.repeat(64)]};
  const b={...a,evidenceRefs:['source:b_'+'2'.repeat(64),'sha256:'+'4'.repeat(64)]};
  const count=events=>sourceIndex({events},query,now).sourceIndex.groups[group].paired;
  assert.equal(count({a,b}),1);assert.equal(count({a}),0);
  assert.equal(count({a,b:{...b,operation:b.operation.slice(0,-1)+'9'}}),0);
  assert.equal(count({a,b,c:{...a,evidenceRefs:[a.evidenceRefs[0],'sha256:'+'5'.repeat(64)]}}),0);
 }
});

import {DatabaseSync} from 'node:sqlite';
import {openSourceMonitor} from './source-index.mjs';
import {observeStage} from './producer-events.mjs';
import {FileLearningStore} from '../operational-learning/store.mjs';
test('on-demand monitor never schedules or persists snapshots and keeps security events',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'scope-'));
 const db=new DatabaseSync(':memory:');
 const owner='test-monitor';
 const prev=process.env.JH_HOST_MEMORY_BRIDGE;
 process.env.JH_HOST_MEMORY_BRIDGE='EXPLICIT_OWNER_HOST_MEMORY_V1';
 let monitor;
 t.after(async()=>{monitor?.close();db.close();if(prev===undefined)delete process.env.JH_HOST_MEMORY_BRIDGE;else process.env.JH_HOST_MEMORY_BRIDGE=prev;await rm(dir,{recursive:true,force:true});});
 db.exec("CREATE TABLE peer_requests(owner,received_at,reply);CREATE TABLE peer_role_work(owner,issued_at,result);CREATE TABLE source_rollup_v1(owner,summary);INSERT INTO source_rollup_v1 VALUES('test-monitor','unchanged')");
 const timer=t.mock.method(globalThis,'setInterval',()=>{throw Error('unexpected timer')});
 const read=t.mock.method(FileLearningStore.prototype,'read');
 monitor=openSourceMonitor({accountDigest:owner,stateDir:dir},db);
 assert.ok(monitor);assert.equal(timer.mock.callCount(),0);assert.equal(read.mock.callCount(),0);
 const stages=()=>db.prepare('SELECT stage FROM jh_stage_v1').all().map(x=>x.stage).sort();
 for(const stage of ['exploreReview','pcComplete','pcMatched','phoneFrameReferenced','selectionChecked','deviceApplied','deviceFailed','generationCurrent','authorizedRead','runtimeFiles','serverRevision'])observeStage(owner,stage,['ref'],'test');
 assert.deepEqual(stages(),[]);
 for(const stage of ['generationChanged','oldGenerationBlocked'])observeStage(owner,stage,['ref'],'test');
 assert.deepEqual(stages(),['generationChanged','oldGenerationBlocked']);
 const before=db.prepare('SELECT total_changes() AS n').get().n;
 for(let i=1;i<=2;i++){
  const s=(await monitor.status()).structuredContent.summary;
  assert.equal(s.backgroundCollection,false);assert.equal(s.mode,'on_request');assert.equal(s.stageCapture,'security_only');
  assert.equal(s.intervalMs,0);assert.equal(s.rollupWrites,false);assert.equal(read.mock.callCount(),i);
 }
 assert.equal(db.prepare('SELECT total_changes() AS n').get().n,before);
 assert.equal(db.prepare('SELECT summary FROM source_rollup_v1').get().summary,'unchanged');
 monitor.close();assert.ok((await monitor.status()).isError);
});
