import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewReuse} from './browser-check/reuse-review.mjs';

const lesson={ok:true, readOnly:true, taskRevision:4, authorizesExecution:false, automaticReuse:false,
  activatesRule:false, operation:'a2ui.ops.links',status:'paired_observations', previousFailure:'SOURCE_LINK_CLICK_TIMEOUT',
  checks:['source_hit_area','open_original_once','keyboard_focus'], evidenceCount:2, explore:{decision:'reuse_existing_test'}};

test('stale or unauthorized reuse cannot read receipts',()=>{
  let calls=0;
  for(const change of [{taskRevision:3},{automaticReuse:true},{checks:[]},{status:'source_review_first'},{operation:'other'}]){
    const r=reviewReuse(()=>calls++,{...lesson,...change},4);
    assert.equal(r.decision,'review_required');
  }
  assert.equal(calls,0);
});
test('absent, malformed and empty browser observations leave all consumers on hold',()=>{
  const r=reviewReuse(name=>{if(name==='device')throw Error();return name==='ops'?'{}':'bad';},lesson,4);
  assert.equal(r.results.length,4);
  assert(r.results.every(row=>row.reviewRequired));
  assert.equal(r.authorizesExecution,false);
  assert.equal(r.phone,'not_run');
});
