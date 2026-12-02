// Run against three loopback origins, using a synthetic owner decision and client.
// Chrome itself submits the form and follows the return page and the callback redirect.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createHash, randomBytes} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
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
  const finished = Promise.withResolvers();
  const stages = [];
  let received, handler, transaction, authorizePath;
  const app = await listen(t, (req, res) => {
    if (req.url === '/connect') {
      stages.push('app-connect');
      return res.writeHead(302, {Location:station + authorizePath}).end();
    }
    if (req.url !== '/complete') return res.writeHead(404).end();
    stages.push('app-complete');
    res.writeHead(200).end('Connected');
    finished.resolve();
  });
  const callback = await listen(t, (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== '/callback') return res.writeHead(404).end();
    stages.push('callback');
    received = url.searchParams;
    if (req.headers.referer) {
      res.writeHead(400).end();
      finished.reject(new Error('The callback received a referrer'));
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
      res.end('<!doctype html><form method="post" action="/station/oauth/consent"><button>Allow</button></form><script>document.forms[0].requestSubmit()</script>');
    },
    finish(_req,_res,approve) { approve(transaction); }
  };
  handler = createStationReadonlyHandler({origin:station, ownerGate, connectedApp:client, readStatus:() => ({})});
  t.after(() => handler.close());
  const params = new URLSearchParams({client_id:client.clientId,redirect_uri:client.redirectUris[0],response_type:'code',
    scope:'jh.station.status',state,code_challenge_method:'S256',code_challenge:createHash('sha256').update(verifier).digest('base64url')});
  authorizePath = '/station/oauth/authorize?' + params;
  const profile = await mkdtemp(join(tmpdir(),'jh-browser-return-'));
  const chrome = spawn(process.env.CHROME_BIN || 'google-chrome', ['--headless=new','--no-sandbox','--disable-gpu',
    '--disable-background-networking','--disable-component-update','--no-first-run','--disable-dev-shm-usage',
    '--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
    '--user-data-dir=' + profile,app + '/connect'],
    {stdio:'ignore'});
  chrome.on('error', finished.reject);
  chrome.once('exit', () => finished.reject(new Error('Chrome exited before navigation completed')));
  const timer = setTimeout(() => finished.reject(new Error('Browser did not return; reached ' + (stages.join(', ') || 'no local server'))), 22_000);
  try {
    await finished.promise;
    assert.equal(received.get('state'),state);
    assert.equal(received.get('iss'),station + '/station');
    const exchanged = await fetch(station + '/station/oauth/token', {method:'POST',body:new URLSearchParams({
      grant_type:'authorization_code',client_id:client.clientId,redirect_uri:client.redirectUris[0],
      code:received.get('code'),code_verifier:verifier
    })});
    assert.equal(exchanged.status,200);
    assert.equal((await exchanged.json()).scope,'jh.station.status');
  } finally {
    clearTimeout(timer);
    if (chrome.pid && chrome.exitCode === null && chrome.signalCode === null) {
      const closed = once(chrome,'exit');
      chrome.kill('SIGTERM');
      await closed;
    }
    await rm(profile,{recursive:true,force:true,maxRetries:5});
  }
});
