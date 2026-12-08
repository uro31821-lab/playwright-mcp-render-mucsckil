// Transport liveness and task readiness are separate. Only enum diagnostics are
// accepted; paths, URLs, task bodies, tokens and exception text never belong here.
export const receiverHealthPhases = Object.freeze([
  'starting', 'idle', 'working', 'recovering', 'backoff', 'paused', 'stopping', 'probe'
]);
export const receiverHealthReasons = Object.freeze([
  'web_authentication_required', 'web_challenge_required', 'web_page_unavailable',
  'web_result_unverified', 'web_navigation_blocked', 'web_dns_unavailable',
  'web_private_address', 'web_timeout', 'web_cancelled', 'browser_unavailable',
  'browser_policy_unavailable', 'execution_interrupted', 'duplicate_job', 'invalid_job',
  'worker_response_unavailable', 'verification_incomplete', 'execution_failed', 'job_expired',
  'credential_unavailable', 'credential_origin_mismatch', 'credential_protection_unavailable',
  'unsafe_worker_state', 'invalid_settings', 'invalid_station_origin', 'invalid_worker_identity',
  'worker_already_running', 'worker_recovery_required', 'server_unauthorized',
  'worker_not_registered', 'outbox_unavailable', 'playwright_unavailable',
  'node_version_unsupported', 'server_not_ready', 'receipt_conflict',
  'receipt_evidence_unverified', 'completion_unconfirmed', 'receiver_health_unavailable'
]);
export function normalizeReceiverHealth(raw) {
  const keys = ['version', 'phase', 'reason', 'consecutiveFailures', 'observedAt'];
  if (!raw || Object.getPrototypeOf(raw) !== Object.prototype ||
      Object.keys(raw).length !== keys.length || !keys.every(key => Object.hasOwn(raw, key)) ||
      raw.version !== 1 || !receiverHealthPhases.includes(raw.phase) ||
      (raw.reason !== null && !receiverHealthReasons.includes(raw.reason)) ||
      !Number.isInteger(raw.consecutiveFailures) || raw.consecutiveFailures < 0 || raw.consecutiveFailures > 100 ||
      !Number.isSafeInteger(raw.observedAt) || raw.observedAt < 0) return null;
  return {version: 1, phase: raw.phase, reason: raw.reason,
    consecutiveFailures: raw.consecutiveFailures, observedAt: raw.observedAt};
}
export function receiverDispatchReady(health) {
  return !health || ['idle', 'working', 'recovering'].includes(health.phase);
}
export function receiverStatus(health) {
  if (!health || receiverDispatchReady(health)) return 'ready';
  return ({paused: 'worker_paused', backoff: 'worker_reconnecting', starting: 'worker_starting',
    stopping: 'worker_stopping', probe: 'worker_probed'})[health.phase];
}
