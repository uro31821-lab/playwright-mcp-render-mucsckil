/** Pure evidence projections. No reads, writes, clock access, or execution side effects. */

export const EVIDENCE_STATUSES = Object.freeze(['confirmed', 'estimated', 'unverified']);
export const COMPLETION_STAGES = Object.freeze({
  written: '작성 완료',
  saved: '저장 완료',
  applied: '반영 완료',
  runtime_verified: '동작 확인 완료',
});

const SOURCE_KINDS = new Set(['user', 'verified', 'computed', 'memory', 'extracted']);
const TRUSTED_KINDS = new Set(['user', 'verified']);
const DAY_MS = 86_400_000;

function optionalString(value, field) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${field} must be a string or null`);
  return value.trim();
}

function stringList(value, field) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string' || !item.trim())) {
    throw new TypeError(`${field} must contain nonempty strings`);
  }
  return [...new Set(value.map(item => item.trim()))];
}

function jsonValue(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map(jsonValue);
  if (value && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, jsonValue(value[key])]));
  }
  throw new TypeError('Evidence values must be finite, JSON-compatible data');
}

/** Date-only values have Korean calendar-day precision; timezone-less timestamps are rejected. */
function temporal(value, field) {
  const text = optionalString(value, field);
  if (text === null) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-]\d{2}:\d{2}))?$/.exec(text);
  if (!match) throw new TypeError(`${field} must be an ISO date or timezone-qualified timestamp`);
  const [year, month, day] = match.slice(1, 4).map(Number);
  const dayCheck = new Date(`${match[1]}-${match[2]}-${match[3]}T00:00:00.000Z`);
  if (!Number.isFinite(dayCheck.getTime()) || dayCheck.getUTCFullYear() !== year ||
      dayCheck.getUTCMonth() + 1 !== month || dayCheck.getUTCDate() !== day ||
      (match[4] !== undefined && (Number(match[4]) > 23 || Number(match[5]) > 59 || Number(match[6]) > 59)) ||
      (match[7] && match[7] !== 'Z' && (Number(match[7].slice(1, 3)) > 23 || Number(match[7].slice(4, 6)) > 59)) ||
      !Number.isFinite(Date.parse(text))) {
    throw new TypeError(`${field} contains an invalid date`);
  }
  return text;
}

function temporalBounds(value) {
  if (value === null) return null;
  if (value.length === 10) {
    const start = Date.parse(`${value}T00:00:00+09:00`);
    return { start, end: start + DAY_MS - 1 };
  }
  const instant = Date.parse(value);
  return { start: instant, end: instant };
}

function validateScope(scope) {
  if (scope === null || scope === undefined) return;
  if (!scope || typeof scope !== 'object' || Array.isArray(scope) || !['all', 'current_only'].includes(scope.mode)) {
    throw new TypeError('sourceScope must be null, {mode: "all"}, or {mode: "current_only", sourceRefs: []}');
  }
  if (scope.mode === 'current_only') {
    if (!Array.isArray(scope.sourceRefs)) throw new TypeError('current_only requires sourceRefs, including an empty list');
    stringList(scope.sourceRefs, 'sourceScope.sourceRefs');
  }
}

export function isWithinSourceScope(record, sourceScope = null) {
  validateScope(sourceScope);
  return !sourceScope || sourceScope.mode === 'all' || sourceScope.sourceRefs.includes(record?.sourceRef);
}

/** Missing provenance, memory, and OCR do not become confirmed facts by setting a boolean. */
export function normalizeEvidence(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) throw new TypeError('Evidence must be an object');
  if (record.status && record.confirmation && record.status !== record.confirmation) {
    throw new TypeError('status and confirmation disagree');
  }
  let status = record.status ?? record.confirmation ?? 'unverified';
  if (!EVIDENCE_STATUSES.includes(status)) throw new TypeError('Unknown evidence status');
  const sourceKind = record.sourceKind ?? 'extracted';
  if (!SOURCE_KINDS.has(sourceKind)) throw new TypeError('Unknown evidence sourceKind');
  const sourceRef = optionalString(record.sourceRef, 'sourceRef');
  const value = record.value === undefined ? null : jsonValue(record.value);
  const assumptions = stringList(record.assumptions, 'assumptions');
  const issues = [];
  if (status !== 'unverified' && (!sourceRef || value === null)) issues.push(!sourceRef ? 'SOURCE_REQUIRED' : 'VALUE_MISSING');
  if (status === 'confirmed' && !TRUSTED_KINDS.has(sourceKind)) issues.push('CONFIRMED_SOURCE_REQUIRED');
  if (status === 'estimated' && (['memory', 'extracted'].includes(sourceKind) || !assumptions.length)) {
    issues.push('ESTIMATE_ASSUMPTIONS_REQUIRED');
  }
  if (issues.length) status = 'unverified';
  return {
    id: optionalString(record.id, 'id'), value, status, sourceKind, sourceRef,
    asOf: temporal(record.asOf, 'asOf'),
    receivedAt: temporal(record.receivedAt, 'receivedAt'),
    occurredAt: temporal(record.occurredAt, 'occurredAt'),
    issuedAt: temporal(record.issuedAt, 'issuedAt'),
    explicit: record.explicit === true,
    supersedes: stringList(record.supersedes, 'supersedes'),
    assumptions, issues,
  };
}

function unresolved(reason, candidates = [], decisionRelevant = false) {
  return {
    value: null, status: 'unverified', sourceKind: null, asOf: null, receivedAt: null, occurredAt: null,
    issuedAt: null, sourceRefs: [...new Set(candidates.map(item => item.sourceRef).filter(Boolean))],
    evidenceIds: [...new Set(candidates.map(item => item.id).filter(Boolean))], assumptions: [],
    reason, needsVerification: true,
    requiresClarification: decisionRelevant && ['CONFLICT', 'UNDATED_CONFLICT', 'ID_COLLISION', 'SUPERSESSION_CYCLE'].includes(reason),
    conflicts: candidates, issues: [...new Set(candidates.flatMap(item => item.issues))],
  };
}

function semanticKey(record) {
  const { receivedAt, issues, ...semantic } = record;
  return JSON.stringify(semantic);
}

function hasSupersessionCycle(records) {
  const byId = new Map(records.filter(item => item.id).map(item => [item.id, item]));
  const visiting = new Set();
  const visited = new Set();
  function visit(id) {
    if (visiting.has(id)) return true;
    if (visited.has(id) || !byId.has(id)) return false;
    visiting.add(id);
    if (byId.get(id).supersedes.some(visit)) return true;
    visiting.delete(id);
    visited.add(id);
    return false;
  }
  return [...byId.keys()].some(visit);
}

/**
 * Resolve a single field. Fact recency uses asOf; preference recency uses issuedAt.
 * Received dates never establish when an event happened. Undated contrary facts
 * require an explicit supersedes relationship instead of a guessed chronology.
 */
export function resolveEvidence(records = [], { kind = 'fact', sourceScope = null, decisionRelevant = true } = {}) {
  if (!Array.isArray(records)) throw new TypeError('records must be an array');
  if (!['fact', 'preference'].includes(kind)) throw new TypeError('kind must be fact or preference');
  validateScope(sourceScope);
  const scoped = records.filter(item => isWithinSourceScope(item, sourceScope)).map(normalizeEvidence);
  let eligible = scoped.filter(item => item.status !== 'unverified');
  if (kind === 'preference') eligible = eligible.filter(item => item.explicit && item.status === 'confirmed');
  const confirmed = eligible.filter(item => item.status === 'confirmed');
  if (confirmed.length) eligible = confirmed;
  if (!eligible.length) return unresolved('NO_VERIFIED_EVIDENCE', scoped, decisionRelevant);
  const ids = new Map();
  const unique = [];
  for (const record of eligible) {
    if (record.id && ids.has(record.id)) {
      if (semanticKey(ids.get(record.id)) !== semanticKey(record)) {
        return unresolved('ID_COLLISION', [ids.get(record.id), record], decisionRelevant);
      }
      continue;
    }
    if (record.id) ids.set(record.id, record);
    unique.push(record);
  }
  if (hasSupersessionCycle(unique)) return unresolved('SUPERSESSION_CYCLE', unique, decisionRelevant);
  const replaced = new Set(unique.flatMap(item => item.supersedes));
  const active = unique.filter(item => !item.id || !replaced.has(item.id));
  const timeField = kind === 'preference' ? 'issuedAt' : 'asOf';
  const dated = active.map(item => temporalBounds(item[timeField])).filter(Boolean);
  const latestStart = dated.length ? Math.max(...dated.map(item => item.start)) : null;
  const latest = active.filter(item => {
    const bounds = temporalBounds(item[timeField]);
    return !bounds || latestStart === null || bounds.end >= latestStart;
  });
  if (new Set(latest.map(item => JSON.stringify(item.value))).size > 1) {
    return unresolved(latest.some(item => item[timeField] === null) ? 'UNDATED_CONFLICT' : 'CONFLICT', latest, decisionRelevant);
  }
  const chosen = [...latest].sort((a, b) =>
    (temporalBounds(b[timeField])?.start ?? -Infinity) - (temporalBounds(a[timeField])?.start ?? -Infinity))[0];
  return {
    value: jsonValue(chosen.value), status: chosen.status, sourceKind: chosen.sourceKind,
    asOf: chosen.asOf, receivedAt: chosen.receivedAt, occurredAt: chosen.occurredAt, issuedAt: chosen.issuedAt,
    sourceRefs: [...new Set(latest.map(item => item.sourceRef))],
    evidenceIds: [...new Set(latest.map(item => item.id).filter(Boolean))],
    assumptions: [...new Set(latest.flatMap(item => item.assumptions))],
    reason: chosen[timeField] === null ? 'UNDATED_EVIDENCE' : 'RESOLVED',
    needsVerification: false, requiresClarification: false, conflicts: [], issues: [],
  };
}

export function resolveCurrentFact(records = [], options = {}) {
  return resolveEvidence(records, { ...options, kind: 'fact' });
}

export function resolvePreference(records = [], options = {}) {
  return resolveEvidence(records, { ...options, kind: 'preference' });
}

/**
 * Each stage needs its own scoped receipt. Tests, save receipts, and deployment
 * receipts cannot stand in for one another. taskId + targetId bind the projection
 * to the requested task and artifact/revision; missing binding proves no stage.
 */
export function projectCompletion(receipts = [], { taskId = null, targetId = null, sourceScope = null } = {}) {
  if (!Array.isArray(receipts)) throw new TypeError('receipts must be an array');
  validateScope(sourceScope);
  const bound = typeof taskId === 'string' && taskId.length > 0 && typeof targetId === 'string' && targetId.length > 0;
  const scoped = bound ? receipts.filter(item => item.taskId === taskId && item.targetId === targetId &&
    isWithinSourceScope(item, sourceScope)) : [];
  const stages = Object.fromEntries(Object.entries(COMPLETION_STAGES).map(([stage, label]) => {
    const records = scoped.filter(item => item.stage === stage).map(item => ({
      ...item, value: ['success', 'failed', 'unknown'].includes(item.outcome) ? item.outcome : 'unknown',
      // Missing proof is never promoted from a successful outcome string alone.
      status: typeof item.id === 'string' && item.id.trim() && typeof item.evidenceRef === 'string' && item.evidenceRef.trim()
        ? (item.status ?? item.confirmation) : 'unverified',
      confirmation: undefined,
      asOf: item.observedAt ?? item.asOf ?? null,
    }));
    const resolved = resolveCurrentFact(records, { sourceScope, decisionRelevant: false });
    const complete = resolved.status === 'confirmed' && resolved.value === 'success';
    const proof = records.filter(item => resolved.evidenceIds.includes(item.id) && item.outcome === 'success')
      .map(item => item.evidenceRef);
    return [stage, {
      stage, complete, label: complete ? label : '진행 중 / 확인 필요',
      state: complete ? 'complete' : resolved.value === 'failed' ? 'failed' : 'unverified',
      evidenceRefs: complete ? [...new Set(proof)] : [],
      observedAt: resolved.asOf, reason: bound ? resolved.reason : 'TASK_AND_TARGET_REQUIRED',
    }];
  }));
  return { taskId, targetId, stages, completedStages: Object.keys(stages).filter(stage => stages[stage].complete) };
}
