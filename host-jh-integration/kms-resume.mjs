/** Bound development evidence only. No document bodies, approval or permissions
 * are persisted. The original KMS modules own candidate, query and lint rules. */
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {reviewResume} from './resume-evidence.mjs';
const key=s=>createHash('sha256').update(s).digest('hex');
const check=v=>{if(!v)throw Error('KMS_HOST_CHECK_FAILED');};
const blocked=new Set(['withdrawn','deleted','access_denied']);
export function initialState(projectRef){
  return {schema:'jh.development.evidence.v1',version:0,log:[],holds:[],
    index:{ownerScope:'personal-jh',projectRef,generation:0,records:[]}};
}
export function projectFor(scope){
  return 'task-'+key(JSON.stringify([scope.ownerScope,scope.threadId,scope.taskId]));
}
function checked(snapshot,id,project,api){
  const s=snapshot?.state;
  check(snapshot.fileId===id&&s?.schema==='jh.development.evidence.v1'&&
    s.version===snapshot.version&&Number.isSafeInteger(s.version)&&s.version>=0&&
    s.index?.ownerScope==='personal-jh'&&s.index.projectRef===project&&
    s.index.records.length===s.index.generation&&Array.isArray(s.log)&&Array.isArray(s.holds));
  api.buildIndex(s.index);
  for(const r of s.index.records)check(r.sourceRefs.length===1&&r.sourceRefs[0].provider==='library'&&
    r.knowledgeId===key(r.sourceRefs[0].sourceId));
  for(const h of s.holds)check(/^[a-f0-9]{64}$/.test(h.id)&&blocked.has(h.reason));
  return s;
}
// Decision support only. A route never resumes a stopped action or authorizes a write.
export function nextReview(route,rows){
  const groups={blocked:[],verify:[],compare:[],candidates:[],duplicates:[]};
  for(const {stepId,status} of rows){
    const group=blocked.has(status)||status==='restore_review_required'?'blocked':
      status==='duplicate_reference'?'duplicates':
      ['correction_pending','revision_conflict','step_review_required'].includes(status)?'compare':
      ['matched_candidate','new_candidate'].includes(status)?'candidates':'verify';
    if(!groups[group].includes(stepId))groups[group].push(stepId);
  }
  const action=['stopped','inspect_result','canceled','paused','completed'].includes(route)?route:
    groups.blocked.length?'check_access_or_withdrawal':
    groups.compare.length?'compare_revisions':groups.verify.length?'check_original':
    groups.candidates.length?'review_candidates':'no_evidence';
  return {action,groups,authorizesExecution:false};
}
export async function reviewKms({host,readCurrent,store,id,scope,api,sync=false,includeReferences=false}){
  check(scope.ownerScope==='personal-jh'&&typeof id==='string'&&id.length>0);
  const projectRef=projectFor(scope), startedAt=new Date().toISOString();
  const read=async()=>checked(await store.read({fileId:id}),id,projectRef,api);
  const before=await read(),next=structuredClone(before);
  const view=await reviewResume(host,readCurrent);
  check(view.binding.taskId===scope.taskId&&view.binding.threadId===scope.threadId&&
    view.binding.ownerScope===scope.ownerScope&&view.snapshot.fileId!==id&&
    Number.isSafeInteger(view.conditionRevision));
  const binding={ownerScope:scope.ownerScope,projectRef,taskId:scope.taskId,threadRef:scope.threadId,
    conditionRevision:view.conditionRevision,turnRef:scope.sourceRef};
  const rows=[],observed=new Map(),seen=new Set();
  for(const r of view.evidence.rows){
    if(!r.ref){rows.push({stepId:r.stepId,status:'no_reference'});continue;}
    const sourceId=new URL(r.ref).searchParams.get('file_id'),knowledgeId=key(sourceId);
    check(sourceId!==id);
    if(seen.has(knowledgeId)){rows.push({stepId:r.stepId,status:'duplicate_reference'});continue;}
    seen.add(knowledgeId);
    const last=next.index.records.findLast(x=>x.knowledgeId===knowledgeId);
    const old=last?.sourceRefs[0];
    const hold=next.holds.find(h=>h.id===knowledgeId);
    let status=r.status;
    if(blocked.has(status)){
      if(!hold)next.holds.push({id:knowledgeId,reason:status});
    }else if(hold)status='restore_review_required';
    else if(r.reviewRequired)status='step_review_required';
    else if(status==='read_current'){
      const ref={provider:'library',sourceId,sourceRevision:r.version,contentHash:'sha256:'+r.textHash};
      observed.set(knowledgeId,ref);
      if(old&&same(old,ref))status=last.revision>1?'correction_pending':'matched_candidate';
      else if(old&&BigInt(r.version)<=BigInt(old.sourceRevision))status='revision_conflict';
      else{
        const candidate={schema:api.SCHEMA,knowledgeId,origin:binding,revision:(last?.revision??0)+1,
          kind:'source_reference',status:'candidate',sourceRefs:[ref],
          related:last?[{relation:'supersedes',knowledgeId,revision:last.revision}]:[]};
        const plan=api.planIngest(next.index,{candidate,expectedGeneration:next.index.generation,
          expectedRevision:last?.revision??null,previousWriteOutcome:'none'});
        check(plan.status==='append_candidate');
        next.index.records.push(plan.record);next.index.generation++;
        status=old?'correction_pending':'new_candidate';
      }
    }
    const row={stepId:r.stepId,status};
    if(includeReferences&&status==='matched_candidate'&&last.origin.taskId===scope.taskId&&
        last.origin.threadRef===scope.threadId&&last.origin.conditionRevision===view.conditionRevision)
      row.reference={ref:r.ref,version:r.version,textHash:r.textHash};
    rows.push(row);
  }
  const changed=!same(next,before);
  let durable=before,recovered=false;
  if(sync&&changed){
    check(!['stopped','inspect_result','canceled','paused'].includes(view.route));
    next.version++;
    next.log.push({version:next.version,taskRevision:view.snapshot.revision,generation:next.index.generation,
      at:new Date().toISOString(),changes:rows.map(x=>x.status)});
    try{await store.replace({fileId:id,state:next,expectedVersion:before.version,reason:'Development evidence review'});}
    catch{recovered=true;}
    durable=await read();
    check(same(durable,next));
  }else check(same(before,await read()));
  const index=api.buildIndex(durable.index);
  const selectors=index.entries.filter(e=>observed.has(e.knowledgeId)).slice(0,16)
    .map(e=>({kind:'knowledge_id',knowledgeId:e.knowledgeId}));
  let lint='no_current_reference',count=0;
  if(selectors.length){
    const request={binding,scope:{domain:'development',operation:'resume'},selectors,limit:16,federationRequired:false};
    const plan=api.planKnowledgeQuery(durable.index,request);
    check(plan.status==='query_plan');
    const reviewedAt=new Date().toISOString();
    const readbacks=plan.selected.map(e=>({knowledgeId:e.knowledgeId,host:{binding,startedAt,reviewedAt,
      recordReadback:{binding,knowledgeId:e.knowledgeId,revision:e.revision,recordDigest:e.digest,
        state:'read',applicability:'unknown',observedAt:reviewedAt},
      observations:[{binding,sourceRef:observed.get(e.knowledgeId),state:'read',observedAt:reviewedAt,effectiveAt:null}]}}));
    const result=api.reviewKnowledgeLint(durable.index,request,plan,
      {binding,queryRef:plan.queryRef,startedAt,reviewedAt,readbacks,federation:null});
    check(result.lintPerformed===true);
    lint=result.status;count=plan.selected.length;
  }
  const end=await host.run({op:'resume_view'});
  check(same(end.snapshot,view.snapshot)&&same(end.recentSteps,view.recentSteps));
  return {status:'kms_checked',rows,route:view.route,lint,queried:count,version:durable.version,
    generation:durable.index.generation,changed:sync&&changed,recovered,readOnly:!sync,
    nextReview:nextReview(view.route,rows),taskRevision:view.snapshot.revision,authorizesExecution:false,automaticReuse:false};
}
