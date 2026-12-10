import test from 'node:test';
import assert from 'node:assert/strict';
import {Script} from 'node:vm';
import {createHash} from 'node:crypto';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {z} from 'zod';
import {syntheticSession, syntheticMetadata} from '../fixtures.mjs';
import {opsFixture} from './fixtures.mjs';
import {opsText} from './presentation.mjs';
import {createOpsOutputContract} from './output-schema.mjs';
import {registerOpsA2uiTools, opsPilotEnabled, getOpsWidgetHtml, createOpsToolHandler,
  TOOL_NAME, RESOURCE_URI, RESOURCE_MIME, PILOT_FLAG, ADAPTER_VERSION} from './bridge.mjs';

async function fixture(t, {enabled = true, session = syntheticSession, mutateResult} = {}) {
  const server = new McpServer({name: 'jh-ops-isolated-test', version: '0.1.0'}, {capabilities: {tools: {}}});
  server.registerTool('existing_read_tool', {inputSchema: {}}, () => ({content: [{type: 'text', text: 'unchanged'}]}));
  const registered = registerOpsA2uiTools({z, server, session, env: enabled ? {[PILOT_FLAG]: '1'} : {},
    register: (name, options, handler) => server.registerTool(name, {...options,
      _meta: {...options._meta, securitySchemes: [{type: 'oauth2', scopes: ['jh.secure']}]}
    }, (args, extra) => {
      const result = handler(args, extra);
      return mutateResult ? mutateResult(result) : result;
    })});
  const client = new Client({name: 'jh-ops-isolated-client', version: '0.1.0'}, {capabilities: {}});
  const [a, b] = InMemoryTransport.createLinkedPair();
  t.after(async () => {await client.close(); await server.close();});
  await server.connect(a); await client.connect(b);
  const tools = (await client.listTools()).tools;
  const call = (request = opsFixture(), meta = syntheticMetadata) =>
    client.callTool({name: TOOL_NAME, arguments: {request}, _meta: meta});
  return {server, client, registered, tools, call};
}

const failure = status => ({status, readOnly: true, writesState: false,
  dispatchesTools: false, authorizesExecution: false});

test('board defaults OFF independently of existing pilots and does not change the old catalog', async t => {
  const {client, tools, registered} = await fixture(t, {enabled: false});
  assert.equal(registered, false);
  assert.deepEqual(tools.map(tool => tool.name), ['existing_read_tool']);
  assert.equal(client.getServerCapabilities().resources, undefined);
  assert.equal((await client.callTool({name: 'existing_read_tool', arguments: {}})).content[0].text, 'unchanged');
  assert.equal(opsPilotEnabled({[PILOT_FLAG]: '0'}), false);
  assert.equal(opsPilotEnabled({JH_A2UI_REVENUE_PILOT: '1', JH_A2UI_TROPICAL_PILOT: '1'}), false);
  assert.throws(() => opsPilotEnabled({[PILOT_FLAG]: 'true'}), /A2UI_OPS_PILOT_FLAG_INVALID/);
});

test('SDK publishes a concrete source contract and neutral code-only resource', async t => {
  const {tools, client} = await fixture(t);
  assert.deepEqual(tools.map(tool => tool.name), ['existing_read_tool', TOOL_NAME]);
  const tool = tools[1];
  assert.equal(tool._meta.ui.resourceUri, RESOURCE_URI);
  assert.equal(tool._meta['openai/outputTemplate'], RESOURCE_URI);
  assert.deepEqual(tool._meta.ui.visibility, ['model']);
  assert.equal(tool._meta['openai/widgetAccessible'], false);
  assert.deepEqual(tool.annotations, {readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true});
  assert.deepEqual(tool._meta.securitySchemes, [{type: 'oauth2', scopes: ['jh.secure']}]);
  assert.equal(tool.outputSchema.type, 'object');
  assert.equal(tool.outputSchema.additionalProperties, false);
  assert.equal(typeof client.getToolOutputValidator(TOOL_NAME), 'function');
  const schemaText = JSON.stringify(tool.inputSchema);
  for (const field of ['view', 'card', 'statusLabel', 'conditionRevision', 'storeRevision', 'recordedAt',
    'observedAt', 'externalResultsCheckedAt', 'resultNotice', 'nextStepUsable'])
    assert.ok(schemaText.includes('"' + field + '"'), 'Concrete input field missing: ' + field);
  const resources = (await client.listResources()).resources;
  assert.deepEqual(resources.map(resource => resource.uri), [RESOURCE_URI]);
  const content = (await client.readResource({uri: RESOURCE_URI})).contents[0];
  assert.equal(content.uri, RESOURCE_URI);
  assert.equal(content.mimeType, RESOURCE_MIME);
  assert.equal(content._meta.ui.prefersBorder, false);
  assert.deepEqual(content._meta.ui.csp, {connectDomains: [], resourceDomains: []});
  assert.deepEqual(content._meta['openai/widgetCSP'], {connect_domains: [], resource_domains: []});
  assert.equal(content.text, getOpsWidgetHtml());
  assert.doesNotMatch(content.text, /JH_A2UI_(?:SCRIPT|STYLE)/);
  assert.doesNotMatch(content.text, /<script[^>]+src\s*=/i);
  assert.doesNotMatch(content.text, /id="jh-a2ui-root"/);
  for (const secret of Object.values(syntheticMetadata)) assert.ok(!content.text.includes(secret));
  const code = content.text.match(/<script type="module">([\s\S]*)<\/script>/)?.[1];
  assert.ok(code);
  assert.doesNotMatch(code, /^\s*(?:import\s|export\s)|\bimport\s*\(/m);
  new Script(code);
});

test('authenticated SDK calls preserve management cards and never dispatch or save', async t => {
  const {call} = await fixture(t);
  const request = opsFixture(), before = structuredClone(request);
  const result = await call(request);
  assert.notEqual(result.isError, true, JSON.stringify(result));
  const payload = result.structuredContent;
  assert.equal(payload.status, 'ready');
  for (const [key, value] of Object.entries(failure('ready'))) assert.equal(payload[key], value);
  assert.equal(result.content[0].text, opsText(payload.model));
  assert.match(result.content[0].text, /^🏴‍☠️ 비서관리비서:/);
  assert.match(payload.contextBinding, /^[a-f0-9]{64}$/);
  for (const row of payload.model.tasks) {
    const original = request.view.tasks.find(task => task.id === row.id);
    assert.deepEqual(row.card, original.card);
    assert.equal(row.status, original.status);
    assert.equal(row.updatedAt, original.updatedAt);
  }
  assert.deepEqual(request, before);
  const changed = await call(request, {...syntheticMetadata, 'openai/session': 'synthetic-board-second-chat'});
  assert.equal(changed.structuredContent.status, 'ready');
  assert.notEqual(changed.structuredContent.contextBinding, payload.contextBinding);
  assert.notEqual(changed.structuredContent.model.taskId, payload.model.taskId);
  for (const secret of Object.values(syntheticMetadata)) assert.ok(!JSON.stringify(result).includes(secret));
});

test('authorization and current chat are required even for an otherwise valid display', async t => {
  const untrusted = await fixture(t, {session: () => null});
  const denied = await untrusted.call();
  assert.equal(denied.isError, true);
  assert.deepEqual(denied.structuredContent, failure('owner_authorization_required'));
  const trusted = await fixture(t);
  const noChat = await trusted.call(opsFixture(), {});
  assert.equal(noChat.isError, true);
  assert.deepEqual(noChat.structuredContent, failure('chat_session_required'));
  assert.match(noChat.content[0].text, /^🏴‍☠️ 비서관리비서:/);
});

test('unknown selection and contradictory source bindings produce typed errors, not empty or completed views', async t => {
  const {call} = await fixture(t);
  const missing = await call({...opsFixture(), selectedTaskId: 'not-in-existing-view'});
  assert.equal(missing.isError, true);
  assert.equal(missing.structuredContent.authorizesExecution, false);
  assert.equal(missing.structuredContent.model, undefined);
  const mismatch = opsFixture(); mismatch.source.storeRevision++;
  const invalid = await call(mismatch);
  assert.equal(invalid.isError, true);
  assert.equal(invalid.structuredContent.model, undefined);
  assert.equal(invalid.structuredContent.readOnly, true);
});

test('ready validation requires the complete matching result, and the actual client rejects malformed output', async t => {
  const {call} = await fixture(t);
  const payload = (await call()).structuredContent;
  const output = createOpsOutputContract(z, {adapterVersion: ADAPTER_VERSION});
  assert.doesNotThrow(() => output.validateReady(payload));
  const incomplete = structuredClone(payload); delete incomplete.model;
  assert.throws(() => output.validateReady(incomplete));
  const wrong = structuredClone(payload); wrong.provenance.sourceRevision += '-changed';
  assert.throws(() => output.validateReady(wrong));
  const unsafe = structuredClone(payload); unsafe.authorizesExecution = true;
  assert.throws(() => output.validateReady(unsafe));
  const malformed = await fixture(t, {mutateResult: result => {
    if (result.structuredContent?.status === 'ready') result.structuredContent.model.schema = 'unknown-model';
    return result;
  }});
  const rejected = await malformed.call();
  assert.equal(rejected.isError, true);
  assert.match(rejected.content[0].text, /Output validation error/);
});

test('문자 전송에서도 원자료 거부 단계와 허용된 오류 분류를 확인한다', async t => {
  const {call} = await fixture(t);
  const cases = [
    [request => {request.selectedTaskId = 'private-selection-sentinel';}, 'A2UI_OPS_SELECTION_INVALID'],
    [request => {request.selectedTaskId = null;}, 'A2UI_OPS_SELECTION_INVALID'],
    [request => {request.source.storeRevision++;}, 'A2UI_OPS_SOURCE_BINDING_MISMATCH']
  ];
  for (const [change, code] of cases) {
    const request = opsFixture();
    change(request);
    const before = structuredClone(request);
    const result = await call(request);
    assert.equal(result.isError, true);
    assert.deepEqual(result.structuredContent, failure(code));
    assert.match(result.content[0].text, /확인 단계: 원자료·업무 상태 대조/);
    assert.ok(result.content[0].text.includes('오류 분류: ' + code));
    assert.doesNotMatch(result.content[0].text, /private-selection-sentinel/);
    assert.deepEqual(request, before);
  }
});

test('최종 검증 오류의 비공개 내용은 문자 진단에 노출하지 않는다', () => {
  const handler = createOpsToolHandler({session: syntheticSession, validateReady() {
    throw Object.assign(new Error('synthetic-private-error-sentinel'), {
      code: 'A2UI_OPS_PRIVATE_TEST_SENTINEL'
    });
  }});
  const request = opsFixture(), before = structuredClone(request);
  const result = handler({request}, {_meta: syntheticMetadata});
  assert.equal(result.isError, true);
  assert.deepEqual(result.structuredContent, failure('A2UI_OPS_PRIVATE_TEST_SENTINEL'));
  assert.match(result.content[0].text, /확인 단계: 최종 응답 검증/);
  assert.match(result.content[0].text, /오류 분류: invalid_ops_request/);
  assert.doesNotMatch(result.content[0].text, /synthetic-private-error-sentinel|PRIVATE_TEST_SENTINEL/);
  assert.deepEqual(request, before);
  const denied = createOpsToolHandler({session: () => null})({request}, {_meta: syntheticMetadata});
  assert.deepEqual(denied.structuredContent, failure('owner_authorization_required'));
  assert.doesNotMatch(denied.content[0].text, /확인 단계:|오류 분류:/);
});

test('완료 업무의 빈 다음 단계는 유지하고 문자 변형은 거부한다', async t => {
  const {call} = await fixture(t);
  const request = opsFixture();
  const row = request.view.tasks.find(task => task.status === 'completed');
  assert.equal(row.nextStep, null);
  assert.equal(row.card.nextStep, null);
  request.selectedTaskId = row.id;
  const good = await call(request);
  assert.equal(good.structuredContent.status, 'ready');
  assert.equal(good.structuredContent.model.tasks.find(task => task.id === row.id).card.nextStep, null);
  for (const side of ['source', 'card']) {
    const altered = structuredClone(request);
    const target = altered.view.tasks.find(task => task.id === row.id);
    if (side === 'source') target.nextStep = 'null';
    else target.card.nextStep = 'null';
    const before = structuredClone(altered);
    const result = await call(altered);
    assert.equal(result.isError, true);
    assert.deepEqual(result.structuredContent, failure('A2UI_OPS_CARD_MISMATCH'));
    assert.match(result.content[0].text, /불일치 항목: 다음 단계/);
    const expected = side === 'source'
      ? '원자료 형식: 널을 뜻하는 문자 / 카드 형식: 값 없음'
      : '원자료 형식: 값 없음 / 카드 형식: 널을 뜻하는 문자';
    assert.ok(result.content[0].text.includes(expected));
    assert.deepEqual(altered, before);
  }
});

test('업무카드 불일치 항목만 분류하고 실제 문자열은 공개하지 않는다', async t => {
  const {call} = await fixture(t);
  for (const [field, label] of [
    ['title', '제목'], ['currentStep', '현재 단계'], ['statusLabel', '업무 상태'], ['owner', '담당 비서']
  ]) {
    const request = opsFixture();
    request.view.tasks[0].card[field] = 'synthetic-private-card-value';
    const result = await call(request);
    assert.equal(result.isError, true);
    assert.deepEqual(result.structuredContent, failure('A2UI_OPS_CARD_MISMATCH'));
    assert.ok(result.content[0].text.includes('불일치 항목: ' + label));
    assert.doesNotMatch(result.content[0].text, /synthetic-private-card-value/);
  }
});

test('출력 단계에서 만들어진 임의의 카드 오류 상세는 노출하지 않는다', () => {
  const handler = createOpsToolHandler({session: syntheticSession, validateReady() {
    throw Object.assign(new Error('synthetic-private-error'), {
      code: 'A2UI_OPS_CARD_MISMATCH',
      cardMismatch: {field: 'nextStep', cardKind: 'null_text', sourceKind: 'absent'}
    });
  }});
  const result = handler({request: opsFixture()}, {_meta: syntheticMetadata});
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /확인 단계: 최종 응답 검증/);
  assert.doesNotMatch(result.content[0].text, /불일치 항목:|원자료 형식:|synthetic-private-error/);
});

const compactEnvelope = request => {
  const json = JSON.stringify(request);
  return {json,sha256:createHash('sha256').update(json,'utf8').digest('hex')};
};

test('원본 JSON 전달은 긴 한국어 현재 단계와 빈 다음 단계를 정확히 보존한다', async t => {
  const {client,call,tools} = await fixture(t);
  const request = opsFixture();
  const row = request.view.tasks.find(task=>task.status==='completed');
  row.currentStep = row.card.currentStep = '가상 검증 단계 · 한글 / 구두점: (시험); '.repeat(45) + '\\t끝';
  request.selectedTaskId = row.id;
  const before = structuredClone(request);
  const direct = await call(request);
  const packed = await client.callTool({name:TOOL_NAME,
    arguments:{requestEnvelope:compactEnvelope(request)},_meta:syntheticMetadata});
  assert.equal(direct.structuredContent.status,'ready');
  assert.equal(packed.structuredContent.status,'ready');
  assert.deepEqual(packed.structuredContent.model,direct.structuredContent.model);
  assert.equal(packed.structuredContent.contextBinding,direct.structuredContent.contextBinding);
  assert.equal(packed.structuredContent.model.tasks.find(task=>task.id===row.id).card.currentStep,row.currentStep);
  assert.equal(packed.structuredContent.model.tasks.find(task=>task.id===row.id).card.nextStep,null);
  assert.deepEqual(request,before);
  assert.ok(JSON.stringify(tools[1].inputSchema).includes('"requestEnvelope"'));
});

test('전달 중 변경된 JSON, 모호한 JSON, 이중 입력은 읽기 전용 실패로 끝난다', async t => {
  const {client} = await fixture(t);
  const request=opsFixture(), envelope=compactEnvelope(request);
  const digest=json=>createHash('sha256').update(json,'utf8').digest('hex');
  const tampered=envelope.json.replace('가상 작업','변형된 작업');
  assert.notEqual(tampered,envelope.json);
  const duplicate='{"view":null,' + envelope.json.slice(1);
  const malformed='{"private-test":';
  const cases=[
    [{requestEnvelope:{json:tampered,sha256:envelope.sha256}},'A2UI_OPS_ENVELOPE_DIGEST_MISMATCH'],
    [{requestEnvelope:{json:duplicate,sha256:digest(duplicate)}},'A2UI_OPS_ENVELOPE_INVALID'],
    [{requestEnvelope:{json:malformed,sha256:digest(malformed)}},'A2UI_OPS_ENVELOPE_INVALID'],
    [{request,requestEnvelope:envelope},'invalid_ops_request'],
    [{},'invalid_ops_request']
  ];
  for (const [args,code] of cases) {
    const result=await client.callTool({name:TOOL_NAME,arguments:args,_meta:syntheticMetadata});
    assert.equal(result.isError,true,JSON.stringify(result));
    assert.deepEqual(result.structuredContent,failure(code));
    assert.match(result.content[0].text,/확인 단계: 요청 형식 확인/);
    assert.doesNotMatch(result.content[0].text,/private-test|변형된 작업/);
  }
});

test('정확한 해시가 원자료 불일치나 원장 형태의 입력을 통과시키지 않는다', async t => {
  const {client} = await fixture(t);
  const request=opsFixture();
  request.view.tasks[0].card.currentStep='synthetic-private-mismatch';
  for (const [input,code] of [[request,'A2UI_OPS_CARD_MISMATCH'],
      [{schema:'jh.assistant-tasks.v1',tasks:{}},'A2UI_OPS_REQUEST_INVALID']]) {
    const result=await client.callTool({name:TOOL_NAME,arguments:{requestEnvelope:compactEnvelope(input)},_meta:syntheticMetadata});
    assert.equal(result.isError,true);
    assert.deepEqual(result.structuredContent,failure(code));
    assert.doesNotMatch(result.content[0].text,/synthetic-private-mismatch/);
  }
});

test('원본 JSON 전달에도 동일한 인증과 대화 확인이 필요하다', async t => {
  const {client} = await fixture(t,{session:()=>null});
  const envelope=compactEnvelope(opsFixture());
  const denied=await client.callTool({name:TOOL_NAME,arguments:{requestEnvelope:envelope},_meta:syntheticMetadata});
  assert.deepEqual(denied.structuredContent,failure('owner_authorization_required'));
  assert.equal(denied.isError,true);
  const trusted=await fixture(t);
  const noChat=await trusted.client.callTool({name:TOOL_NAME,arguments:{requestEnvelope:envelope},_meta:{}});
  assert.deepEqual(noChat.structuredContent,failure('chat_session_required'));
  assert.equal(noChat.isError,true);
});
