import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {runPersonalAssistant, buildBrief} from './runtime.mjs';
import {createPersonalAssistantHandler} from './host-adapter.mjs';

test('current upload scope never relabels an old amount with a newly supplied source', () => {
  const context = {inputs: {revenue: {asOf: '2030-02-14', month: '2030-02', cutoffDate: '2030-02-13', cumulativeRevenue: 123456}}};
  const output = runPersonalAssistant({mode: 'revenue', sourceScope: {mode: 'current_only', sourceRefs: ['new-source']},
    input: {sourceRef: 'new-source'}}, context);
  assert.equal(output.result.monthForecast, null);
  assert.ok(!JSON.stringify(output).includes('123456'));
  assert.ok(!output.markdown.includes('123,456'));
});

test('current upload scope does not inherit prior conversational interpretations', () => {
  const output = runPersonalAssistant({mode: 'conversation', sourceScope: {mode: 'current_only', sourceRefs: ['current']}, input: {}},
    {inputs: {conversation: {interpretations: ['PRIVATE PAST INTERPRETATION'], nextAction: 'PRIVATE PAST ACTION'}}});
  assert.doesNotMatch(JSON.stringify(output), /PRIVATE PAST/);
  assert.throws(() => runPersonalAssistant({mode: 'conversation', sourceScope: {mode: 'current_only', sourceRefs: ['current']},
    input: {interpretations: ['Unscoped interpretation']}}), {code: 'PERSONAL_INPUT_OUTSIDE_SOURCE_SCOPE'});
});

test('unsafe links cannot escape through JSON or an image-provider plan', () => {
  const request = {mode: 'idea', input: {idea: {title: 'Synthetic idea', status: 'confirmed', sourceKind: 'user', sourceRef: 'source'}},
    sourceLinks: [{id: 'source', label: 'Source', url: 'https://example.com/?apiKey=synthetic-private-key'}]};
  const result = runPersonalAssistant(request);
  assert.doesNotMatch(JSON.stringify(result), /synthetic-private-key/);
  assert.deepEqual(result.content.sourceLinks, []);
  request.sourceLinks[0].url = 'https://example.com/verified-source';
  assert.equal(runPersonalAssistant(request).content.sourceLinks.length, 1);
  request.input.idea.sourceRef = 'https://example.com/?token=private';
  assert.throws(() => runPersonalAssistant(request), {code: 'PERSONAL_SOURCE_REFERENCE_UNSAFE'});
});

test('closed-period revenue is actual and keeps prior-year comparison', () => {
  const brief = buildBrief('revenue', {status: 'calculated', cumulativeRevenue: 12000, cutoffDate: '2030-01-31',
    elapsedWorkdays: 23, totalWorkdays: 23, dailyAverage: 12000 / 23, monthForecast: 12000,
    forecastKind: 'period_total', forecastAssumption: null, yearOnYearPercent: 20,
    comparison: {actual: 10000, changeRate: 0.2}, missing: []});
  assert.match(brief.conclusion, /월 집계 실적/);
  assert.doesNotMatch(JSON.stringify(brief), /유지된다는 가정/);
  assert.match(JSON.stringify(brief), /20\.00%/);
  assert.match(JSON.stringify(brief), /10,000원/);
});

test('host adapter checks owner and thread before exposing data', async () => {
  let reads = 0;
  const handle = createPersonalAssistantHandler({readContext: async scope => {
    reads++; return {...scope, inputs: {today: {tasks: []}}};
  }});
  await assert.rejects(handle({mode: 'today', ownerScope: 'different', date: '2030-05-08'},
    {ownerScope: 'owner', threadRef: 'thread'}), {code: 'PERSONAL_OWNER_MISMATCH'});
  assert.equal(reads, 0);
  const result = await handle({mode: 'today', date: '2030-05-08'}, {ownerScope: 'owner', threadRef: 'thread'});
  assert.equal(result.result.actions.length, 0);
  assert.ok(Object.values(result.effects).every(value => value === false));
  const crossThread = createPersonalAssistantHandler({readContext: async scope => ({...scope, threadRef: 'wrong'})});
  await assert.rejects(crossThread({mode: 'today'}, {ownerScope: 'owner', threadRef: 'thread'}), {code: 'PERSONAL_THREAD_MISMATCH'});
});

test('explicit empty current input does not revive previous tasks', () => {
  const result = runPersonalAssistant({mode: 'today', date: '2030-05-08', input: {tasks: []}},
    {inputs: {today: {tasks: [{id: 'old', title: 'Old task', current: true, state: 'open', status: 'confirmed', sourceRef: 'old'}]}}});
  assert.deepEqual(result.result.actions, []);
  assert.doesNotMatch(result.markdown, /Old task/);
});

test('CLI supports stdin and does not echo private malformed input in errors', () => {
  const entry = new URL('./cli.mjs', import.meta.url);
  const run = spawnSync(process.execPath, [entry.pathname, '--input', '-', '--format', 'json'], {
    input: JSON.stringify({mode: 'today', date: '2030-05-08', input: {tasks: []}}), encoding: 'utf8'});
  assert.equal(run.status, 0, run.stderr);
  assert.equal(JSON.parse(run.stdout).effects.persisted, false);
  const bad = spawnSync(process.execPath, [entry.pathname, '--input', '-'], {input: '{PRIVATE-RAW-INPUT', encoding: 'utf8'});
  assert.equal(bad.status, 1);
  assert.doesNotMatch(bad.stderr + bad.stdout, /PRIVATE-RAW-INPUT/);
});
