import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes, randomUUID, createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdtempSync, mkdirSync, rmSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {z} from 'zod';
import {validateOwnerConfiguration, EXPECTED_ORIGIN, EXPECTED_CATALOG} from '../deployment/owner-config.mjs';
import {installStationBridge, registerStationTools, WORKER_PATH, inspectOriginalWebReceipt} from './bridge.mjs';
import {openEnrollment, SETUP_PATH, APPROVE_PATH} from './enrollment.mjs';
import {createStationPeerCompat, STATION_PEER_MARKER, STATION_CHECKOUT_MARKER} from './compat.mjs';
import {ADAPTER as PUBLIC_ADAPTER} from './contract.mjs';
import {ADAPTER, receiptOutcomeForState} from '../station-checkout/contract.mjs';
import {checkoutEntryDigest} from '../station-checkout/capabilities.mjs';

const CHECKOUT_PATH = '/station/checkout/worker';
const PHONE_PATH = '/station/phone/worker';
const digest = value => createHash('sha256').update(value).digest('hex');
const ref = `r_${'a'.repeat(32)}`;
const url = 'https://www.koreanair.com/checkout';
const syntheticBinding = () => ({reviewRevision: 'synthetic-capability-v1', profileDigest: 'a'.repeat(64)});
const syntheticCapabilities = () => ({version: 2, profiles: [{merchantId: 'synthetic-reviewed-profile',
  ...syntheticBinding(), entryDigests: [checkoutEntryDigest(url)]}]});
const checkoutTask = (operation, sessionId, extra = {}) => ({kind: 'checkout', operation, sessionId,
  actionId: randomUUID(), ...extra});
const openTask = () => checkoutTask('open', randomUUID(), {merchantId: 'synthetic-reviewed-profile', url,
  profileBinding: syntheticBinding()});
const compatArgs = (input, marker = STATION_CHECKOUT_MARKER) => ({actor: 'development', requester: 'assistant_management',
  purpose: 'Synthetic checkout HTTP and scope verification',
  question: 'Execute this explicit versioned Station request.\n' + marker + JSON.stringify(input)});

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'jh-checkout-http-'));
  const config = validateOwnerConfiguration({version: 1, serverOrigin: EXPECTED_ORIGIN, catalogDigest: EXPECTED_CATALOG,
    googleWebClientId: 'checkout-integration.apps.googleusercontent.com',
    allowedPresenterClientIds: ['checkout-integration.apps.googleusercontent.com'],
    ownerSubject: 'synthetic-checkout-integration-owner', ownerLabel: 'Synthetic checkout owner',
    storageMount: dir, storageEpoch: 'synthetic-checkout-integration-0001'});
  mkdirSync(config.stateDir, {mode: 0o700});
  const key = randomBytes(32), token = randomBytes(32).toString('base64url');
  const publicWorker = {workerId: randomUUID(), hostname: 'SYNTHETIC-REGISTERED-PC', adapter: PUBLIC_ADAPTER};
  const checkoutWorker = {...publicWorker, adapter: ADAPTER};
  const initialGrant = {owner: config.accountDigest, aud: config.serverOrigin, resource: config.serverOrigin + '/mcp',
    client: 'synthetic-checkout-mcp-client', notebookGrant: randomUUID()};
  const metadata = {'openai/session': 'synthetic-original-chat', 'openai/subject': 'synthetic-owner-subject'};
  let grant = initialGrant, expectedNonce, enrollment, service, client;
  let ordinaryFallbacks = 0;
  const serverErrors = [];
  // The Google proof is synthetic. The enrollment HTTP/cookie/CSRF workflow and
  // persisted registration reopened by installStationBridge are real modules.
  enrollment = openEnrollment({config, ownerKey: key, verifier: {async verify(proof, nonce) {
    assert.equal(proof, 'synthetic-owner-proof');
    assert.equal(nonce, expectedNonce);
    return {accountDigest: config.accountDigest};
  }}});
  const listener = createServer(async (req, res) => {
    try {
      if (await (service ? service.worker(req, res) : enrollment.handle(req, res))) return;
      if (!service || req.url !== '/mcp?catalog=103') {res.writeHead(404).end(); return;}
      const server = new McpServer({name: 'synthetic-checkout-integration', version: '1'});
      registerStationTools({z, register: (name, details, handler) => server.registerTool(name, details, handler),
        session: () => grant, service: () => service});
      const compat = createStationPeerCompat({service: () => service, session: () => grant});
      server.registerTool('jh_ask_peer', {description: STATION_PEER_MARKER + ' or ' + STATION_CHECKOUT_MARKER,
        inputSchema: {actor: z.string(), requester: z.string(), purpose: z.string(), question: z.string()},
        annotations: {readOnlyHint: false, destructiveHint: false, openWorldHint: true}}, (args, extra) => {
        const response = compat(args, extra);
        if (response !== null) return response;
        ordinaryFallbacks++;
        return {content: [{type: 'text', text: 'Ordinary role fixture'}]};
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
  const base = 'http://127.0.0.1:' + listener.address().port;
  const legacyNames = ['JH_STATION_WORKER_TOKEN_SHA256', 'JH_STATION_WORKER_HOSTNAME'];
  const previousLegacy = Object.fromEntries(legacyNames.map(name => [name, process.env[name]]));
  for (const name of legacyNames) delete process.env[name];
  t.after(async () => {
    try { await client?.close(); } finally {
      listener.closeAllConnections();
      await new Promise(resolve => listener.close(resolve));
      service?.close(); enrollment?.close(); key.fill(0);
      rmSync(dir, {recursive: true, force: true});
      for (const name of legacyNames) {
        if (previousLegacy[name] === undefined) delete process.env[name]; else process.env[name] = previousLegacy[name];
      }
    }
    assert.deepEqual(serverErrors, []);
  });
  const http = async (path, body, headers = {}, method = 'POST') => {
    const response = await fetch(base + path, {method, headers: {
      'content-type': 'application/json', authorization: 'Bearer ' + token, ...headers},
      ...(method === 'GET' ? {} : {body: typeof body === 'string' ? body : JSON.stringify(body)})});
    const text = await response.text();
    return {http: response.status, ...(text ? JSON.parse(text) : {})};
  };
  const pending = await http(SETUP_PATH, {operation: 'start', worker: publicWorker});
  assert.equal(pending.status, 'pending');
  const page = await fetch(base + APPROVE_PATH + '?id=' + pending.requestId);
  const html = await page.text(), cookie = page.headers.getSetCookie()[0].split(';')[0];
  const csrf = html.match(/name="csrf" value="([a-f0-9]{64})"/)?.[1];
  expectedNonce = html.match(/data-nonce="([a-f0-9]{64})"/)?.[1];
  assert.match(expectedNonce, /^[a-f0-9]{64}$/u);
  const approved = await fetch(base + APPROVE_PATH, {method: 'POST', headers: {origin: config.serverOrigin, cookie},
    body: new URLSearchParams({id: pending.requestId, csrf, idToken: 'synthetic-owner-proof', consent: 'connect'})});
  assert.equal(approved.status, 200);
  assert.deepEqual(enrollment.registration(), {workerHash: digest(token), ...publicWorker});
  enrollment.close(); enrollment = undefined;
  // Reuse that existing registration, without a new checkout enrollment or a
  // second worker credential. This is the production bridge factory.
  service = installStationBridge(config, key);
  client = new Client({name: 'synthetic-checkout-mcp-client', version: '1'}, {capabilities: {}});
  await client.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp?catalog=103')));
  const call = async (name, args, meta = metadata) => {
    const response = await client.callTool({name, arguments: args, ...(meta ? {_meta: meta} : {})});
    assert.notEqual(response.isError, true, JSON.stringify(response.content));
    assert.deepEqual(JSON.parse(response.content[0].text), response.structuredContent);
    return response.structuredContent;
  };
  return {config, service, publicWorker, checkoutWorker, initialGrant, metadata, http, call,
    setGrant(value) {grant = value;}, get ordinaryFallbacks() {return ordinaryFallbacks;},
    compat(input, marker = STATION_CHECKOUT_MARKER, meta = metadata) {return call('jh_ask_peer', compatArgs(input, marker), meta);},
    submit(input, meta = metadata) {return call('jh_station_checkout_prepare', {requestId: randomUUID(), task: input}, meta);},
    heartbeat(worker = checkoutWorker, health, capabilities = syntheticCapabilities()) {
      return http(worker.adapter === PUBLIC_ADAPTER ? WORKER_PATH : CHECKOUT_PATH,
        {operation: 'heartbeat', worker, ...(health ? {health} : {}),
          ...(worker.adapter === ADAPTER ? {capabilities} : {})});},
    claim() {return http(CHECKOUT_PATH, {operation: 'claim', worker: checkoutWorker});},
  };
}

test('legacy NotebookLM readiness uses only the original owner/chat status handler',async()=>{
  const metadata={'openai/session':'synthetic-notebook-health-chat'},session=()=>({owner:'synthetic-owner'});
  const safe={status:'ready',mode:'notebook_worker_readiness',workerConfigured:true,
    recentPollObserved:true,providerAccountVerified:false,notebookVerified:false,readOnly:true,startsNewWork:false,
    mobileText:{version:1,format:'plain_text_ko',lines:['연결 확인','계정과 노트북은 미확인','새 작업 없음']}};
  let calls=0,answer={...safe,jobId:'PRIVATE_JOB_ID',privateResult:'PRIVATE_RESULT'};
  const handler=createStationPeerCompat({service:()=>{throw Error('unexpected Station service');},session,
    notebookService:()=>({status:(args,getSession,meta)=>{
      calls++;assert.deepEqual(args,{operation:'health'});assert.equal(getSession,session);assert.equal(meta,metadata);
      return answer;
    },submit:()=>{throw Error('unexpected PDF submit');}})});
  const run=async(input,marker=STATION_PEER_MARKER)=> (await handler(compatArgs(input,marker),{_meta:metadata})).structuredContent;
  const request={operation:'notebook_health'};
  assert.deepEqual(await run(request),safe);
  for (const status of ['worker_not_configured','worker_not_connected']) {
    answer={...safe,status,workerConfigured:status!=='worker_not_configured',recentPollObserved:false};
    assert.deepEqual(await run(request),answer);
  }
  for (const status of ['owner_authorization_required','chat_session_required']) {
    answer={status,privateResult:'PRIVATE_RESULT'};
    assert.deepEqual(await run(request),{status});
  }
  answer={status:'job_unavailable',jobId:'PRIVATE_JOB_ID'};
  const old=await run(request);
  assert.equal(old.status,'notebook_health_unavailable');assert.equal(old.readOnly,true);
  assert.equal(old.startsNewWork,false);assert.equal(old.jobId,undefined);
  // Additive capability is safe only when its value is boolean and a
  // connected receiver is observed; legacy hosts can still omit the field.
  for(const privateDriveReceiverReady of [true,false]){
    answer={...safe,privateDriveReceiverReady,privateResult:'PRIVATE_RESULT'};
    assert.deepEqual(await run(request),{...safe,privateDriveReceiverReady});
  }
  answer={...safe,status:'worker_not_connected',recentPollObserved:false,privateDriveReceiverReady:false};
  assert.deepEqual(await run(request),answer);
  for(const invalid of [{...answer,privateDriveReceiverReady:true},
    {...safe,privateDriveReceiverReady:'true'},{...safe,privateDriveReceiverReady:null}]){
    answer=invalid;assert.deepEqual(await run(request),{status:'service_unavailable'});
  }
  answer={...safe,providerAccountVerified:true};
  assert.deepEqual(await run(request),{status:'service_unavailable'});
  const before=calls;
  for (const input of [{...request,jobId:randomUUID()},{...request,file:{file_id:'synthetic'}},
    {...request,requestId:'synthetic_request'}, {...request,operation:'Notebook_health'}])
    assert.equal((await run(input)).status,'invalid_station_compat_request');
  assert.equal((await run(request,STATION_CHECKOUT_MARKER)).status,'invalid_station_compat_request');
  assert.equal(calls,before);
  assert.equal(handler({...compatArgs(request),question:'Ordinary question'},{}),null);
});
test('original public web receipt is an immutable same-chat, same-PC read only evidence check', async t => {
  const f=await fixture(t);
  const target='https://www.google.com/';
  const jobId=randomUUID();
  assert.equal((await f.call('jh_station_original_web_receipt',{jobId,expectedUrl:target})).status,
    'job_unavailable');
  assert.equal((await f.call('jh_station_original_web_receipt',{jobId,expectedUrl:target},null)).status,
    'chat_session_required');
  assert.equal((await f.call('jh_station_original_web_receipt',{jobId,expectedUrl:
    'https://www.samsung.com/sec/buds/galaxy-buds4/buy/?modelCode=SM-R640NZKAKOO'})).status,
    'target_not_allowed');
  assert.equal((await f.heartbeat(f.publicWorker)).status,'ready');
  const queued=await f.call('jh_station_submit_web',{requestId:'station_origin_'+randomUUID().replaceAll('-',''),
    task:{kind:'read',urls:[target]}});
  assert.equal(queued.status,'queued');
  assert.equal((await f.call('jh_station_original_web_receipt',{
    jobId:queued.jobId,expectedUrl:target})).status,'original_receipt_not_completed');
  const claim=await f.http(WORKER_PATH,{operation:'claim',worker:f.publicWorker});
  assert.equal(claim.status,'claimed');
  assert.equal(claim.jobId,queued.jobId);
  const startedAt=Math.max(Date.now(),claim.claimedAt),finishedAt=startedAt+5;
  const receipt={operation:'complete',jobId:claim.jobId,lease:claim.lease,
    taskDigest:claim.taskDigest,outcome:'completed',
    result:{pages:[{requestedUrl:target,url:target,title:'Synthetic Google home',
      text:'DO_NOT_LEAK_PRIVATE_RECEIPT_CONTENT',capturedAt:startedAt+1,links:[]}],
      execution:{...f.publicWorker,startedAt,finishedAt}}};
  assert.equal((await f.http(WORKER_PATH,receipt)).status,'completed');
  // The existing no-argument worker status is the host-compatible way to
  // discover an old same-chat completed READ without creating a fresh task.
  const recent=await f.call('jh_station_worker_status',{});
  assert.equal(recent.recentPublicReadReceipts.status,'available');
  assert.equal(recent.recentPublicReadReceipts.mode,'read_only_same_chat');
  assert.equal(recent.recentPublicReadReceipts.items.length,1);
  assert.deepEqual(recent.recentPublicReadReceipts.items[0],{
    number:1,jobId:queued.jobId,observedAt:startedAt+1,siteHost:'www.google.com',
    verification:'original_receipt_matched',workerHost:f.publicWorker.hostname});
  assert.equal(recent.recentPublicReadReceipts.selection.mode,'chat_number');
  assert.equal(recent.recentPublicReadReceipts.selection.mustRecheckSameChat,true);
  assert.equal(recent.recentPublicReadReceipts.selection.onRevisionChange,'redisplay_list');
  assert.equal(recent.recentPublicReadReceipts.selection.originalLookupTool,'jh_station_web_status');
  assert.equal(recent.recentPublicReadReceipts.selection.startsNewWork,false);
  assert.match(recent.recentPublicReadReceipts.selection.revision,/^[a-f0-9]{64}$/);
  const mobile=recent.recentPublicReadReceipts.selection.mobileText;
  assert.equal(mobile.version,1);
  assert.equal(mobile.format,'numbered_plain_text_ko');
  assert.equal(mobile.lines.length,1);
  assert(mobile.lines[0].startsWith('1번 · www.google.com · '+
    new Date(startedAt+1+9*60*60*1000).toISOString().slice(0,16).replace('T',' ')+
    ' KST (이전 조회)'));
  assert.match(mobile.lines[0],
    / · 보관 종료 예정 \d{4}-\d{2}-\d{2} \d{2}:\d{2} KST$/u);
  assert(mobile.instruction.includes('서버의 완료 시각 기준'));
  assert(mobile.instruction.includes('만료 전에'));
  assert.equal(mobile.requiresFreshRevision,true);
  assert.equal(mobile.startsNewWork,false);
  assert.equal(mobile.historicalReadOnly,true);
  assert.equal(JSON.stringify(mobile).includes('DO_NOT_LEAK'),false);
  assert.equal(JSON.stringify(mobile).includes(queued.jobId),false);
  assert.equal(JSON.stringify(recent.recentPublicReadReceipts).includes('DO_NOT_LEAK'),false);
  assert.equal(JSON.stringify(recent.recentPublicReadReceipts).includes(f.publicWorker.workerId),false);
  assert.equal((await f.call('jh_station_checkout_worker_status',{})).recentPublicReadReceipts,undefined);
  const original=await f.call('jh_station_web_status',{jobId:queued.jobId});
  assert.equal(original.status,'completed');
  // This is the same existing tool ChatGPT already knows; it does not need
  // to discover the new stand-alone original-receipt tool.
  assert.equal(original.originalReadEvidence.status,'original_receipt_matched');
  assert.equal(original.originalReadEvidence.confirmedPublicRead,true);
  assert.equal(original.originalReadEvidence.worker.hostname,f.publicWorker.hostname);
  assert.equal(original.originalReadEvidence.observedAt,startedAt+1);
  assert.equal(original.originalReadEvidence.checkoutAuthorized,false);
  assert.equal(original.originalReadEvidence.merchantProfileAuthorized,false);
  assert.equal(JSON.stringify(original.originalReadEvidence).includes('DO_NOT_LEAK'),false);
  assert.equal(JSON.stringify(original.originalReadEvidence).includes(f.publicWorker.workerId),false);
  const verified=await f.call('jh_station_original_web_receipt',{
    jobId:queued.jobId,expectedUrl:target});
  assert.equal(verified.status,'original_receipt_matched');
  assert.equal(verified.confirmedPublicRead,true);
  assert.equal(verified.scope,'same_owner_chat');
  assert.equal(verified.worker.hostname,f.publicWorker.hostname);
  assert.equal(verified.observedAt,startedAt+1);
  assert.equal(verified.checkoutAuthorized,false);
  assert.equal(verified.merchantProfileAuthorized,false);
  assert.equal(verified.siteState,'historical_public_read_only');
  assert.equal(JSON.stringify(verified).includes('DO_NOT_LEAK'),false);
  assert.equal(JSON.stringify(verified).includes(f.publicWorker.workerId),false);
  assert.equal((await f.call('jh_station_original_web_receipt',{
    jobId:queued.jobId,expectedUrl:'https://www.naver.com/'})).status,
    'original_task_mismatch');
  for (const foreign of [
    {...f.metadata,'openai/session':'different-chat'},
    {...f.metadata,'openai/subject':'different-subject'}
  ]) {
    assert.equal((await f.call('jh_station_original_web_receipt',{
      jobId:queued.jobId,expectedUrl:target},foreign)).status,'job_unavailable');
    const foreignStatus=await f.call('jh_station_web_status',{jobId:queued.jobId},foreign);
    assert.equal(foreignStatus.status,'job_unavailable');
    assert.equal(foreignStatus.originalReadEvidence,undefined);
    const recentForeign=await f.call('jh_station_worker_status',{},foreign);
    assert.equal(recentForeign.recentPublicReadReceipts.status,'none_retained');
    assert.deepEqual(recentForeign.recentPublicReadReceipts.items,[]);
  }
  const fakeRedirect=structuredClone(original);
  fakeRedirect.result.pages[0].url='https://www.google.com/about/';
  assert.equal(inspectOriginalWebReceipt(fakeRedirect,target).status,'original_page_mismatch');
  const fakeWorker=structuredClone(original);
  fakeWorker.result.execution.workerId=randomUUID();
  assert.equal(inspectOriginalWebReceipt(fakeWorker,target).status,'original_receipt_unverified');
  // A public web result must never be interpreted as a merchant checkout.
  assert.equal((await f.call('jh_station_original_web_receipt',{
    jobId:queued.jobId,
    expectedUrl:'https://www.samsung.com/sec/buds/galaxy-buds4/buy/?modelCode=SM-R640NZKAKOO'}))
    .confirmedPublicRead,false);
});

test('numbered recent reads recheck revision before mapping a chat choice to the original job', async t=>{
  const f=await fixture(t);
  assert.equal((await f.heartbeat(f.publicWorker)).status,'ready');
  const before=await f.call('jh_station_worker_status',{});
  assert.equal(before.recentPublicReadReceipts.status,'none_retained');
  assert.equal(before.recentPublicReadReceipts.selection,undefined);
  assert.equal(JSON.stringify(before.recentPublicReadReceipts).includes('mobileText'),false);
  const emptyRecovery={status:'selection_stale',next:'refresh_recent_public_reads',
    mobileRecovery:{version:1,format:'numbered_plain_text_ko',
      lines:[
        '현재 이 대화에서 다시 선택할 수 있는 원본 조회 기록이 없습니다.',
        '보관 기한이 지났거나 현재 선택 가능한 기록이 없을 수 있습니다.',
        '새 웹 조회는 별도로 요청할 때만 시작합니다.'
      ],
      requiresFreshRevision:true,autoSelectAllowed:false,startsNewWork:false,historicalReadOnly:true}};
  const empty=await f.call('jh_station_web_status',{
    selectionNumber:1,selectionRevision:'0'.repeat(64)});
  assert.deepEqual(empty,emptyRecovery);
  assert.equal(empty.currentMobileChoices,undefined);
  assert.equal(empty.jobId,undefined);
  assert.equal(empty.result,undefined);
  assert.equal((await f.http(WORKER_PATH,{operation:'claim',worker:f.publicWorker})).status,'idle',
    'empty recovery must not enqueue a replacement read');
  // Existing jh_ask_peer has no changed parameter schema. The server accepts
  // only this exact public-web marker, preserving the same owner/chat gate.
  const initialViaCompat=await f.compat({operation:'status',selectionNumber:1,
    selectionRevision:'0'.repeat(64)},STATION_PEER_MARKER);
  assert.deepEqual(initialViaCompat,emptyRecovery);
  assert.equal((await f.compat({operation:'status',selectionNumber:1,
    selectionRevision:'0'.repeat(64)},STATION_PEER_MARKER,null)).status,'chat_session_required');
  f.setGrant({...f.initialGrant,resource:f.config.serverOrigin+'/station/mcp'});
  assert.equal((await f.compat({operation:'status',selectionNumber:1,
    selectionRevision:'0'.repeat(64)},STATION_PEER_MARKER)).status,'owner_authorization_required');
  f.setGrant(f.initialGrant);
  assert.equal((await f.compat({operation:'status',selectionNumber:1,
    selectionRevision:'0'.repeat(64)},STATION_CHECKOUT_MARKER)).status,
    'invalid_station_compat_request');
  for(const invalid of [
    {operation:'status',selectionNumber:'1',selectionRevision:'0'.repeat(64)},
    {operation:'status',selectionNumber:0,selectionRevision:'0'.repeat(64)},
    {operation:'status',selectionNumber:4,selectionRevision:'0'.repeat(64)},
    {operation:'status',selectionNumber:1.2,selectionRevision:'0'.repeat(64)},
    {operation:'status',selectionNumber:1,selectionRevision:'A'.repeat(64)},
    {operation:'status',selectionNumber:1,selectionRevision:'0'.repeat(63)},
    {operation:'status',selectionNumber:1,selectionRevision:'0'.repeat(64),jobId:randomUUID()},
    {operation:'status',selectionNumber:1,selectionRevision:'0'.repeat(64),approved:true}
  ])assert.equal((await f.compat(invalid,STATION_PEER_MARKER)).status,
    'invalid_station_compat_request');

  const finish=async target=>{
    const queued=await f.call('jh_station_submit_web',{
      requestId:'station_numbered_'+randomUUID().replaceAll('-',''),
      task:{kind:'read',urls:[target]}});
    assert.equal(queued.status,'queued');
    const claimed=await f.http(WORKER_PATH,{operation:'claim',worker:f.publicWorker});
    assert.equal(claimed.jobId,queued.jobId);
    const stamp=Math.max(Date.now(),claimed.claimedAt);
    const message={operation:'complete',jobId:claimed.jobId,lease:claimed.lease,
      taskDigest:claimed.taskDigest,outcome:'completed',
      result:{execution:{...f.publicWorker,startedAt:stamp,finishedAt:stamp+1},
        pages:[{requestedUrl:target,url:target,title:'Synthetic historical read',
          text:'PRIVATE_SOURCE_BODY_SHOULD_NOT_BE_IN_CHOICES',capturedAt:stamp,links:[]}]}};
    assert.equal((await f.http(WORKER_PATH,message)).status,'completed');
    return {jobId:queued.jobId,observedAt:stamp};
  };

  const first=await finish('https://www.google.com/');
  const originalList=(await f.call('jh_station_worker_status',{})).recentPublicReadReceipts;
  assert.equal(originalList.items.length,1);
  assert.equal(originalList.items[0].number,1);
  assert.equal(originalList.items[0].jobId,first.jobId);
  assert.match(originalList.selection.revision,/^[a-f0-9]{64}$/);
  const firstChoice=await f.call('jh_station_web_status',{
    selectionNumber:1,selectionRevision:originalList.selection.revision});
  assert.equal(firstChoice.status,'completed');
  assert.equal(firstChoice.selectedReceiptNumber,1);
  assert.equal(firstChoice.jobId,first.jobId);
  assert.equal(firstChoice.originalReadEvidence.status,'original_receipt_matched');
  assert.equal(firstChoice.originalReadEvidence.checkoutAuthorized,false);
  assert.equal(firstChoice.result,undefined,'numbered mobile lookup must not return original page text');
  assert.equal(firstChoice.mobileReadback.version,1);
  assert.equal(firstChoice.mobileReadback.format,'numbered_plain_text_ko');
  assert.deepEqual(firstChoice.mobileReadback.lines,[
    '1번 · 원본 조회 기록 확인',
    '사이트: www.google.com',
    '확인 시각: '+new Date(first.observedAt+9*60*60*1000)
      .toISOString().slice(0,16).replace('T',' ')+' KST (과거 조회)',
    '등록 PC의 조회 영수증을 대조했습니다.',
    '새 웹 조회·주문·결제는 실행하지 않았습니다.'
  ]);
  assert.equal(firstChoice.mobileReadback.verifiedOriginalReceipt,true);
  assert.equal(firstChoice.mobileReadback.includesPageText,false);
  assert.equal(firstChoice.mobileReadback.historicalReadOnly,true);
  assert.equal(firstChoice.mobileReadback.startsNewWork,false);
  assert.equal(JSON.stringify(firstChoice).includes('PRIVATE_SOURCE_BODY'),false);
  assert.equal(JSON.stringify(firstChoice).includes('Synthetic historical read'),false);
  const firstCompat=await f.compat({operation:'status',selectionNumber:1,
    selectionRevision:originalList.selection.revision},STATION_PEER_MARKER);
  assert.equal(firstCompat.status,'completed');
  assert.equal(firstCompat.selectedReceiptNumber,1);
  assert.equal(firstCompat.jobId,first.jobId);
  assert.equal(firstCompat.originalReadEvidence.status,'original_receipt_matched');
  assert.equal(firstCompat.originalReadEvidence.paymentSubmissionAllowed,undefined);
  assert.equal(firstCompat.originalReadEvidence.checkoutAuthorized,false);
  assert.equal(firstCompat.result,undefined,'peer compatibility must also redact source text');
  assert.deepEqual(firstCompat.mobileReadback,firstChoice.mobileReadback);
  assert.equal(JSON.stringify(firstCompat).includes('PRIVATE_SOURCE_BODY'),false);
  const legacyCompat=await f.compat({operation:'status',jobId:first.jobId},
    STATION_PEER_MARKER);
  assert.equal(legacyCompat.status,'completed');
  assert.equal(legacyCompat.jobId,first.jobId);
  assert.equal(legacyCompat.originalReadEvidence.status,'original_receipt_matched');
  assert.equal(legacyCompat.result.pages[0].text,'PRIVATE_SOURCE_BODY_SHOULD_NOT_BE_IN_CHOICES',
    'explicit original job ID lookup keeps its previous full source behavior');
  assert.equal(legacyCompat.mobileReadback,undefined);
  assert.equal(JSON.stringify(firstChoice.originalReadEvidence).includes('PRIVATE_SOURCE_BODY'),false);
  assert.equal((await f.call('jh_station_web_status',{jobId:first.jobId,
    selectionNumber:1,selectionRevision:originalList.selection.revision})).status,
    'job_unavailable','mixed ID and numbered choice never resolves ambiguously');

  const second=await finish('https://www.naver.com/?q=PRIVATE_QUERY');
  const changedList=(await f.call('jh_station_worker_status',{})).recentPublicReadReceipts;
  assert.deepEqual(changedList.items.map(x=>x.number),[1,2]);
  assert.deepEqual(changedList.items.map(x=>x.jobId),[second.jobId,first.jobId]);
  assert.notEqual(changedList.selection.revision,originalList.selection.revision);
  assert.notEqual(changedList.items[0].jobId,originalList.items[0].jobId,
    'a stale 1번 must never silently select the new first job');
  const stale=await f.call('jh_station_web_status',{
    selectionNumber:1,selectionRevision:originalList.selection.revision});
  assert.equal(stale.status,'selection_stale');
  assert.equal(stale.mobileRecovery,undefined,'nonempty stale results retain the existing choices shape');
  assert.equal(stale.next,'refresh_recent_public_reads');
  assert.deepEqual(stale.currentMobileChoices.lines,changedList.selection.mobileText.lines,
    'the same owner/chat can safely see the updated mobile list without a new web job');
  assert.equal(stale.currentMobileChoices.format,'numbered_plain_text_ko');
  assert.equal(stale.currentMobileChoices.requiresUserReselection,true);
  assert.equal(stale.currentMobileChoices.requiresFreshRevision,true);
  assert.equal(stale.currentMobileChoices.autoSelectAllowed,false);
  assert.equal(stale.currentMobileChoices.startsNewWork,false);
  assert.equal(stale.currentMobileChoices.historicalReadOnly,true);
  assert.equal(JSON.stringify(stale).includes(first.jobId),false);
  assert.equal(JSON.stringify(stale).includes(second.jobId),false);
  assert.equal(JSON.stringify(stale).includes(changedList.selection.revision),false);
  assert.equal(JSON.stringify(stale).includes('PRIVATE_QUERY'),false);
  assert.equal(JSON.stringify(stale).includes('PRIVATE_SOURCE_BODY'),false);
  const staleCompat=await f.compat({operation:'status',selectionNumber:1,
    selectionRevision:originalList.selection.revision},STATION_PEER_MARKER);
  assert.deepEqual(staleCompat,stale);
  assert.equal(JSON.stringify(staleCompat).includes(first.jobId),false);
  const absent=await f.call('jh_station_web_status',{
    selectionNumber:3,selectionRevision:changedList.selection.revision});
  assert.equal(absent.status,'selection_stale');
  assert.deepEqual(absent.currentMobileChoices.lines,changedList.selection.mobileText.lines,
    'a nonexistent number must not fall through to a valid neighboring receipt');
  const refreshed=(await f.call('jh_station_worker_status',{})).recentPublicReadReceipts;
  assert.equal(refreshed.selection.revision,changedList.selection.revision);
  const original=await f.call('jh_station_web_status',{
    selectionNumber:2,selectionRevision:changedList.selection.revision});
  assert.equal(original.status,'completed');
  assert.equal(original.selectedReceiptNumber,2);
  assert.equal(original.jobId,first.jobId);
  assert.equal(original.originalReadEvidence.status,'original_receipt_matched');
  assert.equal(original.originalReadEvidence.observedAt,first.observedAt);
  const selectedViaPeer=await f.compat({operation:'status',selectionNumber:2,
    selectionRevision:changedList.selection.revision},STATION_PEER_MARKER);
  assert.equal(selectedViaPeer.status,'completed');
  assert.equal(selectedViaPeer.selectedReceiptNumber,2);
  assert.equal(selectedViaPeer.jobId,first.jobId);
  assert.equal(selectedViaPeer.originalReadEvidence.observedAt,first.observedAt);
  assert.deepEqual(selectedViaPeer.mobileReadback,original.mobileReadback);
  assert.equal(selectedViaPeer.result,undefined);
  const latest=await f.call('jh_station_web_status',{
    selectionNumber:1,selectionRevision:changedList.selection.revision});
  assert.equal(latest.jobId,second.jobId);
  assert.equal(latest.selectedReceiptNumber,1);
  assert.equal(latest.result,undefined);
  assert(latest.mobileReadback.lines.some(line=>line==='사이트: www.naver.com'));
  assert.equal(JSON.stringify(latest).includes('PRIVATE_QUERY'),false);
  assert.equal(JSON.stringify(latest).includes('PRIVATE_SOURCE_BODY'),false);
  assert.equal(JSON.stringify(refreshed).includes('PRIVATE_SOURCE_BODY'),false);

  const third=await finish('https://www.koreanair.com/');
  const fourth=await finish('https://www.booking.com/');
  const capped=(await f.call('jh_station_worker_status',{})).recentPublicReadReceipts;
  assert.deepEqual(capped.items.map(x=>x.number),[1,2,3]);
  assert.deepEqual(capped.selection.mobileText.lines.map(x=>x.match(/^\d번/u)?.[0]),['1번','2번','3번']);
  assert(capped.selection.mobileText.lines.every((line,i)=>line.includes(capped.items[i].siteHost)));
  assert(capped.selection.mobileText.lines.every(line=>!line.includes('PRIVATE_SOURCE_BODY')));
  assert(capped.selection.mobileText.lines.every(line=>line.includes('보관 종료 예정')));
  assert(capped.selection.mobileText.lines.every(line=>!line.includes('PRIVATE_QUERY')));
  assert.equal(capped.selection.mobileText.historicalReadOnly,true);
  assert.deepEqual(capped.items.map(x=>x.jobId),[fourth.jobId,third.jobId,second.jobId]);
  assert.equal(capped.maxItems,3);
  assert.equal(capped.items.some(x=>x.jobId===first.jobId),false);
  assert.equal(capped.selection.mustRecheckSameChat,true);
  assert.equal(capped.selection.startsNewWork,false);
  assert.notEqual(capped.selection.revision,changedList.selection.revision);
  const shifted=await f.call('jh_station_web_status',{
    selectionNumber:2,selectionRevision:changedList.selection.revision});
  assert.equal(shifted.status,'selection_stale');
  assert.deepEqual(shifted.currentMobileChoices.lines,capped.selection.mobileText.lines);
  assert.equal(shifted.currentMobileChoices.autoSelectAllowed,false);
  assert.equal(shifted.currentMobileChoices.lines.length,3);
  assert.equal(JSON.stringify(shifted).includes(third.jobId),false);
  assert.equal(JSON.stringify(shifted).includes(fourth.jobId),false);
  const thirdChoice=await f.call('jh_station_web_status',{
    selectionNumber:3,selectionRevision:capped.selection.revision});
  assert.equal(thirdChoice.jobId,second.jobId);
  assert.equal(thirdChoice.selectedReceiptNumber,3);
  assert.equal(thirdChoice.result,undefined);
  assert.equal(thirdChoice.mobileReadback.historicalReadOnly,true);
  assert.equal(JSON.stringify(thirdChoice).includes('PRIVATE_QUERY'),false);
  const foreign={...f.metadata,'openai/session':'foreign-chat'};
  assert.equal((await f.call('jh_station_worker_status',{},foreign))
    .recentPublicReadReceipts.items.length,0);
  const foreignSelection=await f.call('jh_station_web_status',{
    selectionNumber:1,selectionRevision:capped.selection.revision},foreign);
  assert.deepEqual(foreignSelection,emptyRecovery,'foreign records cannot be distinguished from no retained receipts');
  assert.equal(JSON.stringify(foreignSelection).includes(capped.selection.revision),false);
  assert.equal(JSON.stringify(foreignSelection).includes(fourth.jobId),false);
  const foreignViaCompat=await f.compat({operation:'status',selectionNumber:1,
    selectionRevision:capped.selection.revision},STATION_PEER_MARKER,foreign);
  assert.deepEqual(foreignViaCompat,emptyRecovery);
  assert.equal((await f.http(WORKER_PATH,{operation:'claim',worker:f.publicWorker})).status,'idle',
    'compatibility numbered status must never enqueue browser work');
});

test('real MCP and compatibility phone entry preserve owner scope and cannot carry private input',async t=>{
  const f=await fixture(t),jobId=randomUUID();
  assert.equal((await f.call('jh_station_phone',{operation:'open',jobId},null)).status,'chat_session_required');
  f.setGrant({...f.initialGrant,resource:f.config.serverOrigin+'/station/mcp'});
  assert.equal((await f.call('jh_station_phone',{operation:'open',jobId})).status,'owner_authorization_required');
  f.setGrant(f.initialGrant);
  assert.equal((await f.call('jh_station_phone',{operation:'open',jobId})).reason,'phone_receiver_update_required');
  assert.equal((await f.compat({operation:'phone',request:{operation:'open',jobId}})).reason,'phone_receiver_update_required');
  assert.equal((await f.compat({operation:'phone',request:{operation:'text',jobId,text:'synthetic-secret'}})).status,'invalid_station_compat_request');
  assert.equal((await f.http(PHONE_PATH,{operation:'poll',protocol:1,worker:f.checkoutWorker})).status,'idle');
  const health=await f.call('jh_station_checkout_worker_status',{});
  assert.equal(health.phoneControl.status,'ready');
  assert.equal((await f.call('jh_station_phone',{operation:'open',jobId})).reason,'phone_session_changed');
  assert.equal((await f.claim()).status,'idle');
});

function evidence(f, claim, overrides = {}) {
  const now = Date.now();
  const result = {sessionId: claim.task.sessionId, actionId: claim.task.actionId,
    state: 'ready', revision: (claim.task.revision ?? 0) + 1,
    merchantId: 'synthetic-reviewed-profile', url, title: 'Synthetic page, no merchant was visited', controls: [], ...overrides,
    execution: {...f.checkoutWorker, startedAt: now, finishedAt: now}};
  return {operation: 'complete', jobId: claim.jobId, lease: claim.lease, taskDigest: claim.taskDigest,
    outcome: receiptOutcomeForState(result.state), result, ...(result.reason ? {reason: result.reason} : {})};
}

test('existing owner registration authorizes the new adapter only on its exact authenticated worker route', async t => {
  const f = await fixture(t), heartbeat = {operation: 'heartbeat', worker: f.checkoutWorker};
  assert.equal((await f.http(CHECKOUT_PATH, heartbeat, {authorization: ''})).http, 401);
  assert.equal((await f.http(CHECKOUT_PATH, heartbeat, {authorization: 'Bearer ' + randomBytes(32).toString('hex')})).http, 401);
  assert.equal((await f.http(CHECKOUT_PATH, heartbeat, {origin: f.config.serverOrigin})).http, 400);
  assert.equal((await f.http(CHECKOUT_PATH, heartbeat, {cookie: 'site=session'})).http, 400);
  assert.equal((await f.http(CHECKOUT_PATH, heartbeat, {'content-type': 'text/plain'})).http, 400);
  assert.equal((await f.http(CHECKOUT_PATH + '?override=1', heartbeat)).http, 404);
  for (const worker of [f.publicWorker, {...f.checkoutWorker, workerId: randomUUID()}, {...f.checkoutWorker, hostname: 'OTHER-PC'}])
    assert.equal((await f.http(CHECKOUT_PATH, {...heartbeat, worker})).http, 403);
  assert.equal((await f.http(WORKER_PATH, heartbeat)).http, 403);
  assert.equal((await f.heartbeat(f.publicWorker)).status, 'ready');
  assert.equal((await f.call('jh_station_checkout_worker_status', {})).status, 'worker_not_connected');
  assert.equal((await f.heartbeat()).status, 'ready');
  const ready = await f.compat({operation: 'health'});
  assert.equal(ready.status, 'ready');
  assert.deepEqual(ready.worker, f.checkoutWorker);
  assert.equal((await f.call('jh_station_worker_status', {})).worker.adapter, PUBLIC_ADAPTER);
});

test('site choice is read-only, preserves the selected link and distinguishes an empty deployment from liveness', async t => {
  const f = await fixture(t), request = {operation: 'resolve'};
  const selectedUrl = 'https://www.samsung.com/sec/accessories/synthetic-item/?colour=black';
  assert.equal((await f.call('jh_station_checkout_sites', request)).site.id, 'samsung-kr');
  assert.equal((await f.call('jh_station_checkout_sites', request)).execution.status, 'worker_not_connected');
  await f.heartbeat(f.checkoutWorker, undefined, {version: 1, profiles: []});
  const health = await f.compat({operation: 'health'});
  assert.equal(health.status, 'ready');
  assert.equal(health.checkoutProfiles.status, 'not_configured');
  assert.deepEqual(health.checkoutProfiles.profiles, []);
  const direct = await f.call('jh_station_checkout_sites', {...request, url: selectedUrl});
  const compatible = await f.compat({operation: 'sites', request: {...request, url: selectedUrl}});
  assert.deepEqual(compatible, direct);
  assert.equal(direct.url, selectedUrl);
  assert.equal(direct.execution.status, 'profile_review_required');
  assert.equal(direct.draft, undefined);
  const buds = 'https://www.samsung.com/sec/buds/galaxy-buds4/buy/?modelCode=SM-R640NZKAKOO';
  const choice = await f.call('jh_station_checkout_sites', {...request, url: buds});
  assert.deepEqual(choice.draft, {state:'draft',merchantId:'samsung-kr',url:buds,product:'갤럭시 버즈4 프로',
    color:'블랙',modelCode:'SM-R640NZKAKOO',quantity:1,currency:'KRW'});
  assert.deepEqual(choice.execution,direct.execution);
  // The owner can see exact, fail-closed readiness without enabling a visit.
  assert.equal(choice.readiness.version,2);
  assert.equal(choice.readiness.productModel,'SM-R640NZKAKOO');
  assert.equal(choice.readiness.merchantProfile,'not_configured');
  assert.equal(choice.readiness.productEntry,'unverified','a selected URL is not proof of a page visit');
  assert.equal(choice.readiness.purchaseChoice,'unverified');
  assert.equal(choice.readiness.productToPurchaseChoice,'unverified');
  assert.equal(choice.readiness.authenticationReturn,'unverified');
  assert.equal(choice.readiness.orderReview,'unverified');
  assert.equal(choice.readiness.checkoutCanStart,false);
  assert.equal(choice.readiness.liveVerified,false);
  assert.deepEqual(choice.readiness.reviewPlan.stages.map(s=>s.number),[1,2,3,4,5,6,7,8]);
  assert.equal(choice.readiness.reviewPlan.next.id,'product_public');
  assert.equal(choice.readiness.reviewPlan.version,2);
  assert.equal(choice.readiness.reviewPlan.sourceTrust.status,'original_receipt_not_verified');
  assert.equal(choice.readiness.reviewPlan.sourceTrust.linkedPurchaseRouteVerified,false);
  assert.equal(choice.readiness.reviewPlan.automaticRetryAllowed,false);
  assert.equal(choice.readiness.reviewPlan.canActivateMerchantProfile,false);
  assert.deepEqual(await f.compat({operation:'sites',request:{...request,url:buds}}),choice);
  for (const color of ['SM-R640NZWAKOO','SM-R640NZDAKOO']) {
    const other=await f.call('jh_station_checkout_sites',
      {...request,url:buds.replace('SM-R640NZKAKOO',color)});
    assert.equal(other.draft?.modelCode,color);
    assert.equal(other.readiness,undefined,'black-only readiness must not label other colors');
  }
  assert.equal(direct.readiness,undefined);
  assert.equal((await f.call('jh_station_checkout_sites',request)).readiness,undefined);
  assert.equal((await f.submit({...openTask(),merchantId:'samsung-kr',url:buds})).status,'checkout_profile_review_required');
  const sites = await f.call('jh_station_checkout_sites', {operation: 'list'});
  assert.equal(sites.sites.length, 6);
  assert(sites.sites.every(site => site.execution.status === 'profile_review_required'));
  assert.equal((await f.submit({...openTask(), merchantId: 'samsung-kr', url: selectedUrl})).status,
    'checkout_profile_review_required');
  assert.equal((await f.claim()).status, 'idle', 'an unconfigured merchant does not reserve a job or a session');
  assert.equal((await f.call('jh_station_checkout_sites', request, null)).status, 'chat_session_required');
  f.setGrant({...f.initialGrant, resource: f.config.serverOrigin + '/station/mcp'});
  assert.equal((await f.call('jh_station_checkout_sites', request)).status, 'owner_authorization_required');
  assert.equal((await f.compat({operation: 'sites', request})).status, 'owner_authorization_required');
  f.setGrant(f.initialGrant);
  for (const invalid of [{operation: 'sites', request: {operation: 'list', siteId: 'samsung-kr'}},
    {operation: 'sites', request, session: 'forged'}, {operation: 'sites', request: {...request, execute: true}}])
    assert.equal((await f.compat(invalid)).status, 'invalid_station_compat_request');
  assert.equal((await f.compat({operation: 'sites', request}, STATION_PEER_MARKER)).status, 'invalid_station_compat_request');
  assert.equal(f.ordinaryFallbacks, 0);
});

test('a worker-advertised Samsung entry does not turn public diagnostic into checkout proof', async t => {
  const f = await fixture(t);
  const buds = 'https://www.samsung.com/sec/buds/galaxy-buds4/buy/?modelCode=SM-R640NZKAKOO';
  const binding = {reviewRevision:'synthetic-readiness-v1', profileDigest:'c'.repeat(64)};
  await f.heartbeat(f.checkoutWorker, undefined, {version:2, profiles:[
    {merchantId:'samsung-kr',...binding,entryDigests:[checkoutEntryDigest(buds)]}
  ]});
  const selected=await f.call('jh_station_checkout_sites', {operation:'resolve',url:buds});
  assert.equal(selected.execution.status,'configured');
  assert.deepEqual(selected.execution.profileBinding,binding);
  assert.equal(selected.readiness.merchantProfile,'configured_unverified');
  assert.equal(selected.readiness.productEntry,'unverified');
  assert.equal(selected.readiness.authenticationReturn,'unverified');
  assert.equal(selected.readiness.checkoutCanStart,false);
  assert.equal(selected.readiness.paymentSubmissionAllowed,false);
  assert.equal(selected.readiness.liveVerified,false);
});

test('authenticated exact-entry reports gate new work while retries survive removal, expiry and legacy heartbeats', async t => {
  const f = await fixture(t), selectedUrl = 'https://www.samsung.com/sec/accessories/synthetic-item/?colour=black';
  const profileBinding = {reviewRevision: 'synthetic-site-v1', profileDigest: 'b'.repeat(64)};
  const capabilities = {version: 2, profiles: [{merchantId: 'samsung-kr', ...profileBinding,
    entryDigests: [checkoutEntryDigest(selectedUrl)]}]};
  const heartbeat = {operation: 'heartbeat', worker: f.checkoutWorker, capabilities};
  assert.equal((await f.http(CHECKOUT_PATH, heartbeat, {authorization: 'Bearer ' + randomBytes(32).toString('hex')})).http, 401);
  await f.heartbeat(f.checkoutWorker, undefined, capabilities);
  const exact = await f.call('jh_station_checkout_sites', {operation: 'resolve', url: selectedUrl});
  assert.equal(exact.execution.status, 'configured');
  assert.deepEqual(exact.execution.profileBinding, profileBinding);
  assert.equal((await f.call('jh_station_checkout_sites', {operation: 'resolve'})).execution.status, 'entry_review_required');
  const health = await f.compat({operation: 'health'});
  assert.deepEqual(health.checkoutProfiles.profiles, [{merchantId: 'samsung-kr', ...profileBinding, entryCount: 1}]);
  assert(!JSON.stringify(health).includes(selectedUrl));
  assert(!JSON.stringify(health).includes(capabilities.profiles[0].entryDigests[0]));
  for (const invalid of [{...capabilities, urls: [selectedUrl]}, {version: 1, profiles: [capabilities.profiles[0], capabilities.profiles[0]]}])
    assert.equal((await f.http(CHECKOUT_PATH, {...heartbeat, capabilities: invalid})).http, 400);
  assert.equal((await f.call('jh_station_checkout_sites', {operation: 'resolve', url: selectedUrl})).execution.status, 'configured');
  assert.equal((await f.http(WORKER_PATH, {...heartbeat, worker: f.publicWorker})).http, 400);
  const input = {...openTask(), merchantId: 'samsung-kr', url: selectedUrl, profileBinding}, requestId = randomUUID();
  const submit = task => f.call('jh_station_checkout_prepare', {requestId, task});
  assert.equal((await f.submit({...input, url: selectedUrl.replace('black', 'white')})).status, 'checkout_navigation_blocked');
  assert.equal((await f.claim()).status, 'idle');
  const queued = await submit(input);
  assert.equal(queued.status, 'queued');
  await f.heartbeat(f.checkoutWorker, undefined, {version: 1, profiles: []});
  assert.equal((await submit(input)).jobId, queued.jobId, 'an accepted request keeps its durable replay result');
  assert.equal((await submit({...input, url: selectedUrl.replace('black', 'white')})).status, 'request_conflict');
  assert.equal((await f.submit({...input, actionId: randomUUID(), sessionId: randomUUID()})).status, 'checkout_profile_review_required');
  await f.heartbeat(f.checkoutWorker, undefined, capabilities);
  await f.http(CHECKOUT_PATH, {operation: 'heartbeat', worker: f.checkoutWorker});
  assert.equal((await f.compat({operation: 'health'})).checkoutProfiles.status, 'unavailable');
  assert.equal((await f.submit({...input, actionId: randomUUID(), sessionId: randomUUID()})).status, 'checkout_capabilities_unavailable');
  await f.heartbeat(f.checkoutWorker, undefined, capabilities);
  const future = Date.now() + 60001;
  t.mock.method(Date, 'now', () => future);
  // Claim liveness must not refresh the older profile report.
  assert.equal((await f.claim()).jobId, queued.jobId);
  assert.equal((await f.compat({operation: 'health'})).checkoutProfiles.status, 'unavailable');
  assert.equal((await f.call('jh_station_checkout_sites', {operation: 'resolve', url: selectedUrl})).execution.status, 'capabilities_unavailable');
  assert.equal((await submit(input)).jobId, queued.jobId);
});

test('new opens bind the reported profile while accepted requests retain their original binding', async t => {
  const f = await fixture(t), input = openTask(), requestId = randomUUID();
  const submit = task => f.compat({operation: 'submit', requestId, task});
  await f.heartbeat();
  const {profileBinding, ...unbound} = input;
  assert.equal((await submit(unbound)).status, 'checkout_profile_review_required');
  for (const changed of [{...profileBinding, reviewRevision: 'another-review'},
    {...profileBinding, profileDigest: 'b'.repeat(64)}])
    assert.equal((await submit({...input, profileBinding: changed})).status, 'checkout_profile_changed');
  assert.equal((await f.claim()).status, 'idle', 'rejection does not reserve the session, action or request');
  const accepted = await submit(input);
  assert.equal(accepted.status, 'queued');
  const replacement = {reviewRevision: 'replacement-review', profileDigest: 'c'.repeat(64)};
  const updated = syntheticCapabilities(); Object.assign(updated.profiles[0], replacement);
  await f.heartbeat(f.checkoutWorker, undefined, updated);
  assert.equal((await submit(input)).jobId, accepted.jobId, 'same accepted task is never rebound to the latest report');
  assert.equal((await submit({...input, profileBinding: replacement})).status, 'request_conflict');
  assert.equal((await f.submit({...input, sessionId: randomUUID(), actionId: randomUUID()})).status, 'checkout_profile_changed');
  assert.equal((await f.submit(input)).status, 'checkout_action_already_used');
  const claimed = await f.claim();
  assert.equal(claimed.jobId, accepted.jobId);
  assert.deepEqual(claimed.task, input, 'the worker receives the original binding and independently rejects profile drift');
  assert.equal(claimed.taskDigest, accepted.taskDigest);
});

test('legacy capability reports remain readable but cannot admit new checkout work', async t => {
  const f = await fixture(t), input = openTask(), capabilities = syntheticCapabilities();
  const {profileDigest, ...legacyProfile} = capabilities.profiles[0];
  const legacy = {version: 1, profiles: [legacyProfile]};
  assert.equal((await f.heartbeat(f.checkoutWorker, undefined, legacy)).status, 'ready');
  const health = await f.compat({operation: 'health'});
  assert.equal(health.status, 'ready');
  assert.deepEqual(health.checkoutProfiles.profiles, [{merchantId: input.merchantId,
    reviewRevision: input.profileBinding.reviewRevision, entryCount: 1}]);
  assert.equal((await f.submit(input)).status, 'checkout_receiver_update_required');
  assert.equal((await f.claim()).status, 'idle');
  await f.heartbeat(f.checkoutWorker, undefined, capabilities);
  const requestId = randomUUID();
  const accepted = await f.compat({operation: 'submit', requestId, task: input});
  assert.equal(accepted.status, 'queued');
  await f.heartbeat(f.checkoutWorker, undefined, legacy);
  assert.equal((await f.compat({operation: 'submit', requestId, task: input})).jobId, accepted.jobId);
  assert.deepEqual((await f.claim()).task.profileBinding, input.profileBinding);
});

test('MCP and compat require ordinary owner grant and host conversation; health gates dispatch separately', async t => {
  const f = await fixture(t), input = openTask();
  await f.heartbeat();
  for (const grant of [null, {...f.initialGrant, owner: 'another-owner'},
    {...f.initialGrant, resource: f.config.serverOrigin + '/station/mcp'}, {...f.initialGrant, notebookGrant: undefined}]) {
    f.setGrant(grant);
    assert.equal((await f.submit(input)).status, 'owner_authorization_required');
    assert.equal((await f.compat({operation: 'health'})).status, 'owner_authorization_required');
  }
  f.setGrant(f.initialGrant);
  assert.equal((await f.call('jh_station_checkout_prepare', {requestId: randomUUID(), task: input}, null)).status, 'chat_session_required');
  const paused = {version: 1, phase: 'paused', reason: 'playwright_unavailable', consecutiveFailures: 1, observedAt: Date.now()};
  assert.equal((await f.heartbeat(f.checkoutWorker, paused)).status, 'ready');
  assert.equal((await f.compat({operation: 'health'})).status, 'worker_paused');
  assert.equal((await f.submit(input)).status, 'worker_not_connected');
  assert.equal((await f.claim()).status, 'idle');
  await f.heartbeat(f.checkoutWorker, {...paused, phase: 'idle', reason: null, consecutiveFailures: 0});
  assert.equal((await f.submit(input)).status, 'queued');
});

test('mixed markers, secret input and final submission never dispatch through either compatibility lane', async t => {
  const f = await fixture(t);
  await f.heartbeat(); await f.heartbeat(f.publicWorker);
  const health = {operation: 'health'};
  for (const [a, b] of [[STATION_PEER_MARKER, STATION_CHECKOUT_MARKER], [STATION_CHECKOUT_MARKER, STATION_PEER_MARKER]]) {
    const args = compatArgs(health, b);
    args.question = 'Mixed protocol ' + a + JSON.stringify(health) + '\n' + b + JSON.stringify(health);
    assert.equal((await f.call('jh_ask_peer', args)).status, 'invalid_station_compat_request');
  }
  const duplicated = compatArgs(health);
  duplicated.question += '\n' + STATION_CHECKOUT_MARKER + JSON.stringify(health);
  assert.equal((await f.call('jh_ask_peer', duplicated)).status, 'invalid_station_compat_request');
  const input = openTask();
  for (const bad of [checkoutTask('submit_payment', input.sessionId),
    checkoutTask('action', input.sessionId, {revision: 1, ref, action: 'submit', value: ''}),
    checkoutTask('action', input.sessionId, {revision: 1, ref, action: 'fill', value: 'ignored', password: 'secret'}),
    {...input, url: 'https://127.0.0.1/'}, {...input, script: 'untrusted script'}]) {
    assert.equal((await f.submit(bad)).status, 'invalid_web_request');
    assert.equal((await f.compat({operation: 'submit', requestId: randomUUID(), task: bad})).status, 'invalid_station_compat_request');
  }
  assert.equal((await f.compat({operation: 'submit', requestId: randomUUID(), task: input}, STATION_PEER_MARKER)).status, 'invalid_station_compat_request');
  const publicForbidden = {kind: 'read', urls: [url]};
  assert.equal((await f.call('jh_station_submit_web', {requestId: randomUUID(), task: publicForbidden})).status, 'invalid_web_request');
  assert.equal((await f.compat({operation: 'submit', requestId: randomUUID(), task: publicForbidden}, STATION_PEER_MARKER)).status, 'invalid_station_compat_request');
  assert.equal((await f.claim()).status, 'idle');
  assert.equal((await f.http(WORKER_PATH, {operation: 'claim', worker: f.publicWorker})).status, 'idle');
  assert.equal(f.ordinaryFallbacks, 0);
});

test('new marker, real worker HTTP receipt and SDK status complete a scoped preparation roundtrip', async t => {
  const f = await fixture(t);
  await f.heartbeat();
  const input = openTask(), requestId = randomUUID();
  const queued = await f.compat({operation: 'submit', requestId, task: input});
  assert.equal(queued.status, 'queued');
  assert.equal((await f.compat({operation: 'submit', requestId, task: input})).jobId, queued.jobId);
  const claim = await f.claim();
  assert.equal(claim.jobId, queued.jobId);
  assert.deepEqual(claim.task, input);
  const first = evidence(f, claim, {controls: [{ref, action: 'fill', label: 'Contact email', field: 'contact_email'}]});
  assert.equal((await f.http(CHECKOUT_PATH, first)).status, 'completed');
  const observed = await f.call('jh_station_checkout_status', {jobId: queued.jobId});
  assert.deepEqual(observed.result, first.result);
  assert.equal((await f.call('jh_station_web_status', {jobId: queued.jobId})).status, 'job_unavailable');
  for (const metadata of [{...f.metadata, 'openai/session': 'foreign-chat'}, {...f.metadata, 'openai/subject': 'foreign-subject'}]) {
    assert.equal((await f.compat({operation: 'status', jobId: queued.jobId}, STATION_CHECKOUT_MARKER, metadata)).status, 'job_unavailable');
    assert.equal((await f.submit(checkoutTask('snapshot', input.sessionId), metadata)).status, 'checkout_session_unavailable');
    assert.equal((await f.submit({...input, actionId: randomUUID()}, metadata)).status, 'checkout_session_unavailable');
  }
  const fill = checkoutTask('action', input.sessionId, {revision: observed.result.revision,
    ref: observed.result.controls[0].ref, action: 'fill', value: 'synthetic-contact@example.com'});
  const next = await f.submit(fill);
  const assigned = await f.claim();
  assert.equal(assigned.jobId, next.jobId);
  assert.deepEqual(assigned.task, fill);
  const wrong = evidence(f, assigned, {merchantId: 'wrong-merchant'});
  assert.equal((await f.http(CHECKOUT_PATH, wrong)).status, 'evidence_unverified');
  assert.equal((await f.http(CHECKOUT_PATH, evidence(f, assigned))).status, 'completed');
  const finished = await f.compat({operation: 'status', jobId: next.jobId});
  assert.equal(finished.result.revision, 2);
  assert.equal(JSON.stringify(finished).includes(fill.value), false);
});

test('manual-auth evidence survives HTTP and payment handoff ends all automation except close', async t => {
  const f = await fixture(t);
  await f.heartbeat();
  const input = openTask();
  await f.submit(input);
  const first = await f.claim();
  const authentication = evidence(f, first, {state: 'needs_user', reason: 'checkout_authentication_required',
    handoff: {surface: 'hospital_pc_window', reason: 'authentication'}});
  assert.equal((await f.http(CHECKOUT_PATH, authentication)).status, 'needs_user');
  assert.deepEqual((await f.call('jh_station_checkout_status', {jobId: first.jobId})).result, authentication.result);
  await f.submit(checkoutTask('resume', input.sessionId, {revision: 1}));
  const resume = await f.claim();
  const payment = {state: 'ready_for_payment', reason: 'checkout_payment_ready',
    summary: {merchant: 'Synthetic merchant', purpose: 'Synthetic selected room, not a live quote', amount: 230000,
      currency: 'KRW', selectedOptions: ['2 adults', '1 night']},
    finalControl: {label: '결제하기', observed: true, automatable: false}};
  assert.equal((await f.http(CHECKOUT_PATH, evidence(f, resume, payment))).status, 'completed');
  const state = (await f.call('jh_station_checkout_status', {jobId: resume.jobId})).result;
  assert.equal(state.state, 'ready_for_payment');
  assert.deepEqual(state.controls, []);
  await f.submit(checkoutTask('handoff', input.sessionId, {revision: state.revision, reason: 'payment'}));
  const handoff = await f.claim();
  const terminal = evidence(f, handoff, {...payment, state: 'user_control', reason: 'checkout_user_control',
    handoff: {surface: 'hospital_pc_window', reason: 'payment'}});
  assert.equal((await f.http(CHECKOUT_PATH, terminal)).status, 'completed');
  const result = (await f.call('jh_station_checkout_status', {jobId: handoff.jobId})).result;
  assert.equal(result.state, 'user_control');
  assert.deepEqual(result.handoff, {surface: 'hospital_pc_window', reason: 'payment'});
  assert.equal((await f.submit(checkoutTask('snapshot', input.sessionId))).status, 'checkout_manual_control_only');
  assert.equal((await f.submit(checkoutTask('resume', input.sessionId, {revision: result.revision}))).status, 'checkout_manual_control_only');
  assert.equal((await f.submit(checkoutTask('close', input.sessionId))).status, 'queued');
});
