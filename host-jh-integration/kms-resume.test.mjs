import test from 'node:test';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {reviewKms,initialState,projectFor} from './kms-resume.mjs';
if(process.env.JH_BASE_SKILLS){
 const base=pathToFileURL(process.env.JH_BASE_SKILLS+'/jh-assistant-hub/scripts/ai-native/e7/references/kms/skills/jh-operational-learning/scripts/');
 const api={};
 for(const name of ['contract','ingest','query','maintenance'])
   Object.assign(api,await import(new URL('knowledge-'+name+'.mjs',base)));
 function fixture(){
   const scope={ownerScope:'personal-jh',threadId:'chat',taskId:'task',sourceRef:'test:one'};
   const state=initialState(projectFor(scope));
   const ref='https://chatgpt.com/library?file_id=libfile_one&account_id=personal';
   const view={binding:scope,snapshot:{fileId:'tasks',revision:1},status:'resume_view',route:'current_step',
     authorizesExecution:false,readOnly:true,conditionRevision:0,requiresReview:[],
     recentSteps:[{id:'first',evidenceRefs:[ref]},{id:'second',evidenceRefs:[ref]}]};
   const data={text:'source text',v:'0',status:null,writes:0};
   const store={read:async()=>({fileId:'index',version:state.version,state:structuredClone(state)}),
     replace:async a=>{assert.equal(a.expectedVersion,state.version);data.writes++;Object.assign(state,a.state)}};
   const run=(sync=true)=>reviewKms({scope,id:'index',host:{run:async()=>view},api,store,sync,
     readCurrent:async({fileId})=>data.status?{state:data.status,fileId}:{results:[{library_file_id:fileId,
       version_id:data.v,has_more:false,name:'private.md',content:[data.text]}]}});
   return {state,run,data,store,view};
 }
 test('index only metadata, deduplicate, recheck and preserve prior revisions',async()=>{
   const {run,data,state}=fixture();
   assert.equal((await run(false)).generation,0);
   const first=await run();assert.equal(first.queried,1);assert.equal(first.rows[1].status,'duplicate_reference');
   assert.equal((await run()).changed,false);assert.equal(data.writes,1);
   assert(!JSON.stringify(state).includes(data.text));
   data.text='changed';assert.equal((await run()).rows[0].status,'revision_conflict');
   data.v='1';assert.equal((await run()).rows[0].status,'correction_pending');
   assert.equal(state.index.records[1].related[0].revision,1);
   assert.equal((await run()).changed,false);
 });
 for(const status of ['access_denied','deleted','withdrawn'])test('no automatic restoration after '+status,async()=>{
   const {run,data}=fixture();await run();data.status=status;
   assert.equal((await run()).queried,0);data.status=null;
   const r=await run();assert.equal(r.rows[0].status,'restore_review_required');assert.equal(r.queried,0);
 });
 test('missing or failed read does not withdraw; lost acknowledgement inspects once',async()=>{
   const {run,store,data}=fixture();const replace=store.replace;
   store.replace=async a=>{await replace(a);throw Error('lost')};
   assert.equal((await run()).recovered,true);
   for(const s of ['read_failed','missing']){data.status=s;assert.equal((await run()).queried,0);}
   data.status=null;assert.equal((await run()).queried,1);assert.equal(data.writes,1);
 });
 test('scope mismatch and failed replacement do not imply success',async()=>{
   const {run,store,state}=fixture();store.replace=async()=>{throw Error('failed')};
   await assert.rejects(run());state.index.projectRef='another';await assert.rejects(run());
 });
}
import {nextReview} from './kms-resume.mjs';
test('route each step independently and respect an outstanding result or stop',()=>{
 const rows=['withdrawn','missing','revision_conflict','new_candidate','duplicate_reference'].map((status,i)=>({stepId:String(i),status}));
 const next=nextReview('current_step',rows);
 assert.equal(next.action,'check_access_or_withdrawal');
 assert.deepEqual(next.groups,{blocked:['0'],verify:['1'],compare:['2'],candidates:['3'],duplicates:['4']});
 assert.equal(nextReview('stopped',rows).action,'stopped');
 assert.equal(nextReview('inspect_result',rows).action,'inspect_result');
 assert.equal(nextReview('current_step',rows.slice(1)).action,'compare_revisions');
 assert.equal(nextReview('current_step',rows.slice(3)).action,'review_candidates');
});
