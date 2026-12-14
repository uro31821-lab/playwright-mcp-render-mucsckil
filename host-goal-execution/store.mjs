import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, unlink, rmdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { hostname } from 'node:os';

const copy = value => structuredClone(value);
function error(code) { return Object.assign(new Error(code), { code }); }
function key(ownerScope, goalId) {
  if (typeof ownerScope !== 'string' || !ownerScope || typeof goalId !== 'string' || !goalId)
    throw error('GOAL_STORE_ID_REQUIRED');
  return createHash('sha256').update(JSON.stringify([ownerScope, goalId])).digest('hex');
}
function checkIdentity(run, ownerScope, goalId) {
  if (run?.goal?.ownerScope !== ownerScope || run?.goal?.goalId !== goalId)
    throw error('GOAL_STORE_OWNER_MISMATCH');
}

async function acquireLocalLock(path, conflictCode) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = randomUUID();
    let handle;
    try {
      handle = await open(path, 'wx', 0o600);
      await handle.writeFile(JSON.stringify({ pid: process.pid, host: hostname(), token }));
      await handle.sync();
      return async () => {
        await handle.close();
        const owner = JSON.parse(await readFile(path, 'utf8'));
        if (owner.token === token) await unlink(path);
      };
    } catch (cause) {
      if (handle) {
        await handle.close();
        await unlink(path);
        throw cause;
      }
      if (cause.code !== 'EEXIST') throw cause;
      if (attempt) throw error(conflictCode);
      // A separate recovery gate prevents two reclaimers from deleting a new
      // owner's lock. Foreign-host, malformed, or live-PID leases remain closed.
      const recovery = `${path}.recover`;
      try { await mkdir(recovery, { mode: 0o700 }); }
      catch (gate) { if (gate.code === 'EEXIST') throw error(conflictCode); throw gate; }
      let abandoned = false;
      try {
        const owner = JSON.parse(await readFile(path, 'utf8'));
        if (owner.host === hostname() && Number.isSafeInteger(owner.pid) && owner.pid > 0) {
          try { process.kill(owner.pid, 0); }
          catch (probe) { abandoned = probe.code === 'ESRCH'; }
        }
        if (abandoned) await unlink(path);
      } catch (read) {
        if (read.code === 'ENOENT') abandoned = true;
        // Unknown/malformed ownership is never treated as an abandoned process.
      } finally { await rmdir(recovery); }
      if (!abandoned) throw error(conflictCode);
    }
  }
  throw error(conflictCode);
}

/** Injectable run state only; this is not a new personal-memory database. */
export class InMemoryRunStore {
  #runs = new Map();
  #leases = new Set();
  async create(run) {
    const id = key(run.goal.ownerScope, run.goal.goalId);
    if (this.#runs.has(id)) throw error('GOAL_ALREADY_EXISTS');
    this.#runs.set(id, copy(run));
    return copy(run);
  }
  async load(ownerScope, goalId) {
    const run = this.#runs.get(key(ownerScope, goalId));
    if (!run) throw error('GOAL_NOT_FOUND');
    checkIdentity(run, ownerScope, goalId);
    return copy(run);
  }
  async save(run, expectedRevision) {
    const id = key(run.goal.ownerScope, run.goal.goalId);
    const current = this.#runs.get(id);
    if (!current) throw error('GOAL_NOT_FOUND');
    checkIdentity(current, run.goal.ownerScope, run.goal.goalId);
    if (current.revision !== expectedRevision || run.revision !== expectedRevision + 1)
      throw error('GOAL_REVISION_CONFLICT');
    this.#runs.set(id, copy(run));
    return copy(run);
  }
  async withLease(ownerScope, goalId, work) {
    const id = key(ownerScope, goalId);
    if (this.#leases.has(id)) throw error('GOAL_ALREADY_RUNNING');
    this.#leases.add(id);
    try { return await work(); } finally { this.#leases.delete(id); }
  }
}

/** Optional development/host adapter. Production can inject its existing task store. */
export class FileRunStore {
  constructor(directory) {
    if (typeof directory !== 'string' || !directory) throw error('GOAL_STORE_DIRECTORY_REQUIRED');
    this.directory = resolve(directory);
  }
  path(ownerScope, goalId) { return join(this.directory, `${key(ownerScope, goalId)}.json`); }
  async #init() { await mkdir(this.directory, { recursive: true, mode: 0o700 }); }
  async create(run) {
    await this.#init();
    const path = this.path(run.goal.ownerScope, run.goal.goalId);
    let handle;
    try {
      handle = await open(path, 'wx', 0o600);
      await handle.writeFile(JSON.stringify(run, null, 2) + '\n');
      await handle.sync();
    } catch (cause) {
      if (cause.code === 'EEXIST') throw error('GOAL_ALREADY_EXISTS');
      throw cause;
    } finally { await handle?.close(); }
    return copy(run);
  }
  async load(ownerScope, goalId) {
    let data;
    try { data = await readFile(this.path(ownerScope, goalId), 'utf8'); }
    catch (cause) { if (cause.code === 'ENOENT') throw error('GOAL_NOT_FOUND'); throw cause; }
    const run = JSON.parse(data);
    checkIdentity(run, ownerScope, goalId);
    return run;
  }
  async save(run, expectedRevision) {
    const path = this.path(run.goal.ownerScope, run.goal.goalId);
    const releaseWrite = await acquireLocalLock(`${path}.write.lock`, 'GOAL_REVISION_CONFLICT');
    const temporary = `${path}.${randomUUID()}.tmp`;
    let handle;
    try {
      const current = await this.load(run.goal.ownerScope, run.goal.goalId);
      if (current.revision !== expectedRevision || run.revision !== expectedRevision + 1)
        throw error('GOAL_REVISION_CONFLICT');
      handle = await open(temporary, 'wx', 0o600);
      await handle.writeFile(JSON.stringify(run, null, 2) + '\n');
      await handle.sync();
      await handle.close(); handle = null;
      await rename(temporary, path);
    } finally {
      await handle?.close();
      await unlink(temporary).catch(cause => { if (cause.code !== 'ENOENT') throw cause; });
      await releaseWrite();
    }
    return copy(run);
  }
  async withLease(ownerScope, goalId, work) {
    await this.#init();
    const path = `${this.path(ownerScope, goalId)}.lock`;
    const release = await acquireLocalLock(path, 'GOAL_ALREADY_RUNNING');
    try { return await work(); }
    finally { await release(); }
  }
}
