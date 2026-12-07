import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {createStationBridge, WORKER_PATH} from './bridge.mjs';
import {openStationQueue} from './queue.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const task = {kind: 'search', query: 'Jeju public airport information', provider: 'google', limit: 3};
function setup(t) {
  const stateDir = mkdtempSync(join(tmpdir(), 'jh-station-bridge-'));
  const config = {stateDir, accountDigest: hash('synthetic-owner'), serverOrigin: 'https://station.invalid'};
  const queue = openStationQueue(config, randomBytes(32));
  const token = randomBytes(32).toString('base64url');
  let workerHash = hash(token);
  const info = {workerId: randomUUID(), hostname: 'SYNTHETIC-HOSPITAL', adapter: 'playwright-public-web-v1'};
  const bridge = createStationBridge({config, queueFor: () => queue,
    workerHash: () => workerHash, expectedHost: () => info.hostname});
  const grant = {owner: config.accountDigest, aud: config.serverOrigin, client: 'synthetic-client',
    resource: config.serverOrigin + '/mcp', notebookGrant: randomUUID()};
  const meta = {'openai/session': 'synthetic-chat', 'openai/subject': 'synthetic-subject'};
  t.after(() => {queue.close(); rmSync(stateDir, {recursive: true, force: true});});
  return {queue, token, info, bridge, grant, meta, config, rotate() {workerHash = hash(randomBytes(32));}};
}

test('work dispatch requires verified owner, ordinary OAuth resource and host-supplied conversation', t => {
  const f = setup(t), args = {requestId: 'synthetic_request_0001', task};
  assert.equal(f.bridge.submit(args, () => null, f.meta).status, 'owner_authorization_required');
  for (const wrong of [{...f.grant, owner: 'other'}, {...f.grant, resource: f.config.serverOrigin + '/station/mcp'},
    {...f.grant, notebookGrant: undefined}])
    assert.equal(f.bridge.submit(args, () => wrong, f.meta).status, 'owner_authorization_required');
  assert.equal(f.bridge.submit(args, () => f.grant, {}).status, 'chat_session_required');
  assert.equal(f.bridge.submit(args, () => f.grant, f.meta).status, 'worker_not_connected');
  f.queue.heartbeat(hash(f.token), f.info);
  const first = f.bridge.submit(args, () => f.grant, f.meta);
  assert.equal(first.status, 'queued');
  assert.equal(f.bridge.submit(args, () => f.grant, f.meta).jobId, first.jobId);
  assert.equal(f.bridge.status({jobId: first.jobId}, () => f.grant,
    {...f.meta, 'openai/session': 'another-chat'}).status, 'job_unavailable');
  assert.equal(f.bridge.status({jobId: first.jobId}, () => ({...f.grant, notebookGrant: randomUUID()}), f.meta).status, 'job_unavailable');
  assert.equal(f.bridge.status({jobId: first.jobId}, () => f.grant,
    {...f.meta, 'openai/subject': 'another-subject'}).status, 'job_unavailable');
  assert.equal(f.bridge.status({jobId: first.jobId}, () => f.grant, f.meta).status, 'queued');
});

test('unknown fields, private URLs and arbitrary execution do not enter the queue', t => {
  const f = setup(t);
  f.queue.heartbeat(hash(f.token), f.info);
  for (const invalid of [
    {task, command: 'arbitrary shell'},
    {task: {...task, script: 'arbitrary script'}},
    {task: {kind: 'read', urls: ['http://127.0.0.1/']}},
    {task: {kind: 'read', urls: ['https://www.google.com@127.0.0.1/']}},
    {task: {kind: 'read', urls: ['https://www.koreanair.com/checkout']}},
    {task: {kind: 'search', query: 'a', provider: 'unregistered', limit: 2}}
  ]) assert.equal(f.bridge.submit({requestId: 'synthetic_request_0002', ...invalid}, () => f.grant, f.meta).status, 'invalid_web_request');
  assert.equal(f.queue.claim(hash(f.token), f.info).status, 'idle');
});

test('HTTP worker authentication, hostname binding and heartbeat cannot be bypassed by browser requests', async t => {
  const f = setup(t);
  const server = createServer(async (req, res) => {if (!(await f.bridge.worker(req, res))) res.writeHead(404).end();});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const endpoint = 'http://127.0.0.1:' + server.address().port + WORKER_PATH;
  const post = async (body, headers = {}, suffix = '') => {
    const response = await fetch(endpoint + suffix, {method: 'POST', headers: {
      'content-type': 'application/json', authorization: 'Bearer ' + f.token, ...headers
    }, body: typeof body === 'string' ? body : JSON.stringify(body)});
    const text = await response.text();
    return {http: response.status, ...(text ? JSON.parse(text) : {})};
  };
  const heartbeat = {operation: 'heartbeat', worker: f.info};
  assert.equal((await post(heartbeat, {authorization: 'Bearer ' + randomBytes(32).toString('hex')})).http, 401);
  assert.equal((await post(heartbeat, {origin: 'https://untrusted.invalid'})).http, 400);
  assert.equal((await post(heartbeat, {cookie: 'session=untrusted'})).http, 400);
  assert.equal((await post(heartbeat, {'content-type': 'text/plain'})).http, 400);
  assert.equal((await post({...heartbeat, worker: {...f.info, hostname: 'OTHER-PC'}})).http, 403);
  assert.equal((await post({...heartbeat, unexpected: true})).http, 400);
  assert.equal((await post(heartbeat, {}, '?override=1')).http, 404);
  assert.equal((await post('{"data":"' + 'x'.repeat(256 * 1024) + '"}')).http, 413);
  assert.equal((await post(heartbeat)).status, 'ready');
  const receipt = f.bridge.submit({requestId: 'synthetic_request_0003', task}, () => f.grant, f.meta);
  assert.equal(receipt.status, 'queued');
  assert.equal((await post(heartbeat)).status, 'ready');
  assert.equal(f.bridge.status({jobId: receipt.jobId}, () => f.grant, f.meta).status, 'queued');
  const claim = await post({operation: 'claim', worker: f.info});
  assert.equal(claim.status, 'claimed');
  assert.equal(claim.jobId, receipt.jobId);
  assert.equal((await post({operation: 'claim', worker: f.info})).status, 'idle');
  const completed = {operation: 'complete', jobId: claim.jobId, lease: claim.lease,
    taskDigest: claim.taskDigest, outcome: 'outcome_unknown', reason: 'execution_interrupted'};
  f.rotate();
  assert.equal((await post(completed)).http, 401);
  assert.equal(f.bridge.health({}, () => f.grant, f.meta).status, 'worker_not_connected');
});

test('a bounded multibyte three-page receipt crosses the HTTP boundary without truncation', async t => {
  const f = setup(t);
  const server = createServer(async (req, res) => {if (!(await f.bridge.worker(req, res))) res.writeHead(404).end();});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const post = async body => {
    const response = await fetch('http://127.0.0.1:' + server.address().port + WORKER_PATH, {
      method: 'POST', headers: {'content-type': 'application/json', authorization: 'Bearer ' + f.token},
      body: JSON.stringify(body)
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  await post({operation: 'heartbeat', worker: f.info});
  const urls = ['https://www.koreanair.com/', 'https://www.booking.com/', 'https://www.agoda.com/'];
  const queued = f.bridge.submit({requestId: 'synthetic_large_receipt_0001', task: {kind: 'read', urls}}, () => f.grant, f.meta);
  assert.equal(queued.status, 'queued');
  const claim = await post({operation: 'claim', worker: f.info});
  const time = Date.now();
  const pages = urls.map(url => ({requestedUrl: url, url, title: '합성 시험 페이지', text: '가'.repeat(8000),
    capturedAt: time, links: Array.from({length: 5}, (_, index) => ({title: '합성 링크 ' + index,
      url: 'https://www.koreanair.com/info?ref=' + 'x'.repeat(3990) + index}))}));
  const receipt = {operation: 'complete', jobId: claim.jobId, lease: claim.lease, taskDigest: claim.taskDigest,
    outcome: 'completed', result: {pages, execution: {...f.info, startedAt: time, finishedAt: time}}};
  assert(Buffer.byteLength(JSON.stringify(receipt)) > 128 * 1024);
  assert.equal((await post(receipt)).status, 'completed');
  const recovered = f.bridge.status({jobId: claim.jobId}, () => f.grant, f.meta);
  assert.equal(recovered.result.pages.length, 3);
  assert.equal(recovered.result.pages[2].text, pages[2].text);
});
