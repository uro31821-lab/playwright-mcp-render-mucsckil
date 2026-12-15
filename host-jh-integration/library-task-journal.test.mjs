import test from 'node:test';
import assert from 'node:assert/strict';
import { fingerprint } from '../host-goal-execution/model.mjs';
import { createJournaledTaskLibrary } from './library-task-journal.mjs';

function fixture() {
  const trustedScope = { ownerScope: 'synthetic-owner', threadId: 'synthetic-thread',
    taskId: 'synthetic-task', sourceRef: 'synthetic:current-request' };
  const event = { ...trustedScope, eventId: 'synthetic-progress', expectedRevision: 2,
    type: 'CHECKPOINT', at: '2030-01-01T00:00:00Z', payload: { currentStep: 'Source checked' } };
  const { expectedRevision, ...identity } = event;
  let record = { fileId: 'synthetic-run-record', version: 0, state: { schema: 'jh.library-goal-record.v1',
    ...trustedScope, taskBinding: trustedScope, lease: null, run: null } };
  const taskFileId = 'synthetic-task-file', calls = [];
  let afterJournal = null;
  const library = {
    async read({ fileId }) {
      calls.push('read:' + fileId);
      if (fileId === record.fileId) return structuredClone(record);
      throw new Error('unused task read');
    },
    async replace(args) {
      calls.push('replace:' + args.fileId);
      if (args.fileId === record.fileId) {
        assert.equal(args.expectedVersion, record.version);
        record = { ...record, version: record.version + 1, state: structuredClone(args.state) };
        if (afterJournal) await afterJournal();
        return {};
      }
      assert.equal(record.state.taskWriteAttempts.length, 1);
      assert.deepEqual(record.state.taskWriteAttempts[0].event, event);
      return {};
    }
  };
  const args = { fileId: taskFileId, expectedVersion: 7, state: { ownerScope: trustedScope.ownerScope,
    revision: 3, receipts: { [event.eventId]: { ...trustedScope, fingerprint: fingerprint(identity) } } } };
  const prepared = { event, base: { fileId: taskFileId, version: 7, revision: 2 } };
  return { args, prepared, calls, record: () => record,
    mutate: fn => { record = fn(record); }, afterJournal: fn => { afterJournal = fn; },
    make: () => createJournaledTaskLibrary({ library, trustedScope, taskFileId, recordFileId: record.fileId }) };
}

test('native version zero intent is saved and read back before the original Tasks mutation', async () => {
  const f = fixture(), journal = await f.make();
  journal.prepare(f.prepared); await journal.library.replace(f.args);
  const index = f.calls.indexOf('replace:synthetic-task-file');
  assert.ok(index > f.calls.indexOf('replace:synthetic-run-record'));
  assert.equal(f.calls[index - 1], 'read:synthetic-run-record');
});

test('restarted host restores original uncertain intent and cannot dispatch it again', async () => {
  const f = fixture(), first = await f.make(); first.prepare(f.prepared);
  await first.library.replace(f.args);
  const second = await f.make();
  assert.equal(second.priorAttempts[0].eventId, f.prepared.event.eventId);
  second.prepare(f.prepared);
  await assert.rejects(second.library.replace(f.args), { code: 'LIBRARY_TASK_PRIOR_OUTCOME_UNKNOWN' });
  assert.equal(f.calls.filter(call => call === 'replace:synthetic-task-file').length, 1);
});

test('busy goal and absent prepared event never mutate the Tasks file', async () => {
  const f = fixture(), journal = await f.make();
  await assert.rejects(journal.library.replace(f.args), { code: 'TASK_JOURNAL_PREPARED_EVENT_REQUIRED' });
  journal.prepare(f.prepared);
  f.mutate(row => ({ ...row, state: { ...row.state, lease: { token: 'another-worker' } } }));
  await assert.rejects(journal.library.replace(f.args), { code: 'TASK_JOURNAL_GOAL_BUSY' });
  assert.equal(f.calls.filter(call => call.startsWith('replace:')).length, 0);
});

test('lost intent acknowledgement is resolved from original content before one dispatch', async () => {
  const f = fixture(), journal = await f.make(); journal.prepare(f.prepared);
  f.afterJournal(() => { throw new Error('response lost'); });
  await journal.library.replace(f.args);
  await assert.rejects(journal.library.replace(f.args), { code: 'TASK_JOURNAL_OUTCOME_INSPECTION_REQUIRED' });
  assert.equal(f.calls.filter(call => call === 'replace:synthetic-task-file').length, 1);
});

test('changed intent readback blocks the original Tasks write', async () => {
  const f = fixture(), journal = await f.make(); journal.prepare(f.prepared);
  f.afterJournal(() => f.mutate(row => ({ ...row, state: { ...row.state, taskWriteAttempts: [] } })));
  await assert.rejects(journal.library.replace(f.args), { code: 'TASK_JOURNAL_READBACK_MISMATCH' });
  assert.equal(f.calls.filter(call => call === 'replace:synthetic-task-file').length, 0);
});
