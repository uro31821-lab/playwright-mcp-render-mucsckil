import test from 'node:test';
import assert from 'node:assert/strict';
import {fingerprint} from '../host-goal-execution/model.mjs';
import {InMemoryRunStore} from '../host-goal-execution/store.mjs';
import {prepareAssignments,reviewAssignments} from './sag-replies.mjs';

function setup(){
  const scope={ownerScope:'owner',threadId:'thread',taskId:'task',sourceRef:'source'};
  const binding={...scope,revision:10};
  const expected={}, receipts={};
  for(const [actor,operation] of Object.entries({personal:'resolve_supplied_preference_revisions',
      suggestion:'review_supplied_cooperation'})){
    const text='private text '+actor;
    const requestDigest=fingerprint({actor});
    expected[actor]={requestDigest,resultDigest:fingerprint({operation,text})};
    receipts[actor]={binding,requestDigest,reply:{status:'returned_to_model',scope:'active_tool_call',
      origin:'native',basis:'server_calculation',availability:'available',requester:'development',
      requestRef:actor+'-request',replyRef:actor+'-reply',actor,operation,text}};
  }
  const flow={revision:10,status:'review_packet_ready',roles:{lead:'development'},
    review:{development:{verified:[{stepId:'first'}]}},
    feedback:{route:'return_to_lead',policy:{review:[]},verified:['first'],deferred:[]}};
  return {scope,flow,config:{binding,expected},store:new InMemoryRunStore(),receipts,
    readReceipt:id=>receipts[id],readView:()=>({binding:scope,snapshot:{revision:10},route:'current_step'})};
}
test('late delivery reconciles only the outstanding calculation and never repeats the request',async()=>{
  const x=setup(), second=x.receipts.suggestion;
  delete x.receipts.suggestion;
  const initial=await reviewAssignments(x);
  assert.deepEqual(initial.states.map(row=>row.status),['verified','unknown','pending']);
  x.receipts.suggestion=second;
  const done=await reviewAssignments(x);
  assert.equal(done.status,'returned_to_lead');
  assert.equal(done.nativeCalculations,2);
  assert.equal(done.externalPeerWorkVerified,false);
  assert(!JSON.stringify(done).includes('private text'));
  assert.deepEqual(done.states.map(row=>row.attempts),[1,1,1]);
  assert.deepEqual(await reviewAssignments(x),done);
  x.receipts.personal.reply.text='corrected';
  assert.equal((await reviewAssignments(x)).reason,'reply_changed');
});
test('cross-task, wrong operation, duplicate or edited replies cannot satisfy assignment',async()=>{
  for(const mutate of [x=>x.reply.operation='other',x=>x.reply.actor='personal',
    x=>x.requestDigest=fingerprint('bad'),x=>x.reply.replyRef='personal-reply',
    x=>x.binding={...x.binding,taskId:'other'},x=>x.reply.text+='extra']){
    const x=setup();mutate(x.receipts.suggestion);
    assert.equal((await reviewAssignments(x)).status,'awaiting_receipts');
  }
});
test('a stopped or corrected task and held evidence take precedence over saved results',async()=>{
  const x=setup();
  assert.equal((await reviewAssignments({...x,readView:()=>({route:'stopped'})})).reason,'task_changed');
  let reads=0;
  assert.equal((await reviewAssignments({...x,readView:()=>++reads===1?x.readView():{route:'stopped'}})).reason,'task_changed');
  x.flow.revision++;
  assert.equal((await reviewAssignments(x)).reason,'scope_changed');
  x.flow.status='inspect_sources';
  assert.equal((await reviewAssignments(x)).reason,'source_review_first');
});

test('trusted parent checks the original calculation and rejects changed request or result',()=>{
  const x=setup();
  const requests=['personal','suggestion'].map(actor=>({actor,requester:'development',question:'Review',
    purpose:'Current evidence',workInput:{route:{from:'development',to:'personal'}}}));
  const parent=prepareAssignments({scope:x.scope,revision:10,requests,
    resolveSuppliedPreferences:()=>x.receipts.personal.reply,
    reviewSuppliedCooperation:()=>x.receipts.suggestion.reply});
  const packet={structuredContent:x.receipts.personal.reply};
  const receipt=parent.bind(requests[0],packet);
  assert.equal(receipt.requestDigest,fingerprint(requests[0]));
  assert.throws(()=>parent.bind({...requests[0],purpose:'other'},packet));
  packet.structuredContent.text='changed';
  assert.throws(()=>parent.bind(requests[0],packet));
  assert.notEqual(receipt.reply.text,'changed');
});
