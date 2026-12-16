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
export function readSourceLedger(dir, {strict = false} = {}) {
  checkedDir(dir);
  const path = join(dir, LEDGER_FILE);
  if (!checkedLedgerFile(path)) return [];
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    if (parsed?.version !== 1 || !Array.isArray(parsed.entries)) throw Error();
    const valid = parsed.entries.filter(e =>
      e && typeof e === 'object' &&
      SHA256_RE.test(e.ownerHash ?? '') &&
      UUID_RE.test(e.notebookId ?? '') &&
      typeof e.fileName === 'string' && e.fileName.length > 0 && e.fileName.length <= 255 &&
      Number.isSafeInteger(e.byteLength) && e.byteLength > 0 &&
      SHA256_RE.test(e.sha256 ?? '')
    );
    if (strict && valid.length !== parsed.entries.length) throw Error();
    return valid;
  } catch {
    if (strict) fail("existing_source_identity_unverified");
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
    e.driveFileId === normalizedEntry.driveFileId && e.sourceId === normalizedEntry.sourceId &&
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
// Deduplicates only nested elements belonging to the same source row (or identical stable data-source-id).
// Never collapses distinct sibling rows with the same title and never treats transient DOM id as sourceId.
export async function inspectNotebookSources(notebook) {
  await notebook.locator('[data-testid="source-item"], .single-source-container, input[type="checkbox"]').first()
    .waitFor({state: 'visible', timeout: 10000}).catch(() => {});
  return notebook.evaluate(() => {
    const rawRows = Array.from(document.querySelectorAll('[data-testid="source-item"], .single-source-container'));
    const rows = rawRows.filter(row => !rawRows.some(other => other !== row && typeof other.contains === 'function' && other.contains(row)));
    const sources = [];
    for (const row of rows) {
      const btn = row.querySelector('button[aria-label]');
      const checkbox = row.querySelector('input[type="checkbox"], [role="checkbox"]');
      const cbLabel = checkbox?.getAttribute('aria-label') || '';
      const titleFromBtn = btn?.getAttribute('aria-label')?.trim() || '';
      const titleFromCb = cbLabel.replace(/\s+선택$/u, '').replace(/^Select\s+/iu, '').trim();
      const title = titleFromBtn || titleFromCb;
      if (!title) continue; // Keep distinct rows even when their titles coincide.
      // A nested provider row may own the stable ID. Never use a DOM id, row order or title as an ID.
      const ids = new Set([row, ...Array.from(row.querySelectorAll?.('[data-source-id]') ?? [])]
        .map(el => el.getAttribute('data-source-id')?.trim()).filter(Boolean));
      const [id] = ids;
      const sourceId = ids.size === 1 && /^[a-zA-Z0-9_-]{1,128}$/.test(id) ? id : null;
      const text = (row.innerText || '').replace(/\s+/gu, ' ').trim();
      const sourceKind = /\bdrive_pdf\b/i.test(text) ? 'drive_pdf'
        : /\bpicture_as_pdf\b|\bdescription\b/i.test(text) ? 'uploaded_pdf'
        : 'unknown';
      const checked = checkbox ? (checkbox.checked === true || checkbox.getAttribute('aria-checked') === 'true') : false;
      sources.push({title, sourceId, sourceKind, checked});
    }
    const counts = new Map();
    for (const s of sources) counts.set(s.sourceId, (counts.get(s.sourceId) ?? 0) + 1);
    for (const s of sources) if (counts.get(s.sourceId) > 1) s.sourceId = null;
    return sources;
  });
}

// Verify active owner, exact notebook URL ID, visible editable title, and restricted single-owner sharing.
export async function verifyNotebookTargetAndSharing(notebook, {
  ownerEmail,
  expectedNotebookUrl = null,
  expectedNotebookTitle = null,
  requirePrivateShare = true,
} = {}) {
  await activeAccount(notebook, ownerEmail);
  const currentUrl = notebook.url();
  const observedId = notebookId(currentUrl);
  if (!observedId) fail('other_provider_page');
  if (expectedNotebookUrl && notebookId(expectedNotebookUrl) !== observedId) fail('other_provider_page');

  // Account chrome can precede the editable title. Never accept a different
  // notebook during the wait, or use an unrelated search box as the title.
  const readTitle = () => notebook.evaluate(expected => {
    const matches = Array.from(document.querySelectorAll('input')).filter(el => {
      if (el.type !== 'text' || !el.value?.trim() ||
          el.matches?.('[role="searchbox"], [role="search"] input, [type="search"]')) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility === 'visible' &&
        (!expected || el.value.trim() === expected);
    });
    return matches.length === 1 ? matches[0].value.trim() : null;
  }, expectedNotebookTitle);
  const deadline = Date.now() + 12000;
  let visibleTitle;
  do {
    if (notebookId(notebook.url()) !== observedId) fail('other_provider_page');
    visibleTitle = await readTitle();
    if (notebookId(notebook.url()) !== observedId) fail('other_provider_page');
    if (visibleTitle && (!expectedNotebookTitle || visibleTitle === expectedNotebookTitle)) break;
    if (Date.now() >= deadline) fail('notebook_title_unverified');
    await new Promise(resolve => setTimeout(resolve, 200));
  } while (true);
  await activeAccount(notebook, ownerEmail);
  if (notebookId(notebook.url()) !== observedId) fail('other_provider_page');

  if (requirePrivateShare) {
    await verifyPrivateNotebookSharing(notebook, ownerEmail);
    if (notebookId(notebook.url()) !== observedId) fail('other_provider_page');
    if (await readTitle() !== visibleTitle) fail('notebook_title_unverified');
  }
  await activeAccount(notebook, ownerEmail);
  if (notebookId(notebook.url()) !== observedId) fail('other_provider_page');
  return {notebookId: observedId, notebookUrl: notebook.url(), notebookTitle: visibleTitle};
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
    (r.fileName === targetSource.title || (targetSource.sourceId && r.sourceId === targetSource.sourceId) || (candidateDriveId && r.driveFileId === candidateDriveId))
  );

  // Check if any prior receipt proves a conflicting version (different SHA-256 or byte size)
  const conflictingReceipt = scopedReceipts.find(r =>
    (candidateSha && r.sha256 !== candidateSha) ||
    (candidateSize !== null && r.byteLength !== candidateSize)
  );
  const exactReceipt = scopedReceipts.find(r =>
    candidateSha && r.sha256 === candidateSha &&
    (candidateSize === null || r.byteLength === candidateSize) &&
    (!candidateDriveId || r.driveFileId === candidateDriveId) &&
    targetSource.sourceId && r.sourceId === targetSource.sourceId
  );

  if (exactReceipt && !conflictingReceipt && targetSource.title===candidateName &&
      sameNameExisting.length===1 && (!candidateSourceId || candidateSourceId===targetSource.sourceId) &&
      scopedReceipts.every(r=>r.sourceId===targetSource.sourceId && r.fileName===candidateName &&
        (!candidateDriveId || candidateDriveId===r.driveFileId))) {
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
// Never sends a new question, never uploads a file, never fabricates an answer, never substitutes
// an older verified answer when the latest matching turn fails verification, and returns numbered
// candidates instead of arbitrarily picking one when a partial question query matches multiple turns.
export async function readExistingNotebookAnswers(notebook, {
  ownerEmail,
  expectedNotebookUrl,
  expectedNotebookTitle = null,
  targetSourceTitle = null,
  originalText = null,
  questionQuery = null,
  selectedTurnIndex = null,
  expectedQuestion = null,
  requirePrivateShare = true,
  maxCitationsPerTurn = 15,
} = {}) {
  const verifiedTarget = await verifyNotebookTargetAndSharing(notebook, {
    ownerEmail,
    expectedNotebookUrl,
    expectedNotebookTitle,
    requirePrivateShare,
  });
  const {notebookId: observedId, notebookUrl: currentUrl, notebookTitle: visibleTitle} = verifiedTarget;

  const sources = await inspectNotebookSources(notebook);
  if (targetSourceTitle && sources.filter(s => s.title === targetSourceTitle).length !== 1) {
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
  const normExpectedQuestion = normalized(expectedQuestion);
  let candidatePairs = pairs;
  let isPartialMultiMatch = false;
  let selectionStale = false;
  if (Number.isSafeInteger(selectedTurnIndex)) {
    const exactTurn = pairs.find(p => p.pairIndex === selectedTurnIndex);
    if (!exactTurn ||
        (normExpectedQuestion && normalized(exactTurn.question) !== normExpectedQuestion) ||
        (normQuery && !exactTurn.question.toLowerCase().includes(normQuery))) {
      candidatePairs = [];
      selectionStale = true;
    } else {
      candidatePairs = [exactTurn];
    }
  } else if (normQuery) {
    const exactMatches = pairs.filter(p => p.question.toLowerCase() === normQuery);
    const partialMatches = pairs.filter(p => p.question.toLowerCase().includes(normQuery));
    if (exactMatches.length === 1) {
      candidatePairs = exactMatches;
    } else {
      candidatePairs = partialMatches;
      if (partialMatches.length > 1) isPartialMultiMatch = true;
    }
  }

  if (!candidatePairs.length) {
    return {
      outcome: 'unverified',
      reason: selectionStale ? 'candidate_selection_stale' : 'existing_answer_not_found',
      ...(selectionStale ? {requiresReselection: true} : {}),
      readOnly: true,
      askedNewQuestion: false,
      answerOrigin: 'existing_readback',
      notebookId: observedId,
      notebookTitle: visibleTitle,
      sources,
    };
  }

  // Inspect all citation buttons in a turn, supporting mixed labeled + citation-marker buttons without duplicates.
  async function inspectTurnCitations(pair) {
    const labeledButtons = pair.respLocator.getByRole('button', {name: /^\d+\s*:/});
    const markerButtons = pair.respLocator.locator('button.citation-marker');
    let controlGroups;
    if (typeof labeledButtons.or === 'function') {
      const combined = labeledButtons.or(markerButtons);
      const total = await combined.count();
      if (total > maxCitationsPerTurn) return {total, overLimit: true, citations: [], incomplete: true, observedTitles: []};
      controlGroups = [{locator: combined, count: total}];
    } else {
      const lCount = await labeledButtons.count();
      const hasDistinctMarkers = markerButtons !== pair.respLocator && markerButtons !== labeledButtons &&
        typeof markerButtons?.count === 'function' && markerButtons.getByRole !== pair.respLocator.getByRole;
      const mCount = hasDistinctMarkers ? await markerButtons.count() : 0;
      const total = lCount + mCount;
      if (total > maxCitationsPerTurn) return {total, overLimit: true, citations: [], incomplete: true, observedTitles: []};
      controlGroups = [
        ...(lCount > 0 ? [{locator: labeledButtons, count: lCount}] : []),
        ...(mCount > 0 ? [{locator: markerButtons, count: mCount}] : []),
      ];
    }

    const citations = [];
    const observedTitles = new Set();
    const seenKeys = new Set();
    let incomplete = false;
    let totalVisited = 0;

    for (const group of controlGroups) {
      for (let c = 0; c < group.count; c++) {
        totalVisited++;
        const btn = group.locator.nth(c);
        const numText = normalized(await btn.innerText());
        const citeNumber = /^\d+$/.test(numText) ? Number(numText) : totalVisited;
        await btn.click();
        const panel = notebook.locator('nb-popover-content.citation-tooltip:visible');
        try {
          await panel.waitFor({state: 'visible', timeout: 6000});
          const title = normalized(await panel.locator('.citation-tooltip-title').innerText());
          if (title) observedTitles.add(title);
          const body = await panel.locator('.citation-tooltip-text').innerText();
          const page = extractCitationPage(body);
          const matchedOriginal = !!(originalText && (!targetSourceTitle || title === targetSourceTitle) && originalQuote(body, originalText, pair.answer));
          const quote = matchedOriginal
            ? originalQuote(body, originalText, pair.answer)
            : normalized(body).slice(0, 2048);
          if (!title || !quote || (originalText && !matchedOriginal)) incomplete = true;
          const key = `${citeNumber}|${title}|${quote}`;
          if (!seenKeys.has(key) && title && quote) {
            seenKeys.add(key);
            citations.push({number: citeNumber, title, quote, page, verifiedAgainstOriginal: matchedOriginal});
          }
        } catch {
          incomplete = true;
        } finally {
          await notebook.keyboard.press('Escape').catch(() => {});
          await panel.waitFor({state: 'hidden', timeout: 3000}).catch(() => {});
          const collapseBtn = notebook.locator('button:has-text("collapse_content"), button[aria-label*="출처 닫기"], button[aria-label*="Close source"]').first();
          if (await collapseBtn.isVisible().catch(() => false)) {
            await collapseBtn.click({timeout: 3000}).catch(() => {});
          }
        }
      }
    }
    return {total: totalVisited, overLimit: false, citations, incomplete, observedTitles: [...observedTitles]};
  }

  const evaluated = [];
  for (const pair of candidatePairs) {
    const inspected = await inspectTurnCitations(pair);
    const matchesSource = !targetSourceTitle || (inspected.citations.length > 0 && inspected.citations.every(c => c.title === targetSourceTitle));
    const mentionsTargetSource = !targetSourceTitle || inspected.observedTitles.includes(targetSourceTitle) || inspected.overLimit;
    const verified = inspected.citations.length > 0 && matchesSource && !inspected.incomplete && !inspected.overLimit;
    evaluated.push({
      turnIndex: pair.pairIndex,
      question: pair.question,
      answer: pair.answer,
      citations: targetSourceTitle ? inspected.citations.filter(c => c.title === targetSourceTitle) : inspected.citations,
      singleSourceCitationsOnly: matchesSource,
      sourceTitles: inspected.observedTitles,
      mentionsTargetSource,
      verified,
      overLimit: inspected.overLimit,
    });
  }

  // Missing citation evidence cannot prove that the latest answer is unrelated.
  // Do not silently substitute an older turn when the newest source is unknown.
  const newest = evaluated.at(-1);
  if (targetSourceTitle && newest && !newest.sourceTitles.length &&
      evaluated.some(item => item.mentionsTargetSource && item.verified)) {
    return {
      outcome: 'unverified', reason: 'latest_answer_unverified',
      readOnly: true, askedNewQuestion: false, answerOrigin: 'existing_readback',
      notebookId: observedId, notebookTitle: visibleTitle, sources,
    };
  }
  const relevant = evaluated.filter(e => e.mentionsTargetSource);
  if (!relevant.length) {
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

  // If a partial question query matched multiple turns, never arbitrarily pick the newest one;
  // return distinguishable numbered candidates for explicit user selection.
  if (isPartialMultiMatch && relevant.length > 1) {
    const candidates = relevant.slice(0, 10).map((item, idx) => ({
      number: idx + 1,
      turnIndex: item.turnIndex,
      question: item.question,
      answerPreview: item.answer.slice(0, 160),
      sourceTitles: item.sourceTitles,
      citationCount: item.citations.length,
      verified: item.verified,
    }));
    return {
      outcome: 'completed',
      readOnly: true,
      askedNewQuestion: false,
      answerOrigin: 'existing_readback',
      readbackStatus: 'candidates_found',
      requiresUserChoice: true,
      ownerMatched: true,
      restricted: requirePrivateShare,
      originalVerified: false,
      originalVerificationStatus: 'candidates_selection_required',
      notebookId: observedId,
      notebookUrl: currentUrl,
      notebookTitle: visibleTitle,
      sourceTitle: targetSourceTitle ?? null,
      candidates,
      matchedTurnCount: relevant.length,
    };
  }

  // Never substitute an older verified turn when the latest relevant turn fails verification.
  const latestRelevant = relevant.at(-1);
  if (!latestRelevant.verified) {
    return {
      outcome: 'unverified',
      reason: relevant.some(r => r.verified) ? 'latest_answer_unverified' : 'existing_answer_not_found',
      readOnly: true,
      askedNewQuestion: false,
      answerOrigin: 'existing_readback',
      notebookId: observedId,
      notebookTitle: visibleTitle,
      sources,
    };
  }

  const verifiedTurns = relevant.filter(r => r.verified);
  const originalVerified = Boolean(originalText) && latestRelevant.citations.every(c => c.verifiedAgainstOriginal === true);
  return {
    outcome: 'completed',
    readOnly: true,
    askedNewQuestion: false,
    answerOrigin: 'existing_readback',
    readbackStatus: 'verified_answer',
    ownerMatched: true,
    restricted: requirePrivateShare,
    originalVerified,
    originalVerificationStatus: originalVerified ? 'verified_against_original' : 'citation_observed_only',
    notebookId: observedId,
    notebookUrl: currentUrl,
    notebookTitle: visibleTitle,
    sourceTitle: targetSourceTitle ?? latestRelevant.sourceTitles[0] ?? null,
    question: latestRelevant.question,
    answer: latestRelevant.answer,
    citations: latestRelevant.citations,
    matchedTurnCount: verifiedTurns.length,
    turns: verifiedTurns.map(({turnIndex, question, answer, citations, singleSourceCitationsOnly, sourceTitles}) => ({
      turnIndex, question, answer, citations, singleSourceCitationsOnly, sourceTitles,
    })),
  };
}

// Feature E: Ask a NEW question on a verified EXISTING NotebookLM source without re-uploading.
// Proof is per observation. Never synthesize a persistent import receipt from a lookup.
// Only a source-bound browser-local PDF can supply missing original bytes. Never click,
// download from the network, persist a blob URL, or rely on quoted text for equality.
export async function classifyLiveSource(notebook, options) {
  const result = classifyExistingSource(options);
  if (result.code !== SOURCE_REUSE_STATES.EXISTING_CANDIDATE_FOUND.code) return result;
  const source = result.matchedSource;
  const id = source?.sourceId;
  const unavailable = reason => ({...result, reason});
  if (!id) return unavailable('stable_source_id_unavailable');
  const c = options.candidate;
  if (!options.driveVerified || !DRIVE_ID_RE.test(c.fileId ?? '') || !SHA256_RE.test(c.sha256 ?? '') ||
      !Number.isSafeInteger(c.byteLength) || c.byteLength < 5 || c.byteLength > 64 * 1024 * 1024 ||
      c.fileName !== source.title || (c.sourceId && c.sourceId !== id) ||
      options.existingSources.filter(s => s.sourceId === id || s.title === c.fileName).length !== 1)
    return unavailable('original_identity_incomplete');
  const owner = ownerDigest(options.ownerEmail);
  if (options.receipts.some(r => r.ownerHash === owner && r.notebookId === options.notebookId &&
      (r.sourceId === id || r.fileName === c.fileName || r.driveFileId === c.fileId)))
    return unavailable('existing_receipt_conflict');
  const proof = await notebook.evaluate(async ({id, name, size}) => {
    if (location.origin !== 'https://notebook.google.com') return null;
    const rows = [...document.querySelectorAll('[data-testid="source-item"], .single-source-container')];
    const matches = rows.filter(r => !rows.some(o => o !== r && o.contains(r)) &&
      [r, ...r.querySelectorAll('[data-source-id]')].some(el => el.getAttribute('data-source-id') === id));
    if (matches.length !== 1) return null;
    const row = matches[0];
    const links = row.querySelectorAll('a[download]');
    const a = links[0];
    if (links.length !== 1 || a.download !== name || !a.getClientRects().length ||
        !a.href.startsWith('blob:' + location.origin + '/')) return null;
    const href = a.href;
    const response = await fetch(href, {redirect:'error', signal:AbortSignal.timeout(5000)});
    if (!response.ok || response.headers.get('content-type') !== 'application/pdf' ||
        Number(response.headers.get('content-length')) !== size) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length !== size || String.fromCharCode(...bytes.subarray(0, 5)) !== '%PDF-') return null;
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    if (!row.isConnected || !row.contains(a) || a.href !== href || a.download !== name) return null;
    return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2,'0')).join('');
  }, {id, name:c.fileName, size:c.byteLength}).catch(() => null);
  if (!proof) return unavailable('source_pdf_bytes_unavailable');
  if (proof !== c.sha256) return unavailable('source_pdf_hash_mismatch');
  if (notebookId(notebook.url()) !== options.notebookId) fail('other_provider_page');
  return {...result, ...SOURCE_REUSE_STATES.EXACT_ORIGINAL_VERIFIED,
    requiresUserConfirmation:true, reason:'live_source_bytes_match_verified_drive',
    checks:{...result.checks, hashMatched:true, sizeMatched:true, liveBytesMatched:true}};
}

// Recheck the same proof after source selection and before the single submit.
export async function askExistingNotebookSource(notebook, gemini, settings, job, originalText = null) {
  if (!job?.fileName || !job?.question || job.confirmReuse !== true) fail('invalid_existing_source_job');
  if (job.driveSource && (job.driveSource.fileName !== job.fileName ||
      (job.sha256 && job.sha256 !== job.driveSource.sha256) ||
      (job.byteLength && job.byteLength !== job.driveSource.byteLength))) fail('invalid_existing_source_job');
  await verifyOwnerPages(notebook, gemini, settings);

  // Confirm the existing source is unique in this notebook AND strictly verified against its original receipt.
  const observedId = notebookId(notebook.url());
  const sources = await inspectNotebookSources(notebook);
  const matching = sources.filter(s => s.title === job.fileName);
  if (matching.length === 0) fail('existing_source_not_found');
  if (matching.length !== 1) fail('existing_source_identity_unverified');

  const receipts = Array.isArray(job.receipts)
    ? job.receipts
    : (settings?.dir ? readSourceLedger(settings.dir, {strict:true}) : []);
  const candidate = {
    fileName: job.fileName,
    ...(job.driveSource ?? {}),
    ...(job.sha256 ? {sha256: job.sha256} : {}),
    ...(job.byteLength ? {byteLength: job.byteLength} : {}),
    ...(job.sourceId ? {sourceId: job.sourceId} : {}),
  };
  const evidence = {
    ownerEmail: settings.ownerEmail,
    notebookId: observedId,
    existingSources: sources,
    candidate,
    receipts,
    driveVerified: Boolean(job.driveSource && originalText?.trim()),
  };
  const classification = await classifyLiveSource(notebook, evidence);
  if (classification.code !== SOURCE_REUSE_STATES.EXACT_ORIGINAL_VERIFIED.code || !classification.reuseAllowed) {
    fail('existing_source_identity_unverified');
  }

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

  // Source selection and sharing dialogs can re-render the list before submission.
  async function checkSelection() {
    const rows = await inspectNotebookSources(notebook);
    const selected = rows.filter(s => s.checked);
    if (!originalText?.trim() || !job.driveSource ||
        (!classification.checks?.driveIdMatched && !classification.checks?.liveBytesMatched) ||
        selected.length !== 1 || selected[0].title !== job.fileName ||
        rows.filter(s => s.title === job.fileName).length !== 1 ||
        !selected[0].sourceId || selected[0].sourceId !== matching[0].sourceId ||
        notebookId(notebook.url()) !== observedId) fail('existing_source_identity_unverified');
    return rows;
  }
  await checkSelection();
  const input = notebook.getByRole('textbox', {name: UI.query});
  await input.fill(job.question);
  const rows = await checkSelection();
  const refreshed = await classifyLiveSource(notebook, {...evidence, existingSources:rows,
    receipts:settings?.dir && !Array.isArray(job.receipts) ? readSourceLedger(settings.dir, {strict:true}) : receipts});
  if (!refreshed.reuseAllowed || refreshed.reason !== classification.reason ||
      await userTurns.count() !== baseline) fail('existing_source_identity_unverified');
  await checkSelection();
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
    sourceId: matching[0].sourceId,
    ...(candidate.sha256 ? {sourceSha256: candidate.sha256} : {}),
    ownerMatched: true,
    restricted: true,
    originalVerified: Boolean(originalText) && citations.every(c => c.verifiedAgainstOriginal === true),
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
