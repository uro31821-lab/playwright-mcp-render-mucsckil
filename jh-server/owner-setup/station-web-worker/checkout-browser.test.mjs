import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {existsSync, mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import test from 'node:test';
import {createCheckoutBrowser, validateCheckoutProfile} from './checkout-browser.mjs';
import * as checkoutContract from '../station-checkout/contract.mjs';
import {normalizeCheckoutResult} from '../station-checkout/contract.mjs';
import {checkoutProfileBinding} from '../station-checkout/capabilities.mjs';
import {openStationQueue} from '../station-web/queue.mjs';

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
const directory = t => {const path = realpathSync(mkdtempSync(join(tmpdir(), 'jh-checkout-'))); t.after(() => rmSync(path, {recursive: true, force: true})); return path;};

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

function fixture({authenticationResponse = {}} = {}) {
  const state = {seen: [], prepared: [], payments: 0, authenticated: 0};
  const shell = (title, body) => '<!doctype html><meta charset="utf-8"><title>' + title + '</title><h1>' + title + '</h1>' + body;
  const html = path => {
    if (path === '/') return shell('Synthetic search', '<label>Destination <input id="query"></label><button id="search">Search</button>' +
      '<script>search.onclick=()=>location.href="/results?q="+encodeURIComponent(query.value)</script>');
    if (path.startsWith('/results?')) return shell('Synthetic results', '<a id="choose" href="/checkout">Select room</a>');
    if (path.startsWith('/products/synthetic-001?')) return shell('Synthetic selected product',
      '<p id="selected-product">SYNTHETIC-001</p><a id="product-details" href="/checkout">Configure selected product</a>');
    if (path === '/checkout') return shell('Synthetic details', '<label>Guest name <input id="guest" autocomplete="name" aria-label="Guest name"></label>' +
      '<label>Room type <select id="room" aria-label="Room type"><option value="standard">Standard</option><option value="superior">Superior</option></select></label>' +
      '<button id="review">Review details</button><script>review.onclick=async()=>{' +
      'await fetch("/prepare",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({operation:"preview",name:guest.value,room:room.value})});location.href="/review"}</script>');
    if (path === '/review') return shell('Synthetic review', '<p id="merchant">Synthetic Merchant</p><p id="purpose">One night accommodation</p>' +
      '<p id="amount">240,000원</p><p id="currency">KRW</p><p id="selected">' + (state.prepared.at(-1)?.room ?? 'standard') + '</p>' +
      '<button id="pay">Pay now</button><div id="receipt"></div><script>pay.onclick=async()=>{' +
      'const r=await fetch("/pay",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({operation:"purchase"})});' +
      'receipt.textContent=(await r.json()).status}</script>');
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
      assert.equal(options.hostname, 'merchant.example'); assert.equal(options.rejectUnauthorized, true);
      let responseBody, status = 200, headers = {'content-type': 'text/html; charset=utf-8'};
      if (options.path === '/prepare' && options.method === 'POST') {state.prepared.push(JSON.parse(body)); responseBody = '{}'; headers['content-type'] = 'application/json';}
      else if (options.path === '/pay' && options.method === 'POST') {state.payments++; responseBody = '{"status":"SYNTHETIC_PAID"}'; headers['content-type'] = 'application/json';}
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
async function liveBrowser(t, profiles = [profile()], fixtureOptions = {}) {
  const {chromium: realChromium} = await import('playwright');
  const contexts = [], launched = [], f = fixture(fixtureOptions);
  const chromium = {launchPersistentContext: async (path, options) => {
    launched.push({path, options});
    const actual = {...options, headless: true}; // CI has no interactive desktop; production default is checked below.
    if (process.env.CHROME_BIN) {actual.executablePath = process.env.CHROME_BIN; delete actual.channel;}
    const context = await realChromium.launchPersistentContext(path, actual); contexts.push(context); return context;
  }};
  const engine = createCheckoutBrowser({chromium, userDataRoot: directory(t), profiles, request: f.request,
    lookup: async () => [{address: '142.250.1.10', family: 4}]});
  t.after(() => engine.close());
  return {engine, contexts, launched, ...f};
}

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
