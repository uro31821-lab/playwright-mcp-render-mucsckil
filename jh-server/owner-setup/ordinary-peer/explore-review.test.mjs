import {DatabaseSync} from 'node:sqlite';
import {exploreReview} from './explore-review.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
test('same owner immutable lookup and bounded review without raw questions',t=>{
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 const ask=(owner,cmd)=>exploreReview(db,owner,{actor:'assistant_management',requester:'development',question:'JH-Explore E6 '+cmd,purpose:'secret'});
 for(const c of ['duplicate','sufficient','license','evidence','security','trial']){
  const x=ask('a','review '+c).structuredContent;
  assert.equal(x.receipt.reason,c);assert(!JSON.stringify(x).includes('secret'));
  const cmd='lookup '+x.receipt.invocationId;
  assert.deepEqual(ask('a',cmd).structuredContent.receipt,x.receipt);
  assert(ask('b',cmd).isError);
  db.exec('UPDATE explore_review_v1 SET at=1');
  assert(ask('a',cmd).isError);
 }
 assert(ask('a','review constructor').isError);
 assert(ask('a','review adopt').isError);
 assert.equal(exploreReview(db,'a',{actor:'other'}),null);
});
