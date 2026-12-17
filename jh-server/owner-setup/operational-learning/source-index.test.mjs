import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {channel} from 'node:diagnostics_channel';
import {createServerLearning} from './server-runtime.mjs';
import {sourceIndex,observedRef} from './source-index.mjs';
const now='2026-12-15T00:00:00.000Z';
const query={domain:'orchestration',operation:'jh_source_index_v1'};
test('only scoped, recent receipts; index never attests a successful outcome',()=>{
 const e={source:'host_verified',engine:'jh-agent',taskId:'host-task-1',eventId:'hidden',timestamp:now,outcome:'observed',operation:'jh_src_06_'+'b'.repeat(64)};
 const events={a:e,b:{...e,timestamp:'2026-10-01T00:00:00Z'},c:{...e,outcome:'blocked'},d:{...e,source:'unknown'}};
 const {sourceIndex:v}=sourceIndex({events},query,now);
 assert.equal(v.groups['06'].attestations,1);
 assert.equal(v.excluded,1);assert(!v.independentlyVerified);assert(!JSON.stringify(v).includes('hidden'));
 assert.deepEqual(sourceIndex({events},{...query,domain:'device'},now),{});
 assert.equal(observedRef('jh_station_worker_status',['raw']),null);
});
test('authenticated host bridge persists private digest, survives restart and deduplicates',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'owner-feed-'));
 const options={file:path.join(dir,'ledger.json'),ownerScope:'jh-owner:p',runtimeId:'runtime',
 context:{platform:'jh-mcp',version:'server-learning-v1',environment:'owner-service'},hostMemoryEnabled:true,clock:()=>now};
 let c=await createServerLearning(options);
 t.after(async()=>{await c.close();await rm(dir,{recursive:true,force:true})});
 const bus=channel('owner.peer.completed.v1');
 const event={owner:'p',receipt:'a'.repeat(64)};
 bus.publish({...event,owner:'other'});bus.publish(event);bus.publish(event);
 const state=await c.hostContext(query);
 assert.equal(state.sourceIndex.groups['02'].native,1);
 assert.equal((await c.hostContext({...query,max_chars:256})).sourceIndexOmitted,true);
 assert(!(await readFile(options.file,'utf8')).includes(event.receipt));
 await c.close();c=await createServerLearning(options);
 assert.deepEqual((await c.hostContext(query)).sourceIndex,state.sourceIndex);
 await c.close();c=await createServerLearning({...options,hostMemoryEnabled:false});
 assert.equal((await c.hostContext(query)).sourceIndex,undefined);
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
