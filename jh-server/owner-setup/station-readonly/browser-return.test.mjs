// Run against three loopback origins, using a synthetic owner decision and client.
// Chrome itself submits the form and follows the return page and the callback redirect.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createHash, randomBytes} from 'node:crypto';
import {createServer} from 'node:http';
import test from 'node:test';
import {createStationReadonlyHandler} from './handler.mjs';

async function listen(t, handle) {
  const server = createServer(handle);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return 'http://127.0.0.1:' + server.address().port;
}

test('Chrome follows a consent form, return link and two distinct callback and app origins', {
  timeout: 35_000, skip: process.env.CI !== 'true' && !process.env.CHROME_BIN ? 'Set CHROME_BIN to run outside CI' : false
}, async t => {
  const state = randomBytes(4096).toString('hex') + '+/%=&?';
  const verifier = randomBytes(32).toString('base64url');
  const stages = [];
  let received, handler, transaction, authorizePath;
  const app = await listen(t, (req, res) => {
    if (req.url === '/connect') {
      stages.push('app-connect');
      const link = (station + authorizePath).replaceAll('&', '&amp;');
      return res.writeHead(200, {'Content-Type':'text/html'}).end('<a href="' + link + '">Connect</a>');
    }
    if (req.url !== '/complete') return res.writeHead(404).end();
    stages.push('app-complete');
    res.writeHead(200).end('Connected');
  });
  const callback = await listen(t, (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== '/callback') return res.writeHead(404).end();
    stages.push('callback');
    received = url.searchParams;
    if (req.headers.referer) {
      res.writeHead(400).end();
      stages.push('unexpected-referrer');
      return;
    }
    res.writeHead(302, {Location:app + '/complete'}).end();
  });
  const station = await listen(t, async (req, res) => {
    const path = req.url.split('?',1)[0];
    if (path === '/station/oauth/authorize' || path === '/station/oauth/consent') {
      stages.push(path.endsWith('/consent') ? 'consent' : 'authorize');
      res.once('finish', () => stages.push('http-' + res.statusCode));
    }
    if (!await handler(req, res)) res.writeHead(404).end();
  });
  const client = {clientId:'browser-return-fixture', redirectUris:[callback + '/callback']};
  const ownerGate = {
    begin(_req,res,approvedInput) {
      transaction = approvedInput;
      res.writeHead(200, {'Content-Type':'text/html', 'Content-Security-Policy':"form-action 'self' " + callback});
      res.end('<!doctype html><form method="post" action="/station/oauth/consent"><button>Allow</button></form>');
    },
    finish(_req,_res,approve) { approve(transaction); }
  };
  handler = createStationReadonlyHandler({origin:station, ownerGate, connectedApp:client, readStatus:() => ({})});
  t.after(() => handler.close());
  const params = new URLSearchParams({client_id:client.clientId,redirect_uri:client.redirectUris[0],response_type:'code',
    scope:'jh.station.status',state,code_challenge_method:'S256',code_challenge:createHash('sha256').update(verifier).digest('base64url')});
  authorizePath = '/station/oauth/authorize?' + params;
  const {chromium} = await import('playwright');
  const browser = await chromium.launch(process.env.CHROME_BIN ? {executablePath:process.env.CHROME_BIN} : {channel:'chrome'});
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(8_000);
  try {
    await page.goto(app + '/connect');
    await page.getByRole('link', {name:'Connect'}).click();
    await page.getByRole('button', {name:'Allow'}).click();
    await page.waitForURL(app + '/complete', {timeout:8_000});
  } catch (error) {
    const network = String(error.message).match(/net::ERR_[A-Z_]+/)?.[0];
    throw new Error('Chrome ' + browser.version() + ' stopped at ' + (stages.join(', ') || 'launch') +
      (network ? ' (' + network + ')' : ''));
  }
  assert.ok(stages.includes('callback'));
  assert.equal(received.get('state'),state);
  assert.equal(received.get('iss'),station + '/station');
  const exchanged = await fetch(station + '/station/oauth/token', {method:'POST',body:new URLSearchParams({
    grant_type:'authorization_code',client_id:client.clientId,redirect_uri:client.redirectUris[0],
    code:received.get('code'),code_verifier:verifier
  })});
  assert.equal(exchanged.status,200);
  assert.equal((await exchanged.json()).scope,'jh.station.status');
});
