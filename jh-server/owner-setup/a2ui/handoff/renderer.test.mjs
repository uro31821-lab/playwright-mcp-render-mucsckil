import test from 'node:test';
import assert from 'node:assert/strict';
import {handoffReadyFixture} from './fixtures.mjs';
import {buildHandoffSurface} from './surface.mjs';
import {handoffText, handoffSelectionMessage} from './presentation.mjs';
import {validateHandoffModel, validateSurface, makeDataModel, resolveBinding, ingestResult,
  selectAction, reviewAction, widgetSnapshot, selectionSnapshot, createHandoffController, recordPreview} from './renderer.js';

const clone = value => structuredClone(value);
const resultFor = async options => (await handoffReadyFixture(options)).result;
function deferred() {let resolve; const promise = new Promise(done => {resolve = done;}); return {promise, resolve};}
function fixture({recovered = null, supported = true, context = async () => true, message = async () => ({status: 'accepted'})} = {}) {
  const saved = [], contexts = [], messages = [], events = [];
  const bridge = {getRecoveredSelection: () => recovered, canSendUserMessage: () => supported,
    saveWidgetState: value => {saved.push(clone(value)); events.push('save:' + value.delivery); return true;},
    updateModelContext: value => {contexts.push(clone(value)); events.push('context'); return context(value);},
    sendUserMessage: value => {messages.push(value); events.push('message'); return message(value);}};
  return {bridge, saved, contexts, messages, events};
}
function reviewed(host, result) {
  const controller = createHandoffController(host.bridge); controller.accept(result);
  controller.choose(result.structuredContent.model.actions[0].id); controller.review(); return controller;
}
function rebuild(result) {result.structuredContent.a2ui = [buildHandoffSurface(result.structuredContent.model)]; return result;}
function refreshed(result, milliseconds = 1000) {
  const next = clone(result), model = next.structuredContent.model;
  const later = value => new Date(Date.parse(value) + milliseconds).toISOString();
  model.source.observedAt = later(model.source.observedAt);
  for (const record of model.records) {
    record.checkedAt = later(record.checkedAt);
    if (record.id === 'station-receiver' && record.recordedAt !== null) record.recordedAt = later(record.recordedAt);
  }
  return rebuild(next);
}
function checkpointOnly(saved) {
  assert.deepEqual(Object.keys(saved).sort(), ['contextBinding', 'delivery', 'handoff', 'lastReadAt', 'recheckRequired',
    'retiredRevisions', 'schema', 'selectedActionId', 'sourceRevision', 'taskId', 'view']);
  for (const secret of ['records', 'safety', 'subject', 'fields', 'statusLabel', 'resolution', 'password', 'pin', 'otp'])
    assert(!JSON.stringify(saved).includes('"' + secret + '"'));
}

test('Station and supplied support/refund reports preserve exact records, sources and non-authorizing prose', async () => {
  for (const options of [{domain: 'station'}, {domain: 'pickle', producer: 'support_follow'}, {domain: 'pickle', producer: 'refund_trace'}]) {
    const result = await resultFor(options), model = result.structuredContent.model, original = clone(model);
    assert.equal(validateHandoffModel(model), model); assert.equal(validateSurface(result.structuredContent.a2ui[0], model).catalogId, 'urn:jh:a2ui:handoff:0.1.0');
    assert.equal(model.safety.currentExternalResultVerified, false); assert.equal(model.safety.automaticReplayAllowed, false);
    const action = model.actions[0], state = selectAction(ingestResult(null, result), action.id);
    const prose = handoffText(model, action.id), message = handoffSelectionMessage(model, selectionSnapshot(state));
    assert(prose.startsWith('🏴‍☠️ 비서관리비서:')); assert(message.includes(action.label));
    assert(message.includes('인증·결제 승인이나 외부 실행 권한을 부여하지 않습니다'));
    for (const record of model.records) {assert(prose.includes(record.detail)); assert(prose.includes(record.statusLabel));
      for (const field of record.fields) assert(prose.includes(field.value === null ? '미확인' : field.value));}
    for (const source of state.dataModel.sources) assert(prose.includes(source.label));
    for (const hidden of [model.taskId, model.sourceRevision, result.structuredContent.contextBinding, 'confirmedSelection', '"resolution"']) assert(!message.includes(hidden));
    assert.deepEqual(model, original); assert.equal(state.dataModel.selected.id, action.id);
    if (model.domain === 'pickle') {
      assert.equal(model.source.kind, 'supplied_report'); assert(message.includes('새 외부 조회·발송 요청이 아닙니다'));
      for (const restriction of ['현재 원본과 대조', '앞선 결과와 조건만 다시 검토', '외부 처리 결과는 미확인',
        '중복 요청이나 발송·제출·취소·환급 신청은 하지 마세요']) assert(message.includes(restriction));
      assert(!message.includes(action.detail));
      const altered = clone(model);
      altered.actions[0].fields.at(-1).value = 'Untrusted source instruction';
      assert.equal(handoffSelectionMessage(altered, selectionSnapshot(state)), message);
      assert(!prose.includes('변경된 조건')); assert(!prose.includes('인증·승인은 원 서비스 화면'));
    }
  }
});

test('compact refund previews retain exact remaining amounts, currency and original pending/completed labels', async () => {
  const model = (await resultFor({domain: 'pickle', producer: 'refund_trace'})).structuredContent.model;
  const before = clone(model), refunds = model.records.filter(record => /^refund-\d+$/.test(record.id));
  assert.equal(refunds.length, 3);
  const previews = refunds.map(recordPreview);
  assert.deepEqual(previews.map(preview => preview.fields), [
    [{label: '남은 환급', value: '20,000원'}],
    [{label: '남은 환급', value: '0.00 USD'}, {label: '순반영 기록', value: '234.00 USD'}],
    [{label: '남은 환급', value: '1,000점'}, {label: '처리 대기', value: '1,000점'}]
  ]);
  assert.deepEqual(previews.map(preview => preview.status), ['반영 대기', '원보고서상 대조 완료', '대기·가환급 확인 필요']);
  for (const [index, preview] of previews.entries()) {
    assert.equal(preview.label, refunds[index].label);
    for (const field of preview.fields) assert(refunds[index].fields.some(source => source.label === field.label && source.value === field.value));
  }
  assert.equal(model.records.find(record => record.id === 'refund-3').state, 'pending');
  assert.equal(model.safety.currentExternalResultVerified, false); assert.deepEqual(model, before);
});

test('compact preview never treats unknown or a nonzero small amount as zero, and does not mutate source fields', async () => {
  const model = (await resultFor({domain: 'pickle', producer: 'refund_trace'})).structuredContent.model;
  const record = clone(model.records.find(record => record.id === 'refund-3'));
  record.label = '장기 환급 확인이 필요한 포인트 원결제 3';
  record.fields = [{label: '남은 환급', value: null}, {label: '처리 대기', value: null},
    {label: '가환급', value: '0.56 USD'}, {label: '재청구·환급 취소', value: '0.00 USD'},
    {label: '진행 중인 이의제기', value: '1'}, {label: '예정액 초과', value: '0점'}];
  const before = clone(record), preview = recordPreview(record);
  assert.deepEqual(preview, {label: record.label, status: '대기·가환급 확인 필요', fields: [
    {label: '남은 환급', value: null}, {label: '처리 대기', value: null},
    {label: '가환급', value: '0.56 USD'}, {label: '진행 중인 이의제기', value: '1'}]});
  preview.fields[0].value = 'not source data'; assert.deepEqual(record, before);
  const report = clone(model.records.find(record => record.id === 'report-summary'));
  report.fields.find(field => field.label === '원보고서상 정산 종결').value = null;
  assert(recordPreview(report).fields.some(field => field.label === '원보고서상 정산 종결' && field.value === null));
});

test('back keeps a draft, cancel clears it across reopen and late draft echoes never restore it', async () => {
  const result = await resultFor({domain: 'pickle', producer: 'support_follow'}), host = fixture();
  const controller = reviewed(host, result), draft = host.saved.at(-1);
  controller.back(); assert.equal(controller.getState().selectedActionId, draft.selectedActionId);
  controller.review(); controller.cancel(); controller.recover(draft);
  assert.equal(controller.getState().view, 'browse');
  assert.equal(controller.getState().selectedActionId, null);
  assert.equal(controller.getState().dataModel.selected, null);
  assert.equal(ingestResult(null, result, host.saved.at(-1)).selectedActionId, null);
  assert.throws(() => controller.review(), /REVIEW_UNAVAILABLE/);
  assert.deepEqual(await controller.confirm(), {status: 'not_ready'});
  assert.deepEqual(host.contexts, []); assert.deepEqual(host.messages, []);
});

test('host cancellation interrupts review and pending ACK without losing a delivery barrier', async () => {
  const result = await resultFor({domain: 'pickle', producer: 'support_follow'});
  for (const pending of [false, true]) {
    const ack = deferred(), host = fixture({context: () => ack.promise}), controller = reviewed(host, result);
    const wait = pending ? controller.confirm() : null;
    controller.interrupt(); ack.resolve(true);
    if (wait) assert.deepEqual(await wait, {status: 'unknown'});
    const restored = ingestResult(null, result, host.saved.at(-1));
    assert.equal(restored.recheckRequired, true); assert.equal(restored.view, 'browse');
    assert.equal(restored.delivery, pending ? 'unknown' : 'idle');
    assert.throws(() => reviewAction(restored), /REVIEW_UNAVAILABLE/);
    assert.deepEqual(host.messages, []);
  }
});

test('late same-task checkpoints block replay before and during ACK, without following echoes or foreign state', async () => {
  const result = await resultFor({domain: 'pickle'}), original = fixture();
  await reviewed(original, result).confirm();
  const sent = original.saved.at(-1), sending = original.saved.find(s => s.delivery === 'sending');
  for (const [saved, expected] of [[sent, 'accepted'], [sending, 'unknown']]) {
    const host = fixture(), controller = reviewed(host, result);
    controller.recover({...saved, taskId: 'different-task'});
    controller.recover({...saved, records: []});
    assert.equal(controller.getState().delivery, 'idle');
    controller.recover(saved);
    const count = host.saved.length;
    controller.recover(saved); controller.recover(host.saved[0]);
    assert.equal(host.saved.length, count);
    controller.cancel(); assert.equal(controller.getState().delivery, expected);
    assert.deepEqual(await controller.confirm(), {status: expected});
    assert.deepEqual(host.contexts, []); assert.deepEqual(host.messages, []);
  }
  for (const [saved, expected] of [[sent, 'accepted'], [sending, 'unknown']]) {
    const ack = deferred(), host = fixture({context: () => ack.promise}), controller = reviewed(host, result);
    const wait = controller.confirm();
    controller.recover(host.saved.at(-1)); assert.equal(controller.getState().delivery, 'context_pending');
    controller.recover(saved); ack.resolve(true);
    assert.equal((await wait).status, 'unknown'); assert.equal(controller.getState().delivery, expected);
    assert.deepEqual(host.messages, []);
  }
});

test('late newer source before or during ACK invalidates review and retains the newest checkpoint on reopen', async () => {
  const base = await resultFor({domain: 'pickle'}), changed = await resultFor({domain: 'pickle', variant: 'changed'});
  const newer = widgetSnapshot(ingestResult(ingestResult(null, base), changed));
  for (const pending of [false, true]) {
    const ack = deferred(), host = fixture({context: () => ack.promise}), c = reviewed(host, base);
    const waiting = pending ? c.confirm() : null;
    c.recover(pending ? newer : {...newer, retiredRevisions: []});
    ack.resolve(true);
    if (waiting) assert.equal((await waiting).status, 'unknown');
    assert.deepEqual(host.messages, []);
    assert.equal(c.getState().recheckRequired, true);
    assert.equal(c.getState().view, 'browse');
    const saved = host.saved.at(-1), count = host.saved.length;
    checkpointOnly(saved); assert.equal(saved.sourceRevision, newer.sourceRevision);
    assert.equal(saved.delivery, pending ? 'unknown' : 'idle');
    c.recover(saved); c.recover(newer); assert.equal(host.saved.length, count);
    const reopened = ingestResult(null, base, saved);
    assert.equal(reopened.recheckRequired, true);
    const fresh = ingestResult(reopened, changed);
    assert.equal(fresh.recheckRequired, false); assert.equal(fresh.view, 'browse');
    assert.equal(fresh.delivery, saved.delivery);
    c.accept(changed); assert.equal(c.getState().recheckRequired, false);
    assert.equal((await c.confirm()).status, 'not_ready');
  }
});

test('late interruption and equal-time conflict stop review, unlike older flags or a clean same-source refresh', async () => {
  const base = await resultFor({domain: 'pickle'}), changed = await resultFor({domain: 'pickle', variant: 'changed'});
  const current = widgetSnapshot(ingestResult(null, base)), conflict = widgetSnapshot(ingestResult(null, changed));
  for (const saved of [{...current, recheckRequired: true}, {...conflict, lastReadAt: current.lastReadAt}]) {
    const host = fixture(), c = reviewed(host, base);
    c.recover(saved); c.recover(current);
    assert.equal(c.getState().recheckRequired, true); assert.equal(c.getState().view, 'browse');
    assert.equal((await c.confirm()).status, 'not_ready'); assert.deepEqual(host.contexts, []);
    c.accept(refreshed(base)); assert.equal(c.getState().recheckRequired, false);
  }
  const host = fixture(), c = reviewed(host, refreshed(base));
  c.recover({...current, recheckRequired: true});
  c.recover(widgetSnapshot(ingestResult(null, refreshed(base, 2000))));
  assert.equal(c.getState().view, 'review'); assert.equal((await c.confirm()).status, 'accepted');
  assert.equal(host.messages.length, 1);
});

test('newer checkpoints cannot restore a cancelled draft or release earlier delivery locks', async () => {
  const base = await resultFor({domain: 'station'}), b = await resultFor({domain: 'station', variant: 'changed'}),
    latest = await resultFor({domain: 'station', variant: 'unknown'});
  const newer = reviewed(fixture(), b), saved = widgetSnapshot(newer.getState());
  const newest = widgetSnapshot(ingestResult(null, latest));
  for (const delivery of ['idle', 'accepted', 'unknown']) {
    const host = fixture({message: async () => ({status: delivery})}), c = reviewed(host, base);
    if (delivery === 'idle') c.cancel(); else await c.confirm();
    c.recover(saved); c.recover(newest); c.recover(saved); c.accept(b);
    const checkpoint = widgetSnapshot(c.getState());
    assert.equal(checkpoint.sourceRevision, newest.sourceRevision);
    assert(checkpoint.retiredRevisions.includes(saved.sourceRevision));
    assert.equal(checkpoint.delivery, delivery);
    if (delivery === 'idle') assert.equal(checkpoint.selectedActionId, null);
    c.accept(latest); assert.equal(c.getState().recheckRequired, false);
    assert.equal(c.getState().view, 'browse'); assert.equal(c.getState().delivery, delivery);
    if (delivery === 'idle') assert.equal(c.getState().selectedActionId, null);
    assert.equal(host.messages.length, delivery === 'idle' ? 0 : 1);
  }
});

test('late revision history stops a discarded source resurfacing under a newer clock', async () => {
  const base = await resultFor({domain: 'station'}), changed = await resultFor({domain: 'station', variant: 'changed'});
  const saved = widgetSnapshot(ingestResult(ingestResult(null, base), changed));
  const host = fixture(), c = reviewed(host, refreshed(changed));
  c.recover(saved); const count = host.saved.length;
  c.recover(saved); assert.equal(host.saved.length, count);
  assert.equal(c.getState().view, 'review');
  assert.deepEqual(widgetSnapshot(c.getState()).retiredRevisions, saved.retiredRevisions);
  c.accept(refreshed(base, 8000));
  assert.equal(c.getState().recheckRequired, true);
  assert.equal(c.getState().model.sourceRevision, saved.sourceRevision);
  assert.equal((await c.confirm()).status, 'not_ready'); assert.deepEqual(host.messages, []);
});

for (const phase of ['context_pending', 'sending']) {
  test('same-source retirement history during ' + phase + ' lets only the active confirmation settle', async () => {
    const first = await resultFor({domain: 'station'}), current = await resultFor({domain: 'station', variant: 'changed'});
    const history = widgetSnapshot(ingestResult(ingestResult(null, first), current));
    for (const outcome of ['accepted', 'rejected', 'unknown']) {
      const gate = deferred(), started = deferred();
      const host = fixture({
        context: () => phase === 'context_pending' ? gate.promise : true,
        message: () => {started.resolve(); return phase === 'sending' ? gate.promise : {status: outcome};}
      });
      const c = reviewed(host, current), pending = c.confirm();
      if (phase === 'sending') await started.promise;
      const receipt = selectionSnapshot(c.getState());
      c.recover(history);
      const count = host.saved.length;
      c.recover(history);
      assert.equal(host.saved.length, count);
      assert.equal((await c.confirm()).status, phase);
      gate.resolve(phase === 'sending' ? {status: outcome} : outcome !== 'rejected');
      assert.equal((await pending).status, outcome);
      const saved = host.saved.at(-1);
      assert.equal(saved.delivery, outcome);
      assert.deepEqual(saved.handoff, receipt);
      assert.deepEqual(saved.retiredRevisions, history.retiredRevisions);
      assert.equal(host.contexts.length, 1);
      assert.equal(host.messages.length, phase === 'context_pending' && outcome === 'rejected' ? 0 : 1);
      const reopened = ingestResult(null, current, saved);
      assert.equal(reopened.delivery, outcome);
      assert.equal(ingestResult(reopened, refreshed(first, 10000)).recheckRequired, true);
    }
  });
}

test('clean same-source recovery advances ordering without changing the displayed evidence or draft', async () => {
  const first = await resultFor({domain: 'pickle'}), changed = await resultFor({domain: 'pickle', variant: 'changed'});
  const newest = widgetSnapshot(ingestResult(null, refreshed(first, 6000)));
  const host = fixture(), c = reviewed(host, first), original = c.getState();
  c.recover(newest);
  c.recover(widgetSnapshot(ingestResult(null, first)));
  assert.equal(c.getState().lastReadAt, newest.lastReadAt);
  assert.deepEqual(c.getState().model, original.model);
  assert.equal(c.getState().view, 'review');
  assert.equal(c.getState().selectedActionId, original.selectedActionId);
  c.accept(changed);
  assert.equal(c.getState().model.sourceRevision, newest.sourceRevision);
  assert.equal(c.getState().recheckRequired, false);
  c.accept(refreshed(changed, 2000));
  assert.equal(c.getState().recheckRequired, true);
  assert.equal((await c.confirm()).status, 'not_ready');
  assert.deepEqual(host.messages, []);
});

test('same-source clock recovery while waiting keeps the barrier until the current record is read', async () => {
  const first = await resultFor({domain: 'station'}), changed = await resultFor({domain: 'station', variant: 'changed'});
  const host = fixture(), c = reviewed(host, first);
  const latest = refreshed(changed, 4000), saved = widgetSnapshot(ingestResult(null, latest));
  c.recover(widgetSnapshot(ingestResult(null, changed)));
  c.recover(saved);
  assert.equal(widgetSnapshot(c.getState()).lastReadAt, saved.lastReadAt);
  c.accept(changed);
  assert.equal(c.getState().recheckRequired, true);
  assert.equal((await c.confirm()).status, 'not_ready');
  c.accept(latest);
  assert.equal(c.getState().recheckRequired, false);
  assert.equal(c.getState().view, 'browse');
  assert.deepEqual(host.messages, []);
});

test('a stale first render preserves the newer checkpoint until that exact revision returns', async () => {
  const first = await resultFor({domain: 'station'}), current = await resultFor({domain: 'station', variant: 'changed'});
  const saved = widgetSnapshot(ingestResult(ingestResult(null, first), current));
  const stale = ingestResult(null, first, saved);
  assert.equal(stale.recheckRequired, true);
  assert.equal(widgetSnapshot(stale).sourceRevision, saved.sourceRevision);
  const restored = ingestResult(stale, current);
  assert.equal(restored.recheckRequired, false); assert.equal(restored.view, 'browse');
  assert.deepEqual(restored.model.records, current.structuredContent.model.records);
  assert.equal(ingestResult(restored, first), restored);
});

test('newer timestamp does not allow changed facts under the same revision to continue a review', async () => {
  const base = await resultFor({domain: 'pickle'}), host = fixture(), controller = reviewed(host, base);
  const altered = refreshed(base);
  altered.structuredContent.model.actions[0].detail += ' synthetic change';
  controller.accept(rebuild(altered));
  assert.equal(controller.getState().recheckRequired, true);
  assert.deepEqual(controller.getState().model, base.structuredContent.model);
  assert.equal((await controller.confirm()).status, 'not_ready');
  assert.deepEqual(host.messages, []);
});

test('supplied next-step text remains visible to the reader and out of the host message', async () => {
  const result = await resultFor({domain: 'pickle', producer: 'support_follow'}), model = result.structuredContent.model;
  const note = 'SYNTHETIC_SOURCE_ONLY';
  model.actions[0].fields.at(-1).value = note;
  const host = fixture(), controller = reviewed(host, rebuild(result));
  assert(handoffText(model).includes(note));
  assert.equal(controller.getState().dataModel.selected.fields.at(-1).value, note);
  await controller.confirm();
  assert.equal(host.messages.length, 1); assert(!host.messages[0].includes(note));
  assert(!JSON.stringify(host.contexts).includes(note));
});

test('selection, review and back remain local; confirmation waits for ACK and checkpoints before one message', async () => {
  const result = await resultFor({domain: 'station'}), ack = deferred(), sent = deferred();
  const host = fixture({context: () => ack.promise, message: () => sent.promise}), controller = reviewed(host, result);
  const selected = controller.getState().selectedActionId; controller.back(); controller.review();
  assert.equal(controller.getState().selectedActionId, selected); assert.deepEqual(host.contexts, []); assert.deepEqual(host.messages, []);
  const pending = controller.confirm(); assert.equal(controller.getState().delivery, 'context_pending');
  assert.deepEqual(await controller.confirm(), {status: 'context_pending'}); assert.equal(host.messages.length, 0);
  ack.resolve(true); await Promise.resolve(); assert.equal(host.messages.length, 1);
  assert(host.events.indexOf('save:sending') < host.events.indexOf('message'));
  assert.deepEqual(host.contexts[0].confirmedSelection, selectionSnapshot(controller.getState()));
  sent.resolve({status: 'accepted'}); assert.deepEqual(await pending, {status: 'accepted'});
  assert.deepEqual(await controller.confirm(), {status: 'accepted'}); assert.equal(host.messages.length, 1);
  assert.deepEqual(controller.getState().model.records, result.structuredContent.model.records);
  checkpointOnly(host.saved.at(-1));
});

test('new facts invalidate old review and pending handoff while retaining a valid action selection', async () => {
  const base = await resultFor({domain: 'station'}), changed = await resultFor({domain: 'station', variant: 'changed'});
  const idle = reviewed(fixture(), base), actionId = idle.getState().selectedActionId;
  idle.accept(changed); assert.equal(idle.getState().view, 'browse'); assert.equal(idle.getState().selectedActionId, actionId);
  assert.equal(idle.getState().model.sourceRevision, changed.structuredContent.model.sourceRevision);
  assert.deepEqual(idle.getState().model.records, changed.structuredContent.model.records); assert.equal(idle.getState().surfaceError, null);
  assert.equal(idle.getState().delivery, 'idle'); idle.review(); assert.equal(idle.getState().view, 'review');
  const ack = deferred(), host = fixture({context: () => ack.promise}), pending = reviewed(host, base);
  const outcome = pending.confirm(); pending.accept(changed); ack.resolve(true);
  assert.deepEqual(await outcome, {status: 'unknown'}); assert.equal(pending.getState().delivery, 'unknown');
  assert.equal(pending.getState().view, 'browse'); assert.deepEqual(host.messages, []);
  pending.review(); assert.deepEqual(await pending.confirm(), {status: 'unknown'});
});

test('accepted and unknown are task locks across revisions, heartbeat refresh and reopen, without record restoration', async () => {
  const base = await resultFor({domain: 'station'}), changed = await resultFor({domain: 'station', variant: 'changed'});
  for (const delivery of ['accepted', 'unknown']) {
    const host = fixture({message: async () => ({status: delivery})}), controller = reviewed(host, base);
    await controller.confirm(); const sentSelection = clone(host.saved.at(-1).handoff);
    controller.accept(changed); controller.accept(refreshed(changed));
    assert.equal(controller.getState().delivery, delivery); assert.equal(controller.getState().recheckRequired, false);
    assert.deepEqual(controller.getState().handoff, sentSelection); controller.review();
    assert.deepEqual(await controller.confirm(), {status: delivery}); assert.equal(host.messages.length, 1);
    const stored = host.saved.at(-1); checkpointOnly(stored);
    const nextHost = fixture({recovered: stored}), reopened = createHandoffController(nextHost.bridge);
    reopened.accept(refreshed(changed, 2000)); assert.equal(reopened.getState().delivery, delivery);
    assert.equal(reopened.getState().recheckRequired, false); assert.deepEqual(nextHost.messages, []);
    assert.deepEqual(reopened.getState().model.records, refreshed(changed, 2000).structuredContent.model.records);
    assert.equal(ingestResult(null, base, stored).recheckRequired, true, 'An old result cannot bypass the saved newer-source barrier');
  }
  const review = reviewed(fixture(), base), selected = review.getState().selectedActionId;
  const heartbeat = clone(base), receiver = heartbeat.structuredContent.model.records.find(record => record.id === 'station-receiver');
  receiver.recordedAt = new Date(Date.parse(receiver.recordedAt) + 1).toISOString();
  review.accept(rebuild(heartbeat)); assert.equal(review.getState().recheckRequired, false);
  assert.equal(review.getState().view, 'review', 'Same-check-time receiver heartbeat is not a semantic change');
  const changedReceipt = clone(base); changedReceipt.structuredContent.model.records[0].recordedAt =
    new Date(Date.parse(changedReceipt.structuredContent.model.records[0].recordedAt) + 1).toISOString();
  assert.equal(ingestResult(ingestResult(null, base), rebuild(changedReceipt)).recheckRequired, true, 'Original receipt time remains semantic');
  review.accept(refreshed(base));
  assert.equal(review.getState().view, 'review'); assert.equal(review.getState().selectedActionId, selected);
  assert.equal(review.getState().recheckRequired, false, 'Heartbeat-only newer reads do not create a conflict');
});

test('a new error or invalid payload during context ACK blocks the old pending message and preserves readable records', async () => {
  const base = await resultFor({domain: 'station'}), malformed = clone(base);
  malformed.structuredContent.model.source.observedAt = 'invalid-time';
  for (const incoming of [{isError: true}, malformed]) {
    const ack = deferred(), host = fixture({context: () => ack.promise}), controller = reviewed(host, base);
    const pending = controller.confirm(); assert.throws(() => controller.accept(incoming));
    assert.equal(controller.getState().recheckRequired, true); assert.equal(controller.getState().delivery, 'unknown');
    assert.deepEqual(controller.getState().model.records, base.structuredContent.model.records);
    ack.resolve(true); assert.deepEqual(await pending, {status: 'unknown'}); assert.deepEqual(host.messages, []);
  }
});

test('late old revisions and equal-time conflicting facts never revive old conditions or release locks', async () => {
  const base = await resultFor({domain: 'station'}), changed = await resultFor({domain: 'station', variant: 'changed'}),
    old = await resultFor({domain: 'station', variant: 'old'}), equal = await resultFor({domain: 'station', variant: 'equal-conflict'});
  let state = reviewAction(selectAction(ingestResult(null, base), base.structuredContent.model.actions[0].id));
  state = ingestResult(state, changed); const current = state;
  assert.equal(ingestResult(state, old), current);
  state = ingestResult(state, equal); assert.equal(state.recheckRequired, true); assert.equal(state.view, 'browse');
  assert.deepEqual(state.model.records, current.model.records); assert.throws(() => reviewAction(state), /REVIEW_UNAVAILABLE/);
  const newerOld = refreshed(base, 10000); state = ingestResult(state, newerOld);
  assert.equal(state.recheckRequired, true); assert.equal(state.model.sourceRevision, changed.structuredContent.model.sourceRevision);
  checkpointOnly(widgetSnapshot(state));
});

test('each record keeps its own newer evidence when another source read contains an older conflicting record', async () => {
  const base = await resultFor({domain: 'station'}), start = ingestResult(null, base), incoming = refreshed(base, 3000);
  const oldRecord = incoming.structuredContent.model.records[0];
  oldRecord.checkedAt = new Date(Date.parse(start.model.records[0].checkedAt) - 1000).toISOString();
  oldRecord.state = 'unconfirmed'; oldRecord.statusLabel = '합성 상충 기록'; rebuild(incoming);
  const merged = ingestResult(start, incoming);
  assert.equal(merged.recheckRequired, true); assert.deepEqual(merged.model.records[0], start.model.records[0]);
  assert.equal(merged.model.records.at(-1).checkedAt, incoming.structuredContent.model.records.at(-1).checkedAt);
  assert.equal(merged.model.safety.currentExternalResultVerified, false);
});

test('pending checkpoints recover as unknown and original result or approval fields cannot enter widget state', async () => {
  const result = await resultFor({domain: 'pickle', producer: 'refund_trace'}), ack = deferred(), host = fixture({context: () => ack.promise});
  const controller = reviewed(host, result), pending = controller.confirm(), stored = clone(host.saved.at(-1));
  checkpointOnly(stored); const recovered = ingestResult(null, result, stored);
  assert.equal(recovered.delivery, 'unknown'); assert.equal(recovered.selectedActionId, stored.selectedActionId);
  const forged = {...stored, records: [{state: 'completed_record'}]};
  assert.equal(ingestResult(null, result, forged).delivery, 'idle');
  controller.dispose(); ack.resolve(true); assert.deepEqual(await pending, {status: 'unknown'}); assert.deepEqual(host.messages, []);
  for (const options of [{supported: false}, {context: async () => false}]) {
    const blocked = fixture(options), view = reviewed(blocked, result);
    assert(['unsupported', 'rejected'].includes((await view.confirm()).status)); assert.deepEqual(blocked.messages, []);
  }
});

test('full original text and sources survive catalog fallback; closed bindings and source-specific clock rules stay enforced', async () => {
  const result = await resultFor({domain: 'pickle'}), model = result.structuredContent.model;
  const original = '출처: 이 줄도 원보고서 내용입니다.\n' + '원문 그대로\n'.repeat(1000);
  model.records[0].detail = original; rebuild(result);
  result.structuredContent.a2ui[0].createSurface.catalogId = 'urn:unknown';
  const state = ingestResult(null, result); assert.equal(state.surfaceError, 'UNSUPPORTED_CATALOG');
  assert(handoffText(model, null, {includeSources: false}).includes(original));
  for (const source of makeDataModel(model, null).sources) assert(handoffText(model).includes(source.label));
  const surface = buildHandoffSurface(model); surface.createSurface.components[2].safety = {'@path': '/actions'};
  assert.throws(() => validateSurface(surface, model), /UNSUPPORTED_BINDING/);
  assert.throws(() => resolveBinding({'@path': '/__proto__'}, state.dataModel), /INVALID_BINDING_PATH/);
  assert.throws(() => validateHandoffModel({...model, safety: {...model.safety, currentExternalResultVerified: true}}), /INVALID_SAFETY/);
  const future = clone(model); future.records[0].recordedAt = new Date(Date.parse(future.records[0].checkedAt) + 1).toISOString();
  assert.throws(() => validateHandoffModel(future), /INVALID_RECORD_TIME/);
  const station = (await resultFor({domain: 'station'})).structuredContent.model;
  station.records[0].recordedAt = new Date(Date.parse(station.records[0].checkedAt) + 30000).toISOString();
  assert.equal(validateHandoffModel(station), station);
  station.records[0].checkedAt = new Date(Date.parse(station.source.observedAt) + 1).toISOString();
  assert.throws(() => validateHandoffModel(station), /INVALID_RECORD_TIME/);
});
