import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {auth} from '@modelcontextprotocol/sdk/client/auth.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {createStationReadonlyHandler} from './handler.mjs';

const clientId = 'https://antigravity.google/oauth/client-metadata.json';
const redirectUri = 'https://antigravity.google/oauth-callback';
const scope = 'jh.station.status';
const safe = {ok: true, features: {analysis: {enabled: true}, generation: {enabled: false}}, hardBillingCapGuaranteed: false};

async function fixture(t) {
  let handler;
  const server = createServer(async (req, res) => {
    if (!await handler(req, res)) res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const resource = origin + '/station/mcp';
  const state = {now: 100_000, calls: 0, ownerApproved: false, status: {...safe, privateDiagnostics: 'omitted'}};
  let opened;
  const gate = {
    begin(_req, res, transaction) { opened = transaction; res.end('Simulated owner prompt'); },
    finish(_req, res, approve) {
      if (!state.ownerApproved || !opened) { res.writeHead(403).end(); return; }
      const transaction = opened;
      opened = null;
      approve(transaction);
    }
  };
  handler = createStationReadonlyHandler({origin, ownerGate: gate, clock: () => state.now, readStatus: () => {
    state.calls++;
    return state.status;
  }});
  t.after(async () => { handler.close(); await new Promise(resolve => server.close(resolve)); });
  const provider = {
    clientMetadata: {redirect_uris: [redirectUri], token_endpoint_auth_method: 'none'},
    redirectUrl: redirectUri, clientMetadataUrl: clientId,
    clientInformation: () => state.clientInfo,
    saveClientInformation(value) { state.clientInfo = value; },
    tokens: () => state.tokens, saveTokens(value) { state.tokens = value; },
    codeVerifier: () => state.verifier, saveCodeVerifier(value) { state.verifier = value; },
    state: () => 'state-from-test-client', redirectToAuthorization(url) { state.authorizeUrl = url; }
  };
  const options = {serverUrl: resource};
  async function begin() {
    assert.equal(await auth(provider, options), 'REDIRECT');
    assert.equal(state.authorizeUrl.pathname, '/station/oauth/authorize');
    assert.equal(state.authorizeUrl.searchParams.get('resource'), resource);
    const prompt = await fetch(state.authorizeUrl);
    assert.equal(prompt.status, 200);
  }
  async function consent() {
    return fetch(origin + '/station/oauth/consent', {method: 'POST', redirect: 'manual'});
  }
  async function approved() {
    await begin();
    state.ownerApproved = true;
    const response = await consent();
    assert.equal(response.status, 302);
    const url = new URL(response.headers.get('location'));
    assert.equal(url.origin + url.pathname, redirectUri);
    assert.equal(url.searchParams.get('state'), provider.state());
    assert.equal(url.searchParams.get('iss'), origin + '/station');
    return url.searchParams.get('code');
  }
  const exchange = (code, extra = {}) => fetch(origin + '/station/oauth/token', {method: 'POST',
    body: new URLSearchParams({grant_type: 'authorization_code', client_id: clientId, redirect_uri: redirectUri,
      resource, code_verifier: state.verifier, code, ...extra})});
  return {state, resource, origin, provider, options, begin, consent, approved, exchange, close: handler.close};
}

test('standard SDK discovers the isolated issuer, completes PKCE, then lists and calls only station status', async t => {
  const f = await fixture(t);
  const before = await fetch(f.resource, {method: 'POST'});
  assert.equal(before.status, 401);
  assert.ok(before.headers.get('www-authenticate').includes('/.well-known/oauth-protected-resource/station/mcp'));
  const code = await f.approved();
  assert.equal(await auth(f.provider, {...f.options, authorizationCode: code}), 'AUTHORIZED');
  assert.equal(f.state.tokens.scope, scope);
  assert.equal(f.state.tokens.refresh_token, undefined);
  const client = new Client({name: 'station-readonly-test', version: '1.0'});
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL(f.resource), {
    requestInit: {headers: {Authorization: 'Bearer ' + f.state.tokens.access_token}}
  }));
  const listed = await client.listTools();
  assert.deepEqual(listed.tools.map(v => v.name), ['jh_gemini_media_status']);
  assert.equal(listed.tools[0].inputSchema.additionalProperties, false);
  assert.equal(f.state.calls, 0);
  const reply = await client.callTool({name: 'jh_gemini_media_status', arguments: {}});
  assert.deepEqual(JSON.parse(reply.content[0].text), safe);
  assert.equal(f.state.calls, 1);
  assert.equal((await f.exchange(code)).status, 400);
  await assert.rejects(() => client.callTool({name: 'jh_gemini_media_status', arguments: {refresh: true}}));
  assert.equal(f.state.calls, 1);
  f.state.status = {ok: false, privateDiagnostics: 'omitted'};
  await assert.rejects(() => client.callTool({name: 'jh_gemini_media_status', arguments: {}}), /Station status is unavailable/);
  f.state.now += f.state.tokens.expires_in * 1000;
  const expired = await fetch(f.resource, {method: 'POST', headers: {Authorization: 'Bearer ' + f.state.tokens.access_token}});
  assert.equal(expired.status, 401);
});

test('approval, the authorized client, fixed callback, exact resource and verifier are required before exchange', async t => {
  const f = await fixture(t);
  await f.begin();
  assert.equal((await f.consent()).status, 403);
  const code = await f.approved();
  for (const overrides of [{client_id: 'another-client'}, {redirect_uri: f.origin}, {resource: f.origin + '/mcp'},
    {code_verifier: 'a'.repeat(43)}, {scope: 'jh.secure'}]) {
    assert.equal((await f.exchange(code, overrides)).status, 400);
  }
  assert.equal((await f.exchange(code)).status, 200);
  assert.equal(f.state.calls, 0);
});

test('codes expire, station close stops issuing grants, and unrelated paths fall through', async t => {
  const f = await fixture(t);
  assert.equal((await fetch(f.origin + '/mcp')).status, 404);
  const code = await f.approved();
  f.state.now += 60_000;
  assert.equal((await f.exchange(code)).status, 400);
  f.close();
  assert.equal((await f.consent()).status, 503);
  assert.equal((await fetch(f.resource)).status, 503);
});
