import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {z} from 'zod';
import {createNotebookBridge, registerNotebookTools} from './bridge.mjs';
import {DRIVE_TRANSPORT, REUSE_TRANSPORT, hash, openNotebookQueue} from './queue.mjs';

const WORKER = hash('phase2-worker-token');
const NB_ID = '0ecede3e-c64d-4c5d-8ccd-913eb296a062';
const NB_URL = `https://notebook.google.com/notebook/${NB_ID}`;
const NB_TITLE = 'JH 개인 연결 시험 2';
const CONFIG = {accountDigest: 'owner-digest', serverOrigin: 'https://issuer.invalid'};
const CLAIMS = {
  owner: CONFIG.accountDigest,
  aud: CONFIG.serverOrigin,
  resource: CONFIG.serverOrigin + '/mcp?catalog=103',
  client: 'synthetic-client',
  notebookGrant: 'synthetic-grant',
};
const CHAT_A = {'openai/session': 'chat-a', 'openai/subject': 'sub-a'};
const CHAT_B = {'openai/session': 'chat-b', 'openai/subject': 'sub-a'};

function fixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'jh-phase2-bridge-')));
  let now = 500_000;
  const q = openNotebookQueue({...CONFIG, stateDir: dir}, randomBytes(32), {clock: () => now});
  t.after(() => { q.close(); rmSync(dir, {recursive: true, force: true}); });
  const bridge = createNotebookBridge({config: CONFIG, queueFor: () => q, workerHash: () => WORKER});
  return {q, bridge, advance: ms => { now += ms; }};
}

test('MCP registration keeps exactly 3 NotebookLM tools with readOnlyHint preserved on jh_notebooklm_status', () => {
  const registered = [];
  registerNotebookTools({
    z,
    session: () => CLAIMS,
    service: () => null,
    register: (name, options) => registered.push({name, options}),
  });
  assert.deepEqual(registered.map(r => r.name), [
    'jh_notebooklm_submit_pdf',
    'jh_notebooklm_submit_drive_pdf',
    'jh_notebooklm_status',
  ]);
  const statusSpec = registered.find(r => r.name === 'jh_notebooklm_status');
  assert.deepEqual(statusSpec.options.annotations, {
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: false,
    idempotentHint: true,
  });
});

test('Phase 2 reuse queue enforces transport boundary, per-chat isolation, same-request wait, and resume', async t => {
  const {q, bridge, advance} = fixture(t);

  // Old PR #341 DRIVE_TRANSPORT worker cannot advertise reuseReceiverReady or claim reuse jobs.
  assert.equal(q.observeReady(WORKER, DRIVE_TRANSPORT).status, 'idle');
  const h1 = bridge.status({operation: 'health'}, () => CLAIMS, CHAT_A);
  assert.equal(h1.privateDriveReceiverReady, true);
  assert.equal(h1.reuseReceiverReady, false);
  assert.equal(h1.mobileText.lines.length, 3);

  const rejectedOld = await bridge.submitDrive({operation: 'find_notebook', query: 'JH'}, () => CLAIMS, CHAT_A);
  assert.equal(rejectedOld.status, 'reuse_receiver_not_ready');

  // Phase 2 REUSE_TRANSPORT worker advertises BOTH drive and reuse readiness.
  assert.equal(q.observeReady(WORKER, REUSE_TRANSPORT).status, 'idle');
  const h2 = bridge.status({operation: 'health'}, () => CLAIMS, CHAT_A);
  assert.equal(h2.privateDriveReceiverReady, true);
  assert.equal(h2.reuseReceiverReady, true);
  assert.equal(h2.asyncPushSupported, false);

  // Feature D: Read existing answer in Chat A with same-request waitSeconds!
  const pendingRead = bridge.submitDrive({
    operation: 'read_existing_answer',
    notebook: {title: NB_TITLE, url: NB_URL},
    sourceTitle: 'JH_NotebookLM_Synthetic_Test(2).pdf',
    questionQuery: '검증 코드',
    waitSeconds: 2,
  }, () => CLAIMS, CHAT_A);

  // Worker claims and completes while MCP call is waiting within same request!
  await new Promise(r => setTimeout(r, 30));
  assert.equal(q.observeReady(WORKER, REUSE_TRANSPORT).status, 'work_available');
  const claimed = q.claim(WORKER, REUSE_TRANSPORT);
  assert.equal(claimed.status, 'claimed');
  assert.equal(claimed.reuseOperation, 'read_existing_answer');

  const done = q.complete({
    jobId: claimed.jobId,
    lease: claimed.lease,
    outcome: 'completed',
    ownerMatched: true,
    restricted: true,
    readOnly: true,
    askedNewQuestion: false,
    answerOrigin: 'existing_readback',
    notebookUrl: NB_URL,
    notebookTitle: NB_TITLE,
    sourceTitle: 'JH_NotebookLM_Synthetic_Test(2).pdf',
    question: '검증 코드와 합계를 알려줘',
    answer: '검증 코드: JH-NBLM-741926, 총합: 74',
    citations: [{number: 1, title: 'JH_NotebookLM_Synthetic_Test(2).pdf', quote: 'The verification code is JH-NBLM-741926.', page: '미확인'}],
  }, WORKER);
  assert.equal(done.status, 'completed');

  const returned = await pendingRead;
  assert.equal(returned.status, 'completed');
  assert.equal(returned.answerOrigin, 'existing_readback');
  assert.equal(returned.askedNewQuestion, false);
  assert.equal(returned.citations[0].page, '미확인');
  assert.equal(returned.mobileText.stageLabel, '결과 준비 완료');
  assert.equal(returned.asyncPushSupported, false);

  // Cross-chat isolation: Chat B CANNOT read or resume Chat A's jobId!
  assert.equal(bridge.status({jobId: returned.jobId}, () => CLAIMS, CHAT_B).status, 'job_unavailable');
  assert.equal(bridge.status({operation: 'resume', jobId: returned.jobId}, () => CLAIMS, CHAT_B).status, 'job_unavailable');
  assert.equal(bridge.status({operation: 'resume'}, () => CLAIMS, CHAT_B).status, 'no_active_jobs');

  // Chat A CAN list and resume its own recent job!
  const listA = bridge.status({operation: 'resume'}, () => CLAIMS, CHAT_A);
  assert.equal(listA.status, 'session_jobs_listed');
  assert.equal(listA.jobs.length, 1);
  assert.equal(listA.jobs[0].jobId, returned.jobId);
  assert.equal(listA.jobs[0].answerOrigin, 'existing_readback');

  const resumedA = bridge.status({operation: 'resume', jobId: returned.jobId}, () => CLAIMS, CHAT_A);
  assert.equal(resumedA.status, 'completed');
  assert.equal(resumedA.resumed, true);
  assert.equal(resumedA.answer, '검증 코드: JH-NBLM-741926, 총합: 74');

  // Feature E: ask_existing_source requires explicit confirmReuse: true and deduplicates within same chat.
  const noConfirm = await bridge.submitDrive({
    operation: 'ask_existing_source',
    notebook: {title: NB_TITLE, url: NB_URL},
    sourceTitle: 'JH_NotebookLM_Synthetic_Test(2).pdf',
    question: '새로운 질문입니다',
  }, () => CLAIMS, CHAT_A);
  assert.equal(noConfirm.status, 'invalid_reuse_request');

  const ask1 = await bridge.submitDrive({
    operation: 'ask_existing_source',
    notebook: {title: NB_TITLE, url: NB_URL},
    sourceTitle: 'JH_NotebookLM_Synthetic_Test(2).pdf',
    question: '새로운 질문입니다',
    confirmReuse: true,
  }, () => CLAIMS, CHAT_A);
  assert.equal(ask1.status, 'queued');
  const askDup = await bridge.submitDrive({
    operation: 'ask_existing_source',
    notebook: {title: NB_TITLE, url: NB_URL},
    sourceTitle: 'JH_NotebookLM_Synthetic_Test(2).pdf',
    question: '새로운 질문입니다',
    confirmReuse: true,
  }, () => CLAIMS, CHAT_A);
  assert.equal(askDup.jobId, ask1.jobId); // duplicate question prevented!

  // Expiry removes expired jobs from resume too.
  advance(3600_001);
  assert.equal(bridge.status({operation: 'resume', jobId: returned.jobId}, () => CLAIMS, CHAT_A).status, 'job_unavailable');
  assert.equal(bridge.status({operation: 'resume'}, () => CLAIMS, CHAT_A).status, 'no_active_jobs');
});
