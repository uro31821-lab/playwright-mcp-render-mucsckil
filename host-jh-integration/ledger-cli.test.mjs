import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {checkHostProof,signingBytes,runLedger} from './ledger-cli.mjs';
import {createLedgerParent} from './ledger-parent.mjs';
const ledger={name:'test.json',libraryFileId:'fixture',ownerScope:'test',providerId:'p',ledgerId:'l'};
const cfg={mode:'meal',participants:4,ledger,trusted:{ownerScope:'test',ledgerBindings:{meal:ledger}},
  boundRequest:{mode:'meal',action:'summary'}};
test('summary cannot write or redirect a read to the other ledger',async()=>{
 const calls=[];
 const service=createLedgerParent({config:cfg,readCurrent:args=>{
  calls.push(args.read[0].ref_id);
  return {results:[{library_file_id:'fixture',name:'test.json',version_id:'0',has_more:false,
   content:[JSON.stringify({schema:'jh.personal.meals.v1',entries:[],events:[],revision:0,cycles:[],currentCycleId:null})]}]};
 }});
 await assert.rejects(service('LEDGER_CAS',{}));
 await assert.rejects(service('LEDGER_READ',{fileId:'other'}));
 await assert.rejects(runLedger({call:service},cfg,{mode:'maintenance',action:'summary'}));
 assert.equal((await runLedger({call:service},cfg,cfg.boundRequest)).summary.total,null);
 assert.deepEqual(calls,['fixture']);
});
test('proof is tied to the exact readback, key and nonce',()=>{
 const {publicKey,privateKey}=generateKeyPairSync('ed25519');
 const packet={draft:{facts:{value:1}},nonce:'first'};
 const signature=sign(null,signingBytes(packet),privateKey).toString('base64');
 assert.equal(checkHostProof(packet,signature,publicKey).signatureVerified,true);
 assert.throws(()=>checkHostProof({...packet,nonce:'second'},signature,publicKey));
 assert.throws(()=>checkHostProof(packet,signature,generateKeyPairSync('ed25519').publicKey));
 packet.draft.facts.value++;
 assert.throws(()=>checkHostProof(packet,signature,publicKey));
});
