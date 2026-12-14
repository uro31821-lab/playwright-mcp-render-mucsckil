import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeEvidence, resolveCurrentFact, resolvePreference, projectCompletion } from './evidence.mjs';

const fact = (id, value, extra = {}) => ({
  id, value, status: 'confirmed', sourceKind: 'user', sourceRef: `fixture:${id}`, ...extra,
});

test('a newly received old statement does not replace a newer reporting period', () => {
  const current = resolveCurrentFact([
    fact('new-period', 18, { asOf: '2031-02-10', receivedAt: '2031-02-11' }),
    fact('late-upload', 25, { asOf: '2031-02-01', receivedAt: '2031-02-20' }),
  ]);
  assert.equal(current.value, 18);
  assert.equal(current.asOf, '2031-02-10');
  assert.equal(current.occurredAt, null);
});

test('document receipt date never supplies a missing transaction or measurement date', () => {
  const result = resolveCurrentFact([fact('document', 'closed', { receivedAt: '2031-02-20T09:00:00+09:00' })]);
  assert.equal(result.status, 'confirmed');
  assert.equal(result.value, 'closed');
  assert.equal(result.asOf, null);
  assert.equal(result.occurredAt, null);
  assert.equal(result.receivedAt, '2031-02-20T09:00:00+09:00');
});

test('memory, extraction, and missing provenance do not become current verified facts', () => {
  for (const record of [
    fact('memory', 42, { sourceKind: 'memory' }),
    fact('ocr', 42, { sourceKind: 'extracted' }),
    fact('missing-source', 42, { sourceRef: null }),
    fact('missing-value', null),
  ]) {
    assert.equal(resolveCurrentFact([record]).status, 'unverified');
    assert.equal(resolveCurrentFact([record]).value, null);
  }
  assert.equal(normalizeEvidence(fact('zero', 0)).status, 'confirmed');
});

test('latest explicit preference uses instruction time, not the time of a later upload', () => {
  const result = resolvePreference([
    fact('old', 'choice-a', { explicit: true, issuedAt: '2031-01-01', receivedAt: '2031-04-01' }),
    fact('current', 'choice-b', { explicit: true, issuedAt: '2031-03-01' }),
    fact('suggestion', 'choice-c', { explicit: false, issuedAt: '2031-04-02' }),
  ]);
  assert.equal(result.value, 'choice-b');
});

test('current-only scope excludes old values and their metadata before validation', () => {
  const result = resolveCurrentFact([
    fact('current', 7),
    fact('old-private', 'hidden-private-value', { asOf: 'invalid-date' }),
  ], { sourceScope: { mode: 'current_only', sourceRefs: ['fixture:current'] } });
  assert.equal(result.value, 7);
  assert.doesNotMatch(JSON.stringify(result), /hidden-private|old-private/);
  const empty = resolveCurrentFact([fact('current', 7)], { sourceScope: { mode: 'current_only', sourceRefs: [] } });
  assert.equal(empty.value, null);
  assert.deepEqual(empty.sourceRefs, []);
});

test('same-period conflicts stay unresolved and only material conflicts ask for clarification', () => {
  const input = [fact('a', 10, { asOf: '2031-02-01' }), fact('b', 20, { asOf: '2031-02-01' })];
  const result = resolveCurrentFact(input);
  assert.equal(result.reason, 'CONFLICT');
  assert.equal(result.value, null);
  assert.equal(result.requiresClarification, true);
  assert.equal(resolveCurrentFact(input, { decisionRelevant: false }).requiresClarification, false);
});

test('undated contrary statements need explicit replacement, which does not invent dates', () => {
  const old = fact('old-state', 'open', { asOf: '2031-02-01' });
  const later = fact('new-state', 'closed', { receivedAt: '2031-02-20' });
  assert.equal(resolveCurrentFact([old, later]).reason, 'UNDATED_CONFLICT');
  const resolved = resolveCurrentFact([old, { ...later, supersedes: ['old-state'] }]);
  assert.equal(resolved.value, 'closed');
  assert.equal(resolved.asOf, null);
  assert.equal(resolved.occurredAt, null);
});

test('day precision overlaps same-day instants in Korea rather than inventing midnight ordering', () => {
  const input = [
    fact('day', 1, { asOf: '2031-02-01' }),
    fact('instant', 2, { asOf: '2031-02-01T01:00:00+09:00' }),
  ];
  assert.equal(resolveCurrentFact(input).reason, 'CONFLICT');
  assert.equal(resolveCurrentFact([...input, fact('next-day', 3, { asOf: '2031-02-02' })]).value, 3);
});

test('cyclic replacements and reused IDs with changed facts cannot silently choose a value', () => {
  assert.equal(resolveCurrentFact([
    fact('a', 1, { supersedes: ['b'] }), fact('b', 2, { supersedes: ['a'] }),
  ]).reason, 'SUPERSESSION_CYCLE');
  assert.equal(resolveCurrentFact([fact('same', 1), fact('same', 2)]).reason, 'ID_COLLISION');
  const duplicate = resolveCurrentFact([
    fact('same', 1, { receivedAt: '2031-02-01' }), fact('same', 1, { receivedAt: '2031-02-02' }),
  ]);
  assert.equal(duplicate.value, 1);
  assert.deepEqual(duplicate.evidenceIds, ['same']);
});

test('estimates retain their assumptions and unsupported or malformed dates are rejected', () => {
  const estimate = fact('estimate', 100, { status: 'estimated', sourceKind: 'computed', assumptions: ['Fixture assumption'] });
  assert.equal(resolveCurrentFact([estimate]).status, 'estimated');
  assert.deepEqual(resolveCurrentFact([estimate]).assumptions, ['Fixture assumption']);
  assert.equal(resolveCurrentFact([{ ...estimate, assumptions: [] }]).status, 'unverified');
  assert.throws(() => normalizeEvidence(fact('date', 1, { asOf: '2031-02-30' })), /invalid date/);
  assert.throws(() => normalizeEvidence(fact('date', 1, { receivedAt: '2031-02-01T09:00:00' })), /timezone-qualified/);
});

const receipt = (id, stage, extra = {}) => ({
  id, stage, taskId: 'fixture-task', targetId: 'fixture-revision', outcome: 'success',
  evidenceRef: `fixture-proof:${id}`, sourceRef: `fixture:${id}`, sourceKind: 'verified', status: 'confirmed',
  observedAt: '2031-02-01T09:00:00+09:00', ...extra,
});
const bound = { taskId: 'fixture-task', targetId: 'fixture-revision' };

test('completion stages are independently proved and bound to the task and revision', () => {
  const input = [receipt('saved', 'saved'), receipt('other-runtime', 'runtime_verified', { targetId: 'old-revision' }),
    receipt('test', 'tests_passed')];
  const result = projectCompletion(input, bound);
  assert.deepEqual(result.completedStages, ['saved']);
  assert.deepEqual(result.stages.saved.evidenceRefs, ['fixture-proof:saved']);
  assert.equal(result.stages.applied.complete, false);
  assert.equal(result.stages.runtime_verified.complete, false);
  assert.deepEqual(projectCompletion(input).completedStages, []);
});

test('success strings without a proof or receipt identity do not establish completion', () => {
  for (const incomplete of [
    receipt('save', 'saved', { evidenceRef: null }),
    receipt('save', 'saved', { id: null }),
    receipt('save', 'saved', { sourceRef: null }),
    receipt('save', 'saved', { sourceKind: 'memory' }),
  ]) assert.equal(projectCompletion([incomplete], bound).stages.saved.complete, false);
});

test('a later failed or uncertain receipt does not reuse an earlier successful outcome', () => {
  for (const outcome of ['failed', 'unknown']) {
    const result = projectCompletion([
      receipt('success', 'saved'),
      receipt('later', 'saved', { outcome, observedAt: '2031-02-02T09:00:00+09:00' }),
    ], bound);
    assert.equal(result.stages.saved.complete, false);
  }
  const result = projectCompletion([receipt('private', 'saved')], {
    ...bound, sourceScope: { mode: 'current_only', sourceRefs: [] },
  });
  assert.deepEqual(result.completedStages, []);
  assert.doesNotMatch(JSON.stringify(result), /fixture-proof:private/);
});
