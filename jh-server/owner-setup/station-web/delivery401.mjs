// No action or web content crosses this channel. Only final public-read result summaries.
import {createHmac,createHash,timingSafeEqual,randomBytes} from 'node:crypto';
import {stationTrace} from '../ordinary-peer/source-flow.mjs';
const links=new Map(),hex=/^[0-9a-f]{64}$/,uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const sha=s=>createHash('sha256').update(s).digest('hex');
const mac=(a,s)=>createHmac('sha256',a.secret).update(s).digest('hex');
export function bind401(active,allowed){
 if(!active.trustId||!hex.test(active.ownerDigest)||!hex.test(active.deviceDigest))return;
 for(const [key,v] of links)if(v.active.deviceDigest===active.deviceDigest||v.active.expiresAt<=Date.now())links.delete(key);
 if(links.size<32)links.set(active.sessionId,{active,allowed,seen:new Map(),until:0});
}
export function subscriber401(owner,now=Date.now()){
 const live=[...links.values()].filter(v=>v.active.ownerDigest===owner&&v.until>now&&v.allowed());
 return live.length===1?sha(live[0].active.trustId+'|'+live[0].active.deviceDigest):null;
}
export function exchange401(owner,line,queue,now=Date.now()){
 if(typeof line!=='string'||line.length>650||!/^[a-zA-Z0-9_|-]+$/.test(line))return null;
 const [tag,sid,nonce,exp,job,challenge,out,id,sig,...rest]=line.split('|'),v=links.get(sid),a=v?.active;
 if(rest.length||tag!=='JH401'||!v||owner!==a.ownerDigest||!/^[A-Za-z0-9_-]{24}$/.test(nonce)||
    !/^\d{13}$/.test(exp)||+exp<=now||+exp>now+60000||+exp>a.expiresAt||!hex.test(sig)||v.seen.has(nonce))return null;
 const pull=[job,challenge,out,id].every(x=>x==='-');
 if(!pull&&!(uuid.test(job)&&hex.test(challenge)&&hex.test(out)&&uuid.test(id)))return null;
 if(!timingSafeEqual(Buffer.from(sig),Buffer.from(mac(a,line.slice(0,-65))))||!v.allowed())return null;
 for(const [key,t] of v.seen)if(t<=now)v.seen.delete(key);
 if(v.seen.size>=24)return null;
 v.seen.set(nonce,+exp);
 const device=sha(a.trustId+'|'+a.deviceDigest);
 let answer;
 if(pull){
  v.until=now+90000;
  answer=queue().delivery401.next(device,now)??'idle';
 }else{
  if(!queue().delivery401.ack(device,job,challenge,out,id,now))return null;
  answer='stored|'+id;
 }
 const result='JH401R|'+sid+'|'+nonce+'|'+answer;
 return result+'|'+mac(a,result);
}
export function handle401(req,res,owner,queue,resolve){
 if(req.url!=='/station/web/receipt401')return false;
 let reply;
 try{
  if(req.method==='POST'&&req.headers['content-length']==='0'&&!req.headers['transfer-encoding'])
  {
   const proof=req.headers['x-jh-delivery'];
   if(resolve&&typeof proof==='string'&&proof.length<=650){
    const sid=proof.split('|')[1];
    if(sid&&!links.has(sid)){
     const match=resolve(sid);
     if(match?.active?.sessionId===sid&&match.active.ownerDigest===owner)bind401(match.active,match.allowed);
    }
   }
   reply=exchange401(owner,proof,queue);
  }
 }catch{}
 res.writeHead(reply?200:403,{'Cache-Control':'no-store','Content-Type':'text/plain; charset=utf-8'});
 res.end(reply||'unavailable');return true;
}
export function deliveryStore401(db,snapshot,inspect){
 db.exec(`CREATE TABLE IF NOT EXISTS station_delivery_401(
  job TEXT PRIMARY KEY REFERENCES station_web_jobs(id) ON DELETE CASCADE,
  device TEXT NOT NULL,challenge TEXT NOT NULL,output TEXT,receipt TEXT UNIQUE,received INTEGER)`);
 return {
  subscribe(job,device){
   if(!device)return;
   db.prepare('INSERT OR IGNORE INTO station_delivery_401(job,device,challenge) VALUES(?,?,?)').run(job,device,randomBytes(32).toString('hex'));
  },
  next(device,now){
   const rows=db.prepare(`SELECT j.*,d.challenge FROM station_delivery_401 d JOIN station_web_jobs j ON d.job=j.id
    WHERE d.device=? AND d.receipt IS NULL AND j.state='completed' AND j.terminal_at BETWEEN ? AND ? ORDER BY j.terminal_at`).all(device,now-3600000,now);
   for(const row of rows){
    const r=snapshot(row,true),p=r.result?.pages?.[0];
    if(!p||inspect(r,p.requestedUrl).status!=='original_receipt_matched'||p.capturedAt<now-3600000||r.result.execution.finishedAt>now)continue;
    const {outputHash}=stationTrace(r);
    if(!db.prepare('UPDATE station_delivery_401 SET output=? WHERE job=? AND receipt IS NULL AND (output IS NULL OR output=?)').run(outputHash,r.jobId,outputHash).changes)continue;
    return ['completed',r.jobId,r.taskDigest,p.capturedAt,sha(JSON.stringify(p)),outputHash,row.challenge].join('|');
   }
  },
  ack(device,job,challenge,out,id,now){
   const row=db.prepare(`SELECT j.*,d.receipt AS deliveryId FROM station_delivery_401 d JOIN station_web_jobs j ON d.job=j.id
     WHERE d.device=? AND d.job=? AND d.challenge=? AND d.output=? AND j.state='completed' AND j.terminal_at BETWEEN ? AND ?`).get(device,job,challenge,out,now-3600000,now);
   if(!row)return false;
   const r=snapshot(row,true);
   if(stationTrace(r).outputHash!==out||r.result.execution.finishedAt>now||r.result.pages[0].capturedAt<now-3600000)return false;
   if(row.deliveryId)return row.deliveryId===id;
   return db.prepare('UPDATE OR IGNORE station_delivery_401 SET receipt=?,received=? WHERE job=? AND receipt IS NULL').run(id,now,job).changes===1;
  },
  read(jobId,outputHash){
   const r=db.prepare('SELECT receipt,received FROM station_delivery_401 WHERE job=? AND output=? AND receipt IS NOT NULL').get(jobId,outputHash);
   return r?{scope:'same_owner_chat',verified:true,device:'phone',status:'received',jobId,outputHash,receiptId:r.receipt,receivedAt:r.received,content:'completion_summary',userRead:false}:undefined;
  }
 };
}
