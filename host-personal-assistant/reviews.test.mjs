import test from 'node:test';
import assert from 'node:assert/strict';
import {buildTaskReview, buildClinicReview, buildHealthReview, buildReadingReview, buildLifeReview} from './reviews.mjs';
const confirmed = {status: 'confirmed', sourceKind: 'user', sourceRef: 'synthetic:current'};

test('today review uses actual current tasks, caps at three, and keeps source limits', () => {
  const tasks = ['a', 'b', 'c', 'd'].map((id, i) => ({...confirmed, id, title: id, state: 'open', current: true,
    dueDate: `2030-05-0${i + 1}`}));
  tasks.push({...tasks[0], id: 'old-memory', sourceRef: 'synthetic:old', sourceKind: 'memory'});
  const original = structuredClone(tasks);
  const result = buildTaskReview({date: '2030-05-08', tasks,
    sourceScope: {mode: 'current_only', sourceRefs: ['synthetic:current']}});
  assert.deepEqual(result.actions.map(row => row.id), ['a', 'b', 'c']);
  assert.equal(result.omittedActionCount, 1);
  assert.deepEqual(tasks, original);
  assert.equal(result.persisted, false);
  assert.deepEqual(buildTaskReview({date: '2030-05-08'}).actions, []);
});

test('weekly review does not infer completion dates and monthly review keeps missing domains', () => {
  const task = {...confirmed, id: 'x', title: 'Known work', state: 'done'};
  assert.equal(buildTaskReview({kind: 'week', date: '2030-05-08', tasks: [task]}).completed.length, 0);
  const result = buildTaskReview({kind: 'month', date: '2030-05-08', monthly: {
    revenue: {...confirmed, month: '2030-04', summary: 'Old period'}}});
  assert.ok(result.areas.every(row => row.status === 'unverified'));
});

test('clinic proposals distinguish reintroducing existing methods from specific improvements', () => {
  const method = {...confirmed, methodId: 'queue'};
  const result = buildClinicReview({existingMethods: [method], proposals: [
    {...confirmed, id: 'a', methodId: 'queue', changeType: 'new'},
    {...confirmed, id: 'b', methodId: 'queue', changeType: 'improve', action: 'Clarify next step'}]});
  assert.equal(result.excluded[0].id, 'a');
  assert.deepEqual(result.proposals[0].missing, ['owner', 'extraBurden', 'successMeasure']);
  assert.equal(result.patientLimits, null);
});

test('health measurements keep meal timing groups, targets, and timestamp conflicts separate', () => {
  const row = {...confirmed, metric: 'glucose', unit: 'mg/dL', condition: 'fasting'};
  const result = buildHealthReview({records: [
    {...row, id: 'a', value: 100, measuredAt: '2030-05-01T08:00:00+09:00'},
    {...row, id: 'b', value: 105, measuredAt: '2030-05-02T08:00:00+09:00'},
    {...row, id: 'c', value: 150, condition: 'post_meal', measuredAt: '2030-05-02T14:00:00+09:00'},
    {...row, id: 'd', value: 140, condition: 'post_meal', minutesAfterMeal: 120,
      measuredAt: '2030-05-02T14:00:00+09:00'}], targets: [{...confirmed, metric: 'weight', value: 70, unit: 'kg'}]});
  assert.equal(result.comparable[0].difference, 5);
  assert.equal(result.ungrouped.length, 1);
  assert.equal(result.comparable.length, 2);
  assert.equal(result.targets[0].metric, 'weight');
  assert.ok(!result.comparable.some(group => group.metric === 'weight'));
  const conflict = buildHealthReview({records: [
    {...row, value: 100, measuredAt: '2030-05-01T08:00:00+09:00'},
    {...row, value: 110, measuredAt: '2030-05-01T08:00:00+09:00'}]});
  assert.equal(conflict.comparable[0].difference, null);
  assert.equal(conflict.comparable[0].conflict, true);
});

test('reading excludes later chapters and mismatched editions without leaking their text', () => {
  const passage = {...confirmed, bookRef: 'synthetic-book', editionRef: 'edition-a'};
  const result = buildReadingReview({bookRef: 'synthetic-book', editionRef: 'edition-a', currentChapter: 2,
    passages: [{...passage, id: 'a', throughChapter: 1, text: 'Known introduction'},
      {...passage, id: 'b', throughChapter: 3, text: 'SECRET LATER EVENT'},
      {...passage, id: 'c', editionRef: 'edition-b', throughChapter: 2, text: 'OTHER EDITION'}]});
  assert.equal(result.passages.length, 1);
  assert.doesNotMatch(JSON.stringify(result), /SECRET|OTHER EDITION/);
  assert.equal(buildReadingReview({currentChapter: 2}).status, 'position_unverified');
});

test('life suggestions exclude used methods and do not infer island delivery', () => {
  const result = buildLifeReview({requiresIslandDelivery: true, suggestions: [
    {...confirmed, title: 'Used', alreadyUsed: true}, {...confirmed, title: 'New', alreadyUsed: false}]});
  assert.equal(result.suggestions.length, 1);
  assert.equal(result.suggestions[0].deliveryConfirmed, false);
});
