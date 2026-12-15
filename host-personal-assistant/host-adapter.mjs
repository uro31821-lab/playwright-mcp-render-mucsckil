/** This adapter is called from an ALREADY authenticated JH host. It neither
 * authenticates clients nor registers a network endpoint or new memory store. */
import {runPersonalAssistant, MODES} from './runtime.mjs';
const fail = code => { throw Object.assign(new Error(code), {code}); };
const nonempty = value => typeof value === 'string' && value.trim().length > 0;

export function createPersonalAssistantHandler({readContext}) {
  if (typeof readContext !== 'function') fail('PERSONAL_CONTEXT_READER_REQUIRED');
  return async function handle(request, trustedScope) {
    if (!nonempty(trustedScope?.ownerScope) || !nonempty(trustedScope?.threadRef)) fail('PERSONAL_HOST_SCOPE_REQUIRED');
    if (request?.ownerScope != null && request.ownerScope !== trustedScope.ownerScope) fail('PERSONAL_OWNER_MISMATCH');
    if (request?.threadRef != null && request.threadRef !== trustedScope.threadRef) fail('PERSONAL_THREAD_MISMATCH');
    if (!MODES.includes(request?.mode)) fail('PERSONAL_MODE_UNSUPPORTED');
    const scope = {ownerScope: trustedScope.ownerScope, threadRef: trustedScope.threadRef};
    const context = await readContext({...scope, mode: request.mode, sourceScope: request.sourceScope ?? null});
    if (context?.ownerScope !== scope.ownerScope) fail('PERSONAL_OWNER_MISMATCH');
    if (context?.threadRef !== scope.threadRef) fail('PERSONAL_THREAD_MISMATCH');
    const result = runPersonalAssistant({...request, ...scope}, context);
    // Retrieval failures are not an empty, successfully read task list. Preserve
    // the concrete reader's status for the host's user-facing response layer.
    return {...result, ...(context.sourceStatus ? {sourceStatus: structuredClone(context.sourceStatus)} : {})};
  };
}

export const INTEGRATION_CONTRACT = Object.freeze({
  version: 1, handler: 'createPersonalAssistantHandler', source: 'existing_jh_owner_context',
  storage: 'existing_owner_ledger_with_CAS', serverRegistration: 'not_applied',
  mutatingOperations: false, supportsAutomaticResume: false,
  responsibilities: ['host_authentication', 'source_retrieval', 'verified_calendar', 'current_private_preferences',
    'persist_proposed_states_by_CAS', 'read_back_uncertain_outcomes', 'render_requested_images_with_existing_provider']
});
