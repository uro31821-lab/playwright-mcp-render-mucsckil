import {matchesWorkKind} from './m4-source-class.mjs';
// Read a pinned owner's snapshot. No external adapter is installed by this verifier.
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {verifyFieldRelease,verifyFieldHold} from './m4-source-read.mjs';
import {describeM4Correction} from './m4-release.mjs';
import {planRoute} from './router.mjs';
import {peerRequestKey} from './peer-turn.mjs';

const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fields=['ownerScope','taskId','threadId','sourceRef','grantRef'];
const text=s=>typeof s==='string' && !!s.trim();
function requireFact(ok,code){if(!ok) throw new Error(code);}

function replay(input,context,recorded){
  const {assignmentReview,...output}=recorded;
  requireFact(equal(output,planRoute(input,context)),'ROUTE_REPLAY_MISMATCH');
  if(assignmentReview)requireFact(assignmentReview.status==='reviewed' && assignmentReview.authorizesExecution===false &&
    equal(assignmentReview.decision,output.metacognition),'MANAGER_DECISION_MISMATCH');
  return recorded;
}
function startsAfter(events,one,route,initial,released,actor,requester,expectedRequestRef) {
  const window=one('peer_call_window',true);
  if(!window) return null;
  const opened=one('peer_window_open'),first=one('first_display'),v=window.value;
  requireFact(opened.sequence<route.sequence && opened.value.boundary==='single_task_transport' &&
    first.sequence>initial.sequence && window.sequence>first.sequence && v.openPointer===opened.pointer &&
    v.coverage==='all_consult_starts' && v.routeResultPointer===initial.pointer && v.firstDisplayPointer===first.pointer &&
    Array.isArray(v.calls) && Array.isArray(v.controls),'WINDOW_BOUNDARY_MISMATCH');
  const starts=events.filter(r=>r.kind==='peer_consult_start'), controls=events.filter(r=>r.kind==='peer_control');
  const checkList=(rows,list,keys)=>rows.length===list.length && rows.every((row,index)=>{
    const item=list[index];
    return item?.sourcePointer===row.pointer && item.sequence===row.sequence &&
      row.sequence>initial.sequence && row.sequence<first.sequence && keys.every(k=>item[k]===row.value[k]);
  });
  requireFact(checkList(starts,v.calls,['actor','requester','requestRef']) &&
    checkList(controls,v.controls,['kind']),'WINDOW_CONTENT_MISMATCH');
  const matches=starts.filter(r=>r.value.actor===actor && r.value.requester===requester &&
    r.value.requestRef===expectedRequestRef);
  requireFact(matches.every(r=>released && r.sequence>released.sequence),'CALL_WHILE_HELD');
  return matches.length;
}

export async function auditM4Releases({sources,scope,buildRef}) {
  try{
    requireFact(Array.isArray(sources) && scope && fields.every(k=>text(scope[k])),'SCOPE_REQUIRED');
    const rows=sources.filter(r=>r && fields.every(k=>r[k]===scope[k])).sort((a,b)=>a.sequence-b.sequence);
    const changes=rows.filter(r=>r.kind==='route_release');
    if(!changes.length) return {status:'not_observed'};
    requireFact(/^[a-f0-9]{64}$/.test(buildRef) && rows.every(r=>Number.isSafeInteger(r.sequence) && r.sequence>0 && text(r.pointer)) &&
      new Set(rows.map(r=>r.pointer)).size===rows.length && new Set(rows.map(r=>r.sequence)).size===rows.length,'UNBOUND_SOURCE');
    function one(kind,optional=false) {
      const matches=rows.filter(r=>r.kind===kind);
      requireFact(matches.length===1 || (optional && !matches.length),'INVALID_SOURCE_COUNT');
      return matches[0];
    }
    const grant=one('grant'),g=grant.value,route=one('route'),initial=one('route_result'),input=route.value.input;
    requireFact(g.active===true && g.purpose==='m4_single_turn' && g.contentApproved===true &&
      matchesWorkKind(g),'GRANT_INVALID');
    requireFact(grant.sequence<route.sequence && route.sequence<initial.sequence && route.value.buildRef===buildRef &&
      initial.value.buildRef===buildRef && initial.value.routePointer===route.pointer && input?.material?.basis==='user' &&
      input.threadId===scope.threadId && input.sourceRef===scope.sourceRef && (!input.activeTask || input.activeTask.id===scope.taskId) &&
      initial.value.routeInputSha256===hash(input) && initial.value.routeOutputSha256===hash(initial.value.routeOutput),'INITIAL_SOURCE_MISMATCH');
    let context=route.value.inhibitionContext,plan=replay(input,context,initial.value.routeOutput),prior=initial;
    let sourceRead;
    const transitions=changes.map(row=>{
      const v=row.value;
      requireFact(row.sequence>prior.sequence && v.priorPointer===prior.pointer && v.routePointer===route.pointer &&
        v.buildRef===buildRef && v.routeOutputSha256===hash(v.routeOutput),'RELEASE_SOURCE_MISMATCH');
      const next=replay(input,v.inhibitionContext,v.routeOutput);
      const transition=describeM4Correction(context,v.inhibitionContext,plan,next);
      requireFact(transition && Object.entries(transition).every(([key,value])=>equal(v[key],value)),'RELEASE_NOT_REPRODUCED');
      const fieldRead=verifyFieldRelease(rows,route,initial,row);
      if(fieldRead)sourceRead=fieldRead;
      context=v.inhibitionContext;plan=next;prior=row;
      return {pointer:row.pointer,sequence:row.sequence,priorPointer:v.priorPointer,actor:v.actor,disposition:v.disposition};
    });
    const final=changes.at(-1),packet=one('packet',true);
    if(packet) requireFact(packet.sequence>final.sequence && packet.value.releasePointer===final.pointer,'PACKET_RELEASE_MISMATCH');
    const {actor,requester}=final.value;
    requireFact(changes.every(r=>r.value.actor===actor && r.value.requester===requester),'DIFFERENT_OPERATION');
    const released=transitions.find(s=>s.disposition==='released');
    const spec=context.operations.find(o=>o.actor===actor);
    // Use the same canonical key as the normal sender, including typed work and receipt handling.
    const expectedRequestRef=peerRequestKey({threadId:scope.threadId,turnId:scope.sourceRef,requester,...spec});
    return {status:'verified',sourceClass:g.sourceClass,workKind:g.workKind,actor,requester,expectedRequestRef,
      initialPointer:initial.pointer,finalPointer:final.pointer,transitions,releasedAt:released?.sequence??null,
      callStartsAfterRelease:startsAfter(rows,one,route,initial,released,actor,requester,expectedRequestRef),
      ...(sourceRead?{sourceRead}:{}),outcomeMeasured:false};
  }catch(error){return {status:'unverified',reason:error.message};}
}

// For a still-open hold report only the observation already present at the boundary.
export function auditM4SourceHold({sources,scope,buildRef}) {
  try {
    requireFact(Array.isArray(sources) && scope && fields.every(k=>text(scope[k])),'SCOPE_REQUIRED');
    const rows=sources.filter(r=>r && fields.every(k=>r[k]===scope[k]));
    const reads=rows.filter(r=>r.kind==='source_read');
    if(!reads.length || reads.length>1 || reads[0].value.status!=='missing' ||
       rows.some(r=>['route_release','revoked','peer_control'].includes(r.kind)))return {status:'not_observed'};
    requireFact(/^[a-f0-9]{64}$/.test(buildRef) &&
      rows.every(r=>Number.isSafeInteger(r.sequence) && r.sequence>0 && text(r.pointer)) &&
      new Set(rows.map(r=>r.pointer)).size===rows.length && new Set(rows.map(r=>r.sequence)).size===rows.length,'UNBOUND_SOURCE');
    function one(kind) {
      const matches=rows.filter(r=>r.kind===kind);
      requireFact(matches.length===1,'INVALID_SOURCE_COUNT');return matches[0];
    }
    const grant=one('grant'),route=one('route'),initial=one('route_result'),input=route.value.input;
    const g=grant.value;
    requireFact(g.active===true && g.purpose==='m4_single_turn' && g.contentApproved===true &&
      matchesWorkKind(g) && grant.sequence<reads[0].sequence,'GRANT_INVALID');
    requireFact(route.value.buildRef===buildRef && initial.value.buildRef===buildRef && initial.value.routePointer===route.pointer &&
      input?.material?.basis==='user' && input.threadId===scope.threadId && input.sourceRef===scope.sourceRef &&
      (!input.activeTask || input.activeTask.id===scope.taskId && input.activeTask.threadId===scope.threadId) &&
      initial.value.routeInputSha256===hash(input) && initial.value.routeOutputSha256===hash(initial.value.routeOutput),'INITIAL_SOURCE_MISMATCH');
    replay(input,route.value.inhibitionContext,initial.value.routeOutput);
    const read=verifyFieldHold(reads[0],route,initial);
    return {status:'held',sourceClass:g.sourceClass,workKind:g.workKind,reason:initial.value.routeOutput.metacognition.reason,
      ...read,outcomeMeasured:false};
  }catch(error){return {status:'unverified',reason:error.message};}
}
