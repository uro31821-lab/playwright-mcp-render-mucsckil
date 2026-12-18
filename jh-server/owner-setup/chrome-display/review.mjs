import {createHash,randomBytes} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
const sha=s=>createHash('sha256').update(s,'utf8').digest('hex');
const digest=(...parts)=>sha(parts.join('|'));
export const BASE='a777e1a88a0b7633ba983ca3054d2eb28f3b9c41596e0a46b93597d478a42ca1';
export const TOOL='life_android_compare_example_display', TYPE='compare_example_display';
const ID='jh.example.display.v1';
export const EXT=Object.freeze({id:ID,version:1,
  digest:digest(ID,TOOL,TYPE,'READ_ONLY','com.android.chrome','example.com','NONE',BASE)});
const hex=(s,n=64)=>typeof s==='string' && s.length===n && /^[a-f0-9]+$/.test(s);
const ms=v=>Number.isSafeInteger(v) && v>0;
const exact=(v,keys)=>!!v && typeof v==='object' && Object.getPrototypeOf(v)===Object.prototype &&
  Reflect.ownKeys(v).length===keys.length && keys.every(k=>{
    const d=Object.getOwnPropertyDescriptor(v,k);return d?.enumerable && 'value' in d;
  });
const stable=v=>v && typeof v==='object'?
  '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+stable(v[k])).join(',')+'}':JSON.stringify(v);
const unavailable=Object.freeze({ok:false,code:'EXAMPLE_DISPLAY_UNAVAILABLE',resultVerified:false,automaticReplayAllowed:false});
const check=c=>{if(!c)throw Error('EXAMPLE_SCOPE_UNAVAILABLE');};
const authKeys=['device','deviceDigest','sessionId','sessionExpiresAt','trustId','ownerDigest','commandId','catalogDigest','secureBridgeVersion'];
function validScope(s,now) {
  check(exact(s,authKeys) && s.catalogDigest===BASE && s.secureBridgeVersion===56 &&
    typeof s.device==='string' && s.device.trim().length>0 && s.device!=='android' && s.device.length<=160 &&
    typeof s.trustId==='string' && /^[A-Za-z0-9_-]{24,128}$/.test(s.trustId) &&
    typeof s.sessionId==='string' && /^[A-Za-z0-9_.-]{8,160}$/.test(s.sessionId) &&
    hex(s.commandId,32) && hex(s.deviceDigest) && hex(s.ownerDigest) &&
    ms(now) && ms(s.sessionExpiresAt) && now<s.sessionExpiresAt);
}

// Existing workflow uses JSON.stringify(payload) in insertion order before the
// four workflow fields. The Secure56 MAC separately covers canonical key order.
function fields(s,task,workflowId,now) {
  const p={taskId:task,effect:'READ_ONLY',action:'',index:0,viewportWidth:0,viewportHeight:0,
    scrollX:0,scrollY:0,waitMs:0,dataClass:'NONE',maxActionsInCall:20,commandId:s.commandId,
    operation:'COMPARE_EXAMPLE_DISPLAY',packageName:'com.android.chrome',allowedSideEffect:'NONE',
    exampleExtension:EXT,mcpToolName:TOOL,taskDigest:task,targetDeviceDigest:s.deviceDigest,
    secureRequestedEffect:'READ_ONLY',secureInvocationExpiresAt:now+45000,containsCredential:false};
  const workflowPlanDigest=digest('jh-mcp-compare-example-display-v1',workflowId,s.commandId,s.trustId,
    s.ownerDigest,s.deviceDigest,s.sessionId,task);
  const workflowStepId='step_0';
  const workflowActionDigest=digest('jh-mcp-workflow-step-v1',workflowId,workflowPlanDigest,
    workflowStepId,TYPE,JSON.stringify(p));
  return Object.freeze({...p,workflowId,workflowStepId,workflowPlanDigest,workflowActionDigest});
}
function validReply(r,p,id) {
  check(exact(r,['ok','code','resultVerified','automaticReplayAllowed','jhMcpWorkflow']));
  const keys=['workflowId','workflowStepId','workflowPlanDigest','workflowActionDigest'];
  const w=r.jhMcpWorkflow;
  check(exact(w,[...keys,'jobId']) && w.jobId===id && keys.every(k=>w[k]===p[k]));
  const yes=r.code==='EXAMPLE_DISPLAY_MATCH'||r.code==='EXAMPLE_DISPLAY_NO_MATCH';
  check((yes||r.code===unavailable.code) && r.ok===yes && r.resultVerified===yes && r.automaticReplayAllowed===false);
  return yes?Object.freeze({ok:true,code:r.code,resultVerified:true,automaticReplayAllowed:false}):unavailable;
}

// host is a trusted, synchronous, process-local adapter. Never wire data.
// Every missing proof, drift or exception closes this particular attempt.
export function prepareComparison(host,request) {
  try {
    // Original authenticated input, BEFORE jhCommandTool56 strips command_id.
    check(exact(request,['command_id','task_digest']) && hex(request.command_id,32) && hex(request.task_digest));
    const {command_id:command,task_digest:task}=request;
    const start=host.now(), first=host.authenticatedCommand();
    validScope(first,start);
    const s=Object.freeze({...first});
    check(s.commandId===command && ms(start+45000));
    const id='jh_mcp_'+(randomBytes(16).toString('hex'));
    check(/^jh_mcp_[a-f0-9]{32}$/.test(id));
    const p=fields(s,task,id,start);
    const until=Math.min(s.sessionExpiresAt,p.secureInvocationExpiresAt);
    const reservation=Object.freeze({key:digest('example-claim-v1',command),workflowId:id,
      plan:p.workflowPlanDigest,commandId:command,device:s.device,expiresAt:until});
    // This must atomically burn the command and join the original workflow discard fence.
    check(host.reserveOriginalOnce(reservation)===true);
    // Track only a fresh, fully validated receipt. A transport acknowledgement
    // must never promote UNAVAILABLE to a verified screen observation.
    let checkedReceipt=null;
    let last=start,stage='BOUND',signed=null,original=null,stopped=false;
    function live() {
      const now=host.now();check(ms(now)&&now>=last&&now<until);last=now;
      const next=host.scopeForOriginal(reservation);
      validScope(next,now);check(!stopped && same(s,next));
    }
    function guard(phase,fn,denied=false) {
      try {
        check(stage===phase);stage='CLOSED';live();return fn();
      } catch {stage='CLOSED';return denied;}
    }
    const lifecycle=['id','type','status','targetDeviceId','createdAtMs','expiresAtMs',
      'secureSessionId','secureNonce','secureExpiresAt','securePayloadDigest','secureMac'];
    const fence=(j,progress)=>{
      // Owner runtime attaches exactly one non-enumerable property after signing.
      // The server must keep checking this binding; it must never be in the wire JSON.
      const tag=Object.getOwnPropertyDescriptor(j,'trustBindingId');
      check(tag && 'value' in tag && tag.value===s.trustId && tag.enumerable===false &&
        tag.writable===true && tag.configurable===false);
      const keys=[...lifecycle,...Object.keys(p),...(progress?['startedAtMs']:[])];
      check(Object.getPrototypeOf(j)===Object.prototype && Reflect.ownKeys(j).length===keys.length+1 &&
        keys.every(k=>{const d=Object.getOwnPropertyDescriptor(j,k);return d?.enumerable && 'value' in d;}));
      check(j.type===TYPE && typeof j.id==='string' && /^job_[1-9][0-9]*$/.test(j.id) &&
        j.status===(progress?'in_progress':'queued') && j.targetDeviceId===s.device &&
        j.secureSessionId===s.sessionId && ms(j.createdAtMs) && j.createdAtMs>=start && j.createdAtMs<=last &&
        ms(j.expiresAtMs) && j.expiresAtMs>last && ms(j.secureExpiresAt) &&
        j.secureExpiresAt>last && j.secureExpiresAt<=Math.min(s.sessionExpiresAt,j.createdAtMs+45000) &&
        typeof j.secureNonce==='string' && /^[a-zA-Z0-9_-]{16,128}$/.test(j.secureNonce) &&
        hex(j.secureMac) && j.securePayloadDigest===sha(stable(p)) &&
        Object.keys(p).every(k=>same(j[k],p[k])) && exact(j.exampleExtension,['id','version','digest']));
      if(progress)check(ms(j.startedAtMs) && j.startedAtMs>=j.createdAtMs && j.startedAtMs<=last);
      if(signed)check(j===original && lifecycle.filter(k=>k!=='status').every(k=>signed[k]===j[k]));
    };
    live();
    return Object.freeze({
      payload:p,
      beforeMk(type,payload,device) {
        return guard('BOUND',()=>{
          check(type===TYPE && device===s.device && exact(payload,Object.keys(p)) && same(p,payload));
          stage='PREPARED';return true;
        });
      },
      classify(j,payload) {
        return guard('PREPARED',()=>{
          check(exact(payload,Object.keys(p)) && same(p,payload));fence(j,false);
          check(host.isOriginalSignedJob(j,reservation)===true);
          live();original=j;signed=Object.freeze({...j});stage='QUEUED';
          return Object.freeze({kind:'READ'});
        },Object.freeze({kind:'DENY',code:'EXAMPLE_SCOPE_UNAVAILABLE'}));
      },
      beforeDispatch(j) {
        return guard('QUEUED',()=>{
          fence(j,false);check(host.isOriginalSignedJob(j,reservation)===true);
          live();stage='ISSUED';return true;
        });
      },
      afterConsent(j) {
        return guard('ISSUED',()=>{
          live();fence(j,false);check(host.isOriginalSignedJob(j,reservation)===true);
          stage='ISSUED';return true;
        });
      },
      // This proof must come exclusively from authenticated HTTP completion,
      // tied to the exact job and result before any job redaction or storage.
      consumeCompletion(j,r) {
        return guard('ISSUED',()=>{
          fence(j,true);check(host.consumeAuthenticatedResult(j,r,reservation)===true);
          const answer=validReply(r,p,j.id);
          live();stage='CLOSED';
          checkedReceipt=Object.freeze({...answer});
          return checkedReceipt;
        },unavailable);
      },
      isCheckedAnswer(answer){return !!checkedReceipt && checkedReceipt===answer;},
      discard(){stopped=true;stage='CLOSED';}
    });
  } catch {return null;}
}


// A marked job must never fall through to another tool family or generic READ.
// The attempt comes from the host's original reservation, never from the payload.
export function classifyReview(job,payload,attempt) {
  const marked=x=>x?.type===TYPE || x?.mcpToolName===TOOL ||
    x?.operation==='COMPARE_EXAMPLE_DISPLAY' || Object.hasOwn(x??{},'exampleExtension');
  if(!marked(job) && !marked(payload))return null;
  return attempt?.classify(job,payload)??Object.freeze({kind:'DENY',code:'EXAMPLE_SCOPE_UNAVAILABLE'});
}
