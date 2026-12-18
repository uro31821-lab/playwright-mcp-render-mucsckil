// The caller must provide independent consent and cancellation checks, never request fields.
import {bindOriginal} from './adapter.mjs';
import {TOOL,TYPE} from './review.mjs';
import {isDeepStrictEqual as same} from 'node:util';
const requireTrue=v=>{if(v!==true)throw Error('DISPLAY_UNAVAILABLE')};
const unavailable=Object.freeze({ok:false,code:'EXAMPLE_DISPLAY_UNAVAILABLE',resultVerified:false,automaticReplayAllowed:false});
export function attach(h,root,now,permit) {
  let gate,job,identity,device,started,proof,deadline,initialSession,initialAuth;
  let terminal=false,attempted=false,result=unavailable,authorizing=false;
  const clean=()=>{
    if(terminal)return;
    terminal=true;proof=null;
    gate?.discard();
    if(job){
      if(h.jobs.get(identity)===job)h.jobs.delete(identity);
      for(const [k,c] of h.recentJobs)if(c.v===job)h.recentJobs.delete(k);
      for(const [d,q] of h.queues)if(q.includes(identity))h.queues.set(d,q.filter(id=>id!==identity));
      for(const k of Object.keys(job))Reflect.deleteProperty(job,k);
    }
    gate=job=initialSession=initialAuth=null;
    permit.closed?.();
  };
  const verified=j=>!terminal && !!j && j===job && j.id===identity && h.jobs.get(identity)===j &&
    h.active56(device)===initialSession && j.targetDeviceId===device &&
    Object.getOwnPropertyDescriptor(j,'trustBindingId')?.value===initialSession.trustId &&
    j.secureSessionId===initialSession.sessionId && j.securePayloadDigest===h.payloadDigest56(gate.payload) &&
    h.eqHex56(j.secureMac,h.hmac56(initialSession.secret,
      [j.secureSessionId,j.id,j.type,j.secureNonce,j.secureExpiresAt,j.securePayloadDigest].join('|')));
  const current=()=>{
    const a=h.active56(device),dm=h.devices.get(device);
    requireTrue(!terminal && !!a && a===initialSession && device===h.select(null) &&
      dm?.secureBridgeVersion===56 && dm.deviceDigest===a.deviceDigest && a.deviceDigest===h.sha56('jh56|'+device));
    return {device,deviceDigest:a.deviceDigest,trustId:a.trustId,ownerDigest:a.ownerDigest,sessionId:a.sessionId,
      sessionExpiresAt:a.expiresAt,commandId:h.life.current(device),catalogDigest:h.catalog,secureBridgeVersion:dm.secureBridgeVersion};
  };
  async function start(caller,original) {
    if(attempted||terminal)return false;
    attempted=true;
    try{
      requireTrue(h.mcpCallerAuthorized56(caller));
      initialAuth=caller.headers.authorization;
      device=h.select(null);initialSession=h.active56(device);current();
      const live=()=>!terminal && caller.headers.authorization===initialAuth &&
        h.mcpCallerAuthorized56(caller) && permit.held(original,initialSession)===true;
      const ports={
        activeScope:current,now,originalStillHeld:live,
        consumeExplicitAuthorization:(x,s)=>live() && permit.open(x,s)===true,
        isOriginalSignedJob:verified,consumeJobConsent:(j,s)=>verified(j) && permit.admit(j,s)===true,
        consumeAuthenticatedResult:(j,r)=>{
          const value=proof;proof=null;
          return value?.job===j && value?.result===r && j.startedAtMs===started && verified(j);
        }
      };
      // Preserve the exact argument object before the existing context wrapper removes command_id.
      const accepted=await h.call(TOOL,original,async stripped=>{
        requireTrue(same(stripped,{task_digest:original.task_digest}));
        gate=bindOriginal(h.life,ports,root,original);
        requireTrue(!!gate && !terminal && gate.beforeMk(TYPE,gate.payload,device));
        const before=new Set(h.jobs.values());
        const made=h.mk(TYPE,gate.payload,device);
        requireTrue(!before.has(made));
        job=made;identity=made.id;
        deadline=Math.min(initialSession.expiresAt,job.secureExpiresAt,job.secureInvocationExpiresAt);
        requireTrue(gate.classify(job,gate.payload).kind==='READ' && verified(job));
        return true;
      });
      requireTrue(accepted===true && live() && verified(job));
      return true;
    }catch{clean();return false;}
  }
  function dispatch(j,d,dm,present){
    try{
      requireTrue(!authorizing && !started && d===device && present===true &&
        dm?.secureBridgeVersion===56 && dm.deviceDigest===initialSession.deviceDigest && verified(j));
      authorizing=true;
      requireTrue(gate.beforeDispatch(j) && verified(j) && gate.afterConsent(j));
      requireTrue(now()<deadline);
      return true;
    }catch{clean();return false;}
    finally{authorizing=false;}
  }
  function confirm(j){
    try{
      requireTrue(!started && verified(j) && j.status==='in_progress' &&
        Number.isSafeInteger(j.startedAtMs) && j.startedAtMs>=j.createdAtMs &&
        j.startedAtMs<=now() && now()<deadline);
      started=j.startedAtMs;return true;
    }catch{clean();return false;}
  }
  function authenticated(j,raw,pathId){
    // Invoked synchronously only inside the verified completion branch of the signed dispatcher.
    try{
      requireTrue(!!started && pathId===identity && verified(j) && j.startedAtMs===started && !proof);
      requireTrue(Buffer.isBuffer(raw) && raw.length>0 && raw.length<4096);
      const body=JSON.parse(raw.toString('utf8'));
      // Android emits compact JSONObject. Reject duplicate names, unknown outer fields and invalid UTF-8.
      requireTrue(body!==null && Object.hasOwn(body,'result') && raw.equals(Buffer.from(JSON.stringify({result:body.result}))));
      proof={job:j,result:body.result};
      const answer=gate.consumeCompletion(j,body.result);
      requireTrue(proof===null && !terminal);
      result=answer;
      return gate.isCheckedAnswer(answer);
    }catch{return false;}
    finally{clean();}
  }
  return Object.freeze({start,hooks:Object.freeze({dispatch,confirm,authenticated,fail:clean}),
    stop:clean,expire:()=>{if(now()>=deadline||job && (h.jobs.get(identity)!==job||
      !['queued','in_progress'].includes(job.status)))clean();},
    read:()=>result});
}
