import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Script} from 'node:vm';
import test from 'node:test';
import {validateOwnerConfiguration,EXPECTED_ORIGIN,EXPECTED_CATALOG} from '../deployment/owner-config.mjs';
import {GoogleOwnerVerifier} from '../owner-enrollment/owner-enrollment.mjs';
import {cert,jwt} from '../owner-enrollment/integration-fixture.mjs';
import {createPhoneHttp} from './phone-http.mjs';
import {PHONE_PATH,PHONE_TTL_MS} from './phone-contract.mjs';

const OAuth2Client = createRequire(new URL('../owner-enrollment/package.json',import.meta.url))('google-auth-library').OAuth2Client;
const clientId = 'phone-http-fixture.apps.googleusercontent.com', subject = 'phone-http-owner-fixture';
const id = '1'.repeat(64), otherId = '2'.repeat(64), frameId = 'f'.repeat(64);
const jobId = '793df771-a1be-4172-a13c-a89b8517a1d0';
const snapshot = (overrides = {}) => ({
  sessionId:'fe57af98-89bc-4ffc-9a7a-a66635430d5c', actionId:'0d7cda70-f81d-45e6-a8d8-9f70666c4f6b',
  state:'ready',revision:7,merchantId:'synthetic-merchant',url:'https://merchant.example/details',
  title:'합성 휴대폰 작업',controls:[{ref:'r_'+'a'.repeat(32),action:'fill',field:'contact_name',label:'연락 이름'},
    {ref:'r_'+'b'.repeat(32),action:'click',label:'선택한 항목 확인'},
    {ref:'r_'+'c'.repeat(32),action:'select',field:'option',label:'규격',
      options:[{value:'',label:'기본 옵션'},{value:'large',label:'큰 옵션'}]}],...overrides
});
const manualSnapshot = (payment = false) => snapshot(payment ? {
  state:'user_control',controls:[],reason:'checkout_user_control',handoff:{surface:'hospital_pc_window',reason:'payment'},
  summary:{merchant:'합성 판매처',purpose:'선택한 시험 상품',amount:23000,currency:'KRW',selectedOptions:['수량 1']},
  finalControl:{label:'결제하기',observed:true,automatable:false}
} : {state:'needs_user',controls:[],reason:'checkout_authentication_required',
  handoff:{surface:'hospital_pc_window',reason:'authentication'}});
const tinyFrame = () => ({frameId,mimeType:'image/jpeg',data:Buffer.from([255,216,255,217]).toString('base64'),
  width:640,height:480,capturedAt:Date.now()});
const orderReview = (revision,summary,reason='checkout_payment_ready') => snapshot({
  state:'ready_for_payment',revision,controls:[],reason,summary,finalControl:manualSnapshot(true).finalControl
});
const draftChoice = {product:'갤럭시 버즈4 프로',color:'블랙',modelCode:'SM-R640NZKAKOO',quantity:1};
const draft = {...draftChoice,state:'draft',merchantId:'samsung-kr',currency:'KRW',
  url:'https://www.samsung.com/sec/buds/galaxy-buds4/buy/?modelCode=SM-R640NZKAKOO'};
const selected = (result = snapshot()) => ({...result,merchantId:draft.merchantId,url:draft.url.split('?')[0]});
const draftSummary = {merchant:'삼성닷컴',purpose:draft.product,amount:342000,currency:'KRW',
  selectedOptions:['모델명 SM-R640NZKAKOO','색상 블랙','수량 1개','상품금액 359,000원','배송비 3,000원',
    '배송지역 제주','배송 가능','기본배송비 0원','추가배송비 3,000원','쿠폰할인 10,000원','기타할인 10,000원','할인 20,000원']};
const amended = (index,line) => ({...draftSummary,selectedOptions:draftSummary.selectedOptions.with(index,line)});

async function fixture(t, {verify,act: suppliedAct} = {}) {
  let at = Date.now(), currentView = {status:'ready',channelId:id,job:{jobId,status:'completed',result:snapshot()}};
  const expires = new Map([[id,at+PHONE_TTL_MS],[otherId,at+PHONE_TTL_MS]]);
  const config = validateOwnerConfiguration({version:1,serverOrigin:EXPECTED_ORIGIN,catalogDigest:EXPECTED_CATALOG,
    googleWebClientId:clientId,allowedPresenterClientIds:[clientId],ownerSubject:subject,ownerLabel:'Synthetic phone owner',
    storageMount:join(tmpdir(),'jh-phone-http-synthetic'),storageEpoch:'phone-http-synthetic-epoch'});
  const client = new OAuth2Client();
  client.getFederatedSignonCertsAsync = async () => ({certs:{fixture:cert},format:'PEM'});
  const realVerifier = new GoogleOwnerVerifier({clientId,allowedSubjects:[subject],allowedPresenters:[clientId],clock:() => at,oauthClient:client});
  const calls = {view:[],act:[],verify:[]};
  const broker = {
    describe(channel) {const expiry=expires.get(channel); return expiry > at ? {id:channel,expiresAt:expiry} : null;},
    view(channel) {calls.view.push(channel); return {...currentView,channelId:channel,expiresAt:expires.get(channel)};},
    async act(channel,input) {
      calls.act.push({channel,input:structuredClone(input)});
      return suppliedAct ? suppliedAct(channel,input) : {status:'queued',commandId:input.requestId,secret:'BROKER_EXTRA_MUST_NOT_REFLECT'};
    }
  };
  const service = createPhoneHttp({config,broker,clock:() => at,verifier:{async verify(token,nonce) {
    calls.verify.push({nonce});
    return verify ? verify({token,nonce,config}) : realVerifier.verify(token,nonce);
  }}});
  const server = createServer((req,res) => {
    service.handle(req,res).then(handled => {if (!handled) res.writeHead(404).end();}, () => res.writeHead(500).end());
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  t.after(async () => {service.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));});
  async function page(channel = id, cookie) {
    const response = await fetch(base+PHONE_PATH+'?id='+channel,{headers:cookie?{cookie}:{},redirect:'manual'});
    const text = await response.text();
    return {id:channel,response,text,cookie:response.headers.getSetCookie()[0]?.split(';')[0],
      csrf:text.match(/name="csrf" value="([a-f0-9]{64})"/u)?.[1],
      nonce:text.match(/data-nonce="([a-f0-9]{64})"/u)?.[1]};
  }
  function proof(opened,claims = {}) {
    const time = Math.floor(at/1000);
    return jwt({iss:'https://accounts.google.com',aud:clientId,azp:clientId,sub:subject,iat:time,exp:time+180,
      nonce:opened.nonce,...claims});
  }
  async function authenticate(opened,{claims,fields={},headers={},token} = {}) {
    const idToken = token ?? proof(opened,claims);
    const response = await fetch(base+PHONE_PATH+'/auth',{method:'POST',redirect:'manual',
      headers:{origin:config.serverOrigin,cookie:opened.cookie ?? '',...headers},
      body:new URLSearchParams({id:opened.id,csrf:opened.csrf??'',idToken,...fields})});
    return {response,text:await response.text(),cookie:response.headers.getSetCookie()[0]?.split(';')[0],idToken};
  }
  async function login(channel = id) {
    const opened = await page(channel), approved = await authenticate(opened);
    assert.equal(approved.response.status,303,approved.text);
    const app = await page(channel,approved.cookie);
    const csrf = app.text.match(new RegExp('\\)\\("'+channel+'","([a-f0-9]{64})"\\);','u'))?.[1];
    assert(csrf,'authenticated page has its separate action CSRF');
    return {...approved,id:channel,csrf,opened,app};
  }
  async function state(session,channel = session?.id ?? id,headers = {}) {
    const response = await fetch(base+PHONE_PATH+'/state?id='+channel,{headers:{...(session?.cookie?{cookie:session.cookie}:{}),...headers}});
    return {response,value:await response.json()};
  }
  async function action(session,action = {kind:'frame'},extra = {},headers = {}) {
    const request = {id:session?.id ?? id,csrf:session?.csrf ?? '3'.repeat(64),requestId:randomUUID(),revision:7,action,...extra};
    const response = await fetch(base+PHONE_PATH+'/action',{method:'POST',headers:{origin:config.serverOrigin,
      'content-type':'application/json',...(session?.cookie?{cookie:session.cookie}:{}),...headers},body:JSON.stringify(request)});
    return {response,value:await response.json(),request};
  }
  return {config,base,calls,service,broker,page,proof,authenticate,login,state,action,get at(){return at;},
    advance(ms){at+=ms;},setExpiry(channel,value){expires.set(channel,value);},
    setView(value){currentView=structuredClone(value);}};
}

test('phone locator reveals no task, image or authority before owner sign-in; exact routes preserve worker handler', async t => {
  const f = await fixture(t);
  f.setView({status:'needs_user',channelId:id,job:{jobId,status:'needs_user',result:manualSnapshot()},frame:tinyFrame()});
  const opened = await f.page();
  assert.equal(opened.response.status,200);
  assert.match(opened.cookie,/^__Host-jh-station-phone=[a-f0-9]{64}$/u);
  assert.match(opened.response.headers.get('set-cookie'),/Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=(?:[1-5]?\d\d|600)$/u);
  assert.equal(opened.response.headers.get('referrer-policy'),'no-referrer');
  assert.match(opened.response.headers.get('cache-control'),/no-store/u);
  assert.match(opened.response.headers.get('content-security-policy'),/frame-ancestors 'none'/u);
  assert.match(opened.response.headers.get('content-security-policy'),/script-src 'nonce-/u);
  for (const secret of ['합성 휴대폰 작업',jobId,frameId,tinyFrame().data]) assert(!opened.text.includes(secret));
  assert.equal(f.calls.view.length,0);
  assert.equal((await f.state(null)).response.status,401);
  assert.equal((await f.action(null)).response.status,401);
  assert.equal(f.calls.act.length,0);
  assert.equal((await fetch(f.base+PHONE_PATH+'/worker',{method:'POST'})).status,404);
  assert.equal((await fetch(f.base+PHONE_PATH+'?id='+id+'&extra=1')).status,400);
  assert.equal((await fetch(f.base+PHONE_PATH+'/state?id='+id,{method:'POST'})).status,400);
});

test('real Google library owner proof rotates cookie and CSRF, limits one channel, and exposes only projected private state', async t => {
  const f = await fixture(t);
  const session = await f.login();
  assert.notEqual(session.cookie,session.opened.cookie);
  assert.notEqual(session.csrf,session.opened.csrf);
  assert.equal(session.response.headers.get('location'),PHONE_PATH+'?id='+id);
  assert.equal(session.text,'');
  assert(!session.app.text.includes(session.idToken));
  assert(!session.app.text.includes('accounts.google.com/gsi/client'));
  assert.equal((await f.state(session)).value.job.result.title,'합성 휴대폰 작업');
  assert.equal((await f.state({id,cookie:session.opened.cookie})).response.status,401);
  assert.equal((await f.state(session,otherId)).response.status,401);
  assert.equal((await f.action(session,{kind:'frame'},{id:otherId})).response.status,401);
  assert.equal((await f.authenticate(session.opened)).response.status,403);
  assert.equal(f.calls.verify.length,1,'consumed login proof is not verified twice');
  for (const html of [session.opened.text,session.app.text])
    for (const script of html.matchAll(/<script nonce="[a-f0-9]+">([\s\S]*?)<\/script>/gu)) new Script(script[1]);
  assert(!session.app.text.includes('innerHTML'));
});

test('owner-only preparation projects a bounded draft and accepts no choices from the prepare button', async t => {
  const f = await fixture(t), session = await f.login();
  const initial = {status:'ready',job:{jobId,status:'completed',result:selected()},draft,canPrepare:true};
  f.setView({...initial,rawPage:'SECRET_NOT_FOR_VIEW'});
  assert.equal((await f.state()).response.status,401);
  const {value} = await f.state(session);
  assert.deepEqual(value.draft,draftChoice);
  assert.equal(value.canPrepare,true);
  assert.equal(value.preparation,null);
  assert(!JSON.stringify(value).includes('SECRET_NOT_FOR_VIEW'));
  assert.equal((await f.action(session,{kind:'prepare'})).response.status,200);
  assert.deepEqual(f.calls.act[0].input.action,{kind:'prepare'});
  for (const bad of [{draft:null},{draft:{...draft,url:'https://merchant.example/'}},{draft:{...draft,quantity:0}},
    {draft:{...draft,extra:true}},{draft:{...draft,color:'화이트'}},{draft:draftChoice},
    {draft:{...draft,color:'블랙\n변경'}},{preparation:'unsupported'},{canPrepare:'true'},
    {preparation:'active'},{status:'working'}]) {
    f.setView({...initial,...bad});
    assert.equal((await f.state(session)).value.status,'unavailable');
  }
  for (const preparation of ['active','needs_user','selection_mismatch','review_changed','no_safe_step','stopped','manual_payment']) {
    f.setView({...initial,canPrepare:false,preparation});
    const visible = (await f.state(session)).value;
    assert.equal(visible.preparation,preparation);
    assert.equal(visible.canPrepare,false);
  }
  f.setView({...initial,status:'user_control',canPrepare:false,preparation:'selection_mismatch',
    job:{jobId,status:'completed',result:manualSnapshot(true)},frame:tinyFrame()});
  assert.equal((await f.state(session)).value.frame,undefined,'a mismatched draft cannot expose a payment frame');
});

test('checkout projection independently verifies delivery and redacts all disputed details even with a forged payment view', async t => {
  const f = await fixture(t), session = await f.login();
  const project = async (summary,preparation='manual_payment') => {
    f.setView({status:'user_control',draft,canPrepare:false,preparation,frame:tinyFrame(),
      breakdown:{status:'verified',region:'제주 외',total:1},
      job:{jobId,status:'completed',result:selected({...manualSnapshot(true),title:'PRIVATE_TITLE',summary})}});
    return (await f.state(session)).value;
  };
  const verified = await project(draftSummary);
  assert.deepEqual(verified.breakdown,{status:'verified',region:'제주',subtotal:359000,baseShipping:0,
    extraShipping:3000,shipping:3000,coupon:10000,otherDiscount:10000,discount:20000,total:342000});
  assert.ok(verified.frame);
  assert.equal((await project(amended(5,'배송지역 제주 외'))).breakdown.region,'제주 외');
  const old = {...draftSummary,selectedOptions:[...draftSummary.selectedOptions.slice(0,5),'할인 20,000원']};
  for (const [summary,reason] of [[old,'delivery_unverified'],[amended(6,'배송 불가'),'delivery_unavailable'],
      [amended(5,'배송지역 제주 PRIVATE_ADDRESS'),'delivery_unverified'],[amended(9,'쿠폰할인 5,000원'),'amount_mismatch'],
      [amended(1,'색상 화이트'),'selection_mismatch'],[{...draftSummary,amount:341000},'amount_mismatch']]) {
    const blocked = await project(summary);
    assert.equal(blocked.preparation,reason);
    assert.equal(blocked.canPrepare,false);
    assert.equal(blocked.frame,undefined);
    assert.equal(blocked.breakdown,undefined);
    assert.deepEqual(blocked.job.result.controls,[]);
    assert.doesNotMatch(JSON.stringify(blocked),/PRIVATE_|selectedOptions|finalControl|handoff|342000|341000/u);
  }
  const held = await project(draftSummary,'options_blocked');
  assert.equal(held.preparation,'options_blocked');
  assert.equal(held.frame,undefined);
  assert.equal(held.job.result.summary,undefined);
  assert.equal(f.calls.act.length,0);
});

const optOuts = ['삼성케어플러스 신청 안 함','나눠서 결제 신청 안 함'].map((label,i) =>
  ({ref:'r_' + (i ? 'e' : 'd').repeat(32),action:'click',label}));
const optionView = (revision, preparation, controls = []) => ({
  status:'ready',draft,canPrepare:preparation === 'options_confirmed',preparation,
  job:{jobId,status:'completed',result:selected(snapshot({revision,controls}))}
});

test('option projection keeps only reviewed, distinct phone choices and a separate continuation', async t => {
  const f = await fixture(t), session = await f.login(), options = optionView(1,'owner_options',optOuts);
  const project = async view => {f.setView(view);return (await f.state(session)).value;};
  assert.deepEqual((await project(options)).job.result.controls,optOuts);
  assert.deepEqual((await project(optionView(2,'owner_options',[optOuts[1]]))).job.result.controls,[optOuts[1]]);
  const confirmed = optionView(3,'options_confirmed');
  assert.equal((await project(confirmed)).canPrepare,true);
  const other = {...optOuts[1],label:'주문서 확인'};
  for (const bad of [optionView(1,'owner_options'),optionView(1,'owner_options',[...optOuts,other]),
    optionView(1,'owner_options',[{...other,label:'신청 안 함'}]),
    optionView(1,'owner_options',[optOuts[0],{...other,label:optOuts[0].label}]),
    optionView(1,'options_confirmed',[other]),{...confirmed,canPrepare:false},{...options,canPrepare:true},
    {...options,job:{...options.job,result:{...options.job.result,url:'https://www.samsung.com/sec/'}}},
    {...options,job:{...options.job,status:'claimed'}},{...options,status:'worker_unavailable'}])
    assert.equal((await project(bad)).status,'unavailable');
  for (const preparation of ['checking_options','options_blocked']) {
    const held = await project({...options,preparation,frame:tinyFrame()});
    assert.deepEqual(held.job.result.controls,[]);
    assert.equal(held.canPrepare,false);
    const blocked = await project({...options,preparation,frame:tinyFrame(),
      job:{jobId,status:'needs_user',result:selected(manualSnapshot())}});
    assert.equal(blocked.frame,undefined);
  }
  assert.equal(f.calls.act.length,0);
});

test('owner, audience and nonce mismatch consume proof without reflecting the ID token or verifier exception', async t => {
  const f = await fixture(t);
  for (const claims of [{sub:'different-owner'},{aud:'other.apps.googleusercontent.com'},{nonce:'9'.repeat(64)}]) {
    const opened = await f.page(), denied = await f.authenticate(opened,{claims});
    assert.equal(denied.response.status,403);
    assert(!denied.text.includes(denied.idToken));
    assert.equal((await f.authenticate(opened)).response.status,403);
    assert.equal((await f.state({id,cookie:opened.cookie})).response.status,401);
  }
  const raw = await fixture(t,{verify:async () => {throw Error('SECRET_VERIFIER_EXCEPTION');}});
  const failed = await raw.authenticate(await raw.page());
  assert.equal(failed.response.status,403);
  assert(!failed.text.includes('SECRET_VERIFIER_EXCEPTION'));
});

test('login CSRF, origin, FetchSite, duplicate cookies and duplicate form fields cannot establish a session', async t => {
  const f = await fixture(t), opened = await f.page();
  for (const request of [
    {headers:{origin:'https://untrusted.example'}},
    {headers:{origin:'null'}},
    {headers:{'sec-fetch-site':'cross-site'}},
    {headers:{cookie:opened.cookie+'; '+opened.cookie}},
    {headers:{authorization:'Bearer synthetic-other-authority'}},
    {fields:{csrf:'b'.repeat(64)}},
    {fields:{id:otherId}}
  ]) assert.equal((await f.authenticate(opened,request)).response.status,403);
  for (const field of ['csrf','idToken']) {
    const form = new URLSearchParams({id,csrf:opened.csrf,idToken:f.proof(opened)});
    form.append(field,form.get(field));
    const duplicated = await fetch(f.base+PHONE_PATH+'/auth',{method:'POST',
      headers:{origin:f.config.serverOrigin,cookie:opened.cookie},body:form});
    assert.equal(duplicated.status,400,field+' duplicates cannot establish a session');
  }
  assert.equal(f.calls.verify.length,0);
  assert.equal((await f.authenticate(opened)).response.status,303,'unconsumed matching proof remains usable');
});

test('callback is consumed before async verification and expiry is rechecked after verification', async t => {
  let release, entered;
  const started = new Promise(resolve => {entered=resolve;});
  const hold = new Promise(resolve => {release=resolve;});
  const f = await fixture(t,{verify:async ({config}) => {entered(); await hold; return {accountDigest:config.accountDigest};}});
  const opened = await f.page(), first = f.authenticate(opened);
  await started;
  assert.equal((await f.authenticate(opened)).response.status,403);
  assert.equal(f.calls.verify.length,1);
  f.advance(PHONE_TTL_MS+1); release();
  const expired = await first;
  assert.equal(expired.response.status,410);
  assert.equal(expired.cookie,undefined);
  assert.equal((await f.state({id,cookie:opened.cookie})).response.status,401);
});

test('authenticated actions enforce same Origin, FetchSite, current CSRF, exact bounded JSON and original request IDs', async t => {
  const f = await fixture(t), session = await f.login();
  for (const [extra,headers] of [
    [{},{origin:'https://untrusted.example'}],[{},{'sec-fetch-site':'cross-site'}],
    [{},{cookie:session.cookie+'; '+session.cookie}],[{csrf:session.opened.csrf},{}],
    [{extra:true},{}],[{requestId:'not-a-uuid'},{}],[{revision:0},{}]
  ]) assert((await f.action(session,{kind:'frame'},extra,headers)).response.status >= 400);
  for (const action of [{kind:'release'},{kind:'prepare',quantity:1},{kind:'prepare',url:'https://merchant.example/'},
    {kind:'payment'},{kind:'handoff',submit:true},{kind:'handoff',confirmedRevision:6},
    {kind:'handoff',confirmedRevision:'7'},{kind:'handoff',confirmedRevision:7,submit:true},{kind:'click',frameId,x:4096,y:10},
    {kind:'text',frameId,text:'x'.repeat(2049)},{kind:'key',frameId,key:'F12'},
    {kind:'control',ref:'r_'+'a'.repeat(32),action:'click',value:'forbidden'}])
    assert.equal((await f.action(session,action)).response.status,400);
  const duplicated = '{"id":"'+id+'","csrf":"'+session.csrf+'","requestId":"'+randomUUID()+'","revision":7,"revision":8,"action":{"kind":"frame"}}';
  const response = await fetch(f.base+PHONE_PATH+'/action',{method:'POST',headers:{origin:f.config.serverOrigin,
    cookie:session.cookie,'content-type':'application/json'},body:duplicated});
  assert.equal(response.status,400);
  assert.equal(f.calls.act.length,0);
  const requestId = randomUUID();
  const first = await f.action(session,{kind:'click',frameId,x:22,y:33},{requestId});
  const replay = await f.action(session,{kind:'click',frameId,x:22,y:33},{requestId});
  assert.equal(first.response.status,200);
  assert.equal(replay.value.commandId,requestId);
  assert.deepEqual(f.calls.act[0].input,f.calls.act[1].input);
  assert.equal(f.calls.act[0].input.requestId,requestId);
});

test('private typed input reaches only broker action; responses, pages and errors never echo input or extra broker fields', async t => {
  const f = await fixture(t), session = await f.login();
  const secret = 'PHONE_PRIVATE_INPUT_MUST_NOT_ECHO_87012';
  const response = await f.action(session,{kind:'text',frameId,text:secret});
  assert.equal(response.response.status,200);
  assert.equal(f.calls.act.at(-1).input.action.text,secret);
  const state = await f.state(session), app = await f.page(id,session.cookie);
  for (const visible of [JSON.stringify(response.value),JSON.stringify(state.value),app.text]) {
    assert(!visible.includes(secret));
    assert(!visible.includes('BROKER_EXTRA_MUST_NOT_REFLECT'));
    assert(!visible.includes(session.idToken));
  }
  const failing = await fixture(t,{act:async () => {throw Error(secret);}});
  const failed = await failing.action(await failing.login(),{kind:'text',frameId,text:secret});
  assert.equal(failed.response.status,503);
  assert.deepEqual(failed.value,{status:'unavailable',reason:'phone_outcome_unknown'});
  assert(!JSON.stringify(failed.value).includes(secret));
});

test('expired, replaced or rolled-back browser sessions cannot read or act and closed service revokes them', async t => {
  const f = await fixture(t), session = await f.login();
  f.setExpiry(id,f.at+PHONE_TTL_MS-1);
  assert.equal((await f.state(session)).response.status,401,'changed channel expiry is a different binding');
  f.setExpiry(id,f.at+PHONE_TTL_MS);
  f.advance(PHONE_TTL_MS+1);
  assert.equal((await f.state(session)).response.status,401);
  assert.equal((await f.action(session)).response.status,401);
  const later = await fixture(t), active = await later.login();
  later.advance(-1);
  assert.equal((await later.state(active)).response.status,503);
  later.advance(1);
  assert.equal((await later.state(active)).response.status,401);
  later.service.close();
  assert.equal((await later.state(active)).response.status,503);
});

test('pending owner challenges are bounded and successful login releases a pending slot', async t => {
  const f = await fixture(t), pages = [];
  for (let i=0;i<64;i++) pages.push(await f.page());
  assert(pages.every(page => page.response.status===200));
  assert.equal((await f.page()).response.status,429);
  assert.equal((await f.authenticate(pages[0])).response.status,303);
  assert.equal((await f.page()).response.status,200);
});

test('private frames are normalized and restricted to manual state; returned state carries no private frame', async t => {
  const f = await fixture(t), session = await f.login(), frame = tinyFrame();
  f.setView({status:'needs_user',job:{jobId,status:'needs_user',result:manualSnapshot()},frame,secret:'NO_REFLECTION'});
  const visible = (await f.state(session)).value;
  assert.deepEqual(visible.frame,frame);
  assert(!Object.hasOwn(visible,'secret'));
  f.setView({status:'ready',job:{jobId,status:'completed',result:snapshot()},frame});
  assert(!Object.hasOwn((await f.state(session)).value,'frame'));
  f.setView({status:'returned',job:{jobId,status:'completed',result:manualSnapshot()},frame});
  assert(!Object.hasOwn((await f.state(session)).value,'frame'));
  f.setView({status:'needs_user',job:{jobId,status:'needs_user',result:manualSnapshot()},frame:{...frame,data:'<script>not an image</script>'}});
  assert.deepEqual((await f.state(session)).value,{status:'unavailable',reason:'phone_unavailable'});
});

const realBrowser = {timeout:60000,skip:process.env.CI !== 'true' && !process.env.CHROME_BIN
  ? 'Actual mobile Chromium UI NOT_RUN locally; set CHROME_BIN (required in CI)' : false};
test('actual mobile browser signs in, selects a control, sends private touch/text, and preserves payment/returned boundaries', realBrowser, async t => {
  const {chromium} = await import('playwright');
  let f;
  const frame = tinyFrame();
  let frameIndex = 0;
  const freshFrame = () => ({...frame,frameId:(++frameIndex).toString(16).padStart(64,'a'),capturedAt:Date.now()});
  f = await fixture(t,{act:async (_channel,input) => {
    if (input.revision===7 && ['frame','click','text'].includes(input.action.kind))
      f.setView({status:'needs_user',job:{jobId,status:'needs_user',result:manualSnapshot()},frame:freshFrame()});
    return {status:'queued',commandId:input.requestId};
  }});
  const browser = await chromium.launch({headless:true,...(process.env.CHROME_BIN ? {executablePath:process.env.CHROME_BIN} : {channel:'chrome'}),
    args:['--no-sandbox']});
  t.after(() => browser.close());
  const context = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  let dropActionResponse = true;
  let stage = 'setup';
  const events = [], authExchanges = [];
  const safe = value => String(value ?? '').replace(/https?:\/\/[^\s"'<>]+/gu, value => {
    try {const url=new URL(value); return url.origin+url.pathname;} catch {return '[url]';}
  }).replace(/data:[^\s"'<>]+/gu,'[data]').replace(/[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]+/gu,'[token]')
    .replace(/[a-f0-9]{64}/gu,'[id]').slice(0,400);
  const requestPath = raw => {const url=new URL(raw); return ['http:','https:'].includes(url.protocol)?url.pathname.slice(0,160):url.protocol;};
  const trace = (kind,value) => {events.push({stage,kind,...value}); if(events.length>32)events.shift();};
  // All navigation stays in intercepted synthetic HTTPS/loopback. The only
  // owner token is signed by the existing synthetic test certificate.
  await context.route('**/*',async route => {
    const url = new URL(route.request().url());
    try {
    if (url.origin===f.config.serverOrigin) {
      const request = route.request(), headers = {...await request.allHeaders()};
      trace('forward',{path:url.pathname,method:request.method()});
      delete headers.host; delete headers['content-length'];
      const response = await fetch(f.base+url.pathname+url.search,{method:request.method(),headers,
        ...(request.postDataBuffer()?{body:request.postDataBuffer()}:{}),redirect:'manual'});
      trace('upstream',{path:url.pathname,status:response.status});
      if (url.pathname===PHONE_PATH+'/auth') {
        authExchanges.push({status:response.status,origin:headers.origin,site:headers['sec-fetch-site']??null,
          mode:headers['sec-fetch-mode']??null,refererPresent:headers.referer!==undefined,
          resourceType:request.resourceType(),navigation:request.isNavigationRequest(),cookiePresent:!!headers.cookie,
          setCookiePresent:response.headers.has('set-cookie')});
        if(authExchanges.length>4)authExchanges.shift();
      }
      if (url.pathname===PHONE_PATH+'/action' && dropActionResponse) {
        dropActionResponse = false; await response.body?.cancel(); await route.abort('failed'); return;
      }
      await route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:Buffer.from(await response.arrayBuffer())});
    } else if (url.origin==='https://accounts.google.com') {
      await route.fulfill({contentType:'application/javascript',body:'/* synthetic identity widget only */'});
    } else await route.abort();
    } catch(error) {
      trace('route-error',{path:url.pathname,error:safe(error.message)});
      await route.abort('failed').catch(() => {});
    }
  });
  const sample = await context.newPage();
  await sample.setViewportSize({width:640,height:480});
  await sample.setContent('<h1>합성 판매처 화면</h1><p>이 화면은 네트워크를 사용하지 않는 시험 자료입니다.</p>');
  frame.data = (await sample.screenshot({type:'jpeg'})).toString('base64');
  await sample.close();
  f.setView({status:'ready',job:{jobId,status:'completed',result:snapshot({title:'<img src=x onerror=alert(1)>'})}});
  const page = await context.newPage(), pageErrors = [];
  page.on('pageerror',error => {pageErrors.push(safe(error.message)); trace('pageerror',{error:safe(error.message)});});
  page.on('console',message => {if(['error','warning'].includes(message.type()))trace('console',{type:message.type(),text:safe(message.text())});});
  page.on('requestfailed',request => trace('requestfailed',{path:requestPath(request.url()),error:safe(request.failure()?.errorText)}));
  page.on('response',response => trace('browser-response',{path:requestPath(response.url()),status:response.status()}));
  page.on('dialog',dialog => {pageErrors.push('unexpected dialog: '+safe(dialog.message())); void dialog.dismiss();});
  try {
  stage = 'native-owner-rejection';
  // Preserve strict rejection of no-referrer native POSTs. This is the real
  // browser behavior that a manually supplied Origin in HTTP tests cannot cover.
  await page.goto(f.config.serverOrigin+PHONE_PATH+'?id='+id);
  const nativeNonce = await page.locator('#g_id_onload').getAttribute('data-nonce');
  const [nativeResponse] = await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/auth')),
    page.evaluate(token => {
      window.jhPhoneIdentity({credential:token});
      HTMLFormElement.prototype.submit.call(document.getElementById('owner-form'));
    },f.proof({nonce:nativeNonce}))
  ]);
  assert.equal(nativeResponse.status(),403);
  assert.equal((await nativeResponse.request().allHeaders()).origin,'null');
  assert.equal(nativeResponse.request().isNavigationRequest(),true);
  assert.equal(f.calls.verify.length,0,'native null-Origin request is rejected before owner verification');
  await page.waitForURL(f.config.serverOrigin+PHONE_PATH+'/auth');
  stage = 'owner-fetch';
  await page.goto(f.config.serverOrigin+PHONE_PATH+'?id='+id);
  const challengeCookie = (await context.cookies(f.config.serverOrigin)).find(cookie => cookie.name==='__Host-jh-station-phone');
  assert(challengeCookie?.secure && challengeCookie.httpOnly);
  const nonce = await page.locator('#g_id_onload').getAttribute('data-nonce');
  await page.evaluate(token => window.jhPhoneIdentity({credential:token}),f.proof({nonce}));
  await page.getByRole('button',{name:'소유자 확인하고 작업 열기'}).click();
  // A manual redirect can become an opaque response without a Playwright
  // response event for its 303. Observe the real HTTP reply in the relay and
  // require the browser to apply the cookie and open the authenticated page.
  await page.waitForFunction(() => !!document.getElementById('phone-app') ||
    document.getElementById('owner-reopen')?.hidden===false);
  assert.equal(await page.locator('#phone-app').count(),1,'owner submission opens the authenticated page');
  assert.equal(authExchanges.length,2,'one rejected native request and one owner fetch');
  const ownerFetch = authExchanges.at(-1);
  assert.equal(ownerFetch.status,303,'the real owner endpoint returns the cookie-rotating redirect');
  assert.equal(ownerFetch.origin,f.config.serverOrigin);
  assert.equal(ownerFetch.resourceType,'fetch');
  // Network-stack headers are not guaranteed at Playwright's route boundary.
  // Keep any supplied value exact; the real HTTP tests separately reject a
  // cross-site FetchSite header. Never inject missing metadata into this relay.
  if (ownerFetch.site!==null) assert.equal(ownerFetch.site,'same-origin');
  if (ownerFetch.mode!==null) assert.equal(ownerFetch.mode,'cors');
  assert.equal(ownerFetch.refererPresent,false,'no-referrer is retained');
  assert.equal(ownerFetch.navigation,false);
  assert.equal(ownerFetch.cookiePresent,true);
  assert.equal(ownerFetch.setCookiePresent,true);
  const sessionCookie = (await context.cookies(f.config.serverOrigin)).find(cookie => cookie.name==='__Host-jh-station-phone');
  assert(sessionCookie?.secure && sessionCookie.httpOnly);
  assert(sessionCookie.value!==challengeCookie.value,'the browser applies the rotated owner cookie');
  assert.equal(f.calls.verify.length,1);
  stage = 'structured-controls';
  await page.getByText('<img src=x onerror=alert(1)>',{exact:true}).waitFor();
  assert.equal(await page.locator('img:not(#screen)').count(),0);
  assert.equal(await page.getByLabel('규격').evaluate(element => element.selectedIndex),0);
  assert.equal(await page.getByRole('button',{name:'규격 적용'}).isDisabled(),true);
  await page.getByLabel('연락 이름').fill('합성 이름');
  await page.getByRole('button',{name:'연락 이름 적용'}).click();
  await page.waitForFunction(() => !document.querySelector('[data-action="control"]')?.disabled);
  assert.equal(f.calls.act.at(-1).input.action.value,'합성 이름');
  assert.deepEqual(f.calls.act[0].input,f.calls.act[1].input,'lost HTTP response retries the exact event and payload');
  await page.getByLabel('규격').selectOption({label:'기본 옵션'});
  await page.getByRole('button',{name:'규격 적용'}).click();
  await page.waitForFunction(() => !document.querySelector('[data-action="control"]')?.disabled);
  assert.equal(f.calls.act.at(-1).input.action.value,'','a real empty-valued option is distinct from the placeholder');
  assert.equal(await page.getByLabel('규격').evaluate(element => element.selectedIndex),0);
  assert.equal(await page.getByRole('button',{name:'규격 적용'}).isDisabled(),true);
  assert(await page.getByRole('button',{name:'선택을 마치고 대화에서 계속'}).isVisible());
  stage = 'private-frame';
  f.setView({status:'needs_user',job:{jobId,status:'needs_user',result:manualSnapshot()}});
  await page.getByRole('button',{name:'상태 다시 확인'}).click();
  await page.getByRole('button',{name:'화면 보기·새로 보기'}).click();
  await page.waitForFunction(() => document.getElementById('screen').naturalWidth>0);
  const image = page.locator('#screen'), box = await image.boundingBox();
  await image.tap({position:{x:box.width/4,y:box.height/4}});
  await page.waitForFunction(() => !document.getElementById('send-text').disabled);
  const click = f.calls.act.find(call => call.input.action.kind==='click').input.action;
  assert(Math.abs(click.x-160)<=2 && Math.abs(click.y-120)<=2,'touch uses current frame dimensions');
  stage = 'private-text';
  const privateText = 'SYNTHETIC_PRIVATE_OTP_742901';
  await page.getByLabel('선택한 입력칸에 보낼 내용').fill(privateText);
  await page.getByRole('button',{name:'입력 보내기'}).click();
  await page.waitForFunction(() => !document.getElementById('send-text').disabled);
  assert.equal(await page.getByLabel('선택한 입력칸에 보낼 내용').inputValue(),'');
  assert(!await page.locator('body').innerText().then(value => value.includes(privateText)));
  assert.equal(f.calls.act.at(-1).input.action.text,privateText);
  stage = 'working-payment-boundaries';
  f.setView({status:'working',job:{jobId,status:'claimed',result:manualSnapshot()},pending:{status:'claimed',commandId:randomUUID()}});
  await page.getByRole('button',{name:'상태 다시 확인'}).click();
  await page.waitForFunction(() => document.getElementById('send-text').disabled);
  assert.equal(await page.getByRole('button',{name:'작업 창 닫기'}).isDisabled(),false);
  stage = 'order-summary';
  const firstOrder = {...manualSnapshot(true).summary,selectedOptions:['수량 1','<img src=x onerror=alert(1)>']};
  f.setView({status:'ready',job:{jobId,status:'completed',result:orderReview(8,firstOrder)}});
  await page.getByRole('button',{name:'상태 다시 확인'}).click();
  const summary = page.locator('#summary'), handoff = page.locator('#handoff');
  await summary.getByText('23,000원 (KRW)',{exact:true}).waitFor();
  assert.match(await summary.innerText(),/미확인 항목은 배송비 · 할인/u);
  assert.equal(await summary.locator('img').count(),0);
  assert(await handoff.isEnabled());
  await handoff.tap();
  await page.waitForFunction(() => document.getElementById('notice').textContent.includes('전달했습니다'));
  assert.deepEqual(f.calls.act.at(-1).input.action,{kind:'handoff'});
  assert(await handoff.isDisabled(),'a repeated snapshot does not rearm an already sent handoff');
  stage = 'changed-order';
  const revised = {...firstOrder,amount:24000,selectedOptions:['수량 1개','배송비 1,000원','할인 0원']};
  f.setView({status:'ready',job:{jobId,status:'completed',result:orderReview(9,revised,'checkout_review_changed')}});
  await page.getByRole('button',{name:'상태 다시 확인'}).click();
  await summary.getByText('24,000원 (KRW)',{exact:true}).waitFor();
  assert.match(await summary.innerText(),/23,000원에서 24,000원/u);
  assert.doesNotMatch(await summary.innerText(),/미확인 항목/u);
  assert(await handoff.isDisabled());
  await page.locator('#confirm-review').check();
  assert(await handoff.isEnabled());
  const latest = {...revised,amount:25000,selectedOptions:['수량 1개','배송비 2,000원','할인 0원']};
  f.setView({status:'ready',job:{jobId,status:'completed',result:orderReview(10,latest,'checkout_review_changed')}});
  await page.getByRole('button',{name:'상태 다시 확인'}).click();
  await summary.getByText('25,000원 (KRW)',{exact:true}).waitFor();
  assert(await handoff.isDisabled(),'acknowledgement cannot carry over to different terms');
  assert.equal(await page.locator('#confirm-review').isChecked(),false);
  await page.locator('#confirm-review').check();
  await handoff.tap();
  await page.waitForFunction(() => document.getElementById('notice').textContent.includes('전달했습니다'));
  assert.equal(f.calls.act.at(-1).input.revision,10);
  assert.equal(f.calls.act.filter(call => call.input.action.kind==='handoff').length,2);
  stage = 'direct-payment';
  const directPayment = {...manualSnapshot(true),revision:11,summary:latest};
  const paymentFrame = freshFrame();
  f.setView({status:'user_control',job:{jobId,status:'completed',result:directPayment},frame:paymentFrame});
  await page.getByRole('button',{name:'상태 다시 확인'}).click();
  await page.getByText('판매처 결제 화면 직접 조작',{exact:true}).waitFor();
  await page.waitForFunction(() => !document.getElementById('send-text').disabled);
  assert.match(await summary.innerText(),/직접 조작 전 주문 내역/u);
  assert(await handoff.isHidden());
  assert.equal(await page.locator('#resume').isVisible(),false);
  assert.equal(await page.getByRole('button',{name:'결제 승인 및 실행'}).count(),0);
  const paymentBox = await image.boundingBox();
  await image.tap({position:{x:paymentBox.width/2,y:paymentBox.height/2}});
  await image.waitFor({state:'hidden'});
  assert.equal(f.calls.act.at(-1).input.action.kind,'click','payment uses the direct human image click');
  assert.equal(f.calls.act.at(-1).input.action.frameId,paymentFrame.frameId);
  assert(await page.locator('#send-text').isDisabled(),'a consumed frame cannot be clicked or typed into again');
  f.setView({status:'user_control',job:{jobId,status:'completed',result:directPayment},
    frame:{...freshFrame(),capturedAt:Date.now()-11000}});
  await page.getByRole('button',{name:'상태 다시 확인'}).click();
  await page.waitForFunction(() => !document.getElementById('refresh-state').disabled);
  assert(await image.isHidden(),'an aged frame cannot be reused');
  f.setView({status:'outcome_unknown',job:{jobId,status:'completed',result:directPayment},frame:freshFrame()});
  await page.getByRole('button',{name:'상태 다시 확인'}).click();
  await page.waitForFunction(() => document.getElementById('status').textContent.includes('진행 결과를 확인'));
  assert(await page.locator('#send-text').isDisabled());
  assert.equal(await summary.innerText(),'');
  assert.equal(await page.locator('#frame').isDisabled(),false);
  f.setView({status:'returned',job:{jobId,status:'completed',result:snapshot({revision:12})}});
  await page.getByRole('button',{name:'상태 다시 확인'}).click();
  await page.getByText('선택과 현재 화면을 확인했습니다. 요청한 대화로 돌아가 JH와 이어가세요.',{exact:true}).waitFor();
  assert.equal(await page.locator('#controls button').count(),0);
  assert.equal(await page.locator('#resume').isVisible(),false);
  assert.equal(await page.locator('#screen').isVisible(),false);
  stage = 'phone-draft';
  const selection = {status:'ready',job:{jobId,status:'completed',result:selected(snapshot({revision:13}))},
    draft,canPrepare:true};
  f.setView(selection);
  await page.reload();
  const prepare = page.getByRole('button',{name:'선택한 상품 주문서 준비'});
  await prepare.waitFor();
  assert.match(await page.locator('#draft').innerText(),/블랙 · SM-R640NZKAKOO · 1개/u);
  assert.equal(await summary.innerText(),'');
  await prepare.tap();
  await page.waitForFunction(() => document.getElementById('notice').textContent.includes('전달했습니다'));
  assert.deepEqual(f.calls.act.at(-1).input.action,{kind:'prepare'});
  assert(await prepare.isDisabled());
  f.setView({...selection,canPrepare:false,preparation:'active'});
  await page.getByRole('button',{name:'상태 다시 확인'}).click();
  await page.waitForFunction(() => document.getElementById('status').textContent.includes('준비하고 있습니다'));
  assert(await page.locator('#prepare').isHidden());
  assert(await page.locator('#resume').isHidden());
  assert(await page.locator('#cancel').isEnabled());
  assert.equal(await page.locator('#controls button').count(),0);
  const beforeAuth = f.calls.act.length;
  f.setView({...selection,status:'needs_user',canPrepare:false,preparation:'needs_user',
    job:{jobId,status:'needs_user',result:selected({...manualSnapshot(),revision:14})}});
  await page.getByRole('button',{name:'상태 다시 확인'}).click();
  await page.getByRole('button',{name:'인증 후 계속'}).waitFor();
  await page.waitForFunction(() => !document.getElementById('resume').disabled);
  assert.deepEqual(f.calls.act.slice(beforeAuth).map(call => call.input.action),[{kind:'frame'}]);
  assert(await page.locator('#resume').isEnabled());
  assert(await handoff.isHidden());
  f.setView({...selection,canPrepare:false,preparation:'selection_mismatch',
    job:{jobId,status:'completed',result:selected(orderReview(15,{...draftSummary,amount:1000}))}});
  await page.getByRole('button',{name:'상태 다시 확인'}).click();
  await page.waitForFunction(() => document.getElementById('status').textContent.includes('일치하는지'));
  assert(await handoff.isHidden());
  assert.equal(await summary.innerText(),'');
  const beforeReview = f.calls.act.length;
  f.setView({...selection,canPrepare:false,preparation:'review_required',
    job:{jobId,status:'completed',result:selected(orderReview(15,amended(6,'배송 불가')))}});
  await page.getByRole('button',{name:'상태 다시 확인'}).click();
  await page.waitForFunction(() => document.getElementById('status').textContent.includes('배송할 수 없습니다'));
  assert(await handoff.isHidden());
  assert(await page.locator('#cancel').isEnabled());
  assert.equal(await summary.innerText(),'');
  const matched = {...selection,canPrepare:false,preparation:'review_required',
    job:{jobId,status:'completed',result:selected(orderReview(16,draftSummary))}};
  f.setView(matched);
  await page.getByRole('button',{name:'상태 다시 확인'}).click();
  await summary.getByText('342,000원 (KRW)',{exact:true}).waitFor();
  assert.equal(await summary.locator('li').count(),0);
  assert.equal(await summary.locator('.region').innerText(),'제주 배송 가능');
  assert.equal(await summary.locator('.sku').innerText(),draft.modelCode);
  assert.deepEqual(await summary.locator('.parts').allTextContents(),['기본 0원 + 추가 3,000원','쿠폰 10,000원 + 기타 10,000원']);
  assert.equal(await summary.locator('.saving').innerText(),'−20,000원');
  assert.equal(await page.locator('#notice').textContent(),'','a fresh review resolves the previous request');
  assert.equal(f.calls.act.length,beforeReview,'reading the breakdown cannot open a payment window');
  assert(await handoff.isEnabled());
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),true);
  const changedTerms = {...draftSummary,selectedOptions:draftSummary.selectedOptions.with(5,'배송지역 제주 외')
    .with(4,'배송비 0원').with(8,'추가배송비 0원').with(9,'쿠폰할인 7,000원').with(11,'할인 17,000원')};
  // A different delivery area can carry the same total. Do not reuse the
  // earlier consent, even if the new receipt is internally consistent.
  f.setView({...matched,preparation:'review_changed',job:{...matched.job,
    result:selected(orderReview(17,changedTerms,'checkout_review_changed'))}});
  await page.getByRole('button',{name:'상태 다시 확인'}).click();
  await summary.getByText('제주 외 배송 가능',{exact:true}).waitFor();
  assert.match(await summary.innerText(),/총액은 그대로/u);
  assert.equal(await page.locator('#notice').textContent(),'');
  assert.match(await summary.innerText(),/배송 지역 제주 → 제주 외/u);
  assert.match(await summary.innerText(),/추가 배송비 3,000원 → 0원/u);
  assert.match(await summary.innerText(),/쿠폰 할인 10,000원 → 7,000원/u);
  assert.equal(await summary.locator('.changed').getByText('기타 할인',{exact:false}).count(),0);
  assert(await handoff.isDisabled());
  await page.locator('#confirm-review').check();
  assert(await handoff.isEnabled());
  await page.reload();
  await page.locator('#confirm-review').waitFor();
  assert.equal(await page.locator('#confirm-review').isChecked(),false);
  assert(await handoff.isDisabled(),'reload must not transfer consent to a new phone view');
  assert.equal(f.calls.act.length,beforeReview);
  await page.locator('#confirm-review').check();
  await handoff.tap();
  await page.waitForFunction(() => document.getElementById('notice').textContent.includes('전달했습니다'));
  assert.deepEqual(f.calls.act.at(-1).input.action,{kind:'handoff',confirmedRevision:17});
  assert.equal(f.calls.act.at(-1).input.revision,17);
  f.setView({...matched,job:{...matched.job,result:selected(orderReview(17,draftSummary))}});
  // The post-action poll can close the stale review before a refresh tap.
  // Wait for that transition instead of racing its disabled button.
  await page.locator('#reopen').waitFor();
  assert(await handoff.isHidden(),'changed region in the same revision must close the stale session');
  assert.equal(await summary.innerText(),'');
  assert.equal(await page.locator('#draft').innerText(),'');
  assert.equal(f.calls.act.filter(call => call.input.action.kind==='prepare').length,1);
  stage = 'verified-private-view';
  const actionsBefore = f.calls.act.length;
  const automatic = {...matched,preparation:'manual_payment',status:'user_control',frame:freshFrame(),job:{jobId,status:'completed',
    result:selected({...manualSnapshot(true),revision:17,summary:draftSummary})}};
  f.setView({...automatic,frame:undefined});
  await page.reload();
  await summary.getByText('342,000원 (KRW)',{exact:true}).waitFor();
  await page.waitForFunction(() => !document.getElementById('refresh-state').disabled);
  assert.deepEqual(f.calls.act.slice(actionsBefore).map(call => call.input.action),[{kind:'frame'}]);
  f.setView({...automatic,frame:freshFrame()});
  await page.getByRole('button',{name:'상태 다시 확인'}).click();
  await page.waitForFunction(() => !document.getElementById('send-text').disabled);
  assert(await handoff.isHidden());
  assert(await page.locator('#resume').isHidden());
  assert(await image.isVisible());
  f.setView({...automatic,job:{...automatic.job,result:{...automatic.job.result,revision:18,summary:changedTerms}}});
  await page.locator('#reopen').waitFor();
  assert(await image.isHidden(),'a changed order cannot remain operable in manual mode');
  assert.deepEqual(f.calls.act.slice(actionsBefore).map(call => call.input.action),[{kind:'frame'}],
    'opening the verified phone view sends one frame read and never a payment or another command');
  stage = 'owner-optional-services';
  const countBeforeOptions = f.calls.act.length;
  f.setView({...optionView(19,null),canPrepare:true});
  await page.reload();
  await prepare.waitFor();
  assert(await page.locator('#resume').isHidden());
  assert.equal(await page.locator('#controls button').count(),0);
  const showOptions = async (view,message) => {
    f.setView(view);
    await page.getByRole('button',{name:'상태 다시 확인'}).click();
    await page.waitForFunction(text => document.getElementById('status').textContent.includes(text),message);
    assert(await page.locator('#resume').isHidden());
    assert(await page.locator('#handoff').isHidden());
    assert(await page.locator('#cancel').isEnabled());
  };
  await showOptions(optionView(20,'owner_options',optOuts),'자동으로 선택하지');
  assert.equal(f.calls.act.length,countBeforeOptions);
  assert.deepEqual(await page.locator('#controls button').allTextContents(),optOuts.map(item => item.label));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),true);
  await page.getByRole('button',{name:optOuts[1].label}).tap();
  await page.waitForFunction(() => document.getElementById('notice').textContent.includes('전달했습니다'));
  assert(await page.locator('#controls button').first().isDisabled(),'both controls lock on the sent revision');
  await showOptions(optionView(20,'checking_options',optOuts),'선택한 항목을 확인');
  assert.equal(await page.locator('#controls button').count(),0);
  await showOptions(optionView(21,'owner_options',[optOuts[0]]),'자동으로 선택하지');
  assert.equal(await page.locator('#controls button').count(),1);
  await page.getByRole('button',{name:optOuts[0].label}).tap();
  await page.waitForFunction(() => document.getElementById('notice').textContent.includes('전달했습니다'));
  await showOptions(optionView(22,'options_confirmed'),'선택한 내용을 확인');
  assert.equal(f.calls.act.length,countBeforeOptions+2,'only the two explicit taps were sent');
  const proceed = page.getByRole('button',{name:'주문서 준비 계속'});
  await proceed.tap();
  await page.waitForFunction(() => document.getElementById('notice').textContent.includes('전달했습니다'));
  assert(await proceed.isDisabled());
  assert.deepEqual(f.calls.act.slice(countBeforeOptions).map(({input:{revision,action}}) => [revision,action]),[
    [20,{kind:'control',ref:optOuts[1].ref,action:'click'}],[21,{kind:'control',ref:optOuts[0].ref,action:'click'}],
    [22,{kind:'prepare'}]]);
  await showOptions(optionView(23,'options_blocked',optOuts),'주문서 준비를 멈췄습니다');
  assert(await page.locator('#prepare').isHidden());
  assert.equal(await page.locator('#controls button').count(),0);
  const beforeExpiry = f.calls.act.length;
  f.setView({status:'expired'});
  await page.getByText(/새 휴대폰 링크/u).waitFor();
  assert(await page.locator('#reopen').isHidden(),'an expired locator cannot reopen this channel');
  assert(await handoff.isHidden());
  assert.equal(f.calls.act.length,beforeExpiry);
  assert.deepEqual(pageErrors,[]);
  } catch(error) {
    const screen = await page.evaluate(() => ({path:location.pathname,readyState:document.readyState,
      hasApp:!!document.getElementById('phone-app'),hasOwnerForm:!!document.getElementById('owner-form'),
      ownerDisabled:document.getElementById('owner-submit')?.disabled,
      ownerMessage:document.getElementById('identity-status')?.textContent,
      frameVisible:document.getElementById('screen')?.hidden===false,
      frameLoaded:(document.getElementById('screen')?.naturalWidth??0)>0})).catch(() => ({unavailable:true}));
    const original={name:safe(error.name),code:safe(error.code),message:safe(error.message)};
    t.diagnostic('Synthetic mobile UI failure: '+JSON.stringify({stage,original,authExchanges,events,screen}));
    throw error;
  }
});
