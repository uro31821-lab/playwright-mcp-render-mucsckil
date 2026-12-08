/** One private directory per account. Each slot contains one media-free immutable goal version. */
import {mkdirSync, readFileSync, readdirSync, openSync, writeFileSync, fsyncSync, closeSync, linkSync, unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {freeze, idOK, requireThat, verifyGoal} from './reference-goal.mjs';

export class ReferenceStore {
  constructor(accountDirectory) {
    requireThat(typeof accountDirectory === 'string' && accountDirectory.trim(),'PRIVATE_GOAL_DIRECTORY_REQUIRED');
    this.root=accountDirectory;
  }
  directory(goalId) { requireThat(idOK(goalId),'INVALID_GOAL_ID'); return join(this.root,goalId); }
  history(goalId) {
    const dir=this.directory(goalId);
    let names;
    try { names=readdirSync(dir); } catch (e) { if (e.code==='ENOENT') return []; throw e; }
    const slots=names.filter(n=>/^[1-9][0-9]*\.json$/.test(n)).map(n=>Number(n.slice(0,-5))).sort((a,b)=>a-b);
    let parent=null;
    return slots.map((version,i)=>{
      requireThat(version===i+1,'GOAL_HISTORY_GAP');
      const goal=verifyGoal(JSON.parse(readFileSync(join(dir,version+'.json'),'utf8')));
      requireThat(goal.goalId===goalId && goal.version===version && goal.parentDigest===parent,'GOAL_HISTORY_LINK');
      parent=goal.digest; return freeze(goal);
    });
  }
  latest(goalId) { return this.history(goalId).at(-1) ?? null; }
  successorPath(goal) { return join(this.directory(goal.goalId),'.transitions',goal.digest+'.json'); }
  readSuccessor(goal) {
    let text;
    try {text=readFileSync(this.successorPath(goal),'utf8');}
    catch(error){if(error.code==='ENOENT')return null;throw error;}
    const next=verifyGoal(JSON.parse(text));
    const same=next.goalId===goal.goalId;
    requireThat(same?next.version===goal.version+1 && next.parentDigest===goal.digest:
      next.version===1 && next.parentDigest===null,'GOAL_SUCCESSOR_BINDING');
    return next;
  }
  publishLink(existingPath,goal) {
    const dir=this.directory(goal.goalId),dest=join(dir,goal.version+'.json');
    mkdirSync(dir,{recursive:true,mode:0o700});
    try {linkSync(existingPath,dest);}
    catch(error) {
      if(error.code!=='EEXIST')throw error;
      const winner=verifyGoal(JSON.parse(readFileSync(dest,'utf8')));
      requireThat(winner.digest===goal.digest,'STALE_BASE');
      return;
    }
    this.syncDirectory(dir);
  }
  syncDirectory(dir) {
    if(process.platform==='win32')return;
    const fd=openSync(dir,'r');try {fsyncSync(fd);}finally{closeSync(fd);}
  }
  // latest(id) remains a historical, single-project lookup. active(id) follows explicit project replacements.
  // A transition file is a hard link to the immutable successor. A reader can finish publication after a crash.
  active(goalId) {
    let current=this.latest(goalId);
    const seen=new Set();
    while(current){
      requireThat(!seen.has(current.digest),'GOAL_SUCCESSOR_CYCLE');
      seen.add(current.digest);
      const successor=this.readSuccessor(current);
      if(!successor)break;
      this.publishLink(this.successorPath(current),successor);
      current=this.latest(successor.goalId);
    }
    return current;
  }
  isCurrent(goal) { return this.active(goal.goalId)?.digest===goal.digest; }
  commit(goal,{replaceFrom=null}={}) {
    verifyGoal(goal);
    const existing=this.latest(goal.goalId);
    if (existing?.requestId===goal.requestId && existing.inputDigest===goal.inputDigest) {
      requireThat(this.isCurrent(existing),'SUPERSEDED');
      if(replaceFrom)requireThat(this.readSuccessor(replaceFrom)?.digest===existing.digest,'GOAL_SUCCESSOR_BINDING');
      return existing;
    }
    requireThat((existing?.version??0)===goal.version-1 && (existing?.digest??null)===goal.parentDigest,'STALE_BASE');
    if(replaceFrom) {
      verifyGoal(replaceFrom);
      requireThat(existing===null && goal.goalId!==replaceFrom.goalId && this.latest(replaceFrom.goalId)?.digest===replaceFrom.digest,'STALE_BASE');
    }
    const source=replaceFrom??existing, dir=this.directory(goal.goalId);
    mkdirSync(dir,{recursive:true,mode:0o700});
    this.syncDirectory(this.root);
    const tmp=join(dir,'.pending-'+randomUUID());
    const fd=openSync(tmp,'wx',0o600);
    try {
      try {writeFileSync(fd,JSON.stringify(goal)+'\n');fsyncSync(fd);}finally{closeSync(fd);}
      if(source){
        // Every successor, whether a new version or a different project, competes for the same source slot.
        const transition=this.successorPath(source),transitionDir=join(this.directory(source.goalId),'.transitions');
        mkdirSync(transitionDir,{recursive:true,mode:0o700});
        this.syncDirectory(this.directory(source.goalId));
        try {linkSync(tmp,transition);}
        catch(error){if(error.code!=='EEXIST')throw error;}
        this.syncDirectory(transitionDir);
        const winner=this.readSuccessor(source);
        this.publishLink(transition,winner);
        requireThat(winner.goalId===goal.goalId && winner.requestId===goal.requestId && winner.inputDigest===goal.inputDigest,'STALE_BASE');
        return freeze(winner);
      }
      const dest=join(dir,goal.version+'.json');
      try {linkSync(tmp,dest);}
      catch(error){
        if(error.code!=='EEXIST')throw error;
        const winner=this.latest(goal.goalId);
        requireThat(winner?.requestId===goal.requestId && winner.inputDigest===goal.inputDigest,'STALE_BASE');
        return winner;
      }
      this.syncDirectory(dir);
      return freeze(structuredClone(goal));
    } finally {unlinkSync(tmp);}
  }
}
