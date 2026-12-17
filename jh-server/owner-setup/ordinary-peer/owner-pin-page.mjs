import {observeStage} from './producer-events.mjs';
import {randomBytes, createHash} from 'node:crypto';
import {openOwnerPinStore, rememberSeconds, validNewPin} from './owner-pin-store.mjs';

const flowCookie = '__Host-jh-pin-flow';
const deviceCookie = '__Host-jh-remembered';
const random = () => randomBytes(32).toString('hex');
const fields = ['response_type','client_id','redirect_uri','code_challenge','code_challenge_method','resource','scope','state'];
const deviceFields = ['client_id','redirect_uri','resource','scope'];
const fingerprint = (params, names) => createHash('sha256').update(JSON.stringify(names.map(n=>params[n]??null))).digest('hex');
const escape = value => String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const cookie = (name,value,age) => name+'='+value+'; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age='+age;
function readCookie(req,name) {
  const prefix=name+'=';
  const items=String(req.headers.cookie??'').split(';').map(x=>x.trim()).filter(x=>x.startsWith(prefix));
  const value=items.length===1 && items[0].slice(prefix.length);
  return /^[a-f0-9]{64}$/.test(value) ? value : '';
}
function denied() {throw Object.assign(Error('Owner PIN confirmation expired'),{code:'PIN_FLOW'});}
function input(name, text, registration) {
  return '<label>'+text+' <input type="password" name="'+name+'" inputmode="numeric" pattern="[0-9]{8,12}" minlength="8" maxlength="12" required autocomplete="'+(registration?'new-password':'current-password')+'"></label>';
}

export function withOwnerPin(owner,config,key,clock=Date.now) {
  const store=openOwnerPinStore(config,key,clock);
  const challenges=new Map();
  function page(req,res,params,allowedCallback,step,note='') {
    const now=clock();
    for(const [id,c] of challenges) if(c.expires<=now) challenges.delete(id);
    if(challenges.size>=1024) {res.writeHead(429,{'cache-control':'no-store'}).end('잠시 후 다시 연결해 주세요.');return;}
    const browser=readCookie(req,flowCookie)||random();
    const nonce=random();
    challenges.set(nonce,{browser,request:fingerprint(params,fields),step,generation:store.generation(),expires:now+300000});
    const hidden=fields.filter(k=>params[k]!==undefined).map(k=>
      '<input type="hidden" name="'+k+'" value="'+escape(params[k])+'">').join('');
    const button=(action,label)=>'<button name="pin_action" value="'+action+'">'+label+'</button>';
    const form=body=>'<form method="post" action="/oauth/authorize">'+hidden+
      '<input type="hidden" name="pin_nonce" value="'+nonce+'">'+body+'</form>';
    const remember='<label><input type="checkbox" name="pin_remember" value="yes" checked> 이 브라우저에서 30일간 PIN 기억</label>';
    const general=form(button('basic','기존 기능만 연결'));
    let content;
    if(step==='change') {
      content='<h1>JH 전용 PIN 등록</h1><p>병원과 집에서 쓸 숫자 8~12자리를 정하세요. 연속되거나 반복되는 번호는 피하세요.</p>'+
        form(input('pin','새 PIN',true)+input('pin_confirm','새 PIN 확인',true)+remember+button('save','PIN 저장하고 연결'));
    } else if(step==='known') {
      content='<h1>이 PC에서 PIN을 확인했습니다</h1><p>기억한 권한으로 ChatGPT에 연결합니다.</p>'+
        form(button('continue','연결 계속'))+general+form(button('recovery','PIN 재설정'));
    } else {
      content='<h1>JH 전용 PIN</h1><p>병원과 집에서 쓰는 같은 PIN을 입력하세요.</p>'+
        form(input('pin','PIN',false)+remember+button('login','연결'))+general+form(button('recovery','PIN을 잊었어요'));
    }
    const callback=params.redirect_uri;
    let action="'self'";
    if(allowedCallback?.(callback)) {
      const url=new URL(callback);
      if(url.href===callback && !url.username && !url.password && !url.search && !url.hash) action+=' '+url.href;
    }
    res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','referrer-policy':'strict-origin',
      'x-frame-options':'DENY','x-content-type-options':'nosniff','set-cookie':cookie(flowCookie,browser,300),
      'content-security-policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action "+action})
      .end('<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>JH 전용 PIN</title>'+
        '<style>body{font:18px system-ui;max-width:29rem;margin:3rem auto;padding:0 1rem}label,button{display:block;margin:1rem 0}input,button{font:inherit}button{padding:.5rem 1rem}</style>'+
        (note?'<p role="alert">'+escape(note)+'</p>':'')+content+'</html>');
  }
  function authorizePage(req,res,params,allowed) {
    if(!store.generation()) return owner.page(res,params,allowed,'enroll');
    const saved=store.remembered(readCookie(req,deviceCookie),fingerprint(params,deviceFields));
    page(req,res,params,allowed,saved?'known':'login');
  }
  function consume(req,params) {
    if(req.headers.origin!==config.serverOrigin) denied();
    const c=challenges.get(params.pin_nonce);
    if(!c || c.browser!==readCookie(req,flowCookie) || c.request!==fingerprint(params,fields) ||
      c.generation!==store.generation() || c.expires<=clock()) denied();
    challenges.delete(params.pin_nonce);
    return c;
  }
  function finish(res,params,generation,remember) {
    if(remember) {
      const value=store.remember(fingerprint(params,deviceFields),generation);
      res.setHeader('set-cookie',cookie(deviceCookie,value,rememberSeconds));
    }
    return {owner:config.accountDigest,aud:config.serverOrigin,client:params.client_id,
      resource:params.resource,notebookGrant:random(),pinGeneration:generation};
  }
  async function authorizePost(req,res,params,allowed) {
    if(Object.hasOwn(params,'peer_proof')) {
      const claims=await owner.verify(req,params);
      if(!claims) denied();
      if(params.pin_owner_setup==='yes') {
        page(req,res,params,allowed,'change');
        return null;
      }
      // A verified, pre-migration form already open in a tab can still finish its original request.
      if(!store.generation()) return claims;
      denied();
    }
    if(!Object.hasOwn(params,'pin_action')) return null; // Explicit basic grant, no private claims.
    const c=consume(req,params);
    const action=params.pin_action;
    if(action==='basic') return null;
    if(action==='recovery' && (c.step==='known'||c.step==='login')) {
      owner.page(res,params,allowed,'reset');
      return null;
    }
    if(action==='save' && c.step==='change') {
      if(params.pin!==params.pin_confirm || !validNewPin(params.pin)) {
        page(req,res,params,allowed,'change','같은 숫자 8~12자리를 두 번 입력해 주세요. 반복·연속 번호는 사용할 수 없습니다.');
        return null;
      }
      if(!await store.replace(params.pin,c.generation)) denied();
      if(c.generation>0)observeStage(config.accountDigest,'generationChanged',[c.generation],c.generation+1);
      return finish(res,params,c.generation+1,params.pin_remember==='yes');
    }
    if(action==='continue' && c.step==='known') {
      const gen=store.remembered(readCookie(req,deviceCookie),fingerprint(params,deviceFields));
      if(!gen) denied();
      return finish(res,params,gen,false);
    }
    if(action==='login' && c.step==='login') {
      const result=await store.check(params.pin);
      if(!result.ok) {
        page(req,res,params,allowed,'login',result.limited?'여러 번 입력했습니다. 15분 후 다시 시도하거나 PIN을 재설정하세요.':'PIN을 확인한 뒤 다시 입력해 주세요.');
        return null;
      }
      return finish(res,params,result.generation,params.pin_remember==='yes');
    }
    denied();
  }
  return {authorizePage,authorizePost,close:()=>store.close(),
    active:claims=>{
      const active=claims?.pinGeneration===undefined || claims.pinGeneration===store.generation();
      if(claims?.owner===config.accountDigest && claims.aud===config.serverOrigin && Number.isSafeInteger(claims.pinGeneration))
        observeStage(config.accountDigest,active?'generationCurrent':'oldGenerationBlocked',[claims.pinGeneration],[active,claims.resource]);
      return active;
    }};
}
