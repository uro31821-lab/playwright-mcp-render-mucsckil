// Authorizes one request for the fixed on-device approval prompt, never the comparison itself.
// Android must still consume fresh local consent and sign the completion.
import {randomBytes,createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {TYPE} from './review.mjs';
export const PREPARE='life_android_prepare_example_display';
const hash=v=>createHash('sha256').update(v).digest('hex');
const deny=Object.freeze({ok:false,code:'DISPLAY_PREPARATION_UNAVAILABLE',automaticReplayAllowed:false});
function caller(h,req){
 const v=req?.headers?.authorization;
 if(typeof v!=='string'||!/^Bearer \S+$/i.test(v)||h.mcpCallerAuthorized56(req)!==true||
   h.oauthAccessAuthorized56(v.slice(7))!==true)return null;
 return hash(v);
}
export function createPermits(h,now=Date.now){
 const pending=new Map();
 function issue(req,command){
  const device=h.select(null),session=h.active56(device),who=caller(h,req);
  if(!who||!session||!device||!h.life.durable||h.life.blocked.has(device)||
     typeof command!=='string'||!/^[a-f0-9]{32}$/.test(command)||h.life.requireCommand(device)!==command||
     h.life.current(device)!==command||!Number.isSafeInteger(session.expiresAt))return deny;
  const at=now(),until=Math.min(at+90000,session.expiresAt);
  for(const [k,v] of pending)if(at>=v.until||h.life.current(v.device)!==k)pending.delete(k);
  if(until<=at||pending.has(command)||pending.size>=8||[...h.life.workflows.values()].some(w=>w.commandId===command))return deny;
  const task=hash(JSON.stringify([TYPE,command,session.sessionId,session.deviceDigest,session.ownerDigest,session.trustId,randomBytes(32).toString('hex')]));
  pending.set(command,{device,session,trust:session.trustId,owner:session.ownerDigest,sid:session.sessionId,who,task,at,until});
  return {ok:true,task_digest:task,expiresAt:until,phoneApprovalRequired:true,automaticReplayAllowed:false};
 }
 function take(req,args,s){
  const cmd=args.command_id,p=pending.get(cmd);
  if(!p||p.session!==s||p.task!==args.task_digest||caller(h,req)!==p.who)return null;
  pending.delete(cmd);
  let state=0;
  function held(){
   const t=now();
   return t>=p.at&&t<p.until&&t<s.expiresAt&&s===h.active56(p.device)&&p.device===h.select(null)&&
    p.sid===s.sessionId&&p.owner===s.ownerDigest&&p.trust===s.trustId&&h.life.current(p.device)===cmd&&
    !h.life.blocked.has(p.device)&&caller(h,req)===p.who;
  }
  if(!held())return null;
  return Object.freeze({held,open(){if(state!==0||!held())return false;state=1;return true;},
   admit(j,r){
    if(state!==1)return false;state=2;
    return held()&&j.type===TYPE&&j.taskDigest===p.task&&j.commandId===cmd&&j.targetDeviceId===p.device&&
     j.secureSessionId===p.sid&&j.workflowId===r.workflowId&&r.commandId===cmd&&r.device===p.device;
   }});
 }
 function register(z,registerOAuthTool,input){
  registerOAuthTool(PREPARE,{title:'Prepare one right Chrome example.com display check',
   description:'Only on explicit request with a fresh BEGIN_COMMAND. Returns a short-lived digest for the same command. No device read. Separate local approval required.',
   inputSchema:{command_id:z.string().regex(/^[a-f0-9]{32}$/)},annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}},
   async args=>{
    try{
     const b=input.parsedBody,a=b?.params?.arguments;
     if(b.method!=='tools/call'||b.params.name!==PREPARE||!a||!isDeepStrictEqual(a,{command_id:a.command_id})||
       !isDeepStrictEqual(args,{})||input.raw63.length>16384||
       input.raw63.replace(/"(?:[^"\\]|\\.)*"|\s+/gu,x=>x.startsWith('"')?x:'')!==JSON.stringify(b))return h.textResult(deny);
     return h.textResult(issue(input.req,a.command_id));
    }catch{return h.textResult(deny);}
   });
 }
 return Object.freeze({issue,take,register});
}
