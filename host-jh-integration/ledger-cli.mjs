/** Trusted parent supplies only the pinned ledger, original guard and readback
 * verifier key. The conversation cannot nominate a file or attest a write. */
import { readFile, lstat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verify, createPublicKey, randomUUID } from 'node:crypto';
import { createRpc } from './chatgpt-task-cli.mjs';
import { createLibraryLedgerProvider, decodeLibraryRead, LIBRARY_LEDGER_PROVIDER_CONTRACT } from '../host-personal-assistant/library-ledger-provider.mjs';
import { executePersonalEffects } from '../host-personal-assistant/host-effects.mjs';
import { summarizeMealLedger, summarizeMaintenanceLedger } from '../host-personal-assistant/finance.mjs';
import { FileDurableExecutionStore } from '../jh-server/owner-setup/deployment/jh-result-verification/file-durable-execution-store.mjs';
import { ResultVerificationDuplicateGuard } from '../jh-server/owner-setup/deployment/jh-result-verification/result-verification-duplicate-guard.mjs';
import { stableStringify } from '../jh-server/owner-setup/deployment/jh-result-verification/canonical-command.mjs';

const requireThat = (ok, code) => { if (!ok) throw Object.assign(new Error(code), {code}); };
const methods = LIBRARY_LEDGER_PROVIDER_CONTRACT.connectorMethods;
export const signingBytes = packet => Buffer.from(stableStringify(packet,{ignoreVolatileKeys:false}));
export function checkHostProof(packet, signature, key) {
  requireThat(key.asymmetricKeyType === 'ed25519' && typeof signature === 'string' &&
    verify(null, signingBytes(packet), key, Buffer.from(signature,'base64')), 'ATTESTATION_INVALID');
  return {...packet.draft, verified:true, signatureVerified:true};
}

export async function runLedger(rpc, cfg, request) {
  const {trusted, mode, guardDirectory, workspaceDirectory, ledger} = cfg;
  requireThat(['meal','maintenance'].includes(mode) && request.mode === mode &&
    ledger?.ownerScope === trusted?.ownerScope && ledger?.libraryFileId && ledger?.name &&
    ledger?.ledgerId === trusted?.ledgerBindings?.[mode]?.ledgerId &&
    ledger?.providerId === trusted?.ledgerBindings?.[mode]?.providerId, 'LEDGER_SCOPE_REQUIRED');
  const read = async () => rpc.call('LEDGER_READ',{fileId:ledger.libraryFileId});
  if (request.action === 'summary') {
    const snapshot = decodeLibraryRead(await read(),{...ledger,mode});
    requireThat(snapshot.complete,'FULL_LEDGER_REQUIRED');
    const summary = mode === 'meal' ? summarizeMealLedger(snapshot.state,{participants:cfg.participants})
      : summarizeMaintenanceLedger(snapshot.state);
    return {status:'summary',readOnly:true,storeVersion:snapshot.storeVersion,revision:snapshot.state.revision,summary};
  }
  requireThat(['preview','persist','reconcile'].includes(request.action) &&
    trusted.sourceScope?.mode === 'current_only' && trusted.sourceScope.sourceRefs.length === 1 &&
    trusted.sourceScope.sourceRefs[0] === request.input?.entry?.sourceRef, 'PINNED_SOURCE_REQUIRED');
  requireThat(isAbsolute(guardDirectory),'GUARD_REQUIRED');
  const store = new FileDurableExecutionStore({directory:guardDirectory});
  requireThat((await lstat(store.filePath)).isFile(),'ORIGINAL_GUARD_REQUIRED');
  const guard = new ResultVerificationDuplicateGuard({store});
  await guard.init({recoverInterrupted:false});
  const canWrite = trusted.allowLedgerWrite === true && request.action !== 'preview';
  const key = canWrite ? createPublicKey(cfg.hostPublicKey) : null;
  if (canWrite) requireThat(key.asymmetricKeyType === 'ed25519' && cfg.boundRequest &&
    signingBytes(request).equals(signingBytes(cfg.boundRequest)), 'EXACT_REQUEST_REQUIRED');
  const provider = createLibraryLedgerProvider({existingGuard:guard,workspaceDirectory,
    trusted:{...trusted,allowLedgerWrite:canWrite},ledgerBindings:{[mode]:ledger},
    libraryTools:{[methods.read]:read, [methods.replace]:args=>{
      requireThat(request.action === 'persist' && args.library_file_id === ledger.libraryFileId,'WRITE_SCOPE_REQUIRED');
      return rpc.call('LEDGER_CAS',args);
    }},
    attestProviderReadback:canWrite ? async ({draft,ledgerBinding})=>{
      const packet = {domain:'jh.ledger.host-readback.v1',nonce:randomUUID(),fileId:ledger.libraryFileId,
        draft,ledgerBinding};
      const {signature} = await rpc.call('LEDGER_ATTEST',packet);
      return checkHostProof(packet,signature,key);
    } : undefined});
  return executePersonalEffects(request,trusted,provider);
}
if(process.argv[1] === fileURLToPath(import.meta.url)){
  const rpc = createRpc(process.stdin,process.stdout);
  try {
    requireThat(process.argv[2]==='--host-config' && isAbsolute(process.argv[3]),'CONFIG_REQUIRED');
    const config = JSON.parse(await readFile(process.argv[3],'utf8'));
    const result=await runLedger(rpc,config,await rpc.receive());
    rpc.sendResult(result);
  } catch(error){rpc.sendResult({status:'blocked',code:error.code ?? 'HOST_ERROR'});}
  finally {rpc.close();}
}
