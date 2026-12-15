import test from 'node:test';
import assert from 'node:assert/strict';
import {runPersonalAssistant} from './runtime.mjs';
import {buildVisualPlan} from './visuals.mjs';
import {buildPersonalResponse, resolveFollowupChoice, formatKstDisplay} from './response.mjs';

const HOST = Object.freeze({ownerScope: 'synthetic-owner', threadRef: 'synthetic-thread',
  requestRef: 'synthetic-request', now: '2030-02-14T00:00:00Z'});
const scopeFor = (question, patch = {}) => ({...HOST, questionId: question.questionId,
  now: '2030-02-14T00:05:00Z', ...patch});
function cutoffMissing() {
  return runPersonalAssistant({mode: 'revenue', input: {
    asOf: '2030-02-14', month: '2030-02', sourceRef: 'synthetic-source',
  }});
}
function displayFixture(content, result = {}, mode = 'visual') {
  return {mode, content, result, visualPlan: buildVisualPlan(content), effects: {
    persisted: false, imageGenerated: false, externalAction: false,
  }};
}

test('missing cutoff becomes a Korean question with action options, without inventing a date', () => {
  const output = cutoffMissing();
  const original = structuredClone(output);
  const response = buildPersonalResponse(output, HOST);
  assert.deepEqual(output, original);
  assert.deepEqual(response.result, original.result);
  assert.doesNotMatch(response.markdown, /cutoff_date_required/);
  assert.match(response.markdown, /집계 종료일/);
  assert.equal(response.followup.field, 'cutoffDate');
  assert.equal(response.followup.ownerScope, HOST.ownerScope);
  assert.equal(response.followup.threadRef, HOST.threadRef);
  assert.equal(response.followup.requestRef, HOST.requestRef);
  assert.equal(response.followup.expiresAt, '2030-02-14T01:00:00.000Z');
  assert.deepEqual(response.followup.options.map(option => option.action), ['inspect_source', 'view_current_material']);
  assert.ok(response.followup.options.every(option => !Object.hasOwn(option, 'value')));
  assert.equal(response.result.cutoffDate, null);
  assert.ok(Object.values(response.effects).every(value => value === false));
});

test('structured payroll gaps become distinct Korean labels instead of raw JSON or internal reasons', () => {
  const output = runPersonalAssistant({mode: 'payroll', input: {month: '2030-02', employeeRef: 'synthetic-employee'}});
  const response = buildPersonalResponse(output, HOST);
  assert.match(response.markdown, /본봉: 해당 직원의 입사월/);
  assert.match(response.markdown, /교통비: 확인된 지급 금액/);
  assert.match(response.markdown, /교육비: 확인된 지급 금액/);
  assert.doesNotMatch(response.markdown, /confirmed_amount_required|hire_month_required|"item"/);
  assert.equal(response.result.total, null);
  assert.equal(response.followup.field, 'hireMonth');
});

test('timestamps in all display sections shift to KST while exact domain values, dates and source URLs remain intact', () => {
  const stamp = '2030-01-31T16:00:00.125Z';
  const url = `https://example.com/source?at=${stamp}&id=a%2Fb`;
  const content = {
    title: `기록 ${stamp}`, conclusion: `확인 시각 ${stamp}`,
    actions: [{text: `확인할 시각 ${stamp}`, sourceRefs: ['fixture-source']}],
    tables: [{title: '합성 기록', columns: [{key: 'measuredAt', label: '측정 시각'}, {key: 'value', label: '값'}],
      rows: [{measuredAt: stamp, value: '9,007,199,254,740,993'}]}],
    facts: [{label: '기준', value: 0, evidenceState: 'confirmed', asOf: stamp}],
    sections: [{heading: `시점 ${stamp}`, body: `원문 시각 ${stamp}\n링크 ${url}`}],
    nextConditions: [`다음 확인 ${stamp}`],
    sourceLinks: [{id: 'fixture-source', label: '합성 원문', url}],
  };
  const output = displayFixture(content, {measuredAt: stamp, value: '9,007,199,254,740,993', asOf: '2030-01-31'});
  const original = structuredClone(output);
  const response = buildPersonalResponse(output, HOST);
  const expected = '2030-02-01 01:00:00.125 (한국시간)';
  assert.equal(response.content.tables[0].rows[0].measuredAt, expected);
  assert.equal(response.content.facts[0].asOf, expected);
  assert.ok(response.content.title.includes(expected));
  assert.ok(response.content.conclusion.includes(expected));
  assert.ok(response.content.actions[0].text.includes(expected));
  assert.ok(response.content.sections[0].heading.includes(expected));
  assert.ok(response.content.sections[0].body.includes(expected));
  assert.ok(response.content.nextConditions[0].includes(expected));
  assert.equal(response.content.tables[0].rows[0].value, '9,007,199,254,740,993');
  assert.equal(response.result.measuredAt, stamp);
  assert.equal(response.result.asOf, '2030-01-31');
  assert.deepEqual(response.sourceLinks, content.sourceLinks);
  assert.equal(response.content.sourceLinks[0].url, url);
  assert.ok(response.content.sections[0].body.includes(url));
  assert.deepEqual(output, original);
});

test('date-only and unknown-zone timestamps are not silently interpreted as UTC', () => {
  assert.equal(formatKstDisplay('2030-02-14'), '2030-02-14');
  assert.equal(formatKstDisplay('2030-02-14T01:30:00'), '2030-02-14T01:30:00');
  assert.equal(formatKstDisplay('2030-02-13T16:30Z'), '2030-02-14 01:30 (한국시간)');
  assert.equal(formatKstDisplay('2030-02-14T01:30:00+09:00'), '2030-02-14 01:30:00 (한국시간)');
  assert.equal(formatKstDisplay('2030-02-30T01:30:00Z'), '2030-02-30T01:30:00Z');
});

test('trusted confirmed choices are the only factual options and selecting one preserves its exact value', () => {
  const choices = [
    {field: 'cutoffDate', id: 'source-a', label: '자료 A의 확인된 날짜', value: '2030-02-10', confirmed: true, sourceRef: 'synthetic-a'},
    {field: 'cutoffDate', id: 'unconfirmed', label: '확인하지 않은 날짜', value: '2030-02-13', confirmed: false, sourceRef: 'synthetic-b'},
    {field: 'cutoffDate', id: 'source-b', label: '자료 B의 확인된 날짜', value: '2030-02-11', confirmed: true, sourceRef: 'synthetic-c'},
    {field: 'hireMonth', id: 'wrong-field', label: '다른 항목', value: 4, confirmed: true, sourceRef: 'synthetic-d'},
  ];
  const response = buildPersonalResponse(cutoffMissing(), {...HOST, confirmedChoices: choices});
  assert.deepEqual(response.followup.options.map(option => option.id), ['source-a', 'source-b']);
  const selected = resolveFollowupChoice(response.followup, '2번', scopeFor(response.followup));
  assert.equal(selected.field, 'cutoffDate');
  assert.equal(selected.value, '2030-02-11');
  assert.equal(selected.sourceRef, 'synthetic-c');
  assert.equal(selected.authorizesExecution, false);
  assert.ok(Object.values(selected.effects).every(value => value === false));
});

test('an explicitly confirmed zero stays zero and never becomes unknown or an invented default', () => {
  const output = displayFixture({conclusion: '금액 확인 필요'}, {
    status: 'partial', missing: [{item: 'transport', reason: 'confirmed_amount_required'}],
  }, 'payroll');
  const response = buildPersonalResponse(output, {...HOST, confirmedChoices: [{
    field: 'transport', id: 'confirmed-zero', label: '원자료에서 확인한 0원', value: 0,
    confirmed: true, sourceRef: 'synthetic-zero',
  }]});
  assert.equal(response.followup.options.length, 1);
  assert.equal(resolveFollowupChoice(response.followup, 1, scopeFor(response.followup)).value, 0);
});

test('current-only followup options cannot restore excluded past labels, values or source IDs', () => {
  const sourceScope = {mode: 'current_only', sourceRefs: ['synthetic-current']};
  const output = runPersonalAssistant({mode: 'revenue', sourceScope,
    input: {asOf: '2030-02-14', month: '2030-02', sourceRef: 'synthetic-current'}});
  const choices = [
    {field: 'cutoffDate', id: 'old-date', label: '제외한 과거 날짜', value: '2029-12-31',
      confirmed: true, sourceRef: 'synthetic-excluded'},
    {field: 'cutoffDate', id: 'current-date', label: '현재 자료의 확인 날짜', value: '2030-02-10',
      confirmed: true, sourceRef: 'synthetic-current'},
  ];
  const response = buildPersonalResponse(output, {...HOST, confirmedChoices: choices});
  assert.deepEqual(response.followup.options.map(option => option.id), ['current-date']);
  assert.doesNotMatch(JSON.stringify(response), /제외한 과거|2029-12-31|synthetic-excluded/);
  const fallback = buildPersonalResponse(output, {...HOST, confirmedChoices: [choices[0]]});
  assert.ok(fallback.followup.options.every(option => option.kind === 'action'));
  assert.doesNotMatch(JSON.stringify(fallback), /제외한 과거|2029-12-31|synthetic-excluded/);
});

test('number replies cannot select a stale question or a different owner, thread, or request', () => {
  const {followup} = buildPersonalResponse(cutoffMissing(), HOST);
  for (const key of ['ownerScope', 'threadRef', 'requestRef']) {
    assert.throws(() => resolveFollowupChoice(followup, 1, scopeFor(followup, {[key]: 'different-scope'})),
      {code: 'PERSONAL_FOLLOWUP_SCOPE_MISMATCH'});
  }
  assert.throws(() => resolveFollowupChoice(followup, 1, scopeFor(followup, {questionId: 'older-question'})),
    {code: 'PERSONAL_FOLLOWUP_QUESTION_MISMATCH'});
  assert.throws(() => resolveFollowupChoice({...followup, status: 'answered'}, 1, scopeFor(followup)),
    {code: 'PERSONAL_FOLLOWUP_NOT_CURRENT'});
  for (const answer of ['응', '1e0', '1.5', 0, -1, 3])
    assert.throws(() => resolveFollowupChoice(followup, answer, scopeFor(followup)), {code: 'PERSONAL_FOLLOWUP_SELECTION_INVALID'});
});

test('expired/future-bound questions and changed options are rejected without changing the pending question', () => {
  const {followup} = buildPersonalResponse(cutoffMissing(), {...HOST, expiresAt: '2030-02-14T00:10:00Z'});
  const before = structuredClone(followup);
  assert.throws(() => resolveFollowupChoice(followup, 1, scopeFor(followup, {now: '2030-02-14T00:10:00Z'})),
    {code: 'PERSONAL_FOLLOWUP_EXPIRED'});
  assert.throws(() => resolveFollowupChoice(followup, 1, scopeFor(followup, {now: '2030-02-13T23:59:59Z'})),
    {code: 'PERSONAL_FOLLOWUP_TIME_INVALID'});
  const changed = structuredClone(followup);
  changed.options[0].action = 'different_action';
  assert.throws(() => resolveFollowupChoice(changed, 1, scopeFor(changed)), {code: 'PERSONAL_FOLLOWUP_CHANGED'});
  assert.deepEqual(followup, before);
});

test('malformed, stale-scope, duplicate, and credential-bearing confirmed options are rejected', () => {
  const choice = {field: 'cutoffDate', id: 'choice-a', label: '원자료 확인값', value: '2030-02-11',
    confirmed: true, sourceRef: 'synthetic-source'};
  assert.throws(() => buildPersonalResponse(cutoffMissing(), {...HOST, confirmedChoices: [{...choice, ownerScope: 'other-owner'}]}),
    {code: 'PERSONAL_FOLLOWUP_CHOICE_SCOPE_MISMATCH'});
  assert.throws(() => buildPersonalResponse(cutoffMissing(), {...HOST, confirmedChoices: [choice, choice]}),
    {code: 'PERSONAL_FOLLOWUP_CHOICE_DUPLICATE'});
  assert.throws(() => buildPersonalResponse(cutoffMissing(), {...HOST, confirmedChoices: [{...choice, sourceRef: 'https://example.com/?apiKey=synthetic-key'}]}),
    {code: 'PERSONAL_FOLLOWUP_CHOICE_INVALID'});
  assert.throws(() => buildPersonalResponse(cutoffMissing(), {...HOST, confirmedChoices: [{...choice, action: 'also-an-action'}]}),
    {code: 'PERSONAL_FOLLOWUP_CHOICE_INVALID'});
  assert.throws(() => buildPersonalResponse(cutoffMissing(), {...HOST, expiresAt: HOST.now}),
    {code: 'PERSONAL_FOLLOWUP_EXPIRY_INVALID'});
});

test('unavailable task context differs from a verified empty task snapshot and current-upload-only absence', () => {
  const output = runPersonalAssistant({mode: 'today', date: '2030-02-14', input: {tasks: []}});
  const unavailable = buildPersonalResponse({...output, sourceStatus: {tasks: {status: 'unavailable', code: 'PERSONAL_TASK_STORE_UNAVAILABLE'}}}, HOST);
  assert.match(unavailable.markdown, /작업 자료를 확인하지 못해 할 일 유무를 판단할 수 없습니다/);
  assert.equal(unavailable.followup.field, 'tasks');
  assert.match(unavailable.markdown, /현재 작업 자료를 확인/);
  assert.doesNotMatch(unavailable.markdown, /할 일 없음|모두 완료/);
  const empty = buildPersonalResponse({...output, sourceStatus: {tasks: {status: 'available', revision: 1}}}, HOST);
  assert.equal(empty.followup, null);
  const scoped = buildPersonalResponse({...output, sourceStatus: {context: 'excluded_by_current_only'}}, HOST);
  assert.match(scoped.markdown, /현재 제공한 자료만으로는 할 일 유무를 확정할 수 없습니다/);
  assert.match(scoped.markdown, /현재 제공한 자료에서 작업 항목/);
});

test('a missing older task store does not erase confirmed tasks supplied in the current request', () => {
  const output = runPersonalAssistant({mode: 'today', date: '2030-02-14', input: {tasks: [{
    id: 'synthetic-task', title: '확인된 합성 작업', state: 'open', current: true,
    status: 'confirmed', sourceRef: 'synthetic-current', sourceKind: 'user', dueDate: '2030-02-14',
  }]}});
  const response = buildPersonalResponse({...output, sourceStatus: {tasks: {status: 'unavailable'}}}, HOST);
  assert.match(response.markdown, /기존 작업 목록은 미확인/);
  assert.match(response.markdown, /확인된 합성 작업/);
  assert.equal(response.result.actions.length, 1);
});

test('full ledger state remains in the original internal result, not the user response; no effects are promoted', () => {
  const output = displayFixture({conclusion: '확인된 항목을 계산했습니다.'}, {
    state: {privateLedger: 'synthetic-ledger-only'}, proposedState: {revision: 2},
    summary: {knownSubtotal: 5000, complete: false},
  }, 'meal');
  output.effects = {persisted: true, imageGenerated: true};
  const original = structuredClone(output);
  const response = buildPersonalResponse(output, HOST);
  assert.deepEqual(output, original);
  assert.equal(response.result.state, undefined);
  assert.equal(response.result.proposedState, undefined);
  assert.equal(response.result.summary.knownSubtotal, 5000);
  assert.equal(response.effects.persisted, false);
  assert.equal(response.effects.imageGenerated, false);
  assert.equal(response.visualRequest.status, 'planned_only');
  assert.equal(response.visualRequest.autoExecute, false);
});

test('unknown missing codes are readable without fabricating values, while raw result evidence stays available', () => {
  const output = displayFixture({conclusion: '원자료 확인 필요', nextConditions: ['FUTURE_UNRECOGNIZED_CODE']}, {
    status: 'needs_data', missing: ['FUTURE_UNRECOGNIZED_CODE'], value: null,
  });
  const response = buildPersonalResponse(output, HOST);
  assert.doesNotMatch(response.markdown, /FUTURE_UNRECOGNIZED_CODE/);
  assert.match(response.markdown, /판단에 필요한 자료를 확인/);
  assert.equal(response.result.value, null);
  assert.deepEqual(response.result.missing, ['FUTURE_UNRECOGNIZED_CODE']);
  assert.ok(response.followup.options.every(option => option.kind === 'action'));
});

test('a resolved report has no unnecessary question and no invented source date or participant', () => {
  const output = displayFixture({conclusion: '확인된 결과', sourceLinks: [{id: 'fixture', label: '원문', url: 'https://example.com/article'}]}, {
    status: 'confirmed', value: 25, asOf: null, receivedAt: '2030-02-14T00:00:00Z', sourceRefs: ['fixture'],
  }, 'evidence');
  const response = buildPersonalResponse(output, HOST);
  assert.equal(response.followup, null);
  assert.equal(response.result.asOf, null);
  assert.deepEqual(response.sourceLinks, output.content.sourceLinks);
  assert.doesNotMatch(response.markdown, /🏴‍☠️/);
  assert.throws(() => buildPersonalResponse(output, {...HOST, now: '2030-02-14'}), {code: 'PERSONAL_RESPONSE_TIME_REQUIRED'});
});
