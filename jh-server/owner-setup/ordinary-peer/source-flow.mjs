import {createHash} from 'node:crypto';
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
// Narrow, non-authorizing transport metadata. No raw content or device id leaves this function.
export function deviceTrace(owner,x){
 const o=x.observation;
 const selected=x.status==='selection_checked_against_supplied_snapshot'&&x.authorizesExecution===false&&x.automaticReplayAllowed===false;
 const applied=o?.state==='applied'&&o.source==='host_jobs'&&o.optionId===x.selectedOptionId&&o.requestBinding&&o.observedAt;
 if(!selected&&!applied)return {};
 const key=digest([owner,x.domain,selected?x.taskId:x.source.taskId,x.sourceRevision,selected?x.optionId:x.selectedOptionId]);
 return {'jh/source400':{key,stage:selected?'selection':'application',fingerprint:digest([key,selected?x.nativeArguments:o]),grantsApproval:false}};
}
export function stationTrace(result){
 const page=result.result.pages[0];
 return {outputHash:digest([result.jobId,result.taskDigest,page.capturedAt,digest(page)]),receiptRequired:true};
}
// Rebuild on each sample so expired, removed or conflicting halves cannot stay paired.
export function pendingSources(state,now,db,owner){
 const counts=Object.fromEntries(['06','07','08','09','11'].map(g=>[g,{onlyA:0,onlyB:0,conflict:0,both:0}]));
 const cases=new Map();
 for(const e of Object.values(state.events)){
  const m=/^jh_src_(06|07|08|09|11)_[a-f0-9]{64}$/.exec(e.operation);
  if(!m||e.domain!=='orchestration'||e.engine!=='jh-agent'||!e.taskId?.startsWith('host-task-')||
   e.source!=='host_verified'||e.outcome!=='observed'||!(Date.parse(e.timestamp)<=now&&Date.parse(e.timestamp)>=now-2592000000))continue;
  const refs=e.evidenceRefs;
  if(!Array.isArray(refs)||refs.length!==2||!/^sha256:[a-f0-9]{64}$/.test(refs[1]))continue;
  const side=/^source:([ab])_([a-f0-9]{64})$/.exec(refs[0]);
  if(!side)continue;
  const key=e.operation+side[2];
  if(!cases.has(key))cases.set(key,{g:m[1],a:new Set(),b:new Set()});
  cases.get(key)[side[1]].add(refs[1]);
 }
 for(const {g,a,b} of cases.values()){
  const conflict=a.size>1||b.size>1||a.has([...b][0]);
  counts[g][conflict?'conflict':!a.size?'onlyB':!b.size?'onlyA':'both']++;
 }
 const reviews=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='explore_review_v1'").get()
  ?db.prepare('SELECT COUNT(*) n FROM explore_review_v1 WHERE owner=? AND at BETWEEN ? AND ?').get(owner,now-2592000000,now).n:0;
 return {version:400,counts,reviews,independentlyVerified:false,grantsApproval:false};
}
