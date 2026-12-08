import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {handleShootingTurn} from '../scripts/shooting-host.mjs';
import {withDeviceWriter} from '../scripts/camera-application-journal.mjs';
import {driveFor,picks,row} from './director-fixtures.mjs';

const lines=['안경테를 왼쪽 세로선에 놓도록 휴대폰을 오른쪽으로 옮기세요.',
  '렌즈 높이에 맞도록 휴대폰을 낮추세요.','안경 전체가 목표 테두리에 들어오면 멈추세요.'];
const turn={threadId:'fixture-chat',sourceRef:'fixture-message',utterance:'안경을 촬영해 줘',
  requestedLead:'camera',attachments:[{id:'glasses',role:'REFERENCE'}]};
const scope={threadId:turn.threadId,sourceRef:turn.sourceRef,deviceId:'test-device',
  commandId:'a'.repeat(32),taskDigest:'b'.repeat(64),cameraSessionRevision:1,sceneRevision:1};
const active={hostVerified:true,threadId:turn.threadId,lead:'camera',phase:'capture',status:'active',
  startBasis:'user_explicit',revision:1};
function fixture(t) {
  const directory=mkdtempSync(join(tmpdir(),'jh-abc-lang-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const drive=driveFor();
  const start={operation:'shoot',scope,turn,tasteBinding:drive.binding};
  const calls=[],ops={};let native=null,frameCount=0;
  async function ask(op,p) {
    calls.push([op,p.action]);
    if(ops[op]) return ops[op](p);
    switch(op) {
      case 'INTERPRET_SHOOTING_ROUTE': return {action:'capture',target:'capture',speechAct:'request',quote:p.utterance,targetRefs:[]};
      case 'INTERPRET_SHOOTING_LANGUAGE':return {analysis:[row()],intent:{scope:'general',direction:'안경의 윤곽을 살린다.',
        action:'create',editPaths:[],rules:[],visualRequests:[{dimension:'composition',description:'안경이 주인공이다.',degree:'standard',polarity:'seek'}]}};
      case 'DRIVE_METADATA':return drive.getMetadata(p.id);
      case 'DRIVE_READ_JSON': {const m=await drive.getMetadata(p.id),raw=await drive.readBytes(m);return {id:m.id,modifiedTime:m.modified_time,text:raw.bytes};}
      case 'DESIGN_CANDIDATES':return picks();
      case 'CURRENT_SHOOTING_SCOPE':return {...p.scope,verifiedByHost:true};
      case 'MEASURE_CONFIRMED_SUBJECT':{const g=p.referenceGoal;return {goalId:g.goalId,version:g.version,digest:g.digest,
        frameId:p.frame.frameId,sessionId:p.frame.sessionId,subjectMatched:true,
        source:{left:.3,top:.3,right:.7,bottom:.6},movementLines:lines};}
      case 'life_android_camera_goal_v1':
        if(p.action==='frame')return {verifiedByHost:true,imageReceived:true,result:{ok:true,code:'CURRENT_CAMERA_FRAME',roomBProtocol:1,previewMirrored:false,
          frameId:(++frameCount).toString(16).padStart(32,'0'),sessionId:'camera:1',aspect:.75,minZoom:1,maxZoom:5,
          mode:'GENERAL',zoom:1,style:'NATURAL@0',styleVerified:true,
          observedAtMs:Date.now(),coordinateSpace:'UPRIGHT_CROPPED_ANALYSIS_IMAGE'}};
        if(p.action==='apply'){native=p.goal;return {ok:true,code:'APPLYING',goalId:native.id};}
        assert.equal(p.action,'status');
        if(!native)return {ok:false,code:'GOAL_REQUIRED'};
        return {ok:true,status:'APPLIED_VERIFIED',code:'APPLIED_VERIFIED',appliedToCamera:true,goalId:native.id,
          frameId:native.frameId,sessionId:native.sessionId,actualZoom:native.zoom,actualMode:native.mode,actualStyle:native.style,
          movementLines:native.movementLines,roomBProtocol:1,actualPresetId:native.presetId,actualExpiresAt:native.expiresAt,
      actualTarget:native.target,guidanceDisplayed:true,autoButtonEnabled:true,subjectTrackingState:'NOT_STARTED',framingEvidence:'NONE',
      freezePending:false,subjectTracked:false,autoArmed:false,captureAttempted:false};
      case 'DELIVER_MOVEMENT_GUIDANCE':return {delivered:true,text:p.text,goalId:p.cameraGoalGuidance.goalId};
      default:throw Error('UNEXPECTED_PORT');
    }
  }
  return {start,ops,calls,directory,run:s=>handleShootingTurn(s??start,{directory,ask})};
}

function settingsV2Fixture(t) {
  const f=fixture(t),seen=[],state={applied:false};
  const plain={...turn,utterance:'지금 따뜻한 색감만 조금 줄여서 찍어 줘',attachments:[]};
  const boundScope={...scope,sessionId:'camera:1',rightWindowId:7};
  const start={...f.start,turn:plain,scope:boundScope};
  const accepted=Object.freeze({ok:true,accepted:true,code:'CAMERA_SETTINGS_ACCEPTED',
    userVisibleResult:false,automaticReplayAllowed:false,protocol:'kabiseo_camera_settings_v1'});
  f.ops.INTERPRET_SETTINGS_ONLY=()=>({action:'adjust',scope:'general',summary:'현재 따뜻함만 줄인다.',allowStyleReplacement:false,
    forbiddenEffects:[],requests:[{id:'temperature',axis:'temperature',description:'따뜻함을 조금 낮춘다.',policy:'seek',exact:false,
      comparison:{metric:'warmth',direction:'decrease'}}]});
  f.ops.PROJECT_SETTINGS_ONLY=p=>{
    assert.deepEqual(p.current,{mode:'PORTRAIT',styleToken:'WARM_TONE@55'});
    return {mode:null,style:{method:'patch',add:[],remove:[],intensity:'subtle'},
      links:[{id:'temperature',channel:'style',explanation:'현재 따뜻한 효과를 약하게 유지한다.'}]};
  };
  f.ops.life_android_camera_goal_v1=p=>{
    seen.push({...p});assert.equal(p.action,'status');
    return {ok:true,code:'V2_CAMERA_UI_STATUS',appCameraFlow:'AI_CAMERA_V2',sessionId:'camera:1',rightWindowId:7,
      actualMode:'PORTRAIT',actualStyle:state.applied?'WARM_TONE@30':'WARM_TONE@55',
      autoArmed:false,autoVisualActive:false,manualZoomOverride:false,
      cameraReadiness:{visibleRightPane:true,cameraStreaming:true,lifecycleStarted:true}};
  };
  f.ops.life_android_camera_settings_v2=p=>{seen.push({...p});state.applied=true;return accepted;};
  f.ops.READ_EXISTING_SETTINGS_RECEIPT=()=>null;
  return {...f,start,accepted,seen,state,run:s=>f.run(s??start)};
}

function settingsModeV2Fixture(t) {
  const f=settingsV2Fixture(t),read=f.ops.life_android_camera_goal_v1;
  f.start.turn={...f.start.turn,utterance:'야간 모드로 바꿔 줘'};
  f.ops.INTERPRET_SETTINGS_ONLY=()=>({action:'adjust',scope:'general',summary:'야간 모드로 바꾼다.',allowStyleReplacement:false,
    forbiddenEffects:[],requests:[{id:'mode',axis:'mode',description:'야간 모드',policy:'seek',exact:false,comparison:null}]});
  f.ops.PROJECT_SETTINGS_ONLY=()=>({mode:'NIGHT',style:null,
    links:[{id:'mode',channel:'mode',explanation:'사용자가 요청한 야간 모드'}]});
  f.ops.life_android_camera_goal_v1=p=>{const s=read(p);return f.state.applied
    ? {...s,sessionId:'camera:2',settingsPredecessorSessionId:'camera:1',actualMode:'NIGHT',actualStyle:'WARM_TONE@55'}:s;};
  f.ops.CURRENT_SHOOTING_SCOPE=p=>({...p.scope,verifiedByHost:true,sessionId:f.state.applied?'camera:2':'camera:1'});
  return f;
}

test('hub shoots through exact A/B/C binding and native readback on test ports; retry reads status only',async t=>{
  const f=fixture(t);
  const planned=await f.run({...f.start,operation:'plan'});
  assert.equal(planned.status,'GOAL_READY');assert.equal(planned.nativeVerified,false);
  assert.equal(f.calls.filter(([op])=>op.startsWith('life_android')).length,0);
  const applied=await f.run();
  assert.deepEqual(applied.decision.handoff.B,applied.decision.handoff.C);
  assert.equal(applied.status,'WAITING_USER_AUTO_BUTTON');assert.equal(applied.nativeVerified,true);
  assert.equal(applied.field.application.readback.style,'REFINED@55');
  assert.equal(applied.delivery.autoArmed,false);
  const retry=await f.run();
  assert.equal(retry.status,'NATIVE_VERIFIED_BY_STATUS');
  const g=applied.decision.handoff.B;
  const another=await f.run({...f.start,operation:'status',currentGoal:{goalId:g.goalId,version:g.version,digest:g.digest},
    turn:{...turn,sourceRef:'followup',utterance:'현재 상태 확인'},scope:{...scope,sourceRef:'followup'}});
  assert.equal(another.status,'NATIVE_VERIFIED_BY_STATUS');
  assert.equal(f.calls.filter(([,a])=>a==='apply').length,1);
  assert.equal(f.calls.filter(([,a])=>a==='frame').length,1);
  assert.equal(f.calls.filter(([op])=>op==='EDIT_EXISTING_PHOTO').length,0);
});

test('same private device writer excludes a racing capture before it can invalidate the native frame',async t=>{
  const f=fixture(t);
  await withDeviceWriter(f.directory,scope.deviceId,async()=>{
    await assert.rejects(()=>f.run(),/CAMERA_REQUEST_IN_PROGRESS/);
    assert.equal(f.calls.filter(([,action])=>action==='frame'||action==='apply').length,0);
  });
});

test('an editable current upload is a shooting reference when the user asks to take a photo',async t=>{
  const f=fixture(t);
  const result=await f.run({...f.start,operation:'plan',turn:{...turn,attachments:[{id:'upload',role:'EDITABLE'}]}});
  assert.equal(result.status,'GOAL_READY');
  assert.equal(result.decision.handoff.B.analysis.length,1);
  assert.ok(f.calls.some(([op])=>op==='INTERPRET_SHOOTING_LANGUAGE'));
  assert.ok(!f.calls.some(([op])=>op==='EDIT_EXISTING_PHOTO'||op.startsWith('life_android')));
});

test('explicit editable image handoff runs once; an unrecognized live turn never reaches any editor or phone',async t=>{
  const f=fixture(t);
  const edit={...turn,context:active,utterance:'찍어 둔 안경 사진을 보정해 줘',attachments:[{role:'EDITABLE',id:'original'}]};
  const start={operation:'shoot',turn:edit};
  f.ops.INTERPRET_SHOOTING_ROUTE=()=>({action:'edit_existing',speechAct:'request',target:'existing_photo',quote:edit.utterance,targetRefs:['original']});
  f.ops.EDIT_EXISTING_PHOTO=p=>({targetRefs:p.targetRefs,accepted:true});
  assert.equal((await f.run({...start,operation:'plan'})).status,'EXPLICIT_EXISTING_PHOTO_EDIT');
  assert.equal((await f.run(start)).status,'EDIT_DISPATCHED');
  assert.equal((await f.run(start)).status,'EDIT_HANDOFF_ALREADY_ISSUED');
  f.ops.INTERPRET_SHOOTING_ROUTE=()=>{throw Error('MODEL_UNAVAILABLE');};
  const failed=await f.run({...start,turn:{...edit,sourceRef:'no-interpretation'}});
  assert.equal(failed.owner,'camera');assert.equal(failed.nativeVerified,false);
  assert.equal(f.calls.filter(([op])=>op==='EDIT_EXISTING_PHOTO').length,1);
  assert.equal(f.calls.filter(([op])=>op.startsWith('life_android')).length,0);
});

test('settings-only gate correlates the real native payload shape and reads the original receipt after a new user turn',async t=>{
  const f=fixture(t);
  const plain={...turn,utterance:'은은한 상점 광고처럼 찍어',attachments:[]};
  const start={...f.start,turn:plain};
  f.ops.INTERPRET_SETTINGS_ONLY=()=>({action:'adjust',scope:'general',summary:'절제된 매장 광고의 전체 인상',allowStyleReplacement:true,
    forbiddenEffects:[],requests:[{id:'s',axis:'look',description:'전체 톤을 절제한다.',policy:'seek',exact:false,comparison:null}]});
  f.ops.PROJECT_SETTINGS_ONLY=()=>({mode:null,style:{method:'replace',add:['REFINED'],remove:[],intensity:'subtle'},
    links:[{id:'s',channel:'style',explanation:'약한 정돈 프리셋을 쓴다.'}]});
  const native={ok:true,code:'CAMERA_SETTINGS_APPLIED',resultVerified:true,automaticReplayAllowed:false};
  let original=null;
  f.ops.life_android_camera_settings_v2=p=>{original=p;return native;};
  f.ops.READ_EXISTING_SETTINGS_RECEIPT=()=>({tool:'life_android_camera_settings_v2',verifiedByHost:true,toolArgs:original,
    scope:{threadId:scope.threadId,deviceId:scope.deviceId,cameraSessionRevision:scope.cameraSessionRevision},result:native});
  const r=await f.run(start);
  assert.equal(r.status,'NATIVE_SETTINGS_VERIFIED');assert.deepEqual(r.readback.verifiedExpected,{styleToken:'REFINED@30'});
  assert.deepEqual(r.readback.nativeReportedValues,{});
  const next={...start,turn:{...plain,sourceRef:'status-turn',utterance:'확인됐어?'},scope:{...scope,sourceRef:'status-turn'},
    operation:'status',originalSourceRef:plain.sourceRef};
  assert.equal((await f.run(next)).status,'NATIVE_SETTINGS_VERIFIED');
  f.ops.READ_EXISTING_SETTINGS_RECEIPT=()=>null;
  assert.equal((await f.run(start)).status,'SETTINGS_RESULT_UNCONFIRMED');
  assert.equal(f.calls.filter(([op])=>op==='life_android_camera_settings_v2').length,1);
});

test('settings-only uses current V2 metadata and independently verifies an accepted setting',async t=>{
  const f=settingsV2Fixture(t),{seen,accepted}=f,boundScope=f.start.scope;
  const r=await f.run();
  assert.equal(r.status,'NATIVE_SETTINGS_VERIFIED');assert.equal(r.nativeVerified,true);
  assert.equal(r.readback.readbackSource,'ANDROID_CAMERA_STATUS_AFTER_ACCEPTANCE');
  assert.deepEqual(r.readback.nativeReportedValues,{mode:'PORTRAIT',styleToken:'WARM_TONE@30'});
  assert.deepEqual(seen.map(p=>p.action??'settings'),['status','settings','status']);
  for(const p of seen){assert.equal(p.command_id,boundScope.commandId);assert.equal(p.camera_command_id,boundScope.commandId);
    assert.equal(p.task_digest,boundScope.taskDigest);assert.equal(p.device_id,boundScope.deviceId);}
  assert.equal(accepted.code,'CAMERA_SETTINGS_ACCEPTED');assert.equal(accepted.resultVerified,undefined);
});

test('mode settings can verify the native next generation and recover without another write',async t=>{
  const f=settingsModeV2Fixture(t),r=await f.run();
  assert.equal(r.status,'NATIVE_SETTINGS_VERIFIED');assert.equal(r.nativeVerified,true);
  assert.deepEqual(r.readback.verifiedExpected,{mode:'NIGHT'});
  assert.deepEqual(f.seen.map(p=>p.action??'settings'),['status','settings','status']);
  f.ops.READ_EXISTING_SETTINGS_RECEIPT=()=>({tool:'life_android_camera_settings_v2',verifiedByHost:true,
    toolArgs:f.seen.find(p=>p.request_text),scope:r.settings.binding,result:f.accepted});
  const recovered=await f.run();
  assert.equal(recovered.nativeVerified,true);assert.equal(recovered.readStatusOnly,true);
  assert.equal(f.calls.filter(([op])=>op==='life_android_camera_settings_v2').length,1);
  assert.equal(f.calls.filter(([,action])=>action==='frame'||action==='apply').length,0);
});

test('mode readback cannot claim an unrelated rebind or changed command as success',async t=>{
  for(const [name,change,scopeChange] of [
    ['missing predecessor',s=>({...s,settingsPredecessorSessionId:undefined})],
    ['wrong predecessor',s=>({...s,settingsPredecessorSessionId:'other:1'})],
    ['wrong window',s=>({...s,rightWindowId:8})],
    ['wrong mode',s=>({...s,actualMode:'PORTRAIT'})],
    ['stale status after a new current generation',s=>({...s,sessionId:'camera:1'})],
    ['new status with an old current generation',s=>s,{sessionId:'camera:1'}],
    ['another Activity',s=>({...s,sessionId:'other:2'}),{sessionId:'other:2'}],
    ['skipped generation',s=>({...s,sessionId:'camera:3'}),{sessionId:'camera:3'}],
    ['another parent',s=>s,{commandId:'c'.repeat(32)}]
  ])await t.test(name,async t=>{
    const f=settingsModeV2Fixture(t),read=f.ops.life_android_camera_goal_v1,current=f.ops.CURRENT_SHOOTING_SCOPE;
    f.ops.life_android_camera_goal_v1=p=>{const s=read(p);return f.state.applied?change(s):s;};
    if(scopeChange)f.ops.CURRENT_SHOOTING_SCOPE=p=>({...current(p),...(f.state.applied?scopeChange:{})});
    assert.equal((await f.run()).nativeVerified,false);assert.equal((await f.run()).nativeVerified,false);
    assert.equal(f.calls.filter(([op])=>op==='life_android_camera_settings_v2').length,1);
    assert.equal(f.calls.filter(([,action])=>action==='frame'||action==='apply').length,0);
  });
});

test('accepted settings with absent, mismatched or cross-session status remain unknown and never replay',async t=>{
  for(const [name,change] of [
    ['missing status',()=>({ok:false,code:'CAMERA_STATUS_UNAVAILABLE'})],
    ['different values',s=>({...s,actualStyle:'WARM_TONE@55'})],
    ['missing value',s=>{const {actualStyle,...rest}=s;return rest;}],
    ['conflicting aliases',s=>({...s,actualStyleToken:'COOL_TONE@30'})],
    ['different session',s=>({...s,sessionId:'camera:2'})],
    ['different window',s=>({...s,rightWindowId:8})],
    ['inactive camera',s=>({...s,cameraReadiness:{...s.cameraReadiness,cameraStreaming:false}})]
  ])await t.test(name,async t=>{
    const f=settingsV2Fixture(t),read=f.ops.life_android_camera_goal_v1;
    f.ops.life_android_camera_goal_v1=p=>{const status=read(p);return f.state.applied?change(status):status;};
    const result=await f.run();
    assert.equal(result.status,'SETTINGS_RESULT_UNCONFIRMED');assert.equal(result.nativeVerified,false);
    assert.equal(result.automaticReplayAllowed,false);
    assert.equal((await f.run()).nativeVerified,false);
    assert.equal(f.calls.filter(([op])=>op==='life_android_camera_settings_v2').length,1);
    assert.equal(f.calls.filter(([,action])=>action==='frame'||action==='apply').length,0);
  });
});

test('a bound original acceptance can recover through status alone after an unconfirmed readback',async t=>{
  const f=settingsV2Fixture(t),read=f.ops.life_android_camera_goal_v1;
  f.ops.life_android_camera_goal_v1=p=>{const status=read(p);return f.state.applied?{ok:false,code:'CAMERA_STATUS_UNAVAILABLE'}:status;};
  assert.equal((await f.run()).nativeVerified,false);
  f.ops.life_android_camera_goal_v1=read;
  f.ops.READ_EXISTING_SETTINGS_RECEIPT=()=>({tool:'life_android_camera_settings_v2',verifiedByHost:true,
    toolArgs:f.seen.find(p=>p.request_text),scope:{threadId:scope.threadId,deviceId:scope.deviceId,
      cameraSessionRevision:scope.cameraSessionRevision,sessionId:'camera:1'},result:f.accepted});
  const recovered=await f.run();
  assert.equal(recovered.status,'NATIVE_SETTINGS_VERIFIED');assert.equal(recovered.readStatusOnly,true);
  assert.equal(recovered.readback.acceptanceCode,'CAMERA_SETTINGS_ACCEPTED');
  assert.equal(f.calls.filter(([op])=>op==='life_android_camera_settings_v2').length,1);
  const changed=await f.run({...f.start,scope:{...f.start.scope,commandId:'c'.repeat(32)}});
  assert.equal(changed.status,'ORIGINAL_COMMAND_STATUS_REQUIRED');assert.equal(changed.nativeVerified,false);
  assert.equal(f.calls.filter(([op])=>op==='life_android_camera_settings_v2').length,1);
});

test('an embedded claimed readback cannot replace the actual post-acceptance status call',async t=>{
  const f=settingsV2Fixture(t),apply=f.ops.life_android_camera_settings_v2,read=f.ops.life_android_camera_goal_v1;
  f.ops.life_android_camera_settings_v2=p=>{
    apply(p);
    const receiptScope={threadId:scope.threadId,deviceId:scope.deviceId,cameraSessionRevision:scope.cameraSessionRevision,sessionId:'camera:1'};
    return {tool:'life_android_camera_settings_v2',verifiedByHost:true,toolArgs:p,scope:receiptScope,result:f.accepted,
      readback:{verifiedByHost:true,tool:'life_android_camera_goal_v1',scope:receiptScope,observedAtMs:Date.now(),
        toolArgs:{device_id:scope.deviceId,task_digest:scope.taskDigest,command_id:scope.commandId,camera_command_id:scope.commandId,action:'status'},
        result:{ok:true,code:'V2_CAMERA_UI_STATUS',appCameraFlow:'AI_CAMERA_V2',sessionId:'camera:1',rightWindowId:7,
          actualMode:'PORTRAIT',actualStyle:'WARM_TONE@30',cameraReadiness:{visibleRightPane:true,cameraStreaming:true,lifecycleStarted:true}}}};
  };
  f.ops.life_android_camera_goal_v1=p=>{const s=read(p);return f.state.applied?{...s,actualStyle:'WARM_TONE@55'}:s;};
  const result=await f.run();
  assert.equal(result.nativeVerified,false);assert.equal(result.readback.code,'NATIVE_SETTINGS_VALUE_MISMATCH');
  assert.deepEqual(f.seen.map(p=>p.action??'settings'),['status','settings','status']);
});

test('lost settings acceptance and changed active commands never dispatch a second setting',async t=>{
  for(const changed of [false,true])await t.test(changed?'scope changed':'acceptance lost',async t=>{
    const f=settingsV2Fixture(t),apply=f.ops.life_android_camera_settings_v2;
    f.ops.life_android_camera_settings_v2=p=>{apply(p);if(!changed)throw Error('NETWORK_UNCERTAIN');return f.accepted;};
    if(changed)f.ops.CURRENT_SHOOTING_SCOPE=p=>({...p.scope,verifiedByHost:true,
      ...(f.state.applied?{commandId:'c'.repeat(32)}:{})});
    assert.equal((await f.run()).nativeVerified,false);assert.equal((await f.run()).nativeVerified,false);
    assert.equal(f.calls.filter(([op])=>op==='life_android_camera_settings_v2').length,1);
    assert.equal(f.calls.filter(([,action])=>action==='frame'||action==='apply').length,0);
  });
});

test('lost command acknowledgement, unverified native status and a retry produce zero further goal writes or edits',async t=>{
  const f=fixture(t);let count=0;
  f.ops.life_android_camera_goal_v1=p=>{
    if(p.action==='status') return {ok:false,code:'GOAL_REQUIRED'};
    if(p.action==='frame')return {verifiedByHost:true,imageReceived:true,result:{ok:true,code:'CURRENT_CAMERA_FRAME',roomBProtocol:1,previewMirrored:false,
      frameId:'1'.repeat(32),sessionId:'native',aspect:.75,minZoom:1,maxZoom:5,mode:'GENERAL',zoom:1,style:'NATURAL@0',
      styleVerified:true,observedAtMs:Date.now(),coordinateSpace:'UPRIGHT_CROPPED_ANALYSIS_IMAGE'}};
    count++;throw Error('NETWORK_UNCERTAIN');
  };
  const first=await f.run(),retry=await f.run();
  assert.equal(first.nativeVerified,false);assert.equal(retry.nativeVerified,false);
  assert.equal(retry.status,'NATIVE_STATUS_UNCONFIRMED');assert.equal(count,1);
  assert.equal(f.calls.filter(([op])=>op==='EDIT_EXISTING_PHOTO'||op==='DELIVER_MOVEMENT_GUIDANCE').length,0);
});
