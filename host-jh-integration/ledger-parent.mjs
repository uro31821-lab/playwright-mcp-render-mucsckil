/** Authenticated host adapter. Only host code supplies callbacks, private key,
 * file bindings and a reviewed request. Never expose it as a user command. */
import {createPublicKey} from 'node:crypto';
import {basename,dirname,relative,isAbsolute} from 'node:path';
import {realpath,readFile,lstat} from 'node:fs/promises';
import {isDeepStrictEqual} from 'node:util';
import {attestLedgerRead} from './ledger-attestation.mjs';
import {decodeLibraryRead} from '../host-personal-assistant/library-ledger-provider.mjs';
import {applyMealEntry,applyMaintenanceEntry} from '../host-personal-assistant/finance.mjs';

const check = ok => {if(!ok) throw new Error('LEDGER_PARENT_SCOPE_MISMATCH');};
export function createLedgerParent({config,readCurrent,replaceCurrent,signingKey}) {
  const cfg=structuredClone(config);
  const {ledger,mode,boundRequest:req,trusted}=cfg;
  const id=ledger.libraryFileId;
  check(['maintenance','meal'].includes(mode) && typeof readCurrent==='function' &&
    !!id && !!ledger.name && req.mode===mode && ledger.ownerScope===trusted.ownerScope);
  const fetch=()=>readCurrent({read:[{ref_id:id,mode:'full',include_text:true,include_images:false}]});
  let attempted=false;
  if(['persist','reconcile'].includes(req.action)){
    check(trusted.allowLedgerWrite===true && signingKey?.asymmetricKeyType==='ed25519' &&
      createPublicKey(signingKey).equals(createPublicKey(cfg.hostPublicKey)));
  }
  return async function service(operation,args) {
    if(operation==='LEDGER_READ'){check(args.fileId===id);return fetch();}
    if(operation==='LEDGER_ATTEST'){
      check(['persist','reconcile'].includes(req.action) && args.fileId===id);
      return attestLedgerRead(args,await fetch(),cfg,signingKey);
    }
    check(operation==='LEDGER_CAS' && !attempted && req.action==='persist' &&
      args.library_file_id===id && args.expected_current_version===req.expectedStoreVersion);
    attempted=true;
    const file=args.file;
    const root=await realpath(cfg.workspaceDirectory);
    check(isAbsolute(file) && await realpath(file)===file && (await lstat(file)).isFile() &&
      basename(file)===ledger.name && /^personal-ledger-write-[a-zA-Z0-9]+$/.test(relative(root,dirname(file))));
    const before=decodeLibraryRead(await fetch(),{...ledger,mode});
    check(before.complete && before.storeVersion===req.expectedStoreVersion && before.name===ledger.name);
    const mutate=mode==='meal'?applyMealEntry:applyMaintenanceEntry;
    const proposal=mutate(before.state,req.input.entry);
    check(proposal.result.changed && isDeepStrictEqual(proposal.state,JSON.parse(await readFile(file,'utf8'))));
    return replaceCurrent({library_file_id:id,file,expected_current_version:before.storeVersion,
      version_reason:'Verified personal ledger event'});
  };
}
