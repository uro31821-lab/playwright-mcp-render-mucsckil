import {activeAccount, notebookId, providerPage} from './session.mjs';

const UI = {
  account: /^(?:Google 계정|Google Account):/i,
  share: /^(?:노트북 공유|Share notebook)$/i,
  query: /^(?:쿼리 상자|Query box|Chat input)$/i,
};

const normalized = value => String(value ?? '').replace(/\s+/gu, ' ').trim();
const escapeRE = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const ALLOWED_NOTEBOOK_ORIGINS = Object.freeze(['https://notebook.google.com', 'https://notebooklm.google.com']);
const MAX_PROBE_SLOTS = 8;

function extractEmailsFromText(value) {
  if (typeof value !== 'string' || !value || value.length > 2048) return [];
  const tokens = normalized(value).split(/[\s()<>,;:"\[\]{}]+/u).filter(x => x.includes('@'));
  return [...new Set(tokens.map(t => t.toLowerCase()))];
}

// Strict active Google Account evidence reader.
// Never trusts display names alone, page body text, URL authuser slot, or cookies.
export async function readActiveAccountEvidence(page, {timeout = 12000} = {}) {
  const matches = page.getByRole('button', {name: UI.account}).or(page.getByRole('link', {name: UI.account}));
  try {
    await matches.first().waitFor({state: 'visible', timeout});
  } catch {
    return {found: false, ambiguous: false, emails: [], hasParenthesizedEmail: false};
  }
  const count = await matches.count();
  if (count !== 1) return {found: true, ambiguous: true, count, emails: [], hasParenthesizedEmail: false};
  const evidence = await matches.evaluate(el => {
    const ariaLabel = el.getAttribute('aria-label');
    const title = el.getAttribute('title');
    if (!el.isConnected) return null;
    const labelledBy = el.getAttribute('aria-labelledby');
    if (labelledBy === null) return {label: ariaLabel || title, ariaLabel, title};
    if (labelledBy.length > 2048) return null;
    const ids = labelledBy.trim().split(/\s+/u);
    if (ids.length < 1 || ids.length > 8 || new Set(ids).size !== ids.length ||
        ids.some(id => !id || id.length > 256)) return null;
    const parts = [];
    for (const id of ids) {
      const refs = el.ownerDocument.querySelectorAll('#' + CSS.escape(id));
      if (refs.length !== 1 || refs[0] === el) return null;
      const value = refs[0].textContent;
      if (typeof value !== 'string' || !value.trim() || value.length > 1024) return null;
      parts.push(value.replace(/\s+/gu, ' ').trim());
    }
    const label = parts.join(' ');
    if (label.length > 2048) return null;
    return {label, ariaLabel, title};
  });
  if (!evidence || typeof evidence.label !== 'string' || !evidence.label.trim() || evidence.label.length > 2048) {
    return {found: true, ambiguous: true, emails: [], hasParenthesizedEmail: false};
  }
  const allTexts = [evidence.label, evidence.ariaLabel, evidence.title].filter(v => typeof v === 'string');
  const allEmails = [...new Set(allTexts.flatMap(extractEmailsFromText))];
  const parenEmails = [...evidence.label.matchAll(/\(([^\s()@]+@[^\s()@]+\.[^\s()@]+)\)/gu)].map(m => m[1].toLowerCase());
  return {
    found: true,
    ambiguous: allEmails.length > 1 || parenEmails.length !== 1,
    emails: allEmails,
    parenthesizedEmail: parenEmails.length === 1 ? parenEmails[0] : null,
    hasParenthesizedEmail: parenEmails.length === 1,
  };
}

export function evidenceMatchesOwner(evidence, expectedEmail) {
  if (!evidence?.found || evidence.ambiguous || !evidence.hasParenthesizedEmail) return false;
  if (typeof expectedEmail !== 'string' || !expectedEmail.trim()) return false;
  const expected = expectedEmail.trim().toLowerCase();
  return evidence.parenthesizedEmail === expected &&
    evidence.emails.length === 1 &&
    evidence.emails[0] === expected;
}

// Build canonical NotebookLM home or notebook URL for a dynamically resolved authuser slot.
// Never persists or hardcodes a specific slot number.
export function buildNotebookUrlForSlot(target, {origin = 'https://notebook.google.com', authUser = null} = {}) {
  const safeOrigin = ALLOWED_NOTEBOOK_ORIGINS.includes(origin) ? origin : 'https://notebook.google.com';
  const slot = authUser != null && /^\d{1,4}$/.test(String(authUser)) ? String(authUser) : null;
  if (!target || target === 'home') {
    const url = new URL(safeOrigin + '/');
    if (slot !== null) url.searchParams.set('authuser', slot);
    return url.href;
  }
  const id = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(target)
    ? target.toLowerCase()
    : notebookId(target);
  if (!id) throw Error('invalid_notebook_target');
  const url = new URL(`${safeOrigin}/notebook/${id}`);
  if (slot !== null) url.searchParams.set('authuser', slot);
  return url.href;
}

// Classify page location while tolerating Google's first-party ?pli=1 redirect on home.
export function classifyNotebookPage(rawUrl, expectedNotebookUrl = null) {
  let url;
  try { url = new URL(rawUrl); } catch { return 'other'; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return 'other';
  if (url.hostname === 'accounts.google.com') {
    return /(?:^|\/)(?:accountchooser|selectaccount|chooseaccount)(?:\/|$)/i.test(url.pathname)
      ? 'google_account_selection_required'
      : 'google_sign_in_required';
  }
  if (!['notebook.google.com', 'notebooklm.google.com'].includes(url.hostname)) return 'other';
  const normalizedUrl = new URL(url.href);
  normalizedUrl.searchParams.delete('pli');
  const base = providerPage(normalizedUrl.href, 'notebook', expectedNotebookUrl);
  if (base !== 'other') return base;
  if (/^\/(?:u\/\d+\/?)?$/.test(normalizedUrl.pathname)) return 'notebook_home';
  return 'other';
}

// Verify Drive OAuth owner matches settings.ownerEmail without exposing any account strings.
async function verifyDriveOwnerIfPresent(driveClient, ownerEmail) {
  if (!driveClient) return null;
  if (typeof driveClient?.about?.get !== 'function') return false;
  try {
    const res = await driveClient.about.get({fields: 'user(emailAddress,me)'}, {timeout: 20000, retry: false, maxRedirects: 0});
    const email = res?.data?.user?.emailAddress;
    return res?.data?.user?.me === true &&
      typeof email === 'string' &&
      email.trim().toLowerCase() === ownerEmail.trim().toLowerCase();
  } catch {
    return false;
  }
}

// Feature A: Dynamic multi-account Google owner identification without hardcoded authuser.
// Checks the default active account first, then probes already-signed-in authuser slots
// on the first-party NotebookLM origin until exact parenthesized owner email matches.
export async function resolveOwnerAccount(page, {
  ownerEmail,
  targetUrl = null,
  driveClient = null,
  maxSlots = 5,
  timeout = 12000,
  gotoOptions = {waitUntil: 'domcontentloaded', timeout: 25000},
} = {}) {
  if (typeof ownerEmail !== 'string' || !/^[^\s()@]+@[^\s()@]+\.[^\s()@]+$/.test(ownerEmail)) {
    throw Error('invalid_settings');
  }
  const boundSlots = Math.min(Math.max(1, Number(maxSlots) || 5), MAX_PROBE_SLOTS);
  const driveOwnerMatched = await verifyDriveOwnerIfPresent(driveClient, ownerEmail);
  if (driveOwnerMatched === false) {
    return {
      status: 'drive_owner_unverified',
      ownerMatched: false,
      defaultAccountMatched: false,
      switchedFromDefault: false,
      resolvedAuthUser: null,
      resolvedOrigin: null,
      driveOwnerMatched: false,
      requiresManualLogin: false,
    };
  }

  const baseTarget = targetUrl ? notebookId(targetUrl) : null;
  const checkPage = async (probeUrl, slotLabel) => {
    await page.goto(probeUrl, gotoOptions);
    const loc = classifyNotebookPage(page.url(), targetUrl);
    if (loc === 'google_sign_in_required' || loc === 'google_account_selection_required') {
      return {state: loc, origin: null, evidence: null};
    }
    if (!['notebook_home', 'target_notebook', 'target_source_picker'].includes(loc)) {
      return {state: 'other_provider_page', origin: null, evidence: null};
    }
    const evidence = await readActiveAccountEvidence(page, {timeout});
    if (evidenceMatchesOwner(evidence, ownerEmail)) {
      // Final strict verification via session.mjs activeAccount()
      await activeAccount(page, ownerEmail);
      const finalUrl = new URL(page.url());
      return {
        state: 'matched',
        origin: finalUrl.origin,
        authUser: finalUrl.searchParams.get('authuser') ?? slotLabel,
        evidence,
      };
    }
    return {
      state: evidence.found ? 'account_mismatch' : 'account_control_missing',
      origin: new URL(page.url()).origin,
      evidence,
    };
  };

  // 1. Check default account first (no hardcoded authuser).
  const initialUrl = baseTarget
    ? buildNotebookUrlForSlot(baseTarget, {authUser: null})
    : buildNotebookUrlForSlot('home', {authUser: null});
  const first = await checkPage(initialUrl, null);
  if (first.state === 'matched') {
    return {
      status: 'owner_verified',
      ownerMatched: true,
      defaultAccountMatched: true,
      switchedFromDefault: false,
      resolvedAuthUser: first.authUser,
      resolvedOrigin: first.origin,
      driveOwnerMatched,
      requiresManualLogin: false,
    };
  }
  if (first.state === 'google_sign_in_required' || first.state === 'google_account_selection_required') {
    return {
      status: first.state,
      ownerMatched: false,
      defaultAccountMatched: false,
      switchedFromDefault: false,
      resolvedAuthUser: null,
      resolvedOrigin: null,
      driveOwnerMatched,
      requiresManualLogin: true,
    };
  }

  // 2. Default account did not match owner (multi-account browser!).
  // Probe already-logged-in slots 0..boundSlots-1 dynamically on first-party origin.
  const seenMismatchEmails = new Set(first.evidence?.emails ?? []);
  let repeatedSameSlot = 0;
  for (let slot = 0; slot < boundSlots; slot++) {
    const candidateUrl = baseTarget
      ? buildNotebookUrlForSlot(baseTarget, {origin: first.origin ?? 'https://notebook.google.com', authUser: slot})
      : buildNotebookUrlForSlot('home', {origin: first.origin ?? 'https://notebook.google.com', authUser: slot});
    const probe = await checkPage(candidateUrl, String(slot));
    if (probe.state === 'matched') {
      return {
        status: 'owner_account_switch_verified',
        ownerMatched: true,
        defaultAccountMatched: false,
        switchedFromDefault: true,
        resolvedAuthUser: String(slot),
        resolvedOrigin: probe.origin,
        driveOwnerMatched,
        requiresManualLogin: false,
      };
    }
    if (probe.state === 'google_sign_in_required' || probe.state === 'google_account_selection_required') {
      // Reached past signed-in slots
      break;
    }
    const email = probe.evidence?.parenthesizedEmail;
    if (email && seenMismatchEmails.has(email) && slot > 0) {
      // Google redirects out-of-range authuser=N back to the default signed-in slot.
      repeatedSameSlot++;
      if (repeatedSameSlot >= 2) break;
    } else if (email) {
      seenMismatchEmails.add(email);
    }
  }

  return {
    status: first.state === 'account_control_missing' ? 'notebooklm_ui_changed' : 'owner_account_unverified',
    ownerMatched: false,
    defaultAccountMatched: false,
    switchedFromDefault: false,
    resolvedAuthUser: null,
    resolvedOrigin: first.origin,
    driveOwnerMatched,
    requiresManualLogin: true,
  };
}

// Feature G: Read-only NotebookLM domain and UI layout compatibility detector.
export async function inspectNotebookUiCompatibility(page) {
  const url = page.url();
  let origin = null;
  let domainRecognized = false;
  try {
    const parsed = new URL(url);
    origin = parsed.origin;
    domainRecognized = ALLOWED_NOTEBOOK_ORIGINS.includes(parsed.origin);
  } catch {}
  const accountVisible = await page.getByRole('button', {name: UI.account})
    .or(page.getByRole('link', {name: UI.account})).first().isVisible().catch(() => false);
  const dom = await page.evaluate(() => {
    const hasTitleInput = Array.from(document.querySelectorAll('input')).some(el => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && el.type !== 'checkbox' && el.type !== 'radio';
    });
    const sourceItems = document.querySelectorAll('[data-testid="source-item"], .single-source-container').length;
    const chatMessages = document.querySelectorAll('chat-message').length;
    const markerCitations = document.querySelectorAll('button.citation-marker').length;
    const labeledCitations = Array.from(document.querySelectorAll('chat-message button'))
      .filter(b => /^\d+\s*:/.test(b.getAttribute('aria-label') || '')).length;
    const projectButtons = document.querySelectorAll('project-button').length;
    return {hasTitleInput, sourceItems, chatMessages, markerCitations, labeledCitations, projectButtons};
  }).catch(() => null);

  const shareVisible = await page.getByRole('button', {name: UI.share}).first().isVisible().catch(() => false);
  const queryVisible = await page.getByRole('textbox', {name: UI.query}).first().isVisible().catch(() => false);
  const citationStyle = !dom ? 'unknown'
    : dom.markerCitations > 0 ? 'citation-marker'
    : dom.labeledCitations > 0 ? 'aria-label'
    : 'none';

  const compatible = domainRecognized && accountVisible && !!dom && (dom.projectButtons > 0 || (dom.hasTitleInput && shareVisible));
  return {
    compatible,
    domainRecognized,
    origin,
    accountControlVisible: accountVisible,
    shareButtonVisible: shareVisible,
    queryBoxVisible: queryVisible,
    citationStyle,
    counts: dom ? {
      projectButtons: dom.projectButtons,
      sourceItems: dom.sourceItems,
      chatMessages: dom.chatMessages,
      markerCitations: dom.markerCitations,
      labeledCitations: dom.labeledCitations,
    } : null,
  };
}
