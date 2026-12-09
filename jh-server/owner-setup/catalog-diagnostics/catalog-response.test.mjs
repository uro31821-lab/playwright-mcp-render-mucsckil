/** Offline contract checks: real SDK over loopback, never a provider or phone. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter, errorMonitor} from 'node:events';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {z} from 'zod';
import {catalogSummary56, installCatalogResponse56, mirrorCatalogSecurity56} from './catalog-response.mjs';
import {patchCatalogResponse56, reverseCatalogResponse56} from './catalog-composition.mjs';

const schemes = [{type: 'oauth2', scopes: ['jh.secure']}];
const sha = data => createHash('sha256').update(data).digest('hex');
const clone = value => JSON.parse(JSON.stringify(value));
const responseMessage = (id = 7) => ({jsonrpc: '2.0', id, result: {tools: [{
  name: 'fixture_status', title: '기존 도구', description: 'existing description',
  inputSchema: {type: 'object', properties: {query: {type: 'string', maxLength: 2200}}, required: ['query']},
  outputSchema: {type: 'object', properties: {ok: {type: 'boolean'}}},
  annotations: {readOnlyHint: true, destructiveHint: false},
  execution: {taskSupport: 'forbidden'}, _meta: {securitySchemes: schemes, existing: {version: 1}}
}], _meta: {existing: 'result metadata'}}});

class ResponseFixture extends EventEmitter {
  statusCode = 200;
  format = 'application/json; charset=utf-8';
  calls = [];
  getHeader(name) {return name === 'content-type' ? this.format : undefined;}
  write(...args) {this.calls.push({method: 'write', receiver: this, args}); return false;}
  end(...args) {this.calls.push({method: 'end', receiver: this, args}); this.emit('finish'); return this;}
}
const stubTransport = () => ({send(message, options) {return {receiver: this, message, options};}});

test('the missing-field mirror preserves every SDK field, explicit schemes and unrelated messages', () => {
  const source = responseMessage(), before = clone(source);
  const result = mirrorCatalogSecurity56(source, 7);
  assert.deepEqual(source, before, 'the SDK response object must not be mutated');
  assert.notEqual(result, source);
  const expected = clone(source); expected.result.tools[0].securitySchemes = schemes;
  assert.deepEqual(result, expected);
  assert.equal(result.result.tools[0].inputSchema, source.result.tools[0].inputSchema);
  assert.equal(result.result.tools[0].execution, source.result.tools[0].execution);
  assert.equal(result.result._meta, source.result._meta);
  assert.equal(mirrorCatalogSecurity56(result, 7), result, 'already mirrored must retain identity');
  const explicit = responseMessage(); explicit.result.tools[0].securitySchemes = [{type: 'noauth'}];
  assert.equal(mirrorCatalogSecurity56(explicit, 7), explicit, 'explicit conflict must not be silently rewritten');
  assert.equal(catalogSummary56(explicit, 7).conflictingSchemeCount, 1);
  for (const message of [source, {jsonrpc: '2.0', id: 7, result: {content: []}},
    {jsonrpc: '2.0', method: 'notifications/tools/list_changed'}, [source]]) {
    assert.equal(mirrorCatalogSecurity56(message, 'unrelated-id'), message);
  }
});

test('diagnostics default OFF changes only Transport.send and preserves return, this and errors', () => {
  for (const value of [undefined, '0', 'true', 'yes']) {
    const response = new ResponseFixture(), write = response.write, end = response.end;
    const transport = stubTransport(), options = {relatedRequestId: 'fixture'};
    assert.equal(installCatalogResponse56(transport, response, 7, {env: {JH_CATALOG_DIAGNOSTICS: value},
      emit() {assert.fail('OFF must not emit');}}), null);
    assert.equal(response.write, write); assert.equal(response.end, end);
    assert.deepEqual(response.eventNames(), []);
    const sent = transport.send(responseMessage(), options);
    assert.equal(sent.receiver, transport); assert.equal(sent.options, options);
    assert.deepEqual(sent.message.result.tools[0].securitySchemes, schemes);
    assert.throws(() => installCatalogResponse56(transport, response, 7), /CATALOG_TRANSPORT_INSTALL_INVALID/);
  }
  const sentinel = new Error('private error must remain private');
  const throwing = {send() {throw sentinel;}};
  installCatalogResponse56(throwing, new ResponseFixture(), 7, {env: {}});
  assert.throws(() => throwing.send(responseMessage()), error => error === sentinel);
  const promise = Promise.resolve('same promise'), asyncTransport = {send() {return promise;}};
  installCatalogResponse56(asyncTransport, new ResponseFixture(), 7, {env: {}});
  assert.equal(asyncTransport.send(responseMessage()), promise);
});

test('split write/end observation preserves encoding, callbacks, backpressure, receiver and raw bytes', () => {
  const response = new ResponseFixture(), records = [];
  installCatalogResponse56(stubTransport(), response, 7, {env: {JH_CATALOG_DIAGNOSTICS: '1'},
    runtimeUrl: import.meta.url, emit: record => records.push(record)});
  const body = Buffer.from(JSON.stringify(mirrorCatalogSecurity56(responseMessage(), 7)));
  const first = body.subarray(0, 25).toString('latin1');
  const second = body.subarray(25, body.length - 10);
  const third = new Uint8Array(body.subarray(body.length - 10));
  const a = () => {}, b = () => {}, c = () => {};
  assert.equal(response.write(first, 'latin1', a), false);
  assert.equal(response.write(second, b), false);
  assert.equal(response.end(third, c), response);
  response.emit('close');
  assert.equal(records.length, 1, 'finish and close must not duplicate the same record');
  assert.deepEqual(response.calls.map(call => call.args), [[first, 'latin1', a], [second, b], [third, c]]);
  assert(response.calls.every(call => call.receiver === response));
  const record = records[0];
  assert.equal(record.event, 'local_http_finish');
  assert.equal(record.captureState, 'complete_catalog_json');
  assert.equal(record.wireBytes, body.length); assert.equal(record.wireSha256, sha(body));
  assert.equal(record.catalog.toolCount, 1); assert.equal(record.catalog.mirroredSchemeCount, 1);
  assert.equal(record.peerReceiptVerified, false); assert.equal(record.hostCatalogStorageVerified, false);
  assert.match(record.runtimeSha256, /^[a-f0-9]{64}$/);
  assert.equal(record.nodeVersion, process.versions.node);
  assert.match(record.sdkVersion, /^\d+\.\d+\.\d+/); assert.match(record.zodVersion, /^\d+\.\d+\.\d+/);
  assert.deepEqual(second, body.subarray(25, body.length - 10), 'the observer must not zero caller buffers');
});

test('empty end callback overload and inner write are neither dropped nor counted twice', () => {
  const response = new ResponseFixture(), records = [], callback = () => {};
  response.end = function(chunk, encoding, done) {
    this.write(chunk, encoding); this.emit('finish'); return this;
  };
  installCatalogResponse56(stubTransport(), response, 7, {env: {JH_CATALOG_DIAGNOSTICS: '1'}, emit: r => records.push(r)});
  const body = JSON.stringify(responseMessage());
  assert.equal(response.end(body, 'utf8', callback), response);
  assert.equal(records[0].wireBytes, Buffer.byteLength(body));
  const empty = new ResponseFixture(), emptyRecords = [];
  installCatalogResponse56(stubTransport(), empty, 7, {env: {JH_CATALOG_DIAGNOSTICS: '1'}, emit: r => emptyRecords.push(r)});
  empty.end(callback);
  assert.equal(empty.calls[0].args[0], callback);
  assert.equal(emptyRecords[0].wireBytes, 0);
});

test('diagnostic records contain only bounded metadata, never raw catalog/request/error contents', () => {
  const response = new ResponseFixture(), records = [];
  const sentinel = 'PRIVATE_QUESTION_AUTH_COOKIE_QUERY_SENTINEL';
  installCatalogResponse56(stubTransport(), response, sentinel, {env: {
    JH_CATALOG_DIAGNOSTICS: '1', RENDER_GIT_COMMIT: sentinel,
    RENDER_SERVICE_ID: sentinel, RENDER_DEPLOY_ID: sentinel, OTHER_SECRET: sentinel
  }, emit: record => records.push(record)});
  const message = responseMessage(sentinel); message.result.tools[0].description = sentinel;
  response.end(JSON.stringify(message));
  assert(!JSON.stringify(records).includes(sentinel));
  assert.equal(records[0].sourceSha, null); assert.equal(records[0].serviceId, null);
  assert.equal(records[0].deploymentId, null);
  assert.equal(records[0].catalog.toolCount, 1);
  const changedId = {...message, id: 8};
  assert.equal(catalogSummary56(message, sentinel).definitionSha256,
    catalogSummary56(changedId, 8).definitionSha256, 'correlation id must not change the definition hash');
});

test('partial, unsupported and oversized responses are classified without changing HTTP or error behavior', () => {
  for (const scenario of ['close', 'sse', 'invalid', 'limit', 'error']) {
    const response = new ResponseFixture(), records = [];
    installCatalogResponse56(stubTransport(), response, 7, {env: {JH_CATALOG_DIAGNOSTICS: '1'}, emit: r => records.push(r)});
    if (scenario === 'close') {response.write('{'); response.emit('close');}
    if (scenario === 'sse') {response.format = 'text/event-stream'; response.end('data: {}\n\n');}
    if (scenario === 'invalid') response.end('{');
    if (scenario === 'limit') response.end(Buffer.alloc(1024 * 1024 + 1, 32));
    if (scenario === 'error') {
      const original = new Error('PRIVATE_FAILURE_TEXT');
      assert.equal(response.listenerCount('error'), 0, 'the observer must not install a swallowing error listener');
      assert.equal(response.listenerCount(errorMonitor), 1);
      assert.throws(() => response.emit('error', original), error => error === original);
      assert(!JSON.stringify(records).includes(original.message));
    }
    assert.equal(records.length, 1);
    assert.equal(records[0].catalog, null);
    assert.equal(records[0].captureState,
      {close: 'incomplete', sse: 'format_not_parsed', invalid: 'invalid_json', limit: 'capture_limit', error: 'incomplete'}[scenario]);
    assert.equal(records[0].peerReceiptVerified, false);
  }
  const response = new ResponseFixture(), records = [], original = new Error('ORIGINAL_WRITE_ERROR');
  response.write = () => {throw original;};
  installCatalogResponse56(stubTransport(), response, 7, {env: {JH_CATALOG_DIAGNOSTICS: '1'}, emit: r => records.push(r)});
  assert.throws(() => response.write('a'), error => error === original);
  response.emit('close');
  assert.equal(records[0].captureState, 'write_error');
  const loggerFailure = new ResponseFixture();
  installCatalogResponse56(stubTransport(), loggerFailure, 7, {env: {JH_CATALOG_DIAGNOSTICS: '1'}, emit() {throw Error('logger failed');}});
  assert.doesNotThrow(() => loggerFailure.end('{}'));
});

test('composition reverses byte for byte and refuses an altered security baseline', () => {
  const source = readFileSync(new URL('../server-integration/server.mjs', import.meta.url), 'utf8');
  const framed = source.replace('    if(isToolsList56){\n', '    if(isToolsList56){\n      installCatalogFraming(res);\n');
  for (const parent of [source, framed, framed.replace('const server=createMcp();', 'const server=createMcp(req);')]) {
    const candidate = patchCatalogResponse56(parent);
    assert.equal(reverseCatalogResponse56(candidate), parent);
    assert(!candidate.includes('const originalEnd56=res.end.bind(res);'));
    assert(candidate.includes('installCatalogResponse56(transport,res,parsedBody.id'));
    assert.throws(() => patchCatalogResponse56(candidate), /CATALOG_COMPOSITION_ANCHOR_CHANGED/);
    assert.throws(() => reverseCatalogResponse56(candidate.replace('runtimeUrl:import.meta.url', 'runtimeUrl:null')),
      /CATALOG_COMPOSITION_REVERSE_ANCHOR_CHANGED/);
  }
  assert.throws(() => patchCatalogResponse56(source.replace('const originalEnd56=res.end.bind(res);', 'changed();')),
    /CATALOG_COMPOSITION_ANCHOR_CHANGED/);
});

test('real SDK JSON over loopback preserves all SDK fields and emits matching final-byte metadata', async t => {
  const records = [], beforeSend = [], writes = [], active = new Set();
  let calls = 0;
  const listener = createServer(async (req, res) => {
    try {
      const chunks = []; for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const server = new McpServer({name: 'catalog-offline-test', version: '0.0.1'});
      server.registerTool('fixture_status', {title: '기존 도구', description: 'existing description',
        inputSchema: {query: z.string().max(2200).optional()}, annotations: {readOnlyHint: true, destructiveHint: false},
        securitySchemes: schemes, _meta: {securitySchemes: schemes, existing: 'preserve me'}},
      () => {calls++; return {content: [{type: 'text', text: 'local only'}]};});
      const transport = new StreamableHTTPServerTransport({sessionIdGenerator: undefined, enableJsonResponse: true});
      active.add(server);
      // Record at the real node HTTP boundary; no simulated SDK serializer.
      const originalWrite = res.write, originalEnd = res.end;
      res.write = function(...args) {writes.push({method: 'write', bytes: args[0]?.length || 0}); return originalWrite.apply(this, args);};
      res.end = function(...args) {writes.push({method: 'end', bytes: args[0]?.length || 0}); return originalEnd.apply(this, args);};
      installCatalogResponse56(transport, res, body.id, {env: {JH_CATALOG_DIAGNOSTICS: '1'}, emit: r => records.push(r)});
      const mirroredSend = transport.send;
      transport.send = function(message, options) {beforeSend.push(clone(message)); return mirroredSend.call(this, message, options);};
      res.on('close', () => {void server.close(); active.delete(server);});
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (error) {res.destroy(error);}
  });
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  t.after(async () => {for (const server of active) await server.close(); await new Promise(resolve => listener.close(resolve));});
  const url = 'http://127.0.0.1:' + listener.address().port + '/mcp';
  const response = await fetch(url, {method: 'POST', headers: {'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2024-11-05'},
  body: JSON.stringify({jsonrpc: '2.0', id: 7, method: 'tools/list', params: {}})});
  assert.equal(response.status, 200);
  const raw = Buffer.from(await response.arrayBuffer()), result = JSON.parse(raw.toString('utf8'));
  assert.equal(calls, 0, 'catalog inspection must not execute a tool');
  assert.deepEqual(result.result.tools[0].securitySchemes, schemes);
  assert.deepEqual(result.result.tools[0]._meta, {securitySchemes: schemes, existing: 'preserve me'});
  const original = beforeSend.find(message => message.id === 7);
  assert.deepEqual(result, mirrorCatalogSecurity56(original, 7), 'only the absent security field may change; all SDK fields survive');
  assert.equal(records.length, 1);
  assert(records[0].catalog, JSON.stringify({records, writes}));
  assert.equal(records[0].catalog.toolCount, 1); assert.equal(records[0].catalog.mirroredSchemeCount, 1);
  assert.equal(records[0].wireBytes, raw.length); assert.equal(records[0].wireSha256, sha(raw));
  assert.equal(records[0].captureState, 'complete_catalog_json');
  assert(writes.some(write => write.bytes > 0), 'real SDK must have reached the node HTTP boundary');
});
