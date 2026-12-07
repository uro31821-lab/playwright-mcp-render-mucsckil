import {createHash, createHmac, createCipheriv, createDecipheriv, randomBytes, timingSafeEqual} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {constants, openSync, closeSync, lstatSync, realpathSync} from 'node:fs';
import {join} from 'node:path';
import {assertConfig} from '../deployment/owner-config.mjs';
import {GoogleOwnerVerifier} from '../owner-enrollment/owner-enrollment.mjs';
import {workerInfo, ADAPTER} from './contract.mjs';

export const SETUP_PATH = '/station/web/setup';
export const APPROVE_PATH = SETUP_PATH + '/approve';
export const SETUP_TTL_MS = 600000;
export const SETUP_HISTORY_MS = 86400000;
export const SETUP_MAX_PENDING = 32;
export const SETUP_MAX_HISTORY = 2048;
const COOKIE = '__Host-jh-station-setup';
const HEX = /^[a-f0-9]{64}$/;
const HOST = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const random = () => randomBytes(32).toString('hex');
const sha = value => createHash('sha256').update(value).digest('hex');
const exact = (value, fields) => value && Object.getPrototypeOf(value) === Object.prototype &&
  Object.keys(value).sort().join('|') === [...fields].sort().join('|');
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) &&
  timingSafeEqual(Buffer.from(a), Buffer.from(b));
const escape = value => String(value).replace(/[&"<>'`]/g, c => ({'&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '`': '&#96;'}[c]));

/** A worker secret is generated and protected on the PC. This service sees it
 * only in a TLS request header, stores its digest encrypted, and grants it no
 * worker authority until the configured Google owner explicitly connects that
 * exact machine. Existing MCP/status grants are never enrollment credentials. */
export function openEnrollment({config, ownerKey, clock = Date.now, verifier,
  legacyRegistration = () => null}) {
  assertConfig(config);
  if (!Buffer.isBuffer(ownerKey) || ownerKey.length !== 32 || typeof clock !== 'function' || typeof legacyRegistration !== 'function')
    throw Error('station_setup_configuration_invalid');
  const directory = lstatSync(config.stateDir);
  if (!directory.isDirectory() || realpathSync(config.stateDir) !== config.stateDir ||
      (process.platform !== 'win32' && (directory.mode & 0o077))) throw Error('station_setup_state_unavailable');
  const file = join(config.stateDir, 'private-station-web-enrollment.sqlite');
  const fd = openSync(file, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  closeSync(fd);
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || (process.platform !== 'win32' && (stat.mode & 0o077)))
    throw Error('station_setup_state_unavailable');
  const secret = createHmac('sha256', ownerKey).update('JH station web enrollment v1\n' +
    config.accountDigest + '\n' + config.serverOrigin + '\n' + config.policyDigest).digest();
  const mac = value => createHmac('sha256', secret).update(JSON.stringify(value)).digest('hex');
  const ownerVerifier = verifier ?? new GoogleOwnerVerifier({clientId: config.googleWebClientId,
    allowedSubjects: [config.ownerSubject], allowedPresenters: config.allowedPresenterClientIds, clock});
  if (typeof ownerVerifier?.verify !== 'function') { secret.fill(0); throw Error('station_setup_verifier_invalid'); }
  const db = new DatabaseSync(file);
  try {
    db.exec(`PRAGMA busy_timeout=4000; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;
      PRAGMA secure_delete=ON; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS station_setup_meta(name TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS station_setup_registration(id INTEGER PRIMARY KEY CHECK(id=1),payload BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS station_setup_requests(id TEXT PRIMARY KEY,credential TEXT NOT NULL,
        machine TEXT NOT NULL,state TEXT NOT NULL,created INTEGER NOT NULL,expires INTEGER NOT NULL,
        terminal INTEGER,payload BLOB NOT NULL);
      CREATE INDEX IF NOT EXISTS station_setup_credential ON station_setup_requests(credential,created);
      CREATE TABLE IF NOT EXISTS station_setup_browser(cookie TEXT PRIMARY KEY,request_id TEXT NOT NULL,
        expires INTEGER NOT NULL,payload BLOB NOT NULL,
        FOREIGN KEY(request_id) REFERENCES station_setup_requests(id) ON DELETE CASCADE);
    `);
    const check = mac(['setup-key-check', 1]);
    db.prepare('INSERT OR IGNORE INTO station_setup_meta VALUES(?,?)').run('key-check-v1', check);
    if (!same(db.prepare('SELECT value FROM station_setup_meta WHERE name=?').get('key-check-v1')?.value, check))
      throw Error('station_setup_key_mismatch');
  } catch (error) { db.close(); secret.fill(0); throw error; }
  let closed = false;
  const now = () => {
    const at = clock();
    if (!Number.isSafeInteger(at) || at < 0) throw Error('station_setup_clock_invalid');
    return at;
  };
  function transaction(fn) {
    if (closed) throw Error('station_setup_closed');
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  function seal(label, value) {
    const plain = Buffer.from(JSON.stringify(value)), iv = randomBytes(12);
    try {
      const cipher = createCipheriv('aes-256-gcm', secret, iv);
      cipher.setAAD(Buffer.from('station-web-setup/' + label));
      return Buffer.concat([iv, cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
    } finally { plain.fill(0); }
  }
  function open(label, encrypted) {
    const bytes = Buffer.from(encrypted ?? []);
    if (bytes.length < 28 || bytes.length > 16384) throw Error('station_setup_state_unavailable');
    const decipher = createDecipheriv('aes-256-gcm', secret, bytes.subarray(0, 12));
    decipher.setAAD(Buffer.from('station-web-setup/' + label));
    decipher.setAuthTag(bytes.subarray(-16));
    const plain = Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]);
    try { return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(plain)); }
    finally { plain.fill(0); bytes.fill(0); }
  }
  function expire(at) {
    db.prepare("UPDATE station_setup_requests SET state='expired',terminal=expires WHERE state='pending' AND expires<=?").run(at);
    db.prepare("DELETE FROM station_setup_browser WHERE expires<=? OR request_id IN (SELECT id FROM station_setup_requests WHERE state!='pending')").run(at);
    db.prepare("DELETE FROM station_setup_requests WHERE state IN ('expired','cancelled','conflict') AND terminal<=?").run(at - SETUP_HISTORY_MS);
  }
  function legacy() {
    const value = legacyRegistration();
    if (value == null) return null;
    if (!exact(value, ['workerHash', 'hostname']) || !HEX.test(value.workerHash) || !HOST.test(value.hostname))
      return {invalid: true};
    return {workerHash: value.workerHash, hostname: value.hostname};
  }
  // Called only inside a transaction. Importing a configured legacy credential
  // preserves its existing authority, but does not invent a machine UUID.
  function active() {
    const old = legacy();
    const row = db.prepare('SELECT payload FROM station_setup_registration WHERE id=1').get();
    let current = row ? open('registration', row.payload) : null;
    if (old?.invalid) return {conflict: true};
    if (current && (current.owner !== config.accountDigest || current.origin !== config.serverOrigin))
      throw Error('station_setup_state_unavailable');
    if (old && current && (!same(old.workerHash, current.workerHash) || old.hostname !== current.hostname))
      return {conflict: true};
    if (!current && old) {
      current = {...old, owner: config.accountDigest, origin: config.serverOrigin, source: 'legacy'};
      db.prepare('INSERT INTO station_setup_registration VALUES(1,?)').run(seal('registration', current));
    }
    return {record: current};
  }
  function publicRegistration(current) {
    if (!current) return null;
    return current.source === 'legacy' ? {workerHash: current.workerHash, hostname: current.hostname} :
      {workerHash: current.workerHash, ...workerInfo(current.worker)};
  }
  function registration() {
    return transaction(() => { const value = active(); return value.conflict ? null : publicRegistration(value.record); });
  }
  const identity = worker => mac(['machine', worker]);
  const matches = (current, hash, worker) => same(current?.workerHash, hash) && current.hostname === worker.hostname &&
    (current.source === 'legacy' || identity(current.worker) === identity(worker));
  const registered = current => ({status: 'registered', worker: {...current.worker}});
  const conflict = () => ({code: 409, body: {status: 'registration_conflict'}});
  function snapshot(row) {
    const record = open('request/' + row.id, row.payload);
    if (row.state === 'pending') return {status: 'pending', requestId: row.id,
      verificationUrl: config.serverOrigin + APPROVE_PATH + '?id=' + row.id,
      expiresAt: row.expires, pollIntervalMs: 1500, worker: {...record.worker}};
    if (row.state === 'registered') return {status: 'registered', worker: {...record.worker}};
    return {status: row.state === 'conflict' ? 'registration_conflict' : row.state, requestId: row.id};
  }
  function deviceOperation(msg, hash) {
    return transaction(() => {
      const at = now(); expire(at);
      const state = active();
      if (state.conflict) return conflict();
      const current = state.record, credential = mac(['credential', hash]);
      if (msg.operation === 'start') {
        const worker = workerInfo(msg.worker);
        if (!worker) return {code: 400, body: {status: 'invalid_setup_request'}};
        if (current && !matches(current, hash, worker)) return conflict();
        if (current?.source === 'owner') return {code: 200, body: registered(current)};
        const prior = db.prepare("SELECT * FROM station_setup_requests WHERE credential=? AND state='pending' ORDER BY created DESC LIMIT 1").get(credential);
        if (prior) return prior.machine === identity(worker) ? {code: 200, body: snapshot(prior)} :
          {code: 409, body: {status: 'setup_conflict'}};
        const count = db.prepare("SELECT count(*) AS total,sum(CASE WHEN state='pending' THEN 1 ELSE 0 END) AS pending FROM station_setup_requests").get();
        if (count.total >= SETUP_MAX_HISTORY || count.pending >= SETUP_MAX_PENDING)
          return {code: 429, body: {status: 'setup_capacity_reached'}};
        const id = random();
        db.prepare("INSERT INTO station_setup_requests VALUES(?,?,?,'pending',?,?,NULL,?)")
          .run(id, credential, identity(worker), at, at + SETUP_TTL_MS,
            seal('request/' + id, {workerHash: hash, worker, owner: config.accountDigest, origin: config.serverOrigin}));
        return {code: 200, body: snapshot(db.prepare('SELECT * FROM station_setup_requests WHERE id=?').get(id))};
      }
      const row = db.prepare('SELECT * FROM station_setup_requests WHERE id=? AND credential=?').get(msg.requestId, credential);
      if (!row) return {code: 403, body: {status: 'setup_unavailable'}};
      const request = open('request/' + row.id, row.payload);
      if (current && !matches(current, hash, request.worker)) return conflict();
      if (current?.source === 'owner') return {code: 200, body: registered(current)};
      if (msg.operation === 'cancel' && row.state === 'pending') {
        db.prepare("UPDATE station_setup_requests SET state='cancelled',terminal=? WHERE id=?").run(at, row.id);
        db.prepare('DELETE FROM station_setup_browser WHERE request_id=?').run(row.id);
        return {code: 200, body: {status: 'cancelled', requestId: row.id}};
      }
      return {code: row.state === 'conflict' ? 409 : 200, body: snapshot(row)};
    });
  }
  const json = (res, code, value) => {
    if (!res.destroyed && !res.writableEnded) res.writeHead(code, {'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer'}).end(JSON.stringify(value));
    return true;
  };
  async function body(req, limit) {
    const chunks = []; let size = 0;
    const timer = setTimeout(() => req.destroy(), 15000); timer.unref();
    try {
      for await (const chunk of req) {
        size += chunk.length;
        if (size > limit) throw Error('station_setup_body_limit');
        chunks.push(chunk);
      }
      return new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(chunks));
    } finally { clearTimeout(timer); for (const chunk of chunks) chunk.fill(0); }
  }
  function browserPage(res, code, title, content, cookie, script) {
    const headers = {'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
      'referrer-policy': cookie ? 'same-origin' : 'no-referrer', 'x-frame-options': 'DENY', 'x-content-type-options': 'nosniff',
      'cross-origin-opener-policy': 'same-origin-allow-popups',
      'content-security-policy': "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; " +
        "script-src 'nonce-" + (script ?? random()) + "' https://accounts.google.com/gsi/client; frame-src https://accounts.google.com; " +
        "connect-src https://accounts.google.com/gsi/; style-src https://accounts.google.com/gsi/style 'unsafe-inline'; img-src data: https://accounts.google.com"};
    if (cookie) headers['set-cookie'] = COOKIE + '=' + cookie + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=600';
    if (!res.destroyed && !res.writableEnded) res.writeHead(code, headers).end('<!doctype html><html lang="ko"><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1"><title>' + escape(title) + '</title><body><h1>' +
      escape(title) + '</h1>' + content + '</body></html>');
    return true;
  }
  function failurePage(res, code, message) {
    return browserPage(res, code, 'PC 연결 확인', '<p>' + escape(message) + '</p><p>설치 창은 열어 둔 채 이 페이지를 새로 열어 다시 확인해 주세요.</p>');
  }
  function approvalPage(req, res, id) {
    if (req.headers.authorization || (req.headers.origin && req.headers.origin !== config.serverOrigin))
      return failurePage(res, 403, '이 연결 요청을 확인할 수 없습니다.');
    const prepared = transaction(() => {
      const at = now(); expire(at);
      const state = active();
      if (state.conflict) return {code: 409};
      const row = db.prepare('SELECT * FROM station_setup_requests WHERE id=?').get(id);
      if (!row || row.state !== 'pending') return {code: row?.state === 'registered' ? 200 : 410, done: row?.state === 'registered'};
      const request = open('request/' + id, row.payload);
      if (state.record && !matches(state.record, request.workerHash, request.worker)) return {code: 409};
      const prior = db.prepare('SELECT cookie FROM station_setup_browser WHERE request_id=? ORDER BY expires,cookie').all(id);
      for (const item of prior.slice(0, Math.max(0, prior.length - 3))) db.prepare('DELETE FROM station_setup_browser WHERE cookie=?').run(item.cookie);
      if (db.prepare('SELECT count(*) AS n FROM station_setup_browser').get().n >= 128) return {code: 429};
      const cookie = random(), nonce = random(), csrf = random(), script = random();
      db.prepare('INSERT INTO station_setup_browser VALUES(?,?,?,?)').run(mac(['cookie', cookie]), id, row.expires,
        seal('browser/' + mac(['cookie', cookie]), {nonce, csrf, requestId: id, machine: row.machine}));
      return {code: 200, cookie, nonce, csrf, script, worker: request.worker};
    });
    if (prepared.done) return browserPage(res, 200, 'PC 연결 완료', '<p>설치 창이 연결 상태를 확인하고 자동으로 계속 진행합니다.</p>');
    if (!prepared.worker) return failurePage(res, prepared.code, '연결 요청이 만료되었거나 다른 PC가 이미 연결되어 있습니다.');
    const {worker, nonce, csrf, script, cookie} = prepared;
    const content = '<p>이 설치를 시작한 PC가 맞는지 확인한 뒤 등록된 Google 계정으로 로그인하세요.</p>' +
      '<dl><dt>PC 이름</dt><dd>' + escape(worker.hostname) + '</dd><dt>설치 식별자</dt><dd>' + escape(worker.workerId) + '</dd></dl>' +
      '<p>허용된 공개 웹 검색·조회 작업을 이 PC에서 실행하도록 연결합니다. 로그인된 웹 계정·메일·진료 프로그램·결제 권한은 포함되지 않습니다.</p>' +
      '<form id="connect" method="post" action="' + APPROVE_PATH + '">' +
      '<input type="hidden" name="id" value="' + id + '"><input type="hidden" name="csrf" value="' + csrf + '">' +
      '<input type="hidden" name="idToken" value=""><p><label><input type="checkbox" name="consent" value="connect" required>이 PC를 연결합니다.</label></p>' +
      '<div id="g_id_onload" data-client_id="' + escape(config.googleWebClientId) + '" data-nonce="' + nonce + '" data-callback="jhStationIdentity" data-auto_prompt="false"></div>' +
      '<div class="g_id_signin" data-type="standard"></div><p id="identity-status">Google 계정 확인을 먼저 완료해 주세요.</p>' +
      '<button id="connect-button" disabled>확인한 PC 연결</button></form>' +
      '<script nonce="' + script + '">window.jhStationIdentity=function(r){if(!r||typeof r.credential!=="string")return;' +
      'document.getElementById("connect").elements.idToken.value=r.credential;document.getElementById("connect-button").disabled=false;' +
      'document.getElementById("identity-status").textContent="계정 확인 응답을 받았습니다. PC를 확인한 뒤 연결 버튼을 누르세요.";};</script>' +
      '<script async src="https://accounts.google.com/gsi/client"></script>';
    return browserPage(res, 200, '병원 PC 연결', content, cookie, script);
  }
  async function approve(req, res) {
    if (req.headers.authorization || req.headers.origin !== config.serverOrigin || req.headers['content-encoding'] ||
        req.headers['content-type']?.split(';')[0].trim() !== 'application/x-www-form-urlencoded')
      return failurePage(res, 403, '브라우저의 연결 확인 정보가 일치하지 않습니다.');
    let params;
    try {
      const form = new URLSearchParams(await body(req, 16384));
      if ([...form.keys()].length !== 4) throw Error('invalid');
      params = Object.fromEntries(form);
      if (!exact(params, ['id', 'csrf', 'idToken', 'consent']) || !HEX.test(params.id) || !HEX.test(params.csrf) ||
          params.consent !== 'connect' || params.idToken.length > 8192) throw Error('invalid');
    } catch { return failurePage(res, 400, '연결 확인 정보가 올바르지 않습니다.'); }
    const cookies = String(req.headers.cookie ?? '').split(';').map(s => s.trim()).filter(s => s.startsWith(COOKIE + '='));
    if (cookies.length !== 1 || !HEX.test(cookies[0].slice(COOKIE.length + 1)))
      return failurePage(res, 403, '브라우저 확인 정보가 만료되었습니다.');
    const cookie = mac(['cookie', cookies[0].slice(COOKIE.length + 1)]);
    const challenge = transaction(() => {
      const at = now(); expire(at);
      const row = db.prepare('SELECT * FROM station_setup_browser WHERE cookie=?').get(cookie);
      if (!row) return null;
      const value = open('browser/' + cookie, row.payload);
      if (row.request_id !== params.id || value.requestId !== params.id || !same(value.csrf, params.csrf)) return null;
      // Consume before awaiting network verification. The same browser response
      // cannot race two registrations, and the ID token is never persisted.
      db.prepare('DELETE FROM station_setup_browser WHERE cookie=?').run(cookie);
      return value;
    });
    if (!challenge) return failurePage(res, 403, '브라우저 확인 정보가 만료되었거나 이미 사용되었습니다.');
    let verified;
    try { verified = await ownerVerifier.verify(params.idToken, challenge.nonce); }
    catch { return failurePage(res, 403, '등록된 Google 소유자 계정으로 확인해 주세요.'); }
    finally { params.idToken = ''; }
    if (!same(verified?.accountDigest, config.accountDigest)) return failurePage(res, 403, '등록된 Google 소유자 계정으로 확인해 주세요.');
    const result = transaction(() => {
      const at = now(); expire(at);
      const state = active();
      if (state.conflict) return 409;
      const row = db.prepare('SELECT * FROM station_setup_requests WHERE id=?').get(params.id);
      if (!row || row.state !== 'pending' || row.machine !== challenge.machine) return 410;
      const request = open('request/' + row.id, row.payload);
      if (request.owner !== config.accountDigest || request.origin !== config.serverOrigin) return 403;
      if (state.record && !matches(state.record, request.workerHash, request.worker)) {
        db.prepare("UPDATE station_setup_requests SET state='conflict',terminal=? WHERE id=?").run(at, row.id);
        return 409;
      }
      const record = {source: 'owner', owner: config.accountDigest, origin: config.serverOrigin,
        workerHash: request.workerHash, hostname: request.worker.hostname, worker: request.worker, approvedAt: at};
      db.prepare('INSERT INTO station_setup_registration VALUES(1,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload')
        .run(seal('registration', record));
      db.prepare("UPDATE station_setup_requests SET state='registered',terminal=? WHERE id=?").run(at, row.id);
      db.prepare("UPDATE station_setup_requests SET state='conflict',terminal=? WHERE state='pending' AND id!=?").run(at, row.id);
      db.prepare('DELETE FROM station_setup_browser').run();
      return 200;
    });
    return result === 200 ? browserPage(res, 200, 'PC 연결 완료', '<p>등록된 소유자 확인을 마쳤습니다. 설치 창이 자동으로 연결 검사를 진행합니다.</p><p>이 창은 닫아도 됩니다.</p>') :
      failurePage(res, result, '연결 요청이 만료되었거나 다른 PC가 이미 연결되어 있습니다.');
  }
  async function handle(req, res) {
    const approval = typeof req.url === 'string' && new RegExp('^' + APPROVE_PATH + '\\?id=([a-f0-9]{64})$').exec(req.url);
    if (req.url !== SETUP_PATH && req.url !== APPROVE_PATH && !approval) return false;
    try {
      if (approval && req.method === 'GET') return approvalPage(req, res, approval[1]);
      if (req.url === APPROVE_PATH && req.method === 'POST') return await approve(req, res);
      if (req.url !== SETUP_PATH) return failurePage(res, 400, '지원하지 않는 연결 요청입니다.');
      const auth = req.headers.authorization;
      if (typeof auth !== 'string' || !/^Bearer [A-Za-z0-9_-]{32,256}$/.test(auth))
        return json(res, 401, {status: 'setup_unauthorized'});
      if (req.method !== 'POST' || Object.hasOwn(req.headers, 'origin') || Object.hasOwn(req.headers, 'cookie') || req.headers['content-encoding'] ||
          req.headers['content-type']?.split(';')[0].trim() !== 'application/json')
        return json(res, 400, {status: 'invalid_setup_request'});
      let msg;
      try {
        msg = JSON.parse(await body(req, 4096));
        if (!(msg?.operation === 'start' && exact(msg, ['operation', 'worker'])) &&
            !(['poll', 'cancel'].includes(msg?.operation) && exact(msg, ['operation', 'requestId']) && HEX.test(msg.requestId)))
          throw Error('invalid');
      } catch { return json(res, 400, {status: 'invalid_setup_request'}); }
      const result = deviceOperation(msg, sha(auth.slice(7)));
      return json(res, result.code, result.body);
    } catch { return json(res, 503, {status: 'setup_unavailable'}); }
  }
  return {handle, registration, close() { if (!closed) { closed = true; db.close(); secret.fill(0); } }};
}
