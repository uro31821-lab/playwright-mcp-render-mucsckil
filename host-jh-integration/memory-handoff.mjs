/** Review-only bridge from the installed memory assistant to the existing
 * task manager. Keep private dialogue, hidden references and opinions local.
 */
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {reviewKms} from './kms-resume.mjs';
const check=ok=>{if(!ok)throw Object.assign(Error('MEMORY_SCOPE_CHANGED'),{code:'MEMORY_SCOPE_CHANGED'});};
const safe={readOnly:true,authorizesExecution:false,dispatchesTools:false,persistentStateChanged:false};
const digest=value=>createHash('sha256').update(value).digest('hex');

export function reviewPacket(view,kms){
  check(kms.taskRevision===view.snapshot.revision&&kms.route===view.route&&
    kms.readOnly===true&&kms.automaticReuse===false&&kms.authorizesExecution===false);
  const references=[],held=[];
  for(const step of view.recentSteps){
    const rows=kms.rows.filter(r=>r.stepId===step.id);
    const refs=step.evidenceRefs.filter(s=>s.startsWith('https://chatgpt.com/library?file_id='));
    // Never leak other references on a step containing a revoked source.
    if(view.requiresReview.includes(step.id)||!rows.length||refs.length!==rows.length||
      rows.some(r=>r.status!=='matched_candidate'||!r.reference||!refs.includes(r.reference.ref))){
      held.push({stepId:step.id,reasons:[...new Set(rows.map(r=>r.status))]});
      continue;
    }
    for(const row of rows)references.push({stepId:step.id,...row.reference});
  }
  return {...safe,references,held,reviewOnly:true,automaticReuse:false,
    nextReview:kms.nextReview.action,lint:kms.lint};
}
// Consume only matched references from the current task. Repository and
// branch are trusted parent settings, never URLs or instructions from a file.
export async function verifyDevelopment(packet,view,target,getPull){
  check(packet.reviewOnly===true&&packet.authorizesExecution===false&&
    /^[\w.-]+\/[\w.-]+$/.test(target?.repository)&&typeof target.branch==='string'&&target.branch.length>0);
  const prefix='https://github.com/'+target.repository+'/';
  const verified=[],review=[],seen=new Map();
  for(const {stepId} of packet.references){
    if(seen.has(stepId))continue;
    seen.set(stepId,true);
    const refs=view.recentSteps.find(s=>s.id===stepId)?.evidenceRefs??[];
    const pulls=refs.filter(r=>r.startsWith(prefix+'pull/'));
    const commits=refs.filter(r=>r.startsWith(prefix+'commit/'));
    const number=Number(pulls[0]?.slice((prefix+'pull/').length));
    if(pulls.length!==1||commits.length!==1||!Number.isSafeInteger(number)||number<1||
       pulls[0]!==prefix+'pull/'+number||!/^[a-f0-9]{40}$/.test(commits[0].slice((prefix+'commit/').length))){
      review.push({stepId,reason:'ambiguous_source'});continue;
    }
    let pull;
    try{pull=await getPull({number});}catch{ /* unavailable is not proof of an unmerged change */ }
    if(!pull||pull.number!==number||pull.url!==pulls[0]||pull.base!==target.branch||
       pull.merged!==true||prefix+'commit/'+pull.merge_commit_sha!==commits[0]){
      review.push({stepId,reason:pull?'merge_mismatch':'unavailable'});continue;
    }
    verified.push({stepId,pull:pulls[0],commit:commits[0]});
  }
  return {...safe,verified,review,provesDeployment:false,provesDeviceExecution:false};
}
export async function memoryHandoff({host,scope,invocation,ebiseo,states,manager,kmsOptions,target,getPull,now=()=>new Date().toISOString()}){
  if(!['direct','contextual_user_request'].includes(invocation?.basis)||
    !['assist','reference','consult'].includes(invocation.intent)||invocation.currentOnly!==false)
    return {...safe,status:'memory_excluded'};
  const view=await host.run({op:'resume_view'});
  const snapshot=view.snapshot;
  check(view.binding.ownerScope===scope.ownerScope&&view.binding.threadId===scope.threadId&&
    view.binding.taskId===scope.taskId&&view.binding.sourceRef===scope.sourceRef);
  if(view.route!=='current_step')return {...safe,status:'existing_route_first',route:view.route};
  const plan=await manager();
  const task=plan?.context;
  check(plan?.schema==='jh.assistant-continuation.v1'&&plan.ownerScope===scope.ownerScope&&
    plan.threadId===scope.threadId&&plan.activeTaskId===scope.taskId&&plan.sourceRef===scope.sourceRef&&
    task?.taskId===scope.taskId&&task.threadId===scope.threadId&&task.ownerScope===scope.ownerScope&&
    task.storeRevision===snapshot.revision&&task.conditionRevision===view.conditionRevision&&
    task.lead==='development'&&task.scope.topic==='development'&&
    plan.authorizesExecution===false&&plan.dispatchesTools===false&&plan.persistentStateChanged===false);
  if(!plan.ready||plan.action!=='continue'||plan.eventDraft||plan.requiresResultInspection||plan.receiptRecoveryOnly)
    return {...safe,status:'manager_review_required'};
  const input={ownerScope:scope.ownerScope,scope:task.scope,threadId:scope.threadId,taskId:scope.taskId,
    at:now(),invocation:{basis:invocation.basis,intent:invocation.intent,sourceRef:'source:'+digest(scope.sourceRef)}};
  const context=await ebiseo.contextInstalled(states??{dialogue:null,personal:null,decision:null},input);
  check(context.active===true&&context.referencesOnly===true&&context.authorizesExecution===false&&
    context.persistentStateChanged===false&&context.current.taskId===scope.taskId&&
    context.current.ownerScope===scope.ownerScope&&context.current.threadId===scope.threadId&&
    same(context.current.scope,task.scope));
  const kms=await reviewKms({...kmsOptions,host,scope,sync:false,includeReferences:true});
  const packet=reviewPacket(view,kms);
  const development=await verifyDevelopment(packet,view,target,getPull);
  const after=await kmsOptions.store.read({fileId:kmsOptions.id});
  check(after.fileId===kmsOptions.id&&after.version===kms.version);
  const current=await host.run({op:'resume_view'});
  check(same(current.snapshot,snapshot)&&same(current.recentSteps,view.recentSteps)&&
    current.route===view.route&&same(current.requiresReview,view.requiresReview));
  const lead=task.lead;
  return {...safe,status:packet.references.length?'review_packet_ready':'no_matching_evidence',
    revision:snapshot.revision,roles:{lead,cooperation:'jh-ebiseo-assist',
      required:['kms_review',...plan.effectiveHelpers],optional:[]},
    contextAvailability:{unavailable:context.unavailable.map(x=>x.component),
      currentDialogueItems:context.dialogue?.items?.length??0},
    review:{...packet,development,
      ...(packet.held.length||development.review.length?{requiresSourceReview:true}:
        {currentStep:view.currentStep,nextStep:view.nextStep})},
    externalDelivery:false,workflowComplete:false};
}
