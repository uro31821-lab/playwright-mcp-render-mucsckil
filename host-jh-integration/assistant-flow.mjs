import {isDeepStrictEqual as same} from 'node:util';

// A trusted parent encodes only explicit task instructions. Never parse free
// text, import another thread's feedback, or grant authority from a preference.
const values={pace:['continuous','single'],station:['exclude']};
function requireScope(ok){
  if(!ok)throw Object.assign(Error('FLOW_SCOPE_INVALID'),{code:'FLOW_SCOPE_INVALID'});
}
export async function taskDialogue(ebiseo,settings,input,scope,revision){
  if(!settings)return null;
  requireScope(same(settings.binding,scope)&&settings.revision===revision&&
    Array.isArray(settings.instructions)&&settings.instructions.length<=10);
  const {dialogue}=await ebiseo.installedAPIs();
  let state=dialogue.createState({ownerScope:input.ownerScope,now:input.at});
  for(const [index,row] of settings.instructions.entries()){
    const {key,value,signal}=row;
    requireScope(Object.hasOwn(values,key)&&values[key].includes(value)&&
      ['confirmed','corrected','uncertain'].includes(signal));
    const base={at:input.at,sourceRef:input.invocation.sourceRef,subjectId:'flow-'+index};
    state=dialogue.recordSubject(state,{...base,expectedRevision:state.revision,
      scope:input.scope,label:key,reason:'explicit task instruction',sourceKind:'user_explicit',externalRef:null}).state;
    state=dialogue.recordFeedback(state,{...base,expectedRevision:state.revision,
      feedbackId:'direction-'+index,threadId:input.threadId,route:'spontaneous',questionId:null,
      phase:'preference',signal,summary:value,reason:null,appliesTo:'this_task',
      preferenceKey:key,useEvidenceRef:null}).state;
  }
  return state;
}

export function narrowPreferences(context,input){
  const policy={pace:'single',station:'exclude',review:[],applied:[]};
  for(const item of context.dialogue?.currentTaskPreferences??[]){
    if(item.sourceRef!==input.invocation.sourceRef||item.threadId!==input.threadId||
      item.sourceAuthority!=='user_explicit'||item.appliesTo!=='this_task'||
      !same(item.scope,input.scope)||item.phase!=='preference')continue;
    const key=item.preferenceKey;
    if(!Object.hasOwn(values,key))continue;
    requireScope(!policy.applied.includes(key)&&!policy.review.includes(key));
    if(!['confirmed','corrected'].includes(item.signal)||!values[key].includes(item.summary)){
      policy.review.push(key);continue;
    }
    policy[key]=item.summary;
    policy.applied.push(key);
  }
  return policy;
}

// The existing KMS and PR adapters supply the observations. Return one
// disposition per requested step. Missing replies can never close a step.
export function reconcile(view,packet,development,policy,deferred=[]){
  const expected=view.recentSteps.map(x=>x.id);
  requireScope(new Set(expected).size===expected.length);
  const results=new Map();
  for(const [kind,rows] of [['deferred',deferred],['source_review',packet.held],['merge_review',development.review],
    ['merge_verified',development.verified]]){
    for(const row of rows){
      requireScope(expected.includes(row.stepId)&&!results.has(row.stepId));
      results.set(row.stepId,{stepId:row.stepId,kind,...(row.reason?{reason:row.reason}:{})});
    }
  }
  const outcomes=expected.map(stepId=>results.get(stepId)??{stepId,kind:'missing_reply'});
  const verified=outcomes.filter(x=>x.kind==='merge_verified').map(x=>x.stepId);
  const held=outcomes.filter(x=>x.kind!=='merge_verified'&&x.kind!=='deferred');
  const route=policy.review.length?'clarify_direction':held.length?'inspect_sources':
    !verified.length?'collect_evidence':'return_to_lead';
  const issues=new Map();
  for(const row of held){
    const key=row.reason??row.kind;
    issues.set(key,(issues.get(key)??0)+1);
  }
  return {route,policy,outcomes,verified,deferred:deferred.map(x=>x.stepId),
    diagnostics:Array.from(issues,([reason,count])=>({reason,count,repeated:count>1})),
    followUp:held.map(x=>({stepId:x.stepId,action:x.reason==='unavailable'?'read_original_pull':'review_original_source'})),
    lessonPromoted:false,authorizesExecution:false,deviceExecutionVerified:false};
}
