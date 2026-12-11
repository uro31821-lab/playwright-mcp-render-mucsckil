/** Contracts for an existing manager.view reply. No ledger/event input or actions. */
export const OPS_MODEL_SCHEMA = 'jh.a2ui.ops.v1';
export const OPS_STATUSES = ['active', 'awaiting_user', 'verifying', 'paused', 'canceled', 'completed'];
export const OPS_STATUS_LABELS = {active: '진행 준비', awaiting_user: '사용자 응답 대기',
  verifying: '검증 단계', paused: '중단', canceled: '취소', completed: '작업 기록상 완료'};
export const MAX_OPS_TASKS = 30;
export const MAX_OPS_REQUEST_BYTES = 2 * 1024 * 1024;
// Fixed ASCII chunks limit the size of each transport string. The decoded
// byte limit remains identical to the original request contract.
export const OPS_ENVELOPE_CHUNK_CHARS = 8192;
export const MAX_OPS_ENVELOPE_ENCODED_CHARS = 4 * Math.ceil(MAX_OPS_REQUEST_BYTES / 3);
export const MAX_OPS_ENVELOPE_CHUNKS = Math.ceil(MAX_OPS_ENVELOPE_ENCODED_CHARS / OPS_ENVELOPE_CHUNK_CHARS);

function contracts(z) {
  const text = max => z.string().min(1).max(max).regex(/[^\s]/u)
    .regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]*$/u);
  const identifier = text(200).regex(/^[^\r\n\t]+$/u);
  const integer = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
  const time = text(48).regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/u);
  const dateOrTime = text(48).regex(/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2}))?$/u);
  const ref = text(500), refs = z.array(ref).max(32);
  const availability = z.enum(['available', 'unavailable', 'unconfirmed']);
  const role = z.object({id: identifier, label: text(300).nullable(), availability}).strict();
  // The manager's optional assignment review has versioned nested provenance.
  // It remains opaque read-only data; model.mjs also bounds depth, nodes, bytes
  // and rejects unsafe JSON. No decision is dispatched or reconstructed here.
  const json = z.lazy(() => z.union([z.null(), z.boolean(), z.number().finite(),
    z.string().max(65536), z.array(json).max(512), z.record(json)]));
  const assignmentReview = z.object({status: z.enum(['unobserved', 'reviewed']),
    label: text(2000), reason: text(200).optional(), checkpoint: z.literal('before').optional(),
    decision: z.record(json).optional(), assignment: z.record(json).optional(),
    inhibition: z.record(json).nullable().optional(), tools: z.record(json).optional(),
    outcome: z.record(json).optional(), authorizesExecution: z.literal(false)}).strict();
  const card = z.object({title: text(200), owner: text(300), statusLabel: text(100),
    resultNotice: text(2000).nullable(), reviewNotice: text(2000).nullable(),
    currentStep: text(2000).nullable(), nextStep: text(2000).nullable(),
    nextStepUsable: z.boolean(), nextActionLabel: text(2000),
    binding: z.object({taskId: identifier, threadId: identifier,
      conditionRevision: integer, storeRevision: integer}).strict(),
    completedSteps: z.array(z.object({id: identifier, label: text(500), valid: z.boolean(),
      completedAt: time, evidenceRefs: refs.min(1)}).strict()).max(256),
    completionEvidenceRefs: refs,
    effects: z.array(z.object({id: identifier, description: text(1000),
      status: z.enum(['pending', 'unknown', 'success', 'failed']), evidenceRefs: refs,
      sourceRef: ref, conditionRevision: integer, updatedAt: time,
      matchesCurrentConditions: z.boolean()}).strict()).max(256),
    menuRef: z.object({id: identifier, threadId: identifier, usableHere: z.boolean()}).strict().nullable(),
    userReports: z.array(z.object({summary: text(1000), at: time, sourceRef: ref}).strict()).max(256),
    verifiesSourceTruth: z.literal(false), authorizesExecution: z.literal(false),
    changesPersistentState: z.literal(false), assignmentReview: assignmentReview.optional()}).strict();
  const nextAction = z.enum(['inspect_result', 'none', 'activate_selected_task', 'explicit_resume',
    'check_lead_availability', 'host_review']);
  const rowFields = {id: identifier, status: z.enum(OPS_STATUSES), sameThread: z.boolean(),
    activeHere: z.boolean(), lead: role, helpers: z.array(role).max(32), updatedAt: time,
    requiresReview: z.boolean(), requiresResultInspection: z.boolean(), receiptRecoveryOnly: z.boolean(),
    requiresUserRequest: z.boolean(), nextAction, mayResume: z.literal(false), card};
  const task = z.object(rowFields).strict();
  const inputTask = z.object({...rowFields, label: text(200), goal: text(2000), threadId: identifier,
    mode: z.enum(['explain', 'assist', 'execute']), currentStep: text(2000).nullable(),
    nextStep: text(2000).nullable(), pendingEffects: z.array(z.object({id: identifier,
      status: z.enum(['pending', 'unknown']), threadId: identifier}).strict()).max(256)}).strict();
  const capability = z.object({id: identifier, label: text(300), skill: text(300).nullable(),
    requiresCapability: text(300).nullable(), availability: z.object({status: availability,
      missingSkills: z.array(text(300)).max(32), missingCapabilities: z.array(text(300)).max(32)}).strict(),
    operations: z.object({status: z.enum(['완료', '검증 필요', '실사용 미확인', '잠정중지']).nullable(),
      evidenceState: z.enum(['confirmed', 'unconfirmed']), lastConfirmed: text(2000).nullable(),
      remainingVerification: text(4000).nullable(), verificationScope: text(4000).nullable(),
      recordName: text(300).nullable(), binding: z.enum(['capability_id', 'exact_legacy_name']).nullable(),
      source: z.literal('supplied_registry').nullable()}).strict()}).strict();
  const capabilities = z.array(capability).max(200);
  const scope = z.object({source: z.literal('supplied_data_only'), ownerScope: z.literal('personal-jh'),
    threadId: identifier, taskRevision: integer, availabilityObserved: z.boolean(),
    registryReviewedAt: text(2000).nullable()}).strict();
  const view = z.object({schema: z.literal('jh.assistant-management-view.v1'), scope, capabilities,
    tasks: z.array(inputTask).max(MAX_OPS_TASKS), totalTasks: integer, omittedTasks: integer,
    activeTaskId: identifier.nullable(), authorizesExecution: z.literal(false),
    dispatchesTools: z.literal(false), stateChanged: z.literal(false),
    persistentStateChanged: z.literal(false)}).strict();
  const source = z.object({ref: text(2048), label: text(500), ownerScope: z.literal('personal-jh'),
    threadId: identifier, storeRevision: integer, recordedAt: dateOrTime.nullable(), observedAt: time,
    externalResultsCheckedAt: time.nullable(), latestStoreRevision: integer.nullable(),
    latestObservedAt: time.nullable()}).strict();
  return {text, identifier, integer, time, dateOrTime, view, source, task, capabilities};
}

/** Alternative transport of an existing compact JSON projection. The digest
 * detects transmission changes; it does not establish authorization or truth. */
export function createOpsRequestEnvelopeSchema(z) {
  const digest = z.string().regex(/^[a-f0-9]{64}$/)
    .describe('SHA-256 of the exact original UTF-8 JSON bytes, computed by the producer before transmission.');
  const plain = z.object({
    json: z.string().min(2).max(MAX_OPS_REQUEST_BYTES)
      .describe('Existing manager.view request serialized once with JSON.stringify; never reconstruct or edit the text.'),
    sha256: digest
  }).strict();
  const chunked = z.object({
    encoding: z.literal('utf8-base64-chunks'),
    chunks: z.array(z.string().min(4).max(OPS_ENVELOPE_CHUNK_CHARS))
      .min(1).max(MAX_OPS_ENVELOPE_CHUNKS)
      .describe('Standard padded Base64 of the same compact UTF-8 JSON bytes, split in order into 8192-character chunks except the final chunk. Generate programmatically; do not infer, repair or reorder chunks.'),
    sha256: digest
  }).strict();
  return z.union([plain,chunked]).describe('Optional lossless transport of the original read-only request. Use instead of request, never both. Plain JSON and chunked Base64 are mutually exclusive. No raw ledger, credentials, unauthorized data or execution instructions. Encoding is not encryption, authorization or a way to bypass access policy.');
}

export function createOpsRequestSchema(z) {
  const c = contracts(z);
  return z.object({view: c.view, source: c.source,
    selectedTaskId: c.identifier.nullable().optional()}).strict()
    .describe('Original read-only manager.view reply plus its source reference and independent record/read/result-check timestamps. Preserve cards and notices. No raw ledger, events, approvals or execution instructions.');
}

/** Optional earlier read-only request and the exact earlier result binding. */
export function createOpsPreviousSchema(z) {
  return z.object({request:createOpsRequestSchema(z),
    taskId:z.string().regex(/^ops-[a-f0-9]{64}$/),
    sourceRevision:z.string().regex(/^[a-f0-9]{64}$/),
    contextBinding:z.string().regex(/^[a-f0-9]{64}$/)}).strict()
    .describe('같은 대화에서 이전에 읽은 원장 요청과 당시 결과의 결속. 현재 조회로 이전 결속을 새로 만들지 않습니다.');
}

export function createOpsModelSchema(z) {
  const c = contracts(z);
  return z.object({schema: z.literal(OPS_MODEL_SCHEMA), taskId: c.text(100),
    sourceRevision: z.string().regex(/^[a-f0-9]{64}$/), selectedTaskId: c.identifier.nullable(),
    observedAt: c.time, sourceUpdatedAt: c.dateOrTime.nullable(),
    source: c.source.extend({freshness: z.enum(['snapshot_only', 'stale', 'revision_matched']),
      freshnessLabel: c.text(300)}).strict(), tasks: z.array(c.task).max(MAX_OPS_TASKS),
    summary: z.object({totalTasks: c.integer, shownTasks: c.integer, omittedTasks: c.integer,
      counts: z.array(z.object({status: z.enum(OPS_STATUSES), label: c.text(100),
        count: c.integer}).strict()).length(OPS_STATUSES.length)}).strict(),
    capabilities: c.capabilities, readOnly: z.literal(true), authorizesExecution: z.literal(false),
    dispatchesTools: z.literal(false), changesPersistentState: z.literal(false)}).strict();
}
