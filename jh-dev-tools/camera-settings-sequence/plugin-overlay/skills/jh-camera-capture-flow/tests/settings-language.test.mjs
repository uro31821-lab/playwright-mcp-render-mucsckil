import test from 'node:test';
import assert from 'node:assert/strict';
import {decideSettingsOnly,verifySettingsOnly,settingsStatusObservation} from '../scripts/settings-language.mjs';
import {blankState,recordExplicitPreference} from '../../jh-photo-taste/scripts/taste.mjs';

const now=100000;
const scope={threadId:'test-room',deviceId:'test-phone',sessionId:'test-native-session',cameraSessionRevision:4,commandId:'a'.repeat(32),taskDigest:'b'.repeat(64)};
const turn={threadId:scope.threadId,sourceRef:'user-message',utterance:'옛 사진첩 겉표지의 차분한 매무새를 담아줘.'};
const req=(axis='look',overrides={})=>({id:axis,axis,description:'이 지시 차원의 시각 목표',policy:'seek',exact:false,comparison:null,...overrides});
const intent=(requests=[req()],overrides={})=>({action:'adjust',scope:'general',summary:'현재 촬영의 색과 강조를 정한다.',
  allowStyleReplacement:true,forbiddenEffects:[],requests,...overrides});
const style=(add=['REFINED'],intensity='subtle',more={})=>({method:'replace',add,remove:[],intensity,...more});
const link=(id='look',channel='style')=>({id,channel,explanation:'이 세션에서 사용할 수 있는 설정의 근사.'});
const projection=(s=style(),links=[link()],mode=null)=>({mode,style:s,links});
const observed=(styleToken='WARM_TONE+REFINED@55',mode='PORTRAIT')=>({...scope,verifiedByHost:true,observedAtMs:now-2,styleToken,mode});
function ports(meaning,decision,options={}) {
  const log=[];
  const ask=async(op,data)=>{
    log.push({op,data});
    if(op==='INTERPRET_SETTINGS_ONLY')return typeof meaning==='function'?meaning(data):meaning;
    if(op==='PROJECT_SETTINGS_ONLY')return typeof decision==='function'?decision(data):decision;
    throw Error('UNEXPECTED_PORT');
  };
  return {run:()=>decideSettingsOnly({turn,scope,ask,now:()=>now,...options}),log};
}
function stateDrive(state) {
  const raw=JSON.stringify(state);
  return {binding:{fileId:'f',folderId:'d',folderName:'JH_Kabiseo',ownerVerified:true},
    getMetadata:async()=>({id:'f',name:'JH_Photo_Taste_v1.json',parents:['d'],shared:false,modifiedTime:'t',size:Buffer.byteLength(raw),mimeType:'application/json'}),
    readBytes:async()=>({id:'f',modifiedTime:'t',bytes:raw})};
}
function wrapper(plan,native={ok:true,code:'CAMERA_SETTINGS_APPLIED',resultVerified:true,automaticReplayAllowed:false}) {
  return {tool:'life_android_camera_settings_v2',verifiedByHost:true,scope:plan.binding,toolArgs:plan.toolArgs,result:native};
}
const v2Status=(changes={})=>({ok:true,code:'V2_CAMERA_UI_STATUS',appCameraFlow:'AI_CAMERA_V2',
  sessionId:scope.sessionId,rightWindowId:12,actualMode:'PORTRAIT',actualStyle:'WARM_TONE@55',
  cameraReadiness:{visibleRightPane:true,cameraStreaming:true,lifecycleStarted:true},...changes});
const v2Observed=(changes={})=>({...v2Status(),...scope,verifiedByHost:true,observedAtMs:now-2,...changes});
const accepted=Object.freeze({ok:true,accepted:true,code:'CAMERA_SETTINGS_ACCEPTED',
  userVisibleResult:false,automaticReplayAllowed:false,protocol:'kabiseo_camera_settings_v1'});
function statusReceipt(plan,result=v2Status({actualStyle:'REFINED@30'}),observedAtMs=Date.now()) {
  const {request_text,...bindingArgs}=plan.toolArgs;
  return {verifiedByHost:true,tool:'life_android_camera_goal_v1',toolArgs:{...bindingArgs,action:'status'},
    scope:plan.binding,observedAtMs,result};
}

test('a free sentence without references reaches meaning → capability projection; only compiled settings leave',async()=>{
  const ctx=ports(intent(),projection());
  const p=await ctx.run();
  assert.deepEqual(ctx.log.map(x=>x.op),['INTERPRET_SETTINGS_ONLY','PROJECT_SETTINGS_ONLY']);
  assert.equal(ctx.log[0].data.instruction,turn.utterance);
  assert.equal(p.status,'SETTINGS_READY');assert.equal(p.willApply,false);assert.equal(p.taste.status,'UNAVAILABLE');
  assert.deepEqual(p.expected,{mode:null,styleToken:'REFINED@30'});
  assert.equal(p.toolArgs.camera_command_id,p.toolArgs.command_id);
  assert.doesNotMatch(p.toolArgs.request_text,/사진첩/);
  assert.equal('goalId' in p,false);
});

test('settings-only passes long paragraphs and the final exception intact to its interpretation stage',async()=>{
  const utterance='창문으로 들어온 오후 빛의 느낌을 담아 줘.\n'.repeat(111)+'\n단, 주인공 표정은 유지해.';
  assert.ok(utterance.length>2000);
  const ctx=ports(intent(),projection(),{turn:{...turn,utterance}});
  assert.equal((await ctx.run()).status,'SETTINGS_READY');
  assert.equal(ctx.log[0].data.instruction,utterance);
});
test('unknown session still returns an unbound visual plan without hardware arguments',async()=>{
  const p=await ports(intent(),projection(),{scope:null}).run();
  assert.equal(p.status,'SETTINGS_PLANNED');assert.equal(p.toolArgs,null);assert.equal(p.expected.styleToken,'REFINED@30');
});

test('separate the physical readback basis from the new goal, preserve unrelated effects, require real relative movement',async()=>{
  const p=await ports(intent([req('temperature',{comparison:{metric:'warmth',direction:'decrease'}})],{allowStyleReplacement:false}),
    projection(style([],'subtle',{method:'patch'}),[link('temperature')]),{currentSettings:observed()}).run();
  assert.equal(p.status,'SETTINGS_READY');assert.deepEqual(p.expected,{mode:null,styleToken:'WARM_TONE+REFINED@30'});
  assert.equal(p.limitations[0].code,'STYLE_APPROXIMATION');
  const unchanged=await ports(intent([req('temperature',{comparison:{metric:'warmth',direction:'decrease'}})],{allowStyleReplacement:false}),
    projection(style([],'standard',{method:'patch'}),[link('temperature')]),{currentSettings:observed()}).run();
  assert.equal(unchanged.status,'NO_SUPPORTED_CHANGE');assert.equal(unchanged.toolArgs,null);
  const manuallySet=await ports(intent([req('temperature',{comparison:{metric:'warmth',direction:'decrease'}})],{allowStyleReplacement:false}),
    projection(style([],'subtle',{method:'patch'}),[link('temperature')]),{currentSettings:observed('WARM_TONE+REFINED@47')}).run();
  assert.equal(manuallySet.expected.styleToken,'WARM_TONE+REFINED@30');
});

test('even a valid stored reading from a different room/device/native session or an old reading cannot ground a comparison',async()=>{
  for(const changes of [{threadId:'other'},{deviceId:'other'},{sessionId:'old'},{cameraSessionRevision:3},{observedAtMs:now-61000},{verifiedByHost:false}]){
    const p=await ports(intent([req('look',{comparison:{metric:'strength',direction:'decrease'}})]),projection(),
      {currentSettings:{...observed(),...changes}}).run();
    assert.equal(p.status,'COMPARISON_BASIS_REQUIRED');assert.equal(p.toolArgs,null);
  }
});

test('V2 actual mode and style are a bound comparison baseline without treating status as application',async()=>{
  const meaning=intent([req('temperature',{comparison:{metric:'warmth',direction:'decrease'}})],{allowStyleReplacement:false});
  const decision=projection(style([],'subtle',{method:'patch'}),[link('temperature')]);
  for(const field of ['actualStyle','actualStyleToken']){
    const basis=v2Observed();delete basis.actualStyle;basis[field]='WARM_TONE@55';
    const ctx=ports(meaning,decision,{currentSettings:basis}),p=await ctx.run();
    assert.equal(p.status,'SETTINGS_READY');assert.equal(p.willApply,false);
    assert.deepEqual(p.expected,{mode:null,styleToken:'WARM_TONE@30'});
    assert.deepEqual(p.cameraBinding,{sessionId:scope.sessionId,rightWindowId:12});
    assert.deepEqual(ctx.log[0].data.current,{mode:'PORTRAIT',styleToken:'WARM_TONE@55'});
  }
  for(const changes of [{commandId:'c'.repeat(32)},{taskDigest:'d'.repeat(64)},{deviceId:'other'},
    {sessionId:'other'},{rightWindowId:0},{actualStyleToken:'COOL_TONE@55'},
    {cameraReadiness:{visibleRightPane:true,cameraStreaming:false,lifecycleStarted:true}},{observedAtMs:now-61000}]){
    const p=await ports(meaning,decision,{currentSettings:v2Observed(changes)}).run();
    assert.equal(p.status,'COMPARISON_BASIS_REQUIRED');assert.equal(p.toolArgs,null);
  }
});

test('when only the style basis is missing, an independently requested mode still applies without touching any style',async()=>{
  const meaning=intent([req('look',{comparison:{metric:'strength',direction:'increase'}}),req('mode')]);
  const ctx=ports(meaning,projection(null,[link('mode','mode')],'NIGHT'),{currentSettings:null});
  const p=await ctx.run();
  assert.equal(p.status,'SETTINGS_READY');assert.deepEqual(p.expected,{mode:'NIGHT',styleToken:null});
  assert.equal(p.limitations[0].code,'COMPARISON_BASIS_REQUIRED');
});

test('numerical WB, exposure and geometry remain explicitly unavailable; an independent look may still be selected',async()=>{
  const exacts=[req('white_balance',{exact:true}),req('exposure',{exact:true}),req('zoom')];
  const empty=ports(intent(exacts),projection());
  const e=await empty.run();assert.equal(e.status,'NO_SUPPORTED_CHANGE');assert.equal(empty.log.length,1);
  assert.deepEqual(e.limitations.map(x=>x.code),['DIRECT_CONTROL_UNSUPPORTED','DIRECT_CONTROL_UNSUPPORTED','REFERENCE_OR_FIELD_WORKFLOW_REQUIRED']);
  const p=await ports(intent([...exacts,req()]),projection()).run();
  assert.equal(p.status,'SETTINGS_READY');assert.equal(p.limitations.length,3);
  assert.deepEqual(Object.keys(p.toolArgs).sort(),['camera_command_id','command_id','device_id','request_text','task_digest']);
});

test('unrequested modes, forbidden effects, exact exposure substitutes and an ungrounded A goal are rejected before dispatch',async()=>{
  for(const [meaning,result,code] of [
    [intent(),projection(style(),[link()],'LANDSCAPE'),'UNBOUND_PROJECTED_CONTROL'],
    [intent([req()],{forbiddenEffects:['REFINED']}),projection(),'FORBIDDEN_STYLE'],
    [intent([req('exposure',{exact:true}),req()]),projection(style(),[link('exposure')]),'UNSUPPORTED_PROJECTION_LINK'],
    [intent(),{...projection(),target:{left:0.2}},'SETTINGS_PROJECTION_FIELDS'],
  ]) {
    const ctx=ports(meaning,result),p=await ctx.run();
    assert.equal(p.code,code);assert.equal(p.toolArgs,null);
    assert.deepEqual(ctx.log.map(x=>x.op),['INTERPRET_SETTINGS_ONLY','PROJECT_SETTINGS_ONLY','PROJECT_SETTINGS_ONLY']);
  }
});

test('GPT may repair an invalid proposed setting once; a non-camera utterance or persistent interpretation error sends no hardware operation',async()=>{
  const ctx=ports(intent(),payload=>payload.repair ? projection() : projection(style(['UNKNOWN'])));
  assert.equal((await ctx.run()).status,'SETTINGS_READY');
  assert.equal(ctx.log[2].data.repair,'STYLE_PROJECTION_INVALID');
  const no=ports(intent([],{action:'no_action'}),projection());
  assert.equal((await no.run()).status,'NO_SUPPORTED_CHANGE');assert.equal(no.log.length,1);
  const unknown=ports({invalid:true},projection());assert.equal((await unknown.run()).status,'INTERPRETATION_UNAVAILABLE');
  assert.equal(unknown.log.length,2);
});

test('preserve instructions protect native mode/temperature and a new plan identical to the observed configuration is a no-op',async()=>{
  const p=await ports(intent([req('mode',{policy:'preserve'}),req()]),projection(),{currentSettings:observed('REFINED@30')}).run();
  assert.equal(p.status,'SETTINGS_UNCHANGED');assert.equal(p.toolArgs,null);
  const q=await ports(intent([req('temperature',{policy:'preserve'}),req()]),projection(),{currentSettings:observed()}).run();
  assert.equal(q.code,'TEMPERATURE_LOCKED');assert.equal(q.toolArgs,null);
});

test('newly checked taste only arrives after GPT interprets this utterance; current prohibition rejects conflicting old color',async()=>{
  const state=recordExplicitPreference(blankState(),{expectedRevision:0,eventId:'fixture_1',scope:'general',key:'temperature',value:'cool',direction:'prefer',userExplicit:true,reason:'시험 데이터'}).state;
  const ctx=ports(intent([req('temperature')],{forbiddenEffects:['COOL_TONE']}),
    data=>data.repair?projection(style(['WARM_TONE']),[link('temperature')]):projection(style(['COOL_TONE']),[link('temperature')]),{drive:stateDrive(state)});
  const p=await ctx.run();assert.equal(p.expected.styleToken,'WARM_TONE@30');
  assert.equal(p.taste.count,1);assert.equal(ctx.log[0].data.confirmedPreferences,undefined);
  assert.equal(ctx.log[1].data.confirmedPreferences[0].value,'cool');
});

test('the authenticated Kotlin verdict confirms the requested fields without claiming externally echoed values; malformed or cross-bound receipts fail',async()=>{
  const p=await ports(intent(),projection()).run(),w=wrapper(p);
  const verified=verifySettingsOnly(p,w,scope);assert.equal(verified.status,'SETTINGS_VERIFIED');
  assert.deepEqual(verified.verifiedExpected,{styleToken:'REFINED@30'});
  assert.deepEqual(verified.nativeReportedValues,{});
  assert.equal(verifySettingsOnly(p,wrapper(p,{...w.result,actualStyle:'REFINED@30'}),scope).nativeReportedValues.styleToken,'REFINED@30');
  for(const r of [w.result,{...w,verifiedByHost:false},{...w,scope:{...w.scope,deviceId:'other'}},{...w,toolArgs:{...p.toolArgs,request_text:'다른 설정'}},
    wrapper(p,{...w.result,ok:false}),wrapper(p,{...w.result,resultVerified:false}),wrapper(p,{...w.result,code:'QUEUED'}),
    wrapper(p,{...w.result,actualStyle:'WARM_TONE@85'})]){
    const result=verifySettingsOnly(p,r,scope);
    assert.equal(result.ok,false);assert.equal(result.automaticReplayAllowed,false);
  }
  assert.equal(verifySettingsOnly(p,w,{...scope,taskDigest:'c'.repeat(64)}).ok,false);
  assert.equal(verifySettingsOnly({...p,expected:{mode:null,styleToken:'NATURAL@0'}},w,scope).ok,false);
});

test('the six-field acceptance requires independently bound later status with exact requested values',async()=>{
  const p=await ports(intent(),projection(),{currentSettings:v2Observed()}).run();
  const at=Date.now(),readback=statusReceipt(p,undefined,at);
  const receipt={...wrapper(p,accepted),receivedAtMs:at,readback};
  const original=JSON.stringify(receipt),result=verifySettingsOnly(p,receipt,scope);
  assert.equal(result.ok,true);assert.equal(result.readbackSource,'ANDROID_CAMERA_STATUS_AFTER_ACCEPTANCE');
  assert.equal(result.acceptanceCode,'CAMERA_SETTINGS_ACCEPTED');
  assert.deepEqual(result.verifiedExpected,{styleToken:'REFINED@30'});
  assert.deepEqual(result.nativeReportedValues,{mode:'PORTRAIT',styleToken:'REFINED@30'});
  assert.equal(JSON.stringify(receipt),original);assert.equal(receipt.result.resultVerified,undefined);
  assert.equal(settingsStatusObservation(readback.result,scope),null);
  for(const candidate of [
    wrapper(p,accepted),{...receipt,receivedAtMs:at+1},{...receipt,readback:{...readback,observedAtMs:at-61000}},
    ...[{ok:false},{accepted:false},{userVisibleResult:true},{automaticReplayAllowed:true},
      {protocol:'unknown'},{resultVerified:true}].map(change=>({...receipt,result:{...accepted,...change}})),
    {...receipt,readback:{...readback,verifiedByHost:false}},
    {...receipt,readback:{...readback,tool:'life_android_camera_settings_v2'}},
    {...receipt,readback:{...readback,scope:{...p.binding,deviceId:'other'}}},
    ...[{command_id:'c'.repeat(32)},{camera_command_id:'c'.repeat(32)},
      {task_digest:'d'.repeat(64)},{device_id:'other'},{action:'frame'}]
      .map(change=>({...receipt,readback:{...readback,toolArgs:{...readback.toolArgs,...change}}})),
    ...[{sessionId:'other'},{rightWindowId:13},{ok:false},{code:'QUEUED'},{actualStyle:'WARM_TONE@55'},
      {actualStyle:null},{actualStyleToken:'COOL_TONE@30'}]
      .map(change=>({...receipt,readback:{...readback,result:{...readback.result,...change}}}))
  ]){
    const denied=verifySettingsOnly(p,candidate,scope);
    assert.equal(denied.ok,false);assert.equal(denied.automaticReplayAllowed,false);
  }
  const {cameraBinding,...withoutCamera}=p;
  assert.equal(verifySettingsOnly(withoutCamera,receipt,scope).ok,false);
});

test('mode acceptance compares an actually reported mode and rejects window drift even without a scoped window hint',async()=>{
  const p=await ports(intent([req('mode')]),projection(null,[link('mode','mode')],'NIGHT'),{currentSettings:v2Observed()}).run();
  const at=Date.now(),receipt={...wrapper(p,accepted),receivedAtMs:at,
    readback:statusReceipt(p,v2Status({actualMode:'NIGHT'}),at)};
  assert.equal(verifySettingsOnly(p,receipt,scope).ok,true);
  for(const change of [{actualMode:'PORTRAIT'},{actualMode:undefined},{rightWindowId:13}]){
    const altered={...receipt,readback:{...receipt.readback,result:{...receipt.readback.result,...change}}};
    assert.equal(verifySettingsOnly(p,altered,scope).ok,false);
  }
});

test('an accepted mode change requires the exact native predecessor for a next-generation readback',async()=>{
  const localScope={...scope,sessionId:'camera:1'};
  const p=await ports(intent([req('mode')]),projection(null,[link('mode','mode')],'NIGHT'),
    {scope:localScope,currentSettings:v2Observed({sessionId:'camera:1'})}).run();
  const at=Date.now(),result=v2Status({sessionId:'camera:2',settingsPredecessorSessionId:'camera:1',actualMode:'NIGHT'});
  const receipt={...wrapper(p,accepted),receivedAtMs:at,readback:statusReceipt(p,result,at)};
  assert.equal(p.observedMode,'PORTRAIT');assert.equal(verifySettingsOnly(p,receipt,localScope).ok,true);
  for(const changes of [{settingsPredecessorSessionId:undefined},{settingsPredecessorSessionId:'other:1'},
    {sessionId:'camera:3'},{sessionId:'another-camera:2'},{rightWindowId:13},{actualMode:'PORTRAIT'}]){
    assert.equal(verifySettingsOnly(p,{...receipt,readback:{...receipt.readback,result:{...result,...changes}}},localScope).ok,false);
  }
  for(const observedMode of [undefined,'NIGHT'])
    assert.equal(verifySettingsOnly({...p,observedMode},receipt,localScope).ok,false);
  const stylePlan=await ports(intent(),projection(),{scope:localScope,currentSettings:v2Observed({sessionId:'camera:1'})}).run();
  const styleReceipt={...wrapper(stylePlan,accepted),receivedAtMs:at,
    readback:statusReceipt(stylePlan,{...result,actualMode:'PORTRAIT',actualStyle:'REFINED@30'},at)};
  assert.equal(verifySettingsOnly(stylePlan,styleReceipt,localScope).ok,false);
});

test('a model cannot map an absolute subtle request to a strong preset, or conceal a shared native strength',async()=>{
  const ctx=ports(intent([req('look',{degree:'subtle'})]),data=>data.repair?projection(style(['REFINED'],'subtle')):projection(style(['REFINED'],'strong')));
  assert.equal((await ctx.run()).expected.styleToken,'REFINED@30');assert.equal(ctx.log[2].data.repair,'REQUESTED_STRENGTH_LIMIT');
  const p=await ports(intent([req('temperature',{comparison:{metric:'warmth',direction:'decrease'}})],{allowStyleReplacement:false}),
    projection(style([],'subtle',{method:'patch'}),[link('temperature')]),{currentSettings:observed()}).run();
  assert.ok(p.limitations.some(l=>l.code==='ONE_STRENGTH_FOR_ALL_EFFECTS'));
});

test('one effect can be protected at its old strength during a separate relative change',async()=>{
  const m=intent([req('look',{policy:'preserve',comparison:{metric:'REFINED',direction:'keep'}}),
    req('temperature',{comparison:{metric:'COOL_TONE',direction:'decrease'}})],{allowStyleReplacement:false});
  const basis=observed('COOL_TONE+REFINED@55');
  const p=await ports(m,projection(style([],null,{method:'patch',remove:['COOL_TONE']}),[link('temperature')]),{currentSettings:basis}).run();
  assert.deepEqual(p.expected,{mode:null,styleToken:'REFINED@55'});
  const compromised=await ports(m,projection(style([],'subtle',{method:'patch'}),[link('temperature')]),{currentSettings:basis}).run();
  assert.equal(compromised.code,'PRESERVED_ATTRIBUTE_CHANGED');assert.equal(compromised.toolArgs,null);
});

test('projection exposes native tone coefficients and retries an inverse or zero response without reporting physical saturation or contrast',async()=>{
  const meaning=intent([req('saturation',{toneGoal:'lower'}),req('contrast',{toneGoal:'lower'})]);
  const links=[link('saturation'),link('contrast')];
  const ctx=ports(meaning,data=>{
    assert.ok(data.available.nativeTone.at55.PREMIUM.contrast>0);
    return projection(style(data.repair?['GENTLE']:['PREMIUM'],'standard'),links);
  });
  const p=await ctx.run();
  assert.equal(ctx.log[2].data.repair,'OPPOSITE_NATIVE_TONE');
  assert.equal(p.expected.styleToken,'GENTLE@55');
  assert.ok(p.limitations.every(l=>l.code==='STYLE_APPROXIMATION'));
  const none=await ports(meaning,projection(style(['WARM_TONE']),links)).run();
  assert.equal(none.status,'NO_SUPPORTED_CHANGE');assert.equal(none.code,'NO_NATIVE_TONE_DELTA');assert.equal(none.toolArgs,null);
});

test('a prior-relative contrast instruction uses combined native tone, not just the percentage in the token',async()=>{
  const m=intent([req('contrast',{comparison:{metric:'contrast',direction:'decrease'}})]);
  const old=observed('CONTRAST_DOES_NOT_EXIST@55');
  assert.equal((await ports(m,projection(style(['GENTLE']),[link('contrast')]),{currentSettings:old}).run()).status,'COMPARISON_BASIS_REQUIRED');
  const valid=observed('REFINED@30');
  const higherStrengthLowerContrast=await ports(m,projection(style(['GENTLE'],'strong'),[link('contrast')]),{currentSettings:valid}).run();
  assert.equal(higherStrengthLowerContrast.expected.styleToken,'GENTLE@85');
  const lowStrengthHigherContrast=await ports(m,projection(style(['CRISP'],'subtle'),[link('contrast')]),{currentSettings:valid}).run();
  assert.equal(lowStrengthHigherContrast.code,'NO_SUPPORTED_RELATIVE_STEP');assert.equal(lowStrengthHigherContrast.toolArgs,null);
});

test('an unrepresentable tone leaves an independently requested mode eligible after one GPT repair',async()=>{
  const meaning=intent([req('mode'),req('contrast',{toneGoal:'lower'})]);
  const mixed=projection(style(['PREMIUM']),[link('mode','mode'),link('contrast')],'NIGHT');
  const p=await ports(meaning,mixed,{currentSettings:observed()}).run();
  assert.equal(p.status,'SETTINGS_READY');assert.deepEqual(p.expected,{mode:'NIGHT',styleToken:null});
  assert.ok(p.limitations.some(l=>l.axis==='contrast'&&l.code==='OPPOSITE_NATIVE_TONE'));
});
