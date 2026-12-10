import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, chmodSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {projectStationHandoff} from './station-observation.mjs';
import {buildHandoffModel,resolveHandoffSelection,handoffContextBinding} from './model.mjs';
import {handoffText} from './presentation.mjs';
import {createStationBridge} from '../../station-web/bridge.mjs';
import {openStationQueue} from '../../station-web/queue.mjs';
import * as contract from '../../station-checkout/contract.mjs';
import {checkoutDraftForUrl, matchesCheckoutDraft} from '../../station-checkout/selection.mjs';

const NOW = Date.parse('2026-12-10T08:00:00.000Z');
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const channelId = 'c'.repeat(64);
const worker = {workerId: id(100), hostname: 'SYNTHETIC-STATION', adapter: contract.ADAPTER};
const metadata = {'openai/session': 'synthetic-chat', 'openai/subject': 'synthetic-subject'};
const session = () => ({synthetic: true});
const request = {domain: 'station', jobId: id(1)};
const clone = value => structuredClone(value);

function job(n = 1, overrides = {}) {
  return {status: 'completed', jobId: id(n), taskDigest: String(n).padStart(64, '0'), worker: {...worker},
    result: {sessionId: id(50), actionId: id(200 + n), state: 'ready_for_payment', revision: n,
      merchantId: 'synthetic-shop', url: 'https://example.invalid/checkout', title: '합성 주문 준비 기록', controls: [],
      reason: 'checkout_payment_ready', summary: {merchant: '합성 판매처', purpose: '합성 상품', amount: 230000,
        currency: 'KRW', selectedOptions: ['수량 1', '선택 색상 검정']},
      finalControl: {label: '결제하기', observed: true, automatable: false},
      execution: {...worker, startedAt: NOW - 10000 + n, finishedAt: NOW - 9000 + n}}, ...overrides};
}
function health() {
  return {status: 'ready', worker: {...worker}, lastSeenAt: NOW - 100,
    phoneControl: {status: 'ready', observedAt: NOW - 100, worker: {...worker}},
    checkoutProfiles: {status: 'configured', observedAt: NOW - 100,
      profiles: [{merchantId: 'synthetic-shop', reviewRevision: 'synthetic-profile-v1', entryCount: 1, profileDigest: 'f'.repeat(64)}]}};
}
function ports(jobs = [job()], {phone, receiver = health()} = {}) {
  const calls = [];
  const service = {checkout: {
    status(args, suppliedSession, suppliedMeta) {
      assert.equal(suppliedSession, session); assert.equal(suppliedMeta, metadata);
      calls.push(['status', clone(args)]);
      return clone(jobs.find(value => value.jobId === args.jobId) ?? {status: 'job_unavailable'});
    },
    health(args, suppliedSession, suppliedMeta) {
      assert.equal(suppliedSession, session); assert.equal(suppliedMeta, metadata);
      calls.push(['health', clone(args)]); return clone(receiver);
    },
    phone(args, suppliedSession, suppliedMeta) {
      assert.equal(suppliedSession, session); assert.equal(suppliedMeta, metadata);
      assert.deepEqual(args, {operation: 'status', channelId});
      calls.push(['phone', clone(args)]); return clone(phone);
    },
    submit() {assert.fail('No Station action may be submitted by the projection');}
  }};
  return {service, calls, project(input = request, at = NOW) {return projectStationHandoff(input, {service, session, metadata, now: at});}};
}

test('projects exact original KRW/options and only prepares existing human-surface or record actions', async () => {
  const raw = job(), before = clone(raw), f = ports([raw]);
  const out = await f.project();
  assert.deepEqual(raw, before);
  assert.equal(out.source.kind, 'station_records');
  assert.equal(out.source.recordedAt, new Date(raw.result.execution.finishedAt).toISOString());
  assert.equal(out.source.observedAt, new Date(NOW).toISOString());
  assert.ok(out.records[0].fields.some(value => value.value === '230,000원 (KRW)'));
  assert.ok(out.records[0].fields.some(value => value.value === '선택 색상 검정'));
  assert.deepEqual(out.records[0].sources, [{ref: raw.result.url, label: raw.result.title}]);
  assert.deepEqual(out.actions.map(value => value.resolution), [
    {kind: 'station_status', tool: 'jh_station_checkout_status', arguments: {jobId: id(1)}},
    {kind: 'station_phone', tool: 'jh_station_phone', arguments: {operation: 'open', jobId: id(1)}}
  ]);
  assert.equal(out.safety.currentExternalResultVerified, false);
  assert.equal(out.safety.automaticReplayAllowed, false);
  assert.equal(out.records[0].state, 'waiting_user');
  assert.deepEqual(f.calls.map(value => value[0]), ['status', 'health']);
  assert.equal(JSON.stringify({source: out.source, subject: out.subject, records: out.records}).includes(id(1)), false);
  assert.equal(Object.hasOwn(out, 'writesState'), false);
});

// Native selection contract samples only. The URL is an exact lookup key, never fetched.
function draftChannel() {
  const url = 'https://www.samsung.com/sec/buds/galaxy-buds4/buy/?modelCode=SM-R640NZKAKOO';
  const draft = clone(checkoutDraftForUrl(url)), raw = job(), receiver = health();
  receiver.checkoutProfiles.profiles[0].merchantId = draft.merchantId;
  Object.assign(raw.result, {merchantId: draft.merchantId, url: url.split('?')[0],
    summary: {merchant: '삼성닷컴', purpose: draft.product, currency: 'KRW', amount: 339000,
      selectedOptions: ['모델명 SM-R640NZKAKOO', '색상 블랙', '수량 1개', '상품금액 359,000원', '배송비 0원', '할인 20,000원',
        '배송지역 제주', '배송 가능', '기본배송비 0원', '추가배송비 0원', '쿠폰할인 10,000원', '기타할인 10,000원']}});
  assert.ok(matchesCheckoutDraft(draft, raw.result.summary));
  const phone = {status: 'ready_for_payment', channelId, jobId: raw.jobId, jobStatus: 'completed',
    expiresAt: NOW + 10000, draft, canPrepare: false, preparation: 'review_required'};
  const f = ports([raw], {phone, receiver});
  return {raw, phone, project: async () => {
    const out = await f.project({...request, channelId});
    assert.deepEqual(f.calls, [['status', {jobId: raw.jobId}], ['phone', {operation: 'status', channelId}], ['health', {}]]);
    assert.equal(out.safety.currentExternalResultVerified, false);
    assert.equal(out.safety.automaticReplayAllowed, false);
    return out;
  }};
}

test('canonical phone drafts bind the original selection and preserve only a matched phone review', async () => {
  const ready = draftChannel();
  ready.phone.status = ready.raw.result.state = 'ready';
  ready.phone.canPrepare = true;
  delete ready.phone.preparation;
  for (const key of ['summary', 'finalControl', 'reason']) delete ready.raw.result[key];
  const initial = await ready.project();
  assert.deepEqual(initial.revisionInputs.phone, ready.phone);
  const fields = initial.records.find(r => r.id === 'station-phone').fields;
  assert.deepEqual(fields.find(f => f.label === '모델'), {label: '모델', value: ready.phone.draft.modelCode});
  assert.equal(fields.find(f => f.label === '준비 상태').value, '준비 전');
  const matched = draftChannel(), out = await matched.project();
  assert.deepEqual(out.revisionInputs.phone, matched.phone);
  assert.deepEqual(out.actions.map(a => a.id), ['inspect-record', 'open-user-surface']);
  assert.deepEqual(out.actions[1].resolution, {kind: 'station_phone', tool: 'jh_station_phone',
    arguments: {operation: 'open', jobId: request.jobId}});
  for (const change of [
    f => {f.phone.preparation = 'manual_payment';},
    f => {f.raw.result.summary.selectedOptions.length = 6;},
    f => {f.raw.result.summary.selectedOptions[7] = '배송 불가';},
    f => {f.raw.result.summary.selectedOptions[9] = '추가배송비 3,000원';},
    f => {f.raw.result.summary.selectedOptions[10] = '쿠폰할인 9,999원';},
    f => {f.phone.preparation = 'selection_mismatch';},
    f => {f.phone.preparation = 'review_changed';},
    f => {delete f.phone.preparation;},
    f => {f.phone.preparation = 'needs_user';},
    f => {f.raw.result.merchantId = 'other-shop';},
    f => {f.raw.result.summary.selectedOptions[1] = '색상 화이트';},
    f => {f.raw.result.summary.amount += 1;}
  ]) {
    const current = draftChannel(); change(current);
    const guarded = await current.project();
    assert.deepEqual(guarded.actions.map(a => a.id), ['inspect-record']);
    assert.equal(guarded.actions[0].resolution.kind, 'station_status');
    assert.equal(guarded.safety.requiresNewReview, true);
    assert.notDeepEqual(guarded.revisionInputs, out.revisionInputs);
  }
  for (const state of ['active', 'stopped', 'no_safe_step']) {
    const current = draftChannel(); current.phone.preparation = state;
    const held = await current.project();
    assert.deepEqual(held.actions.map(a => a.id), ['inspect-record']);
    assert.equal(held.safety.requiresResultInspection, true);
  }
});

test('delivery and price failures preserve the specific reason and allow record inspection only', async () => {
  for (const [preparation, label] of [['delivery_unavailable', '배송 불가'], ['delivery_unverified', '배송 조건 미확인'],
    ['amount_mismatch', '금액 불일치']]) {
    const f = draftChannel();
    f.phone.preparation = preparation;
    const out = await f.project(), record = out.records.find(r => r.id === 'station-phone');
    assert.equal(record.statusLabel, label);
    assert.equal(record.fields.find(r => r.label === '준비 상태').value, label);
    assert.equal(out.safety.requiresNewReview, true);
    assert.equal(out.safety.requiresResultInspection, true);
    assert.deepEqual(out.actions.map(a => a.resolution.kind), ['station_status']);
  }
});

test('manual handoff needs a matching private user-control record and all delivery terms', async () => {
  for (const corrupt of [false, true]) {
    const f = draftChannel();
    f.phone.preparation = 'manual_payment';
    f.phone.status = 'user_control';
    Object.assign(f.raw.result, {state: 'user_control', reason: 'checkout_user_control',
      handoff: {surface: 'hospital_pc_window', reason: 'payment'}});
    if (corrupt) f.raw.result.summary.selectedOptions.pop();
    const out = await f.project();
    assert.deepEqual(out.actions.map(a => a.id), corrupt ? ['inspect-record'] : ['inspect-record', 'open-user-surface']);
    assert.equal(out.safety.requiresNewReview, corrupt);
    assert.equal(out.safety.userControlsRequired, true);
  }
});

test('phone option stages remain visible without reopening uncertain or blocked work', async () => {
  for (const stage of ['owner_options', 'checking_options', 'options_confirmed', 'options_blocked']) {
    const f = draftChannel();
    f.phone.status = f.raw.result.state = 'ready';
    for (const key of ['summary', 'finalControl', 'reason']) delete f.raw.result[key];
    f.phone.preparation = stage;
    f.phone.canPrepare = stage === 'options_confirmed';
    const out = await f.project();
    const held = ['checking_options', 'options_blocked'].includes(stage);
    assert.equal(out.safety.requiresResultInspection, held);
    assert.equal(out.actions.length, held ? 1 : 2);
    assert.equal(out.revisionInputs.phone.preparation, stage);
    if (held) {f.phone.canPrepare = true; await assert.rejects(f.project(), {code: 'A2UI_HANDOFF_STATION_INVALID_SOURCE'});}
  }
});

test('invalid preparation fields and counterfeit draft values never pass the phone observation contract', async () => {
  for (const edit of [p => {p.draft.quantity = 2;}, p => {p.draft.color = '화이트';},
    p => {p.draft.url += '&quantity=2';}, p => {p.draft.approved = true;},
    p => {p.canPrepare = 'true';}, p => {p.canPrepare = true;}, p => {p.preparation = 'paid';},
    p => {delete p.draft;}, p => {delete p.canPrepare;}, p => {p.authorizesExecution = true;}]) {
    const f = draftChannel(); edit(f.phone);
    await assert.rejects(f.project(), {code: 'A2UI_HANDOFF_STATION_INVALID_SOURCE'});
  }
});

test('follows the original continuation, preserves both receipts, and binds an existing channel to that path', async () => {
  const first = job(1, {phoneContinuationJobId: id(2)}), second = job(2);
  const phone = {status: 'returned', channelId, jobId: id(2), jobStatus: 'completed', expiresAt: NOW + 10000};
  const f = ports([first, second], {phone}), out = await f.project({...request, channelId});
  assert.equal(out.records.length, 4);
  assert.deepEqual(out.revisionInputs.jobs, [first, second]);
  assert.equal(out.records[0].label, '원 작업 기록');
  assert.equal(out.records[1].label, '후속 작업 기록 1');
  assert.equal(out.records[2].statusLabel, '같은 작업으로 복귀');
  assert.equal(out.actions.length, 1);
  assert.equal(out.actions[0].resolution.arguments.jobId, id(2));
  assert.deepEqual(f.calls.map(value => value[0]), ['status', 'status', 'phone', 'health']);
});

test('rejects foreign jobs, mismatched sessions/workers, cycles, overlong chains and unrelated channels', async () => {
  const wrongIdPorts = ports();
  wrongIdPorts.service.checkout.status = () => job(2);
  await assert.rejects(wrongIdPorts.project(), {code: 'A2UI_HANDOFF_STATION_INVALID_SOURCE'});
  for (const change of [value => {value.result.sessionId = id(51);}, value => {
    value.worker.workerId = id(101); value.result.execution.workerId = id(101);
  }, value => {value.result.merchantId = 'other-shop';}]) {
    const next = job(2); change(next);
    await assert.rejects(ports([job(1, {phoneContinuationJobId: id(2)}), next]).project(), {code: 'A2UI_HANDOFF_STATION_CONTINUATION_INVALID'});
  }
  await assert.rejects(ports([job(1, {phoneContinuationJobId: id(1)})]).project(), {code: 'A2UI_HANDOFF_STATION_CONTINUATION_INVALID'});
  const chain = Array.from({length: 9}, (_, i) => job(i + 1, i < 8 ? {phoneContinuationJobId: id(i + 2)} : {}));
  const long = ports(chain);
  await assert.rejects(long.project(), {code: 'A2UI_HANDOFF_STATION_CONTINUATION_INVALID'});
  assert.equal(long.calls.length, 8);
  const phone = {status: 'returned', channelId, jobId: id(9), jobStatus: 'completed', expiresAt: NOW + 10000};
  await assert.rejects(ports([job()], {phone}).project({...request, channelId}), {code: 'A2UI_HANDOFF_STATION_CHANNEL_MISMATCH'});
});

test('native response validation rejects forged authority, invalid amounts, execution identities and unsupported statuses', async () => {
  const changes = [
    raw => {raw.verifiedByHost = true;},
    raw => {raw.status = 'paid';},
    raw => {raw.result.summary.amount = '230000';},
    raw => {raw.result.summary.amount = Number.MAX_SAFE_INTEGER + 1;},
    raw => {raw.result.summary.currency = 'USD';},
    raw => {raw.result.execution.workerId = id(101);},
    raw => {raw.result.execution.finishedAt = NOW + 30001;},
    raw => {raw.result.execution.approved = true;},
    raw => {raw.result.state = 'paid';},
    raw => {delete raw.result.execution;},
    raw => {raw.status = 'failed';}
  ];
  for (const change of changes) {
    const raw = job(); change(raw);
    await assert.rejects(ports([raw]).project(), {code: 'A2UI_HANDOFF_STATION_INVALID_SOURCE'});
  }
  await assert.rejects(ports().project({...request, result: job().result}), {code: 'A2UI_HANDOFF_STATION_INVALID_REQUEST'});
});

test('changed terms, uncertain/expired/failed/closed records and unknown channels never acquire payment authority', async () => {
  const changed = job(); changed.result.reason = 'checkout_review_changed';
  const changedOut = await ports([changed]).project();
  assert.equal(changedOut.safety.requiresNewReview, true);
  assert.equal(changedOut.actions.length, 1);
  assert.equal(changedOut.actions[0].intent, 'review_changed_terms');
  assert.equal(changedOut.actions[0].resolution.kind, 'station_status');
  const cases = [
    ...['queued', 'claimed', 'failed', 'outcome_unknown', 'expired', 'cancelled'].map(status =>
      ({status, jobId: id(1), taskDigest: '1'.repeat(64), worker: {...worker}})),
    {status: 'result_expired', jobId: id(1), taskDigest: '1'.repeat(64), outcome: 'completed'}
  ];
  for (const raw of cases) {
    const out = await ports([raw]).project();
    assert.equal(out.safety.requiresResultInspection, true);
    assert.equal(out.actions.length, 1);
    assert.equal(out.actions[0].resolution.kind, 'station_status');
  }
  const closed = job();
  closed.result = {sessionId: id(50), actionId: id(201), state: 'closed', revision: 2,
    merchantId: 'synthetic-shop', url: '', title: '', controls: [], execution: closed.result.execution};
  const closedOut = await ports([closed]).project();
  assert.equal(closedOut.records[0].statusLabel, 'Station 작업창 닫힘');
  assert.equal(closedOut.actions.length, 1);
  for (const phone of [{status: 'unavailable', reason: 'phone_session_changed'},
    {status: 'user_control', channelId, jobId: id(1), jobStatus: 'completed', expiresAt: NOW - 1}]) {
    const out = await ports([job()], {phone}).project({...request, channelId});
    assert.equal(out.actions.length, 1);
    assert.equal(out.safety.requiresResultInspection, true);
  }
});

test('revision conditions retain full options and profile binding but exclude read/heartbeat clocks', async () => {
  const first = await ports().project();
  const shifted = health(); shifted.lastSeenAt += 200; shifted.phoneControl.observedAt += 200; shifted.checkoutProfiles.observedAt += 200;
  const second = await ports([job()], {receiver: shifted}).project(request, NOW + 1000);
  assert.deepEqual(first.revisionInputs, second.revisionInputs);
  for (const edit of [raw => {raw.result.summary.amount += 1;}, raw => {raw.result.summary.selectedOptions[0] = '수량 2';}]) {
    const raw = job(); edit(raw);
    assert.notDeepEqual((await ports([raw]).project()).revisionInputs, first.revisionInputs);
  }
  const changedProfile = health(); changedProfile.checkoutProfiles.profiles[0].profileDigest = 'e'.repeat(64);
  assert.notDeepEqual((await ports([job()], {receiver: changedProfile}).project()).revisionInputs, first.revisionInputs);
  const unavailable = health(); unavailable.phoneControl = {status: 'receiver_update_required'};
  assert.equal((await ports([job()], {receiver: unavailable}).project()).actions.length, 1);
  const many = job(); many.result.summary.amount = Number.MAX_SAFE_INTEGER;
  many.result.summary.selectedOptions = Array.from({length: 30}, (_, i) => `원 선택 조건 ${i + 1}`);
  const out = await ports([many]).project();
  assert.equal(out.records[0].fields.length, 20);
  assert.match(out.records[0].detail, /선택 조건 14개를 생략/);
  assert.ok(out.records[0].fields.some(value => value.value === '9,007,199,254,740,991원 (KRW)'));
  assert.deepEqual(out.revisionInputs.jobs[0].result.summary.selectedOptions, many.result.summary.selectedOptions);
});

test('real Station bridge and encrypted queue preserve owner/chat binding without a new job or external call', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'jh-a2ui-station-observation-'));
  chmodSync(dir, 0o700);
  const config = {stateDir: dir, accountDigest: 'a'.repeat(64), serverOrigin: 'https://station.example.invalid'};
  const key = Buffer.alloc(32, 7), workerHash = 'b'.repeat(64);
  let at = NOW - 1000;
  const queue = openStationQueue(config, key, {clock: () => at, queueKind: 'checkout', protocol: contract});
  t.after(() => {queue.close(); key.fill(0); rmSync(dir, {recursive: true, force: true});});
  const claims = {owner: config.accountDigest, aud: config.serverOrigin, resource: config.serverOrigin + '/mcp',
    client: 'synthetic-client', notebookGrant: 'synthetic-grant'};
  const binding = JSON.stringify([JSON.stringify([claims.owner, claims.client, claims.resource, claims.notebookGrant]),
    metadata['openai/session'], metadata['openai/subject']]);
  const native = createStationBridge({config, queueFor: () => queue, protocol: contract,
    workerPath: '/station/checkout/worker', enableVerification: false,
    registration: () => ({workerHash, ...worker})});
  queue.heartbeat(workerHash, worker);
  const task = {kind: 'checkout', operation: 'open', sessionId: id(50), actionId: id(201),
    merchantId: 'synthetic-shop', url: 'https://example.invalid/checkout',
    profileBinding: {reviewRevision: 'synthetic-profile-v1', profileDigest: 'f'.repeat(64)}};
  const queued = queue.enqueue(binding, 'synthetic-station-request-0001', task, workerHash, worker.hostname);
  assert.equal(queued.status, 'queued');
  const claim = queue.claim(workerHash, worker);
  at += 10;
  const result = {...job().result, execution: {...worker, startedAt: claim.claimedAt, finishedAt: at}};
  assert.equal(queue.complete({jobId: claim.jobId, lease: claim.lease, taskDigest: claim.taskDigest,
    outcome: 'completed', result}, workerHash, worker).status, 'completed');
  const service = {checkout: native}, input = {domain: 'station', jobId: claim.jobId};
  const out = await projectStationHandoff(input, {service, session: () => claims, metadata, now: NOW});
  assert.equal(out.records[0].statusLabel, '결제 내용 확인 단계');
  assert.equal(out.actions.length, 1); // No real phone receiver has been observed.
  await assert.rejects(projectStationHandoff(input, {service, session: () => ({...claims, owner: 'd'.repeat(64)}), metadata, now: NOW}),
    {code: 'A2UI_HANDOFF_STATION_AUTH_REQUIRED'});
  await assert.rejects(projectStationHandoff(input, {service, session: () => claims, metadata: {}, now: NOW}),
    {code: 'A2UI_HANDOFF_STATION_CHAT_REQUIRED'});
  await assert.rejects(projectStationHandoff(input, {service, session: () => claims,
    metadata: {...metadata, 'openai/session': 'other-synthetic-chat'}, now: NOW}), {code: 'A2UI_HANDOFF_STATION_SOURCE_UNAVAILABLE'});
  assert.equal(queue.claim(workerHash, worker).status, 'idle');
  assert.equal(queue.enqueue(binding, 'synthetic-station-request-0001', task, workerHash, worker.hostname).jobId, queued.jobId);
});

test('보조 응답 단절 시 마지막 원 결과 기록을 보존하고 현재 단계와 분리한다',async()=>{
  const raw=job(),before=clone(raw);
  const f=ports([raw],{receiver:{status:'service_unavailable'}});
  const out=await f.project();
  const gap=out.records.find(r=>r.id==='station-progress-gap');
  const record=out.records.find(r=>r.id==='station-record-0');
  assert.equal(gap.state,'unconfirmed');
  assert.equal(gap.statusLabel,'현재 단계 미확인');
  assert.equal(gap.recordedAt,new Date(raw.result.execution.finishedAt).toISOString());
  assert.equal(gap.checkedAt,new Date(NOW).toISOString());
  assert.equal(gap.fields[0].value,'결제 내용 확인 단계');
  assert.equal(gap.fields[1].value,gap.recordedAt);
  assert.ok(record.fields.some(x=>x.value==='230,000원 (KRW)'));
  assert.equal(out.records.find(r=>r.id==='station-receiver').recordedAt,null);
  assert.deepEqual(out.actions.map(a=>a.id),['inspect-record']);
  assert.equal(out.safety.requiresResultInspection,true);
  assert.equal(out.safety.userControlsRequired,false);
  assert.equal(out.safety.currentExternalResultVerified,false);
  assert.equal(out.safety.automaticReplayAllowed,false);
  assert.deepEqual(raw,before);
  assert.deepEqual(f.calls.map(x=>x[0]),['status','health']);
});
test('휴대폰 조회 타임아웃과 실행기 재연결 상태는 기존 작업 재실행으로 연결하지 않는다',async()=>{
  const timeout=ports();
  timeout.service.checkout.phone=()=>{throw Object.assign(Error('synthetic timeout'),{code:'ETIMEDOUT'});};
  const disconnected=await timeout.project({...request,channelId});
  assert.equal(disconnected.records.find(r=>r.id==='station-phone').statusLabel,'휴대폰 응답 미확인');
  assert.equal(disconnected.records.find(r=>r.id==='station-progress-gap').statusLabel,'현재 단계 미확인');
  assert.deepEqual(disconnected.actions.map(a=>a.id),['inspect-record']);
  const receiver={...health(),status:'worker_reconnecting'};
  const reconnecting=await ports([job()],{receiver}).project();
  assert.equal(reconnecting.records.find(r=>r.id==='station-progress-gap').state,'unconfirmed');
  assert.equal(reconnecting.records.find(r=>r.id==='station-receiver').recordedAt,new Date(receiver.lastSeenAt).toISOString());
  assert.deepEqual(reconnecting.actions.map(a=>a.id),['inspect-record']);
});
test('접수 후 결과가 없는 작업에는 마지막 실행기 확인 시각을 만들지 않는다',async()=>{
  const raw={status:'queued',jobId:id(1),taskDigest:'1'.repeat(64)};
  const f=ports([raw],{receiver:{status:'service_unavailable'}});
  const out=await f.project();
  const gap=out.records.find(r=>r.id==='station-progress-gap');
  assert.equal(gap.recordedAt,null);
  assert.equal(gap.fields[0].value,null);
  assert.equal(gap.fields[1].value,null);
  assert.equal(out.source.recordedAt,null);
  const previous=job(1,{phoneContinuationJobId:id(2)});
  const next={status:'claimed',jobId:id(2),taskDigest:'2'.repeat(64),worker:{...worker}};
  const continued=await ports([previous,next],{receiver:{status:'service_unavailable'}}).project();
  assert.equal(continued.records.find(r=>r.id==='station-progress-gap').recordedAt,new Date(previous.result.execution.finishedAt).toISOString());
  assert.deepEqual(continued.actions[0].resolution.arguments,{jobId:id(2)});
});
test('보조 조회의 접근 거절·위조 응답·원 작업 실패는 단절 복구로 숨기지 않는다',async()=>{
  for(const [receiver,code] of [
    [{status:'owner_authorization_required'},'A2UI_HANDOFF_STATION_AUTH_REQUIRED'],
    [{status:'chat_session_required'},'A2UI_HANDOFF_STATION_CHAT_REQUIRED'],
    [{status:'service_unavailable',forged:true},'A2UI_HANDOFF_STATION_SOURCE_UNAVAILABLE'],
    [{status:'ready'},'A2UI_HANDOFF_STATION_INVALID_SOURCE']]){
    await assert.rejects(ports([job()],{receiver}).project(),{code});
  }
  const broken=ports();
  broken.service.checkout.health=()=>{throw Error('unexpected internal failure');};
  await assert.rejects(broken.project(),{code:'A2UI_HANDOFF_STATION_UNAVAILABLE'});
  const absent=ports([]);
  await assert.rejects(absent.project(),{code:'A2UI_HANDOFF_STATION_SOURCE_UNAVAILABLE'});
});
test('연결 중단과 복구는 기존 선택 결속을 무효화하며 결과 재확인만 허용한다',async()=>{
  const f=ports(),key='a'.repeat(64);
  const options={bindingKey:key,service:f.service,session,metadata,now:NOW};
  const old=await buildHandoffModel(request,options);
  const choice=(model,actionId)=>({schema:'jh.a2ui.handoff-selection.v1',taskId:model.taskId,
    sourceRevision:model.sourceRevision,contextBinding:handoffContextBinding(key,model),actionId});
  const oldHealth=f.service.checkout.health;
  f.service.checkout.health=()=>({status:'service_unavailable'});
  const interrupted=await buildHandoffModel(request,options);
  assert.equal(interrupted.taskId,old.taskId);
  assert.notEqual(interrupted.sourceRevision,old.sourceRevision);
  assert.match(handoffText(interrupted),/현재 단계 미확인/);
  assert.match(handoffText(interrupted),/마지막 실행기 결과 기록: 결제 내용 확인 단계/);
  await assert.rejects(resolveHandoffSelection(request,choice(old,'open-user-surface'),options),/SELECTION_BINDING_MISMATCH/);
  const checked=await resolveHandoffSelection(request,choice(interrupted,'inspect-record'),options);
  assert.equal(checked.requiresResultInspection,true);
  assert.equal(checked.externalExecutionAllowed,false);
  await assert.rejects(resolveHandoffSelection(request,choice(interrupted,'open-user-surface'),options),/ACTION_NOT_FOUND/);
  f.service.checkout.health=oldHealth;
  const recovered=await buildHandoffModel(request,options);
  assert.notEqual(recovered.sourceRevision,interrupted.sourceRevision);
  await assert.rejects(resolveHandoffSelection(request,choice(interrupted,'inspect-record'),options),/SELECTION_BINDING_MISMATCH/);
});

test('검토 범위와 원 서비스 결제 대상을 구분하고 원래 금액·조건을 표시한다',async()=>{
  const raw=job(),before=clone(raw),f=ports([raw]),key='a'.repeat(64);
  const options={bindingKey:key,service:f.service,session,metadata,now:NOW};
  const model=await buildHandoffModel(request,options);
  const inspect=model.actions.find(a=>a.id==='inspect-record'),open=model.actions.find(a=>a.id==='open-user-surface');
  const values=Object.fromEntries(open.fields.map(x=>[x.label,x.value]));
  assert.equal(inspect.fields.find(x=>x.label==='이번 선택의 범위').value,'같은 업무의 원 기록 조회만 준비');
  assert.equal(values['이번 선택의 범위'],'기존 사용자 작업창 연결 준비만');
  assert.match(values['승인·외부 실행'],/승인이 아님/);
  assert.equal(values['원 기록 판매처'],'합성 판매처');
  assert.equal(values['원 기록 상품·업무'],'합성 상품');
  assert.equal(values['원 기록 총액'],'230,000원 (KRW)');
  assert.equal(values['원 선택 조건 1'],'수량 1');
  assert.equal(values['원 선택 조건 2'],'선택 색상 검정');
  assert.match(values['관찰된 최종 버튼'],/결제하기 · 사용자 직접 조작 전용/);
  assert.match(values['입력·승인 위치'],/비밀번호·OTP·카드정보는 대화에 입력하지 않음/);
  assert.match(handoffText(model),/이번 선택의 범위: 기존 사용자 작업창 연결 준비만/);
  assert.match(handoffText(model),/승인·외부 실행: 인증·결제·예약 확정 또는 외부 실행 승인이 아님/);
  const selection={schema:'jh.a2ui.handoff-selection.v1',taskId:model.taskId,sourceRevision:model.sourceRevision,
    contextBinding:handoffContextBinding(key,model),actionId:open.id};
  const resolved=await resolveHandoffSelection(request,selection,options);
  assert.equal(resolved.resolution.kind,'station_phone');
  assert.equal(resolved.externalExecutionAllowed,false);
  assert.equal(resolved.authorizesExecution,false);
  assert.deepEqual(raw,before);
  assert.deepEqual(f.calls.map(x=>x[0]),['status','health','status','health']);
});

test('본인인증·보안 확인·일반 입력은 결제 승인으로 표시하지 않고 누락 금액을 추측하지 않는다',async()=>{
  for(const reason of ['authentication','challenge',null]){
    const raw=job();
    delete raw.result.summary;delete raw.result.finalControl;
    if(reason){
      raw.status='needs_user';raw.result.state='needs_user';
      raw.result.reason=reason==='authentication'?'checkout_authentication_required':'checkout_challenge_required';
      raw.result.handoff={surface:'hospital_pc_window',reason};
    }else{
      raw.result.state='ready';delete raw.result.reason;delete raw.result.handoff;
    }
    const out=await ports([raw]).project();
    const open=out.actions.find(a=>a.id==='open-user-surface');
    assert.ok(open);
    const v=Object.fromEntries(open.fields.map(x=>[x.label,x.value]));
    assert.match(v['다음 확인'],reason==='authentication'?/로그인·본인인증/:reason==='challenge'?/보안 확인/:/옵션·필수 입력/);
    assert.equal(v['원 기록 총액'],null);
    assert.equal(v['관찰된 최종 버튼'],null);
    assert.match(v['승인·외부 실행'],/승인이 아님/);
    assert.match(v['입력·승인 위치'],/사용자 전용 화면/);
  }
});

test('조건 변경 또는 진행 미확인 시 원 기록 확인만 제공하고 이전 금액은 원 기록으로 표시한다',async()=>{
  const changed=job();changed.result.reason='checkout_review_changed';
  for(const [raw,receiver,notice] of [[changed,health(),/변경된 주문 내용/],
    [job(),{status:'service_unavailable'},/현재 단계 미확인/],
    [{status:'outcome_unknown',jobId:id(1),taskDigest:'1'.repeat(64)},health(),/현재 단계 미확인/]]){
    const out=await ports([raw],{receiver}).project();
    assert.deepEqual(out.actions.map(a=>a.id),['inspect-record']);
    const v=Object.fromEntries(out.actions[0].fields.map(x=>[x.label,x.value]));
    assert.match(v['다음 확인'],notice);
    assert.equal(v['원 기록 총액'],raw.result?'230,000원 (KRW)':null);
    assert.match(v['승인·외부 실행'],/승인이 아님/);
    assert.equal(out.safety.currentExternalResultVerified,false);
  }
});

test('선택 조건 표시 한도를 지키고 생략된 조건 변경도 새 검토가 필요하다',async()=>{
  const raw=job();raw.result.summary.amount=Number.MAX_SAFE_INTEGER;
  raw.result.summary.selectedOptions=Array.from({length:30},(_,i)=>'합성 조건 '+(i+1));
  const f=ports([raw]),key='a'.repeat(64),options={bindingKey:key,service:f.service,session,metadata,now:NOW};
  const old=await buildHandoffModel(request,options);
  const open=old.actions.find(a=>a.id==='open-user-surface');
  assert.equal(open.fields.length,20);
  const v=Object.fromEntries(open.fields.map(x=>[x.label,x.value]));
  assert.equal(v['원 기록 총액'],'9,007,199,254,740,991원 (KRW)');
  assert.equal(v['추가 원 선택 조건'],'21개 · 전체 조건은 원 작업창에서 확인');
  const selection={schema:'jh.a2ui.handoff-selection.v1',taskId:old.taskId,sourceRevision:old.sourceRevision,
    contextBinding:handoffContextBinding(key,old),actionId:open.id};
  raw.result.summary.selectedOptions[29]='변경된 마지막 합성 조건';
  await assert.rejects(resolveHandoffSelection(request,selection,options),/SELECTION_BINDING_MISMATCH/);
  raw.result.summary.selectedOptions[29]='합성 조건 30';
  raw.result.finalControl.label='다시 확인할 결제 버튼';
  await assert.rejects(resolveHandoffSelection(request,selection,options),/SELECTION_BINDING_MISMATCH/);
});
