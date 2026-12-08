/** Short per-request receipts share the existing private goal directory. No camera commands are stored. */
import {mkdirSync,readFileSync,openSync,writeFileSync,fsyncSync,closeSync,linkSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {digest,digestOK,idOK,requireThat,verifyGoal} from './reference-goal.mjs';

export function replacementGoalId(request) {
  return digest(['JH.capture.new-goal.v1',request.goalId,request.requestId]).slice(0,32);
}
function files(store,sourceId,requestId) {
  requireThat(idOK(sourceId)&&idOK(requestId),'LANGUAGE_RECEIPT_BINDING');
  const dir=join(store.directory(sourceId),'language');
  return {dir,index:join(dir,requestId+'.json')};
}
function read(path) {
  try {return JSON.parse(readFileSync(path,'utf8'));}
  catch(error){if(error.code==='ENOENT')return null;throw error;}
}
function publish(dir,dest,data) {
  mkdirSync(dir,{recursive:true,mode:0o700});
  const tmp=join(dir,'.pending-'+randomUUID());
  const fd=openSync(tmp,'wx',0o600);
  try {
    try {writeFileSync(fd,JSON.stringify(data)+'\n');fsyncSync(fd);} finally {closeSync(fd);}
    try {linkSync(tmp,dest);}
    catch(error){if(error.code!=='EEXIST')throw error;return;}
    if(process.platform!=='win32'){
      const dirFd=openSync(dir,'r');try {fsyncSync(dirFd);} finally{closeSync(dirFd);}
    }
  } finally {unlinkSync(tmp);}
}
function removeDraft(path) {
  try {unlinkSync(path);} catch(error){if(error.code!=='ENOENT')throw error;}
}
function draftPath(dir,sum) {
  requireThat(digestOK(sum),'LANGUAGE_GOAL_DIGEST');
  return join(dir,'.goal-'+sum+'.pending');
}
export function findDecision(store,request,inputDigest) {
  const raw=read(files(store,request.goalId,request.requestId).index);
  if(!raw) return null;
  const {checksum,...body}=raw;
  requireThat(checksum===digest(body) && body.sourceGoalId===request.goalId && body.requestId===request.requestId,'LANGUAGE_RECEIPT_INVALID');
  requireThat(body.inputDigest===inputDigest,'REQUEST_ID_REUSED');
  return body;
}
// Persist a temporary goal before electing one interpretation for the request. Concurrent requests may have
// different GPT outputs. The elected interpretation is recoverable if the process dies before goal publication.
export function electDecision(store,request,body,goal) {
  const {dir,index}=files(store,request.goalId,request.requestId);
  if(goal) publish(dir,draftPath(dir,goal.digest),goal);
  publish(dir,index,{...body,checksum:digest(body)});
  const winner=findDecision(store,request,body.inputDigest);
  if(goal && winner.goalDigest!==goal.digest) removeDraft(draftPath(dir,goal.digest));
  return winner;
}
export function readOrCommitDecision(store,request,decision) {
  const {dir}=files(store,request.goalId,request.requestId);
  let current=store.latest(decision.goalId);
  if((current?.digest??null)!==decision.goalDigest){
    // Another caller may already have finished this request and published a subsequent version.
    if(store.history(decision.goalId).some(g=>g.digest===decision.goalDigest)) throw Error('SUPERSEDED');
    requireThat(decision.status==='GOAL_READY','SUPERSEDED');
    const path=draftPath(dir,decision.goalDigest);
    const source=store.latest(request.goalId);
    const sourceDigest=store.active(request.goalId)?.digest??null;
    if(sourceDigest!==request.baseDigest){
      // A simultaneous identical caller may have published this very goal since the head read above.
      current=store.latest(decision.goalId);
      removeDraft(path);
      requireThat(current?.digest===decision.goalDigest,'STALE_BASE');
      return current;
    }
    const staged=read(path);
    if(staged){
      const goal=verifyGoal(staged);
      requireThat(goal.digest===decision.goalDigest && goal.goalId===decision.goalId && goal.requestId===request.requestId &&
        goal.inputDigest===decision.inputDigest,'LANGUAGE_GOAL_BINDING');
      try {current=store.commit(goal,{replaceFrom:goal.goalId===request.goalId?null:source});}
      catch(error){if(['STALE_BASE','SUPERSEDED'].includes(error.message))removeDraft(path);throw error;}
    } else current=store.latest(decision.goalId);
  }
  requireThat((current?.digest??null)===decision.goalDigest,'LANGUAGE_GOAL_BINDING');
  requireThat(!current || store.isCurrent(current),'SUPERSEDED');
  if(decision.status==='GOAL_READY') removeDraft(draftPath(dir,decision.goalDigest));
  return current;
}
