import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {deviceTrace,stationTrace,pendingSources} from './source-flow.mjs';
const db=new DatabaseSync(':memory:');
const now=Date.now(),query=events=>pendingSources({events},now,db,'owner');
for(const group of ['06','07','08','09','11'])test('same case only '+group,()=>{
 const event=(side,value,scope='1')=>({operation:'jh_src_'+group+'_'+scope.repeat(64),taskId:'host-task-1',engine:'jh-agent',domain:'orchestration',source:'host_verified',outcome:'observed',timestamp:new Date(now).toISOString(),evidenceRefs:['source:'+side+'_'+'2'.repeat(64),'sha256:'+value.repeat(64)]});
 const a=event('a','3'),b=event('b','4'),flow=(...events)=>query(events).counts[group];
 assert.equal(flow(b).onlyB,1);
 assert.equal(flow(a,b,a).both,1);
 assert.equal(flow(a,b,event('b','5')).conflict,1);
 assert.equal(flow(a,event('b','3')).conflict,1);
 assert.equal(flow(a,event('b','4','9')).both,0);
 assert.equal(flow(a,{...b,timestamp:'bad'}).onlyA,1);
 assert.equal(flow(a,{...b,source:'unverified'}).both,0);
});
test('only owner reviews, no scheduled run inference',()=>{
 db.exec("CREATE TABLE explore_review_v1(owner,at)");
 db.prepare('INSERT INTO explore_review_v1 VALUES (?,?),(?,?)').run('owner',now,'other',now);
 assert.equal(query([]).reviews,1);assert.equal(query([]).counts['06'].both,0);
});
test('same scoped device key, distinct nonauthorizing traces',()=>{
 const r={domain:'camera',sourceRevision:'r',optionId:'a',taskId:'t',nativeArguments:{device_id:'private'},status:'selection_checked_against_supplied_snapshot',authorizesExecution:false,automaticReplayAllowed:false};
 const m={source:{taskId:'t'},domain:'camera',sourceRevision:'r',selectedOptionId:'a',observation:{state:'applied',source:'host_jobs',requestBinding:'hash',optionId:'a',observedAt:'now'}};
 const get=(x,o='owner')=>deviceTrace(o,x)['jh/source400'];
 assert.equal(get(r).key,get(m).key);assert.notEqual(get(m,'other').key,get(r).key);
 assert.equal(get({...m,selectedOptionId:'b'}),undefined);assert.equal(get(r).grantsApproval,false);
 assert(!JSON.stringify(get(r)).includes('private'));
});
test('station hash binds result and job, never claims phone receipt',()=>{
 const x={jobId:'j',taskDigest:'d',result:{pages:[{capturedAt:1,text:'private'}]}};
 assert.notDeepEqual(stationTrace(x),stationTrace({...x,jobId:'k'}));
 assert(!JSON.stringify(stationTrace(x)).includes('private'));assert(stationTrace(x).receiptRequired);
});
