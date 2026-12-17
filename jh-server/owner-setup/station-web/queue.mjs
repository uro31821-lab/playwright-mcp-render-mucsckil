import {deliveryStore401,subscriber401} from './delivery401.mjs';
import {createHmac, createCipheriv, createDecipheriv, randomBytes, randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {openSync, closeSync, constants, lstatSync, realpathSync} from 'node:fs';
import {isAbsolute, join} from 'node:path';
import * as publicWebContract from './contract.mjs';
import {checkoutDraftForUrl, matchesCheckoutDraft, checkoutDraftReview} from '../station-checkout/selection.mjs';
import {normalizeReceiverHealth, receiverDispatchReady, receiverStatus} from './health.mjs';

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

export function openStationQueue(config, key, {clock = Date.now, protocol = publicWebContract, queueKind = 'public', inspect401} = {}) {
  if (!['public', 'checkout'].includes(queueKind) ||
      protocol?.ADAPTER !== (queueKind === 'public' ? 'playwright-public-web-v1' : 'playwright-assisted-checkout-v1') ||
      ['normalizeTask', 'normalizeReceipt', 'taskDigest', 'validResult', 'workerInfo'].some(name => typeof protocol[name] !== 'function'))
    throw Error('station_queue_protocol_invalid');
  const {normalizeTask, normalizeReceipt, taskDigest, validResult, workerInfo} = protocol;
  if (!config || !isAbsolute(config.stateDir ?? '') || !hashPattern.test(config.accountDigest) ||
      !Buffer.isBuffer(key) || key.length !== 32 || typeof clock !== 'function') throw Error('station_state_unavailable');
  const directory = lstatSync(config.stateDir);
  if (!directory.isDirectory() || realpathSync(config.stateDir) !== config.stateDir ||
      (process.platform !== 'win32' && (directory.mode & 0o077))) throw Error('station_state_unavailable');
  const file = join(config.stateDir, queueKind === 'public' ? 'private-station-web.sqlite' : 'private-station-checkout.sqlite');
  const fd = openSync(file, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  closeSync(fd);
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || (process.platform !== 'win32' && (stat.mode & 0o077))) throw Error('station_state_unavailable');
  const secret = createHmac('sha256', key).update((queueKind === 'public' ? 'JH-station-public-web-v1/' : 'JH-station-assisted-checkout-v1/') + config.accountDigest).digest();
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
      CREATE TABLE IF NOT EXISTS station_web_health(
        worker TEXT PRIMARY KEY,observed INTEGER NOT NULL,payload BLOB NOT NULL);
    `);
    const keyCheck = mac(['station-web-key-check', 1]);
    db.prepare('INSERT OR IGNORE INTO station_web_meta VALUES(?,?)').run('key-check-v1', keyCheck);
    if (db.prepare('SELECT value FROM station_web_meta WHERE name=?').get('key-check-v1')?.value !== keyCheck) throw Error('station_state_key_mismatch');
    if (queueKind === 'checkout') {
      // This state is separate from the public queue. Keep the one-use action
      // markers after job retention cleanup, and never store the selected
      // merchant label in clear text merely to compare later receipts.
      db.exec('BEGIN IMMEDIATE');
      try {
        db.exec(`CREATE TABLE IF NOT EXISTS station_checkout_sessions(
          id TEXT PRIMARY KEY,scope TEXT NOT NULL,worker TEXT NOT NULL,machine TEXT NOT NULL,
          created INTEGER NOT NULL,merchant TEXT NOT NULL,manual_only INTEGER NOT NULL DEFAULT 0);
          CREATE TABLE IF NOT EXISTS station_checkout_actions(
            scope TEXT NOT NULL,action TEXT NOT NULL,session TEXT NOT NULL,task_digest TEXT NOT NULL,
            job_id TEXT UNIQUE NOT NULL,PRIMARY KEY(scope,action));
          CREATE INDEX IF NOT EXISTS station_checkout_actions_session ON station_checkout_actions(session);
          CREATE TABLE IF NOT EXISTS station_checkout_phone_locks(
            session TEXT PRIMARY KEY,scope TEXT NOT NULL,channel TEXT NOT NULL,expires INTEGER NOT NULL);
          CREATE TABLE IF NOT EXISTS station_checkout_phone_pending(
            session TEXT PRIMARY KEY,command_mac TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS station_checkout_phone_continuations(
            source_job TEXT PRIMARY KEY,scope TEXT NOT NULL,session TEXT NOT NULL,latest_job TEXT NOT NULL);`);
        if (!db.prepare('PRAGMA table_info(station_checkout_sessions)').all().some(column => column.name === 'manual_only'))
          db.exec('ALTER TABLE station_checkout_sessions ADD COLUMN manual_only INTEGER NOT NULL DEFAULT 0');
        const format = db.prepare('SELECT value FROM station_web_meta WHERE name=?').get('checkout-merchant-format');
        if (format && format.value !== 'hmac-v1') throw Error('station_state_unavailable');
        if (!format) {
          const update = db.prepare('UPDATE station_checkout_sessions SET merchant=? WHERE id=?');
          for (const session of db.prepare('SELECT id,merchant FROM station_checkout_sessions').all())
            update.run(mac(['merchant', session.id, session.merchant]), session.id);
          db.prepare('INSERT INTO station_web_meta VALUES(?,?)').run('checkout-merchant-format', 'hmac-v1');
        }
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    }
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
  function observation(workerHash) {
    if (observations.has(workerHash)) return observations.get(workerHash);
    const id = mac(['health', workerHash]);
    const row = db.prepare('SELECT observed,payload FROM station_web_health WHERE worker=?').get(id);
    if (!row) return null;
    const value = open('health/' + id, row.payload);
    if (!workerInfo(value.info) || !normalizeReceiverHealth(value.health)) throw Error('station_state_unavailable');
    const result = {at: row.observed, info: value.info, health: value.health};
    observations.set(workerHash, result);
    return result;
  }
  function heartbeat(workerHash, rawInfo, rawHealth) {
    assertOpen();
    const info = workerInfo(rawInfo);
    const health = rawHealth === undefined ? undefined : normalizeReceiverHealth(rawHealth);
    if (!hashPattern.test(workerHash) || !info || (rawHealth !== undefined && !health)) return {status: 'invalid_worker'};
    const at = now();
    // Only registered authenticated callers reach this API. Bound memory even if
    // a faulty integration supplies an unbounded series of credential digests.
    if (!observations.has(workerHash) && observations.size >= 16) return {status: 'worker_capacity_reached'};
    const prior = observation(workerHash);
    const diagnostic = health ?? (prior && JSON.stringify(prior.info) === JSON.stringify(info) ? prior.health : undefined);
    observations.set(workerHash, {at, info, ...(diagnostic ? {health: diagnostic} : {})});
    if (diagnostic) {
      const id = mac(['health', workerHash]);
      db.prepare('INSERT INTO station_web_health VALUES(?,?,?) ON CONFLICT(worker) DO UPDATE SET observed=excluded.observed,payload=excluded.payload')
        .run(id, at, seal('health/' + id, {info, health: diagnostic}));
    }
    // This acknowledges authentication/liveness; health() separately decides
    // whether the receiver is available to accept new work.
    return {status: 'ready', worker: {...info}, lastSeenAt: at, ...(diagnostic ? {health: diagnostic} : {})};
  }
  function ready(workerHash, expectedHost) {
    assertOpen();
    if (!hashPattern.test(workerHash) || !hostValid(expectedHost)) return false;
    const observed = observation(workerHash), at = now();
    return !!observed && observed.info.hostname === expectedHost && at >= observed.at && at - observed.at < READY_MS && receiverDispatchReady(observed.health);
  }
  function health(workerHash, expectedHost) {
    assertOpen();
    if (!hashPattern.test(workerHash) || !hostValid(expectedHost)) return {status: 'worker_not_connected'};
    const observed = observation(workerHash), at = now();
    if (!observed || observed.info.hostname !== expectedHost) return {status: 'worker_not_connected'};
    const connected = at >= observed.at && at - observed.at < READY_MS;
    if (!connected && !observed.health) return {status: 'worker_not_connected'}; // Legacy response remains compatible.
    return {status: connected ? receiverStatus(observed.health) : 'worker_not_connected',
      worker: {...observed.info}, lastSeenAt: observed.at,
      ...(observed.health ? {health: {...observed.health}, heartbeatAgeMs: Math.max(0, at - observed.at)} : {})};
  }
  // The original encrypted open is the source of the choice. Never rebuild a
  // draft from the latest page URL (which omits the SKU) or a phone payload.
  function checkoutOpening(sessionId,scope) {
    const row = db.prepare(`SELECT j.id,j.payload,j.task_digest FROM station_checkout_actions a
      JOIN station_web_jobs j ON a.job_id=j.id WHERE a.session=? AND j.scope=?
      ORDER BY j.created,j.rowid LIMIT 1`).get(sessionId,scope);
    if (!row?.payload) return null;
    const first = open(row.id+'/task',row.payload);
    return first.operation==='open' && first.sessionId===sessionId && taskDigest(first)===row.task_digest ? first : null;
  }
  function enqueue(binding, requestId, rawTask, workerHash, expectedHost, admission, phoneChannel = null) {
    const task = normalizeTask(rawTask);
    if (!bindingValid(binding) || !requestPattern.test(requestId) || !task || !hashPattern.test(workerHash) || !hostValid(expectedHost)) return {status: 'invalid_web_request'};
    const digest = taskDigest(task), scope = mac(['scope', binding]), dedupe = mac(['request', binding, requestId]);
    return transaction(() => {
      const at = now(); expire(at);
      let queuedUntil = at + QUEUE_MS;
      const prior = db.prepare('SELECT * FROM station_web_jobs WHERE dedupe=?').get(dedupe);
      if (prior) return prior.task_digest === digest ? snapshot(prior) : {status: 'request_conflict'};
      const tombstone = db.prepare('SELECT * FROM station_web_tombstones WHERE dedupe=?').get(dedupe);
      if (tombstone) return tombstone.task_digest === digest
        ? {status: 'result_expired', jobId: tombstone.job_id, taskDigest: digest, outcome: tombstone.outcome}
        : {status: 'request_conflict'};
      if (queueKind === 'checkout') {
        const priorAction = db.prepare('SELECT task_digest,job_id FROM station_checkout_actions WHERE scope=? AND action=?')
          .get(scope, mac(['action', scope, task.actionId]));
        if (priorAction) return priorAction.task_digest === digest
          ? {status: 'checkout_action_already_used', jobId: priorAction.job_id, taskDigest: digest}
          : {status: 'request_conflict'};
      }
      if (!ready(workerHash, expectedHost)) return {status: 'worker_not_connected'};
      // A caller cannot address another conversation's live browser by knowing
      // its session UUID. Session ownership remains durable across queue restarts.
      if (queueKind === 'checkout') {
        const session = db.prepare('SELECT * FROM station_checkout_sessions WHERE id=?').get(task.sessionId);
        const machine = mac(['machine', observations.get(workerHash).info]), credential = mac(['credential', workerHash]);
        if (session && (session.scope !== scope || session.worker !== credential || session.machine !== machine))
          return {status: 'checkout_session_unavailable'};
        if (task.operation === 'open') {
          if (session) return {status: 'checkout_session_conflict'};
          if (db.prepare('SELECT count(*) AS n FROM station_checkout_sessions').get().n >= MAX_HISTORY) return {status: 'history_capacity_reached'};
        } else if (!session) {
          return {status: 'checkout_session_unavailable'};
        }
        const phone = db.prepare('SELECT * FROM station_checkout_phone_locks WHERE session=?').get(task.sessionId);
        // A lost server process or expired phone cookie does not resume model
        // automation. The durable fence remains until the owner closes the
        // task or obtains a fresh phone connection after expiry. Phone actions
        // use an internal channel argument, never a field in an MCP task.
        if (phone && task.operation !== 'close' &&
            (phone.scope !== scope || !hashPattern.test(phoneChannel ?? '') ||
             phone.channel !== mac(['phone-channel', phoneChannel]) || phone.expires <= at))
          return {status: 'phone_control_active'};
        if (phoneChannel != null && (!phone || phone.scope !== scope ||
            phone.channel !== mac(['phone-channel', phoneChannel]) || phone.expires <= at))
          return {status: 'phone_control_unavailable'};
        if (task.operation !== 'close' && pendingEffect(task.sessionId)) return {status:'phone_control_active'};
        // An unclaimed phone step cannot outlive the owner's channel. An
        // explicit close is still allowed to clean up a browser after expiry.
        if (phoneChannel!=null && task.operation!=='close') queuedUntil=Math.min(queuedUntil,phone.expires);
        // Reserve manual control before dispatching a payment handoff. A lost
        // lease or receipt cannot reopen automation on a page the user may now
        // be operating. This latch is not evidence that the browser handoff ran.
        if (session?.manual_only && task.operation !== 'close') return {status: 'checkout_manual_control_only'};
        if (task.operation === 'handoff' && task.reason === 'payment' && db.prepare(`
          SELECT 1 AS pending FROM station_checkout_actions AS a JOIN station_web_jobs AS j ON a.job_id=j.id
          WHERE a.session=? AND j.state IN ('queued','claimed') LIMIT 1`).get(task.sessionId))
          return {status: 'checkout_action_in_progress'};
        if (task.operation === 'handoff' && task.reason === 'payment') {
          const first = checkoutOpening(task.sessionId,scope);
          if (!first) return {status:'checkout_session_unavailable'};
          const draft = checkoutDraftForUrl(first.url);
          if (draft) {
            // Enforce the same gate for every caller, including an MCP request
            // before a phone has attached or after its owner has returned.
            const latest = db.prepare(`SELECT j.* FROM station_checkout_actions a
              JOIN station_web_jobs j ON a.job_id=j.id WHERE a.session=? AND j.scope=?
              ORDER BY j.created DESC,j.rowid DESC LIMIT 1`).get(task.sessionId,scope);
            const review = latest?.state==='completed' && snapshot(latest,true).result;
            if (!phoneChannel || !protocol.normalizeProfileBinding?.(first.profileBinding) ||
                first.merchantId!==draft.merchantId || review?.merchantId!==draft.merchantId ||
                review.sessionId!==task.sessionId || review.state!=='ready_for_payment' ||
                review.revision!==task.revision || !matchesCheckoutDraft(draft,review.summary))
              return {status:'checkout_selection_mismatch'};
          }
        }
      }
      // Trusted bridge preflight runs only for a new request, after replay and
      // session checks and before reserving a session or a browser action.
      if (admission) {
        const rejected = admission();
        if (rejected) return rejected;
      }
      if(queueKind==='checkout'&&phoneChannel!=null&&task.operation==='close') {
        // An authenticated phone cancellation removes work that has not been
        // claimed. Already dispatched effects remain uncertain until their
        // own receipts arrive; closing never claims to roll those effects back.
        db.prepare(`UPDATE station_web_jobs SET state='cancelled',terminal_at=?,reason='checkout_cancelled'
          WHERE state='queued' AND id IN (SELECT job_id FROM station_checkout_actions WHERE session=?)`)
          .run(at,task.sessionId);
      }
      if (db.prepare("SELECT count(*) AS n FROM station_web_jobs WHERE state IN ('queued','claimed')").get().n >= MAX_PENDING) return {status: 'queue_full'};
      const total = db.prepare('SELECT (SELECT count(*) FROM station_web_jobs)+(SELECT count(*) FROM station_web_tombstones) AS n').get().n;
      // Never evict replay markers to admit more work; an operator can migrate
      // the ledger deliberately. This is an explicit, fail-closed bound.
      if (total >= MAX_HISTORY) return {status: 'history_capacity_reached'};
      const info = observations.get(workerHash).info, id = randomUUID();
      if (queueKind === 'checkout' && task.operation === 'open') {
        db.prepare('INSERT INTO station_checkout_sessions(id,scope,worker,machine,created,merchant,manual_only) VALUES(?,?,?,?,?,?,?)')
          .run(task.sessionId, scope, mac(['credential', workerHash]), mac(['machine', info]), at,
            mac(['merchant', task.sessionId, task.merchantId]), 0);
      }
      db.prepare(`INSERT INTO station_web_jobs(id,dedupe,scope,worker,machine,expected_host,state,task_digest,created,expires,payload,worker_info)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, dedupe, scope, mac(['credential', workerHash]), mac(['machine', info]),
        mac(['host', expectedHost]), 'queued', digest, at, queuedUntil, seal(id + '/task', task), seal(id + '/worker', info));
      if (queueKind === 'checkout') {
        db.prepare('INSERT INTO station_checkout_actions VALUES(?,?,?,?,?)')
          .run(scope, mac(['action', scope, task.actionId]), task.sessionId, digest, id);
        if(phoneChannel!=null)
          db.prepare('UPDATE station_checkout_phone_continuations SET latest_job=? WHERE session=? AND scope=?').run(id,task.sessionId,scope);
        if (task.operation === 'handoff' && task.reason === 'payment')
          db.prepare('UPDATE station_checkout_sessions SET manual_only=1 WHERE id=?').run(task.sessionId);
      }
      if(delivery401&&task.kind==='read'&&task.urls?.length===1)try{
        const [grant]=JSON.parse(binding);
        if(typeof grant==='string'&&JSON.parse(grant)[0]===config.accountDigest)
          delivery401.subscribe(id,subscriber401(config.accountDigest));
      }catch{}
      return {status: 'queued', jobId: id, taskDigest: digest, worker: {...info}};
    });
  }
  function claim(workerHash, rawInfo) {
    const heartbeatResult = heartbeat(workerHash, rawInfo);
    if (heartbeatResult.status !== 'ready') return heartbeatResult;
    const info = heartbeatResult.worker;
    return transaction(() => {
      const at = now(); expire(at);
      const row = db.prepare(queueKind === 'checkout' ? `
        SELECT j.* FROM station_web_jobs AS j JOIN station_checkout_actions AS a ON a.job_id=j.id
        WHERE j.state='queued' AND j.worker=? AND j.machine=? AND j.expected_host=?
          AND NOT EXISTS(SELECT 1 FROM station_checkout_actions AS busy_action
            JOIN station_web_jobs AS busy_job ON busy_action.job_id=busy_job.id
            WHERE busy_action.session=a.session AND busy_job.state='claimed')
        ORDER BY j.created,j.rowid LIMIT 1`
        : `SELECT * FROM station_web_jobs WHERE state='queued' AND worker=? AND machine=? AND expected_host=? ORDER BY created,rowid LIMIT 1`)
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
      let result, resultTask;
      if (input.outcome === 'completed' || Object.hasOwn(input, 'result')) {
        resultTask = open(row.id + '/task', row.payload);
        result = validResult(input.result, {task: resultTask, taskDigest: row.task_digest,
          claimedAt: row.claimed_at, expiresAt: row.expires, now: at}, open(row.id + '/worker', row.worker_info));
        if (!result) return {status: 'evidence_unverified'};
        if (queueKind === 'checkout') {
          const session = db.prepare('SELECT merchant FROM station_checkout_sessions WHERE id=?').get(result.sessionId);
          const lost = result.merchantId === '' && result.reason === 'checkout_session_unavailable' && ['needs_user','outcome_unknown'].includes(result.state);
          if (!session || (!lost && mac(['merchant', result.sessionId, result.merchantId]) !== session.merchant)) return {status: 'evidence_unverified'};
          if (result.state==='ready_for_payment' && ['action','resume'].includes(resultTask.operation) &&
              result.revision<=resultTask.revision && checkoutDraftForUrl(checkoutOpening(result.sessionId,row.scope)?.url))
            return {status:'evidence_unverified'};
          if (result.state==='user_control' && checkoutDraftForUrl(checkoutOpening(result.sessionId,row.scope)?.url)) {
            // If the phone missed a poll, the first review it sees might be
            // this handoff. Compare it with the preceding authenticated review
            // on the server as well as the receiver's live DOM check.
            const previous=db.prepare(`SELECT j.* FROM station_checkout_actions a JOIN station_web_jobs j
              ON a.job_id=j.id WHERE a.session=? AND j.scope=? AND j.state='completed'
              ORDER BY j.created DESC,j.rowid DESC LIMIT 1`).get(result.sessionId,row.scope);
            const review=previous && snapshot(previous,true).result;
            if (review?.state!=='ready_for_payment' || review.revision!==resultTask.revision ||
                result.revision<=review.revision || JSON.stringify(review.summary)!==JSON.stringify(result.summary) ||
                JSON.stringify(review.finalControl)!==JSON.stringify(result.finalControl))
              return {status:'evidence_unverified'};
          }
        }
      }
      db.prepare('UPDATE station_web_jobs SET state=?,terminal_at=?,receipt=?,result=?,reason=? WHERE id=?')
        .run(input.outcome, at, receiptDigest, result ? seal(row.id + '/result', result) : null, input.reason ?? null, row.id);
      // Only an authenticated, lease-bound NEW review produced before local
      // handoff can release the reservation. Unknown/expired/lost receipts and
      // completed user_control remain latched. Receipt replay returns above,
      // so an old refusal cannot unlock a later handoff in the same session.
      if (queueKind === 'checkout' && input.outcome === 'completed' &&
          resultTask?.operation === 'handoff' && resultTask.reason === 'payment' &&
          result?.state === 'ready_for_payment' && result.reason === 'checkout_review_changed' &&
          result.revision > resultTask.revision && !result.handoff) {
        db.prepare('UPDATE station_checkout_sessions SET manual_only=0 WHERE id=?').run(result.sessionId);
      }
      return {status: input.outcome, jobId: row.id, taskDigest: row.task_digest};
    });
  }
  function status(binding, jobId) {
    if (!bindingValid(binding) || !uuid.test(jobId)) return unavailable();
    return transaction(() => {
      expire(now());
      const scope = mac(['scope', binding]);
      const row = db.prepare('SELECT * FROM station_web_jobs WHERE id=? AND scope=?').get(jobId, scope);
      const continuation=queueKind==='checkout'?db.prepare('SELECT latest_job FROM station_checkout_phone_continuations WHERE source_job=? AND scope=?').get(jobId,scope):null;
      const followup=continuation&&continuation.latest_job!==jobId?{phoneContinuationJobId:continuation.latest_job}:{};
      if (row) {
        const job = snapshot(row,true);
        // The ordinary status API must not echo an unreviewed delivery line
        // (for example, an address caught by an overly broad page selector).
        // Keep the original encrypted receipt private for phone validation.
        if (queueKind==='checkout' && job.result?.summary && job.result.merchantId==='samsung-kr') {
          const first=checkoutOpening(job.result.sessionId,scope);
          const draft=checkoutDraftForUrl(first?.url);
          if (!first || draft) {
            const check=checkoutDraftReview(draft,job.result.summary);
            if (check.status!=='verified') {
              delete job.result;
              job.reviewStatus=first?check.status:'delivery_unverified';
            }
          }
        }
        return {...job,...followup};
      }
      const tombstone = db.prepare('SELECT * FROM station_web_tombstones WHERE job_id=? AND scope=?').get(jobId, scope);
      return tombstone ? {status: 'result_expired', jobId, taskDigest: tombstone.task_digest, outcome: tombstone.outcome,...followup} : unavailable();
    });
  }
  // List only already-completed, retained PUBLIC worker receipts in the
  // exact owner/chat scope. Never queue, replay or renew a job here. A bounded
  // candidate scan avoids leaking source bodies, and callers MUST project to
  // a redacted summary instead of exposing these encrypted result snapshots.
  function recentCompleted(binding) {
    if (queueKind !== 'public' || !bindingValid(binding)) return [];
    return transaction(() => {
      expire(now());
      const scope = mac(['scope', binding]);
      return db.prepare(`SELECT * FROM station_web_jobs
        WHERE scope=? AND state='completed' AND result IS NOT NULL
        ORDER BY terminal_at DESC,created DESC,rowid DESC LIMIT 32`).all(scope)
        .map(row => {
          // Queue terminal_at, not browser captureAt, determines the exact
          // one-hour retention cutoff. This is an INTERNAL field on the
          // verified candidate snapshot, never a new job/lease entitlement.
          const retainedUntil=row.terminal_at+RETENTION_MS;
          if (!Number.isSafeInteger(retainedUntil)) throw Error('station_state_unavailable');
          return {...snapshot(row,true),retainedUntil};
        });
    });
  }
  // Read-only attestation of one still-claimed Google search. A phone handoff
  // never renews the lease, enqueues a task or changes the immutable receipt.
  // Its private receiver and owner-facing entry both use this same check.
  function publicPhoneContext(offer, expectedWorkerHash, expectedWorker, binding = null) {
    if (queueKind !== 'public' || !offer || !uuid.test(offer.jobId ?? '') ||
        !hashPattern.test(offer.lease ?? '') || !hashPattern.test(offer.taskDigest ?? '') ||
        !hashPattern.test(expectedWorkerHash ?? '') || !workerInfo(expectedWorker) ||
        (binding != null && !bindingValid(binding))) return null;
    return transaction(() => {
      const at = now(); expire(at);
      const row = db.prepare('SELECT * FROM station_web_jobs WHERE id=?').get(offer.jobId);
      if (!row || row.state !== 'claimed' || row.expires <= at || !row.payload ||
          row.worker !== mac(['credential',expectedWorkerHash]) || row.machine !== mac(['machine',expectedWorker]) ||
          row.lease !== mac(['lease',offer.lease]) || row.task_digest !== offer.taskDigest ||
          (binding != null && row.scope !== mac(['scope',binding]))) return null;
      const task = open(row.id + '/task',row.payload);
      if (task.kind !== 'search' || task.provider !== 'google' || taskDigest(task) !== row.task_digest) return null;
      return {jobId:row.id,taskDigest:row.task_digest,claimedAt:row.claimed_at,expiresAt:row.expires,worker:{...expectedWorker}};
    });
  }
  function pendingEffect(session) {
    return !!db.prepare('SELECT 1 FROM station_checkout_phone_pending WHERE session=?').get(session);
  }
  // Write before handing an input to the receiver. No private input, frame,
  // command body or reusable channel ID goes to disk. Only the original
  // current owner channel and command may clear this session's marker.
  function phoneEffect(binding,jobId,workerHash,worker,channelId,commandId,operation) {
    if (!uuid.test(commandId) || !hashPattern.test(channelId) || !['reserve','resolve'].includes(operation)) return false;
    return transaction(() => {
      expire(now());
      const value = phoneRecord(binding,jobId,workerHash,worker,channelId);
      if (!value || !['needs_user','user_control'].includes(value.job.result?.state)) return false;
      const key = mac(['phone-effect',value.sessionId,jobId,channelId,commandId]);
      const sql = operation === 'reserve'
        ? 'INSERT OR IGNORE INTO station_checkout_phone_pending(session,command_mac) VALUES(?,?)'
        : 'DELETE FROM station_checkout_phone_pending WHERE session=? AND command_mac=?';
      return db.prepare(sql).run(value.sessionId,key).changes === 1;
    });
  }
  function phoneRecord(binding, jobId, expectedWorkerHash, expectedWorker, channelId = null) {
    if (queueKind !== 'checkout' || !bindingValid(binding) || !uuid.test(jobId) ||
        !hashPattern.test(expectedWorkerHash ?? '') || !workerInfo(expectedWorker)) return null;
    const scope = mac(['scope', binding]);
    const row = db.prepare('SELECT * FROM station_web_jobs WHERE id=? AND scope=?').get(jobId, scope);
    if (!row || !row.payload || row.worker !== mac(['credential', expectedWorkerHash]) ||
        row.machine !== mac(['machine', expectedWorker])) return null;
    const task = open(row.id + '/task', row.payload);
    if (taskDigest(task) !== row.task_digest) return null;
    const session = db.prepare('SELECT * FROM station_checkout_sessions WHERE id=? AND scope=?').get(task.sessionId,scope);
    if (!session || session.worker !== row.worker || session.machine !== row.machine) return null;
    const latest = db.prepare(`SELECT j.id FROM station_checkout_actions a JOIN station_web_jobs j ON a.job_id=j.id
      WHERE a.session=? ORDER BY j.created DESC,j.rowid DESC LIMIT 1`).get(task.sessionId);
    if (latest?.id !== row.id) return null;
    if (channelId != null) {
      const lock = db.prepare('SELECT * FROM station_checkout_phone_locks WHERE session=?').get(task.sessionId);
      if (!hashPattern.test(channelId) || !lock || lock.scope !== scope ||
          lock.channel !== mac(['phone-channel', channelId]) || lock.expires <= now()) return null;
    }
    const first = checkoutOpening(task.sessionId,scope);
    if (!first || !protocol.normalizeProfileBinding?.(first.profileBinding)) return null;
    const draft = checkoutDraftForUrl(first.url);
    if (draft && first.merchantId!==draft.merchantId) return null;
    return {job:snapshot(row,true),sessionId:task.sessionId,profileBinding:first.profileBinding,
      ...(draft ? {draft} : {}),
      worker:{...expectedWorker},taskOperation:task.operation,manualOnly:!!session.manual_only};
  }
  function phoneAcquire(binding, jobId, expectedWorkerHash, expectedWorker, channelId, expiresAt) {
    if (!hashPattern.test(channelId ?? '') || !Number.isSafeInteger(expiresAt)) return null;
    return transaction(() => {
      const at = now(); expire(at);
      if (expiresAt <= at || expiresAt > at + 600000) return null;
      const context = phoneRecord(binding,jobId,expectedWorkerHash,expectedWorker);
      if (!context || !['completed','needs_user'].includes(context.job.status) ||
          !['ready','needs_user','ready_for_payment','user_control'].includes(context.job.result?.state)) return null;
      if (db.prepare(`SELECT 1 AS busy FROM station_checkout_actions a JOIN station_web_jobs j ON a.job_id=j.id
        WHERE a.session=? AND j.state IN ('queued','claimed') LIMIT 1`).get(context.sessionId)) return null;
      const scope = mac(['scope',binding]);
      const prior = db.prepare('SELECT * FROM station_checkout_phone_locks WHERE session=?').get(context.sessionId);
      if (prior && (prior.scope !== scope || prior.channel !== mac(['phone-channel',channelId]) && prior.expires > at)) return null;
      db.prepare('INSERT INTO station_checkout_phone_locks VALUES(?,?,?,?) ON CONFLICT(session) DO UPDATE SET scope=excluded.scope,channel=excluded.channel,expires=excluded.expires')
        .run(context.sessionId,scope,mac(['phone-channel',channelId]),expiresAt);
      // Keep only a scoped continuation pointer. The locator's in-memory
      // browser authority may expire while the owner still needs the receipt.
      // No frame, key input, cookie or private-channel credential is stored.
      db.prepare('INSERT OR IGNORE INTO station_checkout_phone_continuations VALUES(?,?,?,?)')
        .run(jobId,scope,context.sessionId,jobId);
      return {...context,unresolvedInput:pendingEffect(context.sessionId)};
    });
  }
  function phoneRead(binding, jobId, expectedWorkerHash, expectedWorker, channelId) {
    return transaction(() => {expire(now());return phoneRecord(binding,jobId,expectedWorkerHash,expectedWorker,channelId);});
  }
  function phoneRelease(binding,jobId,expectedWorkerHash,expectedWorker,channelId) {
    return transaction(() => {
      expire(now());
      const context = phoneRecord(binding,jobId,expectedWorkerHash,expectedWorker,channelId);
      if (!context || context.manualOnly || pendingEffect(context.sessionId) || context.job.status !== 'completed' ||
          !['resume','snapshot'].includes(context.taskOperation) ||
          !['ready','ready_for_payment'].includes(context.job.result?.state)) return false;
      db.prepare('DELETE FROM station_checkout_phone_locks WHERE session=? AND channel=?')
        .run(context.sessionId,mac(['phone-channel',channelId]));
      return true;
    });
  }
  let delivery401;
  if(queueKind==='public'&&inspect401)try{delivery401=deliveryStore401(db,snapshot,inspect401);}catch{}
  transaction(() => expire(now()));
  const cleanup = setInterval(() => { try { transaction(() => expire(now())); } catch { fault = true; } }, 60000);
  cleanup.unref();
  return {ready, health, heartbeat, claim, enqueue, complete, status,
    ...(queueKind === 'public' ? {publicPhoneContext,recentCompleted,delivery401} : {}),
    ...(queueKind === 'checkout' ? {phoneAcquire,phoneRead,phoneRelease,phoneEffect} : {}), close() {
    if (closed) return;
    closed = true; clearInterval(cleanup); observations.clear();
    try { db.close(); } finally { secret.fill(0); }
  }};
}
