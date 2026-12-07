import {createGoalHost} from './camera-goal.mjs';
import {
  BASE_CATALOG_DIGEST,CAMERA_TOOL,CAMERA_TOOL_V2,BINDING_JOB,CONFIG_JOB,
  BINDING_OPERATION,CONFIG_OPERATION,CAMERA_EXTENSION,PROTOCOL
} from './camera-contract.mjs';
import {runCameraSettingsFlow} from './camera-flow.mjs';
import {createCameraDurableClassifier,exactCameraExtension} from './camera-durable-policy.mjs';

function signal(type,payload){
  return type===BINDING_JOB||type===CONFIG_JOB||payload?.mcpToolName===CAMERA_TOOL||
    Object.hasOwn(payload||{},'cameraExtension');
}
function fail(code){throw Object.assign(Error(code),{code});}
// Fixed diagnostic codes only. Never serialize exception text, command values,
// camera state, photo content or activity/window identifiers into MCP responses.
function safeHandlerErrorCode(error){
  const mapping={
    'camera request invalid':'CAMERA_PREFLIGHT_TEXT_REJECTED',
    'command_id invalid':'CAMERA_PREFLIGHT_COMMAND_REJECTED',
    'task_digest invalid':'CAMERA_PREFLIGHT_TASK_REJECTED',
    'runSecure required':'CAMERA_PREFLIGHT_RUNNER_REJECTED'
  };
  const m=typeof error?.message==='string'?error.message:'';
  return Object.hasOwn(mapping,m)?mapping[m]:'CAMERA_HANDLER_INTERNAL_ERROR';
}
// Diagnostic classes, never the command itself. A valid client command must
// still pass the exact 32-hex check in camera-flow.mjs; no fallback or replay.
function commandArgumentShape(args){
  const value=args?.command_id;
  if(value===undefined)return 'MISSING';
  if(typeof value!=='string')return 'WRONG_TYPE';
  if(value.length!==32)return 'WRONG_LENGTH';
  return /^[a-f0-9]{32}$/.test(value)?'VALID':'WRONG_FORMAT';
}
function validate(type,payload,deviceId,now){
  if(!signal(type,payload))return;
  if(!exactCameraExtension(payload.cameraExtension))fail('CAMERA_EXTENSION_MISMATCH');
  if(payload.mcpToolName!==CAMERA_TOOL)fail('CAMERA_TOOL_MISMATCH');
  if(type===BINDING_JOB){
    if(payload.secureRequestedEffect!=='READ_ONLY'||payload.operation!==BINDING_OPERATION)
      fail('CAMERA_BINDING_ROUTE_MISMATCH');
    return;
  }
  if(type===CONFIG_JOB){
    const t=payload.cameraTarget;
    if(payload.secureRequestedEffect!=='WRITE_REVERSIBLE'||payload.operation!==CONFIG_OPERATION||
       !t||t.deviceId!==deviceId||t.commandId!==payload.commandId||t.taskId!==payload.taskDigest||
       !Number.isSafeInteger(payload.cameraExpiresAtMs)||payload.cameraExpiresAtMs<=now()||
       payload.cameraExpiresAtMs>now()+15000)
      fail('CAMERA_CONFIG_BINDING_MISMATCH');
    return;
  }
  fail('CAMERA_ROUTE_MISMATCH');
}

export function createCameraHostIntegration({getCatalogDigest,runSecure,runSecureFrame,now=Date.now}={}){
  if(typeof getCatalogDigest!=='function'||typeof runSecure!=='function')fail('CAMERA_HOST_PORT_REQUIRED');
  if(getCatalogDigest()!==BASE_CATALOG_DIGEST)fail('CAMERA_BASE_CATALOG_MISMATCH');
  console.info('JH_KABISEO_HANDLER_DIAGNOSTIC_V2_READY');
  const legacyClassify=createCameraDurableClassifier({getCatalogDigest});
  const goal=createGoalHost({getCatalogDigest,runSecure,runSecureFrame,now});
  const classify=(job,payload)=>goal.classify(job,payload)??legacyClassify(job,payload);
  function validateAll(type,payload,deviceId){
    const v=goal.validate(type,payload,deviceId);
    if(v===false)fail('GOAL_SCOPE_REJECTED');
    if(v===null)validate(type,payload,deviceId,now);
  }
  return Object.freeze({
    classify,
    beforeMk(type,payload,deviceId){validateAll(type,payload,deviceId);},
    beforeDispatch(job){
      try{validateAll(job?.type,job,job?.targetDeviceId);return {allowed:true};}
      catch(e){return {allowed:false,code:e?.code||'CAMERA_DISPATCH_REJECTED',httpStatus:409};}
    },
    register({z,registerOAuthTool,textResult}={}){
      if(!z||typeof registerOAuthTool!=='function'||typeof textResult!=='function')fail('CAMERA_REGISTER_PORT_REQUIRED');
      goal.register({z,registerOAuthTool,textResult});
      const handleCameraSettings=async(args,responseContract=CAMERA_TOOL)=>{
        try{
          const result=await runCameraSettingsFlow({args,runSecure,nowMs:now});
          if(!result.ok)return textResult({ok:false,code:result.code,protocol:PROTOCOL});
          // V2 callers need this acceptance receipt before their independent
          // status readback. Keep the legacy response and omit native state.
          if(responseContract===CAMERA_TOOL_V2)return textResult({
            ok:true,accepted:true,code:'CAMERA_SETTINGS_ACCEPTED',
            userVisibleResult:false,automaticReplayAllowed:false,protocol:PROTOCOL
          });
          return textResult({ok:true,protocol:PROTOCOL});
        }catch(error){
          const code=safeHandlerErrorCode(error);
          console.warn('JH_KABISEO_HANDLER_DIAGNOSTIC '+code);
          if(code==='CAMERA_PREFLIGHT_COMMAND_REJECTED')
            console.warn('JH_KABISEO_COMMAND_INPUT_SHAPE '+commandArgumentShape(args));
          return textResult({ok:false,code,protocol:PROTOCOL});
        }
      };
      registerOAuthTool(CAMERA_TOOL,{
        title:'KaBiseo current camera settings (legacy)',
        description:'Legacy KaBiseo settings-only tool; preserves existing Secure56 behavior. Never launches camera, takes photos, or sends images.',
        inputSchema:{device_id:z.string().optional(),task_digest:z.string(),command_id:z.string().optional(),camera_command_id:z.string().optional(),request_text:z.string().min(1).max(160)},
        annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}
      },handleCameraSettings);
      // Versioned tool avoids cached ChatGPT schema that omitted camera_command_id.
      // Do not inherit the generic command_id field (may be host bookkeeping):
      // only the dedicated, mandatory, valid 32-hex ID enters the signed flow.
      registerOAuthTool(CAMERA_TOOL_V2,{
        title:'KaBiseo camera settings only v2',
        description:'Apply supported mode/style only to the already-visible right KaBiseo camera via existing Secure56. For reference-first shooting, keep the matching three physical movement lines in the final reply and verify settings with a separate life_android_camera_goal_v1 status using the same current command and task digest. A prepared plan or status read is not settings application. Preserve errors and never claim an unconfirmed result. Requires the actual current BEGIN_COMMAND commandId in camera_command_id, identical to outer command_id. No launch, shutter, gallery, image transfer or automatic replay.',
        inputSchema:{device_id:z.string().optional(),
          task_digest:z.string().length(64).regex(/^[a-f0-9]{64}$/,'task_digest must be 64 lowercase hexadecimal characters')
            .describe('Current task SHA-256: exactly 64 lowercase hexadecimal characters. Reuse the same valid digest as status for this task; never use a label, pad a value or silently repair an invalid digest.'),
          camera_command_id:z.string().min(32).max(32).regex(/^[a-f0-9]{32}$/,'camera_command_id must be 32 lowercase hexadecimal characters')
            .describe('Copy the actual current BEGIN_COMMAND commandId unchanged: exactly 32 lowercase hexadecimal characters, identical to the outer command_id. Never invent a second camera command ID.'),
          request_text:z.string().min(1).max(160)},
        annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}
      },args=>handleCameraSettings({
        device_id:args?.device_id,
        task_digest:args?.task_digest,
        camera_command_id:args?.camera_command_id,
        request_text:args?.request_text
      },CAMERA_TOOL_V2));
      return Object.freeze({tool:CAMERA_TOOL,versionedTool:CAMERA_TOOL_V2,extension:CAMERA_EXTENSION});
    }
  });
}
