/** Host adapter. Ports must use the existing authenticated task/device command.
 * It neither opens a phone connection nor implements natural-language inference.
 * Room A decides before frame; the field port only measures the chosen subject.
 * Instances are request-local. Do not persist frames or replay an unknown write. */
import {readCaptureReceipt} from './capture-receipt.mjs';
import {cameraHandoff,matchesTarget,movementLines,nativeAimStage,placementLines,validBox} from './composition-guidance.mjs';
import {acceptHandoff,digest,freeze,requireThat,verifyGoal} from './reference-goal.mjs';
import {renderGoalMovements} from '../../jh-assistant-hub/scripts/camera-response.mjs';
import {applicationReport,nativeBaseline,partialSettings,projectionLimits,sameNativeValue,verifyShootingApplication} from './shooting-application.mjs';
const hex=x=>typeof x==='string'&&/^[a-f0-9]{32}$/.test(x);
const record=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const fail=code=>({ok:false,code,nextUserAction:null,automaticReplayAllowed:false});
export function validSessionTransition(before,after,modeChanged) {
  if(before===after)return true;
  // JH218 uses the Activity UUID plus its CameraX generation. A mode rebind may advance just that generation.
  const parse=s=>/^([^:]+):([0-9]+)$/.exec(s);
  const old=parse(before),fresh=parse(after);
  return Boolean(modeChanged&&old&&fresh&&old[1]===fresh[1]&&Number(fresh[2])>Number(old[2]));
}
export function validGoalFrame(frame,now=Date.now()) {
  return record(frame)&&frame.ok===true&&frame.code==='CURRENT_CAMERA_FRAME'&&hex(frame.frameId)&&
    typeof frame.sessionId==='string'&&frame.sessionId.length>0&&frame.coordinateSpace==='UPRIGHT_CROPPED_ANALYSIS_IMAGE'&&
    Number.isFinite(frame.aspect)&&frame.aspect>=.4&&frame.aspect<=3&&
    Number.isFinite(frame.minZoom)&&Number.isFinite(frame.maxZoom)&&frame.minZoom>0&&frame.maxZoom>=frame.minZoom&&
    Number.isSafeInteger(frame.observedAtMs)&&frame.observedAtMs<=now&&now-frame.observedAtMs<=60000;
}
export function bindAppliedGoal(goal,receipt,scope) {
  if(!record(receipt)||receipt.ok!==true||receipt.code!=='APPLIED_VERIFIED'||receipt.status!=='APPLIED_VERIFIED'||receipt.appliedToCamera!==true||
     !nativeAimStage(receipt)||
     receipt.goalId!==goal.id||receipt.frameId!==goal.frameId||receipt.sessionId!==goal.sessionId||
     !Number.isFinite(receipt.actualZoom)||Math.abs(receipt.actualZoom-goal.zoom)>.02||
     receipt.actualMode!==goal.mode||receipt.actualStyle!==goal.style||receipt.captureAttempted!==false||
     !Array.isArray(receipt.movementLines)||receipt.movementLines.length!==3||
     receipt.movementLines.some((line,i)=>line!==goal.movementLines[i]))return null;
  if(!matchesTarget(receipt.actualTarget,goal.target) || receipt.actualPresetId!==goal.presetId ||
     receipt.actualExpiresAt!==goal.expiresAt || receipt.guidanceDisplayed!==true ||
     receipt.autoButtonEnabled!==(nativeAimStage(receipt)==='WAITING_USER_AUTO_BUTTON'))return null;
  return {...scope,verifiedByHost:true,appliedToCamera:true,status:'APPLIED_VERIFIED',goalId:goal.id,
    frameId:goal.frameId,sessionId:goal.sessionId,movementLines:[...receipt.movementLines]};
}
/** C calls this with the current A key and a fresh status from its authenticated original command. */
export function acceptCameraHandoff(goal,active,packet,native,now=Date.now()) {
  acceptHandoff(goal,active);
  acceptHandoff(goal,packet?.reference);
  const profile=goal.styleProfile;
  requireThat(packet.schema==='RoomBCameraHandoffV1' && packet.settingsVersion===goal.version &&
    ['WAITING_USER_AUTO_BUTTON','AIMING_SEARCHING','AIMING_ACTIVE','AIMING_BACKGROUND','AIMING_HOLD','FREEZE_PENDING'].includes(packet.stage) &&
    packet.coordinateSpace==='UPRIGHT_CROPPED_ANALYSIS_IMAGE' && matchesTarget(packet.target,profile.composition.target) &&
    packet.presetId===profile.composition.presetId && Number.isSafeInteger(packet.expiresAt) &&
    packet.actual?.mode===profile.mode && packet.actual?.style===goal.styleToken &&
    sameNativeValue('zoom',packet.actual?.zoom,profile.zoom) && Array.isArray(packet.movementLines) &&
    packet.movementLines.length===3 && hex(packet.nativeGoalId) && hex(packet.frameId) &&
    typeof packet.sessionId==='string' && packet.sessionId.length>0,'C_HANDOFF_MISMATCH');
  const packetStage=nativeAimStage({roomBProtocol:1,roomCProtocol:packet.roomCProtocol,freezeReason:packet.freezeReason,autoArmed:packet.autoArmed,freezePending:packet.freezePending,
    framingEvidence:packet.framingEvidence,subjectTracked:packet.subjectTrackingState==='TRACKED',subjectTrackingState:packet.subjectTrackingState});
  requireThat(packet.targetEvidence==='NATIVE_COORDINATES' && packetStage===packet.stage &&
    packet.nativeGuidanceDisplayed===true && packet.nativeButtonEnabled===(packetStage==='WAITING_USER_AUTO_BUTTON'),
    'C_NATIVE_STATE_MISMATCH');
  const expected={id:packet.nativeGoalId,sessionId:packet.sessionId,frameId:packet.frameId,
    mode:profile.mode,style:goal.styleToken,zoom:profile.zoom,target:profile.composition.target,expiresAt:packet.expiresAt,
    presetId:profile.composition.presetId,movementLines:packet.movementLines,reference:packet.reference,roomBProtocol:1};
  const capture=readCaptureReceipt(expected,native,now);
  if(capture)return freeze(capture);
  requireThat(packet.expiresAt>now,'C_HANDOFF_MISMATCH');
  const currentStage=nativeAimStage(native);
  requireThat(currentStage && !(packetStage!=='WAITING_USER_AUTO_BUTTON' && currentStage==='WAITING_USER_AUTO_BUTTON') &&
    !(packetStage==='FREEZE_PENDING' && currentStage!=='FREEZE_PENDING' &&
      !(native.roomCProtocol===1 && native.autoArmed===true)),'C_NATIVE_STATE_MISMATCH');
  requireThat(bindAppliedGoal(expected,native,{}),'C_NATIVE_STATE_MISMATCH');
  return freeze(cameraHandoff(packet.reference,{...expected,expiresAt:packet.expiresAt},native,
    currentStage));
}
export class CameraGoalWorkflow {
  constructor(scope,ports) {
    if(!record(scope)||!['threadId','sourceRef','deviceId','taskDigest','commandId'].every(k=>typeof scope[k]==='string'&&scope[k])||
       !Number.isSafeInteger(scope.cameraSessionRevision)||!Number.isSafeInteger(scope.sceneRevision)||
       !['frame','measure','apply','status','emit','isCurrent'].every(k=>typeof ports?.[k]==='function')||
       !['decide','isCurrent'].every(k=>typeof ports?.director?.[k]==='function'))throw Error('HOST_PORTS_REQUIRED');
    this.scope=Object.freeze({...scope});this.ports=ports;this.state='NEW';this.goal=null;this.evidence=null;this.now=ports.now??Date.now;
  }
  current() {
    return this.ports.isCurrent(this.scope)===true && (!this.reference || this.ports.director.isCurrent(this.reference)===true);
  }
  referenceKey() {
    const {goalId,version,digest}=this.reference;
    return {goalId,version,digest};
  }
  liveGoal() {return this.current()&&this.goal&&this.goal.expiresAt>this.now();}
  async prepare(input) {
    if(this.state!=='NEW')return fail('NEW_REQUEST_REQUIRED');
    this.state='DECIDING';
    try {
      if(!this.current())return this.stop('STALE_REQUEST');
      let selected, request=input;
      // Existing initial callers provide {referenceImageRefs,style}; trusted request scope supplies stable IDs.
      if (record(input) && Object.keys(input).length===2 && Object.hasOwn(input,'style') && Array.isArray(input.referenceImageRefs)) {
        const shot=[this.scope.threadId,this.scope.sourceRef,this.scope.taskDigest,this.scope.cameraSessionRevision];
        request={goalId:digest(['reference-shot',...shot]).slice(0,32),requestId:digest(['reference-turn',...shot]).slice(0,32),
          baseVersion:0,baseDigest:null,style:input.style,referenceImageRefs:input.referenceImageRefs.map(r=>
            typeof r==='string' ? {role:'USER_REFERENCE',id:r} : r)};
      }
      if(Object.hasOwn(input,'handoff')) {
        if(Object.keys(input).some(key=>!['handoff','application'].includes(key)))return this.stop('MIXED_REFERENCE_INPUT');
        selected=input.handoff;
      } else {
        selected=(await this.ports.director.decide(request)).B;
      }
      this.reference=freeze(structuredClone(verifyGoal(selected)));
      if(!this.current())return this.stop('STALE_REFERENCE_GOAL');
      if(Object.hasOwn(input,'application')) {
        this.application=verifyShootingApplication(this.reference,input.application);
        if(this.application.unsupportedOnly)return this.stop('NO_SUPPORTED_SETTINGS');
        // Before frame() invalidates the old native goal, read any existing native status for this scope.
        // A new camera session may have no previous goal. Its authenticated frame still contains current settings.
        try { this.priorStatus=await this.ports.status(this.scope); } catch { this.priorStatus=null; }
      }
      this.referenceInput=request;
      this.confirmedTransitions=0;
      this.state='READING';
      return await this.readAndBind();
    } catch(error) {
      const code=Object.hasOwn(input??{},'application') && /^[A-Z][A-Z0-9_]+$/.test(error?.message)
        ?error.message:'PREPARATION_RESULT_UNCONFIRMED';
      return this.stop(code);
    }
  }
  async readAndBind() {
    const profile=this.reference.styleProfile,request=this.referenceInput;
    try {
      // One mode rebind and one zoom update may each require a fresh frame.
      // They are confirmed transitions, never retries of an unknown mutation.
      while(this.confirmedTransitions<=2) {
        if(!this.current())return this.stop('STALE_REQUEST');
        const observed=await this.ports.frame(this.scope);
        if(this.application&&this.transition&&this.current()&&observed?.verifiedByHost===true &&
           ['CAMERA_SETTINGS_STILL_APPLYING','CAMERA_FRESH_FRAME_REQUIRED'].includes(observed.result?.code)) {
          this.state='WAITING_FRESH_FRAME';
          return this.result({...fail('FRESH_FRAME_PENDING'),readStatusOnly:true},'PENDING');
        }
        if(!this.current()||observed?.verifiedByHost!==true||observed?.imageReceived!==true||
           !validGoalFrame(observed.result,this.now())||(request.referenceImageRefs??[]).some(r=>r.id===observed.result.frameId))return this.stop('CURRENT_CAMERA_FRAME_REQUIRED');
        const frame=observed.result;
        if(!this.goal && this.scope.sessionId!=null && this.scope.sessionId!==frame.sessionId)return this.stop('FRAME_SESSION_MISMATCH');
        if(this.goal&&frame.frameId===this.goal.frameId)return this.stop('FRESH_FRAME_ID_REQUIRED');
        if(this.application) {
          const actual=nativeBaseline(frame,this.priorStatus);
          this.baseline??=actual;
          if(this.transition) {
            if(!validSessionTransition(this.transition.sessionId,frame.sessionId,this.transition.field==='mode')||
              !sameNativeValue(this.transition.field,actual[this.transition.field],this.transition.value))
              return this.stop('SETTINGS_REBIND_NOT_SETTLED');
            this.transition=null;
          }
          const limits=projectionLimits(this.application,this.reference,frame,actual);
          if(limits.length)return await this.preparePartial(frame,actual,limits);
        }
        if (Math.abs(frame.aspect/profile.aspect-1)>=.025) return this.stop('REFERENCE_ASPECT_MISMATCH');
        if (profile.zoom<frame.minZoom || profile.zoom>Math.min(20,frame.maxZoom)) return this.stop('REFERENCE_ZOOM_UNSUPPORTED');
        if(frame.roomBProtocol!==1)return this.stop('NATIVE_GUIDANCE_UPDATE_REQUIRED');
        if(typeof frame.previewMirrored!=='boolean')return this.stop('NATIVE_FRAME_PROTOCOL_MISMATCH');
        this.roomBProtocol=frame.roomBProtocol;
        const measured=await this.ports.measure({frame,referenceGoal:structuredClone(this.reference),scope:this.scope});
        const fields=['goalId','version','digest','frameId','sessionId','subjectMatched','source'];
        if(!record(measured)||Object.keys(measured).some(k=>!fields.includes(k) && k!=='movementLines')||!fields.every(k=>Object.hasOwn(measured,k))||
           measured.goalId!==this.reference.goalId||measured.version!==this.reference.version||measured.digest!==this.reference.digest||
           measured.frameId!==frame.frameId||measured.sessionId!==frame.sessionId||typeof measured.subjectMatched!=='boolean')
          return this.stop('FIELD_MEASUREMENT_MISMATCH');
        const unmeasured=measured.source===null && measured.subjectMatched===false;
        if(!unmeasured && !validBox(measured.source))return this.stop('GOAL_PLAN_BINDING_INVALID');
        const target=profile.composition.target;
        const lines=unmeasured?placementLines(target,frame.previewMirrored):movementLines(measured.source,target,frame.previewMirrored);
        // The existing 32-hex wire ID commits to the A revision and this particular native observation.
        // b000 identifies a target-only wire box. Android cannot treat it as an observed subject or alignment.
        const id=(unmeasured?'b000':'b001')+digest(['JH218-B',this.referenceKey(),this.scope.commandId,frame.sessionId,frame.frameId,
          measured.source,lines]).slice(0,28);
        // Keep B's two-minute manual placement window. A C-capable camera also gets
        // the full one-minute wait plus time for its fresh frame and freeze.
        const lifetime=120000+(frame.roomCProtocol===1?65000:0);
        const goal={id,sessionId:frame.sessionId,frameId:frame.frameId,
          source:unmeasured?structuredClone(target):measured.source,movementLines:lines,subject:profile.subject,
          target:structuredClone(profile.composition.target),presetId:profile.composition.presetId,zoom:profile.zoom,
          mode:profile.mode,style:this.reference.styleToken,aspect:frame.aspect,expiresAt:this.now()+lifetime};
        if(!this.current()||!validGoalFrame(frame,this.now()))return this.stop('STALE_FRAME');
        if(!this.validPlan(goal,frame))return this.stop('GOAL_PLAN_BINDING_INVALID');

        this.goal=structuredClone(goal);this.state='APPLYING';
        let applied;
        try {applied=await this.ports.apply(structuredClone(this.goal),this.scope,this.roomBProtocol);}
        catch {
          if(!this.application)return this.stop('PREPARATION_RESULT_UNCONFIRMED');
          this.uncertainWrite=true;
          this.state='WAITING_SETTINGS';
          return this.observeStatus();
        }
        if(!this.current())return this.stop('STALE_REQUEST');
        if(applied?.ok===true&&applied.code==='GOAL_REFRESH_FRAME_REQUIRED'&&applied.goalAccepted===false&&
           applied.appliedToCamera===false&&applied.nextAction==='READ_FRESH_FRAME_AND_REPLAN') {
          if(this.application) {
            const hasMode=Object.hasOwn(applied,'requestedMode'),hasZoom=Object.hasOwn(applied,'requestedZoom');
            if(hasMode===hasZoom)return this.stop('UNBOUND_REFRESH_TRANSITION');
            const field=hasMode?'mode':'zoom', value=hasMode?applied.requestedMode:applied.requestedZoom;
            if(!sameNativeValue(field,value,this.goal[field]) || this.transitions?.has(field))
              return this.stop('UNBOUND_REFRESH_TRANSITION');
            (this.transitions??=new Set()).add(field);
            this.transition={field,value,sessionId:frame.sessionId};
          }
          if(++this.confirmedTransitions>2)return this.stop('SETTINGS_REBIND_NOT_SETTLED');
          this.state='READING';continue;
        }
        if(applied?.ok!==true||applied.code!=='APPLYING'||applied.goalId!==this.goal.id) {
          if(!this.application)return this.stop('APPLY_RESULT_UNCONFIRMED');
          this.state='WAITING_SETTINGS';
          this.applyReason=typeof applied?.code==='string'&&/^[A-Z][A-Z0-9_]{0,80}$/.test(applied.code)?applied.code:'APPLY_RESULT_UNCONFIRMED';
          return this.observeStatus();
        }
        this.state='WAITING_SETTINGS';return this.observeStatus();
      }
    } catch {return this.stop('PREPARATION_RESULT_UNCONFIRMED');}
  }
  validPlan(g,f) {
    const keys=['id','sessionId','frameId','subject','source','target','zoom','aspect','mode','style','presetId','expiresAt','movementLines'];
    return record(g)&&Object.keys(g).length===keys.length&&keys.every(k=>Object.hasOwn(g,k))&&hex(g.id)&&
      g.frameId===f.frameId&&g.sessionId===f.sessionId&&g.aspect===f.aspect&&
      typeof g.subject==='string'&&g.subject.trim().length>0&&g.subject.length<=80&&validBox(g.source)&&validBox(g.target)&&
      g.target.left>=.02&&g.target.top>=.02&&g.target.right<=.98&&g.target.bottom<=.98&&
      Number.isFinite(g.zoom)&&g.zoom>=f.minZoom&&g.zoom<=Math.min(20,f.maxZoom)&&
      ['GENERAL','FOOD','PORTRAIT','LANDSCAPE','NIGHT','CLOSEUP_DOCUMENT'].includes(g.mode)&&
      typeof g.style==='string'&&g.style.length>0&&g.style.length<=96&&/^(P(0[1-9]|1[0-8])|X0[1-8])$/.test(g.presetId)&&
      Number.isSafeInteger(g.expiresAt)&&g.expiresAt>this.now()&&g.expiresAt-this.now()<=900000&&
      Array.isArray(g.movementLines)&&g.movementLines.length===3&&g.movementLines.every(x=>typeof x==='string'&&x.trim()&&x.length<=100&&!/[\u0000-\u001f\u007f]/u.test(x));
  }
  result(response,status,actual=null) {
    if(!this.application)return response;
    return {...response,application:applicationReport(this.application,this.baseline,status,actual,this.limits??[])};
  }
  stop(code) {this.state='STOPPED';this.evidence=null;return this.result(fail(code),'NOT_VERIFIED');}

  async preparePartial(frame,actual,limits) {
    this.limits=limits;
    // Never substitute a different native target/zoom into A's signed design or expose an incorrect goal to local AUTO.
    const partial=partialSettings(this.application,this.reference,frame,actual,this.scope);
    if(!partial || !this.ports.applySettings)return this.stop(limits[0].code);
    if(!this.current()||!validGoalFrame(frame,this.now()))return this.stop('STALE_FRAME');
    this.state='APPLYING_PARTIAL';
    let acknowledgement;
    try {acknowledgement=await this.ports.applySettings(partial.toolArgs,this.scope,partial);} catch {acknowledgement=null;}
    if(!this.current())return this.stop('STALE_REQUEST');
    // The settings-only extension's native gate confirms mode/style but returns no values.
    // One independent, actual frame inspects all three values including fields preserved by a selective update.
    this.partial={plan:partial,priorFrame:frame.frameId,acknowledged:acknowledgement?.ok===true &&
      acknowledgement.code==='CAMERA_SETTINGS_APPLIED' && acknowledgement.resultVerified===true};
    this.state='WAITING_PARTIAL_READBACK';
    return this.observePartial();
  }
  async observePartial() {
    if(this.state!=='WAITING_PARTIAL_READBACK')return fail('STATUS_STAGE_INVALID');
    this.state='READING_PARTIAL';
    if(!this.current())return this.stop('STALE_REQUEST');
    let observed;
    try {observed=await this.ports.frame(this.scope);} catch {observed=null;}
    if(!this.current())return this.stop('STALE_REQUEST');
    if(observed?.verifiedByHost!==true || observed.imageReceived!==true || !validGoalFrame(observed.result,this.now())) {
      this.state='WAITING_PARTIAL_READBACK';
      return this.result({...fail('PARTIAL_READBACK_PENDING'),readStatusOnly:true},'UNVERIFIED');
    }
    const frame=observed.result;
    const changedMode=this.partial.plan.changed.includes('mode');
    if(frame.frameId===this.partial.priorFrame || !validSessionTransition(this.partial.plan.priorSession,frame.sessionId,changedMode))
      return this.stop('PARTIAL_READBACK_BINDING_MISMATCH');
    const values=nativeBaseline(frame);
    if(!['mode','style','zoom'].every(k=>sameNativeValue(k,values[k],this.partial.plan.expected[k])))
      return this.stop('PARTIAL_SETTINGS_NOT_VERIFIED');
    if(!this.partial.acknowledged) {
      this.state='STOPPED';
      return this.result(fail('PARTIAL_WRITE_UNCONFIRMED'),'OBSERVED_SETTINGS_ONLY',values);
    }
    this.state='PARTIAL_SETTINGS_VERIFIED';
    return this.result({ok:true,code:'PARTIAL_SETTINGS_VERIFIED',reference:this.referenceKey(),
      writeAcknowledged:this.partial.acknowledged,goalApplied:false,autoArmed:false},'PARTIAL_NATIVE_VERIFIED',values);
  }
  async observeStatus() {
    if(this.state==='WAITING_FRESH_FRAME'){this.state='READING';return this.readAndBind();}
    if(this.state==='WAITING_PARTIAL_READBACK')return this.observePartial();
    if(!['WAITING_SETTINGS','READY'].includes(this.state))return fail('STATUS_STAGE_INVALID');
    if(!this.liveGoal())return this.stop('STALE_REQUEST');
    try {
      const receipt=await this.ports.status(this.scope);
      if(!this.current())return this.stop('STALE_REQUEST');
      const capture=readCaptureReceipt({...this.goal,reference:this.referenceKey()},receipt,this.now());
      if(capture) {
        this.state=capture.status;
        return {ok:capture.captureCompleted,code:capture.status,capture};
      }
      if(!this.liveGoal())return this.stop('STALE_REQUEST');
      this.evidence=bindAppliedGoal({...this.goal,roomBProtocol:this.roomBProtocol},receipt,this.scope);
      if(this.evidence){
        this.lastReceipt=receipt;
        const stage=nativeAimStage(receipt);
        const code=stage==='WAITING_USER_AUTO_BUTTON'?'GUIDANCE_READY':stage;
        this.state=code==='GUIDANCE_READY'?'READY':code;
        return this.result({ok:true,code,nextUserAction:null,reference:this.referenceKey(),nativeGoalId:this.goal.id,evidence:this.evidence,
          ...(code==='GUIDANCE_READY'?{}:{cHandoff:cameraHandoff(this.referenceKey(),this.goal,receipt,stage)})},
          'NATIVE_GOAL_VERIFIED',{mode:receipt.actualMode,style:receipt.actualStyle,zoom:receipt.actualZoom});
      }
      if(receipt?.goalId===this.goal.id && receipt.frameId===this.goal.frameId && receipt.sessionId===this.goal.sessionId &&
         receipt.code==='APPLIED_VERIFIED' && receipt.appliedToCamera===true && receipt.captureAttempted===false &&
         nativeAimStage(receipt)==='WAITING_USER_AUTO_BUTTON' &&
         (receipt.guidanceDisplayed===false || receipt.autoButtonEnabled===false)) {
        this.state='WAITING_SETTINGS';
        return this.result({...fail('NATIVE_GUIDANCE_PENDING'),readStatusOnly:true},'PENDING');
      }
      if(receipt?.goalId===this.goal.id&&receipt.frameId===this.goal.frameId&&receipt.sessionId===this.goal.sessionId&&
         receipt.captureAttempted!==true&&receipt.code==='APPLYING') {
        this.state='WAITING_SETTINGS';return this.result({ok:false,code:'SETTINGS_PENDING',readStatusOnly:true,automaticReplayAllowed:false},'PENDING');
      }
      if(this.uncertainWrite && receipt?.goalId!==this.goal.id) {
        this.state='WAITING_SETTINGS';return this.result({...fail('STATUS_UNCONFIRMED'),readStatusOnly:true},'UNVERIFIED');
      }
      return this.stop(this.applyReason??'SETTINGS_NOT_VERIFIED');
    } catch {
      if(this.application){this.state='WAITING_SETTINGS';return this.result({...fail('STATUS_UNCONFIRMED'),readStatusOnly:true},'UNVERIFIED');}
      return this.stop('STATUS_UNCONFIRMED');
    }
  }
  async showGuidance() {
    if(this.state!=='READY'||this.deliveryInFlight)return fail('GUIDANCE_NOT_READY');
    this.deliveryInFlight=true;
    // Re-read before delivering, including when the caller resumed later.
    const refreshed=await this.observeStatus();if(refreshed.code!=='GUIDANCE_READY'){this.deliveryInFlight=false;return refreshed;}
    const g=this.goal;
    const guidance={goalId:g.id,frameId:g.frameId,sessionId:g.sessionId,lines:[...g.movementLines]};
    const cameraSceneEvidence={...this.scope,kind:'CURRENT_SCENE_OBSERVATION',verifiedByHost:true,
      sourceRole:'LIVE_PREVIEW',sceneRef:g.frameId};
    const text=renderGoalMovements(guidance,this.evidence,cameraSceneEvidence);
    if(text===null)return this.stop('GUIDANCE_INVALID');
    this.state='DELIVERING';
    try {
      const shown=await this.ports.emit({text,cameraGoalGuidance:guidance,cameraGoalEvidence:this.evidence,cameraSceneEvidence},this.scope);
      if(!this.liveGoal()||shown?.delivered!==true||shown.goalId!==g.id||shown.text!==text)return this.stop('GUIDANCE_DELIVERY_UNCONFIRMED');
      // The operator may tap, leave the pane, or change settings while chat is rendering.
      this.state='READY';
      const current=await this.observeStatus();
      if(current.code!=='GUIDANCE_READY')return current;
      this.state='WAITING_USER_AUTO_BUTTON';
      return {ok:true,code:'WAITING_USER_AUTO_BUTTON',nextUserAction:'PRESS_NATIVE_AUTO',goalId:g.id,reference:this.referenceKey(),nativeGoalId:g.id,
        cHandoff:cameraHandoff(this.referenceKey(),g,this.lastReceipt,this.state),autoArmed:false,captureCompleted:false};
    } catch {return this.stop('GUIDANCE_DELIVERY_UNCONFIRMED');}
  }
}
