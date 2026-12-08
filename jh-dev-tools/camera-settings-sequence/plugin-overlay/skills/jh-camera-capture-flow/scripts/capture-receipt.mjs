import {matchesTarget} from './composition-guidance.mjs';

function measuredAtTarget(box, target) {
  if (!box || !['left','right','top','bottom'].every(k => Number.isFinite(box[k])) ||
      box.left < 0 || box.top < 0 || box.right > 1 || box.bottom > 1 ||
      box.left >= box.right || box.top >= box.bottom) return false;
  const dx=(box.left+box.right-target.left-target.right)/2;
  const dy=(box.top+box.bottom-target.top-target.bottom)/2;
  return Math.max(Math.abs(dx),Math.abs(dy)) <= .080001 &&
    Math.abs((box.right-box.left)/(target.right-target.left)-1) <= .180001 &&
    Math.abs((box.bottom-box.top)/(target.bottom-target.top)-1) <= .180001;
}

function validFile(file, requestId) {
  if (!file || !Number.isSafeInteger(file.byteLength) || file.byteLength<=0 ||
      typeof file.sha256!=='string' || !/^[0-9a-f]{64}$/.test(file.sha256) ||
      typeof file.name!=='string' || !/^PhotoMaster_\d{8}_\d{6}_\d{3}_[1-9]\d{0,18}\.jpg$/.test(file.name) ||
      !file.name.endsWith('_'+requestId+'.jpg')) return false;
  return (file.storage==='MEDIASTORE' && typeof file.mediaUri==='string' &&
      /^content:\/\/media\/(?:external|external_primary)\/images\/media\/[1-9]\d*$/.test(file.mediaUri)) ||
    (file.storage==='APP_PICTURES' && file.mediaUri===null);
}

/** Consume only the original command's read-only STATUS. The photo's scope and settings are
 *  those at the shutter, so a completed save can still be read after the goal expires. */
export function readCaptureReceipt(expected, native, now=Date.now()) {
  if (native?.roomBProtocol!==1 || native.roomCProtocol!==1 || native.captureAttempted!==true ||
      native.autoArmed!==false || native.freezePending!==false || native.autoButtonEnabled!==false ||
      native.goalId!==expected.id || native.frameId!==expected.frameId || native.sessionId!==expected.sessionId ||
      native.actualExpiresAt!==expected.expiresAt || native.actualPresetId!==expected.presetId ||
      !matchesTarget(native.actualTarget,expected.target)) return null;
  const r=native.saveReceipt;
  if (r?.schema!=='GoalPhotoReceiptV1' || typeof r.requestId!=='string' ||
      !/^[1-9]\d{0,18}$/.test(r.requestId) || r.requestId!==native.captureRequestId ||
      r.goalId!==expected.id || r.frameId!==expected.frameId || r.sessionId!==expected.sessionId ||
      r.mode!==expected.mode || r.style!==expected.style || r.presetId!==expected.presetId ||
      !Number.isFinite(r.zoom) || Math.abs(r.zoom-expected.zoom)>.020001 ||
      !matchesTarget(r.target,expected.target) ||
      !Number.isSafeInteger(r.requestedAtMs) || r.requestedAtMs<=0 || r.requestedAtMs>=expected.expiresAt ||
      !Number.isSafeInteger(r.unmeasuredMs)) return null;
  const matched=r.reason==='TARGET_ALIGNED' && r.unmeasuredMs===0 &&
    ['SUBJECT','CURRENT_SUBJECT','BACKGROUND'].includes(r.framingEvidence) && measuredAtTarget(r.measured,expected.target);
  const timedOut=r.reason==='CURRENT_VIEW_AFTER_60S' && r.unmeasuredMs>=60000 &&
    r.framingEvidence==='NONE' && r.measured===null;
  if (!matched && !timedOut) return null;
  const result={reference:expected.reference,settingsVersion:expected.reference?.version,
    captureAttempted:true,captureReason:r.reason,goalMatchedAtShutter:matched,autoArmed:false,
    readStatusOnly:true,automaticReplayAllowed:false};
  if (['FAILED','SAVE_UNCONFIRMED','PENDING'].includes(r.outcome)) {
    if(r.file!=null || r.savedAtMs!=null)return null;
    const status={FAILED:'CAPTURE_FAILED',SAVE_UNCONFIRMED:'CAPTURE_SAVE_UNCONFIRMED',PENDING:'CAPTURE_SAVE_PENDING'}[r.outcome];
    return {...result,status,nativeVerified:false,captureCompleted:false,requestId:r.requestId};
  }
  if (!['SAVED','SAVED_ORIGINAL_FALLBACK'].includes(r.outcome) || !validFile(r.file,r.requestId) ||
      !Number.isSafeInteger(r.savedAtMs) || r.savedAtMs<r.requestedAtMs ||
      r.savedAtMs>now+60000) return null;
  const stylePreserved=r.outcome==='SAVED';
  return {...result,status:stylePreserved?'CAPTURE_SAVED_VERIFIED':'CAPTURE_SAVED_ORIGINAL_FALLBACK',
    captureCompleted:true,nativeVerified:true,savedCount:1,stylePreserved,saveReceipt:structuredClone(r)};
}
