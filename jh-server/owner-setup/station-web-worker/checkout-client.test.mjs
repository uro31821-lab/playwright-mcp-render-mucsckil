import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ADAPTER, taskDigest, normalizeReceipt} from '../station-checkout/contract.mjs';
import {taskDigest as publicDigest} from '../station-web/contract.mjs';
import {openOutbox, privateDirectory, reserve, localSettings, credential, openSetupJournal} from './local.mjs';
import {runCheckoutOne, recoverCheckoutOutbox, validatedCheckoutClaim, validateCheckoutHeartbeat,
  createCheckoutClient, fairStationPoll} from './checkout-client.mjs';
import {main, transport} from './worker.mjs';
import {INSTALLATION_TASK} from './setup-client.mjs';

function fixture(t) {
  const state = mkdtempSync(join(tmpdir(), 'jh-checkout-client-'));
  const dir = join(state, 'station-checkout'); privateDirectory(dir);
  const settings = {stateDirectory: state, dir, stationOrigin: 'https://station.example.test',
    worker: {workerId: randomUUID(), hostname: 'SYNTHETIC-CHECKOUT-PC', adapter: ADAPTER}};
  const token = 'S'.repeat(43), now = 1900000000000;
  const task = {kind: 'checkout', operation: 'open', sessionId: randomUUID(), actionId: randomUUID(),
    merchantId: 'synthetic-profile', url: 'https://www.example.com/checkout'};
  const job = {status: 'claimed', jobId: randomUUID(), lease: 'b'.repeat(64), task, taskDigest: taskDigest(task),
    worker: settings.worker, claimedAt: now - 100, expiresAt: now + 119900};
  const outbox = openOutbox(settings, token, {namespace: 'checkout'});
  const output = {sessionId: task.sessionId, actionId: task.actionId, state: 'ready', revision: 1,
    merchantId: task.merchantId, url: task.url, title: 'Synthetic checkout observation', controls: []};
  t.after(() => {outbox.close(); rmSync(state, {recursive: true, force: true});});
  return {state, settings, token, now, task, job, outbox, output};
}
const ack = body => ({status: body.outcome, jobId: body.jobId, taskDigest: body.taskDigest});
const metadata = job => ({jobId: job.jobId, lease: job.lease, taskDigest: job.taskDigest, worker: job.worker, expiresAt: job.expiresAt});

test('forged task, adapter, machine and inverted/expired leases never reach the browser', async t => {
  const f = fixture(t); let executions = 0;
  assert.deepEqual(validatedCheckoutClaim(f.job, f.settings, f.now), f.job);
  for (const change of [{taskDigest: 'a'.repeat(64)}, {task: {...f.task, script: 'arbitrary code'}},
    {worker: {...f.job.worker, adapter: 'playwright-public-web-v1'}}, {worker: {...f.job.worker, workerId: randomUUID()}},
    {worker: {...f.job.worker, hostname: 'OTHER-PC'}}, {expiresAt: f.now},
    {claimedAt: f.now + 10000, expiresAt: f.now + 5000}, {lease: 'invalid'}]) {
    await assert.rejects(runCheckoutOne({...f, clock: () => f.now,
      post: async () => ({...f.job, ...change}), run: async () => {executions++;}}), /invalid_job/);
  }
  assert.equal(executions, 0); assert.deepEqual(f.outbox.list(), []);
  assert.throws(() => validateCheckoutHeartbeat({status: 'ready', worker: {...f.job.worker, adapter: 'shell'}, lastSeenAt: f.now}, f.job.worker));
});

test('receipt loss and process reopen resend the exact encrypted receipt without rerunning an action', async t => {
  const f = fixture(t); let executions = 0, claims = 0, first;
  await assert.rejects(runCheckoutOne({...f, clock: () => f.now, run: async () => {
    executions++;
    assert.equal(f.outbox.read(f.job.jobId).phase, 'reserved');
    return f.output;
  }, post: async body => {
    if (body.operation === 'claim') {claims++; return f.job;}
    first = JSON.stringify(body);
    assert.deepEqual(f.outbox.read(body.jobId).receipt, body);
    throw Error('worker_response_unavailable');
  }}), /worker_response_unavailable/);
  const bytes = readFileSync(join(f.settings.dir, 'outbox', f.job.jobId + '.local'));
  for (const value of [f.job.lease, f.output.title, f.output.url]) assert.equal(bytes.includes(Buffer.from(value)), false);
  const reopened = openOutbox(f.settings, f.token, {namespace: 'checkout'});
  try {
    const recovered = await runCheckoutOne({...f, outbox: reopened, clock: () => f.now, run: async () => {executions++;},
      post: async body => {assert.equal(JSON.stringify(body), first); return ack(body);}});
    assert.equal(recovered.status, 'receipts_recovered');
    assert.equal(recovered.results[0].status, 'completed');
    assert.equal(executions, 1); assert.equal(claims, 1); assert.deepEqual(reopened.list(), []);
  } finally {reopened.close();}
});

test('an interrupted reservation and a repeated assignment are unknown and never dispatched again', async t => {
  const f = fixture(t); reserve(f.settings.dir, f.job.jobId);
  f.outbox.save({version: 1, jobId: f.job.jobId, phase: 'reserved', claim: metadata(f.job)});
  let executions = 0;
  const recovered = await runCheckoutOne({...f, clock: () => f.now, run: async () => {executions++;}, post: async body => {
    assert.equal(body.operation, 'complete'); assert.equal(body.outcome, 'outcome_unknown');
    assert.equal(body.reason, 'execution_interrupted'); return ack(body);
  }});
  assert.equal(recovered.status, 'receipts_recovered');
  const duplicate = await runCheckoutOne({...f, clock: () => f.now, run: async () => {executions++;},
    post: async body => body.operation === 'claim' ? f.job : ack(body)});
  assert.equal(duplicate.status, 'outcome_unknown');
  assert.equal(duplicate.reason, 'checkout_action_already_used'); assert.equal(executions, 0);
});

test('unverified output becomes unknown while verified authentication snapshots remain in the receipt', async t => {
  for (const change of [{sessionId: randomUUID()}, {actionId: randomUUID()}, {merchantId: 'another'}, {cookies: []}]) {
    const f = fixture(t); let receipt;
    const done = await runCheckoutOne({...f, clock: () => f.now, run: async () => ({...f.output, ...change}),
      post: async body => body.operation === 'claim' ? f.job : (receipt = body, ack(body))});
    assert.equal(done.status, 'outcome_unknown'); assert.equal(receipt.reason, 'checkout_result_unverified');
    assert.equal(Object.hasOwn(receipt, 'result'), false);
  }
  const f = fixture(t); let receipt;
  const authentication = {...f.output, state: 'needs_user', reason: 'checkout_authentication_required',
    handoff: {surface: 'hospital_pc_window', reason: 'authentication'}};
  const done = await runCheckoutOne({...f, clock: () => f.now, run: async () => authentication,
    post: async body => body.operation === 'claim' ? f.job : (receipt = body, ack(body))});
  assert.equal(done.status, 'needs_user'); assert.ok(normalizeReceipt(receipt));
  assert.deepEqual(receipt.result, {...authentication, execution: {...f.settings.worker, startedAt: f.now, finishedAt: f.now}});
});

test('conflicting or unrelated acknowledgements retain the original receipt; bound expiry settles it', async t => {
  for (const rejection of [{status: 'receipt_conflict'}, {status: 'evidence_unverified'},
    {status: 'completed', jobId: randomUUID(), taskDigest: 'a'.repeat(64)}]) {
    const f = fixture(t); let executions = 0;
    await assert.rejects(runCheckoutOne({...f, clock: () => f.now, run: async () => {executions++; return f.output;},
      post: async body => body.operation === 'claim' ? f.job : rejection}),
    /receipt_conflict|receipt_evidence_unverified|completion_unconfirmed/);
    assert.equal(executions, 1); assert.equal(f.outbox.list().length, 1);
    const recovered = await recoverCheckoutOutbox({outbox: f.outbox, post: async body =>
      ({status: 'result_expired', jobId: body.jobId, taskDigest: body.taskDigest})});
    assert.equal(recovered[0].status, 'result_expired'); assert.deepEqual(f.outbox.list(), []);
  }
});

test('checkout outbox KDF is separate even with the same origin, worker, token and directory', t => {
  const f = fixture(t);
  f.outbox.save({version: 1, jobId: f.job.jobId, phase: 'reserved', claim: metadata(f.job)});
  const wrongNamespace = openOutbox(f.settings, f.token, {namespace: 'public'});
  try {assert.throws(() => wrongNamespace.read(f.job.jobId), /outbox_unavailable/);}
  finally {wrongNamespace.close();}
  assert.equal(f.outbox.read(f.job.jobId).phase, 'reserved');
  const file = join(f.settings.dir, 'outbox', f.job.jobId + '.local'), bytes = readFileSync(file);
  bytes[15] ^= 1; writeFileSync(file, bytes);
  let posted = 0;
  return assert.rejects(recoverCheckoutOutbox({outbox: f.outbox, post: async () => {posted++;}}), /outbox_unavailable/)
    .then(() => assert.equal(posted, 0));
});

test('client uses the existing worker credential with a private headed checkout directory', async t => {
  const f = fixture(t), original = {...f.settings, dir: join(f.state, 'public'), worker: {...f.settings.worker, adapter: 'playwright-public-web-v1'}};
  let factories = 0, seen, closes = 0;
  const client = createCheckoutClient({settings: original, token: f.token, chromium: {},
    post: async body => body.operation === 'claim' ? f.job : body.operation === 'heartbeat'
      ? {status: 'ready', worker: f.settings.worker, lastSeenAt: f.now} : ack(body),
    browserFactory: options => {factories++; seen = options; return {execute: async () => f.output, close: async () => {closes++;}};}});
  await client.heartbeat({version: 1, phase: 'idle', reason: null, consecutiveFailures: 0, observedAt: f.now});
  assert.equal(factories, 0);
  await client.poll({clock: () => f.now});
  assert.equal(factories, 1); assert.equal(seen.settings.headless, false);
  assert.equal(seen.settings.worker.workerId, original.worker.workerId);
  assert.equal(seen.userDataRoot, join(f.state, 'station-checkout', 'browser'));
  assert.equal(original.worker.adapter, 'playwright-public-web-v1');
  await client.close(); assert.equal(closes, 1);
});

test('fair polling alternates busy queues and immediately checks the other queue when the first is idle', async () => {
  const order = [];
  const poll = fairStationPoll(async () => {order.push('public'); return {status: 'completed'};},
    async () => {order.push('checkout'); return {status: 'completed'};});
  for (let i = 0; i < 6; i++) await poll({});
  assert.deepEqual(order, ['checkout', 'public', 'checkout', 'public', 'checkout', 'public']);
  order.length = 0;
  const idle = fairStationPoll(async () => {order.push('public'); return {status: 'completed'};},
    async () => {order.push('checkout'); return {status: 'idle'};});
  assert.equal((await idle({})).status, 'completed');
  assert.deepEqual(order, ['checkout', 'public']);
});

function mainFixture(t) {
  const state = mkdtempSync(join(tmpdir(), 'jh-dual-main-')), file = join(state, 'settings.json');
  const playwrightRoot = fileURLToPath(new URL('../../../', import.meta.url));
  writeFileSync(file, JSON.stringify({stateDirectory: state, stationOrigin: 'https://station.example.test',
    playwrightRoot, browserChannel: process.platform === 'win32' ? 'msedge' : 'chrome'}));
  const settings = localSettings(file), token = credential(settings, true);
  t.after(() => rmSync(state, {recursive: true, force: true}));
  t.mock.method(console, 'log', () => {});
  return {state, file, settings, token};
}
const jsonResponse = body => new Response(JSON.stringify(body), {headers: {'content-type': 'application/json'}});

test('actual dual main waits for both adapter heartbeats before either queue can be claimed', {timeout: 10000}, async t => {
  const f = mainFixture(t), entered = Promise.withResolvers(), release = Promise.withResolvers();
  const seen = []; let firstCheckout = true;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const path = new URL(url).pathname, body = JSON.parse(options.body);
    seen.push({path, operation: body.operation, worker: body.worker});
    assert.equal(options.headers.Authorization, 'Bearer ' + f.token);
    if (body.operation === 'heartbeat') {
      if (path === '/station/checkout/worker' && firstCheckout) {firstCheckout = false; entered.resolve(); await release.promise;}
      return jsonResponse({status: 'ready', worker: body.worker, lastSeenAt: Date.now()});
    }
    return jsonResponse({status: 'idle'});
  });
  const running = main('--once', f.file);
  await entered.promise;
  assert.equal(seen.some(row => row.operation === 'claim'), false);
  assert.deepEqual(seen.map(row => row.worker.adapter), ['playwright-public-web-v1', ADAPTER]);
  release.resolve();
  assert.equal((await running).status, 'idle');
  const claims = seen.filter(row => row.operation === 'claim');
  assert.deepEqual(claims.map(row => row.path), ['/station/checkout/worker', '/station/web/worker']);
  assert.equal(existsSync(join(f.state, 'station-checkout', 'browser')), false);
});

test('checkout authentication rejection at dual startup prevents both queue claims', {timeout: 10000}, async t => {
  const f = mainFixture(t); let claims = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const path = new URL(url).pathname, body = JSON.parse(options.body);
    if (body.operation === 'claim') claims++;
    if (path === '/station/checkout/worker') return new Response('', {status: 401});
    return jsonResponse({status: 'ready', worker: body.worker, lastSeenAt: Date.now()});
  });
  await assert.rejects(main('--once', f.file), /server_unauthorized/);
  assert.equal(claims, 0);
});

test('actual setup keeps its existing public verification path and never initializes checkout', {timeout: 10000}, async t => {
  const f = mainFixture(t), now = Date.now(), jobId = randomUUID(), taskDigest = publicDigest(INSTALLATION_TASK);
  const result = {pages: [{requestedUrl: INSTALLATION_TASK.urls[0], url: INSTALLATION_TASK.urls[0],
    title: 'Synthetic retained verification', text: 'Synthetic fixture; no real PC or merchant was contacted.',
    capturedAt: now, links: []}], execution: {...f.settings.worker, startedAt: now, finishedAt: now}};
  const journal = openSetupJournal(f.settings, f.token);
  journal.save({version: 1, verification: {requestId: 'synthetic_retained_verification_01', jobId, taskDigest,
    claimedAt: now - 100, expiresAt: now + 119900, completedAt: now, result}});
  journal.close();
  const paths = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const path = new URL(url).pathname, body = JSON.parse(options.body); paths.push(path);
    assert.equal(body.worker?.adapter, 'playwright-public-web-v1');
    if (path === '/station/web/setup') return jsonResponse({status: 'registered', worker: f.settings.worker});
    if (path === '/station/web/worker') return jsonResponse({status: 'ready', worker: f.settings.worker});
    assert.equal(path, '/station/web/verify');
    return jsonResponse({status: 'completed', jobId, taskDigest, worker: f.settings.worker, ...(body.operation === 'status' ? {result} : {})});
  });
  assert.equal((await main('--setup', f.file)).status, 'setup_complete');
  assert.equal(paths.some(path => path.includes('checkout')), false);
  assert.equal(existsSync(join(f.state, 'station-checkout')), false);
  assert.equal(credential(f.settings), f.token);
});

test('checkout transport keeps the same origin and rejects arbitrary endpoint overrides', async t => {
  const f = fixture(t); let observed;
  const post = transport(f.settings, f.token, async (url, options) => {
    observed = {url, options}; return jsonResponse({status: 'idle'});
  }, {workerPath: '/station/checkout/worker'});
  await post({operation: 'claim', worker: f.settings.worker});
  assert.equal(observed.url, f.settings.stationOrigin + '/station/checkout/worker');
  assert.equal(observed.options.credentials, 'omit'); assert.equal(observed.options.redirect, 'error');
  assert.throws(() => transport(f.settings, f.token, fetch, {workerPath: '/admin'}), /invalid_settings/);
});
