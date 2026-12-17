import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import test from 'node:test';
import {observeStage,openProducer} from './producer-events.mjs';
import {exploreReview} from './explore-review.mjs';
function init(t){
 const db=new DatabaseSync(':memory:');
 const p=openProducer(db,'owner','b'.repeat(40));
 t.after(()=>{p.close();db.close()});
 return {p,db};
}
test('read-only disposition review is recorded once, not a schedule or approval',t=>{
 const {p,db}=init(t);
 const ask=cmd=>exploreReview(db,'owner',{actor:'assistant_management',requester:'development',question:'JH-Explore E6 '+cmd});
 const id=ask('review sufficient').structuredContent.receipt.invocationId;
 ask('lookup '+id);
 const s=p.snapshot();
 assert.equal(s.stages.exploreReview.count,1);
 assert.equal(s.stages.serverRevision.group,'11');
 assert.equal(s.stages.runtimeFiles.group,'09');
 assert.equal(s.grantsApproval,false);assert.equal(s.acceptance,'not_evaluated');
 assert(!JSON.stringify(s).includes(id));
});
test('other account, raw data, wrong stage and replay cannot increment an original',t=>{
 const {p,db}=init(t);
 for(const stage of ['pcComplete','pcMatched','phoneFrameReferenced','selectionChecked','deviceApplied','deviceFailed','generationChanged','oldGenerationBlocked','authorizedRead']){
  for(const owner of ['owner','wrong','owner'])observeStage(owner,stage,['sensitive'],['private']);
  assert.equal(p.snapshot().stages[stage].count,1);
 }
 observeStage('owner','untrusted',['a'],['private']);
 assert.equal(p.snapshot().stages.untrusted,undefined);
 observeStage('owner','pcMatched',['sensitive'],['changed']);
 assert.equal(p.snapshot().stages.pcMatched.conflicts,1);
 assert(!/sensitive|private|changed/.test(JSON.stringify(db.prepare('SELECT * FROM jh_stage_v1').all())));
});
test('expiration, restart, transaction isolation and bounded storage',t=>{
 const {p,db}=init(t);
 db.exec('BEGIN');observeStage('owner','pcMatched',['test'],['test']);db.exec('ROLLBACK');
 assert.equal(p.snapshot().lostSinceStart,1);
 db.exec('UPDATE jh_stage_v1 SET at=1');p.expire();
 assert.deepEqual(p.snapshot().stages,{});
 for(let i=0;i<4100;i++)observeStage('owner','pcComplete',[i],true);
 assert.equal(p.snapshot().stages.pcComplete.count,4096);
 p.close();observeStage('owner','pcMatched',['secret'],true);
 const next=openProducer(db,'owner','');
 assert.equal(next.snapshot().stages.pcComplete.count,4096);
 assert.equal(next.snapshot().stages.pcMatched,undefined);
 next.close();
});
