import {observeStage} from '../ordinary-peer/producer-events.mjs';
import {createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {PHONE_COMMAND_MS,PHONE_READY_MS,PHONE_MAX_BODY,phoneId,phoneEventId} from './phone-contract.mjs';
import {PUBLIC_PHONE_PROTOCOL,PUBLIC_PHONE_PATH,PUBLIC_PHONE_WORKER_PATH,publicPhoneWorker,
  normalizePublicPhoneOffer,normalizePublicPhoneAction,normalizePublicPhoneCommand,normalizePublicPhoneResult} from './public-phone-contract.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const exact = (value,required) => value && Object.getPrototypeOf(value) === Object.prototype &&
  Object.keys(value).length === required.length && required.every(key => Object.hasOwn(value,key));
const same = (a,b) => typeof a === 'string' && typeof b === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) &&
  timingSafeEqual(Buffer.from(a),Buffer.from(b));
const sameWorker = (a,b) => !!publicPhoneWorker(a) && !!publicPhoneWorker(b) &&
  ['workerId','hostname','adapter'].every(key => a[key] === b[key]);
const unavailable = (reason='phone_unavailable') => ({status:'unavailable',reason});

/** Private Google challenge continuation for the already claimed public job.
 * Original task, lease, deadline and receipt remain in the existing queue.
 * Frames/input are memory-only, never model results or durable job payloads. */
export function createPublicStationPhone({config,queueFor,registration,clock=Date.now}) {
  const records = new Map(), channels = new Map(), secret = randomBytes(32);
  let observation=null, closed=false, lastTime=0;
  function forget(record) {
    if (record.pending?.command?.action?.kind === 'text') record.pending.command.action.text='';
    record.pending=null; record.frame=null; record.requests.clear(); record.receipts.clear();
    record.offer.lease=''; record.binding=null;
    if (record.channelId) channels.delete(record.channelId);
  }
  function now() {
    const at=clock();
    if (!Number.isSafeInteger(at) || at < 0 || at < lastTime) {
      for (const record of records.values()) forget(record);
      records.clear(); observation=null; throw Error('phone_unavailable');
    }
    lastTime=at; return at;
  }
  const current = () => {try {
    const value=registration();
    return value && phoneId(value.workerHash) && value.hostname ? value : null;
  } catch {return null;}};
  const matchesRegistration = (info,reg) => !!publicPhoneWorker(info) && !!reg && info.hostname === reg.hostname &&
    (reg.workerId == null || (info.workerId === reg.workerId && info.adapter === reg.adapter));
  const registered = record => {const reg=current();return !!reg && same(reg.workerHash,record.workerHash) && matchesRegistration(record.worker,reg);};
  const context = (record,binding=record.binding) => queueFor().publicPhoneContext?.(record.offer,record.workerHash,record.worker,binding);
  function prune() {
    const at=now();
    for (const [id,record] of records) if (record.offer.expiresAt <= at || !registered(record)) {
      forget(record); records.delete(id);
    }
  }
  function live(id) {if (closed || !phoneId(id)) return null;prune();return channels.get(id) ?? null;}
  function receiver() {
    const reg=current(),at=now();
    return !closed && observation && reg && same(reg.workerHash,observation.workerHash) &&
      matchesRegistration(observation.worker,reg) && at >= observation.at && at-observation.at < PHONE_READY_MS
      ? {status:'ready',observedAt:observation.at,worker:{...observation.worker}}
      : {status:'receiver_update_required'};
  }
  function expirePending(record) {
    if (record.pending && record.pending.expiresAt <= now()) {
      const effect=record.pending.effect;
      if (record.pending.command?.action?.kind === 'text') record.pending.command.action.text='';
      record.pending=null;record.frame=null;
      record.reason=effect?'phone_outcome_unknown':'phone_command_expired';
      if (effect) record.uncertain=true;
    }
  }
  function offer(raw,workerHash,worker) {
    if (closed) return unavailable();
    prune();
    const normalized=normalizePublicPhoneOffer(raw,now()),reg=current();
    if (!normalized || !reg || !same(reg.workerHash,workerHash) || !matchesRegistration(worker,reg)) return unavailable();
    const attested=queueFor().publicPhoneContext?.(normalized,workerHash,worker);
    if (!attested || normalized.expiresAt > attested.expiresAt-5000) return unavailable('phone_session_changed');
    const prior=records.get(normalized.jobId);
    if (prior) return !prior.workerClosed && !prior.resumed && !prior.cancelRequested && sameWorker(prior.worker,worker) &&
      same(prior.workerHash,workerHash) && JSON.stringify(prior.offer) === JSON.stringify(normalized)
      ? {status:'offered',jobId:normalized.jobId,sessionId:normalized.sessionId,expiresAt:normalized.expiresAt}
      : unavailable('phone_session_changed');
    if (records.size >= 16) return unavailable('phone_busy');
    records.set(normalized.jobId,{offer:normalized,workerHash,worker:{...worker},binding:null,channelId:null,
      requests:new Map(),receipts:new Map(),revision:1,pending:null,frame:null,reason:null,
      resumed:false,cancelRequested:false,cancelConfirmed:false,workerClosed:false,uncertain:false});
    observation={worker:{...worker},workerHash,at:now()};
    return {status:'offered',jobId:normalized.jobId,sessionId:normalized.sessionId,expiresAt:normalized.expiresAt};
  }
  function create(binding,jobId) {
    if (closed || typeof binding !== 'string' || !phoneEventId(jobId)) return unavailable();
    prune();
    const record=records.get(jobId);
    if (!record || !context(record,binding) || record.resumed || record.cancelRequested || record.workerClosed)
      return unavailable('phone_session_changed');
    if (receiver().status !== 'ready') return unavailable('phone_receiver_update_required');
    if (record.binding != null && record.binding !== binding) return unavailable();
    if (!record.channelId) {
      record.binding=binding;record.channelId=randomBytes(32).toString('hex');channels.set(record.channelId,record);
    }
    return {status:'phone_link_ready',kind:'public_web',channelId:record.channelId,jobId,
      phoneUrl:config.serverOrigin+PUBLIC_PHONE_PATH+'?id='+record.channelId,
      expiresAt:record.offer.expiresAt,ownerSignInRequired:true};
  }
  function describe(id) {const record=live(id);return record?{id,expiresAt:record.offer.expiresAt}:null;}
  function view(id) {
    const record=live(id);if (!record) return {status:'expired',reason:'phone_expired'};
    expirePending(record);
    const job=queueFor().status(record.binding,record.offer.jobId);
    const active=job.status === 'claimed' && context(record);
    const terminal=job.status !== 'claimed';
    if (!active && !terminal) {record.frame=null;return unavailable('phone_session_changed');}
    if (job.taskDigest !== record.offer.taskDigest) {record.frame=null;return unavailable('phone_session_changed');}
    let status=job.status === 'completed' ? 'returned' : record.cancelConfirmed ? 'closed' :
      job.status === 'outcome_unknown' || record.uncertain ? 'outcome_unknown' : terminal ? 'closed' :
      record.workerClosed && !record.resumed ? 'unavailable' : record.cancelRequested ? 'working' :
      record.pending || record.resumed ? 'working' : receiver().status !== 'ready' ? 'worker_unavailable' : 'needs_user';
    if (status !== 'needs_user') record.frame=null;
    return {status,kind:'public_web',channelId:id,expiresAt:record.offer.expiresAt,revision:record.revision,
      job:{jobId:record.offer.jobId,status:job.status},
      ...(record.pending?{pending:{status:record.pending.claimed?'claimed':'queued',commandId:record.pending.commandId}}:{}),
      ...(record.frame?{frame:record.frame}:{}),...(record.reason?{reason:record.reason}:{})};
  }
  function summary(binding,id) {
    const record=live(id);if (!record || record.binding !== binding) return unavailable();
    const result=view(id);
    return {status:result.status,kind:'public_web',channelId:id,jobId:record.offer.jobId,
      jobStatus:result.job?.status,expiresAt:record.offer.expiresAt,...(result.reason?{reason:result.reason}:{})};
  }
  function handoffStatus(binding,jobId) {
    if (closed) return null;prune();
    const record=records.get(jobId);
    if (!record || record.resumed || record.workerClosed || record.cancelRequested || !context(record,binding)) return null;
    return {status:'needs_user',reason:'web_challenge_required',handoff:{kind:'public_web',expiresAt:record.offer.expiresAt,
      phoneControl:receiver().status === 'ready' ? 'ready' : 'receiver_update_required'}};
  }
  async function act(id,input) {
    const record=live(id);if (!record) return unavailable('phone_expired');
    if (!exact(input,['requestId','revision','action']) || !phoneEventId(input.requestId) ||
        !Number.isSafeInteger(input.revision) || input.revision < 1) return unavailable('phone_input_rejected');
    const action=normalizePublicPhoneAction(input.action);if (!action) return unavailable('phone_input_rejected');
    const digest=createHmac('sha256',secret).update(JSON.stringify(input)).digest('hex'),old=record.requests.get(input.requestId);
    if (old) return same(old.digest,digest) ? {...old.reply} : {status:'request_conflict',reason:'phone_action_already_used'};
    expirePending(record);
    if (!context(record) || record.workerClosed || record.resumed || (record.cancelRequested && action.kind !== 'cancel'))
      return unavailable('phone_session_changed');
    if (record.requests.size >= 512) return unavailable('phone_busy');
    if (action.kind !== 'cancel' && input.revision !== record.revision) return unavailable('phone_session_changed');
    if (record.uncertain && !['frame','cancel'].includes(action.kind)) return unavailable('phone_outcome_unknown');
    if (record.pending && action.kind !== 'cancel') return {status:'busy',reason:'phone_busy'};
    if (receiver().status !== 'ready') return unavailable('phone_receiver_update_required');
    if (!['frame','resume','cancel'].includes(action.kind) && (!record.frame || action.frameId !== record.frame.frameId ||
        record.frame.capturedAt > now()+30000 || record.frame.capturedAt < now()-10000)) return unavailable('phone_stale_frame');
    if (action.kind === 'cancel') {
      if (record.cancelRequested) return {status:'accepted'};
      if (record.pending?.command?.action?.kind === 'text') record.pending.command.action.text='';
      record.pending=null;record.cancelRequested=true;
    }
    const expiresAt=Math.min(now()+PHONE_COMMAND_MS,record.offer.expiresAt);
    const command=normalizePublicPhoneCommand({protocol:PUBLIC_PHONE_PROTOCOL,kind:'public_web',commandId:input.requestId,
      channelId:id,jobId:record.offer.jobId,taskDigest:record.offer.taskDigest,sessionId:record.offer.sessionId,
      revision:record.revision,expiresAt,channelExpiresAt:record.offer.expiresAt,action},now());
    if (!command) return unavailable('phone_input_rejected');
    if (record.frame && action.frameId && action.frameId===record.frame.frameId && !['frame','resume','cancel'].includes(action.kind))
      observeStage(config.accountDigest,'phoneFrameReferenced',[record.offer.jobId,record.offer.taskDigest],[record.frame.frameId,record.frame.capturedAt]);
    record.pending={commandId:input.requestId,command,kind:action.kind,expiresAt,claimed:false,effect:action.kind !== 'frame'};
    record.frame=null;record.reason=null;
    const reply={status:'queued',commandId:input.requestId};record.requests.set(input.requestId,{digest,reply});return {...reply};
  }
  function poll(worker,workerHash) {
    prune();observation={worker:{...worker},workerHash,at:now()};
    for (const record of records.values()) {
      expirePending(record);
      if (!same(record.workerHash,workerHash) || !sameWorker(record.worker,worker) || !context(record)) continue;
      const pending=record.pending;
      if (!pending || pending.claimed || !pending.command || !normalizePublicPhoneCommand(pending.command,now())) continue;
      const command=structuredClone(pending.command);pending.claimed=true;
      if (pending.command.action.kind === 'text') pending.command.action.text='';
      pending.command=null;return {status:'command',command};
    }
    return {status:'idle'};
  }
  function complete(msg,workerHash) {
    const record=live(msg.channelId);
    if (!record || !same(record.workerHash,workerHash) || !sameWorker(record.worker,msg.worker))
      return {status:'command_unavailable',commandId:msg.commandId};
    const result=normalizePublicPhoneResult(msg.result);
    if (!result) return {status:'command_unavailable',commandId:msg.commandId};
    const receipt=hash(JSON.stringify(result)),prior=record.receipts.get(msg.commandId);
    // A historical Resume receipt is not authority to revive an ended lease
    // or a revoked callback. Re-confirm only the same still-active queue job.
    if (prior) return same(prior,receipt) && (result.status !== 'resumed' ||
      !record.workerClosed && !record.cancelRequested && !!context(record))
      ? {status:'accepted',commandId:msg.commandId} : {status:'command_unavailable',commandId:msg.commandId};
    const pending=record.pending;
    if (!pending || !pending.claimed || pending.commandId !== msg.commandId || pending.expiresAt <= now() || !context(record))
      return {status:'command_unavailable',commandId:msg.commandId};
    if ((result.status === 'resumed' && pending.kind !== 'resume') || (result.status === 'cancelled' && pending.kind !== 'cancel') ||
        (result.status === 'frame' && ['resume','cancel'].includes(pending.kind))) return {status:'command_unavailable',commandId:msg.commandId};
    record.pending=null;record.frame=null;record.reason=result.reason ?? null;
    if (result.status === 'frame') {
      if (result.frame.capturedAt > now()+30000 || result.frame.capturedAt < now()-10000) record.reason='phone_stale_frame';
      else record.frame=result.frame;
    }
    if (result.status === 'resumed') record.resumed=true;
    if (result.status === 'cancelled') {record.cancelConfirmed=true;record.workerClosed=true;}
    if (result.status === 'outcome_unknown') record.uncertain=true;
    record.receipts.set(msg.commandId,receipt);
    return {status:'accepted',commandId:msg.commandId};
  }
  function closeOffer(msg,workerHash) {
    prune();const record=records.get(msg.jobId);
    if (!record || !same(record.workerHash,workerHash) || !sameWorker(record.worker,msg.worker) ||
        record.offer.sessionId !== msg.sessionId || !same(record.offer.lease,msg.lease) || !same(record.offer.taskDigest,msg.taskDigest)) return unavailable();
    if (record.pending?.command?.action?.kind === 'text') record.pending.command.action.text='';
    // This acknowledges private callback revocation, not physical browser
    // closure. Only a cancelled command receipt may claim confirmed cancel.
    record.pending=null;record.frame=null;record.workerClosed=true;
    if (!record.resumed && !record.cancelConfirmed && !record.uncertain) record.reason='phone_session_changed';
    return {status:'closed'};
  }
  const send=(res,code,data)=>{if (!res.destroyed && !res.writableEnded) res.writeHead(code,{
    'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer'}).end(JSON.stringify(data));return true;};
  async function worker(req,res) {
    if (req.url !== PUBLIC_PHONE_WORKER_PATH) return false;
    const auth=req.headers.authorization,initial=current();
    if (!initial || typeof auth !== 'string' || !/^Bearer [A-Za-z0-9_-]{32,256}$/u.test(auth) || !same(hash(auth.slice(7)),initial.workerHash))
      return send(res,401,{status:'worker_unauthorized'});
    if (req.method !== 'POST' || Object.hasOwn(req.headers,'origin') || Object.hasOwn(req.headers,'cookie') || req.headers['content-encoding'] ||
        req.headers['content-type']?.split(';')[0].trim() !== 'application/json') return send(res,400,{status:'invalid_phone_request'});
    const chunks=[];let size=0,body;
    const timer=setTimeout(()=>req.destroy(),15000);timer.unref();
    try {
      for await (const chunk of req) {size+=chunk.length;if(size>PHONE_MAX_BODY)return send(res,413,{status:'invalid_phone_request'});chunks.push(chunk);}
      body=Buffer.concat(chunks);const msg=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(body)),reg=current();
      if (!reg || !same(reg.workerHash,initial.workerHash) || !matchesRegistration(msg?.worker,reg))
        return send(res,403,{status:'worker_identity_mismatch'});
      if (msg.protocol !== PUBLIC_PHONE_PROTOCOL) return send(res,400,{status:'invalid_phone_request'});
      if (msg.operation === 'poll' && exact(msg,['operation','protocol','worker'])) return send(res,200,poll(msg.worker,reg.workerHash));
      if (msg.operation === 'offer' && exact(msg,['operation','protocol','worker','jobId','lease','taskDigest','sessionId','expiresAt'])) {
        const {operation,protocol,worker,...raw}=msg;return send(res,200,offer(raw,reg.workerHash,worker));
      }
      if (msg.operation === 'complete' && exact(msg,['operation','protocol','worker','commandId','channelId','result']) &&
          phoneEventId(msg.commandId) && phoneId(msg.channelId)) return send(res,200,complete(msg,reg.workerHash));
      if (msg.operation === 'close' && exact(msg,['operation','protocol','worker','jobId','lease','taskDigest','sessionId'])) return send(res,200,closeOffer(msg,reg.workerHash));
      return send(res,400,{status:'invalid_phone_request'});
    } catch {return send(res,400,{status:'invalid_phone_request'});}
    finally {clearTimeout(timer);body?.fill(0);for(const chunk of chunks)chunk.fill(0);}
  }
  return {create,summary,describe,view,act,worker,receiver,handoffStatus,close(){
    if(closed)return;closed=true;for(const record of records.values())forget(record);records.clear();channels.clear();observation=null;secret.fill(0);
  }};
}
