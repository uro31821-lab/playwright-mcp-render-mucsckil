import assert from 'node:assert/strict';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {EventEmitter, once} from 'node:events';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {dirname, isAbsolute, join} from 'node:path';
import test from 'node:test';
import {createCheckoutBrowser, validateCheckoutProfile, observeCheckoutPage, observeStablePhoneFrame, PHONE_FRAME_MAX_AGE_MS} from './checkout-browser.mjs';
import * as checkoutContract from '../station-checkout/contract.mjs';
import {normalizeCheckoutResult} from '../station-checkout/contract.mjs';
import {checkoutProfileBinding} from '../station-checkout/capabilities.mjs';
import {openStationQueue} from '../station-web/queue.mjs';
import {normalizePhoneResult, PHONE_COMMAND_MS, MAX_FRAME_BYTES} from '../station-web/phone-contract.mjs';
import {createStationPhone} from '../station-web/phone-broker.mjs';
import {createPhoneHttp} from '../station-web/phone-http.mjs';
import {validateOwnerConfiguration, EXPECTED_ORIGIN, EXPECTED_CATALOG} from '../deployment/owner-config.mjs';
import {runPhoneOne, phoneTransport} from './phone-client.mjs';

const origin = 'https://merchant.example';
const target = selector => ({selector});
const rule = (id, path, mode = 'read', extra = {}) => ({id, origin, path, mode, method: 'GET', resourceTypes: ['document', 'fetch'], query: {}, ...extra});
const control = (id, action, label, extra = {}) => ({id, action, target: target('#' + id), label, requestRules: [], ...extra});
function profile() {
  return {version: 1, id: 'synthetic-merchant', reviewed: true, reviewRevision: 'synthetic-reviewed-fixture-v1', startUrl: origin + '/',
    pages: [
      {id: 'search', origin, path: '/', query: {}, phase: 'prepare', identity: {target: target('h1'), text: 'Synthetic search'}, controls: [
        control('query', 'fill', 'Destination', {field: 'search'}), control('search', 'click', 'Search', {requestRules: ['results']})]},
      {id: 'results', origin, path: '/results', query: {q: {required: true, maxLength: 500}}, phase: 'prepare',
        identity: {target: target('h1'), text: 'Synthetic results'}, controls: [control('choose', 'navigate', 'Select room', {destination: origin + '/checkout'})]},
      {id: 'checkout', origin, path: '/checkout', query: {}, phase: 'prepare', identity: {target: target('h1'), text: 'Synthetic details'}, controls: [
        control('guest', 'fill', 'Guest name', {field: 'contact_name'}),
        control('room', 'select', 'Room type', {field: 'option', values: ['standard', 'superior']}),
        control('review', 'click', 'Review details', {requestRules: ['prepare']})]},
      {id: 'review', origin, path: '/review', query: {}, phase: 'review', identity: {target: target('h1'), text: 'Synthetic review'}, controls: [],
        summary: {merchant: target('#merchant'), purpose: target('#purpose'), amount: target('#amount'), currency: target('#currency'), selectedOptions: [target('#selected')]},
        finalControl: {target: target('#pay'), label: 'Pay now', requestRules: ['payment']}},
      {id: 'login', origin, path: '/login', query: {}, phase: 'authentication', identity: {target: target('h1'), text: 'Synthetic login'}, controls: []},
    ], network: [rule('home', '/'), rule('results', '/results', 'read', {query: {q: {required: true, maxLength: 500}}}),
      rule('checkout', '/checkout'), rule('review', '/review'), rule('login', '/login'),
      rule('prepare', '/prepare', 'prepare', {method: 'POST', resourceTypes: ['fetch'], body: {encoding: 'json',
        fields: {operation: {literal: 'preview', required: true}, name: {required: true, maxLength: 120}, room: {required: true, values: ['standard', 'superior']}}}}),
      rule('payment', '/pay', 'final', {method: 'POST', resourceTypes: ['fetch'], body: {encoding: 'json', fields: {operation: {literal: 'purchase', required: true}}}}),
      rule('authentication', '/authenticate', 'authentication', {method: 'POST', resourceTypes: ['document'], body: {encoding: 'form',
        fields: {username: {required: true, maxLength: 120}, password: {required: true, maxLength: 120}, otp: {required: true, maxLength: 10}}}}),
    ]};
}
const selectedProductUrl = origin + '/products/synthetic-001?colour=black&size=small';
function selectedProductProfile() {
  const p = profile(), path = '/products/synthetic-001';
  const query = {colour: {required: true, values: ['black', 'white']}, size: {required: true, values: ['small', 'large']}};
  p.entryUrls = [selectedProductUrl];
  p.pages.push({id: 'product', origin, path, query, phase: 'prepare',
    identity: {target: target('h1'), text: 'Synthetic selected product'}, controls: [
      control('product-details', 'navigate', 'Configure selected product', {destination: origin + '/checkout'})]});
  p.network.push(rule('product', path, 'read', {query}));
  return p;
}
const task = (sessionId, operation, extra = {}) => ({kind: 'checkout', operation, sessionId, actionId: randomUUID(),
  ...(operation === 'open' ? {profileBinding: checkoutProfileBinding(profile())} : {}), ...extra});
const action = (snapshot, label, value) => {
  const control = snapshot.controls.find(control => control.label === label);
  assert.ok(control, 'snapshot has the reviewed control: ' + label);
  return task(snapshot.sessionId, 'action', {revision: snapshot.revision, ref: control.ref, action: control.action,
    ...(['fill', 'select'].includes(control.action) ? {value} : {})});
};
const directory = (t, automaticCleanup = true) => {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'jh-checkout-')));
  if (automaticCleanup) t.after(() => rmSync(path,{recursive:true,force:true,maxRetries:10,retryDelay:100}));
  return path;
};

test('checkout profiles require exact reviewed pages, safe fields and disjoint final request rules', () => {
  assert.ok(validateCheckoutProfile(profile()));
  for (const mutate of [
    p => {p.reviewed = false;},
    p => {p.network[0].origin = 'http://merchant.example';},
    p => {p.network[0].origin = 'https://127.0.0.1';},
    p => {p.pages[0].controls[0].field = 'password';},
    p => {p.pages[0].controls[1].requestRules = ['payment'];},
    p => {p.pages[0].controls[1].target = target('#pay');},
    p => {p.pages[3].finalControl = undefined;},
    p => {p.network[5].body.fields = null;},
    p => {p.pages[1].controls[0].destination = 'javascript:alert(1)';},
  ]) {
    const changed = profile(); mutate(changed); assert.equal(validateCheckoutProfile(changed), null);
  }
  const role = profile();
  role.pages[0].controls[1].target = {role: 'button', name: 'Search'};
  assert.ok(validateCheckoutProfile(role), 'reviewed role/name locators are supported without guessed dynamic IDs');
});

test('new phone frames require two exact consecutive observations and never hide persistent instability or cancellation', async () => {
  const screen = imageDigest => ({imageDigest, reviewDigest: 'review', pageId: 'review', phase: 'review',
    state: {documentId: 'synthetic-document', epoch: 2, width: 780, height: 493}, data: 'synthetic-image-' + imageDigest});
  const a = screen('A'), b = screen('B'), c = screen('C');
  let captures = 0; const settling = [a, b, b];
  assert.equal(await observeStablePhoneFrame(async () => settling[captures++]), b);
  assert.equal(captures, 3, 'only the stable B frame is issued, never the transient first frame');
  captures = 0; const changing = [a, b, c];
  await assert.rejects(observeStablePhoneFrame(async () => changing[captures++]), {message: 'phone_stale_frame'});
  assert.equal(captures, 3, 'an unstable image stops at the bound instead of extending the command');
  const abort = new AbortController(); captures = 0;
  await assert.rejects(observeStablePhoneFrame(async () => {captures++; abort.abort(); return a;}, {signal: abort.signal}),
    {message: 'phone_cancelled'});
  assert.equal(captures, 1, 'cancellation does not acquire another image');
});

test('page observation recomputes reviewed identity only after a real mid-read navigation and rejects stable unknown pages', async () => {
  function reader(change) {
    let url = origin + '/checkout', generation = 0, reads = 0, waits = 0;
    const item = {isVisible: async () => true, elementHandle: async () => ({innerText: async () => {
      reads++; return change({reads, navigate: next => {url = next; generation++;}});
    }})};
    const page = {url: () => url, locator: () => ({count: async () => 1, nth: () => item}),
      waitForLoadState: async state => {assert.equal(state, 'domcontentloaded'); waits++;}};
    return {page, navigationEpoch: () => generation, get reads() {return reads;}, get waits() {return waits;}};
  }
  const moved = reader(({reads, navigate}) => {if (reads === 1) navigate(origin + '/review'); return 'Synthetic review';});
  const current = await observeCheckoutPage(profile(), moved.page, {navigationEpoch: moved.navigationEpoch});
  assert.equal(current.id, 'review'); assert.equal(moved.reads, 2); assert.equal(moved.waits, 1);
  const unknown = reader(() => 'Unreviewed identity');
  await assert.rejects(observeCheckoutPage(profile(), unknown.page, {navigationEpoch: unknown.navigationEpoch}),
    {message: 'checkout_page_review_required'});
  assert.equal(unknown.reads, 1); assert.equal(unknown.waits, 0, 'a stable unreviewed page is not polled until it happens to match');
  const moving = reader(({navigate}) => {navigate(origin + '/checkout'); return 'Synthetic details';});
  await assert.rejects(observeCheckoutPage(profile(), moving.page, {navigationEpoch: moving.navigationEpoch}),
    {message: 'checkout_page_review_required'});
  assert.equal(moving.reads, 3); assert.equal(moving.waits, 2, 'continuous document changes stop at the read-only bound');
  const abort = new AbortController();
  const cancelled = reader(() => {abort.abort(); return 'Synthetic details';});
  await assert.rejects(observeCheckoutPage(profile(), cancelled.page, {signal: abort.signal, navigationEpoch: cancelled.navigationEpoch}),
    {message: 'checkout_cancelled'});
  assert.equal(cancelled.reads, 1); assert.equal(cancelled.waits, 0);
});

test('additional entry URLs are canonical, bounded and unambiguous reviewed prepare/authentication reads', () => {
  assert.ok(validateCheckoutProfile(selectedProductProfile()));
  const auth = profile(); auth.entryUrls = [origin + '/login'];
  assert.ok(validateCheckoutProfile(auth));
  const legacyReview = profile(); legacyReview.startUrl = origin + '/review';
  assert.ok(validateCheckoutProfile(legacyReview), 'existing startUrl semantics remain compatible');
  const bounded = profile(); bounded.entryUrls = Array.from({length: 50}, (_, index) => origin + '/results?q=' + index);
  assert.ok(validateCheckoutProfile(bounded));
  bounded.entryUrls.push(origin + '/results?q=50');
  assert.equal(validateCheckoutProfile(bounded), null);
  for (const [label, mutate] of [
    ['non-array', p => {p.entryUrls = selectedProductUrl;}],
    ['non-string', p => {p.entryUrls = [null];}],
    ['duplicate', p => {p.entryUrls.push(selectedProductUrl);}],
    ['implicit start duplicate', p => {p.entryUrls.push(p.startUrl);}],
    ['HTTP', p => {p.entryUrls = [selectedProductUrl.replace('https:', 'http:')];}],
    ['noncanonical host', p => {p.entryUrls = [selectedProductUrl.replace('merchant.example', 'MERCHANT.example')];}],
    ['explicit port', p => {p.entryUrls = [selectedProductUrl.replace('merchant.example', 'merchant.example:443')];}],
    ['fragment', p => {p.entryUrls = [selectedProductUrl + '#details'];}],
    ['secret parameter', p => {p.entryUrls = [selectedProductUrl + '&token=private'];}],
    ['unreviewed query', p => {p.entryUrls = [selectedProductUrl + '&unreviewed=1'];}],
    ['unreviewed page', p => {p.pages = p.pages.filter(page => page.id !== 'product');}],
    ['unreviewed request', p => {p.network = p.network.filter(rule => rule.id !== 'product');}],
    ['non-document request', p => {p.network.at(-1).resourceTypes = ['fetch'];}],
    ['non-read request', p => {p.network.at(-1).mode = 'authentication';}],
    ['review entry', p => {p.entryUrls = [origin + '/review'];}],
    ['ambiguous page', p => {p.pages.push({...structuredClone(p.pages.at(-1)), id: 'product-other'});}],
    ['ambiguous read', p => {p.network.push({...structuredClone(p.network.at(-1)), id: 'product-other'});}],
    ['overlapping final', p => {p.network.push({...structuredClone(p.network.at(-1)), id: 'product-final', mode: 'final'});}],
  ]) {
    const changed = selectedProductProfile(); mutate(changed);
    assert.equal(validateCheckoutProfile(changed), null, label);
  }
});

test('entry selection rejects unlisted product, query and page changes before DNS or browser launch', async t => {
  const p = selectedProductProfile();
  const browser = createCheckoutBrowser({userDataRoot: directory(t), profiles: [p],
    chromium: {launchPersistentContext: async () => assert.fail('rejected entry must not launch')},
    lookup: async () => assert.fail('rejected entry must not resolve a host')});
  t.after(() => browser.close());
  for (const url of [
    selectedProductUrl.replace('synthetic-001', 'synthetic-002'),
    selectedProductUrl.replace('black', 'white'),
    selectedProductUrl.replace('&size=small', ''),
    selectedProductUrl + '&size=small',
    selectedProductUrl + '&campaign=unreviewed',
    origin + '/products/synthetic-001?size=small&colour=black',
    selectedProductUrl.replace('merchant.example', 'other.example'),
    origin + '/checkout', origin + '/review',
  ]) {
    const result = await browser.execute(task(randomUUID(), 'open', {merchantId: p.id, url, profileBinding: checkoutProfileBinding(p)}));
    assert.equal(result.state, 'needs_user', url);
    assert.equal(result.reason, 'checkout_navigation_blocked', url);
    assert.equal(result.revision, 0); assert.equal(result.url, '');
  }
});

test('missing merchant profile returns review-required without launching a browser or claiming preparation', async t => {
  let launched = 0;
  const browser = createCheckoutBrowser({userDataRoot: directory(t), chromium: {launchPersistentContext: async () => {launched++;}}});
  const out = await browser.execute(task(randomUUID(), 'open', {merchantId: 'unknown-merchant', url: origin + '/'}));
  assert.equal(out.state, 'needs_user'); assert.equal(out.reason, 'checkout_profile_review_required');
  assert.equal(out.url, ''); assert.equal(out.revision, 0); assert.equal(launched, 0);
  assert.ok(normalizeCheckoutResult(out));
});

test('unbound or changed profile opens stop before DNS, broker requests or a persistent browser', async t => {
  const p = profile(), binding = checkoutProfileBinding(p);
  let resolved = 0, requested = 0, launched = 0;
  const browser = createCheckoutBrowser({userDataRoot: directory(t), profiles: [p],
    chromium: {launchPersistentContext: async () => {launched++; assert.fail('profile must match before browser launch');}},
    lookup: async () => {resolved++; assert.fail('profile must match before DNS');},
    request: () => {requested++; assert.fail('profile must match before network work');}});
  t.after(() => browser.close());
  for (const [profileBinding, reason] of [[null, 'checkout_profile_review_required'],
    [{...binding, reviewRevision: 'different-review'}, 'checkout_profile_changed'],
    [{...binding, profileDigest: '0'.repeat(64)}, 'checkout_profile_changed']]) {
    const input = task(randomUUID(), 'open', {merchantId: p.id, url: p.startUrl, profileBinding});
    if (profileBinding === null) delete input.profileBinding;
    const result = await browser.execute(input);
    assert.equal(result.state, 'needs_user'); assert.equal(result.reason, reason);
    assert.equal(result.revision, 0); assert.equal(result.url, ''); assert.deepEqual(result.controls, []);
    assert.ok(normalizeCheckoutResult(result));
  }
  assert.equal(resolved, 0); assert.equal(requested, 0); assert.equal(launched, 0);
});

test('a durable queued open cannot run a replacement profile even when its merchant, entry and review label are unchanged', async t => {
  for (const change of ['revision', 'same-revision-content']) {
    const approved = profile(), replacement = profile(), sessionId = randomUUID();
    if (change === 'revision') replacement.reviewRevision = 'synthetic-reviewed-fixture-v2';
    else replacement.pages[0].controls[0].label = 'Changed reviewed label';
    assert.ok(validateCheckoutProfile(replacement));
    const queueDirectory = realpathSync(mkdtempSync(join(tmpdir(), 'jh-checkout-profile-binding-')));
    const config = {stateDir: queueDirectory, accountDigest: 'c'.repeat(64)}, key = Buffer.alloc(32, 9);
    const options = {protocol: checkoutContract, queueKind: 'checkout'};
    const workerHash = 'a'.repeat(64), owner = JSON.stringify(['synthetic-owner', change]);
    const worker = {workerId: randomUUID(), hostname: 'SYNTHETIC-CHECKOUT-PC', adapter: checkoutContract.ADAPTER};
    let queue = openStationQueue(config, key, options);
    queue.heartbeat(workerHash, worker);
    const input = task(sessionId, 'open', {merchantId: approved.id, url: approved.startUrl, profileBinding: checkoutProfileBinding(approved)});
    const enqueued = queue.enqueue(owner, randomUUID(), input, workerHash, worker.hostname);
    assert.equal(enqueued.status, 'queued'); queue.close();
    queue = openStationQueue(config, key, options);
    t.after(() => {queue.close(); rmSync(queueDirectory, {recursive: true, force: true});});
    queue.heartbeat(workerHash, worker);
    const claimed = queue.claim(workerHash, worker);
    assert.deepEqual(claimed.task.profileBinding, input.profileBinding);
    assert.equal(claimed.taskDigest, enqueued.taskDigest);
    const browser = createCheckoutBrowser({userDataRoot: directory(t), profiles: [replacement],
      chromium: {launchPersistentContext: async () => assert.fail('a queued old profile must not launch the replacement')},
      lookup: async () => assert.fail('a queued old profile must not resolve a host'),
      request: () => assert.fail('a queued old profile must not send any request')});
    t.after(() => browser.close());
    const startedAt = Date.now(), result = await browser.execute(claimed.task);
    assert.equal(result.state, 'needs_user'); assert.equal(result.reason, 'checkout_profile_changed');
    const receipt = {jobId: claimed.jobId, lease: claimed.lease, taskDigest: claimed.taskDigest,
      outcome: 'needs_user', reason: result.reason, result: {...result, execution: {...worker, startedAt, finishedAt: Date.now()}}};
    assert.equal(queue.complete(receipt, workerHash, worker).status, 'needs_user');
    assert.equal(queue.status(owner, enqueued.jobId).result.reason, 'checkout_profile_changed');
  }
});

test('mixed public/private DNS is rejected before the persistent context launches', async t => {
  let launched = 0;
  const browser = createCheckoutBrowser({userDataRoot: directory(t), profiles: [profile()],
    chromium: {launchPersistentContext: async () => {launched++;}},
    lookup: async () => [{address: '142.250.1.10', family: 4}, {address: '127.0.0.1', family: 4}]});
  const out = await browser.execute(task(randomUUID(), 'open', {merchantId: 'synthetic-merchant', url: origin + '/'}));
  assert.equal(out.reason, 'checkout_private_address'); assert.equal(launched, 0);
});

test('an action reservation survives engine/process recreation and cannot be executed with a new job', async t => {
  const userDataRoot = directory(t), chromium = {launchPersistentContext: async () => assert.fail('profile is absent')};
  const same = task(randomUUID(), 'open', {merchantId: 'missing-profile', url: origin + '/'});
  const first = createCheckoutBrowser({chromium, userDataRoot});
  assert.equal((await first.execute(same)).reason, 'checkout_profile_review_required');
  await first.close();
  const restarted = createCheckoutBrowser({chromium, userDataRoot});
  await assert.rejects(restarted.execute(same), {message: 'checkout_action_already_used'});
});

// Synthetic in-memory responses only. The product URL exercises the server's
// exact choice binding. All authentication and review routes are fictitious.
// This profile is test-only and is never included in a deployed catalog.
const draftSku = 'SM-R640NZKAKOO', draftOrigin = 'https://www.samsung.com';
const draftPath = '/sec/buds/galaxy-buds4/buy/', draftEntry = draftPath + '?modelCode=' + draftSku;
const draftLines = ['모델명 ' + draftSku, '색상 블랙', '수량 1개', '상품금액 359,000원', '배송비 3,000원',
  '배송지역 제주', '배송 가능', '기본배송비 0원', '추가배송비 3,000원', '쿠폰할인 10,000원', '기타할인 10,000원', '할인 20,000원'];
function offlineDraftProfile() {
  const p = profile(), query = {modelCode:{required:true, values:[draftSku]}};
  p.id = 'samsung-kr';
  p.startUrl = draftOrigin + draftEntry;
  p.pages = p.pages.filter(page => ['login','review'].includes(page.id));
  p.pages.unshift({id:'draft', origin:draftOrigin, path:draftPath, query, phase:'prepare',
    identity:{target:target('h1'), text:'Offline synthetic product'}, controls:[
      control('color','select','색상',{field:'option', values:['SM-R640NZWAKOO',draftSku]}),
      control('order','navigate','주문서 확인',{destination:origin + '/login'})]});
  const review = p.pages.find(page => page.id === 'review');
  review.summary.selectedOptions = draftLines.map((_,i) => target('#line' + i));
  review.finalControl.label = '결제하기';
  p.network = p.network.filter(rule => ['authentication','login','review','payment'].includes(rule.id));
  p.network.push(rule('draft',draftPath,'read',{origin:draftOrigin,query}));
  assert.ok(validateCheckoutProfile(p));
  return p;
}

function fixture({authenticationResponse = {}, requireAuthentication = false, paymentAuthentication = false, draft = false,
  draftExtras = '', losePaymentReply = false} = {}) {
  const state = {seen: [], prepared: [], payments: 0, authenticated: 0};
  const shell = (title, body) => '<!doctype html><meta charset="utf-8"><title>' + title + '</title><h1>' + title + '</h1>' + body;
  const html = path => {
    if (draft && path === draftEntry) return shell('Offline synthetic product', draftExtras +
      '<select id="color" aria-label="색상"><option value="SM-R640NZWAKOO">화이트</option><option value="' + draftSku + '">블랙</option></select>' +
      '<a id="order" href="' + origin + '/login">주문서 확인</a>');
    if (draft && path === '/review') return shell('Synthetic review',
      '<p id="merchant">삼성닷컴</p><p id="purpose">갤럭시 버즈4 프로</p><p id="amount">342,000원</p><p id="currency">KRW</p>' +
      // Use compact rows so the full synthetic review and its payment control
      // fit the small headless desktop viewport without an implicit scroll.
      draftLines.map((v,i) => '<div id="line' + i + '">' + v + '</div>').join('') +
      '<button id="pay">결제하기</button><script>pay.onclick=()=>fetch("/pay",{method:"POST",headers:{"content-type":"application/json"},' +
      'body:JSON.stringify({operation:"purchase"})})</script>');
    if (path === '/') return shell('Synthetic search', '<label>Destination <input id="query"></label><button id="search">Search</button>' +
      '<script>search.onclick=()=>location.href="/results?q="+encodeURIComponent(query.value)</script>');
    if (path.startsWith('/results?')) return shell('Synthetic results', '<a id="choose" href="' + (requireAuthentication ? '/login' : '/checkout') + '">Select room</a>');
    if (path.startsWith('/products/synthetic-001?')) return shell('Synthetic selected product',
      '<p id="selected-product">SYNTHETIC-001</p><a id="product-details" href="/checkout">Configure selected product</a>');
    if (path === '/checkout') return shell('Synthetic details', '<label>Guest name <input id="guest" autocomplete="name" aria-label="Guest name"></label>' +
      '<label>Room type <select id="room" aria-label="Room type"><option value="standard">Standard</option><option value="superior">Superior</option></select></label>' +
      '<button id="review">Review details</button><script>review.onclick=async()=>{' +
      'await fetch("/prepare",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({operation:"preview",name:guest.value,room:room.value})});location.href="/review"}</script>');
    if (path === '/review') return shell('Synthetic review', '<p id="merchant">Synthetic Merchant</p><p id="purpose">One night accommodation</p>' +
      '<p id="amount">240,000원</p><p id="currency">KRW</p><p id="selected">' + (state.prepared.at(-1)?.room ?? 'standard') + '</p>' +
      '<button id="pay">Pay now</button><div id="receipt">' + (paymentAuthentication && state.authenticated ? 'SYNTHETIC_AUTHENTICATED_PAYMENT' : '') +
      '</div><script>pay.onclick=async()=>{' +
      'const r=await fetch("/pay",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({operation:"purchase"})});' +
      (paymentAuthentication ? 'await r.json();location.href="/login"' : 'receipt.textContent=(await r.json()).status') + '}</script>');
    if (path === '/login') return shell('Synthetic login', '<form action="/authenticate" method="post">' +
      '<label>Username <input name="username"></label><label>Password <input name="password" type="password"></label>' +
      '<label>OTP <input name="otp" autocomplete="one-time-code"></label><button>Sign in</button></form>');
    return null;
  };
  const request = (options, receive) => {
    const req = new EventEmitter(), chunks = [];
    req.write = body => chunks.push(Buffer.from(body)); req.destroy = () => {req.destroyed = true;};
    req.end = () => queueMicrotask(() => {
      if (req.destroyed) return;
      const body = Buffer.concat(chunks).toString('utf8');
      state.seen.push({hostname: options.hostname, path: options.path, method: options.method, body, headers: options.headers, lookup: options.lookup});
      assert.equal(options.hostname, draft && options.path===draftEntry ? 'www.samsung.com' : 'merchant.example');
      assert.equal(options.rejectUnauthorized, true);
      let responseBody, status = 200, headers = {'content-type': 'text/html; charset=utf-8'};
      if (options.path === '/prepare' && options.method === 'POST') {state.prepared.push(JSON.parse(body)); responseBody = '{}'; headers['content-type'] = 'application/json';}
      else if (options.path === '/pay' && options.method === 'POST') {
        state.payments++; responseBody = JSON.stringify({status: paymentAuthentication ? 'SYNTHETIC_AUTHENTICATION_REQUIRED' : 'SYNTHETIC_PAID'});
        if (losePaymentReply) {req.emit('error', Error('synthetic_lost_payment_reply')); return;}
        headers['content-type'] = 'application/json';
      }
      else if (options.path === '/authenticate' && options.method === 'POST') {
        state.authenticated++; status = authenticationResponse.status ?? 303;
        headers.location = authenticationResponse.location ?? '/checkout'; responseBody = authenticationResponse.body ?? '';
        headers['set-cookie'] = ['synthetic_auth=yes; Path=/; Secure; HttpOnly; SameSite=Lax'];
      } else if (options.method === 'GET') {
        responseBody = html(options.path);
        if (options.path === '/') headers['set-cookie'] = ['synthetic_session=local; Path=/; Secure; HttpOnly; SameSite=Lax'];
      }
      if (responseBody == null) {req.emit('error', Error('unexpected_fixture_request')); return;}
      const res = new EventEmitter(); res.statusCode = status; res.headers = headers; res.destroy = () => {res.destroyed = true;};
      receive(res); queueMicrotask(() => {if (!res.destroyed) {res.emit('data', Buffer.from(responseBody)); res.emit('end');}});
    });
    return req;
  };
  return {state, request};
}

// Real Playwright/Chromium test. The pinned HTTPS broker terminates in the
// synthetic merchant above. No production merchant, real account or money.
const live = {timeout: 60000, skip: process.env.CI !== 'true' && !process.env.CHROME_BIN ?
  'Actual Chromium NOT_RUN locally; set CHROME_BIN (required in CI)' : false};
async function liveBrowser(t, profiles = [profile()], fixtureOptions = {}, engineOptions = {}) {
  const {chromium: realChromium} = await import('playwright');
  const contexts = [], launched = [], f = fixture(fixtureOptions);
  const chromium = {launchPersistentContext: async (path, options) => {
    launched.push({path, options});
    const actual = {...options, headless: true}; // CI has no interactive desktop; production default is checked below.
    if (process.env.CHROME_BIN) {actual.executablePath = process.env.CHROME_BIN; delete actual.channel;}
    if (fixtureOptions.draft) {
      assert.ok(options.args.includes('--host-resolver-rules=MAP * ~NOTFOUND'));
      actual.args = [...options.args,'--proxy-server=http://127.0.0.1:1','--disable-component-update'];
    }
    const context = await realChromium.launchPersistentContext(path, actual); contexts.push(context); return context;
  }};
  // The real Chromium profile may still be writing while close() is pending.
  // Close the engine before removing its private synthetic test directory.
  // Keep this paired cleanup in one hook to avoid hook-registration ordering.
  const userDataRoot=directory(t,false);
  const engine = createCheckoutBrowser({chromium, userDataRoot, profiles, request: f.request,
    lookup: async () => [{address: '142.250.1.10', family: 4}], ...engineOptions});
  t.after(async () => {
    try {await engine.close();}
    finally {rmSync(userDataRoot,{recursive:true,force:true,maxRetries:20,retryDelay:100});}
  });
  return {engine, contexts, launched, ...f};
}

function phoneChannel(snapshot, reviewed, mode = snapshot.handoff?.reason ?? 'payment', clock = Date.now) {
  const channelId = randomBytes(32).toString('hex'), channelExpiresAt = clock() + 600000;
  return (action, extra = {}) => ({protocol: 1, commandId: randomUUID(), channelId, sessionId: snapshot.sessionId,
    revision: snapshot.revision, profileBinding: checkoutProfileBinding(reviewed), mode,
    expiresAt: clock() + 20000, channelExpiresAt, action, ...extra});
}
async function phonePoint(locator) {
  const box = await locator.boundingBox(); assert.ok(box);
  return {x: Math.floor(box.x + box.width / 2), y: Math.floor(box.y + box.height / 2)};
}

test('offline draft separates identical opt-outs, waits for individual choices and never changes the other radio', live, async t => {
  const p = offlineDraftProfile(), ids = ['option-mx-careplus-no', 'option-divide-payment-no'];
  const names = ['삼성케어플러스 신청 안 함', '나눠서 결제 신청 안 함'];
  p.pages[0].controls.push(...ids.map(id => control(id, 'click', '신청 안 함')));
  const draftExtras = ids.map(id => '<label><input type="radio" id="' + id + '">신청 안 함</label>').join('');
  const f = await liveBrowser(t, [p], {draft:true, draftExtras});
  let s = await f.engine.execute(task(randomUUID(), 'open', {merchantId:p.id, url:p.startUrl, profileBinding:checkoutProfileBinding(p)}));
  assert.equal(s.state, 'ready', JSON.stringify(s));
  const page = f.contexts[0].pages()[0];
  const checks = () => Promise.all(ids.map(id => page.locator('#' + id).isChecked()));
  assert.deepEqual(await checks(), [false,false]);
  assert.deepEqual(normalizeCheckoutResult(s).controls.slice(-2).map(c=>c.label), names);
  s = await f.engine.execute(action(s, names[1]));
  assert.equal(s.state, 'ready');
  assert.deepEqual(await checks(), [false,true]);
  assert.deepEqual(s.controls.filter(c=>names.includes(c.label)).map(c=>c.label), [names[0]]);
  s = await f.engine.execute(action(s, names[0]));
  assert.equal(s.state, 'ready');
  assert.deepEqual(await checks(), [true,true]);
  assert.equal(s.controls.some(c=>names.includes(c.label)), false);
  assert.deepEqual(f.state.seen.map(row=>row.path), [draftEntry]);
  assert.equal(f.state.payments, 0);
});

test('offline draft refuses a renamed or substituted opt-out instead of trusting its text', live, async t => {
  const p = offlineDraftProfile();
  p.pages[0].controls.push(control('unknown-service-no','click','신청 안 함'));
  const f = await liveBrowser(t, [p], {draft:true, draftExtras:'<label><input type="radio" id="unknown-service-no">신청 안 함</label>'});
  const s = await f.engine.execute(task(randomUUID(), 'open', {merchantId:p.id, url:p.startUrl, profileBinding:checkoutProfileBinding(p)}));
  assert.equal(s.reason,'checkout_control_unavailable');
  assert.deepEqual(s.controls, []);
  assert.equal(f.state.payments, 0);
});

// Isolate the terminal state. All routes including the entry are handled in
// memory with the draft fixture's offline DNS and proxy restrictions.
async function offlineManualDraft(t, options = {}) {
  const p = offlineDraftProfile(), sessionId = randomUUID();
  const destination = origin + '/review';
  p.pages[0].controls[1] = control('direct','navigate','주문서 확인',{destination});
  const f = await liveBrowser(t, [p], {...options,draft:true,
    draftExtras:'<a id="direct" href="' + destination + '">주문서 확인</a>'});
  const initial = await f.engine.execute(task(sessionId,'open',{merchantId:p.id,url:p.startUrl,profileBinding:checkoutProfileBinding(p)}));
  const review = await f.engine.execute(action(initial,'주문서 확인'));
  assert.equal(review.state,'ready_for_payment');
  const user = await f.engine.execute(task(sessionId,'handoff',{revision:review.revision,reason:'payment'}));
  assert.equal(user.state,'user_control');
  const command = phoneChannel(user,p), page = f.contexts[0].pages()[0];
  const read = async () => {
    const reply = await f.engine.human(command({kind:'frame'}));
    assert.equal(reply.status,'frame',reply.reason);
    return reply.frame;
  };
  const tap = async (frame, selector = '#pay') => f.engine.human(command({
    kind:'click',frameId:frame.frameId,...await phonePoint(page.locator(selector))}));
  return {...f,page,read,tap};
}

test('offline draft cannot authorize a changed order by refreshing the phone after payment handoff', live, async t => {
  const f = await offlineManualDraft(t);
  for (const changes of [
    {'#amount':'343,000원'}, {'#line0':'모델명 SM-R640NZWAKOO'}, {'#line4':'배송비 4,000원'},
    {'#line5':'배송지역 제주 외'}, {'#line6':'배송 불가'},
    // Shipping and the coupon both rise by 2,000 won. All price equations
    // remain balanced and the total stays 342,000 won, but the terms changed.
    {'#line4':'배송비 5,000원','#line8':'추가배송비 5,000원','#line9':'쿠폰할인 12,000원','#line11':'할인 22,000원'}
  ]) {
    const old = await f.page.evaluate(changes => Object.fromEntries(Object.entries(changes).map(([selector,value]) => {
      const node = document.querySelector(selector), previous = node.textContent;
      node.textContent = value;
      return [selector,previous];
    })),changes);
    for (const selector of Object.keys(changes)) assert.notEqual(old[selector],changes[selector]);
    const reply = await f.tap(await f.read());
    assert.equal(reply.reason,'phone_stale_frame');
    assert.equal(f.state.payments,0);
    await f.page.evaluate(values => {
      for (const [selector,value] of Object.entries(values)) document.querySelector(selector).textContent = value;
    },old);
  }
  assert.deepEqual(f.state.seen.map(row=>row.path),[draftEntry,'/review']);
});

test('offline draft never retries a final request after a lost payment reply, even with a new tap', live, async t => {
  const f = await offlineManualDraft(t,{losePaymentReply:true});
  const reply = await f.tap(await f.read());
  assert.equal(reply.status,'outcome_unknown');
  assert.equal(f.state.payments,1);
  assert.equal((await f.tap(await f.read())).reason,'phone_action_already_used');
  assert.equal(f.state.payments,1);
});

test('offline draft preserves phone authentication after a final request without a second grant on return', live, async t => {
  const f = await offlineManualDraft(t,{paymentAuthentication:true,authenticationResponse:{location:'/review'}});
  await f.page.locator('#pay').evaluate(node => {
    const send = node.onclick;
    node.onclick = async () => {await send(); location.href = '/login';};
  });
  const first = await f.tap(await f.read());
  assert.equal(first.status,'frame',first.reason);
  assert.equal(f.page.url(),origin+'/login');
  assert.equal(f.state.payments,1);
  const returned = await f.tap(first.frame,'button');
  assert.equal(returned.status,'frame',returned.reason);
  assert.equal(f.state.authenticated,1);
  assert.equal(f.page.url(),origin+'/review');
  assert.equal((await f.tap(returned.frame)).reason,'phone_action_already_used');
  assert.deepEqual(f.state.seen.filter(row=>row.method==='POST').map(row=>row.path),['/pay','/authenticate']);
});

test('private phone commands cannot create sessions or launch an otherwise idle browser', async t => {
  const engine = createCheckoutBrowser({userDataRoot: directory(t), profiles: [profile()],
    chromium: {launchPersistentContext: async () => assert.fail('phone channel never opens a browser')}});
  t.after(() => engine.close());
  const command = phoneChannel({sessionId: randomUUID(), revision: 1}, profile());
  assert.equal((await engine.human(command({kind: 'frame'}))).reason, 'phone_session_changed');
  assert.equal((await engine.human(command({kind: 'frame'}, {expiresAt: Date.now() - 1}))).reason, 'phone_command_expired');
  assert.equal((await engine.human(command({kind: 'evaluate', script: 'arbitrary'}))).reason, 'phone_input_rejected');
  assert.equal((await engine.human(command({kind: 'key', key: 'Control+L', frameId: 'a'.repeat(64)}))).reason, 'phone_input_rejected');
  assert.equal(checkoutContract.normalizeTask({kind: 'checkout', operation: 'human', sessionId: randomUUID(), actionId: randomUUID()}), null);
});

test('actual browser opens the exact selected product entry without replacing it with the home page', live, async t => {
  const p = selectedProductProfile(), f = await liveBrowser(t, [p]);
  for (const url of [selectedProductUrl.replace('synthetic-001', 'synthetic-002'),
    selectedProductUrl.replace('black', 'white'), origin + '/checkout']) {
    const blocked = await f.engine.execute(task(randomUUID(), 'open', {merchantId: p.id, url, profileBinding: checkoutProfileBinding(p)}));
    assert.equal(blocked.reason, 'checkout_navigation_blocked');
  }
  assert.equal(f.launched.length, 0); assert.deepEqual(f.state.seen, []);
  const sessionId = randomUUID();
  let result = await f.engine.execute(task(sessionId, 'open', {merchantId: p.id, url: selectedProductUrl, profileBinding: checkoutProfileBinding(p)}));
  assert.equal(result.state, 'ready', JSON.stringify(result)); assert.ok(normalizeCheckoutResult(result));
  const page = f.contexts[0].pages()[0];
  assert.equal(page.url(), selectedProductUrl, 'the selected product and option query remain in the actual browser');
  assert.equal(await page.locator('#selected-product').innerText(), 'SYNTHETIC-001');
  assert.deepEqual(f.state.seen.map(row => row.path), ['/products/synthetic-001?colour=black&size=small']);
  assert.equal(result.url, origin + '/products/synthetic-001', 'the returned URL keeps its existing query-redaction contract');
  result = await f.engine.execute(action(result, 'Configure selected product'));
  assert.equal(result.state, 'ready'); assert.equal(result.url, origin + '/checkout');
  assert.ok(f.state.seen.every(row => row.path !== '/'), 'no home-page fallback replaced the selected entry');
  assert.equal(f.state.payments, 0); assert.equal(f.state.prepared.length, 0); assert.equal(f.launched.length, 1);
});

test('actual persistent browser prepares search→selection→details→review; only local human handoff can pay', live, async t => {
  const p = profile(), f = await liveBrowser(t, [p]), sessionId = randomUUID();
  let result = await f.engine.execute(task(sessionId, 'open', {merchantId: 'synthetic-merchant', url: origin + '/'}));
  assert.equal(result.state, 'ready'); assert.ok(normalizeCheckoutResult(result));
  // Later actions retain the profile clone accepted by this bound open.
  p.reviewRevision = 'caller-mutated-after-open'; p.pages[0].controls.length = 0;
  assert.equal(f.launched.length, 1); assert.equal(f.launched[0].options.headless, false);
  assert.equal(f.launched[0].options.serviceWorkers, 'block'); assert.equal(f.launched[0].options.acceptDownloads, false);
  assert.match(f.launched[0].path, /[a-f0-9]{64}$/u);
  const stale = action(result, 'Destination', 'Jeju');
  result = await f.engine.execute(stale); assert.equal(result.state, 'ready');
  const reused = {...stale, actionId: randomUUID()};
  const rejected = await f.engine.execute(reused); assert.equal(rejected.reason, 'checkout_stale_snapshot');
  // A rejected stale action does not create a new browser or run a request.
  result = await f.engine.execute(task(sessionId, 'snapshot'));
  result = await f.engine.execute(action(result, 'Search'));
  assert.equal(result.url, origin + '/results');
  result = await f.engine.execute(action(result, 'Select room'));
  result = await f.engine.execute(action(result, 'Guest name', 'SYNTHETIC GUEST'));
  result = await f.engine.execute(action(result, 'Room type', 'superior'));
  result = await f.engine.execute(action(result, 'Review details'));
  assert.equal(result.state, 'ready_for_payment', JSON.stringify(result));
  assert.ok(normalizeCheckoutResult(result)); assert.deepEqual(result.controls, []);
  assert.deepEqual(result.summary, {merchant: 'Synthetic Merchant', purpose: 'One night accommodation', amount: 240000, currency: 'KRW', selectedOptions: ['superior']});
  assert.deepEqual(result.finalControl, {label: 'Pay now', observed: true, automatable: false});
  assert.equal(f.state.payments, 0, 'all automated prep actions stopped before final payment');
  assert.deepEqual(f.state.prepared, [{operation: 'preview', name: 'SYNTHETIC GUEST', room: 'superior'}]);
  assert.ok(f.state.seen.some(row => row.headers.cookie?.includes('synthetic_session=local')), 'same dedicated browser retained its HttpOnly session cookie');
  assert.ok(!JSON.stringify(result).includes('SYNTHETIC GUEST'), 'input values are not exported in snapshots');
  assert.equal(f.contexts[0].pages().length, 1, 'same browser page remains open at the real review');

  result = await f.engine.execute(task(sessionId, 'handoff', {revision: result.revision, reason: 'payment'}));
  assert.equal(result.state, 'user_control'); assert.ok(normalizeCheckoutResult(result));
  for (const operation of ['snapshot', 'resume', 'action']) {
    const extra = operation === 'resume' ? {revision: result.revision} : operation === 'action' ?
      {revision: result.revision, ref: 'r_' + '1'.repeat(32), action: 'click'} : {};
    await assert.rejects(f.engine.execute(task(sessionId, operation, extra)), {message: 'checkout_user_control'});
  }
  const page = f.contexts[0].pages()[0];
  await page.evaluate(() => {document.querySelector('#pay').click();});
  await page.waitForTimeout(200);
  assert.equal(f.state.payments, 0, 'page-script .click() cannot arm the human handoff latch');
  assert.deepEqual(await page.evaluate(() => Object.keys(window).filter(key => key.startsWith('__jh_user_payment_'))), [],
    'the private human-event binding is not exposed as a callable page global');
  // This external test driver supplies trusted local input, like the human
  // pressing the PC button. It is intentionally not an engine action/API.
  await page.getByRole('button', {name: 'Pay now', exact: true}).click();
  await page.getByText('SYNTHETIC_PAID', {exact: true}).waitFor();
  assert.equal(f.state.payments, 1, 'authorized local user can complete after automation has terminated');
  assert.equal(f.launched.length, 1);
});

test('actual browser and durable queue re-review changed totals before a new payment handoff', live, async t => {
  const p = profile(); p.startUrl = origin + '/review';
  const f = await liveBrowser(t, [p]), sessionId = randomUUID();
  const queueDirectory = mkdtempSync(join(tmpdir(), 'jh-checkout-browser-queue-'));
  const queue = openStationQueue({stateDir: queueDirectory, accountDigest: 'c'.repeat(64)}, Buffer.alloc(32, 9),
    {protocol: checkoutContract, queueKind: 'checkout'});
  t.after(() => {queue.close(); rmSync(queueDirectory, {recursive: true, force: true});});
  const workerHash = 'a'.repeat(64), binding = JSON.stringify(['synthetic-owner', 'synthetic-chat']);
  const worker = {workerId: randomUUID(), hostname: 'SYNTHETIC-CHECKOUT-PC', adapter: checkoutContract.ADAPTER};
  async function execute(input) {
    queue.heartbeat(workerHash, worker);
    const enqueued = queue.enqueue(binding, randomUUID(), input, workerHash, worker.hostname);
    assert.equal(enqueued.status, 'queued');
    const claimed = queue.claim(workerHash, worker), startedAt = Date.now();
    const output = await f.engine.execute(claimed.task);
    const result = {...output, execution: {...worker, startedAt, finishedAt: Date.now()}};
    const receipt = {jobId: claimed.jobId, lease: claimed.lease, taskDigest: claimed.taskDigest,
      outcome: checkoutContract.receiptOutcomeForState(output.state), result, ...(output.reason ? {reason: output.reason} : {})};
    assert.equal(queue.complete(receipt, workerHash, worker).status, receipt.outcome);
    assert.equal(queue.status(binding, claimed.jobId).result.revision, output.revision);
    return output;
  }
  let current = await execute(task(sessionId, 'open', {merchantId: p.id, url: p.startUrl, profileBinding: checkoutProfileBinding(p)}));
  assert.equal(current.state, 'ready_for_payment', JSON.stringify(current));
  assert.equal(current.summary.amount, 240000);
  const page = f.contexts[0].pages()[0], oldRevision = current.revision;
  await page.locator('#amount').evaluate(node => {node.textContent = '250,000원';});
  current = await execute(task(sessionId, 'handoff', {revision: oldRevision, reason: 'payment'}));
  assert.equal(current.state, 'ready_for_payment');
  assert.equal(current.reason, 'checkout_review_changed');
  assert.equal(current.summary.amount, 250000);
  assert.ok(current.revision > oldRevision);
  assert.equal(current.handoff, undefined);
  assert.equal(existsSync(join(dirname(f.launched[0].path), 'manual-sessions', sessionId + '.json')), false);
  assert.equal(f.state.payments, 0, 'the refused handoff did not submit payment or arm its durable manual marker');
  current = await execute(task(sessionId, 'handoff', {revision: current.revision, reason: 'payment'}));
  assert.equal(current.state, 'user_control');
  assert.equal(current.summary.amount, 250000);
  assert.equal(f.state.payments, 0, 'a fresh handoff also never submits payment automatically');
  assert.equal(existsSync(join(dirname(f.launched[0].path), 'manual-sessions', sessionId + '.json')), true);
  assert.equal(queue.enqueue(binding, randomUUID(), task(sessionId, 'snapshot'), workerHash, worker.hostname).status,
    'checkout_manual_control_only');
});

test('actual phone frames reject stale content and replay; only a current human command can submit after payment handoff', live, async t => {
  let now = Date.now(); const clock = () => now;
  const diagnostics = [];
  const p = profile(); p.startUrl = origin + '/review';
  const f = await liveBrowser(t, [p], {}, {clock, onPhoneDiagnostic: stage => {diagnostics.push(stage); throw Error('synthetic_observer_failure');}}), sessionId = randomUUID();
  let result = await f.engine.execute(task(sessionId, 'open', {merchantId: p.id, url: p.startUrl, profileBinding: checkoutProfileBinding(p)}));
  assert.equal((await f.engine.human(phoneChannel(result, p, 'payment', clock)({kind: 'frame'}))).reason, 'phone_not_in_user_control');
  result = await f.engine.execute(task(sessionId, 'handoff', {revision: result.revision, reason: 'payment'}));
  const command = phoneChannel(result, p, 'payment', clock), page = f.contexts[0].pages()[0];
  await page.locator('#receipt').evaluate(node => node.insertAdjacentHTML('afterend', '<canvas id="paint-only" width="8" height="8"></canvas>'));
  const read = async () => {
    const reply = await f.engine.human(command({kind: 'frame'}));
    assert.equal(reply.status, 'frame', reply.reason); assert.ok(normalizePhoneResult(reply)); return reply.frame;
  };
  let frame = await read();
  assert.equal(frame.mimeType, 'image/jpeg'); assert.ok(frame.width > 0 && frame.height > 0);
  assert.equal(f.contexts[0].pages().length, 1, 'phone views the dedicated checkout tab only');
  assert.equal((await f.engine.human(command({kind: 'frame'}, {profileBinding: {...checkoutProfileBinding(p), profileDigest: '0'.repeat(64)}}))).reason,
    'phone_profile_changed');
  assert.equal((await f.engine.human(command({kind: 'frame'}, {revision: result.revision + 1}))).reason, 'phone_session_changed');
  const point = await phonePoint(page.locator('#pay'));
  await page.locator('#paint-only').evaluate(node => {node.getContext('2d').fillRect(0, 0, 8, 8);});
  assert.equal((await f.engine.human(command({kind: 'click', frameId: frame.frameId, ...point}))).reason, 'phone_stale_frame');
  assert.equal(diagnostics.at(-1), 'image', 'pixel-only changes retain the exact old owner-frame input guard');
  assert.equal(f.state.payments, 0, 'stable new pixels cannot silently replace the frame the owner acted on');
  frame = await read();
  await page.locator('#amount').evaluate(node => {node.textContent = '250,000원';});
  assert.equal((await f.engine.human(command({kind: 'click', frameId: frame.frameId, ...point}))).reason, 'phone_stale_frame');
  assert.equal(diagnostics.at(-1), 'screen_before', 'an observer cannot replace the unchanged stale-frame rejection');
  assert.equal(f.state.payments, 0, 'changed visible amount cannot be clicked from the old frame');
  frame = await read(); now += PHONE_FRAME_MAX_AGE_MS + 1;
  assert.equal((await f.engine.human(command({kind: 'click', frameId: frame.frameId, ...point}))).reason, 'phone_stale_frame');
  assert.equal(diagnostics.at(-1), 'frame_age');
  assert.equal(f.state.payments, 0, 'expired frame has no browser input effect');
  frame = await read();
  await page.getByRole('button', {name: 'Pay now', exact: true}).click();
  await page.waitForTimeout(150);
  assert.equal(f.state.payments, 0, 'once the phone owns payment, an unrelated trusted driver cannot arm its input lease');
  frame = await read();
  const paidCommand = command({kind: 'click', frameId: frame.frameId, ...await phonePoint(page.locator('#pay'))});
  const paid = await f.engine.human(paidCommand);
  assert.equal(paid.status, 'frame', paid.reason);
  assert.equal(f.state.payments, 1); assert.equal(await page.locator('#receipt').innerText(), 'SYNTHETIC_PAID');
  await page.getByRole('button', {name: 'Pay now', exact: true}).click(); await page.waitForTimeout(150);
  assert.equal(f.state.payments, 1, 'the completed phone input leaves no reusable payment permission');
  frame = await read();
  const replay = await f.engine.human(command({kind: 'click', frameId: frame.frameId, ...point}, {commandId: paidCommand.commandId}));
  assert.equal(replay.reason, 'phone_action_already_used'); assert.equal(f.state.payments, 1);
  const marker = JSON.parse(readFileSync(join(dirname(f.launched[0].path), 'action-reservations', paidCommand.commandId + '.json')));
  assert.deepEqual(marker, {version: 1, commandId: paidCommand.commandId}, 'durable phone reservation contains no frame or input payload');
  assert.equal((await f.engine.human(command({kind: 'release'}))).status, 'released');
  assert.equal((await f.engine.human(command({kind: 'frame'}))).reason, 'phone_expired');
  await assert.rejects(f.engine.execute(task(sessionId, 'resume', {revision: result.revision})), {message: 'checkout_user_control'});
  assert.equal(existsSync(join(dirname(f.launched[0].path), 'manual-sessions', sessionId + '.json')), true);
  assert.equal(f.state.payments, 1, 'release never clears the durable payment handoff or resubmits payment');
});

test('phone payment continues reviewed authentication in the same tab without reopening automation or replaying private inputs', live, async t => {
  const p = profile(); p.startUrl = origin + '/review';
  // A matching background fetch must still have no authentication permission.
  p.network.find(rule => rule.id === 'authentication').resourceTypes.push('fetch');
  const f = await liveBrowser(t, [p], {paymentAuthentication: true, authenticationResponse: {location: '/review'}});
  const sessionId = randomUUID();
  let result = await f.engine.execute(task(sessionId, 'open', {merchantId: p.id, url: p.startUrl, profileBinding: checkoutProfileBinding(p)}));
  assert.equal(result.state, 'ready_for_payment');
  result = await f.engine.execute(task(sessionId, 'handoff', {revision: result.revision, reason: 'payment'}));
  assert.equal(result.state, 'user_control');
  const command = phoneChannel(result, p, 'payment'), page = f.contexts[0].pages()[0];
  const read = async () => {
    const reply = await f.engine.human(command({kind: 'frame'}));
    assert.equal(reply.status, 'frame', reply.reason); return reply.frame;
  };
  const input = async action => {
    const reply = await f.engine.human(command(action));
    assert.equal(reply.status, 'frame', reply.reason); return reply.frame;
  };
  const reviewFrame = await read();
  let frame = await input({kind: 'click', frameId: reviewFrame.frameId, ...await phonePoint(page.locator('#pay'))});
  assert.equal(page.url(), origin + '/login'); assert.equal(f.state.payments, 1); assert.equal(f.state.authenticated, 0);
  const signin = await phonePoint(page.getByRole('button', {name: 'Sign in', exact: true}));
  assert.equal((await f.engine.human(command({kind: 'click', frameId: reviewFrame.frameId, ...signin}))).reason, 'phone_stale_frame');
  frame = await read();
  assert.equal((await f.engine.human(command({kind: 'click', frameId: frame.frameId, ...signin}, {expiresAt: Date.now() - 1}))).reason,
    'phone_command_expired');
  const background = await page.evaluate(async () => {
    try {
      await fetch('/authenticate', {method: 'POST', headers: {'content-type': 'application/x-www-form-urlencoded'},
        body: new URLSearchParams({username: 'background', password: 'background', otp: '000000'}).toString()});
      return 'sent';
    } catch {return 'blocked';}
  });
  assert.equal(background, 'blocked'); assert.equal(f.state.authenticated, 0,
    'viewing a reviewed authentication page never authorizes a background request');
  await f.contexts[0].addInitScript(() => {
    if (location.pathname !== '/login' || sessionStorage.getItem('synthetic-auth-reload') !== 'yes') return;
    sessionStorage.removeItem('synthetic-auth-reload');
    addEventListener('DOMContentLoaded', () => {
      window.syntheticReloadAuthentication = fetch('/authenticate', {method: 'POST',
        headers: {'content-type': 'application/x-www-form-urlencoded'},
        body: new URLSearchParams({username: 'reloaded', password: 'reloaded', otp: '000000'}).toString()})
        .then(() => 'sent', () => 'blocked');
    }, {once: true});
  });
  await page.getByRole('button', {name: 'Sign in', exact: true}).evaluate(node => {
    node.addEventListener('click', event => {
      event.preventDefault(); sessionStorage.setItem('synthetic-auth-reload', 'yes'); location.reload();
    }, {once: true});
  });
  frame = await read();
  let reloadInputActive = true, requestDuringReloadInput = false;
  const observedRequest = request => {
    if (reloadInputActive && request.url() === origin + '/authenticate') requestDuringReloadInput = true;
  };
  page.on('request', observedRequest);
  try {frame = await input({kind: 'click', frameId: frame.frameId, ...await phonePoint(page.getByRole('button', {name: 'Sign in', exact: true}))});}
  finally {reloadInputActive = false; page.off('request', observedRequest);}
  assert.equal(requestDuringReloadInput, true, 'the replacement document requests authentication before the old input completes');
  assert.equal(await page.evaluate(() => window.syntheticReloadAuthentication), 'blocked');
  assert.equal(f.state.seen.filter(row => row.path === '/login').length, 2);
  assert.equal(f.state.authenticated, 0, 'the old input cannot authorize a replacement document at the same reviewed URL');
  for (const [label, value] of [['Username', 'synthetic-user'], ['Password', 'synthetic-password'], ['OTP', '123456']]) {
    frame = await input({kind: 'click', frameId: frame.frameId, ...await phonePoint(page.getByLabel(label, {exact: true}))});
    const typed = command({kind: 'text', frameId: frame.frameId, text: value});
    const reply = await f.engine.human(typed); assert.equal(reply.status, 'frame', reply.reason); frame = reply.frame;
    if (label === 'OTP') {
      const replay = command({kind: 'text', frameId: frame.frameId, text: value}, {commandId: typed.commandId});
      assert.equal((await f.engine.human(replay)).reason, 'phone_action_already_used');
      assert.equal(await page.getByLabel('OTP', {exact: true}).inputValue(), value);
      const marker = JSON.parse(readFileSync(join(dirname(f.launched[0].path), 'action-reservations', typed.commandId + '.json')));
      assert.deepEqual(marker, {version: 1, commandId: typed.commandId}, 'OTP and its derived hash stay out of durable reservations');
      frame = await read();
    }
  }
  for (const operation of ['resume', 'action']) {
    const blocked = await f.engine.execute(task(sessionId, operation, {revision: result.revision,
      ...(operation === 'action' ? {ref: 'r_' + '0'.repeat(32), action: 'click'} : {})}));
    assert.equal(blocked.reason, 'checkout_user_control');
  }
  frame = await input({kind: 'click', frameId: frame.frameId, ...await phonePoint(page.getByRole('button', {name: 'Sign in', exact: true}))});
  assert.equal(page.url(), origin + '/review');
  assert.equal(await page.locator('#receipt').innerText(), 'SYNTHETIC_AUTHENTICATED_PAYMENT');
  assert.deepEqual(f.state.seen.filter(row => row.method === 'POST').map(row => row.path), ['/pay', '/authenticate']);
  const authentication = f.state.seen.find(row => row.path === '/authenticate');
  assert.deepEqual(Object.fromEntries(new URLSearchParams(authentication.body)),
    {username: 'synthetic-user', password: 'synthetic-password', otp: '123456'});
  assert.ok(f.state.seen.some(row => row.path === '/review' && row.headers.cookie?.includes('synthetic_auth=yes')));
  assert.equal(f.state.payments, 1); assert.equal(f.state.authenticated, 1);
  assert.equal(f.contexts.length, 1); assert.equal(f.contexts[0].pages().length, 1);
  assert.equal((await f.engine.human(command({kind: 'release'}))).status, 'released');
  await assert.rejects(f.engine.execute(task(sessionId, 'resume', {revision: result.revision})), {message: 'checkout_user_control'});
  assert.equal(existsSync(join(dirname(f.launched[0].path), 'manual-sessions', sessionId + '.json')), true);
});

test('phone payment authentication retains final-rule precedence and rejects unreviewed processing documents and redirects', live, async t => {
  for (const scenario of [
    {name: 'authentication overlaps a final request', final: true},
    {name: 'unreviewed processing document', response: {status: 200,
      body: '<!doctype html><title>UNREVIEWED PAYMENT AUTH</title><script>window.unreviewedAuthExecuted=true</script>'}},
    {name: 'unreviewed redirect', response: {status: 303, location: '/unreviewed-account'}},
  ]) await t.test(scenario.name, async child => {
    const p = profile(); p.startUrl = origin + '/review';
    if (scenario.final) p.network.push({...structuredClone(p.network.find(rule => rule.id === 'authentication')),
      id: 'authentication-final', mode: 'final'});
    const f = await liveBrowser(child, [p], {paymentAuthentication: true, authenticationResponse: scenario.response});
    const sessionId = randomUUID();
    let result = await f.engine.execute(task(sessionId, 'open', {merchantId: p.id, url: p.startUrl, profileBinding: checkoutProfileBinding(p)}));
    result = await f.engine.execute(task(sessionId, 'handoff', {revision: result.revision, reason: 'payment'}));
    assert.equal(result.state, 'user_control');
    const command = phoneChannel(result, p, 'payment'), page = f.contexts[0].pages()[0];
    let reply = await f.engine.human(command({kind: 'frame'})); assert.equal(reply.status, 'frame', reply.reason);
    reply = await f.engine.human(command({kind: 'click', frameId: reply.frame.frameId, ...await phonePoint(page.locator('#pay'))}));
    assert.equal(reply.status, 'frame', reply.reason); assert.equal(page.url(), origin + '/login');
    await f.engine.human(command({kind: 'click', frameId: reply.frame.frameId,
      ...await phonePoint(page.getByRole('button', {name: 'Sign in', exact: true}))}));
    assert.equal(f.state.authenticated, scenario.final ? 0 : 1);
    assert.deepEqual(f.state.seen.map(row => row.path), scenario.final ? ['/review', '/pay', '/login'] :
      ['/review', '/pay', '/login', '/authenticate']);
    assert.notEqual(await page.title(), 'UNREVIEWED PAYMENT AUTH');
    assert.notEqual(await page.evaluate(() => window.unreviewedAuthExecuted), true);
    assert.equal(f.state.payments, 1, 'authentication never opens another final-payment permission');
    assert.equal(f.contexts[0].pages().length, 1);
    assert.equal(existsSync(join(dirname(f.launched[0].path), 'manual-sessions', sessionId + '.json')), true);
  });
});

test('reviewed card fields stay private to phone payment while password and OTP challenges still block model preparation', live, async t => {
  const p = profile(); p.startUrl = origin + '/review';
  const diagnostics = [], captures = []; let captureCount = 0, reported = false;
  const f = await liveBrowser(t, [p], {}, {onPhoneDiagnostic: stage => diagnostics.push(stage)}), sessionId = randomUUID();
  const frameReason = reply => {
    const stage = diagnostics.at(-1) ?? 'none', directory = process.env.JH_STATION_PHONE_DIAGNOSTICS_DIR;
    // This single synthetic-merchant fixture may retain two failed-comparison
    // images for CI diagnosis. No production engine or client stores a frame.
    if (reply.status !== 'frame' && !reported && isAbsolute(directory ?? '') && captures.length === 2 &&
        captures.every(item => item.bytes.length <= MAX_FRAME_BYTES)) {
      reported = true;
      const [expected, observed] = captures;
      const segments = bytes => {
        const rows = []; let at = 2;
        if (bytes.length < 4 || bytes.readUInt16BE(0) !== 0xffd8) return rows;
        while (rows.length < 64 && at + 4 <= bytes.length && bytes[at] === 0xff) {
          const marker = bytes[at + 1], size = bytes.readUInt16BE(at + 2) + 2;
          if (size < 4 || at + size > bytes.length) break;
          const end = marker === 0xda ? bytes.length : at + size;
          rows.push({marker, start: at, end}); at = end;
        }
        return rows;
      };
      const a = segments(expected.bytes), b = segments(observed.bytes);
      const comparison = {fixture: 'synthetic-card-review', realAccount: false, stage,
        expected: {capture: expected.index, bytes: expected.bytes.length},
        observed: {capture: observed.index, bytes: observed.bytes.length}, bytesEqual: expected.bytes.equals(observed.bytes),
        segmentCountEqual: a.length === b.length, segments: a.map((part, index) => ({marker: part.marker,
          expectedBytes: part.end - part.start, observedBytes: b[index] ? b[index].end - b[index].start : null,
          equal: !!b[index] && part.marker === b[index].marker &&
            expected.bytes.subarray(part.start, part.end).equals(observed.bytes.subarray(b[index].start, b[index].end))}))};
      try {
        mkdirSync(directory, {recursive: true, mode: 0o700});
        writeFileSync(join(directory, 'synthetic-card-expected.jpg'), expected.bytes, {flag: 'wx', mode: 0o600});
        writeFileSync(join(directory, 'synthetic-card-observed.jpg'), observed.bytes, {flag: 'wx', mode: 0o600});
        writeFileSync(join(directory, 'synthetic-card-comparison.json'), JSON.stringify(comparison, null, 2) + '\n', {flag: 'wx', mode: 0o600});
        t.diagnostic('Synthetic card comparison: ' + JSON.stringify(comparison));
      } catch {t.diagnostic('Synthetic card comparison artifact unavailable');}
    }
    return (reply.reason ?? reply.status) + '; stale stage=' + stage;
  };
  let result = await f.engine.execute(task(sessionId, 'open', {merchantId: p.id, url: p.startUrl, profileBinding: checkoutProfileBinding(p)}));
  const page = f.contexts[0].pages()[0];
  const screenshot = page.screenshot.bind(page);
  page.screenshot = async options => {
    const bytes = await screenshot(options);
    captures.push({index: ++captureCount, bytes: Buffer.from(bytes)});
    if (captures.length > 2) captures.shift().bytes.fill(0);
    return bytes;
  };
  t.after(() => {page.screenshot = screenshot; for (const capture of captures) capture.bytes.fill(0);});
  await page.locator('#pay').evaluate(node => node.insertAdjacentHTML('beforebegin',
    '<label>Card number <input id="card-number" autocomplete="cc-number"></label>'));
  result = await f.engine.execute(task(sessionId, 'snapshot'));
  assert.equal(result.state, 'ready_for_payment'); assert.deepEqual(result.controls, []);
  for (const field of ['<input id="extra-challenge" type="password">', '<input id="extra-challenge" autocomplete="one-time-code">']) {
    await page.locator('#pay').evaluate((node, html) => node.insertAdjacentHTML('beforebegin', html), field);
    result = await f.engine.execute(task(sessionId, 'snapshot'));
    assert.equal(result.reason, 'checkout_challenge_required'); assert.deepEqual(result.controls, []);
    await page.locator('#extra-challenge').evaluate(node => node.remove());
    result = await f.engine.execute(task(sessionId, 'resume', {revision: result.revision}));
    assert.equal(result.state, 'ready_for_payment');
  }
  assert.equal(f.state.payments, 0);
  result = await f.engine.execute(task(sessionId, 'handoff', {revision: result.revision, reason: 'payment'}));
  assert.equal(result.state, 'user_control'); assert.deepEqual(result.controls, []);
  const command = phoneChannel(result, p);
  let frame = await f.engine.human(command({kind: 'frame'})); assert.equal(frame.status, 'frame', frameReason(frame));
  frame = await f.engine.human(command({kind: 'click', frameId: frame.frame.frameId,
    ...await phonePoint(page.getByLabel('Card number', {exact: true}))}));
  assert.equal(frame.status, 'frame', frameReason(frame));
  const input = command({kind: 'text', frameId: frame.frame.frameId, text: 'SYNTHETIC_CARD_VALUE'});
  frame = await f.engine.human(input); assert.equal(frame.status, 'frame', frameReason(frame));
  assert.equal(await page.getByLabel('Card number', {exact: true}).inputValue(), 'SYNTHETIC_CARD_VALUE');
  assert.ok(!JSON.stringify(result).includes('SYNTHETIC_CARD_VALUE'));
  assert.deepEqual(JSON.parse(readFileSync(join(dirname(f.launched[0].path), 'action-reservations', input.commandId + '.json'))),
    {version: 1, commandId: input.commandId});
  assert.equal(f.state.payments, 0, 'entering a card field is not itself a final payment action');
  frame = await f.engine.human(command({kind: 'click', frameId: frame.frame.frameId, ...await phonePoint(page.locator('#pay'))}));
  assert.equal(frame.status, 'frame', frameReason(frame)); assert.equal(f.state.payments, 1);
});

test('closing an actual phone session aborts an in-flight input without claiming to undo its effect', live, async t => {
  const p = profile(); p.startUrl = origin + '/login';
  const f = await liveBrowser(t, [p]), sessionId = randomUUID();
  let result = await f.engine.execute(task(sessionId, 'open', {merchantId: p.id, url: p.startUrl, profileBinding: checkoutProfileBinding(p)}));
  result = await f.engine.execute(task(sessionId, 'handoff', {revision: result.revision, reason: 'authentication'}));
  const command = phoneChannel(result, p), page = f.contexts[0].pages()[0];
  let frame = await f.engine.human(command({kind: 'frame'}));
  frame = await f.engine.human(command({kind: 'click', frameId: frame.frame.frameId, ...await phonePoint(page.getByLabel('Username', {exact: true}))}));
  assert.equal(frame.status, 'frame', frame.reason);
  const screenshot = page.screenshot.bind(page);
  page.screenshot = async options => {
    const bytes = await screenshot(options);
    await page.getByLabel('Password', {exact: true}).focus();
    return bytes;
  };
  const shifted = command({kind: 'text', frameId: frame.frame.frameId, text: 'MUST_NOT_ENTER_A_DIFFERENT_FIELD'});
  const rejected = await f.engine.human(shifted);
  assert.equal(rejected.reason, 'phone_stale_frame', 'focus changed after capture but before input must invalidate the frame');
  assert.equal(await page.getByLabel('Username', {exact: true}).inputValue(), '');
  assert.equal(await page.getByLabel('Password', {exact: true}).inputValue(), '');
  assert.equal(existsSync(join(dirname(f.launched[0].path), 'action-reservations', shifted.commandId + '.json')), false);
  page.screenshot = screenshot;
  frame = await f.engine.human(command({kind: 'frame'}));
  frame = await f.engine.human(command({kind: 'click', frameId: frame.frame.frameId, ...await phonePoint(page.getByLabel('Username', {exact: true}))}));
  assert.equal(frame.status, 'frame', frame.reason);
  let entered, release; const entering = new Promise(resolve => {entered = resolve;});
  const held = new Promise(resolve => {release = resolve;}), original = page.keyboard.insertText.bind(page.keyboard);
  page.keyboard.insertText = async text => {await original(text); entered(); await held;};
  const input = command({kind: 'text', frameId: frame.frame.frameId, text: 'SYNTHETIC_PRIVATE_INPUT'});
  const running = f.engine.human(input); await entering;
  const closing = f.engine.execute(task(sessionId, 'close')); release();
  assert.equal((await running).status, 'outcome_unknown', 'input may have reached the page before cancellation');
  assert.equal((await closing).state, 'closed');
  assert.equal((await f.engine.human(command({kind: 'frame'}))).reason, 'phone_session_changed');
  const markers = readdirSync(join(dirname(f.launched[0].path), 'action-reservations'))
    .map(name => readFileSync(join(dirname(f.launched[0].path), 'action-reservations', name), 'utf8')).join('\n');
  assert.ok(!markers.includes('SYNTHETIC_PRIVATE_INPUT'));
  assert.equal(f.state.payments, 0); assert.equal(f.state.authenticated, 0);
});

test('actual phone HTTP, worker relay and Chromium keep selection, owner login, private authentication and resume in one checkout session',
  live, t => phoneRoundTrip(t, false));
test('offline draft selects the SKU and reaches the same authenticated private viewport without submitting payment',
  live, t => phoneRoundTrip(t, true));
test('offline draft accepts only one fresh phone tap on the final control, never a local click or key',
  live, t => phoneRoundTrip(t, true, {simulateFinalTap:true}));

test('offline draft opt-outs continue through phone HTTP and private login to the same review without a payment',
  live, t => phoneRoundTrip(t, true, {optOuts:true}));
test('offline draft blocks unavailable delivery before any handoff, private payment frame or submission',
  live, t => phoneRoundTrip(t, true, {deliveryUnavailable:true}));

async function phoneRoundTrip(t, draft, {simulateFinalTap = false, optOuts = false, deliveryUnavailable = false} = {}) {
  let now = Date.now(); const clock = () => now;
  const p = draft ? offlineDraftProfile() : profile();
  if (!draft) p.pages.find(page => page.id === 'results').controls[0].destination = origin + '/login';
  const destination = draft ? '/review' : '/checkout';
  const ids = ['option-mx-careplus-no','option-divide-payment-no'];
  if (optOuts) p.pages[0].controls.push(...ids.map(id=>control(id,'click','신청 안 함')));
  const draftExtras = optOuts ? ids.map(id=>'<label><input type="radio" id="' + id + '">신청 안 함</label>').join('') : '';
  const f = await liveBrowser(t, [p], {requireAuthentication:true, draft, draftExtras, authenticationResponse:{location:destination}}, {clock});
  const sessionId = randomUUID();
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'jh-phone-round-trip-')));
  const clientId = 'synthetic-station-phone.apps.googleusercontent.com';
  const config = validateOwnerConfiguration({version: 1, serverOrigin: EXPECTED_ORIGIN, catalogDigest: EXPECTED_CATALOG,
    googleWebClientId: clientId, allowedPresenterClientIds: [clientId], ownerSubject: 'synthetic-phone-owner',
    ownerLabel: 'Synthetic phone owner', storageMount: root, storageEpoch: 'synthetic-phone-round-trip'});
  mkdirSync(config.stateDir, {mode: 0o700});
  const worker = {workerId: randomUUID(), hostname: 'SYNTHETIC-PHONE-PC', adapter: checkoutContract.ADAPTER};
  const token = randomBytes(32).toString('base64url'), workerHash = createHash('sha256').update(token).digest('hex');
  const binding = JSON.stringify(['synthetic-owner', 'synthetic-phone-chat']), key = randomBytes(32);
  const queue = openStationQueue(config, key, {queueKind: 'checkout', protocol: checkoutContract, clock});
  const broker = createStationPhone({config, queueFor: () => queue, registration: () => ({workerHash, ...worker}), clock});
  let verified = 0;
  const http = createPhoneHttp({config, broker, clock, verifier: {verify: async (identity, nonce) => {
    assert.equal(identity, 'SYNTHETIC_OWNER_PROOF'); assert.match(nonce, /^[a-f0-9]{64}$/u); verified++;
    return {accountDigest: config.accountDigest};
  }}});
  const server = createServer((req, res) => {
    (async () => {if (!await http.handle(req, res) && !await broker.worker(req, res)) res.writeHead(404).end();})()
      .catch(() => res.writeHead(500).end());
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  t.after(async () => {
    http.close(); broker.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    queue.close(); key.fill(0); rmSync(root, {recursive: true, force: true});
  });
  const receipts = [];
  async function completeNext() {
    const claim = queue.claim(workerHash, worker); assert.equal(claim.status, 'claimed');
    const startedAt = clock(), observed = await f.engine.execute(claim.task);
    const outcome = checkoutContract.receiptOutcomeForState(observed.state);
    const receipt = {operation: 'complete', jobId: claim.jobId, lease: claim.lease, taskDigest: claim.taskDigest, outcome,
      result: {...observed, execution: {...worker, startedAt, finishedAt: clock()}}, ...(observed.reason ? {reason: observed.reason} : {})};
    assert.equal(queue.complete(receipt, workerHash, worker).status, outcome);
    receipts.push(receipt); return {jobId: claim.jobId, result: observed, task:claim.task};
  }
  async function model(input) {
    queue.heartbeat(workerHash, worker);
    assert.equal(queue.enqueue(binding, randomUUID(), input, workerHash, worker.hostname).status, 'queued');
    return completeNext();
  }
  let observed = await model(task(sessionId, 'open', {merchantId: p.id, url: p.startUrl, profileBinding: checkoutProfileBinding(p)}));
  if (!draft) {
    observed = await model(action(observed.result, 'Destination', 'Jeju'));
    observed = await model(action(observed.result, 'Search'));
  }
  const post = phoneTransport({stationOrigin: config.serverOrigin}, token, (url, options) => {
    assert.equal(url, config.serverOrigin + '/station/phone/worker');
    return fetch(base + '/station/phone/worker', options);
  });
  const cycle = () => runPhoneOne({worker, post, clock, human: (command, options) => f.engine.human(command, options)});
  assert.equal((await cycle()).status, 'idle');
  const link = broker.create(binding, observed.jobId); assert.equal(link.status, 'phone_link_ready');
  const id = link.channelId, path = '/station/phone?id=' + id;
  assert.equal((await fetch(base + '/station/phone/state?id=' + id)).status, 401);
  const start = await fetch(base + path), loginPage = await start.text();
  assert.ok(!loginPage.includes('Synthetic results'), 'locator alone does not reveal task content');
  const pendingCookie = start.headers.getSetCookie()[0].split(';')[0];
  const loginCsrf = loginPage.match(/name="csrf" value="([a-f0-9]{64})"/u)?.[1]; assert.ok(loginCsrf);
  const authenticated = await fetch(base + '/station/phone/auth', {method: 'POST', redirect: 'manual',
    headers: {origin: config.serverOrigin, cookie: pendingCookie},
    body: new URLSearchParams({id, csrf: loginCsrf, idToken: 'SYNTHETIC_OWNER_PROOF'})});
  assert.equal(authenticated.status, 303); assert.equal(verified, 1);
  const cookie = authenticated.headers.getSetCookie()[0].split(';')[0]; assert.notEqual(cookie, pendingCookie);
  const app = await (await fetch(base + path, {headers: {cookie}})).text();
  const csrf = app.match(new RegExp('\\)\\("' + id + '","([a-f0-9]{64})"\\);', 'u'))?.[1]; assert.ok(csrf);
  const state = async () => {
    const response = await fetch(base + '/station/phone/state?id=' + id, {headers: {cookie}});
    assert.equal(response.status, 200); return response.json();
  };
  const inputIds = [];
  async function send(action, expectedStatus='queued', revision) {
    const requestId = randomUUID();
    revision ??= (await state()).job.result.revision;
    const response = await fetch(base + '/station/phone/action', {method: 'POST', headers: {
      origin: config.serverOrigin, cookie, 'content-type': 'application/json'},
    body: JSON.stringify({id, csrf, requestId, revision, action})});
    const reply = await response.json(); assert.equal(response.status, 200); assert.equal(reply.status, expectedStatus, reply.reason);
    if (['text','click','key','scroll'].includes(action.kind)) inputIds.push(requestId);
    return reply;
  }
  if (draft) {
    const initial = await state();
    assert.equal(initial.draft.modelCode,draftSku);
    assert.equal(initial.canPrepare,true);
    if (optOuts) {
      assert.deepEqual(initial.job.result.controls,[]);
      await send({kind:'prepare'},'accepted');
      for (const [index,label] of ['삼성케어플러스 신청 안 함','나눠서 결제 신청 안 함'].entries()) {
        const view=await state();
        assert.equal(view.preparation,'owner_options');
        assert.equal(view.job.result.controls.length,2-index);
        const choice=view.job.result.controls.find(c=>c.label===label);
        assert.ok(choice);
        await send({kind:'control',action:'click',ref:choice.ref});
        const selected=await completeNext();
        assert.equal(selected.task.ref,choice.ref);
        assert.equal((await state()).preparation,'checking_options');
        assert.equal((await cycle()).status,'idle');
        assert.equal(await f.contexts[0].pages()[0].locator('#'+ids[index]).isChecked(),true);
      }
      const confirmed=await state();
      assert.equal(confirmed.preparation,'options_confirmed');
      assert.equal(confirmed.canPrepare,true);
      assert.equal(queue.claim(workerHash,worker).status,'idle');
    }
    await send({kind:'prepare'});
    observed = await completeNext();
    assert.equal(observed.task.action,'select');
    assert.equal(observed.task.value,draftSku);
    assert.equal(await f.contexts[0].pages()[0].locator('#color').inputValue(),draftSku);
    assert.equal((await cycle()).status,'idle');
  } else {
    const selection = (await state()).job.result.controls.find(control => control.label === 'Select room');
    await send({kind: 'control', ref: selection.ref, action: selection.action});
  }
  observed = await completeNext();
  assert.equal(observed.result.state, 'needs_user'); assert.equal(observed.result.handoff.reason, 'authentication');
  const authenticationRevision = observed.result.revision;
  async function privateAction(action) {
    await send(action); assert.equal((await cycle()).status, 'accepted');
    const value = await state(); assert.ok(value.frame, value.reason); return value.frame;
  }
  let frame = await privateAction({kind: 'frame'});
  assert.equal((await f.engine.execute(task(sessionId, 'resume', {revision: authenticationRevision}))).reason, 'checkout_user_control',
    'an already queued model command cannot resume while the phone owns the tab');
  if (!draft) {
    // Lose the completion of a successful release. Only release confirmation is
    // idempotent: the old frame remains closed and no input is replayed. The user
    // can then ask to continue again, even if authentication is not finished yet.
    await send({kind: 'resume'});
    let lostCommand, released;
    const lost = await runPhoneOne({worker, clock, human: (command, options) => f.engine.human(command, options),
      post: async (payload, options) => {
        if (payload.operation === 'complete') {released = payload.result; throw Error('synthetic_lost_release_completion');}
        const response = await post(payload, options); lostCommand = response.command; return response;
      }});
    assert.equal(lost.status, 'outcome_unknown'); assert.deepEqual(released, {status: 'released'});
    assert.equal((await f.engine.human({...lostCommand, commandId: randomUUID(), action: {kind: 'frame'}})).reason, 'phone_expired');
    now += PHONE_COMMAND_MS + 1;
    assert.equal((await state()).reason, 'phone_command_expired');
    await send({kind: 'resume'}); assert.equal((await cycle()).status, 'accepted');
    observed = await completeNext(); assert.equal(observed.result.state, 'needs_user');
    assert.ok(observed.result.revision > authenticationRevision);
    frame = await privateAction({kind: 'frame'});
  }
  const page = f.contexts[0].pages()[0];
  for (const [label, value] of [['Username','synthetic-phone-user'], ['Password','SYNTHETIC_PHONE_PASSWORD'], ['OTP','753159']]) {
    frame = await privateAction({kind: 'click', frameId: frame.frameId, ...await phonePoint(page.getByLabel(label, {exact: true}))});
    frame = await privateAction({kind: 'text', frameId: frame.frameId, text: value});
  }
  frame = await privateAction({kind: 'click', frameId: frame.frameId,
    ...await phonePoint(page.getByRole('button', {name: 'Sign in', exact: true}))});
  assert.equal(f.state.authenticated, 1); assert.equal(f.state.payments, 0);
  assert.equal(page.url(), origin + destination);
  if (deliveryUnavailable) await page.locator('#line6').evaluate(node => {node.textContent = '배송 불가';});
  await send({kind: 'resume'}); assert.equal((await cycle()).status, 'accepted');
  observed = await completeNext();
  if (draft) {
    assert.equal(observed.task.operation,'resume');
    assert.equal(observed.result.state,'ready_for_payment');
    const expectedLines = deliveryUnavailable ? draftLines.with(6,'배송 불가') : draftLines;
    assert.deepEqual(observed.result.summary.selectedOptions,expectedLines);
    assert.equal(observed.result.summary.amount,342000);
    // A poll, including a repeated read on the same channel, cannot open a
    // payment viewport. Only the phone owner may advance a verified review.
    for (let i=0; i<2; ++i) {
      assert.equal((await cycle()).status,'idle');
      const check = await state();
      assert.equal(check.preparation,deliveryUnavailable?'delivery_unavailable':'review_required');
      assert.equal(check.frame,undefined);
      assert.equal(queue.claim(workerHash,worker).status,'idle');
    }
    if (deliveryUnavailable) {
      for (const kind of ['handoff','frame']) await send({kind},'unavailable',observed.result.revision);
      assert.equal((await cycle()).status,'idle');
      assert.equal(queue.claim(workerHash,worker).status,'idle');
      const blocked = await state();
      assert.equal(blocked.frame,undefined);
      assert.equal(blocked.preparation,'delivery_unavailable');
      assert.equal(f.state.payments,0);
      assert.deepEqual(f.state.seen.map(row=>row.path),[draftEntry,'/login','/authenticate','/review']);
      return;
    }
    assert.equal((await state()).job.result.summary.amount,342000);
    await send({kind:'handoff'});
    observed = await completeNext();
    assert.equal(observed.task.operation,'handoff');
    assert.equal(observed.task.reason,'payment');
    const manual = await state();
    assert.equal(manual.status,'user_control');
    assert.equal(manual.preparation,'manual_payment');
    assert.equal(manual.job.result.finalControl.automatable,false);
    // Chromium generates trusted mouse events even under automation. A local
    // click must not pass the final route, including before the first frame.
    const pay = page.locator('#pay');
    const rejectedLocalClick = async () => {
      const before = f.state.payments;
      const failed = page.waitForEvent('requestfailed', {predicate: req => req.url() === origin + '/pay', timeout:3000});
      await Promise.all([failed, pay.click()]);
      assert.equal(f.state.payments, before);
    };
    await rejectedLocalClick();
    assert.equal(f.launched[0].options.headless,false);
    const viewport = await privateAction({kind:'frame'});
    assert.equal(viewport.mimeType,'image/jpeg');
    assert.ok(viewport.data.length>100);
    assert.equal(queue.claim(workerHash,worker).status,'idle');
    assert.deepEqual(f.state.seen.map(row => row.path),[draftEntry,'/login','/authenticate','/review']);
    if (simulateFinalTap) {
      await rejectedLocalClick();
      const refreshed = await privateAction({kind:'frame'});
      // A keyboard event on a focused final button may generate a browser-
      // trusted click. Only the intended direct tap can arm checkout.
      assert.equal(await pay.evaluate(node => document.activeElement === node),true);
      const afterKey = await privateAction({kind:'key',key:'Enter',frameId:refreshed.frameId});
      assert.equal(f.state.payments,0);
      const point = await phonePoint(pay);
      // A faulty checkout script could send two identical final requests
      // within the one gesture. The second must never reach the mock server.
      await pay.evaluate(node => {
        const send = node.onclick;
        node.onclick = () => Promise.allSettled([send(),send()]);
      });
      const duplicate = page.waitForEvent('requestfailed', {predicate:req => req.url() === origin + '/pay', timeout:5000});
      const [direct] = await Promise.all([privateAction({kind:'click',frameId:afterKey.frameId,...point}),duplicate]);
      assert.ok(direct.frameId !== afterKey.frameId);
      assert.equal(f.state.payments,1);
      await rejectedLocalClick();
      assert.equal(f.state.payments,1);
    }
  }
  const returned = await state();
  if (!draft) {
    assert.equal(returned.status, 'returned'); assert.equal(returned.job.result.state, 'ready');
  }
  assert.equal(returned.job.result.sessionId, sessionId); assert.equal(returned.job.jobId, observed.jobId);
  assert.equal(returned.job.result.url, origin + destination);
  assert.equal(f.contexts.length, 1); assert.equal(f.launched.length, 1);
  assert.ok(f.state.seen.some(row => row.path === destination && row.headers.cookie?.includes('synthetic_auth=yes')),
    'phone authentication retained the same merchant cookie and browser session');
  const ordinary = JSON.stringify(receipts);
  for (const secret of ['SYNTHETIC_PHONE_PASSWORD','753159','synthetic-phone-user','"frameId"','"image/jpeg"'])
    assert.ok(!ordinary.includes(secret), 'ordinary checkout receipts exclude private phone content');
  for (const commandId of inputIds) assert.deepEqual(JSON.parse(readFileSync(join(dirname(f.launched[0].path),
    'action-reservations', commandId + '.json'))), {version: 1, commandId});
  assert.equal(f.state.payments, simulateFinalTap ? 1 : 0, 'only the explicit synthetic phone tap submits a test payment');
}

test('actual browser keeps manual login/OTP in the same persistent session, then resumes safe prep', live, async t => {
  const auth = profile(); auth.id = 'synthetic-auth'; auth.entryUrls = [origin + '/login'];
  const f = await liveBrowser(t, [auth]), sessionId = randomUUID();
  let result = await f.engine.execute(task(sessionId, 'open', {merchantId: auth.id, url: auth.entryUrls[0], profileBinding: checkoutProfileBinding(auth)}));
  assert.equal(result.state, 'needs_user'); assert.equal(result.reason, 'checkout_authentication_required');
  assert.deepEqual(result.controls, []); assert.ok(normalizeCheckoutResult(result));
  result = await f.engine.execute(task(sessionId, 'handoff', {revision: result.revision, reason: 'authentication'}));
  const page = f.contexts[0].pages()[0];
  await page.getByLabel('Username', {exact: true}).fill('synthetic-user');
  await page.getByLabel('Password', {exact: true}).fill('synthetic-password');
  await page.getByLabel('OTP', {exact: true}).fill('123456');
  await page.getByRole('button', {name: 'Sign in', exact: true}).click();
  await page.waitForTimeout(200);
  assert.equal(f.state.authenticated, 1, 'the exact reviewed manual POST reaches the authentication processing endpoint');
  assert.deepEqual(f.state.seen.filter(row => row.method === 'POST').map(row => row.path), ['/authenticate']);
  result = await f.engine.execute(task(sessionId, 'resume', {revision: result.revision}));
  assert.equal(result.state, 'ready', JSON.stringify(result)); assert.equal(result.url, origin + '/checkout');
  assert.equal(f.contexts.length, 1); assert.equal(f.state.authenticated, 1); assert.equal(f.state.payments, 0);
  assert.ok(f.state.seen.some(row => row.path === '/checkout' && row.headers.cookie?.includes('synthetic_auth=yes')));
  assert.ok(!JSON.stringify(result).includes('synthetic-password'));
});

test('manual authentication cannot render an unreviewed response or follow an unreviewed redirect', live, async t => {
  for (const response of [
    {status: 200, body: '<!doctype html><title>UNREVIEWED AUTH RESPONSE</title><script>window.unreviewedAuthExecuted=true</script>'},
    {status: 303, location: '/unreviewed-account'},
    {status: 303, location: 'https://unreviewed.example/account'},
  ]) await t.test(String(response.status) + ':' + (response.location ?? 'unreviewed-document'), async child => {
    const auth = profile(); auth.id = 'synthetic-auth'; auth.startUrl = origin + '/login';
    const f = await liveBrowser(child, [auth], {authenticationResponse: response}), sessionId = randomUUID();
    let result = await f.engine.execute(task(sessionId, 'open', {merchantId: auth.id, url: auth.startUrl, profileBinding: checkoutProfileBinding(auth)}));
    assert.equal(result.reason, 'checkout_authentication_required');
    result = await f.engine.execute(task(sessionId, 'handoff', {revision: result.revision, reason: 'authentication'}));
    const page = f.contexts[0].pages()[0];
    await page.getByLabel('Username', {exact: true}).fill('synthetic-user');
    await page.getByLabel('Password', {exact: true}).fill('synthetic-password');
    await page.getByLabel('OTP', {exact: true}).fill('123456');
    await page.getByRole('button', {name: 'Sign in', exact: true}).click();
    await page.waitForTimeout(200);
    assert.equal(f.state.authenticated, 1);
    assert.deepEqual(f.state.seen.map(row => row.path), ['/login', '/authenticate'],
      'no unreviewed landing URL was sent to the HTTPS broker');
    assert.notEqual(await page.title(), 'UNREVIEWED AUTH RESPONSE');
    assert.notEqual(await page.evaluate(() => window.unreviewedAuthExecuted), true);
    const observed = await f.engine.execute(task(sessionId, 'snapshot'));
    assert.equal(observed.state, 'needs_user');
    assert.equal(observed.reason, 'checkout_navigation_blocked');
    assert.equal(f.state.payments, 0);
  });
});

test('actual browser rejects changed live controls and unreviewed write side effects', live, async t => {
  const p = profile(); p.startUrl = origin + '/checkout';
  const f = await liveBrowser(t, [p]), sessionId = randomUUID();
  let result = await f.engine.execute(task(sessionId, 'open', {merchantId: p.id, url: p.startUrl, profileBinding: checkoutProfileBinding(p)}));
  const page = f.contexts[0].pages()[0], request = action(result, 'Guest name', 'SHOULD NOT BE FILLED');
  await page.locator('#guest').evaluate(node => {node.type = 'password';});
  result = await f.engine.execute(request);
  assert.equal(result.reason, 'checkout_stale_snapshot');
  assert.equal(await page.locator('#guest').inputValue(), '');
  await page.evaluate(async () => {
    await Promise.allSettled([
      fetch('/pay', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({operation: 'purchase'})}),
      fetch('/prepare', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({operation: 'purchase', name: 'x', room: 'standard'})}),
      fetch('https://127.0.0.1/private'),
    ]);
  });
  assert.equal(f.state.payments, 0); assert.equal(f.state.prepared.length, 0);
  assert.ok(f.state.seen.every(row => row.path === '/checkout'), 'unreviewed/final/private requests never reached HTTPS broker');
});
