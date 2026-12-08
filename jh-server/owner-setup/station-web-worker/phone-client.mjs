import {setTimeout as pause} from 'node:timers/promises';
import {plainObject, workerInfo} from '../station-checkout/contract.mjs';
import {PHONE_PROTOCOL, PHONE_WORKER_PATH, PHONE_COMMAND_MS, PHONE_MAX_BODY,
  normalizePhoneCommand, normalizePhoneResult, safePhoneReason} from '../station-web/phone-contract.mjs';

export const PHONE_IDLE_MS = 1000;
export const PHONE_ACTIVE_MS = 200;
export const PHONE_RESPONSE_BYTES = 32 * 1024;
const exact = (value, names) => plainObject(value) && Object.keys(value).length === names.length &&
  names.every(name => Object.hasOwn(value, name));
const unavailable = () => ({status: 'unavailable', reason: 'phone_unavailable'});
const unknown = () => ({status: 'outcome_unknown', reason: 'phone_outcome_unknown'});
const stopped = () => ({status: 'stopped'});

async function responseJson(response) {
  const reader = response.body?.getReader();
  if (!reader) throw Error('phone_unavailable');
  const chunks = []; let size = 0, bytes;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > PHONE_RESPONSE_BYTES) {await reader.cancel(); throw Error('phone_unavailable');}
      chunks.push(Buffer.from(value));
    }
    bytes = Buffer.concat(chunks);
    return JSON.parse(bytes.toString('utf8'));
  } finally {
    reader.releaseLock(); bytes?.fill(0);
    for (const chunk of chunks) chunk.fill(0);
  }
}

// This transport has no outbox, logging hook, redirect or retry. Frames travel
// only in the one completion request; typed input travels only in a poll reply.
export function phoneTransport(settings, token, http = fetch) {
  let origin;
  try {origin = new URL(settings.stationOrigin);} catch {throw Error('phone_unavailable');}
  if (origin.protocol !== 'https:' || origin.origin !== settings.stationOrigin || origin.port ||
      origin.username || origin.password || typeof token !== 'string' || !token || typeof http !== 'function')
    throw Error('phone_unavailable');
  const endpoint = origin.origin + PHONE_WORKER_PATH;
  return async (payload, {signal} = {}) => {
    let bytes, response;
    try {
      if (signal?.aborted) throw Error('phone_cancelled');
      bytes = Buffer.from(JSON.stringify(payload));
      if (bytes.length > PHONE_MAX_BODY) throw Error('phone_unavailable');
      response = await http(endpoint, {method: 'POST', redirect: 'error', credentials: 'omit',
        headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + token}, body: bytes,
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000)});
      if (!response.ok || response.redirected || response.headers.get('content-type')?.split(';')[0] !== 'application/json') {
        await response.body?.cancel(); throw Error('phone_unavailable');
      }
      return await responseJson(response);
    } catch {
      // A legacy server's 401/404 or any remote error is phone-only downtime.
      // Neither its body nor exception text can enter receiver diagnostics.
      throw Error('phone_unavailable');
    } finally {bytes?.fill(0);}
  };
}

export async function runPhoneOne({worker, post, human, signal, clock = Date.now}) {
  const identity = workerInfo(worker);
  if (!identity || typeof post !== 'function' || typeof human !== 'function') return unavailable();
  if (signal?.aborted) return stopped();
  let reply;
  try {reply = await post({operation: 'poll', protocol: PHONE_PROTOCOL, worker: identity}, {signal});}
  catch {return signal?.aborted ? stopped() : unavailable();}
  if (signal?.aborted) return stopped();
  if (exact(reply, ['status']) && reply.status === 'idle') return {status: 'idle'};
  if (!exact(reply, ['status', 'command']) || reply.status !== 'command') return unavailable();
  let command;
  try {command = normalizePhoneCommand(reply.command, clock());} catch {return unavailable();}
  if (!command) return unavailable();
  const deadline = AbortSignal.timeout(Math.max(1, Math.min(PHONE_COMMAND_MS, command.expiresAt - clock())));
  const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
  let result;
  try {
    if (combined.aborted || clock() >= command.expiresAt) result = {status: 'unavailable', reason: 'phone_command_expired'};
    else {
      // The browser reserves commandId durably before an input effect. A newly
      // polled duplicate therefore cannot repeat an input after process loss.
      result = normalizePhoneResult(await human(command, {signal: combined}));
      if (!result || combined.aborted || clock() >= command.expiresAt) result = unknown();
    }
  } catch (error) {
    const reason = safePhoneReason(error);
    result = {status: 'outcome_unknown', reason: reason === 'phone_unavailable' ? 'phone_outcome_unknown' : reason};
  }
  if (signal?.aborted) return stopped();
  try {
    // Exactly one completion attempt. An uncertain response is never retained
    // or replayed; the next iteration obtains a fresh server poll response.
    const ack = await post({operation: 'complete', protocol: PHONE_PROTOCOL, worker: identity,
      commandId: command.commandId, channelId: command.channelId, result}, {signal});
    if (!exact(ack, ['status', 'commandId']) || ack.commandId !== command.commandId ||
        !['accepted', 'command_unavailable'].includes(ack.status)) return unknown();
    return {status: ack.status};
  } catch {return signal?.aborted ? stopped() : unknown();}
  finally {result = undefined; reply = undefined; command = undefined;}
}

// An independent serial loop keeps public/checkout heartbeats and claims moving.
// Only enum-only results escape a cycle; no screen or input reaches main's log.
export function createPhoneClient({worker, post, human, clock = Date.now, delay = pause}) {
  const identity = workerInfo(worker);
  if (!identity || typeof post !== 'function' || typeof human !== 'function' ||
      typeof clock !== 'function' || typeof delay !== 'function') throw Error('phone_unavailable');
  const controller = new AbortController(); let running, closed = false;
  return {
    start({signal} = {}) {
      if (closed) return Promise.resolve(stopped());
      if (running) return running;
      const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
      running = (async () => {
        try {
          while (!combined.aborted) {
            const result = await runPhoneOne({worker: identity, post, human, clock, signal: combined});
            if (combined.aborted || result.status === 'stopped') break;
            const idle = ['idle', 'unavailable', 'command_unavailable'].includes(result.status);
            await delay(idle ? PHONE_IDLE_MS : PHONE_ACTIVE_MS, undefined, {signal: combined});
          }
        } catch {/* A phone loop failure never disables the existing receiver. */}
        return stopped();
      })();
      return running;
    },
    async close() {closed = true; controller.abort(); await running;},
  };
}
