import {lookup as systemLookup} from 'node:dns/promises';
import {request as httpsRequest} from 'node:https';
import {isIP} from 'node:net';
import {gunzipSync, inflateSync, brotliDecompressSync} from 'node:zlib';
import {setTimeout as pause} from 'node:timers/promises';
import {normalizeTask, allowedUrl, allowedHosts} from '../station-web/contract.mjs';

const MAX_RESPONSE = 2 * 1024 * 1024;
const MAX_TOTAL = 8 * 1024 * 1024;
const MAX_REQUESTS = 128;
const TOTAL_TIMEOUT = 60000;
const PAGE_TIMEOUT = 18000;
const permittedResources = new Set(['document', 'stylesheet', 'script', 'xhr', 'fetch']);
const fixedReasons = new Set(['web_authentication_required', 'web_challenge_required', 'web_page_unavailable',
  'web_result_unverified', 'web_navigation_blocked', 'web_dns_unavailable', 'web_private_address',
  'web_timeout', 'web_cancelled', 'browser_unavailable', 'browser_policy_unavailable']);
const normalizeText = (raw, max) => String(raw ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, '')
  .replace(/\s+/gu, ' ').trim().slice(0, max).trim();

function failure(reason) {
  const error = new Error(fixedReasons.has(reason) ? reason : 'web_page_unavailable');
  error.outcome = ['web_authentication_required', 'web_challenge_required'].includes(error.message) ? 'needs_user' : 'failed';
  return error;
}

// DNS is resolved once in the trusted worker, then pinned for every HTTPS
// request. Numeric, private, link-local, multicast and documentation addresses
// are never usable as a destination. IPv6 is deliberately unsupported in v1.
export function isPublicIPv4(value) {
  if (isIP(value) !== 4) return false;
  const [a, b, c] = value.split('.').map(Number);
  return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 192 && b === 0) || (a === 192 && b === 2) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 198 && (b === 18 || b === 19)) || (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113));
}

export function searchUrl(task) {
  const url = new URL(task.provider === 'naver' ? 'https://search.naver.com/search.naver' : 'https://www.google.com/search');
  url.searchParams.set(task.provider === 'naver' ? 'query' : 'q', task.query);
  if (task.provider !== 'naver') url.searchParams.set('num', String(task.limit));
  return url.href;
}

function userStep(raw) {
  try {
    const url = new URL(raw);
    if (['accounts.google.com', 'nid.naver.com'].includes(url.hostname) || /\/(?:login|signin|sign-in|oauth)(?:\/|$)/iu.test(url.pathname))
      return 'web_authentication_required';
    if (url.hostname === 'consent.google.com' || /\/(?:sorry|captcha|challenge)(?:\/|$)/iu.test(url.pathname))
      return 'web_challenge_required';
  } catch {}
  return null;
}

export function permittedRequest(raw, method, resourceType) {
  return ['GET', 'HEAD'].includes(method) && permittedResources.has(resourceType) && !!allowedUrl(raw);
}

async function pinsFor(required, lookup, signal) {
  const hosts = new Set(required.map(raw => new URL(raw).hostname));
  const pins = new Map();
  await Promise.all(allowedHosts.map(async host => {
    try {
      const rows = await lookup(host, {all: true, family: 4, verbatim: true});
      if (!Array.isArray(rows) || !rows.length) throw failure('web_dns_unavailable');
      if (rows.some(row => !isPublicIPv4(row.address))) throw failure('web_private_address');
      pins.set(host, rows[0].address);
    } catch (error) {
      if (hosts.has(host)) throw failure(error?.message === 'web_private_address' ? 'web_private_address' : 'web_dns_unavailable');
    }
  }));
  if (signal.aborted) throw failure(signal.reason?.message ?? 'web_cancelled');
  return pins;
}

function decodeBody(buffer, encoding) {
  const options = {maxOutputLength: MAX_RESPONSE};
  if (!encoding || encoding === 'identity') return buffer;
  if (encoding === 'gzip') return gunzipSync(buffer, options);
  if (encoding === 'deflate') return inflateSync(buffer, options);
  if (encoding === 'br') return brotliDecompressSync(buffer, options);
  throw failure('web_page_unavailable');
}

// Playwright's route.continue() does not re-run a route handler for HTTP
// redirects. Therefore every allowed resource is acquired here, with its own
// pinned lookup, certificate verification, byte limit and no browser cookies.
// No HTTP redirect is forwarded to Chromium; top-level redirects are navigated
// explicitly below after their destination is checked.
export function publicResponse(raw, {pins, signal, budget, request = httpsRequest, headers = {}, method = 'GET', slowDocument = false}) {
  const safe = allowedUrl(raw);
  if (!safe || !['GET', 'HEAD'].includes(method)) return Promise.reject(failure('web_navigation_blocked'));
  const url = new URL(safe), address = pins.get(url.hostname);
  if (!address || !isPublicIPv4(address)) return Promise.reject(failure('web_dns_unavailable'));
  if (++budget.requests > MAX_REQUESTS) return Promise.reject(failure('web_page_unavailable'));
  return new Promise((resolve, reject) => {
    let finished = false, req, response;
    const finish = (error, value) => {
      if (finished) return;
      finished = true;
      signal.removeEventListener('abort', onAbort);
      if (error) {response?.destroy(); req?.destroy(); reject(failure(error.message));}
      else resolve(value);
    };
    const onAbort = () => finish(failure(signal.reason?.message ?? 'web_cancelled'));
    if (signal.aborted) {onAbort(); return;}
    signal.addEventListener('abort', onAbort, {once: true});
    const outgoing = {'accept-encoding': 'identity', 'accept-language': 'ko-KR,ko;q=0.9,en;q=0.5', 'dnt': '1'};
    for (const name of ['accept', 'user-agent']) {
      const value = headers[name];
      if (typeof value === 'string' && value.length <= 1024 && !/[\r\n]/u.test(value)) outgoing[name] = value;
    }
    try {
      req = request({protocol: 'https:', hostname: url.hostname, servername: url.hostname, port: 443,
        path: url.pathname + url.search, method, headers: outgoing, agent: false, maxHeaderSize: 16384,
        rejectUnauthorized: true, timeout: slowDocument ? 30000 : 12000,
        lookup: (host, options, callback) => {
          if (host !== url.hostname) {callback(failure('web_navigation_blocked')); return;}
          if (options?.all) callback(null, [{address, family: 4}]); else callback(null, address, 4);
        }}, res => {
        response = res;
        const status = res.statusCode;
        if (!Number.isInteger(status) || status < 200 || status > 599) {finish(failure('web_page_unavailable')); return;}
        if (status >= 300 && status < 400 && status !== 304) {
          let redirect;
          if (typeof res.headers.location !== 'string' || !res.headers.location.trim() ||
              res.headers.location.length > 4096 || /[\u0000-\u001f\u007f]/u.test(res.headers.location)) {
            finish(failure('web_navigation_blocked')); return;
          }
          try {redirect = new URL(res.headers.location, url).href;} catch {finish(failure('web_navigation_blocked')); return;}
          res.destroy();
          const userReason = userStep(redirect);
          if (userReason) {finish(failure(userReason)); return;}
          if (!allowedUrl(redirect) || !pins.has(new URL(redirect).hostname)) {finish(failure('web_navigation_blocked')); return;}
          finish(null, {status, redirect, headers: {}, body: Buffer.alloc(0)}); return;
        }
        const chunks = []; let size = 0;
        if (Number(res.headers['content-length']) > MAX_RESPONSE) {finish(failure('web_page_unavailable')); return;}
        res.on('data', chunk => {
          const bytes = Buffer.from(chunk); size += bytes.length; budget.bytes += bytes.length;
          if (size > MAX_RESPONSE || budget.bytes > MAX_TOTAL) {finish(failure('web_page_unavailable')); return;}
          chunks.push(bytes);
        });
        res.once('error', () => finish(failure('web_page_unavailable')));
        res.once('aborted', () => finish(failure('web_page_unavailable')));
        res.once('end', () => {
          if (finished) return;
          try {
            const body = decodeBody(Buffer.concat(chunks), res.headers['content-encoding']);
            budget.bytes += Math.max(0, body.length - size);
            if (body.length > MAX_RESPONSE || budget.bytes > MAX_TOTAL) throw failure('web_page_unavailable');
            // Retain presentation/security headers; never retain cookies, HTTP
            // authentication, refresh directives, redirects or transfer encoding.
            const safeHeaders = {};
            for (const name of ['content-type', 'content-security-policy', 'x-content-type-options'])
              if (typeof res.headers[name] === 'string') safeHeaders[name] = res.headers[name];
            safeHeaders['cache-control'] = 'no-store';
            finish(null, {status, headers: safeHeaders, body});
          } catch {finish(failure('web_page_unavailable'));}
        });
      });
      req.once('timeout', () => finish(failure('web_timeout')));
      req.once('error', () => finish(failure(signal.aborted ? signal.reason?.message : 'web_page_unavailable')));
      req.end();
    } catch {finish(failure('web_page_unavailable'));}
  });
}

function acceptableNavigation(task, requested, final) {
  if (!allowedUrl(final)) return false;
  const before = new URL(requested), after = new URL(final);
  if (task.kind === 'read') return before.hostname === after.hostname;
  if (task.provider === 'naver') return after.hostname === 'search.naver.com' && after.pathname === '/search.naver' &&
    after.searchParams.getAll('query').length === 1 && after.searchParams.get('query') === task.query;
  return ['www.google.com', 'www.google.co.kr'].includes(after.hostname) && after.pathname === '/search' &&
    after.searchParams.getAll('q').length === 1 && after.searchParams.get('q') === task.query;
}

function resultLink(raw, base) {
  try {
    const url = new URL(raw, base);
    if (['www.google.com', 'www.google.co.kr'].includes(url.hostname) && url.pathname === '/url') {
      const destination = url.searchParams.get('q') ?? url.searchParams.get('url');
      return destination ? allowedUrl(destination) : null;
    }
    return allowedUrl(url.href);
  } catch {return null;}
}

function capturePage(page) {
  return page.evaluate(() => {
    const visible = node => !!node && !!node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden';
    const body = document.body;
    const root = [...document.querySelectorAll('main, [role="main"]')].find(visible) ??
      (document.querySelector('main, [role="main"]') || body);
    const password = [...document.querySelectorAll('input[type="password"]')].some(visible);
    const challenge = [...document.querySelectorAll('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], #captcha, #recaptcha, [id="challenge-running"]')].some(visible);
    const progress = root ? [root, ...root.querySelectorAll('[aria-busy="true"], [role="progressbar"]')] : [];
    const busy = progress.some(node => visible(node) && (node.getAttribute('aria-busy') === 'true' ||
      (node.getAttribute('role') === 'progressbar' && (node.getAttribute('aria-valuenow') === null ||
        node.getAttribute('aria-valuemax') === null || Number(node.getAttribute('aria-valuenow')) < Number(node.getAttribute('aria-valuemax'))))));
    const text = String(body?.innerText ?? '').slice(0, 16000);
    const contentText = String(root?.innerText ?? '').slice(0, 16000);
    const links = [...document.querySelectorAll('a[href]')].filter(visible).slice(0, 500)
      .map(node => ({title: String(node.innerText ?? '').slice(0, 240), url: String(node.href).slice(0, 4096), result: !!node.querySelector('h3')}));
    const domLoading = document.readyState === 'loading';
    const blocks = location.hostname === 'www.naver.com' && location.pathname === '/' ?
      contentText.split(/\r?\n/u).map(line => line.trim()).filter(line => line.length >= 14 && line.length <= 240).slice(0,120) : [];
    return {domLoading, blocks, title: String(document.title).slice(0, 240), text, contentText, busy, links, password, challenge};
  });
}

// DOMContentLoaded alone can mean only an SPA's loading shell is present.
// Wait at most four seconds for non-loading main content to remain stable over
// two read-only samples. Unsupported/busy pages produce an unverified outcome.
async function readyCapture(page, signal, {settle = async () => {}, pending = () => false, naverHome = false, sampleLimit = 16, navigationRetry = () => false} = {}) {
  const loading = /^(?:(?:loading|fetching|searching)(?:\s+(?:data|results|flights|hotels))?|please\s+wait|just\s+a\s+moment|(?:불러오는|로딩|검색|조회|처리)\s*중(?:입니다)?|잠시만?\s*기다려\s*주세요)[\s.!…]*$/iu;
  let previous, stable = 0, windowKey, samples = [];
  for (let sample = 0; sample <= sampleLimit; ++sample) {
    if (signal.aborted) throw failure(signal.reason?.message ?? 'web_cancelled');
    await settle();
    if (signal.aborted) throw failure(signal.reason?.message ?? 'web_cancelled');
    const sampleUrl = page.url();
    let captured;
    try {captured = await capturePage(page);}
    catch (error) {
      if (signal.aborted) throw failure(signal.reason?.message ?? 'web_cancelled');
      // A permitted same-query search navigation may replace the execution
      // context between samples. Retry only this known navigation race within
      // the existing search budget, never a policy or arbitrary error.
      if (!navigationRetry() || !/execution context was destroyed|cannot find context with specified id/iu.test(error?.message ?? '')) throw error;
    }
    if (!captured) {
      previous = undefined; stable = 0; samples = [];
      if (sample < sampleLimit) await pause(250, undefined, {signal});
      continue;
    }
    if (captured.password) throw failure('web_authentication_required');
    if (captured.challenge || /(?:unusual traffic from your computer network|our systems have detected unusual traffic|자동입력 방지 문자를|로봇이 아닙니다)/iu.test(captured.text))
      throw failure('web_challenge_required');
    const content = normalizeText(captured.contentText ?? captured.text, 8000);
    const ready = !captured.domLoading && !pending() && page.url() === sampleUrl && !captured.busy && !!normalizeText(captured.title, 240) && !!content && !loading.test(content);
    const signature = ready ? sampleUrl + '\n' + captured.title + '\n' + content : null;
    stable = ready && signature === previous ? stable + 1 : 0;
    if (ready && stable >= 2) return captured;
    // A portal may rotate individual panels. Keep only whole visible lines
    // seen on every sample from the same settled document. These are partial
    // historical observations, never a live quote or booking.
    if (naverHome) {
      const key = sampleUrl + '\n' + captured.title;
      if (!ready || !Array.isArray(captured.blocks) || key !== windowKey) samples = [];
      windowKey = key;
      if (ready && Array.isArray(captured.blocks)) {
        samples.push(new Set(captured.blocks.filter(line => !loading.test(line))));
        if (samples.length > 9) samples.shift();
        if (samples.length === 9 && sample >= 16) {
          const common = [...samples.at(-1)].filter(line => samples.every(set => set.has(line)));
          if (common.length >= 3 && common.join(' ').length >= 60)
            return {...captured, links: [], text: '[네이버 첫 화면 일부 · 고정 본문] ' + common.join(' / ')};
        }
      }
    }
    previous = signature;
    if (sample < sampleLimit) await pause(250, undefined, {signal});
  }
  throw failure('web_result_unverified');
}

export async function executePublicWeb(rawTask, {chromium, settings = {}, signal, clock = Date.now,
  lookup = systemLookup, request = httpsRequest} = {}) {
  const task = normalizeTask(rawTask);
  if (!task) throw failure('web_navigation_blocked');
  if (!chromium?.launch || !['chrome', 'msedge', 'chromium'].includes(settings.browserChannel ?? 'chrome') ||
      (settings.headless != null && typeof settings.headless !== 'boolean'))
    throw failure('browser_unavailable');
  const control = new AbortController();
  const abort = () => control.abort(failure('web_cancelled'));
  if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, {once: true});
  const timeout = setTimeout(() => control.abort(failure('web_timeout')), TOTAL_TIMEOUT);
  timeout.unref();
  let browser, context, page, fatal, expectedNavigation, mainRedirect;
  let mainRequests = 0, pendingMain = 0, searchDocumentReady = false;
  const active = control.signal, budget = {requests: 0, bytes: 0};
  const stop = reason => {fatal ??= failure(reason); control.abort(fatal);};
  const closing = () => {void browser?.close().catch(() => {});};
  active.addEventListener('abort', closing);
  const check = () => {if (active.aborted) throw fatal ?? failure(active.reason?.message);};
  try {
    check();
    const urls = task.kind === 'search' ? [searchUrl(task)] : task.urls;
    if (urls.some(url => !allowedUrl(url))) throw failure('web_navigation_blocked');
    const singleRead = task.kind === 'read' && urls.length === 1;
    const koreanAir = singleRead && new URL(urls[0]).hostname === 'www.koreanair.com';
    const naverHome = singleRead && urls[0] === 'https://www.naver.com/';
    const pins = await Promise.race([pinsFor(urls, lookup, active), new Promise((_, reject) =>
      active.addEventListener('abort', () => reject(failure(active.reason?.message)), {once: true}))]);
    check();
    const channel = settings.browserChannel ?? 'chrome';
    try {
      browser = await chromium.launch({...(channel === 'chromium' ? {} : {channel}), headless: settings.headless ?? true, timeout: 15000,
        args: ['--disable-background-networking', '--disable-component-update', '--disable-extensions',
          '--disable-sync', '--disable-quic', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND']});
    } catch {throw failure(active.aborted ? active.reason?.message : 'browser_unavailable');}
    check();
    context = await browser.newContext({acceptDownloads: false, serviceWorkers: 'block', permissions: [],
      locale: 'ko-KR', timezoneId: 'Asia/Seoul', ignoreHTTPSErrors: false, viewport: {width: 1280, height: 900}});
    if (typeof context.routeWebSocket !== 'function') throw failure('browser_policy_unavailable');
    await context.routeWebSocket('**/*', socket => socket.close());
    context.on('page', extra => {if (page && extra !== page) void extra.close().catch(() => {});});
    await context.route('**/*', async route => {
      const req = route.request(), raw = req.url();
      let main = false;
      let tracked = false;
      try {main = req.isNavigationRequest() && req.frame() === page?.mainFrame();} catch {}
      try {
        if (active.aborted) {await route.abort(); return;}
        if (!permittedRequest(raw, req.method(), req.resourceType())) {
          if (main) stop(userStep(raw) ?? 'web_navigation_blocked');
          await route.abort(); return;
        }
        if (req.isNavigationRequest()) {
          const target = allowedUrl(raw);
          if (!main || (target !== expectedNavigation &&
              !(task.kind === 'search' && searchDocumentReady && acceptableNavigation(task, expectedNavigation, target)))) {
            if (main) stop(userStep(raw) ?? 'web_navigation_blocked');
            await route.abort(); return;
          }
          // HTTP and page-script navigations share one bound. Search scripts
          // may only remain on the same provider endpoint with the exact query;
          // read tasks retain their exact expected-navigation requirement.
          if (++mainRequests > 5) {stop('web_navigation_blocked'); await route.abort(); return;}
          expectedNavigation = target;
          pendingMain++; tracked = true;
        }
        let response = await publicResponse(raw, {slowDocument: main && koreanAir, pins, signal: active, budget, request, headers: req.headers(), method: req.method()});
        if (response.redirect && main) {
          if (!acceptableNavigation(task, expectedNavigation, response.redirect)) throw failure('web_navigation_blocked');
          mainRedirect = allowedUrl(response.redirect);
          await route.fulfill({status: 200, contentType: 'text/html', body: '<!doctype html><title>JH navigation</title>'});
          return;
        }
        for (let count = 0; response.redirect && count < 4; ++count)
          response = await publicResponse(response.redirect, {pins, signal: active, budget, request, headers: req.headers(), method: req.method()});
        if (response.redirect) throw failure('web_navigation_blocked');
        if (main && response.status === 401) throw failure('web_authentication_required');
        if (main && response.status === 429) throw failure('web_challenge_required');
        if (main && (response.status < 200 || response.status >= 400)) throw failure('web_page_unavailable');
        if (main && !/^(?:text\/html|application\/xhtml\+xml|text\/plain)(?:;|$)/iu.test(response.headers['content-type'] ?? ''))
          throw failure('web_result_unverified');
        if (main && task.kind === 'search') searchDocumentReady = true;
        await route.fulfill(response);
      } catch (error) {
        if (main) stop(fixedReasons.has(error?.message) ? error.message : 'web_page_unavailable');
        try {await route.abort();} catch {}
      } finally {if (tracked) pendingMain--;}
    });
    page = await context.newPage();
    page.setDefaultTimeout(PAGE_TIMEOUT);
    page.on('download', download => {void download.cancel().catch(() => {}); stop('web_navigation_blocked');});
    page.on('dialog', dialog => {void dialog.dismiss().catch(() => {});});
    const pages = [];
    // Slow single reads share the same 60s hard stop. Never replay navigation.

    for (const requestedUrl of urls) {
      check();
      expectedNavigation = allowedUrl(requestedUrl);
      mainRedirect = null; mainRequests = 0; searchDocumentReady = false;
      const navigate = async () => {
        try {await page.goto(expectedNavigation, {waitUntil: koreanAir ? 'commit' : 'domcontentloaded', timeout: singleRead ? 30000 : PAGE_TIMEOUT});}
        catch (error) {
          check();
          if (!(task.kind === 'search' && mainRequests > 1 &&
              /net::ERR_ABORTED|interrupted by another navigation/iu.test(error?.message ?? ''))) throw error;
        }
        check();
      };
      const settle = async () => {
        while (mainRedirect) {
          expectedNavigation = mainRedirect; mainRedirect = null;
          await navigate();
        }
      };
      await navigate(); await settle();
      // Capture only a settled document before checking the final URL. An
      // accepted client redirect can still be committing after goto is aborted;
      // transient about:blank/loading state is not itself a completed result.
      const captured = await readyCapture(page, active, {settle, naverHome, sampleLimit: koreanAir ? 96 : singleRead ? 32 : 16, pending: () => pendingMain > 0 || !!mainRedirect,
        navigationRetry: () => task.kind === 'search' && mainRequests > 1});
      check();
      if (!acceptableNavigation(task, requestedUrl, page.url())) throw failure(userStep(page.url()) ?? 'web_navigation_blocked');
      const text = normalizeText(captured.text, 8000), title = normalizeText(captured.title, 240);
      if (!text || !title) throw failure('web_result_unverified');
      const links = [], seen = new Set();
      const candidates = [...captured.links].sort((a, b) => Number(b.result) - Number(a.result));
      for (const item of candidates) {
        const url = resultLink(item.url, page.url()), label = normalizeText(item.title, 240);
        if (!url || !label || seen.has(url)) continue;
        seen.add(url); links.push({title: label, url});
        if (links.length >= (task.kind === 'search' ? task.limit : 5)) break;
      }
      pages.push({requestedUrl, url: allowedUrl(page.url()), title, text, capturedAt: clock(), links});
    }
    check();
    return {pages};
  } catch (error) {
    throw fatal ?? failure(active.aborted ? active.reason?.message : fixedReasons.has(error?.message) ? error.message :
      error?.name === 'TimeoutError' ? 'web_timeout' : 'web_page_unavailable');
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
    active.removeEventListener('abort', closing);
    control.abort(failure('web_cancelled'));
    await context?.close().catch(() => {});
    await browser?.close().catch(() => {});
  }
}
