/**
 * Host-only bridge to the actual Library connector. This module does not discover
 * or create ledgers, initialize a guard, install a provider, or accept authority
 * from request JSON. A trusted host must resolve existing meal/maintenance JSON
 * ledger IDs and inject the already initialized durable JH guard and connector.
 * The currently installed memory host only binds choices/routines/experience;
 * its LIBRARY_READ_CURRENT / LIBRARY_REPLACE_IF_VERSION names are RPC ports,
 * not connector methods and not meal/maintenance authority.
 *
 * Dependencies: Node stdlib, finance.mjs, the existing result-verification
 * adapter/canonical/evidence modules. Complete JSON reads need no transfer
 * helper. Truncated reads require the official library_file_transfer.py path
 * resolved by the authenticated host from the current Library skill. Python is
 * also used to apply returned upload xattrs when the connector supplies them.
 * Neither executable/helper paths nor Library IDs are taken from request data.
 * Temporary upload/materialization files are removed; no new database is made.
 */
import { mkdtemp, readFile, writeFile, lstat, realpath, rm, chmod } from 'node:fs/promises';
import { isAbsolute, join, basename, relative } from 'node:path';
import { spawn } from 'node:child_process';
import { applyMealEntry, applyMaintenanceEntry, summarizeMealLedger, summarizeMaintenanceLedger } from './finance.mjs';
import { stableStringify, digestObject, buildCommandIdentity } from '../jh-server/owner-setup/deployment/jh-result-verification/canonical-command.mjs';
import { runProtectedJHAction, reconcileProtectedJHAction, EffectKind } from '../jh-server/owner-setup/deployment/jh-result-verification/jh-integration-adapter.mjs';
import { createEvidence, EvidenceSource } from '../jh-server/owner-setup/deployment/jh-result-verification/evidence-verifier.mjs';

const METHODS = Object.freeze({
  read: 'mcp__codex_apps__library_read',
  materialize: 'mcp__codex_apps__library_prepare_materialize',
  replace: 'mcp__codex_apps__library_replace_library_file',
});
const SCHEMAS = Object.freeze({ meal: 'jh.personal.meals.v1', maintenance: 'jh.personal.maintenance.v1' });
const MUTATE = Object.freeze({ meal: applyMealEntry, maintenance: applyMaintenanceEntry });
const EFFECT_TYPE = 'jh.personal.library-ledger-cas.v1';
const ACTION = 'personal-library-ledger-cas';
const MAX_BYTES = 8 * 1024 * 1024;
const FINAL = new Set(['VERIFIED', 'EFFECT_CONFIRMED']);
const REVIEW = new Set(['NEEDS_REVIEW', 'EFFECT_UNKNOWN']);
const ACTIVE = new Set(['RECEIVED', 'PREPARING', 'DISPATCHING', 'INVOCATION_ACCEPTED', 'VERIFYING']);
const BINDING_KEYS = ['ownerScope', 'threadRef', 'taskId', 'providerId', 'ledgerId', 'mode', 'eventId', 'sourceRef', 'eventDigest', 'eventSourceScope'];
const exact = value => stableStringify(value, { ignoreVolatileKeys: false });
const digest = value => digestObject(value, { ignoreVolatileKeys: false });
const text = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 2048;
const integer = value => Number.isSafeInteger(value) && value >= 0;
const fail = code => { throw Object.assign(new Error(code), { code }); };
const plain = value => value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;

export const LIBRARY_LEDGER_PROVIDER_CONTRACT = Object.freeze({
  version: 1, connectorMethods: METHODS, createsLedger: false, createsGuard: false,
  requiresExistingLedgerBinding: true, requiresInitializedDurableGuard: true,
  requiresHostReadbackAttestationForWrites: true, uncertainWriteRetry: false,
  snapshotSchema: 'jh.personal.ledger.snapshot.v1',
});

function data(value, depth = 0) {
  if (depth > 30) fail('library_data_too_deep');
  if (value === null || ['string', 'boolean'].includes(typeof value)) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map(item => data(item, depth + 1));
  if (!plain(value)) fail('library_json_required');
  const out = {};
  for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
    if (!descriptor.enumerable) continue;
    if (!Object.hasOwn(descriptor, 'value') || ['__proto__', 'prototype', 'constructor'].includes(key)) fail('library_control_in_data');
    out[key] = data(descriptor.value, depth + 1);
  }
  return out;
}

function toolBody(response) {
  if (!plain(response) || response.isError === true) fail('library_connector_failed');
  if (plain(response.structuredContent)) return data(response.structuredContent);
  if (Array.isArray(response.results) || Array.isArray(response.transfers) || plain(response.result)) return data(response);
  const blocks = response.content;
  if (!Array.isArray(blocks) || blocks.length !== 1 || blocks[0]?.type !== 'text') fail('library_response_invalid');
  try { return data(JSON.parse(blocks[0].text)); } catch { fail('library_response_invalid'); }
}

function nativeVersion(value) {
  // Native version zero is a real CAS token, not an absent/false value.
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value) || !integer(Number(value))) fail('library_native_version_required');
  return Number(value);
}

function parseLedger(json, mode) {
  if (typeof json !== 'string' || Buffer.byteLength(json, 'utf8') > MAX_BYTES) fail('library_ledger_json_required');
  let state;
  try { state = data(JSON.parse(json.replace(/^\uFEFF/, ''))); } catch { fail('library_ledger_json_required'); }
  const allowed = new Set(['schema', 'revision', 'events', 'entries', 'cycles', 'currentCycleId']);
  if (!plain(state) || state.schema !== SCHEMAS[mode] || Object.keys(state).some(key => !allowed.has(key))) fail('existing_ledger_required');
  // Domain replay validates the entire event history and derived rows. Neither a
  // UI export nor a merely plausible {revision, entries} object is a ledger.
  if (mode === 'meal') summarizeMealLedger(state, { participants: 1 });
  else summarizeMaintenanceLedger(state);
  return state;
}

function contentText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content) || content.some(item => typeof item !== 'string' && !(plain(item) && item.type === 'text' && typeof item.text === 'string'))) return null;
  return content.map(item => typeof item === 'string' ? item : item.text).join('\n');
}

/** Pure decoder for the observed results[{library_file_id,version_id:'0',
 * has_more:false,content:[jsonText]} connector response. Returns no raw content.
 * HTML apps and incompatible exports are rejected, never migrated implicitly.
 */
export function decodeLibraryRead(response, { libraryFileId, name, mode } = {}) {
  if (!text(libraryFileId) || !Object.hasOwn(SCHEMAS, mode)) fail('needs_existing_ledger_binding');
  const body = toolBody(response), results = body.results ?? body.result?.results;
  if (!Array.isArray(results) || results.length !== 1) fail('library_response_invalid');
  const item = results[0];
  if (!plain(item) || item.library_file_id !== libraryFileId) fail('library_identity_mismatch');
  const version = nativeVersion(item.version_id);
  const observedName = item.name ?? item.file_name ?? null;
  if (name !== undefined && observedName !== null && observedName !== name) fail('library_name_mismatch');
  if (item.file_provider !== undefined && item.file_provider !== 'native') fail('existing_ledger_required');
  if (typeof item.mime_type === 'string' && /html/i.test(item.mime_type)) fail('existing_ledger_required');
  const json = contentText(item.content);
  const complete = item.has_more === false && (item.start_line === undefined || item.start_line === 1) && json !== null;
  const state = complete ? parseLedger(json, mode) : null;
  return {
    libraryFileId, versionId: item.version_id, storeVersion: version,
    fileId: text(item.file_id) ? item.file_id : null,
    name: observedName, complete, needsMaterialization: !complete, state,
  };
}

function sourceScope(value) {
  if (value === null || value === undefined) return null;
  if (!plain(value) || value.mode !== 'current_only' || !Array.isArray(value.sourceRefs) || value.sourceRefs.some(ref => !text(ref))) fail('library_source_scope_invalid');
  return { mode: 'current_only', sourceRefs: [...new Set(value.sourceRefs)] };
}

async function processJson(executable, args, input) {
  // Host configuration only; never use a shell or log provider URLs/content.
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { stdio: ['pipe', 'ignore', 'ignore'], shell: false });
    const timer = setTimeout(() => child.kill('SIGTERM'), 30000);
    child.once('error', () => { clearTimeout(timer); reject(Object.assign(new Error('library_helper_failed'), { code: 'library_helper_failed' })); });
    child.once('close', code => { clearTimeout(timer); code === 0 ? resolve() : reject(Object.assign(new Error('library_helper_failed'), { code: 'library_helper_failed' })); });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(input));
  });
}

const XATTR_PROGRAM = 'import json,os,sys\np=json.load(sys.stdin)\nfor a in p["xattrs"]:\n n=a["name"]; v=a["value"].encode("utf-8")\n os.setxattr(p["path"],n,v)\n if os.getxattr(p["path"],n)!=v: raise RuntimeError("xattr mismatch")\n';

/**
 * libraryTools is the authenticated host's callable tool object with the exact
 * method names above. trusted/ledgerBindings/paths/attestation are host-owned
 * configuration, not fields accepted by the personal-assistant request schema.
 * attestProviderReadback receives a false/unverified draft plus real read/tool
 * responses. It must return the same evidence with authenticated verification;
 * this module never manufactures signatureVerified:true or weakens the guard.
 */
export function createLibraryLedgerProvider({
  libraryTools = {}, existingGuard, attestProviderReadback, workspaceDirectory,
  transferHelperPath, pythonExecutable = 'python3', trusted = {}, ledgerBindings = {},
  clock = () => Date.now(),
} = {}) {
  const trustedScope = sourceScope(trusted.sourceScope);
  const scopeReady = ['ownerScope', 'threadRef', 'taskId'].every(key => text(trusted[key]));
  const guardReady = existingGuard?.initialized === true && typeof existingGuard.getStatus === 'function';
  const bindingReady = Object.keys(SCHEMAS).some(mode => {
    const cfg = ledgerBindings[mode];
    return cfg && ['providerId', 'ledgerId', 'libraryFileId'].every(key => text(cfg[key]));
  });
  const readReady = scopeReady && guardReady && bindingReady && typeof libraryTools[METHODS.read] === 'function';
  const writeReady = readReady && trusted.allowLedgerWrite === true && existingGuard.requireSignature === true &&
    typeof existingGuard.execute === 'function' && typeof existingGuard.reconcile === 'function' &&
    typeof attestProviderReadback === 'function' && typeof libraryTools[METHODS.replace] === 'function' &&
    typeof workspaceDirectory === 'string' && isAbsolute(workspaceDirectory) && text(pythonExecutable);
  const capabilities = Object.freeze({
    readReady, writeReady, integration: writeReady ? 'host_binding_supplied' : 'needs_existing_ledger_binding',
    createsLedger: false, createsGuard: false, supportsPinnedMaterialization:
      typeof libraryTools[METHODS.materialize] === 'function' && typeof transferHelperPath === 'string' && isAbsolute(transferHelperPath),
  });

  function bindingFor(value) {
    if (!readReady || existingGuard.initialized !== true) fail('needs_existing_ledger_binding');
    const binding = Object.fromEntries(BINDING_KEYS.map(key => [key, key === 'eventSourceScope' ? sourceScope(value?.[key]) : value?.[key]]));
    for (const key of ['ownerScope', 'threadRef', 'taskId']) if (binding[key] !== trusted[key]) fail('library_scope_mismatch');
    const cfg = ledgerBindings[binding.mode];
    if (!cfg || !Object.hasOwn(SCHEMAS, binding.mode) || !text(cfg.libraryFileId) ||
        binding.providerId !== cfg.providerId || binding.ledgerId !== cfg.ledgerId) fail('needs_existing_ledger_binding');
    if (cfg.ownerScope !== undefined && cfg.ownerScope !== trusted.ownerScope) fail('library_scope_mismatch');
    if (!text(binding.eventId) || !text(binding.sourceRef) || typeof binding.eventDigest !== 'string' || !/^[a-f0-9]{64}$/.test(binding.eventDigest)) fail('library_event_identity_required');
    if (trustedScope && (!binding.eventSourceScope || binding.eventSourceScope.sourceRefs.some(ref => !trustedScope.sourceRefs.includes(ref)))) fail('library_source_scope_expansion');
    if (binding.eventSourceScope && !binding.eventSourceScope.sourceRefs.includes(binding.sourceRef)) fail('library_source_outside_scope');
    return { binding: data(binding), cfg };
  }

  function invocation(binding) {
    const payload = { bindingDigest: digest(binding), eventDigest: binding.eventDigest };
    const workflowId = `personal-ledger:${digest({ ownerScope: binding.ownerScope, providerId: binding.providerId, ledgerId: binding.ledgerId })}`;
    const stepId = `event:${digest({ eventId: binding.eventId })}`;
    const command = { type: ACTION, payload };
    return {
      guard: existingGuard, workflowId, stepId, action: ACTION, payload,
      identity: buildCommandIdentity({ scope: workflowId, intentId: stepId, command }),
      expectedFacts: [
        { path: 'ledger.bindingDigest', op: 'eq', value: payload.bindingDigest },
        { path: 'ledger.eventDigest', op: 'eq', value: binding.eventDigest },
        { path: 'ledger.stateVerified', op: 'eq', value: true },
      ],
      effect: { kind: EffectKind.GENERIC_SIDE_EFFECT, policy: { effectType: EFFECT_TYPE } },
    };
  }

  async function statusFor(call) {
    const status = await existingGuard.getStatus({ scope: call.workflowId, intentId: call.stepId, command: { type: ACTION, payload: call.payload } });
    if (status && (status.commandDigest !== call.identity.commandDigest || status.scope !== call.workflowId || status.intentId !== call.stepId)) fail('library_event_identity_changed');
    return status;
  }

  async function temporary(prefix) {
    if (typeof workspaceDirectory !== 'string' || !isAbsolute(workspaceDirectory)) fail('library_workspace_required');
    const directory = await realpath(workspaceDirectory);
    if (!(await lstat(directory)).isDirectory()) fail('library_workspace_required');
    const temporaryPath = await mkdtemp(join(directory, prefix));
    await chmod(temporaryPath, 0o700);
    return temporaryPath;
  }

  async function safeLocal(path, directory) {
    if (!isAbsolute(path) || relative(directory, path).startsWith('..') || isAbsolute(relative(directory, path))) fail('library_transfer_path_mismatch');
    const stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BYTES || await realpath(path) !== path) fail('library_transfer_path_mismatch');
    return path;
  }

  async function fetchCurrent(cfg, mode) {
    const response = await libraryTools[METHODS.read]({ read: [{ ref_id: cfg.libraryFileId, mode: 'full', include_text: true, include_images: false }] });
    let decoded = decodeLibraryRead(response, { libraryFileId: cfg.libraryFileId, name: cfg.name, mode });
    const connectorResponses = [response];
    if (decoded.needsMaterialization) {
      if (!capabilities.supportsPinnedMaterialization || !decoded.fileId || !text(decoded.name) || basename(decoded.name) !== decoded.name || decoded.name === '.' || decoded.name === '..') fail('library_pinned_materialization_required');
      if (!(await lstat(transferHelperPath)).isFile()) fail('library_helper_required');
      const directory = await temporary('personal-ledger-read-');
      try {
        const result = await libraryTools[METHODS.materialize]({
          items: [{ file_id: decoded.fileId, file_name: decoded.name, library_file_id: cfg.libraryFileId }],
          destination: { directory },
        });
        connectorResponses.push(result);
        const prepared = toolBody(result), transfers = prepared.result?.transfers ?? prepared.transfers;
        if (!Array.isArray(transfers) || transfers.length !== 1 || !plain(transfers[0])) fail('library_transfer_invalid');
        const transfer = transfers[0];
        if ((transfer.library_file_id !== undefined && transfer.library_file_id !== cfg.libraryFileId) ||
            (transfer.file_id !== undefined && transfer.file_id !== decoded.fileId) ||
            (transfer.version_id !== undefined && String(transfer.version_id) !== decoded.versionId)) fail('library_transfer_identity_mismatch');
        const path = transfer.workspace_path ?? join(directory, decoded.name);
        if (!isAbsolute(path) || relative(directory, path).startsWith('..') || isAbsolute(relative(directory, path))) fail('library_transfer_path_mismatch');
        if (!transfer.workspace_path && !text(transfer.download_url)) fail('library_transfer_invalid');
        await processJson(pythonExecutable, [transferHelperPath, transfer.workspace_path ? 'apply-xattrs' : 'materialize', path], transfer);
        await safeLocal(path, directory);
        const state = parseLedger(await readFile(path, 'utf8'), mode);
        decoded = { ...decoded, complete: true, needsMaterialization: false, state };
      } finally { await rm(directory, { recursive: true, force: true }); }
    }
    const observedAt = new Date(clock()).toISOString();
    return { ...decoded, observedAt, connectorResponses,
      evidenceRef: `library:${decoded.libraryFileId}@${decoded.versionId}#${digest(decoded.state)}` };
  }

  function commitProof(current, binding, plan) {
    if (!plain(plan) || plan.bindingDigest !== digest(binding) || !integer(plan.expectedStoreVersion) || !integer(plan.expectedRevision) ||
        typeof plan.stateDigest !== 'string' || current.storeVersion <= plan.expectedStoreVersion) fail('library_commit_not_verified');
    const index = current.state.events.findIndex(event => event.eventId === binding.eventId);
    if (index !== plan.expectedRevision || index < 0 || digest(current.state.events[index]) !== binding.eventDigest) fail('library_commit_not_verified');
    let prefix = null;
    for (let i = 0; i <= index; i++) prefix = MUTATE[binding.mode](prefix, { ...current.state.events[i], expectedRevision: i }).state;
    if (digest(prefix) !== plan.stateDigest) fail('library_commit_not_verified');
    return { bindingDigest: plan.bindingDigest, expectedStoreVersion: plan.expectedStoreVersion,
      expectedRevision: plan.expectedRevision, stateDigest: plan.stateDigest, eventDigest: binding.eventDigest,
      eventRevision: index + 1, storeVersion: current.storeVersion, evidenceRef: current.evidenceRef, observedAt: current.observedAt };
  }

  function verification(binding, cfg) {
    let latest = null, proof = null;
    return {
      async readback({ record }) {
        if (!writeReady || existingGuard.requireSignature !== true) fail('needs_existing_ledger_binding');
        latest = await fetchCurrent(cfg, binding.mode);
        const checked = commitProof(latest, binding, record.metadata?.personalLibraryLedgerCAS);
        const facts = { ledger: { ...checked, stateVerified: true }, effect: {
          effectType: EFFECT_TYPE, effectConfirmed: true,
          externalEffectId: digest({ bindingDigest: checked.bindingDigest, stateDigest: checked.stateDigest, eventRevision: checked.eventRevision }),
        } };
        const draft = { ...createEvidence({ record, source: EvidenceSource.PROVIDER_READBACK, facts, capturedAt: latest.observedAt }), verified: false };
        const attested = data(await attestProviderReadback({ draft: data(draft), connectorResponses: latest.connectorResponses, ledgerBinding: data(binding) }));
        for (const key of ['schemaVersion', 'evidenceId', 'source', 'capturedAt', 'binding', 'facts', 'contentDigest']) {
          if (exact(attested[key]) !== exact(draft[key])) fail('library_attestation_mismatch');
        }
        if (attested.verified !== true || attested.signatureVerified !== true) fail('library_attestation_required');
        proof = checked;
        return [attested];
      },
      project() { if (!proof) fail('library_commit_not_verified'); return { libraryLedgerCommit: data(proof) }; },
      current() { return latest; },
    };
  }

  async function reconcile(binding, cfg, call) {
    const verify = verification(binding, cfg);
    const result = await reconcileProtectedJHAction({ ...call, reconcileAction: verify.readback, resultProjector: verify.project });
    return { result, current: verify.current() };
  }

  async function readLedger(value) {
    const { binding, cfg } = bindingFor(value), call = invocation(binding);
    let current = await fetchCurrent(cfg, binding.mode), status = await statusFor(call);
    // Reconciliation updates only the already supplied guard. It never invokes
    // Library replace. A read-only host does not even update guard records.
    if (writeReady && REVIEW.has(status?.state)) {
      const checked = await reconcile(binding, cfg, call);
      current = checked.current ?? current;
      status = await statusFor(call);
    }
    let eventDisposition = status ? 'unknown' : 'unseen';
    if (FINAL.has(status?.state)) {
      const previous = status.finalResult?.libraryLedgerCommit;
      const checked = commitProof(current, binding, previous);
      if (current.storeVersion < previous.storeVersion || checked.eventRevision !== previous.eventRevision || previous.eventDigest !== binding.eventDigest) fail('library_commit_not_verified');
      eventDisposition = 'committed';
    } else if (ACTIVE.has(status?.state)) eventDisposition = 'pending';
    else if (['FAILED_PRE_DISPATCH', 'RETRYABLE_PRE_DISPATCH'].includes(status?.state) && !status.dispatchStartedAt) eventDisposition = 'not_applied';
    return { schema: 'jh.personal.ledger.snapshot.v1', ...binding, eventDisposition,
      storeVersion: current.storeVersion, state: current.state, evidenceRef: current.evidenceRef, observedAt: current.observedAt };
  }

  async function applyUploadAttributes(response, path) {
    const body = toolBody(response), result = body.result ?? body;
    const xattrs = result.xattrs;
    if (xattrs === undefined) return;
    if (!Array.isArray(xattrs) || xattrs.some(attr => !plain(attr) || !text(attr.name) || !attr.name.startsWith('user.') || typeof attr.value !== 'string')) fail('library_upload_attributes_invalid');
    await processJson(pythonExecutable, ['-c', XATTR_PROGRAM], { path, xattrs });
  }

  async function writeLedgerCAS(value) {
    if (!writeReady || trusted.allowLedgerWrite !== true || existingGuard.requireSignature !== true) fail('needs_existing_ledger_binding');
    const command = data(value), { binding, cfg } = bindingFor(command), call = invocation(binding);
    const previous = await statusFor(call);
    // Any existing attempt is read/reconciled, never sent through execute again.
    if (previous) return REVIEW.has(previous.state) ? (await reconcile(binding, cfg, call)).result : { status: previous.state, executed: false };
    if (!integer(command.expectedStoreVersion) || !integer(command.expectedRevision) || digest(command.event) !== binding.eventDigest) fail('library_cas_command_invalid');
    const before = await fetchCurrent(cfg, binding.mode);
    if (before.storeVersion !== command.expectedStoreVersion || before.state.revision !== command.expectedRevision) fail('library_cas_conflict');
    const next = MUTATE[binding.mode](before.state, { ...command.event, expectedRevision: command.expectedRevision });
    if (next.result.duplicate || !next.result.changed || digest(next.state) !== command.stateDigest || exact(next.state) !== exact(command.nextState)) fail('library_proposal_mismatch');
    const plan = { bindingDigest: digest(binding), expectedStoreVersion: before.storeVersion,
      expectedRevision: before.state.revision, stateDigest: digest(next.state) };
    const directory = await temporary('personal-ledger-write-');
    try {
      // Native replacement inherits the basename of the uploaded file.
      const name = before.name;
      if (!text(name) || basename(name) !== name || /[\\/]/u.test(name) ||
          name === '.' || name === '..') fail('library_name_required');
      const path = join(directory, name);
      await writeFile(path, `${JSON.stringify(next.state)}\n`, { flag: 'wx', mode: 0o600 });
      const verify = verification(binding, cfg);
      const result = await runProtectedJHAction({ ...call,
        metadata: { personalLibraryLedgerCAS: plan },
        beforeDispatch: async ({ firstAttempt }) => {
          if (!firstAttempt || trusted.allowLedgerWrite !== true || existingGuard.requireSignature !== true) return false;
          const latest = await fetchCurrent(cfg, binding.mode);
          return latest.name === before.name && latest.storeVersion === before.storeVersion && latest.state.revision === before.state.revision && exact(latest.state) === exact(before.state);
        },
        dispatchAction: async () => {
          // An integer zero is deliberately included. No create fallback,
          // changed target, additional attempt, or ack-based receipt is allowed.
          const acknowledgement = await libraryTools[METHODS.replace]({ library_file_id: cfg.libraryFileId,
            file: path, expected_current_version: before.storeVersion, version_reason: 'Verified personal ledger event' });
          await applyUploadAttributes(acknowledgement, path);
          return { connectorAcknowledged: true };
        },
        readbackAction: verify.readback, reconcileAction: verify.readback, resultProjector: verify.project,
      });
      if (REVIEW.has(result.record?.state)) return (await reconcile(binding, cfg, call)).result;
      return result;
    } finally { await rm(directory, { recursive: true, force: true }); }
  }

  return Object.freeze({ capabilities,
    ...(readReady ? { readLedger } : {}),
    ...(writeReady ? { writeLedgerCAS } : {}),
  });
}
