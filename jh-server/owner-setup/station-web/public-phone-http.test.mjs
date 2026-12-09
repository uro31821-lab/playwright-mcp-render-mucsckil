import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Script} from 'node:vm';
import {createPhoneHttp} from './phone-http.mjs';
import {validateOwnerConfiguration,EXPECTED_ORIGIN,EXPECTED_CATALOG} from '../deployment/owner-config.mjs';
import {PUBLIC_PHONE_PATH} from './public-phone-contract.mjs';
import {publicSearchPhoneAction,publicSearchPhoneView} from './public-phone-view.mjs';

const id='1'.repeat(64),otherId='2'.repeat(64),jobId='1485665e-344c-4a72-bbee-9bf47f4bb30b';
async function fixture(t) {
  let at=Date.now();const expiresAt=at+85000,calls=[];
  const config=validateOwnerConfiguration({version:1,serverOrigin:EXPECTED_ORIGIN,catalogDigest:EXPECTED_CATALOG,
    googleWebClientId:'synthetic-public-phone.apps.googleusercontent.com',allowedPresenterClientIds:['synthetic-public-phone.apps.googleusercontent.com'],
    ownerSubject:'synthetic-public-phone-owner',ownerLabel:'Synthetic owner',storageMount:join(tmpdir(),'public-phone-http'),storageEpoch:'public-phone-http-fixture'});
  let view={status:'needs_user',kind:'public_web',channelId:id,revision:1,job:{jobId,status:'claimed'},secret:'NEVER_REFLECT'};
  const broker={describe(channel){return channel===id&&expiresAt>at?{id,expiresAt}:null;},view(){return view;},async act(channel,input){
    calls.push({channel,input});return {status:'queued',commandId:input.requestId,secret:'NEVER_REFLECT'};}};
  const verifier={async verify(token,nonce){assert.match(nonce,/^[a-f0-9]{64}$/u);return {accountDigest:token==='owner'?config.accountDigest:'wrong'};}};
  const publicService=createPhoneHttp({config,broker,verifier,clock:()=>at,publicWeb:true});
  const checkoutService=createPhoneHttp({config,broker,verifier,clock:()=>at});
  const server=createServer(async(req,res)=>{if(!await publicService.handle(req,res)&&!await checkoutService.handle(req,res))res.writeHead(404).end();});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+server.address().port;
  t.after(async()=>{publicService.close();checkoutService.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  async function request(path,options={}){const r=await fetch(base+path,{redirect:'manual',...options});return {response:r,text:await r.text(),cookie:r.headers.getSetCookie()[0]?.split(';')[0]};}
  async function opened(path=PUBLIC_PHONE_PATH){const r=await request(path+'?id='+id);return {...r,csrf:r.text.match(/name="csrf" value="([a-f0-9]{64})"/u)?.[1]};}
  async function authenticate(page,path=PUBLIC_PHONE_PATH,token='owner',extra={}){
    return request(path+'/auth',{method:'POST',headers:{origin:config.serverOrigin,cookie:page.cookie??'',...extra},
      body:new URLSearchParams({id,csrf:page.csrf??'',idToken:token})});
  }
  async function login(path=PUBLIC_PHONE_PATH){const page=await opened(path),auth=await authenticate(page,path);assert.equal(auth.response.status,303,auth.text);
    const app=await request(path+'?id='+id,{headers:{cookie:auth.cookie}});
    const csrf=app.text.match(new RegExp('\\)\\("'+id+'","([a-f0-9]{64})"(?:,"/station/web/phone")?\\);','u'))?.[1];assert(csrf);
    return {...auth,csrf,app};}
  const action=(login,raw,headers={})=>request(PUBLIC_PHONE_PATH+'/action',{method:'POST',headers:{origin:config.serverOrigin,
    cookie:login.cookie,'content-type':'application/json',...headers},body:JSON.stringify({id,csrf:login.csrf,requestId:randomUUID(),revision:1,action:{kind:'frame'},...raw})});
  return {base,config,opened,authenticate,login,request,action,calls,setView(value){view=value;},advance(ms){at+=ms;}};
}

test('public phone locator gives no authority and rejects the wrong owner and reused login nonce',async t=>{
  const f=await fixture(t);
  assert.equal((await f.request(PUBLIC_PHONE_PATH+'/state?id='+id)).response.status,401);
  const page=await f.opened();assert.match(page.cookie,/^__Host-jh-station-public-phone=/);
  assert.match(page.response.headers.get('set-cookie'),/Secure; HttpOnly; SameSite=Lax/);
  const wrong=await f.authenticate(page,PUBLIC_PHONE_PATH,'not-owner');assert.equal(wrong.response.status,403);
  assert.equal((await f.authenticate(page)).response.status,403);
  const fresh=await f.opened(),auth=await f.authenticate(fresh);assert.equal(auth.response.status,303);
  assert.notEqual(auth.cookie,fresh.cookie);
  assert.equal((await f.authenticate(fresh)).response.status,403);
});

test('checkout and public phone cookies and action projections stay separate',async t=>{
  const f=await fixture(t),pub=await f.login(),checkout=await f.login('/station/phone');
  assert.equal((await f.request(PUBLIC_PHONE_PATH+'/state?id='+id,{headers:{cookie:checkout.cookie}})).response.status,401);
  assert.equal((await f.request('/station/phone/state?id='+id,{headers:{cookie:pub.cookie}})).response.status,401);
  for(const kind of ['handoff','control','payment','release','navigate'])assert.equal((await f.action(pub,{action:{kind}})).response.status,400);
  assert.equal(f.calls.length,0);
});

test('public phone requires action CSRF, same origin, same channel and original deadline',async t=>{
  const f=await fixture(t),pub=await f.login();
  assert.equal((await f.action(pub,{csrf:'0'.repeat(64)})).response.status,403);
  assert.equal((await f.action(pub,{id:otherId})).response.status,401);
  assert.equal((await f.action(pub,{}, {origin:'https://other.invalid'})).response.status,403);
  assert.equal((await f.action(pub,{}, {authorization:'Bearer fake'})).response.status,403);
  const good=await f.action(pub,{});assert.equal(good.response.status,200);assert(!good.text.includes('NEVER_REFLECT'));
  assert.equal(f.calls.length,1);
  f.advance(85000);assert.equal((await f.action(pub,{})).response.status,401);
  assert.equal(f.calls.length,1);
});

test('private frame is projected only while waiting and never echoes unexpected broker fields',async t=>{
  const f=await fixture(t),pub=await f.login();
  const frame={frameId:'f'.repeat(64),mimeType:'image/jpeg',data:Buffer.from([255,216,255,217]).toString('base64'),width:640,height:480,capturedAt:Date.now()};
  f.setView({status:'needs_user',kind:'public_web',channelId:id,revision:1,job:{jobId,status:'claimed',result:{password:'NEVER_REFLECT'}},frame,secret:'NEVER_REFLECT'});
  const ready=await f.request(PUBLIC_PHONE_PATH+'/state?id='+id,{headers:{cookie:pub.cookie}});const parsed=JSON.parse(ready.text);
  assert.equal(parsed.frame.frameId,frame.frameId);assert(!ready.text.includes('NEVER_REFLECT'));
  assert.match(ready.response.headers.get('cache-control'),/no-store/);
  f.setView({...parsed,status:'closed'});const closed=await f.request(PUBLIC_PHONE_PATH+'/state?id='+id,{headers:{cookie:pub.cookie}});
  assert(!Object.hasOwn(JSON.parse(closed.text),'frame'));
});

test('public phone page has explicit resume/cancel controls and its generated script parses',async t=>{
  const f=await fixture(t),pub=await f.login();
  assert.match(pub.app.text,/같은 검색 계속/);assert.match(pub.app.text,/이 검색 취소/);
  assert(!pub.app.text.includes('결제하기'));assert(!pub.app.text.includes('checkout'));
  const scripts=[...pub.app.text.matchAll(/<script nonce="[^"]+">([\s\S]*?)<\/script>/gu)].map(x=>x[1]);
  assert.equal(scripts.length,1);assert.doesNotThrow(()=>new Script(scripts[0]));
});

test('public browser projection accepts no script, URL, extra text, checkout control or model frame command',()=>{
  const raw={id,csrf:'a'.repeat(64),requestId:randomUUID(),revision:1,action:{kind:'resume'}};
  assert(publicSearchPhoneAction(raw));
  for(const changed of [{...raw,script:'x'},{...raw,action:{kind:'resume',url:'https://google.com'}},{...raw,revision:0},
    {...raw,action:{kind:'control',ref:'arbitrary',action:'click'}},{...raw,action:{kind:'frame',text:'secret'}}])assert.equal(publicSearchPhoneAction(changed),null);
  assert.equal(publicSearchPhoneView({status:'needs_user',channelId:otherId},id,Date.now()+1000).status,'unavailable');
});
