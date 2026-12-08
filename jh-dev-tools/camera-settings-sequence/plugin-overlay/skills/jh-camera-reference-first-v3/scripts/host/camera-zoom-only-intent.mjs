/**
 * Candidate JH AI assistant zoom intent -> existing signed camera-goal APPLY.
 * Pure planner: creates no image, no network requests, no android effect.
 * Actual host MUST separately read and verify the current Secure56 STATUS,
 * acquire one command-id, and independently READ BACK after CameraX apply.
 */
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const h64=/^[0-9a-f]{64}$/,h32=/^[0-9a-f]{32}$/;
const deny=(code)=>({ok:false,code,deviceAction:false});
const nonblankToken=(v,min=8)=>typeof v==='string'&&v.trim().length>=min;
const ZOOM_ONLY='JH_CAMERA_V2_ZOOM_ONLY_V1';
export function makeZoomOnlyGoal({intent,deviceStatus,scope,verifyCurrentSignedStatus,verifyCurrentUserIntent,nowMs=Date.now()}={}){
  let trustedStatus=false,trustedIntent=false;
  try{trustedStatus=typeof verifyCurrentSignedStatus==='function' &&
      verifyCurrentSignedStatus({deviceStatus,scope})===true;}catch{}
  if(!trustedStatus)return deny('SECURE56_CURRENT_STATUS_NOT_VERIFIED');
  try{trustedIntent=typeof verifyCurrentUserIntent==='function' &&
      verifyCurrentUserIntent({intent,scope})===true;}catch{}
  if(!trustedIntent)return deny('CURRENT_USER_ZOOM_INTENT_NOT_VERIFIED');
  if(!Number.isSafeInteger(nowMs)||!Number.isSafeInteger(nowMs+20_000)||
     !plain(intent)||!plain(deviceStatus)||!plain(scope)||
     !h64.test(scope.taskDigest??'')||!h64.test(scope.deviceDigest??'')||
     !h32.test(scope.cameraCommandId??'')||
     !nonblankToken(scope.secureSessionId)||
     typeof scope.threadId!=='string'||!scope.threadId.trim()||
     typeof scope.sourceRef!=='string'||!scope.sourceRef.trim())return deny('ZOOM_INPUT_UNVERIFIED');
  // A verified camera SHOOTING request authorizes the AI to propose a bounded
  // SIZE-only adjustment; the user does NOT need to issue a separate zoom command.
  // verifyCurrentUserIntent is a host callback that checks this exact camera task.
  const direct=intent.kind==='SUBJECT_SIZE'&&intent.userRequested===true;
  const ai=intent.kind==='AI_COMPOSITION_SIZE'&&
    intent.basis==='CURRENT_VERIFIED_REFERENCE'&&
    intent.scaleDecisionVerified===true&&intent.cameraShootingRequested===true;
  if(intent.threadId!==scope.threadId||intent.sourceRef!==scope.sourceRef||
     (!direct&&!ai)||
     !['INCREASE','DECREASE'].includes(intent.direction)||
     !['SLIGHT','MODERATE'].includes(intent.amount))return deny('ZOOM_NOT_A_SIZE_REQUEST');
  if(intent.perspectiveChangeNeeded===true)return deny('CAMERA_MOVEMENT_REQUIRED');
  if(intent.perspectiveChangeNeeded!==false)return deny('PERSPECTIVE_UNCONFIRMED');
  if(deviceStatus.code!=='V2_CAMERA_UI_STATUS'||deviceStatus.appCameraFlow!=='AI_CAMERA_V2'||
     deviceStatus.autoArmed!==false||deviceStatus.autoVisualActive!==false||
     deviceStatus.manualZoomOverride!==false||
     // JH230 supplies these exact current UI fields. A remote JPEG / sharing
     // switch is NOT required for an AI-first, reference-based size adjustment.
     deviceStatus.cameraReadiness?.visibleRightPane!==true||
     deviceStatus.cameraReadiness?.cameraStreaming!==true||
     deviceStatus.cameraReadiness?.lifecycleStarted!==true||
     !nonblankToken(deviceStatus.sessionId)||
     !Number.isSafeInteger(deviceStatus.rightWindowId)||deviceStatus.rightWindowId<1||
     !Number.isSafeInteger(scope.currentRightWindowId)||scope.currentRightWindowId<1||
     !Number.isFinite(deviceStatus.actualZoom)||deviceStatus.actualZoom<=0)
    return deny('RIGHT_CAMERA_NOT_READY');
  // JH230 status does not expose secret session/task/device digests. Those
  // are bound and verified by the authenticated MCP host callback above.
  if(scope.currentCameraSessionId!==deviceStatus.sessionId ||
     scope.currentRightWindowId!==deviceStatus.rightWindowId)
    return deny('ZOOM_DEVICE_SESSION_CHANGED');
  // The host must stamp WHEN the signed status arrived; never borrow an
  // untrusted model-generated timestamp from the camera response.
  if(!Number.isSafeInteger(scope.cameraStatusReceivedAtMs)||
     nowMs-scope.cameraStatusReceivedAtMs<0||
     nowMs-scope.cameraStatusReceivedAtMs>10_000)
    return deny('ZOOM_STATUS_STALE');
  // Deliberately coarse; no claim of measuring current subject before AUTO.
  const factor=intent.direction==='INCREASE'
    ?(intent.amount==='SLIGHT'?1.15:1.25)
    :(intent.amount==='SLIGHT'?.85:.75);
  // Mirror Android JH230 V2SubjectSizeZoomPolicy.decide: no silent clamping.
  // A move-required decision is NOT an applied zoom or a successful right lane.
  const min=deviceStatus.minZoom,max=deviceStatus.maxZoom,old=deviceStatus.actualZoom;
  if(!Number.isFinite(min)||!Number.isFinite(max)||min<=0||max<min||
     old<min||old>max)return deny('ZOOM_DEVICE_BOUNDS_UNVERIFIED');
  const cap=Math.min(max,2.0),target=old*factor;
  if(!Number.isFinite(target)||min>cap||target<min-1e-7||target>cap+1e-7)
    return deny('ZOOM_MOVE_REQUIRED_OUTSIDE_SAFE_RANGE');
  if(Math.abs(target-old)<=.02)return deny('ZOOM_ALREADY_MATCHED_NO_APPLY');
  return {ok:true,code:'ZOOM_GOAL_READY_NOT_APPLIED',deviceAction:false,
    tool:'life_android_camera_goal_v1',action:'apply',
    camera_command_id:scope.cameraCommandId,task_digest:scope.taskDigest,
    goal:{v2Protocol:ZOOM_ONLY,purpose:'SUBJECT_SIZE_ONLY',
      relativeSubjectScale:factor,perspectiveRequired:false,
      expectedSessionId:deviceStatus.sessionId,
      expectedRightWindowId:deviceStatus.rightWindowId,
      expectedZoom:deviceStatus.actualZoom,
      expiresAtMs:nowMs+20_000},
    afterAction:'READ_GOAL_STATUS_AND_REQUIRE_ZOOM_APPLIED_VERIFIED',
    zoomAuthority:'AI_PRIMARY',manualGestureBlocksTemporarily:true,
    canRetryUnknownEffect:false,noRemoteAuto:true,externalImageTransfer:false};
}
