import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {allowedUrl, normalizeTask, taskDigest, validResult, workerInfo, ADAPTER} from './contract.mjs';
import {openStationQueue, LEASE_MS, QUEUE_MS, RETENTION_MS, MAX_HISTORY} from './queue.mjs';

const workerHash = 'a'.repeat(64);
const otherHash = 'b'.repeat(64);
const info = {workerId: 'e2390e18-c43e-4a21-98c3-388959381ae1', hostname: 'SYNTHETIC-STATION', adapter: ADAPTER};
const task = {kind: 'search', query: 'synthetic station public search', provider: 'google', limit: 3};
const requestId = 'synthetic-request-0001';
const binding = JSON.stringify(['owner-grant-synthetic', 'conversation-synthetic']);
const qUrl = task => 'https://www.google.com/search?q=' + encodeURIComponent(task.query) + '&num=' + task.limit;

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'jh-station-web-'));
  chmodSync(dir, 0o700);
  const config = {stateDir: dir, accountDigest: 'c'.repeat(64)}, key = Buffer.alloc(32, 7);
  let at = 1800000000000;
  let queue = openStationQueue(config, key, {clock: () => at});
  t.after(() => { queue.close(); key.fill(0); rmSync(dir, {recursive: true, force: true}); });
  return {dir, config, key, get queue() { return queue; }, get at() { return at; },
    advance(n) { at += n; }, restart() { queue.close(); queue = openStationQueue(config, key, {clock: () => at}); },
    enqueue(id = requestId, input = task) { queue.heartbeat(workerHash, info); return queue.enqueue(binding, id, input, workerHash, info.hostname); },
    claim() { return queue.claim(workerHash, info); }};
}

function completed(claim, {pages, execution} = {}) {
  const page = {requestedUrl: qUrl(claim.task), url: qUrl(claim.task), title: 'Synthetic search results',
    text: 'Only a synthetic public test document.', capturedAt: claim.claimedAt + 1,
    links: [{title: 'Official public page', url: 'https://www.koreanair.com/'}]};
  return {jobId: claim.jobId, lease: claim.lease, taskDigest: claim.taskDigest, outcome: 'completed', result: {
    pages: pages ?? [page], execution: execution ?? {...info, startedAt: claim.claimedAt, finishedAt: claim.claimedAt + 2},
  }};
}

test('task canonicalization is strict, bounded and yields a stable digest', () => {
  assert.deepEqual(normalizeTask({...task, query: '  one   two  '}), {...task, query: 'one two'});
  assert.equal(taskDigest({...task, query: 'one two'}), taskDigest({...task, query: ' one  two '}));
  for (const bad of [{...task, limit: 0}, {...task, query: 'x'.repeat(501)}, {...task, command: 'shell'},
    {...task, query: 'a\nb'}, {...task, provider: 'unknown'}, {kind: 'read', urls: []},
    {kind: 'read', urls: ['https://www.koreanair.com/', 'https://www.koreanair.com/']}]) assert.equal(normalizeTask(bad), null);
  assert.equal(workerInfo({...info, adapter: 'shell'}), null);
  assert.equal(normalizeTask({...task, query: '한'.repeat(500)}), null);
  assert.equal(normalizeTask({kind: 'read', urls: ['https://www.koreanair.com/?q=' + '한'.repeat(480)]}), null);
  const unicode = normalizeTask({kind: 'read', urls: ['https://www.koreanair.com/?q=' + '한'.repeat(300)]});
  assert.deepEqual(normalizeTask(unicode), unicode);
});

test('URLs reject credentials, ports, local hosts, redirects and sensitive operations', () => {
  assert.equal(allowedUrl('https://www.koreanair.com/?b=2&a=1'), 'https://www.koreanair.com/?a=1&b=2');
  for (const raw of ['http://www.google.com/search?q=a', 'https://www.google.com:443/search?q=a',
    'https://user:pass@www.google.com/search?q=a', 'https://127.0.0.1/', 'https://localhost/',
    'https://www.google.com.evil.example/', 'https://www.google.com./', 'https://www.google.com\\@evil.example/',
    'https://www.koreanair.com/login', 'https://www.booking.com/checkout', 'https://www.agoda.com/payment/',
    'https://www.koreanair.com/%6c%6f%67%69%6e', 'https://www.koreanair.com/a%2flogout',
    'https://www.google.com/url?q=https://www.koreanair.com/', 'https://www.google.com/search?q=a&token=secret',
    'https://www.google.com/search?q=a&SESSION_ID=secret', 'https://www.google.com/search?q=a&%2574oken=secret',
    'https://www.koreanair.com/?sig=secret', 'https://www.koreanair.com/?next=http://localhost/',
    'https://www.koreanair.com/?action=delete', 'https://www.koreanair.com/#secret',
    'https://www.koreanair.com/\n']) assert.equal(allowedUrl(raw), null, raw);
});

test('heartbeat only advertises observed machine and becomes stale at 60 seconds', t => {
  const f = fixture(t);
  assert.equal(f.queue.enqueue(binding, requestId, task, workerHash, info.hostname).status, 'worker_not_connected');
  assert.equal(f.queue.heartbeat(workerHash, info).status, 'ready');
  assert.equal(f.queue.ready(workerHash, info.hostname), true);
  assert.equal(f.queue.ready(otherHash, info.hostname), false);
  assert.equal(f.queue.ready(workerHash, 'OTHER-STATION'), false);
  f.advance(60000);
  assert.equal(f.queue.health(workerHash, info.hostname).status, 'worker_not_connected');
  f.restart();
  assert.equal(f.queue.ready(workerHash, info.hostname), false);
});

test('requests bind scope, digest and exact machine before claim', t => {
  const f = fixture(t), queued = f.enqueue();
  assert.equal(queued.status, 'queued');
  assert.equal(f.queue.status('other-owner-or-chat', queued.jobId).status, 'job_unavailable');
  assert.equal(f.queue.claim(workerHash, {...info, hostname: 'OTHER-STATION'}).status, 'idle');
  assert.equal(f.queue.claim(workerHash, {...info, workerId: 'cbf36f9f-1dd9-4818-839c-b081590dfb01'}).status, 'idle');
  assert.equal(f.queue.claim(otherHash, info).status, 'idle');
  const claim = f.claim();
  assert.equal(claim.jobId, queued.jobId);
  assert.equal(claim.taskDigest, taskDigest(task));
  assert.deepEqual(claim.worker, info);
  assert.equal(f.claim().status, 'idle');
});

test('same request recovers existing job while changed task is a conflict', t => {
  const f = fixture(t), first = f.enqueue();
  assert.equal(f.enqueue().jobId, first.jobId);
  assert.equal(f.enqueue(requestId, {...task, query: 'a different task'}).status, 'request_conflict');
  const second = f.queue.enqueue('another-conversation', requestId, task, workerHash, info.hostname);
  assert.equal(second.status, 'queued');
  assert.notEqual(first.jobId, second.jobId);
  f.restart();
  assert.equal(f.queue.enqueue(binding, requestId, task, workerHash, info.hostname).jobId, first.jobId);
});

test('results require lease, worker token, task and assignment evidence', t => {
  const f = fixture(t); f.enqueue(); const claim = f.claim(), receipt = completed(claim);
  f.advance(2);
  assert.equal(f.queue.complete(receipt, otherHash).status, 'job_unavailable');
  assert.equal(f.queue.complete({...receipt, lease: '0'.repeat(64)}, workerHash).status, 'job_unavailable');
  assert.equal(f.queue.complete({...receipt, taskDigest: '0'.repeat(64)}, workerHash).status, 'job_unavailable');
  const wrongMachine = structuredClone(receipt); wrongMachine.result.execution.hostname = 'OTHER-STATION';
  assert.equal(f.queue.complete(wrongMachine, workerHash).status, 'evidence_unverified');
  const wrongQuery = structuredClone(receipt); wrongQuery.result.pages[0].url = qUrl({...task, query: 'other'});
  assert.equal(f.queue.complete(wrongQuery, workerHash).status, 'evidence_unverified');
  assert.equal(f.queue.complete(receipt, workerHash).status, 'completed');
  const status = f.queue.status(binding, claim.jobId);
  assert.equal(status.result.pages[0].text, receipt.result.pages[0].text);
  assert.deepEqual(status.worker, info);
});

test('completed receipt is idempotent but conflicting receipt cannot overwrite it', t => {
  const f = fixture(t); f.enqueue(); const claim = f.claim(), receipt = completed(claim); f.advance(2);
  assert.equal(f.queue.complete(receipt, workerHash).status, 'completed');
  f.restart();
  assert.equal(f.queue.complete({...receipt, operation: 'complete'}, workerHash).status, 'completed');
  const changed = structuredClone(receipt); changed.result.pages[0].text = 'A conflicting replacement';
  assert.equal(f.queue.complete(changed, workerHash).status, 'receipt_conflict');
  assert.equal(f.queue.complete({...receipt, result: undefined, outcome: 'failed'}, workerHash).status, 'job_unavailable');
  assert.equal(f.queue.status(binding, claim.jobId).result.pages[0].text, receipt.result.pages[0].text);
});

test('owner pinning to another UUID blocks every new terminal receipt from an outstanding legacy lease', t => {
  const pinned = {...info, workerId: 'cbf36f9f-1dd9-4818-839c-b081590dfb01'};
  for (const [outcome, reason] of [['completed', null], ['failed', 'web_page_unavailable'],
    ['needs_user', 'web_challenge_required'], ['outcome_unknown', 'execution_interrupted']]) {
    const f = fixture(t); f.enqueue(); const claim = f.claim(); f.advance(2);
    const receipt = outcome === 'completed' ? completed(claim) :
      {jobId: claim.jobId, lease: claim.lease, taskDigest: claim.taskDigest, outcome, reason};
    assert.deepEqual(f.queue.complete(receipt, workerHash, pinned), {status: 'evidence_unverified'}, outcome);
    assert.equal(f.queue.status(binding, claim.jobId).status, 'claimed');
    assert.equal(Object.hasOwn(f.queue.status(binding, claim.jobId), 'result'), false);
    f.restart();
    assert.deepEqual(f.queue.complete(receipt, workerHash, pinned), {status: 'evidence_unverified'});
    // A matching registered UUID retains the same legitimate completion path.
    assert.equal(f.queue.complete(receipt, workerHash, info).status, outcome);
  }
});

test('malformed expected worker registration fails closed without disabling the completion pin', t => {
  const f = fixture(t); f.enqueue(); const claim = f.claim(), receipt = completed(claim); f.advance(2);
  for (const invalid of [false, [], {}, {workerId: info.workerId}, {...info, adapter: 'shell'},
    {...info, workerId: 'not-a-uuid'}, {...info, extra: 'unregistered-field'}]) {
    assert.deepEqual(f.queue.complete(receipt, workerHash, invalid), {status: 'evidence_unverified'});
    assert.equal(f.queue.status(binding, claim.jobId).status, 'claimed');
  }
  assert.equal(f.queue.complete(receipt, workerHash, info).status, 'completed');
});

test('a new owner pin preserves exact historical receipt and tombstone acknowledgements without permitting replacements', t => {
  const f = fixture(t); f.enqueue(); const claim = f.claim(), receipt = completed(claim); f.advance(2);
  assert.equal(f.queue.complete(receipt, workerHash, info).status, 'completed');
  const pinned = {...info, workerId: 'cbf36f9f-1dd9-4818-839c-b081590dfb01'};
  const changed = structuredClone(receipt); changed.result.pages[0].text = 'Replacement after the owner changed the UUID';
  f.restart();
  assert.equal(f.queue.complete(receipt, workerHash, pinned).status, 'completed');
  assert.equal(f.queue.complete(changed, workerHash, pinned).status, 'receipt_conflict');
  assert.equal(f.queue.status(binding, claim.jobId).result.pages[0].text, receipt.result.pages[0].text);
  f.advance(RETENTION_MS);
  const historical = {status: 'result_expired', jobId: claim.jobId, taskDigest: claim.taskDigest, outcome: 'completed'};
  assert.deepEqual(f.queue.complete(receipt, workerHash, pinned), historical);
  assert.equal(f.queue.complete(changed, workerHash, pinned).status, 'receipt_conflict');
  assert.equal(f.claim().status, 'idle');
});

test('a lost lease is outcome_unknown and is never requeued or completed late', t => {
  const f = fixture(t); f.enqueue(); const claim = f.claim(); f.advance(LEASE_MS);
  assert.equal(f.queue.status(binding, claim.jobId).status, 'outcome_unknown');
  assert.deepEqual(f.queue.complete(completed(claim), workerHash), {status: 'outcome_unknown', jobId: claim.jobId, taskDigest: claim.taskDigest});
  assert.equal(f.queue.complete({...completed(claim), lease: '0'.repeat(64)}, workerHash).status, 'job_unavailable');
  f.restart();
  assert.equal(f.claim().status, 'idle');
  assert.equal(f.enqueue().status, 'outcome_unknown');
});

test('queued jobs expire after five minutes without being dispatched', t => {
  const f = fixture(t), queued = f.enqueue(); f.advance(QUEUE_MS);
  assert.equal(f.claim().status, 'idle');
  assert.equal(f.queue.status(binding, queued.jobId).status, 'expired');
  assert.equal(f.enqueue().jobId, queued.jobId);
});

test('recent verified public reads expose only internal terminal-time retention and expire at the exact hour', t => {
  const f=fixture(t),source={kind:'read',urls:['https://www.google.com/']};
  const queued=f.enqueue('retention-hint-original-read',source);
  assert.equal(queued.status,'queued');
  const claim=f.claim();
  assert.equal(claim.jobId,queued.jobId);
  f.advance(2);
  assert.equal(f.queue.complete({jobId:claim.jobId,lease:claim.lease,
    taskDigest:claim.taskDigest,outcome:'completed',
    result:{pages:[{requestedUrl:source.urls[0],url:source.urls[0],
      title:'Synthetic Google home',text:'PRIVATE_INTERNAL_RESULT',
      capturedAt:claim.claimedAt+1,links:[]}],
      execution:{...info,startedAt:claim.claimedAt,finishedAt:claim.claimedAt+2}}},workerHash)
    .status,'completed');
  const completedAt=f.at;
  const found=f.queue.recentCompleted(binding);
  assert.equal(found.length,1);
  assert.equal(found[0].jobId,queued.jobId);
  assert.equal(found[0].retainedUntil,completedAt+RETENTION_MS,
    'retention is determined by the queue terminal timestamp, not the worker capturedAt');
  assert.equal(f.queue.recentCompleted('another-owner-and-chat').length,0);
  assert.equal(f.queue.status(binding,queued.jobId).retainedUntil,undefined,
    'the old job ID source API must not gain retention metadata');
  f.advance(RETENTION_MS-1);
  assert.equal(f.queue.recentCompleted(binding).length,1);
  f.advance(1);
  assert.deepEqual(f.queue.recentCompleted(binding),[]);
  assert.equal(f.queue.status(binding,queued.jobId).status,'result_expired');
});

test('terminal results expire after an hour and a durable tombstone prevents replay', t => {
  const f = fixture(t); f.enqueue(); const claim = f.claim(); f.advance(2);
  assert.equal(f.queue.complete(completed(claim), workerHash).status, 'completed');
  f.advance(RETENTION_MS);
  const expired = f.queue.status(binding, claim.jobId);
  assert.equal(expired.status, 'result_expired'); assert.equal(expired.outcome, 'completed');
  assert.equal(Object.hasOwn(expired, 'result'), false);
  f.restart();
  assert.equal(f.enqueue().status, 'result_expired');
  assert.equal(f.enqueue(requestId, {...task, query: 'changed after expiry'}).status, 'request_conflict');
  assert.equal(f.queue.status('other-conversation', claim.jobId).status, 'job_unavailable');
  assert.deepEqual(f.queue.complete(completed(claim), workerHash), {status: 'result_expired', jobId: claim.jobId, taskDigest: claim.taskDigest, outcome: 'completed'});
  const changed = completed(claim); changed.result.pages[0].text = 'Different receipt after expiry';
  assert.equal(f.queue.complete(changed, workerHash).status, 'receipt_conflict');
  assert.equal(f.queue.complete({...completed(claim), lease: '0'.repeat(64)}, workerHash).status, 'job_unavailable');
  assert.equal(f.claim().status, 'idle');
});

test('an offline receipt after lease and retention expiry gets only a bound unknown tombstone', t => {
  const f = fixture(t); f.enqueue(); const claim = f.claim();
  f.advance(LEASE_MS + RETENTION_MS + 1); f.restart();
  const receipt = completed(claim);
  assert.deepEqual(f.queue.complete(receipt, workerHash), {status: 'result_expired', jobId: claim.jobId, taskDigest: claim.taskDigest, outcome: 'outcome_unknown'});
  assert.equal(f.queue.complete(receipt, otherHash).status, 'job_unavailable');
  assert.equal(f.queue.complete({...receipt, lease: '0'.repeat(64)}, workerHash).status, 'job_unavailable');
  assert.equal(f.queue.complete({...receipt, taskDigest: '0'.repeat(64)}, workerHash).status, 'job_unavailable');
  assert.equal(f.claim().status, 'idle');
});

test('only fixed safe error reasons are retained and noncompleted results are rejected', t => {
  const f = fixture(t); f.enqueue(); const claim = f.claim();
  const receipt = {jobId: claim.jobId, lease: claim.lease, taskDigest: claim.taskDigest, outcome: 'needs_user', reason: 'web_challenge_required'};
  assert.equal(f.queue.complete({...receipt, reason: 'private credential leak'}, workerHash).status, 'job_unavailable');
  assert.equal(f.queue.complete({...receipt, result: {}}, workerHash).status, 'job_unavailable');
  assert.equal(f.queue.complete(receipt, workerHash).status, 'needs_user');
  assert.equal(f.queue.status(binding, claim.jobId).reason, 'web_challenge_required');
});

test('result validation bounds pages, text, links, time and read redirects', () => {
  const readTask = {kind: 'read', urls: ['https://www.koreanair.com/']};
  const job = {task: readTask, taskDigest: taskDigest(readTask), claimedAt: 100000, expiresAt: 220000, now: 100100};
  const value = {pages: [{requestedUrl: readTask.urls[0], url: 'https://www.koreanair.com/kr/ko', title: 'Public page',
    text: 'Synthetic text', capturedAt: 100010, links: []}], execution: {...info, startedAt: 100000, finishedAt: 100020}};
  assert.ok(validResult(value, job, info));
  for (const mutate of [
    v => { v.pages[0].url = 'https://www.agoda.com/'; },
    v => { delete v.pages[0].requestedUrl; },
    v => { v.pages[0].requestedUrl = 'https://www.koreanair.com/another'; },
    v => { v.pages[0].text = 'x'.repeat(8001); },
    v => { v.pages[0].links = [{title: 'Private', url: 'http://127.0.0.1/'}]; },
    v => { v.pages.push(structuredClone(v.pages[0])); },
    v => { v.execution.startedAt = 69999; },
    v => { v.execution.finishedAt = 250001; },
    v => { v.pages[0].capturedAt = 99999; },
  ]) { const copy = structuredClone(value); mutate(copy); assert.equal(validResult(copy, job, info), null); }
  const skewed = structuredClone(value); skewed.execution.startedAt = 80000;
  assert.ok(validResult(skewed, job, info));
});

test('task, machine and result content are encrypted and another key cannot open the ledger', t => {
  const f = fixture(t); f.enqueue(); const claim = f.claim(); f.advance(2);
  f.queue.complete(completed(claim), workerHash);
  const bytes = readFileSync(join(f.dir, 'private-station-web.sqlite'));
  for (const text of [task.query, info.hostname, info.workerId, 'Only a synthetic public test document.']) assert.equal(bytes.includes(Buffer.from(text)), false);
  assert.throws(() => openStationQueue(f.config, Buffer.alloc(32, 9), {clock: () => f.at}), /key_mismatch/);
});

test('combined result size is bounded even when every individual field fits', () => {
  const urls = [0, 1, 2].map(i => 'https://www.koreanair.com/' + i + 'a'.repeat(3900));
  const task = {kind: 'read', urls};
  const job = {task, taskDigest: taskDigest(task), claimedAt: 100000, expiresAt: 220000, now: 100100};
  const result = {pages: urls.map(url => ({requestedUrl: url, url, title: 'Public page',
    text: '한'.repeat(8000), capturedAt: 100010,
    links: Array.from({length: 5}, () => ({title: 'Public link', url}))})),
    execution: {...info, startedAt: 100000, finishedAt: 100020}};
  assert.ok(Buffer.byteLength(JSON.stringify(result)) > 128 * 1024);
  assert.ok(validResult(result, job, info));
  for (const page of result.pages) page.text = '\ud800'.repeat(8000);
  assert.equal(validResult(result, job, info), null);
});

test('concurrent processes cannot claim the same accepted job twice', async t => {
  const f = fixture(t);
  for (let i = 0; i < 4; i++) f.enqueue('concurrent-request-' + i);
  const module = new URL('./queue.mjs', import.meta.url).href;
  const source = `import {openStationQueue} from ${JSON.stringify(module)};
    const queue=openStationQueue(${JSON.stringify(f.config)},Buffer.alloc(32,7),{clock:()=>${f.at}});
    try { console.log(JSON.stringify(queue.claim(${JSON.stringify(workerHash)},${JSON.stringify(info)}))); }
    finally { queue.close(); }`;
  const run = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', source], {stdio: ['ignore', 'pipe', 'pipe']});
    let output = '', error = ''; child.stdout.on('data', x => output += x); child.stderr.on('data', x => error += x);
    child.once('error', reject); child.once('close', code => code === 0 ? resolve(JSON.parse(output.trim())) : reject(Error(error)));
  });
  const settled = await Promise.allSettled(Array.from({length: 8}, run));
  assert.equal(settled.every(r => r.status === 'fulfilled'), true, settled.filter(r => r.status === 'rejected').map(r => r.reason?.message).join('\n'));
  const replies = settled.map(r => r.value);
  const claimed = replies.filter(r => r.status === 'claimed');
  assert.equal(claimed.length, 4); assert.equal(new Set(claimed.map(r => r.jobId)).size, 4);
  assert.equal(replies.filter(r => r.status === 'idle').length, 4);
});

test('history capacity fails closed without evicting existing replay tombstones', t => {
  const f = fixture(t), db = new DatabaseSync(join(f.dir, 'private-station-web.sqlite'));
  try {
    db.exec('BEGIN');
    const insert = db.prepare('INSERT INTO station_web_tombstones VALUES(?,?,?,?,?,?,?,?)');
    for (let i = 0; i < MAX_HISTORY; i++) insert.run('synthetic-' + i, 'scope-' + i, 'id-' + i, 'd'.repeat(64), 'completed', 'e'.repeat(64), null, null);
    db.exec('COMMIT');
  } finally { db.close(); }
  assert.equal(f.enqueue().status, 'history_capacity_reached');
  const check = new DatabaseSync(join(f.dir, 'private-station-web.sqlite'), {readOnly: true});
  try { assert.equal(check.prepare('SELECT count(*) AS n FROM station_web_tombstones').get().n, MAX_HISTORY); }
  finally { check.close(); }
});

/** JH2 G5/T04: exercise the existing durable queue in an isolated temporary
 * database. Claims and receipts below are synthetic; no worker or public
 * site is contacted. Do not equate these assertions with a physical PC run. */
test('JH2 T04-01 identical public request and lost acknowledgement recover only the original job across restart', t => {
  const f = fixture(t), id = 'synthetic-request-A';
  const readTask = {kind:'read', urls:['https://www.google.com/']};
  const enqueue = () => f.queue.enqueue(binding,id,readTask,workerHash,info.hostname);
  f.queue.heartbeat(workerHash,info);
  const first = enqueue();
  assert.equal(first.status,'queued');
  assert.equal(enqueue().jobId,first.jobId);
  assert.equal(f.queue.status('other-conversation',first.jobId).status,'job_unavailable');
  const claim = f.claim();
  assert.equal(claim.jobId,first.jobId);
  assert.equal(claim.taskDigest,taskDigest(readTask));
  assert.equal(enqueue().status,'claimed');
  assert.equal(f.claim().status,'idle');
  f.advance(2);
  const receipt = {jobId:claim.jobId,lease:claim.lease,taskDigest:claim.taskDigest,outcome:'completed',
    result:{pages:[{requestedUrl:readTask.urls[0],url:readTask.urls[0],title:'Synthetic public read',
      text:'Synthetic public content only.',capturedAt:claim.claimedAt+1,links:[]}],
      execution:{...info,startedAt:claim.claimedAt,finishedAt:claim.claimedAt+2}}};
  assert.equal(f.queue.complete(receipt,workerHash).status,'completed');
  // Treat the first acknowledgement as lost; restart with no live heartbeat.
  f.restart();
  assert.equal(f.queue.ready(workerHash,info.hostname),false);
  const again=enqueue();
  assert.equal(again.status,'completed');
  assert.equal(again.jobId,first.jobId);
  assert.equal(again.taskDigest,claim.taskDigest);
  assert.equal(f.queue.complete(receipt,workerHash).status,'completed');
  assert.equal(f.queue.status(binding,first.jobId).result.pages[0].text,'Synthetic public content only.');
  assert.equal(f.queue.enqueue(binding,id,{kind:'read',urls:['https://www.koreanair.com/']},workerHash,info.hostname).status,'request_conflict');
  assert.equal(f.queue.recentCompleted(binding).length,1);
  f.queue.heartbeat(workerHash,info);
  assert.equal(f.claim().status,'idle');
});

test('JH2 T04-02 missing public result remains unknown through restart, late receipt and retention expiry', t => {
  const f=fixture(t), first=f.enqueue('synthetic-request-A');
  assert.equal(first.status,'queued');
  const claim=f.claim();
  assert.equal(claim.jobId,first.jobId);
  // A claim is not evidence that the real world action completed.
  f.advance(LEASE_MS);f.restart();
  const read=()=>f.queue.status(binding,first.jobId);
  const retry=()=>f.queue.enqueue(binding,'synthetic-request-A',task,workerHash,info.hostname);
  const original=read();
  assert.equal(original.status,'outcome_unknown');
  assert.equal(original.jobId,first.jobId);
  assert.equal(Object.hasOwn(original,'result'),false);
  assert.equal(retry().jobId,first.jobId);
  assert.equal(retry().status,'outcome_unknown');
  assert.equal(f.queue.complete(completed(claim),workerHash).status,'outcome_unknown');
  assert.equal(Object.hasOwn(read(),'result'),false);
  f.queue.heartbeat(workerHash,info);
  assert.equal(f.claim().status,'idle');
  assert.deepEqual(f.queue.recentCompleted(binding),[]);
  f.advance(RETENTION_MS+1);f.restart();
  const expired=retry();
  assert.equal(expired.status,'result_expired');
  assert.equal(expired.jobId,first.jobId);
  assert.equal(expired.outcome,'outcome_unknown');
  assert.equal(Object.hasOwn(expired,'result'),false);
  assert.equal(f.queue.status('other-conversation',first.jobId).status,'job_unavailable');
  f.queue.heartbeat(workerHash,info);
  assert.equal(f.claim().status,'idle');
});
