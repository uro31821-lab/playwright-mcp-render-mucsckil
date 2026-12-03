import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {auth} from '@modelcontextprotocol/sdk/client/auth.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {createStationReadonlyHandler} from './handler.mjs';
import {createMediaMcpHandler} from './media-mcp.mjs';
import {MEDIA_BASE, MEDIA_SCOPE} from './media-permission.mjs';
import {parseConnectedApp, stationStateIssue} from '../gemini-media/station-owner-consent.mjs';

const clientId = 'https://antigravity.google/oauth/client-metadata.json';
const redirectUri = 'https://antigravity.google/oauth-callback';
const scope = 'jh.station.status';
const safe = {ok: true, features: {analysis: {enabled: true}, generation: {enabled: false}}, hardBillingCapGuaranteed: false};

async function fixture(t, googleDomainProofJson, app, mode, selectedCallback, hostApp = app, mediaHandler = null) {
  const activeId = app?.clientId ?? clientId;
  const activeRedirect = selectedCallback ?? app?.redirectUris[0] ?? redirectUri;
  let handler;
  const server = createServer(async (req, res) => {
    if (!await handler(req, res)) res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const prefix = mediaHandler ? MEDIA_BASE : '/station';
  const resource = origin + prefix + '/mcp';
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
  handler = createStationReadonlyHandler({origin, mediaHandler, ownerGate: gate, googleDomainProofJson, connectedApp:parseConnectedApp(JSON.stringify(hostApp)), clock: () => state.now, readStatus: () => {
    state.calls++;
    return state.status;
  }});
  t.after(async () => { handler.close(); await new Promise(resolve => server.close(resolve)); });
  const provider = {
    clientMetadata: {redirect_uris: [activeRedirect], token_endpoint_auth_method: mode ?? 'none'},
    redirectUrl: activeRedirect, ...(app ? {} : {clientMetadataUrl:clientId}),
    clientInformation: () => state.clientInfo,
    saveClientInformation(value) { state.clientInfo = value; },
    tokens: () => state.tokens, saveTokens(value) { state.tokens = value; },
    codeVerifier: () => state.verifier, saveCodeVerifier(value) { state.verifier = value; },
    state: () => 'state-from-test-client', redirectToAuthorization(url) { state.authorizeUrl = url; }
  };
  if (app) state.clientInfo = {client_id:activeId, token_endpoint_auth_method:mode,
    ...(app.clientSecret === undefined ? {} : {client_secret:app.clientSecret})};
  const options = {serverUrl: resource};
  async function begin(omitResource = false) {
    assert.equal(await auth(provider, options), 'REDIRECT');
    assert.equal(state.authorizeUrl.pathname, prefix + '/oauth/authorize');
    assert.equal(state.authorizeUrl.searchParams.get('resource'), resource);
    const authorize = new URL(state.authorizeUrl);
    if (omitResource) authorize.searchParams.delete('resource');
    const prompt = await fetch(authorize);
    assert.equal(prompt.status, 200);
  }
  async function consent() {
    return fetch(origin + prefix + '/oauth/consent', {method: 'POST', redirect: 'manual'});
  }
  async function approved(omitResource = false) {
    await begin(omitResource);
    state.ownerApproved = true;
    const response = await consent();
    assert.equal(response.status, 302);
    const url = new URL(response.headers.get('location'));
    assert.equal(url.origin + url.pathname, new URL(activeRedirect).origin + new URL(activeRedirect).pathname);
    assert.equal(url.searchParams.get('state'), provider.state());
    assert.equal(url.searchParams.get('iss'), origin + prefix);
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

const domainProofPath = '/.well-known/google-connected-apps';

test('serves only the configured public Google verification document without a redirect', async t => {
  const document = {verification_tokens: ['public-fixture-A', 'public-fixture-B']};
  const f = await fixture(t, JSON.stringify(document));
  const url = f.origin + domainProofPath;
  const response = await fetch(url, {redirect: 'manual'});
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('location'), null);
  assert.match(response.headers.get('content-type'), /^application\/json/);
  assert.deepEqual(await response.json(), document);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const submit = await fetch(url, {method: 'POST'});
  assert.equal(submit.status, 405);
  assert.equal(submit.headers.get('allow'), 'GET');
  assert.equal((await fetch(f.resource, {method: 'POST'})).status, 401);
  assert.equal(f.state.calls, 0);
});

test('missing or malformed operator configuration keeps the proof unavailable', async t => {
  for (const raw of [undefined, '', 'broken', 'null', '{"verification_tokens":[]}',
    '{"verification_tokens":[null]}', '{"verification_tokens":[" "]}',
    '{"verification_tokens":["public-fixture"],"client_secret":"never-publish-fixture"}']) {
    const f = await fixture(t, raw);
    const r = await fetch(f.origin + domainProofPath + '?verification_tokens=from-request');
    assert.equal(r.status, 404);
    assert.deepEqual(await r.json(), {error: 'not_found'});
  }
});

const consoleCallback = 'https://oauth-redirect-sandbox.googleusercontent.com/r/local-test-fixture';
const alternateCallback = 'https://oauth-redirect-test.googleusercontent.com/a/local-test-fixture';

for (const mode of ['none','client_secret_basic','client_secret_post']) {
  test('private pre-registered ' + mode + ' client discovers, authorizes and calls read-only status once', async t => {
    const app = {clientId:'jh-local-test-fixture', redirectUris:[consoleCallback, alternateCallback],
      ...(mode === 'none' ? {} : {clientSecret:'local+fixture%value'})};
    const f = await fixture(t, undefined, app, mode, mode === 'none' ? consoleCallback : alternateCallback);
    const [standard, google] = await Promise.all([
      '/.well-known/oauth-authorization-server/station','/station/.well-known/oauth-authorization-server'
    ].map(async path => {
      const r=await fetch(f.origin+path, {redirect:'error'});assert.equal(r.status,200);return r.json();
    }));
    assert.deepEqual(google,standard);
    assert.deepEqual(google.scopes_supported,[scope]);
    assert.ok(google.token_endpoint_auth_methods_supported.includes(mode));
    assert.ok(!JSON.stringify(google).includes('local+fixture'));
    const code = await f.approved();
    assert.equal(await auth(f.provider,{...f.options,authorizationCode:code}),'AUTHORIZED');
    assert.equal(f.state.tokens.scope,scope);
    const client = new Client({name:'local-private-app-fixture',version:'1.0'});
    t.after(() => client.close());
    await client.connect(new StreamableHTTPClientTransport(new URL(f.resource),{
      requestInit:{headers:{Authorization:'Bearer '+f.state.tokens.access_token}}}));
    const listed=await client.listTools();
    assert.deepEqual(listed.tools.map(t=>t.name),['jh_gemini_media_status']);
    assert.equal(listed.tools[0].annotations.readOnlyHint,true);
    assert.equal(f.state.calls,0);
    const reply=await client.callTool({name:listed.tools[0].name,arguments:{}});
    assert.deepEqual(JSON.parse(reply.content[0].text),safe);
    assert.equal(f.state.calls,1);
  });
}
test('unconfigured or incomplete private profile leaves Antigravity discovery and Google domain proof independent', async t => {
  const f = await fixture(t, JSON.stringify({verification_tokens:['local-fixture']}));
  assert.equal((await fetch(f.origin+'/station/.well-known/oauth-authorization-server')).status,404);
  assert.equal((await fetch(f.origin+'/.well-known/google-connected-apps')).status,200);
  const good = {clientId:'local-fixture',redirectUris:[consoleCallback]};
  for(const config of [null,{}, {...good,redirectUris:[]},{...good,redirectUris:[consoleCallback.replace('local-test-fixture','*')]},
      {...good,clientId}, {...good,clientId:'owner-login-id'}, {...good,redirectUris:[redirectUri]}, {...good,clientSecret:''}])
    assert.equal(parseConnectedApp(JSON.stringify(config),'owner-login-id'),null);
  assert.ok(parseConnectedApp(JSON.stringify(good)));
});

test('a confidential Gemini profile can use a standalone secret and fails closed on missing or conflicting input', () => {
  const profile = {clientId: 'test-personal-gemini', redirectUris: [consoleCallback], clientSecretSource: 'environment'};
  const parse = (config, value) => parseConnectedApp(JSON.stringify(config), 'owner-login', value);
  const fixture = 'test-environment-secret';
  assert.ok(parse(profile, fixture)?.secretDigest);
  for (const value of [undefined, '', 'two words']) assert.equal(parse(profile, value), null);
  assert.equal(parse({...profile, clientSecret: fixture}, fixture), null);
  assert.equal(parse({...profile, clientSecretSource: 'other'}, fixture), null);
});

test('one pre-registered account-linking client can omit resource on its single dedicated audience', async t => {
  const app={clientId:'local-only-account-linking', redirectUris:[consoleCallback]};
  const f=await fixture(t,undefined,app,'none');
  const code=await f.approved(true);
  const response=await fetch(f.origin+'/station/oauth/token',{method:'POST',body:new URLSearchParams({
    grant_type:'authorization_code',client_id:app.clientId,redirect_uri:consoleCallback,
    code_verifier:f.state.verifier,code})});
  assert.equal(response.status,200);
  assert.equal((await response.json()).scope,scope);
  assert.equal(f.state.calls,0);
});

test('an installed private registration also preserves the original Antigravity SDK session', async t => {
  const privateRegistration={clientId:'local-coexistence',clientSecret:'local-fixture',redirectUris:[consoleCallback]};
  const f=await fixture(t,undefined,undefined,undefined,undefined,privateRegistration);
  const code=await f.approved();
  assert.equal(await auth(f.provider,{...f.options,authorizationCode:code}),'AUTHORIZED');
  const client=new Client({name:'local-original-registration',version:'1'});
  t.after(()=>client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL(f.resource),{
    requestInit:{headers:{Authorization:'Bearer '+f.state.tokens.access_token}}}));
  assert.deepEqual((await client.listTools()).tools.map(tool=>tool.name),['jh_gemini_media_status']);
  const status=await client.callTool({name:'jh_gemini_media_status',arguments:{}});
  assert.deepEqual(JSON.parse(status.content[0].text),safe);
  assert.equal(f.state.calls,1);
});

test('browser consent errors list only fixed field diagnoses and API clients keep the OAuth error', async t => {
  const f = await fixture(t);
  const url = new URL('/station/oauth/authorize', f.origin);
  url.search = new URLSearchParams({client_id: clientId, redirect_uri: redirectUri, response_type: 'code',
    resource: f.resource, scope: '', state: 'private-state-marker'.repeat(60)}).toString();
  const api = await fetch(url);
  assert.equal(api.status, 400);
  assert.deepEqual(await api.json(), {error: 'invalid_request'});
  const page = await fetch(url, {headers: {Accept: 'text/html,application/xhtml+xml,*/*;q=0.8'}});
  assert.equal(page.status, 400);
  assert.match(page.headers.get('cache-control'), /no-store/);
  assert.match(page.headers.get('content-type'), /text\/html/);
  const html = await page.text();
  for (const field of ['scope', 'code_challenge)', 'code_challenge_method', 'state']) assert.ok(html.includes(field));
  for (const value of ['private-state-marker', redirectUri, clientId]) assert.equal(html.includes(value), false);
  assert.equal(f.state.calls, 0);
});


test('opaque OAuth state has a bounded per-client length and rejects duplicate or non-printable input', () => {
  const personal = 'test-personal-gemini';
  assert.equal(stationStateIssue(personal, 'A'.repeat(16384)), null);
  assert.equal(stationStateIssue(personal, 'A'.repeat(16385)), 'stateLength');
  assert.equal(stationStateIssue(clientId, 'A'.repeat(1024)), null);
  assert.equal(stationStateIssue(clientId, 'A'.repeat(1025)), 'stateLength');
  assert.equal(stationStateIssue(personal, undefined), 'stateFormat');
  assert.equal(stationStateIssue(personal, 'line\nbreak'), 'stateFormat');
  assert.equal(stationStateIssue(personal, null), null);
});

test('personal consent returns an exact, usable callback link on browser navigation with no referrer', async t => {
  const app = {clientId:'test-browser-link', redirectUris:[consoleCallback]};
  const f = await fixture(t, undefined, app, 'none');
  await f.begin();
  f.state.ownerApproved = true;
  const response = await fetch(f.origin + '/station/oauth/consent', {
    method: 'POST', headers: {Accept: 'text/html'}, redirect: 'manual'
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  assert.match(response.headers.get('cache-control'), /no-store/);
  const html = await response.text();
  const nonce = html.match(/<script nonce="([^"]+)">/)?.[1];
  assert.ok(nonce && response.headers.get('content-security-policy').includes("'nonce-" + nonce + "'"));
  const href = html.match(/id="return-link"[^>]+href="([^"]+)"/)?.[1];
  assert.ok(href && href.includes('&amp;'));
  const target = new URL(href.replaceAll('&amp;', '&'));
  assert.equal(target.origin + target.pathname, consoleCallback);
  assert.equal(target.searchParams.get('state'), f.provider.state());
  assert.equal(await auth(f.provider, {...f.options, authorizationCode:target.searchParams.get('code')}), 'AUTHORIZED');
  assert.equal(f.state.tokens.scope, scope);
});

test('Gemini media consent is separate; both assistants quote through MCP and the legacy token cannot call either', async t => {
  const app = {clientId:'personal-media-fixture', redirectUris:[consoleCallback], clientSecret:'fixture-secret'};
  const quotes = [];
  const service = {preview(request) { quotes.push(request); return {ok:true, kind:request.kind, paidRequestSent:false}; }};
  const media = createMediaMcpHandler(service, {JH_GEMINI_ANALYSIS_ENABLED:'1', JH_GEMINI_GENERATION_ENABLED:'1'});
  const f = await fixture(t, undefined, app, 'client_secret_post', consoleCallback, app, media);
  const legacy = await fixture(t, undefined, app, 'client_secret_post', consoleCallback, app);
  const code = await f.approved(true);
  assert.equal(await auth(f.provider, {...f.options, authorizationCode:code}), 'AUTHORIZED');
  assert.equal(f.state.tokens.scope, MEDIA_SCOPE);
  const oldCode = await legacy.approved(true);
  assert.equal(await auth(legacy.provider, {...legacy.options, authorizationCode:oldCode}), 'AUTHORIZED');
  for (const [endpoint, otherToken] of [[f,legacy.state.tokens],[legacy,f.state.tokens]]) {
    const denied = await fetch(endpoint.resource, {method:'POST',headers:{Authorization:'Bearer ' + otherToken.access_token}});
    assert.equal(denied.status,401);
  }
  const client = new Client({name:'gemini-media-fixture', version:'1.0'});
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL(f.resource), {
    requestInit:{headers:{Authorization:'Bearer ' + f.state.tokens.access_token}}
  }));
  const names = (await client.listTools()).tools.map(tool => tool.name).sort();
  assert.deepEqual(names, ['cancel','preview','result','status','submit'].map(x=>'jh_gemini_media_'+x));
  const cases = [
    {kind:'analysis',taskRef:'test-video',requestId:'fixture-analysis',sourceUrl:'https://www.youtube.com/watch?v=HajzDPwzCxc',startSeconds:20,endSeconds:30,userRequest:'이 구간 조명을 분석해줘',prompt:'조명의 위치'},
    {kind:'generation',taskRef:'test-photo',requestId:'fixture-generation',durationSeconds:5,userRequest:'제주 파도 5초 영상 만들어 줘',prompt:'제주 파도'}
  ];
  for (const request of cases) {
    const reply = await client.callTool({name:'jh_gemini_media_preview', arguments:{request}});
    assert.deepEqual(JSON.parse(reply.content[0].text), {ok:true,kind:request.kind,paidRequestSent:false});
  }
  assert.deepEqual(quotes,cases);
});
