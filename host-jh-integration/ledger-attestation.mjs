/** Called by the authenticated parent only. The parent fetches the pinned file
 * again itself. A host signature attests this read, not a bank transaction. */
import { sign } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { decodeLibraryRead } from '../host-personal-assistant/library-ledger-provider.mjs';
import { applyMealEntry, applyMaintenanceEntry } from '../host-personal-assistant/finance.mjs';
import { digestObject } from '../jh-server/owner-setup/deployment/jh-result-verification/canonical-command.mjs';
import { signingBytes } from './ledger-cli.mjs';

const hash = v => digestObject(v,{ignoreVolatileKeys:false});
const check = v => { if(!v) throw new Error('LEDGER_ATTESTATION_MISMATCH'); };
export function attestLedgerRead(packet, freshResponse, cfg, signingKey) {
  const {ledger,mode,trusted,boundRequest:req} = cfg;
  const {draft,ledgerBinding:b} = packet;
  check(packet.domain === 'jh.ledger.host-readback.v1' && packet.fileId === ledger.libraryFileId &&
    trusted.allowLedgerWrite === true && req.mode === mode && ['persist','reconcile'].includes(req.action));
  const {expectedRevision:index,...event} = req.input.entry;
  check(b.ownerScope === trusted.ownerScope && b.threadRef === trusted.threadRef &&
    b.taskId === trusted.taskId && b.mode === mode && b.providerId === ledger.providerId &&
    b.ledgerId === ledger.ledgerId && b.eventId === event.eventId && b.eventDigest === hash(event) &&
    b.sourceRef === event.sourceRef && isDeepStrictEqual(b.eventSourceScope,trusted.sourceScope));
  const fresh = decodeLibraryRead(freshResponse,{...ledger,mode});
  const proof = draft.facts.ledger;
  check(fresh.complete && Number.isSafeInteger(req.expectedStoreVersion) &&
    fresh.storeVersion === proof.storeVersion && fresh.storeVersion > req.expectedStoreVersion &&
    proof.expectedStoreVersion === req.expectedStoreVersion && proof.expectedRevision === index &&
    proof.eventRevision === index+1 && proof.eventDigest === hash(event) &&
    proof.bindingDigest === hash(b) && isDeepStrictEqual(fresh.state.events[index],event));
  const mutate = mode === 'meal' ? applyMealEntry : applyMaintenanceEntry;
  let state=null;
  for(let i=0;i<=index;i++) state=mutate(state,{...fresh.state.events[i],expectedRevision:i}).state;
  check(hash(state) === proof.stateDigest && proof.stateVerified === true &&
    proof.evidenceRef === 'library:'+ledger.libraryFileId+'@'+fresh.versionId+'#'+hash(fresh.state) &&
    draft.contentDigest === hash(draft.facts) && draft.facts.effect.effectType === 'jh.personal.library-ledger-cas.v1' &&
    draft.facts.effect.effectConfirmed === true && draft.facts.effect.externalEffectId === hash({
      bindingDigest:hash(b),stateDigest:hash(state),eventRevision:index+1}));
  return {signature:sign(null,signingBytes(packet),signingKey).toString('base64')};
}
