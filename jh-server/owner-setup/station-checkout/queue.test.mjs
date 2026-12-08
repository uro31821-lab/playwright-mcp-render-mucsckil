import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync, readFileSync, rmSync, chmodSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import * as contract from './contract.mjs';
import * as publicContract from '../station-web/contract.mjs';
import {openStationQueue, LEASE_MS, RETENTION_MS} from '../station-web/queue.mjs';

const workerHash = 'a'.repeat(64);
const info = {workerId: '28c4eb2c-94d9-4832-ae1b-89ed392c4c85', hostname: 'SYNTHETIC-CHECKOUT-PC', adapter: contract.ADAPTER};
const owner = JSON.stringify(['owner-grant', 'chat-one']);
const otherChat = JSON.stringify(['owner-grant', 'chat-two']);
const otherOwner = JSON.stringify(['other-owner-grant', 'chat-one']);
const entry = 'https://www.example.com/checkout?adults=2';
const ref = `r_${'a'.repeat(32)}`;
const task = (operation, sessionId, extra = {}) => ({kind: 'checkout', operation, sessionId, actionId: randomUUID(), ...extra});
const opening = () => task('open', randomUUID(), {merchantId: 'private-reviewed-fixture', url: entry});

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'jh-checkout-queue-'));
  chmodSync(dir, 0o700);
  const config = {stateDir: dir, accountDigest: 'c'.repeat(64)}, key = Buffer.alloc(32, 9);
  let at = 1800000000000;
  let queue = openStationQueue(config, key, {clock: () => at, protocol: contract, queueKind: 'checkout'});
  t.after(() => { queue.close(); key.fill(0); rmSync(dir, {recursive: true, force: true}); });
  return {dir, key, config, get queue() { return queue; }, get at() { return at; },
    advance(ms) { at += ms; },
    restart() { queue.close(); queue = openStationQueue(config, key, {clock: () => at, protocol: contract, queueKind: 'checkout'}); },
    enqueue(input, binding = owner, requestId = randomUUID()) {
      queue.heartbeat(workerHash, info);
      return queue.enqueue(binding, requestId, input, workerHash, info.hostname);
    },
    claim() { return queue.claim(workerHash, info); },
  };
}

function result(claim, overrides = {}) {
  return {sessionId: claim.task.sessionId, actionId: claim.task.actionId, state: 'ready',
    revision: (claim.task.revision ?? 0) + 1, merchantId: 'private-reviewed-fixture', url: entry,
    title: 'Synthetic selected checkout', controls: [], ...overrides,
    execution: {...info, startedAt: claim.claimedAt, finishedAt: claim.claimedAt + 1}};
}
function receipt(claim, overrides = {}, outcome) {
  const value = result(claim, overrides);
  return {jobId: claim.jobId, lease: claim.lease, taskDigest: claim.taskDigest,
    outcome: outcome ?? contract.receiptOutcomeForState(value.state), result: value,
    ...(value.reason ? {reason: value.reason} : {})};
}
function complete(f, claim, overrides = {}) {
  f.advance(1);
  const evidence = receipt(claim, overrides);
  assert.equal(f.queue.complete(evidence, workerHash, info).status, evidence.outcome);
  return evidence;
}
function opened(f) {
  const input = opening(), queued = f.enqueue(input);
  assert.equal(queued.status, 'queued');
  const claim = f.claim();
  complete(f, claim);
  return {input, claim};
}
function paymentSummary() {
  return {summary: {merchant: 'Synthetic merchant', purpose: 'Selected one night room', amount: 230000,
    currency: 'KRW', selectedOptions: ['2 adults']},
  finalControl: {label: '결제하기', observed: true, automatable: false}};
}

test('checkout protocol uses a separate encrypted database and cannot be injected as public-web', t => {
  const f = fixture(t);
  assert.equal(existsSync(join(f.dir, 'private-station-checkout.sqlite')), true);
  assert.equal(existsSync(join(f.dir, 'private-station-web.sqlite')), false);
  assert.throws(() => openStationQueue(f.config, f.key, {protocol: contract}), /protocol_invalid/);
  assert.throws(() => openStationQueue(f.config, f.key, {protocol: publicContract, queueKind: 'checkout'}), /protocol_invalid/);
  assert.equal(f.enqueue({kind: 'read', urls: ['https://www.example.com/']}).status, 'invalid_web_request');
  assert.equal(f.queue.heartbeat(workerHash, {...info, adapter: publicContract.ADAPTER}).status, 'invalid_worker');
});

test('session ownership survives restart and another owner/chat cannot dispatch or read that PC session', t => {
  const f = fixture(t), {input, claim} = opened(f);
  f.restart();
  for (const binding of [otherChat, otherOwner]) {
    const attempt = f.enqueue(task('snapshot', input.sessionId), binding);
    assert.deepEqual(attempt, {status: 'checkout_session_unavailable'});
    assert.deepEqual(f.queue.status(binding, claim.jobId), {status: 'job_unavailable'});
    assert.equal(JSON.stringify(attempt).includes(input.sessionId), false);
    // Guessing a real UUID must not reveal an existing foreign session through
    // a more specific conflict response than any other foreign operation.
    assert.deepEqual(f.enqueue({...input, actionId: randomUUID()}, binding), {status: 'checkout_session_unavailable'});
  }
  const own = f.enqueue(task('snapshot', input.sessionId));
  assert.equal(own.status, 'queued');
  assert.equal(f.claim().jobId, own.jobId);
});

test('one action ID cannot become a second executable job through a new request ID', t => {
  const f = fixture(t), {input} = opened(f);
  const action = task('action', input.sessionId, {revision: 1, ref, action: 'fill', value: 'User Supplied Contact'});
  const requestId = randomUUID(), first = f.enqueue(action, owner, requestId);
  assert.equal(first.status, 'queued');
  assert.equal(f.enqueue(action, owner, requestId).jobId, first.jobId);
  const duplicate = f.enqueue(action);
  assert.ok(duplicate.jobId === first.jobId || duplicate.status === 'checkout_action_already_used', JSON.stringify(duplicate));
  const changed = f.enqueue({...action, value: 'Changed Contact'});
  assert.ok(['checkout_action_already_used', 'request_conflict'].includes(changed.status), JSON.stringify(changed));
  const claim = f.claim();
  assert.equal(claim.jobId, first.jobId);
  complete(f, claim);
  f.restart();
  const after = f.enqueue(action);
  assert.ok(after.jobId === first.jobId || after.status === 'checkout_action_already_used', JSON.stringify(after));
  assert.equal(f.claim().status, 'idle');
});

test('a non-open receipt cannot switch the bound merchant, session or action', t => {
  const f = fixture(t), {input} = opened(f);
  f.enqueue(task('snapshot', input.sessionId));
  const claim = f.claim();
  f.advance(1);
  for (const change of [{merchantId: 'another-merchant'}, {sessionId: randomUUID()}, {actionId: randomUUID()}]) {
    assert.equal(f.queue.complete(receipt(claim, change), workerHash, info).status, 'evidence_unverified');
    assert.equal(f.queue.status(owner, claim.jobId).status, 'claimed');
  }
  assert.equal(f.queue.complete(receipt(claim), workerHash, info).status, 'completed');
});

test('needs-user snapshots and legitimate lost local sessions are retained without credential data', t => {
  const f = fixture(t), {input} = opened(f);
  const handoff = task('handoff', input.sessionId, {revision: 1, reason: 'authentication'});
  f.enqueue(handoff);
  const claim = f.claim();
  const evidence = complete(f, claim, {state: 'needs_user', reason: 'checkout_authentication_required', revision: 1,
    handoff: {surface: 'hospital_pc_window', reason: 'authentication'}});
  f.restart();
  assert.deepEqual(f.queue.status(owner, claim.jobId).result, evidence.result);
  assert.equal(f.queue.status(otherChat, claim.jobId).status, 'job_unavailable');
  f.enqueue(task('resume', input.sessionId, {revision: 1}));
  const resumed = f.claim();
  const lost = complete(f, resumed, {state: 'needs_user', reason: 'checkout_session_unavailable',
    revision: 0, merchantId: '', url: '', title: ''});
  assert.deepEqual(f.queue.status(owner, resumed.jobId).result, lost.result);
});

test('unknown receipt and expired lease remain non-replayable after restart and retention cleanup', t => {
  const f = fixture(t), {input} = opened(f);
  const action = task('action', input.sessionId, {revision: 1, ref, action: 'click'});
  const requestId = randomUUID();
  f.enqueue(action, owner, requestId);
  const claim = f.claim();
  complete(f, claim, {state: 'outcome_unknown', revision: 1, reason: 'execution_interrupted'});
  f.restart();
  assert.equal(f.queue.status(owner, claim.jobId).status, 'outcome_unknown');
  assert.equal(f.claim().status, 'idle');
  assert.equal(f.enqueue(action, owner, requestId).jobId, claim.jobId);
  const duplicate = f.enqueue(action);
  assert.ok(duplicate.jobId === claim.jobId || duplicate.status === 'checkout_action_already_used', JSON.stringify(duplicate));
  f.advance(RETENTION_MS + 1);
  f.restart();
  assert.equal(f.enqueue(action, owner, requestId).status, 'result_expired');
  const after = f.enqueue(action);
  assert.ok(after.jobId === claim.jobId || after.status === 'checkout_action_already_used', JSON.stringify(after));
  assert.equal(f.claim().status, 'idle');

  const f2 = fixture(t), second = opened(f2), pending = task('snapshot', second.input.sessionId);
  f2.enqueue(pending);
  const lost = f2.claim();
  f2.advance(LEASE_MS);
  assert.equal(f2.queue.status(owner, lost.jobId).status, 'outcome_unknown');
  f2.restart();
  assert.equal(f2.claim().status, 'idle');
  assert.equal(f2.queue.complete(receipt(lost), workerHash, info).status, 'outcome_unknown');
});

test('payment handoff latches terminal human control even when its completion is lost', t => {
  for (const lostCompletion of [false, true]) {
    const f = fixture(t), input = opening();
    f.enqueue(input);
    const openingClaim = f.claim();
    complete(f, openingClaim, {state: 'ready_for_payment', reason: 'checkout_payment_ready', ...paymentSummary()});
    const handoff = task('handoff', input.sessionId, {revision: 1, reason: 'payment'});
    f.enqueue(handoff);
    const claim = f.claim();
    if (lostCompletion) {
      f.advance(LEASE_MS);
      assert.equal(f.queue.status(owner, claim.jobId).status, 'outcome_unknown');
    } else {
      complete(f, claim, {state: 'user_control', reason: 'checkout_user_control',
        handoff: {surface: 'hospital_pc_window', reason: 'payment'}, ...paymentSummary()});
    }
    f.restart();
    for (const operation of ['snapshot', 'resume', 'action']) {
      const next = task(operation, input.sessionId, operation === 'resume' ? {revision: 2}
        : operation === 'action' ? {revision: 2, ref, action: 'click'} : {});
      const response = f.enqueue(next);
      assert.notEqual(response.status, 'queued', `${operation} after ${lostCompletion ? 'uncertain' : 'completed'} handoff`);
    }
    assert.equal(f.claim().status, 'idle');
    assert.equal(f.enqueue(task('close', input.sessionId)).status, 'queued');
  }
});

test('only a verified fresh review refusal unlocks handoff; replay cannot unlock the next handoff', t => {
  const f = fixture(t), input = opening();
  f.enqueue(input);
  complete(f, f.claim(), {state: 'ready_for_payment', reason: 'checkout_payment_ready', ...paymentSummary()});
  const transfer = task('handoff', input.sessionId, {revision: 1, reason: 'payment'});
  f.enqueue(transfer);
  const claim = f.claim();
  const changed = {state: 'ready_for_payment', reason: 'checkout_review_changed', revision: 2,
    ...paymentSummary(), summary: {...paymentSummary().summary, amount: 250000}};
  f.advance(1);
  for (const overrides of [{revision: 1}, {reason: 'checkout_payment_ready'}, {sessionId: randomUUID()},
    {actionId: randomUUID()}, {handoff: {surface: 'hospital_pc_window', reason: 'payment'}}]) {
    assert.equal(f.queue.complete(receipt(claim, {...changed, ...overrides}), workerHash, info).status, 'evidence_unverified');
    assert.equal(f.enqueue(task('snapshot', input.sessionId)).status, 'checkout_manual_control_only');
  }
  const proof = complete(f, claim, changed);
  assert.equal(f.queue.status(owner, claim.jobId).result.summary.amount, 250000);
  f.restart();
  const retry = task('handoff', input.sessionId, {revision: 2, reason: 'payment'});
  assert.equal(f.enqueue(retry).status, 'queued');
  assert.equal(f.queue.complete(proof, workerHash, info).status, 'completed');
  assert.equal(f.enqueue(task('snapshot', input.sessionId)).status, 'checkout_manual_control_only',
    'replaying the previous refusal must not release the new handoff reservation');
  const second = f.claim();
  complete(f, second, {state: 'user_control', reason: 'checkout_user_control',
    handoff: {surface: 'hospital_pc_window', reason: 'payment'}, ...paymentSummary()});
  assert.equal(f.queue.complete(proof, workerHash, info).status, 'completed');
  assert.equal(f.enqueue(task('snapshot', input.sessionId)).status, 'checkout_manual_control_only');
});

test('unverified or interrupted payment handoffs retain their manual-control reservation', t => {
  for (const failure of ['needs_user', 'outcome_unknown', 'expired_refusal']) {
    const f = fixture(t), input = opening();
    f.enqueue(input);
    complete(f, f.claim(), {state: 'ready_for_payment', reason: 'checkout_payment_ready', ...paymentSummary()});
    f.enqueue(task('handoff', input.sessionId, {revision: 1, reason: 'payment'}));
    const claim = f.claim();
    if (failure === 'expired_refusal') {
      f.advance(LEASE_MS + 1);
      assert.equal(f.queue.complete(receipt(claim, {state: 'ready_for_payment', reason: 'checkout_review_changed',
        revision: 2, ...paymentSummary()}), workerHash, info).status, 'outcome_unknown');
    } else {
      complete(f, claim, {state: failure, revision: 1,
        reason: failure === 'needs_user' ? 'checkout_stale_snapshot' : 'execution_interrupted'});
    }
    f.restart();
    assert.equal(f.enqueue(task('handoff', input.sessionId, {revision: 2, reason: 'payment'})).status, 'checkout_manual_control_only');
  }
});

test('two queue connections cannot overlap one browser session or reserve handoff over pending work', t => {
  const f = fixture(t), {input} = opened(f);
  const first = f.enqueue(task('snapshot', input.sessionId));
  const second = f.enqueue(task('snapshot', input.sessionId));
  const handoff = task('handoff', input.sessionId, {revision: 1, reason: 'payment'});
  assert.equal(f.enqueue(handoff).status, 'checkout_action_in_progress');
  const another = openStationQueue(f.config, f.key, {clock: () => f.at, protocol: contract, queueKind: 'checkout'});
  try {
    const claim = f.claim();
    assert.equal(claim.jobId, first.jobId);
    assert.equal(another.claim(workerHash, info).status, 'idle');
    complete(f, claim, {revision: 2});
    const next = another.claim(workerHash, info);
    assert.equal(next.jobId, second.jobId);
    complete(f, next, {revision: 3});
    assert.equal(f.claim().status, 'idle');
  } finally { another.close(); }
});

test('contact payload, merchant and snapshot data are encrypted at rest', t => {
  const f = fixture(t), {input} = opened(f);
  const contact = 'checkout-private-contact@example.com';
  f.enqueue(task('action', input.sessionId, {revision: 1, ref, action: 'fill', value: contact}));
  const claim = f.claim();
  complete(f, claim);
  const bytes = readFileSync(join(f.dir, 'private-station-checkout.sqlite'));
  for (const value of [contact, input.merchantId, entry, info.hostname, info.workerId, 'Synthetic selected checkout']) {
    assert.equal(bytes.includes(Buffer.from(value)), false, value);
  }
  assert.throws(() => openStationQueue(f.config, Buffer.alloc(32, 4),
    {protocol: contract, queueKind: 'checkout', clock: () => f.at}), /key_mismatch/);
});
