/** Boxes use the upright cropped analysis image. Directions refer to the user's preview. */
export const validBox=b=>b!=null && typeof b==='object' && !Array.isArray(b) && Object.keys(b).length===4 &&
  ['left','top','right','bottom'].every(k=>Number.isFinite(b[k])) && b.left>=0 && b.top>=0 &&
  b.right<=1 && b.bottom<=1 && b.right-b.left>=.06-1e-7 && b.bottom-b.top>=.06-1e-7;

export function movementLines(source,target,mirrored=false) {
  if(!validBox(source)||!validBox(target))throw Error('GOAL_BOX_INVALID');
  const dx=(source.left+source.right-target.left-target.right)/2*(mirrored?-1:1);
  const dy=(source.top+source.bottom-target.top-target.bottom)/2;
  const widthRatio=(source.right-source.left)/(target.right-target.left);
  const heightRatio=(source.bottom-source.top)/(target.bottom-target.top);
  const scaleError=Math.max(Math.abs(widthRatio-1),Math.abs(heightRatio-1));
  function amount(error){return Math.abs(error)>=.20?'더':'조금';}
  const horizontal=Math.abs(dx)<=.0800001?'좌우 위치를 유지하세요.':
    mirrored===null?`휴대폰을 움직여 결과 사진 속 주인공을 ${dx>0?'왼쪽':'오른쪽'}으로 옮기세요.`:
    `휴대폰을 ${dx>0?'오른쪽':'왼쪽'}으로 ${amount(dx)} 돌리세요.`;
  const vertical=Math.abs(dy)<=.0800001?'지금 높이를 유지하세요.':
    `휴대폰을 ${amount(dy)} ${dy>0?'낮추세요':'높이세요'}.`;
  const depth=scaleError<=.1800001?'지금 거리를 유지하세요.':
    Math.sqrt(widthRatio*heightRatio)<1?'피사체에 조금 다가가세요.':'피사체에서 조금 물러나세요.';
  return [horizontal,vertical,depth];
}

/** No current foreground was measured. Show absolute placement without inventing a displacement. */
export function placementLines(target,mirrored) {
  if(!validBox(target))throw Error('GOAL_BOX_INVALID');
  const cx=(target.left+target.right)/2,cy=(target.top+target.bottom)/2;
  return [`가로 중심을 왼쪽에서 ${Math.round((mirrored?1-cx:cx)*100)}%에 두세요.`,
    `세로 중심을 위에서 ${Math.round(cy*100)}%에 두세요.`,
    `가로 ${Math.round((target.right-target.left)*100)}%·세로 ${Math.round((target.bottom-target.top)*100)}%를 채우세요.`];
}

export function matchesTarget(read,expected) {
  return validBox(read)&&validBox(expected)&&Object.keys(expected).every(k=>Math.abs(read[k]-expected[k])<=1e-6);
}

/** Status is observational. No host operation can enter one of the post-tap stages. */
export function nativeAimStage(r) {
  if(r?.roomBProtocol!==1 || typeof r.autoArmed!=='boolean' || typeof r.freezePending!=='boolean' ||
     typeof r.subjectTracked!=='boolean' || r.subjectTracked!==(r.subjectTrackingState==='TRACKED'))return null;
  const basis=r.framingEvidence;
  if(!['NONE','SUBJECT','CURRENT_SUBJECT','BACKGROUND'].includes(basis) ||
     (basis==='SUBJECT' && !r.subjectTracked))return null;
  if(r.freezePending) {
    const fallback=r.roomCProtocol===1 && r.freezeReason==='CURRENT_VIEW_AFTER_60S';
    const evidence=fallback ? basis==='NONE' : basis!=='NONE';
    return !r.autoArmed && evidence && ['TRACKED','SEARCHING','HOLD'].includes(r.subjectTrackingState) ? 'FREEZE_PENDING' : null;
  }
  if(!r.autoArmed)return r.subjectTrackingState==='NOT_STARTED' && basis==='NONE' ? 'WAITING_USER_AUTO_BUTTON' : null;
  if(!['SEARCHING','TRACKED','HOLD'].includes(r.subjectTrackingState))return null;
  if(basis==='BACKGROUND')return 'AIMING_BACKGROUND';
  if(basis==='CURRENT_SUBJECT' || basis==='SUBJECT')return 'AIMING_ACTIVE';
  return r.subjectTrackingState==='HOLD'?'AIMING_HOLD':'AIMING_SEARCHING';
}

/** Only native STATUS supplies these observed values. A prior renderer's settings receipt is insufficient. */
export function cameraHandoff(reference,goal,receipt,stage) {
  return {
    schema:'RoomBCameraHandoffV1',reference:{...reference},settingsVersion:reference.version,
    nativeGoalId:goal.id,frameId:goal.frameId,sessionId:goal.sessionId,expiresAt:goal.expiresAt,
    target:{...receipt.actualTarget},presetId:receipt.actualPresetId,
    targetEvidence:'NATIVE_COORDINATES',
    coordinateSpace:'UPRIGHT_CROPPED_ANALYSIS_IMAGE',
    actual:{mode:receipt.actualMode,style:receipt.actualStyle,zoom:receipt.actualZoom},
    movementLines:[...receipt.movementLines],stage,autoArmed:receipt.autoArmed,
    subjectTrackingState:receipt.subjectTrackingState,framingEvidence:receipt.framingEvidence,freezePending:receipt.freezePending,
    ...(receipt.roomCProtocol===1?{roomCProtocol:1,freezeReason:receipt.freezeReason??null}:{}),
    nativeButtonEnabled:receipt.autoButtonEnabled,
    nativeGuidanceDisplayed:receipt.guidanceDisplayed,automaticReplayAllowed:false
  };
}
