import {createHash, randomBytes} from 'node:crypto';
import {closeSync, existsSync, fsyncSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync} from 'node:fs';
import {isAbsolute, join, resolve} from 'node:path';
import {
  activeAccount,
  cleanAnswerText,
  collectCitations,
  extractCitationPage,
  notebookId,
  originalQuote,
  selectOnlySource,
  verifyOwnerPages,
  verifyPrivateNotebookSharing,
} from './session.mjs';
import {buildNotebookUrlForSlot, resolveOwnerAccount} from './account-resolver.mjs';

const UI = {
  query: /^(?:쿼리 상자|Query box|Chat input)$/i,
  submit: /^(?:제출|Submit|Send)$/i,
  stop: /^(?:생성 중지|Stop generating)$/i,
};

const LEDGER_FILE = 'source-ledger.json';
const MAX_LEDGER_BYTES = 256 * 1024;
const MAX_LEDGER_ENTRIES = 256;
const SHA256_RE = /^[a-f0-9]{64}$/;
const UUID_RE = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const DRIVE_ID_RE = /^[A-Za-z0-9_-]{1,256}$/;

const normalized = value => String(value ?? '').replace(/\s+/gu, ' ').trim();
const fail = reason => { throw Error(reason); };
const privateMode = stat => process.platform === 'win32' || (stat.mode & 0o077) === 0;
export const ownerDigest = email => createHash('sha256').update(String(email ?? '').trim().toLowerCase()).digest('hex');

// Feature C: Six explicit reuse classification states (machine code + Korean label).
export const SOURCE_REUSE_STATES = Object.freeze({
  EXACT_ORIGINAL_VERIFIED: Object.freeze({
    code: 'exact_original_verified',
    labelKo: '기존 원본 일치 확인',
    reuseAllowed: true,
    reuploadBlocked: true,
    overwriteBlocked: true,
    deleteBlocked: true,
    requiresUserConfirmation: false,
  }),
  EXISTING_CANDIDATE_FOUND: Object.freeze({
    code: 'existing_candidate_found',
    labelKo: '기존 등록 후보 발견',
    reuseAllowed: false,
    reuploadBlocked: true,
    overwriteBlocked: true,
    deleteBlocked: true,
    requiresUserConfirmation: true,
  }),
  NEW_SOURCE: Object.freeze({
    code: 'new_source',
    labelKo: '신규 자료',
    reuseAllowed: false,
    reuploadBlocked: false,
    overwriteBlocked: false,
    deleteBlocked: true,
    requiresUserConfirmation: false,
  }),
  SAME_NAME_DIFFERENT_SOURCE: Object.freeze({
    code: 'same_name_different_source',
    labelKo: '동일 이름이지만 다른 자료',
    reuseAllowed: false,
    reuploadBlocked: true,
    overwriteBlocked: true,
    deleteBlocked: true,
    requiresUserConfirmation: true,
  }),
  IDENTITY_UNVERIFIABLE: Object.freeze({
    code: 'identity_unverifiable',
    labelKo: '동일성 검증 불가',
    reuseAllowed: false,
    reuploadBlocked: true,
    overwriteBlocked: true,
    deleteBlocked: true,
    requiresUserConfirmation: true,
  }),
  USER_CONFIRMATION_REQUIRED: Object.freeze({
    code: 'user_confirmation_required',
    labelKo: '사용자 확인 필요',
    reuseAllowed: false,
    reuploadBlocked: true,
    overwriteBlocked: true,
    deleteBlocked: true,
    requiresUserConfirmation: true,
  }),
});

function checkedDir(dir) {
  if (typeof dir !== 'string' || !isAbsolute(dir)) fail('unsafe_worker_state');
  const st = lstatSync(dir, {throwIfNoEntry: false});
  if (!st?.isDirectory() || st.isSymbolicLink() || realpathSync(dir) !== resolve(dir) || !privateMode(st)) {
    fail('unsafe_worker_state');
  }
}

function checkedLedgerFile(filePath) {
  const st = lstatSync(filePath, {throwIfNoEntry: false});
  if (!st) return null;
  if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size > MAX_LEDGER_BYTES ||
      realpathSync(filePath) !== resolve(filePath) || !privateMode(st)) {
    fail('unsafe_worker_state');
  }
  return st;
}

// Local source receipt ledger: stores only non-PII hashes, IDs, filenames, sizes, timestamps.
// Never stores raw emails, tokens, cookies, or PDF content.
export function readSourceLedger(dir) {
  checkedDir(dir);
  const path = join(dir, LEDGER_FILE);
  if (!checkedLedgerFile(path)) return [];
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    if (parsed?.version !== 1 || !Array.isArray(parsed.entries)) return [];
    return parsed.entries.filter(e =>
      e && typeof e === 'object' &&
      SHA256_RE.test(e.ownerHash ?? '') &&
      UUID_RE.test(e.notebookId ?? '') &&
      typeof e.fileName === 'string' && e.fileName.length > 0 && e.fileName.length <= 255 &&
      Number.isSafeInteger(e.byteLength) && e.byteLength > 0 &&
      SHA256_RE.test(e.sha256 ?? '')
    );
  } catch {
    return [];
  }
}

export function recordSourceReceipt(dir, entry) {
  checkedDir(dir);
  const oHash = entry?.ownerHash ?? (entry?.ownerEmail ? ownerDigest(entry.ownerEmail) : null);
  const nbId = UUID_RE.test(entry?.notebookId ?? '') ? entry.notebookId.toLowerCase() : notebookId(entry?.notebookUrl);
  if (!SHA256_RE.test(oHash ?? '') || !nbId ||
      typeof entry?.fileName !== 'string' || !entry.fileName.trim() || entry.fileName.length > 255 ||
      !Number.isSafeInteger(entry?.byteLength) || entry.byteLength < 1 ||
      !SHA256_RE.test(entry?.sha256 ?? '')) {
    fail('invalid_source_receipt');
  }
  const normalizedEntry = {
    ownerHash: oHash,
    notebookId: nbId,
    sourceId: typeof entry.sourceId === 'string' && entry.sourceId.trim() ? entry.sourceId.trim().slice(0, 128) : null,
    driveFileId: DRIVE_ID_RE.test(entry.driveFileId ?? '') ? entry.driveFileId : null,
    fileName: entry.fileName.trim(),
    byteLength: entry.byteLength,
    sha256: entry.sha256,
    jobId: UUID_RE.test(entry.jobId ?? '') ? entry.jobId.toLowerCase() : null,
    recordedAt: Number.isSafeInteger(entry.recordedAt) ? entry.recordedAt : Date.now(),
  };
  const existing = readSourceLedger(dir);
  const filtered = existing.filter(e => !(
    e.ownerHash === normalizedEntry.ownerHash &&
    e.notebookId === normalizedEntry.notebookId &&
    e.fileName === normalizedEntry.fileName &&
    e.sha256 === normalizedEntry.sha256
  ));
  filtered.push(normalizedEntry);
  const trimmed = filtered.slice(-MAX_LEDGER_ENTRIES);
  const payload = Buffer.from(JSON.stringify({version: 1, entries: trimmed}), 'utf8');
  const filePath = join(dir, LEDGER_FILE);
  const temp = filePath + '.' + randomBytes(12).toString('hex') + '.tmp';
  let fd;
  try {
    fd = openSync(temp, 'wx', 0o600);
    writeFileSync(fd, payload);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    checkedLedgerFile(filePath);
    renameSync(temp, filePath);
  } finally {
    if (fd !== undefined) try { closeSync(fd); } catch {}
    if (existsSync(temp)) try { unlinkSync(temp); } catch {}
  }
  return normalizedEntry;
}

// Feature B: Read-only personal notebook discovery on owner's NotebookLM home.
// Excludes public / featured notebooks and never creates a notebook.
export async function listOwnerNotebooks(page, {ownerEmail, authUser = null, origin = 'https://notebook.google.com'} = {}) {
  const homeUrl = buildNotebookUrlForSlot('home', {origin, authUser});
  await page.goto(homeUrl, {waitUntil: 'domcontentloaded', timeout: 25000});
  await activeAccount(page, ownerEmail);
  await page.locator('project-button, a[href*="/notebook/"]').first().waitFor({state: 'visible', timeout: 12000}).catch(() => {});

  const resolvedOrigin = new URL(page.url()).origin;
  const resolvedAuth = new URL(page.url()).searchParams.get('authuser') ?? (authUser != null ? String(authUser) : null);

  const raw = await page.evaluate(() => {
    const results = [];
    const seenIds = new Set();
    const cards = Array.from(document.querySelectorAll('project-button'));
    for (const card of cards) {
      if (card.querySelector('.featured-project-card') || card.closest('.featured-projects-container')) continue;
      const fullText = (card.innerText || '').replace(/\s+/gu, ' ').trim();
      if (/\bpublic\b/i.test(fullText) && !card.querySelector('.project-button-title')) continue;
      const anchor = card.querySelector('a[href*="/notebook/"]') || card.closest('a[href*="/notebook/"]');
      const href = anchor?.getAttribute('href') || '';
      const idMatch = /\/notebook\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})/i.exec(href);
      if (!idMatch) continue;
      const id = idMatch[1].toLowerCase();
      if (seenIds.has(id)) continue;
      seenIds.add(id);
      const titleEl = card.querySelector('.project-button-title, [class*="project-button-title"], h3, h4');
      let title = (titleEl?.innerText || '').replace(/\s+/gu, ' ').trim();
      if (!title) {
        title = fullText.replace(/more_vert/g, '').replace(/\d{4}\.\s*\d{1,2}\.\s*\d{1,2}\..*$/u, '').trim();
      }
      const countMatch = /(?:소스|sources?)\s*(\d+)|(\d+)\s*(?:sources?|개)/iu.exec(fullText);
      const sourceCount = countMatch ? Number(countMatch[1] ?? countMatch[2]) : null;
      results.push({notebookId: id, title, sourceCount});
    }
    return results;
  });

  return raw.map(item => ({
    notebookId: item.notebookId,
    title: item.title,
    url: buildNotebookUrlForSlot(item.notebookId, {origin: resolvedOrigin, authUser: resolvedAuth}),
    sourceCount: item.sourceCount,
    isFeatured: false,
  }));
}

export function matchNotebooks(notebooks, {query = null, title = null, url = null, notebookId: wantedId = null} = {}) {
  const list = Array.isArray(notebooks) ? notebooks : [];
  const exactId = (wantedId && UUID_RE.test(wantedId) ? wantedId.toLowerCase() : null) ?? (url ? notebookId(url) : null);
  const normQuery = normalized(title || query).toLowerCase();

  let matched = [];
  let matchKind = 'all';
  if (exactId) {
    matched = list.filter(nb => nb.notebookId.toLowerCase() === exactId);
    matchKind = 'exact_id';
  } else if (normQuery) {
    const exactTitle = list.filter(nb => normalized(nb.title).toLowerCase() === normQuery);
    if (exactTitle.length) {
      matched = exactTitle;
      matchKind = 'exact_title';
    } else {
      matched = list.filter(nb => normalized(nb.title).toLowerCase().includes(normQuery));
      matchKind = 'partial_title';
    }
  } else {
    matched = list;
    matchKind = 'list_all';
  }

  const candidates = matched.slice(0, 10).map((nb, index) => ({
    number: index + 1,
    notebookId: nb.notebookId,
    title: nb.title,
    url: nb.url,
    sourceCount: nb.sourceCount ?? null,
  }));

  if (candidates.length === 0) {
    return {
      status: 'not_found',
      matchKind,
      selected: null,
      candidates: [],
      requiresUserChoice: false,
      createsNewNotebook: false,
    };
  }
  if (candidates.length === 1 && (matchKind === 'exact_id' || matchKind === 'exact_title' || (matchKind === 'partial_title' && normQuery.length >= 2))) {
    return {
      status: 'exact_match',
      matchKind,
      selected: candidates[0],
      candidates,
      requiresUserChoice: false,
      createsNewNotebook: false,
    };
  }
  return {
    status: 'candidates_found',
    matchKind,
    selected: null,
    candidates,
    requiresUserChoice: true,
    createsNewNotebook: false,
  };
}

// Read-only source inventory inside an already opened and verified notebook page.
export async function inspectNotebookSources(notebook) {
  await notebook.locator('[data-testid="source-item"], .single-source-container, input[type="checkbox"]').first()
    .waitFor({state: 'visible', timeout: 10000}).catch(() => {});
  return notebook.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('[data-testid="source-item"], .single-source-container'));
    const sources = [];
    const seen = new Set();
    for (const row of rows) {
      const btn = row.querySelector('button[aria-label]');
      const checkbox = row.querySelector('input[type="checkbox"], [role="checkbox"]');
      const cbLabel = checkbox?.getAttribute('aria-label') || '';
      const titleFromBtn = btn?.getAttribute('aria-label')?.trim() || '';
      const titleFromCb = cbLabel.replace(/\s+선택$/u, '').replace(/^Select\s+/iu, '').trim();
      const title = titleFromBtn || titleFromCb;
      if (!title || seen.has(title)) continue;
      seen.add(title);
      const text = (row.innerText || '').replace(/\s+/gu, ' ').trim();
      const sourceKind = /\bdrive_pdf\b/i.test(text) ? 'drive_pdf'
        : /\bpicture_as_pdf\b|\bdescription\b/i.test(text) ? 'uploaded_pdf'
        : 'unknown';
      const sourceId = row.getAttribute('data-source-id') || row.getAttribute('id') || null;
      const checked = checkbox ? (checkbox.checked === true || checkbox.getAttribute('aria-checked') === 'true') : false;
      sources.push({title, sourceId, sourceKind, checked});
    }
    return sources;
  });
}

// Feature C: Strict existing-PDF identity classification.
// Never confirms identical original by filename alone; never allows overwrite or deletion.
export function classifyExistingSource({
  ownerEmail,
  notebookId: nbId,
  existingSources = [],
  candidate = {},
  receipts = [],
  driveVerified = false,
  quoteCorroborated = false,
} = {}) {
  const oHash = ownerDigest(ownerEmail);
  const normNbId = typeof nbId === 'string' ? nbId.toLowerCase() : null;
  const candidateName = normalized(candidate?.fileName ?? candidate?.sourceTitle ?? '');
  const candidateSha = SHA256_RE.test(candidate?.sha256 ?? '') ? candidate.sha256 : null;
  const candidateSize = Number.isSafeInteger(candidate?.byteLength) && candidate.byteLength > 0 ? candidate.byteLength : null;
  const candidateDriveId = DRIVE_ID_RE.test(candidate?.fileId ?? candidate?.driveFileId ?? '') ? (candidate.fileId ?? candidate.driveFileId) : null;
  const candidateSourceId = typeof candidate?.sourceId === 'string' && candidate.sourceId.trim() ? candidate.sourceId.trim() : null;

  const sameNameExisting = existingSources.filter(s => s?.title === candidateName);
  const sameIdExisting = candidateSourceId ? existingSources.filter(s => s?.sourceId && s.sourceId === candidateSourceId) : [];
  const matchedExisting = sameIdExisting.length ? sameIdExisting : sameNameExisting;

  if (!candidateName && !candidateSourceId) {
    return {
      ...SOURCE_REUSE_STATES.IDENTITY_UNVERIFIABLE,
      matchedSource: null,
      matchedReceipt: null,
      reason: 'candidate_identifier_missing',
      checks: {filenameMatched: false, receiptMatched: false, hashMatched: false, sizeMatched: false, driveIdMatched: false},
    };
  }

  if (matchedExisting.length === 0) {
    return {
      ...SOURCE_REUSE_STATES.NEW_SOURCE,
      matchedSource: null,
      matchedReceipt: null,
      reason: 'no_matching_existing_source',
      checks: {filenameMatched: false, receiptMatched: false, hashMatched: false, sizeMatched: false, driveIdMatched: false},
    };
  }

  if (matchedExisting.length > 1) {
    return {
      ...SOURCE_REUSE_STATES.USER_CONFIRMATION_REQUIRED,
      matchedSource: null,
      matchedSources: matchedExisting,
      matchedReceipt: null,
      reason: 'multiple_same_name_sources',
      checks: {filenameMatched: true, receiptMatched: false, hashMatched: false, sizeMatched: false, driveIdMatched: false},
    };
  }

  const targetSource = matchedExisting[0];
  const scopedReceipts = (Array.isArray(receipts) ? receipts : []).filter(r =>
    r.ownerHash === oHash && r.notebookId === normNbId &&
    (r.fileName === targetSource.title || (candidateDriveId && r.driveFileId === candidateDriveId))
  );

  // Check if any prior receipt proves a conflicting version (different SHA-256 or byte size)
  const conflictingReceipt = scopedReceipts.find(r =>
    (candidateSha && r.sha256 !== candidateSha) ||
    (candidateSize !== null && r.byteLength !== candidateSize)
  );
  const exactReceipt = scopedReceipts.find(r =>
    candidateSha && r.sha256 === candidateSha &&
    (candidateSize === null || r.byteLength === candidateSize) &&
    (!candidateDriveId || !r.driveFileId || r.driveFileId === candidateDriveId) &&
    (!targetSource.sourceId || !r.sourceId || r.sourceId === targetSource.sourceId)
  );

  if (exactReceipt) {
    return {
      ...SOURCE_REUSE_STATES.EXACT_ORIGINAL_VERIFIED,
      matchedSource: targetSource,
      matchedReceipt: exactReceipt,
      reason: 'verified_by_owner_notebook_hash_and_receipt',
      checks: {
        filenameMatched: targetSource.title === candidateName,
        receiptMatched: true,
        hashMatched: true,
        sizeMatched: candidateSize === null ? true : exactReceipt.byteLength === candidateSize,
        driveIdMatched: candidateDriveId ? exactReceipt.driveFileId === candidateDriveId : null,
        driveVerified: !!driveVerified,
      },
    };
  }

  if (conflictingReceipt) {
    return {
      ...SOURCE_REUSE_STATES.SAME_NAME_DIFFERENT_SOURCE,
      matchedSource: targetSource,
      matchedReceipt: conflictingReceipt,
      reason: 'existing_source_hash_or_size_differs',
      checks: {
        filenameMatched: targetSource.title === candidateName,
        receiptMatched: false,
        hashMatched: false,
        sizeMatched: candidateSize !== null ? conflictingReceipt.byteLength === candidateSize : null,
        driveIdMatched: candidateDriveId ? conflictingReceipt.driveFileId === candidateDriveId : null,
      },
    };
  }

  // No local receipt exists yet (e.g. source was imported manually via NotebookLM UI).
  // Never confirm by filename alone; if original bytes/citations corroborate it, mark as
  // existing_candidate_found requiring explicit user confirmation before reuse.
  if (quoteCorroborated && (candidateSha || driveVerified)) {
    return {
      ...SOURCE_REUSE_STATES.EXISTING_CANDIDATE_FOUND,
      matchedSource: targetSource,
      matchedReceipt: null,
      reason: 'existing_source_corroborated_without_receipt_confirm_before_reuse',
      checks: {
        filenameMatched: targetSource.title === candidateName,
        receiptMatched: false,
        hashMatched: false,
        sizeMatched: false,
        driveIdMatched: false,
        driveVerified: !!driveVerified,
        quoteCorroborated: true,
      },
    };
  }

  if (candidateSha || candidateDriveId) {
    return {
      ...SOURCE_REUSE_STATES.EXISTING_CANDIDATE_FOUND,
      matchedSource: targetSource,
      matchedReceipt: null,
      reason: 'same_name_source_exists_without_receipt',
      checks: {
        filenameMatched: targetSource.title === candidateName,
        receiptMatched: false,
        hashMatched: false,
        sizeMatched: false,
        driveIdMatched: false,
        driveVerified: !!driveVerified,
      },
    };
  }

  return {
    ...SOURCE_REUSE_STATES.IDENTITY_UNVERIFIABLE,
    matchedSource: targetSource,
    matchedReceipt: null,
    reason: 'filename_only_insufficient_for_identity',
    checks: {
      filenameMatched: targetSource.title === candidateName,
      receiptMatched: false,
      hashMatched: false,
      sizeMatched: false,
      driveIdMatched: false,
    },
  };
}

// Feature D (Top Priority): Read-only retrieval of existing NotebookLM Q&A and clicked citations.
// Never sends a new question, never uploads a file, never fabricates an answer.
export async function readExistingNotebookAnswers(notebook, {
  ownerEmail,
  expectedNotebookUrl,
  expectedNotebookTitle = null,
  targetSourceTitle = null,
  originalText = null,
  questionQuery = null,
  requirePrivateShare = true,
  maxCitationsPerTurn = 15,
} = {}) {
  await activeAccount(notebook, ownerEmail);
  const currentUrl = notebook.url();
  const observedId = notebookId(currentUrl);
  if (!observedId) fail('other_provider_page');
  if (expectedNotebookUrl && notebookId(expectedNotebookUrl) !== observedId) fail('other_provider_page');

  // Read visible editable notebook title
  const visibleTitle = await notebook.evaluate(() => {
    const inp = Array.from(document.querySelectorAll('input')).find(el => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && el.type !== 'checkbox' && el.type !== 'radio' && el.value?.trim();
    });
    return inp?.value?.trim() || null;
  });
  if (!visibleTitle) fail('notebook_title_unverified');
  if (expectedNotebookTitle && visibleTitle !== expectedNotebookTitle) fail('notebook_title_unverified');

  if (requirePrivateShare) {
    await verifyPrivateNotebookSharing(notebook, ownerEmail);
  }

  const sources = await inspectNotebookSources(notebook);
  if (targetSourceTitle && !sources.some(s => s.title === targetSourceTitle)) {
    return {
      outcome: 'unverified',
      reason: 'existing_source_not_found',
      readOnly: true,
      askedNewQuestion: false,
      answerOrigin: 'existing_readback',
      notebookId: observedId,
      notebookTitle: visibleTitle,
      sources,
    };
  }

  // Pair user questions with their immediately following model answers in DOM order.
  const messages = notebook.locator('chat-message');
  const count = await messages.count();
  const pairs = [];
  for (let i = 0; i < count; i++) {
    const msg = messages.nth(i);
    const userNode = msg.locator('.from-user-message-inner-content');
    if (await userNode.count() > 0) {
      const heading = userNode.locator('[role="heading"]');
      const qRaw = await (await heading.count() > 0 ? heading.first() : userNode.first()).innerText();
      const questionText = normalized(qRaw);
      if (i + 1 < count) {
        const nextMsg = messages.nth(i + 1);
        const respNode = nextMsg.locator('.to-user-message-inner-content .message-text-content');
        if (await respNode.count() > 0) {
          const viewer = respNode.locator('labs-tailwind-doc-viewer');
          const aRaw = await (await viewer.count() === 1 ? viewer : respNode.first()).innerText();
          const answerText = cleanAnswerText(aRaw);
          pairs.push({
            pairIndex: pairs.length,
            userIndex: i,
            modelIndex: i + 1,
            question: questionText,
            answer: answerText,
            respLocator: respNode.first(),
          });
          i++; // advance past paired model turn
        }
      }
    }
  }

  if (!pairs.length) {
    return {
      outcome: 'unverified',
      reason: 'existing_answer_not_found',
      readOnly: true,
      askedNewQuestion: false,
      answerOrigin: 'existing_readback',
      notebookId: observedId,
      notebookTitle: visibleTitle,
      sources,
    };
  }

  const normQuery = normalized(questionQuery).toLowerCase();
  const candidatePairs = normQuery
    ? pairs.filter(p => p.question.toLowerCase().includes(normQuery))
    : pairs;

  const verifiedTurns = [];
  for (const pair of candidatePairs) {
    const labeledButtons = pair.respLocator.getByRole('button', {name: /^\d+\s*:/});
    const markerButtons = pair.respLocator.locator('button.citation-marker');
    const useLabeled = (await labeledButtons.count()) > 0;
    const controls = useLabeled ? labeledButtons : markerButtons;
    const total = Math.min(await controls.count(), maxCitationsPerTurn);
    const citations = [];
    const seenKeys = new Set();

    for (let c = 0; c < total; c++) {
      const btn = controls.nth(c);
      const numText = normalized(await btn.innerText());
      const citeNumber = /^\d+$/.test(numText) ? Number(numText) : c + 1;
      await btn.click();
      const panel = notebook.locator('nb-popover-content.citation-tooltip:visible');
      try {
        await panel.waitFor({state: 'visible', timeout: 6000});
        const title = normalized(await panel.locator('.citation-tooltip-title').innerText());
        const body = await panel.locator('.citation-tooltip-text').innerText();
        const page = extractCitationPage(body);
        const quote = originalText && (!targetSourceTitle || title === targetSourceTitle)
          ? (originalQuote(body, originalText, pair.answer) ?? normalized(body).slice(0, 2048))
          : normalized(body).slice(0, 2048);
        const verifiedAgainstOriginal = !!(originalText && (!targetSourceTitle || title === targetSourceTitle) && originalQuote(body, originalText, pair.answer));
        const key = `${citeNumber}|${title}|${quote}`;
        if (!seenKeys.has(key) && title && quote) {
          seenKeys.add(key);
          citations.push({number: citeNumber, title, quote, page, verifiedAgainstOriginal});
        }
      } finally {
        await notebook.keyboard.press('Escape').catch(() => {});
        await panel.waitFor({state: 'hidden', timeout: 3000}).catch(() => {});
        // Clicking a citation can also open the left-pane source viewer, temporarily hiding
        // the source checklist. Collapse it cleanly so the notebook UI stays untouched.
        const collapseBtn = notebook.locator('button:has-text("collapse_content"), button[aria-label*="출처 닫기"], button[aria-label*="Close source"]').first();
        if (await collapseBtn.isVisible().catch(() => false)) {
          await collapseBtn.click({timeout: 3000}).catch(() => {});
        }
      }
    }

    const matchesSource = !targetSourceTitle || (citations.length > 0 && citations.every(c => c.title === targetSourceTitle));
    const hasTargetSourceCitation = !targetSourceTitle || citations.some(c => c.title === targetSourceTitle);
    if (citations.length > 0 && hasTargetSourceCitation) {
      verifiedTurns.push({
        turnIndex: pair.pairIndex,
        question: pair.question,
        answer: pair.answer,
        citations: targetSourceTitle ? citations.filter(c => c.title === targetSourceTitle) : citations,
        singleSourceCitationsOnly: matchesSource,
        sourceTitles: [...new Set(citations.map(c => c.title))],
      });
    }
  }

  if (!verifiedTurns.length) {
    return {
      outcome: 'unverified',
      reason: 'existing_answer_not_found',
      readOnly: true,
      askedNewQuestion: false,
      answerOrigin: 'existing_readback',
      notebookId: observedId,
      notebookTitle: visibleTitle,
      sources,
    };
  }

  // Select the most recent matching verified turn (while returning all matched turns for inspection).
  const latest = verifiedTurns.at(-1);
  return {
    outcome: 'completed',
    readOnly: true,
    askedNewQuestion: false,
    answerOrigin: 'existing_readback',
    ownerMatched: true,
    restricted: requirePrivateShare,
    notebookId: observedId,
    notebookUrl: currentUrl,
    notebookTitle: visibleTitle,
    sourceTitle: targetSourceTitle ?? latest.sourceTitles[0] ?? null,
    question: latest.question,
    answer: latest.answer,
    citations: latest.citations,
    matchedTurnCount: verifiedTurns.length,
    turns: verifiedTurns,
  };
}

// Feature E: Ask a NEW question on a verified EXISTING NotebookLM source without re-uploading.
// Prevents duplicate questions, prevents cross-source contamination, distinguishes submission failure
// from response timeout, and never auto-re-asks on uncertain submission.
export async function askExistingNotebookSource(notebook, gemini, settings, job, originalText = null) {
  if (!job?.fileName || !job?.question) fail('invalid_existing_source_job');
  await verifyOwnerPages(notebook, gemini, settings);

  // Confirm the existing source is actually registered in this notebook.
  const sources = await inspectNotebookSources(notebook);
  const matching = sources.filter(s => s.title === job.fileName);
  if (matching.length !== 1) fail('existing_source_not_found');

  // Prevent duplicate question submission on the same notebook chat.
  const userTurns = notebook.locator('chat-message .from-user-message-inner-content');
  const baseline = await userTurns.count();
  const normalizedTargetQuestion = normalized(job.question);
  for (let i = 0; i < baseline; i++) {
    const heading = userTurns.nth(i).locator('[role="heading"]');
    const text = normalized(await (await heading.count() > 0 ? heading.first() : userTurns.nth(i)).innerText());
    if (text === normalizedTargetQuestion) fail('duplicate_question_detected');
  }

  // Select ONLY the target existing source and confirm zero cross-source contamination.
  await selectOnlySource(notebook, job.fileName);
  await verifyOwnerPages(notebook, gemini, settings);

  // Submit question once and track explicit submission boundary.
  const input = notebook.getByRole('textbox', {name: UI.query});
  await input.fill(job.question);
  let submittedConfirmed = false;
  try {
    await input.locator('xpath=ancestor::*[.//button[@aria-label="제출" or @aria-label="Submit" or @aria-label="Send"]][1]').first()
      .getByRole('button', {name: UI.submit}).click();
  } catch {
    fail('question_submission_failed');
  }

  const submitted = userTurns.nth(baseline);
  try {
    await submitted.waitFor({state: 'visible', timeout: 18000});
    const heading = submitted.locator('[role="heading"]');
    const submittedText = normalized(await (await heading.count() > 0 ? heading.first() : submitted).innerText());
    if (submittedText !== normalizedTargetQuestion || await userTurns.count() !== baseline + 1) {
      fail('question_submission_unverified');
    }
    submittedConfirmed = true;
  } catch (error) {
    if (error?.message === 'question_submission_unverified') throw error;
    fail('question_submission_unverified');
  }

  // Wait for generated response and citations; distinguish timeout from submission failure.
  const response = submitted.locator('xpath=ancestor::chat-message[1]/following-sibling::*[1][self::chat-message]')
    .locator('.to-user-message-inner-content .message-text-content');
  try {
    await response.getByRole('button', {name: new RegExp('^\\d+\\s*:\\s*' + job.fileName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$')})
      .or(response.locator('button.citation-marker')).first()
      .waitFor({state: 'visible', timeout: 150000});
    await notebook.getByRole('button', {name: UI.stop}).waitFor({state: 'hidden', timeout: 150000});
  } catch {
    // Question WAS submitted; do NOT retry automatically.
    fail(submittedConfirmed ? 'answer_generation_timeout' : 'question_submission_unverified');
  }

  const body = response.locator('labs-tailwind-doc-viewer');
  const answer = cleanAnswerText(await (await body.count() === 1 ? body : response).innerText());
  if (!answer || answer.length > 24000 || await userTurns.count() !== baseline + 1) fail('answer_unverified');

  const citations = await collectCitations(notebook, response, job.fileName, originalText, answer, {includeMeta: true});
  await verifyOwnerPages(notebook, gemini, settings);
  if (await userTurns.count() !== baseline + 1 || notebookId(notebook.url()) !== notebookId(settings.notebookUrl)) {
    fail('notebook_changed');
  }

  return {
    outcome: 'completed',
    answerOrigin: 'newly_generated',
    reusedExistingSource: true,
    uploadedNewSource: false,
    notebookId: notebookId(notebook.url()),
    notebookUrl: settings.notebookUrl,
    notebookTitle: settings.notebookTitle,
    question: job.question,
    sourceTitle: job.fileName,
    ...(job.sha256 ? {sourceSha256: job.sha256} : {}),
    ownerMatched: true,
    restricted: true,
    answer,
    citations,
  };
}

// High-level helper combining Feature A (dynamic owner account resolution) + Feature B (notebook search).
export async function discoverOwnerNotebooks(page, {ownerEmail, driveClient = null, query = null, title = null, url = null} = {}) {
  const account = await resolveOwnerAccount(page, {ownerEmail, driveClient});
  if (!account.ownerMatched) {
    return {
      outcome: 'unverified',
      reason: account.status,
      account,
      createsNewNotebook: false,
      candidates: [],
    };
  }
  const notebooks = await listOwnerNotebooks(page, {
    ownerEmail,
    authUser: account.resolvedAuthUser,
    origin: account.resolvedOrigin ?? 'https://notebook.google.com',
  });
  const match = matchNotebooks(notebooks, {query, title, url});
  return {
    outcome: 'completed',
    ownerMatched: true,
    account,
    totalNotebooks: notebooks.length,
    ...match,
  };
}
