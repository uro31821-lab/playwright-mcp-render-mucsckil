import {setTimeout as pause} from 'node:timers/promises';
import {plainObject} from '../station-web/contract.mjs';
import {PHONE_COMMAND_MS, PHONE_MAX_BODY, safePhoneReason} from '../station-web/phone-contract.mjs';
import {PUBLIC_PHONE_PROTOCOL, PUBLIC_PHONE_WORKER_PATH, publicPhoneWorker,
  normalizePublicPhoneOffer, normalizePublicPhoneCommand, normalizePublicPhoneResult} from '../station-web/public-phone-contract.mjs';

const exact = (value, keys) => plainObject(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value,key));
const unavailable = (reason = 'phone_unavailable') => ({status:'unavailable',reason});
const unknown = () => ({status:'outcome_unknown',reason:'phone_outcome_unknown'});
const stopped = () => ({status:'stopped'});
const sameWorker = (left,right) => !!publicPhoneWorker(left) && !!publicPhoneWorker(right) &&
  left.workerId === right.workerId && left.hostname === right.hostname && left.adapter === right.adapter;

async function responseJson(response) {
  const reader = response.body?.getReader();
  if (!reader) throw Error('phone_unavailable');
  const chunks = []; let bytes, size = 0;
  try {
    for (;;) {
      const {done,value} = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > 32 * 1024) {await reader.cancel(); throw Error('phone_unavailable');}
      chunks.push(Buffer.from(value));
    }
    bytes = Buffer.concat(chunks); return JSON.parse(bytes.toString('utf8'));
  } finally {reader.releaseLock(); bytes?.fill(0); for (const chunk of chunks) chunk.fill(0);}
}

// The enrolled receiver credential is reused. There is no new enrollment,
// outbox, input log, redirect or public frame transport. Only non-sensitive
// Resume/Cancel receipts may be re-confirmed within their original handoff.
export function publicPhoneTransport(settings, token, http = fetch) {
  let origin;
  try {origin = new URL(settings.stationOrigin);} catch {throw Error('phone_unavailable');}
  if (origin.protocol !== 'https:' || origin.origin !== settings.stationOrigin || origin.port || origin.username || origin.password ||
      typeof token !== 'string' || !token || typeof http !== 'function') throw Error('phone_unavailable');
  return async (payload,{signal} = {}) => {
    let bytes, response;
    try {
      if (signal?.aborted) throw Error('phone_cancelled');
      bytes = Buffer.from(JSON.stringify(payload));
      if (bytes.length > PHONE_MAX_BODY) throw Error('phone_unavailable');
      response = await http(origin.origin + PUBLIC_PHONE_WORKER_PATH,{method:'POST',redirect:'error',credentials:'omit',
        headers:{'Content-Type':'application/json',Authorization:'Bearer ' + token},body:bytes,
        signal:signal ? AbortSignal.any([signal,AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000)});
      if (!response.ok || response.redirected || response.headers.get('content-type')?.split(';')[0] !== 'application/json') {
        await response.body?.cancel(); throw Error('phone_unavailable');
      }
      return await responseJson(response);
    } catch {throw Error('phone_unavailable');}
    finally {bytes?.fill(0);}
  };
}

export function createPublicPhoneClient({worker,post,clock = Date.now,delay = pause}) {
  const identity = publicPhoneWorker(worker);
  if (!identity || typeof post !== 'function' || typeof clock !== 'function' || typeof delay !== 'function') throw Error('phone_unavailable');
  const sessions = new Map(), controller = new AbortController();
  let running, closed = false;
  const now = () => {const at = clock(); if (!Number.isSafeInteger(at) || at < 0) throw Error('phone_unavailable'); return at;};
  const active = entry => !closed && !!entry && sessions.get(entry.offer.sessionId) === entry && entry.ready &&
    !entry.signal?.aborted && now() < entry.offer.expiresAt;
  const prune = () => {for (const [id,entry] of sessions) if (entry.offer.expiresAt <= now() || entry.signal?.aborted) {
    entry.receipt = null; sessions.delete(id);
  }};
  async function confirm(entry,{signal} = {}) {
    const receipt = entry.receipt;
    if (closed || signal?.aborted) return stopped();
    if (!receipt || !active(entry)) {entry.receipt = null;return unavailable('phone_session_changed');}
    if (receipt.sending) return receipt.sending;
    const sending = (async () => {
      try {
        const combined = AbortSignal.any([controller.signal,AbortSignal.timeout(Math.max(1,entry.offer.expiresAt-now())),
          ...(signal ? [signal] : []),...(entry.signal ? [entry.signal] : [])]);
        const ack = await post(receipt.payload,{signal:combined});
        if (!exact(ack,['status','commandId']) || ack.commandId !== receipt.payload.commandId ||
            !['accepted','command_unavailable'].includes(ack.status)) return unknown();
        if (entry.receipt === receipt) entry.receipt = null;
        // A replayed ACK confirms this existing command; it never invokes the
        // browser callback, extends the lease or creates another search.
        if (ack.status === 'accepted' && active(entry) && !entry.closing && !combined.aborted)
          await entry.onAccepted?.(receipt.payload.result);
        return {status:ack.status};
      } catch {return signal?.aborted || closed ? stopped() : unknown();}
    })();
    receipt.sending = sending;
    try {return await sending;} finally {if (receipt.sending === sending) receipt.sending = null;}
  }
  async function one({signal} = {}) {
    if (closed || signal?.aborted) return stopped();
    let reply, command, result, entry, finished;
    try {
      prune();
      for (const saved of sessions.values()) if (saved.receipt && !saved.closing) return confirm(saved,{signal});
      if ([...sessions.values()].some(saved => saved.inFlight)) return unavailable('phone_busy');
      reply = await post({operation:'poll',protocol:PUBLIC_PHONE_PROTOCOL,worker:identity},{signal});
    }
    catch {return signal?.aborted ? stopped() : unavailable();}
    if (signal?.aborted) return stopped();
    if (exact(reply,['status']) && reply.status === 'idle') return {status:'idle'};
    if (!exact(reply,['status','command']) || reply.status !== 'command') return unavailable();
    try {command = normalizePublicPhoneCommand(reply.command,now());} catch {return unavailable();}
    if (!command) return unavailable();
    entry = sessions.get(command.sessionId);
    const offer = entry?.offer;
    if (!entry || !entry.ready || entry.closing || entry.signal?.aborted || offer.jobId !== command.jobId || offer.taskDigest !== command.taskDigest ||
        command.revision !== 1 || command.channelExpiresAt > offer.expiresAt || command.expiresAt > offer.expiresAt) {
      result = unavailable('phone_session_changed');
    } else {
      entry.inFlight = new Promise(resolve => {finished = resolve;});
      const deadline = AbortSignal.timeout(Math.max(1,Math.min(PHONE_COMMAND_MS,command.expiresAt-now())));
      const combined = AbortSignal.any([deadline,controller.signal,...(signal ? [signal] : []),...(entry.signal ? [entry.signal] : [])]);
      try {
        if (combined.aborted) result = unavailable('phone_command_expired');
        else result = normalizePublicPhoneResult(await entry.human(command,{signal:combined}));
        if (!result || combined.aborted || now() >= command.expiresAt) result = unknown();
      } catch (error) {result = {status:'outcome_unknown',reason:safePhoneReason(error)};}
    }
    try {
      if (signal?.aborted || closed) return stopped();
      const payload = {operation:'complete',protocol:PUBLIC_PHONE_PROTOCOL,worker:identity,
        commandId:command.commandId,channelId:command.channelId,result};
      if (entry && (command.action.kind === 'resume' && result.status === 'resumed' ||
          command.action.kind === 'cancel' && result.status === 'cancelled')) {
        // No action text, frame bytes or fresh command is retained for retry.
        entry.receipt = {payload,sending:null};
        return await confirm(entry,{signal});
      }
      const ack = await post(payload,{signal});
      if (!exact(ack,['status','commandId']) || ack.commandId !== command.commandId ||
          !['accepted','command_unavailable'].includes(ack.status)) return unknown();
      // A lost private completion does not authorize search continuation. Only
      // an acknowledged explicit resume opens the read-only result path.
      if (ack.status === 'accepted' && entry && sessions.get(command.sessionId) === entry &&
          !entry.signal?.aborted && now() < entry.offer.expiresAt) await entry.onAccepted?.(result);
      return {status:ack.status};
    } catch {return signal?.aborted ? stopped() : unknown();}
    finally {if (finished) {entry.inFlight = null;finished();}reply = command = result = entry = undefined;}
  }
  return {
    async offer({job,sessionId,expiresAt},human,{signal,onAccepted} = {}) {
      if (closed || signal?.aborted || !sameWorker(job?.worker,identity) || typeof human !== 'function' ||
          onAccepted != null && typeof onAccepted !== 'function') throw Error('phone_unavailable');
      const offer = normalizePublicPhoneOffer({jobId:job.jobId,lease:job.lease,taskDigest:job.taskDigest,sessionId,expiresAt},now());
      if (!offer || !Number.isSafeInteger(job.expiresAt) || offer.expiresAt > job.expiresAt - 5000) throw Error('phone_input_rejected');
      prune();
      if (sessions.size || sessions.has(sessionId)) throw Error('phone_busy');
      const entry = {offer,human,signal,onAccepted,ready:false,receipt:null,inFlight:null,closing:false}; sessions.set(sessionId,entry);
      try {
        const ack = await post({operation:'offer',protocol:PUBLIC_PHONE_PROTOCOL,worker:identity,...offer},{signal});
        if (!exact(ack,['status','jobId','sessionId','expiresAt']) || ack.status !== 'offered' || ack.jobId !== offer.jobId ||
            ack.sessionId !== offer.sessionId || ack.expiresAt !== offer.expiresAt || signal?.aborted || now() >= offer.expiresAt)
          throw Error('phone_unavailable');
        entry.ready = true;
      } catch {sessions.delete(sessionId); throw Error('phone_unavailable');}
      let finished = false;
      return {async close() {
        if (finished) return; finished = true;
        entry.closing = true;
        // Cancel can close the page while its private completion is in flight.
        // Settle that existing command before revoking the callback. A single
        // last receipt confirmation cannot repeat the browser close or input.
        await entry.inFlight;
        if (entry.receipt?.payload.result.status === 'cancelled') await confirm(entry,{signal});
        entry.receipt = null;
        if (sessions.get(sessionId) === entry) sessions.delete(sessionId);
        // Close is a single best-effort revocation, never a fresh offer/replay.
        try {await post({operation:'close',protocol:PUBLIC_PHONE_PROTOCOL,worker:identity,jobId:offer.jobId,
          lease:offer.lease,taskDigest:offer.taskDigest,sessionId:offer.sessionId},{signal:AbortSignal.timeout(5000)});} catch {}
      }};
    },
    one,
    start({signal} = {}) {
      if (closed) return Promise.resolve(stopped());
      if (running) return running;
      const combined = signal ? AbortSignal.any([signal,controller.signal]) : controller.signal;
      running = (async () => {
        try {
          while (!combined.aborted) {
            const result = await one({signal:combined});
            if (combined.aborted || result.status === 'stopped') break;
            await delay(['idle','unavailable','command_unavailable','outcome_unknown'].includes(result.status) ? 1000 : 200,undefined,{signal:combined});
          }
        } catch {/* Phone downtime is isolated from receiver heartbeats. */}
        return stopped();
      })();
      return running;
    },
    async close() {closed = true; controller.abort(); for (const entry of sessions.values()) entry.receipt = null; sessions.clear(); await running;},
  };
}
