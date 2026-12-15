import {test} from 'node:test';
import assert from 'node:assert/strict';
import {inspectEvidence,reviewResume} from './resume-evidence.mjs';
const ref='https://chatgpt.com/library?file_id=libfile_one&account_id=personal';
const view={status:'resume_view',snapshot:{revision:1},readOnly:true,authorizesExecution:false,requiresReview:['b'],
  recentSteps:[{id:'a',evidenceRefs:[ref,ref,'https://invalid.example/']},{id:'b',evidenceRefs:[ref]}]};
const read=async()=>({results:[{library_file_id:'libfile_one',name:'report.md',version_id:'0',has_more:false,content:['test']}]});
test('deduplicate reads and flag changed source and retained review',async()=>{
 let calls=0;
 const a=await inspectEvidence(view,()=>{calls++;return read();});
 assert.equal(calls,1);assert.equal(a.rows.length,2);assert.equal(a.rows[1].reviewRequired,true);
 const b=await inspectEvidence(view,read,a.rows);assert.equal(b.rows[0].status,'unchanged');
 b.rows[0].version='1';assert.equal((await inspectEvidence(view,read,b.rows)).rows[0].status,'review_change');
});
test('no inference from partial, missing or redirected documents',async()=>{
 for(const patch of [{has_more:true},{library_file_id:'other'},{content:[]}]){
   const r=await read();Object.assign(r.results[0],patch);
   assert.equal((await inspectEvidence(view,()=>r)).rows[0].status,patch.has_more?'partial':'unavailable');
 }
});
test('reject mixed task revisions',async()=>{
 let revision=0;
 await assert.rejects(reviewResume({run:async()=>({...view,snapshot:{revision:revision++}})},read),/RESUME_SOURCE_CHANGED/);
});
