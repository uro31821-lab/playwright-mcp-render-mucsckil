import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertReviewedSource } from './reviewed-source-audit.mjs';

// All commits, refs, and dirty files belong to disposable synthetic repositories.
// These tests neither fetch nor modify this project's real Git history or source.
const BASE_REF = 'refs/remotes/origin/jh-fix3-secure-server';
const ORIGINAL = 'export const protectedValue = 1;\n';

function fixture(t) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'jh-reviewed-source-audit-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_COUNT: '0', GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: 'Synthetic source audit', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Synthetic source audit', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' };
  const git = (...args) => execFileSync('git', ['-c', 'commit.gpgSign=false',
    '-c', 'core.hooksPath=/dev/null', ...args],
  { cwd, env, encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (file, contents) => {
    const full = path.join(cwd, file);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, contents);
  };
  const commit = message => {
    git('add', '--all');
    git('commit', '--quiet', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  git('init', '--quiet', '--initial-branch=fixture-main');
  git('config', 'core.fileMode', 'true');
  git('config', 'core.autocrlf', 'false');
  git('config', 'core.excludesFile', '/dev/null');
  git('config', 'core.fsmonitor', 'false');
  write('.gitignore', 'node_modules/\n');
  write('protected/runtime.mjs', ORIGINAL);
  write('protected/nested/policy.json', '{"trusted":true}\n');
  write('protected/allowed-overlay/note.txt', 'Synthetic excluded overlay baseline.\n');
  write('notes.md', '# Synthetic source review fixture\n');
  const baseline = commit('Synthetic reviewed baseline');
  git('update-ref', BASE_REF, baseline);
  const audit = options => assertReviewedSource({ cwd, baseline, paths: ['protected'], ...options });
  return { cwd, git, write, commit, baseline, audit };
}

async function rejects(f, code, options) {
  await assert.rejects(async () => f.audit(options), new RegExp(code));
}

test('reviewed bytes survive harmless documentation commits and a merge whose base ref later equals HEAD', async t => {
  const f = fixture(t);
  const unchanged = await f.audit();
  assert.equal(unchanged.baseline, f.baseline);
  assert.equal(unchanged.base, f.baseline);
  assert.equal(unchanged.head, f.baseline);
  assert.ok(Object.hasOwn(unchanged, 'protectedPaths'));

  f.write('notes.md', '# A harmless reviewed documentation update\n');
  const base = f.commit('Synthetic documentation advances main');
  f.git('update-ref', BASE_REF, base);
  f.git('checkout', '--quiet', '-b', 'docs-feature');
  f.write('docs/follow-up.md', 'Synthetic follow-up documentation only.\n');
  f.commit('Synthetic docs feature');
  f.git('checkout', '--quiet', 'fixture-main');
  f.git('merge', '--quiet', '--no-ff', '--no-edit', 'docs-feature');
  const head = f.git('rev-parse', 'HEAD');
  assert.equal(f.git('show', '-s', '--format=%P', 'HEAD').split(' ').length, 2);
  const beforeMergeRefUpdate = await f.audit();
  assert.equal(beforeMergeRefUpdate.base, base);
  assert.equal(beforeMergeRefUpdate.head, head);
  f.git('update-ref', BASE_REF, head);
  const afterMerge = await f.audit();
  assert.equal(afterMerge.base, head);
  assert.equal(afterMerge.head, head);
  assert.equal(readFileSync(path.join(f.cwd, 'protected/runtime.mjs'), 'utf8'), ORIGINAL);
});

test('a protected source change already present in the base is rejected', async t => {
  const f = fixture(t);
  f.write('protected/runtime.mjs', 'export const protectedValue = 2;\n');
  const changedBase = f.commit('Synthetic changed base');
  f.git('update-ref', BASE_REF, changedBase);
  await rejects(f, 'BASE_PROTECTED_SOURCE_CHANGED');
});

test('a changed base is rejected even when HEAD restores the exact reviewed bytes', async t => {
  const f = fixture(t);
  f.write('protected/runtime.mjs', 'export const protectedValue = 2;\n');
  const changedBase = f.commit('Synthetic changed base before restoration');
  f.git('update-ref', BASE_REF, changedBase);
  f.write('protected/runtime.mjs', ORIGINAL);
  f.commit('Synthetic HEAD restores reviewed bytes');
  assert.equal(f.git('diff', '--raw', f.baseline, 'HEAD', '--', 'protected'), '');
  await rejects(f, 'BASE_PROTECTED_SOURCE_CHANGED');
});

test('a protected content change introduced only by HEAD is rejected', async t => {
  const f = fixture(t);
  f.write('protected/nested/policy.json', '{"trusted":false}\n');
  f.commit('Synthetic candidate changes protected policy');
  await rejects(f, 'HEAD_PROTECTED_SOURCE_CHANGED');
});

test('unstaged and staged protected worktree changes are rejected without a new commit', async t => {
  const f = fixture(t);
  f.write('protected/runtime.mjs', 'export const protectedValue = 3;\n');
  await rejects(f, 'WORKTREE_PROTECTED_SOURCE_CHANGED');
  f.git('add', '--', 'protected/runtime.mjs');
  await rejects(f, 'WORKTREE_PROTECTED_SOURCE_CHANGED');
});

test('a committed addition under a protected directory is rejected', async t => {
  const f = fixture(t);
  f.write('protected/new-policy.mjs', 'export const syntheticAddition = true;\n');
  f.commit('Synthetic protected file addition');
  await rejects(f, 'HEAD_PROTECTED_SOURCE_CHANGED');
});

test('a committed deletion under a protected directory is rejected', async t => {
  const f = fixture(t);
  f.git('rm', '--quiet', '--', 'protected/runtime.mjs');
  f.commit('Synthetic protected file deletion');
  await rejects(f, 'HEAD_PROTECTED_SOURCE_CHANGED');
});

test('a protected rename with identical content is still rejected', async t => {
  const f = fixture(t);
  f.git('mv', '--', 'protected/runtime.mjs', 'protected/renamed-runtime.mjs');
  f.commit('Synthetic protected rename');
  assert.equal(readFileSync(path.join(f.cwd, 'protected/renamed-runtime.mjs'), 'utf8'), ORIGINAL);
  await rejects(f, 'HEAD_PROTECTED_SOURCE_CHANGED');
});

test('an executable mode change is rejected even when the source bytes are identical', async t => {
  const f = fixture(t);
  chmodSync(path.join(f.cwd, 'protected/runtime.mjs'), 0o755);
  await rejects(f, 'WORKTREE_PROTECTED_SOURCE_CHANGED');
  f.commit('Synthetic protected executable mode change');
  assert.equal(readFileSync(path.join(f.cwd, 'protected/runtime.mjs'), 'utf8'), ORIGINAL);
  await rejects(f, 'HEAD_PROTECTED_SOURCE_CHANGED');
});

test('ignored dependency files and unrelated untracked files are allowed, but protected untracked source is rejected', async t => {
  const f = fixture(t);
  f.write('protected/node_modules/synthetic-package/index.js', '// Synthetic ignored dependency.\n');
  f.write('outside/untracked-note.txt', 'Synthetic nonprotected note.\n');
  await f.audit();
  f.write('protected/untracked-source.mjs', 'export const syntheticUntracked = true;\n');
  await rejects(f, 'UNTRACKED_PROTECTED_SOURCE');
});

test('unrelated histories, a diverged base, and missing refs are rejected', async t => {
  const baseUnrelated = fixture(t);
  baseUnrelated.git('checkout', '--quiet', '--orphan', 'unrelated-base');
  const orphanBase = baseUnrelated.commit('Synthetic independent base history');
  baseUnrelated.git('checkout', '--quiet', 'fixture-main');
  baseUnrelated.git('update-ref', BASE_REF, orphanBase);
  await rejects(baseUnrelated, 'BASELINE_NOT_ANCESTOR_OF_BASE');

  const headUnrelated = fixture(t);
  headUnrelated.git('checkout', '--quiet', '--orphan', 'unrelated-head');
  headUnrelated.commit('Synthetic independent HEAD history');
  await rejects(headUnrelated, 'BASELINE_NOT_ANCESTOR_OF_HEAD');

  const diverged = fixture(t);
  diverged.write('docs/base.md', 'Synthetic main-side documentation.\n');
  const base = diverged.commit('Synthetic main branch');
  diverged.git('update-ref', BASE_REF, base);
  diverged.git('checkout', '--quiet', '-b', 'diverged-head', diverged.baseline);
  diverged.write('docs/head.md', 'Synthetic separate head documentation.\n');
  diverged.commit('Synthetic diverged candidate');
  await rejects(diverged, 'BASE_NOT_ANCESTOR_OF_HEAD');

  const missing = fixture(t);
  for (const options of [{ baseRef: 'refs/heads/synthetic-missing-base' },
    { headRef: 'refs/heads/synthetic-missing-head' }, { baseline: '0'.repeat(40) }]) {
    await assert.rejects(async () => missing.audit(options));
  }
});

test('explicit Git pathspec exclusions remain narrow and do not exclude neighboring protected source', async t => {
  const f = fixture(t);
  const options = { paths: ['protected', ':(exclude)protected/allowed-overlay'] };
  f.write('protected/allowed-overlay/note.txt', 'Synthetic permitted overlay change.\n');
  f.write('outside/tracked.txt', 'Synthetic unrelated tracked file.\n');
  f.commit('Synthetic explicitly excluded overlay and unrelated file');
  f.write('protected/allowed-overlay/untracked.txt', 'Synthetic permitted excluded file.\n');
  await f.audit(options);
  f.write('protected/nested/policy.json', '{"trusted":false}\n');
  await rejects(f, 'WORKTREE_PROTECTED_SOURCE_CHANGED', options);
});

test('the exact reviewed capacity transition still rejects later source, origin, shape and excluded-verify mutations', async t => {
  const baseline = '5e10a78ab82e8f68f15b94dabdf0531442de31c5';
  const capacityHead = 'ee21f54cda54ceb431df9b3964bba6afefaa0ab8';
  const splitHead = '52d40e1e742960b2aa812de6a1828493040dbc61';
  const voiceHead = '3477dcce459cb841293220be0d4e6454d4849fcf';
  const historyBase = 'fc8fc085309d38f008e7e21902d4ddd2116e4609';
  const reviewed = 'c694dffd2dacbf56beec84fda03d3a1cc10da7b9';
  const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
  const sourceRoot = execFileSync('git', ['rev-parse', '--show-toplevel'],
    { cwd: moduleDirectory, encoding: 'utf8' }).trim();
  const cwd = mkdtempSync(path.join(tmpdir(), 'jh-capacity-source-audit-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_COUNT: '0', GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: 'Synthetic capacity audit', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Synthetic capacity audit', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' };
  // Objects are read from the already fetched public review. Every checkout,
  // mutation, commit and ref update below belongs only to this disposable clone.
  execFileSync('git', ['clone', '--quiet', '--shared', '--no-checkout', '--', sourceRoot, cwd],
    { env, encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] });
  const git = (...args) => execFileSync('git', ['-c', 'commit.gpgSign=false',
    '-c', 'core.hooksPath=/dev/null', ...args],
    { cwd, env, encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('config', 'core.fileMode', 'true');
  git('config', 'core.autocrlf', 'false');
  git('config', 'core.excludesFile', '/dev/null');
  git('config', 'core.fsmonitor', 'false');
  git('checkout', '--quiet', '--detach', reviewed);
  const learning = 'jh-server/owner-setup/operational-learning/';
  const engine = learning + 'engine.mjs';
  const verify = learning + 'verify.mjs';
  const extra = learning + 'synthetic-unreviewed-source.mjs';
  const originalEngine = readFileSync(path.join(cwd, engine), 'utf8');
  const originalVerify = readFileSync(path.join(cwd, verify), 'utf8');
  const write = (file, text) => writeFileSync(path.join(cwd, file), text);
  const commit = (file, message) => {
    git('add', '--', file);
    git('commit', '--quiet', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  const restore = () => {
    git('reset', '--hard', reviewed);
    rmSync(path.join(cwd, extra), { force: true });
    git('update-ref', BASE_REF, baseline);
  };
  const childEnv = { ...env };
  // This is an independent subprocess runner, not another file in the parent's
  // node:test worker. Keep its assertions active instead of inheriting nesting.
  delete childEnv.NODE_TEST_CONTEXT;
  const run = pattern => spawnSync(process.execPath, ['--test', '--test-reporter=spec',
    '--test-name-pattern=' + pattern, path.join(moduleDirectory, 'mobile-web-current-main-compat.test.mjs')],
    { cwd, env: childEnv, encoding: 'utf8', timeout: 30000, maxBuffer: 4 * 1024 * 1024 });
  const check = (pattern, code) => {
    const result = run(pattern);
    if (result.error) throw result.error;
    const output = result.stdout + result.stderr;
    if (code) {
      assert.equal(result.status, 1, output.slice(-3000));
      assert.match(output, new RegExp(code));
    } else assert.equal(result.status, 0, output.slice(-3000));
    assert.match(output, code ? /\bfail 1\b/ : /\bpass 1\b/,
      'The selected subprocess assertion must actually run');
  };
  const provenance = '^reviewed provenance remains fixed';
  const capacity = '^reviewed capacity repair is exactly fourteen';
  const history = '^reviewed history preservation is exactly eleven';
  const federation = learning + 'host-memory-federation.js';

  await t.test('history pins accept the exact predecessor and reject earlier unmerged snapshots', () => {
    restore();
    check(history, 'HISTORY_REVIEW_NOT_ANCESTOR_OF_BASE');
    git('update-ref', BASE_REF, historyBase);
    check(provenance); check(capacity); check(history);
    git('update-ref', BASE_REF, reviewed);
    check(history);
  });
  await t.test('a partial origin revert cannot hide behind a restored federation file in HEAD', () => {
    restore();
    const original = readFileSync(path.join(cwd, federation), 'utf8');
    git('checkout', historyBase, '--', federation);
    const mixed = commit(federation, 'Synthetic partial history rollback');
    git('update-ref', BASE_REF, mixed);
    write(federation, original); commit(federation, 'Synthetic restore after partial rollback');
    check(history, 'HISTORY_BASE_BLOB_CHANGED_host-memory-federation.js');
  });
  await t.test('working federation edits and executable-bit changes both fail', () => {
    restore(); git('update-ref', BASE_REF, historyBase);
    const file = path.join(cwd, federation);
    const bytes = readFileSync(file, 'utf8');
    write(federation, bytes + '\n// Synthetic unreviewed working bytes.\n');
    check(history, 'HISTORY_WORKTREE_BYTES_CHANGED_host-memory-federation.js');
    write(federation, bytes); chmodSync(file, 0o755);
    check(history, 'HISTORY_WORKTREE_SHAPE_CHANGED');
  });
  await t.test('committed reversion of only the federation test is rejected', () => {
    restore(); git('update-ref', BASE_REF, historyBase);
    const target = learning + 'host-memory-federation.test.mjs';
    git('checkout', historyBase, '--', target);
    commit(target, 'Synthetic rollback of one history test');
    check(history, 'HISTORY_HEAD_BLOB_CHANGED_host-memory-federation.test.mjs');
  });

  await t.test('the fixed transition passes before merge and after the reviewed source reaches origin', () => {
    restore();
    check(provenance); check(capacity);
    git('update-ref', BASE_REF, reviewed);
    check(provenance); check(capacity);
  });
  await t.test('the earlier capacity snapshot and mobile ancestry remain exact', () => {
    restore();
    assert.equal(git('merge-base',capacityHead,splitHead),capacityHead);
    assert.equal(git('merge-base',splitHead,reviewed),splitHead);
    assert.equal(git('merge-base',capacityHead,reviewed),capacityHead);
    assert.equal(git('merge-base',voiceHead,historyBase),voiceHead);
    assert.equal(git('rev-parse',reviewed+'^'),historyBase);
    assert.equal(git('diff','--name-only',capacityHead,voiceHead,'--',learning),'');
    assert.equal(git('diff','--name-only',voiceHead,historyBase,'--',learning),'');
    git('update-ref',BASE_REF,capacityHead);
    check(provenance); check(capacity);
  });
  await t.test('an unreviewed mobile change still fails after the isolated release', () => {
    restore();
    const target='jh-server/owner-setup/jh168-mobile-unification/stage61-mobile-runtime-patch.mjs';
    write(target,readFileSync(path.join(cwd,target),'utf8')+'\n// synthetic drift\n');
    commit(target,'Synthetic mobile drift');
    check(provenance,'HEAD_REVIEWED_TRANSITION_BLOB_CHANGED');
  });
  await t.test('a later committed learning-core edit is rejected', () => {
    restore(); write(engine, originalEngine + '\n// Synthetic unreviewed core edit.\n');
    commit(engine, 'Synthetic later capacity-core mutation');
    check(provenance, 'HEAD_REVIEWED_TRANSITION_BLOB_CHANGED');
  });
  await t.test('an added protected file is rejected without expanding the pinned path set', () => {
    restore(); write(extra, 'export const syntheticUnreviewed = true;\n');
    commit(extra, 'Synthetic protected addition after capacity review');
    check(provenance, 'HEAD_HAS_UNREVIEWED_PROTECTED_SOURCE_AFTER_CANDIDATE');
  });
  await t.test('a changed protected origin cannot be hidden by restoring reviewed HEAD bytes', () => {
    restore(); write(engine, originalEngine + '\n// Synthetic changed origin.\n');
    const changedBase = commit(engine, 'Synthetic changed capacity base');
    git('update-ref', BASE_REF, changedBase);
    write(engine, originalEngine); commit(engine, 'Synthetic restoration only in HEAD');
    check(provenance, 'BASE_HAS_UNREVIEWED_PROTECTED_SOURCE_AFTER_TRANSITION');
  });
  await t.test('committed mode changes remain rejected even with identical core content', () => {
    restore(); chmodSync(path.join(cwd, engine), 0o755);
    commit(engine, 'Synthetic executable capacity core');
    check(provenance, 'HEAD_REVIEWED_TRANSITION_BLOB_CHANGED');
  });
  await t.test('a symlink cannot replace a reviewed core file', () => {
    restore(); rmSync(path.join(cwd, engine)); symlinkSync('store.mjs', path.join(cwd, engine));
    commit(engine, 'Synthetic core symlink replacement');
    check(provenance, 'HEAD_REVIEWED_TRANSITION_BLOB_CHANGED');
  });
  await t.test('untracked protected additions still fail', () => {
    restore(); write(extra, 'export const syntheticUntracked = true;\n');
    check(provenance, 'UNTRACKED_PROTECTED_SOURCE');
  });
  await t.test('verify.mjs stays exact despite its historical federation path exclusion', () => {
    restore(); write(verify, originalVerify + '\n// Synthetic unreviewed test entry.\n');
    commit(verify, 'Synthetic changed excluded verify entry');
    check(capacity, 'CAPACITY_HEAD_BLOB_CHANGED_verify.mjs');
  });
  await t.test('a changed verify origin cannot be hidden by restoring reviewed HEAD bytes', () => {
    restore(); write(verify, originalVerify + '\n// Synthetic changed verify origin.\n');
    const changedBase = commit(verify, 'Synthetic changed verify base');
    git('update-ref', BASE_REF, changedBase);
    write(verify, originalVerify); commit(verify, 'Synthetic verify restoration only in HEAD');
    check(capacity, 'CAPACITY_BASE_BLOB_CHANGED_verify.mjs');
  });
  await t.test('working verify content cannot diverge from the reviewed entry', () => {
    restore(); write(verify, originalVerify + '\n// Synthetic working edit.\n');
    check(capacity, 'CAPACITY_WORKTREE_BYTES_CHANGED_verify.mjs');
  });
  await t.test('working verify mode changes are rejected with identical content', () => {
    restore(); chmodSync(path.join(cwd, verify), 0o755);
    check(capacity, 'CAPACITY_WORKTREE_SHAPE_CHANGED');
  });
});
