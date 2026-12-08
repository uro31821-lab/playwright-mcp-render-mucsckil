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
