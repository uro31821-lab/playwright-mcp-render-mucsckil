import test from 'node:test';
import assert from 'node:assert/strict';
import {linkSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {openReceiverHealth,receiverHeartbeat,HEARTBEAT_INTERVAL_MS} from './receiver-health.mjs';
import {normalizeReceiverHealth} from '../station-web/health.mjs';

function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'jh-receiver-health-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  let now=1900000000000;
  const health=openReceiverHealth(dir,{clock:()=>now});
  const settings={worker:{workerId:randomUUID(),hostname:'HOSPITAL-PC',adapter:'playwright-public-web-v1'}};
  const saved=()=>JSON.parse(readFileSync(join(dir,'receiver-health.local'),'utf8'));
  return {dir,health,settings,saved,clock:()=>now,tick:()=>now+=1000};
}

test('durable diagnosis contains only bounded enums and retains the latest error after reconnect and restart',t=>{
  const f=fixture(t),secret='token=PRIVATE https://private.example/query?q=PRIVATE';
  f.health.update('working');f.tick();f.health.heartbeatFailed(Error(secret),1000);
  assert.equal(f.health.snapshot().reason,'verification_incomplete');
  assert.equal(f.health.snapshot().consecutiveFailures,100);
  assert.equal(f.saved().phase,'backoff');
  f.tick();f.health.heartbeatSucceeded();
  assert.equal(f.saved().phase,'working');
  assert.equal(f.saved().lastHeartbeatAt,f.clock());
  assert.equal(f.saved().lastError.reason,'verification_incomplete');
  f.health.update('idle');
  const reopened=openReceiverHealth(f.dir,{clock:f.clock});
  assert.equal(reopened.snapshot().phase,'starting');
  assert.equal(f.saved().lastError.reason,'verification_incomplete');
  assert.deepEqual(Object.keys(f.saved()).sort(),['version','phase','reason','consecutiveFailures','observedAt','lastHeartbeatAt','lastError'].sort());
  assert.equal(JSON.stringify(f.saved()).includes('PRIVATE'),false);
  assert.deepEqual(readdirSync(f.dir),['receiver-health.local']);
});

test('a permanent failure cannot be cleared by a racing success or ordinary shutdown',t=>{
  const f=fixture(t);
  f.health.failed(Error('receipt_evidence_unverified'));
  f.health.heartbeatSucceeded();f.health.update('idle');f.health.stopped();
  assert.equal(f.saved().phase,'paused');
  assert.equal(f.saved().reason,'receipt_evidence_unverified');
});

test('diagnosis rejects shared files and cannot change the other linked file',t=>{
  const f=fixture(t),linked=join(f.dir,'other.local'),bytes=readFileSync(join(f.dir,'receiver-health.local'));
  linkSync(join(f.dir,'receiver-health.local'),linked);
  assert.throws(()=>f.health.update('working'),/receiver_health_unavailable/);
  assert.deepEqual(readFileSync(linked),bytes);
  assert.throws(()=>openReceiverHealth(f.dir),/receiver_health_unavailable/);
});

test('untrusted previous diagnosis cannot preserve arbitrary fields or exception details',t=>{
  const f=fixture(t),file=join(f.dir,'receiver-health.local');
  writeFileSync(file,JSON.stringify({phase:'PRIVATE',lastHeartbeatAt:'PRIVATE',lastError:{reason:'PRIVATE',observedAt:1},token:'PRIVATE'}),{mode:0o600});
  openReceiverHealth(f.dir,{clock:f.clock});
  assert.equal(f.saved().phase,'starting');assert.equal(f.saved().lastError,null);
  assert.equal(JSON.stringify(f.saved()).includes('PRIVATE'),false);
});

test('transient heartbeat failures have bounded backoff, one request at a time, and reconnect without raw errors',async t=>{
  const f=fixture(t),waits=[],sent=[],reports=[];let attempts=0,active=0;
  await receiverHeartbeat({...f,maxBeats:7,delay:async ms=>waits.push(ms),report:value=>reports.push(value),post:async body=>{
    assert.equal(active++,0);sent.push(body);
    try{if(++attempts<6)throw Error('network token=PRIVATE');return {status:'ready',worker:f.settings.worker};}
    finally{active--;}
  }});
  assert.deepEqual(waits,[5000,10000,20000,30000,30000,HEARTBEAT_INTERVAL_MS]);
  assert.equal(attempts,7);assert.equal(f.saved().lastHeartbeatAt,f.clock());
  assert.equal(f.saved().lastError.reason,'verification_incomplete');
  for(const value of sent)assert.deepEqual(normalizeReceiverHealth(value.health),value.health);
  assert.equal(JSON.stringify([...sent,...reports]).includes('PRIVATE'),false);
});

test('authentication and identity rejections pause immediately, without heartbeat retry',async t=>{
  for(const reason of ['server_unauthorized','invalid_worker_identity','worker_not_registered']) {
    const f=fixture(t);let requests=0;
    await assert.rejects(receiverHeartbeat({...f,maxBeats:4,delay:async()=>assert.fail('permanent errors must not retry'),post:async()=>{
      requests++;
      if(reason==='server_unauthorized')throw Error(reason);
      if(reason==='worker_not_registered')return {status:reason};
      return {status:'ready',worker:{...f.settings.worker,hostname:'OTHER-PC'}};
    }}),new RegExp(reason));
    assert.equal(requests,1);assert.equal(f.saved().phase,'paused');assert.equal(f.saved().reason,reason);
  }
});
