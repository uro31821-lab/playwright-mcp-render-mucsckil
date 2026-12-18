/** Real generated owner host + authenticated MCP over loopback HTTP.
 * Isolated synthetic owner/volume/token only. Gemini has NO key, and the child
 * rejects any non-loopback fetch. No production boot, paid API or phone calls.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const LABEL = 'JH_GEMINI_OWNER_HTTP ';
const PROBE = String.raw`
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {createHash, randomBytes} from 'node:crypto';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {CallToolResultSchema} from '@modelcontextprotocol/sdk/types.js';

const ROOT = process.argv[1], data = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const imp = file => import(pathToFileURL(file).href);
const stationEnabled = process.env.JH_STATION_STATUS_OAUTH === '1';

async function checkStation(base, config, media = false) {
  const prefix = media ? '/station/media' : '/station';
  const resource = prefix + '/mcp';
  const metadata = '/.well-known/oauth-protected-resource' + resource;
  const asMetadata = '/.well-known/oauth-authorization-server' + prefix;
  const authorize = prefix + '/oauth/authorize';
  const token = prefix + '/oauth/token';
  const proof = await fetch(base + '/.well-known/google-connected-apps', {redirect: 'error'});
  if (stationEnabled && process.env.JH_GOOGLE_CONNECTED_APPS_VERIFICATION_JSON) {
    assert.equal(proof.status, 200);
    assert.deepEqual(await proof.json(), {verification_tokens: ['public-host-fixture']});
  } else {
    assert.equal(proof.status, 404);
    await proof.body?.cancel();
  }
  if (!stationEnabled) {
    for (const route of [metadata, asMetadata, resource, authorize, token]) {
      const response = await fetch(base + route, {redirect: 'error'});
      assert.equal(response.status, 404, 'disabled station route ' + route);
      await response.body?.cancel();
    }
    return 'disabled';
  }

  const scope = media ? 'jh.station.media' : 'jh.station.status';
  const origin = config.serverOrigin;
  const unauthenticated = await fetch(base + resource);
  assert.equal(unauthenticated.status, 401);
  assert(unauthenticated.headers.get('www-authenticate')?.includes('resource_metadata="' + origin + metadata + '"'));
  await unauthenticated.body?.cancel();
  const documents = await Promise.all([metadata, asMetadata].map(async route => {
    const response = await fetch(base + route, {redirect: 'error'});
    assert.equal(response.status, 200);
    return response.json();
  }));
  const [resourceDoc, issuerDoc] = documents;
  assert.equal(resourceDoc.resource, origin + resource);
  assert.deepEqual(resourceDoc.authorization_servers, [origin + prefix]);
  assert.deepEqual(resourceDoc.scopes_supported, [scope]);
  assert.equal(issuerDoc.issuer, origin + prefix);
  assert.equal(issuerDoc.authorization_endpoint, origin + authorize);
  assert.equal(issuerDoc.token_endpoint, origin + token);
  assert.deepEqual(issuerDoc.code_challenge_methods_supported, ['S256']);
  assert.deepEqual(issuerDoc.scopes_supported, [scope]);

  const app = process.env.JH_STATION_GOOGLE_CONNECTED_APP_JSON ?
    JSON.parse(process.env.JH_STATION_GOOGLE_CONNECTED_APP_JSON) : null;
  const clientSecret = app?.clientSecretSource === 'environment' ? process.env.JH_STATION_GEMINI_CLIENT_SECRET : app?.clientSecret;
  const clientId = app?.clientId ?? 'https://antigravity.google/oauth/client-metadata.json';
  const redirectUri = app?.redirectUris[0] ?? 'https://antigravity.google/oauth-callback';
  const nested = await fetch(base + prefix + '/.well-known/oauth-authorization-server', {redirect:'error'});
  if (app) {
    assert.equal(nested.status,200);
    assert.deepEqual(await nested.json(),issuerDoc);
  } else assert.equal(nested.status,404);
  const verifier = randomBytes(32).toString('base64url');
  const state = app ? randomBytes(4093).toString('hex') + '+/%=&?' : randomBytes(32).toString('hex');
  const authorizeParams = new URLSearchParams({response_type: 'code', client_id: clientId,
    redirect_uri: redirectUri, scope, resource: resourceDoc.resource, state, code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url')});
  async function openConsent(params) {
    const screen = await fetch(base + authorize + '?' + params, {redirect: 'error'});
    assert.equal(screen.status, 200);
    const cookie = screen.headers.getSetCookie().find(header => /^__Host-jh_station_consent(?:_[a-f0-9]{32})?=[a-f0-9]{64};/.test(header));
    assert(cookie, 'owner consent must establish the secure nonce-bound cookie');
    const html = await screen.text();
    if (media) assert.ok(html.includes('API 요금') && html.includes('영비서와 편비서'));
    else assert.ok(html.includes((app ? 'Gemini' : 'Antigravity') + '에서 JH 연결 상태를 조회할까요?'));
    const nonce = html.match(/\bdata-nonce="([a-f0-9]{64})"/)?.[1];
    const csrf = html.match(/\bname="csrf"\s+value="([a-f0-9]{64})"/)?.[1];
    assert(nonce && csrf, 'the owner form must render the nonce and CSRF fields');
    return {cookie, nonce, csrf};
  }
  // A cancellation hands control back to the registered app without signing in.
  for (const originalState of [state, null]) {
    const params = new URLSearchParams(authorizeParams);
    if (originalState === null) params.delete('state');
    const page = await openConsent(params);
    const denied = await fetch(base + prefix + '/oauth/consent', {method: 'POST', redirect: 'manual',
      headers: {Origin: origin, Cookie: page.cookie.split(';')[0], 'Sec-Fetch-Site': 'same-origin'},
      body: new URLSearchParams({csrf: page.csrf, decision: 'deny'})});
    assert.equal(denied.status, 302);
    const callback = new URL(denied.headers.get('location'));
    assert.equal(callback.origin + callback.pathname, redirectUri);
    assert.equal(callback.searchParams.get('error'), 'access_denied');
    assert.equal(callback.searchParams.get('iss'), issuerDoc.issuer);
    assert.equal(callback.searchParams.get('state'), originalState);
    assert.equal(callback.searchParams.has('code'), false);
    await denied.body?.cancel();
  }
  const {cookie, nonce, csrf} = await openConsent(authorizeParams);

  // Supply a local signing certificate only inside this isolated child. The
  // actual Google library verifies the RSA signature, issuer, audience and time;
  // the owner's production verifier checks its configured subject and nonce.
  const {jwt, cert} = await imp(ROOT + '/owner-enrollment/integration-fixture.mjs');
  const {OAuth2Client} = createRequire(ROOT + '/owner-enrollment/package.json')('google-auth-library');
  const certsMethod = OAuth2Client.prototype.getFederatedSignonCertsAsync;
  let keyLookups = 0, approved;
  try {
    OAuth2Client.prototype.getFederatedSignonCertsAsync = async () => {
      keyLookups++;
      return {certs: {fixture: cert}, format: 'PEM'};
    };
    const now = Math.floor(Date.now() / 1000);
    const credential = jwt({iss: 'https://accounts.google.com', aud: data.input.googleWebClientId,
      azp: data.input.googleWebClientId, sub: data.input.ownerSubject, iat: now, exp: now + 180, nonce});
    approved = await fetch(base + prefix + '/oauth/consent', {method: 'POST', redirect: 'manual',
      headers: {Origin: origin, Cookie: cookie.split(';')[0], 'Sec-Fetch-Site': 'same-origin'},
      body: new URLSearchParams({decision: 'approve', csrf, credential})});
  } finally {
    OAuth2Client.prototype.getFederatedSignonCertsAsync = certsMethod;
  }
  assert.equal(keyLookups, 1);
  assert([302, 303].includes(approved.status), 'approved consent must redirect to registered client');
  const callback = new URL(approved.headers.get('location'));
  assert.equal(callback.origin + callback.pathname, redirectUri);
  assert(callback.searchParams.get('state') === state, 'state must survive consent');
  const code = callback.searchParams.get('code');
  assert(code, 'client callback must receive the authorization code');
  await approved.body?.cancel();
  const exchanged = await fetch(base + token, {method: 'POST', redirect: 'error',
    body: new URLSearchParams({grant_type: 'authorization_code', client_id: clientId, redirect_uri: redirectUri,
      code, code_verifier: verifier, resource: resourceDoc.resource, ...(clientSecret ? {client_secret:clientSecret} : {})})});
  assert.equal(exchanged.status, 200);
  const grant = await exchanged.json();
  assert.equal(grant.scope, scope);
  assert.equal(String(grant.token_type).toLowerCase(), 'bearer');
  assert.equal(typeof grant.access_token, 'string');
  assert.equal(Object.hasOwn(grant, 'refresh_token'), false);

  const station = new Client({name: 'jh-station-local-integration-test', version: '1.0'}, {capabilities: {}});
  try {
    await station.connect(new StreamableHTTPClientTransport(new URL(base + resource), {
      requestInit: {headers: {Authorization: 'Bearer ' + grant.access_token}}
    }));
    const tools = await station.listTools();
    if (media) {
      assert.deepEqual(tools.tools.map(tool => tool.name).sort(),
        ['cancel','preview','result','status','submit'].map(key => 'jh_gemini_media_' + key));
      for (const request of [
        {kind:'analysis', requestId:'personal-analysis', taskRef:'sample-a', userRequest:'지정 구간 분석', prompt:'조명을 설명해줘', sourceUrl:'https://www.youtube.com/watch?v=HajzDPwzCxc', startSeconds:20,endSeconds:30},
        {kind:'generation',requestId:'personal-generation',taskRef:'sample-b', userRequest:'제주 파도 5초 영상 만들어 줘', prompt:'제주 파도', durationSeconds:5}
      ]) {
        const response = await station.callTool({name:'jh_gemini_media_preview',arguments:{request}});
        const quote = JSON.parse(response.content[0].text);
        assert.equal(quote.state,'PLANNED',JSON.stringify(quote));
        assert.equal(quote.paidRequestSent,false);
        assert.ok(quote.quoteId);
      }
      return 'owner_consent_and_both_media_quotes_received';
    }
    assert.deepEqual(tools.tools.map(tool => tool.name), ['jh_gemini_media_status']);
    const status = await station.callTool({name: tools.tools[0].name, arguments: {}});
    assert.equal(CallToolResultSchema.safeParse(status).success, true);
    assert.notEqual(status.isError, true);
    assert.equal(status.content.length, 1);
    assert.equal(status.content[0].type, 'text');
    assert.deepEqual(JSON.parse(status.content[0].text), {
      ok: true, features: {analysis: {enabled: process.env.JH_GEMINI_ANALYSIS_ENABLED === '1'},
        generation: {enabled: process.env.JH_GEMINI_GENERATION_ENABLED === '1'}}, hardBillingCapGuaranteed: false
    });
    return 'owner_consent_and_scoped_status_received';
  } finally {
    await station.close();
  }
}
const originalFetch = globalThis.fetch;
const notebookFixture = await imp(ROOT + '/notebooklm/test-fixtures/catalog-probe.mjs');
const stationWebFixture = await imp(ROOT + '/station-web/test-fixtures/catalog-probe.mjs');
let externalFetchAttempts = 0, notebookDownloads = 0;
globalThis.fetch = async (input, options) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (url.href === notebookFixture.syntheticUrl) {
    notebookDownloads++;
    assert.equal(options.redirect,'error');
    assert.equal(options.credentials,'omit');
    assert.deepEqual(Object.keys(options.headers),['accept']);
    return new Response(notebookFixture.syntheticPdf,{headers:{'content-type':'application/pdf'}});
  }
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') {
    externalFetchAttempts++;
    throw new Error('SYNTHETIC_TEST_EXTERNAL_FETCH_FORBIDDEN');
  }
  return originalFetch(input, options);
};
assert.equal(process.env.GEMINI_API_KEY, undefined);
const {buildCleanRestartRelease56} = await imp(ROOT + '/deployment/durable-clean-restart-news-review-entry.mjs');
const releaseFile = buildCleanRestartRelease56().file;
const release = await imp(releaseFile);
const {buildGeminiMediaOwnerEntrypoint, main} = await imp(ROOT + '/gemini-media/gemini-owner-entry.mjs');
const useMedia = process.env.JH_GEMINI_ANALYSIS_ENABLED === '1' || process.env.JH_GEMINI_GENERATION_ENABLED === '1';
if (stationEnabled && !useMedia) {
  assert.equal(process.env.JH_GEMINI_OPERATOR_ENABLE, undefined);
  assert.equal(process.env.JH_GEMINI_MEDIA_PROVISION, undefined);
  await assert.rejects(main(), error => error.code === 'GEMINI_PRODUCTION_MAIN_FORBIDS_CI');
}
const built = useMedia || stationEnabled ? await buildGeminiMediaOwnerEntrypoint(ROOT, process.env,
  {baseMode: process.env.JH_GEMINI_TEST_BASE_MODE || 'durable'}) : release.buildDurableRoutedOperationalEntrypoint(ROOT);
if (stationEnabled && !useMedia) {
  assert.deepEqual(readFileSync(built.registeredBootstrapFile), readFileSync(ROOT + '/deployment/life-registered-bootstrap.mjs'));
}
const {validateOwnerConfiguration, loadOwnerKey} = await imp(ROOT + '/deployment/owner-config.mjs');
const {takeStorageSecrets, materializeStorageKeys} = await imp(ROOT + '/deployment/storage-secret-bridge.mjs');
const {prepareOperationalStorage} = await imp(ROOT + '/deployment/operational-service-entry.mjs');
const {startUnifiedOwnerServer} = await imp(built.unifiedFile);
const config = validateOwnerConfiguration(data.input);
const secrets = takeStorageSecrets({
  JH_OWNER_STORAGE_SECRET: Buffer.alloc(32, 61).toString('base64'),
  JH_LIFE_STORAGE_SECRET: Buffer.alloc(32, 62).toString('base64')
});
const files = materializeStorageKeys(config, secrets, data.keys);
secrets.owner.fill(0); secrets.life.fill(0);
const prepared = prepareOperationalStorage(config, files, {confirmation: 'EXPLICIT_ONE_TIME',
  storageObservations: data.observations});
const key = loadOwnerKey(files.ownerKeyFile, config);
let running = null, client = null;
try {
  const cutover = release.prepareOrVerifyDurableRelease({config, key,
    storageObservations: data.observations, mode: release.INITIAL_MODE});
  running = await startUnifiedOwnerServer({config, key, lifeStorage: prepared.lifeStorage,
    storageObservations: data.observations, port: 0, bindAddress: '127.0.0.1'});
  const base = 'http://127.0.0.1:' + running.port;
  const stationOutcome = await checkStation(base, config);
  if (stationEnabled && process.env.JH_STATION_GOOGLE_CONNECTED_APP_JSON && useMedia) {
    assert.equal(await checkStation(base, config, true),'owner_consent_and_both_media_quotes_received');
  }
  const legacyMetadata = '/.well-known/oauth-protected-resource';
  const legacyResponse = await fetch(base + legacyMetadata);
  assert.equal(legacyResponse.status, 200);
  assert.deepEqual(await legacyResponse.json(), {resource:config.serverOrigin,
    authorization_servers:[config.serverOrigin], scopes_supported:['jh.secure'],
    resource_documentation:config.serverOrigin + '/health'});
  const bareMetadata = await fetch(base + legacyMetadata + '/mcp', {redirect:'error'});
  assert.equal(bareMetadata.status, 404);
  await bareMetadata.body?.cancel();
  for (const suffix of ['', '?catalog=103']) {
    const reply = await fetch(base + '/mcp' + suffix);
    assert.equal(reply.status, 401);
    assert.equal(reply.headers.get('www-authenticate'), 'Bearer resource_metadata="' +
      config.serverOrigin + legacyMetadata + '", scope="jh.secure", error="invalid_token", error_description="OAuth connection required"');
    await reply.body?.cancel();
  }
  const health = await fetch(base + '/health');
  const unauth = await fetch(base + '/mcp');
  const wrongBearer = await fetch(base + '/mcp', {headers: {Authorization: 'Bearer WRONG_SYNTHETIC_TOKEN'}});
  assert.equal(health.status, 200);
  assert.equal(unauth.status, 401);
  assert.equal(wrongBearer.status, 401);
  client = new Client({name: 'jh-gemini-owner-loopback-test', version: '0.0.1'}, {capabilities: {}});
  await client.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp'), {
    requestInit: {headers: {Authorization: 'Bearer ' + process.env.LIFE_HUB_TOKEN}}
  }));
  const list = await client.listTools();
  const names = list.tools.map(x => x.name);
  const mediaNames = names.filter(name => name.startsWith('jh_gemini_media_')).sort();
  const expectedNames = ['jh_gemini_media_cancel', 'jh_gemini_media_preview', 'jh_gemini_media_result',
    'jh_gemini_media_status', 'jh_gemini_media_submit'];
  const analysis = process.env.JH_GEMINI_ANALYSIS_ENABLED === '1';
  const generation = process.env.JH_GEMINI_GENERATION_ENABLED === '1';
  assert.deepEqual(mediaNames, analysis || generation ? expectedNames : []);
  assert(names.includes('life_status'), 'existing owner tool must remain registered');
  assert(names.includes('life_guide13_catalog'), 'existing guide catalog must remain registered');

  // Inspect the raw response, since a client schema can discard unknown fields.
  // The active App uses /mcp; retain the older bundled query variant as a regression.
  let rawCatalogCount = null, fullPeerContractVerified = false;
  if (analysis || generation || stationEnabled) {
    const withoutTopLevelSchemes = tools => tools.map(({securitySchemes, ...tool}) => tool);
    for (const suffix of ['', '?catalog=103']) {
      const rawResponse = await fetch(base + '/mcp' + suffix, {method: 'POST', headers: {
        Authorization: 'Bearer ' + process.env.LIFE_HUB_TOKEN,
        'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': '2024-11-05'
      }, body: JSON.stringify({jsonrpc: '2.0', id: 'raw-catalog-fixture', method: 'tools/list', params: {}})});
      assert.equal(rawResponse.status, 200);
      const raw = await rawResponse.json();
      const tools = raw.result.tools;
      assert.deepEqual(withoutTopLevelSchemes(tools), withoutTopLevelSchemes(list.tools),
        'raw output and parsed client must preserve all existing catalog fields');
      for (const tool of tools) {
        assert.deepEqual(tool.securitySchemes, tool._meta.securitySchemes,
          tool.name + ': final JSON must advertise the same OAuth schemes at both locations');
      }
      rawCatalogCount = tools.length;
      if (process.env.JH_PEER_PREPARATION_NOTICE_JSON) {
        const contract = JSON.parse(readFileSync(ROOT + '/catalog-diagnostics/catalog-contract.fixture.json', 'utf8'));
        const display = ['life_android_prepare_example_display', 'life_android_compare_example_display'];
        assert.deepEqual(tools.map(tool => tool.name).sort(), [...contract.fullPeerToolNames, ...display].sort());
        for (const name of display) {
          const item = tools.find(t => t.name === name);
          const fields = name === display[0] ? ['command_id'] : ['command_id', 'task_digest'];
          assert.deepEqual(Object.keys(item.inputSchema.properties).sort(), fields);
          assert.deepEqual([...item.inputSchema.required].sort(), fields);
          assert.equal(item.annotations.readOnlyHint, true);
        }
        assert(contract.preservedToolNames.every(name => tools.some(tool => tool.name === name)),
          'every original 93 tool name must remain registered');
        for (const [name, expectedHash] of Object.entries(contract.changedDescriptionSha256)) {
          const description = tools.find(tool => tool.name === name).description;
          assert.equal(createHash('sha256').update(description).digest('hex'), expectedHash,
            name + ': current description must survive final catalog processing');
        }
        const workInput = tools.find(tool => tool.name === 'jh_ask_peer').inputSchema.properties.workInput;
        const branches = workInput.anyOf || workInput.oneOf;
        assert.equal(branches.length, 20, 'current workInput contract has 20 branches');
        // The document-list dates use the same Unicode predicate at runtime,
        // not a flag-dependent JSON Schema pattern on the wire.
        const documentBranch = branches.find(b => b.properties?.as_of && b.properties?.requirements);
        assert(documentBranch);
        const peerSchema = tools.find(tool => tool.name === 'jh_ask_peer').inputSchema;
        const resolve = s => s.$ref ? s.$ref.slice(2).split('/').reduce((v,k) =>
          v[k.replace(/~1/g,'/').replace(/~0/g,'~')], peerSchema) : s;
        for (const dateSchema of [documentBranch.properties.as_of,
          documentBranch.properties.requirements.items.properties.issued_on_or_after,
          documentBranch.properties.documents.items.properties.issued_on,
          documentBranch.properties.documents.items.properties.valid_until]) {
          const value = resolve(dateSchema.anyOf?.find(s=>s.type!=='null') ?? dateSchema);
          assert.equal(value.type,'string');
          assert.equal(value.minLength,1);
          assert.equal(value.maxLength,32);
          assert.equal(Object.hasOwn(value,'pattern'),false,
            'Unicode flag-dependent regex must not be serialized into the catalog');
        }
        assert.deepEqual(branches.map(branch => [...(branch.required || [])].sort()).sort(), contract.workInputRequiredFields);
        const reservation = tools.find(tool => tool.name === 'life_reservation_link_assistant');
        assert(reservation.inputSchema.properties.links.items.properties.source_kind.enum.includes(contract.reservationRequiredSource));
        fullPeerContractVerified = true;
      }
    }
  }

  // Also exercise the query URL found in the bundled connection file. Neither
  // local endpoint test alone certifies ChatGPT's collection or storage result.
  const catalogClient = new Client({name: 'jh-gemini-catalog-103-probe', version: '0.0.1'}, {capabilities: {}});
  try {
    await catalogClient.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp?catalog=103'), {
      requestInit: {headers: {Authorization: 'Bearer ' + process.env.LIFE_HUB_TOKEN}}
    }));
    const catalogList = await catalogClient.listTools();
    if(process.env.JH_PEER_PREPARATION_NOTICE_JSON){
      await notebookFixture.checkCatalog({base,config,catalogClient,downloads:()=>notebookDownloads});
      await stationWebFixture.checkStationCatalog({base,config,catalogClient});
    }
    const catalogNames = catalogList.tools.map(x => x.name);
    const listedGemini = catalogNames.filter(x => x.startsWith('jh_gemini_media_')).sort();
    assert.deepEqual(listedGemini, mediaNames, 'catalog=103 must expose exactly the same Gemini tools as /mcp');
    assert(catalogNames.includes('life_status'), 'catalog=103 must preserve existing JH tools');
    assert(catalogNames.includes('life_guide13_catalog'), 'catalog=103 must preserve the guide catalog');
    if (analysis || generation) {
      const localStatus = await catalogClient.callTool({name: 'jh_gemini_media_status', arguments: {}});
      assert.equal(CallToolResultSchema.safeParse(localStatus).success, true);
      const payload = JSON.parse(localStatus.content.find(x => x.type === 'text')?.text || '{}');
      assert.equal(payload.ok, true, 'catalog=103 status must remain callable without a provider request');
      assert.equal(payload.hardBillingCapGuaranteed, false);
      assert.equal(payload.providerCreditBalanceUsd, null);
    }
  } finally {
    await catalogClient.close();
  }

  if (process.env.JH_EBISEO_AUDIO_ENABLE) {
    assert(names.includes('life_android_audio_status'), 'existing audio tool must remain registered');
  }
  const value = async (name, args = {}) => {
    const reply = await client.callTool({name, arguments: args});
    assert.equal(CallToolResultSchema.safeParse(reply).success, true);
    assert.notEqual(reply.isError, true, JSON.stringify(reply));
    const text = reply.content.find(x => x.type === 'text')?.text;
    assert.equal(typeof text, 'string');
    return JSON.parse(text);
  };
  const outcomes = {};
  if (analysis || generation) {
    const status = await value('jh_gemini_media_status');
    assert.equal(status.ok, true, 'generated registrar must reach pre-listen-installed service');
    assert.equal(status.features.analysis.enabled, analysis);
    assert.equal(status.features.generation.enabled, generation);
    assert.equal(status.features.analysis.blockedBy, analysis ? 'BLOCKED_AUTH' : 'GEMINI_FEATURE_DISABLED');
    assert.equal(status.features.generation.blockedBy, generation ? 'BLOCKED_AUTH' : 'GEMINI_FEATURE_DISABLED');
    assert.equal(status.accountedApiCostUsd, 0);
    assert.equal(status.heldApiCostUsd, 0);
    for (const kind of ['analysis', 'generation']) {
      const input = {kind, requestId: 'owner_http_' + kind, taskRef: 'owner_http_task_' + kind,
        userRequest: kind === 'analysis' ? '이 유튜브 영상 분석해줘' : '제주 바다 영상 만들어줘',
        prompt: kind === 'analysis' ? '요청한 구간의 내용을 설명해줘.' : '제주 바다를 보여 주는 짧은 영상.',
        ...(kind === 'analysis' ? {sourceUrl: 'https://www.youtube.com/watch?v=abcdefghijk', endSeconds: 60} : {})};
      const enabled = kind === 'analysis' ? analysis : generation;
      const expected = enabled ? 'BLOCKED_AUTH' : 'GEMINI_FEATURE_DISABLED';
      const preview = await value('jh_gemini_media_preview', {request: input});
      assert.equal(preview.ok, true);
      assert.equal(preview.blockedBy, expected);
      assert.equal(preview.readyToSubmit, false);
      assert.equal(preview.paidRequestSent, false);
      const submitted = await value('jh_gemini_media_submit', {request: input, quoteId: preview.quoteId});
      assert.equal(submitted.ok, false); assert.equal(submitted.code, expected);
      assert.equal(submitted.paidRequestSent, false);
      const stored = await value('jh_gemini_media_status', {requestId: input.requestId});
      assert.equal(stored.requestId, input.requestId);
      assert.equal(stored.state, 'PLANNED');
      assert.equal(stored.billingStatus, 'NOT_SUBMITTED');
      const cancelled = await value('jh_gemini_media_cancel', {requestId: input.requestId});
      assert.equal(cancelled.state, 'CANCELLED');
      outcomes[kind] = expected;
    }
    const after = await value('jh_gemini_media_status');
    assert.equal(after.accountedApiCostUsd, 0);
    assert.equal(after.heldApiCostUsd, 0);
    assert.equal(after.unresolvedRequests, 0);
  }
  const legacy = await value('life_guide13_catalog');
  assert.equal(legacy.external_effect_status, 'NOT_EXECUTED');
  assert.equal(cutover.initializedNow, true);
  assert.equal(running.durableCircuitInstalled, true);
  assert.equal(running.lifeRuntimeInstalled, true);
  assert.equal(running.trustCreated, false);
  assert.equal(running.sessionCreated, false);
  assert.equal(externalFetchAttempts, 0);
  console.log('JH_GEMINI_OWNER_HTTP ' + JSON.stringify({health: health.status, noAuth: unauth.status,
    wrongBearer: wrongBearer.status, mediaTools: mediaNames.length, analysis, generation, outcomes,
    rawCatalogCount, fullPeerContractVerified,
    stationOutcome, externalFetchAttempts, legacyToolsPreserved: true, durable: running.durableCircuitInstalled,
    lifeRuntime: running.lifeRuntimeInstalled, synthetic: true, phone: false, render: false}));
} finally {
  try {await client?.close();} catch {}
  key.fill(0);
  try {await running?.close();} catch {}
}
`;

const cases = [
  {name: 'default OFF', env: {}, analysis: false, generation: false},
  {name: 'analysis ON, generation OFF', env: {JH_GEMINI_ANALYSIS_ENABLED: '1', JH_GEMINI_GENERATION_ENABLED: '0'}, analysis: true, generation: false},
  {name: 'station-only without media operator, provision, API key or Gemini tools', env: {
    JH_STATION_STATUS_OAUTH: '1',
    JH_GOOGLE_CONNECTED_APPS_VERIFICATION_JSON: '{"verification_tokens":["public-host-fixture"]}'
  }, analysis: false, generation: false, station: true},
  {name: 'opted-in station owner consent and read-only OAuth status', env: {
    JH_GEMINI_ANALYSIS_ENABLED: '1', JH_STATION_STATUS_OAUTH: '1'
  }, analysis: true, generation: false, station: true},
  {name: 'private Connected Console profile, owner approval, read-only tool list and one status call', env: {
    JH_STATION_STATUS_OAUTH:'1', JH_STATION_GOOGLE_CONNECTED_APP_JSON:JSON.stringify({
      clientId:'jh-private-host-fixture',clientSecret:'local-fixture-value',
      redirectUris:['https://oauth-redirect-sandbox.googleusercontent.com/r/local-test-fixture']})
  }, analysis:false,generation:false,station:true},
  {name: 'personal Gemini profile with a separately stored secret can read status', env: {
    JH_STATION_STATUS_OAUTH: '1', JH_STATION_GEMINI_CLIENT_SECRET: 'private-test-fixture',
    JH_STATION_GOOGLE_CONNECTED_APP_JSON: JSON.stringify({
      clientId: 'personal-host-fixture', clientSecretSource: 'environment',
      redirectUris: ['https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-fixture']})
  }, analysis:false, generation:false, station:true},
  {name: 'personal Gemini uses separate owner consent to quote both media assistants', env: {
    JH_STATION_STATUS_OAUTH:'1', JH_GEMINI_ANALYSIS_ENABLED:'1', JH_GEMINI_GENERATION_ENABLED:'1',
    JH_STATION_GOOGLE_CONNECTED_APP_JSON: JSON.stringify({clientId:'personal-media-fixture',clientSecret:'personal-test-fixture',
      redirectUris:['https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-fixture']})
  }, analysis:true,generation:true,station:true},
  {name: 'generation ON, analysis OFF; pending approval parent', env: {JH_GEMINI_ANALYSIS_ENABLED: '0', JH_GEMINI_GENERATION_ENABLED: '1', JH_GEMINI_TEST_BASE_MODE: 'pending-approval'}, analysis: false, generation: true},
  {name: 'both ON; followup parent', env: {JH_GEMINI_ANALYSIS_ENABLED: '1', JH_GEMINI_GENERATION_ENABLED: '1', JH_GEMINI_TEST_BASE_MODE: 'followup'}, analysis: true, generation: true},
  {name: 'both ON; complete audio-camera-peer parent', env: {
    JH_CATALOG_DIAGNOSTICS: '1',
    // Catalog registration only; the probe refuses every external fetch.
    JH_EVIDENCE_SEARCH_ENABLED: '1', PERPLEXITY_API_KEY: 'SYNTHETIC_CATALOG_ONLY_NO_PROVIDER_KEY',
    JH_NEWS_FULLTEXT_REVIEW_ENABLED: '1', JH_NEWS_FULLTEXT_CATALOG_SCOPE: 'CI_SYNTHETIC_LOCAL_ONLY',
    JH_GEMINI_ANALYSIS_ENABLED: '1', JH_GEMINI_GENERATION_ENABLED: '1', JH_GEMINI_TEST_BASE_MODE: 'audio',
    JH_EBISEO_AUDIO_ENABLE: 'EXPLICIT_EBISEO_AUDIO_V05',
    JH_MOBILE_WEB_13_MODE: 'EXPLICIT_SIGNED_ANDROID_RIGHT_13_V1',
    JH_STAGE26_SIGNED_COMPLETION_ACK: 'EXPLICIT_IDENTICAL_SIGNED_RESULT_V1',
    JH_STAGE40_OWNER_ADMISSION_DIAGNOSTICS: 'EXPLICIT_ORIGINAL_OWNER_REASON_V1',
    JH_STAGE41_COMMAND_LIFECYCLE_DIAGNOSTICS: 'EXPLICIT_SIGNED_COMMAND_CAUSE_V1',
    JH_STAGE44_DEVICE_FOCUS: 'EXPLICIT_SIGNED_WORKFLOW_FOCUS_V1',
    JH_MOBILE13_COMMAND_DIAGNOSTICS: 'EXPLICIT_OWNER_DEVICE_READ_ONLY_V1',
    JH_KABISEO_CAMERA_ENABLE: 'EXPLICIT_KABISEO_CAMERA_V0256',
    JH_PEER_PREPARATION_NOTICE_JSON: '{"event":"Synthetic test event","pickup":"Synthetic test counter"}'
  }, analysis: true, generation: true}
];

// Production combines the peer worker with the separately scoped read-only
// station issuer. Testing these flags only in separate profiles misses routing
// collisions even when the tool catalog and each isolated handler both pass.
const peerParentCase = cases.find(c => c.env.JH_PEER_PREPARATION_NOTICE_JSON);
cases.push({...peerParentCase,
  name: 'station read-only OAuth and public web worker on the complete peer parent',
  env: {...peerParentCase.env, JH_STATION_STATUS_OAUTH: '1'}, station: true});

for (const c of cases) test('real generated owner HTTP: ' + c.name, {timeout: 60000}, () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'jh-gemini-owner-http-'));
  const mount = path.join(directory, 'mount');
  mkdirSync(mount, {mode: 0o700});
  mkdirSync(path.join(mount, 'jh-pc-bootstrap'), {mode: 0o700});
  const fixture = path.join(directory, 'fixture.json');
  const input = {version: 1, serverOrigin: 'https://jh-secure-bridge-fix4.onrender.com',
    catalogDigest: 'a777e1a88a0b7633ba983ca3054d2eb28f3b9c41596e0a46b93597d478a42ca1',
    googleWebClientId: 'jh-gemini-offline.apps.googleusercontent.com',
    allowedPresenterClientIds: ['jh-gemini-offline.apps.googleusercontent.com'],
    ownerSubject: 'jh-gemini-synthetic-owner', ownerLabel: 'Synthetic Gemini Owner',
    storageMount: mount, storageEpoch: 'gemini_synthetic_20261127'};
  const observations = {mountInfo: '1 0 8:1 / ' + mount + ' rw - ext4 /dev/synthetic rw', filesystemType: 0xef53};
  writeFileSync(fixture, JSON.stringify({input, observations, keys: path.join(directory, 'keys')}), {mode: 0o600});
  try {
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', PROBE, ROOT, fixture], {
      cwd: path.resolve(ROOT, '..'), encoding: 'utf8', timeout: 45000, maxBuffer: 8 * 1024 * 1024,
      env: {PATH: process.env.PATH,
        CI: 'true', NODE_ENV: 'test',
        LIFE_HUB_TOKEN: 'GEMINI_SYNTHETIC_LOOPBACK_TOKEN_ONLY_20261127',
        JH_OWNER_DEFER_LISTEN: '1',
        ...(c.analysis || c.generation ? {JH_GEMINI_OPERATOR_ENABLE: 'EXPLICIT_GEMINI_MEDIA_OWNER_V1',
          JH_GEMINI_MEDIA_PROVISION: 'INITIALIZE_EXISTING_LIFE_DB_V1'} : {}), ...c.env}
    });
    assert.equal(run.status, 0, c.name + '\n' + run.stderr + '\n' + run.stdout);
    const line = run.stdout.split('\n').find(x => x.startsWith(LABEL));
    assert(line, 'no real owner HTTP receipt');
    const receipt = JSON.parse(line.slice(LABEL.length));
    assert.equal(receipt.health, 200);
    assert.equal(receipt.noAuth, 401);
    assert.equal(receipt.wrongBearer, 401);
    assert.equal(receipt.mediaTools, c.analysis || c.generation ? 5 : 0);
    assert.equal(receipt.analysis, c.analysis); assert.equal(receipt.generation, c.generation);
    assert.equal(receipt.externalFetchAttempts, 0);
    assert.equal(receipt.stationOutcome, c.station ? 'owner_consent_and_scoped_status_received' : 'disabled');
    assert.equal(receipt.legacyToolsPreserved, true);
    assert.equal(receipt.fullPeerContractVerified, !!c.env.JH_PEER_PREPARATION_NOTICE_JSON);
    const diagnostics = run.stdout.split('\n').filter(line => line.startsWith('JH_CATALOG_DIAGNOSTIC '))
      .map(line => JSON.parse(line.slice('JH_CATALOG_DIAGNOSTIC '.length)));
    if (c.env.JH_CATALOG_DIAGNOSTICS === '1') {
      assert(diagnostics.length >= 2, 'both actual App and bundled query catalogs must produce local receipts');
      for (const record of diagnostics) {
        assert.equal(record.event, 'local_http_finish'); assert.equal(record.captureState, 'complete_catalog_json');
        assert.equal(record.catalog.toolCount, receipt.rawCatalogCount);
        assert.equal(record.catalog.mirroredSchemeCount, receipt.rawCatalogCount);
        assert.equal(record.catalog.conflictingSchemeCount, 0);
        assert.equal(record.peerReceiptVerified, false); assert.equal(record.hostCatalogStorageVerified, false);
        assert.match(record.runtimeSha256, /^[a-f0-9]{64}$/);
        assert.match(record.ownerSetupLockSha256, /^[a-f0-9]{64}$/);
      }
      const serialized = JSON.stringify(diagnostics);
      for (const secret of ['GEMINI_SYNTHETIC_LOOPBACK_TOKEN_ONLY_20261127', 'Synthetic test counter',
        'private-test-fixture', 'WRONG_SYNTHETIC_TOKEN', 'raw-catalog-fixture']) assert(!serialized.includes(secret));
    } else assert.equal(diagnostics.length, 0, 'diagnostics must remain silent unless explicitly enabled');
    assert.equal(receipt.durable, true); assert.equal(receipt.lifeRuntime, true);
    assert.equal(receipt.synthetic, true); assert.equal(receipt.phone, false); assert.equal(receipt.render, false);
    if (c.analysis || c.generation) {
      assert.equal(receipt.outcomes.analysis, c.analysis ? 'BLOCKED_AUTH' : 'GEMINI_FEATURE_DISABLED');
      assert.equal(receipt.outcomes.generation, c.generation ? 'BLOCKED_AUTH' : 'GEMINI_FEATURE_DISABLED');
    }
  } finally {rmSync(directory, {recursive: true, force: true});}
});
