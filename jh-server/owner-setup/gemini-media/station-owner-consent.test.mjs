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

async function fixture(t, beforeVerify = () => {}, connectedApp) {
  let now = Date.now();
  const oauthClient = new OAuth2Client();
  oauthClient.getFederatedSignonCertsAsync = async () => {
    await beforeVerify();
    return {certs:{fixture:cert}, format:'PEM'};
  };
  const gate = createStationOwnerConsent({serverOrigin:origin, ownerSubject:subject,
    googleWebClientId:clientId, oauthClient, connectedApp, clock:() => now});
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
  async function open(cookies = '') {
    const response = await fetch(base + '/station/oauth/authorize', {headers: {cookie: cookies}});
    const text = await response.text();
    const csrf = text.match(/name="csrf" value="([a-f0-9]{64})"/)?.[1];
    const nonce = text.match(/data-nonce="([a-f0-9]{64})"/)?.[1];
    return {response, text, csrf, nonce, cookie:response.headers.getSetCookie().at(-1)?.split(';')[0]};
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

test('two personal approval windows share a browser without overwriting or consuming each other', async t => {
  const app = {clientId:'test-gemini', label:'Gemini', redirectUris:['https://oauth-redirect.googleusercontent.com/r/test']};
  const f = await fixture(t, undefined, app);
  const google = {...transaction, clientId:app.clientId, redirectUri:app.redirectUris[0]};
  f.setRequest({...google, state:'one'});
  const first = await f.open();
  f.setRequest({...google, state:'two'});
  const second = await f.open(first.cookie);
  const jar = first.cookie + '; ' + second.cookie;
  assert.notEqual(first.cookie.split('=')[0],second.cookie.split('=')[0]);
  assert.match(first.response.headers.get('set-cookie'),/Max-Age=600/);
  assert.equal((await f.decide({...first,cookie:second.cookie}, 'approve', f.proof(first))).status,403);
  assert.equal((await f.decide({...first,cookie:''}, 'approve', f.proof(first))).status,403);
  f.advance(240_000);
  assert.equal((await f.decide({...first,cookie:jar}, 'approve', f.proof(first))).status,204);
  assert.equal((await f.decide(second,'approve',f.proof(second))).status,204);
  assert.deepEqual(f.approved.map(x=>x.state),['one','two']);
  assert.equal((await f.decide(first,'approve',f.proof(first))).status,403);
  const late=await f.open();
  f.advance(600_001);
  assert.equal((await f.decide(late,'approve',f.proof(late))).status,403);
});

test('personal window cookies are bounded per browser and unrelated cookies are preserved', async t => {
  const app={clientId:'test-gemini',label:'Gemini',redirectUris:['https://oauth-redirect.googleusercontent.com/r/test']};
  const f=await fixture(t,undefined,app);
  f.setRequest({...transaction,clientId:app.clientId,redirectUri:app.redirectUris[0]});
  const pages=[];
  for(let i=0;i<7;i++) pages.push(await f.open(pages.map(p=>p.cookie).join('; ')));
  const headers=pages[6].response.headers.getSetCookie();
  assert.equal(headers.length,2);
  assert.ok(headers[0].startsWith(pages[0].cookie.split('=')[0]+'=;'));
  assert.match(headers[0],/Max-Age=0/);
  assert.equal((await f.decide(pages[0],'deny')).status,403);
  assert.equal((await f.decide(pages[1],'deny')).status,204);
});
