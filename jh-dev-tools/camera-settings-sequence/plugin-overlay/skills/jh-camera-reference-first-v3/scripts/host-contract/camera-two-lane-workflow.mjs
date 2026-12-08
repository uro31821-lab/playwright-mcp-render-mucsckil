/** JH 7-only photo-first LEFT/RIGHT flow. No right-screen pixels, screenshots, OCR, camera frame upload or remote AUTO.
 * All identities/receipts come from trusted host callbacks. This module plans/validates;
 * it does not claim to execute ChatGPT image_gen or device MCP on its own.
 */
import {composeGptPyeonHandoff,validateGuideLines,verifiedCompositionZoom} from './gpt-camera-pyeon-handoff.mjs';
import {makeZoomOnlyGoal} from '../host/camera-zoom-only-intent.mjs';
import {prepareCameraStatus} from '../../../jh-camera-capture-flow/scripts/prepare-camera-status.mjs';
const obj=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const isId=x=>typeof x==='string'&&x.trim()===x&&x.length>0&&x.length<350;
const h32=/^[0-9a-f]{32}$/,h64=/^[0-9a-f]{64}$/;
const stop=(code,extras={})=>({ok:false,code,...extras,noRemoteShutter:true});
const scopeMatches=(a,b)=>a?.threadId===b?.threadId&&a?.sourceRef===b?.sourceRef;
const samePhoto=(item,binding)=>obj(item)&&scopeMatches(item,binding)&&item.referenceHandle===binding.referenceHandle&&item.planKey===binding.planKey;
const receiptFor=(item,binding)=>samePhoto(item,binding)&&item.taskDigest===binding.taskDigest;
const imageKey=x=>typeof x==='string'&&x.length>=8&&x.length<=350&&x.trim()===x;
const finalGuideText=lines=>lines.map((line,i)=>`${i===0?'🏴‍☠️ 카비서: ':''}${i+1}. ${line}`).join('\n');
/** A prepared final-channel payload is not a receipt that ChatGPT delivered it.
 * Keep the reviewed lines with their image so a RIGHT failure cannot erase them.
 */
function prepareFinalReply(binding,generatedImageRef,lines){
 return Object.freeze({kind:'CAMERA_REFERENCE_FINAL_REPLY',channel:'final',preparedOnly:true,
  deliveryVerified:false,binding:Object.freeze({...binding}),generatedImageRef,
  lines:Object.freeze([...lines]),text:finalGuideText(lines)});
}
export function matchesPreparedReferenceReply(reply,binding,imageRef){
 return obj(reply)&&obj(binding)&&isId(binding.threadId)&&isId(binding.sourceRef)&&isId(binding.referenceHandle)&&
  reply.kind==='CAMERA_REFERENCE_FINAL_REPLY'&&reply.channel==='final'&&
  reply.preparedOnly===true&&reply.deliveryVerified===false&&receiptFor(reply.binding,binding)&&
  h64.test(binding?.taskDigest??'')&&binding.planKey===`${binding.taskDigest}:${binding.referenceHandle}`&&
  imageKey(imageRef)&&reply.generatedImageRef===imageRef&&validateGuideLines(reply.lines)&&
  reply.text===finalGuideText(reply.lines);
}
function settingsArgsValid(args,scope,style){
 return obj(args)&&args.request_text===style&&typeof style==='string'&&style.length>0&&style.length<=160&&
  !/[\r\n]/.test(style)&&args.task_digest===scope.taskDigest&&args.camera_command_id===scope.cameraCommandId&&
  h32.test(args.camera_command_id)&&h64.test(args.task_digest)&&
  !('mode' in args)&&!('effects' in args)&&!('intensity' in args)&&
  !('image' in args)&&!('frame' in args)&&!('image_url' in args);
}
/** Only authenticated Secure56 METADATA. Never read or infer right-pane pixels.
 * Legacy callback names retain "Signed"; the default stdio adapter establishes
 * provenance through the actual tool transport, not a cryptographic signature.
 */
function liveMetadata(status,scope){
 return status?.code==='V2_CAMERA_UI_STATUS'&&status?.appCameraFlow==='AI_CAMERA_V2'&&
  status?.autoArmed===false&&status?.autoVisualActive===false&&status?.manualZoomOverride===false&&
  status?.cameraReadiness?.visibleRightPane===true&&status?.cameraReadiness?.cameraStreaming===true&&
  status?.cameraReadiness?.lifecycleStarted===true&&
  isId(status.sessionId)&&Number.isSafeInteger(status.rightWindowId)&&status.rightWindowId>0&&
  status.sessionId===scope.currentCameraSessionId&&status.rightWindowId===scope.currentRightWindowId;
}
function freshScope(oldScope,newScope,status,now){
 return obj(newScope)&&newScope.threadId===oldScope.threadId&&newScope.sourceRef===oldScope.sourceRef&&
  newScope.taskDigest===oldScope.taskDigest&&newScope.deviceDigest===oldScope.deviceDigest&&
  newScope.cameraCommandId===oldScope.cameraCommandId&&newScope.secureSessionId===oldScope.secureSessionId&&
  newScope.currentCameraSessionId===status?.sessionId&&newScope.currentRightWindowId===status?.rightWindowId&&
  Number.isSafeInteger(now)&&Number.isSafeInteger(newScope.cameraStatusReceivedAtMs)&&
  now-newScope.cameraStatusReceivedAtMs>=0&&now-newScope.cameraStatusReceivedAtMs<=10000;
}
function recentArrival(scope,now){
 const received=scope.cameraStatusReceivedAtMs;
 return Number.isSafeInteger(now)&&Number.isSafeInteger(received)&&now>=received&&now-received<=10000;
}

// Only a fresh, authenticated host receipt may renew the camera scope after a slow preview.
async function cameraMetadata(host,scope,binding,{allowModeChange=false,expectedCommandId}={}){
 const prepared=prepareCameraStatus({commandId:scope.cameraCommandId,taskDigest:scope.taskDigest,
   ...(scope.deviceId===undefined?{}:{deviceId:scope.deviceId})});
 if(!prepared.ok)return {ok:false,code:prepared.code};
 // The authenticated adapter adds only its selected link_id to these toolArgs.
 // Metadata flags and internal scope are callback context, not MCP arguments.
 const status=await host.cameraStatus({action:'status',metadataOnly:true,
   tool:'life_android_camera_goal_v1',toolArgs:prepared.toolArgs,scope,binding,expectedCommandId});
 // The adapter normalizes the MCP envelope. A reported tool rejection has no
 // camera session to compare; preserve its safe code instead of inventing drift.
 if(status?.ok===false)return {ok:false,code:/^[A-Z][A-Z0-9_]{0,119}$/.test(status.code??'')
   ?status.code:'CAMERA_STATUS_REJECTED'};
 const now=()=>host.nowMs?.()??Date.now();
 const initial=scope.currentCameraSessionId===undefined&&scope.currentRightWindowId===undefined;
 const changed=status?.sessionId!==scope.currentCameraSessionId||status?.rightWindowId!==scope.currentRightWindowId;
 if(changed&&!allowModeChange&&!initial)return {ok:false,code:'CAMERA_SESSION_CHANGED'};
 if(changed||!recentArrival(scope,now())){
   const refresh=await host.refreshSignedCameraScope?.({scope,binding,deviceStatus:status,
     reason:initial?'INITIAL_CAMERA_BINDING':changed?'SETTINGS_MODE_REBIND':'CURRENT_STATUS_REFRESH'});
   if(refresh?.verifiedBySecureHost!==true||!freshScope(scope,refresh.scope,status,now()))
     return {ok:false,code:changed?'CAMERA_SESSION_CHANGED':'SIGNED_CAMERA_SETTINGS_STATUS_MISSING'};
   scope=refresh.scope;
 }
 if(!liveMetadata(status,scope)||!recentArrival(scope,now())||
   host.verifySignedCameraStatus?.({deviceStatus:status,scope})!==true)
   return {ok:false,code:'SIGNED_CAMERA_SETTINGS_STATUS_MISSING'};
 return {ok:true,scope,status};
}

function rightSettingsIncomplete(result,status,code){
 result.settings={...result.settings,status,code};
 if(result.plan.zoomDecision.sizeOnlyNeeded)result.zoom={status:'BLOCKED',code};
 return output(result);
}
function output(result){
 const needed=result.plan.zoomDecision.sizeOnlyNeeded===true;
 result.ok=result.preview.status==='VERIFIED_LEFT_VISIBLE'&&
   ['VERIFIED_THREE_LINES','PREPARED_THREE_LINES'].includes(result.guide.status)&&result.settings.status==='VERIFIED'&&
   (!needed||result.zoom.status==='VERIFIED_CAMERA_X');
 result.partial=!result.ok&&(result.preview.status==='VERIFIED_LEFT_VISIBLE'||
   result.settings.status==='VERIFIED'||result.zoom.status==='VERIFIED_CAMERA_X');
 result.code=result.ok?'TWO_LANE_VERIFIED':result.partial?'PARTIAL_INDEPENDENT_EFFECTS_NO_FALSE_SUCCESS':'TWO_LANE_NOT_VERIFIED';
 result.effectsVerified=result.ok;
 result.finalReplyRequired=matchesPreparedReferenceReply(result.finalReply,result.binding,result.preview.imageRef);
 result.afterFinalReply=result.ok?'LOOK_AT_LEFT_EXAMPLE_THEN_PRESS_NATIVE_AUTO':'ONLY_VERIFIED_PARTS_READY_NO_FALSE_SUCCESS';
 result.nextStep=result.finalReplyRequired?'DELIVER_FINAL_REPLY':result.afterFinalReply;
 return result;
}
/** One current PHOTO + one authenticated TASK. Left image is generated once; RIGHT gets metadata-only values.
 * Callback names correspond to existing host adapters, NOT additional Android tools.
 */
export async function runCameraTwoLanes({current,task,taste,canon,composition,requestedStyle,avoid,zoom,
 cameraSettingsToolArgs=null,scope,host}={}){
 if(!obj(host)||!obj(scope)||!h64.test(scope.taskDigest??'')||!h32.test(scope.cameraCommandId??'')||
   host.verifyUserTask?.({task,scope})!==true||!scopeMatches(task,scope)||
   task?.cameraRequested!==true)return stop('HOST_CAMERA_TASK_NOT_VERIFIED');
 if(!isId(current?.imageHandle)||!scopeMatches(current,scope)||
   host.verifyCurrentReference?.({current,scope})!==true||
   typeof host.analyzeCurrentReference!=='function'||typeof host.decideComposition!=='function')
   return stop('CURRENT_REFERENCE_ANALYSIS_NOT_BOUND');
 // One internal task key: current user turn + verified task digest + exact reference handle.
 // No external backend and no user-entered ID. It is not sent as an Android tool argument.
 const binding=Object.freeze({threadId:scope.threadId,sourceRef:scope.sourceRef,
   taskDigest:scope.taskDigest,referenceHandle:current.imageHandle,
   planKey:`${scope.taskDigest}:${current.imageHandle}`});
 let visual,decision;
 try{
   visual=await host.analyzeCurrentReference({currentReference:current,scope,binding});
   if(!obj(visual)||visual.verifiedByGpt!==true||visual.authenticatedCurrent!==true||
     visual.referenceHandle!==binding.referenceHandle||!scopeMatches(visual,binding))
     return stop('GPT_VISUAL_ANALYSIS_NOT_VERIFIED');
   let ledger=null;
   try{
     ledger=await host.readFreshCameraTaste?.({scope,binding,sceneScope:visual.sceneScope??'general'});
   }catch{
     // Taste is optional. The verified current reference is sufficient to compose.
   }
   canon=ledger?.verifiedOwnerReadback===true?ledger.canon:null;
   taste=ledger?.verifiedOwnerReadback===true?ledger.taste:null;
   decision=await host.decideComposition({observation:visual,requestedStyle,avoid,
     verifiedTaste:canon&&taste?{canon,taste}:null,scope,binding});
   if(decision?.referenceHandle!==binding.referenceHandle||!scopeMatches(decision,binding))
     return stop('COMPOSITION_OTHER_REFERENCE_REJECTED');
 }catch{return stop('GPT_OR_PRIVATE_TASTE_READ_UNKNOWN_NO_REPLAY');}
 const plan=composeGptPyeonHandoff({current:visual,task,taste,canon,composition:decision,requestedStyle,avoid});
 if(!plan.ok)return plan;
 if(!plan.compositionReady||!verifiedCompositionZoom(plan.zoomDecision))
   return stop('GPT_COMPOSITION_OR_ZOOM_DECISION_REQUIRED',{plan});
 if(zoom!==undefined&&JSON.stringify(zoom)!==JSON.stringify(plan.zoomDecision))
   return stop('UNTRUSTED_SECOND_ZOOM_DECISION',{plan});
 if(typeof host.imageGenLeft!=='function'||typeof host.reviewGeneratedPreview!=='function'||
   typeof host.displayGuideLeft!=='function'||typeof host.verifyGeneratedPreviewReceipt!=='function')
   return stop('HOST_LEFT_EFFECT_PORTS_UNBOUND',{plan});
 const result={ok:false,partial:false,code:'PENDING',plan,binding,
   preview:{status:'NOT_RUN'},guide:{status:'NOT_RUN'},settings:{status:'NOT_RUN'},
   zoom:{status:plan.zoomDecision.sizeOnlyNeeded===true?'PENDING':'NOT_NEEDED'},
   finalReply:null,finalReplyRequired:false,finalDeliveryVerified:false,effectsVerified:false,
   noRemoteShutter:true,rightImageReads:0};
 if(host.claimOnce?.({scope,binding,kind:'LEFT_IMAGE_GEN'})!==true)
   return stop('LEFT_IMAGE_CLAIM_NOT_VERIFIED',{plan});
 let preview,finalLines;
 try{
   preview=await host.imageGenLeft({prompt:plan.prompt,referenceSource:'CURRENT_CHAT_REFERENCE',
     currentImageHandle:current.imageHandle,imageCount:1,outputPane:'LEFT_CHATGPT',scope,binding,assistant:'편비서'});
   const real=receiptFor(preview,binding)&&preview.receiptVerified===true&&preview.count===1&&
     preview.visiblePane==='LEFT_CHATGPT'&&imageKey(preview.imageRef)&&
     host.verifyGeneratedPreviewReceipt({preview,binding,scope})===true;
   if(!real){result.preview={status:'UNKNOWN_NO_AUTO_RETRY'};result.code='LEFT_IMAGE_NOT_VERIFIED';return result;}
   const review=await host.reviewGeneratedPreview({scope,binding,generatedPreview:preview,
     expectedComposition:plan.compositionFields,reference:'CURRENT_CHAT_REFERENCE',
     constraints:'preserve original physical subjects, text, count, setting and camera-realizable viewpoint'});
   if(!samePhoto(review,binding)||review.generatedImageRef!==preview.imageRef||
     review.verifiedByGpt!==true||review.preservationPassed!==true){
     result.preview={status:'DISPLAYED_BUT_PRESERVATION_UNVERIFIED'};
     result.code='PREVIEW_PRESERVATION_NOT_VERIFIED';return result;
   }
   result.preview={status:'VERIFIED_LEFT_VISIBLE',imageRef:preview.imageRef,count:1};
   if(review.guideMatchesVisiblePreview!==true||review.generatedImageReferenceVerified!==true){
     result.guide={status:'PREVIEW_GUIDE_ALIGNMENT_UNKNOWN'};
     result.code='THREE_LINE_PREVIEW_ALIGNMENT_NOT_VERIFIED';return result;
   }
   finalLines=Array.isArray(review.guideLines)?review.guideLines:plan.guideLines;
   if(!validateGuideLines(finalLines)){
     result.guide={status:'INVALID_PREVIEW_GUIDE'};
     result.code='THREE_LINE_PREVIEW_GUIDE_INVALID';return result;
   }
   // Prepare before any further await, including the optional progress display.
   // Do not substitute commentary visibility for the host's final reply.
   result.finalReply=prepareFinalReply(binding,preview.imageRef,finalLines);
   result.finalReplyRequired=true;result.nextStep='DELIVER_FINAL_REPLY';
   const guide=await host.displayGuideLeft({scope,binding,generatedImageRef:preview.imageRef,
     threeLines:[...result.finalReply.lines],requireComparisonToVisiblePreview:true});
   const guideBound=samePhoto(guide,binding)&&guide.generatedImageRef===preview.imageRef;
   const prepared=guideBound&&guide?.preparedOnly===true&&guide.deliveryVerified===false&&
     guide.verifiedInLeftPane===false&&host.verifyPreparedGuide?.({guide,binding,
       generatedImageRef:preview.imageRef,threeLines:result.finalReply.lines})===true;
   if(!guideBound||(guide?.verifiedInLeftPane!==true&&!prepared)){
     result.guide={status:'UNKNOWN_NO_AUTO_RETRY'};
     result.code='THREE_LINE_GUIDE_NOT_VERIFIED';return result;
   }
   result.guide={status:prepared?'PREPARED_THREE_LINES':'VERIFIED_THREE_LINES',count:3,
     preparedOnly:prepared,deliveryVerified:false,finalDeliveryVerified:false};
 }catch{
   if(result.preview.status==='VERIFIED_LEFT_VISIBLE'){
     result.guide={status:'UNKNOWN_NO_AUTO_RETRY'};result.code='THREE_LINE_GUIDE_NOT_VERIFIED';
   }else {result.preview={status:'UNKNOWN_NO_AUTO_RETRY'};result.code='LEFT_IMAGE_UNKNOWN';}
   return result;
 }
 // A single GPT/user style instruction is the sole source for CAMERA settings.
 // Any conflicting prepared tool text fails closed. The same photo binding is carried by host,
 // but only existing request_text/task_digest/camera_command_id go into the native MCP.
 const cameraStyle=typeof requestedStyle==='string'&&requestedStyle.trim()
   ?requestedStyle.trim().slice(0,160):'자연스럽게';
 if(!cameraSettingsToolArgs&&typeof host.prepareCameraSettings==='function'){
   try{cameraSettingsToolArgs=await host.prepareCameraSettings({scope,binding,
     composition:plan.compositionFields,userStyle:cameraStyle});}catch{cameraSettingsToolArgs=null;}
 }
 if(!cameraSettingsToolArgs)cameraSettingsToolArgs={request_text:cameraStyle,
   task_digest:scope.taskDigest,camera_command_id:scope.cameraCommandId};
 let settingsBound=false;
 try {settingsBound=settingsArgsValid(cameraSettingsToolArgs,scope,cameraStyle)&&
   host.verifyCameraSettingsArgs?.({cameraSettingsToolArgs,scope,binding})===true&&
   typeof host.applyCameraSettings==='function'&&typeof host.cameraStatus==='function'&&
   typeof host.verifyCameraSettingsReadback==='function';} catch { /* Preserve the prepared LEFT reply. */ }
 if(!settingsBound){
   result.settings={status:'NOT_APPLIED_UNBOUND'};if(plan.zoomDecision.sizeOnlyNeeded)result.zoom={status:'BLOCKED',code:'RIGHT_SETTINGS_UNBOUND'};return output(result);
 }
 let camScope=scope;
 try{
   const before=await cameraMetadata(host,scope,binding);
   if(!before.ok)return rightSettingsIncomplete(result,'NOT_APPLIED',before.code);
   camScope=before.scope;
 }catch{return rightSettingsIncomplete(result,'NOT_APPLIED','CAMERA_PREFLIGHT_UNAVAILABLE');}
 let settingsClaimed=false;
 try {settingsClaimed=host.claimOnce?.({scope:camScope,binding,kind:'RIGHT_SETTINGS'})===true;}
 catch {return rightSettingsIncomplete(result,'NOT_APPLIED_UNBOUND','RIGHT_SETTINGS_CLAIM_UNAVAILABLE');}
 if(!settingsClaimed)
   return rightSettingsIncomplete(result,'NOT_APPLIED_UNBOUND','RIGHT_SETTINGS_UNBOUND');
 let settingsReceipt;
 try{
   settingsReceipt=await host.applyCameraSettings({tool:'life_android_camera_settings_v2',
     args:cameraSettingsToolArgs,scope:camScope,binding,mediaTransferred:false});
 }catch{result.settings={status:'UNKNOWN_NO_AUTO_RETRY'};if(plan.zoomDecision.sizeOnlyNeeded)result.zoom={status:'BLOCKED',code:'RIGHT_SETTINGS_UNVERIFIED'};return output(result);}
 let acceptanceVerified=false;
 try {acceptanceVerified=settingsReceipt?.code==='CAMERA_SETTINGS_ACCEPTED'&&settingsReceipt.accepted===true&&
   host.verifyCameraSettingsAcceptance?.({receipt:settingsReceipt,scope:camScope,binding})===true;}catch {}
 const appliedVerified=settingsReceipt?.resultVerified===true&&settingsReceipt?.code==='CAMERA_SETTINGS_APPLIED';
 if((!appliedVerified&&!acceptanceVerified)||!receiptFor(settingsReceipt,binding)||
    settingsReceipt.cameraCommandId!==scope.cameraCommandId||settingsReceipt.requestText!==cameraStyle){
   result.settings={status:'UNKNOWN_NO_AUTO_RETRY',
     ...(/^[A-Z][A-Z0-9_]{0,119}$/.test(settingsReceipt?.code??'')?{nativeCode:settingsReceipt.code}:{}),
     ...(typeof settingsReceipt?.accepted==='boolean'?{accepted:settingsReceipt.accepted}:{})};
   if(plan.zoomDecision.sizeOnlyNeeded)result.zoom={status:'BLOCKED',code:'RIGHT_SETTINGS_UNVERIFIED'};return output(result);
 }
 result.settings={status:acceptanceVerified?'ACCEPTED_PENDING_READBACK':'APPLIED_PENDING_READBACK',
   nativeCode:settingsReceipt.code,...(acceptanceVerified?{accepted:true}:{}),readbackVerified:false};
 // ALWAYS query fresh signed settings metadata, even if zoom was NOT NEEDED.
 // Metadata is not a camera frame/screenshot/OCR and cannot assess visual composition.
 let actual;
 try{
   const after=await cameraMetadata(host,camScope,binding,{allowModeChange:true});
   if(!after.ok)return rightSettingsIncomplete(result,'UNKNOWN_NO_AUTO_RETRY',after.code);
   camScope=after.scope;
   actual=after.status;
   const sameCamera=(!('sessionId' in settingsReceipt)||settingsReceipt.sessionId===actual.sessionId)&&
     (!('rightWindowId' in settingsReceipt)||settingsReceipt.rightWindowId===actual.rightWindowId);
   if(!sameCamera||host.verifyCameraSettingsReadback({receipt:settingsReceipt,status:actual,
     requestedText:cameraStyle,scope:camScope,binding})!==true)
     return rightSettingsIncomplete(result,'UNKNOWN_NO_AUTO_RETRY','CAMERA_SETTINGS_READBACK_MISMATCH');
   result.settings={...result.settings,status:'VERIFIED',readbackVerified:true};
 }catch{result.settings={...result.settings,status:'UNKNOWN_NO_AUTO_RETRY'};if(plan.zoomDecision.sizeOnlyNeeded)result.zoom={status:'BLOCKED',code:'RIGHT_SETTINGS_UNVERIFIED'};return output(result);}
 const z=plan.zoomDecision;
 if(z.sizeOnlyNeeded!==true){result.zoom={status:'NOT_NEEDED'};return output(result);}
 result.zoom={status:'PENDING'};
 try{
   const intent={kind:'AI_COMPOSITION_SIZE',cameraShootingRequested:true,
     basis:'CURRENT_VERIFIED_REFERENCE',scaleDecisionVerified:true,
     direction:z.direction,amount:z.amount,perspectiveChangeNeeded:false,
     threadId:camScope.threadId,sourceRef:camScope.sourceRef};
   const goal=makeZoomOnlyGoal({intent,deviceStatus:actual,scope:camScope,
     verifyCurrentSignedStatus:host.verifySignedCameraStatus,
     verifyCurrentUserIntent:host.verifyCurrentShootingIntent,nowMs:host.nowMs?.()??Date.now()});
   if(!goal.ok){result.zoom={status:'BLOCKED',code:goal.code};return output(result);}
   if(host.claimOnce?.({scope:camScope,binding,kind:'RIGHT_ZOOM'})!==true||
     typeof host.applyCameraZoom!=='function'){
     result.zoom={status:'NOT_APPLIED_UNBOUND'};return output(result);
   }
   await host.applyCameraZoom({tool:goal.tool,action:'apply',goal:goal.goal,
     camera_command_id:goal.camera_command_id,task_digest:goal.task_digest,
     scope:camScope,binding});
   // New metadata STATUS, exact camera session + command ID. Never read camera frames.
   const readback=await cameraMetadata(host,camScope,binding,{expectedCommandId:goal.camera_command_id});
   const ack=readback.status;
   const expected=actual.actualZoom*goal.goal.relativeSubjectScale;
   result.zoom=readback.ok&&
     ack?.zoomOnlyStatus==='APPLIED_VERIFIED'&&ack?.zoomOnlyCommandId===goal.camera_command_id&&
     Number.isFinite(ack?.actualZoom)&&Math.abs(ack.actualZoom-expected)<=.02
       ?{status:'VERIFIED_CAMERA_X',actualZoom:ack.actualZoom}:{status:'UNKNOWN_NO_AUTO_RETRY'};
 }catch{result.zoom={status:'UNKNOWN_NO_AUTO_RETRY'};}
 return output(result);
}

/** Only a NEW photo manually attached by user to the current ChatGPT turn triggers re-guide.
 * The source is not auto-pulled from device or gallery. No remote shooting or new preview.
 */
export async function reviewUserUploadedShot({uploaded,task,host,previousPreview=null}={}){
 if(!obj(uploaded)||uploaded.origin!=='USER_UPLOADED_TO_GPT'||uploaded.authenticatedCurrent!==true||
   !uploaded.imageHandle||!task?.userUploadedShot||uploaded.threadId!==task.threadId||
   uploaded.sourceRef!==task.sourceRef)return stop('USER_UPLOADED_PHOTO_NOT_VERIFIED');
 if(typeof host?.analyzeUploadedShot!=='function')return stop('GPT_POST_SHOT_ANALYZER_UNBOUND');
 const compare=previousPreview?.threadId===uploaded.threadId&&previousPreview?.verifiedLeft===true
   ?{comparisonAllowed:true,previewRef:previousPreview.previewRef}:{comparisonAllowed:false};
 try {
   const a=await host.analyzeUploadedShot({imageHandle:uploaded.imageHandle,
     reference:'CURRENT_USER_UPLOADED_PHOTO_ONLY',task,compare,
     instruction:'Evaluate composition, viewpoint, height, brightness and realism; if already good, do not force retake. Return 3 very short Korean camera actions only when needed.'});
   if(!obj(a)||a.verifiedByGpt!==true)return stop('GPT_POST_SHOT_RESULT_UNVERIFIED');
   if(a.alreadyGood===true)return {ok:true,code:'SHOT_GOOD_NO_RETAKE_REQUIRED',threeLines:[],cameraEffects:0};
   if(!Array.isArray(a.threeLines)||a.threeLines.length!==3||
     new Set(a.threeLines).size!==3||a.threeLines.some(x=>typeof x!=='string'||x.length>38||x.length<2||/[\n\r]/.test(x)))
     return stop('POST_SHOT_GUIDANCE_NOT_THREE_SIMPLE_LINES');
   return {ok:true,code:'POST_SHOT_THREE_LINES_READY',threeLines:a.threeLines,
     cameraEffects:0,comparisonUsed:compare.comparisonAllowed};
 }catch{return stop('GPT_POST_SHOT_ANALYSIS_UNKNOWN_NO_REPLAY');}
}
