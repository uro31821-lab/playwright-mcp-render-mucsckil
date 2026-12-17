import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,createHmac,randomBytes,randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createStationBridge,inspectOriginalWebReceipt,VERIFY_TASK} from './bridge.mjs';
import {openStationQueue} from './queue.mjs';
import {bind401,subscriber401,exchange401,handle401} from './delivery401.mjs';
const hash=x=>createHash('sha256').update(x).digest('hex');
function setup(t){
 const stateDir=mkdtempSync(join(tmpdir(),'jh-receipts-')),owner=hash(randomUUID());
 const config={stateDir,accountDigest:owner,serverOrigin:'https://station.invalid'};
 const secret=randomBytes(32),key=randomBytes(32),sessionId='s56_'+randomBytes(18).toString('base64url');
 const active={ownerDigest:owner,sessionId,deviceDigest:hash(randomUUID()),trustId:randomUUID(),secret,expiresAt:Date.now()+300000};
 let ok=true;bind401(active,()=>ok);
 const open=()=>openStationQueue(config,key,{inspect401:inspectOriginalWebReceipt});
 let queue=open();t.after(()=>{ok=false;queue.close();rmSync(stateDir,{recursive:true,force:true})});
 const info={workerId:randomUUID(),hostname:'SYNTHETIC',adapter:'playwright-public-web-v1'},token=hash(randomUUID());
 const bridge=createStationBridge({config,queueFor:()=>queue,workerHash:()=>token,expectedHost:()=>info.hostname});
 const grant=()=>({owner,aud:config.serverOrigin,client:'test',resource:config.serverOrigin+'/mcp',notebookGrant:'grant'});
 const meta={'openai/session':'test-chat'};
 const mac=s=>createHmac('sha256',secret).update(s).digest('hex');
 function request(fields='-|-|-|-',ttl=20000){
  const line=['JH401',sessionId,randomBytes(18).toString('base64url'),Date.now()+ttl,fields].join('|');
  return line+'|'+mac(line);
 }
 function send(line=request()){
  const reply=exchange401(owner,line,()=>queue);
  if(!reply)return null;
  assert.equal(reply.split('|')[2],line.split('|')[2]);assert.equal(mac(reply.slice(0,-65)),reply.slice(-64));
  return reply.split('|').slice(3,-1).join('|');
 }
 function job(){
  queue.heartbeat(token,info);
  const q=bridge.submit({task:VERIFY_TASK,requestId:randomUUID()},grant,meta);
  assert.equal(q.status,'queued');
  const c=queue.claim(token,info),at=Date.now(),url=VERIFY_TASK.urls[0];
  const result={pages:[{requestedUrl:url,url,title:'private title',text:'private text',capturedAt:at,links:[]}],execution:{...info,startedAt:at,finishedAt:at}};
  assert.equal(queue.complete({jobId:q.jobId,lease:c.lease,taskDigest:c.taskDigest,outcome:'completed',result},token,info).status,'completed');
  return (m=meta)=>bridge.status({jobId:q.jobId},grant,m);
 }
 return {send,request,job,owner,active,stop:()=>{ok=false},restart:()=>{queue.close();queue=open()}};
}
test('final summary arrives only after signed app response; immutable across restart',t=>{
 const f=setup(t);assert.equal(f.send(),'idle');
 const status=f.job(),msg=f.send();
 assert(!msg.includes('private')&&!msg.includes('https'));assert.equal(status().phoneReceipt,undefined);
 const [tag,job,task,at,page,out,challenge]=msg.split('|');
 assert.equal(tag,'completed');assert.equal(out,hash(JSON.stringify([job,task,+at,page])));
 const id=randomUUID(),ack=[job,challenge,out,id].join('|');
 assert.equal(f.send(f.request(ack.replace(out,hash('other')))),null);
 assert.equal(f.send(f.request(ack.replace(challenge,hash('wrong')))),null);
 assert.equal(f.send(f.request(ack)),'stored|'+id);
 f.restart();assert.equal(f.send(),'idle');assert.equal(f.send(f.request(ack)),'stored|'+id);
 assert.equal(f.send(f.request(ack.replace(id,randomUUID()))),null);
 assert.equal(status({'openai/session':'other'}).phoneReceipt,undefined);
 assert.equal(status().phoneReceipt.receiptId,id);assert.equal(status().phoneReceipt.userRead,false);
 t.diagnostic('scoped acknowledgement persisted');
});
test('unsubscribed, forged, expired, replayed, revoked, cross-owner',t=>{
 const f=setup(t),status=f.job(),p=f.request();
 assert.equal(f.send(p.slice(0,-64)+'0'.repeat(64)),null);assert.equal(f.send(f.request(undefined,-100)),null);
 assert.equal(exchange401(hash('other'),p,()=>{}),null);
 assert.equal(f.send(p),'idle');assert.equal(f.send(p),null);
 assert.equal(status().phoneReceipt,undefined);
 f.stop();assert.equal(f.send(),null);assert.equal(subscriber401(f.owner),null);
});
test('multiple subscribers block ambiguous delivery, subscription expires',t=>{
 const f=setup(t);f.send();assert(subscriber401(f.owner));assert.equal(subscriber401(f.owner,Date.now()+91000),null);
 const g=setup(t);g.active.ownerDigest=f.owner;g.send();
 const req=g.request();exchange401(f.owner,req,()=>({delivery401:{next:()=>null}}));
 assert.equal(subscriber401(f.owner),null);
});
test('no route or invalid transport cannot open queue',()=>{
 assert.equal(handle401({url:'/other'},null,'',null),false);
 let code;handle401({url:'/station/web/receipt401',method:'POST',headers:{}},{writeHead:x=>code=x,end(){}},'owner',()=>assert.fail());
 assert.equal(code,403);
});
test('resolve registered session once and enforce live revocation',()=>{
 const owner=hash(randomUUID()),secret=randomBytes(32),sessionId=randomUUID();
 const active={ownerDigest:owner,sessionId,deviceDigest:hash(randomUUID()),trustId:randomUUID(),secret,expiresAt:Date.now()+300000};
 let ok=true,count=0;
 function request(){
  const material=['JH401',sessionId,randomBytes(18).toString('base64url'),Date.now()+30000,'-','-','-','-'].join('|');
  const proof=material+'|'+createHmac('sha256',secret).update(material).digest('hex');
  let code;
  handle401({url:'/station/web/receipt401',method:'POST',headers:{'content-length':'0','x-jh-delivery':proof}},{writeHead:x=>code=x,end(){}},owner,()=>({delivery401:{next:()=>null}}),sid=>{count++;assert.equal(sid,sessionId);return {active,allowed:()=>ok}});
  return code;
 }
 assert.equal(request(),200);assert.equal(request(),200);assert.equal(count,1);
 assert.ok(subscriber401(owner));ok=false;assert.equal(request(),403);assert.equal(subscriber401(owner),null);
});
