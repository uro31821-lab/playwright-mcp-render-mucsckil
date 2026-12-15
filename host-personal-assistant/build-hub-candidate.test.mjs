import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, readFile, rm, symlink, writeFile, lstat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildHubCandidate} from './build-hub-candidate.mjs';

test('a copied source symlink cannot write through to the original or an external file', async () => {
  const area = await mkdtemp(join(tmpdir(), 'jh-candidate-symlink-'));
  try {
    const base = join(area, 'source'), output = join(area, 'candidate'), external = join(area, 'external.md');
    await mkdir(base); await writeFile(external, 'original content\n');
    await symlink(external, join(base, 'SKILL.md'));
    await assert.rejects(buildHubCandidate({baseSkillsRoot: base, outputSkillsRoot: output}), {code: 'PERSONAL_CANDIDATE_SOURCE_SYMLINK'});
    assert.equal(await readFile(external, 'utf8'), 'original content\n');
    await assert.rejects(lstat(output), {code: 'ENOENT'});
  } finally { await rm(area, {recursive: true, force: true}); }
});

test('candidate generation cannot overwrite its source or an existing output', async () => {
  const area = await mkdtemp(join(tmpdir(), 'jh-candidate-placement-'));
  try {
    const base = join(area, 'source'), output = join(area, 'candidate');
    await mkdir(base); await mkdir(output); await writeFile(join(output, 'keep.txt'), 'keep');
    await assert.rejects(buildHubCandidate({baseSkillsRoot: base, outputSkillsRoot: base}), {code: 'PERSONAL_CANDIDATE_MUST_BE_DETACHED'});
    await assert.rejects(buildHubCandidate({baseSkillsRoot: base, outputSkillsRoot: output}), {code: 'PERSONAL_CANDIDATE_ALREADY_EXISTS'});
    assert.equal(await readFile(join(output, 'keep.txt'), 'utf8'), 'keep');
  } finally { await rm(area, {recursive: true, force: true}); }
});

test('an output-parent alias to the source is rejected before mkdir creates anything', async () => {
  const area = await mkdtemp(join(tmpdir(), 'jh-candidate-parent-'));
  try {
    const base = join(area, 'source'), alias = join(area, 'source-alias');
    await mkdir(base); await symlink(base, alias);
    await assert.rejects(buildHubCandidate({baseSkillsRoot: base, outputSkillsRoot: join(alias, 'new-parent', 'candidate')}),
      {code: 'PERSONAL_CANDIDATE_MUST_BE_DETACHED'});
    await assert.rejects(lstat(join(base, 'new-parent')), {code: 'ENOENT'});
  } finally { await rm(area, {recursive: true, force: true}); }
});
