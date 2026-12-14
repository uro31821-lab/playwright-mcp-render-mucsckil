import test from 'node:test';
import assert from 'node:assert/strict';
import {createPersonalAssistantContextReader} from './context-reader.mjs';
import {buildTaskReview} from './reviews.mjs';

// Adapter tests inject the host API boundary. The hub entry integration tests
// separately bind the original installed validateTaskStore/feedDayKst exports.
const scope = {ownerScope: 'owner-example', threadRef: 'thread-example'};
const query = mode => ({...scope, mode});
const kst = at => new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Seoul'}).format(new Date(at));
const task = (id, status, extra = {}) => ({id, ownerScope: scope.ownerScope, threadId: scope.threadRef,
  label: `Task ${id}`, status, conditions: {}, conditionRevision: 0, lastSourceRef: `fixture:${id}`,
  effects: {}, reviewStepIds: [], completionEvidenceRefs: [], nextStep: null, ...extra});
const receipt = (taskId, type, revision, at, extra = {}) => ({taskId, type, revision, at,
  sourceRef: `fixture:${taskId}-${type}`, threadId: scope.threadRef, ...extra});
function hostApi(onRead = () => {}) {
  return {feedDayKst: kst, validateTaskStore(state, expected) {
    onRead(state, expected);
    if (state.ownerScope !== expected.ownerScope) throw Object.assign(new Error('OWNER_MISMATCH'), {code: 'OWNER_MISMATCH'});
    if (state.corrupt) throw Object.assign(new Error('INVALID_SCHEMA'), {code: 'INVALID_SCHEMA'});
    return structuredClone(state);
  }};
}
const store = extra => ({ownerScope: scope.ownerScope, revision: 0, tasks: {}, receipts: {}, activeByThread: {}, ...extra});
const reader = (snapshot, taskApi = hostApi()) => createPersonalAssistantContextReader({snapshot, trustedScope: scope, taskApi});

test('task projection uses the existing validator and only the current thread', async () => {
  const original = store({revision: 2, activeByThread: {[scope.threadRef]: 'a'}, tasks: {
    a: task('a', 'active', {nextStep: 'Read the original outcome', conditions: {dueDate: '2030-01-08', impact: 5}}),
    foreign: task('foreign', 'active', {threadId: 'other-thread'})
  }});
  let calls = 0;
  const context = await reader({managementState: original}, hostApi((state, expected) => {
    calls++; assert.equal(state, original); assert.deepEqual(expected, {ownerScope: scope.ownerScope});
  }))(query('today'));
  assert.equal(calls, 1);
  assert.equal(context.inputs.today.tasks.length, 1);
  assert.equal(context.inputs.today.tasks[0].id, 'a');
  assert.equal(context.inputs.today.tasks[0].dueDate, '2030-01-08');
  assert.equal(context.inputs.today.tasks[0].current, true);
  assert.equal(context.inputs.today.tasksSourceUnavailable, false);
  assert.equal(context.sourceStatus.tasks.revision, 2);
  context.inputs.today.tasks[0].title = 'Changed projection';
  assert.equal(original.tasks.a.label, 'Task a');
});

test('completion and pause dates use receipts in KST rather than updatedAt', async () => {
  const snapshot = {managementState: store({revision: 4, tasks: {
    done: task('done', 'completed', {updatedAt: '2030-01-09T12:00:00Z'}),
    paused: task('paused', 'paused', {updatedAt: '2030-01-10T12:00:00Z'}),
    automatic: task('automatic', 'paused'),
    undated: task('undated', 'completed')
  }, receipts: {
    a: receipt('done', 'COMPLETE', 1, '2030-01-06T16:00:00Z'),
    b: receipt('paused', 'PAUSE', 2, '2030-01-07T16:00:00Z'),
    c: receipt('automatic', 'PAUSE', 3, '2030-01-07T16:00:00Z'),
    d: receipt('automatic', 'RESUME', 4, '2030-01-08T16:00:00Z')
  }})};
  const context = await reader(snapshot)(query('week'));
  const [done, paused, automatic, undated] = context.inputs.week.tasks;
  assert.equal(done.completedDate, '2030-01-07');
  assert.equal(paused.deferredDate, '2030-01-08');
  assert.equal(automatic.deferredDate, null);
  assert.equal(undated.completedDate, null);
  const result = buildTaskReview({...context.inputs.week, kind: 'week', date: '2030-01-09'});
  assert.deepEqual(result.completed.map(t => t.id), ['done']);
  assert.deepEqual(result.deferred.map(t => t.id), ['paused']);
});

test('current-only context inspects no previous values, identifiers, or task API', async () => {
  let reads = 0;
  const snapshot = {};
  Object.defineProperty(snapshot, 'managementState', {get() { reads++; throw Error('must not access'); }});
  Object.defineProperty(snapshot, 'personalAssistantContext', {get() { reads++; throw Error('must not access'); }});
  const read = reader(snapshot, hostApi(() => { reads++; throw Error('must not validate'); }));
  const context = await read({...query('revenue'), sourceScope: {mode: 'current_only', sourceRefs: ['fixture:current']}});
  assert.equal(reads, 0);
  assert.deepEqual(context.inputs, {});
  assert.deepEqual(context.sourceLinks, []);
  assert.equal(context.sourceStatus.context, 'excluded_by_current_only');
});

test('missing scope, different scope and request-supplied replacement state are rejected', async () => {
  assert.throws(() => createPersonalAssistantContextReader({snapshot: {}, taskApi: hostApi()}), {code: 'PERSONAL_HOST_SCOPE_REQUIRED'});
  const read = reader({managementState: store()});
  await assert.rejects(read({mode: 'today'}), {code: 'PERSONAL_HOST_SCOPE_REQUIRED'});
  await assert.rejects(read({...query('today'), ownerScope: 'other-owner'}), {code: 'PERSONAL_OWNER_MISMATCH'});
  await assert.rejects(read({...query('today'), threadRef: 'other-thread'}), {code: 'PERSONAL_THREAD_MISMATCH'});
  await assert.rejects(read({...query('today'), state: store()}), {code: 'PERSONAL_CONTEXT_REQUEST_INVALID'});
  await assert.rejects(reader({managementState: store({ownerScope: 'other-owner'})})(query('today')), {code: 'OWNER_MISMATCH'});
});

test('a missing store is unavailable, a valid empty store is available, and a corrupt one is not replaced', async () => {
  const missing = await reader({})(query('today'));
  assert.deepEqual(missing.inputs.today.tasks, []);
  assert.equal(missing.inputs.today.tasksSourceUnavailable, true);
  assert.equal(missing.sourceStatus.tasks.code, 'PERSONAL_TASK_STORE_UNAVAILABLE');
  const empty = await reader({managementState: store()})(query('today'));
  assert.deepEqual(empty.inputs.today.tasks, []);
  assert.equal(empty.inputs.today.tasksSourceUnavailable, false);
  await assert.rejects(reader({managementState: store({corrupt: true})})(query('today')), {code: 'INVALID_SCHEMA'});
});

test('domain context is scoped, cloned, and carries only the source links used by this mode', async () => {
  const snapshot = {personalAssistantContext: {...scope, inputs: {
    revenue: {cumulativeRevenue: 100, cutoffDate: '2030-01-07', sourceRef: 'fixture:aggregate'},
    health: {records: [{sourceRef: 'fixture:unrelated'}]}
  }, sourceLinks: [
    {id: 'fixture:aggregate', label: 'Aggregate source', url: 'https://example.org/source'},
    {id: 'fixture:unrelated', label: 'Unrelated record', url: 'https://example.org/unrelated'}
  ]}};
  const context = await reader(snapshot)(query('revenue'));
  assert.deepEqual(Object.keys(context.inputs), ['revenue']);
  assert.deepEqual(context.sourceLinks.map(link => link.id), ['fixture:aggregate']);
  context.inputs.revenue.cumulativeRevenue = 200;
  assert.equal(snapshot.personalAssistantContext.inputs.revenue.cumulativeRevenue, 100);
  await assert.rejects(reader({personalAssistantContext: {...snapshot.personalAssistantContext, threadRef: 'other'}})(query('revenue')),
    {code: 'PERSONAL_THREAD_MISMATCH'});
  snapshot.personalAssistantContext.inputs.revenue.ownerScope = 'other-owner';
  await assert.rejects(reader(snapshot)(query('revenue')), {code: 'PERSONAL_OWNER_MISMATCH'});
});

test('monthly domain facts cannot replace original tasks and pending work offers inspection only', async () => {
  const snapshot = {managementState: store({activeByThread: {[scope.threadRef]: 'pending'}, tasks: {
    pending: task('pending', 'verifying', {nextStep: 'Repeat payment', effects: {x: {status: 'unknown'}}})
  }}), personalAssistantContext: {...scope, inputs: {month: {monthly: {
    revenue: {status: 'confirmed', month: '2030-01', summary: 'Confirmed aggregate', sourceRef: 'fixture:month'}
  }}}}};
  const context = await reader(snapshot)(query('month'));
  assert.equal(context.inputs.month.tasks[0].nextAction, '미확정 결과를 원 기록에서 확인');
  assert.equal(context.inputs.month.tasks[0].authorizesExecution, false);
  assert.equal(context.inputs.month.monthly.revenue.summary, 'Confirmed aggregate');
  snapshot.personalAssistantContext.inputs.month.tasks = [];
  await assert.rejects(reader(snapshot)(query('month')), {code: 'PERSONAL_TASK_OVERRIDE_FORBIDDEN'});
});
