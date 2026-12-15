/** Exercise the actual copied hub CLI and Tasks API using synthetic data only.
 * This is an explicit pre-merge check; it never runs against live user records. */
import assert from 'node:assert/strict';
import {readFile, readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {isAbsolute, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const args = process.argv.slice(2);
if (args.length !== 2 || args[0] !== '--skills' || !isAbsolute(args[1])) throw new Error('CANDIDATE_SKILLS_ARGUMENT_REQUIRED');
const skillsRoot = resolve(args[1]);
const manifest = JSON.parse(await readFile(resolve(skillsRoot, 'personal-assistant-candidate.json'), 'utf8'));
const hash = value => createHash('sha256').update(value).digest('hex');
for (const [path, expected] of Object.entries(manifest.producedFiles))
  assert.equal(hash(await readFile(resolve(skillsRoot, path))), expected, `candidate file changed: ${path}`);
const hub = resolve(skillsRoot, 'jh-assistant-hub/scripts/cli.mjs');
const {dispatch} = await import(pathToFileURL(hub));
const {createTaskStore, applyTaskEvent} = await import(pathToFileURL(resolve(skillsRoot, 'jh-assistant-hub/scripts/tasks.mjs')));
const skills = (await readdir(skillsRoot, {withFileTypes: true})).filter(item => item.isDirectory()).map(item => item.name);
const scope = {ownerScope: 'synthetic-owner', threadRef: 'synthetic-thread', requestRef: 'synthetic-request', now: '2030-01-07T16:00:00Z'};
let state = createTaskStore({ownerScope: scope.ownerScope, at: '2030-01-07T00:00:00.000Z'});
const event = {eventId: 'synthetic-start', expectedRevision: 0, ownerScope: scope.ownerScope,
  threadId: scope.threadRef, taskId: 'synthetic-task', at: '2030-01-07T00:00:00.000Z',
  sourceRef: 'synthetic-task-source', type: 'START', payload: {goal: 'Review confirmed tasks',
    label: '확인된 예시 작업', lead: 'personal', helpers: [], mode: 'explain',
    scope: {topic: 'personal-review'}, conditions: {dueDate: '2030-01-08'}}};
state = applyTaskEvent(state, event).state;
const snapshot = () => ({personalAssistantScope: {...scope}, managementState: structuredClone(state),
  personalAssistantContext: {ownerScope: scope.ownerScope, threadRef: scope.threadRef, inputs: {},
    sourceLinks: [{id: 'synthetic-task-source', label: '예시 작업 자료', url: 'https://example.org/task-source'}]}});
const request = mode => ({op: 'ordinary.route', input: {threadId: scope.threadRef, sourceRef: scope.requestRef,
  intent: {kind: 'task', primary: mode === 'revenue' ? 'revenue' : 'assistant_management'},
  available: {skills, capabilities: []},
  material: {targetRef: 'synthetic-task-review', revision: 0, goal: 'other', basis: 'user', attachments: []},
  personalAssistant: {mode}}});

function callCli(input, trusted) {
  return new Promise((resolveResult, reject) => {
    const child = spawn(process.execPath, [hub, '--personal-assistant-host'], {stdio: ['pipe', 'pipe', 'pipe', 'pipe']});
    let stdout = '', stderr = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('SYNTHETIC_CHECK_TIMEOUT')); }, 15000);
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('close', code => {
      clearTimeout(timer);
      try { resolveResult({code, output: JSON.parse(code === 0 ? stdout : stderr)}); }
      catch { reject(new Error('HUB_JSON_RESULT_REQUIRED')); }
    });
    child.stdin.end(JSON.stringify(input));
    child.stdio[3].end(JSON.stringify(trusted));
  });
}

const checks = [];
async function check(name, fn) { await fn(); checks.push({name, passed: true}); }

await check('actual ordinary.route CLI reads the original task store and uses the Korean date', async () => {
  const current = await callCli(request('today'), snapshot());
  assert.equal(current.code, 0);
  const p = current.output.result.personalAssistant;
  assert.ok(p, 'personal reader was not called by the actual hub');
  assert.equal(p.result.date, '2030-01-08');
  assert.deepEqual(p.result.actions.map(row => row.id), ['synthetic-task']);
  assert.equal(p.effects.persisted, false);
  assert.equal(p.integration.kind, 'read_only_host_module');
  assert.equal(p.integration.mutatingOperations, false);
  assert.equal(p.integration.liveVerified, false);
  assert.equal(Object.hasOwn(p.integration, 'merged'), false);
  assert.equal(p.delivery.displayed, false);
  assert.ok(p.sourceLinks.some(link => link.url === 'https://example.org/task-source'));
});

await check('actual COMPLETE receipt supplies the weekly completion date', async () => {
  const complete = applyTaskEvent(state, {...event, eventId: 'synthetic-complete', expectedRevision: state.revision,
    type: 'COMPLETE', at: '2030-01-07T16:00:00.000Z', sourceRef: 'synthetic-completion',
    payload: {evidenceRefs: ['synthetic-work-result']}}).state;
  const trusted = snapshot(); trusted.managementState = complete;
  const current = await callCli(request('week'), trusted);
  assert.equal(current.code, 0);
  assert.deepEqual(current.output.result.personalAssistant.result.completed.map(row => row.id), ['synthetic-task']);
});

await check('missing source store is presented as unavailable', async () => {
  const trusted = snapshot(); delete trusted.managementState;
  const current = await callCli(request('today'), trusted);
  assert.equal(current.code, 0);
  assert.match(current.output.result.personalAssistant.markdown, /작업.*(?:자료|기록).*확인|(?:자료|기록).*작업/);
  assert.equal(current.output.result.personalAssistant.result.actions.length, 0);
});

await check('the actual fd3 route rejects a mismatched conversation', async () => {
  const trusted = snapshot(); trusted.personalAssistantScope.threadRef = 'another-synthetic-thread';
  const current = await callCli(request('today'), trusted);
  assert.equal(current.code, 1);
  assert.equal(current.output.error.code, 'PERSONAL_THREAD_MISMATCH');
});

await check('current-only input excludes a corrupt previous store before task validation', async () => {
  const input = request('today');
  input.input.personalAssistant.sourceScope = {mode: 'current_only', sourceRefs: ['synthetic-current']};
  input.input.personalAssistant.input = {tasks: [{id: 'current-only', title: '현재 원문 작업', state: 'open',
    current: true, status: 'confirmed', sourceRef: 'synthetic-current'}]};
  const trusted = snapshot(); trusted.managementState = {ownerScope: scope.ownerScope, corrupt: true};
  const current = await callCli(input, trusted);
  assert.equal(current.code, 0);
  assert.deepEqual(current.output.result.personalAssistant.result.actions.map(row => row.id), ['current-only']);
  assert.equal(current.output.result.personalAssistant.markdown.includes('확인된 예시 작업'), false);
});

await check('actual revenue route keeps the original cutoff and reuses the installed calculator', async () => {
  const trusted = snapshot();
  trusted.personalAssistantContext.inputs.revenue = {asOf: '2030-01-14', month: '2030-01',
    cutoffDate: '2030-01-10', cumulativeRevenue: 800, sourceRef: 'synthetic-revenue',
    clinicRef: 'synthetic-clinic', basisRef: 'synthetic-basis', closures: [],
    holidays: {month: '2030-01', complete: true, checkedOn: '2030-01-14', sourceUrl: 'https://www.kasi.re.kr/', dates: []}};
  const current = await callCli(request('revenue'), trusted);
  assert.equal(current.code, 0);
  assert.equal(current.output.result.personalAssistant.result.cutoffDate, '2030-01-10');
  assert.equal(current.output.result.personalAssistant.result.monthForecast, 2300);
});

await check('the original reply checker still requires the planned contributions', async () => {
  const input = request('today').input;
  const plan = (await callCli({op: 'ordinary.route', input}, snapshot())).output.result;
  const main = '🏴‍☠️ 비서관리비서: ' + plan.personalAssistant.markdown;
  const body = {routingSummary: plan.routingSummary, materialBinding: plan.materialBinding,
    text: plan.routingSummary + '\n\n' + main,
    sections: [{id: 'assistant_management', state: 'contributed', text: main}], links: {}, menuCount: 0, optionalMenu: []};
  const incomplete = await dispatch({op: 'ordinary.reply', input, response: body});
  assert.equal(incomplete.ok, false);
  const supplement = '🏴‍☠️ 영비서: [검사용 참고 영상](https://example.org/synthetic-video)';
  const response = {...body, text: body.text + '\n\n' + supplement,
    sections: [...body.sections, {id: 'video', state: 'contributed', text: supplement}],
    links: {source: {status: 'provided', urls: ['https://example.org/task-source'], evidenceRefs: ['synthetic-source-observed']},
      video: {status: 'provided', urls: ['https://example.org/synthetic-video'], evidenceRefs: ['synthetic-video-observed']}}};
  input.materialObservations = [
    {binding: plan.materialBinding, kind: 'source', ref: 'synthetic-source-observed', url: 'https://example.org/task-source'},
    {binding: plan.materialBinding, kind: 'video', ref: 'synthetic-video-observed', url: 'https://example.org/synthetic-video'}];
  const accepted = await dispatch({op: 'ordinary.reply', input, response});
  assert.equal(accepted.ok, true, JSON.stringify(accepted.errors));
  assert.equal(accepted.reply, response.text);
  assert.equal(accepted.display, 'unverified');
});

await check('existing verify and unrelated development requests do not enter the personal reader', async () => {
  const verify = request('today'); verify.input.selfCheck = {threadId: scope.threadRef, sourceRef: scope.requestRef,
    taskId: null, targetRef: verify.input.material.targetRef, revision: 0, conditionRevision: null,
    access: 'unknown', canVerify: true, sourceState: 'sufficient', evidenceRefs: ['synthetic-source'], requiredPeers: []};
  const verifiedCall = await callCli(verify, snapshot());
  assert.equal(verifiedCall.code, 0, JSON.stringify(verifiedCall.output));
  const verifiedPlan = verifiedCall.output.result;
  assert.equal(verifiedPlan.metacognition.action, 'verify');
  assert.equal(verifiedPlan.personalAssistant, undefined);
  const development = request('today'); development.input.intent.kind = 'develop';
  const developmentPlan = (await callCli(development, snapshot())).output.result;
  assert.equal(developmentPlan.lead, 'development');
  assert.equal(developmentPlan.personalAssistant, undefined);
});

async function pendingRevenueQuestion({withConfirmedDate = true, missingHolidays = false} = {}) {
  const at = '2030-01-14T00:00:00.000Z';
  let taskState = createTaskStore({ownerScope: scope.ownerScope, at});
  taskState = applyTaskEvent(taskState, {...event, taskId: 'synthetic-revenue-task', at,
    sourceRef: scope.requestRef, payload: {...event.payload, label: '매출 원자료 확인', lead: 'revenue', mode: 'assist',
      scope: {topic: 'personal-revenue'}, conditions: {}}}).state;
  const trusted = snapshot();
  trusted.managementState = taskState;
  trusted.personalAssistantScope.now = at;
  trusted.personalAssistantTaskId = 'synthetic-revenue-task';
  trusted.personalAssistantContext.inputs.revenue = {asOf: '2030-01-14', month: '2030-01',
    cumulativeRevenue: 800, sourceRef: 'synthetic-revenue', clinicRef: 'synthetic-clinic', basisRef: 'synthetic-basis', closures: [],
    holidays: {month: '2030-01', complete: true, checkedOn: '2030-01-14', sourceUrl: 'https://www.kasi.re.kr/', dates: []}};
  trusted.personalAssistantChoices = withConfirmedDate ? [{field: 'cutoffDate', id: 'verified-cutoff',
    label: '자료에서 확인한 1월 10일', value: '2030-01-10', confirmed: true, sourceRef: 'synthetic-cutoff-source'}] : [];
  if (missingHolidays) {
    const holidays = trusted.personalAssistantContext.inputs.revenue.holidays;
    delete trusted.personalAssistantContext.inputs.revenue.holidays;
    trusted.personalAssistantChoices.push({field: 'holidays', id: 'verified-holidays',
      label: '확인된 공식 공휴일 자료', value: holidays, confirmed: true, sourceRef: 'synthetic-calendar-source'});
  }
  const first = await callCli(request('revenue'), trusted);
  assert.equal(first.code, 0, JSON.stringify(first.output));
  const result = first.output.result;
  assert.equal(result.personalAssistant.followupHost.status, 'menu_proposed');
  assert.equal(result.personalAssistant.followupHost.persisted, false);
  assert.ok(result.personalAssistantHost?.binding);
  // These are pure transitions on synthetic state. They do not stand in for a
  // live Library write; production must use its original Tasks CAS/readback.
  const menuState = applyTaskEvent(taskState, result.personalAssistant.followupHost.event).state;
  trusted.managementState = menuState;
  trusted.personalAssistantPending = result.personalAssistantHost;
  trusted.personalAssistantScope = {...trusted.personalAssistantScope, requestRef: 'synthetic-answer', now: '2030-01-14T00:01:00.000Z'};
  const follow = request('revenue'); follow.op = 'ordinary.personal_followup';
  delete follow.input.personalAssistant;
  follow.input.sourceRef = trusted.personalAssistantScope.requestRef;
  follow.input.intent = {kind: 'select', menuId: result.personalAssistantHost.binding.menuId};
  follow.input.material.resumeTaskRef = 'synthetic-revenue-task';
  follow.input.answer = '1번';
  return {trusted, follow};
}

await check('actual hub number selection updates only the verified missing value and recomputes', async () => {
  const {trusted, follow} = await pendingRevenueQuestion();
  const selected = await callCli(follow, trusted);
  assert.equal(selected.code, 0, JSON.stringify(selected.output));
  const result = selected.output.result;
  assert.equal(result.personalAssistant.result.cutoffDate, '2030-01-10');
  assert.equal(result.personalAssistant.result.monthForecast, 2300);
  assert.equal(result.followupHost.status, 'continued');
  assert.equal(result.followupHost.consumedPersisted, false);
  assert.equal(result.personalAssistant.effects.persisted, false);
  assert.equal(Object.hasOwn(result.followupHost, 'transition'), false);
  trusted.managementState = applyTaskEvent(trusted.managementState, result.followupHost.event).state;
  const replay = await callCli(follow, trusted);
  assert.equal(replay.code, 0, JSON.stringify(replay.output));
  assert.equal(replay.output.result.personalAssistant, null);
  assert.equal(replay.output.result.followupHost.persisted, false);
});

await check('an inspection option returns the source action without inventing or executing data', async () => {
  const {trusted, follow} = await pendingRevenueQuestion({withConfirmedDate: false});
  const result = await callCli(follow, trusted);
  assert.equal(result.code, 0, JSON.stringify(result.output));
  assert.equal(result.output.result.personalAssistant, null);
  assert.equal(result.output.result.followupHost.status, 'next_action');
  assert.equal(result.output.result.followupHost.persisted, false);
  assert.equal(result.output.result.followupHost.authorizesExecution, false);
});

await check('a numbered followup still honors the existing verification decision', async () => {
  const {trusted, follow} = await pendingRevenueQuestion();
  follow.input.selfCheck = {threadId: scope.threadRef, sourceRef: follow.input.sourceRef,
    taskId: 'synthetic-revenue-task', targetRef: follow.input.material.targetRef,
    revision: follow.input.material.revision,
    conditionRevision: trusted.managementState.tasks['synthetic-revenue-task'].conditionRevision,
    access: 'unknown', canVerify: true, sourceState: 'sufficient', evidenceRefs: ['synthetic-source'], requiredPeers: []};
  const result = await callCli(follow, trusted);
  assert.equal(result.code, 0, JSON.stringify(result.output));
  assert.equal(result.output.result.metacognition.action, 'verify');
  assert.equal(result.output.result.personalAssistant, null);
  assert.equal(result.output.result.followupHost.event, undefined);
});

await check('current-only revenue questions exclude prior confirmed choices from the actual CLI response', async () => {
  const input = request('revenue');
  input.input.personalAssistant.sourceScope = {mode: 'current_only', sourceRefs: ['synthetic-current']};
  input.input.personalAssistant.input = {asOf: '2030-01-14', month: '2030-01', sourceRef: 'synthetic-current'};
  const trusted = snapshot();
  trusted.personalAssistantChoices = [{field: 'cutoffDate', id: 'excluded-old-date',
    label: '제외된 이전자료 날짜', value: '2029-12-31', confirmed: true, sourceRef: 'synthetic-excluded'}];
  const result = await callCli(input, trusted);
  assert.equal(result.code, 0, JSON.stringify(result.output));
  assert.ok(result.output.result.personalAssistant.followup.options.every(option => option.kind === 'action'));
  assert.doesNotMatch(JSON.stringify(result.output), /제외된 이전자료|2029-12-31|synthetic-excluded/);
});

await check('changed original revenue context requires a new question without SELECT or recalculation', async () => {
  const {trusted, follow} = await pendingRevenueQuestion();
  trusted.personalAssistantContext.inputs.revenue.cumulativeRevenue = 9000;
  trusted.personalAssistantContext.inputs.revenue.sourceRef = 'synthetic-revised-source';
  const result = await callCli(follow, trusted);
  assert.equal(result.code, 0, JSON.stringify(result.output));
  assert.equal(result.output.result.followupHost.status, 'source_changed');
  assert.equal(result.output.result.followupHost.event, null);
  assert.equal(result.output.result.personalAssistant, null);
});

await check('successive missing fields remain bound to sequential original SELECT and MENU events', async () => {
  const {trusted, follow} = await pendingRevenueQuestion({missingHolidays: true});
  const first = await callCli(follow, trusted);
  assert.equal(first.code, 0, JSON.stringify(first.output));
  const result = first.output.result;
  assert.equal(result.personalAssistant.followup.field, 'holidays');
  assert.equal(result.followupHost.nextQuestion.status, 'menu_proposed');
  assert.equal(result.followupHost.nextQuestion.afterVerifiedEventId, result.followupHost.event.eventId);
  assert.equal(result.followupHost.nextQuestion.persisted, false);
  assert.ok(result.personalAssistantHost?.binding);
  trusted.managementState = applyTaskEvent(trusted.managementState, result.followupHost.event).state;
  trusted.managementState = applyTaskEvent(trusted.managementState, result.followupHost.nextQuestion.event).state;
  trusted.personalAssistantPending = result.personalAssistantHost;
  trusted.personalAssistantScope = {...trusted.personalAssistantScope, requestRef: 'synthetic-second-answer', now: '2030-01-14T00:02:00.000Z'};
  follow.input.sourceRef = trusted.personalAssistantScope.requestRef;
  follow.input.intent.menuId = result.personalAssistantHost.binding.menuId;
  const second = await callCli(follow, trusted);
  assert.equal(second.code, 0, JSON.stringify(second.output));
  assert.equal(second.output.result.personalAssistant.result.monthForecast, 2300);
  assert.equal(second.output.result.personalAssistant.followup, null);
  assert.equal(second.output.result.personalAssistantHost, null);
  assert.equal(second.output.result.followupHost.consumedPersisted, false);
  assert.equal(second.output.result.followupHost.nextQuestion, null);
});

process.stdout.write(JSON.stringify({schema: 'jh.personal-assistant.hub-verification.v1',
  checks, passed: checks.length, failed: 0, syntheticRecordsOnly: true,
  source: manifest.basedOn, candidateFiles: manifest.producedFiles,
  effects: {merged: false, installed: false, published: false, userLedgerWritten: false,
    externalMessageSent: false, imageGenerated: false, actualDisplayVerified: false}}, null, 2) + '\n');
