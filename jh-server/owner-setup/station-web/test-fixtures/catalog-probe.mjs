import assert from 'node:assert/strict';
import {randomBytes, randomUUID, createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {cert, jwt} from '../../owner-enrollment/integration-fixture.mjs';

const checksum = value => createHash('sha256').update(value).digest('hex');
export async function checkStationCatalog({base, config, catalogClient}) {
  const meta = {'openai/session': 'synthetic-station-chat', 'openai/subject': 'synthetic-station-subject'};
  const request = {requestId: 'synthetic_station_request_0001', task: {
    kind: 'search', query: 'Synthetic public airport information', provider: 'google', limit: 2
  }};
  const call = async (client, name, args, metadata = meta) => {
    const result = await client.callTool({name, arguments: args, _meta: metadata});
    assert.notEqual(result.isError, true);
    return result.structuredContent ?? JSON.parse(result.content[0].text);
  };
  const listed = (await catalogClient.listTools()).tools;
  assert.deepEqual(listed.filter(tool => tool.name.startsWith('jh_station_')).map(tool => tool.name).sort(),
    ['jh_station_submit_web', 'jh_station_web_status', 'jh_station_worker_status']);
  assert.equal((await call(catalogClient, 'jh_station_submit_web', request)).status, 'owner_authorization_required');
  for (const tool of listed.filter(tool => tool.name.startsWith('jh_station_')))
    assert(tool._meta.securitySchemes.some(scheme => scheme.type === 'oauth2'));

  async function ownerClient() {
    const verifier = randomBytes(32).toString('base64url');
    const parameters = new URLSearchParams({response_type: 'code', client_id: 'https://chatgpt.com/oauth/client.json',
      redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect', code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), resource: config.serverOrigin + '/mcp', scope: 'jh.secure'});
    const page = await fetch(base + '/oauth/authorize?' + parameters);
    const cookie = page.headers.getSetCookie()[0]?.split(';')[0];
    const nonce = (await page.text()).match(/data-nonce="([a-f0-9]+)"/)?.[1];
    assert(cookie && nonce);
    const now = Math.floor(Date.now() / 1000);
    parameters.set('peer_proof', jwt({iss: 'https://accounts.google.com', aud: config.googleWebClientId,
      sub: config.ownerSubject, azp: config.googleWebClientId, nonce, iat: now, exp: now + 180}));
    const Google = createRequire(new URL('../../owner-enrollment/package.json', import.meta.url))('google-auth-library').OAuth2Client;
    const original = Google.prototype.getFederatedSignonCertsAsync;
    let approved;
    try {
      Google.prototype.getFederatedSignonCertsAsync = async () => ({certs: {fixture: cert}, format: 'PEM'});
      approved = await fetch(base + '/oauth/authorize', {method: 'POST', headers: {origin: config.serverOrigin, cookie},
        body: parameters, redirect: 'manual'});
    } finally {Google.prototype.getFederatedSignonCertsAsync = original;}
    assert.equal(approved.status, 302);
    const code = new URL(approved.headers.get('location')).searchParams.get('code');
    const exchanged = await fetch(base + '/oauth/token', {method: 'POST', body: new URLSearchParams({
      grant_type: 'authorization_code', client_id: parameters.get('client_id'), redirect_uri: parameters.get('redirect_uri'),
      resource: parameters.get('resource'), code_verifier: verifier, code
    })});
    assert.equal(exchanged.status, 200);
    const {access_token} = await exchanged.json();
    const client = new Client({name: 'synthetic-station-catalog-probe', version: '1'}, {capabilities: {}});
    await client.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp?catalog=103'), {
      requestInit: {headers: {authorization: 'Bearer ' + access_token}}
    }));
    return client;
  }
  const owner = await ownerClient(), other = await ownerClient();
  const token = randomBytes(32).toString('base64url');
  const info = {workerId: randomUUID(), hostname: 'SYNTHETIC-PC', adapter: 'playwright-public-web-v1'};
  const post = async value => {
    const response = await fetch(base + '/station/web/worker', {method: 'POST', headers: {
      'content-type': 'application/json', authorization: 'Bearer ' + token
    }, body: JSON.stringify(value)});
    assert.equal(response.status, 200);
    return response.json();
  };
  try {
    assert.equal((await call(owner, 'jh_station_worker_status', {})).status, 'worker_not_connected');
    process.env.JH_STATION_WORKER_TOKEN_SHA256 = checksum(token);
    process.env.JH_STATION_WORKER_HOSTNAME = info.hostname;
    assert.equal((await post({operation: 'heartbeat', worker: info})).status, 'ready');
    assert.equal((await call(owner, 'jh_station_submit_web', request, {})).status, 'chat_session_required');
    const queued = await call(owner, 'jh_station_submit_web', request);
    assert.equal(queued.status, 'queued');
    assert.equal((await call(owner, 'jh_station_submit_web', request)).jobId, queued.jobId);
    assert.equal((await call(other, 'jh_station_web_status', {jobId: queued.jobId})).status, 'job_unavailable');
    const assigned = await post({operation: 'claim', worker: info});
    assert.equal(assigned.jobId, queued.jobId);
    assert.equal((await post({operation: 'claim', worker: info})).status, 'idle');
    const time = Date.now(), url = 'https://www.google.com/search?q=' + encodeURIComponent(request.task.query) + '&num=2';
    const done = {operation: 'complete', jobId: assigned.jobId, lease: assigned.lease, taskDigest: assigned.taskDigest,
      outcome: 'completed', result: {pages: [{requestedUrl: url, url, title: 'Synthetic search page',
        text: 'Synthetic fixture only. No live flight or hotel quote.', capturedAt: time,
        links: [{title: 'Official airline', url: 'https://www.koreanair.com/'}]}],
      execution: {...info, startedAt: time, finishedAt: time}}};
    assert.equal((await post(done)).status, 'completed');
    assert.equal((await post(done)).status, 'completed');
    const result = await call(owner, 'jh_station_web_status', {jobId: queued.jobId});
    assert.equal(result.status, 'completed');
    assert.equal(result.result.execution.hostname, info.hostname);
    assert.equal(result.result.pages[0].text, done.result.pages[0].text);
    assert.equal((await call(owner, 'jh_station_web_status', {jobId: queued.jobId},
      {...meta, 'openai/session': 'other-chat'})).status, 'job_unavailable');
  } finally {
    delete process.env.JH_STATION_WORKER_TOKEN_SHA256;
    delete process.env.JH_STATION_WORKER_HOSTNAME;
    await owner.close(); await other.close();
  }
}
