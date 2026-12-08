/** Default JSON-lines bridge for the installed shooting host.
 * The parent code-mode driver owns the actual tools and the original receipts.
 * stdin is a trusted transport, not a signature or an authentication mechanism.
 * A callId correlates a reply; it does not prove that a tool ran. Serialized
 * success flags supplied in the initial user request are never consumed here.
 */
import {isDeepStrictEqual} from 'node:util';
import {prepareSettings} from './prepare-settings.mjs';
import {validateGuideLines} from '../../jh-camera-reference-first-v3/scripts/host-contract/gpt-camera-pyeon-handoff.mjs';

export const CAMERA_REFERENCE_PROTOCOL='camera-reference-host/v1';
const obj=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const token=x=>typeof x==='string'&&x.trim()===x&&x.length>0&&x.length<=350&&!/[\u0000-\u001f\u007f]/u.test(x);
const sameTurn=(a,b)=>a?.threadId===b?.threadId&&a?.sourceRef===b?.sourceRef;
const sameBinding=(a,b)=>sameTurn(a,b)&&a?.taskDigest===b?.taskDigest&&
  a?.referenceHandle===b?.referenceHandle&&a?.planKey===b?.planKey;
const fail=code=>{throw Object.assign(new Error(code),{code});};
const requireThat=(value,code)=>{if(!value)fail(code);};

/** Normalize the existing MCP transport without accepting a caller's wrapper
 * such as {verifiedByHost:true,result:...} as a native result. No pixels are read.
 */
export function normalizeCameraToolResult(raw) {
  const advisory=value=>obj(value)&&value.type==='jh_operational_learning'&&value.delivery==='offered'&&
    value.timing==='after_execution'&&value.advisoryOnly===true&&
    !['ok','code','result','resultVerified','verifiedByHost','toolArgs'].some(key=>Object.hasOwn(value,key));
  function unpack(value,depth) {
    requireThat(depth<=4&&obj(value)&&!Object.hasOwn(value,'toolArgs')&&
      !Object.hasOwn(value,'verifiedByHost'),'CAMERA_TOOL_RESULT_REQUIRED');
    if(value.isError===true)return {ok:false,code:'CAMERA_TOOL_ERROR'};
    if(typeof value.code==='string')return value;
    let structured=null,fromContent=null;
    // The actual MCP transport includes structuredContent:null alongside text.
    // A non-null structured representation is accepted only if it agrees with
    // the single business response in content, when both are present.
    if(value.structuredContent!=null)structured=unpack(value.structuredContent,depth+1);
    if(Object.hasOwn(value,'content')) {
      requireThat(Array.isArray(value.content)&&value.content.length<=8,'CAMERA_TOOL_RESULT_REQUIRED');
      for(const block of value.content) {
        requireThat(block?.type==='text'&&typeof block.text==='string','CAMERA_TOOL_RESULT_REQUIRED');
        let parsed;try {parsed=JSON.parse(block.text);}catch {fail('CAMERA_TOOL_RESULT_REQUIRED');}
        if(advisory(parsed))continue;
        requireThat(fromContent===null,'CAMERA_TOOL_RESULT_AMBIGUOUS');
        fromContent=unpack(parsed,depth+1);
      }
    }
    requireThat(structured!==null||fromContent!==null,'CAMERA_TOOL_RESULT_REQUIRED');
    if(structured!==null&&fromContent!==null)
      requireThat(isDeepStrictEqual(structured,fromContent),'CAMERA_TOOL_RESULT_AMBIGUOUS');
    return structured??fromContent;
  }
  return unpack(raw,0);
}

/** These callbacks are constructed by the installed CLI, not injected only by
 * tests. The code-mode driver services the six typed ports documented alongside
 * this module. Private object identity prevents later JSON flags from upgrading
 * an unrelated response; trust in the parent transport is still required.
 */
export function createReferenceHostBridge({ask,nowMs=Date.now}={}) {
  requireThat(typeof ask==='function','REFERENCE_HOST_TRANSPORT_REQUIRED');
  const provenance=new WeakMap(),usedToolCalls=new Set();
  async function port(operation,payload,kind) {
    const value=await ask(operation,payload);
    requireThat(obj(value)&&value.protocol===CAMERA_REFERENCE_PROTOCOL&&value.kind===kind,
      'REFERENCE_HOST_RECEIPT_REQUIRED');
    return value;
  }
  function claimTool(receipt,tool) {
    requireThat(receipt.tool===tool&&token(receipt.toolCallId)&&!usedToolCalls.has(receipt.toolCallId),
      'REFERENCE_TOOL_RECEIPT_REUSED_OR_UNBOUND');
    usedToolCalls.add(receipt.toolCallId);
  }
  async function referenceFirst({turn,current,task}) {
    const context=await port('CAMERA_REFERENCE_CONTEXT',{turn,current,task},'context');
    requireThat(isDeepStrictEqual(context.current,current)&&isDeepStrictEqual(context.task,task)&&
      obj(context.scope)&&sameTurn(context.scope,turn)&&
      /^[a-f0-9]{64}$/.test(context.scope.taskDigest??'')&&
      /^[a-f0-9]{32}$/.test(context.scope.cameraCommandId??''),'CURRENT_REFERENCE_CONTEXT_REQUIRED');
    const scope=Object.freeze({...context.scope});
    requireThat(context.deviceId===undefined||(token(context.deviceId)&&context.deviceId===scope.deviceId),
      'CURRENT_REFERENCE_DEVICE_MISMATCH');
    const binding={threadId:scope.threadId,sourceRef:scope.sourceRef,taskDigest:scope.taskDigest,
      referenceHandle:current.imageHandle,planKey:`${scope.taskDigest}:${current.imageHandle}`};
    // A model-selected supported plan is compiled by the existing serializer.
    // Missing/invalid plans leave LEFT useful and keep RIGHT unbound.
    const preparedSettings=context.settingsPlan===undefined?null:prepareSettings({plan:context.settingsPlan,
      commandId:scope.cameraCommandId,taskDigest:scope.taskDigest,
      ...(scope.deviceId===undefined?{}:{deviceId:scope.deviceId})});
    const claims=new Set();
    let lastPreview=null,lastReview=null,lastComposition=null;
    function boundScope(value) {
      return sameTurn(value,scope)&&value.taskDigest===scope.taskDigest&&
        value.cameraCommandId===scope.cameraCommandId&&value.deviceId===scope.deviceId;
    }
    async function judgment(operation,stage,request) {
      const response=await port(operation,{...request,stage},'judgment');
      requireThat(response.stage===stage&&obj(response.value)&&sameBinding(response.value,binding),
        'CURRENT_REFERENCE_JUDGMENT_REQUIRED');
      return response.value;
    }
    async function cameraTool({tool,args,purpose,scope:activeScope,binding:activeBinding}) {
      requireThat(boundScope(activeScope)&&sameBinding(activeBinding,binding)&&obj(args)&&
        args.task_digest===scope.taskDigest&&args.camera_command_id===scope.cameraCommandId&&
        args.command_id===scope.cameraCommandId&&
        (scope.deviceId===undefined?args.device_id===undefined:args.device_id===scope.deviceId),
        'CAMERA_TOOL_ARGUMENT_BINDING');
      const allowed=purpose==='metadata'?['action','command_id','camera_command_id','task_digest','device_id']:
        purpose==='settings'?['request_text','command_id','camera_command_id','task_digest','device_id']:
        purpose==='zoom'?['action','goal','command_id','camera_command_id','task_digest','device_id']:[];
      requireThat(Object.keys(args).every(key=>allowed.includes(key))&&
        ((purpose==='metadata'&&tool==='life_android_camera_goal_v1'&&args.action==='status')||
        (purpose==='settings'&&tool==='life_android_camera_settings_v2'&&typeof args.request_text==='string')||
        (purpose==='zoom'&&tool==='life_android_camera_goal_v1'&&args.action==='apply'&&
          args.goal?.v2Protocol==='JH_CAMERA_V2_ZOOM_ONLY_V1'&&args.goal?.purpose==='SUBJECT_SIZE_ONLY')),
        'CAMERA_TOOL_NOT_ALLOWED');
      const reply=await port('CAMERA_TOOL',{tool,args,purpose,scope:activeScope,binding},'camera-tool');
      claimTool(reply,tool);
      requireThat(obj(reply.toolArgs),'CAMERA_TOOL_ARGUMENT_BINDING');
      const actualArgs={...reply.toolArgs};
      if(Object.hasOwn(actualArgs,'link_id')) {
        requireThat(token(actualArgs.link_id),'CAMERA_TOOL_ARGUMENT_BINDING');delete actualArgs.link_id;
      }
      requireThat(isDeepStrictEqual(actualArgs,args),'CAMERA_TOOL_ARGUMENT_BINDING');
      const native=normalizeCameraToolResult(reply.rawResult);
      provenance.set(native,{kind:'camera-tool',purpose,tool,args,receivedAtMs:nowMs(),binding});
      return native;
    }
    function verifiedStatus(deviceStatus,activeScope) {
      const receipt=provenance.get(deviceStatus);
      return receipt?.kind==='camera-tool'&&receipt.purpose==='metadata'&&
        receipt.tool==='life_android_camera_goal_v1'&&sameBinding(receipt.binding,binding)&&
        boundScope(activeScope)&&deviceStatus?.ok!==false&&
        deviceStatus?.code==='V2_CAMERA_UI_STATUS'&&
        receipt.args.task_digest===activeScope.taskDigest&&
        receipt.args.camera_command_id===activeScope.cameraCommandId;
    }
    const host={
      nowMs,
      verifyUserTask:input=>input.task===task&&input.scope===scope&&task.cameraRequested===true,
      verifyCurrentReference:input=>input.current===current&&input.scope===scope,
      claimOnce:({kind,binding:activeBinding,scope:activeScope})=>{
        if(!['LEFT_IMAGE_GEN','RIGHT_SETTINGS','RIGHT_ZOOM'].includes(kind)||claims.has(kind)||
          !sameBinding(activeBinding,binding)||!boundScope(activeScope))return false;
        claims.add(kind);return true;
      },
      analyzeCurrentReference:async request=>{
        const observed=await judgment('CAMERA_REFERENCE_ANALYZE','observe',request);
        return {...observed,verifiedByGpt:true,authenticatedCurrent:true};
      },
      decideComposition:async request=>{
        const decision=await judgment('CAMERA_REFERENCE_ANALYZE','compose',request);
        lastComposition={...decision,verifiedByGpt:true};return lastComposition;
      },
      imageGenLeft:async request=>{
        requireThat(claims.has('LEFT_IMAGE_GEN')&&lastPreview===null&&
          sameBinding(request.binding,binding)&&request.currentImageHandle===current.imageHandle&&
          request.imageCount===1&&request.outputPane==='LEFT_CHATGPT','REFERENCE_IMAGE_REQUEST_UNBOUND');
        const reply=await port('CAMERA_REFERENCE_IMAGE',request,'image-tool');
        claimTool(reply,'image_gen.imagegen');
        requireThat(token(reply.imageRef)&&reply.imageRef.length>=8&&reply.displayed===true&&
          obj(reply.projection)&&/^image\/[a-z0-9.+-]+$/i.test(reply.projection.mimeType??'')&&
          Number.isSafeInteger(reply.projection.byteLength)&&reply.projection.byteLength>0&&
          (reply.projection.digest===undefined||/^[a-f0-9]{64}$/.test(reply.projection.digest)),
          'REFERENCE_IMAGE_TOOL_RESULT_REQUIRED');
        lastPreview={...binding,receiptVerified:true,count:1,visiblePane:'LEFT_CHATGPT',imageRef:reply.imageRef};
        provenance.set(lastPreview,{kind:'image-tool',toolCallId:reply.toolCallId,binding});
        return lastPreview;
      },
      verifyGeneratedPreviewReceipt:({preview,binding:activeBinding})=>preview===lastPreview&&
        provenance.get(preview)?.kind==='image-tool'&&sameBinding(activeBinding,binding),
      reviewGeneratedPreview:async request=>{
        requireThat(request.generatedPreview===lastPreview&&provenance.has(lastPreview),
          'REFERENCE_PREVIEW_REVIEW_UNBOUND');
        const review=await judgment('CAMERA_REFERENCE_REVIEW','review',request);
        requireThat(review.generatedImageRef===lastPreview.imageRef,'REFERENCE_PREVIEW_REVIEW_UNBOUND');
        lastReview={...review,verifiedByGpt:true};return lastReview;
      },
      // No ChatGPT message-send API exists here. The reviewed lines are a draft,
      // and the final reply remains required even if RIGHT effects are verified.
      displayGuideLeft:async request=>{
        requireThat(lastReview?.preservationPassed===true&&lastReview.guideMatchesVisiblePreview===true&&
          lastReview.generatedImageReferenceVerified===true&&sameBinding(request.binding,binding)&&
          request.generatedImageRef===lastPreview?.imageRef&&validateGuideLines(request.threeLines)&&
          isDeepStrictEqual(request.threeLines,lastReview.guideLines??lastComposition.movementLines),
          'REFERENCE_GUIDE_DRAFT_UNBOUND');
        const draft={...binding,generatedImageRef:request.generatedImageRef,threeLines:[...request.threeLines],
          preparedOnly:true,deliveryVerified:false,verifiedInLeftPane:false};
        provenance.set(draft,{kind:'guide-draft',binding});return draft;
      },
      verifyPreparedGuide:({guide,binding:activeBinding,generatedImageRef,threeLines})=>
        provenance.get(guide)?.kind==='guide-draft'&&sameBinding(activeBinding,binding)&&
        guide.generatedImageRef===generatedImageRef&&isDeepStrictEqual(guide.threeLines,threeLines),
      prepareCameraSettings:async({scope:activeScope,userStyle})=>{
        requireThat(boundScope(activeScope),'CAMERA_TOOL_ARGUMENT_BINDING');
        requireThat(preparedSettings?.ok&&preparedSettings.toolArgs.request_text===userStyle,
          'CAMERA_SETTINGS_PLAN_REQUIRED');
        return {...preparedSettings.toolArgs};
      },
      verifyCameraSettingsArgs:({cameraSettingsToolArgs:args,scope:activeScope,binding:activeBinding})=>
        preparedSettings?.ok===true&&boundScope(activeScope)&&sameBinding(activeBinding,binding)&&
        isDeepStrictEqual(args,preparedSettings.toolArgs),
      cameraStatus:request=>cameraTool({tool:request.tool,args:request.toolArgs,purpose:'metadata',
        scope:request.scope,binding:request.binding}),
      // Legacy callback name retained. Authentication is provided by the actual
      // allowlisted MCP invocation; this bridge performs no cryptographic check.
      verifySignedCameraStatus:({deviceStatus,scope:activeScope})=>verifiedStatus(deviceStatus,activeScope),
      refreshSignedCameraScope:async({scope:activeScope,deviceStatus})=>{
        requireThat(verifiedStatus(deviceStatus,activeScope)&&token(deviceStatus.sessionId)&&
          Number.isSafeInteger(deviceStatus.rightWindowId)&&deviceStatus.rightWindowId>0,
          'CAMERA_METADATA_PROVENANCE_REQUIRED');
        return {verifiedBySecureHost:true,scope:{...activeScope,
          currentCameraSessionId:deviceStatus.sessionId,currentRightWindowId:deviceStatus.rightWindowId,
          cameraStatusReceivedAtMs:provenance.get(deviceStatus).receivedAtMs}};
      },
      applyCameraSettings:async request=>{
        const native=await cameraTool({tool:request.tool,args:request.args,purpose:'settings',
          scope:request.scope,binding:request.binding});
        const applied=native.ok===true&&native.code==='CAMERA_SETTINGS_APPLIED'&&native.resultVerified===true&&
          native.automaticReplayAllowed===false;
        const receipt={...binding,resultVerified:applied,code:native.code,cameraCommandId:scope.cameraCommandId,
          requestText:request.args.request_text,
          ...(typeof native.accepted==='boolean'?{accepted:native.accepted}:{}),
          ...(native.protocol===undefined?{}:{protocol:native.protocol}),
          ...(native.userVisibleResult===undefined?{}:{userVisibleResult:native.userVisibleResult}),
          ...(native.sessionId===undefined?{}:{sessionId:native.sessionId}),
          ...(native.rightWindowId===undefined?{}:{rightWindowId:native.rightWindowId})};
        provenance.set(receipt,{kind:'settings-receipt',native,args:request.args,binding});return receipt;
      },
      verifyCameraSettingsAcceptance:({receipt,scope:activeScope,binding:activeBinding})=>{
        const proof=provenance.get(receipt),native=proof?.native;
        return proof?.kind==='settings-receipt'&&preparedSettings?.ok===true&&
          boundScope(activeScope)&&sameBinding(activeBinding,binding)&&
          isDeepStrictEqual(proof.args,preparedSettings.toolArgs)&&native.ok===true&&native.accepted===true&&
          native.code==='CAMERA_SETTINGS_ACCEPTED'&&native.protocol==='kabiseo_camera_settings_v1'&&
          native.userVisibleResult===false&&native.automaticReplayAllowed===false;
      },
      verifyCameraSettingsReadback:({receipt,status,requestedText,scope:activeScope,binding:activeBinding})=>{
        const proof=provenance.get(receipt);
        if(proof?.kind!=='settings-receipt'||preparedSettings?.ok!==true||!sameBinding(activeBinding,binding)||
          proof.args.request_text!==requestedText||!verifiedStatus(status,activeScope))return false;
        // ACCEPTED is an acknowledgement, never a readback. Compare every
        // requested concrete value from the local compiler with a new status.
        const expected=preparedSettings.expected;
        if(expected.mode!==null&&status.actualMode!==expected.mode)return false;
        if(expected.styleToken!==null) {
          const keys=['actualStyleToken','actualStyle'].filter(key=>Object.hasOwn(status,key));
          if(!keys.length||keys.some(key=>status[key]!==expected.styleToken))return false;
        }
        for(const key of ['actualMode','actualStyle','actualStyleToken'])
          if(Object.hasOwn(proof.native,key)&&proof.native[key]!==status[key])return false;
        return true;
      },
      verifyCurrentShootingIntent:({intent,scope:activeScope})=>boundScope(activeScope)&&
        sameTurn(intent,task)&&task.cameraRequested===true&&lastComposition?.zoomDecision?.sizeOnlyNeeded===true&&
        intent.direction===lastComposition.zoomDecision.direction&&intent.amount===lastComposition.zoomDecision.amount,
      applyCameraZoom:request=>cameraTool({tool:request.tool,purpose:'zoom',scope:request.scope,binding:request.binding,
        args:{action:'apply',goal:request.goal,command_id:scope.cameraCommandId,
          camera_command_id:scope.cameraCommandId,task_digest:scope.taskDigest,
          ...(scope.deviceId===undefined?{}:{device_id:scope.deviceId})}})
    };
    return {scope,host,...(context.deviceId===undefined?{}:{deviceId:context.deviceId}),
      ...(preparedSettings?.ok?{requestedStyle:preparedSettings.toolArgs.request_text,
        cameraSettingsToolArgs:preparedSettings.toolArgs}:
        context.requestedStyle===undefined?{}:{requestedStyle:context.requestedStyle}),
      ...(context.avoid===undefined?{}:{avoid:context.avoid})};
  }
  async function referenceGuide({turn}) {
    const result=await port('CAMERA_REFERENCE_CURRENT_RESULT',{turn},'current-result');
    requireThat(obj(result.previous)&&obj(result.current)&&obj(result.request)&&
      result.request.threadId===turn.threadId&&result.request.sourceRef===turn.sourceRef,
      'REFERENCE_GUIDE_CURRENT_RESULT_REQUIRED');
    // The parent obtains this record from its private current-result store. The
    // user's serialized start.previous or start.referenceGuide is never read.
    const {previous,current,request}=result;
    provenance.set(previous,{kind:'current-result',current,request});
    return {previous,current,request,verifyCurrentResult:input=>{
      const receipt=provenance.get(input.previous);
      return receipt?.kind==='current-result'&&input.previous===previous&&
        input.current===receipt.current&&input.request===receipt.request;
    }};
  }
  return {referenceFirst,referenceGuide};
}
