import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {mkdtempSync,mkdirSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openStationQueue} from './queue.mjs';
import {createPublicStationPhone} from './public-phone-broker.mjs';
import {createStationBridge} from './bridge.mjs';
import {createPhoneHttp} from './phone-http.mjs';
import {PUBLIC_PHONE_PATH,PUBLIC_PHONE_WORKER_PATH} from './public-phone-contract.mjs';
import {validateOwnerConfiguration,EXPECTED_ORIGIN,EXPECTED_CATALOG} from '../deployment/owner-config.mjs';
import {createPublicPhoneClient} from '../station-web-worker/public-phone-client.mjs';
import {executeInteractiveGoogle} from '../station-web-worker/interactive-google.mjs';
import {runOne} from '../station-web-worker/worker.mjs';
import {searchUrl} from '../station-web-worker/browser.mjs';

for(const completionLoss of ['none','before acceptance','after acceptance'])
test('real owner/queue/Google roundtrip keeps one task with Resume response loss: '+completionLoss,async t=>{
  const dir=mkdtempSync(join(tmpdir(),'jh-public-roundtrip-')),at=Date.now(),clock=()=>at;
  const config=validateOwnerConfiguration({version:1,serverOrigin:EXPECTED_ORIGIN,catalogDigest:EXPECTED_CATALOG,
    googleWebClientId:'synthetic-roundtrip.apps.googleusercontent.com',allowedPresenterClientIds:['synthetic-roundtrip.apps.googleusercontent.com'],
    ownerSubject:'synthetic-roundtrip-owner',ownerLabel:'Synthetic owner',storageMount:dir,storageEpoch:'roundtrip-fixture-epoch'});
  mkdirSync(config.stateDir,{recursive:true,mode:0o700});
  const key=randomBytes(32),token=randomBytes(32).toString('base64url'),workerHash=createHash('sha256').update(token).digest('hex');
  const worker={workerId:randomUUID(),hostname:'SYNTHETIC-PHONE-ROUNDTRIP',adapter:'playwright-public-web-v1'};
  const queue=openStationQueue(config,key,{clock}),registration=()=>({workerHash,...worker});
  const broker=createPublicStationPhone({config,queueFor:()=>queue,registration,clock});
  const bridge=createStationBridge({config,queueFor:()=>queue,registration,phoneService:()=>broker});
  const http=createPhoneHttp({config,broker,clock,publicWeb:true,verifier:{async verify(proof,nonce){
    assert.equal(proof,'synthetic-owner-proof');assert.match(nonce,/^[a-f0-9]{64}$/u);return {accountDigest:config.accountDigest};}}});
  const server=createServer(async(req,res)=>{if(!await http.handle(req,res)&&!await broker.worker(req,res)&&!await bridge.worker(req,res))res.writeHead(404).end();});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+server.address().port;
  const grant={owner:config.accountDigest,aud:config.serverOrigin,resource:config.serverOrigin+'/mcp',client:'synthetic-client',notebookGrant:randomUUID()};
  const meta={'openai/session':'synthetic-roundtrip-chat','openai/subject':'synthetic-subject'},task={kind:'search',query:'synthetic public information',provider:'google',limit:2};
  const privatePost=path=>async payload=>{const r=await fetch(base+path,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+token},body:JSON.stringify(payload)});
    assert.equal(r.status,200);return r.json();};
  const post=privatePost('/station/web/worker'),phoneTransport=privatePost(PUBLIC_PHONE_WORKER_PATH),confirmations=[];
  let dropped=false;
  const phonePost=async payload=>{
    if(payload.operation!=='complete'||payload.result.status!=='resumed')return phoneTransport(payload);
    confirmations.push(structuredClone(payload));
    if(!dropped&&completionLoss==='before acceptance'){dropped=true;throw Error('synthetic request loss');}
    const reply=await phoneTransport(payload);
    if(!dropped&&completionLoss==='after acceptance'){assert.equal(reply.status,'accepted');dropped=true;throw Error('synthetic ACK loss');}
    return reply;
  },client=createPublicPhoneClient({worker,post:phonePost,clock});
  t.after(async()=>{await client.close();http.close();broker.close();queue.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));key.fill(0);rmSync(dir,{recursive:true,force:true});});
  queue.heartbeat(workerHash,worker);const first=bridge.submit({requestId:'synthetic_public_roundtrip_0001',task},()=>grant,meta);
  assert.equal(first.status,'queued');
  let challenge=true,url='about:blank',epoch=0,closed=false,visits=0,inputs=0;
  const main={evaluate:async()=>({documentId:'synthetic-document',epoch,url,sensitiveFocus:false,width:800,height:600,scrollX:0,scrollY:0,scale:1})};
  const page={on(){},off(){},mainFrame:()=>main,frames:()=>[main],url:()=>url,isClosed:()=>closed,bringToFront:async()=>assert.fail('no PC focus'),
    goto:async target=>{assert.equal(target,searchUrl(task));visits++;url='https://www.google.com/sorry/index';},
    evaluate:async()=>({title:challenge?'Synthetic challenge':'Synthetic result',text:challenge?'':'Public fixture result',challenge,
      links:challenge?[]:[{title:'Synthetic allowed source',url:'https://www.naver.com/'}]}),
    screenshot:async()=>Buffer.from([255,216,challenge?1:2,255,217]),
    mouse:{click:async()=>{inputs++;challenge=false;url=searchUrl(task);epoch++;},wheel:async()=>assert.fail('unexpected scroll')},
    keyboard:{insertText:async()=>assert.fail('unexpected text'),press:async()=>assert.fail('unexpected key')}};
  const context={routeWebSocket:async()=>{},addInitScript:async()=>{},newPage:async()=>page,on(){},route:async()=>{},close:async()=>{closed=true;}};
  const chromium={launch:async()=>({newContext:async()=>context,close:async()=>{closed=true;}})};
  const outboxEntries=new Map(),saved=[],outbox={list:()=>[...outboxEntries.values()],save:value=>{saved.push(structuredClone(value));outboxEntries.set(value.jobId,value);},settle:id=>outboxEntries.delete(id)};
  let step=0,link,cookie,csrf,frame;
  async function ownerAction(action){const body=JSON.stringify({id:link.channelId,csrf,requestId:randomUUID(),revision:1,action});
    const send=()=>fetch(base+PUBLIC_PHONE_PATH+'/action',{method:'POST',headers:{origin:config.serverOrigin,cookie,'content-type':'application/json'},body});
    const r=await send();assert.equal(r.status,200);const queued=await r.json();assert.equal(queued.status,'queued');
    if(action.kind==='resume')assert.deepEqual(await (await send()).json(),queued);
    const completed=await client.one();
    if(action.kind==='resume'&&completionLoss!=='none'){
      assert.equal(completed.status,'outcome_unknown');
      assert.equal(bridge.status({jobId:first.jobId},()=>grant,meta).status,completionLoss==='after acceptance'?'claimed':'needs_user');
      assert.equal((await client.one()).status,'accepted');
    } else assert.equal(completed.status,'accepted');
  }
  async function state(){const r=await fetch(base+PUBLIC_PHONE_PATH+'/state?id='+link.channelId,{headers:{cookie}});assert.equal(r.status,200);return r.json();}
  async function ownerLogin(){const opened=await fetch(base+PUBLIC_PHONE_PATH+'?id='+link.channelId);const html=await opened.text();
    const pendingCookie=opened.headers.getSetCookie()[0].split(';')[0],loginCsrf=html.match(/name="csrf" value="([a-f0-9]{64})"/u)[1];
    const auth=await fetch(base+PUBLIC_PHONE_PATH+'/auth',{method:'POST',redirect:'manual',headers:{origin:config.serverOrigin,cookie:pendingCookie},
      body:new URLSearchParams({id:link.channelId,csrf:loginCsrf,idToken:'synthetic-owner-proof'})});assert.equal(auth.status,303);
    cookie=auth.headers.getSetCookie()[0].split(';')[0];const app=await fetch(base+PUBLIC_PHONE_PATH+'?id='+link.channelId,{headers:{cookie}});
    csrf=(await app.text()).match(new RegExp('\\)\\("'+link.channelId+'","([a-f0-9]{64})","/station/web/phone"\\);','u'))[1];}
  const result=await runOne({settings:{worker,dir},post,outbox,clock,claim:()=>true,run:(original,options)=>executeInteractiveGoogle(original,{...options,
    chromium,clock,settings:{dir},publicPhone:client,proxyFactory:async()=>({url:'http://127.0.0.1:1',close(){}}),delayFn:async()=>{
      ++step;assert(step<=3,'no automatic repeat or fresh search');
      const observed=bridge.status({jobId:first.jobId},()=>grant,meta);assert.equal(observed.status,'needs_user');assert.equal(observed.jobId,first.jobId);
      assert(!JSON.stringify(observed).includes('frameId'));
      if(step===1){link=bridge.phone({operation:'open',jobId:first.jobId},()=>grant,meta);assert.equal(link.status,'phone_link_ready');
        await ownerLogin();await ownerAction({kind:'frame'});frame=(await state()).frame;assert(frame);}
      else if(step===2){await ownerAction({kind:'click',frameId:frame.frameId,x:10,y:10});assert.equal(challenge,false);
        assert.equal(bridge.status({jobId:first.jobId},()=>grant,meta).status,'needs_user');}
      else await ownerAction({kind:'resume'});
    }})});
  assert.equal(result.status,'completed');assert.equal(result.jobId,first.jobId);assert.equal(visits,1);assert.equal(inputs,1);assert.equal(closed,true);
  assert.equal(confirmations.length,completionLoss==='none'?1:2);
  for(const receipt of confirmations)assert.deepEqual(receipt,confirmations[0]);
  const final=bridge.status({jobId:first.jobId},()=>grant,meta);assert.equal(final.status,'completed');
  const returnedUrl=new URL(final.result.pages[0].url);assert.equal(returnedUrl.origin,'https://www.google.com');
  assert.equal(returnedUrl.pathname,'/search');assert.equal(returnedUrl.searchParams.get('q'),task.query);
  assert.equal(broker.summary(JSON.stringify(['wrong-chat']),link.channelId).status,'unavailable');
  assert.equal(queue.claim(workerHash,worker).status,'idle');assert.equal(outboxEntries.size,0);
  assert(!JSON.stringify(saved).includes(frame.data));assert(!JSON.stringify(saved).includes('frameId'));
  assert(!readFileSync(join(config.stateDir,'private-station-web.sqlite')).includes(Buffer.from(frame.data)));
});
