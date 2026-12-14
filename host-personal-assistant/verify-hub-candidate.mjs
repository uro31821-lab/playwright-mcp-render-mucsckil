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
  assert.equal(p.integration.merged, false);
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

process.stdout.write(JSON.stringify({schema: 'jh.personal-assistant.hub-verification.v1',
  checks, passed: checks.length, failed: 0, syntheticRecordsOnly: true,
  source: manifest.basedOn, candidateFiles: manifest.producedFiles,
  effects: {merged: false, installed: false, published: false, userLedgerWritten: false,
    externalMessageSent: false, imageGenerated: false, actualDisplayVerified: false}}, null, 2) + '\n');
