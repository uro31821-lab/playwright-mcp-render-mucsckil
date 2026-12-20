import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { createState, validateEvent, addLesson, propose, recallContexts } from './engine.mjs';
import { FileLearningStore } from './store.mjs';
import { createServerLearning } from './server-runtime.mjs';
import { registerLearningTools } from './mcp-tools.mjs';
import { taskView } from './host-observations.mjs';
import { hostMemoryContext, hostMemoryTaskView } from './host-memory-bridge.mjs';
import { proposalContext } from './proposal-context.mjs';
import { prepareReview } from './curation.mjs';
import { proposalDecisionView } from './decisions.mjs';
import { lessonView } from './lesson-view.mjs';
import { usageReview } from './rule-use-review.mjs';

// Synthetic histories only. No owner data, raw payload from an operating task,
// network, phone action, or copied real task/attempt identifiers are used here.
const NOW = '2026-11-01T13:30:00.000Z';
const EARLIER = '2026-11-01T13:00:00.000Z';
const BYTES_LIMIT = 25 * 1024 * 1024;
const OWNER = 'synthetic-capacity-owner';
const SERVER_CONTEXT = { platform: 'jh-mcp', version: 'server-learning-v1', environment: 'owner-service' };
const SERVER_SCOPE = { domain: 'development', operation: 'synthetic.capacity', engine: 'jh-server', context: SERVER_CONTEXT };
const HOST_QUERY = { domain: 'development', operation: 'synthetic.capacity_recovery' };
const digest = value => createHash('sha256').update(value).digest('hex');
const attemptKey = event => digest(JSON.stringify([event.taskId, event.attemptId]));

function history(attempts, events = attempts, { failures = false, dense = false } = {}) {
  assert.ok(Number.isInteger(attempts) && attempts > 0 && events >= attempts);
  const state = createState();
  state.revision = 6000;
  for (let index = 0; index < events; index++) {
    const group = index % attempts;
    const event = { ...structuredClone(SERVER_SCOPE),
      eventId: 'synthetic-capacity-event-' + index,
      taskId: 'synthetic-capacity-task-' + group,
      attemptId: 'synthetic-capacity-attempt-' + group,
      sequence: Math.floor(index / attempts) + 1, timestamp: EARLIER,
      outcome: failures && group < 2 ? 'failure_verified' : 'observed', source: 'host_verified',
      evidenceRefs: dense ? Array.from({ length: 64 }, (_, n) =>
        ('fixture:synthetic-capacity-' + index + '-' + n + '-').padEnd(240, 'x'))
        : ['fixture:synthetic-capacity-' + index],
      ...(failures && group < 2 ? { errorCode: 'SYNTHETIC_CAPACITY_REVIEW' } : {}) };
    validateEvent(event);
    state.events[event.eventId] = event;
    state.attempts[attemptKey(event)] = structuredClone(event);
  }
  return state;
}

function observation(expectedRevision = 6000, suffix = 'first') {
  const observationRef = 'source:synthetic-capacity-observation-' + suffix;
  return { taskRef: 'synthetic-capacity-host-task', attemptRef: 'synthetic-capacity-host-attempt',
    observationRef, ...HOST_QUERY, expectedRevision,
    observation: { timestamp: NOW, outcome: 'success_verified', source: 'host_verified',
      evidenceRefs: [observationRef, 'test:synthetic-capacity-result-' + suffix] } };
}

function preserveExisting(before, after) {
  for (const collection of ['events', 'attempts', 'lessons', 'proposals']) {
    assert.deepEqual(Object.fromEntries(Object.keys(before[collection]).map(key => [key, after[collection][key]])),
      before[collection], 'Existing ' + collection + ' must be retained exactly');
  }
}

async function fixture(t, initial) {
  const dir = await mkdtemp(path.join(tmpdir(), 'jh-capacity-runtime-'));
  const file = path.join(dir, 'synthetic-memory.json');
  const initialBytes = JSON.stringify({ schema: 'jh.operational-learning.store.v1', ownerScope: OWNER, state: initial }) + '\n';
  await writeFile(file, initialBytes, { mode: 0o600 });
  const options = { file, ownerScope: OWNER, context: SERVER_CONTEXT,
    runtimeId: 'synthetic-capacity-runtime', hostMemoryEnabled: true, clock: () => NOW };
  const runtime = await createServerLearning(options);
  const store = new FileLearningStore({ file, ownerScope: OWNER });
  const tools = new Map();
  registerLearningTools({ z, textResult: value => value, getController: () => runtime,
    registerOAuthTool: (name, config, handler) => tools.set(name, { config, handler }) });
  let invocation = 0;
  const call = (name, args) => runtime.invoke({ name, requestId: 'synthetic-capacity-call-' + ++invocation },
    () => tools.get(name).handler(args));
  const observe = input => call('life_learning_host_observe', { payload: JSON.stringify(input) });
  t.after(async () => { await runtime.close(); await rm(dir, { recursive: true, force: true }); });
  return { file, initialBytes, options, runtime, store, call, observe };
}

test('actual MCP and durable store accept a new host observation after 3000 attempts and preserve all 5404 events', async t => {
  const initial = history(3000, 5404), before = JSON.stringify(initial);
  const { file, store, runtime, options, call, observe } = await fixture(t, initial);
  const input = observation();
  const first = await observe(input);
  assert.equal(first.ok, true); assert.equal(first.recorded, true); assert.equal(first.duplicate, false);
  assert.equal(first.revision, initial.revision + 1);
  assert.equal(first.authorizesExecution, false); assert.equal(first.independentOutcomeVerification, false);
  const saved = await store.read();
  assert.equal(Object.keys(saved.events).length, 5405);
  assert.equal(Object.keys(saved.attempts).length, 3001);
  preserveExisting(initial, saved);
  assert.equal(JSON.stringify(initial), before);
  const bytes = await readFile(file, 'utf8');
  const repeat = await observe(input);
  assert.equal(repeat.duplicate, true); assert.equal(repeat.readOnly, true);
  assert.equal(repeat.event.eventId, first.event.eventId); assert.equal(repeat.revision, first.revision);
  const task = await call('life_learning_host_task', { task_ref: input.taskRef, attempt_ref: input.attemptRef });
  assert.equal(task.found, true); assert.equal(task.attempts.length, 1);
  assert.equal(task.attempts[0].projection.eventId, first.event.eventId);
  const context = await call('life_learning_host_context', HOST_QUERY);
  assert.equal(context.episodes.length, 1); assert.deepEqual(context.lessons, []);
  assert.equal(context.episodes[0].projection.eventId, first.event.eventId);
  assert.equal(await readFile(file, 'utf8'), bytes);
  await runtime.close();
  const restarted = await createServerLearning({ ...options, runtimeId: 'synthetic-capacity-restarted' });
  try {
    const recovered = await restarted.hostObserve(input);
    assert.equal(recovered.ok, true); assert.equal(recovered.duplicate, true);
    assert.equal(recovered.event.eventId, first.event.eventId);
    assert.equal(await readFile(file, 'utf8'), bytes);
  } finally { await restarted.close(); }
});

test('an old full owner store accepts the next observation without dropping history or replaying it', async t => {
  const initial = history(5500, 10000);
  const { file, store, runtime, options, call, observe } = await fixture(t, initial);
  const pretty = JSON.stringify({ schema: 'jh.operational-learning.store.v1', ownerScope: OWNER, state: initial }, null, 2) + '\n';
  await writeFile(file, pretty);
  const input = observation();
  const first = await observe(input);
  assert.equal(first.ok, true, first.code);
  assert.equal(first.recorded, true);
  assert.equal(first.authorizesExecution, false);
  const state = await store.read();
  preserveExisting(initial, state);
  assert.equal(Object.keys(state.events).length, 10001);
  assert.equal(Object.keys(state.attempts).length, 5501);
  const bytes = await readFile(file, 'utf8');
  assert.ok(Buffer.byteLength(bytes) < Buffer.byteLength(pretty));
  const status = await runtime.status();
  assert.equal(status.capacity.bytesUsed, Buffer.byteLength(bytes));
  assert.deepEqual(status.capacity.remaining, { events: 9999, attempts: 14499, lessons: 1000, proposals: 1000,
    bytes: BYTES_LIMIT - Buffer.byteLength(bytes) });
  const view = await call('life_learning_host_task', { task_ref: input.taskRef, attempt_ref: input.attemptRef });
  assert.equal(view.attempts[0].projection.eventId, first.event.eventId);
  await runtime.close();
  const next = await createServerLearning({ ...options, runtimeId: 'capacity-restart' });
  try {
    const reused = await next.hostObserve(input);
    assert.equal(reused.duplicate, true);
    assert.equal(reused.revision, first.revision);
    assert.equal(reused.event.eventId, first.event.eventId);
    assert.equal(await readFile(file, 'utf8'), bytes);
  } finally { await next.close(); }
});

test('readback and duplicate delivery leave legacy formatting intact until an actual update', async t => {
  const { file, runtime, store, call, observe } = await fixture(t, history(4));
  const input = observation();
  const first = await observe(input);
  const state = await store.read();
  const formatted = JSON.stringify({ schema: 'jh.operational-learning.store.v1', ownerScope: OWNER, state }, null, 2) + '\n';
  await writeFile(file, formatted);
  const status = await runtime.status();
  assert.equal(status.capacity.bytesUsed, Buffer.byteLength(formatted));
  const view = await call('life_learning_host_task', { task_ref: input.taskRef, attempt_ref: input.attemptRef });
  assert.equal(view.attempts[0].projection.eventId, first.event.eventId);
  const same = await observe(input);
  assert.equal(same.duplicate, true);
  assert.equal(same.revision, first.revision);
  assert.equal(await readFile(file, 'utf8'), formatted);
});

test('above the former attempt limit, revision conflicts and changed same-reference retries keep the durable bytes unchanged', async t => {
  const initial = history(3000, 5404);
  const { file, store, observe } = await fixture(t, initial);
  const input = observation();
  const first = await observe(input);
  assert.equal(first.ok, true);
  const bytes = await readFile(file, 'utf8');
  const staleNew = await observe(observation(initial.revision, 'second'));
  assert.equal(staleNew.ok, false); assert.equal(staleNew.code, 'LEARNING_REVISION_CONFLICT');
  assert.equal(await readFile(file, 'utf8'), bytes);
  const changed = { ...input, observation: { ...input.observation, errorCode: 'DIFFERENT_SYNTHETIC_CONTENT' } };
  const conflict = await observe(changed);
  assert.equal(conflict.ok, false); assert.equal(conflict.code, 'LEARNING_OBSERVATION_CONFLICT');
  assert.equal(await readFile(file, 'utf8'), bytes);
  const retry = await observe(input);
  assert.equal(retry.duplicate, true); assert.equal(retry.event.eventId, first.event.eventId);
  assert.equal(await readFile(file, 'utf8'), bytes);
  preserveExisting(initial, await store.read());
});

test('all review and recall paths can inspect more than 10000 events and attempts without changing them', () => {
  let state = history(10001, 10002, { failures: true });
  state = addLesson(state, { id: 'synthetic-capacity-candidate', ...structuredClone(SERVER_SCOPE),
    guidance: 'Review synthetic result evidence before reporting its outcome.',
    evidenceRefs: ['fixture:synthetic-capacity-candidate'], ruleVersion: '1' });
  state = propose(state, { now: NOW }).state;
  const proposalId = Object.keys(state.proposals)[0];
  assert.ok(proposalId);
  const before = JSON.stringify(state);
  const task = taskView(state, { taskId: 'synthetic-capacity-task-10000' });
  assert.equal(task.found, true); assert.equal(task.attempts.length, 1);
  assert.deepEqual(recallContexts(state, [SERVER_SCOPE], { now: NOW }).lessons, []);
  assert.equal(proposalContext(state, [SERVER_SCOPE]).items.length, 1);
  const review = prepareReview(state, { proposalId });
  assert.equal(review.independentTaskCount, 2); assert.equal(review.candidateEligible, true);
  assert.equal(proposalDecisionView(state, { proposalId }).currentStatus, 'open');
  const lesson = lessonView(state, { lessonId: 'synthetic-capacity-candidate', query: SERVER_SCOPE, options: { now: NOW } });
  assert.equal(lesson.selectionStatus, 'candidate'); assert.equal(lesson.recallIncluded, false);
  assert.deepEqual(usageReview(state, [SERVER_SCOPE]).groups, []);
  assert.deepEqual(hostMemoryContext(state, HOST_QUERY, { now: NOW }).episodes, []);
  assert.equal(hostMemoryTaskView(state, { taskRef: 'synthetic-no-host-task' }).found, false);
  assert.equal(JSON.stringify(state), before);
});

test('a full 20000-record store recovers exact old-revision retries and refuses new observations without eviction', async t => {
  const initial = history(19999);
  const { file, store, runtime, observe, call } = await fixture(t, initial);
  const original = observation();
  const recorded = await observe(original);
  assert.equal(recorded.ok, true); assert.equal(recorded.duplicate, false);
  const full = await store.read();
  assert.equal(Object.keys(full.events).length, 20000);
  assert.equal(Object.keys(full.attempts).length, 20000);
  const status = await runtime.status();
  assert.equal(status.capacity.remaining.events, 0);
  assert.equal(status.capacity.remaining.attempts, 0);
  assert.equal(status.capacity.bytesUsed, (await stat(file)).size);
  assert.ok(status.capacity.remaining.bytes > 0);
  preserveExisting(initial, full);
  const bytes = await readFile(file, 'utf8');
  const recovered = await observe(original);
  assert.equal(recovered.ok, true); assert.equal(recovered.duplicate, true);
  assert.equal(recovered.event.eventId, recorded.event.eventId);
  assert.equal(recovered.revision, full.revision);
  assert.equal(await readFile(file, 'utf8'), bytes);
  const pending = { ...observation(full.revision, 'at-capacity'), taskRef: 'synthetic-capacity-unrecorded-task' };
  const result = await observe(pending);
  assert.equal(result.ok, false); assert.equal(result.code, 'LEARNING_CAPACITY_REACHED');
  // The refused insertion reports the preserved current count, not an event
  // that was never written.
  assert.deepEqual(result.capacity, { collection: 'events', count: 20000, limit: 20000 });
  assert.equal(result.authorizesExecution, false); assert.equal(result.replayAllowed, false);
  assert.equal(result.existingObservationReadbackRequired, true);
  assert.equal(result.preserveOriginalObservationPayload, true);
  assert.equal(await readFile(file, 'utf8'), bytes);
  assert.deepEqual(await store.read(), full);
  const missing = await call('life_learning_host_task', { task_ref: pending.taskRef });
  assert.equal(missing.found, false); assert.equal(missing.revision, full.revision);
  const existing = await call('life_learning_host_task', { task_ref: original.taskRef });
  assert.equal(existing.found, true); assert.equal(existing.attempts.length, 1);
  assert.equal(existing.attempts[0].projection.eventId, recorded.event.eventId);
});

for (const collection of ['events', 'attempts']) test('all readers reject oversized ' + collection + ' without mutation', () => {
  const state = history(1);
  const event = Object.values(state.events)[0];
  // Deliberately invalid oversized input: readers must reject its collection
  // boundary before interpreting the copied projection as additional history.
  state[collection] = Object.fromEntries(Array.from({ length: 20001 }, (_, i) => ['oversized-' + i, event]));
  const before = JSON.stringify(state);
  const checks = [
    () => taskView(state, { taskId: event.taskId }),
    () => hostMemoryTaskView(state, { taskRef: 'synthetic-no-host-task' }),
    () => hostMemoryContext(state, HOST_QUERY, { now: NOW }),
    () => recallContexts(state, [SERVER_SCOPE], { now: NOW }),
    () => proposalContext(state, [SERVER_SCOPE]),
    () => prepareReview(state, { proposalId: 'synthetic-missing-proposal' }),
    () => proposalDecisionView(state, { proposalId: 'synthetic-missing-proposal' }),
    () => lessonView(state, { lessonId: 'synthetic-missing-lesson', query: SERVER_SCOPE, options: { now: NOW } }),
    () => usageReview(state, [SERVER_SCOPE]),
  ];
  for (const check of checks) assert.throws(check, error => {
    // Existing oversized data is invalid, unlike a valid full store refusing
    // a new insertion. It must not become an accepted capacity recovery input.
    assert.ok(error instanceof TypeError);
    assert.match(error.message, /bounds|limit|capacity/);
    return true;
  });
  assert.equal(JSON.stringify(state), before);
});

test('larger collection limits never apply to objects inside a stored record', () => {
  const state = history(1);
  const event = Object.values(state.events)[0];
  event.extra = Object.fromEntries(Array.from({ length: 10001 }, (_, i) => ['extra-' + i, i]));
  assert.throws(() => taskView(state, { taskId: event.taskId }), /Learning data exceeds its bounds/);
  assert.throws(() => proposalContext(state, [SERVER_SCOPE]), /Proposal context data exceeds its bounds/);
  assert.throws(() => usageReview(state, [SERVER_SCOPE]), /Usage review data exceeds its bounds/);
});

test('25 MiB guard rejects a compact write beyond the byte limit and preserves every old byte', async t => {
  const initial = history(850, 850, { dense: true });
  // Size a valid, dense history to just below the physical bound. Keep every
  // projection and its source event identical as we shorten synthetic references.
  let remove = Buffer.byteLength(JSON.stringify({ schema: 'jh.operational-learning.store.v1',
    ownerScope: OWNER, state: initial }) + '\n') - (BYTES_LIMIT - 1);
  assert.ok(remove > 0);
  for (const event of Object.values(initial.events)) {
    if (remove <= 0) break;
    const projected = initial.attempts[attemptKey(event)];
    for (let i = 0; i < event.evidenceRefs.length && remove > 0; i++) {
      const count = Math.min(160, Math.ceil(remove / 2));
      projected.evidenceRefs[i] = event.evidenceRefs[i] = event.evidenceRefs[i].slice(0, -count);
      remove -= 2 * count;
    }
    validateEvent(event);
  }
  const { file, initialBytes, store, observe } = await fixture(t, initial);
  assert.ok([1, 2].includes(BYTES_LIMIT - Buffer.byteLength(initialBytes)));
  assert.deepEqual(await store.read(), initial);
  const result = await observe(observation());
  assert.equal(result.ok, false); assert.equal(result.code, 'LEARNING_CAPACITY_REACHED');
  assert.equal(result.capacity.collection, 'bytes'); assert.equal(result.capacity.limit, BYTES_LIMIT);
  assert.ok(result.capacity.count > BYTES_LIMIT);
  assert.deepEqual(Object.keys(result.capacity).sort(), ['collection', 'count', 'limit']);
  assert.equal(result.replayAllowed, false); assert.equal(result.authorizesExecution, false);
  assert.equal(result.existingObservationReadbackRequired, true);
  assert.equal(result.preserveOriginalObservationPayload, true);
  assert.equal(JSON.stringify(result).includes(file), false);
  assert.equal(JSON.stringify(result).includes('fixture:synthetic-capacity-'), false);
  assert.equal(await readFile(file, 'utf8'), initialBytes);
  assert.deepEqual(await store.read(), initial);
});

test('an already oversized memory file is rejected without truncation or replacement', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'jh-capacity-read-bound-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'synthetic-oversized-memory.json');
  const content = JSON.stringify({ schema: 'jh.operational-learning.store.v1', ownerScope: OWNER, state: createState() })
    + ' '.repeat(BYTES_LIMIT);
  await writeFile(file, content, { mode: 0o600 });
  const store = new FileLearningStore({ file, ownerScope: OWNER });
  await assert.rejects(store.read(), error => error.code === 'LEARNING_STORE_INVALID');
  assert.equal((await stat(file)).size, Buffer.byteLength(content));
  assert.equal(digest(await readFile(file)), digest(content));
});
