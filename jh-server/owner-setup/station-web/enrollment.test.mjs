import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {mkdtempSync, mkdirSync, chmodSync, readFileSync, readdirSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import {validateOwnerConfiguration, EXPECTED_ORIGIN, EXPECTED_CATALOG} from '../deployment/owner-config.mjs';
import {GoogleOwnerVerifier} from '../owner-enrollment/owner-enrollment.mjs';
import {cert, jwt} from '../owner-enrollment/integration-fixture.mjs';
import {openEnrollment, SETUP_PATH, APPROVE_PATH, SETUP_TTL_MS, SETUP_MAX_PENDING, SETUP_HISTORY_MS} from './enrollment.mjs';
import {ADAPTER} from './contract.mjs';

const OAuth2Client = createRequire(new URL('../owner-enrollment/package.json', import.meta.url))('google-auth-library').OAuth2Client;
const digest = value => createHash('sha256').update(value).digest('hex');
const worker = {workerId: '8152bf42-a4cc-4a99-afc7-7ec268a7b3ea', hostname: 'SYNTHETIC-HOSPITAL-PC', adapter: ADAPTER};
const otherWorker = {workerId: 'cc804ea9-c92b-4d05-841d-34d47871a360', hostname: 'SYNTHETIC-OTHER-PC', adapter: ADAPTER};
const clientId = 'station-test.apps.googleusercontent.com', subject = 'station-synthetic-owner';

async function fixture(t, {legacy, verifier: suppliedVerifier} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'jh-station-setup-'));
  chmodSync(dir, 0o700);
  const config = validateOwnerConfiguration({version: 1, serverOrigin: EXPECTED_ORIGIN, catalogDigest: EXPECTED_CATALOG,
    googleWebClientId: clientId, allowedPresenterClientIds: [clientId], ownerSubject: subject, ownerLabel: 'Synthetic owner',
    storageMount: dir, storageEpoch: 'synthetic-station-setup-0001'});
  mkdirSync(config.stateDir, {mode: 0o700});
  const key = randomBytes(32), token = randomBytes(32).toString('base64url');
  let at = Date.now(), legacyValue = legacy ?? null;
  const clock = () => at;
  const client = new OAuth2Client();
  client.getFederatedSignonCertsAsync = async () => ({certs: {fixture: cert}, format: 'PEM'});
  const verifier = suppliedVerifier ?? new GoogleOwnerVerifier({clientId, allowedSubjects: [subject], allowedPresenters: [clientId], clock, oauthClient: client});
  const options = {config, ownerKey: key, clock, verifier, legacyRegistration: () => legacyValue};
  let service = openEnrollment(options);
  const server = createServer((req, res) => {
    service.handle(req, res).then(handled => { if (!handled) res.writeHead(404).end(); }, () => { if (!res.writableEnded) res.writeHead(500).end(); });
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); service.close(); key.fill(0); rmSync(dir, {recursive: true, force: true}); });
  const post = async (value, bearer = token, extra = {}, path = SETUP_PATH) => {
    const response = await fetch(base + path, {method: 'POST', headers: {'content-type': 'application/json', authorization: 'Bearer ' + bearer, ...extra}, body: JSON.stringify(value)});
    return {code: response.status, value: await response.json()};
  };
  const start = (info = worker, bearer = token) => post({operation: 'start', worker: info}, bearer);
  const page = async id => {
    const response = await fetch(base + APPROVE_PATH + '?id=' + id);
    const text = await response.text();
    return {code: response.status, text, cookie: response.headers.getSetCookie()[0]?.split(';')[0], headers: response.headers,
      id, csrf: text.match(/name="csrf" value="([a-f0-9]{64})"/)?.[1], nonce: text.match(/data-nonce="([a-f0-9]{64})"/)?.[1]};
  };
  const proof = (page, claims = {}) => {
    const n = Math.floor(at / 1000);
    return jwt({iss: 'https://accounts.google.com', aud: clientId, azp: clientId, sub: subject, iat: n, exp: n + 180, nonce: page.nonce, ...claims});
  };
  const approve = async (page, {claims, fields = {}, headers = {}} = {}) => {
    const idToken = proof(page, claims);
    const response = await fetch(base + APPROVE_PATH, {method: 'POST', headers: {origin: config.serverOrigin, cookie: page.cookie ?? '', ...headers},
      body: new URLSearchParams({id: page.id, csrf: page.csrf ?? '', idToken, consent: 'connect', ...fields})});
    return {code: response.status, text: await response.text(), idToken};
  };
  return {dir, config, key, token, base, post, start, page, proof, approve, get service() { return service; },
    get at() { return at; }, advance(ms) { at += ms; }, setLegacy(value) { legacyValue = value; },
    restart() { service.close(); service = openEnrollment(options); }};
}

test('real owner verification connects exactly one PC and survives server restart without plaintext credentials', async t => {
  const f = await fixture(t);
  assert.equal(f.service.registration(), null);
  const first = await f.start();
  assert.equal(first.code, 200);
  assert.deepEqual(Object.keys(first.value).sort(), ['expiresAt', 'pollIntervalMs', 'requestId', 'status', 'verificationUrl', 'worker']);
  assert.equal(first.value.status, 'pending');
  assert.match(first.value.requestId, /^[a-f0-9]{64}$/);
  assert.equal(first.value.verificationUrl, f.config.serverOrigin + APPROVE_PATH + '?id=' + first.value.requestId);
  assert.equal(first.value.expiresAt, f.at + SETUP_TTL_MS);
  assert.equal(first.value.pollIntervalMs, 1500);
  assert.deepEqual((await f.start()).value, first.value);
  f.restart();
  assert.deepEqual((await f.start()).value, first.value);
  const page = await f.page(first.value.requestId);
  assert.equal(page.code, 200);
  assert(page.text.includes(worker.hostname) && page.text.includes(worker.workerId));
  assert.match(page.text, /checkbox.*consent.*required/);
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.match(page.headers.get('set-cookie'), /Secure; HttpOnly; SameSite=Lax/);
  assert.equal(page.headers.get('referrer-policy'), 'same-origin');
  f.restart(); // Browser challenge, nonce and device request all survive together.
  const done = await f.approve(page);
  assert.equal(done.code, 200);
  assert.match(done.text, /PC 연결 완료/);
  assert.deepEqual(f.service.registration(), {workerHash: digest(f.token), ...worker});
  assert.deepEqual((await f.post({operation: 'poll', requestId: first.value.requestId})).value, {status: 'registered', worker});
  assert.deepEqual((await f.start()).value, {status: 'registered', worker});
  assert.equal((await f.approve(page)).code, 403); // Consumed browser proof cannot replay.
  assert.deepEqual((await f.post({operation: 'cancel', requestId: first.value.requestId})).value, {status: 'registered', worker});
  f.restart();
  assert.deepEqual(f.service.registration(), {workerHash: digest(f.token), ...worker});
  const combined = Buffer.concat(readdirSync(f.config.stateDir).map(name => readFileSync(join(f.config.stateDir, name))));
  for (const plaintext of [f.token, digest(f.token), done.idToken, subject, worker.hostname, worker.workerId, page.csrf, page.nonce, page.cookie.split('=')[1]])
    assert.equal(combined.includes(Buffer.from(plaintext)), false, 'sensitive material must not be stored as plaintext');
});

test('device endpoint requires its own bearer, rejects browser headers and only handles exact routes', async t => {
  const f = await fixture(t);
  const missing = await fetch(f.base + SETUP_PATH, {method: 'POST', headers: {'content-type': 'application/json'}, body: '{}'});
  assert.equal(missing.status, 401);
  for (const extra of [{origin: f.config.serverOrigin}, {origin: ''}, {cookie: 'x=y'}, {cookie: ''}, {'content-encoding': 'gzip'}])
    assert.equal((await f.post({operation: 'start', worker}, f.token, extra)).code, 400);
  for (const path of [SETUP_PATH + '/', SETUP_PATH + '?x=1', '/station/web/verify', APPROVE_PATH + '?id=' + 'a'.repeat(64) + '&x=1']) {
    const response = await fetch(f.base + path, {method: 'POST', headers: {'content-type': 'application/json', authorization: 'Bearer ' + f.token}, body: '{}'});
    assert.equal(response.status, 404, path);
  }
  for (const input of [{operation: 'start', worker, unknown: true}, {operation: 'start', worker: {...worker, adapter: 'shell'}},
    {operation: 'poll', requestId: 'not-an-id'}, {operation: 'cancel', requestId: 'a'.repeat(64), worker}])
    assert.equal((await f.post(input)).code, 400);
  // A read-only MCP bearer can create no authority: enrollment still needs the
  // independent browser Google owner proof, never a token's asserted scope.
  const readonly = 'readonly_station_grant_' + 'r'.repeat(32);
  assert.equal((await f.start(worker, readonly)).value.status, 'pending');
  assert.equal(f.service.registration(), null);
});

test('wrong owner, nonce, origin, CSRF, cookie or consent cannot authorize the pending PC', async t => {
  const f = await fixture(t);
  const {value: pending} = await f.start();
  const attempts = [
    {claims: {sub: 'different-owner'}}, {claims: {aud: 'other.apps.googleusercontent.com'}},
    {claims: {nonce: 'a'.repeat(64)}}, {headers: {origin: 'https://attacker.invalid'}},
    {headers: {origin: 'null'}}, {headers: {cookie: ''}},
    {fields: {csrf: 'a'.repeat(64)}}, {fields: {consent: 'skip'}},
    {headers: {authorization: 'Bearer readonly_status_grant_' + 'a'.repeat(32)}}
  ];
  for (const attempt of attempts) {
    const page = await f.page(pending.requestId);
    const response = await f.approve(page, attempt);
    assert([400, 403].includes(response.code), JSON.stringify(attempt));
    assert.equal(f.service.registration(), null);
    assert.equal((await f.post({operation: 'poll', requestId: pending.requestId})).value.status, 'pending');
  }
  const page = await f.page(pending.requestId);
  assert.equal((await f.approve(page)).code, 200); // The same installer can retry the right owner.
});

test('request ids are bound to the device secret and identity, including conflicting start attempts', async t => {
  const f = await fixture(t), otherToken = randomBytes(32).toString('base64url');
  const {value: pending} = await f.start();
  assert.equal((await f.start(otherWorker)).value.status, 'setup_conflict');
  for (const operation of ['poll', 'cancel']) {
    const wrong = await f.post({operation, requestId: pending.requestId}, otherToken);
    assert.equal(wrong.code, 403);
    assert.equal(wrong.value.status, 'setup_unavailable');
  }
  assert.equal((await f.post({operation: 'poll', requestId: pending.requestId})).value.status, 'pending');
  const page = await f.page(pending.requestId);
  assert.equal((await f.approve(page)).code, 200);
  assert.equal((await f.start(otherWorker, otherToken)).value.status, 'registration_conflict');
  assert.equal((await f.start({...worker, workerId: randomUUID()})).value.status, 'registration_conflict');
  assert.deepEqual(f.service.registration(), {workerHash: digest(f.token), ...worker});
});

test('two valid owner approvals racing different requests preserve the first registration', async t => {
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  let calls = 0;
  const f = await fixture(t, {verifier: {async verify() { calls++; await wait; return {accountDigest: f.config.accountDigest}; }}});
  const otherToken = randomBytes(32).toString('base64url');
  const first = (await f.start()).value, second = (await f.start(otherWorker, otherToken)).value;
  const a = await f.page(first.requestId), b = await f.page(second.requestId);
  const approveA = f.approve(a), approveB = f.approve(b);
  while (calls < 2) await new Promise(resolve => setTimeout(resolve, 1));
  release();
  const result = await Promise.all([approveA, approveB]);
  assert.deepEqual(result.map(r => r.code).sort(), [200, 410]);
  const registered = f.service.registration();
  assert([worker.workerId, otherWorker.workerId].includes(registered.workerId));
  f.restart();
  assert.deepEqual(f.service.registration(), registered);
  const rejected = registered.workerId === worker.workerId ? await f.start(otherWorker, otherToken) : await f.start();
  assert.equal(rejected.value.status, 'registration_conflict');
});

test('expired and cancelled requests remain terminal across restart and never register', async t => {
  const f = await fixture(t);
  const first = (await f.start()).value, page = await f.page(first.requestId);
  f.advance(SETUP_TTL_MS);
  assert.equal((await f.post({operation: 'poll', requestId: first.requestId})).value.status, 'expired');
  assert.equal((await f.approve(page)).code, 403);
  f.restart();
  assert.equal((await f.post({operation: 'poll', requestId: first.requestId})).value.status, 'expired');
  const second = (await f.start()).value;
  assert.notEqual(second.requestId, first.requestId);
  const secondPage = await f.page(second.requestId);
  assert.equal((await f.post({operation: 'cancel', requestId: second.requestId})).value.status, 'cancelled');
  f.restart();
  assert.equal((await f.post({operation: 'poll', requestId: second.requestId})).value.status, 'cancelled');
  assert.equal((await f.approve(secondPage)).code, 403);
  assert.equal(f.service.registration(), null);
});

test('expiry or cancellation while Google verification is in flight cannot be committed', async t => {
  let release, started;
  const waiting = new Promise(resolve => { started = resolve; });
  const barrier = new Promise(resolve => { release = resolve; });
  const f = await fixture(t, {verifier: {async verify() { started(); await barrier; return {accountDigest: f.config.accountDigest}; }}});
  const pending = (await f.start()).value, page = await f.page(pending.requestId);
  const approval = f.approve(page);
  await waiting;
  f.advance(SETUP_TTL_MS);
  release();
  assert.equal((await approval).code, 410);
  assert.equal(f.service.registration(), null);
});

test('pending capacity is bounded and expired history is reclaimed without losing active registration', async t => {
  const f = await fixture(t);
  for (let i = 0; i < SETUP_MAX_PENDING; i++)
    assert.equal((await f.start({...worker, workerId: randomUUID()}, randomBytes(32).toString('base64url'))).value.status, 'pending');
  assert.equal((await f.start()).value.status, 'setup_capacity_reached');
  f.advance(SETUP_TTL_MS + SETUP_HISTORY_MS);
  assert.equal((await f.start()).value.status, 'pending');
  f.restart();
  assert.equal((await f.start()).value.status, 'pending');
});

test('legacy manual registration is preserved and only the matching secret and hostname can be owner-pinned', async t => {
  const f = await fixture(t);
  const legacy = {workerHash: digest(f.token), hostname: worker.hostname};
  f.setLegacy(legacy);
  assert.deepEqual(f.service.registration(), legacy);
  assert.equal((await f.start(otherWorker)).value.status, 'registration_conflict');
  assert.equal((await f.start(worker, randomBytes(32).toString('base64url'))).value.status, 'registration_conflict');
  const pending = (await f.start()).value;
  assert.equal(pending.status, 'pending'); // Existing bearer alone cannot invent its new machine UUID.
  assert.deepEqual(f.service.registration(), legacy);
  assert.equal((await f.approve(await f.page(pending.requestId))).code, 200);
  const pinned = {workerHash: digest(f.token), ...worker};
  assert.deepEqual(f.service.registration(), pinned);
  f.restart();
  assert.deepEqual(f.service.registration(), pinned);
  f.setLegacy({workerHash: 'b'.repeat(64), hostname: otherWorker.hostname});
  assert.equal(f.service.registration(), null);
  assert.equal((await f.start()).value.status, 'registration_conflict');
  f.setLegacy(null);
  assert.deepEqual(f.service.registration(), pinned); // Conflicting env never overwrote the verified registry.
});

test('encryption key or owner policy changes cannot read or replace the existing registry', async t => {
  const f = await fixture(t);
  assert.equal((await f.start()).value.status, 'pending');
  assert.throws(() => openEnrollment({config: f.config, ownerKey: Buffer.alloc(32, 2)}), /key_mismatch/);
  const changed = validateOwnerConfiguration({version: 1, serverOrigin: EXPECTED_ORIGIN, catalogDigest: EXPECTED_CATALOG,
    googleWebClientId: clientId, allowedPresenterClientIds: [clientId], ownerSubject: 'other-synthetic-owner', ownerLabel: 'Other synthetic owner',
    storageMount: f.dir, storageEpoch: 'synthetic-station-setup-0001'});
  assert.throws(() => openEnrollment({config: changed, ownerKey: f.key}), /key_mismatch/);
  assert.equal(f.service.registration(), null);
  assert.equal((await f.start()).value.status, 'pending');
});
