import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {once} from 'node:events';
import {cert, clientId, jwt, origin, subject} from '../owner-enrollment/integration-fixture.mjs';
import {createStationOwnerConsent, STATION_CLIENT_ID, STATION_REDIRECT_URI, STATION_SCOPE,
  STATION_RESOURCE_PATH} from './station-owner-consent.mjs';

const {OAuth2Client} = createRequire(new URL('../owner-enrollment/package.json', import.meta.url))('google-auth-library');
const transaction = {clientId:STATION_CLIENT_ID, redirectUri:STATION_REDIRECT_URI, scope:STATION_SCOPE,
  resource:origin + STATION_RESOURCE_PATH, codeChallenge:'a'.repeat(43), state:'example-state'};

async function fixture(t, beforeVerify = () => {}) {
  let now = Date.now();
  const oauthClient = new OAuth2Client();
  oauthClient.getFederatedSignonCertsAsync = async () => {
    await beforeVerify();
    return {certs:{fixture:cert}, format:'PEM'};
  };
  const gate = createStationOwnerConsent({serverOrigin:origin, ownerSubject:subject,
    googleWebClientId:clientId, oauthClient, clock:() => now});
  const approved = [], denied = [];
  let request = {...transaction};
  const http = createServer(async (req, res) => {
    if (req.method === 'GET') return gate.begin(req, res, request);
    await gate.finish(req, res, saved => {
      approved.push(saved);
      res.writeHead(204).end();
    }, saved => {
      denied.push(saved);
      res.writeHead(204).end();
    });
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  t.after(() => {
    gate.close();
    http.closeAllConnections();
    return new Promise(resolve => http.close(resolve));
  });
  const base = 'http://127.0.0.1:' + http.address().port;
  async function open() {
    const response = await fetch(base + '/station/oauth/authorize');
    const text = await response.text();
    const csrf = text.match(/name="csrf" value="([a-f0-9]{64})"/)?.[1];
    const nonce = text.match(/data-nonce="([a-f0-9]{64})"/)?.[1];
    const setCookie = response.headers.get('set-cookie');
    return {response, text, csrf, nonce, cookie:setCookie?.split(';')[0]};
  }
  function proof(page, overrides = {}) {
    const seconds = Math.floor(now / 1000);
    return jwt({aud:clientId, azp:clientId, iss:'https://accounts.google.com',
      sub:subject, nonce:page.nonce, exp:seconds + 120, iat:seconds, ...overrides});
  }
  function decide(page, decision, credential = '', originHeader = origin) {
    const body = new URLSearchParams({csrf:page.csrf, credential});
    if (decision) body.set('decision', decision);
    return fetch(base + '/station/oauth/consent', {method:'POST', headers:{origin:originHeader, cookie:page.cookie}, body});
  }
  return {open, decide, proof, approved, denied, gate, setRequest:value => { request = value; }, advance:ms => { now += ms; }};
}

test('consent binds the signed browser identity and explicit grant to the original status transaction once', async t => {
  const f = await fixture(t);
  const request = {...transaction};
  f.setRequest(request);
  const page = await f.open();
  assert.equal(page.response.status, 200);
  assert.match(page.response.headers.get('set-cookie'), /__Host-jh_station_consent=.*Secure; HttpOnly/);
  assert.match(page.text, /value="approve" disabled/);
  assert.match(page.text, /value="deny"/);
  assert.doesNotMatch(page.text, /\.submit\(/);
  assert.ok(page.csrf && page.nonce);
  request.state = 'next-browser-transaction';
  const signed = f.proof(page);
  const approvals = await Promise.all([f.decide(page, 'approve', signed), f.decide(page, 'approve', signed)]);
  assert.deepEqual(approvals.map(r => r.status).sort(), [204, 403]);
  assert.deepEqual(f.approved, [transaction]);
  assert.ok(Object.isFrozen(f.approved[0]));
});

test('cancellation and signing in alone never grant access', async t => {
  const f = await fixture(t);
  const cancelled = await f.open();
  assert.equal((await f.decide(cancelled, 'deny')).status, 204);
  assert.deepEqual(f.denied, [transaction]);
  assert.equal((await f.decide(cancelled, 'approve', f.proof(cancelled))).status, 403);
  const unsignedDecision = await f.open();
  assert.equal((await f.decide(unsignedDecision, null, f.proof(unsignedDecision))).status, 400);
  assert.deepEqual(f.approved, []);
});

test('only the registered subject, the browser nonce and the same-origin consent form qualify', async t => {
  const f = await fixture(t);
  const wrongOwner = await f.open();
  assert.equal((await f.decide(wrongOwner, 'approve', f.proof(wrongOwner, {sub:'fixture-second-user'}))).status, 403);
  const first = await f.open();
  const second = await f.open();
  assert.equal((await f.decide(second, 'approve', f.proof(first))).status, 403);
  assert.equal((await f.decide(first, 'approve', f.proof(first), 'null')).status, 403);
  assert.equal((await f.decide({...first, csrf:second.csrf}, 'approve', f.proof(first))).status, 403);
  assert.deepEqual(f.approved, []);
});

test('a grant that expires while the signed identity is verified cannot complete', async t => {
  let f;
  f = await fixture(t, () => f.advance(181_000));
  const page = await f.open();
  const stillValidIdentity = f.proof(page, {exp:Math.floor(Date.now() / 1000) + 600});
  assert.equal((await f.decide(page, 'approve', stillValidIdentity)).status, 403);
  assert.deepEqual(f.approved, []);
});

test('verification and completion are disabled after closing or for wider scopes', async t => {
  const f = await fixture(t);
  f.setRequest({...transaction, scope:'jh.secure'});
  assert.equal((await f.open()).response.status, 400);
  f.setRequest(transaction);
  const page = await f.open();
  f.gate.close();
  assert.equal((await f.decide(page, 'approve', f.proof(page))).status, 503);
  assert.deepEqual(f.approved, []);
});
