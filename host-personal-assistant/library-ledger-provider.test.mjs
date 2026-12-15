import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, writeFile, readdir, rm, lstat } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { tmpdir } from 'node:os';
import { createLibraryLedgerProvider, decodeLibraryRead, LIBRARY_LEDGER_PROVIDER_CONTRACT } from './library-ledger-provider.mjs';
import { executePersonalEffects } from './host-effects.mjs';
import { applyMealEntry, applyMaintenanceEntry } from './finance.mjs';
import { digestObject } from '../jh-server/owner-setup/deployment/jh-result-verification/canonical-command.mjs';
import { FileDurableExecutionStore } from '../jh-server/owner-setup/deployment/jh-result-verification/file-durable-execution-store.mjs';
import { ResultVerificationDuplicateGuard } from '../jh-server/owner-setup/deployment/jh-result-verification/result-verification-duplicate-guard.mjs';

const METHODS = LIBRARY_LEDGER_PROVIDER_CONTRACT.connectorMethods;
const clone = value => structuredClone(value);
const digest = value => digestObject(value, { ignoreVolatileKeys: false });
const now = () => Date.parse('2032-02-02T12:00:00Z');
const fileId = 'libfile_synthetic_existing_ledger';
const fileName = 'synthetic-ledger.json';
const empty = (mode = 'meal') => ({ schema: mode === 'meal' ? 'jh.personal.meals.v1' : 'jh.personal.maintenance.v1',
  revision: 0, events: [], entries: [], cycles: [], currentCycleId: null });
const entry = (extra = {}) => ({ eventId: 'synthetic-event', sourceRef: 'synthetic:current', expectedRevision: 0,
  operation: 'record', cycleId: 'synthetic-cycle', entryId: 'synthetic-entry', date: '2032-02-02', mealAmount: 40, coffeeAmount: 20, ...extra });
const trusted = (extra = {}) => ({ ownerScope: 'synthetic-owner', threadRef: 'synthetic-thread', taskId: 'synthetic-task',
  sourceScope: { mode: 'current_only', sourceRefs: ['synthetic:current'] }, allowLedgerWrite: true,
  ledgerBindings: { meal: { providerId: 'synthetic-library-provider', ledgerId: 'synthetic-meal-ledger' },
    maintenance: { providerId: 'synthetic-library-provider', ledgerId: 'synthetic-maintenance-ledger' } }, ...extra });
const request = (extra = {}) => ({ mode: 'meal', action: 'persist', expectedStoreVersion: 0, input: { entry: entry() }, ...extra });
function binding(mode = 'meal', input = entry(), authority = trusted()) {
  const event = { ...input }; delete event.expectedRevision;
  return { ownerScope: authority.ownerScope, threadRef: authority.threadRef, taskId: authority.taskId,
    ...authority.ledgerBindings[mode], mode, eventId: event.eventId, sourceRef: event.sourceRef,
    eventDigest: digest(event), eventSourceScope: clone(authority.sourceScope) };
}
function readEnvelope(state, { version = '0', id = fileId, hasMore = false, ...extra } = {}) {
  return { structuredContent: { results: [{ library_file_id: id, version_id: version, name: fileName,
    file_id: `file_synthetic_version_${version}`, file_provider: 'native', has_more: hasMore,
    content: [JSON.stringify(state)], ...extra }] } };
}

/** Tests create an isolated synthetic existing guard only in a temporary test
 * directory. The production adapter receives that guard and never constructs
 * one. All tool methods below are transport fixtures; no Library is contacted.
 */
async function fixture(t, { mode = 'meal', behavior = 'normal', attest, authority = trusted() } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'jh-library-provider-fixture-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const control = { state: empty(mode), version: 0, reads: [], writes: [], behavior, mode, directory };
  async function guard() {
    const store = new FileDurableExecutionStore({ directory: join(directory, 'existing-guard'), clock: now });
    const existingGuard = new ResultVerificationDuplicateGuard({ store, clock: now });
    await existingGuard.init({ recoverInterrupted: false });
    return existingGuard;
  }
  let existingGuard = await guard();
  const tools = {
    async [METHODS.read](args) {
      control.reads.push(clone(args));
      assert.deepEqual(args, { read: [{ ref_id: fileId, mode: 'full', include_text: true, include_images: false }] });
      if (control.readOverride) return control.readOverride();
      return readEnvelope(control.state, { version: String(control.version) });
    },
    async [METHODS.replace](args) {
      control.writes.push(clone(args));
      assert.equal(args.library_file_id, fileId);
      assert.ok(isAbsolute(args.file));
      assert.equal(args.file.split(/[\\/]/).at(-1), fileName);
      assert.equal((await lstat(args.file)).mode & 0o777, 0o600);
      const next = JSON.parse(await readFile(args.file, 'utf8'));
      assert.equal(args.expected_current_version, control.version);
      if (control.behavior === 'never_apply') throw new Error('synthetic unknown outcome');
      if (control.behavior === 'ack_no_apply') return { structuredContent: { result: { accepted: true } } };
      if (control.behavior === 'native_conflict') {
        control.version++;
        return { isError: true, content: [{ type: 'text', text: 'VERSION_CONFLICT' }] };
      }
      control.state = next;
      control.version++;
      if (control.behavior === 'lost_ack') throw new Error('synthetic acknowledgement loss');
      return { structuredContent: { result: { library_file_id: fileId, version_id: String(control.version) } } };
    },
  };
  const syntheticAttestation = async ({ draft, connectorResponses }) => {
    assert.equal(draft.signatureVerified, false);
    assert.equal(draft.verified, false);
    assert.ok(connectorResponses.length > 0);
    // Synthetic authenticated test boundary; production has no such default.
    return { ...draft, verified: true, signatureVerified: true };
  };
  const options = () => ({ libraryTools: tools, existingGuard, workspaceDirectory: directory,
    attestProviderReadback: attest === undefined ? syntheticAttestation : attest, trusted: authority,
    ledgerBindings: { [mode]: { ...authority.ledgerBindings[mode], libraryFileId: fileId, name: fileName } }, clock: now });
  let provider = createLibraryLedgerProvider(options());
  return { control, tools, directory, options,
    get provider() { return provider; }, get guard() { return existingGuard; },
    async restart() { existingGuard = await guard(); provider = createLibraryLedgerProvider(options()); return provider; },
  };
}

test('observed native read shape preserves version zero and rejects UI apps, incompatible exports, and wrong identity', () => {
  const decoded = decodeLibraryRead(readEnvelope(empty()), { libraryFileId: fileId, mode: 'meal' });
  assert.equal(decoded.storeVersion, 0);
  assert.equal(decoded.versionId, '0');
  assert.deepEqual(decoded.state, empty());
  assert.equal(decoded.content, undefined);
  const html = readEnvelope(empty(), { mime_type: 'text/html', content: ['<!doctype html><p>download JSON</p>'] });
  assert.throws(() => decodeLibraryRead(html, { libraryFileId: fileId, mode: 'meal' }), { code: 'existing_ledger_required' });
  assert.throws(() => decodeLibraryRead(readEnvelope({ format: 'synthetic.ui-export', version: 1, entries: [] }),
    { libraryFileId: fileId, mode: 'meal' }), { code: 'existing_ledger_required' });
  assert.throws(() => decodeLibraryRead(readEnvelope(empty(), { id: 'libfile_other_synthetic' }),
    { libraryFileId: fileId, mode: 'meal' }), { code: 'library_identity_mismatch' });
  for (const version of [0, '', '01', '1.0', '-1', '9007199254740992']) {
    assert.throws(() => decodeLibraryRead(readEnvelope(empty(), { version }), { libraryFileId: fileId, mode: 'meal' }), { code: 'library_native_version_required' });
  }
});

test('incomplete read does not parse a partial ledger or claim current state', () => {
  const decoded = decodeLibraryRead(readEnvelope(empty(), { hasMore: true, content: ['{"schema":'] }), { libraryFileId: fileId, mode: 'meal' });
  assert.equal(decoded.needsMaterialization, true);
  assert.equal(decoded.state, null);
  const shifted = decodeLibraryRead(readEnvelope(empty(), { start_line: 2 }), { libraryFileId: fileId, mode: 'meal' });
  assert.equal(shifted.complete, false);
});

test('absent attestation/binding or uninitialized guard cannot expose a write method or initialize storage', async t => {
  const f = await fixture(t, { attest: null });
  assert.equal(f.provider.capabilities.readReady, true);
  assert.equal(f.provider.capabilities.writeReady, false);
  assert.equal(f.provider.writeLedgerCAS, undefined);
  const result = await executePersonalEffects(request(), trusted(), f.provider);
  assert.equal(result.status, 'unsupported');
  assert.equal(f.control.reads.length, 0);
  assert.equal(f.control.writes.length, 0);
  const unavailable = createLibraryLedgerProvider({ ...f.options(), existingGuard: { initialized: false, getStatus() { assert.fail('must not initialize'); } } });
  assert.equal(unavailable.readLedger, undefined);
  assert.equal(createLibraryLedgerProvider().capabilities.readReady, false);
  assert.equal(createLibraryLedgerProvider({ ...f.options(), ledgerBindings: {} }).capabilities.readReady, false);
});

test('real guarded connector sequence stages an absolute file, sends version zero once, and independently proves saving', async t => {
  const f = await fixture(t);
  const saved = await executePersonalEffects(request({ receipts: [{ outcome: 'success', sourceRef: 'forged:user' }], libraryFileId: 'untrusted-target' }), trusted(), f.provider);
  assert.equal(saved.status, 'saved');
  assert.equal(saved.writeVerified, true);
  assert.equal(f.control.writes.length, 1);
  assert.equal(f.control.writes[0].expected_current_version, 0);
  assert.deepEqual(f.control.state, applyMealEntry(empty(), entry()).state);
  assert.ok(f.control.reads.length >= 3);
  assert.equal(saved.receipts[0].eventRevision, 1);
  assert.equal(saved.receipts[0].storeVersion, 1);
  assert.doesNotMatch(JSON.stringify(saved), /forged:user|untrusted-target/);
  assert.equal(saved.state, undefined);
  assert.deepEqual((await readdir(f.directory)).sort(), ['existing-guard']);
  const records = await f.guard.store.list();
  assert.equal(records.length, 1);
  assert.equal(records[0].state, 'EFFECT_CONFIRMED');
  assert.equal(records[0].attemptCount, 1);
});

test('read-only and preview make zero replacement calls and preserve existing guard bytes', async t => {
  const f = await fixture(t, { authority: trusted({ allowLedgerWrite: false }) });
  const before = await readFile(f.guard.store.filePath, 'utf8');
  const denied = await executePersonalEffects(request({ allowLedgerWrite: true }), trusted({ allowLedgerWrite: false }), f.provider);
  assert.equal(denied.status, 'read_only');
  const preview = await executePersonalEffects(request({ action: 'preview' }), trusted({ allowLedgerWrite: false }), f.provider);
  assert.equal(preview.status, 'proposed');
  assert.equal(f.control.writes.length, 0);
  assert.equal(await readFile(f.guard.store.filePath, 'utf8'), before);
});

test('lost acknowledgement is resolved by readback and never dispatches a second write after restart', async t => {
  const f = await fixture(t, { behavior: 'lost_ack' });
  const saved = await executePersonalEffects(request(), trusted(), f.provider);
  assert.equal(saved.status, 'saved');
  await f.restart();
  const replay = await executePersonalEffects(request(), trusted(), f.provider);
  assert.equal(replay.status, 'already_saved');
  assert.equal(replay.writeAttempted, false);
  assert.equal(f.control.writes.length, 1);
  assert.equal((await f.guard.store.list())[0].attemptCount, 1);
});

test('unknown outcome, provider acceptance without content, and native version conflict never become receipts or retries', async t => {
  for (const behavior of ['never_apply', 'ack_no_apply', 'native_conflict']) {
    const f = await fixture(t, { behavior });
    const first = await executePersonalEffects(request(), trusted(), f.provider);
    assert.equal(first.status, 'outcome_unknown', behavior);
    assert.deepEqual(first.receipts, [], behavior);
    await f.restart();
    const again = await executePersonalEffects(request({ receipt: { saved: true } }), trusted(), f.provider);
    assert.equal(again.status, 'outcome_unknown', behavior);
    assert.equal(f.control.writes.length, 1, behavior);
    assert.deepEqual(again.receipts, [], behavior);
  }
});

test('an attestation cannot alter facts or promote unsigned evidence; caller receipts are irrelevant', async t => {
  for (const attest of [async ({ draft }) => ({ ...draft, verified: true }), async ({ draft }) => ({ ...draft, verified: true, signatureVerified: true, facts: { saved: true } })]) {
    const f = await fixture(t, { attest });
    const saved = await executePersonalEffects(request({ receipts: [{ verified: true, signatureVerified: true }] }), trusted(), f.provider);
    assert.equal(saved.status, 'outcome_unknown');
    assert.deepEqual(saved.receipts, []);
    assert.equal(f.control.writes.length, 1);
    assert.notEqual((await f.guard.store.list())[0].state, 'EFFECT_CONFIRMED');
  }
});

test('owner/thread/task/ledger/source scope mismatches are rejected before connector reads', async t => {
  const f = await fixture(t);
  const original = binding();
  for (const key of ['ownerScope', 'threadRef', 'taskId', 'ledgerId', 'providerId']) {
    await assert.rejects(f.provider.readLedger({ ...original, [key]: 'other-synthetic-value' }));
  }
  await assert.rejects(f.provider.readLedger({ ...original, eventSourceScope: null }), { code: 'library_source_scope_expansion' });
  await assert.rejects(f.provider.readLedger({ ...original, eventSourceScope: { mode: 'current_only', sourceRefs: ['synthetic:current', 'synthetic:history'] } }), { code: 'library_source_scope_expansion' });
  await assert.rejects(f.provider.readLedger({ ...original, sourceRef: 'synthetic:history' }), { code: 'library_source_outside_scope' });
  assert.equal(f.control.reads.length, 0);
  assert.equal(f.control.writes.length, 0);
});

test('independent ledger and native revisions plus recomputed content are checked before replace', async t => {
  const f = await fixture(t);
  const event = { ...entry() }; delete event.expectedRevision;
  const nextState = applyMealEntry(empty(), entry()).state;
  const command = { ...binding(), expectedRevision: 0, expectedStoreVersion: 0, event, nextState, stateDigest: digest(nextState) };
  await assert.rejects(f.provider.writeLedgerCAS({ ...command, expectedStoreVersion: 1 }), { code: 'library_cas_conflict' });
  await assert.rejects(f.provider.writeLedgerCAS({ ...command, expectedRevision: 1 }), { code: 'library_cas_conflict' });
  await assert.rejects(f.provider.writeLedgerCAS({ ...command, nextState: { ...nextState, revision: 9 } }), { code: 'library_proposal_mismatch' });
  assert.equal(f.control.writes.length, 0);
  assert.equal((await f.guard.store.list()).length, 0);
});

test('same durable event with different content or conversation cannot be reused as completion', async t => {
  const f = await fixture(t);
  await executePersonalEffects(request(), trusted(), f.provider);
  await f.restart();
  const different = await executePersonalEffects(request({ input: { entry: entry({ mealAmount: 41 }) } }), trusted(), f.provider);
  assert.equal(different.code, 'library_event_identity_changed');
  assert.deepEqual(different.receipts, []);
  const otherAuthority = trusted({ threadRef: 'other-synthetic-thread' });
  const otherProvider = createLibraryLedgerProvider({ ...f.options(), trusted: otherAuthority });
  await assert.rejects(otherProvider.readLedger(binding('meal', entry(), otherAuthority)), { code: 'library_event_identity_changed' });
  assert.equal(f.control.writes.length, 1);
});

test('preexisting ledger event alone does not fabricate durable execution history', async t => {
  const f = await fixture(t);
  f.control.state = applyMealEntry(empty(), entry()).state;
  f.control.version = 3;
  const result = await executePersonalEffects(request(), trusted(), f.provider);
  assert.equal(result.code, 'effect_readback_disposition_mismatch');
  assert.deepEqual(result.receipts, []);
  assert.equal(f.control.writes.length, 0);
  assert.equal((await f.guard.store.list()).length, 0);
});

test('later valid events preserve the original proven event revision without a repeated write', async t => {
  const f = await fixture(t);
  await executePersonalEffects(request(), trusted(), f.provider);
  f.control.state = applyMealEntry(f.control.state, entry({ eventId: 'synthetic-later-event', sourceRef: 'synthetic:later',
    expectedRevision: 1, entryId: 'synthetic-later-entry', date: '2032-02-09', mealAmount: 5, coffeeAmount: 0 })).state;
  f.control.version++;
  await f.restart();
  const result = await executePersonalEffects(request(), trusted(), f.provider);
  assert.equal(result.status, 'already_saved');
  assert.equal(result.receipts[0].eventRevision, 1);
  assert.equal(result.receipts[0].observedLedgerRevision, 2);
  assert.equal(f.control.writes.length, 1);
});

test('maintenance uses only its own resolved ledger and keeps a charge distinct from payment', async t => {
  const f = await fixture(t, { mode: 'maintenance' });
  const charge = { eventId: 'synthetic-charge', sourceRef: 'synthetic:current', expectedRevision: 0,
    operation: 'record_charge', entryId: 'synthetic-charge-row', partyRef: 'synthetic-party', period: '2032-02', amount: 60 };
  const result = await executePersonalEffects(request({ mode: 'maintenance', input: { entry: charge } }), trusted(), f.provider);
  assert.equal(result.status, 'saved');
  assert.deepEqual(f.control.state, applyMaintenanceEntry(empty('maintenance'), charge).state);
  assert.equal(f.control.state.entries[0].kind, 'charge');
  assert.equal(result.receipts[0].ledgerId, 'synthetic-maintenance-ledger');
  assert.equal(f.control.writes.length, 1);
});

test('truncated reads pin the original file_id and invoke a host-supplied transfer helper with the complete object', async t => {
  const f = await fixture(t, { authority: trusted({ allowLedgerWrite: false }) });
  const helper = join(f.directory, 'synthetic-transfer-helper.mjs'), log = join(f.directory, 'synthetic-helper-log.json');
  // This synthetic executable exercises the subprocess/file-I/O contract. It
  // is not installed or selected by production code as an official helper.
  await writeFile(helper, "import fs from 'node:fs/promises';\nlet input='';for await(const c of process.stdin)input+=c;const t=JSON.parse(input);await fs.writeFile(t.fixtureLog,JSON.stringify(t));if(process.argv[2]==='materialize')await fs.writeFile(process.argv[3],t.fixtureContents);else await fs.readFile(process.argv[3]);\n");
  f.control.readOverride = () => readEnvelope(empty(), { hasMore: true, content: ['partial'] });
  let prepareCalls = 0;
  f.tools[METHODS.materialize] = async args => {
    prepareCalls++;
    assert.deepEqual(args.items, [{ file_id: 'file_synthetic_version_0', file_name: fileName, library_file_id: fileId }]);
    assert.ok(isAbsolute(args.destination.directory));
    return { structuredContent: { result: { transfers: [{ library_file_id: fileId, file_id: 'file_synthetic_version_0', version_id: '0',
      download_url: 'https://synthetic.invalid/not-contacted', headers: { synthetic: 'preserve' },
      fixtureContents: JSON.stringify(empty()), fixtureLog: log, fixtureMarker: 'complete-object' }] } } };
  };
  const provider = createLibraryLedgerProvider({ ...f.options(), transferHelperPath: helper, pythonExecutable: process.execPath });
  const result = await provider.readLedger(binding());
  assert.equal(result.storeVersion, 0);
  assert.deepEqual(result.state, empty());
  assert.equal(prepareCalls, 1);
  assert.equal(JSON.parse(await readFile(log, 'utf8')).fixtureMarker, 'complete-object');
  assert.equal((await readdir(f.directory)).some(name => name.startsWith('personal-ledger-read-')), false);
  assert.equal(f.control.writes.length, 0);
});

test('incomplete read without a pinned helper contract stops before any write', async t => {
  const f = await fixture(t);
  f.control.readOverride = () => readEnvelope(empty(), { hasMore: true });
  const result = await executePersonalEffects(request(), trusted(), f.provider);
  assert.equal(result.code, 'library_pinned_materialization_required');
  assert.deepEqual(result.receipts, []);
  assert.equal(f.control.writes.length, 0);
});
