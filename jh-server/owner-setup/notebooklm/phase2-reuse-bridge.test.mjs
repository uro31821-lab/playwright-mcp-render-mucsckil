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
    source:{fileId:'drive-1',fileName:'JH_NotebookLM_Synthetic_Test(2).pdf',byteLength:100,sha256:'a'.repeat(64)},
    waitSeconds: 2,
  }, () => CLAIMS, CHAT_A);

  // Worker claims and completes while MCP call is waiting within same request!
  await new Promise(r => setTimeout(r, 30));
  assert.equal(q.observeReady(WORKER, REUSE_TRANSPORT).status, 'work_available');
  const claimed = q.claim(WORKER, REUSE_TRANSPORT);
  assert.equal(claimed.status, 'claimed');
  assert.equal(claimed.reuseOperation, 'read_existing_answer');

  const packet = {
    jobId: claimed.jobId,
    lease: claimed.lease,
    outcome: 'completed',
    ownerMatched: true,
    restricted: true,
    readOnly: true,
    askedNewQuestion: false,
    answerOrigin: 'existing_readback',
    originalVerified: true,
    notebookUrl: NB_URL,
    notebookTitle: NB_TITLE,
    sourceTitle: 'JH_NotebookLM_Synthetic_Test(2).pdf',
    question: '검증 코드와 합계를 알려줘',
    answer: '검증 코드: JH-NBLM-741926, 총합: 74',
    citations: [{number: 1, title: 'JH_NotebookLM_Synthetic_Test(2).pdf', quote: 'The verification code is JH-NBLM-741926.', page: '미확인', verifiedAgainstOriginal: true}],
  };
  assert.equal(q.complete(packet,WORKER).status,'evidence_unverified');
  const done=q.complete({...packet,driveProof:{fileId:'drive-1',sha256:'a'.repeat(64),ownerOnly:true,originalBytesVerified:true,method:'drive.files.get_media'}},WORKER);
  assert.equal(done.status, 'completed');

  const returned = await pendingRead;
  assert.equal(returned.status, 'completed');
  assert.equal(returned.answerOrigin, 'existing_readback');
  assert.equal(returned.askedNewQuestion, false);
  assert.equal(returned.originalVerified, true);
  assert.equal(returned.originalVerificationStatus, 'verified_against_original');
  assert.equal(returned.citations[0].page, '미확인');
  assert.equal(returned.mobileText.stageLabel, '결과 준비 완료');
  assert.equal(returned.asyncPushSupported, false);

  // Queue & bridge MUST distinguish uncorroborated citation readback from original verification
  // and reject forged originalVerified=true when citations were not verified against original.
  const qUnorig = await bridge.submitDrive({
    operation: 'read_existing_answer',
    notebook: {title: NB_TITLE, url: NB_URL},
    sourceTitle: 'JH-Drive-PDF-EB71AE.pdf',
  }, () => CLAIMS, CHAT_A);
  const cUnorig = q.claim(WORKER, REUSE_TRANSPORT);
  const forged = q.complete({
    jobId: cUnorig.jobId, lease: cUnorig.lease, outcome: 'completed',
    ownerMatched: true, restricted: true, readOnly: true, askedNewQuestion: false,
    answerOrigin: 'existing_readback', originalVerified: true,
    notebookUrl: NB_URL, notebookTitle: NB_TITLE, sourceTitle: 'JH-Drive-PDF-EB71AE.pdf',
    question: '목적은?', answer: '합성 시험',
    citations: [{number: 1, title: 'JH-Drive-PDF-EB71AE.pdf', quote: 'Synthetic source.', page: '미확인', verifiedAgainstOriginal: false}],
  }, WORKER);
  assert.equal(forged.status, 'evidence_unverified');
  const honest = q.complete({
    jobId: cUnorig.jobId, lease: cUnorig.lease, outcome: 'completed',
    ownerMatched: true, restricted: true, readOnly: true, askedNewQuestion: false,
    answerOrigin: 'existing_readback', originalVerified: false,
    notebookUrl: NB_URL, notebookTitle: NB_TITLE, sourceTitle: 'JH-Drive-PDF-EB71AE.pdf',
    question: '목적은?', answer: '합성 시험',
    citations: [{number: 1, title: 'JH-Drive-PDF-EB71AE.pdf', quote: 'Synthetic source.', page: '미확인', verifiedAgainstOriginal: false}],
  }, WORKER);
  assert.equal(honest.status, 'completed');
  const honestStatus = bridge.status({jobId: qUnorig.jobId}, () => CLAIMS, CHAT_A);
  assert.equal(honestStatus.originalVerified, false);
  assert.equal(honestStatus.originalVerificationStatus, 'citation_observed_only');
  assert.equal(honestStatus.mobileText.stageLabel, '기존 답변 확인 (원문 미대조)');

  // Partial multi-match candidate choice response
  const qCand = await bridge.submitDrive({
    operation: 'read_existing_answer',
    notebook: {title: NB_TITLE, url: NB_URL},
    questionQuery: '워크숍',
  }, () => CLAIMS, CHAT_A);
  const cCand = q.claim(WORKER, REUSE_TRANSPORT);
  const candDone = q.complete({
    jobId: cCand.jobId, lease: cCand.lease, outcome: 'completed',
    ownerMatched: true, restricted: true, readOnly: true, askedNewQuestion: false,
    answerOrigin: 'existing_readback', readbackStatus: 'candidates_found', requiresUserChoice: true,
    notebookUrl: NB_URL, notebookTitle: NB_TITLE,
    candidates: [
      {number: 1, turnIndex: 0, question: '워크숍 코드?', answerPreview: 'JH-NBLM-741926', sourceTitles: ['JH_NotebookLM_Synthetic_Test(2).pdf'], citationCount: 1, verified: true},
      {number: 2, turnIndex: 1, question: '워크숍 시각?', answerPreview: '14:35', sourceTitles: ['JH_NotebookLM_Synthetic_Test(2).pdf'], citationCount: 1, verified: true},
    ],
  }, WORKER);
  assert.equal(candDone.status, 'completed');
  const candStatus = bridge.status({jobId: qCand.jobId}, () => CLAIMS, CHAT_A);
  assert.equal(candStatus.readbackStatus, 'candidates_found');
  assert.equal(candStatus.mobileText.stageLabel, '사용자 확인 필요');
  assert.ok(candStatus.mobileText.lines.some(l => l.includes('선택번호 1') && l.includes('turnIndex=0')));

  // Bare selectedTurnIndex without expectedQuestion is rejected to prevent list-order drift / number vs turnIndex confusion.
  const bareIndex = await bridge.submitDrive({
    operation: 'read_existing_answer',
    notebook: {title: NB_TITLE, url: NB_URL},
    selectedTurnIndex: 0,
  }, () => CLAIMS, CHAT_A);
  assert.equal(bareIndex.status, 'invalid_reuse_request');

  // Selected candidate with expectedQuestion passes queue validation; stale selection produces Korean reselection guidance.
  const pinnedPick = await bridge.submitDrive({
    operation: 'read_existing_answer',
    notebook: {title: NB_TITLE, url: NB_URL},
    selectedTurnIndex: 1,
    expectedQuestion: '워크숍 코드?',
  }, () => CLAIMS, CHAT_A);
  assert.equal(pinnedPick.status, 'queued');
  const claimedPick = q.claim(WORKER, REUSE_TRANSPORT);
  assert.equal(claimedPick.selectedTurnIndex, 1);
  assert.equal(claimedPick.expectedQuestion, '워크숍 코드?');
  assert.equal(q.complete({jobId: claimedPick.jobId, lease: claimedPick.lease, outcome: 'unverified', reason: 'candidate_selection_stale'}, WORKER).status, 'unverified');
  const staleStatus = bridge.status({jobId: pinnedPick.jobId}, () => CLAIMS, CHAT_A);
  assert.equal(staleStatus.status, 'unverified');
  assert.equal(staleStatus.reason, 'candidate_selection_stale');
  assert.equal(staleStatus.mobileText.stageLabel, '사용자 확인 필요');
  assert.match(staleStatus.mobileText.lines[0], /다시 조회한 뒤 선택/);

  // Cross-chat isolation: Chat B CANNOT read or resume Chat A's jobId!
  assert.equal(bridge.status({jobId: returned.jobId}, () => CLAIMS, CHAT_B).status, 'job_unavailable');
  assert.equal(bridge.status({operation: 'resume', jobId: returned.jobId}, () => CLAIMS, CHAT_B).status, 'job_unavailable');
  assert.equal(bridge.status({operation: 'resume'}, () => CLAIMS, CHAT_B).status, 'no_active_jobs');

  // Chat A CAN list and resume its own recent jobs!
  const listA = bridge.status({operation: 'resume'}, () => CLAIMS, CHAT_A);
  assert.equal(listA.status, 'session_jobs_listed');
  assert.equal(listA.jobs.length, 4);
  assert.ok(listA.jobs.some(j => j.jobId === returned.jobId && j.answerOrigin === 'existing_readback'));

  const resumedA = bridge.status({operation: 'resume', jobId: returned.jobId}, () => CLAIMS, CHAT_A);
  assert.equal(resumedA.status, 'completed');
  assert.equal(resumedA.resumed, true);
  assert.equal(resumedA.answer, '검증 코드: JH-NBLM-741926, 총합: 74');

  // Feature E: ask_existing_source requires explicit confirmReuse: true, blocks title mismatch, and deduplicates within same chat.
  const noConfirm = await bridge.submitDrive({
    operation: 'ask_existing_source',
    notebook: {title: NB_TITLE, url: NB_URL},
    sourceTitle: 'JH_NotebookLM_Synthetic_Test(2).pdf',
    question: '새로운 질문입니다',
  }, () => CLAIMS, CHAT_A);
  assert.equal(noConfirm.status, 'invalid_reuse_request');

  const mismatchedTitle = await bridge.submitDrive({
    operation: 'ask_existing_source',
    notebook: {title: NB_TITLE, url: NB_URL},
    sourceTitle: 'Other.pdf',
    source: {fileId: 'drive-1', fileName: 'JH_NotebookLM_Synthetic_Test(2).pdf', byteLength: 100, sha256: 'a'.repeat(64)},
    question: '새로운 질문입니다',
    confirmReuse: true,
  }, () => CLAIMS, CHAT_A);
  assert.equal(mismatchedTitle.status, 'invalid_reuse_request');

  const missing=await bridge.submitDrive({operation:'ask_existing_source',notebook:{title:NB_TITLE,url:NB_URL},
    sourceTitle:'sample.pdf',question:'test',confirmReuse:true},()=>CLAIMS,CHAT_A);
  assert.equal(missing.status,'invalid_reuse_request');
  const ask1 = await bridge.submitDrive({
    operation: 'ask_existing_source',
    notebook: {title: NB_TITLE, url: NB_URL},
    sourceTitle: 'JH_NotebookLM_Synthetic_Test(2).pdf',
    question: '새로운 질문입니다',
    source:{fileId:'drive-1',fileName:'JH_NotebookLM_Synthetic_Test(2).pdf',byteLength:100,sha256:'a'.repeat(64)},
    confirmReuse: true,
  }, () => CLAIMS, CHAT_A);
  assert.equal(ask1.status, 'queued');
  const askDup = await bridge.submitDrive({
    operation: 'ask_existing_source',
    notebook: {title: NB_TITLE, url: NB_URL},
    sourceTitle: 'JH_NotebookLM_Synthetic_Test(2).pdf',
    question: '새로운 질문입니다',
    source:{fileId:'drive-1',fileName:'JH_NotebookLM_Synthetic_Test(2).pdf',byteLength:100,sha256:'a'.repeat(64)},
    confirmReuse: true,
  }, () => CLAIMS, CHAT_A);
  assert.equal(askDup.jobId, ask1.jobId); // duplicate question prevented!

  // Expiry removes expired jobs from resume too.
  advance(3600_001);
  assert.equal(bridge.status({operation: 'resume', jobId: returned.jobId}, () => CLAIMS, CHAT_A).status, 'job_unavailable');
  assert.equal(bridge.status({operation: 'resume'}, () => CLAIMS, CHAT_A).status, 'no_active_jobs');
});
