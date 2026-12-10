import test from 'node:test';
import assert from 'node:assert/strict';
import {z} from 'zod';
import {buildHandoffModel,resolveHandoffSelection,handoffContextBinding,validateHandoffRequest} from './model.mjs';
import {createHandoffRequestSchema,createHandoffModelSchema} from './request-schema.mjs';
import {stationFixture,HANDOFF_FIXTURE_NOW} from './fixtures.mjs';
import {pickleFixture} from './pickle-fixtures.mjs';
import {syntheticSession,syntheticMetadata} from '../fixtures.mjs';
const key='a'.repeat(64),other='b'.repeat(64);
const options=f=>({bindingKey:key,service:f.service,session:syntheticSession,metadata:syntheticMetadata,now:f.now});
const selectionFor=(m,actionId=m.actions[0].id)=>({schema:'jh.a2ui.handoff-selection.v1',taskId:m.taskId,
  sourceRevision:m.sourceRevision,contextBinding:handoffContextBinding(key,m),actionId});

test('Station display and resolver read original records, bind owner and expose no original identity',async()=>{
  const f=stationFixture(),m=await buildHandoffModel(f.request,options(f));
  assert(createHandoffModelSchema(z).safeParse(m).success);assert.equal(m.safety.currentExternalResultVerified,false);
  for(const privateValue of [key,f.job.jobId,f.job.taskDigest,f.job.result.sessionId,f.job.result.actionId,syntheticMetadata['openai/session']])
    assert.equal(JSON.stringify(m).includes(privateValue),false);
  const resolved=await resolveHandoffSelection(f.request,selectionFor(m,'open-user-surface'),options(f));
  assert.equal(resolved.resolution.kind,'station_phone');assert.equal(resolved.externalExecutionAllowed,false);
  assert.equal(resolved.automaticReplayAllowed,false);assert.deepEqual(f.calls.map(c=>c.method),['status','health','status','health']);
  await assert.rejects(resolveHandoffSelection(f.request,selectionFor(m),{...options(f),bindingKey:other}),/SELECTION_BINDING_MISMATCH/);
});
test('fresh read and heartbeat clocks preserve a selection; every real condition change invalidates it',async()=>{
  const f=stationFixture(),m=await buildHandoffModel(f.request,options(f)),selection=selectionFor(m);
  f.health.lastSeenAt+=1000;f.health.phoneControl.observedAt+=1000;f.health.checkoutProfiles.observedAt+=1000;
  const later={...options(f),now:f.now+1000},same=await buildHandoffModel(f.request,later);
  assert.equal(same.sourceRevision,m.sourceRevision);assert.notEqual(same.source.observedAt,m.source.observedAt);
  await resolveHandoffSelection(f.request,selection,later);
  for(const edit of [v=>{v.job.result.summary.amount++;},v=>{v.job.result.summary.selectedOptions[0]='수량 2';},
    v=>{v.health.checkoutProfiles.profiles[0].profileDigest='e'.repeat(64);},v=>{v.job.result.revision++;}]){
    const changed=stationFixture();edit(changed);
    await assert.rejects(resolveHandoffSelection(changed.request,selection,options(changed)),/SELECTION_BINDING_MISMATCH/);
  }
  const changed=stationFixture('changed'),out=await buildHandoffModel(changed.request,options(changed));
  assert.equal(out.safety.requiresNewReview,true);assert.equal(out.actions.length,1);
  await assert.rejects(resolveHandoffSelection(changed.request,selection,options(changed)),/SELECTION_BINDING_MISMATCH/);
});
test('unknown results allow original inspection only and cannot be upgraded by caller flags',async()=>{
  const f=stationFixture('unknown'),m=await buildHandoffModel(f.request,options(f));
  assert.equal(m.safety.requiresResultInspection,true);assert.equal(m.actions.length,1);
  const r=await resolveHandoffSelection(f.request,selectionFor(m),options(f));
  assert.equal(r.resolution.kind,'station_status');assert.equal(r.authorizesExecution,false);
  await assert.rejects(resolveHandoffSelection(f.request,selectionFor(m,'open-user-surface'),options(f)),/ACTION_NOT_FOUND/);
  for(const extra of [{receipt:f.job},{status:'paid'},{paymentConfirmed:true},{pin:'00000000'}])
    await assert.rejects(buildHandoffModel({...f.request,...extra},options(f)),/REQUEST_INVALID/);
});
test('Station retains the original permitted execution clock skew without changing receipt timestamps',async()=>{
  const f=stationFixture();f.job.result.execution.finishedAt=f.now+30000;
  const m=await buildHandoffModel(f.request,options(f));
  assert.equal(m.source.recordedAt,new Date(f.now+30000).toISOString());
  f.job.result.execution.finishedAt++;
  await assert.rejects(buildHandoffModel(f.request,options(f)),/INVALID_SOURCE/);
});
test('Pickle retains exact original reports, explicit snapshot limits and condition identity',async()=>{
  for(const producer of ['support_follow','refund_trace']){
    const request=pickleFixture(producer),opts={bindingKey:key,now:HANDOFF_FIXTURE_NOW},before=JSON.stringify(request);
    const m=await buildHandoffModel(request,opts),selection=selectionFor(m);
    assert.equal(m.records.find(r=>r.id==='report-original').detail,request.report.detail);
    assert.equal(m.source.kind,'supplied_report');assert.equal(m.safety.currentExternalResultVerified,false);
    const r=await resolveHandoffSelection(request,selection,opts);assert.equal(r.resolution.producer,producer);
    assert.equal(r.resolution.sourceRef,request.source.ref);assert.equal(r.authorizesExecution,false);
    assert.equal(JSON.stringify(request),before);
    request.source.observedAt='2026-12-10T07:59:00.000Z';
    assert.equal((await buildHandoffModel(request,opts)).sourceRevision,m.sourceRevision);
    request.source.conditionRevision++;
    await assert.rejects(resolveHandoffSelection(request,selection,opts),/SELECTION_BINDING_MISMATCH/);
  }
});
test('strict bounded JSON rejects executable accessors, unsafe links and fabricated authority',async()=>{
  let invoked=false;const bad={};Object.defineProperty(bad,'domain',{enumerable:true,get(){invoked=true;return 'pickle';}});
  assert.throws(()=>validateHandoffRequest(bad),/INVALID_JSON/);assert.equal(invoked,false);
  const cycle={domain:'station'};cycle.loop=cycle;assert.throws(()=>validateHandoffRequest(cycle),/INVALID_JSON/);
  for(const ref of ['javascript:alert(1)','https://example.invalid/?pin=1234','https://user:secret@example.invalid/']){
    const q=pickleFixture();q.source.ref=ref;await assert.rejects(buildHandoffModel(q,{bindingKey:key,now:HANDOFF_FIXTURE_NOW}),/SOURCE_INVALID/);
  }
  const q=pickleFixture();q.report.authorizesExecution=true;assert.equal(createHandoffRequestSchema(z).safeParse(q).success,false);
  q.report.authorizesExecution=false;q.report.detail='x'.repeat(65537);assert.throws(()=>validateHandoffRequest(q),/DATA_LIMIT/);
  await assert.rejects(buildHandoffModel(pickleFixture(),{bindingKey:'caller-selected',now:HANDOFF_FIXTURE_NOW}),/AUTHENTICATED_BINDING_REQUIRED/);
});
