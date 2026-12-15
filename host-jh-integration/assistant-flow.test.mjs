import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {taskDialogue,narrowPreferences,reconcile} from './assistant-flow.mjs';
import {reviewPhoto,reviewPickle} from './assistant-receipts.mjs';
import {pickleFixture} from '../jh-server/owner-setup/a2ui/handoff/pickle-fixtures.mjs';
const input={ownerScope:'personal-jh',scope:{topic:'development'},threadId:'thread',taskId:'task',
 at:'2026-12-15T00:00:00.000Z',invocation:{sourceRef:'source:test',basis:'direct',intent:'assist'}};
const binding={ownerScope:input.ownerScope,threadId:input.threadId,taskId:input.taskId,sourceRef:'source:test'};
test('task-only corrections override earlier instructions without persistence',{skip:!process.env.JH_BASE_SKILLS},async()=>{
 const api=await import(process.env.JH_BASE_SKILLS+'/jh-ebiseo-assist/scripts/installed-runtime.mjs');
 const settings={binding,revision:2,instructions:[{key:'pace',value:'continuous',signal:'confirmed'},
  {key:'pace',value:'single',signal:'corrected'}]};
 await assert.rejects(taskDialogue(api,settings,input,binding,3));
 await assert.rejects(taskDialogue(api,settings,input,{...binding,taskId:'other'},2));
 const dialogue=await taskDialogue(api,settings,input,binding,2);
 const context=await api.contextInstalled({dialogue,personal:null,decision:null},input);
 const p=narrowPreferences(context,input);
 assert.deepEqual(p.applied,['pace']);assert.equal(p.pace,'single');
 assert.deepEqual(narrowPreferences(context,{...input,threadId:'other'}).applied,[]);
 settings.instructions.push({key:'pace',value:'continuous',signal:'uncertain'});
 const d=await taskDialogue(api,settings,input,binding,2);
 assert.deepEqual(narrowPreferences(await api.contextInstalled({dialogue:d,personal:null,decision:null},input),input).review,['pace']);
});
test('missing, repeated and out-of-scope replies do not count as verified',()=>{
 const v={recentSteps:['a','b','c'].map(id=>({id}))},packet={held:[]},p={review:[]};
 const d={review:['b','a'].map(stepId=>({stepId,reason:'unavailable'})),verified:[]};
 const r=reconcile(v,packet,d,p);
 assert.equal(r.route,'inspect_sources');assert.equal(r.diagnostics[0].repeated,true);
 assert.equal(r.lessonPromoted,false);assert.equal(r.outcomes[2].kind,'missing_reply');
 for(const stepId of ['a','unknown'])assert.throws(()=>reconcile(v,packet,{...d,verified:[{stepId}]},p));
 assert.equal(reconcile(v,packet,{verified:[{stepId:'a'}],review:[]},p,v.recentSteps.slice(1).map(({id})=>({stepId:id}))).route,'return_to_lead');
});
test('saved bytes require independent same-device response and stable scope',async()=>{
 const b={...binding,conditionRevision:0,commandId:'a'.repeat(32),deviceId:'one',taskDigest:'b'.repeat(64)};
 const bytes=Buffer.from('test-only');
 const capture={binding:b,status:'saved',receiptId:'one',fileId:'file',bytes:bytes.length,
   sha256:createHash('sha256').update(bytes).digest('hex')};
 const device={...capture,kind:'independent_readback',receiptId:'two'};
 const args={binding:b,readBinding:()=>b,readCapture:()=>capture,readDevice:()=>device,readSaved:()=>({id:'file',bytes})};
 assert.equal((await reviewPhoto(args)).status,'saved_bytes_match');
 for(const change of [{readBinding:()=>binding},{readCapture:()=>({...capture,status:'settings'})},
  {readDevice:()=>capture},{readDevice:()=>({...device,binding:{...b,deviceId:'two'}})},
  {readSaved:()=>({id:'file',bytes:Buffer.from('test-ONLY')})},{readSaved:()=>{throw Error()}}])
  assert.equal((await reviewPhoto({...args,...change})).status,'inspect_original');
});
for(const producer of ['support_follow','refund_trace'])test('stable original handoff '+producer,async t=>{
 let projector;
 try{projector=await import('../jh-server/owner-setup/a2ui/handoff/pickle-projection.mjs');}
 catch(e){if(e.code==='ERR_MODULE_NOT_FOUND'&&e.message.includes("'zod'"))return t.skip('owner dependencies absent');throw e;}
 const original=pickleFixture(producer),s=original.source;
 const b={ownerScope:s.ownerScope,threadId:s.threadId,taskId:s.taskId,sourceRef:s.ref,conditionRevision:s.conditionRevision};
 const args={binding:b,readBinding:()=>b,readOriginal:()=>original,...projector};
 const r=await reviewPickle(args);assert.equal(r.status,'supplied_report');assert.deepEqual(r.request,original);
 assert.equal((await reviewPickle({...args,binding:{...b,threadId:'other'}})).status,'inspect_original');
 let n=0;
 assert.equal((await reviewPickle({...args,readOriginal:()=>n++?null:original})).status,'inspect_original');
});
