import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes, randomUUID} from 'node:crypto';
import {mkdtempSync, rmSync, readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {z} from 'zod';
import {createNotebookBridge, registerNotebookTools} from './bridge.mjs';
import {hash, openNotebookQueue} from './queue.mjs';
import {probeServer, observeWorkerReady, runOne, transport} from '../notebooklm-worker/worker.mjs';
import {originalQuote} from '../notebooklm-worker/session.mjs';

function fixturePdf(sentence) {
  const stream = 'BT /F1 12 Tf 50 100 Td (' + sentence + ') Tj ET\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + 'endstream'
  ];
  let document = '%PDF-1.4\n';
  const offsets = [0];
  for (const [index, body] of objects.entries()) {
    offsets.push(document.length);
    document += (index + 1) + ' 0 obj\n' + body + '\nendobj\n';
  }
  const xref = document.length;
  document += 'xref\n0 6\n0000000000 65535 f \n' +
    offsets.slice(1).map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('') +
    'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
  return Buffer.from(document, 'ascii');
}

test('ordinary MCP and the private worker return one cited result to the originating chat after a lost receipt', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jh-notebooklm-wire-'));
  const config = {accountDigest: 'synthetic-owner', serverOrigin: 'https://station.invalid', stateDir: dir};
  const token = randomBytes(32).toString('hex');
  const key = randomBytes(32);
  const queue = openNotebookQueue(config, key);
  key.fill(0);
  const sentence = 'The synthetic fixture has seven paper stars.';
  const pdf = fixturePdf(sentence);
  const selectedUrl = 'https://files.oaiusercontent.com/synthetic-attachment.pdf';
  let downloads = 0;
  const bridge = createNotebookBridge({config, queueFor: () => queue, workerHash: () => hash(token),
    fetchOriginal: async url => {
      assert.equal(url, selectedUrl);
      downloads++;
      return new Response(pdf, {headers: {'content-type': 'application/pdf'}});
    }});
  const grant = {owner: config.accountDigest, aud: config.serverOrigin, resource: config.serverOrigin + '/mcp',
    client: 'synthetic-chat-client', notebookGrant: randomUUID()};
  const listener = createServer(async (req, res) => {
    if (await bridge.worker(req, res)) return;
    if (req.url !== '/mcp?catalog=103') {res.writeHead(404).end(); return;}
    const mcp = new McpServer({name: 'synthetic-roundtrip', version: '1'});
    registerNotebookTools({z, service: () => bridge, session: () => grant,
      register: (name, options, handler) => mcp.registerTool(name, options, handler)});
    const stream = new StreamableHTTPServerTransport({sessionIdGenerator: undefined});
    res.on('close', () => {void mcp.close();});
    await mcp.connect(stream);
    await stream.handleRequest(req, res);
  });
  const client = new Client({name: 'synthetic-roundtrip-client', version: '1'}, {capabilities: {}});
  try {
    await new Promise((resolve, reject) => {
      listener.once('error', reject);
      listener.listen(0, '127.0.0.1', resolve);
    });
    const origin = 'http://127.0.0.1:' + listener.address().port;
    await client.connect(new StreamableHTTPClientTransport(new URL(origin + '/mcp?catalog=103')));
    const statusTool = (await client.listTools()).tools.find(tool => tool.name === 'jh_notebooklm_status');
    assert.deepEqual(statusTool.annotations, {readOnlyHint: true, destructiveHint: false,
      openWorldHint: false, idempotentHint: true});
    const ownerChat = 'synthetic-originating-chat';
    const call = async (name, args, chat = ownerChat) => {
      const response = await client.callTool({name, arguments: args, _meta: {'openai/session': chat}});
      assert.notEqual(response.isError, true);
      return response.structuredContent;
    };
    const settings = {dir, stationOrigin: origin, notebookTitle: 'Synthetic notebook',
      notebookUrl: 'https://notebook.google.com/notebook/' + randomUUID() + '?authuser=1'};
    const question = 'How many paper stars are in this source?';
    const fileName = 'paper-stars.pdf';
    const request = {file: {file_id: 'fixture-PDF', download_url: selectedUrl, file_name: fileName},
      notebook: {title: settings.notebookTitle}, question};
    const submit = () => call('jh_notebooklm_submit_pdf', request);
    assert.equal((await submit()).status, 'worker_not_connected');
    assert.equal(downloads, 0);

    let ready = false;
    let googleCalls = 0;
    const operations = [];
    const post = transport(settings, token, async (url, options) => {
      const {operation} = JSON.parse(options.body);
      operations.push(operation);
      const response = await fetch(url, options);
      if (operation === 'complete' && operations.filter(op => op === operation).length === 1) {
        assert.equal((await response.json()).status, 'completed');
        throw Error('Synthetic interruption after committed reply');
      }
      return response;
    });
    assert.deepEqual(await probeServer(post),{status:'server_reachable',readOnly:true,startsNewWork:false});
    assert.equal(queue.ready(hash(token)),false,'probe cannot certify browser readiness');
    assert.equal(downloads,0);
    const once = () => runOne({settings, post,
      ready: async () => {if (!ready) throw Error('owner_profile_not_initialized');},
      // The input and Google surface are fixed local fixtures. The worker still
      // validates the received bytes, its target and its local one-shot marker.
      extract: async bytes => {
        assert.deepEqual(bytes, pdf);
        return /\(([^()]+)\) Tj/u.exec(bytes.toString('ascii'))[1];
      },
      run: async (job, bytes, original) => {
        googleCalls++;
        assert.equal(job.question, question);
        assert.equal(hash(bytes), hash(pdf));
        const quote = originalQuote(sentence, original);
        assert.equal(quote, sentence);
        return {outcome: 'completed', notebookTitle: settings.notebookTitle, notebookUrl: settings.notebookUrl,
          sourceTitle: job.fileName, sourceSha256: job.sha256, question: job.question, ownerMatched: true,
          restricted: true, answer: 'Seven paper stars.', citations: [{title: job.fileName, quote}]};
      }
    });
    await assert.rejects(once(), /owner_profile_not_initialized/);
    assert.deepEqual(operations, ['probe']);
    ready = true;
    assert.deepEqual(await once(), {status: 'idle'});
    const job = await submit();
    assert.equal(job.status, 'queued');
    assert.equal((await submit()).jobId, job.jobId);
    assert.equal(downloads, 1);
    assert.deepEqual(await once(), {status: 'completed'});
    assert.deepEqual(await once(), {status: 'idle'});
    assert.equal(googleCalls, 1);
    assert.deepEqual(operations, ['probe', 'claim', 'claim', 'complete', 'complete', 'claim']);
    const args = {jobId: job.jobId};
    const answer = await call('jh_notebooklm_status', args);
    assert.equal(answer.status, 'completed');
    assert.equal(answer.answer, 'Seven paper stars.');
    assert.equal(answer.notebookUrl, settings.notebookUrl);
    assert.deepEqual(answer.citations, [{title: fileName, quote: sentence}]);
    assert.deepEqual(await call('jh_notebooklm_status', args, 'another-synthetic-chat'), {status: 'job_unavailable'});
  } finally {
    await client.close();
    if (listener.listening) await new Promise(resolve => listener.close(resolve));
    queue.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('authenticated probe is exact and never creates the private job queue',async()=>{
  const token=randomBytes(32).toString('hex');let queueCalls=0,downloads=0;
  const bridge=createNotebookBridge({config:{accountDigest:'synthetic-probe-owner'},
    workerHash:()=>hash(token),queueFor:()=>{queueCalls++;throw Error('queue must not be touched');},
    fetchOriginal:async()=>{downloads++;throw Error('must not fetch an attachment');}});
  const server=createServer(async(req,res)=>{
    if(!await bridge.worker(req,res))res.writeHead(404).end();
  });
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const settings={stationOrigin:'http://127.0.0.1:'+server.address().port};
    const post=transport(settings,token);
    assert.deepEqual(await probeServer(post),{status:'server_reachable',readOnly:true,startsNewWork:false});
    await assert.rejects(probeServer(transport(settings,randomBytes(32).toString('hex'))),/server_unauthorized/);
    await assert.rejects(post({operation:'probe',jobId:randomUUID()}),/worker_probe_rejected/);
    assert.equal(queueCalls,0);assert.equal(downloads,0);
  }finally{await new Promise(resolve=>server.close(resolve));}
});

test('probe cannot refresh readiness or consume a queued PDF',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'jh-notebooklm-probe-expiry-')),key=randomBytes(32);
  const config={accountDigest:'synthetic-expiry-owner',serverOrigin:'https://station.invalid',stateDir:dir};
  const token=randomBytes(32).toString('hex'),worker=hash(token);
  let now=1000,queueCalls=0,downloads=0;
  const queue=openNotebookQueue(config,key,{clock:()=>now});
  key.fill(0);
  const bridge=createNotebookBridge({config,workerHash:()=>worker,
    queueFor:()=>{queueCalls++;return queue;},
    fetchOriginal:async()=>{downloads++;throw Error('unexpected PDF fetch');}});
  const listener=createServer(async(req,res)=>{
    if(!await bridge.worker(req,res))res.writeHead(404).end();
  });
  try{
    await new Promise(resolve=>listener.listen(0,'127.0.0.1',resolve));
    const post=transport({stationOrigin:'http://127.0.0.1:'+listener.address().port},token);
    assert.deepEqual(await post({operation:'claim'}),{status:'idle'});
    assert.equal(queue.ready(worker),true);
    const bytes=fixturePdf('Synthetic queued source.');
    const job=queue.enqueue('synthetic-chat',{fileName:'fixture.pdf'},
      {title:'Synthetic notebook'},'Read only when assigned.',bytes,'synthetic-file',worker);
    assert.equal(job.status,'queued');
    const before=queueCalls;
    now+=59999;
    assert.equal(queue.ready(worker),true);
    assert.deepEqual(await probeServer(post),{status:'server_reachable',readOnly:true,startsNewWork:false});
    assert.equal(queueCalls,before);
    assert.deepEqual(queue.status('synthetic-chat',job.jobId),{status:'queued',jobId:job.jobId});
    now+=1;
    assert.equal(queue.ready(worker),false,'a probe is not a fresh ready poll');
    assert.deepEqual(await probeServer(post),{status:'server_reachable',readOnly:true,startsNewWork:false});
    assert.equal(queue.ready(worker),false);
    assert.equal(queueCalls,before);
    assert.equal(downloads,0);
    assert.deepEqual(queue.status('synthetic-chat',job.jobId),{status:'queued',jobId:job.jobId});
    const assigned=await post({operation:'claim'});
    assert.equal(assigned.status,'claimed');
    assert.equal(assigned.jobId,job.jobId);
    assert.equal(queue.ready(worker),true);
  }finally{
    await new Promise(resolve=>listener.close(resolve));
    queue.close();rmSync(dir,{recursive:true,force:true});
  }
});

test('authenticated ready_poll survives a lost idle response and server restart without consuming a PDF',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'jh-notebooklm-ready-poll-')),key=randomBytes(32);
  const config={accountDigest:'synthetic-ready-owner',serverOrigin:'https://station.invalid',stateDir:dir};
  const token=randomBytes(32).toString('hex'),worker=hash(token),another=randomBytes(32).toString('hex');
  let now=1000,queueCalls=0,downloads=0;
  let queue=openNotebookQueue(config,key,{clock:()=>now});
  const bridge=createNotebookBridge({config,workerHash:()=>worker,
    queueFor:()=>{queueCalls++;return queue;},
    fetchOriginal:async()=>{downloads++;throw Error('unexpected PDF fetch');}});
  const listener=createServer(async(req,res)=>{if(!await bridge.worker(req,res))res.writeHead(404).end();});
  try{
    await new Promise(resolve=>listener.listen(0,'127.0.0.1',resolve));
    const settings={stationOrigin:'http://127.0.0.1:'+listener.address().port};
    const post=transport(settings,token);
    await assert.rejects(observeWorkerReady(transport(settings,another)),/server_unauthorized/);
    await assert.rejects(post({operation:'ready_poll',jobId:randomUUID()}),/worker_poll_rejected/);
    assert.equal(queueCalls,0);
    assert.equal(queue.ready(worker),false);
    assert.equal(await observeWorkerReady(post),'idle');
    assert.equal(queue.ready(worker),true);
    const pdf=fixturePdf('Synthetic original source.');
    const job=queue.enqueue('synthetic-chat',{fileName:'fixture.pdf'},
      {title:'Synthetic notebook'},'Read the fixture.',pdf,'synthetic-file',worker);
    assert.equal(job.status,'queued');
    const path=join(dir,'private-notebooklm.sqlite'),saved=readFileSync(path);
    const lost=transport(settings,token,async(url,options)=>{
      assert.equal(JSON.parse(options.body).operation,'ready_poll');
      const reply=await fetch(url,options);
      assert.deepEqual(await reply.json(),{status:'work_available',claimPerformed:false,startsNewWork:false});
      throw Error('Synthetic lost no-claim response');
    });
    await assert.rejects(observeWorkerReady(lost),/worker_response_unavailable/);
    assert.deepEqual(queue.status('synthetic-chat',job.jobId),{status:'queued',jobId:job.jobId});
    assert.deepEqual(readFileSync(path),saved);
    queue.close();queue=openNotebookQueue(config,key,{clock:()=>now});
    assert.equal(queue.ready(worker),false,'new server process must observe fresh worker readiness');
    assert.equal(await observeWorkerReady(post),'work_available');
    assert.equal(queue.ready(worker),true);
    assert.deepEqual(queue.status('synthetic-chat',job.jobId),{status:'queued',jobId:job.jobId});
    const claimed=await post({operation:'claim'});
    assert.equal(claimed.status,'claimed');assert.equal(claimed.jobId,job.jobId);
    const claimedBytes=readFileSync(path);
    await assert.rejects(observeWorkerReady(post),/worker_claim_reconciliation_required/);
    assert.equal(queue.ready(worker),false);
    assert.deepEqual(queue.status('synthetic-chat',job.jobId),{status:'claimed',jobId:job.jobId});
    assert.deepEqual(readFileSync(path),claimedBytes);
    assert.equal(downloads,0);
    assert.deepEqual(await post({operation:'complete',jobId:claimed.jobId,lease:claimed.lease,outcome:'unverified'}),{status:'unverified'});
    assert.equal(await observeWorkerReady(post),'idle');
    assert.equal(queue.ready(worker),true);
  }finally{
    await new Promise(resolve=>listener.close(resolve));
    queue.close();key.fill(0);rmSync(dir,{recursive:true,force:true});
  }
});
