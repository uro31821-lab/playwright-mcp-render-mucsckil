import {createHash,createHmac,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {workerInfo,normalizeTask,normalizeCheckoutResult,validateSnapshotAction} from '../station-checkout/contract.mjs';
import {checkoutDraftReview,nextCheckoutDraftAction,checkoutDraftOptions} from '../station-checkout/selection.mjs';
import {PHONE_PATH,PHONE_WORKER_PATH,PHONE_PROTOCOL,PHONE_TTL_MS,PHONE_COMMAND_MS,PHONE_READY_MS,PHONE_MAX_BODY,
  phoneId,phoneEventId,normalizePhoneAction,normalizePhoneCommand,normalizePhoneResult} from './phone-contract.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const exact = (value,required,optional=[]) => value && Object.getPrototypeOf(value) === Object.prototype &&
  required.every(key=>Object.hasOwn(value,key)) && Object.keys(value).every(key=>required.includes(key)||optional.includes(key));
const same = (a,b) => typeof a==='string' && typeof b==='string' && a.length===b.length &&
  timingSafeEqual(Buffer.from(a),Buffer.from(b));
const sameWorker = (a,b) => !!workerInfo(a) && !!workerInfo(b) &&
  ['workerId','hostname','adapter'].every(key=>a[key]===b[key]);
const unavailable = (reason='phone_unavailable') => ({status:'unavailable',reason});
const bodySnapshot = job => {
  if (!job?.result) return null;
  const {execution,...body}=job.result;
  return normalizeCheckoutResult(body);
};

/** The locator returned to MCP confers no authority. Only phone-http's verified
 * owner cookie can reach view/act. Frames and direct input live only in these
 * bounded process maps; the existing encrypted queue gets ordinary reviewed
 * actions, never images, passwords, OTPs, cookies or card input. */
export function createStationPhone({config,queueFor,registration,clock=Date.now}) {
  const records=new Map(),secret=randomBytes(32);let observation=null,closed=false;
  const now=()=>{const value=clock();if(!Number.isSafeInteger(value)||value<0)throw Error('phone_unavailable');return value;};
  const current=()=>{try {const value=registration();return value&&phoneId(value.workerHash)&&value.hostname?value:null;}catch{return null;}};
  const matchesRegistration=(info,reg)=>!!workerInfo(info)&&!!reg&&info.hostname===reg.hostname&&
    (reg.workerId==null||(info.workerId===reg.workerId&&info.adapter===reg.adapter));
  function registrationMatches(record) {
    const reg=current();return !!reg&&same(reg.workerHash,record.workerHash)&&matchesRegistration(record.worker,reg);
  }
  function receiver() {
    const reg=current(),at=now();
    return !closed&&observation&&reg&&same(observation.workerHash,reg.workerHash)&&matchesRegistration(observation.worker,reg)&&
      at>=observation.at&&at-observation.at<PHONE_READY_MS
      ? {status:'ready',observedAt:observation.at,worker:{...observation.worker}}
      : {status:'receiver_update_required'};
  }
  function forget(record) {
    record.frame=null;
    if(record.pending?.command?.action?.kind==='text')record.pending.command.action.text='';
    record.pending=null;record.requests.clear();record.binding='';
  }
  function prune() {
    const at=now();
    for(const [id,record] of records)if(record.expiresAt<=at||!registrationMatches(record)){forget(record);records.delete(id);}
  }
  function live(id) {
    if(closed||!phoneId(id))return null;
    prune();return records.get(id)??null;
  }
  function describe(id) {const record=live(id);return record?{id,expiresAt:record.expiresAt}:null;}
  function context(record) {
    return queueFor().phoneRead(record.binding,record.jobId,record.workerHash,record.worker,record.id);
  }
  function refresh(record) {
    if(record.finished)return record.finalContext;
    const value=context(record);
    if(!value||value.sessionId!==record.sessionId||value.draft?.url!==record.draft?.url||
        JSON.stringify(value.profileBinding)!==JSON.stringify(record.profileBinding)){
      record.frame=null;return null;
    }
    const snapshot=bodySnapshot(value.job);
    if(record.pending&&record.pending.expiresAt<=now()) {
      const effect=record.pending.effect;
      if(record.pending.command?.action?.kind==='text')record.pending.command.action.text='';
      record.pending=null;record.frame=null;record.reason=effect?'phone_outcome_unknown':'phone_command_expired';
      if(effect)record.uncertain=true;
    }
    if(snapshot&&snapshot.revision!==record.lastRevision){record.frame=null;record.lastRevision=snapshot.revision;}
    if(snapshot)record.lastSnapshot=snapshot;
    if(value.job.status==='outcome_unknown')record.uncertain=true;
    if(record.returnJob===value.job.jobId&&snapshot&&['ready','ready_for_payment'].includes(snapshot.state)&&value.job.status==='completed') {
      if(queueFor().phoneRelease(record.binding,record.jobId,record.workerHash,record.worker,record.id)) {
        record.finished=true;record.frame=null;record.finalContext=value;
      }
    }
    return value;
  }
  function create(binding,jobId) {
    if(closed||!phoneEventId(jobId)||typeof binding!=='string')return unavailable();
    prune();
    const reg=current(),ready=receiver();
    if(!reg||ready.status!=='ready')return unavailable('phone_receiver_update_required');
    for(const record of records.values())if(record.binding===binding&&(record.initialJobId===jobId||record.jobId===jobId)&&!record.finished&&refresh(record))
      return link(record);
    if(records.size>=16)return unavailable('phone_busy');
    const id=randomBytes(32).toString('hex'),expiresAt=now()+PHONE_TTL_MS;
    const acquired=queueFor().phoneAcquire(binding,jobId,reg.workerHash,ready.worker,id,expiresAt);
    if(!acquired)return unavailable('phone_session_changed');
    const record={id,binding,jobId,initialJobId:jobId,sessionId:acquired.sessionId,profileBinding:acquired.profileBinding,
      draft:acquired.draft,plan:null,
      workerHash:reg.workerHash,worker:ready.worker,expiresAt,requests:new Map(),pending:null,frame:null,
      lastRevision:bodySnapshot(acquired.job)?.revision??0,lastSnapshot:bodySnapshot(acquired.job),
      uncertain:!!acquired.unresolvedInput,finished:false,returnJob:null,reason:acquired.unresolvedInput?'phone_outcome_unknown':null};
    records.set(id,record);return link(record);
  }
  function link(record) {return {status:'phone_link_ready',channelId:record.id,jobId:record.jobId,
    phoneUrl:config.serverOrigin+PHONE_PATH+'?id='+record.id,expiresAt:record.expiresAt,ownerSignInRequired:true};}
  const authStep = s => s?.state==='needs_user' && ['authentication','challenge'].includes(s.handoff?.reason);
  function reviewState(record,s) {
    if(s?.merchantId!==record.draft?.merchantId || s?.sessionId!==record.sessionId)return 'selection_mismatch';
    const {status}=checkoutDraftReview(record.draft,s.summary);
    if(status!=='verified')return status;
    if(s.state==='user_control')return 'manual_payment';
    return s.reason==='checkout_review_changed'?'review_changed':'review_required';
  }
  const optionState = plan => ['owner_options','checking_options','options_confirmed','options_blocked'].includes(plan?.state);
  const optionsFor = (record,s) => s?.state==='ready' && record.draft ? checkoutDraftOptions(record.draft,s) : [];
  function confirmedOptions(record,value,s) {
    const plan=record.plan;
    return plan?.state==='options_confirmed' && !record.pending && !record.finished && !record.uncertain &&
      !value.manualOnly && value.job.status==='completed' && s?.state==='ready' &&
      s.sessionId===record.sessionId && plan.optionRevision===s.revision && optionsFor(record,s)?.length===0;
  }
  // This projection has no side effects. In particular a GET, status read,
  // duplicate request or reopened phone link must never dispatch a step.
  function preparation(record,value) {
    if(!record.draft)return {};
    const s=bodySnapshot(value.job),plan=record.plan;
    let state;
    if(record.finished||record.uncertain||value.taskOperation==='close')state='stopped';
    else if(optionState(plan))state=plan.state;
    else if(['queued','claimed'].includes(value.job.status))state=plan?.state;
    else if(value.job.status==='needs_user'&&authStep(s))state='needs_user';
    else if(!s||value.job.status!=='completed'||s.state==='closed')state='stopped';
    else if(['ready_for_payment','user_control'].includes(s.state)){
      state=reviewState(record,s);
    }else state=plan?.state;
    if(!plan && s?.state==='ready' && !optionsFor(record,s))state='options_blocked';
    return {draft:record.draft,canPrepare:((!plan&&!state)||confirmedOptions(record,value,s))&&!record.pending&&!value.manualOnly&&
      s?.state==='ready'&&value.job.status==='completed'&&receiver().status==='ready',
      ...(state?{preparation:state}:{})};
  }
  function summary(binding,id) {
    const record=live(id);if(!record||record.binding!==binding)return unavailable();
    const value=refresh(record);if(!value)return unavailable('phone_session_changed');
    return {status:record.finished?'returned':record.uncertain?'outcome_unknown':record.pending?'working':bodySnapshot(value.job)?.state??value.job.status,
      channelId:id,jobId:record.jobId,jobStatus:value.job.status,expiresAt:record.expiresAt,
      ...preparation(record,value),
      ...(record.reason?{reason:record.reason}:{})};
  }
  function view(id) {
    const record=live(id);if(!record)return {status:'expired',reason:'phone_expired'};
    const value=refresh(record);if(!value)return unavailable('phone_session_changed');
    const snapshot=bodySnapshot(value.job)??record.lastSnapshot,job={jobId:value.job.jobId,status:value.job.status,
      ...(snapshot?{result:snapshot}:{})};
    const working=record.pending||['queued','claimed'].includes(job.status);
    const status=record.finished?'returned':record.uncertain?'outcome_unknown':working?'working':
      receiver().status!=='ready'?'worker_unavailable':snapshot?.state==='closed'?'closed':
      snapshot?.state==='user_control'?'user_control':snapshot?.state==='needs_user'?'needs_user':'ready';
    const progress=preparation(record,value);
    if(record.draft && snapshot) {
      const options=optionsFor(record,snapshot);
      if(optionState(record.plan) || !options || options.length) {
        job.result={...snapshot,controls:progress.preparation==='owner_options' &&
          snapshot.revision===record.plan.optionRevision && status==='ready' ? options??[] : []};
      }
    }
    return {status,channelId:id,expiresAt:record.expiresAt,job,...progress,
      ...(record.pending?{pending:{status:record.pending.claimed?'claimed':'queued',commandId:record.pending.commandId}}:{}),
      ...(record.frame&&!working&&status!=='worker_unavailable'?{frame:record.frame}:{}),
      ...(record.reason?{reason:record.reason}:{})};
  }
  function queueTask(record,task,eventId,{returnAfter=false}={}) {
    const normalized=normalizeTask(task);if(!normalized)return unavailable('phone_input_rejected');
    const queued=queueFor().enqueue(record.binding,'phone_'+eventId,normalized,record.workerHash,record.worker.hostname,undefined,record.id);
    if(queued.status!=='queued')return unavailable(queued.status==='request_conflict'?'phone_action_already_used':'phone_session_changed');
    record.jobId=queued.jobId;record.frame=null;record.reason=null;
    if(returnAfter)record.returnJob=queued.jobId;
    return {status:'queued',jobId:queued.jobId};
  }
  // A click gets one receipt. Remaining labels must match exactly, even
  // when refs rotate. A poll may confirm an input but never continue it.
  function checkOptions(record,value) {
    const plan=record.plan;
    if(plan?.state!=='checking_options'||['queued','claimed'].includes(value.job.status))return;
    const s=bodySnapshot(value.job), options=optionsFor(record,s);
    plan.state='options_blocked';
    if(record.uncertain||record.finished||value.manualOnly||value.job.status!=='completed'||
       s?.state!=='ready'||s.sessionId!==record.sessionId||s.actionId!==plan.choiceId||
       s.revision<=plan.revision||!options||options.length!==plan.remaining.length||
       options.some(c=>!plan.remaining.includes(c.label)))return;
    plan.optionRevision=s.revision;
    plan.state=options.length?'owner_options':'options_confirmed';
  }
  function chooseOption(record,value,s,action,eventId) {
    const plan=record.plan,options=optionsFor(record,s);
    if(plan?.state!=='owner_options'||value.job.status!=='completed'||value.manualOnly||
       s.sessionId!==record.sessionId||s.revision!==plan.optionRevision||!options?.length||
       action.kind!=='control'||!exact(action,['kind','action','ref'])||action.action!=='click'||
       !options.some(c=>c.ref===action.ref))return unavailable('phone_input_rejected');
    const task=validateSnapshotAction({kind:'checkout',operation:'action',sessionId:record.sessionId,
      actionId:eventId,action:'click',ref:action.ref,revision:s.revision},s);
    if(!task)return unavailable('phone_input_rejected');
    const result=queueTask(record,task,eventId);
    if(result.status==='queued') {
      plan.state='checking_options';plan.choiceId=eventId;plan.revision=s.revision;
      plan.remaining=options.filter(c=>c.ref!==action.ref).map(c=>c.label);
    }
    return result;
  }
  // Only an authenticated owner POST can arm a plan. Every continuation
  // consumes one newer, successful receipt in the same locked session. A
  // refreshed reference alone cannot authorize repeating a semantic step.
  function advance(record,value,eventId=randomUUID()) {
    const plan=record.plan;
    if(plan?.state!=='active'||record.pending||record.finished||['queued','claimed'].includes(value.job.status))return;
    const stop=state=>{plan.state=state;return unavailable('phone_preparation_stopped');};
    const s=bodySnapshot(value.job);
    if(record.uncertain||!s||s.sessionId!==record.sessionId||s.merchantId!==record.draft.merchantId||
        value.taskOperation==='close')return stop('stopped');
    if(value.job.status==='needs_user'&&authStep(s))return; // Only the owner can release private input.
    if(value.job.status!=='completed'||s.revision<=plan.revision)return stop('stopped');
    // Stop even for a fully balanced order. Only an explicit phone POST
    // for the current revision may request the private payment viewport.
    if(['user_control','ready_for_payment'].includes(s.state)) {
      plan.state=reviewState(record,s);
      return;
    }
    if(value.manualOnly)return stop('stopped');
    const base={kind:'checkout',sessionId:record.sessionId,actionId:eventId,revision:s.revision};
    let task,step;
    if(s.state==='ready'){
      const options=optionsFor(record,s);
      if(!options || (options.length && plan.optionRevision))return stop('options_blocked');
      if(options.length) {
        plan.state='owner_options';plan.optionRevision=s.revision;
        return {status:'accepted',jobId:value.job.jobId};
      }
      const choice=nextCheckoutDraftAction(record.draft,s,plan.steps);
      if(!choice)return stop('no_safe_step');
      const {kind,...action}=choice;
      step=kind;
      task=validateSnapshotAction({...base,operation:'action',...action},s);
    }
    if(!task||plan.steps.includes(step)||plan.steps.length>=4)return stop('stopped');
    const result=queueTask(record,task,eventId);
    if(result.status==='queued'){plan.steps.push(step);plan.revision=s.revision;}
    else plan.state='stopped';
    return result;
  }
  function pendingCommand(record,snapshot,action,eventId,followup=null) {
    const mode=snapshot.state==='user_control'?'payment':snapshot.handoff?.reason;
    if(!['authentication','challenge','payment'].includes(mode))return unavailable('phone_not_in_user_control');
    const expiresAt=Math.min(now()+PHONE_COMMAND_MS,record.expiresAt);
    const command=normalizePhoneCommand({protocol:PHONE_PROTOCOL,commandId:eventId,channelId:record.id,sessionId:record.sessionId,
      revision:snapshot.revision,profileBinding:record.profileBinding,mode,expiresAt,channelExpiresAt:record.expiresAt,action},now());
    if(!command)return unavailable('phone_input_rejected');
    record.pending={commandId:eventId,command,kind:action.kind,expiresAt,claimed:false,effect:!['frame','release'].includes(action.kind),followup};
    record.frame=null;record.reason=null;return {status:'queued',commandId:eventId};
  }
  async function act(id,input) {
    const record=live(id);if(!record)return unavailable('phone_expired');
    if(!exact(input,['requestId','revision','action'])||!phoneEventId(input.requestId)||
      !Number.isSafeInteger(input.revision)||input.revision<1)return {status:'invalid_request',reason:'phone_input_rejected'};
    const requestDigest=createHmac('sha256',secret).update(JSON.stringify(input)).digest('hex');
    const old=record.requests.get(input.requestId);
    if(old)return same(old.digest,requestDigest)?{...old.reply}:{status:'request_conflict',reason:'phone_action_already_used'};
    if(record.requests.size>=512)return unavailable('phone_busy');
    const value=refresh(record),snapshot=value&&(bodySnapshot(value.job)??record.lastSnapshot);
    const cancelling=input.action?.kind==='cancel'&&exact(input.action,['kind']);
    if(!value||record.finished||!snapshot||!cancelling&&snapshot.revision!==input.revision)return unavailable('phone_session_changed');
    if(cancelling&&value.taskOperation==='close') {
      // A new tap may carry a new requestId. Observe the existing close instead
      // of closing the already closed browser again and losing its receipt.
      const reply={status:['queued','claimed'].includes(value.job.status)?'queued':'accepted',jobId:value.job.jobId};
      record.requests.set(input.requestId,{digest:requestDigest,reply});return {...reply};
    }
    if(!cancelling&&(record.pending||['queued','claimed'].includes(value.job.status)))return {status:'busy',reason:'phone_busy'};
    if(receiver().status!=='ready')return unavailable('phone_receiver_update_required');
    const action=input.action,eventId=input.requestId,base={kind:'checkout',sessionId:record.sessionId,actionId:eventId};
    if(!action||typeof action!=='object'||Array.isArray(action))return {status:'invalid_request',reason:'phone_input_rejected'};
    if(record.uncertain&&!['frame','cancel'].includes(action.kind))return unavailable('phone_outcome_unknown');
    let result;
    if(record.draft&&!cancelling) {
      if(!bodySnapshot(value.job)||!['completed','needs_user'].includes(value.job.status))
        return unavailable('phone_session_changed');
      const options=optionsFor(record,snapshot);
      if(optionState(record.plan) || !options || options.length) {
        const start=action.kind==='prepare' && exact(action,['kind']) && preparation(record,value).canPrepare;
        if(!start) {
          const reply=chooseOption(record,value,snapshot,action,eventId);
          if(reply.status==='queued')record.requests.set(eventId,{digest:requestDigest,reply:{...reply}});
          return reply;
        }
      }
      if(['ready_for_payment','user_control'].includes(snapshot.state)) {
        const state=reviewState(record,snapshot);
        if(!['review_required','review_changed','manual_payment'].includes(state))return unavailable('phone_selection_mismatch');
        if(snapshot.state==='ready_for_payment' && (action.kind!=='handoff' || value.manualOnly ||
            value.job.status!=='completed' || snapshot.revision<=(record.plan?.revision??0)))
          return unavailable('phone_input_rejected');
      }
      if(record.plan?.state==='active'&&snapshot.state==='ready')return unavailable('phone_busy');
    }
    if(action.kind==='prepare'&&exact(action,['kind'])) {
      if(!preparation(record,value).canPrepare)return unavailable('phone_input_rejected');
      if(confirmedOptions(record,value,snapshot))record.plan.state='active';
      else record.plan={steps:[],revision:0,state:'active'};
      result=advance(record,value,eventId)??unavailable('phone_input_rejected');
    } else if(action.kind==='control'&&exact(action,['kind','ref','action'],['value'])) {
      const task={...base,operation:'action',revision:snapshot.revision,ref:action.ref,action:action.action,
        ...(Object.hasOwn(action,'value')?{value:action.value}:{})};
      result=validateSnapshotAction(task,snapshot)?queueTask(record,task,eventId):unavailable('phone_input_rejected');
    } else if(action.kind==='handoff') {
      // A refreshed outer revision alone is not an acknowledgement of new
      // delivery terms. Bind the phone confirmation to this receipt only.
      const changed=record.draft&&snapshot.reason==='checkout_review_changed';
      if(changed ? (!exact(action,['kind','confirmedRevision']) || action.confirmedRevision!==snapshot.revision)
                 : !exact(action,['kind']))return unavailable('phone_input_rejected');
      result=snapshot.state==='ready_for_payment'?queueTask(record,{...base,operation:'handoff',revision:snapshot.revision,reason:'payment'},eventId):
        unavailable('phone_not_in_user_control');
    } else if(action.kind==='resume'&&exact(action,['kind'])) {
      if(snapshot.state==='user_control')result=unavailable('phone_payment_manual_only');
      else if(snapshot.state==='ready')result=queueTask(record,{...base,operation:'snapshot'},eventId,{returnAfter:true});
      else if(snapshot.state==='needs_user'&&['authentication','challenge'].includes(snapshot.handoff?.reason))
        result=pendingCommand(record,snapshot,{kind:'release'},eventId,{task:{...base,operation:'resume',revision:snapshot.revision},eventId,returnAfter:!record.draft});
      else result=unavailable('phone_not_in_user_control');
    } else if(action.kind==='cancel'&&exact(action,['kind'])) {
      // The model cannot use this path. The verified phone owner may always
      // close their task; payment's durable manual-only marker remains intact.
      if(record.pending?.effect&&record.pending.claimed)record.uncertain=true;
      if(record.pending?.command?.action?.kind==='text')record.pending.command.action.text='';
      record.pending=null;record.frame=null;
      if(record.plan)record.plan.state='stopped';
      result=queueTask(record,{...base,operation:'close'},eventId);
    } else {
      const privateAction=normalizePhoneAction(action);
      if(!privateAction||privateAction.kind==='release')result=unavailable('phone_input_rejected');
      else if(privateAction.kind!=='frame'&&record.frame?.frameId!==privateAction.frameId)result=unavailable('phone_stale_frame');
      else result=pendingCommand(record,snapshot,privateAction,eventId);
    }
    record.requests.set(eventId,{digest:requestDigest,reply:{...result}});
    return result;
  }
  function poll(info,workerHash) {
    prune();observation={worker:{...info},workerHash,at:now()};
    for(const record of records.values()) {
      if(!same(record.workerHash,workerHash)||!sameWorker(record.worker,info))continue;
      const value=refresh(record);
      if(!value)continue;
      if(record.plan?.state==='checking_options')checkOptions(record,value);
      else if(record.plan?.state==='active')advance(record,value);
      const pending=record.pending;
      if(!pending||pending.claimed||!pending.command)continue;
      const command=structuredClone(pending.command);
      if(!normalizePhoneCommand(command,now()))continue;
      if(pending.effect&&!queueFor().phoneEffect(record.binding,record.jobId,record.workerHash,record.worker,
          record.id,pending.commandId,'reserve')) {
        if(pending.kind==='text')pending.command.action.text='';
        record.pending=null;record.uncertain=true;record.frame=null;record.reason='phone_outcome_unknown';
        continue;
      }
      pending.claimed=true;
      // After delivery retain only command metadata. A failed/late completion
      // becomes unknown rather than handing the same input to the PC again.
      if(pending.command.action.kind==='text')pending.command.action.text='';
      pending.command=null;
      return {status:'command',command};
    }
    return {status:'idle'};
  }
  function complete(msg,workerHash) {
    const record=live(msg.channelId),pending=record?.pending;
    if(!record||!same(record.workerHash,workerHash)||!sameWorker(record.worker,msg.worker)||
        !pending||!pending.claimed||pending.commandId!==msg.commandId||pending.expiresAt<=now())
      return {status:'command_unavailable',commandId:msg.commandId};
    const result=normalizePhoneResult(msg.result);
    if(!result)return {status:'command_unavailable',commandId:msg.commandId};
    if(result.status==='released'&&pending.kind!=='release'||result.status==='frame'&&pending.kind==='release')
      return {status:'command_unavailable',commandId:msg.commandId};
    const active=context(record);
    if(!active){record.frame=null;record.pending=null;return {status:'command_unavailable',commandId:msg.commandId};}
    if(pending.effect && result.status!=='outcome_unknown' && result.reason!=='phone_outcome_unknown' &&
        !queueFor().phoneEffect(record.binding,record.jobId,record.workerHash,record.worker,
          record.id,pending.commandId,'resolve')) {
      record.pending=null;record.frame=null;record.uncertain=true;record.reason='phone_outcome_unknown';
      return {status:'command_unavailable',commandId:msg.commandId};
    }
    record.pending=null;
    if(result.status==='frame') {
      if(result.frame.capturedAt>now()+30000||result.frame.capturedAt<now()-30000){record.reason='phone_stale_frame';record.frame=null;}
      else {record.frame=result.frame;record.reason=null;}
    } else {
      record.frame=null;record.reason=result.reason??null;
      if(result.status==='outcome_unknown'||result.reason==='phone_outcome_unknown')record.uncertain=true;
      if(result.status==='released'&&pending.followup) {
        const follow=pending.followup;
        const queued=queueTask(record,follow.task,follow.eventId,{returnAfter:follow.returnAfter});
        if(queued.status!=='queued')record.reason=queued.reason??'phone_session_changed';
      }
    }
    return {status:'accepted',commandId:msg.commandId};
  }
  const send=(res,code,data)=>{if(!res.destroyed&&!res.writableEnded)res.writeHead(code,{
    'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff',
    'referrer-policy':'no-referrer'}).end(JSON.stringify(data));return true;};
  async function worker(req,res) {
    if(req.url!==PHONE_WORKER_PATH)return false;
    const auth=req.headers.authorization,initial=current();
    if(!initial||typeof auth!=='string'||!/^Bearer [A-Za-z0-9_-]{32,256}$/u.test(auth)||!same(hash(auth.slice(7)),initial.workerHash))
      return send(res,401,{status:'worker_unauthorized'});
    if(req.method!=='POST'||Object.hasOwn(req.headers,'origin')||Object.hasOwn(req.headers,'cookie')||req.headers['content-encoding']||
       req.headers['content-type']?.split(';')[0].trim()!=='application/json')return send(res,400,{status:'invalid_phone_request'});
    const chunks=[];let size=0;
    const timer=setTimeout(()=>req.destroy(),15000);timer.unref();
    try {
      for await(const chunk of req){size+=chunk.length;if(size>PHONE_MAX_BODY)return send(res,413,{status:'invalid_phone_request'});chunks.push(chunk);}
      const msg=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))),reg=current();
      if(!reg||!same(reg.workerHash,initial.workerHash)||!matchesRegistration(msg?.worker,reg))return send(res,403,{status:'worker_identity_mismatch'});
      if(msg.protocol!==PHONE_PROTOCOL)return send(res,400,{status:'invalid_phone_request'});
      if(msg.operation==='poll'&&exact(msg,['operation','protocol','worker']))return send(res,200,poll(msg.worker,reg.workerHash));
      if(msg.operation==='complete'&&exact(msg,['operation','protocol','worker','commandId','channelId','result'])&&
        phoneEventId(msg.commandId)&&phoneId(msg.channelId))return send(res,200,complete(msg,reg.workerHash));
      return send(res,400,{status:'invalid_phone_request'});
    }catch{return send(res,400,{status:'invalid_phone_request'});}
    finally{clearTimeout(timer);for(const chunk of chunks)chunk.fill(0);}
  }
  return {create,summary,describe,view,act,worker,receiver,close(){if(closed)return;closed=true;for(const record of records.values())forget(record);records.clear();observation=null;secret.fill(0);}};
}
