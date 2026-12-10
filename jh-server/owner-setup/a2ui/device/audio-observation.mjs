/**
 * Passive projection of the historical v175/FIX4 native response contract.
 * The caller MUST first authenticate both original jobs and their owner/device,
 * Secure56 session, command/task, completion integrity, ordering and freshness.
 * This module has no device interface and cannot turn supplied JSON into evidence.
 * Native DSP/genre decisions remain owned by the original Android producer.
 */
import {ENVIRONMENTS, isReadCommand, normalizeAudioCommand, plainRecord} from '../../ebiseo-audio-v05/audio-contract.mjs';

export const AUDIO_NATIVE_CONTRACT = 'jh175-ebiseo059-fix4/schemaVersion2';
export const MAX_NATIVE_DETAILS_BYTES = 8192;
const SOURCE = 'com.google.android.apps.youtube.music';
const SCOPES = ['AUTO', 'CURRENT_ITEM', 'LOCKED'];
const STATES = ['SELECTED', 'PENDING', 'ENGINE_CONFIRMED', 'UNAVAILABLE', 'OFF'];
const ACTIVATIONS = ['OFF', 'WAITING_FOR_PLAYBACK', 'WAITING_FOR_SESSION', 'APPLYING', 'ACTIVE', 'UNAVAILABLE'];
const PRESETS = new Set(['genre-rock','genre-ballad','genre-edm','genre-jazz','genre-classical','genre-trot','genre-pop','genre-hiphop',
  'vocals','art-song','jeongga','korean-folk','pansori','chanson','opera-vocal','choral','classical-orchestra','chamber',
  'solo-piano','solo-strings','acoustic-instrument','live','deepbass','energy','instruments','night','speech','flat','photo']);
const TONE_KEYS = ['preset','gains','preamp','bass','width'];
const PREFERENCE_KEYS = ['schema_version','enabled','environment','manual_scope','held_source_id','held_item_id','manual_tone'];
const DECISION_KEYS = ['epoch','revision','status','reason','sourceId','itemId','sourceVerified','contentVerified','itemVerified',
  'genrePresetId','toneSource','environment','manualScope','requestedWidth','effectiveWidth','systemSpatialHold',
  'requiresApply','releaseRequired','releaseConfirmed','target','tone'];
const DETAIL_KEYS = ['engine','requestedHeadroomDbBeforeHardwareClamp','bands','maxReadbackToleranceDb',
  'spaceRequested','spaceEnabled','spaceMode','spaceStrength','audibilityVerified','dolbyVerified'];
const RESULT_KEYS = ['schemaVersion','accepted','mutation','stateChanged','preferencesSaved','engineConfirmed','releaseConfirmed',
  'code','message','runtimeReady','runtimeError','controlledSourceId','lifecycle','nowPlaying','sessionConnection','native',
  'activation','decision','preferences','coordinatorError','startFlow','ok','protocol','automaticReplayAllowed','audioEvidenceChangedBeforeResponse'];
const finite = x => typeof x === 'number' && Number.isFinite(x);
const range = (x, lo, hi) => finite(x) && x >= lo && x <= hi;
const integer = (x, lo = 0, hi = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(x) && x >= lo && x <= hi;
const text = (x, max = 1024, empty = true) => typeof x === 'string' && x.length <= max && (empty || /\S/u.test(x)) && !/[\u0000-\u001f\u007f]/u.test(x);
const exactKeys = (x, keys) => plainRecord(x) && Object.keys(x).length === keys.length && keys.every(k => Object.hasOwn(x, k));
const code = x => typeof x === 'string' && /^[A-Za-z0-9_:-]{1,100}$/u.test(x);
const toneEqual = (a, b) => a?.preset === b?.preset && a?.preamp === b?.preamp && a?.bass === b?.bass && a?.width === b?.width &&
  Array.isArray(a?.gains) && a.gains.length === b?.gains?.length && a.gains.every((v, i) => v === b.gains[i]);

function validTone(t) {
  return exactKeys(t, TONE_KEYS) && PRESETS.has(t.preset) && Array.isArray(t.gains) && t.gains.length === 10 &&
    t.gains.every(v => range(v, -12, 12)) && range(t.preamp, -12, 6) && range(t.bass, 0, 100) && range(t.width, 0, 100);
}
function validPreferences(p) {
  if (!exactKeys(p, PREFERENCE_KEYS) || p.schema_version !== 1 || typeof p.enabled !== 'boolean' ||
      !ENVIRONMENTS.includes(p.environment) || !SCOPES.includes(p.manual_scope) ||
      !text(p.held_source_id) || !text(p.held_item_id)) return false;
  if (p.manual_scope === 'AUTO') return p.manual_tone === null && p.held_source_id === '' && p.held_item_id === '';
  if (!validTone(p.manual_tone)) return false;
  return p.manual_scope === 'LOCKED' ? p.held_source_id === '' && p.held_item_id === '' :
    text(p.held_source_id, 1024, false) && text(p.held_item_id, 1024, false);
}
function preferencesEqual(a, b) {
  return PREFERENCE_KEYS.filter(k => k !== 'manual_tone').every(k => a[k] === b[k]) &&
    (a.manual_tone === null ? b.manual_tone === null : toneEqual(a.manual_tone, b.manual_tone));
}
function validTarget(t) {
  return exactKeys(t, ['routeId','sessionId','path']) && text(t.routeId, 1024, false) && integer(t.sessionId, 0, 2147483647) &&
    (t.path === 'GLOBAL_OUTPUT_MIX' ? t.sessionId === 0 : ['COOPERATING','OWNED'].includes(t.path) && t.sessionId > 0);
}
function validDecision(d) {
  return exactKeys(d, DECISION_KEYS) && typeof d.epoch === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(d.epoch) &&
    integer(d.revision, 1) && STATES.includes(d.status) && text(d.reason, 256, false) && text(d.sourceId) && text(d.itemId) &&
    ['sourceVerified','contentVerified','itemVerified','systemSpatialHold','requiresApply','releaseRequired','releaseConfirmed'].every(k => typeof d[k] === 'boolean') &&
    text(d.genrePresetId, 80) && text(d.toneSource, 80, false) && ENVIRONMENTS.includes(d.environment) && SCOPES.includes(d.manualScope) &&
    range(d.requestedWidth, 0, 100) && range(d.effectiveWidth, 0, 100) && (d.target === null || validTarget(d.target)) && validTone(d.tone);
}
function validNative(n) {
  return exactKeys(n, ['code','details','observedAtElapsedRealtimeMs','evidence']) && text(n.code, 256) &&
    typeof n.details === 'string' && Buffer.byteLength(n.details, 'utf8') <= MAX_NATIVE_DETAILS_BYTES &&
    integer(n.observedAtElapsedRealtimeMs) && n.evidence === 'native_effect_readback_only';
}
function validResult(r, mutation) {
  return plainRecord(r) && Object.keys(r).every(k => RESULT_KEYS.includes(k)) && r.protocol === 'ebiseo_audio_v1' && r.schemaVersion === 2 &&
    r.ok === true && r.accepted === true && r.mutation === mutation && typeof r.stateChanged === 'boolean' &&
    r.preferencesSaved === mutation && typeof r.engineConfirmed === 'boolean' && typeof r.releaseConfirmed === 'boolean' &&
    r.code === (mutation ? 'PREFERENCES_SAVED' : 'STATUS') && r.runtimeReady === true && r.controlledSourceId === SOURCE &&
    text(r.message, 8192, false) && text(r.runtimeError, 256) && text(r.coordinatorError, 256) && plainRecord(r.lifecycle) &&
    (r.nowPlaying === null || plainRecord(r.nowPlaying)) && (r.sessionConnection === null || plainRecord(r.sessionConnection)) &&
    (!Object.hasOwn(r, 'automaticReplayAllowed') || r.automaticReplayAllowed === false) &&
    (!Object.hasOwn(r, 'audioEvidenceChangedBeforeResponse') || r.audioEvidenceChangedBeforeResponse === false) &&
    exactKeys(r.activation, ['armed','status','applicationVerified']) && typeof r.activation.armed === 'boolean' &&
    ACTIVATIONS.includes(r.activation.status) && typeof r.activation.applicationVerified === 'boolean' &&
    validPreferences(r.preferences) && validDecision(r.decision) && validNative(r.native);
}
function stateMatches(r) {
  const d = r.decision, a = r.activation;
  if (a.armed !== r.preferences.enabled) return false;
  if (!a.armed) return d.status === 'OFF' && a.status === 'OFF' && !a.applicationVerified && !r.engineConfirmed && d.target === null && !d.requiresApply;
  if (d.status === 'ENGINE_CONFIRMED') return a.status === 'ACTIVE' && a.applicationVerified && r.engineConfirmed && d.target !== null && !d.requiresApply && d.releaseConfirmed;
  if (a.applicationVerified || r.engineConfirmed) return false;
  if (d.status === 'PENDING') return a.status === 'APPLYING' && d.target !== null && d.requiresApply;
  if (d.target !== null || d.requiresApply) return false;
  if (d.status === 'SELECTED') return ['WAITING_FOR_PLAYBACK','WAITING_FOR_SESSION'].includes(a.status);
  if (d.status === 'UNAVAILABLE') return a.status === (['CONTENT_UNVERIFIED','PROCESSING_PATH_UNAVAILABLE'].includes(d.reason) ? 'WAITING_FOR_SESSION' : 'UNAVAILABLE');
  return false;
}
function desiredSettingsMatch(expected, p) {
  switch (expected.action) {
    case 'start': return p.enabled && p.manual_scope === 'AUTO';
    case 'stop': return p.enabled === false;
    case 'automatic': return p.manual_scope === 'AUTO';
    case 'enabled': return p.enabled === expected.enabled;
    case 'environment': return p.environment === expected.environment;
    case 'preset': return p.manual_scope === (expected.scope === 'locked' ? 'LOCKED' : 'CURRENT_ITEM') && p.manual_tone?.preset === expected.preset;
    default: return false;
  }
}
function profileMatches(r) {
  const p = r.preferences, d = r.decision;
  if (r.activation.armed !== p.enabled || d.manualScope !== p.manual_scope || d.environment !== p.environment ||
      r.releaseConfirmed !== d.releaseConfirmed || d.releaseRequired === d.releaseConfirmed) return false;
  if (p.manual_scope !== 'AUTO') {
    if (!toneEqual(p.manual_tone, d.tone)) return false;
    if (p.manual_scope === 'LOCKED') return d.toneSource === 'MANUAL_LOCKED';
    return d.toneSource === 'MANUAL_CURRENT_ITEM' && d.itemVerified && p.held_source_id === d.sourceId && p.held_item_id === d.itemId;
  }
  if (!d.contentVerified) return d.toneSource === 'UNKNOWN_CONTENT_VOCAL_CLEAR' && d.genrePresetId === '' && d.tone.preset === 'vocals';
  if (d.toneSource === 'CONFIRMED_SPEECH') return d.genrePresetId === '' && d.tone.preset === 'speech';
  return d.toneSource === 'VERIFIED_GENRE_TAG' && PRESETS.has(d.genrePresetId) && d.tone.preset === d.genrePresetId;
}

/** JSON.parse plus an exact bounded shape and duplicate-key rejection; no coercion/eval. */
function parseDetails(raw) {
  if (typeof raw !== 'string' || !raw.length || Buffer.byteLength(raw, 'utf8') > MAX_NATIVE_DETAILS_BYTES) return null;
  let value;
  try {
    value = JSON.parse(raw);
    const stack = [], tokens = /"(?:\\[\s\S]|[^"\\])*"|[{}\[\]:,]/gu;
    for (let match; (match = tokens.exec(raw));) {
      const token = match[0];
      if (token === '{') stack.push(new Set());
      else if (token === '[') stack.push(null);
      else if (token === '}' || token === ']') stack.pop();
      else if (token[0] === '"' && /^\s*:/u.test(raw.slice(tokens.lastIndex))) {
        const key = JSON.parse(token), keys = stack.at(-1);
        if (!(keys instanceof Set) || keys.has(key)) return null;
        keys.add(key);
      }
    }
  } catch { return null; }
  if (!exactKeys(value, DETAIL_KEYS) || value.engine !== 'Android Equalizer hardware-band mapping' ||
      !finite(value.requestedHeadroomDbBeforeHardwareClamp) || value.maxReadbackToleranceDb !== 0.5 ||
      !range(value.spaceRequested, 0, 100) || typeof value.spaceEnabled !== 'boolean' ||
      !integer(value.spaceMode, 0, 4) || !range(value.spaceStrength, 0, 100) ||
      value.audibilityVerified !== false || value.dolbyVerified !== false ||
      !Array.isArray(value.bands) || value.bands.length < 1 || value.bands.length > 64) return null;
  const frequencies = new Set();
  for (const band of value.bands) {
    if (!exactKeys(band, ['frequencyHz','requestedMillibels','actualMillibels']) || !finite(band.frequencyHz) || band.frequencyHz <= 0 ||
        frequencies.has(band.frequencyHz) || !integer(band.requestedMillibels, -32768, 32767) ||
        !integer(band.actualMillibels, -32768, 32767) || Math.abs(band.actualMillibels - band.requestedMillibels) > 50) return null;
    frequencies.add(band.frequencyHz);
  }
  return value;
}
function currentRouteMatches(r) {
  const d = r.decision, s = r.sessionConnection, m = r.nowPlaying;
  if (!d.sourceVerified || d.sourceId !== SOURCE || !validTarget(d.target) || !plainRecord(s) ||
      s.provider !== 'android_cooperating_audio_session' || s.sourcePackage !== SOURCE || s.running !== true ||
      s.processingRouteAvailable !== true || s.verifiedSessionPresent !== true || s.playing !== true ||
      s.routeId !== d.target.routeId || s.audioSessionId !== d.target.sessionId || s.routePath !== d.target.path ||
      s.contentVerified !== d.contentVerified || s.itemVerified !== d.itemVerified || s.profileApplied !== d.contentVerified ||
      s.mappedGenrePreset !== d.genrePresetId || typeof s.globalMixFallbackActive !== 'boolean') return false;
  // A catalogue mediaId is never compared with a playback-occurrence itemId.
  if (d.itemVerified ? !text(d.itemId, 1024, false) : d.itemId !== '') return false;
  if (m !== null && (!plainRecord(m) || m.sourcePackage !== SOURCE || m.permissionAccessVerified !== true ||
      !integer(m.revision, 1) || !integer(m.mediaControllerGeneration, 1) || !integer(m.observedAtElapsedRealtimeMs) ||
      m.observedAtElapsedRealtimeMs > r.native.observedAtElapsedRealtimeMs)) return false;
  if (d.target.path === 'GLOBAL_OUTPUT_MIX') {
    return s.globalMixFallbackActive === true && s.globalMixFallbackEligible === true && d.effectiveWidth === 0 &&
      m !== null && m.status === 'PLAYING' && m.youtubeMusicSessionCount === 1 && m.playingSessionCount === 1 &&
      m.remotePlayback === false && m.otherAppSessionsPresent === false;
  }
  return s.globalMixFallbackActive === false && s.receiverRegistered === true && s.standardContractCorrelated === true;
}
function isoCompletion(job, now) {
  const v = job?.completedAt;
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/u.test(v)) return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) && integer(now) && ms <= now ? v : null;
}

/** Native values only. Authentication and passive job lookup belong to native-observations.mjs. */
export function projectAudioObservation({commandJob, statusJob, expected, now} = {}) {
  if (!plainRecord(commandJob) || !plainRecord(statusJob)) return null;
  const observedAt = isoCompletion(statusJob, now);
  const rawCode = plainRecord(statusJob.result) && plainRecord(statusJob.result.native) ? statusJob.result.native.code : null;
  const nativeCode = code(rawCode) ? rawCode : null;
  const result = (state, label, detail, values = []) => ({state, label, detail, values, nativeCode, observedAt});
  const unknown = () => result('unknown', '적용 결과 미확인', '현재 요청과 연결된 원래 음향 엔진의 설정·세션·읽기 결과를 모두 확인하지 못했습니다.');
  let command;
  try { command = normalizeAudioCommand(expected); } catch { return unknown(); }
  if (isReadCommand(command) || !observedAt) return unknown();
  const before = commandJob.result, after = statusJob.result;
  if (!validResult(before, true) || !validResult(after, false) || after.stateChanged !== false ||
      !desiredSettingsMatch(command, before.preferences) || !preferencesEqual(before.preferences, after.preferences) ||
      !profileMatches(before) || !profileMatches(after) || !stateMatches(before) || !stateMatches(after) || before.decision.epoch !== after.decision.epoch ||
      after.decision.revision < before.decision.revision ||
      after.native.observedAtElapsedRealtimeMs < before.native.observedAtElapsedRealtimeMs) return unknown();
  const d = after.decision, p = after.preferences, a = after.activation;
  const disable = command.action === 'stop' || (command.action === 'enabled' && command.enabled === false);
  if (!p.enabled) {
    if (d.status !== 'OFF' || d.reason !== 'USER_BYPASS_SELECTED' || a.status !== 'OFF' || a.applicationVerified !== false ||
        after.engineConfirmed !== false || d.target !== null || d.requiresApply !== false || d.effectiveWidth !== 0) return unknown();
    if (disable && after.releaseConfirmed && after.native.code === 'OWNED_EFFECTS_RELEASED' &&
        after.native.details === '' && after.native.observedAtElapsedRealtimeMs > 0)
      return result('applied', '효과 해제 확인', '원래 음향 엔진이 이 모듈의 EQ 효과를 해제한 결과를 확인했습니다. 음악 재생 상태와는 별도입니다.', [{label:'EQ 효과',value:'해제 확인'}]);
    if (disable) return unknown();
    return result('accepted', '설정 저장 확인', '선택한 음향 설정은 저장되었으며 EQ는 꺼짐으로 선택되어 있습니다.', [{label:'EQ 켜짐 선택',value:'꺼짐'}]);
  }
  if (d.status === 'ENGINE_CONFIRMED') {
    if (d.reason !== 'ENGINE_READBACK_CONFIRMED' || a.status !== 'ACTIVE' || a.applicationVerified !== true ||
        after.engineConfirmed !== true || after.releaseConfirmed !== true || d.requiresApply !== false ||
        after.coordinatorError !== '' || !['NATIVE_PLAN_READBACK_CONFIRMED','NATIVE_CONTINUITY_READBACK_CONFIRMED'].includes(after.native.code) ||
        after.native.observedAtElapsedRealtimeMs <= 0 || !currentRouteMatches(after)) return unknown();
    const details = parseDetails(after.native.details);
    if (!details || details.spaceRequested !== d.effectiveWidth ||
        (d.effectiveWidth > 0 ? (!details.spaceEnabled || ![2,4].includes(details.spaceMode) ||
          Math.abs(details.spaceStrength * 10 - Math.round(details.spaceStrength * 10)) > 0.000001 ||
          Math.abs(details.spaceStrength * 10 - Math.round(d.effectiveWidth * 10)) > 1.000001) :
          (details.spaceEnabled || details.spaceMode !== 0 || details.spaceStrength !== 0))) return unknown();
    return result('applied', 'EQ 적용 확인', '현재 음향 세션에서 원래 엔진의 EQ 활성 상태와 밴드 읽기 결과를 확인했습니다. 실제 청감·Dolby 여부는 미확인입니다.',
      [{label:'EQ 효과',value:'활성 확인'},{label:'확인한 EQ 밴드',value:details.bands.length + '개'},
        {label:'음향 경로',value:d.target.path === 'GLOBAL_OUTPUT_MIX' ? '전체 출력 · 스테레오' : '확인된 재생 세션'},
        {label:'곡 식별',value:d.itemVerified ? '재생 발생 확인' : '미확인'},{label:'실제 청감·Dolby',value:'미확인'}]);
  }
  if (a.applicationVerified || after.engineConfirmed) return unknown();
  if (d.status === 'PENDING' && a.status === 'APPLYING' && d.target !== null && d.requiresApply)
    return result('waiting', 'EQ 적용 확인 중', '음향 설정은 저장되었고 원래 엔진의 실제 읽기 결과를 기다리고 있습니다.');
  if (d.status === 'SELECTED' && ['WAITING_FOR_PLAYBACK','WAITING_FOR_SESSION'].includes(a.status) && d.target === null)
    return result('waiting', a.status === 'WAITING_FOR_PLAYBACK' ? '재생 대기' : '음향 연결 대기', 'EQ 켜짐 선택은 저장되었고 확인된 재생·음향 연결을 기다리고 있습니다.');
  if (d.status === 'UNAVAILABLE' && ['CONTENT_UNVERIFIED','PROCESSING_PATH_UNAVAILABLE'].includes(d.reason) && a.status === 'WAITING_FOR_SESSION' && d.target === null)
    return result('waiting', '음향 연결 대기', '선택한 설정을 적용할 음향 연결은 아직 확인되지 않았습니다.');
  return unknown();
}
