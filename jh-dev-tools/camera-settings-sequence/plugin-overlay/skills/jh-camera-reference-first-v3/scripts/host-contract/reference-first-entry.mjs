/** Current-reference entry for the existing shooting host. The installed CLI
 * constructs the typed host bridge; embedding hosts may inject callbacks.
 * Executable callbacks are never deserialized from a chat message or stdin.
 * This entry does not implement image generation, signature verification or MCP.
 */
import {runCameraTwoLanes,matchesPreparedReferenceReply} from './camera-two-lane-workflow.mjs';
import {verifyShootingRoute} from '../../../jh-assistant-hub/scripts/capture-routing.mjs';
import {ApplicationJournal,withDeviceWriter} from '../../../jh-camera-capture-flow/scripts/camera-application-journal.mjs';
import {digest} from '../../../jh-camera-capture-flow/scripts/reference-goal.mjs';

const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const id=x=>typeof x==='string'&&x.trim().length>0;
const result=(status,extra={})=>({ok:false,status,code:status,owner:'camera',
  workflow:'reference_first',nativeVerified:false,automaticReplayAllowed:false,
  noRemoteShutter:true,rightImageReads:0,...extra});
const stages={LEFT_IMAGE_GEN:0,RIGHT_SETTINGS:1,RIGHT_ZOOM:2};

/** Read a current, host-verified result for an explicit guide-only follow-up.
 * This pure recovery path has no journal, image, MCP, command or retry ports.
 * `current` retains the ORIGINAL photo/plan binding; the follow-up has its own
 * request source. The verification callback must establish provenance/currentness,
 * not infer it from serialized success flags. The returned text is still a draft.
 */
export function recallReferenceSampleGuide({previous,current,request,verifyCurrentResult}={}) {
  const blocked=()=>result('REFERENCE_GUIDE_CURRENT_RESULT_REQUIRED',{
    readOnly:true,imageEffects:0,cameraEffects:0,finalReply:null,finalReplyRequired:false,finalDeliveryVerified:false});
  if(!object(previous)||!object(current)||!object(request)||
      request.kind!=='guide_only'||request.directUserRequest!==true||
      request.threadId!==current.threadId||!id(request.sourceRef)||
      request.cameraSessionEnded===true||request.explicitNewGoal===true||
      request.explicitEdit===true||typeof verifyCurrentResult!=='function')return blocked();
  try {
    if(verifyCurrentResult({previous,current,request})!==true)return blocked();
  } catch {return blocked();}
  if(previous.preview?.status!=='VERIFIED_LEFT_VISIBLE'||
      !matchesPreparedReferenceReply(previous.finalReply,previous.binding,previous.preview.imageRef)||
      !matchesPreparedReferenceReply(previous.finalReply,current,current.generatedImageRef)||
      previous.preview.imageRef!==current.generatedImageRef)return blocked();
  const p=previous.finalReply;
  const finalReply={...p,binding:{...p.binding},lines:[...p.lines]};
  return {ok:true,status:'REFERENCE_GUIDE_READY',code:'REFERENCE_GUIDE_READY',owner:'camera',
    workflow:'reference_first',finalReply,finalReplyRequired:true,nextStep:'DELIVER_FINAL_REPLY',
    finalDeliveryVerified:false,readOnly:true,
    imageEffects:0,cameraEffects:0,nativeVerified:false,automaticReplayAllowed:false,
    noRemoteShutter:true,rightImageReads:0};
}

export function currentShootingReferences(turn) {
  const all=turn?.attachments??[];
  const marked=all.filter(a=>a.role==='REFERENCE');
  return marked.length?marked:all.filter(a=>a.role==='EDITABLE');
}

/** `referenceFirst({turn,route,current,task})` returns trusted {scope,host,
 * deviceId?,requestedStyle?,avoid?,cameraSettingsToolArgs?}. All existing host
 * verification callbacks are retained. deviceId is required to bind RIGHT writes
 * to the same native-device writer used by the settings-only camera path.
 */
export async function runReferenceFirstShooting(start,route,{directory,referenceFirst}={}) {
  const turn=start?.turn;
  if(!['shoot','plan'].includes(start?.operation)||!verifyShootingRoute(turn,route)||
      route.reason!=='CAPTURE_REQUEST')return result('REFERENCE_SAMPLE_TASK_NOT_VERIFIED');
  const refs=currentShootingReferences(turn);
  if(refs.length!==1)return result('REFERENCE_PHOTO_SELECTION_REQUIRED');
  const current={imageHandle:refs[0].id,threadId:turn.threadId,
    sourceRef:turn.sourceRef,photoRole:'REFERENCE'};
  const task={threadId:turn.threadId,sourceRef:turn.sourceRef,cameraRequested:true};
  if(start.operation==='plan')return result('REFERENCE_SAMPLE_PLAN_ONLY',{
    requiredSkill:'jh-camera-reference-first-v3',referenceHandle:current.imageHandle});
  if(route.pendingReadback)return result('PREVIOUS_EFFECT_STATUS_REQUIRED');
  // Serialized booleans or a start.referenceFirst object cannot authorize effects.
  if(typeof referenceFirst!=='function')return result('REFERENCE_SAMPLE_HOST_UNBOUND');
  const journal=new ApplicationJournal(directory,['reference-sample',turn.threadId,turn.sourceRef]);
  const identity=digest([route.utteranceDigest,current.imageHandle]);
  const previous=journal.pending();
  if(previous)return result(previous.identity===identity
    ?'REFERENCE_SAMPLE_UNKNOWN_NO_AUTO_RETRY':'TURN_BINDING_CONFLICT');
  let context;
  try {context=await referenceFirst({turn,route,current,task});}
  catch {return result('REFERENCE_SAMPLE_HOST_UNBOUND');}
  if(!object(context)||!object(context.host)||!object(context.scope)||
      typeof context.host.claimOnce!=='function')return result('REFERENCE_SAMPLE_HOST_UNBOUND');
  const trusted=context.host;
  const host=Object.create(trusted);
  host.claimOnce=request=>{
    if(!Object.hasOwn(stages,request?.kind))return false;
    // Claim before any effect. Interrupted/unknown attempts remain claimed.
    if(!journal.reserve(stages[request.kind],{kind:request.kind,identity}))return false;
    return trusted.claimOnce.call(trusted,request)===true;
  };
  const rightBound=typeof trusted.applyCameraSettings==='function'&&id(context.deviceId);
  if(!rightBound){
    // LEFT remains usable without a device binding; no unbound RIGHT mutation.
    host.applyCameraSettings=undefined;
    host.applyCameraZoom=undefined;
  }
  const run=async()=>{
    try {
      const outcome=await runCameraTwoLanes({current,task,scope:context.scope,host,
        requestedStyle:context.requestedStyle??turn.utterance,avoid:context.avoid,
        cameraSettingsToolArgs:context.cameraSettingsToolArgs});
      return {...outcome,status:outcome.code,owner:'camera',workflow:'reference_first',
        nativeVerified:outcome.settings?.status==='VERIFIED',automaticReplayAllowed:false};
    } catch {return result('REFERENCE_SAMPLE_UNKNOWN_NO_AUTO_RETRY');}
  };
  return rightBound?withDeviceWriter(directory,context.deviceId,run):run();
}
