import {createServer} from 'node:http';
import {connect} from 'node:net';
import {lookup} from 'node:dns/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {randomBytes} from 'node:crypto';
import {allowedUrl,safeReasons} from '../station-web/contract.mjs';
import {isPublicIPv4, searchUrl} from './browser.mjs';
import {GOOGLE_RESOURCE_HOSTS,sameGoogleSearch,googleChallengeUrl,
  installPublicFrameTracker,createPublicGoogleSession,reservePublicPhoneInput,createPublicGoogleRouter} from './public-google-session.mjs';

const allowedHosts = new Set(GOOGLE_RESOURCE_HOSTS);

async function startProxy(signal) {
  const sockets = new Set();
  const pending = new Set();
  const server = createServer((_, res) => res.writeHead(403).end());
  const track = socket => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => sockets.delete(socket));
  };
  server.on('connection', track);
  server.on('connect', async (req, browser, head) => {
    const match = /^([a-z0-9.-]+):443$/u.exec(req.url);
    if (signal.aborted || !match || !allowedHosts.has(match[1]) || pending.size >= 24) {
      return browser.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    }
    pending.add(browser);
    try {
      const addresses = await lookup(match[1], {family: 4, all: true});
      if (!addresses.length || addresses.some(a => !isPublicIPv4(a.address))) throw Error('Address blocked');
      if (signal.aborted || browser.destroyed) return;
      const upstream = connect({host: addresses[0].address, port: 443});
      track(upstream);
      const close = () => upstream.destroy();
      browser.once('close', close);
      upstream.once('close', () => browser.destroy());
      upstream.once('connect', () => {
        browser.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) upstream.write(head);
        upstream.pipe(browser);
        browser.pipe(upstream);
      });
    } catch {
      browser.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
    } finally {
      pending.delete(browser);
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {url: 'http://127.0.0.1:' + server.address().port, close() {
    for (const socket of sockets) socket.destroy();
    server.close();
  }};
}

const inline = (value, size) => String(value || '').replace(/[\u0000-\u001f\u007f]/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, size);

export async function executeInteractiveGoogle(task, {chromium, signal, job, deadlineAt, settings, publicPhone,
  clock = Date.now, proxyFactory = startProxy, delayFn = delay}) {
  const channel = settings?.browserChannel ?? 'chrome';
  if (!chromium?.launch || !['chrome','msedge'].includes(channel)) throw Error('browser_unavailable');
  const requestedUrl = searchUrl(task);
  let proxy, browser, context, session, offered, needsUser = false;
  let failureReason = 'web_page_unavailable';
  const close = () => { void browser?.close().catch(() => {}); };
  signal.addEventListener('abort', close, {once: true});
  try {
    if (signal.aborted) throw Error(signal.reason?.name === 'TimeoutError' ? 'web_timeout' : 'web_cancelled');
    proxy = await proxyFactory(signal);
    if (signal.aborted) throw Error(signal.reason?.name === 'TimeoutError' ? 'web_timeout' : 'web_cancelled');
    failureReason = 'browser_unavailable';
    browser = await chromium.launch({channel, headless: false, proxy: {server: proxy.url},
      args: ['--proxy-bypass-list=<-loopback>', '--disable-quic', '--disable-background-networking',
        '--disable-component-update', '--disable-extensions', '--disable-sync'], timeout: 12000});
    failureReason = 'browser_policy_unavailable';
    context = await browser.newContext({acceptDownloads: false, serviceWorkers: 'block', permissions: [], locale: 'ko-KR'});
    await context.routeWebSocket('**/*', socket => socket.close());
    const trackerKey = '__jh_public_frame_' + randomBytes(16).toString('hex');
    await context.addInitScript(installPublicFrameTracker,{key:trackerKey,documentId:randomBytes(16).toString('hex')});
    const page = await context.newPage();
    context.on('page', extra => { if (extra !== page) void extra.close().catch(() => {}); });
    page.on('download', download => { void download.cancel().catch(() => {}); });
    page.on('dialog', dialog => { void dialog.dismiss().catch(() => {}); });
    const router = createPublicGoogleRouter({page,task,signal,deadlineAt:deadlineAt ?? clock()+90000,clock,
      manualInput:() => session?.manualInput === true});
    await context.route('**/*',router.route);
    async function observe() {
      await router.settle();
      const url = page.url();
      const result = await page.evaluate(() => {
        const main = document.querySelector('#search');
        const links = main ? [...main.querySelectorAll('a[href]')].filter(a => a.querySelector('h3')).slice(0,20) : [];
        return {title:document.title,text:main?.innerText || '',
          challenge:!!document.querySelector('iframe[src*="recaptcha"], #captcha-form, #recaptcha'),
          links:links.map(a => ({title:a.querySelector('h3').innerText,url:a.href}))};
      }).catch(() => null);
      return page.url() === url && result ? {url,...result} : null;
    }
    if (publicPhone) {
      failureReason = 'web_result_unverified';
      const expiresAt = Math.min(job?.expiresAt - 5000,deadlineAt);
      session = createPublicGoogleSession({page,task,job,expiresAt,trackerKey,observe,signal,clock,
        reserveInput:id => reservePublicPhoneInput(settings?.dir,id),onCancel:async () => {await context.close();}});
    }
    failureReason = 'web_page_unavailable';
    // Phone control does not focus the hospital workstation's browser.
    if (!publicPhone) await page.bringToFront();
    await page.goto(requestedUrl, {waitUntil: 'domcontentloaded', timeout: 18000}).catch(error => {
      if (!/net::ERR_ABORTED|interrupted by another navigation/u.test(error.message)) throw error;
    });
    while (!page.isClosed() && !signal.aborted) {
      if (session?.decision === 'cancelled') throw Error('web_cancelled');
      const result = await observe(), url = result?.url ?? page.url();
      if (googleChallengeUrl(url) || result?.challenge) {
        needsUser = true;
        if (!session || !publicPhone) throw Error('web_challenge_required');
        if (!offered) {
          try {offered = await publicPhone.offer({job,sessionId:session.sessionId,expiresAt:session.expiresAt},session.human,
            {signal,onAccepted:value => session.accepted(value)});}
          catch {throw Error('web_challenge_required');}
        }
      }
      if ((!needsUser || session?.decision === 'resumed') && sameGoogleSearch(url,task) && result?.text && result.links.length &&
          !result.challenge && page.url() === url) {
        const links = [];
        const seen = new Set();
        for (const item of result.links) {
          const href = allowedUrl(item.url), title = inline(item.title, 240);
          if (!href || !title || seen.has(href)) continue;
          seen.add(href);
          links.push({title, url: href});
          if (links.length === task.limit) break;
        }
        return {pages: [{requestedUrl, url, title: inline(result.title, 240),
          text: inline(result.text, 8000), capturedAt: clock(), links}]};
      }
      if (!sameGoogleSearch(url,task) && !googleChallengeUrl(url)) throw Error('web_navigation_blocked');
      if (session && clock() >= session.expiresAt) throw Error('web_challenge_required');
      try {await delayFn(350,undefined,{signal});} catch {if (!signal.aborted) throw Error('web_timeout');}
    }
    if (session?.decision === 'cancelled') throw Error('web_cancelled');
    throw Error(needsUser ? 'web_challenge_required' : 'web_cancelled');
  } catch (error) {
    // A phone cancellation may close the page while a read/redirect is still
    // awaited. Preserve that cancellation instead of exposing a browser error.
    if (session?.decision === 'cancelled') throw Error('web_cancelled');
    if (signal.aborted && signal.reason?.name === 'TimeoutError') throw Error('web_timeout');
    // Retain only the existing public failure vocabulary. Browser exceptions
    // may contain local paths or page data and must never enter a receipt.
    const reason = safeReasons.includes(error?.message) ? error.message :
      error?.name === 'TimeoutError' || signal.reason?.name === 'TimeoutError' ? 'web_timeout' :
      signal.aborted ? (needsUser ? 'web_challenge_required' : 'web_cancelled') : failureReason;
    throw Error(reason);
  } finally {
    session?.close();
    await offered?.close();
    signal.removeEventListener('abort', close);
    await context?.close().catch(() => {});
    await browser?.close().catch(() => {});
    proxy?.close();
  }
}
