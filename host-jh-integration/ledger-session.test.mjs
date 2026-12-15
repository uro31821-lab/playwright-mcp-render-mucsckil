import {test} from 'node:test';
import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
import {readFile} from 'node:fs/promises';
import {runLedgerSession} from './ledger-session.mjs';

function fixture() {
  const ledger={libraryFileId:'one',name:'meal.json',ownerScope:'test',providerId:'library',ledgerId:'test-meal'};
  const entry={eventId:'test-one',sourceRef:'test:first',entryId:'row',expectedRevision:0,operation:'record',
    cycleId:'first',date:'2026-12-04',mealAmount:10000,coffeeAmount:4000};
  const config={mode:'meal',workspaceDirectory:tmpdir(),guardFileId:'two',ledger,participants:4,
    trusted:{ownerScope:'test',taskId:'test-ledger',threadRef:'test',ledgerBindings:{meal:ledger},
      allowLedgerWrite:true,sourceScope:{mode:'current_only',sourceRefs:[entry.sourceRef]}},
    boundRequest:{mode:'meal',action:'persist',input:{entry},expectedStoreVersion:0}};
  let state={schema:'jh.personal.meals.v1',revision:0,events:[],entries:[],cycles:[],currentCycleId:null};
  const snapshot={fileId:'two',version:0,state:{schema:'jh.ledger.guard.v1',ownerScope:'test',generation:0,
    document:{schemaVersion:1,updatedAt:new Date(0).toISOString(),records:{}}}};
  const log=[];
  const opts={config,guardStore:{
    read:async()=>structuredClone(snapshot),
    replace:async a=>{
      assert.equal(a.expectedVersion,snapshot.version);
      snapshot.state=structuredClone(a.state);
      log.push(Object.values(a.state.document.records)[0].state);
      return {version:++snapshot.version,fileId:a.fileId};
    }},
    readCurrent:async()=>({results:[{library_file_id:'one',name:ledger.name,version_id:String(state.revision),
      has_more:false,content:[JSON.stringify(state)]}]}),
    replaceCurrent:async a=>{
      log.push('write');
      assert.equal(state.revision,a.expected_current_version);
      state=JSON.parse(await readFile(a.file,'utf8'));
      return {status:'succeeded',library_file_id:'one',current_version_number:state.revision};
    }};
  return {opts,snapshot,log};
}
test('new sessions reuse one dispatch and one confirmed receipt',async()=>{
  const {opts,log}=fixture();
  assert.equal((await runLedgerSession(opts)).status,'saved');
  assert.equal((await runLedgerSession(opts)).status,'already_saved');
  assert.deepEqual(log,['DISPATCHING','write','EFFECT_CONFIRMED']);
});
test('unconfirmed barrier blocks ledger replacement',async()=>{
  const {opts,log}=fixture();
  opts.guardStore.replace=async()=>({fileId:'two',version:1});
  await assert.rejects(runLedgerSession(opts),/GUARD_UNVERIFIED/);
  assert.deepEqual(log,[]);
});
test('pinned scope, version and schema are mandatory',async()=>{
  for(const patch of [{generation:2},{schema:'other'},{ownerScope:'other'},{document:null}]){
    const {opts,snapshot,log}=fixture();
    Object.assign(snapshot.state,patch);
    await assert.rejects(runLedgerSession(opts),/GUARD_UNVERIFIED/);
    assert.deepEqual(log,[]);
  }
});
test('preview cannot update either remote file',async()=>{
  const {opts,log}=fixture();
  opts.config.boundRequest.action='preview';
  assert.equal((await runLedgerSession(opts)).status,'proposed');
  assert.deepEqual(log,[]);
});
import {sessionConfig} from './ledger-session.mjs';
test('a conversation cannot grant write access through an entry or change its source',()=>{
  const {opts}=fixture();
  const meal={...opts.config.ledger,ownerScope:'personal-jh'};
  const bindings={meal,maintenance:{...meal,libraryFileId:'three'},guardFileId:'two'};
  const context={mode:'meal',action:'persist',entry:opts.config.boundRequest.input.entry,
    sourceRef:'test:first',threadRef:'chat',taskId:'first',workspaceDirectory:tmpdir(),expectedStoreVersion:0};
  assert.throws(()=>sessionConfig(bindings,context));
  assert.throws(()=>sessionConfig(bindings,{...context,allowLedgerWrite:true,sourceRef:'other'}));
  const c=sessionConfig(bindings,{...context,allowLedgerWrite:true,action:'preview'});
  assert.equal(c.trusted.allowLedgerWrite,false);
  context.entry.mealAmount=0;
  assert.equal(c.boundRequest.input.entry.mealAmount,10000);
});
