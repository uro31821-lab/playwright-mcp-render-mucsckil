import {createHash} from 'node:crypto';

export const ADAPTER = 'playwright-public-web-v1';
export const CLOCK_SKEW_MS = 30000;
export const MAX_RESULT_BYTES = 192 * 1024;
export const allowedHosts = Object.freeze([
  'www.google.com', 'www.google.co.kr', 'search.naver.com', 'www.naver.com',
  'www.koreanair.com', 'm.koreanair.com', 'www.booking.com', 'www.agoda.com',
  'www.hotels.com', 'kr.hotels.com',
]);
export const safeReasons = Object.freeze([
  'web_authentication_required', 'web_challenge_required', 'web_page_unavailable',
  'web_result_unverified', 'web_navigation_blocked', 'web_dns_unavailable',
  'web_private_address', 'web_timeout', 'web_cancelled', 'browser_unavailable',
  'browser_policy_unavailable', 'execution_interrupted', 'duplicate_job', 'invalid_job',
  'worker_response_unavailable', 'verification_incomplete', 'execution_failed', 'job_expired',
]);
const hosts = new Set(allowedHosts);
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const hex = /^[a-f0-9]{64}$/;
const controls = /[\u0000-\u001f\u007f]/u;
const textControls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;
const forbiddenPart = /(?:^|[\/._-])(?:log-?in|log-?out|sign-?in|sign-?out|oauth|auth|sso|accounts?|myaccount|payment|payments|pay|checkout|purchase|confirm|cancel|delete|remove|update|create|upload|subscribe|unsubscribe|admin|cart|basket)(?:$|[\/._-])/iu;
const secretParameter = /(?:auth|token|secret|password|passwd|session|cookie|csrf|xsrf|sso|credential|signature|access.?key|api.?key|client.?key|saml)|^(?:code|sid|key|sig|hmac|jwt|ticket|action|op|method|redirect|redirect_uri|return|returnurl|return_url|callback|continue|next|url)$/iu;

export const plainObject = x => !!x && typeof x === 'object' && !Array.isArray(x) &&
  (Object.getPrototypeOf(x) === Object.prototype || Object.getPrototypeOf(x) === null);
const exactKeys = (x, required, optional = []) => plainObject(x) &&
  required.every(k => Object.hasOwn(x, k)) && Object.keys(x).every(k => required.includes(k) || optional.includes(k));
const line = (x, max) => typeof x === 'string' && x.length > 0 && x.length <= max &&
  x.trim() === x && !controls.test(x);
const block = (x, max) => typeof x === 'string' && x.trim().length > 0 && x.length <= max && !textControls.test(x);
const timestamp = x => Number.isSafeInteger(x) && x >= 0;

// The allowlist applies independently to task input, final navigation and every
// result link. Browser/network guards must enforce it again before each request.
export function allowedUrl(raw) {
  if (!line(raw, 4096) || /\\/u.test(raw)) return null;
  const authority = /^https:\/\/([^/?#]+)/iu.exec(raw)?.[1];
  if (!authority || /[:@]/u.test(authority)) return null; // Includes explicit :443.
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || !hosts.has(url.hostname) || url.port || url.username || url.password || url.hash) return null;
    let path = url.pathname;
    for (let depth = 0; depth < 3; depth++) {
      if (controls.test(path) || /\\/u.test(path) || forbiddenPart.test(path) || /%(?:2f|5c|00)/iu.test(path)) return null;
      const decoded = decodeURIComponent(path);
      if (decoded === path) break;
      path = decoded;
    }
    if (path.includes('%') || forbiddenPart.test(path) || /\/(?:url|redirect)\/?$/iu.test(path)) return null;
    for (const [key, value] of url.searchParams) {
      // URLSearchParams has already decoded once; remaining escapes in names
      // must not hide auth parameters from a server that decodes a second time.
      if (!key || key.length > 120 || key.includes('%') || controls.test(key) || controls.test(value) || secretParameter.test(key)) return null;
    }
    url.searchParams.sort();
    // Unicode input can expand substantially when URL-encoded. A canonical URL
    // must pass the same limit when normalized again by another boundary.
    return url.href.length <= 4096 ? url.href : null;
  } catch { return null; }
}

export function normalizeTask(raw) {
  if (!plainObject(raw)) return null;
  if (raw.kind === 'search') {
    if (!exactKeys(raw, ['kind', 'query', 'provider', 'limit']) ||
        typeof raw.query !== 'string' || raw.query.length > 500 || controls.test(raw.query) ||
        !['google', 'naver'].includes(raw.provider) || !Number.isInteger(raw.limit) || raw.limit < 1 || raw.limit > 5) return null;
    const query = raw.query.normalize('NFC').trim().replace(/\s+/gu, ' ');
    if (!query || query.length > 500) return null;
    const search = new URL(raw.provider === 'google' ? 'https://www.google.com/search' : 'https://search.naver.com/search.naver');
    search.searchParams.set(raw.provider === 'google' ? 'q' : 'query', query);
    if (raw.provider === 'google') search.searchParams.set('num', String(raw.limit));
    if (!allowedUrl(search.href)) return null;
    return {kind: 'search', query, provider: raw.provider, limit: raw.limit};
  }
  if (raw.kind === 'read') {
    if (!exactKeys(raw, ['kind', 'urls']) || !Array.isArray(raw.urls) || raw.urls.length < 1 || raw.urls.length > 3) return null;
    const urls = raw.urls.map(allowedUrl);
    if (urls.some(url => !url) || new Set(urls).size !== urls.length) return null;
    return {kind: 'read', urls};
  }
  return null;
}

export function taskDigest(task) {
  const canonical = normalizeTask(task);
  return canonical ? createHash('sha256').update(JSON.stringify(canonical)).digest('hex') : null;
}

export function workerInfo(raw) {
  if (!exactKeys(raw, ['workerId', 'hostname', 'adapter']) || !uuid.test(raw.workerId) ||
      !line(raw.hostname, 128) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(raw.hostname) || raw.adapter !== ADAPTER) return null;
  return {workerId: raw.workerId, hostname: raw.hostname, adapter: ADAPTER};
}

function searchUrl(raw, task) {
  const normalized = allowedUrl(raw);
  if (!normalized) return null;
  const url = new URL(normalized);
  const key = task.provider === 'google' ? 'q' : 'query';
  const target = task.provider === 'google'
    ? ['www.google.com', 'www.google.co.kr'].includes(url.hostname) && url.pathname === '/search'
    : url.hostname === 'search.naver.com' && url.pathname === '/search.naver';
  const query = url.searchParams.getAll(key);
  return target && query.length === 1 && query[0].normalize('NFC').trim().replace(/\s+/gu, ' ') === task.query ? normalized : null;
}

// These timestamps and host identifiers are authenticated worker reports, not
// independent hardware attestation. Permit bounded PC/server clock skew.
export function validResult(input, job, assignedWorker) {
  const task = normalizeTask(job?.task), worker = workerInfo(assignedWorker);
  if (!task || !worker || job.taskDigest !== taskDigest(task) || !timestamp(job.claimedAt) || !timestamp(job.expiresAt) ||
      !exactKeys(input, ['pages', 'execution']) || !Array.isArray(input.pages) || input.pages.length < 1 || input.pages.length > 3) return null;
  const e = input.execution;
  if (!exactKeys(e, ['workerId', 'hostname', 'adapter', 'startedAt', 'finishedAt']) ||
      e.workerId !== worker.workerId || e.hostname !== worker.hostname || e.adapter !== worker.adapter ||
      !timestamp(e.startedAt) || !timestamp(e.finishedAt) || e.startedAt > e.finishedAt ||
      e.startedAt < job.claimedAt - CLOCK_SKEW_MS || e.finishedAt > job.expiresAt + CLOCK_SKEW_MS ||
      (timestamp(job.now) && e.finishedAt > job.now + CLOCK_SKEW_MS)) return null;
  if (task.kind === 'search' && input.pages.length !== 1) return null;
  if (task.kind === 'read' && input.pages.length !== task.urls.length) return null;
  const pages = [], seen = new Set();
  for (const page of input.pages) {
    if (!exactKeys(page, ['requestedUrl', 'url', 'title', 'text', 'capturedAt', 'links']) ||
        !line(page.title, 240) || !block(page.text, 8000) || !timestamp(page.capturedAt) ||
        page.capturedAt < e.startedAt || page.capturedAt > e.finishedAt || !Array.isArray(page.links) ||
        page.links.length > (task.kind === 'search' ? task.limit : 5)) return null;
    const requested = allowedUrl(page.requestedUrl), landed = allowedUrl(page.url);
    if (!requested || !landed || seen.has(requested)) return null;
    seen.add(requested);
    if (task.kind === 'search') {
      if (!searchUrl(requested, task) || !searchUrl(landed, task)) return null;
    } else if (!task.urls.includes(requested) || new URL(requested).hostname !== new URL(landed).hostname) return null;
    const links = [];
    for (const link of page.links) {
      if (!exactKeys(link, ['title', 'url']) || !line(link.title, 240)) return null;
      const url = allowedUrl(link.url);
      if (!url) return null;
      links.push({title: link.title, url});
    }
    pages.push({requestedUrl: requested, url: landed, title: page.title, text: page.text, capturedAt: page.capturedAt, links});
  }
  const result = {pages, execution: {workerId: worker.workerId, hostname: worker.hostname, adapter: worker.adapter,
    startedAt: e.startedAt, finishedAt: e.finishedAt}};
  // Covers combinations of maximum fields and JSON escaping, not only each
  // individual field. The HTTP receipt and encrypted storage have larger caps.
  return Buffer.byteLength(JSON.stringify(result), 'utf8') <= MAX_RESULT_BYTES ? result : null;
}

export function normalizeReceipt(input) {
  if (!exactKeys(input, ['jobId', 'lease', 'taskDigest', 'outcome'], ['operation', 'reason', 'result']) ||
      (input.operation != null && input.operation !== 'complete') || !uuid.test(input.jobId) || !hex.test(input.lease) ||
      !hex.test(input.taskDigest) || !['completed', 'needs_user', 'failed', 'outcome_unknown'].includes(input.outcome) ||
      (input.reason != null && !safeReasons.includes(input.reason)) ||
      (input.outcome === 'completed' ? !plainObject(input.result) : Object.hasOwn(input, 'result'))) return null;
  return {jobId: input.jobId, lease: input.lease, taskDigest: input.taskDigest, outcome: input.outcome,
    ...(input.reason != null ? {reason: input.reason} : {}), ...(input.result != null ? {result: input.result} : {})};
}
