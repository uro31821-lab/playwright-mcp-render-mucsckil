import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {existsSync, mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {
  buildNotebookUrlForSlot,
  classifyNotebookPage,
  evidenceMatchesOwner,
  inspectNotebookUiCompatibility,
  resolveOwnerAccount,
} from './account-resolver.mjs';
import {
  SOURCE_REUSE_STATES,
  askExistingNotebookSource,
  classifyExistingSource,
  classifyLiveSource,
  discoverOwnerNotebooks,
  inspectNotebookSources,
  matchNotebooks,
  ownerDigest,
  readExistingNotebookAnswers,
  verifyNotebookTargetAndSharing,
  readSourceLedger,
  recordSourceReceipt,
} from './notebook-reuse.mjs';
import {executeReuseJob} from './worker.mjs';
import {cleanAnswerText, extractCitationPage} from './session.mjs';
import {classifyDriveError, diagnoseDriveOAuthHealth, saveDriveOAuthRecord} from './drive-oauth.mjs';
import {bindPrivateDriveTransport, REUSE_TRANSPORT} from './drive-handoff.mjs';

async function loadPlaywright() {
  try {
    return await import('playwright');
  } catch (err) {
    const candidates = [
      process.env.JH_STATION_BUNDLED_TEST_ROOT && join(process.env.JH_STATION_BUNDLED_TEST_ROOT, 'runtime', 'node_modules', 'playwright', 'index.js'),
      process.env.JH_LOCAL_PLAYWRIGHT_DIR && join(process.env.JH_LOCAL_PLAYWRIGHT_DIR, 'playwright', 'index.js'),
    ].filter(Boolean);
    for (const candidate of candidates) {
      if (existsSync(candidate)) {
        const req = createRequire(import.meta.url);
        return req(candidate);
      }
    }
    throw err;
  }
}

const OWNER = 'owner@example.test';
const OTHER = 'other@example.test';
const NB_ID = '0ecede3e-c64d-4c5d-8ccd-913eb296a062';
const NB_URL = `https://notebook.google.com/notebook/${NB_ID}`;
const SHA_A = createHash('sha256').update('synthetic-pdf-v1').digest('hex');
const SHA_B = createHash('sha256').update('synthetic-pdf-v2').digest('hex');
const runBrowser = process.env.CI === 'true' || !!process.env.CHROME_BIN;

test('Feature A: account URL builder and page classifier never hardcode authuser and handle ?pli=1 redirects', () => {
  assert.equal(buildNotebookUrlForSlot('home'), 'https://notebook.google.com/');
  assert.equal(buildNotebookUrlForSlot('home', {authUser: 2}), 'https://notebook.google.com/?authuser=2');
  assert.equal(buildNotebookUrlForSlot(NB_ID, {authUser: 0}), `https://notebook.google.com/notebook/${NB_ID}?authuser=0`);
  assert.equal(buildNotebookUrlForSlot(NB_URL + '?authuser=9', {authUser: 2}), `https://notebook.google.com/notebook/${NB_ID}?authuser=2`);
  assert.equal(classifyNotebookPage('https://notebook.google.com/?pli=1'), 'notebook_home');
  assert.equal(classifyNotebookPage('https://notebooklm.google.com/?authuser=2'), 'notebook_home');
  assert.equal(classifyNotebookPage('https://accounts.google.com/v3/signin'), 'google_sign_in_required');
  assert.equal(classifyNotebookPage('https://accounts.google.com/AccountChooser'), 'google_account_selection_required');

  // Strict owner evidence matching: display name alone or competing emails are rejected.
  assert.equal(evidenceMatchesOwner({found: true, ambiguous: false, hasParenthesizedEmail: true, parenthesizedEmail: OWNER, emails: [OWNER]}, OWNER), true);
  assert.equal(evidenceMatchesOwner({found: true, ambiguous: true, hasParenthesizedEmail: false, parenthesizedEmail: null, emails: []}, OWNER), false);
  assert.equal(evidenceMatchesOwner({found: true, ambiguous: true, hasParenthesizedEmail: true, parenthesizedEmail: OWNER, emails: [OWNER, OTHER]}, OWNER), false);
  assert.equal(evidenceMatchesOwner({found: true, ambiguous: false, hasParenthesizedEmail: true, parenthesizedEmail: OTHER, emails: [OTHER]}, OWNER), false);
});

test('Feature B: notebook matching supports exact ID, exact title, partial title, numbered candidates and never creates a notebook', () => {
  const notebooks = [
    {notebookId: NB_ID, title: 'JH 개인 연결 시험 2', url: NB_URL, sourceCount: 2},
    {notebookId: '11111111-2222-4333-8444-555555555555', title: '폭풍의 언덕 26장 분석', url: 'https://notebook.google.com/notebook/11111111-2222-4333-8444-555555555555', sourceCount: 3},
    {notebookId: '22222222-2222-4333-8444-555555555555', title: '폭풍의 언덕 전체 정리', url: 'https://notebook.google.com/notebook/22222222-2222-4333-8444-555555555555', sourceCount: 5},
  ];
  const exact = matchNotebooks(notebooks, {title: 'JH 개인 연결 시험 2'});
  assert.equal(exact.status, 'exact_match');
  assert.equal(exact.selected.notebookId, NB_ID);
  assert.equal(exact.requiresUserChoice, false);
  assert.equal(exact.createsNewNotebook, false);

  const partialSingle = matchNotebooks(notebooks, {query: '26장'});
  assert.equal(partialSingle.status, 'exact_match');
  assert.equal(partialSingle.selected.title, '폭풍의 언덕 26장 분석');

  const multi = matchNotebooks(notebooks, {query: '폭풍의 언덕'});
  assert.equal(multi.status, 'candidates_found');
  assert.equal(multi.requiresUserChoice, true);
  assert.equal(multi.selected, null);
  assert.deepEqual(multi.candidates.map(c => c.number), [1, 2]);
  assert.equal(multi.createsNewNotebook, false);

  const missing = matchNotebooks(notebooks, {query: '존재하지 않는 노트북'});
  assert.equal(missing.status, 'not_found');
  assert.equal(missing.createsNewNotebook, false);
});

test('Feature C: source classification distinguishes all 6 reuse states and refuses filename-only confirmation', t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'jh-ledger-')));
  t.after(() => rmSync(dir, {recursive: true, force: true}));

  const existing = [{title: 'Sample.pdf', sourceId: 'src-1', sourceKind: 'drive_pdf', checked: true}];

  // 1. New source (not in notebook)
  const sNew = classifyExistingSource({ownerEmail: OWNER, notebookId: NB_ID, existingSources: existing, candidate: {fileName: 'Other.pdf', byteLength: 100, sha256: SHA_A}});
  assert.equal(sNew.code, SOURCE_REUSE_STATES.NEW_SOURCE.code);
  assert.equal(sNew.labelKo, '신규 자료');

  // 2. Filename only (no hash/receipt) -> identity_unverifiable (NEVER confirmed by filename alone!)
  const sFilenameOnly = classifyExistingSource({ownerEmail: OWNER, notebookId: NB_ID, existingSources: existing, candidate: {fileName: 'Sample.pdf'}});
  assert.equal(sFilenameOnly.code, SOURCE_REUSE_STATES.IDENTITY_UNVERIFIABLE.code);
  assert.equal(sFilenameOnly.labelKo, '동일성 검증 불가');
  assert.equal(sFilenameOnly.reuseAllowed, false);
  assert.equal(sFilenameOnly.reuploadBlocked, true);

  // 3. Same name + Drive metadata, but no receipt yet -> existing_candidate_found (requires confirmation)
  const sCandidate = classifyExistingSource({
    ownerEmail: OWNER, notebookId: NB_ID, existingSources: existing,
    candidate: {fileName: 'Sample.pdf', fileId: 'drive-1', byteLength: 27144, sha256: SHA_A},
    driveVerified: true, quoteCorroborated: true,
  });
  assert.equal(sCandidate.code, SOURCE_REUSE_STATES.EXISTING_CANDIDATE_FOUND.code);
  assert.equal(sCandidate.labelKo, '기존 등록 후보 발견');
  assert.equal(sCandidate.requiresUserConfirmation, true);
  assert.equal(sCandidate.reuploadBlocked, true);

  // Record a verified receipt into local source-ledger.json
  recordSourceReceipt(dir, {
    ownerEmail: OWNER, notebookId: NB_ID, sourceId: 'src-1', driveFileId: 'drive-1',
    fileName: 'Sample.pdf', byteLength: 27144, sha256: SHA_A,
  });
  const receipts = readSourceLedger(dir);
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].ownerHash, ownerDigest(OWNER));

  // 4. Exact original match with receipt -> exact_original_verified
  const sExact = classifyExistingSource({
    ownerEmail: OWNER, notebookId: NB_ID, existingSources: existing,
    candidate: {fileName: 'Sample.pdf', fileId: 'drive-1', byteLength: 27144, sha256: SHA_A},
    receipts, driveVerified: true,
  });
  assert.equal(sExact.code, SOURCE_REUSE_STATES.EXACT_ORIGINAL_VERIFIED.code);
  assert.equal(sExact.labelKo, '기존 원본 일치 확인');
  assert.equal(sExact.reuseAllowed, true);
  assert.equal(sExact.reuploadBlocked, true);

  // 5. Same name but different SHA-256 -> same_name_different_source (blocks overwrite & delete)
  const sDiff = classifyExistingSource({
    ownerEmail: OWNER, notebookId: NB_ID, existingSources: existing,
    candidate: {fileName: 'Sample.pdf', fileId: 'drive-1', byteLength: 27144, sha256: SHA_B},
    receipts,
  });
  assert.equal(sDiff.code, SOURCE_REUSE_STATES.SAME_NAME_DIFFERENT_SOURCE.code);
  assert.equal(sDiff.labelKo, '동일 이름이지만 다른 자료');
  assert.equal(sDiff.reuseAllowed, false);
  assert.equal(sDiff.overwriteBlocked, true);
  assert.equal(sDiff.deleteBlocked, true);

  // 6. Multiple duplicate-named sources -> user_confirmation_required
  const sMulti = classifyExistingSource({
    ownerEmail: OWNER, notebookId: NB_ID,
    existingSources: [existing[0], {title: 'Sample.pdf', sourceId: 'src-2', sourceKind: 'uploaded_pdf', checked: false}],
    candidate: {fileName: 'Sample.pdf', byteLength: 27144, sha256: SHA_A},
    receipts,
  });
  assert.equal(sMulti.code, SOURCE_REUSE_STATES.USER_CONFIRMATION_REQUIRED.code);
  assert.equal(sMulti.labelKo, '사용자 확인 필요');
});

test('Feature D helpers: answer cleaning strips Thoughts chrome and page extraction defaults to 미확인', () => {
  assert.equal(cleanAnswerText('Thoughts expand_more 검증 코드: JH-NBLM-741926'), '검증 코드: JH-NBLM-741926');
  assert.equal(cleanAnswerText('생각 과정 expand_more 답변 본문'), '답변 본문');
  assert.equal(extractCitationPage('Page 12\nSome cited quote'), '12');
  assert.equal(extractCitationPage('3페이지\n인용 원문'), '3');
  assert.equal(extractCitationPage('No page number shown here'), '미확인');
});

test('Feature G: OAuth expiry diagnostics, error classification, and graceful transport downgrade', async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'jh-oauth-diag-')));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const settings = {dir, ownerEmail: OWNER};
  const fakeDpapi = (action, data) => data;

  assert.equal(diagnoseDriveOAuthHealth(settings, {dpapi: fakeDpapi, platform: 'linux'}).status, 'drive_oauth_not_enrolled');

  const enrolledAt = 1_700_000_000_000;
  saveDriveOAuthRecord(settings, {
    version: 1, ownerEmail: OWNER, clientId: 'cid.apps.googleusercontent.com',
    refreshToken: 'refresh-synthetic', scope: 'https://www.googleapis.com/auth/drive.readonly',
    enrolledAt,
  }, {dpapi: fakeDpapi, platform: 'linux'});

  const day1 = diagnoseDriveOAuthHealth(settings, {dpapi: fakeDpapi, platform: 'linux', now: () => enrolledAt + 1 * 86400_000});
  assert.equal(day1.status, 'enrolled_healthy');
  assert.equal(day1.testingAppExpiryRisk, true);
  assert.equal(day1.affectsLegacyAttachmentPdf, false);
  assert.equal(day1.affectsPublicWeb, false);
  assert.equal(day1.appPublishingChanged, false);

  const day6 = diagnoseDriveOAuthHealth(settings, {dpapi: fakeDpapi, platform: 'linux', now: () => enrolledAt + 6 * 86400_000});
  assert.equal(day6.status, 'refresh_expiry_warning');
  assert.equal(day6.expiryWarningSoon, true);

  const day8 = diagnoseDriveOAuthHealth(settings, {dpapi: fakeDpapi, platform: 'linux', now: () => enrolledAt + 8 * 86400_000});
  assert.equal(day8.status, 'refresh_expiry_risk_high');
  assert.equal(day8.refreshLikelyExpired, true);

  assert.equal(classifyDriveError(Error('drive_owner_unverified')).category, 'oauth_token_expired_or_revoked');
  assert.equal(classifyDriveError(Error('drive_read_unavailable')).transient, true);

  // Graceful downgrade when Phase 2 worker polls an older PR #341 server that rejects private_drive_reuse_v2.
  const seenTransports = [];
  const drive = {
    about: {get: async () => ({data: {user: {emailAddress: OWNER, me: true}}})},
    files: {get: async () => { throw Error('unused'); }},
    permissions: {list: async () => { throw Error('unused'); }},
  };
  const wrapped = bindPrivateDriveTransport({
    drive, settings, transport: REUSE_TRANSPORT,
    post: async msg => {
      seenTransports.push(msg.transport ?? null);
      if (msg.transport === REUSE_TRANSPORT) throw Error('worker_poll_rejected');
      return {status: 'idle', claimPerformed: false, startsNewWork: false};
    },
  });
  const res = await wrapped({operation: 'ready_poll'});
  assert.equal(res.status, 'idle');
  assert.deepEqual(seenTransports, [REUSE_TRANSPORT, 'private_drive_v1']);
});

test('Features A, B, C, D, E end-to-end synthetic Chromium DOM verification (happy paths and security gates)',
  {skip: !runBrowser ? 'Actual Chromium NOT_RUN locally; required in CI' : false, timeout: 180000}, async t => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'jh-phase2-chromium-')));
    t.after(() => rmSync(dir, {recursive: true, force: true}));
    const {chromium} = await loadPlaywright();
    const browser = await chromium.launch({
      headless: true,
      ...(process.env.CHROME_BIN ? {executablePath: process.env.CHROME_BIN} : {channel: 'chrome'}),
      args: ['--disable-background-networking', '--disable-component-update'],
    });
    try {
      const context = await browser.newContext();
      const homeHtmlFor = email => `
        <a href="#" aria-label="Google 계정: User (${email})">Account</a>
        <div class="featured-projects-container">
          <project-button><mat-card class="featured-project-card"><a href="/notebook/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa">public Featured Book</a></mat-card></project-button>
        </div>
        ${email === OWNER ? `
          <project-button>
            <a href="/notebook/${NB_ID}"></a>
            <span class="project-button-title">JH 개인 연결 시험 2</span>
            <span>소스 2개</span>
          </project-button>
          <project-button>
            <a href="/notebook/11111111-2222-4333-8444-555555555555"></a>
            <span class="project-button-title">폭풍의 언덕 26장</span>
            <span>소스 1개</span>
          </project-button>
        ` : ''}`;

      let shareMode = 'restricted';
      let redirectToOtherOnSecondNav = false;
      let navCount = 0;
      const notebookHtml = () => `
        <a href="#" aria-label="Google 계정: Owner (${OWNER})">Account</a>
        <input id="nbTitle" value="JH 개인 연결 시험 2" style="width:200px;height:24px" />
        <button id="shareBtn">노트북 공유</button>
        <div id="sources">
          <div class="single-source-container" data-testid="source-item" data-source-id="src-stable-1" id="transient-dom-1">
            <div class="single-source-container">
              drive_pdf <button aria-label="JH_NotebookLM_Synthetic_Test(2).pdf"></button>
              <input type="checkbox" aria-label="JH_NotebookLM_Synthetic_Test(2).pdf 선택" checked />
            </div>
          </div>
          <div class="single-source-container" data-testid="source-item" id="transient-only-2">
            drive_pdf <button aria-label="JH-Drive-PDF-EB71AE.pdf"></button>
            <input type="checkbox" aria-label="JH-Drive-PDF-EB71AE.pdf 선택" checked />
          </div>
        </div>
        <div id="chat">
          <chat-message><div class="from-user-message-inner-content"><div role="heading">워크숍 검증 코드와 합계를 알려줘</div></div></chat-message>
          <chat-message><div class="to-user-message-inner-content"><div class="message-text-content">
            <labs-tailwind-doc-viewer>Thoughts expand_more 검증 코드: JH-NBLM-741926, 총합: 74
              <button aria-label="1: JH_NotebookLM_Synthetic_Test(2).pdf" data-quote="The verification code is JH-NBLM-741926." data-title="JH_NotebookLM_Synthetic_Test(2).pdf">1</button>
              <button class="citation-marker" data-quote="Total 74." data-title="JH_NotebookLM_Synthetic_Test(2).pdf">2</button>
            </labs-tailwind-doc-viewer>
          </div></div></chat-message>
          <chat-message><div class="from-user-message-inner-content"><div role="heading">워크숍 시작 시각은 몇 시인가요?</div></div></chat-message>
          <chat-message><div class="to-user-message-inner-content"><div class="message-text-content">
            <labs-tailwind-doc-viewer>가상 워크숍 시작 시각은 14:35입니다.
              <button class="citation-marker" data-quote="The fictional workshop begins at 14:35." data-title="JH_NotebookLM_Synthetic_Test(2).pdf">1</button>
            </labs-tailwind-doc-viewer>
          </div></div></chat-message>
        </div>
        <div class="composer">
          <textarea role="textbox" aria-label="쿼리 상자"></textarea>
          <button id="submitBtn" aria-label="제출">제출</button>
        </div>
        <script>
          window.__shareMode = '${shareMode}';
          window.__submitCount = 0;
          window.__suppressReply = false;
          document.getElementById('shareBtn').onclick = () => {
            const d = document.createElement('mat-dialog-container');
            const access = window.__shareMode === 'restricted' ? '제한됨' : '링크가 있는 모든 사용자';
            d.innerHTML = '<div class="recipient-email">${OWNER}</div><div role="combobox">' + access + '</div><div role="combobox">소유자</div><button>닫기</button>';
            d.querySelector('button').onclick = () => {
              d.remove();
              if (${redirectToOtherOnSecondNav}) history.replaceState(null, '', '/notebook/${otherNbId}');
            };
            document.body.append(d);
          };
          document.addEventListener('click', e => {
            const b = e.target.closest('button.citation-marker, button[aria-label*="JH_NotebookLM_Synthetic_Test"], button[aria-label*="other.pdf"]');
            if (!b || !b.dataset.title) return;
            document.querySelectorAll('nb-popover-content').forEach(x => x.remove());
            const p = document.createElement('nb-popover-content');
            p.className = 'citation-tooltip';
            p.innerHTML = '<div class="citation-tooltip-title"></div><div class="citation-tooltip-text"></div>';
            p.querySelector('.citation-tooltip-title').textContent = b.dataset.title;
            p.querySelector('.citation-tooltip-text').textContent = b.dataset.quote;
            document.body.append(p);
          });
          document.addEventListener('keydown', e => {
            if (e.key === 'Escape') document.querySelectorAll('nb-popover-content').forEach(x => x.remove());
          });
          document.getElementById('submitBtn').onclick = () => {
            window.__submitCount++;
            if (window.__suppressReply) return;
            const q = document.querySelector('textarea').value;
            const chat = document.getElementById('chat');
            const u = document.createElement('chat-message');
            u.innerHTML = '<div class="from-user-message-inner-content"><div role="heading"></div></div>';
            u.querySelector('[role="heading"]').textContent = q;
            const a = document.createElement('chat-message');
            a.innerHTML = '<div class="to-user-message-inner-content"><div class="message-text-content"><labs-tailwind-doc-viewer>신규 답변: Batch A는 17입니다. <button class="citation-marker" data-quote="Batch A is 17." data-title="JH_NotebookLM_Synthetic_Test(2).pdf">1</button></labs-tailwind-doc-viewer></div></div>';
            chat.append(u, a);
          };
        </script>`;

      const otherNbId = '22222222-3333-4444-8555-666666666666';
      await context.route('**/*', async route => {
        const u = new URL(route.request().url());
        if (u.hostname === 'gemini.google.com') {
          return route.fulfill({status: 200, contentType: 'text/html; charset=utf-8', body: `<a href="#" aria-label="Google 계정: Owner (${OWNER})">Account</a>`});
        }
        if (u.pathname === '/' || u.pathname === '') {
          const slot = u.searchParams.get('authuser');
          const active = slot === '2' ? OWNER : OTHER;
          return route.fulfill({status: 200, contentType: 'text/html; charset=utf-8', body: homeHtmlFor(active)});
        }
        if (u.pathname === `/notebook/${NB_ID}` || u.pathname === `/notebook/${otherNbId}`) {
          navCount++;
          return route.fulfill({status: 200, contentType: 'text/html; charset=utf-8', body: notebookHtml()});
        }
        return route.abort();
      });

      const page = await context.newPage();
      const gemini = await context.newPage();
      await gemini.goto('https://gemini.google.com/app');

      // Feature A + B: Dynamic multi-account discovery finds owner at slot 2 without hardcoding!
      const discovery = await discoverOwnerNotebooks(page, {ownerEmail: OWNER, query: 'JH 개인 연결 시험 2'});
      assert.equal(discovery.outcome, 'completed');
      assert.equal(discovery.account.status, 'owner_account_switch_verified');
      assert.equal(discovery.account.resolvedAuthUser, '2');
      assert.equal(discovery.selected.notebookId, NB_ID);
      assert.equal(discovery.totalNotebooks, 2);

      // Navigate to discovered target notebook and verify nested DOM dedupe + no transient DOM id leakage!
      await page.goto(discovery.selected.url);
      const ui = await inspectNotebookUiCompatibility(page);
      assert.equal(ui.compatible, true);
      const initialSources = await inspectNotebookSources(page);
      assert.equal(initialSources.length, 2, 'nested container deduplicated without dropping distinct rows');
      assert.equal(initialSources[0].sourceId, 'src-stable-1');
      assert.equal(initialSources[1].sourceId, null, 'transient DOM id must never become permanent sourceId');

      const nbSettings = {dir, ownerEmail: OWNER, notebookUrl: discovery.selected.url, notebookTitle: 'JH 개인 연결 시험 2'};

      // §2.1 find_source security gates: unverified sharing MUST NOT return sources!
      shareMode = 'public';
      const findUnshared = await executeReuseJob(page, gemini, nbSettings, {
        reuseOperation: 'find_source',
        notebook: {url: discovery.selected.url, title: 'JH 개인 연결 시험 2'},
        sourceTitle: 'JH_NotebookLM_Synthetic_Test(2).pdf',
      }, null);
      assert.equal(findUnshared.outcome, 'unverified');
      assert.equal(findUnshared.reason, 'sharing_unverified');
      assert.equal(findUnshared.existingSources, undefined, 'unverified find_source must not leak source list');

      // §2.1 find_source target switch mid-operation MUST NOT return sources!
      shareMode = 'restricted';
      redirectToOtherOnSecondNav = true;
      const findSwitched = await executeReuseJob(page, gemini, nbSettings, {
        reuseOperation: 'find_source',
        notebook: {url: discovery.selected.url, title: 'JH 개인 연결 시험 2'},
        sourceTitle: 'JH_NotebookLM_Synthetic_Test(2).pdf',
      }, null);
      redirectToOtherOnSecondNav = false;
      assert.equal(findSwitched.outcome, 'unverified');
      assert.equal(findSwitched.reason, 'other_provider_page');
      assert.equal(findSwitched.existingSources, undefined);

      // §2.1 find_source happy path: restricted share verified -> returns sources!
      const findOk = await executeReuseJob(page, gemini, nbSettings, {
        reuseOperation: 'find_source',
        notebook: {url: discovery.selected.url, title: 'JH 개인 연결 시험 2'},
        sourceTitle: 'JH_NotebookLM_Synthetic_Test(2).pdf',
      }, null);
      assert.equal(findOk.outcome, 'completed');
      assert.equal(findOk.restricted, true);
      assert.equal(findOk.existingSources.length, 2);

      // Simulate the account header being ready before the notebook title.
      await page.evaluate(() => {
        const title = document.getElementById('nbTitle');
        const saved = title.value;
        const search = document.createElement('input');
        search.type = 'text';
        search.setAttribute('role', 'searchbox');
        search.value = saved;
        search.id = 'title-load-search';
        title.before(search);
        title.value = '';
        setTimeout(() => { title.value = saved; }, 500);
      });
      const delayedTarget = await verifyNotebookTargetAndSharing(page, {
        ownerEmail: OWNER, expectedNotebookUrl: discovery.selected.url,
        expectedNotebookTitle: 'JH 개인 연결 시험 2', requirePrivateShare: true,
      });
      assert.equal(delayedTarget.notebookTitle, 'JH 개인 연결 시험 2');
      assert.equal(await page.locator('#nbTitle').inputValue(), 'JH 개인 연결 시험 2');
      await page.evaluate(() => document.getElementById('title-load-search').remove());

      // §2.3 read_existing_answer: partial questionQuery matching 2 turns MUST return numbered candidates, NOT arbitrarily pick latest!
      const multiMatch = await readExistingNotebookAnswers(page, {
        ownerEmail: OWNER,
        expectedNotebookUrl: discovery.selected.url,
        expectedNotebookTitle: 'JH 개인 연결 시험 2',
        targetSourceTitle: 'JH_NotebookLM_Synthetic_Test(2).pdf',
        questionQuery: '워크숍',
      });
      assert.equal(multiMatch.outcome, 'completed');
      assert.equal(multiMatch.readbackStatus, 'candidates_found');
      assert.equal(multiMatch.requiresUserChoice, true);
      assert.equal(multiMatch.candidates.length, 2);
      assert.deepEqual(multiMatch.candidates.map(c => c.number), [1, 2]);

      // §2.3 read_existing_answer: selecting turn 0 with exact expectedQuestion checks MIXED citation button formats without duplicates!
      const turn0WithOriginal = await readExistingNotebookAnswers(page, {
        ownerEmail: OWNER,
        expectedNotebookUrl: discovery.selected.url,
        expectedNotebookTitle: 'JH 개인 연결 시험 2',
        targetSourceTitle: 'JH_NotebookLM_Synthetic_Test(2).pdf',
        originalText: 'The verification code is JH-NBLM-741926. Total 74.',
        selectedTurnIndex: 0,
        expectedQuestion: '워크숍 검증 코드와 합계를 알려줘',
      });
      assert.equal(turn0WithOriginal.outcome, 'completed');
      assert.equal(turn0WithOriginal.readbackStatus, 'verified_answer');
      assert.equal(turn0WithOriginal.originalVerified, true);
      assert.equal(turn0WithOriginal.originalVerificationStatus, 'verified_against_original');
      assert.equal(turn0WithOriginal.citations.length, 2, 'both labeled and citation-marker citations must be verified');

      // §3 Final review Chromium DOM gates:
      // (a) Candidate selection mismatch (confusing display number 1 with turnIndex 1, or shifted list) -> candidate_selection_stale + requiresReselection
      const staleExpected = await readExistingNotebookAnswers(page, {
        ownerEmail: OWNER,
        expectedNotebookUrl: discovery.selected.url,
        expectedNotebookTitle: 'JH 개인 연결 시험 2',
        targetSourceTitle: 'JH_NotebookLM_Synthetic_Test(2).pdf',
        selectedTurnIndex: 1,
        expectedQuestion: '워크숍 검증 코드와 합계를 알려줘',
      });
      assert.equal(staleExpected.outcome, 'unverified');
      assert.equal(staleExpected.reason, 'candidate_selection_stale');
      assert.equal(staleExpected.requiresReselection, true);
      assert.equal(staleExpected.askedNewQuestion, false);

      // (b) Selected index conflicting with questionQuery -> unverified (candidate_selection_stale)
      const staleQuery = await readExistingNotebookAnswers(page, {
        ownerEmail: OWNER,
        expectedNotebookUrl: discovery.selected.url,
        expectedNotebookTitle: 'JH 개인 연결 시험 2',
        targetSourceTitle: 'JH_NotebookLM_Synthetic_Test(2).pdf',
        selectedTurnIndex: 0,
        questionQuery: '시작 시각',
      });
      assert.equal(staleQuery.outcome, 'unverified');
      assert.equal(staleQuery.reason, 'candidate_selection_stale');
      assert.equal(staleQuery.requiresReselection, true);

      // (c) Latest answer with ZERO citations in real Chromium DOM MUST NOT silently return earlier cited answer!
      await page.evaluate(() => {
        const chat = document.getElementById('chat');
        const u = document.createElement('chat-message');
        u.setAttribute('data-temp-uncited', '1');
        u.innerHTML = '<div class="from-user-message-inner-content"><div role="heading">인용 없는 최신 질문</div></div>';
        const a = document.createElement('chat-message');
        a.setAttribute('data-temp-uncited', '1');
        a.innerHTML = '<div class="to-user-message-inner-content"><div class="message-text-content"><labs-tailwind-doc-viewer>인용이 전혀 없는 최신 답변입니다.</labs-tailwind-doc-viewer></div></div>';
        chat.append(u, a);
      });
      const uncitedLatestDom = await readExistingNotebookAnswers(page, {
        ownerEmail: OWNER,
        expectedNotebookUrl: discovery.selected.url,
        expectedNotebookTitle: 'JH 개인 연결 시험 2',
        targetSourceTitle: 'JH_NotebookLM_Synthetic_Test(2).pdf',
      });
      assert.equal(uncitedLatestDom.outcome, 'unverified');
      assert.equal(uncitedLatestDom.reason, 'latest_answer_unverified');
      assert.equal(uncitedLatestDom.askedNewQuestion, false);
      assert.equal(await page.evaluate(() => window.__submitCount), 0, 'all readback checks must perform 0 submissions');
      assert.equal((await inspectNotebookSources(page)).length, 2, 'all readback checks must perform 0 uploads');
      await page.evaluate(() => { document.querySelectorAll('[data-temp-uncited="1"]').forEach(el => el.remove()); });

      // §2.3 read_existing_answer: without originalText -> originalVerified MUST be false (citation_observed_only)!
      const turn0NoOriginal = await readExistingNotebookAnswers(page, {
        ownerEmail: OWNER,
        expectedNotebookUrl: discovery.selected.url,
        expectedNotebookTitle: 'JH 개인 연결 시험 2',
        targetSourceTitle: 'JH_NotebookLM_Synthetic_Test(2).pdf',
        selectedTurnIndex: 0,
      });
      assert.equal(turn0NoOriginal.outcome, 'completed');
      assert.equal(turn0NoOriginal.originalVerified, false);
      assert.equal(turn0NoOriginal.originalVerificationStatus, 'citation_observed_only');

      // §2.3 read_existing_answer: latest turn fails verification (unmatched original) -> MUST NOT fall back to older verified turn!
      const latestFailed = await readExistingNotebookAnswers(page, {
        ownerEmail: OWNER,
        expectedNotebookUrl: discovery.selected.url,
        expectedNotebookTitle: 'JH 개인 연결 시험 2',
        targetSourceTitle: 'JH_NotebookLM_Synthetic_Test(2).pdf',
        originalText: 'The verification code is JH-NBLM-741926. Total 74.', // matches turn 0, NOT latest turn 1 (14:35)!
      });
      assert.equal(latestFailed.outcome, 'unverified');
      assert.equal(latestFailed.reason, 'latest_answer_unverified');

      // §2.2 ask_existing_source negative gates: ALL must exit with ZERO question submissions!
      let submitsBefore = await page.evaluate(() => window.__submitCount);
      // (a) Manual / receipt-less source blocked for questioning (even though read_existing_answer worked!)
      await assert.rejects(
        askExistingNotebookSource(page, gemini, nbSettings, {
          fileName: 'JH_NotebookLM_Synthetic_Test(2).pdf',
          question: 'Batch A 값을 알려줘',
          confirmReuse: true,
          driveSource: {fileId: 'drive-1', fileName: 'JH_NotebookLM_Synthetic_Test(2).pdf', byteLength: 27144, sha256: SHA_A},
        }),
        /existing_source_identity_unverified/
      );
      // (b) Mismatched title vs original driveSource blocked
      await assert.rejects(
        askExistingNotebookSource(page, gemini, nbSettings, {
          fileName: 'DifferentName.pdf',
          question: 'Batch A 값을 알려줘',
          confirmReuse: true,
          driveSource: {fileId: 'drive-1', fileName: 'JH_NotebookLM_Synthetic_Test(2).pdf', byteLength: 27144, sha256: SHA_A},
        }),
        /invalid_existing_source_job/
      );
      // Synthetic source-bound PDF, never an external download or a fabricated ledger entry.
      const fileName = 'JH_NotebookLM_Synthetic_Test(2).pdf';
      const pdf = '%PDF-1.4 synthetic fixture';
      const drive = {fileName, fileId:'drive-1', byteLength:pdf.length,
        sha256:createHash('sha256').update(pdf).digest('hex')};
      const inspectProof = async (receipts = []) => classifyLiveSource(page, {
        ownerEmail:OWNER, notebookId:NB_ID, existingSources:await inspectNotebookSources(page),
        candidate:drive, receipts, driveVerified:true,
      });
      assert.equal((await inspectProof()).reuseAllowed, false);
      await page.evaluate(({pdf,fileName}) => {
        const row = document.querySelector('#transient-dom-1');
        const nested = row.querySelector('.single-source-container');
        nested.dataset.sourceId = row.dataset.sourceId;
        row.removeAttribute('data-source-id');
        const a = document.createElement('a');
        a.textContent = 'PDF';
        a.download = fileName;
        a.href = URL.createObjectURL(new Blob([pdf], {type:'application/pdf'}));
        nested.append(a);
      }, {pdf,fileName});
      const proven = await inspectProof();
      assert.equal(proven.reason, 'live_source_bytes_match_verified_drive');
      assert.equal(proven.reuseAllowed, true);
      assert.equal(proven.checks.receiptMatched, false);
      assert.equal(proven.requiresUserConfirmation, true);
      assert.equal((await inspectProof([{ownerHash:ownerDigest(OWNER),notebookId:NB_ID,
        sourceId:'src-stable-1', fileName:'other.pdf', driveFileId:'other', sha256:SHA_B}])).reuseAllowed,false);
      const liveJob = {fileName, driveSource:drive, question:'Synthetic byte check', confirmReuse:true};
      await page.evaluate(() => {
        const a = document.querySelector('a[download]');
        window.originalLink = a.href;
        document.querySelector('textarea').addEventListener('input', () => {
          a.href = URL.createObjectURL(new Blob(['%PDF-1.4 synthetic fixturX'],{type:'application/pdf'}));
        },{once:true});
      });
      await assert.rejects(askExistingNotebookSource(page,gemini,nbSettings,liveJob,'Batch A is 17.'),
        /existing_source_identity_unverified/);
      assert.equal((await inspectProof()).reason,'source_pdf_hash_mismatch');
      assert.equal(await page.evaluate(() => window.__submitCount),submitsBefore);
      await page.evaluate(() => {
        const a=document.querySelector('a[download]');
        a.href=window.originalLink;
        document.querySelector('textarea').value='';
      });
      const liveAnswer = await askExistingNotebookSource(page,gemini,nbSettings,liveJob,'Batch A is 17.');
      assert.equal(liveAnswer.outcome,'completed');
      assert.equal(liveAnswer.uploadedNewSource,false);
      assert.deepEqual(readSourceLedger(dir),[]);
      assert.equal(await page.evaluate(() => window.__submitCount),submitsBefore + 1);
      await page.evaluate(() => {
        const row = document.querySelector('#transient-dom-1');
        row.dataset.sourceId = 'src-stable-1';
        row.querySelector('.single-source-container').removeAttribute('data-source-id');
        row.querySelector('a[download]').remove();
      });
      submitsBefore++;
      // Record a conflicting receipt (SHA_B) -> conflicting version blocked!
      recordSourceReceipt(dir, {
        ownerEmail: OWNER, notebookId: NB_ID, sourceId: 'src-stable-1', driveFileId: 'drive-1',
        fileName: 'JH_NotebookLM_Synthetic_Test(2).pdf', byteLength: 27144, sha256: SHA_B,
      });
      await assert.rejects(
        askExistingNotebookSource(page, gemini, nbSettings, {
          fileName: 'JH_NotebookLM_Synthetic_Test(2).pdf',
          question: 'Batch A 값을 알려줘',
          confirmReuse: true,
          driveSource: {fileId: 'drive-1', fileName: 'JH_NotebookLM_Synthetic_Test(2).pdf', byteLength: 27144, sha256: SHA_A},
        }),
        /existing_source_identity_unverified/
      );
      // Add a duplicate-named sibling source row -> duplicate candidate blocked!
      await page.evaluate(() => {
        const dup = document.createElement('div');
        dup.className = 'single-source-container';
        dup.setAttribute('data-testid', 'source-item');
        dup.setAttribute('data-source-id', 'src-stable-dup');
        dup.innerHTML = 'drive_pdf <button aria-label="JH_NotebookLM_Synthetic_Test(2).pdf"></button><input type="checkbox" aria-label="JH_NotebookLM_Synthetic_Test(2).pdf 선택" />';
        document.getElementById('sources').append(dup);
      });
      await assert.rejects(
        askExistingNotebookSource(page, gemini, nbSettings, {
          fileName: 'JH_NotebookLM_Synthetic_Test(2).pdf',
          question: 'Batch A 값을 알려줘',
          confirmReuse: true,
          driveSource: {fileId: 'drive-1', fileName: 'JH_NotebookLM_Synthetic_Test(2).pdf', byteLength: 27144, sha256: SHA_B},
        }),
        /existing_source_identity_unverified/
      );
      assert.equal(await page.evaluate(() => window.__submitCount), submitsBefore, 'all unverified ask_existing_source gates must perform 0 submissions');

      // Remove duplicate row and test valid verified receipt (SHA_B + src-stable-1 + drive-1) -> succeeds!
      await page.evaluate(() => { document.querySelector('[data-source-id="src-stable-dup"]')?.remove(); });
      // Duplicate question still blocked with 0 submissions!
      await assert.rejects(
        askExistingNotebookSource(page, gemini, nbSettings, {
          fileName: 'JH_NotebookLM_Synthetic_Test(2).pdf',
          question: '워크숍 시작 시각은 몇 시인가요?',
          confirmReuse: true,
          driveSource: {fileId: 'drive-1', fileName: 'JH_NotebookLM_Synthetic_Test(2).pdf', byteLength: 27144, sha256: SHA_B},
        }),
        /duplicate_question_detected/
      );
      assert.equal(await page.evaluate(() => window.__submitCount), submitsBefore);

      // Valid new question on strictly verified existing source -> succeeds without re-upload and isolates single source!
      const asked = await askExistingNotebookSource(
        page, gemini, nbSettings,
        {
          fileName: 'JH_NotebookLM_Synthetic_Test(2).pdf',
          question: 'Batch A 값을 알려줘',
          confirmReuse: true,
          driveSource: {fileId: 'drive-1', fileName: 'JH_NotebookLM_Synthetic_Test(2).pdf', byteLength: 27144, sha256: SHA_B},
        },
        'Batch A is 17.'
      );
      assert.equal(asked.outcome, 'completed');
      assert.equal(asked.answerOrigin, 'newly_generated');
      assert.equal(asked.reusedExistingSource, true);
      assert.equal(asked.uploadedNewSource, false);
      assert.equal(asked.sourceId, 'src-stable-1');
      assert.equal(asked.originalVerified, true);
      assert.equal(await page.evaluate(() => window.__submitCount), submitsBefore + 1);
      const finalSources = await inspectNotebookSources(page);
      assert.equal(finalSources.find(s => s.title === 'JH_NotebookLM_Synthetic_Test(2).pdf').checked, true);
      assert.equal(finalSources.find(s => s.title === 'JH-Drive-PDF-EB71AE.pdf').checked, false);

      await context.close();
    } finally {
      await browser.close();
    }
  });
