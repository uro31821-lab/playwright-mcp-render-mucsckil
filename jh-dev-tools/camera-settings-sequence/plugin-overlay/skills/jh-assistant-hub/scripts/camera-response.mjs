/** Request-local camera output validation. Never authorizes a camera action. */
import {verifyShootingRoute} from './capture-routing.mjs';
import {validateGuideLines} from '../../jh-camera-reference-first-v3/scripts/host-contract/gpt-camera-pyeon-handoff.mjs';
const record = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const text = x => typeof x === 'string' && x.trim().length > 0;
// Output actions, not a dictionary for interpreting user language.
const movements={
  position:{left:'왼쪽으로 조금 이동하세요.',right:'오른쪽으로 조금 이동하세요.',
    closer:'피사체에 조금 가까이 이동하세요.',farther:'피사체에서 조금 멀리 이동하세요.'},
  height:{up:'휴대폰을 약간 올리세요.',down:'휴대폰을 약간 낮추세요.'},
  angle:{up:'카메라를 살짝 위로 기울이세요.',down:'카메라를 살짝 아래로 기울이세요.',
    left:'카메라를 살짝 왼쪽으로 돌리세요.',right:'카메라를 살짝 오른쪽으로 돌리세요.',
    level:'카메라를 수평으로 맞추세요.'}
};
export function renderCameraMovements(actions) {
  if (!Array.isArray(actions) || actions.length!==3) return null;
  const lines=actions.map(a=>record(a) && Object.keys(a).length===2
    && Object.hasOwn(a,'kind') && Object.hasOwn(a,'direction')
    && Object.hasOwn(movements,a.kind) && Object.hasOwn(movements[a.kind],a.direction)
    ? movements[a.kind][a.direction] : null);
  return lines.every(text) ? lines.map((line,i)=>`${i===0?'🏴‍☠️ 카비서: ':''}${i+1}. ${line}`).join('\n') : null;
}

/** Natural, scene-specific physical movements. The GPT lines are carried unchanged
 * by the applied device goal, so host text and native arrows cannot use two plans. */
export function renderGoalMovements(guidance,evidence,scene) {
  if(!record(guidance)||!record(evidence)||!record(scene)||evidence.verifiedByHost!==true||
     evidence.appliedToCamera!==true||evidence.status!=='APPLIED_VERIFIED'||
     guidance.goalId!==evidence.goalId||guidance.frameId!==evidence.frameId||
     guidance.sessionId!==evidence.sessionId||scene.sceneRef!==evidence.frameId||
     typeof guidance.goalId!=='string'||!guidance.goalId||typeof guidance.sessionId!=='string'||!guidance.sessionId||
     !Array.isArray(guidance.lines)||guidance.lines.length!==3||
     !Array.isArray(evidence.movementLines)||evidence.movementLines.length!==3||
     guidance.lines.some((line,i)=>!text(line)||line.length>100||/[\r\n\u0000-\u001f\u007f]/u.test(line)||line!==evidence.movementLines[i]))return null;
  return guidance.lines.map((line,i)=>`${i===0?'🏴‍☠️ 카비서: ':''}${i+1}. ${line}`).join('\n');
}

// This narrow output stage is declared by the host, never inferred from an
// adjective or an image. Other requested work keeps the ordinary contract.
export function cameraMovementStage(input, route) {
  const intent=input?.intent;
  return intent?.cameraOutput==='movement_guidance' && route.lead==='camera'
    && ['task','continue','change'].includes(intent.kind)
    && !['clarify','pause','cancel'].includes(route.action)
    && route.requiresResultInspection!==true
    && intent.explicitEdit!==true && intent.explicitNewGoal!==true
    && input?.conversationContext?.hasUnresolvedExternalEffect===false
    && !intent.workflow && !route.workflow && !route.critiqueOffer
    && (intent.helpers==null || (Array.isArray(intent.helpers) && intent.helpers.length===0))
    && (route.helpers??[]).length===0
    && ['featureNeeds','assistantRequests','optionalCandidates'].every(key=>
      intent[key]==null || (Array.isArray(intent[key]) && intent[key].length===0));
}

/** The sample is a current user reference, never an observation of the live camera.
 * Routing evidence and effect receipts must be supplied by the authenticated host.
 * This validator does not generate an image, verify a signature or grant authority.
 */
export function cameraReferenceSampleStage(input,route) {
  const intent=input?.intent,b=input?.cameraSampleBinding,t=input?.cameraTurn;
  if(intent?.cameraOutput!=='reference_sample'||route?.lead!=='camera'||
    !['task','continue','change'].includes(intent.kind)||
    ['clarify','pause','cancel'].includes(route.action)||route.requiresResultInspection===true||
    intent.explicitEdit===true||intent.cameraSessionAction==='END'||intent.workflow||route.workflow||
    (intent.excluded??[]).some(x=>['camera','photo'].includes(x))||
    input?.conversationContext?.hasUnresolvedExternalEffect===true||
    !record(b)||!record(t)||b.threadId!==input.threadId||b.sourceRef!==input.sourceRef||
    t.threadId!==input.threadId||t.sourceRef!==input.sourceRef||!text(b.referenceHandle))return false;
  const turn={...t,context:input.conversationContext??t.context,activeTask:input.activeTask??t.activeTask};
  const r=input.cameraRouting;
  try {
    if(!verifyShootingRoute(turn,r)||r.disposition!=='camera'||r.reason!=='CAPTURE_REQUEST'||r.pendingReadback)return false;
  }catch{return false;}
  const attachments=turn.attachments??[];
  const marked=attachments.filter(a=>a.role==='REFERENCE');
  const refs=marked.length?marked:attachments;
  return refs.length===1&&refs[0].id===b.referenceHandle;
}

const samePhoto=(a,b)=>record(a)&&a.threadId===b.threadId&&a.sourceRef===b.sourceRef&&
  a.referenceHandle===b.referenceHandle&&a.planKey===b.planKey;
function verifiedReferenceSample(input) {
  const e=input?.cameraSampleEvidence,b=input?.cameraSampleBinding;
  if(!record(e)||!record(b)||e.kind!=='REFERENCE_SAMPLE_OBSERVATION'||e.verifiedByHost!==true||
    e.threadId!==input.threadId||e.sourceRef!==input.sourceRef||e.referenceHandle!==b.referenceHandle||
    !/^[a-f0-9]{64}$/.test(e.taskDigest??'')||e.planKey!==`${e.taskDigest}:${e.referenceHandle}`||
    !text(e.generatedImageRef)||e.leftStatus!=='VERIFIED_LEFT_VISIBLE')return null;
  const p=e.imageReceipt,r=e.review;
  if(!samePhoto(p,e)||p.taskDigest!==e.taskDigest||p.imageRef!==e.generatedImageRef||
    p.receiptVerified!==true||p.displayVerified!==true||p.count!==1||p.visiblePane!=='LEFT_CHATGPT'||
    !samePhoto(r,e)||r.generatedImageRef!==e.generatedImageRef||r.verifiedByGpt!==true||
    r.preservationPassed!==true||r.generatedImageReferenceVerified!==true||
    r.guideMatchesVisiblePreview!==true||!validateGuideLines(r.guideLines))return null;
  return e;
}

export function renderReferenceSampleMovements(input,guidance) {
  const e=verifiedReferenceSample(input);
  if(!e||!record(guidance)||guidance.planKey!==e.planKey||guidance.generatedImageRef!==e.generatedImageRef||
    !Array.isArray(guidance.lines)||guidance.lines.length!==3||
    guidance.lines.some((line,i)=>line!==e.review.guideLines[i]))return null;
  return guidance.lines.map((line,i)=>`${i===0?'🏴‍☠️ 카비서: ':''}${i+1}. ${line}`).join('\n');
}

function verifiedSampleRight(e) {
  const receipt=e?.settingsReceipt,status=e?.settingsReadback;
  if(e?.settingsStatus!=='VERIFIED'||!['VERIFIED_CAMERA_X','NOT_NEEDED'].includes(e.zoomStatus)||
    !/^[a-f0-9]{32}$/.test(e.cameraCommandId??'')||!samePhoto(receipt,e)||
    receipt.taskDigest!==e.taskDigest||receipt.cameraCommandId!==e.cameraCommandId||
    receipt.code!=='CAMERA_SETTINGS_APPLIED'||receipt.resultVerified!==true||
    !samePhoto(status,e)||status.taskDigest!==e.taskDigest||status.cameraCommandId!==e.cameraCommandId||
    status.verifiedByHost!==true||status.independentRead!==true||status.action!=='status'||
    status.settingsMatch!==true||!text(status.sessionId)||
    (receipt.sessionId!=null&&receipt.sessionId!==status.sessionId))return false;
  if(e.zoomStatus==='NOT_NEEDED')return e.zoomNeeded===false;
  const zoom=e.zoomReadback;
  return e.zoomNeeded===true&&samePhoto(zoom,e)&&zoom.taskDigest===e.taskDigest&&
    zoom.cameraCommandId===e.cameraCommandId&&zoom.sessionId===status.sessionId&&
    zoom.verifiedByHost===true&&zoom.independentRead===true&&zoom.action==='status'&&
    zoom.zoomOnlyStatus==='APPLIED_VERIFIED'&&zoom.zoomMatches===true&&Number.isFinite(zoom.actualZoom);
}

export function hasCurrentCameraScene(input) {
  const e=input?.cameraSceneEvidence, c=input?.conversationContext;
  return !!(record(e) && record(c) && e.kind==='CURRENT_SCENE_OBSERVATION'
    && e.verifiedByHost===true
    && ['LIVE_PREVIEW','USER_CONFIRMED_CURRENT_SCENE'].includes(e.sourceRole)
    && text(e.sceneRef) && Array.isArray(c.referenceImageRefs)
    && !c.referenceImageRefs.includes(e.sceneRef)
    && text(input.threadId) && e.threadId===input.threadId && c.threadId===input.threadId
    && text(input.sourceRef) && e.sourceRef===input.sourceRef
    && c.status==='active' && c.lead==='camera' && c.explicitCameraEnded!==true
    && c.cameraSessionStatus!=='ENDED' && input.intent?.cameraSessionAction!=='END'
    && Number.isSafeInteger(c.revision) && c.revision>=0 && e.cameraSessionRevision===c.revision
    && Number.isSafeInteger(c.sceneRevision) && c.sceneRevision>=0 && e.sceneRevision===c.sceneRevision
    && c.currentSceneRef===e.sceneRef && c.hasUnresolvedExternalEffect===false);
}

export function checkCameraResponse(input, response, plan) {
  const errors=[];
  const sections=Array.isArray(response?.sections)?response.sections:[];
  const camera=sections.filter(s=>s?.id==='camera' && s?.state==='contributed');
  const movementOnly=plan?.responseContract?.cameraGuidanceOnly===true;
  const sampleStage=plan?.responseContract?.cameraReferenceSample===true&&cameraReferenceSampleStage(input,plan);
  const sampleEvidence=sampleStage?verifiedReferenceSample(input):null;
  const nonScene=['reference_advice','settings_result','completion_ack','explanation'].includes(input?.intent?.cameraOutput)
    || ['develop','explain_feature','stop'].includes(input?.intent?.kind)||sampleEvidence!==null;
  // Unclassified camera output requires evidence. Korean verb forms cannot
  // safely decide whether the host is describing the current scene.
  const moves=movementOnly || (camera.length>0 && !nonScene);
  if (input?.intent?.cameraOutput==='movement_guidance' && !movementOnly)
    errors.push({code:'CAMERA_MOVEMENT_STAGE_INVALID'});
  if(input?.intent?.cameraOutput==='reference_sample') {
    // Draft validation is not a display receipt. Progress/commentary text cannot
    // satisfy the final reply's three-line requirement, even with valid content.
    if(response?.channel!=='final')
      errors.push({code:'CAMERA_REFERENCE_SAMPLE_FINAL_CHANNEL_REQUIRED'});
    if(!sampleStage)errors.push({code:'CAMERA_REFERENCE_SAMPLE_STAGE_INVALID'});
    if(!sampleEvidence)errors.push({code:'CAMERA_REFERENCE_SAMPLE_NOT_VERIFIED'});
    if(response?.generatedImage!=null && (!record(response.generatedImage)||
      !sampleEvidence||response.generatedImage.imageRef!==sampleEvidence.generatedImageRef||
      Object.keys(response.generatedImage).some(key=>!['imageRef','count'].includes(key))||
      (response.generatedImage.count!=null&&response.generatedImage.count!==1)))
      errors.push({code:'CAMERA_REFERENCE_SAMPLE_IMAGE_MISMATCH'});
    const expected=sampleStage?renderReferenceSampleMovements(input,response?.cameraSampleGuidance):null;
    const section=camera[0]?.text;
    const suffix=expected&&typeof section==='string'&&section.startsWith(expected)?section.slice(expected.length):null;
    if(!expected||camera.length!==1||suffix===null||
      (suffix!==''&&!/^\n\n[^\n\r]{1,180}$/u.test(suffix))||
      typeof response?.text!=='string'||!response.text.includes(section))
      errors.push({code:'CAMERA_REFERENCE_SAMPLE_THREE_LINES_REQUIRED'});
    if(response?.cameraOverallSuccess===true&&!verifiedSampleRight(sampleEvidence))
      errors.push({code:'CAMERA_REFERENCE_SAMPLE_RIGHT_NOT_VERIFIED'});
    if(response?.menuCount!==0||(response?.optionalMenu??[]).length!==0)
      errors.push({code:'CAMERA_REFERENCE_SAMPLE_MENU_NOT_ALLOWED'});
  }
  if ((moves || response?.cameraCurrentSceneClaim===true) && !hasCurrentCameraScene(input))
    errors.push({code:'CAMERA_CURRENT_SCENE_NOT_VERIFIED'});
  if (movementOnly) {
    const body=typeof response?.text==='string'?response.text:'';
    const evidence=input.cameraGoalEvidence;
    const guidance=response.cameraGoalGuidance ?? {
      goalId:evidence?.goalId, frameId:evidence?.frameId, sessionId:evidence?.sessionId,
      lines:evidence?.movementLines
    };
    const expected=renderGoalMovements(guidance,evidence,input.cameraSceneEvidence);
    const legacyMatches=response.cameraGoalGuidance != null || renderCameraMovements(response.cameraMovements) === expected;
    const valid=expected!==null && body===expected && legacyMatches;
    if (!valid || camera.length!==1 || camera[0].text!==body)
      errors.push({code:'CAMERA_THREE_MOVEMENT_LINES_REQUIRED'});
    if (response.menuCount!==0 || (response.optionalMenu??[]).length!==0)
      errors.push({code:'CAMERA_MOVEMENT_MENU_NOT_ALLOWED'});
  }
  return {ok:errors.length===0,errors,movementGuidance:moves,provesCameraObservation:false};
}
