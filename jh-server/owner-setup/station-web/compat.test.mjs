import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createStationPeerCompat, STATION_PEER_MARKER, STATION_CHECKOUT_MARKER} from './compat.mjs';
import {createStationBridge} from './bridge.mjs';
import {openStationQueue} from './queue.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const task = {kind: 'read', urls: ['https://www.koreanair.com/']};
const request = {operation: 'submit', requestId: 'synthetic_compat_request_0001', task};
const args = input => ({actor: 'development', requester: 'assistant_management', purpose: 'Synthetic Station compatibility verification',
  question: 'Process this explicit JH Station protocol request.\n' + STATION_PEER_MARKER + JSON.stringify(input)});
const status = result => result.structuredContent.status;

function setup(t) {
  const stateDir = mkdtempSync(join(tmpdir(), 'jh-station-compat-'));
  const config = {stateDir, accountDigest: digest('synthetic-compat-owner'), serverOrigin: 'https://station.invalid'};
  const queue = openStationQueue(config, randomBytes(32));
  const workerHash = digest(randomBytes(32));
  const info = {workerId: randomUUID(), hostname: 'SYNTHETIC-COMPAT-PC', adapter: 'playwright-public-web-v1'};
  const bridge = createStationBridge({config, queueFor: () => queue, workerHash: () => workerHash, expectedHost: () => info.hostname});
  const initialGrant = {owner: config.accountDigest, aud: config.serverOrigin, client: 'synthetic-compat-client',
    resource: config.serverOrigin + '/mcp', notebookGrant: randomUUID()};
  const metadata = {'openai/session': 'synthetic-original-chat', 'openai/subject': 'synthetic-original-subject'};
  let grant = initialGrant;
  const session = () => grant;
  const invoke = createStationPeerCompat({service: () => bridge, session});
  queue.heartbeat(workerHash, info);
  t.after(() => {queue.close(); rmSync(stateDir, {recursive: true, force: true});});
  return {queue, bridge, invoke, info, workerHash, config, metadata, initialGrant,
    setGrant(value) {grant = value;}};
}

test('ordinary peer inputs return literal null without calling Station or evaluating owner claims', () => {
  let calls = 0;
  const invoke = createStationPeerCompat({service: () => {calls++;}, session: () => {calls++;}});
  for (const input of [undefined, null, {}, {question: 'Check my public website'},
    {...args({operation: 'health'}), question: 'A normal development role question'},
    {actor: 'photo', question: 'Inspect supplied photos\nJH_PHOTO_OBSERVATIONS_V1=[]'}])
    assert.equal(invoke(input, {_meta: {'openai/session': 'synthetic-chat'}}), null);
  assert.equal(calls, 0);
});

test('exact markers reject wrong roles, workInput, forged metadata, duplicate keys and ambiguous placement without fallthrough', async () => {
  let calls = 0;
  const invoke = createStationPeerCompat({service: () => {calls++; return {};}, session: () => {calls++; return {};}});
  const valid = args({operation: 'health'}), prefix = 'Protocol request\n' + STATION_PEER_MARKER;
  const invalid = [
    {...valid, actor: 'travel'}, {...valid, requester: 'personal'}, {...valid, requester: undefined},
    {...valid, purpose: ''}, {...valid, purpose: 'x'.repeat(241)}, {...valid, workInput: undefined},
    {...valid, retryKey: 'duplicate_identifier_0001'}, {...valid, _meta: {'openai/session': 'forged'}},
    {...valid, question: STATION_PEER_MARKER + '{"operation":"health"}'},
    {...valid, question: 'Inline ' + STATION_PEER_MARKER + '{"operation":"health"}'},
    {...valid, question: valid.question + '\n'},
    {...valid, question: prefix + '{"operation":"health"}\nextra'},
    {...valid, question: prefix + '{"operation":"health"} '},
    {...valid, question: prefix + '{ "operation": "health" }'},
    {...valid, question: prefix + '{"operation":"submit","operation":"health"}'},
    {...valid, question: prefix + '{"operation":"health","operation":"health"}'},
    {...valid, question: prefix + '{"operation":"health"}\n' + STATION_PEER_MARKER + '{"operation":"health"}'},
    {...valid, question: 'Other operation JH_HISTORY_PERIODS_V1=[]\n' + STATION_PEER_MARKER + '{"operation":"health"}'},
    {...valid, question: 'x'.repeat(2200) + '\n' + STATION_PEER_MARKER + '{"operation":"health"}'},
    args({operation: 'health', session: 'forged'}), args({operation: 'health', _meta: {'openai/session': 'forged'}}),
    args({operation: 'status', jobId: 'not-a-uuid'}), args({operation: 'cancel'}),
    args({...request, task: {...task, script: 'untrusted code'}}),
    args({...request, requestId: 'short'}),
    args({...request, task: {kind: 'read', urls: ['https://127.0.0.1/']}}),
    {...valid, question: prefix + '{"operation":"submit","requestId":"synthetic_request_0002","task":{"kind":"read","urls":["https://www.koreanair.com/"],"urls":["https://www.booking.com/"]}}'},
  ];
  for (const input of invalid) {
    const response = invoke(input, {_meta: {'openai/session': 'synthetic-chat'}});
    assert.notEqual(response, null, 'invalid marker must not fall through to ordinary role dispatch');
    assert.equal(status(await response), 'invalid_station_compat_request');
  }
  assert.equal(calls, 0);
});

test('only the exact selected operation and host metadata reach the bridge', async () => {
  const calls = [], hostMetadata = {'openai/session': 'real-host-field', 'openai/subject': 'real-host-subject'};
  const session = () => ({synthetic: 'caller may not replace this function'});
  const service = Object.fromEntries(['submit', 'status', 'health'].map(operation => [operation, (input, suppliedSession, metadata) => {
    calls.push({operation, input, suppliedSession, metadata}); return {status: 'fixture_response', operation};
  }]));
  const invoke = createStationPeerCompat({service: () => service, session});
  const job = randomUUID();
  for (const input of [request, {operation: 'status', jobId: job}, {operation: 'health'}]) {
    const response = await invoke(args(input), {_meta: hostMetadata, unused: 'host-only'});
    assert.equal(response.structuredContent.operation, input.operation);
    assert.deepEqual(JSON.parse(response.content[0].text), response.structuredContent);
  }
  assert.deepEqual(calls.map(call => [call.operation, call.input]), [
    ['submit', {requestId: request.requestId, task}], ['status', {jobId: job}], ['health', {}],
  ]);
  assert.ok(calls.every(call => call.suppliedSession === session && call.metadata === hostMetadata));
});

test('real bridge owner authorization and read-only-resource denials are unchanged', async t => {
  const f = setup(t), extra = {_meta: f.metadata};
  for (const invalidGrant of [null, {...f.initialGrant, owner: 'wrong-owner'},
    {...f.initialGrant, resource: f.config.serverOrigin + '/station/mcp'},
    {...f.initialGrant, notebookGrant: undefined}]) {
    f.setGrant(invalidGrant);
    for (const operation of [request, {operation: 'health'}, {operation: 'status', jobId: randomUUID()}])
      assert.equal(status(await f.invoke(args(operation), extra)), 'owner_authorization_required');
  }
  f.setGrant(f.initialGrant);
  assert.equal(status(await f.invoke(args(request), undefined)), 'chat_session_required');
  assert.equal(status(await f.invoke(args(request), {metadata: f.metadata})), 'chat_session_required');
  assert.equal(f.queue.claim(f.workerHash, f.info).status, 'idle', 'denied requests did not dispatch work');
  const pending = f.invoke(args(request), extra);
  f.setGrant(null);
  assert.equal(status(await pending), 'owner_authorization_required', 'claims are freshly read at dispatch');
});

test('compatibility submit, worker receipt and same-conversation status make one real queue roundtrip', async t => {
  const f = setup(t), extra = {_meta: f.metadata};
  assert.equal(status(await f.invoke(args({operation: 'health'}), extra)), 'ready');
  const queued = (await f.invoke(args(request), extra)).structuredContent;
  assert.equal(queued.status, 'queued');
  assert.equal((await f.invoke(args(request), extra)).structuredContent.jobId, queued.jobId);
  assert.equal(status(await f.invoke(args({...request, task: {kind: 'read', urls: ['https://www.booking.com/']}}), extra)), 'request_conflict');
  const assigned = f.queue.claim(f.workerHash, f.info);
  assert.equal(assigned.jobId, queued.jobId);
  assert.equal(f.queue.claim(f.workerHash, f.info).status, 'idle');
  const now = Date.now();
  const receipt = {jobId: assigned.jobId, lease: assigned.lease, taskDigest: assigned.taskDigest, outcome: 'completed', result: {
    pages: [{requestedUrl: task.urls[0], url: task.urls[0], title: 'Synthetic public result', text: 'Synthetic authenticated worker page text.',
      capturedAt: now, links: []}], execution: {...f.info, startedAt: now, finishedAt: now},
  }};
  assert.equal(f.queue.complete(receipt, f.workerHash).status, 'completed');
  const result = (await f.invoke(args({operation: 'status', jobId: queued.jobId}), extra)).structuredContent;
  assert.equal(result.status, 'completed');
  assert.deepEqual(result.result, receipt.result);
  assert.equal(status(await f.invoke(args({operation: 'status', jobId: queued.jobId}),
    {_meta: {...f.metadata, 'openai/session': 'another-chat'}})), 'job_unavailable');
  assert.equal(status(await f.invoke(args({operation: 'status', jobId: queued.jobId}),
    {_meta: {...f.metadata, 'openai/subject': 'another-subject'}})), 'job_unavailable');
  f.setGrant({...f.initialGrant, notebookGrant: randomUUID()});
  assert.equal(status(await f.invoke(args({operation: 'status', jobId: queued.jobId}), extra)), 'job_unavailable');
});

test('service exceptions are bounded and contain no internal credentials or error details', async () => {
  const invoke = createStationPeerCompat({service: () => ({health() {throw Error('synthetic_internal_credential_must_not_leak');}}), session: () => null});
  const result = await invoke(args({operation: 'health'}), {_meta: {'openai/session': 'synthetic-chat'}});
  assert.equal(status(result), 'service_unavailable');
  assert.ok(!JSON.stringify(result).includes('must_not_leak'));
});

test('phone compatibility carries only a locator request and preserves the original owner/host binding',async()=>{
  const session=()=>({verified:'synthetic'}),metadata={'openai/session':'phone-original-chat'},calls=[];
  const invoke=createStationPeerCompat({service:()=>({checkout:{phone(input,providedSession,providedMeta){
    calls.push({input,providedSession,providedMeta});return {status:'synthetic_phone'};
  }}}),session});
  const phoneArgs=request=>({...args({operation:'health'}),question:'Connect this task on my phone.\n'+STATION_CHECKOUT_MARKER+
    JSON.stringify({operation:'phone',request})});
  for(const request of [{operation:'open',jobId:randomUUID()},{operation:'status',channelId:'a'.repeat(64)}])
    assert.equal(status(await invoke(phoneArgs(request),{_meta:metadata})),'synthetic_phone');
  assert.equal(calls.length,2);
  assert.ok(calls.every(call=>call.providedSession===session&&call.providedMeta===metadata));
  for(const request of [{operation:'open',jobId:randomUUID(),sessionId:randomUUID()},
    {operation:'status',channelId:'a'.repeat(64),cookie:'secret'},
    {operation:'input',channelId:'a'.repeat(64),text:'secret'},
    {operation:'open',jobId:'bad'}])
    assert.equal(status(await invoke(phoneArgs(request),{_meta:metadata})),'invalid_station_compat_request');
  assert.equal(calls.length,2,'private input and invented bindings never reach the phone service');
});
