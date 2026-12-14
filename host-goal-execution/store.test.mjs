import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { InMemoryRunStore, FileRunStore } from './store.mjs';

function run() { return { goal: { ownerScope: 'owner-a', goalId: 'goal-a' }, revision: 0, tasks: {} }; }
for (const kind of ['memory', 'file']) {
  test(`${kind} store preserves owner isolation and rejects stale revisions`, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'jh-goal-store-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const store = kind === 'file' ? new FileRunStore(directory) : new InMemoryRunStore();
    const original = run();
    await store.create(original);
    await assert.rejects(() => store.create(original), { code: 'GOAL_ALREADY_EXISTS' });
    await assert.rejects(() => store.load('owner-b', 'goal-a'), { code: 'GOAL_NOT_FOUND' });
    await store.save({ ...original, revision: 1 }, 0);
    await assert.rejects(() => store.save({ ...original, revision: 1 }, 0), { code: 'GOAL_REVISION_CONFLICT' });
    assert.equal((await store.load('owner-a', 'goal-a')).revision, 1);
    if (kind === 'file') assert.equal((await stat(store.path('owner-a', 'goal-a'))).mode & 0o777, 0o600);
  });
  test(`${kind} lease rejects concurrent execution and releases after failure`, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'jh-goal-lease-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const store = kind === 'file' ? new FileRunStore(directory) : new InMemoryRunStore();
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let ready;
    const started = new Promise(resolve => { ready = resolve; });
    const first = store.withLease('owner-a', 'goal-a', async () => { ready(); await gate; throw new Error('fixture failure'); });
    await started;
    await assert.rejects(() => store.withLease('owner-a', 'goal-a', () => {}), { code: 'GOAL_ALREADY_RUNNING' });
    release();
    await assert.rejects(first, /fixture failure/);
    assert.equal(await store.withLease('owner-a', 'goal-a', () => 42), 42);
  });
  test(`${kind} compare-and-swap accepts only one concurrent writer`, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'jh-goal-cas-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const store = kind === 'file' ? new FileRunStore(directory) : new InMemoryRunStore();
    await store.create(run());
    const results = await Promise.allSettled([
      store.save({ ...run(), revision: 1, marker: 'first' }, 0),
      store.save({ ...run(), revision: 1, marker: 'second' }, 0)
    ]);
    assert.equal(results.filter(item => item.status === 'fulfilled').length, 1);
    assert.equal(results.find(item => item.status === 'rejected').reason.code, 'GOAL_REVISION_CONFLICT');
  });
}

test('file store reclaims a confirmed dead local process lease and preserves its pending state', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'jh-goal-crash-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const moduleUrl = pathToFileURL(new URL('./store.mjs', import.meta.url).pathname).href;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e',
    `import {FileRunStore} from ${JSON.stringify(moduleUrl)};\n` +
    `const store=new FileRunStore(${JSON.stringify(directory)});\n` +
    `await store.create(${JSON.stringify(run())});\n` +
    `await store.withLease('owner-a','goal-a',()=>process.exit(42));`], { encoding: 'utf8' });
  assert.equal(child.status, 42, child.stderr);
  const store = new FileRunStore(directory);
  assert.equal(await store.withLease('owner-a', 'goal-a', async () => (await store.load('owner-a', 'goal-a')).revision), 0);
});

test('file store never guesses ownership of malformed or foreign leases', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'jh-goal-foreign-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new FileRunStore(directory);
  await store.create(run());
  const path = `${store.path('owner-a', 'goal-a')}.lock`;
  await writeFile(path, '{broken');
  await assert.rejects(() => store.withLease('owner-a', 'goal-a', () => 1), { code: 'GOAL_ALREADY_RUNNING' });
  await writeFile(path, JSON.stringify({ pid: 2147483646, host: 'different-host', token: 'foreign' }));
  await assert.rejects(() => store.withLease('owner-a', 'goal-a', () => 1), { code: 'GOAL_ALREADY_RUNNING' });
});
