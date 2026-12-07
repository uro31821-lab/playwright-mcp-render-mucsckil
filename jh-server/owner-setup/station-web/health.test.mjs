import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openStationQueue} from './queue.mjs';
import {normalizeReceiverHealth} from './health.mjs';

const worker={workerId:'e2390e18-c43e-4a21-98c3-388959381ae1',hostname:'SYNTHETIC-STATION',adapter:'playwright-public-web-v1'};
const workerHash='a'.repeat(64);
test('new heartbeat diagnostics survive server restart and stale state retains the observed reason',t=>{
  const stateDir=mkdtempSync(join(tmpdir(),'jh-health-')),key=Buffer.alloc(32,8),config={stateDir,accountDigest:'c'.repeat(64)};
  let at=1800000000000,queue=openStationQueue(config,key,{clock:()=>at});
  t.after(()=>{queue.close();key.fill(0);rmSync(stateDir,{recursive:true,force:true});});
  const health={version:1,phase:'paused',reason:'completion_unconfirmed',consecutiveFailures:1,observedAt:at};
  assert.equal(queue.heartbeat(workerHash,worker,health).status,'ready'); // authenticated acknowledgement
  assert.equal(queue.health(workerHash,worker.hostname).status,'worker_paused');
  assert.equal(queue.ready(workerHash,worker.hostname),false);
  queue.close();queue=openStationQueue(config,key,{clock:()=>at});
  assert.equal(queue.health(workerHash,worker.hostname).health.reason,'completion_unconfirmed');
  at+=61000;
  const stale=queue.health(workerHash,worker.hostname);
  assert.equal(stale.status,'worker_not_connected');assert.equal(stale.lastSeenAt,at-61000);
  assert.equal(stale.health.phase,'paused');
  assert.ok(!readFileSync(join(stateDir,'private-station-web.sqlite')).includes(Buffer.from('completion_unconfirmed')));
  assert.deepEqual(queue.health(workerHash,'OTHER-PC'),{status:'worker_not_connected'});
});
test('diagnostic probe is not a running receiver; current idle/working heartbeats enable dispatch',t=>{
  const stateDir=mkdtempSync(join(tmpdir(),'jh-health-')),key=Buffer.alloc(32,9),config={stateDir,accountDigest:'c'.repeat(64)};
  let at=1800000000000;const queue=openStationQueue(config,key,{clock:()=>at});
  t.after(()=>{queue.close();key.fill(0);rmSync(stateDir,{recursive:true,force:true});});
  const health={version:1,phase:'probe',reason:null,consecutiveFailures:0,observedAt:at};
  queue.heartbeat(workerHash,worker,health);assert.equal(queue.health(workerHash,worker.hostname).status,'worker_probed');
  assert.equal(queue.ready(workerHash,worker.hostname),false);
  queue.heartbeat(workerHash,worker,{...health,phase:'working'});assert.equal(queue.ready(workerHash,worker.hostname),true);
  at+=45000;queue.heartbeat(workerHash,worker,{...health,phase:'working',observedAt:at});
  at+=45000;assert.equal(queue.health(workerHash,worker.hostname).status,'ready');
});
test('diagnostics reject raw exceptions, paths, arbitrary fields and invalid counters',()=>{
  const health={version:1,phase:'idle',reason:null,consecutiveFailures:0,observedAt:1800000000000};
  assert.deepEqual(normalizeReceiverHealth(health),health);
  for(const value of [{...health,reason:'C:\\Users\\name\\secret'},{...health,token:'secret'},{...health,consecutiveFailures:101},{...health,phase:'paid'}])
    assert.equal(normalizeReceiverHealth(value),null);
});
