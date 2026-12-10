import {createHmac, createHash, randomBytes, scrypt, timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
import {openSync, closeSync, constants, fstatSync, fchmodSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';

const derive = promisify(scrypt);
const windowMs = 15 * 60_000;
export const rememberSeconds = 30 * 24 * 3600;
const digest = value => createHash('sha256').update(value).digest('hex');

export function validNewPin(pin) {
  if (typeof pin !== 'string' || !/^[0-9]{8,12}$/.test(pin)) return false;
  return !/^(\d{1,4})\1+$/.test(pin) &&
    !'01234567890123456789'.includes(pin) && !'98765432109876543210'.includes(pin);
}

export function openOwnerPinStore(config, ownerKey, clock = Date.now) {
  if (!Buffer.isBuffer(ownerKey) || ownerKey.length !== 32) throw Error('PIN_STORAGE_KEY');
  const owner = config.accountDigest;
  const pepper = createHmac('sha256', ownerKey)
    .update(JSON.stringify(['JH owner PIN v1', config.serverOrigin, owner])).digest();
  const file = join(config.stateDir, 'primary-owner-pin.sqlite');
  const fd = openSync(file, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
  try {
    if (!fstatSync(fd).isFile()) throw Error('PIN_STORAGE_FILE');
    fchmodSync(fd, 0o600);
  } finally { closeSync(fd); }
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS credentials (
      owner TEXT PRIMARY KEY, generation INTEGER NOT NULL, salt TEXT NOT NULL, verifier TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0, until_ms INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS devices (
      digest TEXT PRIMARY KEY, owner TEXT NOT NULL, generation INTEGER NOT NULL,
      binding TEXT NOT NULL, expires INTEGER NOT NULL
    );`);
  const get = db.prepare('SELECT * FROM credentials WHERE owner=?');
  const generation = () => get.get(owner)?.generation ?? 0;
  let previous = Promise.resolve();
  let queued = 0;
  async function verifier(pin, salt) {
    if (queued >= 6) throw Error('PIN_BUSY');
    queued++;
    const before = previous;
    let release;
    previous = new Promise(resolve => { release = resolve; });
    await before;
    const input = createHmac('sha256', pepper).update(pin).digest();
    try {
      return await derive(input, Buffer.from(salt, 'hex'), 32, {N: 2 ** 17, r: 8, p: 1, maxmem: 192 * 1024 * 1024});
    } finally { input.fill(0); queued--; release(); }
  }
  async function replace(pin, expected) {
    if (!validNewPin(pin) || generation() !== expected) return false;
    const salt = randomBytes(16).toString('hex');
    const hash = (await verifier(pin, salt)).toString('hex');
    const write = expected === 0
      ? db.prepare('INSERT OR IGNORE INTO credentials(owner,generation,salt,verifier) VALUES(?,1,?,?)').run(owner,salt,hash)
      : db.prepare('UPDATE credentials SET generation=generation+1,salt=?,verifier=?,attempts=0,until_ms=0 WHERE owner=? AND generation=?')
        .run(salt,hash,owner,expected);
    return write.changes === 1;
  }
  async function check(pin) {
    if (typeof pin !== 'string' || !/^[0-9]{8,12}$/.test(pin)) return {ok:false};
    const now = clock();
    const row = get.get(owner);
    if (!row) return {ok:false};
    // Reserve an attempt before asynchronous verification. The fixed per-owner window survives process restarts.
    const reserved = db.prepare(`UPDATE credentials SET
      attempts=CASE WHEN until_ms<=? THEN 1 ELSE attempts+1 END,
      until_ms=CASE WHEN until_ms<=? THEN ? ELSE until_ms END
      WHERE owner=? AND generation=? AND (until_ms<=? OR attempts<5)`)
      .run(now,now,now+windowMs,owner,row.generation,now);
    if (!reserved.changes) return {ok:false, limited:true};
    const actual = await verifier(pin, row.salt);
    if (!timingSafeEqual(actual, Buffer.from(row.verifier,'hex')) || generation() !== row.generation) return {ok:false};
    db.prepare('UPDATE credentials SET attempts=0,until_ms=0 WHERE owner=? AND generation=?').run(owner,row.generation);
    return {ok:true,generation:row.generation};
  }
  function remember(binding, gen) {
    if (!gen || generation() !== gen) throw Error('PIN_CHANGED');
    const token = randomBytes(32).toString('hex');
    db.prepare('DELETE FROM devices WHERE expires<=? OR (owner=? AND generation<>?)').run(clock(),owner,gen);
    db.prepare('INSERT INTO devices VALUES(?,?,?,?,?)').run(digest(token),owner,gen,binding,clock()+rememberSeconds*1000);
    return token;
  }
  function remembered(token,binding) {
    if (!token || !/^[a-f0-9]{64}$/.test(token)) return 0;
    return db.prepare(`SELECT d.generation FROM devices d JOIN credentials c ON c.owner=d.owner AND c.generation=d.generation
      WHERE d.digest=? AND d.owner=? AND d.binding=? AND d.expires>?`).get(digest(token),owner,binding,clock())?.generation ?? 0;
  }
  return {generation,replace,check,remember,remembered,close(){pepper.fill(0);db.close();}};
}
