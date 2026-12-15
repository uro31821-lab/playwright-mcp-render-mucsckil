/** Optional host-only ledger effects. No database, provider, file ID, or session is
 * created here. Existing CAS stores in JH are domain-specific and cannot store
 * these schemas; production must supply an existing owner-ledger binding.
 * readLedger/writeLedgerCAS and their eventDisposition must come from the host's
 * authenticated provider and existing durable execution history, never request JSON.
 */
import { applyMealEntry, applyMaintenanceEntry } from './finance.mjs';
import { stableStringify, digestObject } from '../jh-server/owner-setup/deployment/jh-result-verification/canonical-command.mjs';

const exact = value => stableStringify(value, { ignoreVolatileKeys: false });
const digest = value => digestObject(value, { ignoreVolatileKeys: false });
const text = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 2048;
const integer = value => Number.isSafeInteger(value) && value >= 0;
const fail = code => { throw Object.assign(new Error(code), { code }); };
const schemas = { meal: 'jh.personal.meals.v1', maintenance: 'jh.personal.maintenance.v1' };
const mutators = { meal: applyMealEntry, maintenance: applyMaintenanceEntry };
const eventFields = {
  meal: new Set(['eventId', 'sourceRef', 'sourceItemRef', 'expectedRevision', 'operation', 'cycleId', 'confirmed', 'date', 'entryId', 'mealAmount', 'coffeeAmount']),
  maintenance: new Set(['eventId', 'sourceRef', 'sourceItemRef', 'expectedRevision', 'operation', 'entryId', 'partyRef', 'period', 'amount', 'chargeId', 'date', 'userConfirmed']),
};
const dispositions = new Set(['unseen', 'committed', 'pending', 'unknown', 'not_applied']);
const providerFences = new WeakMap();

export const PERSONAL_EFFECTS_CONTRACT = Object.freeze({
  version: 1, integration: 'needs_existing_ledger_binding', operations: ['meal', 'maintenance'],
  providerMethods: ['readLedger', 'writeLedgerCAS'], createsStorage: false,
  requiresExistingDurableEventDisposition: true,
  receiptProof: 'same_owner_thread_task_ledger_event_revision_independent_readback',
});

function copyData(value, depth = 0) {
  if (depth > 20) fail('effect_data_too_deep');
  if (value === null || ['string', 'boolean'].includes(typeof value)) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map(item => copyData(item, depth + 1));
  if (!value || Object.getPrototypeOf(value) !== Object.prototype) fail('effect_json_required');
  const result = {};
  for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
    if (!descriptor.enumerable) continue;
    if (!Object.hasOwn(descriptor, 'value') || ['__proto__', 'constructor', 'prototype'].includes(key)) fail('effect_control_in_data');
    result[key] = copyData(descriptor.value, depth + 1);
  }
  return result;
}

function scope(value) {
  if (value === undefined || value === null) return null;
  if (value.mode !== 'current_only' || !Array.isArray(value.sourceRefs) || value.sourceRefs.some(ref => !text(ref))) fail('effect_source_scope_invalid');
  return { mode: 'current_only', sourceRefs: [...new Set(value.sourceRefs)] };
}

function effectiveScope(requested, trusted) {
  const requestedScope = scope(requested), trustedScope = scope(trusted);
  if (trustedScope && requestedScope?.sourceRefs.some(ref => !trustedScope.sourceRefs.includes(ref))) fail('effect_source_scope_expansion');
  return requestedScope ?? trustedScope;
}

function response(status, code, extra = {}) {
  return { status, code, writeAttempted: false, writeVerified: false, retryAllowed: false, receipts: [], ...extra };
}

function eventData(request) {
  if (!Object.hasOwn(mutators, request.mode)) fail('effect_mode_unsupported');
  const entry = copyData(request.input?.entry);
  if (!entry || Array.isArray(entry) || Object.keys(entry).some(key => !eventFields[request.mode].has(key))) fail('effect_control_in_event');
  if (!text(entry.eventId) || !text(entry.sourceRef) || !integer(entry.expectedRevision)) fail('effect_event_identity_required');
  const normalized = { ...entry }; delete normalized.expectedRevision;
  return { entry, normalized, eventDigest: digest(normalized) };
}

function bindingFor(request, trusted, event) {
  if (!text(trusted?.ownerScope) || !text(trusted?.threadRef) || !text(trusted?.taskId)) fail('effect_trusted_scope_required');
  for (const field of ['ownerScope', 'threadRef', 'taskId']) {
    if (request[field] !== undefined && request[field] !== trusted[field]) fail('effect_scope_mismatch');
  }
  const sourceScope = effectiveScope(request.sourceScope, trusted.sourceScope);
  if (sourceScope && !sourceScope.sourceRefs.includes(event.entry.sourceRef)) fail('effect_source_outside_scope');
  const binding = trusted.ledgerBindings?.[request.mode];
  if (!binding || !text(binding.providerId) || !text(binding.ledgerId)) return null;
  if (binding.ownerScope !== undefined && binding.ownerScope !== trusted.ownerScope) fail('effect_owner_binding_mismatch');
  return Object.freeze({
    ownerScope: trusted.ownerScope, threadRef: trusted.threadRef, taskId: trusted.taskId,
    providerId: binding.providerId, ledgerId: binding.ledgerId, mode: request.mode,
    eventId: event.entry.eventId, sourceRef: event.entry.sourceRef, eventDigest: event.eventDigest,
    eventSourceScope: sourceScope,
  });
}

function checkedSnapshot(raw, binding) {
  const snapshot = copyData(raw);
  if (snapshot.schema !== 'jh.personal.ledger.snapshot.v1' || !integer(snapshot.storeVersion) ||
      !text(snapshot.evidenceRef) || !text(snapshot.observedAt) ||
      !/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(snapshot.observedAt) || !Number.isFinite(Date.parse(snapshot.observedAt)) ||
      !dispositions.has(snapshot.eventDisposition)) fail('needs_existing_ledger_binding');
  for (const field of ['ownerScope', 'threadRef', 'taskId', 'providerId', 'ledgerId', 'mode', 'eventId', 'sourceRef', 'eventDigest']) {
    if (snapshot[field] !== binding[field]) fail('effect_readback_binding_mismatch');
  }
  if (!snapshot.state || snapshot.state.schema !== schemas[binding.mode]) fail('existing_ledger_required');
  return snapshot;
}

function projection(snapshot, event, mode) {
  // Both functions replay and validate the existing event log before mutating.
  // Caller-provided state, proposal, receipt, and success flags are not inputs.
  return mutators[mode](snapshot.state, event.entry);
}

function originalEvent(snapshot, event, mode) {
  projection(snapshot, event, mode); // rejects corrupt state and conflicting replays
  const index = snapshot.state.events.findIndex(item => item.eventId === event.entry.eventId);
  if (index < 0) return null;
  if (exact(snapshot.state.events[index]) !== exact(event.normalized) || index !== event.entry.expectedRevision) fail('effect_event_revision_mismatch');
  let prefix = null;
  for (let i = 0; i <= index; i++) prefix = mutators[mode](prefix, { ...snapshot.state.events[i], expectedRevision: i }).state;
  return { eventRevision: index + 1, committedStateDigest: digest(prefix) };
}

function receipt(snapshot, binding, committed, attempted) {
  const targetId = `personal-ledger:${digest({ ...binding, eventSourceScope: undefined,
    eventRevision: committed.eventRevision, committedStateDigest: committed.committedStateDigest })}`;
  const proof = {
    id: `personal-save:${digest({ targetId, evidenceRef: snapshot.evidenceRef })}`,
    taskId: binding.taskId, targetId, stage: 'saved', outcome: 'success',
    sourceKind: 'verified', status: 'confirmed', sourceRef: snapshot.evidenceRef,
    evidenceRef: snapshot.evidenceRef, observedAt: snapshot.observedAt,
    ownerScope: binding.ownerScope, threadRef: binding.threadRef, providerId: binding.providerId,
    ledgerId: binding.ledgerId, eventId: binding.eventId, eventSourceRef: binding.sourceRef,
    eventRevision: committed.eventRevision, observedLedgerRevision: snapshot.state.revision,
    storeVersion: snapshot.storeVersion, committedStateDigest: committed.committedStateDigest,
  };
  return response(attempted ? 'saved' : 'already_saved', 'ledger_event_readback_verified', {
    writeAttempted: attempted, writeVerified: true, targetId,
    revision: committed.eventRevision, observedRevision: snapshot.state.revision,
    storeVersion: snapshot.storeVersion, receipts: [proof], nextAction: 'none',
  });
}

/**
 * request = {mode, action:preview|persist|reconcile, input:{entry}, expectedStoreVersion, sourceScope?}
 * trusted = {ownerScope,threadRef,taskId,allowLedgerWrite,sourceScope?,ledgerBindings:{[mode]:{providerId,ledgerId}}}
 * provider.readLedger(binding) returns a bound jh.personal.ledger.snapshot.v1.
 * Its eventDisposition is the existing host's durable event-attempt state.
 * provider.writeLedgerCAS({...binding,expectedStoreVersion,expectedRevision,event,nextState,stateDigest})
 * must atomically compare both versions and retain the original event identity.
 * A write acknowledgement, user receipt, or proposed state never proves saving.
 */
export async function executePersonalEffects(requestValue, trusted, provider = {}) {
  let attempted = false, fence = null, key = null, retainFence = false;
  try {
    const request = copyData(requestValue);
    const action = request.action ?? 'preview';
    if (!['preview', 'persist', 'reconcile'].includes(action)) fail('effect_action_unsupported');
    const event = eventData(request), binding = bindingFor(request, trusted, event);
    if (action === 'persist' && trusted.allowLedgerWrite !== true) return response('read_only', 'ledger_write_not_authorized');
    if (!binding || typeof provider.readLedger !== 'function' || (action === 'persist' && typeof provider.writeLedgerCAS !== 'function')) {
      return response('unsupported', 'needs_existing_ledger_binding');
    }
    let registry = providerFences.get(provider);
    if (!registry) { registry = new Map(); providerFences.set(provider, registry); }
    key = digest({ ownerScope: binding.ownerScope, providerId: binding.providerId, ledgerId: binding.ledgerId, eventId: binding.eventId });
    const previous = registry.get(key);
    if (previous?.busy) return response('outcome_unknown', 'ledger_event_in_progress', { nextAction: 'reconcile' });
    if (previous && previous.eventDigest !== event.eventDigest) return response('conflict', 'effect_event_identity_changed');
    if (!previous && registry.size >= 128) return response('unsupported', 'pending_effect_capacity');
    fence = { eventDigest: event.eventDigest, busy: true, uncertain: previous?.uncertain === true,
      proposedDigest: previous?.proposedDigest ?? null, registry };
    registry.set(key, fence);
    retainFence = fence.uncertain;
    const before = checkedSnapshot(await provider.readLedger(binding), binding);
    if (['pending', 'unknown'].includes(before.eventDisposition)) {
      retainFence = true;
      return response('outcome_unknown', 'ledger_event_requires_reconciliation', { nextAction: 'reconcile' });
    }
    const proposed = projection(before, event, request.mode);
    if (proposed.result.duplicate) {
      const committed = originalEvent(before, event, request.mode);
      if (!committed) return response('duplicate_source', 'source_already_recorded');
      if (before.eventDisposition !== 'committed') fail('effect_readback_disposition_mismatch');
      if (fence.proposedDigest && committed.committedStateDigest !== fence.proposedDigest) fail('effect_readback_state_mismatch');
      retainFence = false;
      return receipt(before, binding, committed, false);
    }
    if (before.eventDisposition === 'committed') fail('effect_readback_disposition_mismatch');
    if (action === 'reconcile') {
      if (before.eventDisposition === 'not_applied') {
        retainFence = false;
        return response('not_applied', 'ledger_nonexecution_verified', { nextAction: 'review' });
      }
      retainFence = Boolean(previous);
      return response('outcome_unknown', 'ledger_event_not_confirmed', { nextAction: 'reconcile' });
    }
    if (action === 'preview') return response('proposed', 'ledger_event_recomputed_no_write', {
      changed: proposed.result.changed, proposedRevision: proposed.state.revision, storeVersion: before.storeVersion,
      eventId: binding.eventId, sourceRef: binding.sourceRef,
    });
    if (fence.uncertain) {
      retainFence = true;
      return response('outcome_unknown', 'ledger_uncertain_no_replay', { nextAction: 'reconcile' });
    }
    if (!integer(request.expectedStoreVersion) || request.expectedStoreVersion !== before.storeVersion) {
      return response('conflict', 'ledger_store_version_conflict', { storeVersion: before.storeVersion });
    }
    fence.proposedDigest = digest(proposed.state);
    const command = Object.freeze({ ...binding,
      expectedStoreVersion: request.expectedStoreVersion, expectedRevision: event.entry.expectedRevision,
      event: copyData(event.normalized), nextState: copyData(proposed.state), stateDigest: fence.proposedDigest,
    });
    attempted = true; retainFence = true;
    // Exactly one dispatch. Even throws and lost acknowledgements go to readback.
    try { await provider.writeLedgerCAS(command); } catch { /* No retry or user-supplied success promotion. */ }
    const after = checkedSnapshot(await provider.readLedger(binding), binding);
    if (after.eventDisposition !== 'committed') return response('outcome_unknown', 'ledger_write_outcome_unknown', { writeAttempted: true, nextAction: 'reconcile' });
    if (after.storeVersion <= before.storeVersion) fail('effect_store_version_not_advanced');
    const committed = originalEvent(after, event, request.mode);
    if (!committed || committed.committedStateDigest !== fence.proposedDigest) fail('effect_readback_state_mismatch');
    retainFence = false;
    return receipt(after, binding, committed, true);
  } catch (error) {
    const code = typeof error?.code === 'string' && /^[A-Za-z0-9_]{1,96}$/.test(error.code) ? error.code : 'ledger_provider_unverified';
    if (attempted || fence?.uncertain) {
      retainFence = true;
      return response('outcome_unknown', code, { writeAttempted: attempted, nextAction: 'reconcile' });
    }
    if (code === 'needs_existing_ledger_binding' || code === 'existing_ledger_required') return response('unsupported', code);
    if (['FINANCE_REVISION_CONFLICT', 'FINANCE_EVENT_CONFLICT', 'FINANCE_SOURCE_CONFLICT',
      'effect_event_revision_mismatch'].includes(code)) return response('conflict', code);
    return response('rejected', code);
  } finally {
    if (fence) {
      if (retainFence) { fence.busy = false; fence.uncertain = true; }
      else fence.registry.delete(key);
    }
  }
}
