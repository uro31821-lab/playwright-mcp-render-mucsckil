// This is an actual Chromium / Playwright integration test with synthetic HTML.
// HTTPS and DNS dependencies terminate in fixtures: no official site is fetched,
// no real account is used, and passing is not hospital-PC end-to-end evidence.
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import test from 'node:test';
import {executePublicWeb, searchUrl} from './browser.mjs';
import {allowedUrl} from '../station-web/contract.mjs';

const origin = 'https://www.koreanair.com';
const readyText = 'Synthetic actual Chromium content is ready.';
const hiddenText = 'Hidden fixture content must not be returned.';

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Synthetic public page</title></head>
<body><main id="content" aria-busy="true">Loading...</main>
<div style="display:none">${hiddenText}</div>
<script>
(async () => {
  const checks = await Promise.allSettled([
    fetch('/fixture-write', {method:'POST', body:'synthetic'}),
    fetch('https://unlisted.example/fixture-external'),
    fetch('/fixture-data').then(response => response.json())
  ]);
  const content = document.getElementById('content');
  if (checks[0].status !== 'rejected' || checks[1].status !== 'rejected' || checks[2].status !== 'fulfilled') {
    content.textContent = 'Unexpected fixture policy result';
  } else {
    content.textContent = checks[2].value.text;
    const allowed = document.createElement('a');
    allowed.href = 'https://www.booking.com/'; allowed.textContent = 'Allowed hotel source';
    content.append(document.createElement('br'), allowed);
    const denied = document.createElement('a');
    denied.href = 'https://unlisted.example/'; denied.textContent = 'Unlisted source';
    content.append(document.createElement('br'), denied);
  }
  content.setAttribute('aria-busy','false');
})().catch(() => {});
</script></body></html>`;

function fixtureRequest(seen, additional = new Map()) {
  const fixtures = new Map([
    ['/fixture-start', {status: 302, headers: {location: '/fixture-page'}, body: ''}],
    ['/fixture-page', {body: html}],
    ['/fixture-data', {headers: {'content-type': 'application/json'}, body: JSON.stringify({text: readyText})}],
    ['/fixture-challenge', {body: '<!doctype html><title>Synthetic challenge</title><main><div id="captcha" style="width:300px;height:80px">Confirm human access</div></main>'}],
    ['/fixture-unsafe-redirect', {status: 302, headers: {location: 'https://127.0.0.1/fixture-private'}, body: ''}],
  ]);
  return (options, receive) => {
    const req = new EventEmitter();
    seen.push({hostname: options.hostname, path: options.path, method: options.method});
    req.destroy = () => {req.destroyed = true;};
    req.end = () => queueMicrotask(() => {
      if (req.destroyed) return;
      const fixture = options.method === 'GET' ? additional.get('https://' + options.hostname + options.path) ??
        (options.hostname === 'www.koreanair.com' ? fixtures.get(options.path) : null) : null;
      if (!fixture) {req.emit('error', Error('unexpected_synthetic_http_request')); return;}
      const response = new EventEmitter();
      response.statusCode = fixture.status ?? 200;
      response.headers = {'content-type': 'text/html; charset=utf-8', ...fixture.headers};
      response.destroy = () => {response.destroyed = true;};
      receive(response);
      queueMicrotask(() => {
        if (response.destroyed) return;
        response.emit('data', Buffer.from(fixture.body));
        if (!response.destroyed) response.emit('end');
      });
    });
    return req;
  };
}

// Match the existing station-readonly/browser-return.test.mjs contract: CI must
// have runner Chrome and fails when it is missing. Local execution is opt-in
// with CHROME_BIN, so an unavailable local browser is an explicit skipped test.
test('synthetic actual Chromium renders guarded public HTML, redirects, links and captcha', {
  timeout: 45000,
  skip: process.env.CI !== 'true' && !process.env.CHROME_BIN ? 'Actual Chrome NOT_RUN locally; set CHROME_BIN (required in CI)' : false,
}, async t => {
  const {chromium: realChromium} = await import('playwright');
  const browsers = [], seen = [];
  t.after(async () => {await Promise.all(browsers.map(browser => browser.close()));});
  const chromium = {launch: async options => {
    const configured = {...options};
    if (process.env.CHROME_BIN) {
      configured.executablePath = process.env.CHROME_BIN;
      delete configured.channel;
    }
    const browser = await realChromium.launch(configured);
    browsers.push(browser);
    return browser;
  }};
  const dependencies = {chromium, settings: {headless: true}, request: fixtureRequest(seen),
    lookup: async () => [{address: '142.250.1.10', family: 4}]};

  const result = await executePublicWeb({kind: 'read', urls: [origin + '/fixture-start']}, dependencies);
  assert.equal(result.pages.length, 1);
  const page = result.pages[0];
  assert.equal(page.requestedUrl, origin + '/fixture-start');
  assert.equal(page.url, origin + '/fixture-page');
  assert.equal(page.title, 'Synthetic public page');
  assert.ok(page.text.includes(readyText), 'real inline JavaScript and the guarded XHR completed before capture');
  assert.ok(!page.text.includes(hiddenText), 'capture uses rendered text, not raw HTML');
  assert.ok(!page.text.includes('Loading...'), 'the loading shell is not a successful result');
  assert.deepEqual(page.links, [{title: 'Allowed hotel source', url: 'https://www.booking.com/'}]);
  assert.ok(Number.isSafeInteger(page.capturedAt));
  assert.deepEqual(seen.map(row => row.path), ['/fixture-start', '/fixture-page', '/fixture-data']);
  assert.ok(seen.every(row => row.hostname === 'www.koreanair.com' && row.method === 'GET'),
    'POST and unlisted-origin attempts did not reach the HTTP broker');
  assert.ok(browsers.every(browser => !browser.isConnected()), 'successful execution closed actual Chromium');

  await assert.rejects(executePublicWeb({kind: 'read', urls: [origin + '/fixture-challenge']}, dependencies),
    error => error.message === 'web_challenge_required' && error.outcome === 'needs_user');
  assert.ok(browsers.every(browser => !browser.isConnected()), 'challenge execution closed actual Chromium');

  await assert.rejects(executePublicWeb({kind: 'read', urls: [origin + '/fixture-unsafe-redirect']}, dependencies),
    {message: 'web_navigation_blocked'});
  assert.equal(seen.at(-1).path, '/fixture-unsafe-redirect');
  assert.ok(seen.every(row => row.hostname === 'www.koreanair.com'));
  assert.ok(browsers.every(browser => !browser.isConnected()), 'blocked redirect closed actual Chromium');
});

test('synthetic actual Chromium follows only bounded same-query search client redirects', {
  timeout: 45000,
  skip: process.env.CI !== 'true' && !process.env.CHROME_BIN ? 'Actual Chrome NOT_RUN locally; set CHROME_BIN (required in CI)' : false,
}, async t => {
  const {chromium: realChromium} = await import('playwright');
  const browsers = [];
  t.after(async () => {await Promise.all(browsers.map(browser => browser.close()));});
  const chromium = {launch: async options => {
    const configured = {...options};
    if (process.env.CHROME_BIN) {configured.executablePath = process.env.CHROME_BIN; delete configured.channel;}
    const browser = await realChromium.launch(configured); browsers.push(browser); return browser;
  }};
  const task = {kind: 'search', query: '제주 김포 항공편과 강남 호텔 합성 시험', provider: 'google', limit: 2};
  const initial = allowedUrl(searchUrl(task)), next = new URL(initial), regional = new URL(initial);
  next.searchParams.set('sei', 'synthetic-client-state');
  regional.hostname = 'www.google.co.kr'; regional.searchParams.set('hl', 'ko');
  const client = allowedUrl(next.href), final = allowedUrl(regional.href);
  const finalHtml = '<!doctype html><title>Synthetic final search</title><main>Verified synthetic search result. ' +
    '<a href="https://www.koreanair.com/"><h3>Synthetic airline source</h3></a></main>';
  const redirectHtml = (destination, mode) => '<!doctype html><title>Synthetic search navigation</title>' +
    (mode === 'meta' ? '<meta http-equiv="refresh" content="0;url=' + destination.replaceAll('&', '&amp;') + '">' : '') +
    '<main aria-busy="true">Loading...</main>' + (mode === 'meta' ? '' : '<script>' +
      (mode === 'delayed' ? 'setTimeout(()=>location.replace(' + JSON.stringify(destination) + '),30)' : 'location.replace(' + JSON.stringify(destination) + ')') + '</script>');
  for (const mode of ['immediate', 'delayed', 'meta']) {
    const seen = [];
    const result = await executePublicWeb(task, {chromium, settings: {headless: true},
      lookup: async () => [{address: '142.250.1.10', family: 4}],
      request: fixtureRequest(seen, new Map([[initial, {body: redirectHtml(client, mode)}],
        [client, {status: 302, headers: {location: final}, body: ''}], [final, {body: finalHtml}]]))});
    assert.equal(allowedUrl(result.pages[0].requestedUrl), initial);
    assert.equal(result.pages[0].url, final);
    assert.equal(result.pages[0].title, 'Synthetic final search');
    assert.ok(result.pages[0].text.includes('Verified synthetic search result.'));
    assert.deepEqual(seen.map(row => 'https://' + row.hostname + row.path), [initial, client, final]);
    assert.ok(browsers.every(browser => !browser.isConnected()));
  }
  const wrong = new URL(initial); wrong.searchParams.set('q', 'different query');
  for (const [destination, expected] of [[allowedUrl(wrong.href), 'web_navigation_blocked'],
    ['https://accounts.google.com/ServiceLogin', 'web_authentication_required'],
    ['https://www.google.com/sorry/index', 'web_challenge_required']]) {
    const seen = [];
    await assert.rejects(executePublicWeb(task, {chromium, settings: {headless: true},
      lookup: async () => [{address: '142.250.1.10', family: 4}],
      request: fixtureRequest(seen, new Map([[initial, {body: redirectHtml(destination, 'immediate')}]]))}), {message: expected});
    assert.deepEqual(seen.map(row => 'https://' + row.hostname + row.path), [initial]);
  }
  const seen = [];
  await assert.rejects(executePublicWeb(task, {chromium, settings: {headless: true},
    lookup: async () => [{address: '142.250.1.10', family: 4}], request: fixtureRequest(seen, new Map([
      [initial, {body: redirectHtml(client, 'delayed')}],
      [client, {body: '<!doctype html><title>Synthetic captcha</title><main><div id="captcha">Human confirmation required</div></main>'}],
    ]))}), error => error.message === 'web_challenge_required' && error.outcome === 'needs_user');
  assert.ok(browsers.every(browser => !browser.isConnected()), 'all synthetic search outcomes close Chromium');
});
