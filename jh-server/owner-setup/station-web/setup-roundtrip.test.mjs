import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {z} from 'zod';
import {validateOwnerConfiguration, EXPECTED_ORIGIN, EXPECTED_CATALOG} from '../deployment/owner-config.mjs';
import {createStationBridge, WORKER_PATH, VERIFY_PATH} from './bridge.mjs';
import {createStationPeerCompat, STATION_PEER_MARKER} from './compat.mjs';
import {ADAPTER, taskDigest} from './contract.mjs';
import {openEnrollment, SETUP_PATH, APPROVE_PATH} from './enrollment.mjs';
import {openStationQueue} from './queue.mjs';
import {openOutbox, openSetupJournal, privateDirectory} from '../station-web-worker/local.mjs';
import {INSTALLATION_TASK, runSetup, setupTransport} from '../station-web-worker/setup-client.mjs';
import {runOne, transport} from '../station-web-worker/worker.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');

test('one HTTP owner enrollment and encrypted installer session precede a separate real MCP worker roundtrip (synthetic owner/browser)',
  {timeout: 15000}, async t => {
    const dir = mkdtempSync(join(tmpdir(), 'jh-station-setup-roundtrip-'));
    const ownerKey = randomBytes(32), queueKey = randomBytes(32);
    let listener, client, enrollment, queue, journal, outbox;
    t.after(async () => {
      try { await client?.close(); } finally {
        if (listener?.listening) {
          listener.closeAllConnections();
          await new Promise(resolve => listener.close(resolve));
        }
        journal?.close(); outbox?.close(); enrollment?.close(); queue?.close();
        ownerKey.fill(0); queueKey.fill(0);
        rmSync(dir, {recursive: true, force: true});
      }
    });

    // Use the real deployment validator, including its fixed server identity.
    // The only network below is an HTTP listener on loopback. The exact validated
    // HTTPS origin is rewritten by the test transport, never by production code.
    const config = validateOwnerConfiguration({version: 1, serverOrigin: EXPECTED_ORIGIN,
      catalogDigest: EXPECTED_CATALOG, googleWebClientId: 'setup-roundtrip.apps.googleusercontent.com',
      allowedPresenterClientIds: ['setup-roundtrip.apps.googleusercontent.com'],
      ownerSubject: 'synthetic-setup-roundtrip-owner', ownerLabel: 'Synthetic setup owner',
      storageMount: dir, storageEpoch: 'synthetic-setup-roundtrip-0001'});
    mkdirSync(config.stateDir, {mode: 0o700});
    const worker = {workerId: randomUUID(), hostname: 'SYNTHETIC-SETUP-PC', adapter: ADAPTER};
    const settings = {dir: join(dir, 'synthetic-pc-state'), stationOrigin: config.serverOrigin, worker};
    privateDirectory(settings.dir);
    const token = randomBytes(32).toString('base64url');
    journal = openSetupJournal(settings, token);
    outbox = openOutbox(settings, token);
    let now = Date.now(), ownerProof, expectedNonce, ownerVerifications = 0;
    const clock = () => now;
    // Only the Google owner proof and public browser execution are synthetic.
    // The HTTP approval page, nonce, cookie, CSRF, registration, queue, encrypted
    // journals, worker runtime and MCP SDK transport all use their real modules.
    enrollment = openEnrollment({config, ownerKey, clock, verifier: {
      async verify(proof, nonce) {
        ownerVerifications++;
        assert.equal(proof, ownerProof);
        assert.equal(nonce, expectedNonce);
        return {accountDigest: config.accountDigest};
      }
    }});
    queue = openStationQueue(config, queueKey, {clock});
    const bridge = createStationBridge({config, queueFor: () => queue,
      registration: () => enrollment.registration(), enrollmentHandler: (req, res) => enrollment.handle(req, res)});
    // This isolated fixture supplies a synthetic already-authorized owner grant.
    // Production OAuth/currentNotebookSession is covered by the generated-host
    // fixture; task arguments still cannot supply the grant or SDK metadata here.
    const grant = {owner: config.accountDigest, aud: config.serverOrigin,
      resource: config.serverOrigin + '/mcp', client: 'synthetic-setup-mcp-client', notebookGrant: randomUUID()};
    const serverErrors = [];
    listener = createServer(async (req, res) => {
      try {
        if (await bridge.worker(req, res)) return;
        if (req.url !== '/mcp?catalog=103') {res.writeHead(404).end(); return;}
        const server = new McpServer({name: 'synthetic-setup-roundtrip', version: '1'});
        const compat = createStationPeerCompat({service: () => bridge, session: () => grant});
        server.registerTool('jh_ask_peer', {
          description: 'Synthetic host using the explicit ' + STATION_PEER_MARKER + ' compatibility protocol.',
          inputSchema: {actor: z.literal('development'), requester: z.literal('assistant_management'),
            purpose: z.string().min(1).max(240), question: z.string().min(1).max(2200)},
          annotations: {readOnlyHint: false, destructiveHint: false, openWorldHint: true}
        }, (args, extra) => {
          const result = compat(args, extra);
          assert.notEqual(result, null, 'this fixture only dispatches explicit Station protocol requests');
          return result;
        });
        const stream = new StreamableHTTPServerTransport({sessionIdGenerator: undefined});
        res.on('close', () => {void server.close();});
        await server.connect(stream);
        await stream.handleRequest(req, res);
      } catch (error) {
        serverErrors.push(error);
        if (!res.headersSent) res.writeHead(500);
        res.end();
      }
    });
    listener.listen(0, '127.0.0.1');
    await once(listener, 'listening');
    const loopback = 'http://127.0.0.1:' + listener.address().port;
    const requests = [], encryptedReceipts = [];
    const setupText = 'Synthetic installation page: no hospital PC or live website was contacted.';
    const chatText = 'Synthetic separate chat page: this is fixture data, not a travel quote.';
    const http = async (input, options = {}) => {
      const url = new URL(input);
      assert.equal(url.origin, settings.stationOrigin, 'no other origin may reach the test transport');
      assert.equal(url.username + url.password + url.hash, '');
      assert.ok([SETUP_PATH, APPROVE_PATH, VERIFY_PATH, WORKER_PATH].includes(url.pathname));
      const body = options.headers?.['Content-Type'] === 'application/json' ? JSON.parse(options.body) : null;
      requests.push({path: url.pathname, method: options.method ?? 'GET', body});
      if (url.pathname === WORKER_PATH && body?.operation === 'complete') {
        // runOne must durably save the exact receipt before sending it over HTTP.
        const record = outbox.read(body.jobId);
        assert.equal(record.phase, 'receipt');
        assert.deepEqual(record.receipt, body);
        const sealed = readFileSync(join(settings.dir, 'outbox', body.jobId + '.local'));
        for (const secret of [token, body.lease, body.result.pages[0].text])
          assert.equal(sealed.includes(Buffer.from(secret)), false);
        encryptedReceipts.push(body.jobId);
      }
      return fetch(loopback + url.pathname + url.search, options);
    };
    const post = transport(settings, token, http), events = [], executions = [];
    const pollWorker = options => runOne({settings, post, outbox, clock, ...options,
      run: async task => {
        executions.push(task);
        assert.equal(outbox.list().length, 1);
        assert.equal(outbox.list()[0].phase, 'reserved');
        assert.equal(task.kind, 'read');
        now++;
        const url = task.urls[0];
        return {pages: [{requestedUrl: url, url, title: 'Synthetic public page',
          text: url === INSTALLATION_TASK.urls[0] ? setupText : chatText,
          capturedAt: clock(), links: [{title: 'Synthetic official page link', url}]}]};
      }
    });
    let browserOpens = 0;
    const openBrowser = async url => {
      browserOpens++;
      assert.equal(enrollment.registration(), null);
      const requestId = new URL(url).searchParams.get('id');
      assert.equal(journal.read().enrollment.requestId, requestId);
      const sealed = readFileSync(join(settings.dir, 'setup.local'));
      assert.equal(sealed.includes(Buffer.from(requestId)), false);
      assert.equal(sealed.includes(Buffer.from(token)), false);
      // A pending installer credential does not authorize any worker operation.
      await assert.rejects(post({operation: 'heartbeat', worker}), /server_unauthorized/);
      const page = await http(url);
      assert.equal(page.status, 200);
      const html = await page.text();
      const cookie = page.headers.getSetCookie()[0]?.split(';')[0];
      const csrf = html.match(/name="csrf" value="([a-f0-9]{64})"/)?.[1];
      const formId = html.match(/name="id" value="([a-f0-9]{64})"/)?.[1];
      expectedNonce = html.match(/data-nonce="([a-f0-9]{64})"/)?.[1];
      assert.match(cookie, /^__Host-jh-station-setup=[a-f0-9]{64}$/);
      assert.match(csrf, /^[a-f0-9]{64}$/);
      assert.match(expectedNonce, /^[a-f0-9]{64}$/);
      assert.equal(formId, requestId);
      assert.ok(html.includes(worker.hostname) && html.includes(worker.workerId));
      assert.match(page.headers.get('set-cookie'), /Secure; HttpOnly; SameSite=Lax/);
      ownerProof = 'synthetic-owner-proof.' + randomBytes(32).toString('base64url');
      const approved = await http(settings.stationOrigin + APPROVE_PATH, {method: 'POST',
        headers: {origin: settings.stationOrigin, cookie},
        body: new URLSearchParams({id: formId, csrf, idToken: ownerProof, consent: 'connect'})});
      assert.equal(approved.status, 200);
      assert.match(await approved.text(), /PC 연결 완료/);
      assert.deepEqual(enrollment.registration(), {workerHash: digest(token), ...worker});
    };
    const setup = () => runSetup({settings, token, journal, workerPost: post, pollWorker, openBrowser,
      clock, delay: async ms => {now += ms;}, http, report: event => events.push(event)});
    client = new Client({name: 'synthetic-setup-mcp-client', version: '1'}, {capabilities: {}});
    await client.connect(new StreamableHTTPClientTransport(new URL(loopback + '/mcp?catalog=103')));
    const chat = 'synthetic-original-setup-chat';
    const call = async (operation, session = chat) => {
      const response = await client.callTool({name: 'jh_ask_peer', arguments: {
        actor: 'development', requester: 'assistant_management', purpose: 'Verify the synthetic Station roundtrip',
        question: 'Run this explicit Station protocol request.\n' + STATION_PEER_MARKER + JSON.stringify(operation)
      }, _meta: {'openai/session': session, 'openai/subject': 'synthetic-setup-subject'}});
      assert.notEqual(response.isError, true);
      assert.deepEqual(JSON.parse(response.content[0].text), response.structuredContent);
      return response.structuredContent;
    };
    const initialHealth=await call({operation: 'health'});
    assert.equal(initialHealth.status,'worker_not_connected');
    assert.deepEqual(initialHealth.recentPublicReadReceipts,{
      status:'none_retained',items:[],maxItems:3,maxRetainedMs:3600000,
      mode:'read_only_same_chat'
    },'the original owner/chat has no retained public reads at first installation');

    const first = await setup();
    assert.equal(first.status, 'setup_complete');
    assert.equal(first.verification.status, 'verified');
    assert.equal(first.verification.chatgptConversationVerified, false);
    assert.equal(first.verification.taskDigest, taskDigest(INSTALLATION_TASK));
    assert.deepEqual(first.verification.worker, worker);
    assert.equal(browserOpens, 1);
    assert.equal(ownerVerifications, 1);
    assert.deepEqual(executions, [INSTALLATION_TASK]);
    assert.deepEqual(encryptedReceipts, [first.verification.jobId]);
    assert.deepEqual(outbox.list(), []);
    assert.deepEqual(events.map(event => event.code),
      ['owner_confirmation', 'owner_registered', 'verification_start', 'verification_complete']);
    const stored = journal.read();
    assert.equal(stored.enrollment, undefined);
    assert.equal(stored.verification.jobId, first.verification.jobId);
    assert.equal(stored.verification.result.pages[0].text, setupText);
    const sealedJournal = readFileSync(join(settings.dir, 'setup.local'));
    for (const secret of [token, ownerProof, stored.verification.requestId, setupText])
      assert.equal(sealedJournal.includes(Buffer.from(secret)), false);
    // Installer verification has a separate queue binding. Its result cannot be
    // used as evidence that an originating ChatGPT conversation has roundtripped.
    assert.deepEqual(await call({operation: 'status', jobId: first.verification.jobId}), {status: 'job_unavailable'});

    // Reopen both encrypted stores as a fresh installer invocation would. The
    // same owner registration and persisted verification must be reused exactly.
    journal.close(); outbox.close();
    journal = openSetupJournal(settings, token);
    outbox = openOutbox(settings, token);
    const repeated = await setup();
    assert.equal(repeated.status, 'setup_complete');
    assert.equal(repeated.verification.jobId, first.verification.jobId);
    assert.equal(repeated.verification.chatgptConversationVerified, false);
    assert.equal(journal.read().verification.requestId, stored.verification.requestId);
    assert.equal(browserOpens, 1);
    assert.equal(ownerVerifications, 1);
    assert.equal(executions.length, 1);
    assert.equal(requests.filter(r => r.path === APPROVE_PATH && r.method === 'POST').length, 1);
    const beginnings = requests.filter(r => r.path === VERIFY_PATH && r.body?.operation === 'begin');
    assert.equal(beginnings.length, 2);
    assert.equal(beginnings[0].body.requestId, beginnings[1].body.requestId);
    assert.equal(requests.filter(r => r.path === WORKER_PATH && r.body?.operation === 'claim').length, 1);

    const health = await call({operation: 'health'});
    assert.equal(health.status, 'ready');
    assert.deepEqual(health.worker, worker);
    const task = {kind: 'read', urls: ['https://www.koreanair.com/']};
    const request = {operation: 'submit', requestId: 'synthetic_setup_chat_request_0001', task};
    const queued = await call(request);
    assert.equal(queued.status, 'queued');
    assert.notEqual(queued.jobId, first.verification.jobId);
    assert.equal(queued.taskDigest, taskDigest(task));
    assert.equal((await call(request)).jobId, queued.jobId);
    assert.equal((await call({operation: 'status', jobId: queued.jobId})).status, 'queued');
    const executed = await pollWorker();
    assert.deepEqual(executed, {status: 'completed', jobId: queued.jobId});
    const answer = await call({operation: 'status', jobId: queued.jobId});
    assert.equal(answer.status, 'completed');
    assert.equal(answer.taskDigest, taskDigest(task));
    assert.deepEqual(answer.worker, worker);
    assert.equal(answer.result.pages[0].text, chatText);
    assert.equal(answer.result.pages[0].requestedUrl, task.urls[0]);
    assert.equal(answer.result.execution.workerId, worker.workerId);
    assert.equal(answer.result.execution.hostname, worker.hostname);
    assert.equal(answer.result.execution.adapter, ADAPTER);
    assert.deepEqual(await call({operation: 'status', jobId: queued.jobId}, 'different-synthetic-chat'),
      {status: 'job_unavailable'});
    const installerStatus = setupTransport(settings, token, VERIFY_PATH, http);
    assert.deepEqual(await installerStatus({operation: 'status', worker, jobId: queued.jobId}), {status: 'job_unavailable'});
    assert.deepEqual(await pollWorker(), {status: 'idle'});
    assert.deepEqual(executions, [INSTALLATION_TASK, task]);
    assert.deepEqual(encryptedReceipts, [first.verification.jobId, queued.jobId]);
    assert.deepEqual(outbox.list(), []);
    assert.deepEqual(readdirSync(join(settings.dir, 'outbox')), []);
    assert.deepEqual(serverErrors, []);
  });
