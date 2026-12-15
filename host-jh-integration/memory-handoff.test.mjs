import test from 'node:test';
import assert from 'node:assert/strict';
import {memoryHandoff,reviewPacket,verifyDevelopment} from './memory-handoff.mjs';
const ref='https://chatgpt.com/library?file_id=libfile_x&account_id=personal';
const target={repository:'org/sample',branch:'main'};
const prefix='https://github.com/org/sample/';
const sha='a'.repeat(40);
const pull={number:9,url:prefix+'pull/9',merged:true,base:'main',merge_commit_sha:sha};
const view={snapshot:{revision:3},route:'current_step',requiresReview:[],recentSteps:[
 {id:'x',evidenceRefs:[ref,pull.url,prefix+'commit/'+sha]}]};
const kms={taskRevision:3,route:view.route,readOnly:true,automaticReuse:false,authorizesExecution:false,
  nextReview:{action:'review_candidates'},rows:[{stepId:'x',status:'matched_candidate',reference:{ref}}]};
test('do not touch memory for quotes, negation or current-only requests',async()=>{
 for(const basis of ['negated','quoted','hypothetical','about_assistant','direct']){
   const result=await memoryHandoff({invocation:{basis,intent:'reference',currentOnly:basis==='direct'}});
   assert.equal(result.status,'memory_excluded');
 }
});
test('review never forwards unverified sources or other refs of a blocked step',async()=>{
 for(const status of ['new_candidate','access_denied','withdrawn','correction_pending','revision_conflict','partial']){
   const packet=reviewPacket(view,{...kms,rows:[{...kms.rows[0],status}]});
   assert.equal(packet.references.length,0);assert(!JSON.stringify(packet).includes(ref));
   const result=await verifyDevelopment(packet,view,target,()=>assert.fail());
   assert.equal(result.verified.length,0);
 }
 assert.throws(()=>reviewPacket(view,{...kms,taskRevision:2}));
 assert.equal(reviewPacket({...view,requiresReview:['x']},kms).references.length,0);
});
test('check the actual repository, branch and exact merge revision, without assuming deployment',async()=>{
 const p=reviewPacket(view,kms);
 const result=await verifyDevelopment(p,view,target,async()=>pull);
 assert.equal(result.verified.length,1);
 assert.equal(result.provesDeployment,false);assert.equal(result.authorizesExecution,false);
 for(const change of [{url:'other'},{base:'dev'},{number:8},{merged:false},{merge_commit_sha:'b'.repeat(40)}])
   assert.equal((await verifyDevelopment(p,view,target,async()=>({...pull,...change}))).verified.length,0);
 const unavailable=await verifyDevelopment(p,view,target,async()=>{throw Error('offline')});
 assert.equal(unavailable.review[0].reason,'unavailable');
});
test('stop first and never start an assignment on a closed task',async()=>{
 const scope={ownerScope:'personal-jh',threadId:'t',taskId:'d',sourceRef:'r'};
 const result=await memoryHandoff({scope,invocation:{intent:'assist',basis:'direct',currentOnly:false},
   host:{run:async()=>({binding:scope,route:'stopped'})},manager:()=>assert.fail()});
 assert.equal(result.status,'existing_route_first');
});
