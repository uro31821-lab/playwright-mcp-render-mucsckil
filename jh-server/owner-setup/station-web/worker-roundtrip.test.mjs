import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {z} from 'zod';
import {createStationBridge, registerStationTools} from './bridge.mjs';
import {openStationQueue} from './queue.mjs';
import {taskDigest} from './contract.mjs';
import {runOne, transport} from '../station-web-worker/worker.mjs';
import {openOutbox} from '../station-web-worker/local.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');

test('real MCP and worker HTTP recover one committed receipt after restart without rerunning the task', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jh-station-roundtrip-'));
  const config = {accountDigest: hash('synthetic-station-owner'), serverOrigin: 'https://station.invalid', stateDir: dir};
  const key = randomBytes(32), token = randomBytes(32).toString('base64url');
  const queue = openStationQueue(config, key);
  key.fill(0);
  const worker = {workerId: randomUUID(), hostname: 'SYNTHETIC-ROUNDTRIP-PC', adapter: 'playwright-public-web-v1'};
  const bridge = createStationBridge({config, queueFor: () => queue, workerHash: () => hash(token), expectedHost: () => worker.hostname});
  const grant = {owner: config.accountDigest, aud: config.serverOrigin, resource: config.serverOrigin + '/mcp',
    client: 'synthetic-station-client', notebookGrant: randomUUID()};
  const listener = createServer(async (req, res) => {
    try {
      if (await bridge.worker(req, res)) return;
      if (req.url !== '/mcp?catalog=103') {res.writeHead(404).end(); return;}
      const server = new McpServer({name: 'synthetic-station-roundtrip', version: '1'});
      registerStationTools({z, service: () => bridge, session: () => grant,
        register: (name, options, handler) => server.registerTool(name, options, handler)});
      const stream = new StreamableHTTPServerTransport({sessionIdGenerator: undefined});
      res.on('close', () => {void server.close();});
      await server.connect(stream);
      await stream.handleRequest(req, res);
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  const client = new Client({name: 'synthetic-station-client', version: '1'}, {capabilities: {}});
  let outbox;
  try {
    await new Promise((resolve, reject) => {
      listener.once('error', reject);
      listener.listen(0, '127.0.0.1', resolve);
    });
    const origin = 'http://127.0.0.1:' + listener.address().port;
    await client.connect(new StreamableHTTPClientTransport(new URL(origin + '/mcp?catalog=103')));
    const ownerChat = 'synthetic-originating-chat';
    const call = async (name, args, chat = ownerChat) => {
      const response = await client.callTool({name, arguments: args,
        _meta: {'openai/session': chat, 'openai/subject': 'synthetic-subject'}});
      assert.notEqual(response.isError, true);
      return response.structuredContent;
    };
    const task = {kind: 'read', urls: ['https://www.koreanair.com/']};
    const request = {requestId: 'synthetic_roundtrip_request_0001', task};
    const submit = () => call('jh_station_submit_web', request);
    assert.equal((await submit()).status, 'worker_not_connected');

    // This loopback fixture injects settings directly; production localSettings
    // still requires HTTPS. No real website or hospital PC is contacted here.
    const settings = {dir: join(dir, 'synthetic-pc-state'), stationOrigin: origin, worker};
    mkdirSync(settings.dir, {mode: 0o700});
    outbox = openOutbox(settings, token);
    const operations = [], completeBodies = [];
    let executionCount = 0, committedResponseLost = false;
    const sentence = '합성 시험 결과: 실제 웹사이트에서 가져온 자료가 아닙니다.';
    const post = transport(settings, token, async (url, options) => {
      const payload = JSON.parse(options.body);
      operations.push(payload.operation);
      if (payload.operation === 'complete') completeBodies.push(options.body);
      const response = await fetch(url, options);
      if (payload.operation === 'complete' && completeBodies.length === 1) {
        const committed = await response.json();
        assert.equal(committed.status, 'completed');
        assert.equal(committed.jobId, payload.jobId);
        assert.equal(committed.taskDigest, payload.taskDigest);
        committedResponseLost = true;
        throw Error('Synthetic lost response after the server committed the receipt');
      }
      return response;
    });
    const once = () => runOne({settings, post, outbox,
      // Only the browser execution surface is synthetic. Queue transport,
      // request validation, reservation, encrypted outbox and MCP are real.
      run: async received => {
        executionCount++;
        assert.deepEqual(received, task);
        return {pages: [{requestedUrl: task.urls[0], url: task.urls[0], title: '합성 공개 페이지',
          text: sentence, capturedAt: Date.now(), links: [{title: '공식 페이지', url: task.urls[0]}]}]};
      }
    });
    assert.deepEqual(await once(), {status: 'idle'});
    assert.equal((await call('jh_station_worker_status', {})).status, 'ready');
    const accepted = await submit();
    assert.equal(accepted.status, 'queued');
    assert.equal(accepted.taskDigest, taskDigest(task));
    assert.equal((await submit()).jobId, accepted.jobId);
    assert.deepEqual(operations, ['claim']);

    await assert.rejects(once(), /worker_response_unavailable/);
    assert.equal(committedResponseLost, true);
    assert.equal(executionCount, 1);
    assert.deepEqual(operations, ['claim', 'claim', 'complete']);
    const pending = outbox.list();
    assert.equal(pending.length, 1);
    assert.equal(pending[0].phase, 'receipt');
    assert.equal(pending[0].jobId, accepted.jobId);
    const diskNames = readdirSync(join(settings.dir, 'outbox')).filter(name => name.endsWith('.local'));
    assert.equal(diskNames.length, 1);
    const encrypted = readFileSync(join(settings.dir, 'outbox', diskNames[0]));
    assert.equal(encrypted.includes(Buffer.from(sentence)), false);
    assert.equal(encrypted.includes(Buffer.from(token)), false);

    // Reopen durable state exactly as a restarted PC receiver would. Recovery
    // must post the stored receipt, without a new claim or browser execution.
    outbox.close();
    outbox = openOutbox(settings, token);
    const recovered = await once();
    assert.equal(recovered.status, 'receipts_recovered');
    assert.equal(recovered.count, 1);
    assert.deepEqual(recovered.results, [{status: 'completed', jobId: accepted.jobId}]);
    assert.equal(executionCount, 1);
    assert.deepEqual(operations, ['claim', 'claim', 'complete', 'complete']);
    assert.equal(completeBodies[1], completeBodies[0]);
    assert.deepEqual(outbox.list(), []);

    const answer = await call('jh_station_web_status', {jobId: accepted.jobId});
    assert.equal(answer.status, 'completed');
    assert.equal(answer.taskDigest, accepted.taskDigest);
    assert.deepEqual(answer.worker, worker);
    assert.equal(answer.result.pages[0].text, sentence);
    assert.deepEqual(answer.result.execution.workerId, worker.workerId);
    assert.equal(answer.result.execution.hostname, worker.hostname);
    assert.deepEqual(await call('jh_station_web_status', {jobId: accepted.jobId}, 'different-synthetic-chat'), {status: 'job_unavailable'});
  } finally {
    outbox?.close();
    await client.close();
    if (listener.listening) await new Promise(resolve => listener.close(resolve));
    queue.close();
    rmSync(dir, {recursive: true, force: true});
  }
});
