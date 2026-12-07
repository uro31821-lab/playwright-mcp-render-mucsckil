import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const windows = process.platform === 'win32';
const localModule = new URL('./local.mjs', import.meta.url).href;
const origin = 'https://station-native.example.test';
const marker = 'Synthetic setup receipt / 한글 복구 확인';
const childSource = `
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {credential, localSettings, openSetupJournal} from ${JSON.stringify(localModule)};
const sha = value => createHash('sha256').update(value).digest('hex');
const deny = (action, expected) => {
  try { action(); } catch (error) {
    if (error.message === expected) return expected;
    throw Error('unexpected_native_rejection');
  }
  throw Error('native_binding_was_not_enforced');
};
try {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const settings = localSettings(input.file);
  const token = credential(settings, input.operation === 'create');
  const journal = openSetupJournal(settings, token);
  try {
    if (input.operation === 'create') {
      journal.save({version: 1, enrollment: {requestId: 'a'.repeat(64), expiresAt: 1900000600000, pollIntervalMs: 1500}});
      // Windows rename must replace the previous encrypted journal atomically.
      journal.save({version: 1, enrollment: {requestId: 'a'.repeat(64), expiresAt: 1900000600000, pollIntervalMs: 1500},
        verification: {requestId: 'native-setup-verification-001', jobId: '8152bf42-a4cc-4a99-afc7-7ec268a7b3ea',
          note: input.marker}});
    }
    const record = journal.read();
    if (record.verification?.note !== input.marker) throw Error('native_journal_recovery_failed');
    const stored = readFileSync(join(settings.dir, 'credential.local'));
    if (stored.includes(Buffer.from(token)) || stored.includes(Buffer.from(settings.stationOrigin)))
      throw Error('native_credential_plaintext_detected');
    const denied = [];
    if (input.operation === 'bindings') {
      denied.push(deny(() => credential({...settings, stationOrigin: 'https://different.example.test'}), 'credential_origin_mismatch'));
      for (const changed of [
        {...settings, stationOrigin: 'https://different.example.test'},
        {...settings, worker: {...settings.worker, workerId: 'cc804ea9-c92b-4d05-841d-34d47871a360'}}
      ]) {
        const other = openSetupJournal(changed, token);
        try { denied.push(deny(() => other.read(), 'setup_state_unavailable')); } finally { other.close(); }
      }
      const other = openSetupJournal(settings, 'Z'.repeat(43));
      try { denied.push(deny(() => other.read(), 'setup_state_unavailable')); } finally { other.close(); }
      if (sha(JSON.stringify(journal.read())) !== sha(JSON.stringify(record))) throw Error('native_journal_was_changed');
    }
    console.log(JSON.stringify({workerId: settings.worker.workerId, tokenDigest: sha(token),
      credentialFileDigest: sha(stored), journalDigest: sha(JSON.stringify(record)), denied}));
  } finally { journal.close(); }
} catch (error) {
  // These are fixed local codes. Never return the DPAPI plaintext or raw object.
  console.error(error.message);
  process.exitCode = 1;
}
`;

test('Windows DPAPI and setup journal survive actual process restart in Korean and space paths',
  {skip: !windows, timeout: 60000}, t => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'JH 한글 native setup ')));
    t.after(() => rmSync(dir, {recursive: true, force: true}));
    const file = join(dir, '병원 연결 설정.json');
    writeFileSync(file, '\ufeff' + JSON.stringify({stationOrigin: origin, stateDirectory: dir}), 'utf8');
    function run(operation) {
      const result = spawnSync(process.execPath, ['--input-type=module', '-e', childSource], {
        input: JSON.stringify({operation, file, marker}), encoding: 'utf8', windowsHide: true,
        timeout: 20000, maxBuffer: 16384,
      });
      assert.equal(result.error, undefined, 'child process must start without an alternate shell or policy override');
      assert.equal(result.status, 0, result.stderr || 'Windows DPAPI child process failed');
      return JSON.parse(result.stdout.trim());
    }
    const created = run('create'), recovered = run('read'), denied = run('bindings'), repeated = run('create');
    for (const later of [recovered, denied, repeated]) {
      assert.equal(later.workerId, created.workerId);
      assert.equal(later.tokenDigest, created.tokenDigest);
      assert.equal(later.credentialFileDigest, created.credentialFileDigest);
      assert.equal(later.journalDigest, created.journalDigest);
    }
    assert.deepEqual(denied.denied, ['credential_origin_mismatch', 'setup_state_unavailable', 'setup_state_unavailable', 'setup_state_unavailable']);
    const encrypted = readFileSync(join(dir, 'station-web-worker', 'setup.local'));
    assert.equal(encrypted.includes(Buffer.from(marker)), false);
    assert.equal(encrypted.includes(Buffer.from('a'.repeat(64))), false);
  });
