import {isDeepStrictEqual as same} from 'node:util';
import {createHash} from 'node:crypto';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const check=x=>{if(!x)throw Error('SOURCE_REVIEW_REQUIRED');};
const safe={readOnly:true,authorizesExecution:false,automaticReuse:false,activatesRule:false};
const token=s=>typeof s==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(s);
const digest=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const domain='development',operation='a2ui.ops.links';

// Compare an exact owner projection with the separately queried task receipts.
// No natural language rule, unrelated episode or server identifier is returned.
export async function reviewLearning({flow,scope,binding,readTask,readContext,readView}){
  if(flow?.status!=='review_packet_ready'||flow.feedback?.route!=='return_to_lead'||
    flow.review?.requiresSourceReview||flow.feedback.deferred.length)return {...safe,status:'source_review_first'};
  try{
    const {taskRef,stepId,before,after,sourceHash}=binding;
    check(binding.taskId===scope.taskId&&binding.threadId===scope.threadId&&binding.ownerScope===scope.ownerScope&&
      token(taskRef)&&token(stepId)&&digest(sourceHash)&&digest(before)&&digest(after)&&before!==after);
    check(flow.review.references.some(r=>r.stepId===stepId&&r.textHash===sourceHash)&&
      flow.review.development.verified.some(r=>r.stepId===stepId&&r.commit===binding.commit));
    const task=await readTask({taskRef});
    const context=await readContext({domain,operation,limit:5});
    const taskId='host-task-'+hash(['jh.host-memory.task.v1',taskRef]);
    check(task.schema==='jh.learning-task-view.v1'&&context.schema==='jh.host-memory-context.v1'&&
      task.found&&task.taskId===taskId&&task.omittedAttempts===0&&task.attempts.length===2&&
      context.revision===task.revision&&Number.isSafeInteger(task.revision)&&
      [task,context].every(x=>x.ok===true&&x.readOnly===true&&x.authorizesExecution===false&&
        x.episodesRequireReview===true&&x.advisoryOnly===true&&x.replayAllowed===false)&&
      context.scope.domain===domain&&context.scope.operation===operation&&context.scope.engine==='jh-agent'&&
      same(context.scope.context,{environment:'personal',platform:'chatgpt',version:'operational-learning-v1'})&&context.conflicts.length===0&&
      context.omitted.conflicts===0&&context.omitted.episodes===0);
    const rows=context.episodes.filter(e=>e.taskId===taskId);
    check(rows.length===2&&new Set(rows.map(x=>x.attemptId)).size===2);
    const ordered=[...task.attempts].sort((a,b)=>Date.parse(a.projection.timestamp)-Date.parse(b.projection.timestamp));
    check(Date.parse(ordered[0].projection.timestamp)<Date.parse(ordered[1].projection.timestamp));
    for(const [index,row] of ordered.entries()){
      const event=row.projection;
      const peer=rows.find(x=>x.attemptId===row.attemptId);
      check(row.taskId===taskId&&row.eventCount===1&&peer?.eventCount===1&&same(row.scope,context.scope)&&
        same(peer.scope,row.scope)&&same(event,peer.projection)&&same(event,row.latestObservation)&&
        same(event,peer.latestObservation)&&event.source==='host_verified'&&event.evidenceRefsTruncated===false&&
        event.evidenceRefs.includes('sha256:'+(index?after:before))&&
        event.outcome===(index?'success_verified':'failure_verified')&&
        (index?!event.errorCode:event.errorCode==='SOURCE_LINK_CLICK_TIMEOUT'));
    }
    const latest=await readTask({taskRef});
    const view=await readView();
    check(same(latest,task)&&view.route==='current_step'&&view.snapshot.revision===flow.revision&&
      Object.keys(scope).every(k=>view.binding[k]===scope[k]));
    return {...safe,status:'paired_observations',taskRevision:flow.revision,operation,
      previousFailure:'SOURCE_LINK_CLICK_TIMEOUT',checks:['source_hit_area','open_original_once','keyboard_focus'],
      explore:{decision:'reuse_existing_test',newServiceRequired:false},evidenceCount:2};
  }catch{return {...safe,status:'review_required'};}
}
