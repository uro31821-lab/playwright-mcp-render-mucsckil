// Passive, process-local event handoff. No input endpoint or permission effect.
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
const sinks=new Map();
// Production keeps PIN rotation and rejected stale sessions only.
const securityStages=new Set(['generationChanged','oldGenerationBlocked']);
const types=new Map(Object.entries({
  exploreReview:'06',pcComplete:'07',pcMatched:'07',phoneFrameReferenced:'07',
  selectionChecked:'08',deviceApplied:'08',deviceFailed:'08',
  generationCurrent:'09',authorizedRead:'09',generationChanged:'09',oldGenerationBlocked:'09',runtimeFiles:'09',
  serverRevision:'11'
}));
const sum=data=>createHash('sha256').update(data).digest('hex');
const hex=/^[a-f0-9]{64}$/;
const windowMs=30*86400000;
export function observeStage(owner,stage,ref,facts){
 try{
  const sink=sinks.get(owner);
  if(!sink||(sink.securityOnly&&!securityStages.has(stage))||!types.has(stage)||!Array.isArray(ref)||!ref.length||ref.some(v=>v==null||v===''))return;
  const key=sum(JSON.stringify([owner,types.get(stage),ref]));
  const digest=sum(JSON.stringify([key,stage,facts]));
  sink(stage,key,digest);
 }catch{/* Unavailable telemetry cannot change a domain result. */}
}
export function openProducer(db,owner,revision=process.env.RENDER_GIT_COMMIT,{securityOnly=false}={}){
 if(!owner||sinks.has(owner))return null;
 db.exec(`CREATE TABLE IF NOT EXISTS jh_stage_v1(owner TEXT NOT NULL, stage TEXT NOT NULL, binding TEXT NOT NULL, proof TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(owner,stage,binding,proof));
 CREATE INDEX IF NOT EXISTS jh_stage_time ON jh_stage_v1(owner,at)`);
 const add=db.prepare('INSERT OR IGNORE INTO jh_stage_v1 VALUES(?,?,?,?,?)');
 const prune=db.prepare('DELETE FROM jh_stage_v1 WHERE owner=? AND at<?');
 const trim=db.prepare('DELETE FROM jh_stage_v1 WHERE rowid IN (SELECT rowid FROM jh_stage_v1 WHERE owner=? ORDER BY at DESC,rowid DESC LIMIT -1 OFFSET 4096)');
 const rows=db.prepare('SELECT stage,binding,proof,at FROM jh_stage_v1 WHERE owner=? AND at BETWEEN ? AND ? ORDER BY at,rowid');
 let lost=0;
 const sink=(stage,key,digest)=>{
  try{
   if(db.isTransaction){lost++;return;}
   if(add.run(owner,stage,key,digest,Date.now()).changes){
    if(securityOnly)prune.run(owner,Date.now()-windowMs);
    trim.run(owner);
   }
  }catch{lost++;}
 };
 sink.securityOnly=securityOnly;
 sinks.set(owner,sink);
 if(!securityOnly&&typeof revision==='string'&&/^[a-f0-9]{40}$/.test(revision)){
  observeStage(owner,'serverRevision',[revision],revision);
  try{
   const files=['source-flow.mjs','producer-events.mjs','source-index.mjs','peer-service.mjs','explore-review.mjs','owner-pin-page.mjs','../station-web/bridge.mjs','../station-web/public-phone-broker.mjs','../a2ui/device/bridge.mjs'];
   const hashes=files.map(name=>[name,sum(readFileSync(new URL(name,import.meta.url)))]);
   observeStage(owner,'runtimeFiles',[revision],hashes);
  }catch{lost++;}
 }
 return {close(){if(sinks.get(owner)===sink)sinks.delete(owner);},
  expire(){prune.run(owner,Date.now()-windowMs);},
  snapshot(){
   const now=Date.now();
   prune.run(owner,now-windowMs);
   const stages={},seen=new Set();
   for(const r of rows.all(owner,now-windowMs,now)){
    if(!types.has(r.stage)||!hex.test(r.binding)||!hex.test(r.proof))continue;
    const item=stages[r.stage]??={group:types.get(r.stage),count:0,conflicts:0};
    if(seen.has(r.stage+r.binding))item.conflicts++;
    seen.add(r.stage+r.binding);
    item.count++;item.latest=r.at;item.digest=r.proof;
   }
   return {version:1,days:30,limit:4096,stages,lostSinceStart:lost,grantsApproval:false,acceptance:'not_evaluated'};
  }};
}
