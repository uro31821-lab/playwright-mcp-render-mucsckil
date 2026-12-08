/** Authenticated ChatGPT host. Model interpretation is supplied by this conversation's GPT.
 * Device mutations use only the existing bound camera tools. One request per JSON-lines process. */
import {createInterface} from 'node:readline';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {ReferenceDirector} from './reference-director.mjs';
import {ReferenceStore} from './reference-store.mjs';
import {acceptHandoff,digest,requireThat} from './reference-goal.mjs';
import {CameraGoalWorkflow,bindAppliedGoal,validSessionTransition} from './goal-workflow.mjs';
import {readCaptureReceipt} from './capture-receipt.mjs';
import {cameraHandoff,matchesTarget,nativeAimStage} from './composition-guidance.mjs';
import {planShootingApplication,verifyShootingApplication} from './shooting-application.mjs';
import {routeShootingTurn,executeRequestedEdit} from '../../jh-assistant-hub/scripts/capture-routing.mjs';
import {decideSettingsOnly,verifySettingsOnly,isSettingsAcceptance,settingsStatusObservation,isSettingsModeRebind} from './settings-language.mjs';
import {ApplicationJournal,nativeExpectation,withDeviceWriter} from './camera-application-journal.mjs';
import {prepareSettings} from './prepare-settings.mjs';
import {currentShootingReferences,runReferenceFirstShooting,recallReferenceSampleGuide} from '../../jh-camera-reference-first-v3/scripts/host-contract/reference-first-entry.mjs';
import {createReferenceHostBridge,normalizeCameraToolResult} from './reference-host-bridge.mjs';

const routeOnly=(status,route)=>({status,owner:route.disposition,route,nativeVerified:false,automaticReplayAllowed:false});
const goalKey=g=>({goalId:g.goalId,version:g.version,digest:g.digest});
const hardwareArgs=scope=>({device_id:scope.deviceId,task_digest:scope.taskDigest,
  command_id:scope.commandId,camera_command_id:scope.commandId});
const errorCode=e=>/^[A-Z][A-Z0-9_]*$/.test(e?.code??e?.message)?(e.code??e.message):'SHOOTING_HOST_ERROR';
const requiredScope=['threadId','sourceRef','deviceId','taskDigest','commandId','cameraSessionRevision','sceneRevision'];

function checkScope(scope,turn) {
  requireThat(scope?.threadId===turn.threadId && scope.sourceRef===turn.sourceRef &&
    typeof scope.deviceId==='string' && scope.deviceId.trim() && /^[a-f0-9]{64}$/.test(scope.taskDigest) &&
    /^[a-f0-9]{32}$/.test(scope.commandId) &&
    [scope.cameraSessionRevision,scope.sceneRevision].every(n=>Number.isSafeInteger(n)&&n>=0),'CURRENT_CAMERA_COMMAND_REQUIRED');
}
function drivePort(binding,ask) {
  return {binding,findOwned:q=>ask('DRIVE_SEARCH_OWNED',q), readPointer:m=>ask('DRIVE_READ_POINTER',{id:m.id}),
    getMetadata:id=>ask('DRIVE_METADATA',{id}),readBytes:m=>ask('DRIVE_READ_JSON',{id:m.id})};
}
function staleSafeResult(status,extra={}) {
  return {status,nativeVerified:false,readStatusOnly:true,automaticReplayAllowed:false,...extra};
}
function commandBinding(scope) {
  return digest([scope.threadId,scope.deviceId,scope.taskDigest,scope.commandId,scope.cameraSessionRevision,scope.sessionId??null]);
}
function verifiedScope(scope) {
  return {threadId:scope.threadId,deviceId:scope.deviceId,cameraSessionRevision:scope.cameraSessionRevision,
    ...(scope.sessionId==null?{}:{sessionId:scope.sessionId})};
}
function actualSettingsReceipt(raw,toolArgs,scope) {
  // ask() binds this reply to the exact authenticated invocation. A pre-wrapped adapter is rechecked by verifySettingsOnly.
  if(raw?.tool || raw?.verifiedByHost) return raw;
  let result;try {result=normalizeCameraToolResult(raw);}catch {result=null;}
  return {verifiedByHost:true,tool:'life_android_camera_settings_v2',toolArgs,scope:verifiedScope(scope),result};
}

function originalGoalCommand(entry,scope) {
  if(entry.binding===commandBinding(scope))return true;
  return typeof entry.bindingSession==='string' && scope.sessionId===entry.sessionId &&
    entry.binding===commandBinding({...scope,sessionId:entry.bindingSession}) &&
    validSessionTransition(entry.bindingSession,entry.sessionId,true);
}
async function inspectPending(entry,scope,statusPort) {
  // A different command may not attest the old one's result.
  if(!originalGoalCommand(entry,scope) || (entry.sceneRevision!=null && entry.sceneRevision!==scope.sceneRevision)) return staleSafeResult('ORIGINAL_COMMAND_STATUS_REQUIRED');
  if(entry.kind!=='goal') return staleSafeResult('SETTINGS_RESULT_UNCONFIRMED');
  const raw=await statusPort();
  const capture=readCaptureReceipt(entry,raw);
  if(capture)return capture;
  if(raw?.captureAttempted===true && raw.nextAction==='CAPTURE_RECEIPT_REQUIRED' && raw.roomBProtocol===1 &&
     raw.goalId===entry.id && raw.sessionId===entry.sessionId && raw.frameId===entry.frameId &&
     raw.actualExpiresAt===entry.expiresAt && matchesTarget(raw.actualTarget,entry.target) &&
     raw.actualPresetId===entry.presetId && raw.actualStyle===entry.style && raw.actualMode===entry.mode &&
     Number.isFinite(raw.actualZoom) && Math.abs(raw.actualZoom-entry.zoom)<=.02 &&
     raw.autoArmed===false && raw.freezePending===false)
    return staleSafeResult('CAPTURE_ATTEMPTED_RECEIPT_REQUIRED',{captureAttempted:true});
  if(Date.now()>=entry.expiresAt || !Array.isArray(raw?.movementLines) ||
     digest(raw.movementLines)!==entry.movementDigest ||
     !bindAppliedGoal({...entry,movementLines:raw.movementLines},raw,scope)) {
    return staleSafeResult('NATIVE_STATUS_UNCONFIRMED');
  }
  const stage=nativeAimStage(raw);
  return {status:stage==='WAITING_USER_AUTO_BUTTON'?'NATIVE_VERIFIED_BY_STATUS':stage,nativeVerified:true,readStatusOnly:true,automaticReplayAllowed:false,
    ...(entry.reference && entry.target?{cHandoff:cameraHandoff(entry.reference,entry,raw,stage)}:{}),
    actual:{mode:raw.actualMode,style:raw.actualStyle,zoom:raw.actualZoom}};
}

export async function handleShootingTurn(start,{directory,ask,referenceFirst,referenceGuide}) {
  requireThat(['shoot','plan','status','apply-handoff','guide-only'].includes(start?.operation),'UNKNOWN_SHOOTING_OPERATION');
  const turn=start.turn;
  if(start.operation==='guide-only') {
    // GPT's semantic routing selects this output-only operation. No keyword
    // parser, shooting route, journal, device writer or effectful ask is entered.
    // The default CLI bridge uses only its typed current-result read port.
    const unavailable=status=>({ok:false,status,code:status,owner:'camera',workflow:'reference_first',
      readOnly:true,finalReply:null,finalReplyRequired:false,finalDeliveryVerified:false,imageEffects:0,cameraEffects:0,
      nativeVerified:false,automaticReplayAllowed:false,noRemoteShutter:true,rightImageReads:0});
    if(!turn||typeof turn.threadId!=='string'||!turn.threadId.trim()||
        typeof turn.sourceRef!=='string'||!turn.sourceRef.trim())
      return unavailable('REFERENCE_GUIDE_REQUEST_REQUIRED');
    // Only a host callback may resolve the current result. The installed CLI
    // binds its typed transport callback; embedded hosts may inject their own.
    // Serialized start.referenceGuide/previous/success flags cannot replace it.
    if(typeof referenceGuide!=='function')return unavailable('REFERENCE_GUIDE_HOST_UNBOUND');
    let context;
    try {context=await referenceGuide({turn});}
    catch {return unavailable('REFERENCE_GUIDE_CURRENT_RESULT_REQUIRED');}
    if(context?.request?.threadId!==turn.threadId||context?.request?.sourceRef!==turn.sourceRef)
      return unavailable('REFERENCE_GUIDE_CURRENT_RESULT_REQUIRED');
    return recallReferenceSampleGuide(context);
  }
  if(start.operation==='apply-handoff') {
    checkScope(start.scope,turn);
    requireThat(start.handoff?.B && start.handoff?.C && start.currentGoal,'SEALED_BC_HANDOFF_REQUIRED');
    return withDeviceWriter(directory,start.scope.deviceId,()=>handleBoundTurn(start,{}, {directory,ask}));
  }
  if(start.operation==='status') {
    checkScope(start.scope,turn);
    return handleBoundTurn(start,{pendingReadback:true},{directory,ask});
  }
  const route=await routeShootingTurn(turn,args=>ask('INTERPRET_SHOOTING_ROUTE',args));
  if(route.disposition==='editor' && start.operation==='shoot') {
    const journal=new ApplicationJournal(directory,['explicit-edit',turn.threadId,turn.sourceRef]);
    const identity=digest([route.utteranceDigest,route.editTargetRefs]);
    if(!journal.reserve(0,{kind:'explicit-edit',identity}))
      return routeOnly(journal.pending()?.identity===identity?'EDIT_HANDOFF_ALREADY_ISSUED':'TURN_BINDING_CONFLICT',route);
    const edit=await executeRequestedEdit(turn,route,args=>ask('EDIT_EXISTING_PHOTO',args));
    return {...routeOnly(edit.status,route),edit};
  }
  if(route.reason!=='CAPTURE_REQUEST') return routeOnly(route.reason,route);
  // Current shooting references use the newer sample-first contract. An unbound
  // image/metadata host is explicit and must never fall through to live frames.
  if(currentShootingReferences(turn).length)
    return runReferenceFirstShooting(start,route,{directory,referenceFirst});
  if(start.scope) checkScope(start.scope,turn);
  const run=()=>handleBoundTurn(start,route,{directory,ask});
  if(start.operation==='shoot' && start.scope) return withDeviceWriter(directory,start.scope.deviceId,run);
  return run();
}
async function handleBoundTurn(start,route,{directory,ask}) {
  const {turn,scope}=start,wantsDevice=start.operation!=='plan';
  const store=new ReferenceStore(directory);
  const drive=drivePort(start.tasteBinding,ask);
  const director=new ReferenceDirector({store,drive,gpt:q=>ask(q.stage,q)});
  // A locally uploaded photo may also be editable. Once the direct action is capture it is a reference for A.
  const attachments=turn.attachments??[];
  const marked=attachments.filter(a=>a.role==='REFERENCE');
  const refs=(marked.length?marked:attachments).map(a=>({role:'USER_REFERENCE',id:a.id}));
  const base=start.currentGoal??null;
  const history=base?store.history(base.goalId):[];
  const previous=base?(start.operation==='status'?history.at(-1):history.find(g=>g.version===base.version)):null;
  if(base) requireThat(previous && isDeepStrictEqual(goalKey(previous),base) &&
    (start.operation!=='status'||store.isCurrent(previous)),'STALE_BASE');
  const sourceForStatus=start.operation==='status'?(start.originalSourceRef??turn.sourceRef):turn.sourceRef;
  const requestId=digest(['camera-language-turn',turn.threadId,sourceForStatus]).slice(0,32);
  let valid=true,activeReference=null,expectedSession=scope?.sessionId,awaitingModeGeneration=false,
    settingsRebindPlan=null,settingsReadSession=null;
  async function current() {
    const readSession=settingsReadSession??expectedSession;
    const stamp=await ask('CURRENT_SHOOTING_SCOPE',{scope:readSession===scope.sessionId?scope:{...scope,sessionId:readSession}});
    if(settingsRebindPlan&&stamp?.verifiedByHost===true&&
      isSettingsModeRebind(settingsRebindPlan,expectedSession,stamp.sessionId)) {
      // A current stamp permits only reading this provisional generation.
      // The independent native predecessor and requested values must verify it.
      settingsReadSession=stamp.sessionId;
    }
    if(awaitingModeGeneration && stamp?.verifiedByHost===true && expectedSession!==stamp.sessionId &&
       typeof stamp.sessionId==='string' && validSessionTransition(expectedSession,stamp.sessionId,true)){
      expectedSession=stamp.sessionId;awaitingModeGeneration=false;
    }
    valid=stamp?.verifiedByHost===true && requiredScope.every(k=>stamp[k]===scope[k]) &&
      ((settingsReadSession??expectedSession)==null||stamp.sessionId===(settingsReadSession??expectedSession)) &&
      (!activeReference||store.isCurrent(activeReference));
    requireThat(valid,'CAMERA_SCOPE_NOT_CURRENT');
  }
  async function callGoal(action,goal) {
    await current();
    const response=await ask('life_android_camera_goal_v1',{...hardwareArgs(scope),action,...(goal?{goal}:{})});
    if(action==='apply' && expectedSession!=null && response?.ok===true && response.code==='GOAL_REFRESH_FRAME_REQUIRED' &&
       response.goalAccepted===false && response.appliedToCamera===false && response.nextAction==='READ_FRESH_FRAME_AND_REPLAN' &&
       response.requestedMode===goal.mode && goal.sessionId===expectedSession)awaitingModeGeneration=true;
    await current();
    return response;
  }
  async function readSettingsStatus() {
    const result=normalizeCameraToolResult(await callGoal('status'));
    const readSession=settingsReadSession??expectedSession;
    requireThat(readSession==null||result?.sessionId===readSession,'SETTINGS_STATUS_SESSION_MISMATCH');
    return {verifiedByHost:true,tool:'life_android_camera_goal_v1',toolArgs:{...hardwareArgs(scope),action:'status'},
      scope:verifiedScope(scope),observedAtMs:Date.now(),result};
  }
  async function verifySettingsReceipt(plan,receipt) {
    const received={...receipt,receivedAtMs:Date.now()};
    // A wrapped reply may carry an older readback, but cannot replace this
    // host's separate status invocation after the acknowledgement was received.
    if(isSettingsAcceptance(received.result))delete received.readback;
    const verified=verifySettingsOnly(plan,received,scope);
    if(!isSettingsAcceptance(received.result)||verified.code!=='NATIVE_SETTINGS_READBACK_MISSING'||!plan.cameraBinding)return verified;
    try {
      // The acceptance remains unchanged. Only a new, bound metadata call can
      // establish the applied values; this path never dispatches settings again.
      const readback=await readSettingsStatus();
      const result=verifySettingsOnly(plan,{...received,readback},scope);
      if(result.ok&&settingsReadSession!=null){
        expectedSession=settingsReadSession;settingsReadSession=null;settingsRebindPlan=null;
      }
      return result;
    } catch {return verified;}
  }
  function prepareSettingsReadback(plan) {
    if(plan?.cameraBinding&&plan.expected?.mode!=null&&plan.observedMode!=null&&plan.expected.mode!==plan.observedMode) {
      // Read-only reconciliation after a bound acceptance (or of an existing
      // journal). This never permits another write and cannot verify success.
      expectedSession??=plan.cameraBinding.sessionId;
      settingsRebindPlan=plan;
    }
  }
  const appKey=identity=>['JH-camera-application',turn.threadId,scope.deviceId,scope.cameraSessionRevision,identity];
  const bind=()=>commandBinding(scope);
  let packageForResult={};
  try {
    if(!base&&(!refs.length||start.operation==='status')) {
      const journal=scope?new ApplicationJournal(directory,appKey(['settings',requestId])):null;
      const existing=journal?.pending();
      if(wantsDevice && existing) {
        if(start.operation!=='status' && existing.turnDigest!==digest(turn.utterance)) return staleSafeResult('TURN_BINDING_CONFLICT');
        const state=await inspectSettings(existing);
        return {...state,owner:'camera'};
      }
      if(start.operation==='status') return staleSafeResult('NO_EXISTING_CAMERA_COMMAND',{owner:'camera'});
      let currentSettings=start.currentSettings;
      if(wantsDevice && scope) {
        // A status read leaves the existing preview and AUTO state intact. Acquiring a frame here would disarm them.
        try {
          const statusReceipt=await readSettingsStatus(),native=statusReceipt.result;
          const observed=settingsStatusObservation(statusReceipt,scope);
          if(observed)currentSettings=observed;
          else if(!currentSettings && native?.ok===true && native.status==='APPLIED_VERIFIED' && native.appliedToCamera===true &&
              native.captureAttempted!==true && typeof native.sessionId==='string' &&
              (scope.sessionId==null || scope.sessionId===native.sessionId)) {
            currentSettings={...verifiedScope(scope),verifiedByHost:true,observedAtMs:Date.now(),
              sessionId:native.sessionId,mode:native.actualMode,styleToken:native.actualStyle};
          }
        } catch { /* The model may still plan an absolute change without a comparative baseline. */ }
      }
      const plan=await decideSettingsOnly({turn,scope,currentSettings,drive,ask});
      const result={owner:'camera',settings:plan,status:plan.status,nativeVerified:false,automaticReplayAllowed:false};
      packageForResult=result;
      if(!wantsDevice||!scope||plan.status!=='SETTINGS_READY'||!plan.toolArgs) return result;
      if(route.pendingReadback) return {...result,...staleSafeResult('PREVIOUS_EFFECT_STATUS_REQUIRED')};
      await current();
      const entry={kind:'settings',binding:bind(),expected:plan.expected,settings:plan.settings,
        turnDigest:digest(turn.utterance),argsDigest:digest(plan.toolArgs),
        ...(plan.cameraBinding?{cameraBinding:plan.cameraBinding,observedMode:plan.observedMode}:{})};
      if(!journal.reserve(0,entry)) return {...result,...await inspectSettings(journal.pending())};
      let native;
      try {native=await ask('life_android_camera_settings_v2',plan.toolArgs);}
      catch {return {...result,...await inspectSettings(entry)};}
      const receipt=actualSettingsReceipt(native,plan.toolArgs,scope);
      if(isSettingsAcceptance(receipt.result)&&verifySettingsOnly(plan,receipt,scope).code==='NATIVE_SETTINGS_READBACK_MISSING')
        prepareSettingsReadback(plan);
      await current();
      const verified=await verifySettingsReceipt(plan,receipt);
      if(!verified.ok) return isSettingsAcceptance(receipt.result)
        ? {...result,...staleSafeResult('SETTINGS_RESULT_UNCONFIRMED'),readback:verified}
        : {...result,...await inspectSettings(entry)};
      return {...result,status:'NATIVE_SETTINGS_VERIFIED',nativeVerified:true,readback:verified};
    }

    const id=base?.goalId??digest(['camera-language-goal',turn.threadId,turn.sourceRef]).slice(0,32);
    if(start.operation==='status'){
      requireThat(scope&&previous,'EXISTING_GOAL_STATUS_REQUIRED');
      activeReference=previous;
      const journal=new ApplicationJournal(directory,appKey(goalKey(previous)));
      const last=journal.pending();
      return {owner:'camera',reference:goalKey(previous),...(last
        ? await recover(last) : staleSafeResult('NO_EXISTING_CAMERA_COMMAND'))};
    }
    const request={goalId:id,requestId,baseVersion:base?.version??0,baseDigest:base?.digest??null,
      referenceImageRefs:refs,style:turn.utterance};
    // A separate B room consumes the authenticated account's active goal without asking GPT to redesign it.
    const direct=start.operation==='apply-handoff';
    const decision=direct?{status:'GOAL_READY',handoff:start.handoff}:await director.decideLanguage(request);
    const goal=decision.handoff?.B;
    if(!goal) return {owner:'camera',status:decision.status,decision,nativeVerified:false,automaticReplayAllowed:false,
      limits:(decision.intent?.visualRequests??[]).map(r=>({dimension:r.dimension,requested:r.description,code:'UNSUPPORTED_AS_REQUESTED'}))};
    acceptHandoff(decision.handoff.C,store.latest(goal.goalId));
    requireThat(store.isCurrent(goal) && isDeepStrictEqual(goal,decision.handoff.C),'BC_GOAL_MISMATCH');
    activeReference=goal;
    if(direct)acceptHandoff(goal,base);
    const parent=direct?(history.find(g=>g.digest===goal.parentDigest)??null):
      (previous?.goalId===goal.goalId?previous:null);
    const application=direct && start.application?verifyShootingApplication(goal,start.application):
      planShootingApplication({goal,previous:parent,requests:decision.intent?.visualRequests??[]});
    if(direct)requireThat((application.parentProof?.digest??null)===(parent?.digest??null),'APPLICATION_PARENT_MISMATCH');
    const result={owner:'camera',status:decision.status,decision,application,nativeVerified:false,automaticReplayAllowed:false};
    packageForResult=result;
    if(!wantsDevice||!scope||decision.status!=='GOAL_READY') return result;
    const journal=new ApplicationJournal(directory,appKey(goalKey(goal)));
    const existing=journal.pending();
    if(existing) return {...result,...await recover(existing)};
    if(route.pendingReadback) return {...result,...staleSafeResult('PREVIOUS_EFFECT_STATUS_REQUIRED')};
    let index=0;
    function claim(details) {
      requireThat(store.isCurrent(goal),'STALE_REFERENCE_GOAL');
      requireThat(journal.reserve(index++,{...details,binding:bind(),sceneRevision:scope.sceneRevision}),'CAMERA_COMMAND_ALREADY_CLAIMED');
    }
    const ports={director,isCurrent:()=>valid && store.isCurrent(goal),
      frame:()=>callGoal('frame'),status:()=>callGoal('status'),
      measure:input=>ask('MEASURE_CONFIRMED_SUBJECT',input),
      apply:async (nativeGoal,_scope,roomBProtocol)=>{
        await current();claim({...nativeExpectation(nativeGoal),reference:goalKey(goal),roomBProtocol,bindingSession:scope.sessionId??null});
        return callGoal('apply',nativeGoal);
      },
      applySettings:async (toolArgs,_scope,partial)=>{
        const compiled=prepareSettings({plan:partial.compilerPlan,commandId:scope.commandId,taskDigest:scope.taskDigest,deviceId:scope.deviceId});
        requireThat(compiled.ok && isDeepStrictEqual(compiled.toolArgs,toolArgs),'PARTIAL_SETTING_BINDING');
        await current();claim({kind:'partial',expected:compiled.expected,settings:partial.compilerPlan,argsDigest:digest(toolArgs)});
        const reply=actualSettingsReceipt(await ask('life_android_camera_settings_v2',toolArgs),toolArgs,scope);
        await current();
        const plan={status:'SETTINGS_READY',binding:verifiedScope(scope),settings:partial.compilerPlan,toolArgs,expected:compiled.expected};
        return verifySettingsOnly(plan,reply,scope).ok?reply.result:null;
      },
      emit:async input=>{await current();const reply=await ask('DELIVER_MOVEMENT_GUIDANCE',input);await current();return reply;}
    };
    const workflow=new CameraGoalWorkflow(scope,ports);
    let field=await workflow.prepare({handoff:goal,application});
    // After an explicitly acknowledged native transition, let the new pipeline yield its own frame.
    // observeStatus uses only the permitted next step in the same workflow and never repeats an uncertain apply.
    for(const pause of [150,300,600,950,1400,1800]) {
      if(!['FRESH_FRAME_PENDING','PARTIAL_READBACK_PENDING','SETTINGS_PENDING','NATIVE_GUIDANCE_PENDING'].includes(field.code)) break;
      await delay(pause);
      field=await workflow.observeStatus();
    }
    const last=journal.pending();
    if(field.code==='GUIDANCE_READY') {
      const delivery=await workflow.showGuidance();
      if(delivery.capture)return {...result,...delivery.capture,field,delivery};
      return {...result,status:delivery.code,nativeVerified:delivery.ok && field.application?.status==='NATIVE_GOAL_VERIFIED',
        field,delivery,...(delivery.cHandoff?{cHandoff:delivery.cHandoff}:{}),automaticReplayAllowed:false};
    }
    if(field.capture)return {...result,...field.capture,field};
    if(!field.ok && last && last.kind==='goal') {
      return {...result,...await recover(last),field};
    }
    return {...result,status:field.code,nativeVerified:['PARTIAL_NATIVE_VERIFIED','NATIVE_GOAL_VERIFIED'].includes(field.application?.status),
      field,...(field.cHandoff?{cHandoff:field.cHandoff}:{}),automaticReplayAllowed:false};
  } catch(error) {
    return {...packageForResult,owner:'camera',status:errorCode(error),nativeVerified:false,automaticReplayAllowed:false};
  }

  async function recover(last) {
    if(last.kind==='settings'||last.kind==='partial') return inspectSettings(last);
    if(expectedSession!=null && originalGoalCommand(last,scope) && typeof last.sessionId==='string' &&
       validSessionTransition(expectedSession,last.sessionId,true))expectedSession=last.sessionId;
    try {return await inspectPending(last,scope,()=>callGoal('status'));}
    catch {return staleSafeResult('NATIVE_STATUS_UNCONFIRMED');}
  }
  async function inspectSettings(last) {
    if(!scope || last.binding!==bind()) return staleSafeResult('ORIGINAL_COMMAND_STATUS_REQUIRED');
    try {
      prepareSettingsReadback(last);
      await current();
      const receipt=await ask('READ_EXISTING_SETTINGS_RECEIPT',{scope});
      await current();
      if(digest(receipt?.toolArgs??null)===last.argsDigest){
        const plan={status:'SETTINGS_READY',binding:verifiedScope(scope),expected:last.expected,settings:last.settings,toolArgs:receipt.toolArgs,
          ...(last.cameraBinding?{cameraBinding:last.cameraBinding,observedMode:last.observedMode}:{})};
        const verified=await verifySettingsReceipt(plan,receipt);
        if(verified.ok) return {status:last.kind==='partial'?'PARTIAL_COMMAND_VERIFIED_GOAL_UNCONFIRMED':'NATIVE_SETTINGS_VERIFIED',
          nativeVerified:true,goalApplied:false,readback:verified,readStatusOnly:true,automaticReplayAllowed:false};
      }
    } catch { /* Offline or unknown acknowledgements never trigger another dispatch. */ }
    return staleSafeResult('SETTINGS_RESULT_UNCONFIRMED');
  }
}

export async function runShootingHost(input,output,directory,{referenceFirst,referenceGuide}={}) {
  // exec_command keeps an interactive stdin only through its PTY. Raw mode
  // disables terminal echo/canonical line limits; readline still splits JSON
  // packets on newlines. Restore an existing terminal mode on every exit.
  let previousRaw=null;
  if(input.isTTY&&typeof input.setRawMode==='function') {
    previousRaw=input.isRaw===true;
    try {input.setRawMode(true);}
    catch {
      try {input.setRawMode(previousRaw);}catch {}
      output.write(JSON.stringify({status:'SHOOTING_TTY_MODE_UNAVAILABLE',nativeVerified:false,
        automaticReplayAllowed:false})+'\n');return;
    }
  }
  const reader=createInterface({input,crlfDelay:Infinity});
  const rows=reader[Symbol.asyncIterator]();
  const send=value=>output.write(JSON.stringify(value)+'\n');
  async function read() {
    const row=await rows.next();
    requireThat(!row.done && Buffer.byteLength(row.value)<=512*1024,'SHOOTING_HOST_INPUT_REQUIRED');
    return JSON.parse(row.value);
  }
  async function ask(operation,payload) {
    const callId=randomUUID();send({callId,operation,payload});
    const reply=await read();
    requireThat(reply.callId===callId,'SHOOTING_REPLY_BINDING');
    if(reply.error) throw new Error(/^[A-Z][A-Z0-9_]*$/.test(reply.error.code)?reply.error.code:'SHOOTING_PORT_UNAVAILABLE');
    requireThat(Object.hasOwn(reply,'result'),'SHOOTING_REPLY_REQUIRED');
    return reply.result;
  }
  // Bind the real stdio path as well as the embeddable function path. The parent
  // code-mode driver services these ports with actual tools/current observations.
  const bridge=createReferenceHostBridge({ask});
  try {send(await handleShootingTurn(await read(),{directory,ask,
    referenceFirst:referenceFirst??bridge.referenceFirst,
    referenceGuide:referenceGuide??bridge.referenceGuide}));}
  catch(error){send({status:errorCode(error),nativeVerified:false,automaticReplayAllowed:false});}
  finally {
    reader.close();
    if(previousRaw!==null)try {input.setRawMode(previousRaw);}catch {}
  }
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  await runShootingHost(process.stdin,process.stdout,process.argv[2]);
