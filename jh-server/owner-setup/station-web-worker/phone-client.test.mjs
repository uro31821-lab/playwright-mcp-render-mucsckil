import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {ADAPTER} from '../station-checkout/contract.mjs';
import {MAX_FRAME_BYTES, PHONE_MAX_BODY, normalizePhoneResult} from '../station-web/phone-contract.mjs';
import {PHONE_IDLE_MS, PHONE_ACTIVE_MS, PHONE_RESPONSE_BYTES, phoneTransport, runPhoneOne, createPhoneClient} from './phone-client.mjs';

const worker = () => ({workerId: randomUUID(), hostname: 'SYNTHETIC-PHONE-PC', adapter: ADAPTER});
const now = 1900000000000;
const command = (action = {kind: 'frame'}) => ({protocol: 1, commandId: randomUUID(), channelId: 'a'.repeat(64),
  sessionId: randomUUID(), revision: 3, profileBinding: {reviewRevision: 'synthetic-v1', profileDigest: 'b'.repeat(64)},
  mode: 'authentication', expiresAt: now + 20000, channelExpiresAt: now + 60000, action});
const frame = () => ({status: 'frame', frame: {frameId: 'c'.repeat(64), mimeType: 'image/jpeg',
  data: Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64'), width: 640, height: 480, capturedAt: now}});
const accepted = body => ({status: 'accepted', commandId: body.commandId});
const json = value => new Response(JSON.stringify(value), {headers: {'content-type': 'application/json'}});

test('a phone command uses the checkout identity and one normalized completion without exposing its frame to the loop', async () => {
  const identity = worker(), input = command(), events = [], result = frame();
  const done = await runPhoneOne({worker: identity, clock: () => now,
    post: async (body, options) => {
      events.push(body.operation); assert.deepEqual(body.worker, identity); assert.equal(body.protocol, 1);
      assert.ok(Object.hasOwn(options, 'signal'));
      if (body.operation === 'poll') return {status: 'command', command: input};
      assert.deepEqual(body, {operation: 'complete', protocol: 1, worker: identity,
        commandId: input.commandId, channelId: input.channelId, result});
      return accepted(body);
    }, human: async (value, {signal}) => {
      events.push('human'); assert.deepEqual(value, input); assert.equal(signal.aborted, false); return result;
    }});
  assert.deepEqual(events, ['poll', 'human', 'complete']);
  assert.deepEqual(done, {status: 'accepted'}); assert.equal(JSON.stringify(done).includes(result.frame.data), false);
});

test('strict malformed, expired or unrelated poll envelopes never dispatch an input or completion', async () => {
  const input = command({kind: 'text', frameId: 'c'.repeat(64), text: 'PRIVATE_TYPED_VALUE'});
  const bad = [{status: 'idle', command: input}, {status: 'command', command: input, extra: true},
    {status: 'command', command: {...input, protocol: 2}},
    {status: 'command', command: {...input, expiresAt: now}},
    {status: 'command', command: {...input, profileBinding: {reviewRevision: 'synthetic-v1'}}},
    {status: 'command', command: {...input, action: {...input.action, selector: '#unreviewed'}}},
    {status: 'command', command: {...input, mode: 'model'}}];
  for (const reply of bad) {
    let posts = 0;
    const result = await runPhoneOne({worker: worker(), clock: () => now,
      post: async body => {posts++; assert.equal(body.operation, 'poll'); return reply;},
      human: async () => assert.fail('invalid phone command must never reach the browser')});
    assert.deepEqual(result, {status: 'unavailable', reason: 'phone_unavailable'}); assert.equal(posts, 1);
  }
});

test('cancellation delivered with a poll response prevents input and completion', async () => {
  const stop = new AbortController(); let posts = 0;
  const result = await runPhoneOne({worker: worker(), clock: () => now, signal: stop.signal,
    post: async () => {posts++; stop.abort(); return {status: 'command', command: command()};},
    human: async () => assert.fail('cancelled input must not execute')});
  assert.deepEqual(result, {status: 'stopped'}); assert.equal(posts, 1);
});

test('unverified frames, expired effects and arbitrary browser errors complete as unknown without private details', async () => {
  for (const mode of ['malformed', 'expired', 'error']) {
    let time = now, receipt;
    const input = command();
    const result = await runPhoneOne({worker: worker(), clock: () => time,
      post: async body => {
        if (body.operation === 'poll') return {status: 'command', command: input};
        receipt = body; return accepted(body);
      }, human: async () => {
        if (mode === 'error') throw Error('PASSWORD=PRIVATE_TYPED_VALUE');
        if (mode === 'expired') {time = input.expiresAt; return frame();}
        return {...frame(), cookies: ['PRIVATE_TYPED_VALUE']};
      }});
    assert.equal(result.status, 'accepted');
    assert.deepEqual(receipt.result, {status: 'outcome_unknown', reason: 'phone_outcome_unknown'});
    assert.equal(JSON.stringify(receipt).includes('PRIVATE_TYPED_VALUE'), false);
  }
});

test('lost or unrelated completion acknowledgement never retries the input or completion request', async () => {
  for (const mode of ['lost', 'id', 'fields', 'status']) {
    let effects = 0, completions = 0;
    const result = await runPhoneOne({worker: worker(), clock: () => now,
      post: async body => {
        if (body.operation === 'poll') return {status: 'command', command: command()};
        completions++;
        if (mode === 'lost') throw Error('response lost PRIVATE_TYPED_VALUE');
        if (mode === 'id') return {...accepted(body), commandId: randomUUID()};
        if (mode === 'fields') return {...accepted(body), frame: frame().frame};
        return {...accepted(body), status: 'retry'};
      }, human: async () => {effects++; return frame();}});
    assert.deepEqual(result, {status: 'outcome_unknown', reason: 'phone_outcome_unknown'});
    assert.equal(effects, 1); assert.equal(completions, 1);
  }
});

test('after acknowledgement loss the loop polls anew and relies on the browser command reservation instead of replaying a frame', async () => {
  const stop = new AbortController(), input = command({kind: 'text', frameId: 'c'.repeat(64), text: 'PRIVATE_TYPED_VALUE'});
  const reserved = new Set(), operations = [], completions = [], waits = []; let effects = 0;
  const client = createPhoneClient({worker: worker(), clock: () => now,
    post: async body => {
      operations.push(body.operation);
      if (body.operation === 'poll') return {status: 'command', command: input};
      completions.push(body.result);
      if (completions.length === 1) throw Error('acknowledgement lost');
      stop.abort(); return accepted(body);
    }, human: async value => {
      // The real browser owns the durable marker; this boundary fixture models
      // its refusal when the server assigns the same command again.
      if (reserved.has(value.commandId)) return {status: 'unavailable', reason: 'phone_action_already_used'};
      reserved.add(value.commandId); effects++; return frame();
    }, delay: async ms => {waits.push(ms);}});
  await client.start({signal: stop.signal}); await client.close();
  assert.deepEqual(operations, ['poll', 'complete', 'poll', 'complete']);
  assert.deepEqual(waits, [PHONE_ACTIVE_MS]); assert.equal(effects, 1);
  assert.deepEqual(completions[1], {status: 'unavailable', reason: 'phone_action_already_used'});
});

test('the phone loop waits for completion before polling again and uses its separate idle interval', async () => {
  const stop = new AbortController(), pending = Promise.withResolvers(), entered = Promise.withResolvers();
  let polls = 0, effects = 0; const waits = [];
  const client = createPhoneClient({worker: worker(), clock: () => now,
    post: async body => {
      if (body.operation === 'poll') {
        polls++;
        if (polls === 1) return {status: 'command', command: command()};
        return {status: 'idle'};
      }
      entered.resolve(); await pending.promise; return accepted(body);
    }, human: async () => {effects++; return frame();},
    delay: async ms => {waits.push(ms); if (waits.length === 2) stop.abort();}});
  const running = client.start({signal: stop.signal});
  await entered.promise; assert.equal(polls, 1); assert.equal(effects, 1);
  pending.resolve(); await running; await client.close();
  assert.deepEqual(waits, [PHONE_ACTIVE_MS, PHONE_IDLE_MS]); assert.equal(polls, 2);
});

test('close aborts and awaits in-flight human handling, sends no cancelled completion and cannot restart', async () => {
  const entered = Promise.withResolvers(), aborted = Promise.withResolvers(), finish = Promise.withResolvers();
  let posts = 0, finished = false;
  const client = createPhoneClient({worker: worker(), clock: () => now,
    post: async body => {posts++; assert.equal(body.operation, 'poll'); return {status: 'command', command: command()};},
    human: async (_value, {signal}) => {
      entered.resolve(); signal.addEventListener('abort', () => aborted.resolve(), {once: true});
      await finish.promise; finished = true; return frame();
    }});
  const running = client.start(); assert.equal(client.start(), running);
  await entered.promise;
  let closed = false; const closing = client.close().then(() => {closed = true;});
  await aborted.promise; assert.equal(closed, false); assert.equal(finished, false);
  finish.resolve(); await closing; await running;
  assert.equal(finished, true); assert.equal(posts, 1);
  assert.deepEqual(await client.start(), {status: 'stopped'});
});

test('phone transport uses only its fixed endpoint and accepts the maximum bounded JPEG completion', async () => {
  const image = Buffer.alloc(MAX_FRAME_BYTES); image[0] = 0xff; image[1] = 0xd8; image[image.length - 2] = 0xff; image[image.length - 1] = 0xd9;
  const result = frame(); result.frame.data = image.toString('base64'); assert.ok(normalizePhoneResult(result));
  const input = command(), payload = {operation: 'complete', protocol: 1, worker: worker(), commandId: input.commandId, channelId: input.channelId, result};
  const settings = {stationOrigin: 'https://station.example.test'}, token = 'S'.repeat(43); let requestBytes;
  const post = phoneTransport(settings, token, async (url, options) => {
    assert.equal(url, settings.stationOrigin + '/station/phone/worker'); assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error'); assert.equal(options.credentials, 'omit'); assert.equal(options.headers.Authorization, 'Bearer ' + token);
    assert(options.body.length > 1024 * 1024); assert(options.body.length < PHONE_MAX_BODY);
    assert.deepEqual(JSON.parse(options.body.toString()), payload); requestBytes = options.body;
    return json(accepted(payload));
  });
  assert.deepEqual(await post(payload), accepted(payload));
  assert.equal(requestBytes.every(byte => byte === 0), true, 'temporary request bytes are cleared after transmission');
  let calls = 0;
  await assert.rejects(phoneTransport(settings, token, async () => {calls++;})({text: 'x'.repeat(PHONE_MAX_BODY)}), /^Error: phone_unavailable$/);
  assert.equal(calls, 0);
});

test('legacy rejection, redirects, oversized replies and remote errors stay phone-only safe failures', async () => {
  const settings = {stationOrigin: 'https://station.example.test'}, token = 'S'.repeat(43), payload = {operation: 'poll', protocol: 1, worker: worker()};
  const responses = [401, 403, 404, 500].map(status => () => new Response('PRIVATE_SERVER_DETAIL', {status}));
  responses.push(() => new Response('', {status: 302, headers: {location: 'https://other.example/'}}),
    () => new Response('PRIVATE_SERVER_DETAIL', {headers: {'content-type': 'text/html'}}),
    () => new Response('x'.repeat(PHONE_RESPONSE_BYTES + 1), {headers: {'content-type': 'application/json'}}),
    () => new Response('{PRIVATE_SERVER_DETAIL', {headers: {'content-type': 'application/json'}}),
    () => {throw Error('PRIVATE_SERVER_DETAIL');});
  for (const response of responses)
    await assert.rejects(phoneTransport(settings, token, async () => response())(payload), /^Error: phone_unavailable$/);
  for (const stationOrigin of ['http://station.example.test', 'https://station.example.test/path', 'https://station.example.test:8443'])
    assert.throws(() => phoneTransport({stationOrigin}, token), /^Error: phone_unavailable$/);
  const stop = new AbortController(); stop.abort(); let calls = 0;
  await assert.rejects(phoneTransport(settings, token, async () => {calls++;})(payload, {signal: stop.signal}), /^Error: phone_unavailable$/);
  assert.equal(calls, 0);
});
