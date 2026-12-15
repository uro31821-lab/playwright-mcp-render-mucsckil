import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {reviewLearning} from './learning-review.mjs';

function setup(){
 const scope={ownerScope:'personal-jh',threadId:'thread',taskId:'task',sourceRef:'source'};
 const stepId='review',commit='commit',sourceHash='c'.repeat(64);
 const binding={...scope,taskRef:'check',stepId,commit,sourceHash,before:'a'.repeat(64),after:'b'.repeat(64)};
 const taskId='host-task-'+createHash('sha256').update(JSON.stringify(['jh.host-memory.task.v1','check'])).digest('hex');
 const s={domain:'development',operation:'a2ui.ops.links',engine:'jh-agent',context:{environment:'personal',platform:'chatgpt',version:'operational-learning-v1'}};
 const common={ok:true,revision:8,readOnly:true,advisoryOnly:true,episodesRequireReview:true,
  replayAllowed:false,authorizesExecution:false};
 const attempts=[0,1].map(i=>{
  const projection={timestamp:new Date(i*1000).toISOString(),source:'host_verified',evidenceRefsTruncated:false,
    evidenceRefs:['sha256:'+(i?binding.after:binding.before)],outcome:i?'success_verified':'failure_verified',
    ...(!i?{errorCode:'SOURCE_LINK_CLICK_TIMEOUT'}:{})};
  return {taskId,attemptId:'attempt'+i,scope:s,eventCount:1,projection,latestObservation:projection};
 });
 const task={...common,schema:'jh.learning-task-view.v1',found:true,taskId,omittedAttempts:0,attempts};
 const context={...common,schema:'jh.host-memory-context.v1',scope:s,conflicts:[],omitted:{conflicts:0,episodes:0},episodes:structuredClone(attempts)};
 const flow={status:'review_packet_ready',revision:3,feedback:{route:'return_to_lead',deferred:[]},
   review:{references:[{stepId,textHash:sourceHash}],development:{verified:[{stepId,commit}]}}};
 return {scope,binding,flow,task,context,readTask:()=>task,readContext:()=>context,
   readView:()=>({route:'current_step',binding:scope,snapshot:{revision:3}})};
}
test('attach only the check names from an independently paired source',async()=>{
 const x=setup(),v=await reviewLearning(x);
 assert.equal(v.status,'paired_observations');assert.equal(v.activatesRule,false);
 assert.equal(v.automaticReuse,false);assert.equal(v.authorizesExecution,false);
 assert(!JSON.stringify(v).includes(x.task.taskId));
});
test('refuse stale receipts, changed scope, conflicts, partial and late corrections',async()=>{
 for(const change of [x=>x.context.revision++,x=>x.binding.before=x.binding.after,
   x=>x.context.conflicts.push('hold'),x=>x.context.omitted.episodes++,
   x=>x.task.attempts[0].eventCount++,x=>x.context.episodes[1].projection.outcome='correction',
   x=>x.scope.threadId='other',x=>x.binding.commit='withdrawn',x=>x.flow.revision++,
   x=>x.readTask=()=>{throw Error('offline')},x=>x.context.scope.operation='other']){
   const x=setup();change(x);assert.equal((await reviewLearning(x)).status,'review_required');
 }
 const x=setup();let reads=0;
 x.readTask=()=>({...x.task,revision:++reads===1?8:9});
 assert.equal((await reviewLearning(x)).status,'review_required');
 x.flow.feedback.route='inspect_sources';
 assert.equal((await reviewLearning(x)).status,'source_review_first');assert.equal(reads,2);
});
