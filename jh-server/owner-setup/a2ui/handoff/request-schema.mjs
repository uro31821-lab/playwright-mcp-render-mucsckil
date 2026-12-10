import {createDisplayedChoiceSchema} from '../numbered-choice.mjs';
/** Source contracts only. Station receipts can never be supplied by the caller. */
import {createPickleRequestSchema} from './pickle-projection.mjs';
export const HANDOFF_MODEL_SCHEMA = 'jh.a2ui.handoff.v1';
export const HANDOFF_SELECTION_SCHEMA = 'jh.a2ui.handoff-selection.v1';
export const MAX_HANDOFF_REQUEST_BYTES = 512 * 1024;
export const HANDOFF_STATES = ['info','pending','waiting_user','ready','unconfirmed','closed','completed_record','partial','failed','expired'];
export const HANDOFF_INTENTS = ['inspect_result','open_user_surface','review_changed_terms','continue_task'];

export function handoffTypes(z) {
  const text = max => z.string().min(1).max(max).regex(/\S/u)
    .regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]*$/u);
  const id = text(200).regex(/^[^\r\n\t]+$/u).refine(x => !['__proto__','prototype','constructor'].includes(x));
  const digest = z.string().regex(/^[a-f0-9]{64}$/);
  const uuid = z.string().uuid();
  const timestamp = text(48).regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/u);
  const sourceLink = z.object({ref:text(4096),label:text(300)}).strict();
  const sources = z.array(sourceLink).max(20);
  const fields = z.array(z.object({label:text(300),value:text(2000).nullable()}).strict()).max(20);
  const source = z.object({ref:text(4096),label:text(300),recordedAt:timestamp.nullable(),observedAt:timestamp,
    kind:z.enum(['station_records','supplied_report']),freshnessLabel:text(300)}).strict();
  const subject = z.object({label:text(300),kind:z.enum(['checkout','support','refund'])}).strict();
  const record = z.object({id,label:text(300),state:z.enum(HANDOFF_STATES),statusLabel:text(300),detail:text(65536),
    recordedAt:timestamp.nullable(),checkedAt:timestamp,fields,sources}).strict();
  const action = z.object({id,label:text(300),intent:z.enum(HANDOFF_INTENTS),detail:text(2000),fields,sources}).strict();
  const safety = z.object({requiresResultInspection:z.boolean(),requiresNewReview:z.boolean(),userControlsRequired:z.boolean(),
    currentExternalResultVerified:z.literal(false),automaticReplayAllowed:z.literal(false)}).strict();
  return {text,id,digest,uuid,timestamp,sourceLink,sources,fields,source,subject,record,action,safety};
}

export function createHandoffRequestSchema(z) {
  const t = handoffTypes(z);
  return z.union([
    z.object({domain:z.literal('station'),jobId:t.uuid,channelId:t.digest.nullable().optional()}).strict(),
    createPickleRequestSchema(z)
  ]).describe('Existing Station job reference or the unchanged output of supportFollow/refundTrace. No credentials, payment instructions, receipt overrides or execution grant.');
}

/** Compact, earlier server-issued comparison evidence; never a selection. */
export function createStationProgressSnapshotSchema(z) {
  const t=handoffTypes(z);
  return z.object({schema:z.literal('jh.a2ui.station-progress.v1'),
    taskId:z.string().regex(/^handoff-[a-f0-9]{64}$/),sourceRevision:t.digest,
    observedAt:t.timestamp,connectionConfirmed:z.boolean(),
    records:z.array(z.object({id:t.id,label:t.text(300),state:z.enum(HANDOFF_STATES),
      statusLabel:t.text(300),recordedAt:t.timestamp.nullable(),recordDigest:t.digest}).strict()).min(1).max(20),
    signature:t.digest}).strict()
    .describe('이전에 반환된 같은 대화의 Station 진행 기록 비교 자료. 인증이나 실행 승인이 아닙니다.');
}

export function createHandoffModelSchema(z) {
  const t = handoffTypes(z);
  return z.object({schema:z.literal(HANDOFF_MODEL_SCHEMA),taskId:z.string().regex(/^handoff-[a-f0-9]{64}$/),sourceRevision:t.digest,
    domain:z.enum(['station','pickle']),assistantLabel:z.literal('비서관리비서'),source:t.source,subject:t.subject,
    records:z.array(t.record).min(1).max(20),actions:z.array(t.action).max(8),selectedActionId:t.id.nullable(),safety:t.safety,
    readOnly:z.literal(true),authorizesExecution:z.literal(false),dispatchesTools:z.literal(false)}).strict();
}

export function createHandoffSelectionSchema(z) {
  const t = handoffTypes(z);
  return z.object({schema:z.literal(HANDOFF_SELECTION_SCHEMA),taskId:z.string().regex(/^handoff-[a-f0-9]{64}$/),
    sourceRevision:t.digest,contextBinding:t.digest,actionId:t.id,
    displayedChoice:createDisplayedChoiceSchema(z).optional()}).strict();
}

export function createOriginalHandoffResolutionSchema(z) {
  const t = handoffTypes(z);
  return z.discriminatedUnion('kind',[
    z.object({kind:z.literal('station_status'),tool:z.literal('jh_station_checkout_status'),arguments:z.object({jobId:t.uuid}).strict()}).strict(),
    z.object({kind:z.literal('station_phone'),tool:z.literal('jh_station_phone'),arguments:z.object({operation:z.literal('open'),jobId:t.uuid}).strict()}).strict(),
    z.object({kind:z.literal('pickle_source_review'),producer:z.enum(['support_follow','refund_trace']),sourceRef:t.text(4096),
      threadId:t.id,taskId:t.id,conditionRevision:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),requiresResultInspection:z.literal(true)}).strict()
  ]);
}

export function createHandoffResolutionSchema(z) {
  const t = handoffTypes(z);
  return z.object({status:z.literal('selection_checked_against_current_source'),domain:z.enum(['station','pickle']),
    taskId:z.string().regex(/^handoff-[a-f0-9]{64}$/),actionId:t.id,label:t.text(300),sourceRevision:t.digest,
    resolution:createOriginalHandoffResolutionSchema(z),requiresResultInspection:z.boolean(),requiresNewReview:z.boolean(),
    userControlsRequired:z.boolean(),currentExternalResultVerified:z.literal(false),authorizesExecution:z.literal(false),
    externalExecutionAllowed:z.literal(false),automaticReplayAllowed:z.literal(false)}).strict();
}
