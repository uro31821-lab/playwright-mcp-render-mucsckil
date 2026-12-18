/** Child-only fixture: real generated server, synthetic identity and loopback. */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {createHash, randomBytes} from 'node:crypto';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {revenueFixture, syntheticMetadata} from '../fixtures.mjs';
import {RESOURCE_URI, LEGACY_RESOURCE_URI, RESOURCE_MIME, TOOL_NAME} from '../bridge.mjs';
import {TOOL_NAME as TROPICAL_TOOL_NAME} from '../tropical/bridge.mjs';
import {checkTropicalCatalog, checkTropicalOwner} from './tropical-http-checks.mjs';
import {TOOL_NAME as OPS_TOOL_NAME} from '../ops/bridge.mjs';
import {checkOpsCatalog, checkOpsOwner} from './ops-http-checks.mjs';
import {TOOL_NAME as CHOICES_TOOL_NAME, RESOLVE_TOOL_NAME} from '../choices/bridge.mjs';
import {checkChoicesCatalog, checkChoicesOwner} from './choices-http-checks.mjs';
import {TOOL_NAME as DEVICE_TOOL_NAME, RESOLVE_TOOL_NAME as DEVICE_RESOLVE_TOOL_NAME} from '../device/bridge.mjs';
import {checkDeviceCatalog, checkDeviceOwner} from './device-http-checks.mjs';
import {TOOL_NAME as HANDOFF_TOOL_NAME, RESOLVE_TOOL_NAME as HANDOFF_RESOLVE_TOOL_NAME} from '../handoff/bridge.mjs';
import {checkHandoffCatalog, checkHandoffOwner} from './handoff-http-checks.mjs';
import {checkPilotPresentation, checkPilotChatResult, checkPilotSurface} from './presentation-http-checks.mjs';

const ROOT = process.argv[2], data = JSON.parse(readFileSync(process.argv[3], 'utf8'));
const enabled = process.env.JH_A2UI_REVENUE_PILOT === '1';
const tropicalEnabled = process.env.JH_A2UI_TROPICAL_PILOT === '1';
const opsEnabled = process.env.JH_A2UI_OPS_PILOT === '1';
const choicesEnabled = process.env.JH_A2UI_CHOICES_PILOT === '1';
const deviceEnabled = process.env.JH_A2UI_DEVICE_PILOT === '1';
const handoffEnabled = process.env.JH_A2UI_HANDOFF_PILOT === '1';
const imp = relative => import(pathToFileURL(ROOT + '/' + relative).href);
const originalFetch = globalThis.fetch;
let externalFetchAttempts = 0;
globalThis.fetch = (input, options) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') {
    externalFetchAttempts++;
    throw new Error('A2UI_SYNTHETIC_EXTERNAL_FETCH_FORBIDDEN');
  }
  return originalFetch(input, options);
};
assert.equal(process.env.GEMINI_API_KEY, undefined);
assert.equal(process.env.RENDER_SERVICE_ID, undefined);
assert.equal(process.env.JH_DURABLE_RELEASE, undefined);

const {buildCleanRestartRelease56} = await imp('deployment/durable-clean-restart-news-review-entry.mjs');
const release = await import(pathToFileURL(buildCleanRestartRelease56().file).href);
const {buildGeminiMediaOwnerEntrypoint} = await imp('gemini-media/gemini-owner-entry.mjs');
const built = await buildGeminiMediaOwnerEntrypoint(ROOT, process.env, {baseMode: 'audio'});
assert.equal(built.stamp.audioLayer, 'peer');
assert.equal(built.productionEnabled, false);
assert.equal(built.listenerStarted, false);
const generated = readFileSync(built.runtimeFile, 'utf8');
assert(generated.includes('registerA2uiTools({z,register,server,'));
assert(generated.includes('registerTropicalA2uiTools({z,register,server,'));
assert(generated.includes('registerOpsA2uiTools({z,register,server,'));
assert(generated.includes('registerChoicesA2uiTools({z,register,server,'));
assert(generated.includes('registerHandoffA2uiTools({z,register,server,service:()=>stationBridge,'));
// The display composition extends the authenticated peer factory and call site together.
assert.equal(generated.split('function createMcp(peerRequest,input63){').length, 2);
assert.equal(generated.split('const server=createMcp(req,{req,res,parsedBody,raw63});').length, 2);
const {validateOwnerConfiguration, loadOwnerKey} = await imp('deployment/owner-config.mjs');
const {takeStorageSecrets, materializeStorageKeys} = await imp('deployment/storage-secret-bridge.mjs');
const {prepareOperationalStorage} = await imp('deployment/operational-service-entry.mjs');
const {startUnifiedOwnerServer} = await import(pathToFileURL(built.unifiedFile).href);
const config = validateOwnerConfiguration(data.input);
const secrets = takeStorageSecrets({JH_OWNER_STORAGE_SECRET: Buffer.alloc(32, 81).toString('base64'),
  JH_LIFE_STORAGE_SECRET: Buffer.alloc(32, 82).toString('base64')});
const files = materializeStorageKeys(config, secrets, data.keys);
secrets.owner.fill(0); secrets.life.fill(0);
const prepared = prepareOperationalStorage(config, files, {confirmation: 'EXPLICIT_ONE_TIME', storageObservations: data.observations});
const key = loadOwnerKey(files.ownerKeyFile, config);
const clients = [];
let running;
const connect = async (base, suffix, token) => {
  const client = new Client({name: 'jh-a2ui-synthetic-runtime-probe', version: '1'}, {capabilities: {}});
  await client.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp' + suffix), {
    requestInit: {headers: {Authorization: 'Bearer ' + token}}
  }));
  clients.push(client);
  return client;
};
async function ownerToken(base) {
  const {jwt, cert} = await imp('owner-enrollment/integration-fixture.mjs');
  const Google = createRequire(ROOT + '/owner-enrollment/package.json')('google-auth-library').OAuth2Client;
  const verifier = randomBytes(32).toString('base64url');
  const params = new URLSearchParams({response_type: 'code', client_id: 'https://chatgpt.com/oauth/client.json',
    redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect', code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    resource: config.serverOrigin + '/mcp', scope: 'jh.secure'});
  const screen = await fetch(base + '/oauth/authorize?' + params);
  assert.equal(screen.status, 200);
  const cookie = screen.headers.getSetCookie()[0]?.split(';')[0];
  const nonce = (await screen.text()).match(/data-nonce="([a-f0-9]+)"/)?.[1];
  assert(cookie && nonce);
  const now = Math.floor(Date.now() / 1000);
  params.set('peer_proof', jwt({iss: 'https://accounts.google.com', aud: config.googleWebClientId,
    azp: config.googleWebClientId, sub: config.ownerSubject, nonce, iat: now, exp: now + 180}));
  const lookup = Google.prototype.getFederatedSignonCertsAsync;
  let permission;
  try {
    Google.prototype.getFederatedSignonCertsAsync = async () => ({certs: {fixture: cert}, format: 'PEM'});
    permission = await fetch(base + '/oauth/authorize', {method: 'POST', headers: {origin: config.serverOrigin, cookie},
      body: params, redirect: 'manual'});
  } finally {Google.prototype.getFederatedSignonCertsAsync = lookup;}
  assert.equal(permission.status, 302);
  const code = new URL(permission.headers.get('location')).searchParams.get('code');
  assert(code);
  const response = await fetch(base + '/oauth/token', {method: 'POST', body: new URLSearchParams({
    grant_type: 'authorization_code', client_id: params.get('client_id'), redirect_uri: params.get('redirect_uri'),
    resource: params.get('resource'), code_verifier: verifier, code})});
  assert.equal(response.status, 200);
  return (await response.json()).access_token;
}

try {
  release.prepareOrVerifyDurableRelease({config, key, storageObservations: data.observations, mode: release.INITIAL_MODE});
  running = await startUnifiedOwnerServer({config, key, lifeStorage: prepared.lifeStorage,
    storageObservations: data.observations, port: 0, bindAddress: '127.0.0.1'});
  const base = 'http://127.0.0.1:' + running.port;
  const noAuth = await fetch(base + '/mcp');
  const wrongBearer = await fetch(base + '/mcp', {headers: {Authorization: 'Bearer SYNTHETIC_INVALID'}});
  assert.equal(noAuth.status, 401); assert.equal(wrongBearer.status, 401);
  await noAuth.body?.cancel(); await wrongBearer.body?.cancel();
  const contract = JSON.parse(readFileSync(ROOT + '/catalog-diagnostics/catalog-contract.fixture.json', 'utf8'));
  let a2uiTools = 0, outputSchemaCatalogues = 0, tropicalCatalogues = 0, opsCatalogues = 0, choicesCatalogues = 0, deviceCatalogues = 0, handoffCatalogues = 0;
  for (const suffix of ['', '?catalog=103']) {
    const client = await connect(base, suffix, process.env.LIFE_HUB_TOKEN);
    const {tools} = await client.listTools();
    assert.deepEqual(tools.filter(tool => ![TOOL_NAME, TROPICAL_TOOL_NAME, OPS_TOOL_NAME, CHOICES_TOOL_NAME, RESOLVE_TOOL_NAME, DEVICE_TOOL_NAME, DEVICE_RESOLVE_TOOL_NAME, HANDOFF_TOOL_NAME, HANDOFF_RESOLVE_TOOL_NAME].includes(tool.name))
      .map(tool => tool.name).sort(), [...contract.fullPeerToolNames, 'life_android_compare_example_display', 'life_android_prepare_example_display'].sort());
    tropicalCatalogues += await checkTropicalCatalog({client, tools, enabled: tropicalEnabled,
      base, suffix, token: process.env.LIFE_HUB_TOKEN, ownerSubject: config.ownerSubject});
    opsCatalogues += await checkOpsCatalog({client, tools, enabled: opsEnabled,
      base, suffix, token: process.env.LIFE_HUB_TOKEN, ownerSubject: config.ownerSubject});
    choicesCatalogues += await checkChoicesCatalog({client, tools, enabled: choicesEnabled,
      base, suffix, token: process.env.LIFE_HUB_TOKEN, ownerSubject: config.ownerSubject});
    deviceCatalogues += await checkDeviceCatalog({client, tools, enabled: deviceEnabled,
      base, suffix, token: process.env.LIFE_HUB_TOKEN, ownerSubject: config.ownerSubject});
    handoffCatalogues += await checkHandoffCatalog({client, tools, enabled: handoffEnabled,
      base, suffix, token: process.env.LIFE_HUB_TOKEN, ownerSubject: config.ownerSubject});
    const selected = tools.filter(tool => tool.name === TOOL_NAME);
    assert.equal(selected.length, enabled ? 1 : 0);
    a2uiTools = selected.length;
    if (!enabled) {
      await assert.rejects(client.readResource({uri: RESOURCE_URI}));
      const absent = await client.callTool({name: TOOL_NAME, arguments: {request: revenueFixture()}, _meta: syntheticMetadata});
      assert.equal(absent.isError, true);
      continue;
    }
    const tool = selected[0];
    checkPilotPresentation(tool, RESOURCE_URI);
    assert.equal(tool.outputSchema?.type, 'object');
    assert.equal(tool.outputSchema.additionalProperties, false);
    for (const field of ['status', 'readOnly', 'writesState', 'dispatchesTools', 'model', 'a2ui', 'contextBinding', 'provenance'])
      assert.ok(tool.outputSchema.properties[field], 'Generated runtime must publish output field: ' + field);
    assert.equal(typeof client.getToolOutputValidator(TOOL_NAME), 'function');
    // The SDK client strips unknown top-level fields. Inspect the actual wire
    // response as well, where ChatGPT requires the mirrored OAuth declaration.
    const rawResponse = await fetch(base + '/mcp' + suffix, {method: 'POST', headers: {
      Authorization: 'Bearer ' + process.env.LIFE_HUB_TOKEN,
      'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': '2024-11-05'
    }, body: JSON.stringify({jsonrpc: '2.0', id: 'a2ui-synthetic-catalog', method: 'tools/list', params: {}})});
    assert.equal(rawResponse.status, 200);
    const raw = await rawResponse.json();
    const wireTool = raw.result.tools.find(item => item.name === TOOL_NAME);
    assert.deepEqual(wireTool.securitySchemes, tool._meta.securitySchemes);
    assert(wireTool.securitySchemes.some(scheme => scheme.type === 'oauth2'));
    assert.deepEqual(wireTool._meta, tool._meta);
    assert.deepEqual(wireTool.outputSchema, tool.outputSchema);
    outputSchemaCatalogues++;
    assert.equal(tool.annotations.readOnlyHint, true);
    const list = await client.listResources();
    assert.equal(list.resources.filter(resource => resource.uri === RESOURCE_URI).length, 1);
    const resource = await client.readResource({uri: RESOURCE_URI});
    assert.equal(resource.contents.length, 1);
    const content = resource.contents[0];
    assert.equal(content.uri, RESOURCE_URI); assert.equal(content.mimeType, RESOURCE_MIME);
    const legacy = (await client.readResource({uri: LEGACY_RESOURCE_URI})).contents[0];
    assert.equal(legacy.uri, LEGACY_RESOURCE_URI);
    assert.equal(legacy.mimeType, RESOURCE_MIME);
    assert.equal(legacy.text, content.text);
    assert.match(content.text, /<!doctype html>/i);
    assert.equal(content.text.includes('JH_A2UI_STYLE'), false);
    assert.equal(content.text.includes('JH_A2UI_SCRIPT'), false);
    for (const privateValue of ['12000000', '42000000', 'synthetic-clinic', config.ownerSubject, process.env.LIFE_HUB_TOKEN])
      assert.equal(content.text.includes(privateValue), false, 'Resource must contain code only');
    assert.deepEqual(content._meta.ui.csp.connectDomains, []);
    assert.deepEqual(content._meta['openai/widgetCSP'].connect_domains, []);
    const denied = await client.callTool({name: TOOL_NAME, arguments: {request: revenueFixture()}, _meta: syntheticMetadata});
    assert.equal(denied.isError, true);
    assert.deepEqual(denied.structuredContent, {status: 'owner_authorization_required',
      readOnly: true, writesState: false, dispatchesTools: false});
  }
  let calendarSourceResult = false, ownerOutputValidation = false, structuredErrorResult = false;
  let tropicalOwnerResult = false, opsOwnerResult = false, choicesOwnerResult = false, deviceOwnerResult = false, handoffOwnerResult = false;
  if (enabled || tropicalEnabled || opsEnabled || choicesEnabled || deviceEnabled || handoffEnabled) {
    const token = await ownerToken(base);
    const owner = await connect(base, '?catalog=103', token);
    // tools/list installs the SDK's output validator; without it the following
    // success/error calls would not exercise the advertised output contract.
    const ownerTools = (await owner.listTools()).tools;
    if (tropicalEnabled) tropicalOwnerResult = await checkTropicalOwner({owner, tools: ownerTools,
      token, ownerSubject: config.ownerSubject});
    if (opsEnabled) opsOwnerResult = await checkOpsOwner({owner, tools: ownerTools,
      token, ownerSubject: config.ownerSubject});
    if (choicesEnabled) choicesOwnerResult = await checkChoicesOwner({owner, tools: ownerTools,
      token, ownerSubject: config.ownerSubject});
    if (deviceEnabled) deviceOwnerResult = await checkDeviceOwner({owner, tools: ownerTools,
      token, ownerSubject: config.ownerSubject});
    if (handoffEnabled) handoffOwnerResult = await checkHandoffOwner({owner, tools: ownerTools,
      token, ownerSubject: config.ownerSubject});
    if (enabled) {
      const ownerTool = ownerTools.find(tool => tool.name === TOOL_NAME);
      assert.equal(ownerTool.outputSchema?.type, 'object');
      assert.equal(typeof owner.getToolOutputValidator(TOOL_NAME), 'function');
      ownerOutputValidation = true;
      const request = revenueFixture();
      const missing = await owner.callTool({name: TOOL_NAME, arguments: {request}, _meta: {}});
      assert.equal(missing.isError, true);
      assert.deepEqual(missing.structuredContent, {status: 'chat_session_required',
        readOnly: true, writesState: false, dispatchesTools: false});
      const result = await owner.callTool({name: TOOL_NAME, arguments: {request}, _meta: syntheticMetadata});
      checkPilotChatResult(result,TOOL_NAME);
      assert.notEqual(result.isError, true, JSON.stringify(result));
      assert.equal(result.structuredContent.status, 'ready');
      assert.equal(result.structuredContent.readOnly, true);
      assert.equal(result.structuredContent.writesState, false);
      assert.equal(result.structuredContent.dispatchesTools, false);
      assert.equal(result.structuredContent.model.selectedPeriod, request.selectedPeriod);
      checkPilotSurface(result.structuredContent);
      assert.match(result.content[0].text, /기간 선택:/);
      assert.match(result.content[0].text, /추정/);
      assert.match(result.structuredContent.contextBinding, /^[a-f0-9]{64}$/);
      for (const secret of [token, config.ownerSubject, syntheticMetadata['openai/session'], syntheticMetadata['openai/subject']])
        assert.equal(JSON.stringify(result).includes(secret), false, 'Identity and metadata remain server-side');
      // Exercise the new caller-facing input through the generated runtime and
      // real HTTP transport; the request deliberately carries no task/source IDs.
      const calendarRequest = {kind: 'calendar_source', calendar: request.periods[0].calendar};
      const calendar = await owner.callTool({name: TOOL_NAME, arguments: {request: calendarRequest}, _meta: syntheticMetadata});
      assert.notEqual(calendar.isError, true, JSON.stringify(calendar));
      assert.equal(calendar.structuredContent.status, 'ready');
      assert.equal(calendar.structuredContent.model.periods.length, 1);
      assert.deepEqual(calendar.structuredContent.model.periods[0], result.structuredContent.model.periods[0]);
      assert.equal(calendar.structuredContent.model.selectedPeriod, request.selectedPeriod);
      assert.ok(calendar.structuredContent.model.taskId);
      assert.ok(calendar.structuredContent.model.sourceRevision);
      checkPilotSurface(calendar.structuredContent);
      assert.equal(calendar.structuredContent.readOnly, true);
      assert.equal(calendar.structuredContent.writesState, false);
      assert.equal(calendar.structuredContent.dispatchesTools, false);
      assert.match(calendar.content[0].text, /44,000,000원 \(추정\)/);
      for (const secret of [token, config.ownerSubject, syntheticMetadata['openai/session'], syntheticMetadata['openai/subject']])
        assert.equal(JSON.stringify(calendar).includes(secret), false, 'Calendar source must not expose private session binding');
      calendarSourceResult = true;
      const badRequest = structuredClone(request); badRequest.periods[0].calendar.through = request.asOf;
      const invalid = await owner.callTool({name: TOOL_NAME, arguments: {request: badRequest}, _meta: syntheticMetadata});
      assert.equal(invalid.isError, true);
      assert.deepEqual(invalid.structuredContent, {status: 'A2UI_REVENUE_CUTOFF_MISMATCH',
        readOnly: true, writesState: false, dispatchesTools: false});
      structuredErrorResult = true;
      const changed = await owner.callTool({name: TOOL_NAME, arguments: {request},
        _meta: {...syntheticMetadata, 'openai/session': 'synthetic-different-chat'}});
      assert.equal(changed.structuredContent.status, 'ready');
      assert.notEqual(changed.structuredContent.contextBinding, result.structuredContent.contextBinding);
    }
  }
  assert.equal(externalFetchAttempts, 0);
  assert.equal(running.trustCreated, false);
  assert.equal(running.sessionCreated, false);
  console.log('JH_A2UI_GENERATED_HTTP ' + JSON.stringify({pilotEnabled: enabled, tropicalEnabled, opsEnabled, choicesEnabled, deviceEnabled, handoffEnabled, generatedRuntime: true,
    runtimeSha256: built.candidateSha256, noAuth: noAuth.status, wrongBearer: wrongBearer.status,
    cataloguesChecked: 2, a2uiTools, resourceRead: enabled, ownerAuthorizationChecked: enabled,
    chatMetadataChecked: enabled, structuredResult: enabled, calendarSourceResult,
    outputSchemaCatalogues, ownerOutputValidation, structuredErrorResult, tropicalCatalogues, tropicalOwnerResult,
    opsCatalogues, opsOwnerResult, choicesCatalogues, choicesOwnerResult, deviceCatalogues, deviceOwnerResult, handoffCatalogues, handoffOwnerResult,
    originalCatalogPreserved: true,
    externalFetchAttempts, phoneJobs: 0, production: false}));
} finally {
  for (const client of clients) {try {await client.close();} catch {}}
  try {await running?.close();} catch {}
  key.fill(0);
  globalThis.fetch = originalFetch;
}
