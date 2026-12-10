import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createDeviceObservations} from './native-observations.mjs';
import {compileSettings} from './vendor/camera/compile-settings.mjs';
import {normalizeAudioCommand} from '../../ebiseo-audio-v05/audio-contract.mjs';

const owner = 'a'.repeat(64), taskDigest = 'b'.repeat(64), commandId = 'c'.repeat(32);
const cameraTool = 'life_android_camera_settings_v2', cameraStatusTool = 'life_android_camera_goal_v1';
const expected = compileSettings({mode: 'FOOD', effects: ['APPETIZING'], intensity: 'standard'});
const nativeStatus = extra => ({ok: true, code: 'V2_CAMERA_UI_STATUS', appCameraFlow: 'AI_CAMERA_V2',
  sessionId: 'CameraActivity:3', rightWindowId: 7,
  cameraReadiness: {visibleRightPane: true, cameraStreaming: true, lifecycleStarted: true},
  actualMode: 'FOOD', actualStyleToken: 'APPETIZING@55', ...extra});

function harness() {
  let clock = Date.parse('2026-12-10T05:00:00Z'), sequence = 0;
  const jobs = [];
  const binding = {deviceId: 'synthetic-device', deviceDigest: 'd'.repeat(64), sessionId: 'synthetic-secure-session',
    sessionExpiresAt: clock + 3_600_000, commandId, processEpoch: 'synthetic-process'};
  const observations = createDeviceObservations({getJobs: () => jobs.values(),
    currentBinding: deviceId => deviceId === binding.deviceId ? binding : null, now: () => clock});
  function job(tool = cameraTool, changes = {}, captureOwner = owner) {
    const camera = tool.startsWith('life_android_camera');
    const status = [cameraStatusTool, 'life_android_audio_status'].includes(tool);
    const result = {id: `job_${++sequence}`, type: camera ? status ? 'kabiseo_goal_status' : 'kabiseo_camera_config'
      : status ? 'ebiseo_audio_status' : 'ebiseo_audio_command', status: 'queued',
      targetDeviceId: binding.deviceId, targetDeviceDigest: binding.deviceDigest,
      createdAtMs: clock, expiresAtMs: clock + 90_000, taskId: taskDigest, taskDigest, commandId,
      mcpToolName: camera && !status ? 'life_android_camera_settings' : tool,
      secureRequestedEffect: status ? 'READ_ONLY' : 'WRITE_REVERSIBLE',
      secureSessionId: binding.sessionId, secureExpiresAt: clock + 45_000,
      secureMac: 'e'.repeat(64), securePayloadDigest: 'f'.repeat(64), secureNonce: 'native_nonce_0123456789',
      ...(camera && !status ? {directRequest: expected.request_text,
        cameraTarget: {deviceId: binding.deviceId, taskId: taskDigest, commandId,
          sessionId: 'CameraActivity:3', rightWindowId: 7}} : {}),
      ...(!camera ? {audio: {schemaVersion: 1, command: status ? {action: 'query_status'} : normalizeAudioCommand({action: 'preset', preset: 'flat'})}} : {}),
      ...changes};
    observations.run({ownerDigest: captureOwner, tool}, () => observations.recordJob(result));
    jobs.push(result);
    return result;
  }
  function finish(job, result, {proof = true, eraseSignatures = true} = {}) {
    job.startedAtMs = job.createdAtMs + 1;
    clock = Math.max(clock + 5, job.startedAtMs + 1);
    // The existing Stage26 completion gate adds this after mk, before storing
    // the result. It is host bookkeeping, not a change to the original request.
    job.stage26CompletionDigest56 = createHash('sha256').update(JSON.stringify(result)).digest('hex');
    job.status = 'complete'; job.result = result; job.completedAt = new Date(clock).toISOString();
    const marked = proof ? observations.recordCompletion(job) : false;
    if (eraseSignatures) for (const key of ['secureMac', 'secureNonce', 'securePayloadDigest']) delete job[key];
    return marked;
  }
  const input = {ownerDigest: owner, domain: 'camera', deviceId: binding.deviceId, taskDigest, commandId,
    optionId: 'food', expected};
  function pair(statusExtra = {}) {
    const mutation = job();
    assert.equal(finish(mutation, {ok: true, code: 'CAMERA_SETTINGS_APPLIED', resultVerified: true}), true);
    const status = job(cameraStatusTool);
    assert.equal(finish(status, nativeStatus(statusExtra)), true);
    return {mutation, status};
  }
  return {observations, input, binding, jobs, job, finish, pair,
    read: overrides => observations.read({...input, ...overrides}), advance: ms => { clock += ms; }};
}

test('camera compiler is an unchanged vendored original with recorded provenance', () => {
  const bytes = readFileSync(new URL('./vendor/camera/compile-settings.mjs', import.meta.url));
  const provenance = JSON.parse(readFileSync(new URL('./vendor/camera/provenance.json', import.meta.url), 'utf8'));
  const digest = createHash('sha256').update(bytes).digest('hex');
  assert.equal(digest, '5ffa310d197d06546abfdcbb777408b319d9f9146159dc222eac6c11e1e74afa');
  assert.equal(provenance.source.sha256, digest);
  assert.equal(provenance.vendored.sha256, digest);
  assert.deepEqual(provenance.vendored.modifications, []);
  assert.equal(provenance.license.declaredSpdx, null);
});

test('no jobs, caller verified flags and copied jobs cannot create host proof', () => {
  let touched = 0;
  createDeviceObservations({getJobs: () => { touched++; return []; }, currentBinding: () => { touched++; return null; }});
  assert.equal(touched, 0, 'Construction must not access original runtime bindings before initialization');
  const h = harness();
  assert.equal(h.read({verifiedByHost: true, applicationVerified: true}).state, 'unknown');
  const unowned = h.job(cameraTool, {}, null);
  assert.equal(h.finish(unowned, {ok: true, resultVerified: true, verifiedByHost: true}), false);
  h.job(cameraStatusTool, {}, null);
  assert.equal(h.read().source, 'none');
  const good = harness(), {mutation, status} = good.pair();
  good.jobs.splice(0, good.jobs.length, structuredClone(mutation), structuredClone(status));
  assert.equal(good.read().state, 'unknown');
  assert.equal(good.observations.recordCompletion(good.jobs[0]), false);
});

test('original request, acceptance and independent current status remain distinct', () => {
  const h = harness(), mutation = h.job();
  assert.equal(h.read().state, 'requested');
  assert.equal(h.finish(mutation, {ok: true, resultVerified: true, code: 'CAMERA_SETTINGS_APPLIED'}), true);
  assert.equal(h.read().state, 'accepted');
  const status = h.job(cameraStatusTool);
  assert.equal(h.finish(status, nativeStatus()), true);
  const result = h.read();
  assert.equal(result.state, 'applied');
  assert.equal(result.source, 'host_jobs');
  assert.match(result.requestBinding, /^[a-f0-9]{64}$/);
  assert.equal(result.automaticReplayAllowed, false);
  assert.equal(result.observedAt, status.completedAt);
  assert.deepEqual(result.values, [{label: '관측 촬영 모드', value: '음식모드'},
    {label: '관측 색감', value: '맛있게 (강도 55/100)'}]);
  for (const secret of [mutation.id, commandId, taskDigest, h.binding.deviceId, h.binding.sessionId, 'CameraActivity:3'])
    assert.equal(JSON.stringify(result).includes(secret), false);
});

test('owner, device, task, command and current secure binding isolate observations', () => {
  const h = harness(); h.pair();
  for (const override of [{ownerDigest: '9'.repeat(64)}, {deviceId: 'another-device'},
    {taskDigest: '8'.repeat(64)}, {commandId: '7'.repeat(32)}, {domain: 'audio', expected: {action: 'start'}}])
    assert.equal(h.read(override).state, 'unknown');
  for (const [field, value] of [['sessionId', 'other-secure-session'], ['deviceDigest', '6'.repeat(64)],
    ['commandId', '5'.repeat(32)], ['sessionExpiresAt', 1]]) {
    const old = h.binding[field]; h.binding[field] = value;
    assert.equal(h.read().state, 'unknown'); h.binding[field] = old;
  }
  assert.equal(h.read().state, 'applied');
});

test('newest mutation and original request/result integrity prevent old success reuse', () => {
  const h = harness(); h.pair();
  h.advance(1);
  h.job(cameraTool, {directRequest: '일반모드 원래대로'});
  assert.equal(h.read().state, 'unknown', 'A new different setting cannot reuse an earlier matching success');
  for (const {changes, captureOwner} of [
    {changes: {taskDigest: '8'.repeat(64), taskId: '8'.repeat(64)}, captureOwner: owner},
    {changes: {}, captureOwner: '7'.repeat(64)}, {changes: {}, captureOwner: null}
  ]) {
    const superseded = harness(); superseded.pair(); superseded.advance(1);
    superseded.job(cameraTool, changes, captureOwner);
    assert.equal(superseded.read().state, 'unknown', 'New device changes also supersede across task/owner or missing observer capture');
  }
  const requestChanged = harness(), a = requestChanged.pair();
  a.mutation.directRequest = 'changed';
  assert.equal(requestChanged.read().state, 'unknown');
  const resultChanged = harness(), b = resultChanged.pair();
  b.status.result.actualMode = 'GENERAL';
  assert.equal(resultChanged.read().state, 'unknown');
  const unmarked = harness(); unmarked.pair();
  unmarked.advance(1);
  const forged = unmarked.job(cameraStatusTool);
  assert.equal(unmarked.finish(forged, nativeStatus({verifiedByHost: true}), {proof: false}), false);
  assert.equal(unmarked.read().state, 'unknown', 'A newer unverified response cannot be skipped for an older proof');
  const signatureChanged = harness(), mutation = signatureChanged.job();
  mutation.secureMac = '1'.repeat(64);
  assert.equal(signatureChanged.finish(mutation, {ok: true, resultVerified: true}), false);
  assert.equal(signatureChanged.read().state, 'unknown');
});

test('camera application needs after-request, fresh, ready and exact independent metadata', () => {
  const before = harness(), status = before.job(cameraStatusTool);
  before.finish(status, nativeStatus());
  const mutation = before.job(); before.finish(mutation, {ok: true, resultVerified: true});
  assert.equal(before.read().state, 'unknown', 'A pre-request status is not an application readback');
  const stale = harness(); stale.pair(); stale.advance(60_001);
  assert.equal(stale.read().state, 'unknown');
  for (const mismatch of [{rightWindowId: 8}, {sessionId: 'DifferentActivity:3'},
    {actualMode: 'GENERAL'}, {actualStyleToken: 'NATURAL@0'}, {actualStyle: 'NATURAL@0'},
    {cameraReadiness: {visibleRightPane: true, cameraStreaming: false, lifecycleStarted: true}}]) {
    const h = harness(); h.pair(mismatch);
    assert.equal(h.read().state, 'unknown');
  }
  const failed = harness(), failure = failed.job();
  failed.finish(failure, {ok: false, code: 'CAMERA_NOT_READY'});
  assert.equal(failed.read().state, 'failed');
  const uncertain = harness(), unknown = uncertain.job();
  uncertain.finish(unknown, {ok: false, code: 'CAMERA_RESULT_UNCONFIRMED', mutationOutcome: 'UNKNOWN'});
  assert.equal(uncertain.read().state, 'unknown');
});

test('older pending or later-completing changes cannot certify the newest selection', () => {
  for (const captureOwner of [owner, '7'.repeat(64), null]) {
    const h = harness();
    const older = h.job(cameraTool, {taskDigest: '8'.repeat(64), taskId: '8'.repeat(64)}, captureOwner);
    older.status = 'in_progress'; older.startedAtMs = older.createdAtMs + 1;
    h.advance(2); h.pair();
    assert.equal(h.read().state, 'accepted', 'Keep this request acceptance while another change is still pending');
    h.finish(older, {ok: true, resultVerified: true});
    assert.equal(h.read().state, 'unknown', 'A late completion invalidates the earlier independent status across task/owner/capture');
  }
  const settled = harness();
  const older = settled.job(cameraTool, {taskDigest: '8'.repeat(64), taskId: '8'.repeat(64)}, null);
  settled.finish(older, {ok: true, resultVerified: true}); settled.advance(1); settled.pair();
  assert.equal(settled.read().state, 'applied', 'A settled older request followed by a current status is not a permanent fence');
});

test('a camera mode rebind requires a verified previous mode and exact next generation', () => {
  const h = harness(), before = h.job(cameraStatusTool);
  h.finish(before, nativeStatus({actualMode: 'GENERAL', actualStyleToken: 'NATURAL@0'}));
  h.advance(1);
  h.pair({sessionId: 'CameraActivity:4', settingsPredecessorSessionId: 'CameraActivity:3'});
  assert.equal(h.read().state, 'applied');
  for (const mismatch of [{sessionId: 'CameraActivity:5', settingsPredecessorSessionId: 'CameraActivity:3'},
    {sessionId: 'OtherActivity:4', settingsPredecessorSessionId: 'CameraActivity:3'}, {sessionId: 'CameraActivity:4'}]) {
    const bad = harness(), prior = bad.job(cameraStatusTool);
    bad.finish(prior, nativeStatus({actualMode: 'GENERAL'})); bad.advance(1); bad.pair(mismatch);
    assert.equal(bad.read().state, 'unknown');
  }
  const noPrior = harness(); noPrior.pair({sessionId: 'CameraActivity:4', settingsPredecessorSessionId: 'CameraActivity:3'});
  assert.equal(noPrior.read().state, 'unknown');
});

test('audio accepted or caller-style success flags never substitute native readback', () => {
  const h = harness(), audioExpected = normalizeAudioCommand({action: 'preset', preset: 'flat'});
  const input = {domain: 'audio', expected: audioExpected, optionId: 'flat'};
  const mutation = h.job('life_android_audio_command');
  h.finish(mutation, {ok: true, accepted: true, protocol: 'ebiseo_audio_v1',
    code: 'AUDIO_COMMAND_ACCEPTED', preferencesSaved: true, stateChanged: true, engineConfirmed: true});
  assert.equal(h.read(input).state, 'accepted');
  const status = h.job('life_android_audio_status');
  h.finish(status, {ok: true, protocol: 'ebiseo_audio_v1', engineConfirmed: true,
    activation: {status: 'ACTIVE', armed: true, applicationVerified: true}, verifiedByHost: true});
  assert.notEqual(h.read(input).state, 'applied');
});

test('native tool context is opt-in and AsyncLocalStorage does not leak across calls', async () => {
  const h = harness();
  await Promise.all([
    h.observations.run({ownerDigest: owner, tool: cameraTool}, async () => {
      await Promise.resolve();
      const unowned = h.job(cameraTool, {}, null);
      assert.equal(h.observations.recordJob(unowned), true, 'The outer context resumes after the nested disabled call');
    }),
    h.observations.run({ownerDigest: '1'.repeat(64), tool: 'unrelated_tool'}, async () => {
      await Promise.resolve();
      const unowned = h.job(cameraTool, {}, null);
      assert.equal(h.observations.recordJob(unowned), false);
    })
  ]);
  const noContext = h.job(cameraTool, {}, null);
  assert.equal(h.observations.recordJob(noContext), false);
});
