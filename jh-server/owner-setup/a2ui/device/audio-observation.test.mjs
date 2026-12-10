import test from 'node:test';
import assert from 'node:assert/strict';
import {AUDIO_NATIVE_CONTRACT, MAX_NATIVE_DETAILS_BYTES, projectAudioObservation} from './audio-observation.mjs';
import {normalizeAudioCommand} from '../../ebiseo-audio-v05/audio-contract.mjs';

// Synthetic schema fixtures only. These are not Android execution/readback evidence.
const source = 'com.google.android.apps.youtube.music';
const now = Date.parse('2026-12-10T05:00:01.000Z');
const tone = preset => ({preset, gains: Array(10).fill(0), preamp: 0, bass: 0, width: 0});
function details() {
  return {engine:'Android Equalizer hardware-band mapping', requestedHeadroomDbBeforeHardwareClamp:0,
    bands:[{frequencyHz:60,requestedMillibels:0,actualMillibels:0},{frequencyHz:1000,requestedMillibels:0,actualMillibels:0}],
    maxReadbackToleranceDb:0.5,spaceRequested:0,spaceEnabled:false,spaceMode:0,spaceStrength:0,audibilityVerified:false,dolbyVerified:false};
}
function nativeResult(mutation) {
  return {schemaVersion:2, protocol:'ebiseo_audio_v1', ok:true, accepted:true, mutation, stateChanged:mutation,
    preferencesSaved:mutation, engineConfirmed:true, releaseConfirmed:true, code:mutation?'PREFERENCES_SAVED':'STATUS',
    message:'합성 음향 결과', runtimeReady:true, runtimeError:'', controlledSourceId:source,
    lifecycle:{owner:'existing_jh_android_service',gptForegroundRequired:false,fixedPlaybackExpiryEnabled:false,
      stopAffectsMusicPlayback:false,startRequiresMusicPlayback:false,startLaunchesPlayer:false,observerContinuesWhileEqOff:true},
    nowPlaying:{source:'synthetic-metadata',sourcePackage:source,status:'PLAYING',revision:4,mediaControllerGeneration:1,
      observedAtElapsedRealtimeMs:1900,title:'합성 음원 A',artist:'가상 연주자',mediaId:'synthetic-catalogue-id',
      permissionAccessVerified:true,youtubeMusicSessionCount:1,playingSessionCount:1,remotePlayback:false,otherAppSessionsPresent:false},
    sessionConnection:{provider:'android_cooperating_audio_session',sourcePackage:source,running:true,
      processingRouteAvailable:true,verifiedSessionPresent:true,playing:true,routeId:'synthetic-audio-route',audioSessionId:0,
      routePath:'GLOBAL_OUTPUT_MIX',contentVerified:true,itemVerified:false,profileApplied:true,mappedGenrePreset:'genre-jazz',
      globalMixFallbackActive:true,globalMixFallbackEligible:true,receiverRegistered:true,standardContractCorrelated:false},
    native:{code:mutation?'NATIVE_PLAN_READBACK_CONFIRMED':'NATIVE_CONTINUITY_READBACK_CONFIRMED',
      details:JSON.stringify(details()),observedAtElapsedRealtimeMs:mutation?2000:2100,evidence:'native_effect_readback_only'},
    activation:{armed:true,status:'ACTIVE',applicationVerified:true},
    decision:{epoch:'11111111-2222-4333-8444-555555555555',revision:4,status:'ENGINE_CONFIRMED',reason:'ENGINE_READBACK_CONFIRMED',
      sourceId:source,itemId:'',sourceVerified:true,contentVerified:true,itemVerified:false,genrePresetId:'genre-jazz',
      toneSource:'MANUAL_LOCKED',environment:'stereo',manualScope:'LOCKED',requestedWidth:0,effectiveWidth:0,systemSpatialHold:false,
      requiresApply:false,releaseRequired:false,releaseConfirmed:true,target:{routeId:'synthetic-audio-route',sessionId:0,path:'GLOBAL_OUTPUT_MIX'},tone:tone('flat')},
    preferences:{schema_version:1,enabled:true,environment:'stereo',manual_scope:'LOCKED',held_source_id:'',held_item_id:'',manual_tone:tone('flat')},
    coordinatorError:''};
}
function fixture() {
  return {commandJob:{type:'ebiseo_audio_command',completedAt:'2026-12-10T05:00:00.100Z',result:nativeResult(true)},
    statusJob:{type:'ebiseo_audio_status',completedAt:'2026-12-10T05:00:00.500Z',result:nativeResult(false)},
    expected:normalizeAudioCommand({action:'preset',preset:'flat',scope:'locked'}),now};
}
function alterDetails(f, fn) {
  const d = JSON.parse(f.statusJob.result.native.details); fn(d); f.statusJob.result.native.details = JSON.stringify(d);
}
function eachResult(f, fn) { fn(f.commandJob.result); fn(f.statusJob.result); }
function auto(f, action = 'start') {
  f.expected = normalizeAudioCommand({action});
  eachResult(f, r => {
    r.preferences.manual_scope='AUTO'; r.preferences.manual_tone=null;
    r.decision.manualScope='AUTO'; r.decision.toneSource='VERIFIED_GENRE_TAG'; r.decision.tone=tone('genre-jazz');
  });
  return f;
}
function stopped(f, action = 'stop') {
  f.expected=normalizeAudioCommand(action==='enabled'?{action,enabled:false}:{action});
  eachResult(f,r=>{
    r.preferences.enabled=false; r.engineConfirmed=false; r.activation={armed:false,status:'OFF',applicationVerified:false};
    Object.assign(r.decision,{status:'OFF',reason:'USER_BYPASS_SELECTED',target:null,effectiveWidth:0,requiresApply:false});
    r.native.code='OWNED_EFFECTS_RELEASED'; r.native.details='';
  });
  return f;
}

test('historical native contract projects exact current readback without mutating jobs or exposing identifiers', () => {
  const f=fixture(), before=structuredClone(f), result=projectAudioObservation(f);
  assert.equal(AUDIO_NATIVE_CONTRACT,'jh175-ebiseo059-fix4/schemaVersion2');
  assert.equal(result.state,'applied'); assert.equal(result.label,'EQ 적용 확인');
  assert.equal(result.observedAt,f.statusJob.completedAt);
  assert.deepEqual(f,before);
  assert.equal(Object.hasOwn(f.statusJob.result,'automaticReplayAllowed'),false,'Original normal response omits this flag');
  for (const privateValue of [source,'synthetic-audio-route','synthetic-catalogue-id',f.statusJob.result.decision.epoch])
    assert.equal(JSON.stringify(result).includes(privateValue),false);
});

test('ACTIVE, engineConfirmed and caller-style proof flags cannot replace exact native fields', () => {
  for (const field of ['native','decision','preferences','activation','sessionConnection','nowPlaying','runtimeError','coordinatorError']) {
    const f=fixture(); delete f.statusJob.result[field];
    assert.equal(projectAudioObservation(f).state,'unknown',field);
  }
  for (const mutate of [r=>{r.schemaVersion=3;},r=>{r.protocol='future_audio';},r=>{r.native.details={...details()};},
    r=>{r.native.details='';},r=>{r.native.evidence='verified_by_caller';},r=>{r.verified=true;},
    r=>{r.engineConfirmed=false;},r=>{r.activation.applicationVerified=false;},r=>{r.audioEvidenceChangedBeforeResponse=true;}]) {
    const f=fixture();mutate(f.statusJob.result);assert.equal(projectAudioObservation(f).state,'unknown');
  }
});

test('native bands enforce original inclusive 50 millibel tolerance and finite typed values', () => {
  const edge=fixture();alterDetails(edge,d=>{d.bands[0].actualMillibels=50;});assert.equal(projectAudioObservation(edge).state,'applied');
  for (const edit of [d=>{d.bands[0].actualMillibels=51;},d=>{d.bands[0].actualMillibels=false;},
    d=>{d.bands[0].actualMillibels=null;},d=>{d.bands[0].requestedMillibels=0.1;},d=>{d.maxReadbackToleranceDb=1;},
    d=>{d.bands[1].frequencyHz=d.bands[0].frequencyHz;},d=>{d.bands=[];},d=>{d.bands[0].extraProof=true;},
    d=>{d.audibilityVerified=true;},d=>{d.dolbyVerified=true;}]) {
    const f=fixture();alterDetails(f,edit);assert.equal(projectAudioObservation(f).state,'unknown');
  }
});

test('native JSON rejects oversized, malformed, duplicated and unexpected detail keys', () => {
  for (const raw of ['{', ' '.repeat(MAX_NATIVE_DETAILS_BYTES+1), JSON.stringify({...details(),nativeReadback:true}),
    JSON.stringify(details()).replace('"actualMillibels":0','"actualMillibels":900,"actualMillibels":0'),
    JSON.stringify(details()).replace('"actualMillibels":0','"actualMillibels":900,"\\u0061ctualMillibels":0')]) {
    const f=fixture();f.statusJob.result.native.details=raw;assert.equal(projectAudioObservation(f).state,'unknown');
  }
});

test('original request, full preferences and runtime epoch remain bound across independent status', () => {
  for (const edit of [f=>{f.expected={action:'preset',preset:'vocals',scope:'locked'};},
    f=>{f.statusJob.result.preferences.environment='wide';f.statusJob.result.decision.environment='wide';},
    f=>{f.statusJob.result.preferences.manual_tone.gains[0]=1;f.statusJob.result.decision.tone.gains[0]=1;},
    f=>{f.statusJob.result.decision.epoch='aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';},
    f=>{f.statusJob.result.decision.revision=3;},f=>{f.statusJob.result.native.observedAtElapsedRealtimeMs=1999;},
    f=>{f.statusJob.result.decision.manualScope='AUTO';},f=>{f.statusJob.result.stateChanged=true;}]) {
    const f=fixture();edit(f);assert.equal(projectAudioObservation(f).state,'unknown');
  }
});

test('current source, audio route, native observation and bounded global-mix eligibility must agree', () => {
  for (const edit of [r=>{r.decision.sourceId='other.player';},r=>{r.sessionConnection.routeId='different-route';},
    r=>{r.sessionConnection.audioSessionId=1;},r=>{r.sessionConnection.mappedGenrePreset='genre-rock';},
    r=>{r.sessionConnection.contentVerified=false;},r=>{r.sessionConnection.processingRouteAvailable=false;},
    r=>{r.nowPlaying.sourcePackage='other.player';},r=>{r.nowPlaying.observedAtElapsedRealtimeMs=2200;},
    r=>{r.nowPlaying.otherAppSessionsPresent=true;},r=>{r.nowPlaying.remotePlayback=true;},
    r=>{r.nowPlaying.youtubeMusicSessionCount=2;},r=>{r.nowPlaying.status='PAUSED';},
    r=>{r.sessionConnection.globalMixFallbackEligible=false;}]) {
    const f=fixture();edit(f.statusJob.result);assert.equal(projectAudioObservation(f).state,'unknown');
  }
  const standard=fixture();eachResult(standard,r=>{
    Object.assign(r.decision.target,{sessionId:7,path:'COOPERATING'});
    Object.assign(r.sessionConnection,{audioSessionId:7,routePath:'COOPERATING',globalMixFallbackActive:false,
      globalMixFallbackEligible:false,standardContractCorrelated:true});
  });
  assert.equal(projectAudioObservation(standard).state,'applied');
});

test('AUTO permits newer current plans while preserving the same request and source-verified profile', () => {
  const f=auto(fixture());
  f.statusJob.result.decision.revision=5;
  f.statusJob.result.decision.tone=tone('genre-rock');f.statusJob.result.decision.genrePresetId='genre-rock';
  f.statusJob.result.sessionConnection.mappedGenrePreset='genre-rock';
  f.statusJob.result.nowPlaying.mediaId='synthetic-next-catalogue-id';
  assert.equal(projectAudioObservation(f).state,'applied');
  f.statusJob.result.decision.toneSource='MANUAL_LOCKED';assert.equal(projectAudioObservation(f).state,'unknown');
  const fallback=auto(fixture(),'automatic');eachResult(fallback,r=>{
    r.decision.contentVerified=false;r.decision.genrePresetId='';r.decision.toneSource='UNKNOWN_CONTENT_VOCAL_CLEAR';r.decision.tone=tone('vocals');
    Object.assign(r.sessionConnection,{contentVerified:false,profileApplied:false,mappedGenrePreset:''});
  });
  assert.equal(projectAudioObservation(fallback).state,'applied','Verified session-only engine is not falsely described as a verified song');
});

test('CURRENT_ITEM never substitutes catalogue metadata for the held playback occurrence', () => {
  const f=fixture();f.expected=normalizeAudioCommand({action:'preset',preset:'flat',scope:'current_item'});
  eachResult(f,r=>{
    Object.assign(r.preferences,{manual_scope:'CURRENT_ITEM',held_source_id:source,held_item_id:'synthetic-held-occurrence'});
    Object.assign(r.decision,{manualScope:'CURRENT_ITEM',toneSource:'MANUAL_CURRENT_ITEM',itemVerified:true,itemId:'synthetic-other-occurrence'});
    r.sessionConnection.itemVerified=true;r.nowPlaying.mediaId='synthetic-held-occurrence';
  });
  assert.equal(projectAudioObservation(f).state,'unknown');
  eachResult(f,r=>{r.decision.itemId='synthetic-held-occurrence';r.decision.itemVerified=false;r.sessionConnection.itemVerified=false;});
  assert.equal(projectAudioObservation(f).state,'unknown','The real FIX4 provider has no verified playback-occurrence ID');
});

test('space readback is independent of EQ bands and global mix stays stereo only', () => {
  const f=fixture();eachResult(f,r=>{
    r.preferences.environment='wide';r.decision.environment='wide';r.decision.requestedWidth=35;r.decision.effectiveWidth=35;
    Object.assign(r.decision.target,{sessionId:7,path:'COOPERATING'});
    Object.assign(r.sessionConnection,{audioSessionId:7,routePath:'COOPERATING',globalMixFallbackActive:false,globalMixFallbackEligible:false,standardContractCorrelated:true});
    const d=details();Object.assign(d,{spaceRequested:35,spaceEnabled:true,spaceMode:2,spaceStrength:35.1});r.native.details=JSON.stringify(d);
  });
  assert.equal(projectAudioObservation(f).state,'applied');
  for (const edit of [d=>{d.spaceStrength=35.2;},d=>{d.spaceMode=1;},d=>{d.spaceEnabled=false;},d=>{d.spaceRequested=34;}]) {
    const changed=structuredClone(f);alterDetails(changed,edit);assert.equal(projectAudioObservation(changed).state,'unknown');
  }
  const global=fixture();global.statusJob.result.decision.effectiveWidth=35;
  assert.equal(projectAudioObservation(global).state,'unknown');
});

test('stop requires original effect-release evidence; other saved settings do not turn an off engine on', () => {
  for (const action of ['stop','enabled']) {
    const f=stopped(fixture(),action);assert.equal(projectAudioObservation(f).label,'효과 해제 확인');
    const changed=structuredClone(f);changed.statusJob.result.native.code='RELEASE_UNCONFIRMED';
    assert.equal(projectAudioObservation(changed).state,'unknown');
    const absent=structuredClone(f);absent.statusJob.result.releaseConfirmed=false;absent.statusJob.result.decision.releaseConfirmed=false;
    absent.statusJob.result.decision.releaseRequired=true;assert.equal(projectAudioObservation(absent).state,'unknown');
  }
  const saved=stopped(fixture());saved.expected=normalizeAudioCommand({action:'preset',preset:'flat',scope:'locked'});
  assert.equal(projectAudioObservation(saved).state,'accepted');
});

test('waiting remains waiting and contradicted success flags remain unknown', () => {
  const f=auto(fixture());eachResult(f,r=>{
    Object.assign(r,{engineConfirmed:false,releaseConfirmed:false});
    Object.assign(r.decision,{status:'PENDING',reason:'NATIVE_APPLICATION_REQUIRED',requiresApply:true,releaseRequired:true,releaseConfirmed:false});
    r.activation={armed:true,status:'APPLYING',applicationVerified:false};
  });
  assert.equal(projectAudioObservation(f).state,'waiting');
  f.statusJob.result.engineConfirmed=true;assert.equal(projectAudioObservation(f).state,'unknown');
  assert.equal(projectAudioObservation({}),null);
  const future=fixture();future.statusJob.completedAt='2026-12-10T05:01:00.000Z';assert.equal(projectAudioObservation(future).state,'unknown');
});
