import {displayedChoiceMatches} from '../numbered-choice.mjs';
import {menuScopeMatches} from '../menu-scope.mjs';
/** Settings projection and exact handoff binding; no command, job or device IO. */
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {compileSettings, MODES, EFFECTS} from './vendor/camera/compile-settings.mjs';
import {normalizeAudioCommand, isReadCommand} from '../../ebiseo-audio-v05/audio-contract.mjs';
import {ASSISTANT_LABELS, DEVICE_MODEL_SCHEMA, MAX_DEVICE_REQUEST_BYTES,
  createDeviceRequestSchema, createDeviceSelectionSchema, createDeviceObservationSchema} from './request-schema.mjs';

const requestSchema = createDeviceRequestSchema(z), selectionSchema = createDeviceSelectionSchema(z);
const observationSchema = createDeviceObservationSchema(z);
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(v));
const fail = code => {throw Object.assign(Error('A2UI_DEVICE_' + code), {code: 'A2UI_DEVICE_' + code});};
export const canonicalDeviceValue = v => Array.isArray(v) ? '[' + v.map(canonicalDeviceValue).join(',') + ']'
  : object(v) ? '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonicalDeviceValue(v[k])).join(',') + '}' : JSON.stringify(v);
const hash = value => createHash('sha256').update(canonicalDeviceValue(value)).digest('hex');
export const deviceContextBinding = (key, model) => createHash('sha256')
  .update(key + '\n' + model.taskId + '\n' + model.sourceRevision).digest('hex');

function assertJson(input, max = MAX_DEVICE_REQUEST_BYTES) {
  let nodes = 0;
  const seen = new Set();
  const visit = (value, depth) => {
    if (++nodes > 5000 || depth > 12) fail('DATA_LIMIT');
    if (value === null || typeof value === 'boolean') return;
    if (typeof value === 'string') {if (value.length > 4096) fail('DATA_LIMIT'); return;}
    if (typeof value === 'number') {if (!Number.isFinite(value)) fail('INVALID_JSON'); return;}
    if ((!Array.isArray(value) && !object(value)) || seen.has(value)) fail('INVALID_JSON');
    seen.add(value);
    const keys = Reflect.ownKeys(value);
    if (Array.isArray(value) && (keys.length !== value.length + 1 || Object.keys(value).length !== value.length)) fail('INVALID_JSON');
    for (const key of keys) {
      if (Array.isArray(value) && key === 'length') continue;
      if (typeof key !== 'string' || ['__proto__', 'constructor', 'prototype'].includes(key)) fail('UNSAFE_KEY');
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) fail('INVALID_JSON');
      visit(descriptor.value, depth + 1);
    }
    seen.delete(value);
  };
  visit(input, 0);
  if (Buffer.byteLength(JSON.stringify(input), 'utf8') > max) fail('DATA_LIMIT');
}

function time(value) {
  const at = Date.parse(value), date = value.slice(0, 10), start = Date.parse(date + 'T00:00:00Z');
  if (!Number.isFinite(at) || !Number.isFinite(start) || new Date(start).toISOString().slice(0, 10) !== date) fail('TIME_INVALID');
  return at;
}
function reference(value) {
  if (/^https?:/i.test(value)) {
    let u; try {u = new URL(value);} catch {fail('SOURCE_INVALID');}
    if (u.protocol !== 'https:' || u.username || u.password || [...u.searchParams.keys()]
      .some(k => /token|secret|api.?key|service.?key|password|credential/i.test(k))) fail('SOURCE_INVALID');
  }
}

export function validateDeviceRequest(input) {
  assertJson(input);
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) fail('REQUEST_INVALID');
  const request = parsed.data;
  if (time(request.source.observedAt) < time(request.source.recordedAt)) fail('TIME_MISMATCH');
  reference(request.source.ref);
  if (new Set(request.options.map(o => o.id)).size !== request.options.length) fail('DUPLICATE_OPTION');
  const options = request.options.map(option => {
    const sources = option.sources ?? [];
    if (new Set(sources.map(s => s.ref)).size !== sources.length) fail('DUPLICATE_SOURCE');
    sources.forEach(s => reference(s.ref));
    if (request.domain === 'camera') {
      const compiled = compileSettings(option.settings);
      if (!compiled.ok) fail('SETTINGS_INVALID');
      return {...option, sources, compiled};
    }
    let command;
    try {command = normalizeAudioCommand(option.command);} catch {fail('AUDIO_COMMAND_INVALID');}
    if (isReadCommand(command)) fail('AUDIO_COMMAND_INVALID');
    return {...option, sources, command};
  });
  const ids = new Set(options.map(o => o.id));
  if (request.selectedOptionId != null && !ids.has(request.selectedOptionId) ||
      request.execution != null && !ids.has(request.execution.optionId)) fail('SELECTION_INVALID');
  if (request.execution && request.selectedOptionId != null && request.selectedOptionId !== request.execution.optionId)
    fail('EXECUTION_OPTION_MISMATCH');
  return {...request, options};
}

const audioLabels = {
  start: 'EQ 켜기 · 자동', stop: 'EQ 끄기', automatic: '자동 설정', preset: '프리셋', environment: '듣기 환경', enabled: 'EQ 켜짐 선택'
};
const intensityLabels = {subtle: '약하게', standard: '기본', strong: '강하게', natural: '자연스럽게'};
const presets = {'genre-rock':'록', 'genre-ballad':'발라드', 'genre-edm':'EDM', 'genre-jazz':'재즈',
  'genre-classical':'클래식', 'genre-trot':'트로트', 'genre-pop':'팝', 'genre-hiphop':'힙합', vocals:'보컬',
  live:'라이브', deepbass:'저음', energy:'활기', instruments:'악기', night:'야간', speech:'말소리', flat:'기본', photo:'사진'};
const environments = {preset:'프리셋 기준',stereo:'스테레오',wide:'넓게',surround:'서라운드',system:'시스템'};
function displayFields(domain, option) {
  if (domain === 'camera') return [
    {label:'촬영 모드',value:option.settings.mode === null ? '현재 모드 유지' : MODES[option.settings.mode]},
    {label:'색감',value:option.settings.effects.length ? option.settings.effects.map(e => EFFECTS[e]).join(' · ') : '현재 색감 유지'},
    {label:'강도',value:option.settings.effects.length ? intensityLabels[option.settings.intensity] : '현재 강도 유지'}
  ];
  const c = option.command, fields = [{label:'설정',value:audioLabels[c.action]}];
  if (c.action === 'preset') fields.push({label:'프리셋',value:presets[c.preset]}, {label:'적용 범위',value:c.scope === 'locked' ? '선택 고정' : '현재 곡'});
  if (c.action === 'environment') fields.push({label:'듣기 환경',value:environments[c.environment]});
  if (c.action === 'automatic') fields.push({label:'음원',value:c.target === 'youtube_music' ? '유튜브 뮤직' : '기존 설정 음원'});
  if (c.action === 'enabled') fields.push({label:'EQ 선택',value:c.enabled ? '켜기' : '끄기'});
  return fields;
}

export function emptyDeviceObservation({execution = null, now = Date.now()} = {}) {
  return {state: execution ? 'unknown' : 'not_requested', label: execution ? '기기 적용 미확인' : '설정 선택 대기',
    detail: execution ? '같은 요청의 기기 응답을 확인할 수 없습니다. 기존 결과부터 확인합니다.' : '설정을 고르고 검토한 뒤 적용을 요청할 수 있습니다.',
    optionId: execution?.optionId ?? null, requestBinding: null, requestedAt: null, observedAt: null,
    checkedAt: new Date(now).toISOString(), values: [], nativeCode: null, source: 'none', automaticReplayAllowed: false};
}

function bindingKey(value) {if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) fail('AUTHENTICATED_BINDING_REQUIRED');}
function projection(request, key, observation) {
  const {domain, source, taskDigest, target, options} = request;
  const identity = {ref:source.ref,ownerScope:source.ownerScope,threadId:source.threadId,taskId:source.taskId};
  const sourceRevision = hash({domain,identity,taskDigest,target,options});
  return {schema:DEVICE_MODEL_SCHEMA,taskId:'device-'+hash({key,domain,identity,target:target.deviceId}), sourceRevision,
    domain,assistantLabel:ASSISTANT_LABELS[domain],
    source:{...source,freshness:'snapshot_only',freshnessLabel:'설정안 원자료 · 기기 응답은 별도로 확인'},
    target:{platform:target.platform,label:target.label},
    options:options.map(o => ({id:o.id,label:o.label,fields:displayFields(domain,o),sources:o.sources})),
    selectedOptionId:request.selectedOptionId ?? request.execution?.optionId ?? null, observation,
    readOnly:true,authorizesExecution:false,dispatchesTools:false,changesPersistentState:false};
}

export function buildDeviceModel(input, {bindingKey: key, readObservation, now} = {}) {
  bindingKey(key);
  const request = validateDeviceRequest(input);
  let observation = emptyDeviceObservation({execution:request.execution,now:now ?? Date.now()});
  if (request.execution && typeof readObservation === 'function') {
    const option = request.options.find(o => o.id === request.execution.optionId);
    const provided = readObservation({ownerDigest:key,domain:request.domain,deviceId:request.target.deviceId,
      taskDigest:request.taskDigest,commandId:request.execution.commandId,optionId:option.id,
      expected:request.domain === 'camera' ? option.compiled : option.command});
    const parsed = observationSchema.safeParse(provided);
    if (!parsed.success || parsed.data.optionId !== option.id) fail('HOST_OBSERVATION_INVALID');
    observation = parsed.data;
    const checked = time(observation.checkedAt), current = now ?? Date.now();
    if (checked > current || observation.requestedAt !== null && time(observation.requestedAt) > checked ||
        observation.observedAt !== null && time(observation.observedAt) > checked) fail('HOST_OBSERVATION_INVALID');
    if (observation.state === 'applied' && (observation.source !== 'host_jobs' || observation.requestBinding === null ||
        observation.observedAt === null || observation.requestedAt === null ||
        time(observation.observedAt) < time(observation.requestedAt) || current - time(observation.observedAt) > 60000))
      fail('HOST_OBSERVATION_INVALID');
  }
  return projection(request,key,observation);
}

export function resolveDeviceSelection(input, selectionInput, {bindingKey:key} = {}) {
  bindingKey(key);
  const request = validateDeviceRequest(input);
  const model = projection(request,key,emptyDeviceObservation());
  assertJson(selectionInput,16384);
  const parsed = selectionSchema.safeParse(selectionInput);
  if (!parsed.success) fail('SELECTION_INVALID');
  const selection = parsed.data;
  if (selection.taskId !== model.taskId || selection.sourceRevision !== model.sourceRevision ||
      selection.contextBinding !== deviceContextBinding(key,model)) fail('SELECTION_BINDING_MISMATCH');
  if (!displayedChoiceMatches(model.options, selection.optionId, selection.displayedChoice)) fail('DISPLAYED_CHOICE_MISMATCH');
  if (!menuScopeMatches('jh_a2ui_device',model,deviceContextBinding(key,model),selection.displayedChoice)) fail('MENU_SCOPE_MISMATCH');
  const option = request.options.find(o => o.id === selection.optionId);
  if (!option) fail('OPTION_NOT_FOUND');
  const nativeArguments = {device_id:request.target.deviceId,task_digest:request.taskDigest,
    ...(request.domain === 'camera' ? {request_text:option.compiled.request_text} : {command:option.command})};
  return {status:'selection_checked_against_supplied_snapshot',domain:request.domain,taskId:request.source.taskId,
    optionId:option.id,label:option.label,sourceRevision:model.sourceRevision,
    tool:request.domain === 'camera' ? 'life_android_camera_settings_v2' : 'life_android_audio_command',nativeArguments,
    requiresCurrentCommand:true,requiresResultInspection:!!request.execution,
    nextAction:request.execution ? 'inspect_existing_result' : 'existing_authorized_flow',
    authorizesExecution:false,externalExecutionAllowed:false,automaticReplayAllowed:false};
}
