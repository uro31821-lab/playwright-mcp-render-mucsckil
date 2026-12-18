// No listener, queue, signer, credential or approval issuer. Trusted ports are mandatory.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {prepareComparison,TYPE} from './review.mjs';
const check=c=>{if(!c)throw Error('ORIGINAL_NOT_HELD');};
const sha=x=>createHash('sha256').update(x).digest('hex');
const flags=fs.constants;
const dir=root=>{
 const st=fs.lstatSync(root);
 check(st.isDirectory() && st.uid===process.getuid() && (st.mode&0o777)===0o700 &&
   path.isAbsolute(root) && fs.realpathSync(root)===root);
 return [st.dev,st.ino];
};
// Exclusive creation is the point of no return. Uncertain or partial writes
// permanently consume the key as well. No automatic removal or fallback.
export function burn(root,key) {
 check(/^[a-f0-9]{64}$/.test(key) && typeof key==='string');
 const inode=dir(root);
 const name=path.join(root,'claim-'+key);
 const fd=fs.openSync(name,flags.O_CREAT|flags.O_EXCL|flags.O_NOFOLLOW|flags.O_WRONLY,0o600);
 let token;
 try {
   fs.writeFileSync(fd,'consumed-v1\n');fs.fsyncSync(fd);token=fs.fstatSync(fd);
 } finally {fs.closeSync(fd);}
 const parent=fs.openSync(root,flags.O_RDONLY|flags.O_DIRECTORY|flags.O_NOFOLLOW);
 try {fs.fsyncSync(parent);} finally {fs.closeSync(parent);}
 return ()=>{
   const st=fs.lstatSync(name);
   return same(inode,dir(root)) && st.dev===token.dev && st.ino===token.ino &&
      st.nlink===1 && st.isFile() && st.size===token.size && st.ctimeMs===token.ctimeMs &&
      st.uid===process.getuid() && (st.mode&0o777)===0o600 && fs.readFileSync(name,'utf8')==='consumed-v1\n';
 };
}
// original is the authenticated request BEFORE fallback/defaults. Caller cannot pass
// bindings through another channel. All proofs must be synchronous and host-owned.
export function bindOriginal(life,ports,root,original) {
 let requestSnapshot,initial,reservation,owned,w,held,job,entry,admitted=false;
 const checkLive=()=>{
   const s=ports.activeScope();
   check(life.durable && same(original,requestSnapshot) && same(initial,s) && life.current(s.device)===s.commandId &&
     !life.blocked.has(s.device) && ports.originalStillHeld(original,initial)===true);
   if(reservation){
     check(held() && life.workflows.get(w.id)===w && same(owned,w));
     life.requireWorkflow(w);
   }
   return s;
 };
 const host={
   now:()=>ports.now(),
   authenticatedCommand(){
     requestSnapshot=Object.freeze({...original});
     initial=Object.freeze({...ports.activeScope()});
     check(initial.commandId===original.command_id && life.requireCommand(initial.device)===original.command_id &&
       ports.consumeExplicitAuthorization(original,initial)===true);
     return checkLive();
   },
   reserveOriginalOnce(r){
     const s=checkLive();
     check(!reservation && r.commandId===s.commandId && r.device===s.device &&
       r.key===sha('example-claim-v1|'+s.commandId) && life.workflows.size<8 && !life.workflows.has(r.workflowId));
     for(const item of life.workflows.values())check(item.commandId!==s.commandId);
     const parent=fs.lstatSync(root);
     check(parent.isDirectory() && parent.uid===process.getuid() && !(parent.mode&0o022) && fs.realpathSync(root)===root);
     const privateRoot=path.join(root,"chrome-claims");
     fs.mkdirSync(privateRoot,{recursive:true,mode:0o700});
     held=burn(privateRoot,r.key);
     check(held());checkLive();
     w={id:r.workflowId,plan:r.plan,commandId:s.commandId,device:s.device,
       sessionId:s.sessionId,trustId:s.trustId,ownerDigest:s.ownerDigest,secureDeviceDigest:s.deviceDigest,
       createdAt:ports.now(),expiresAt:r.expiresAt,phase:'RUNNING',jobs:[],initialPackage:null,lastPackage:null};
     reservation=r;owned=structuredClone(w);life.workflows.set(w.id,w);
     life.persist();checkLive();return true;
   },
   scopeForOriginal(r){check(r===reservation);return checkLive();},
   isOriginalSignedJob(j,r){
     checkLive();check(r===reservation && ports.isOriginalSignedJob(j,r)===true);
     if(!job){
       job=j;
       entry={type:TYPE,stepId:'step_0',jobId:j.id,code:'ISSUED',runtimeDigest:life.runtimeDigest,
         jobDigest:sha(life.runtimeDigest+'|'+j.id)};
       w.jobs.push(entry);
       owned=structuredClone(w);life.persist();
     }
     check(job===j);checkLive();return true;
   },
   consumeAuthenticatedResult(j,value,r){
     checkLive();check(admitted && r===reservation && job===j && ports.consumeAuthenticatedResult(j,value,r)===true);
     checkLive();return true;
   }
 };
 const gate=prepareComparison(host,original);
 let closed=false;
 const unavailable=Object.freeze({ok:false,code:'EXAMPLE_DISPLAY_UNAVAILABLE',resultVerified:false,automaticReplayAllowed:false});
 // Retain the workflow link so the existing scoped discard can purge its
 // transient job. Never create a generic VERIFIED, READY or OPENED state.
 // Keep the one-use file even if terminal persistence is uncertain.
 const close=()=>{
   if(closed)return false;
   closed=true;gate?.discard();
   try {
     const owns=()=>life.workflows.get(reservation.workflowId)===w && same(owned,w) &&
       (entry ? w.jobs.length===1 && w.jobs[0]===entry : w.jobs.length===0);
     check(reservation && owns() && w.phase==='RUNNING');
     w.phase='NEEDS_REVIEW';
     if(entry)entry.code='EXAMPLE_DISPLAY_CLOSED';
     owned=structuredClone(w);
     check(life.persist()===undefined && owns());
     return true;
   } catch {return false;}
 };
 if(!gate){close();return null;}
 return Object.freeze({...gate,
   beforeMk(...args){
     if(!gate.beforeMk(...args)){close();return false;}
     return true;
   },
   classify(...args){
     const verdict=gate.classify(...args);
     if(verdict.kind!=='READ')close();
     return verdict;
   },
   beforeDispatch(j){
     if(!gate.beforeDispatch(j)){close();return false;}
     try{
       const before=structuredClone(j);
       check(!admitted && ports.consumeJobConsent(j,reservation)===true &&
          ports.isOriginalSignedJob(j,reservation)===true && same(j,before));
       checkLive();admitted=true;return true;
     }catch{close();return false;}
   },
   consumeCompletion(j,r){
     const answer=gate.consumeCompletion(j,r);
     if(!close() || !gate.isCheckedAnswer(answer))return unavailable;
     try {
       checkLive();
       const now=ports.now();
       check(Number.isSafeInteger(now) && now>=j.startedAtMs &&
         now<Math.min(reservation.expiresAt,j.expiresAtMs,j.secureExpiresAt));
       return answer;
     } catch {return unavailable;}
   },
   discard(){close();}
 });
}
