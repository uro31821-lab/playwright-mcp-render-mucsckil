import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {ADAPTER, taskDigest, normalizeReceipt} from '../station-checkout/contract.mjs';
import {checkoutCapabilitiesFromProfiles, checkoutProfileBinding, normalizeCheckoutCapabilities} from '../station-checkout/capabilities.mjs';
import {taskDigest as publicDigest} from '../station-web/contract.mjs';
import {openOutbox, privateDirectory, reserve, localSettings, credential, openSetupJournal} from './local.mjs';
import {runCheckoutOne, recoverCheckoutOutbox, validatedCheckoutClaim, validateCheckoutHeartbeat,
  createCheckoutClient, fairStationPoll} from './checkout-client.mjs';
import {main, loadPlaywright, transport} from './worker.mjs';
import {INSTALLATION_TASK} from './setup-client.mjs';
import {validateBundledRuntime} from './managed-runtime.mjs';
import {REQUIRED_PAYLOAD} from './install.mjs';
import {UPGRADE_REQUIRED_FILES} from './upgrade-station.mjs';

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
  const boundTask = {...f.task, profileBinding: {reviewRevision: 'synthetic-v1', profileDigest: 'a'.repeat(64)}};
  const boundJob = {...f.job, task: boundTask, taskDigest: taskDigest(boundTask)};
  assert.deepEqual(validatedCheckoutClaim(boundJob, f.settings, f.now), boundJob);
  assert.throws(() => validatedCheckoutClaim({...boundJob, task: {...boundTask,
    profileBinding: {...boundTask.profileBinding, profileDigest: 'b'.repeat(64)}}}, f.settings, f.now), /invalid_job/);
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

test('receipt loss and process reopen retain a bound task digest even after the selected profile changes', async t => {
  const f = fixture(t); let executions = 0, claims = 0, first;
  f.task.profileBinding = {reviewRevision: 'synthetic-v1', profileDigest: 'a'.repeat(64)};
  f.job.taskDigest = taskDigest(f.task); const originalDigest = f.job.taskDigest;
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
  f.task.profileBinding = {reviewRevision: 'synthetic-v2', profileDigest: 'b'.repeat(64)};
  f.job.taskDigest = taskDigest(f.task); assert.notEqual(f.job.taskDigest, originalDigest);
  const reopened = openOutbox(f.settings, f.token, {namespace: 'checkout'});
  try {
    const recovered = await runCheckoutOne({...f, outbox: reopened, clock: () => f.now, run: async () => {executions++;},
      post: async body => {assert.equal(JSON.stringify(body), first); return ack(body);}});
    assert.equal(recovered.status, 'receipts_recovered');
    assert.equal(recovered.results[0].status, 'completed');
    assert.equal(JSON.parse(first).taskDigest, originalDigest);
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
  let factories = 0, seen, heartbeat, closes = 0;
  const client = createCheckoutClient({settings: original, token: f.token, chromium: {},
    post: async body => body.operation === 'claim' ? f.job : body.operation === 'heartbeat'
      ? (heartbeat = body, {status: 'ready', worker: f.settings.worker, lastSeenAt: f.now}) : ack(body),
    browserFactory: options => {factories++; seen = options; return {execute: async () => f.output, close: async () => {closes++;}};}});
  await client.heartbeat({version: 1, phase: 'idle', reason: null, consecutiveFailures: 0, observedAt: f.now});
  assert.deepEqual(heartbeat.capabilities, {version: 2, profiles: []});
  assert.equal(factories, 0);
  await client.poll({clock: () => f.now});
  assert.equal(factories, 1); assert.equal(seen.settings.headless, false);
  assert.equal(seen.settings.worker.workerId, original.worker.workerId);
  assert.equal(seen.userDataRoot, join(f.state, 'station-checkout', 'browser'));
  assert.equal(original.worker.adapter, 'playwright-public-web-v1');
  await client.close(); assert.equal(closes, 1);
});

test('phone handling reuses only an existing checkout browser and bypasses its durable job outbox', async t => {
  const f = fixture(t), stop = new AbortController(), secret = 'SYNTHETIC_PRIVATE_PHONE_INPUT';
  const command = {protocol: 1, commandId: randomUUID(), channelId: 'a'.repeat(64), sessionId: f.task.sessionId,
    revision: 1, profileBinding: {reviewRevision: 'synthetic-v1', profileDigest: 'b'.repeat(64)}, mode: 'authentication',
    expiresAt: f.now + 20000, channelExpiresAt: f.now + 60000,
    action: {kind: 'text', frameId: 'c'.repeat(64), text: secret}};
  const frame = {status: 'frame', frame: {frameId: 'd'.repeat(64), mimeType: 'image/jpeg', data: '/9j/2Q==',
    width: 640, height: 480, capturedAt: f.now}};
  let factories = 0, humanCalls = 0, closed = 0;
  const client = createCheckoutClient({settings: f.settings, token: f.token, chromium: {},
    post: async body => body.operation === 'claim' ? f.job : ack(body),
    browserFactory: () => {
      factories++;
      return {execute: async () => f.output, human: async (value, options) => {
        humanCalls++; assert.equal(value, command); assert.equal(options.signal, stop.signal); return frame;
      }, close: async () => {closed++;}};
    }});
  t.after(() => client.close());
  assert.deepEqual(await client.human(command, {signal: stop.signal}), {status: 'unavailable', reason: 'phone_unavailable'});
  assert.equal(factories, 0); assert.equal(humanCalls, 0);
  await client.poll({clock: () => f.now}); assert.equal(factories, 1);
  assert.equal(await client.human(command, {signal: stop.signal}), frame);
  assert.deepEqual(f.outbox.list(), []); assert.equal(humanCalls, 1); assert.equal(factories, 1);
  await client.close(); await client.close(); assert.equal(closed, 1);
  assert.deepEqual(await client.human(command), {status: 'unavailable', reason: 'phone_unavailable'});
  assert.equal(humanCalls, 1);
});

test('client advertises and executes the same revalidated profile snapshot despite caller or transport mutation', async t => {
  const f = fixture(t), profiles = [{...syntheticProfile(), id: f.task.merchantId}];
  const verified = structuredClone(profiles), expected = checkoutCapabilitiesFromProfiles(verified), heartbeats = [];
  f.task.profileBinding = checkoutProfileBinding(verified[0]); f.task.url = verified[0].startUrl;
  f.job.taskDigest = taskDigest(f.task); f.output.url = f.task.url;
  let browserProfiles;
  const client = createCheckoutClient({settings: f.settings, token: f.token, chromium: {}, profiles,
    post: async body => {
      if (body.operation === 'heartbeat') {
        heartbeats.push(structuredClone(body.capabilities));
        body.capabilities.profiles[0].entryDigests[0] = 'f'.repeat(64);
        body.capabilities.profiles[0].profileDigest = 'f'.repeat(64);
        return {status: 'ready', worker: f.settings.worker, lastSeenAt: f.now};
      }
      assert.equal(Object.hasOwn(body, 'capabilities'), false);
      return body.operation === 'claim' ? f.job : ack(body);
    },
    browserFactory: options => {
      browserProfiles = options.profiles;
      return {execute: async task => {
        assert.deepEqual(task.profileBinding, checkoutProfileBinding(browserProfiles[0])); return f.output;
      }, close: async () => {}};
    }});
  t.after(() => client.close());
  profiles[0].reviewed = false; profiles[0].startUrl = 'https://unreviewed.example/'; profiles.push(syntheticProfile());
  const health = {version: 1, phase: 'idle', reason: null, consecutiveFailures: 0, observedAt: f.now};
  await client.heartbeat(health); await client.heartbeat(health);
  assert.deepEqual(heartbeats, [expected, expected]);
  assert.equal(JSON.stringify(heartbeats).includes('merchant.example'), false);
  assert.equal((await client.poll({clock: () => f.now})).status, 'completed');
  assert.deepEqual(browserProfiles, verified);
  assert.notEqual(browserProfiles[0], profiles[0]);
});

test('invalid or ambiguous local profiles cannot be advertised or reach the browser factory', t => {
  const f = fixture(t);
  for (const profiles of [null, [{}], [{...syntheticProfile(), reviewed: false}],
    [syntheticProfile(), syntheticProfile()], [{...syntheticProfile(), startUrl: 'https://MERCHANT.example/'}]]) {
    assert.throws(() => createCheckoutClient({settings: f.settings, token: f.token, chromium: {}, profiles,
      post: async () => assert.fail('invalid profiles must not be advertised'),
      browserFactory: () => assert.fail('invalid profiles must not execute')}), /checkout_profile_review_required/);
  }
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
  const bundleRoot = process.env.JH_STATION_BUNDLED_TEST_ROOT;
  const playwrightRoot = bundleRoot ? validateBundledRuntime(bundleRoot).runtimeRoot :
    fileURLToPath(new URL('../../../', import.meta.url));
  writeFileSync(file, JSON.stringify({stateDirectory: state, stationOrigin: 'https://station.example.test',
    playwrightRoot, browserChannel: process.platform === 'win32' ? 'msedge' : 'chrome'}));
  const settings = localSettings(file), token = credential(settings, true);
  t.after(() => rmSync(state, {recursive: true, force: true}));
  t.mock.method(console, 'log', () => {});
  return {state, file, settings, token};
}
const jsonResponse = body => new Response(JSON.stringify(body), {headers: {'content-type': 'application/json'}});

async function deployedFixture(t, profileContents) {
  const f = mainFixture(t), root = join(f.state, 'synthetic-deployment');
  const source = fileURLToPath(new URL('../', import.meta.url));
  for (const relative of REQUIRED_PAYLOAD) {
    const destination = join(root, relative);
    mkdirSync(dirname(destination), {recursive: true});
    copyFileSync(join(source, relative), destination);
  }
  const file = join(root, 'station-web-worker', 'checkout-profiles.json');
  if (profileContents === null) rmSync(file);
  else if (profileContents !== undefined) writeFileSync(file, profileContents);
  const worker = await import(pathToFileURL(join(root, 'station-web-worker', 'worker.mjs')).href);
  return {...f, deployedMain: worker.main, safeReason: worker.safeReason};
}

const syntheticProfile = () => ({version: 1, id: 'synthetic-main-merchant', reviewed: true,
  reviewRevision: 'test-only-reviewed-profile-v1', startUrl: 'https://merchant.example/',
  pages: [{id: 'start', origin: 'https://merchant.example', path: '/', query: {}, phase: 'prepare',
    identity: {target: {selector: 'h1'}, text: 'Synthetic deployment fixture'}, controls: []}],
  network: [{id: 'start', origin: 'https://merchant.example', path: '/', method: 'GET', resourceTypes: ['document'], mode: 'read', query: {}}]});

test('production deployment has no configured merchant and both delivery manifests include profiles and capability code', async t => {
  for (const relative of ['station-web-worker/checkout-profiles.json', 'station-checkout/capabilities.mjs']) {
    assert(REQUIRED_PAYLOAD.includes(relative));
    assert(UPGRADE_REQUIRED_FILES.includes(relative));
  }
  assert.deepEqual(JSON.parse(readFileSync(new URL('./checkout-profiles.json', import.meta.url), 'utf8')), []);
  const f = mainFixture(t);
  t.mock.method(globalThis, 'fetch', async () => assert.fail('local check must not contact a service'));
  const result = await main('--check', f.file);
  assert.deepEqual(result.checkoutProfiles, {status: 'not_configured', merchantIds: []});
  assert.equal(result.browserExecution, 'NOT_RUN'); assert.equal(result.serverConnection, 'NOT_RUN');
});

test('missing, malformed and unreviewed deployed profiles fail before either queue or browser can start', async t => {
  t.mock.method(globalThis, 'fetch', async () => assert.fail('invalid deployment must fail before network work'));
  for (const [contents, reason] of [[null, 'checkout_profiles_missing'], ['{', 'checkout_profile_review_required'],
    [JSON.stringify([{...syntheticProfile(), reviewed: false}]), 'checkout_profile_review_required']]) {
    const f = await deployedFixture(t, contents);
    for (const command of ['--check', '--once']) {
      await assert.rejects(f.deployedMain(command, f.file), error => {
        assert.equal(error.message, reason); assert.equal(f.safeReason(error), reason); return true;
      });
    }
    assert.equal(existsSync(join(f.state, 'station-checkout')), false);
  }
});

test('actual main loads a deployed merchant profile and the checkout engine enforces its reviewed start URL', async t => {
  const profile = syntheticProfile(), query = {variant: {required: true, literal: 'black'}};
  profile.entryUrls = ['https://merchant.example/products/selected?variant=black'];
  profile.pages.push({...structuredClone(profile.pages[0]), id: 'product', path: '/products/selected', query});
  profile.network.push({...structuredClone(profile.network[0]), id: 'product', path: '/products/selected', query});
  const expectedCapabilities = checkoutCapabilitiesFromProfiles([profile]);
  const f = await deployedFixture(t, JSON.stringify([profile]));
  const check = await f.deployedMain('--check', f.file);
  assert.deepEqual(check.checkoutProfiles, {status: 'configured', merchantIds: [profile.id]});
  t.mock.method(loadPlaywright(f.settings), 'launchPersistentContext', async () => assert.fail('unreviewed URL must not launch Chromium'));
  const task = {kind: 'checkout', operation: 'open', sessionId: randomUUID(), actionId: randomUUID(),
    merchantId: profile.id, url: 'https://merchant.example/not-reviewed', profileBinding: checkoutProfileBinding(profile)};
  const worker = {...f.settings.worker, adapter: ADAPTER}, now = Date.now();
  const job = {status: 'claimed', jobId: randomUUID(), lease: 'c'.repeat(64), task, taskDigest: taskDigest(task), worker,
    claimedAt: now - 100, expiresAt: now + 119000};
  let receipt, claims = 0; const capabilities = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(new URL(url).origin, f.settings.stationOrigin);
    const path = new URL(url).pathname, body = JSON.parse(options.body);
    if (body.operation === 'heartbeat') {
      if (path === '/station/checkout/worker') {
        assert.deepEqual(body.capabilities, expectedCapabilities);
        assert.ok(normalizeCheckoutCapabilities(body.capabilities));
        capabilities.push(body.capabilities);
        assert.equal(JSON.stringify(body.capabilities).includes('merchant.example'), false);
      } else assert.equal(Object.hasOwn(body, 'capabilities'), false);
      return jsonResponse({status: 'ready', worker: body.worker, lastSeenAt: Date.now()});
    }
    assert.equal(path, '/station/checkout/worker');
    if (body.operation === 'claim') {claims++; return jsonResponse(job);}
    assert.equal(body.operation, 'complete'); receipt = body; return jsonResponse(ack(body));
  });
  const result = await f.deployedMain('--once', f.file);
  assert.ok(capabilities.length > 0, 'actual deployed main advertises its two exact entries without exporting URLs');
  assert.equal(capabilities[0].profiles[0].entryDigests.length, 2);
  assert.equal(claims, 1); assert.equal(result.status, 'needs_user'); assert.ok(normalizeReceipt(receipt));
  assert.equal(receipt.result.merchantId, profile.id);
  assert.equal(receipt.result.reason, 'checkout_navigation_blocked',
    'the real engine found the deployed profile; an omitted profile would report checkout_profile_review_required');
  assert.equal(receipt.result.revision, 0); assert.deepEqual(receipt.result.controls, []);
});

test('actual dual main waits for both adapter heartbeats before either queue can be claimed', {timeout: 10000}, async t => {
  const f = mainFixture(t), entered = Promise.withResolvers(), release = Promise.withResolvers();
  const seen = []; let firstCheckout = true;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const path = new URL(url).pathname, body = JSON.parse(options.body);
    seen.push({path, operation: body.operation, worker: body.worker,
      ...(Object.hasOwn(body, 'capabilities') ? {capabilities: body.capabilities} : {})});
    assert.equal(options.headers.Authorization, 'Bearer ' + f.token);
    if (body.operation === 'heartbeat') {
      if (path === '/station/checkout/worker') assert.deepEqual(body.capabilities, {version: 2, profiles: []});
      else assert.equal(Object.hasOwn(body, 'capabilities'), false);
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
  assert.ok(seen.filter(row => row.path === '/station/web/worker' || row.operation !== 'heartbeat')
    .every(row => !Object.hasOwn(row, 'capabilities')));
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

test('actual watch starts phone polling after both heartbeats and legacy phone rejection leaves both queues available', {timeout: 10000}, async t => {
  for (const status of [401, 404]) {
    const f = mainFixture(t), stop = new AbortController(), seen = []; let phonePolls = 0;
    t.mock.method(loadPlaywright(f.settings), 'launchPersistentContext', async () => assert.fail('idle phone polling must not launch a browser'));
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      const path = new URL(url).pathname, body = JSON.parse(options.body); seen.push({path, body});
      assert.equal(options.headers.Authorization, 'Bearer ' + f.token);
      if (path === '/station/phone/worker') {
        assert.equal(body.operation, 'poll'); assert.equal(body.protocol, 1); assert.equal(body.worker.adapter, ADAPTER);
        assert.equal(Object.hasOwn(body, 'capabilities'), false);
        assert.deepEqual(seen.slice(0, 2).map(item => [item.path, item.body.operation]),
          [['/station/web/worker', 'heartbeat'], ['/station/checkout/worker', 'heartbeat']]);
        phonePolls++; return new Response('PRIVATE_LEGACY_SERVER_DETAIL', {status});
      }
      if (body.operation === 'heartbeat') return jsonResponse({status: 'ready', worker: body.worker, lastSeenAt: Date.now()});
      assert.equal(body.operation, 'claim');
      if (path === '/station/web/worker') stop.abort();
      return jsonResponse({status: 'idle'});
    });
    assert.deepEqual(await main('--watch', f.file, {signal: stop.signal}), {status: 'stopped'});
    assert.equal(phonePolls, 1);
    assert.deepEqual(seen.filter(item => item.body.operation === 'claim').map(item => item.path),
      ['/station/checkout/worker', '/station/web/worker']);
    const health = JSON.parse(readFileSync(join(f.settings.dir, 'receiver-health.local'), 'utf8'));
    assert.equal(health.phase, 'stopping'); assert.equal(health.reason, null);
    assert.equal(existsSync(join(f.state, 'station-checkout', 'browser')), false);
  }
});

test('actual watch declines a phone command before a checkout context exists without logging or storing its input', {timeout: 10000}, async t => {
  const f = mainFixture(t), stop = new AbortController(), completed = Promise.withResolvers(), logs = [];
  const secret = 'SYNTHETIC_PRIVATE_PHONE_INPUT', now = Date.now(), id = randomUUID(); let receipt, polls = 0;
  t.mock.method(console, 'log', value => logs.push(value));
  t.mock.method(loadPlaywright(f.settings), 'launchPersistentContext', async () => assert.fail('phone command must not launch a checkout context'));
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const path = new URL(url).pathname, body = JSON.parse(options.body);
    if (path === '/station/phone/worker') {
      if (body.operation === 'poll') {
        polls++;
        return jsonResponse({status: 'command', command: {protocol: 1, commandId: id, channelId: 'a'.repeat(64),
          sessionId: randomUUID(), revision: 1, profileBinding: {reviewRevision: 'synthetic-v1', profileDigest: 'b'.repeat(64)},
          mode: 'authentication', expiresAt: now + 20000, channelExpiresAt: now + 60000,
          action: {kind: 'text', frameId: 'c'.repeat(64), text: secret}}});
      }
      assert.equal(body.operation, 'complete'); receipt = body; completed.resolve();
      return jsonResponse({status: 'accepted', commandId: body.commandId});
    }
    if (body.operation === 'heartbeat') return jsonResponse({status: 'ready', worker: body.worker, lastSeenAt: Date.now()});
    assert.equal(body.operation, 'claim');
    if (path === '/station/web/worker') {await completed.promise; stop.abort();}
    return jsonResponse({status: 'idle'});
  });
  assert.deepEqual(await main('--watch', f.file, {signal: stop.signal}), {status: 'stopped'});
  assert.equal(polls, 1); assert.equal(receipt.commandId, id);
  assert.deepEqual(receipt.result, {status: 'unavailable', reason: 'phone_unavailable'});
  assert.equal(JSON.stringify(logs).includes(secret), false);
  assert.equal(readFileSync(join(f.settings.dir, 'receiver-health.local'), 'utf8').includes(secret), false);
  for (const dir of [f.settings.dir, join(f.state, 'station-checkout')])
    assert.deepEqual(readdirSync(join(dir, 'outbox')), []);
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
    assert.equal(Object.hasOwn(body, 'capabilities'), false);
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
