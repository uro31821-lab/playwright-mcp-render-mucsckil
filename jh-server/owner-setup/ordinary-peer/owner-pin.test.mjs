import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes,randomInt} from 'node:crypto';
import {createOwnerChannel} from './owner-channel.mjs';
import {rememberSeconds,validNewPin} from './owner-pin-store.mjs';

function randomPin() {
  let value;
  do {value=String(randomInt(100000000,1000000000));} while(!validNewPin(value));
  return value;
}
const params={client_id:'https://chatgpt.com/oauth/client.json',redirect_uri:'https://chatgpt.com/connector_platform_oauth_redirect',
  scope:'mcp',resource:'https://owner.invalid/mcp',state:'test',response_type:'code',
  code_challenge_method:'S256',code_challenge:'a'.repeat(43)};
const allowed=uri=>uri===params.redirect_uri;
function fixture(t) {
  const stateDir=mkdtempSync(join(tmpdir(),'jh-primary-test-'));
  const config={accountDigest:'b'.repeat(64),googleWebClientId:'test',serverOrigin:'https://owner.invalid',stateDir};
  let now=1000000;
  const key=randomBytes(32);
  const open=()=>createOwnerChannel(config,{pinKey:key,clock:()=>now,peer:{},verifier:{
    async verify(proof,nonce) {assert.equal(proof,nonce);return {accountDigest:config.accountDigest};}
  }});
  let owner=open();
  t.after(()=>{owner.close();rmSync(stateDir,{recursive:true,force:true});});
  function browser() {
    const jar=new Map();
    function request(){return {headers:{origin:config.serverOrigin,cookie:[...jar].map(([k,v])=>k+'='+v).join('; ')}};}
    function response(){return {headers:{},setHeader(name,value){this.headers[name]=value;},writeHead(status,headers){this.status=status;Object.assign(this.headers,headers);return this;},end(body){this.html=body;this.writableEnded=true;}};}
    function accept(res){
      const value=res.headers['set-cookie'];
      if(value){assert.match(value,/Secure; (?:HttpOnly; SameSite=Lax|SameSite=Lax)/);assert.match(value,/HttpOnly/);
        const [name,save]=value.split(';')[0].split('=');jar.set(name,save);}
      const nonce=res.html?.match(/name="pin_nonce" value="([a-f0-9]+)"/)?.[1];
      return {res,nonce};
    }
    function get(p=params){const res=response();owner.authorizePage(request(),res,p,allowed);return accept(res);}
    async function post(fields,p=params){const res=response();const claims=await owner.authorizePost(request(),res,{...p,...fields},allowed);return {...accept(res),claims};}
    async function setupStart(page) {
      const proof=page.res.html.match(/data-nonce="([a-f0-9]+)"/)[1];
      return post({peer_proof:proof,pin_owner_setup:'yes'});
    }
    async function enroll(pin) {
      const first=await setupStart(get());
      return post({pin_action:'save',pin_nonce:first.nonce,pin,pin_confirm:pin,pin_remember:'yes'});
    }
    return {get,post,setupStart,enroll};
  }
  return {browser,restart(){owner.close();owner=open();},advance(ms){now+=ms;},accepted:claims=>owner.accepted(claims,params,true)};
}

test('owner enrollment, same PIN on two browsers, remembered scope survives reload and restart',async t=>{
  const f=fixture(t),home=f.browser(),clinic=f.browser(),pin=randomPin();
  assert.match(home.get().res.html,/처음 한 번/);
  const saved=await home.enroll(pin);
  assert.equal(saved.claims.pinGeneration,1);
  assert(f.accepted(saved.claims));
  assert(!home.get().res.html.includes('name="pin"'));
  assert.match(home.get().res.html,/이 PC에서 PIN을 확인/);
  const first=clinic.get();assert.match(first.res.html,/name="pin"/);
  assert(!first.res.html.includes('accounts.google.com'));
  const signed=await clinic.post({pin_action:'login',pin_nonce:first.nonce,pin,pin_remember:'yes'});
  assert.equal(signed.claims.owner,saved.claims.owner);
  f.restart();
  for(const b of [home,clinic]){
    const ready=b.get({...params,state:'fresh',code_challenge:'b'.repeat(43)});
    assert.match(ready.res.html,/이 PC에서 PIN을 확인/);
    const cont=await b.post({pin_action:'continue',pin_nonce:ready.nonce},{...params,state:'fresh',code_challenge:'b'.repeat(43)});
    assert.equal(cont.claims.pinGeneration,1);
  }
  assert.match(clinic.get({...params,client_id:'https://chatgpt.com/oauth/other/client.json'}).res.html,/name="pin"/);
  f.advance(rememberSeconds*1000+1);
  assert.match(clinic.get().res.html,/name="pin"/);
});

test('untrusted clients stay basic; one-use state and explicit recovery revoke earlier PIN sessions',async t=>{
  const f=fixture(t),a=f.browser(),b=f.browser(),pin=randomPin();
  const initial=await a.enroll(pin);
  const start=b.get();
  assert.equal((await b.post({pin_action:'basic',pin_nonce:start.nonce})).claims,null);
  await assert.rejects(b.post({pin_action:'login',pin_nonce:start.nonce,pin}));
  const fresh=b.get();
  await assert.rejects(a.post({pin_action:'login',pin_nonce:fresh.nonce,pin}));
  await assert.rejects(b.post({pin_action:'save',pin_nonce:fresh.nonce,pin,pin_confirm:pin}));
  const status=a.get();
  const reset=await a.post({pin_action:'recovery',pin_nonce:status.nonce});
  assert.match(reset.res.html,/다시 정하려면/);
  const screen=await a.setupStart(reset);
  assert(!screen.res.html.includes('accounts.google.com'));
  const next=randomPin();
  const newer=await a.post({pin_action:'save',pin_nonce:screen.nonce,pin:next,pin_confirm:next});
  assert.equal(newer.claims.pinGeneration,2);
  assert.equal(f.accepted(initial.claims),false);
  assert.match(a.get().res.html,/name="pin"/);
  const q=b.get();
  assert.equal((await b.post({pin_action:'login',pin_nonce:q.nonce,pin})).claims,null);
  const correct=b.get();
  assert.equal((await b.post({pin_action:'login',pin_nonce:correct.nonce,pin:next})).claims.pinGeneration,2);
  assert.match(b.get().res.html,/name="pin"/);
});

test('attempt budget is shared across browsers, survives restart, expires at the fixed window',async t=>{
  const f=fixture(t),a=f.browser(),b=f.browser(),pin=randomPin();
  await a.enroll(pin);
  let other=randomPin();while(other===pin) other=randomPin();
  for(let i=0;i<5;i++){const p=b.get();assert.equal((await b.post({pin_action:'login',pin_nonce:p.nonce,pin:other})).claims,null);}
  f.restart();
  const c=f.browser(),p=c.get();
  const locked=await c.post({pin_action:'login',pin_nonce:p.nonce,pin});
  assert.match(locked.res.html,/15분 후/);
  f.advance(15*60000+1);
  const resumed=c.get();assert.equal((await c.post({pin_action:'login',pin_nonce:resumed.nonce,pin})).claims.pinGeneration,1);
});
