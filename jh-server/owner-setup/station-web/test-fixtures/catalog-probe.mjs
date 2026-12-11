import assert from 'node:assert/strict';
import {randomBytes, randomUUID, createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {cert, jwt} from '../../owner-enrollment/integration-fixture.mjs';

const checksum = value => createHash('sha256').update(value).digest('hex');
export async function checkStationCatalog({base, config, catalogClient}) {
  const meta = {'openai/session': 'synthetic-station-chat', 'openai/subject': 'synthetic-station-subject'};
  const request = {requestId: 'synthetic_station_request_0001', task: {
    kind: 'search', query: 'Synthetic public airport information', provider: 'google', limit: 2
  }};
  const call = async (client, name, args, metadata = meta) => {
    const result = await client.callTool({name, arguments: args, _meta: metadata});
    assert.notEqual(result.isError, true);
    return result.structuredContent ?? JSON.parse(result.content[0].text);
  };
  const compatArguments = payload => ({actor: 'development', requester: 'assistant_management',
    purpose: 'Synthetic actual MCP compatibility verification',
    question: 'Process this explicit Station protocol request.\nJH_STATION_WEB_V1=' + JSON.stringify(payload)});
  const compat = (client, payload, metadata = meta) => call(client, 'jh_ask_peer', compatArguments(payload), metadata);
  const listed = (await catalogClient.listTools()).tools;
  assert.deepEqual(listed.filter(tool => tool.name.startsWith('jh_station_')).map(tool => tool.name).sort(),
    ['jh_station_checkout_prepare', 'jh_station_checkout_sites', 'jh_station_checkout_status', 'jh_station_checkout_worker_status', 'jh_station_original_web_receipt', 'jh_station_phone',
      'jh_station_submit_web', 'jh_station_web_phone', 'jh_station_web_status', 'jh_station_worker_status']);
  assert.equal((await call(catalogClient, 'jh_station_submit_web', request)).status, 'owner_authorization_required');
  assert.equal((await call(catalogClient, 'jh_station_web_phone', {operation: 'open', jobId: randomUUID()})).status, 'owner_authorization_required');
  assert.equal((await call(catalogClient, 'jh_station_original_web_receipt',
    {jobId: randomUUID(),expectedUrl:'https://www.google.com/'})).status,
    'owner_authorization_required');
  assert.equal((await call(catalogClient, 'jh_station_checkout_sites', {operation: 'resolve'})).status, 'owner_authorization_required');
  const peerDefinition = listed.find(tool => tool.name === 'jh_ask_peer');
  assert(peerDefinition?.description.includes('JH_STATION_WEB_V1='));
  assert(peerDefinition.description.includes('operation=notebook_health'));
  assert.equal((await compat(catalogClient,{operation:'notebook_health'})).status,'owner_authorization_required');
  assert(peerDefinition.description.includes('recentPublicReadReceipts.selection.mobileText.lines'),
    'the existing peer tool must teach mobile numbered read choices');
  assert(peerDefinition.description.includes('selectionNumber=선택번호(1~3)'));
  assert(peerDefinition.description.includes('selectionRevision=원래목록버전'));
  assert(peerDefinition.description.includes('selection_stale'));
  assert(peerDefinition.description.includes('currentMobileChoices.lines'),
    'same-chat stale receipt choices must be described in existing mobile peer tool');
  assert(peerDefinition.description.includes('mobileRecovery.lines'),
    'empty receipt recovery must be visible to existing mobile peer clients');
  assert(peerDefinition.description.includes('만료 여부를 단정하거나 새 조회를 자동 시작하지 않습니다'));
  assert(peerDefinition.description.includes('이전 번호를 자동 재선택하지 않습니다'));
  assert(peerDefinition.description.includes('새 selection.revision을 확인해야 합니다'));
  assert(peerDefinition.description.includes('mobileReadback.lines'));
  assert(peerDefinition.description.includes('실제 휴대폰 화면 표시·사용자 터치 확인은 별도 검증'),
    'tool description must not claim an unobserved physical phone acceptance');
  assert.equal(peerDefinition.annotations.openWorldHint, true);
  assert.equal((await compat(catalogClient, {operation: 'health'})).status, 'owner_authorization_required');
  assert.equal((await compat(catalogClient,{operation:'status',selectionNumber:1,
    selectionRevision:'0'.repeat(64)})).status,'owner_authorization_required');
  assert.equal((await compat(catalogClient, {operation: 'submit', ...request})).status, 'owner_authorization_required');
  for (const tool of listed.filter(tool => tool.name.startsWith('jh_station_')))
    assert(tool._meta.securitySchemes.some(scheme => scheme.type === 'oauth2'));
  const unauthenticated = await fetch(base + '/mcp?catalog=103', {method: 'POST',
    headers: {'content-type': 'application/json', accept: 'application/json, text/event-stream'},
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
      name: 'jh_ask_peer', arguments: compatArguments({operation: 'health'}), _meta: meta}})});
  // The existing transport represents a tool-call OAuth challenge as an MCP
  // error in HTTP 200, before invoking any tool handler.
  assert.equal(unauthenticated.status, 200);
  const unauthenticatedText = await unauthenticated.text();
  const unauthenticatedJson = unauthenticated.headers.get('content-type')?.startsWith('text/event-stream') ?
    unauthenticatedText.split(/\r?\n/u).find(line => line.startsWith('data: '))?.slice(6) : unauthenticatedText;
  const unauthenticatedResult = JSON.parse(unauthenticatedJson).result;
  assert.equal(unauthenticatedResult.isError, true);
  assert.equal(unauthenticatedResult.content[0].text, 'Authentication required.');
  assert(unauthenticatedResult._meta['mcp/www_authenticate'][0].includes('insufficient_scope'),
    'public catalog access never authorizes Station work');
  const readonlyAsOrdinary = await fetch(base + '/oauth/authorize?' + new URLSearchParams({
    response_type: 'code', client_id: 'https://chatgpt.com/oauth/client.json',
    redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect', scope: 'jh.secure',
    resource: config.serverOrigin + '/station/mcp', code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(randomBytes(32)).digest('base64url')
  }), {redirect: 'manual'});
  assert.equal(readonlyAsOrdinary.status, 400, 'the read-only resource cannot issue ordinary work authority');
  await readonlyAsOrdinary.body?.cancel();

  async function ownerClient() {
    const verifier = randomBytes(32).toString('base64url');
    const parameters = new URLSearchParams({response_type: 'code', client_id: 'https://chatgpt.com/oauth/client.json',
      redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect', code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), resource: config.serverOrigin + '/mcp', scope: 'jh.secure'});
    const page = await fetch(base + '/oauth/authorize?' + parameters);
    const cookie = page.headers.getSetCookie()[0]?.split(';')[0];
    const nonce = (await page.text()).match(/data-nonce="([a-f0-9]+)"/)?.[1];
    assert(cookie && nonce);
    const now = Math.floor(Date.now() / 1000);
    parameters.set('peer_proof', jwt({iss: 'https://accounts.google.com', aud: config.googleWebClientId,
      sub: config.ownerSubject, azp: config.googleWebClientId, nonce, iat: now, exp: now + 180}));
    const Google = createRequire(new URL('../../owner-enrollment/package.json', import.meta.url))('google-auth-library').OAuth2Client;
    const original = Google.prototype.getFederatedSignonCertsAsync;
    let approved;
    try {
      Google.prototype.getFederatedSignonCertsAsync = async () => ({certs: {fixture: cert}, format: 'PEM'});
      approved = await fetch(base + '/oauth/authorize', {method: 'POST', headers: {origin: config.serverOrigin, cookie},
        body: parameters, redirect: 'manual'});
    } finally {Google.prototype.getFederatedSignonCertsAsync = original;}
    assert.equal(approved.status, 302);
    const code = new URL(approved.headers.get('location')).searchParams.get('code');
    const exchanged = await fetch(base + '/oauth/token', {method: 'POST', body: new URLSearchParams({
      grant_type: 'authorization_code', client_id: parameters.get('client_id'), redirect_uri: parameters.get('redirect_uri'),
      resource: parameters.get('resource'), code_verifier: verifier, code
    })});
    assert.equal(exchanged.status, 200);
    const {access_token} = await exchanged.json();
    const client = new Client({name: 'synthetic-station-catalog-probe', version: '1'}, {capabilities: {}});
    await client.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp?catalog=103'), {
      requestInit: {headers: {authorization: 'Bearer ' + access_token}}
    }));
    return client;
  }
  const owner = await ownerClient(), other = await ownerClient();
  const token = randomBytes(32).toString('base64url');
  const info = {workerId: randomUUID(), hostname: 'SYNTHETIC-PC', adapter: 'playwright-public-web-v1'};
  const post = async value => {
    const response = await fetch(base + '/station/web/worker', {method: 'POST', headers: {
      'content-type': 'application/json', authorization: 'Bearer ' + token
    }, body: JSON.stringify(value)});
    assert.equal(response.status, 200);
    return response.json();
  };
  const setup = async value => {
    const response = await fetch(base + '/station/web/setup', {method: 'POST', headers: {
      'content-type': 'application/json', authorization: 'Bearer ' + token
    }, body: JSON.stringify(value)});
    assert.equal(response.status, 200);
    return response.json();
  };
  async function enrollThroughOwnerPage() {
    const pending = await setup({operation: 'start', worker: info});
    assert.equal(pending.status, 'pending');
    assert.deepEqual(pending.worker, info);
    const verification = new URL(pending.verificationUrl);
    assert.equal(verification.origin, config.serverOrigin);
    assert.equal(verification.pathname, '/station/web/setup/approve');
    assert.equal(verification.searchParams.get('id'), pending.requestId);
    const blocked = await fetch(base + '/station/web/worker', {method: 'POST', headers: {
      'content-type': 'application/json', authorization: 'Bearer ' + token
    }, body: JSON.stringify({operation: 'heartbeat', worker: info})});
    assert.equal(blocked.status, 401, 'pending enrollment is not a worker credential');
    await blocked.body?.cancel();
    const page = await fetch(base + verification.pathname + verification.search, {redirect: 'error'});
    assert.equal(page.status, 200, 'the exact setup route precedes the read-only Station prefix');
    const cookie = page.headers.getSetCookie().find(header => header.startsWith('__Host-jh-station-setup='))?.split(';')[0];
    const html = await page.text();
    const nonce = html.match(/data-nonce="([a-f0-9]{64})"/)?.[1];
    const csrf = html.match(/name="csrf" value="([a-f0-9]{64})"/)?.[1];
    const id = html.match(/name="id" value="([a-f0-9]{64})"/)?.[1];
    assert(cookie && nonce && csrf && id);
    assert.equal(id, pending.requestId);
    assert(html.includes(info.hostname) && html.includes(info.workerId));
    assert(html.includes('name="consent" value="connect" required'));
    const now = Math.floor(Date.now() / 1000);
    const idToken = jwt({iss: 'https://accounts.google.com', aud: config.googleWebClientId,
      sub: config.ownerSubject, azp: config.googleWebClientId, nonce, iat: now, exp: now + 180});
    const Google = createRequire(new URL('../../owner-enrollment/package.json', import.meta.url))('google-auth-library').OAuth2Client;
    const original = Google.prototype.getFederatedSignonCertsAsync;
    let approved, certificateLookups = 0;
    try {
      Google.prototype.getFederatedSignonCertsAsync = async () => {
        certificateLookups++;
        return {certs: {fixture: cert}, format: 'PEM'};
      };
      approved = await fetch(base + verification.pathname, {method: 'POST', redirect: 'manual',
        headers: {origin: config.serverOrigin, cookie},
        body: new URLSearchParams({id, csrf, idToken, consent: 'connect'})});
    } finally {Google.prototype.getFederatedSignonCertsAsync = original;}
    assert.equal(certificateLookups, 1, 'the real Google verifier checked the synthetic signed identity');
    assert.equal(approved.status, 200);
    assert((await approved.text()).includes('PC 연결 완료'));
    const registered = await setup({operation: 'poll', requestId: pending.requestId});
    assert.equal(registered.status, 'registered');
    assert.deepEqual(registered.worker, info);
    assert.equal((await setup({operation: 'start', worker: info})).status, 'registered', 'the same installation does not prompt again');
    assert.equal((await post({operation: 'heartbeat', worker: info})).status, 'ready',
      'owner-approved enrollment works before legacy environment credentials are set');
  }
  const previousHash = process.env.JH_STATION_WORKER_TOKEN_SHA256;
  const previousHost = process.env.JH_STATION_WORKER_HOSTNAME;
  try {
    const selected = await call(owner, 'jh_station_checkout_sites', {operation: 'resolve'});
    assert.equal(selected.site.id, 'samsung-kr');
    assert.equal(selected.execution.status, 'worker_not_connected');
    assert.equal((await call(owner, 'jh_ask_peer', {...compatArguments({}),
      question: 'Choose a site without dispatching browser work.\nJH_STATION_CHECKOUT_V1=' +
        JSON.stringify({operation: 'sites', request: {operation: 'resolve', category: 'travel'}})})).site.id, 'jeju-air');
    assert.equal((await call(owner, 'jh_station_worker_status', {})).status, 'worker_not_connected');
    assert.equal((await compat(owner, {operation: 'health'})).status, 'worker_not_connected');
    assert.equal((await compat(owner, {operation: 'health'}, {})).status, 'chat_session_required');
    const notebookRequest={operation:'notebook_health'};
    assert.equal((await compat(owner,notebookRequest,{})).status,'chat_session_required');
    assert.equal((await compat(owner,{...notebookRequest,jobId:randomUUID()})).status,'invalid_station_compat_request');
    assert.equal((await call(owner,'jh_ask_peer',{...compatArguments(notebookRequest),
      question:'Read-only health.\nJH_STATION_CHECKOUT_V1='+JSON.stringify(notebookRequest)})).status,
      'invalid_station_compat_request');
    const notebookHealth=await compat(owner,notebookRequest);
    const notebookDefinition=listed.find(tool=>tool.name==='jh_notebooklm_status');
    // Release #325 only after #324: exercise the real combined owner host.
    // A distinct synthetic NotebookLM worker proves that the compatibility
    // action returns the same observations without borrowing Station liveness.
    assert(notebookDefinition?.inputSchema?.properties?.operation,
      'NotebookLM preflight from #324 must be present in the combined candidate');
    const directHealth=client=>call(client,'jh_notebooklm_status',{operation:'health'});
    assert.deepEqual(notebookHealth,await directHealth(owner));
    const notebookToken=randomBytes(36).toString('base64url');
    const previousNotebookHash=process.env.JH_NOTEBOOKLM_WORKER_TOKEN_SHA256;
    try{
      delete process.env.JH_NOTEBOOKLM_WORKER_TOKEN_SHA256;
      const unconfigured=await compat(owner,notebookRequest);
      assert.equal(unconfigured.status,'worker_not_configured');
      assert.deepEqual(unconfigured,await directHealth(owner));
      process.env.JH_NOTEBOOKLM_WORKER_TOKEN_SHA256=checksum(notebookToken);
      const disconnected=await compat(owner,notebookRequest);
      assert.equal(disconnected.status,'worker_not_connected');
      assert.deepEqual(disconnected,await directHealth(owner));
      const poll=async credential=>{
        const response=await fetch(base+'/station/notebooklm/worker',{method:'POST',
          headers:{'content-type':'application/json',authorization:'Bearer '+credential},
          body:JSON.stringify({operation:'claim'})});
        return {http:response.status,...await response.json()};
      };
      assert.equal((await poll(randomBytes(36).toString('base64url'))).http,401);
      assert.equal((await compat(owner,notebookRequest)).status,'worker_not_connected');
      assert.deepEqual(await poll(notebookToken),{http:200,status:'idle'});
      const ready=await compat(owner,notebookRequest);
      assert.equal(ready.status,'ready');
      assert.deepEqual(ready,await directHealth(owner));
      assert.equal(ready.providerAccountVerified,false);
      assert.equal(ready.notebookVerified,false);
      assert.equal(ready.readOnly,true);
      assert.equal(ready.startsNewWork,false);
      assert.equal(ready.jobId,undefined);
      assert.equal(ready.answer,undefined);
      assert.equal(ready.citations,undefined);
      assert(!JSON.stringify(ready).includes(notebookToken));
      assert(!JSON.stringify(ready).includes(checksum(notebookToken)));
      assert.deepEqual(await poll(notebookToken),{http:200,status:'idle'},
        'preflight must not enqueue work');
      // Changing the configured credential invalidates the old readiness.
      process.env.JH_NOTEBOOKLM_WORKER_TOKEN_SHA256=checksum(randomBytes(36));
      assert.equal((await compat(owner,notebookRequest)).status,'worker_not_connected');
    }finally{
      if(previousNotebookHash===undefined)delete process.env.JH_NOTEBOOKLM_WORKER_TOKEN_SHA256;
      else process.env.JH_NOTEBOOKLM_WORKER_TOKEN_SHA256=previousNotebookHash;
    }
    assert.equal(notebookHealth.readOnly,true);assert.equal(notebookHealth.startsNewWork,false);
    assert.equal(notebookHealth.jobId,undefined);
    await enrollThroughOwnerPage();
    const enrolledHealth = await compat(owner, {operation: 'health'});
    assert.equal(enrolledHealth.status, 'ready');
    assert.deepEqual(enrolledHealth.worker, info);
    process.env.JH_STATION_WORKER_TOKEN_SHA256 = checksum(token);
    process.env.JH_STATION_WORKER_HOSTNAME = info.hostname;
    assert.equal((await post({operation: 'heartbeat', worker: info})).status, 'ready');
    assert.equal((await compat(owner, {operation: 'health'})).status, 'ready', 'the same legacy hash preserves approved enrollment');
    // The original peer action's old tool schema can securely carry the
    // numbered public READ selection, with no additional RPC tool or job.
    const emptySelection={operation:'status',selectionNumber:1,
      selectionRevision:'0'.repeat(64)};
    const emptyRecovery={
      status:'selection_stale',next:'refresh_recent_public_reads',
      mobileRecovery:{version:1,format:'numbered_plain_text_ko',
        lines:[
          '현재 이 대화에서 다시 선택할 수 있는 원본 조회 기록이 없습니다.',
          '보관 기한이 지났거나 현재 선택 가능한 기록이 없을 수 있습니다.',
          '새 웹 조회는 별도로 요청할 때만 시작합니다.'
        ],
        requiresFreshRevision:true,autoSelectAllowed:false,startsNewWork:false,
        historicalReadOnly:true}};
    assert.deepEqual(await compat(owner,emptySelection),emptyRecovery);
    assert.deepEqual(await call(owner,'jh_station_web_status',{
      selectionNumber:emptySelection.selectionNumber,
      selectionRevision:emptySelection.selectionRevision}),emptyRecovery);
    assert.deepEqual(await compat(other,emptySelection),emptyRecovery,
      'an empty response must not disclose another conversation');
    assert.equal((await post({operation:'claim',worker:info})).status,'idle',
      'recovery must not dispatch replacement web work');
    assert.equal((await compat(owner,{operation:'status',selectionNumber:1,
      selectionRevision:'0'.repeat(64)},{})).status,'chat_session_required');
    assert.equal((await compat(owner,{operation:'status',selectionNumber:'1',
      selectionRevision:'0'.repeat(64)})).status,'invalid_station_compat_request');
    assert.equal((await call(owner, 'jh_station_submit_web', request, {})).status, 'chat_session_required');
    const queued = await call(owner, 'jh_station_submit_web', request);
    assert.equal(queued.status, 'queued');
    assert.equal((await call(owner, 'jh_station_submit_web', request)).jobId, queued.jobId);
    assert.equal((await call(other, 'jh_station_web_status', {jobId: queued.jobId})).status, 'job_unavailable');
    const assigned = await post({operation: 'claim', worker: info});
    assert.equal(assigned.jobId, queued.jobId);
    assert.equal((await post({operation: 'claim', worker: info})).status, 'idle');
    const time = Date.now(), url = 'https://www.google.com/search?q=' + encodeURIComponent(request.task.query) + '&num=2';
    const done = {operation: 'complete', jobId: assigned.jobId, lease: assigned.lease, taskDigest: assigned.taskDigest,
      outcome: 'completed', result: {pages: [{requestedUrl: url, url, title: 'Synthetic search page',
        text: 'Synthetic fixture only. No live flight or hotel quote.', capturedAt: time,
        links: [{title: 'Official airline', url: 'https://www.koreanair.com/'}]}],
      execution: {...info, startedAt: time, finishedAt: time}}};
    assert.equal((await post(done)).status, 'completed');
    assert.equal((await post(done)).status, 'completed');
    const result = await call(owner, 'jh_station_web_status', {jobId: queued.jobId});
    assert.equal(result.status, 'completed');
    assert.equal(result.result.execution.hostname, info.hostname);
    assert.equal(result.result.pages[0].text, done.result.pages[0].text);
    assert.equal(result.originalReadEvidence,undefined,
      'a search result cannot become a completed single-URL READ receipt');
    const scan=await call(owner,'jh_station_worker_status',{});
    assert.equal(scan.recentPublicReadReceipts.status,'none_retained',
      'a completed search is not an original page-read receipt');
    assert.deepEqual(scan.recentPublicReadReceipts.items,[]);
    assert.equal((await call(owner, 'jh_station_original_web_receipt',
      {jobId:queued.jobId,expectedUrl:url})).status,'original_task_mismatch',
      'a completed SEARCH cannot be misreported as an exact public READ');
    assert.equal((await call(other, 'jh_station_original_web_receipt',
      {jobId:queued.jobId,expectedUrl:'https://www.google.com/'})).status,'job_unavailable');
    assert.equal((await call(owner, 'jh_station_original_web_receipt',
      {jobId:queued.jobId,expectedUrl:'https://www.samsung.com/sec/buds/galaxy-buds4/buy/?modelCode=SM-R640NZKAKOO'}))
      .status,'target_not_allowed');
    assert.equal((await call(owner, 'jh_station_web_status', {jobId: queued.jobId},
      {...meta, 'openai/session': 'other-chat'})).status, 'job_unavailable');
    assert.equal((await compat(owner, {operation: 'status', jobId: queued.jobId})).status, 'completed');

    const compatRequest = {...request, requestId: 'synthetic_station_compat_0001'};
    const compatQueued = await compat(owner, {operation: 'submit', ...compatRequest});
    assert.equal(compatQueued.status, 'queued', 'the old tool actually dispatches through the Station bridge');
    assert.equal((await compat(owner, {operation: 'submit', ...compatRequest})).jobId, compatQueued.jobId);
    assert.equal((await call(owner, 'jh_station_submit_web', compatRequest)).jobId, compatQueued.jobId);
    assert.equal((await compat(other, {operation: 'status', jobId: compatQueued.jobId})).status, 'job_unavailable');
    assert.equal((await compat(owner, {operation: 'status', jobId: compatQueued.jobId},
      {...meta, 'openai/session': 'other-compat-chat'})).status, 'job_unavailable');
    const compatAssigned = await post({operation: 'claim', worker: info});
    assert.equal(compatAssigned.jobId, compatQueued.jobId);
    assert.equal((await post({operation: 'claim', worker: info})).status, 'idle');
    const completedAt = Date.now();
    const compatDone = {...done, jobId: compatAssigned.jobId, lease: compatAssigned.lease, taskDigest: compatAssigned.taskDigest,
      result: {pages: done.result.pages.map(page => ({...page, capturedAt: completedAt})),
        execution: {...info, startedAt: completedAt, finishedAt: completedAt}}};
    assert.equal((await post(compatDone)).status, 'completed');
    const compatResult = await compat(owner, {operation: 'status', jobId: compatQueued.jobId});
    assert.equal(compatResult.status, 'completed');
    assert.deepEqual(compatResult.result.execution, compatDone.result.execution);
    assert.equal(compatResult.result.pages[0].text, compatDone.result.pages[0].text);
    assert.equal(new URL(compatResult.result.pages[0].requestedUrl).searchParams.get('q'), request.task.query);
    assert.equal(new URL(compatResult.result.pages[0].url).searchParams.get('q'), request.task.query);
    assert.equal((await compat(owner, {operation: 'status', jobId: compatQueued.jobId},
      {...meta, 'openai/subject': 'other-compat-subject'})).status, 'job_unavailable');
    const ordinary = await call(owner, 'jh_ask_peer', {actor: 'development', requester: 'assistant_management',
      question: 'Review the supplied synthetic development note.', purpose: 'Preserve ordinary peer behavior',
      retryKey: 'synthetic_ordinary_peer_0001'});
    assert.equal(ordinary.status, 'awaiting_role_work');
    assert.equal(ordinary.actor, 'development');
    assert.equal(ordinary.requester, 'assistant_management');
    const returned = await call(owner, 'jh_return_peer', {requestRef: ordinary.requestRef, returnToken: ordinary.returnToken,
      actor: 'development', requester: 'assistant_management', text: 'Synthetic role result only.', basis: 'conversation_material'});
    assert.equal(returned.status, 'returned_to_model');
  } finally {
    if (previousHash === undefined) delete process.env.JH_STATION_WORKER_TOKEN_SHA256;
    else process.env.JH_STATION_WORKER_TOKEN_SHA256 = previousHash;
    if (previousHost === undefined) delete process.env.JH_STATION_WORKER_HOSTNAME;
    else process.env.JH_STATION_WORKER_HOSTNAME = previousHost;
    await owner.close(); await other.close();
  }
}
