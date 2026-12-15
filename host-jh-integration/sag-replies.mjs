import {isDeepStrictEqual as same} from 'node:util';
import {GoalRuntime} from '../host-goal-execution/runtime.mjs';
import {fingerprint} from '../host-goal-execution/model.mjs';

const operations={personal:'resolve_supplied_preference_revisions',suggestion:'review_supplied_cooperation'};
const hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const token=s=>typeof s==='string'&&/^[a-zA-Z0-9_-]{8,128}$/.test(s);
const hold=reason=>({status:'review_required',reason,workflowComplete:false,authorizesExecution:false});
const ids=Object.keys(operations);
const digestReply=r=>fingerprint({operation:r.operation,text:r.text});

// Only authenticated parent receipts enter here. The original tool request,
// native text and independent server computation stay out of the run store.
function project(id,receipt,expected,binding){
  const r=receipt?.reply;
  if(!same(receipt?.binding,binding)||receipt.requestDigest!==expected.requestDigest||
    r?.status!=='returned_to_model'||r.scope!=='active_tool_call'||r.actor!==id||
    r.requester!=='development'||r.origin!=='native'||r.basis!=='server_calculation'||
    r.availability!=='available'||r.operation!==operations[id]||typeof r.text!=='string'||
    !r.text.trim()||!token(r.requestRef)||!token(r.replyRef)||r.replyRef===r.requestRef||
    digestReply(r)!==expected.resultDigest)return null;
  return {request:fingerprint(r.requestRef),reply:fingerprint(r.replyRef),result:digestReply(r)};
}

export async function reviewAssignments({flow,scope,config,store,readReceipt,readView}){
  if(flow?.status!=='review_packet_ready'||flow.feedback?.route!=='return_to_lead'||
     flow.roles?.lead!=='development'||flow.feedback.policy.review.length||
     !flow.feedback.verified.length||flow.feedback.deferred.length)return hold('source_review_first');
  const binding={...scope,revision:flow.revision};
  if(!same(config?.binding,binding)||!ids.every(id=>hex(config.expected?.[id]?.requestDigest)&&
    hex(config.expected[id].resultDigest)))return hold('scope_changed');
  const active=async()=>{
    const view=await readView();
    return view.route==='current_step'&&Object.keys(scope).every(k=>view.binding[k]===scope[k])&&view.snapshot.revision===flow.revision;
  };
  if(!await active())return hold('task_changed');
  const {ownerScope,threadId}=scope;
  const evidence=fingerprint(flow.review.development.verified);
  const goalId='review-'+fingerprint({binding,evidence,expected:config.expected});
  const roles=[...ids,'development'];
  const tasks=roles.map(id=>({id,role:id,action:id,required:true,effect:'none',
    dependsOn:id==='development'?ids:[],input:{evidence},environmentRef:goalId}));
  const refs=async id=>{
    try{return project(id,await readReceipt(id),config.expected[id],binding);}
    catch{return null;}
  };
  const combined=async()=>{
    const rows=[];
    for(const id of ids)rows.push(await refs(id));
    if(rows.some(x=>!x)||new Set(rows.flatMap(x=>[x.request,x.reply])).size!==4)return null;
    return {rows,evidence};
  };
  const collect=async({task,context,dependencies})=>{
    const lead=task.id==='development';
    const output=lead?await combined():await refs(task.id);
    if(!output||lead&&dependencies&&!ids.every((id,i)=>same(dependencies[id].output,output.rows[i])))
      return {uncertain:true};
    return {output,evidence:[{criterionId:task.id,kind:'readback',ref:'receipt:'+fingerprint(output),
      taskId:task.id,goalId,attempt:context.attempt,fingerprint:context.fingerprint}]};
  };
  const runtime=new GoalRuntime({store,maxConcurrency:1,
    handlers:Object.fromEntries(roles.map(id=>[id,{execute:collect,reconcile:collect}])),
    async review({task,result}){
      const again=task.id==='development'?await combined():await refs(task.id);
      const ok=again&&same(again,result.output);
      return {checks:[{criterionId:task.id,status:ok?'passed':'unknown',
        evidenceRefs:ok?['receipt:'+fingerprint(again)]:[]}]};
    }});
  let report;
  try{report=await runtime.inspect(ownerScope,goalId);}
  catch(e){
    if(e.code!=='GOAL_NOT_FOUND')throw e;
    await runtime.create({goalId,ownerScope,threadId,request:'Check assigned replies against the current task',
      constraints:[],allowedActions:roles,tasks,criteria:roles.map(id=>({id,taskId:id,required:true,
        kind:'readback',description:'Same scoped source and independent receipt readback'}))});
  }
  if(!report||Object.values(report.run.tasks).some(t=>['pending','running','verifying'].includes(t.status))&&
    !Object.values(report.run.tasks).some(t=>t.status==='unknown'))report=await runtime.execute(ownerScope,goalId);
  if(report.run.status==='cancelled')return hold('cancelled');
  for(const id of roles){
    const task=report.run.tasks[id];
    if(task.status==='unknown'&&(id==='development'?await combined():await refs(id)))
      report=await runtime.reconcile(ownerScope,goalId,id);
  }
  const saved=await runtime.inspect(ownerScope,goalId);
  if(!same(report.run,saved.run)||!await active())return hold('task_changed');
  const states=roles.map(id=>({id,status:saved.run.tasks[id].status,attempts:saved.run.tasks[id].attempts}));
  for(const id of ids){
    const task=saved.run.tasks[id];
    if(task.status==='verified'&&!same(task.result.output,await refs(id)))return hold('reply_changed');
  }
  const done=saved.summary.status==='completed';
  if(done){
    const final=await combined();
    if(!final||!same(final,saved.run.tasks.development.result.output)||
      !ids.every((id,i)=>same(saved.run.tasks[id].result.output,final.rows[i])))return hold('reply_changed');
  }
  return {status:done?'returned_to_lead':'awaiting_receipts',states,
    verifiedSources:flow.feedback.verified.length,scopeRevision:flow.revision,
    nativeCalculations:states.slice(0,2).filter(t=>t.status==='verified').length,
    externalPeerWorkVerified:false,workflowComplete:false,authorizesExecution:false};
}

// For the authenticated parent. Supply the installed calculators independently
// of the native tool response and retain the original request on each callback.
export function prepareAssignments({scope,revision,requests,resolveSuppliedPreferences,reviewSuppliedCooperation}){
  const calculators={personal:resolveSuppliedPreferences,suggestion:reviewSuppliedCooperation};
  const binding={...scope,revision},expected={};
  const fail=()=>{throw Object.assign(Error('SAG_REQUEST_INVALID'),{code:'SAG_REQUEST_INVALID'});};
  if(!Number.isSafeInteger(revision)||revision<0||requests?.length!==2)fail();
  for(const id of ids){
    const spec=requests.find(x=>x.actor===id);
    if(!spec||spec.requester!=='development'||!spec.question?.trim()||!spec.purpose?.trim())fail();
    if(id==='suggestion'&&(spec.workInput?.route?.from!=='development'||spec.workInput.route.to!=='personal'))fail();
    const result=calculators[id](structuredClone(spec.workInput));
    if(result?.operation!==operations[id]||!result.text?.trim()||result.availability==='unavailable')fail();
    expected[id]={requestDigest:fingerprint(spec),resultDigest:digestReply(result)};
  }
  return {config:structuredClone({binding,expected}),bind(spec,packet){
    const id=spec.actor;
    if(!ids.includes(id)||fingerprint(spec)!==expected[id].requestDigest||packet?.isError)fail();
    const receipt=structuredClone({binding,requestDigest:expected[id].requestDigest,reply:packet.structuredContent});
    if(!project(id,receipt,expected[id],binding))fail();
    return receipt;
  }};
}
