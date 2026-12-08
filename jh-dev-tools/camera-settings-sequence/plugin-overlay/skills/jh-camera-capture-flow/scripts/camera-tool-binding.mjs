import {createHash} from 'node:crypto';

const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const commandOK=value=>typeof value==='string'&&/^[a-f0-9]{32}$/.test(value);
const digestOK=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
export const cameraPreparationFailure=code=>({ok:false,code,toolArgs:null,willApply:false,automaticReplayAllowed:false});

/** Local wire-format validation only. The host must obtain the command receipt,
 * current task digest and optional device binding from this same authorized task.
 * No authentication, device lookup, command creation, dispatch or retry occurs. */
export function prepareCameraToolBinding(input){
  if(!object(input))return cameraPreparationFailure('INVALID_INPUT');
  if(Object.keys(input).some(key=>!['commandId','taskDigest','deviceId'].includes(key)))return cameraPreparationFailure('UNSUPPORTED_FIELD');
  const {commandId,taskDigest,deviceId}=input;
  if(!commandOK(commandId))return cameraPreparationFailure('CURRENT_COMMAND_RECEIPT_REQUIRED');
  if(!digestOK(taskDigest))return cameraPreparationFailure('CURRENT_TASK_DIGEST_REQUIRED');
  if(deviceId!==undefined&&(typeof deviceId!=='string'||!deviceId.trim()||deviceId.length>160||/[\u0000-\u001f\u007f]/.test(deviceId)))return cameraPreparationFailure('INVALID_DEVICE_BINDING');
  return {ok:true,code:'READY_BOUND_CAMERA_TOOL_ARGS',toolArgs:{
    command_id:commandId,camera_command_id:commandId,task_digest:taskDigest,
    ...(deviceId===undefined?{}:{device_id:deviceId})
  },willApply:false,automaticReplayAllowed:false};
}

/** Compute a digest once at NEW-task initialization, or preserve a valid digest
 * already bound by the host. Supplying an invalid existing digest is an error;
 * it is never padded, lowercased or silently replaced. This hash is not an
 * authentication receipt and does not establish that the supplied scope is live. */
export function prepareCameraTaskDigest(input){
  const fail=code=>({...cameraPreparationFailure(code),taskDigest:null});
  if(!object(input))return fail('INVALID_INPUT');
  if(Object.keys(input).some(key=>!['commandId','referenceHandle','requestText','taskDigest'].includes(key)))return fail('UNSUPPORTED_FIELD');
  const {commandId,referenceHandle,requestText}=input;
  if(!commandOK(commandId))return fail('CURRENT_COMMAND_RECEIPT_REQUIRED');
  if(typeof referenceHandle!=='string'||!referenceHandle.trim()||referenceHandle.trim()!==referenceHandle||referenceHandle.length>350||/[\u0000-\u001f\u007f]/.test(referenceHandle))return fail('CURRENT_REFERENCE_HANDLE_REQUIRED');
  if(typeof requestText!=='string'||!requestText.trim()||requestText.length>16000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(requestText))return fail('CURRENT_USER_REQUEST_REQUIRED');
  const reused=Object.hasOwn(input,'taskDigest');
  if(reused&&!digestOK(input.taskDigest))return fail('CURRENT_TASK_DIGEST_REQUIRED');
  const taskDigest=reused?input.taskDigest:createHash('sha256').update(JSON.stringify({
    contract:'jh.camera.task',version:1,commandId,referenceHandle,requestText
  }),'utf8').digest('hex');
  return {ok:true,code:reused?'CURRENT_CAMERA_TASK_DIGEST_REUSED':'NEW_CAMERA_TASK_DIGEST_READY',
    taskDigest,reused,toolArgs:null,willApply:false,automaticReplayAllowed:false};
}
