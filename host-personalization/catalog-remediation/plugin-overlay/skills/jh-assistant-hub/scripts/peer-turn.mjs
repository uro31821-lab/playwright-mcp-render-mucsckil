import {createHash} from 'node:crypto';
import {lastSighting} from '../../jh-pyeonbiseo/scripts/last-sighting.mjs';
import {inspectPeerCapability,checkPeerSchema} from './peer-capabilities.mjs';

const nativeInputs=new Set(['photo','shopping','pricing','revenue','billing','cleanup','history','official_document','government_services','nostalgia','repair','suggestion','food','reservation','camera','audio','insurance','personal','medication','tropical_trading']);
const receiptSuffix=/(?:^|\s+)(?:(?:이번|확인한|실제)\s+)?회신\s*번호(?:까지|도|를|는)?\s*(?:(?:함께|같이|마지막\s*줄에|끝에|꼭|그대로)\s*)*(?:알려|적어|붙여|써|포함해|표시해|기재해|남겨|보여)\s*(?:주세요|줘|주시겠어요|달라|줘요)\s*[.!?]?\s*$/u;
const affirm=' 회신번호도 알려 주세요.';
const present=value=>typeof value==='string' && value.trim().length>0;
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value==='object') {
    if (Object.getPrototypeOf(value)!==Object.prototype && Object.getPrototypeOf(value)!==null)
      throw new TypeError('INVALID_PEER_WORK_INPUT');
    return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])]));
  }
  if (value===null || typeof value==='string' || typeof value==='boolean' || Number.isFinite(value)) return value;
  throw new TypeError('INVALID_PEER_WORK_INPUT');
}

const photoMarker='JH_PHOTO_OBSERVATIONS_V1=';
const allowedFields=new Set(['ref','match','captureTimeMs','detail']);
const inlineRecords = {
  medication:{key:'leafletItems',marker:'JH_MEDICATION_LEAFLETS_V1='},
  tropical_trading:{key:'ruleName',marker:'JH_TRADING_RULE_V1='},
  insurance:{key:'policyItems',marker:'JH_INSURANCE_EXCERPTS_V1='},
  personal:{key:'preferenceQuery',marker:'JH_PREFERENCE_REVISIONS_V1='},
  camera:{key:'cameraCriteria',marker:'JH_CAMERA_PLANS_V1='},
  audio:{key:'audioItems',marker:'JH_AUDIO_PRESETS_V1='},
  food:{key:'menuItems',marker:'JH_MENU_TERMS_V1='},
  reservation:{key:'slots',marker:'JH_RESERVATION_TIMES_V1='},
  repair:{key:'scopeItems',marker:'JH_REPAIR_QUOTES_V1='},
  suggestion:{key:'workRecords',marker:'JH_COOPERATION_REVIEW_V1='},
  government_services:{key:'requirements',marker:'JH_DOCUMENT_LIST_V1='},
  nostalgia:{key:'records',marker:'JH_NOSTALGIA_AGES_V1='},
  history:{key:'periods',marker:'JH_HISTORY_PERIODS_V1='},
  official_document:{key:'documents',marker:'JH_NOTICE_V1='}
};
function withPhotoObservations(question,input) {
  if (!input || Object.keys(input).length!==1 || !Array.isArray(input.observations) ||
      input.observations.length<1 || input.observations.length>16) throw new Error('INVALID_PHOTO_OBSERVATIONS');
  const refs=new Set();
  for (const row of input.observations) {
    if (!row || Object.keys(row).some(key=>!allowedFields.has(key)) || !present(row.ref) ||
        row.ref.trim().length>48 || /[\u0000-\u001f\u007f]/u.test(row.ref) ||
        refs.has(row.ref.trim()) ||
        (row.detail!==undefined && (!present(row.detail) || row.detail.trim().length>100))) throw new Error('INVALID_PHOTO_OBSERVATIONS');
    refs.add(row.ref.trim());
  }
  lastSighting(input.observations);
  return question+'\n'+photoMarker+JSON.stringify(input.observations);
}

function immutable(value) {
  if(value && typeof value==='object') {Object.values(value).forEach(immutable);Object.freeze(value);}
  return value;
}
const primaryKeys={photo:'observations',pricing:'offers',shopping:'dailyUse',revenue:'cumulativeRevenue',billing:'baselineCosts',cleanup:'createdAt'};

// The release auditor needs the sender's identity without pretending to call a tool.
export function peerRequestKey({threadId,turnId,requester,actor,question,purpose,workInput}) {
  if(![threadId,turnId,requester,actor,question,purpose].every(present))throw new Error('INVALID_PEER_REQUEST');
  const input=workInput===undefined?undefined:canonical(workInput);
  const detail=input!==undefined&&nativeInputs.has(actor)?['native',input]:['question',question.trim().replace(receiptSuffix,'').trim(),purpose,input];
  return createHash('sha256').update(JSON.stringify([threadId,turnId,requester,actor,detail])).digest('hex');
}
function block(decision,spec,message='PEER_PREFLIGHT_BLOCKED') {
  const error=new Error(message);
  error.code='PEER_PREFLIGHT_BLOCKED';
  error.preflight=Object.freeze({...decision,inputPreserved:true,callDispatched:false});
  // Keep all original input available to the current caller, without leaking it
  // through JSON error logging. No server receipt or successful packet is made.
  Object.defineProperty(error,'originalRequest',{value:immutable(canonical(Object.fromEntries(
    Object.entries(spec).filter(([,value])=>value!==undefined)))),enumerable:false});
  throw error;
}

/** One instance per actual incoming user message. Results exist only in this instance. */
export function openPeerTurn({threadId,turnId,askPeer,activePeerTool}) {
  if (!present(threadId) || !present(turnId) || typeof askPeer!=='function') throw new Error('CURRENT_PEER_TURN_REQUIRED');
  const calls=new Map();
  const activeTool=activePeerTool===undefined?undefined:immutable(canonical(activePeerTool));
  return async function consult(spec) {
    const {requester,actor,question,purpose,workInput,receiptRequested=false}=spec??{};
    if (![requester,actor,question,purpose].every(present) || requester===actor || purpose.length>240 ||
        typeof receiptRequested!=='boolean') throw new Error('INVALID_PEER_REQUEST');
    // Typed receivers expose a single calculation per actor. The same input has the same
    // result within this message even if the display question is rephrased. Text work
    // keeps the specific question and purpose to avoid merging distinct requests.
    const typed=workInput!==undefined && nativeInputs.has(actor);
    const cleanQuestion=question.trim();
    const markers=[photoMarker,...Object.values(inlineRecords).map(spec=>spec.marker)];
    if (cleanQuestion.split(/\r?\n/u).some(line=>markers.some(marker=>line.trimStart().startsWith(marker))))
      throw new Error('RESERVED_PEER_QUESTION_LINE');
    const questionWithReceipt=receiptRequested && !receiptSuffix.test(cleanQuestion) ? cleanQuestion+affirm : cleanQuestion;
    const input=workInput===undefined ? undefined : canonical(workInput);
    const record=Object.hasOwn(inlineRecords,actor)?inlineRecords[actor]:null;
    const key=primaryKeys[actor]??record?.key;
    let capability;
    if(input!==undefined) {
      if(!typed||!key)block({status:'blocked_schema_inconclusive',reason:'role_input_unconfirmed'},spec);
      capability=inspectPeerCapability(activeTool,actor,key,input);
      if(!capability.status.startsWith('supported_'))block(capability,spec);
      if(capability.status==='supported_legacy'&&!record&&actor!=='photo')
        block({status:'blocked_schema_stale',reason:'legacy_carrier_unavailable'},spec);
    }
    const viaQuestion=capability?.status==='supported_legacy';
    let outgoingQuestion=questionWithReceipt;
    if(viaQuestion){
      if(actor==='photo')outgoingQuestion=withPhotoObservations(questionWithReceipt,input);
      else {
        if(!input || (actor==='history' && (Object.keys(input).length!==1 || !Array.isArray(input.periods))))
          throw new Error('INVALID_PEER_WORK_INPUT');
        outgoingQuestion+='\n'+record.marker+JSON.stringify(actor==='history'?input.periods:input);
      }
    }
    const questionCodePoints=Array.from(outgoingQuestion).length;
    if(questionCodePoints>2200)block({status:viaQuestion?'blocked_legacy_payload_limit':'blocked_question_limit',
      reason:'question_codepoint_limit',questionCodePoints,maxQuestionCodePoints:2200},spec,'PEER_QUESTION_TOO_LONG');
    const retryKey=peerRequestKey({threadId,turnId,requester,actor,question:cleanQuestion,purpose,workInput:input});
    let call=calls.get(retryKey);
    if (!call) {
      const args={requester,actor,question:outgoingQuestion,purpose,retryKey};
      if (input!==undefined && !viaQuestion) args.workInput=input;
      if(input!==undefined) {
        const check=checkPeerSchema(activeTool.inputSchema,args);
        if(check.state!=='valid')block({status:check.state==='invalid'?'blocked_input_invalid':'blocked_schema_inconclusive',...check},spec);
      }
      call={args:immutable(args)};
      calls.set(retryKey,call);
    }
    // Hold the in-flight call as well as its returned SDK packet. An explicit retry
    // after a transport failure uses the unchanged original arguments and retry key.
    if (!call.packet) {
      call.packet=Promise.resolve().then(()=>askPeer(call.args)).catch(error=>{
        delete call.packet;
        throw error;
      });
    }
    return call.packet;
  };
}
