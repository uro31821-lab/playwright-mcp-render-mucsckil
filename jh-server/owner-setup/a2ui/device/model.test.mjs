import test from 'node:test';
import assert from 'node:assert/strict';
import {z} from 'zod';
import {compileSettings} from './vendor/camera/compile-settings.mjs';
import {normalizeAudioCommand} from '../../ebiseo-audio-v05/audio-contract.mjs';
import {buildDeviceModel,deviceContextBinding,resolveDeviceSelection,validateDeviceRequest} from './model.mjs';
import {createDeviceRequestSchema} from './request-schema.mjs';
import {deviceFixture,syntheticDeviceObservation} from './fixtures.mjs';
const key='d'.repeat(64),now=Date.parse('2026-12-10T01:01:06Z');
const model=r=>buildDeviceModel(r,{bindingKey:key,now});
const selection=(m,optionId='option-a')=>({schema:'jh.a2ui.device-selection.v1',taskId:m.taskId,
  sourceRevision:m.sourceRevision,contextBinding:deviceContextBinding(key,m),optionId});

test('choices resolve to the existing canonical camera/EQ contracts without a command or device call',()=>{
  for(const domain of ['camera','audio']) {
    const request=deviceFixture(domain),before=structuredClone(request),m=model(request);
    assert.equal(m.selectedOptionId,null);assert.equal(m.observation.state,'not_requested');
    const resolved=resolveDeviceSelection(request,selection(m),{bindingKey:key});
    assert.equal(resolved.authorizesExecution,false);assert.equal(resolved.requiresCurrentCommand,true);
    assert.equal(resolved.nextAction,'existing_authorized_flow');
    assert.equal(Object.hasOwn(resolved.nativeArguments,'command_id'),false);
    if(domain==='camera') assert.equal(resolved.nativeArguments.request_text,compileSettings(request.options[0].settings).request_text);
    else assert.deepEqual(resolved.nativeArguments.command,normalizeAudioCommand(request.options[0].command));
    for(const value of [request.target.deviceId,request.taskDigest])assert.equal(JSON.stringify(m).includes(value),false);
    assert.deepEqual(request,before);
  }
});

test('changing device, original settings, task or authenticated chat invalidates the selection',()=>{
  const request=deviceFixture(),s=selection(model(request));
  const mutations=[r=>r.target.deviceId='another-phone',r=>r.taskDigest='c'.repeat(64),
    r=>r.source.threadId='another-thread',r=>r.source.ref+='/changed',
    r=>r.options[0].settings.effects=['COOL_TONE'],r=>r.options[0].label='changed original'];
  for(const change of mutations){const r=structuredClone(request);change(r);
    assert.throws(()=>resolveDeviceSelection(r,s,{bindingKey:key}),/A2UI_DEVICE_SELECTION_BINDING_MISMATCH/);}
  assert.throws(()=>resolveDeviceSelection(request,s,{bindingKey:'f'.repeat(64)}),/SELECTION_BINDING_MISMATCH/);
});

test('response updates keep selection identity and existing execution requires result inspection',()=>{
  const request=deviceFixture(),first=model(request),s=selection(first);
  request.source.observedAt='2026-12-10T10:02:00+09:00';
  request.execution={commandId:'a'.repeat(32),optionId:'option-a'};
  let query;
  const next=buildDeviceModel(request,{bindingKey:key,now,readObservation:q=>{query=q;return syntheticDeviceObservation('applied');}});
  assert.equal(next.taskId,first.taskId);assert.equal(next.sourceRevision,first.sourceRevision);
  assert.equal(next.observation.state,'applied');assert.equal(query.ownerDigest,key);
  assert.equal(query.commandId,request.execution.commandId);assert.equal(query.taskDigest,request.taskDigest);
  assert.equal(query.deviceId,request.target.deviceId);
  const resolved=resolveDeviceSelection(request,s,{bindingKey:key});
  assert.equal(resolved.nextAction,'inspect_existing_result');assert.equal(resolved.automaticReplayAllowed,false);
});

test('caller receipt flags are not a schema surface and absent host evidence never becomes applied',()=>{
  const r=deviceFixture('audio');r.execution={commandId:'a'.repeat(32),optionId:'option-a'};
  assert.equal(model(r).observation.state,'unknown');
  for(const key of ['observation','receipt','verifiedByHost','engineConfirmed','nativeReadback']) {
    const forged={...r,[key]:{state:'applied',verified:true}};
    assert.equal(createDeviceRequestSchema(z).safeParse(forged).success,false);
    assert.throws(()=>validateDeviceRequest(forged),/REQUEST_INVALID/);
  }
  for(const change of [x=>x.source='none',x=>x.requestBinding=null,x=>x.observedAt=null,
    x=>x.observedAt='2026-12-10T00:59:00Z',x=>x.optionId='option-b']) {
    const o=syntheticDeviceObservation('applied');change(o);
    assert.throws(()=>buildDeviceModel(r,{bindingKey:key,now,readObservation:()=>o}),/HOST_OBSERVATION_INVALID/);
  }
});

test('unsupported native commands, contradictory color plans and malformed sources are rejected',()=>{
  const bad=[];
  let r=deviceFixture();r.options[0].settings.effects=['WARM_TONE','COOL_TONE'];bad.push(r);
  r=deviceFixture();r.options[0].settings.effects=['NATURAL','GENTLE'];bad.push(r);
  r=deviceFixture('audio');r.options[0].command={action:'start',launch:true};bad.push(r);
  r=deviceFixture('audio');r.options[0].command={action:'query_status'};bad.push(r);
  r=deviceFixture();r.options[1].id=r.options[0].id;bad.push(r);
  r=deviceFixture();r.source.recordedAt='2026-02-30T10:00:00Z';bad.push(r);
  r=deviceFixture();r.source.ref='https://example.invalid/path?access_token=private';bad.push(r);
  r=deviceFixture();r.execution={commandId:'A'.repeat(32),optionId:'option-a'};bad.push(r);
  r=deviceFixture();r.execution={commandId:'a'.repeat(32),optionId:'option-a'};r.selectedOptionId='option-b';bad.push(r);
  for(const input of bad)assert.throws(()=>model(input),/A2UI_DEVICE_/);
  const accessor=deviceFixture();Object.defineProperty(accessor.source,'label',{enumerable:true,get(){throw Error('MUST_NOT_READ');}});
  assert.throws(()=>model(accessor),/A2UI_DEVICE_INVALID_JSON/);
});
