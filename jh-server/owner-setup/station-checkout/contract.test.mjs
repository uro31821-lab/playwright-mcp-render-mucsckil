import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {
  ADAPTER, allowedEntryUrl, normalizeTask, normalizeCheckoutTask, normalizeCheckoutResult, normalizeProfileBinding,
  taskDigest, workerInfo, validResult, normalizeReceipt, validateSnapshotAction,
  createSessionRecord, canRunTask, reserveAction, markActionDispatched, finishAction,
  rejectReservedAction, recoverInterruptedAction,
} from './contract.mjs';
import {normalizeTask as publicTask, allowedUrl as publicUrl} from '../station-web/contract.mjs';

const sessionId = 'b38647e3-ab07-4f96-a721-819cd566408f';
const firstActionId = '6d250a36-7dc8-4aaf-b4ad-65ad186ec357';
const ref = `r_${'a'.repeat(32)}`;
const entry = 'https://www.example.com/travel/checkout?adults=2';
const task = (operation, extra = {}) => ({kind: 'checkout', operation, sessionId, actionId: randomUUID(), ...extra});
const open = task('open', {actionId: firstActionId, merchantId: 'reviewed-fixture', url: entry});
const snapshot = (overrides = {}) => ({sessionId, actionId: firstActionId, state: 'ready', revision: 1,
  merchantId: 'reviewed-fixture', url: entry, title: 'Fixture travel checkout', controls: [], ...overrides});
const summary = {merchant: 'Fixture merchant', purpose: 'Selected room, 1 night', amount: 230000,
  currency: 'KRW', selectedOptions: ['2 adults', '1 room']};
const payment = (overrides = {}) => snapshot({state: 'ready_for_payment', reason: 'checkout_payment_ready',
  summary, finalControl: {label: '결제하기', observed: true, automatable: false}, ...overrides});

test('checkout is a distinct task/adapter; public search/read policy remains closed', () => {
  assert.equal(ADAPTER, 'playwright-assisted-checkout-v1');
  assert.deepEqual(normalizeCheckoutTask(open), open);
  assert.equal(publicTask(open), null);
  assert.equal(publicUrl('https://www.koreanair.com/checkout'), null);
  assert.equal(publicTask({kind: 'read', urls: ['https://www.koreanair.com/checkout']}), null);
  assert.equal(normalizeTask({kind: 'read', urls: ['https://www.example.com/']}), null);
});

test('open binds an exact reviewed profile without rewriting historical unbound task digests', () => {
  assert.equal(taskDigest(open), 'a6991e741a4098d27d2a8f33305499fe0ffc09d69ac23ab505b3013b6de92d13');
  const binding = {reviewRevision: 'synthetic-reviewed-v1', profileDigest: 'a'.repeat(64)};
  const pinned = {...open, profileBinding: binding}, normalized = normalizeTask(pinned);
  assert.deepEqual(normalizeProfileBinding(binding), binding);
  assert.deepEqual(normalized, pinned); assert.notEqual(normalized.profileBinding, binding);
  assert.notEqual(taskDigest(pinned), taskDigest(open));
  assert.equal(taskDigest({...open, profileBinding: {profileDigest: binding.profileDigest, reviewRevision: binding.reviewRevision}}), taskDigest(pinned));
  for (const change of [{reviewRevision: 'synthetic-reviewed-v2'}, {profileDigest: 'b'.repeat(64)}])
    assert.notEqual(taskDigest({...pinned, profileBinding: {...binding, ...change}}), taskDigest(pinned));
  for (const invalid of [null, undefined, [], {}, binding.reviewRevision,
    {...binding, reviewRevision: ''}, {...binding, reviewRevision: ' padded '}, {...binding, reviewRevision: 'x'.repeat(161)},
    {...binding, reviewRevision: 'bad\nrevision'}, {...binding, profileDigest: 'A'.repeat(64)}, {...binding, profileDigest: 'a'.repeat(63)},
    {...binding, profileDigest: null}, {...binding, selector: '#unreviewed'}]) {
    assert.equal(normalizeProfileBinding(invalid), null);
    assert.equal(normalizeTask({...open, profileBinding: invalid}), null);
  }
  for (const operation of ['snapshot', 'action', 'resume', 'handoff', 'close'])
    assert.equal(normalizeTask(task(operation, {profileBinding: binding})), null);
});

test('task input accepts only typed observed controls and contains no secret/final-submit escape hatch', () => {
  const fill = task('action', {revision: 1, ref, action: 'fill', value: '2027-01-09'});
  assert.deepEqual(normalizeTask(fill), fill);
  for (const extra of [{selector: '#email'}, {javascript: 'submit()'}, {password: 'secret'}, {otp: '123456'},
    {card: '4111111111111111'}, {cvv: '123'}, {ownerId: 'other'}, {profile: {}}, {request: {method: 'POST'}}]) {
    assert.equal(normalizeTask({...fill, ...extra}), null);
  }
  for (const action of ['submit', 'pay', 'purchase', 'confirm', 'evaluate', 'press']) {
    assert.equal(normalizeTask({...fill, action}), null);
  }
  assert.equal(normalizeTask({...fill, action: 'navigate', value: 'https://www.example.com/charge'}), null);
  assert.equal(normalizeTask({...fill, action: 'click', value: ''}), null);
  assert.ok(normalizeTask(task('action', {revision: 1, ref, action: 'navigate'})));
  assert.equal(normalizeTask({...open, merchantId: undefined}), null);
  assert.equal(normalizeTask({...open, sessionId: 'another-owner-session'}), null);
  assert.equal(normalizeTask({...fill, ref: '#final-pay-button'}), null);
  assert.equal(normalizeTask({...fill, revision: 0}), null);
  assert.equal(normalizeTask({...fill, value: 'x\u0000y'}), null);
  assert.equal(taskDigest({...fill, operation: 'action'}), taskDigest(fill));
  assert.notEqual(taskDigest(fill), taskDigest({...fill, value: '2027-01-10'}));
});

test('entry URL syntax denies credentials/local destinations and hidden secret query keys', () => {
  assert.equal(allowedEntryUrl(entry), entry);
  for (const value of ['http://www.example.com/', 'file:///C:/secrets', 'https://localhost/', 'https://127.0.0.1/',
    'https://2130706433/', 'https://0x7f000001/', 'https://[::1]/', 'https://host.local/', 'https://host.internal/',
    'https://host.home.arpa/', 'https://www.example.com:443/', 'https://u:p@www.example.com/',
    'https://www.example.com/#access_token=secret', 'https://www.example.com/?token=secret',
    'https://www.example.com/?%2574oken=secret', 'https://www.example.com/?redirect=https://internal.local',
    'https://www.example.com/a%2fb', 'https://www.example.com/a%255cb', 'https://www.example.com/\u0000']) {
    assert.equal(allowedEntryUrl(value), null, value);
  }
  // Syntax acceptance alone is not a merchant approval. The PC engine must
  // additionally require a reviewed local profile and public DNS resolution.
  assert.ok(allowedEntryUrl('https://not-a-reviewed-merchant.example/checkout'));
});

test('snapshot-bound fills validate the safe field, exact revision/ref and current options', () => {
  const date = snapshot({controls: [{ref, action: 'fill', label: 'Check in', field: 'date'}]});
  const fill = task('action', {revision: 1, ref, action: 'fill', value: '2027-01-09'});
  assert.deepEqual(validateSnapshotAction(fill, date), fill);
  assert.equal(validateSnapshotAction({...fill, revision: 2}, date), null);
  assert.equal(validateSnapshotAction({...fill, sessionId: randomUUID()}, date), null);
  assert.equal(validateSnapshotAction({...fill, ref: `r_${'b'.repeat(32)}`}, date), null);
  assert.equal(validateSnapshotAction({...fill, value: '2027-02-29'}, date), null);
  assert.equal(validateSnapshotAction({...fill, value: '2027-02-30'}, date), null);
  const adults = snapshot({controls: [{ref, action: 'select', label: 'Adults', field: 'count',
    options: [{value: '1', label: '1 adult'}, {value: '2', label: '2 adults'}]}]});
  assert.ok(validateSnapshotAction({...fill, action: 'select', value: '2'}, adults));
  assert.equal(validateSnapshotAction({...fill, action: 'select', value: '3'}, adults), null);
  const email = snapshot({controls: [{ref, action: 'fill', label: 'Contact email', field: 'contact_email'}]});
  assert.ok(validateSnapshotAction({...fill, value: 'user@example.com'}, email));
  assert.equal(validateSnapshotAction({...fill, value: '123456'}, email), null);
  const challenge = snapshot({state: 'needs_user', reason: 'checkout_authentication_required', controls: [],
    handoff: {surface: 'hospital_pc_window', reason: 'authentication'}});
  assert.equal(validateSnapshotAction(fill, challenge), null);
});

test('snapshot does not expose sensitive fields, input values, arbitrary controls or actionable final buttons', () => {
  for (const control of [
    {ref, action: 'fill', label: 'Password', field: 'contact_name'},
    {ref, action: 'fill', label: '인증 번호', field: 'count'},
    {ref, action: 'fill', label: 'Card number', field: 'option'},
    {ref, action: 'fill', label: 'PIN', field: 'count'},
    {ref, action: 'fill', label: 'CVV', field: 'count'},
    {ref, action: 'fill', label: 'Name', field: 'password'},
    {ref, action: 'fill', label: 'Name', field: 'contact_name', value: 'saved-secret'},
    {ref, action: 'click', label: '결제하기'},
    {ref, action: 'navigate', label: 'Confirm booking'},
    {ref, action: 'click', label: 'Continue', selector: '#anything'},
  ]) assert.equal(normalizeCheckoutResult(snapshot({controls: [control]})), null, JSON.stringify(control));
  assert.equal(normalizeCheckoutResult(snapshot({cookies: []})), null);
  const contact = {ref, action: 'fill', label: 'Contact name', field: 'contact_name'};
  assert.equal(normalizeCheckoutResult(snapshot({controls: [contact, contact]})), null);
});

test('payment-ready evidence and terminal human control require verified summary plus non-automatable final control', () => {
  assert.ok(normalizeCheckoutResult(payment()));
  for (const change of [{summary: undefined}, {summary: {...summary, amount: null}},
    {finalControl: {...payment().finalControl, automatable: true}},
    {finalControl: {...payment().finalControl, observed: false}},
    {controls: [{ref, action: 'click', label: 'Continue'}]},
    {reason: 'checkout_page_review_required'}]) assert.equal(normalizeCheckoutResult(payment(change)), null);
  const handed = payment({state: 'user_control', reason: 'checkout_user_control',
    handoff: {surface: 'hospital_pc_window', reason: 'payment'}});
  assert.ok(normalizeCheckoutResult(handed));
  assert.equal(normalizeCheckoutResult({...handed, handoff: undefined}), null);
  assert.equal(normalizeCheckoutResult({...handed, handoff: {surface: 'phone_url', reason: 'payment'}}), null);
  for (const operation of ['open', 'snapshot', 'action', 'resume', 'handoff']) {
    const attempted = operation === 'open' ? {...open, actionId: randomUUID()}
      : task(operation, operation === 'action' ? {revision: 1, ref, action: 'click'}
        : operation === 'handoff' ? {revision: 1, reason: 'payment'} : operation === 'resume' ? {revision: 1} : {});
    assert.equal(canRunTask('user_control', attempted, 1), false, operation);
  }
  assert.equal(canRunTask('user_control', task('close'), 1), true);
  assert.equal(canRunTask('ready_for_payment', task('handoff', {revision: 1, reason: 'payment'}), 1), true);
  assert.equal(canRunTask('ready_for_payment', task('snapshot'), 1), false);
});

test('leased worker receipts bind the exact task, session, action, worker and bounded execution times', () => {
  const worker = {workerId: randomUUID(), hostname: 'DESKTOP-K30I8H7', adapter: ADAPTER};
  const job = {task: open, taskDigest: taskDigest(open), claimedAt: 100000, expiresAt: 200000, now: 150000};
  const result = {...snapshot(), execution: {...worker, startedAt: 110000, finishedAt: 120000}};
  assert.deepEqual(validResult(result, job, worker), result);
  for (const change of [{sessionId: randomUUID()}, {actionId: randomUUID()}, {merchantId: 'unrelated'},
    {execution: {...result.execution, workerId: randomUUID()}},
    {execution: {...result.execution, adapter: 'playwright-public-web-v1'}},
    {execution: {...result.execution, hostname: 'ANOTHER-PC'}},
    {execution: {...result.execution, startedAt: 1000}},
    {execution: {...result.execution, finishedAt: 250000}}]) assert.equal(validResult({...result, ...change}, job, worker), null);
  assert.equal(workerInfo({...worker, adapter: 'playwright-public-web-v1'}), null);
  assert.equal(validResult(result, {...job, taskDigest: '0'.repeat(64)}, worker), null);
  const bound = {...open, profileBinding: {reviewRevision: 'reviewed-v1', profileDigest: 'a'.repeat(64)}};
  const boundJob = {...job, task: bound, taskDigest: taskDigest(bound)};
  assert.ok(validResult(result, boundJob, worker));
  assert.equal(validResult(result, {...boundJob, task: {...bound,
    profileBinding: {...bound.profileBinding, profileDigest: 'b'.repeat(64)}}}, worker), null);
  const action = task('action', {revision: 1, ref, action: 'click'});
  assert.equal(validResult({...result, actionId: action.actionId}, {...job, task: action, taskDigest: taskDigest(action)}, worker), null);
  assert.equal(validResult({...result, state: 'closed'}, job, worker), null);
});

test('a changed payment review is fresh non-handoff evidence for only its exact handoff action', () => {
  const transfer = task('handoff', {revision: 1, reason: 'payment'});
  const worker = {workerId: randomUUID(), hostname: 'SYNTHETIC-CHECKOUT-PC', adapter: ADAPTER};
  const job = {task: transfer, taskDigest: taskDigest(transfer), claimedAt: 100000, expiresAt: 200000, now: 150000};
  const changed = {...payment({actionId: transfer.actionId, revision: 2, reason: 'checkout_review_changed',
    summary: {...summary, amount: 250000}}), execution: {...worker, startedAt: 110000, finishedAt: 120000}};
  assert.ok(validResult(changed, job, worker));
  for (const overrides of [{revision: 1}, {reason: 'checkout_payment_ready'},
    {state: 'user_control'}, {handoff: {surface: 'hospital_pc_window', reason: 'payment'}}]) {
    assert.equal(validResult({...changed, ...overrides}, job, worker), null);
  }
  const inspect = task('snapshot');
  assert.equal(validResult({...changed, actionId: inspect.actionId},
    {...job, task: inspect, taskDigest: taskDigest(inspect)}, worker), null);
  const active = markActionDispatched(reserveAction(createSessionRecord(open, 1), open, 2).record, open, 3);
  const reviewed = finishAction(active, open, payment(), 4);
  const transferring = markActionDispatched(reserveAction(reviewed, transfer, 5).record, transfer, 6);
  const {execution, ...refused} = changed;
  const again = finishAction(transferring, transfer, refused, 7);
  assert.equal(again.state, 'ready_for_payment');
  assert.equal(again.revision, 2);
  assert.equal(reserveAction(again, task('handoff', {revision: 1, reason: 'payment'}), 8).reason, 'checkout_stale_snapshot');
  assert.equal(reserveAction(again, task('handoff', {revision: 2, reason: 'payment'}), 8).ok, true);
});

test('receipt outcomes cannot disguise unknown or manual-auth states as completed work', () => {
  const envelope = {jobId: randomUUID(), lease: 'a'.repeat(64), taskDigest: taskDigest(open)};
  assert.ok(normalizeReceipt({...envelope, outcome: 'completed', result: snapshot()}));
  assert.ok(normalizeReceipt({...envelope, outcome: 'completed', result: payment()}));
  const manual = snapshot({state: 'needs_user', controls: [], reason: 'checkout_authentication_required'});
  assert.ok(normalizeReceipt({...envelope, outcome: 'needs_user', result: manual, reason: manual.reason}));
  assert.equal(normalizeReceipt({...envelope, outcome: 'completed', result: manual}), null);
  const unknown = snapshot({state: 'outcome_unknown', controls: [], reason: 'execution_interrupted'});
  assert.ok(normalizeReceipt({...envelope, outcome: 'outcome_unknown', result: unknown, reason: unknown.reason}));
  assert.equal(normalizeReceipt({...envelope, outcome: 'completed', result: unknown}), null);
  assert.equal(normalizeReceipt({...envelope, outcome: 'failed', result: unknown}), null);
  assert.equal(normalizeReceipt({...envelope, outcome: 'completed'}), null);
});

test('durable action reservations are one-use even after completion, rejection or different payload', () => {
  const initial = createSessionRecord(open, 1);
  const reserved = reserveAction(initial, open, 2);
  assert.equal(reserved.ok, true);
  assert.equal(initial.activeActionId, null); // Pure helper never mutates a caller's persisted snapshot.
  assert.equal(reserveAction(reserved.record, open, 3).reason, 'checkout_action_already_used');
  assert.equal(reserveAction(reserved.record, task('close'), 3).reason, 'checkout_action_in_progress');
  assert.equal(finishAction(reserved.record, open, snapshot(), 3), null); // No result before durable dispatch.
  const dispatched = markActionDispatched(reserved.record, open, 3);
  assert.equal(markActionDispatched(dispatched, open, 4), null);
  const ready = finishAction(dispatched, open, snapshot(), 4);
  assert.equal(ready.state, 'ready');
  assert.equal(ready.actions[0].state, 'applied');
  assert.equal(reserveAction(ready, open, 5).reason, 'checkout_action_already_used');
  assert.equal(reserveAction(ready, {...open, url: 'https://www.example.com/other'}, 5).ok, false);
  const act = task('action', {revision: 1, ref, action: 'click'});
  const rejected = rejectReservedAction(reserveAction(ready, act, 5).record, act, 'checkout_control_unavailable', 6);
  assert.equal(rejected.actions.at(-1).state, 'rejected');
  assert.equal(reserveAction(rejected, act, 7).reason, 'checkout_action_already_used');
  assert.equal(rejected.state, 'ready');
});

test('a crash after dispatch never replays the action; resume observes a fresh revision before new work', () => {
  const initial = createSessionRecord(open, 1);
  const activeOpen = markActionDispatched(reserveAction(initial, open, 2).record, open, 3);
  const ready = finishAction(activeOpen, open, snapshot(), 4);
  const click = task('action', {revision: 1, ref, action: 'click'});
  const dispatched = markActionDispatched(reserveAction(ready, click, 5).record, click, 6);
  assert.equal(rejectReservedAction(dispatched, click, 'execution_failed', 7), null);
  const recovered = recoverInterruptedAction(JSON.parse(JSON.stringify(dispatched)), 7);
  assert.equal(recovered.state, 'outcome_unknown');
  assert.equal(recovered.actions.at(-1).state, 'outcome_unknown');
  assert.equal(reserveAction(recovered, click, 8).reason, 'checkout_action_already_used');
  assert.equal(reserveAction(recovered, {...click, actionId: randomUUID()}, 8).ok, false);
  const resume = task('resume', {revision: 1});
  const resuming = markActionDispatched(reserveAction(recovered, resume, 8).record, resume, 9);
  assert.equal(finishAction(resuming, resume, snapshot({actionId: resume.actionId, revision: 1}), 10), null);
  const observed = finishAction(resuming, resume, snapshot({actionId: resume.actionId, revision: 2}), 10);
  assert.equal(observed.state, 'ready');
  assert.equal(observed.actions.find(value => value.actionId === click.actionId).state, 'outcome_unknown');
  assert.equal(reserveAction(observed, {...click, actionId: randomUUID()}, 11).reason, 'checkout_stale_snapshot');
  assert.equal(reserveAction(observed, {...click, actionId: randomUUID(), revision: 2}, 11).ok, true);
});

test('manual authentication resume and payment handoff follow explicit different state transitions', () => {
  const active = markActionDispatched(reserveAction(createSessionRecord(open, 1), open, 2).record, open, 3);
  const ready = finishAction(active, open, snapshot(), 4);
  const handoff = task('handoff', {revision: 1, reason: 'authentication'});
  const reserved = markActionDispatched(reserveAction(ready, handoff, 5).record, handoff, 6);
  const needsUser = finishAction(reserved, handoff, snapshot({actionId: handoff.actionId, revision: 1,
    state: 'needs_user', reason: 'checkout_authentication_required', handoff: {surface: 'hospital_pc_window', reason: 'authentication'}}), 7);
  assert.equal(needsUser.state, 'needs_user');
  assert.equal(canRunTask('needs_user', task('action', {revision: 1, ref, action: 'click'}), 1), false);
  const resume = task('resume', {revision: 1});
  const resuming = markActionDispatched(reserveAction(needsUser, resume, 8).record, resume, 9);
  const reviewed = finishAction(resuming, resume, payment({actionId: resume.actionId, revision: 2}), 10);
  assert.equal(reviewed.state, 'ready_for_payment');
  const transfer = task('handoff', {revision: 2, reason: 'payment'});
  const transferring = markActionDispatched(reserveAction(reviewed, transfer, 11).record, transfer, 12);
  const human = finishAction(transferring, transfer, payment({actionId: transfer.actionId, revision: 2,
    state: 'user_control', reason: 'checkout_user_control', handoff: {surface: 'hospital_pc_window', reason: 'payment'}}), 13);
  assert.equal(human.state, 'user_control');
  assert.equal(reserveAction(human, task('snapshot'), 14).reason, 'checkout_user_control');
  assert.equal(reserveAction(human, task('resume', {revision: 2}), 14).reason, 'checkout_user_control');
  assert.equal(reserveAction(human, task('close'), 14).ok, true);
});
