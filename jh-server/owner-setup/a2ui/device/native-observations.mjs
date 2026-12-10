/** Passive projections of original authenticated jobs. No dispatch, storage or replay.
 * Only the original mk/completion closures receive these capture methods. Public
 * tool arguments, copied jobs and caller-supplied verified flags are not proofs.
 */
import {AsyncLocalStorage} from 'node:async_hooks';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {MODES, EFFECTS} from './vendor/camera/compile-settings.mjs';
import {normalizeAudioCommand, isReadCommand} from '../../ebiseo-audio-v05/audio-contract.mjs';
import {projectAudioObservation} from './audio-observation.mjs';

const HEX64 = /^[a-f0-9]{64}$/;
const HEX32 = /^[a-f0-9]{32}$/;
const SIGNATURE_KEYS = ['secureMac', 'secureNonce', 'securePayloadDigest'];
// Actual immutable request fields from exactEnvelope56 and the two native
// adapters. Later host-only admission/completion annotations are not requests.
const REQUEST_KEYS = ['id', 'type', 'targetDeviceId', 'targetDeviceDigest', 'createdAtMs', 'expiresAtMs',
  'secureSessionId', 'secureExpiresAt', 'taskId', 'taskDigest', 'commandId', 'mcpToolName',
  'secureRequestedEffect', 'secureInvocationExpiresAt', 'containsCredential', 'dataClass',
  'effect', 'action', 'index', 'viewportWidth', 'viewportHeight', 'scrollX', 'scrollY', 'waitMs',
  'maxActionsInCall', 'operation', 'packageName', 'allowedSideEffect', 'cameraExtension',
  'cameraTarget', 'cameraExpiresAtMs', 'directRequest', 'goal', 'frameUploadLease',
  'audioExtension', 'audio', 'trustBindingId'];
const NATIVE_TOOLS = new Set(['life_android_camera_settings', 'life_android_camera_settings_v2',
  'life_android_camera_goal_v1', 'life_android_audio_command', 'life_android_audio_status']);
const FRESH_MS = 60_000;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const text = (value, max = 160) => typeof value === 'string' && value.length > 0 && value.length <= max &&
  value.trim().length > 0 && !/[\u0000-\u001f\u007f]/u.test(value);
const instant = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null;
const integer = value => Number.isSafeInteger(value) && value > 0;
const code = value => typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,79}$/.test(value) ? value : null;
const iso = value => Number.isFinite(value) ? new Date(value).toISOString() : null;

// Hash data properties only. Neither a model-provided getter nor a copied JSON
// object can turn into an authenticated job through this projection.
function canonical(value, seen = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if ((!Array.isArray(value) && !record(value)) || seen.has(value)) throw Error('OBSERVATION_DATA_REQUIRED');
  seen.add(value);
  const keys = Object.keys(value), descriptors = Object.getOwnPropertyDescriptors(value);
  if (keys.some(key => !Object.hasOwn(descriptors[key], 'value'))) throw Error('OBSERVATION_DATA_REQUIRED');
  const result = Array.isArray(value)
    ? '[' + value.map(item => canonical(item, seen)).join(',') + ']'
    : '{' + keys.sort().map(key => JSON.stringify(key) + ':' + canonical(descriptors[key].value, seen)).join(',') + '}';
  seen.delete(value);
  return result;
}
const hash = value => createHash('sha256').update(canonical(value)).digest('hex');

function immutableJob(job) {
  if (!record(job)) throw Error('OBSERVATION_JOB_REQUIRED');
  const result = {}, descriptors = Object.getOwnPropertyDescriptors(job);
  for (const key of REQUEST_KEYS) {
    const descriptor = descriptors[key];
    if (!descriptor) continue;
    if (!Object.hasOwn(descriptor, 'value')) throw Error('OBSERVATION_JOB_REQUIRED');
    result[key] = descriptor.value;
  }
  return result;
}
function signatures(job) {
  if (!HEX64.test(job.secureMac ?? '') || !HEX64.test(job.securePayloadDigest ?? '') ||
      typeof job.secureNonce !== 'string' || !/^[A-Za-z0-9_-]{16,160}$/.test(job.secureNonce)) return null;
  return Object.fromEntries(SIGNATURE_KEYS.map(key => [key, job[key]]));
}
function route(job, tool) {
  if (['life_android_camera_settings', 'life_android_camera_settings_v2'].includes(tool) &&
      job.mcpToolName === 'life_android_camera_settings') {
    if (job.type === 'kabiseo_camera_config' && job.secureRequestedEffect === 'WRITE_REVERSIBLE')
      return {domain: 'camera', kind: 'mutation'};
    if (job.type === 'kabiseo_camera_binding_status' && job.secureRequestedEffect === 'READ_ONLY')
      return {domain: 'camera', kind: 'binding'};
  }
  if (tool === 'life_android_camera_goal_v1' && job.mcpToolName === tool) {
    if (job.type === 'kabiseo_goal_status' && job.secureRequestedEffect === 'READ_ONLY')
      return {domain: 'camera', kind: 'status'};
    if (['kabiseo_goal_apply', 'kabiseo_goal_start', 'kabiseo_goal_stop'].includes(job.type) &&
        job.secureRequestedEffect === 'WRITE_REVERSIBLE') return {domain: 'camera', kind: 'other_mutation'};
  }
  if (tool === 'life_android_audio_command' && job.mcpToolName === tool &&
      job.type === 'ebiseo_audio_command' && job.secureRequestedEffect === 'WRITE_REVERSIBLE')
    return {domain: 'audio', kind: 'mutation'};
  if (tool === 'life_android_audio_status' && job.mcpToolName === tool && job.type === 'ebiseo_audio_status' &&
      job.secureRequestedEffect === 'READ_ONLY' && job.audio?.command?.action === 'query_status')
    return {domain: 'audio', kind: 'status'};
  return null;
}
function currentMatches(binding, scope, now) {
  return record(binding) && binding.deviceId === scope.deviceId && binding.commandId === scope.commandId &&
    HEX64.test(binding.deviceDigest ?? '') && text(binding.sessionId, 240) &&
    integer(binding.sessionExpiresAt) && binding.sessionExpiresAt > now;
}
function mutationDomain(job) {
  if (job?.secureRequestedEffect !== 'WRITE_REVERSIBLE') return null;
  if (['kabiseo_camera_config', 'kabiseo_goal_apply', 'kabiseo_goal_start', 'kabiseo_goal_stop'].includes(job.type)) return 'camera';
  return job.type === 'ebiseo_audio_command' ? 'audio' : null;
}
function expectedMatches(domain, job, expected) {
  if (domain === 'camera') {
    return record(expected) && expected.ok === true && expected.code === 'READY_SETTINGS_ONLY' &&
      expected.willApply === false && expected.automaticReplayAllowed === false && text(expected.request_text) &&
      record(expected.expected) && (expected.expected.mode === null || Object.hasOwn(MODES, expected.expected.mode)) &&
      (expected.expected.styleToken === null || text(expected.expected.styleToken, 160)) &&
      job.type === 'kabiseo_camera_config' && job.directRequest === expected.request_text;
  }
  try {
    return !isReadCommand(expected) && isDeepStrictEqual(normalizeAudioCommand(expected), expected) &&
      job.audio?.schemaVersion === 1 && isDeepStrictEqual(job.audio.command, expected);
  } catch { return false; }
}

// Native camera metadata projection follows settings-language.mjs v1.34.329.
// Authority is supplied by this module's WeakMap proofs, not verifiedByHost JSON.
function cameraStatus(result) {
  if (!record(result) || result.ok !== true || result.code !== 'V2_CAMERA_UI_STATUS' ||
      result.appCameraFlow !== 'AI_CAMERA_V2' || !text(result.sessionId, 240) || !integer(result.rightWindowId) ||
      !['visibleRightPane', 'cameraStreaming', 'lifecycleStarted'].every(key => result.cameraReadiness?.[key] === true)) return null;
  const styleKeys = ['actualStyle', 'actualStyleToken'].filter(key => Object.hasOwn(result, key));
  if (styleKeys.length === 2 && result[styleKeys[0]] !== result[styleKeys[1]]) return null;
  return {sessionId: result.sessionId, rightWindowId: result.rightWindowId,
    mode: Object.hasOwn(MODES, result.actualMode) ? result.actualMode : null,
    styleToken: styleKeys.length && typeof result[styleKeys[0]] === 'string' ? result[styleKeys[0]] : null};
}
function styleLabel(token) {
  if (typeof token !== 'string') return null;
  const match = /^([A-Z_]+(?:\+[A-Z_]+){0,2})@(0|[1-9]\d?|100)$/.exec(token);
  if (!match) return null;
  const effects = match[1].split('+');
  if (new Set(effects).size !== effects.length || effects.some(effect => !Object.hasOwn(EFFECTS, effect))) return null;
  return `${effects.map(effect => EFFECTS[effect]).join(' · ')} (강도 ${match[2]}/100)`;
}
function modeRebind(expected, target, actual, before, raw) {
  if (expected.mode === null || before?.mode === null || !before || expected.mode === before.mode ||
      before.sessionId !== target.sessionId || before.rightWindowId !== target.rightWindowId ||
      raw.settingsPredecessorSessionId !== target.sessionId) return false;
  const old = /^([^:]+):([0-9]+)$/.exec(target.sessionId), next = /^([^:]+):([0-9]+)$/.exec(actual.sessionId);
  if (!old || !next || old[1] !== next[1]) return false;
  const a = Number(old[2]), b = Number(next[2]);
  return Number.isSafeInteger(a) && Number.isSafeInteger(b) && b === a + 1;
}

export function createDeviceObservations({getJobs, currentBinding, now = Date.now} = {}) {
  if (typeof getJobs !== 'function' || typeof currentBinding !== 'function' || typeof now !== 'function')
    throw TypeError('DEVICE_OBSERVATION_HOST_PORTS_REQUIRED');
  const context = new AsyncLocalStorage(), captures = new WeakMap();
  let sequence = 0;
  function unchanged(job, capture) {
    try { return hash(immutableJob(job)) === capture.immutableHash; } catch { return false; }
  }
  function completed(job, capture) {
    if (!capture?.completion || job.status !== 'complete' || !unchanged(job, capture)) return false;
    try {
      return job.completedAt === capture.completion.completedAt && hash(job.result) === capture.completion.resultHash;
    } catch { return false; }
  }
  function view(input, at, fields = {}) {
    return {state: 'unknown', label: '적용 미확인',
      detail: '이 선택과 일치하는 현재 기기의 인증된 결과를 확인하지 못했습니다. 자동으로 다시 요청하지 않습니다.',
      optionId: text(input?.optionId, 200) ? input.optionId : null, requestBinding: null,
      requestedAt: null, observedAt: null, checkedAt: iso(at), values: [], nativeCode: null,
      source: 'none', automaticReplayAllowed: false, ...fields};
  }
  function read(input) {
    const at = now();
    if (!integer(at)) throw TypeError('DEVICE_OBSERVATION_CLOCK_INVALID');
    if (!record(input) || !HEX64.test(input.ownerDigest ?? '') || !['camera', 'audio'].includes(input.domain) ||
        !text(input.deviceId) || !HEX64.test(input.taskDigest ?? '') || !HEX32.test(input.commandId ?? '') ||
        !text(input.optionId, 200)) return view(input, at);
    let binding, all, originalJobs;
    try {
      binding = currentBinding(input.deviceId);
      if (!currentMatches(binding, input, at)) return view(input, at);
      originalJobs = [...getJobs()];
      all = originalJobs.flatMap(job => {
        const capture = captures.get(job);
        if (!capture || capture.ownerDigest !== input.ownerDigest || capture.domain !== input.domain ||
            capture.deviceId !== input.deviceId || capture.taskDigest !== input.taskDigest ||
            capture.commandId !== input.commandId || capture.secureSessionId !== binding.sessionId ||
            capture.deviceDigest !== binding.deviceDigest) return [];
        return [{job, capture}];
      }).sort((a, b) => b.capture.createdAtMs - a.capture.createdAtMs || b.capture.sequence - a.capture.sequence);
    } catch { return view(input, at); }
    const mutation = all.find(item => ['mutation', 'other_mutation'].includes(item.capture.kind));
    if (!mutation) return view(input, at);
    const {job, capture} = mutation;
    const otherMutations = originalJobs.filter(other => other !== job && mutationDomain(other) === input.domain &&
      other.targetDeviceId === input.deviceId && other.secureSessionId === binding.sessionId && other.commandId === input.commandId);
    // Original jobs from another task/owner, or jobs made before this observer
    // could attribute an owner, still supersede an older device setting. Reveal
    // none of that other job's data and do not promote the old readback.
    if (otherMutations.some(other => !integer(other.createdAtMs) || other.createdAtMs > capture.createdAtMs ||
          other.createdAtMs === capture.createdAtMs && originalJobs.indexOf(other) > originalJobs.indexOf(job)))
      return view(input, at, {source: 'host_jobs', detail: '현재 기기의 더 새로운 변경 요청이 있어 이 선택의 적용 결과를 확정하지 않습니다. 자동으로 다시 요청하지 않습니다.'});
    if (!unchanged(job, capture) || capture.kind !== 'mutation' || !expectedMatches(input.domain, job, input.expected))
      return view(input, at, {source: 'host_jobs', detail: '같은 업무의 마지막 변경 요청이 이 선택과 일치하지 않거나 원본 결속을 확인할 수 없습니다. 자동으로 다시 요청하지 않습니다.'});
    const base = {source: 'host_jobs', requestBinding: capture.requestBinding, requestedAt: iso(capture.createdAtMs)};
    if (['queued', 'in_progress'].includes(job.status)) return view(input, at, {...base, state: 'requested',
      label: '적용 요청됨 · 확인 대기', detail: '기존 기기 요청이 진행 중입니다. 접수와 실제 적용은 별도로 확인합니다.'});
    if (!completed(job, capture)) return view(input, at, base);
    const raw = job.result, nativeCode = code(raw?.code);
    if (!record(raw) || raw.outcomeUnknown === true || raw.mutationOutcome === 'UNKNOWN' || raw.accepted === null)
      return view(input, at, {...base, nativeCode});
    if (raw.ok === false) return view(input, at, {...base, nativeCode, state: 'failed', label: '적용 요청 실패',
      detail: '기기가 요청 실패를 보고했습니다. 일부 설정의 적용 여부는 기존 상태 응답으로 확인하며 자동으로 다시 요청하지 않습니다.'});
    const accepted = input.domain === 'camera' ? raw.ok === true && raw.resultVerified === true
      : raw.protocol === 'ebiseo_audio_v1' && raw.ok === true && raw.accepted === true &&
        raw.preferencesSaved !== null && raw.stateChanged !== null;
    if (!accepted) return view(input, at, {...base, nativeCode});
    const acceptedView = {...base, nativeCode, state: 'accepted', label: '설정 접수 · 적용 확인 대기',
      detail: '기존 요청의 기기 응답은 확인했습니다. 같은 요청 이후의 독립 상태 응답에서 실제 적용을 확인해야 합니다.'};
    const status = all.find(item => item.capture.kind === 'status');
    if (!status) return view(input, at, acceptedView);
    const completionMs = instant(capture.completion.completedAt);
    if (!completed(status.job, status.capture) || status.capture.createdAtMs < completionMs ||
        instant(status.capture.completion.completedAt) < completionMs ||
        instant(status.capture.completion.completedAt) > at || at - instant(status.capture.completion.completedAt) > FRESH_MS)
      return view(input, at, {...base, nativeCode, detail: '요청 이후의 최신 상태 응답이 없거나 유효 시간이 지났습니다. 자동으로 다시 요청하지 않습니다.'});
    const statusAt = instant(status.capture.completion.completedAt);
    // Creation order alone cannot establish completion order. An older native
    // change may finish after this readback, including an unattributed job.
    if (otherMutations.some(other => instant(other.completedAt) !== null && instant(other.completedAt) >= statusAt))
      return view(input, at, {...base, nativeCode,
        detail: '기기 상태 응답 이후에 다른 변경 요청이 완료되어 이 선택의 현재 적용 결과를 확정하지 않습니다. 자동으로 다시 요청하지 않습니다.'});
    if (otherMutations.some(other => ['queued', 'in_progress'].includes(other.status)))
      return view(input, at, {...acceptedView,
        detail: '이 설정 요청의 접수는 확인했습니다. 같은 기기의 다른 변경 요청이 아직 진행 중이므로 현재 적용 결과를 확정하지 않습니다. 자동으로 다시 요청하지 않습니다.'});
    if (input.domain === 'audio') {
      let projected;
      try { projected = projectAudioObservation({commandJob: job, statusJob: status.job, expected: input.expected, now: at}); }
      catch { return view(input, at, {...base, nativeCode}); }
      return projected ? view(input, at, {...base, ...projected}) : view(input, at, {...base, nativeCode});
    }
    const target = job.cameraTarget, actual = cameraStatus(status.job.result), expected = input.expected.expected;
    if (!record(target) || target.deviceId !== input.deviceId || target.taskId !== input.taskDigest ||
        target.commandId !== input.commandId || !actual || actual.rightWindowId !== target.rightWindowId)
      return view(input, at, {...base, nativeCode});
    if (actual.sessionId !== target.sessionId) {
      const before = all.find(item => item.capture.kind === 'status' && item.capture.createdAtMs < capture.createdAtMs &&
        completed(item.job, item.capture) && instant(item.capture.completion.completedAt) <= capture.createdAtMs &&
        capture.createdAtMs - instant(item.capture.completion.completedAt) <= FRESH_MS);
      const beforeValues = before && cameraStatus(before.job.result);
      if (!modeRebind(expected, target, actual, beforeValues, status.job.result)) return view(input, at, {...base, nativeCode});
    }
    if ((expected.mode !== null && actual.mode !== expected.mode) ||
        (expected.styleToken !== null && actual.styleToken !== expected.styleToken))
      return view(input, at, {...base, nativeCode, detail: '기기의 최신 관측 설정이 선택한 설정과 일치하지 않습니다. 자동으로 다시 요청하지 않습니다.'});
    const values = [];
    if (actual.mode !== null) values.push({label: '관측 촬영 모드', value: MODES[actual.mode]});
    const style = styleLabel(actual.styleToken);
    if (style !== null) values.push({label: '관측 색감', value: style});
    return view(input, at, {...base, state: 'applied', label: '설정 적용 확인',
      detail: '같은 요청 이후의 인증된 상태 응답에서 요청한 설정과 현재 카메라 준비 상태가 일치했습니다.',
      nativeCode: code(status.job.result.code), observedAt: status.capture.completion.completedAt, values});
  }
  return Object.freeze({
    run(scope, fn) {
      if (typeof fn !== 'function') throw TypeError('DEVICE_OBSERVATION_CALLBACK_REQUIRED');
      const allowed = record(scope) && HEX64.test(scope.ownerDigest ?? '') && NATIVE_TOOLS.has(scope.tool);
      return context.run(allowed ? Object.freeze({ownerDigest: scope.ownerDigest, tool: scope.tool}) : null, fn);
    },
    recordJob(job) {
      try {
        const scope = context.getStore(), at = now();
        if (!scope || captures.has(job) || job?.status !== 'queued' || !integer(at) ||
            !integer(job.createdAtMs) || job.createdAtMs > at || !text(job.id, 200) || !text(job.targetDeviceId) ||
            !HEX64.test(job.taskDigest ?? '') || !HEX32.test(job.commandId ?? '') ||
            !HEX64.test(job.targetDeviceDigest ?? '') || !text(job.secureSessionId, 240)) return false;
        const classified = route(job, scope.tool), signature = signatures(job), binding = currentBinding(job.targetDeviceId);
        if (!classified || !signature || !currentMatches(binding, {deviceId: job.targetDeviceId, commandId: job.commandId}, at) ||
            binding.sessionId !== job.secureSessionId || binding.deviceDigest !== job.targetDeviceDigest) return false;
        const immutableHash = hash(immutableJob(job));
        captures.set(job, {...classified, ownerDigest: scope.ownerDigest, tool: scope.tool,
          deviceId: job.targetDeviceId, deviceDigest: job.targetDeviceDigest, taskDigest: job.taskDigest,
          commandId: job.commandId, secureSessionId: job.secureSessionId, createdAtMs: job.createdAtMs,
          sequence: ++sequence, immutableHash, signatureHash: hash(signature), completion: null,
          requestBinding: hash({ownerDigest: scope.ownerDigest, immutableHash})});
        return true;
      } catch { return false; }
    },
    recordCompletion(job) {
      try {
        const capture = captures.get(job), signature = signatures(job), at = now(), finished = instant(job?.completedAt);
        if (!capture || capture.completion || job.status !== 'complete' || !record(job.result) || !unchanged(job, capture) ||
            !signature || hash(signature) !== capture.signatureHash || !integer(at) || finished === null || finished > at ||
            !integer(job.startedAtMs) || job.startedAtMs < capture.createdAtMs || finished < job.startedAtMs) return false;
        capture.completion = Object.freeze({completedAt: job.completedAt, resultHash: hash(job.result)});
        return true;
      } catch { return false; }
    },
    read
  });
}
