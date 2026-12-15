/** Trusted parent only. A fresh local directory is a cache, never the authority.
 * Publish the DISPATCHING barrier before replacing the ledger. A lost reply
 * leaves the barrier in place for readback, never a second automatic dispatch.
 */
import {generateKeyPairSync} from 'node:crypto';
import {readFile,writeFile,mkdtemp,rm} from 'node:fs/promises';
import {join,isAbsolute} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {createLedgerParent} from './ledger-parent.mjs';
import {runLedger} from './ledger-cli.mjs';
import {FileDurableExecutionStore} from '../jh-server/owner-setup/deployment/jh-result-verification/file-durable-execution-store.mjs';

function check(ok) {
  if(!ok) throw Object.assign(new Error('LEDGER_GUARD_UNVERIFIED'),{code:'LEDGER_GUARD_UNVERIFIED'});
}
function validate(snapshot,id,owner) {
  const state=snapshot?.state;
  const doc=state?.document;
  check(snapshot?.fileId===id && Number.isSafeInteger(snapshot.version) && snapshot.version>=0 &&
    state?.schema==='jh.ledger.guard.v1' && state.ownerScope===owner && state.generation===snapshot.version &&
    doc?.schemaVersion===1 && doc.records && typeof doc.records==='object' && !Array.isArray(doc.records));
  for(const [k,r] of Object.entries(doc.records)) check(/^[0-9a-f]{64}$/.test(k) &&
    r?.dedupeKey===k && r.scope?.startsWith('personal-ledger:') && r.intentId?.startsWith('event:') &&
    typeof r.state==='string' && Number.isSafeInteger(r.revision));
  return snapshot;
}
export async function runLedgerSession({config,guardStore,readCurrent,replaceCurrent}) {
  const cfg=structuredClone(config);
  const {guardFileId:id,ledger,trusted,boundRequest:req,workspaceDirectory:root}=cfg;
  const owner=trusted?.ownerScope;
  check(typeof id==='string' && id.length>0 && id!==ledger.libraryFileId && !!owner &&
    ledger.ownerScope===owner && isAbsolute(root) && ['persist','preview','reconcile'].includes(req.action) &&
    isDeepStrictEqual(ledger,trusted.ledgerBindings?.[cfg.mode]) &&
    (req.action==='preview' || trusted.allowLedgerWrite===true));
  const read=async()=>validate(await guardStore.read({fileId:id}),id,owner);
  let before=await read();
  const dir=await mkdtemp(join(root,'ledger-session-'));
  try {
    cfg.guardDirectory=dir;
    const cache=new FileDurableExecutionStore({directory:dir});
    await writeFile(cache.filePath,JSON.stringify(before.state.document),{flag:'wx',mode:0o600});
    await cache.init();
    if(req.action==='reconcile') await cache.recoverInterrupted({force:false});
    const {privateKey,publicKey}=generateKeyPairSync('ed25519');
    cfg.hostPublicKey=publicKey.export({format:'pem',type:'spki'});
    let uncertain=false;
    async function publish(barrier) {
      const document=JSON.parse(await readFile(cache.filePath,'utf8'));
      const old=before.state.document.records;
      for(const key of Object.keys(old)) check(Object.hasOwn(document.records,key));
      if(barrier) check(Object.entries(document.records).some(([k,r])=>
        r.state==='DISPATCHING' && old[k]?.state!=='DISPATCHING'));
      if(isDeepStrictEqual(document.records,old)) return;
      const state={...before.state,generation:before.version+1,document};
      uncertain=true;
      const receipt=await guardStore.replace({fileId:id,expectedVersion:before.version,state,reason:'Ledger execution checkpoint'});
      const current=await read();
      check(receipt.fileId===id && receipt.version===state.generation && isDeepStrictEqual(current.state,state));
      before=current;
      uncertain=false;
    }
    const call=createLedgerParent({config:cfg,signingKey:privateKey,readCurrent,replaceCurrent:async args=>{
      check(req.action==='persist' && typeof replaceCurrent==='function');
      await publish(true);
      return replaceCurrent(args);
    }});
    const result=await runLedger({call},cfg,req);
    check(!uncertain);
    if(req.action!=='preview') await publish(false);
    return {...result,guardVersion:before.version};
  } finally {
    await rm(dir,{recursive:true,force:true});
  }
}

// An authenticated caller constructs the configuration from a current event
// and the installed private bindings, never from arbitrary chat JSON.
export function sessionConfig(bindings, context) {
  const {mode,action,entry,expectedStoreVersion,taskId,threadRef,workspaceDirectory,sourceRef,allowLedgerWrite}=context;
  check(['meal','maintenance'].includes(mode) && ['preview','persist','reconcile'].includes(action) &&
    !!entry && typeof sourceRef==='string' && !!sourceRef && sourceRef===entry.sourceRef &&
    Number.isSafeInteger(expectedStoreVersion) && expectedStoreVersion>=0 && !!threadRef && !!taskId &&
    (action==='preview'||allowLedgerWrite===true));
  const ledger=bindings[mode];
  check(ledger?.ownerScope==='personal-jh' && ledger.libraryFileId!==bindings.guardFileId &&
    bindings.meal.libraryFileId!==bindings.maintenance.libraryFileId);
  return structuredClone({ledger,mode,participants:bindings.participants,workspaceDirectory,
    guardFileId:bindings.guardFileId,boundRequest:{mode,action,input:{entry},expectedStoreVersion},
    trusted:{ownerScope:ledger.ownerScope,threadRef,taskId,ledgerBindings:{[mode]:ledger},
      allowLedgerWrite:action!=='preview',sourceScope:{mode:'current_only',sourceRefs:[sourceRef]}}});
}
