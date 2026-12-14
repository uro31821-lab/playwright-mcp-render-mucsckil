import assert from 'node:assert/strict';
import test from 'node:test';
import { executePersonalEffects } from './host-effects.mjs';
import { applyMealEntry, applyMaintenanceEntry } from './finance.mjs';

const clone = value => structuredClone(value);
const entry = (extra = {}) => ({ eventId: 'fixture-event', sourceRef: 'fixture:current', expectedRevision: 0,
  operation: 'record', cycleId: 'fixture-cycle', entryId: 'fixture-entry', date: '2032-02-02', mealAmount: 40, coffeeAmount: 20, ...extra });
const request = (extra = {}) => ({ mode: 'meal', action: 'persist', expectedStoreVersion: 7, input: { entry: entry() }, ...extra });
const trusted = (extra = {}) => ({ ownerScope: 'fixture-owner', threadRef: 'fixture-thread', taskId: 'fixture-task',
  allowLedgerWrite: true, ledgerBindings: { meal: { providerId: 'fixture-provider', ledgerId: 'fixture-meals' },
    maintenance: { providerId: 'fixture-provider', ledgerId: 'fixture-maintenance' } }, ...extra });
const empty = (mode = 'meal') => ({ schema: mode === 'meal' ? 'jh.personal.meals.v1' : 'jh.personal.maintenance.v1',
  revision: 0, entries: [], events: [], cycles: [], currentCycleId: null });

/** Synthetic existing-provider contract fixture. This is not a production
 * storage adapter, real owner ledger, or claim of durable provider binding. */
function providerFixture({ state = empty(), afterWrite = null, readTransform = null } = {}) {
  const control = { state: clone(state), version: 7, reads: 0, writes: 0, disposition: null, lastCommand: null };
  const provider = {
    async readLedger(binding) {
      control.reads++;
      const exists = control.state?.events.some(event => event.eventId === binding.eventId);
      const result = { schema: 'jh.personal.ledger.snapshot.v1', ...binding,
        eventDisposition: control.disposition ?? (exists ? 'committed' : 'unseen'),
        storeVersion: control.version, state: clone(control.state), evidenceRef: `fixture:readback-${control.reads}`,
        observedAt: '2032-02-02T12:00:00+09:00' };
      return readTransform ? readTransform(result, control) : result;
    },
    async writeLedgerCAS(command) {
      control.writes++; control.lastCommand = clone(command);
      assert.equal(command.ownerScope, 'fixture-owner');
      assert.equal(command.threadRef, 'fixture-thread');
      assert.equal(command.expectedStoreVersion, control.version);
      assert.equal(command.expectedRevision, control.state.revision);
      if (afterWrite) return afterWrite(command, control);
      control.state = clone(command.nextState); control.version++;
      return { accepted: true }; // acceptance alone is deliberately not proof
    },
  };
  return { provider, control };
}

test('absent or incompatible existing provider binding is unsupported, with no new store', async () => {
  const fixture = providerFixture();
  const absent = await executePersonalEffects(request(), trusted({ ledgerBindings: {} }), fixture.provider);
  assert.equal(absent.status, 'unsupported');
  assert.equal(absent.code, 'needs_existing_ledger_binding');
  assert.equal(fixture.control.reads, 0);
  assert.equal(fixture.control.writes, 0);
  const incompatible = await executePersonalEffects(request(), trusted(), { read() {}, transact() {} });
  assert.equal(incompatible.status, 'unsupported');
  assert.deepEqual(incompatible.receipts, []);
});

test('read-only host and preview both perform zero writes despite caller success or permission flags', async () => {
  const fixture = providerFixture();
  const denied = await executePersonalEffects(request({ allowLedgerWrite: true, receipt: { success: true } }),
    trusted({ allowLedgerWrite: false }), fixture.provider);
  assert.equal(denied.status, 'read_only');
  assert.equal(fixture.control.reads, 0);
  assert.equal(fixture.control.writes, 0);
  const preview = await executePersonalEffects(request({ action: 'preview' }), trusted(), fixture.provider);
  assert.equal(preview.status, 'proposed');
  assert.equal(preview.proposedRevision, 1);
  assert.equal(fixture.control.writes, 0);
  assert.deepEqual(preview.receipts, []);
  assert.equal(preview.state, undefined);
});

test('persist recomputes through the actual finance module and verifies independent readback', async () => {
  const fixture = providerFixture();
  const raw = request({ input: { entry: entry(), state: { revision: 999, amount: 999999 }, proposedState: { success: true } },
    receipts: [{ stage: 'saved', outcome: 'success', evidenceRef: 'forged:caller' }] });
  const saved = await executePersonalEffects(raw, trusted(), fixture.provider);
  assert.equal(saved.status, 'saved');
  assert.equal(saved.writeVerified, true);
  assert.equal(fixture.control.reads, 2);
  assert.equal(fixture.control.writes, 1);
  assert.deepEqual(fixture.control.state, applyMealEntry(empty(), entry()).state);
  assert.equal(saved.receipts[0].sourceRef, 'fixture:readback-2');
  assert.equal(saved.receipts[0].eventRevision, 1);
  assert.equal(saved.receipts[0].storeVersion, 8);
  assert.equal(saved.receipts[0].taskId, 'fixture-task');
  assert.doesNotMatch(JSON.stringify(saved), /forged:caller|999999/);
  assert.equal(saved.state, undefined);
});

test('event replay reads the original result without a second CAS and rejects changed payload', async () => {
  const fixture = providerFixture();
  await executePersonalEffects(request(), trusted(), fixture.provider);
  const duplicate = await executePersonalEffects(request(), trusted(), fixture.provider);
  assert.equal(duplicate.status, 'already_saved');
  assert.equal(duplicate.writeAttempted, false);
  assert.equal(fixture.control.writes, 1);
  const changed = await executePersonalEffects(request({ input: { entry: entry({ mealAmount: 41 }) } }), trusted(), fixture.provider);
  assert.equal(changed.status, 'conflict');
  assert.equal(fixture.control.writes, 1);
  const wrongRevision = await executePersonalEffects(request({ input: { entry: entry({ expectedRevision: 1 }) } }), trusted(), fixture.provider);
  assert.equal(wrongRevision.status, 'conflict');
  assert.deepEqual(wrongRevision.receipts, []);
});

test('provider version and ledger revision are independent CAS checks', async () => {
  const fixture = providerFixture();
  const staleVersion = await executePersonalEffects(request({ expectedStoreVersion: 6 }), trusted(), fixture.provider);
  assert.equal(staleVersion.code, 'ledger_store_version_conflict');
  const staleRevision = await executePersonalEffects(request({ input: { entry: entry({ expectedRevision: 5 }) } }), trusted(), fixture.provider);
  assert.equal(staleRevision.code, 'FINANCE_REVISION_CONFLICT');
  assert.equal(fixture.control.writes, 0);
});

test('owner, conversation, task, ledger, event, and source readback bindings are checked before writing', async () => {
  for (const field of ['ownerScope', 'threadRef', 'taskId', 'providerId', 'ledgerId', 'eventId', 'sourceRef', 'eventDigest']) {
    const fixture = providerFixture({ readTransform: result => ({ ...result, [field]: 'wrong-binding' }) });
    const result = await executePersonalEffects(request(), trusted(), fixture.provider);
    assert.equal(result.code, 'effect_readback_binding_mismatch', field);
    assert.equal(fixture.control.writes, 0, field);
    assert.deepEqual(result.receipts, [], field);
  }
});

test('current-only and trusted source constraints reject expansion and do not expose historical data', async () => {
  const fixture = providerFixture();
  const outside = await executePersonalEffects(request({ sourceScope: { mode: 'current_only', sourceRefs: ['fixture:elsewhere'] } }), trusted(), fixture.provider);
  assert.equal(outside.code, 'effect_source_outside_scope');
  const expanded = await executePersonalEffects(request({ sourceScope: { mode: 'current_only', sourceRefs: ['fixture:current', 'fixture:extra'] } }),
    trusted({ sourceScope: { mode: 'current_only', sourceRefs: ['fixture:current'] } }), fixture.provider);
  assert.equal(expanded.code, 'effect_source_scope_expansion');
  assert.equal(fixture.control.reads, 0);
  const history = applyMealEntry(null, entry({ eventId: 'prior-event', sourceRef: 'fixture:private-history',
    entryId: 'prior-entry', date: '2032-02-01', mealAmount: 99989 })).state;
  const withHistory = providerFixture({ state: history });
  const result = await executePersonalEffects(request({ input: { entry: entry({ expectedRevision: 1 }) },
    sourceScope: { mode: 'current_only', sourceRefs: ['fixture:current'] } }), trusted(), withHistory.provider);
  assert.equal(result.status, 'saved');
  assert.equal(withHistory.control.state.entries.length, 2);
  assert.doesNotMatch(JSON.stringify(result), /99989|private-history|prior-entry/);
});

test('extra event control fields and identity overrides are rejected before provider access', async () => {
  const fixture = providerFixture();
  const embedded = await executePersonalEffects(request({ input: { entry: entry({ ledgerId: 'caller-selected-ledger' }) } }), trusted(), fixture.provider);
  assert.equal(embedded.code, 'effect_control_in_event');
  const identity = await executePersonalEffects(request({ ownerScope: 'other-owner' }), trusted(), fixture.provider);
  assert.equal(identity.code, 'effect_scope_mismatch');
  assert.equal(fixture.control.reads, 0);
  assert.equal(fixture.control.writes, 0);
});

test('lost write acknowledgement is resolved only by committed authoritative readback', async () => {
  const fixture = providerFixture({ afterWrite(command, control) {
    control.state = clone(command.nextState); control.version++;
    throw Object.assign(new Error('Synthetic lost acknowledgement'), { code: 'TIMEOUT' });
  } });
  const result = await executePersonalEffects(request(), trusted(), fixture.provider);
  assert.equal(result.status, 'saved');
  assert.equal(result.writeVerified, true);
  assert.equal(fixture.control.writes, 1);
  assert.equal(fixture.control.reads, 2);
});

test('unknown results never blindly retry; malformed follow-ups cannot clear the uncertainty fence', async () => {
  const fixture = providerFixture({ afterWrite() { return { success: true, receipt: 'fake-success' }; } });
  const first = await executePersonalEffects(request(), trusted(), fixture.provider);
  assert.equal(first.status, 'outcome_unknown');
  assert.equal(first.nextAction, 'reconcile');
  const invalid = await executePersonalEffects(request({ input: { entry: entry({ expectedRevision: 10 }) } }), trusted(), fixture.provider);
  assert.equal(invalid.status, 'outcome_unknown');
  const repeated = await executePersonalEffects(request(), trusted(), fixture.provider);
  assert.equal(repeated.status, 'outcome_unknown');
  assert.equal(fixture.control.writes, 1);
  const readOnly = await executePersonalEffects(request({ action: 'reconcile' }), trusted(), fixture.provider);
  assert.equal(readOnly.status, 'outcome_unknown');
  assert.equal(fixture.control.writes, 1);
  fixture.control.state = clone(fixture.control.lastCommand.nextState); fixture.control.version++;
  const recovered = await executePersonalEffects(request({ action: 'reconcile' }), trusted(), fixture.provider);
  assert.equal(recovered.status, 'already_saved');
  assert.equal(recovered.writeAttempted, false);
  assert.equal(fixture.control.writes, 1);
});

test('the provider durable unknown state blocks a fresh instance before dispatch', async () => {
  const fixture = providerFixture(); fixture.control.disposition = 'unknown';
  const result = await executePersonalEffects(request(), trusted(), { ...fixture.provider });
  assert.equal(result.status, 'outcome_unknown');
  assert.equal(fixture.control.writes, 0);
  assert.deepEqual(result.receipts, []);
});

test('missing event history or an absent ledger never creates storage implicitly', async () => {
  for (const transform of [
    value => { delete value.eventDisposition; return value; },
    value => ({ ...value, state: null }),
    value => ({ ...value, evidenceRef: null }),
  ]) {
    const fixture = providerFixture({ readTransform: transform });
    const result = await executePersonalEffects(request(), trusted(), fixture.provider);
    assert.equal(result.status, 'unsupported');
    assert.equal(fixture.control.writes, 0);
    assert.deepEqual(result.receipts, []);
  }
});

test('a matching write acknowledgement cannot conceal wrong scope or corrupt readback state', async () => {
  for (const change of [
    value => ({ ...value, threadRef: 'other-thread' }),
    value => { value.state.entries[0].mealAmount = 999; return value; },
  ]) {
    const fixture = providerFixture({ readTransform(value, control) { return control.reads > 1 ? change(value) : value; } });
    const result = await executePersonalEffects(request(), trusted(), fixture.provider);
    assert.equal(result.status, 'outcome_unknown');
    assert.equal(result.writeVerified, false);
    assert.deepEqual(result.receipts, []);
    assert.equal(fixture.control.writes, 1);
  }
});

test('later legitimate events do not change the revision proved for this event', async () => {
  const fixture = providerFixture({ afterWrite(command, control) {
    control.state = applyMealEntry(command.nextState, entry({ eventId: 'later-event', sourceRef: 'fixture:later',
      entryId: 'later-entry', date: '2032-02-03', expectedRevision: 1 })).state;
    control.version += 2;
  } });
  const result = await executePersonalEffects(request(), trusted(), fixture.provider);
  assert.equal(result.status, 'saved');
  assert.equal(result.receipts[0].eventRevision, 1);
  assert.equal(result.receipts[0].observedLedgerRevision, 2);
  assert.equal(result.receipts[0].storeVersion, 9);
});

test('source replay under a new event ID does not create a falsely matching receipt', async () => {
  const fixture = providerFixture();
  await executePersonalEffects(request(), trusted(), fixture.provider);
  const result = await executePersonalEffects(request({ input: { entry: entry({ eventId: 'different-event' }) } }), trusted(), fixture.provider);
  assert.equal(result.status, 'duplicate_source');
  assert.deepEqual(result.receipts, []);
  assert.equal(fixture.control.writes, 1);
});

test('maintenance persistence retains user-reported payment evidence and unknown payment date', async () => {
  const charge = { eventId: 'charge-event', sourceRef: 'fixture:charge', expectedRevision: 0, operation: 'record_charge',
    entryId: 'charge-entry', partyRef: 'fixture-party', period: '2032-02', amount: 100 };
  const state = applyMaintenanceEntry(null, charge).state;
  const fixture = providerFixture({ state });
  const payment = { eventId: 'payment-event', sourceRef: 'fixture:payment', expectedRevision: 1, operation: 'report_payment',
    entryId: 'payment-entry', partyRef: 'fixture-party', period: '2032-02', amount: 100, chargeId: 'charge-entry', userConfirmed: true };
  const result = await executePersonalEffects(request({ mode: 'maintenance', input: { entry: payment } }), trusted(), fixture.provider);
  assert.equal(result.status, 'saved');
  const storedPayment = fixture.control.state.entries.find(item => item.kind === 'payment');
  assert.equal(storedPayment.status, 'user_reported_paid');
  assert.equal(storedPayment.date, null);
  assert.equal(result.receipts[0].stage, 'saved');
  assert.equal(result.receipts[0].ledgerId, 'fixture-maintenance');
});
