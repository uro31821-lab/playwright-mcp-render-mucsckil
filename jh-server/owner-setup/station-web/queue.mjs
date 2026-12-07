import {createHmac, createCipheriv, createDecipheriv, randomBytes, randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {openSync, closeSync, constants, lstatSync, realpathSync} from 'node:fs';
import {isAbsolute, join} from 'node:path';
import {normalizeTask, normalizeReceipt, taskDigest, validResult, workerInfo} from './contract.mjs';

export const READY_MS = 60000;
export const QUEUE_MS = 300000;
export const LEASE_MS = 120000;
export const RETENTION_MS = 3600000;
export const MAX_PENDING = 32;
export const MAX_HISTORY = 10000;
const hashPattern = /^[a-f0-9]{64}$/;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const requestPattern = /^[A-Za-z0-9_-]{16,96}$/;
const bindingValid = value => typeof value === 'string' && value.length > 0 && value.length <= 4096 && !/[\u0000-\u001f\u007f]/u.test(value);
const hostValid = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(value);
const unavailable = () => ({status: 'job_unavailable'});
const ordered = value => Array.isArray(value) ? value.map(ordered) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])])) : value;

export function openStationQueue(config, key, {clock = Date.now} = {}) {
  if (!config || !isAbsolute(config.stateDir ?? '') || !hashPattern.test(config.accountDigest) ||
      !Buffer.isBuffer(key) || key.length !== 32 || typeof clock !== 'function') throw Error('station_state_unavailable');
  const directory = lstatSync(config.stateDir);
  if (!directory.isDirectory() || realpathSync(config.stateDir) !== config.stateDir ||
      (process.platform !== 'win32' && (directory.mode & 0o077))) throw Error('station_state_unavailable');
  const file = join(config.stateDir, 'private-station-web.sqlite');
  const fd = openSync(file, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  closeSync(fd);
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || (process.platform !== 'win32' && (stat.mode & 0o077))) throw Error('station_state_unavailable');
  const secret = createHmac('sha256', key).update('JH-station-public-web-v1/' + config.accountDigest).digest();
  const mac = value => createHmac('sha256', secret).update(JSON.stringify(value)).digest('hex');
  const db = new DatabaseSync(file);
  try {
    // Configure the busy handler before journal/schema statements: two server
    // processes can open the same persisted queue during a rolling restart.
    db.exec(`PRAGMA busy_timeout=4000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;
      PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS station_web_meta(name TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS station_web_jobs(
        id TEXT PRIMARY KEY,dedupe TEXT UNIQUE NOT NULL,scope TEXT NOT NULL,worker TEXT NOT NULL,
        machine TEXT NOT NULL,expected_host TEXT NOT NULL,state TEXT NOT NULL,task_digest TEXT NOT NULL,
        created INTEGER NOT NULL,expires INTEGER NOT NULL,claimed_at INTEGER,terminal_at INTEGER,
        lease TEXT,receipt TEXT,payload BLOB,worker_info BLOB,result BLOB,reason TEXT);
      CREATE INDEX IF NOT EXISTS station_web_pending ON station_web_jobs(state,worker,created);
      CREATE TABLE IF NOT EXISTS station_web_tombstones(
        dedupe TEXT PRIMARY KEY,scope TEXT NOT NULL,job_id TEXT UNIQUE NOT NULL,
        task_digest TEXT NOT NULL,outcome TEXT NOT NULL,worker TEXT NOT NULL,lease TEXT,receipt TEXT);
    `);
    const keyCheck = mac(['station-web-key-check', 1]);
    db.prepare('INSERT OR IGNORE INTO station_web_meta VALUES(?,?)').run('key-check-v1', keyCheck);
    if (db.prepare('SELECT value FROM station_web_meta WHERE name=?').get('key-check-v1')?.value !== keyCheck) throw Error('station_state_key_mismatch');
  } catch (error) { db.close(); secret.fill(0); throw error; }
  let closed = false, fault = false;
  const observations = new Map();
  const now = () => {
    const value = clock();
    if (!Number.isSafeInteger(value) || value < 0) throw Error('station_clock_unavailable');
    return value;
  };
  function assertOpen() { if (closed || fault) throw Error('station_state_unavailable'); }
  function transaction(fn) {
    assertOpen();
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  function seal(label, value) {
    const bytes = Buffer.from(JSON.stringify(value)), iv = randomBytes(12);
    try {
      const cipher = createCipheriv('aes-256-gcm', secret, iv);
      cipher.setAAD(Buffer.from('station-web/' + label));
      return Buffer.concat([iv, cipher.update(bytes), cipher.final(), cipher.getAuthTag()]);
    } finally { bytes.fill(0); }
  }
  function open(label, sealed) {
    const bytes = Buffer.from(sealed ?? []);
    if (bytes.length < 28 || bytes.length > 256 * 1024) throw Error('station_state_unavailable');
    const decipher = createDecipheriv('aes-256-gcm', secret, bytes.subarray(0, 12));
    decipher.setAAD(Buffer.from('station-web/' + label));
    decipher.setAuthTag(bytes.subarray(-16));
    const plain = Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]);
    try { return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(plain)); }
    finally { plain.fill(0); bytes.fill(0); }
  }
  function expire(at) {
    // A lost claim is never requeued. Passing the lease boundary ends its ability
    // to complete, even if a delayed worker subsequently supplies a good result.
    db.prepare("UPDATE station_web_jobs SET state='outcome_unknown',terminal_at=expires,reason='job_expired' WHERE state='claimed' AND expires<=?").run(at);
    db.prepare("UPDATE station_web_jobs SET state='expired',terminal_at=expires,reason='job_expired' WHERE state='queued' AND expires<=?").run(at);
    const cutoff = at - RETENTION_MS;
    db.prepare(`INSERT OR IGNORE INTO station_web_tombstones(dedupe,scope,job_id,task_digest,outcome,worker,lease,receipt)
      SELECT dedupe,scope,id,task_digest,state,worker,lease,receipt FROM station_web_jobs WHERE terminal_at IS NOT NULL AND terminal_at<=?`).run(cutoff);
    db.prepare('DELETE FROM station_web_jobs WHERE terminal_at IS NOT NULL AND terminal_at<=?').run(cutoff);
  }
  function snapshot(row, includeResult = false) {
    const value = {status: row.state, jobId: row.id, taskDigest: row.task_digest};
    if (row.worker_info) value.worker = open(row.id + '/worker', row.worker_info);
    if (row.reason) value.reason = row.reason;
    if (includeResult && row.result) value.result = open(row.id + '/result', row.result);
    return value;
  }
  function heartbeat(workerHash, rawInfo) {
    assertOpen();
    const info = workerInfo(rawInfo);
    if (!hashPattern.test(workerHash) || !info) return {status: 'invalid_worker'};
    const at = now();
    // Only registered authenticated callers reach this API. Bound memory even if
    // a faulty integration supplies an unbounded series of credential digests.
    if (!observations.has(workerHash) && observations.size >= 16) return {status: 'worker_capacity_reached'};
    observations.set(workerHash, {at, info});
    return {status: 'ready', worker: {...info}, lastSeenAt: at};
  }
  function ready(workerHash, expectedHost) {
    assertOpen();
    if (!hashPattern.test(workerHash) || !hostValid(expectedHost)) return false;
    const observed = observations.get(workerHash), at = now();
    return !!observed && observed.info.hostname === expectedHost && at >= observed.at && at - observed.at < READY_MS;
  }
  function health(workerHash, expectedHost) {
    if (!ready(workerHash, expectedHost)) return {status: 'worker_not_connected'};
    const observed = observations.get(workerHash);
    return {status: 'ready', worker: {...observed.info}, lastSeenAt: observed.at};
  }
  function enqueue(binding, requestId, rawTask, workerHash, expectedHost) {
    const task = normalizeTask(rawTask);
    if (!bindingValid(binding) || !requestPattern.test(requestId) || !task || !hashPattern.test(workerHash) || !hostValid(expectedHost)) return {status: 'invalid_web_request'};
    const digest = taskDigest(task), scope = mac(['scope', binding]), dedupe = mac(['request', binding, requestId]);
    return transaction(() => {
      const at = now(); expire(at);
      const prior = db.prepare('SELECT * FROM station_web_jobs WHERE dedupe=?').get(dedupe);
      if (prior) return prior.task_digest === digest ? snapshot(prior) : {status: 'request_conflict'};
      const tombstone = db.prepare('SELECT * FROM station_web_tombstones WHERE dedupe=?').get(dedupe);
      if (tombstone) return tombstone.task_digest === digest
        ? {status: 'result_expired', jobId: tombstone.job_id, taskDigest: digest, outcome: tombstone.outcome}
        : {status: 'request_conflict'};
      if (!ready(workerHash, expectedHost)) return {status: 'worker_not_connected'};
      if (db.prepare("SELECT count(*) AS n FROM station_web_jobs WHERE state IN ('queued','claimed')").get().n >= MAX_PENDING) return {status: 'queue_full'};
      const total = db.prepare('SELECT (SELECT count(*) FROM station_web_jobs)+(SELECT count(*) FROM station_web_tombstones) AS n').get().n;
      // Never evict replay markers to admit more work; an operator can migrate
      // the ledger deliberately. This is an explicit, fail-closed bound.
      if (total >= MAX_HISTORY) return {status: 'history_capacity_reached'};
      const info = observations.get(workerHash).info, id = randomUUID();
      db.prepare(`INSERT INTO station_web_jobs(id,dedupe,scope,worker,machine,expected_host,state,task_digest,created,expires,payload,worker_info)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, dedupe, scope, mac(['credential', workerHash]), mac(['machine', info]),
        mac(['host', expectedHost]), 'queued', digest, at, at + QUEUE_MS, seal(id + '/task', task), seal(id + '/worker', info));
      return {status: 'queued', jobId: id, taskDigest: digest, worker: {...info}};
    });
  }
  function claim(workerHash, rawInfo) {
    const heartbeatResult = heartbeat(workerHash, rawInfo);
    if (heartbeatResult.status !== 'ready') return heartbeatResult;
    const info = heartbeatResult.worker;
    return transaction(() => {
      const at = now(); expire(at);
      const row = db.prepare(`SELECT * FROM station_web_jobs WHERE state='queued' AND worker=? AND machine=? AND expected_host=? ORDER BY created,rowid LIMIT 1`)
        .get(mac(['credential', workerHash]), mac(['machine', info]), mac(['host', info.hostname]));
      if (!row) return {status: 'idle'};
      const task = open(row.id + '/task', row.payload);
      if (taskDigest(task) !== row.task_digest) throw Error('station_state_unavailable');
      const lease = randomBytes(32).toString('hex'), expiresAt = at + LEASE_MS;
      db.prepare("UPDATE station_web_jobs SET state='claimed',lease=?,claimed_at=?,expires=? WHERE id=? AND state='queued'")
        .run(mac(['lease', lease]), at, expiresAt, row.id);
      return {status: 'claimed', jobId: row.id, lease, task, taskDigest: row.task_digest,
        claimedAt: at, expiresAt, worker: info};
    });
  }
  function complete(rawInput, workerHash, expectedWorker = null) {
    const input = normalizeReceipt(rawInput);
    if (!input || !hashPattern.test(workerHash)) return unavailable();
    const expectedInfo = expectedWorker == null ? null : workerInfo(expectedWorker);
    if (expectedWorker != null && !expectedInfo) return {status: 'evidence_unverified'};
    return transaction(() => {
      const at = now(); expire(at);
      const row = db.prepare('SELECT * FROM station_web_jobs WHERE id=?').get(input.jobId);
      const receiptDigest = mac(['receipt', ordered(input)]);
      const sameAssignment = record => record && record.worker === mac(['credential', workerHash]) &&
        record.lease === mac(['lease', input.lease]) && record.task_digest === input.taskDigest;
      if (!row) {
        const tombstone = db.prepare('SELECT * FROM station_web_tombstones WHERE job_id=?').get(input.jobId);
        if (!sameAssignment(tombstone)) return unavailable();
        if (tombstone.receipt && tombstone.receipt !== receiptDigest) return {status: 'receipt_conflict'};
        return {status: 'result_expired', jobId: input.jobId, taskDigest: input.taskDigest, outcome: tombstone.outcome};
      }
      if (!sameAssignment(row)) return unavailable();
      if (row.receipt) return row.receipt === receiptDigest
        ? {status: row.state, jobId: row.id, taskDigest: row.task_digest} : {status: 'receipt_conflict'};
      if (row.state === 'outcome_unknown') return {status: 'outcome_unknown', jobId: row.id, taskDigest: row.task_digest};
      if (row.state !== 'claimed' || row.expires <= at) return unavailable();
      // An owner-pinned installation may replace a legacy machine UUID while a
      // lease is outstanding. Every new terminal receipt, including failures,
      // must still belong to the currently registered machine. The exact receipt
      // and tombstone acknowledgements above only repeat immutable history;
      // they do not authorize a new completion after that registration changes.
      if (expectedInfo && row.machine !== mac(['machine', expectedInfo])) return {status: 'evidence_unverified'};
      let result;
      if (input.outcome === 'completed') {
        result = validResult(input.result, {task: open(row.id + '/task', row.payload), taskDigest: row.task_digest,
          claimedAt: row.claimed_at, expiresAt: row.expires, now: at}, open(row.id + '/worker', row.worker_info));
        if (!result) return {status: 'evidence_unverified'};
      }
      db.prepare('UPDATE station_web_jobs SET state=?,terminal_at=?,receipt=?,result=?,reason=? WHERE id=?')
        .run(input.outcome, at, receiptDigest, result ? seal(row.id + '/result', result) : null, input.reason ?? null, row.id);
      return {status: input.outcome, jobId: row.id, taskDigest: row.task_digest};
    });
  }
  function status(binding, jobId) {
    if (!bindingValid(binding) || !uuid.test(jobId)) return unavailable();
    return transaction(() => {
      expire(now());
      const scope = mac(['scope', binding]);
      const row = db.prepare('SELECT * FROM station_web_jobs WHERE id=? AND scope=?').get(jobId, scope);
      if (row) return snapshot(row, true);
      const tombstone = db.prepare('SELECT * FROM station_web_tombstones WHERE job_id=? AND scope=?').get(jobId, scope);
      return tombstone ? {status: 'result_expired', jobId, taskDigest: tombstone.task_digest, outcome: tombstone.outcome} : unavailable();
    });
  }
  transaction(() => expire(now()));
  const cleanup = setInterval(() => { try { transaction(() => expire(now())); } catch { fault = true; } }, 60000);
  cleanup.unref();
  return {ready, health, heartbeat, claim, enqueue, complete, status, close() {
    if (closed) return;
    closed = true; clearInterval(cleanup); observations.clear();
    try { db.close(); } finally { secret.fill(0); }
  }};
}
