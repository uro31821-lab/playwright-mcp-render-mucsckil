import {createDisplayedChoiceSchema} from '../numbered-choice.mjs';
/** Concrete display and handoff contracts for an existing hub MENU. */
export const ASSISTANT_LABELS = {food: '먹비서', shopping: '쇼핑비서', reservation: '예약비서'};
export const CHOICES_MODEL_SCHEMA = 'jh.a2ui.choices.v1';
export const CHOICES_SELECTION_SCHEMA = 'jh.a2ui.choice-selection.v1';
export const MAX_CHOICES_REQUEST_BYTES = 2 * 1024 * 1024;
export const CHOICES_JSON_FORBIDDEN_KEYS = ['__proto__', 'constructor', 'prototype'];
export const CHOICES_JSON_SENSITIVE_KEY = /^(?:password|passwd|secret|token|access[_-]?token|refresh[_-]?token|api[_-]?key|authorization|cookie|otp|pin|private[_-]?key|approval[_-]?grant|command[_-]?id|request[_-]?id)$/i;

function types(z) {
  const text = max => z.string().min(1).max(max).regex(/\S/u)
    .regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f]*$/u);
  const id = text(200).regex(/^[^\r\n\t]+$/u)
    .refine(value => !CHOICES_JSON_FORBIDDEN_KEYS.includes(value));
  const integer = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
  const timestamp = text(48).regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/u);
  const jsonKey = z.string().refine(key => !CHOICES_JSON_FORBIDDEN_KEYS.includes(key) && !CHOICES_JSON_SENSITIVE_KEY.test(key));
  const json = z.lazy(() => z.union([z.null(), z.boolean(), z.number().finite(), z.string().max(65536),
    z.array(json).max(5000), z.record(jsonKey, json).refine(value => Object.keys(value).length <= 5000)]));
  const sourceLink = z.object({ref: text(2048), label: text(500)}).strict();
  const fields = z.array(z.object({label: text(120), value: text(2000).nullable()}).strict()).max(20);
  const sources = z.array(sourceLink).max(20);
  const detail = z.object({choiceId: id, fields, sources}).strict();
  const source = z.object({ref: text(2048), label: text(500), ownerScope: z.literal('personal-jh'),
    threadId: id, activeTaskId: id, storeRevision: integer, recordedAt: timestamp, observedAt: timestamp}).strict();
  const mode = z.enum(['explain', 'assist', 'execute']);
  const menu = z.object({id, threadId: id, createdAt: timestamp, sourceRef: text(500),
    choices: z.array(z.object({id, label: text(300), value: json}).strict()).min(1).max(20)}).strict();
  const pendingEffectIds = z.array(id).max(256);
  const task = z.object({id, label: text(200), lead: z.enum(['food', 'shopping', 'reservation']), threadId: id,
    status: z.enum(['active', 'awaiting_user', 'verifying']), mode, conditionRevision: integer, menu, pendingEffectIds}).strict();
  const workflow = z.object({taskId: id, threadId: id, menuId: id, menuSourceRef: text(500),
    menuCreatedAt: timestamp, conditionRevision: integer, storeRevision: integer}).strict();
  const digest = z.string().regex(/^[a-f0-9]{64}$/);
  const displayId = z.string().regex(/^choices-[a-f0-9]{64}$/);
  const resolverInput = z.object({threadId: id, taskId: id, menuId: id, choiceId: id}).strict();
  return {text, id, integer, timestamp, json, fields, sources, detail, source, mode, task,
    workflow, digest, displayId, resolverInput, pendingEffectIds};
}

export function createChoicesRequestSchema(z) {
  const c = types(z);
  return z.object({domain: z.enum(['food', 'shopping', 'reservation']), source: c.source, task: c.task,
    details: z.array(c.detail).max(20).optional(), selectedChoiceId: c.id.nullable().optional()}).strict()
    .describe('Read-only projection of the currently active original task and MENU. Opaque values are original hub data, never inferred. Display details are supplied facts only.');
}

export function createChoicesModelSchema(z) {
  const c = types(z);
  return z.object({schema: z.literal(CHOICES_MODEL_SCHEMA), taskId: c.displayId, sourceRevision: c.digest,
    domain: z.enum(['food', 'shopping', 'reservation']), assistantLabel: z.enum(['먹비서', '쇼핑비서', '예약비서']),
    source: c.source.extend({freshness: z.literal('snapshot_only'), freshnessLabel: c.text(300)}).strict(),
    workflow: c.workflow.extend({mode: c.mode, pendingEffectIds: c.pendingEffectIds}).strict(),
    choices: z.array(z.object({id: c.id, label: c.text(300), fields: c.fields, sources: c.sources}).strict()).min(1).max(20),
    selectedChoiceId: c.id.nullable(), readOnly: z.literal(true), authorizesExecution: z.literal(false),
    dispatchesTools: z.literal(false), changesPersistentState: z.literal(false)}).strict();
}

export function createChoicesSelectionSchema(z) {
  const c = types(z);
  return z.object({schema: z.literal(CHOICES_SELECTION_SCHEMA), taskId: c.displayId,
    sourceRevision: c.digest, contextBinding: c.digest, workflow: c.workflow, choiceId: c.id,
    displayedChoice: createDisplayedChoiceSchema(z).optional()}).strict();
}

export function createChoicesResolutionSchema(z) {
  const c = types(z);
  return z.object({status: z.literal('selection_checked_against_supplied_snapshot'),
    taskId: c.id, menuId: c.id, choiceId: c.id, label: c.text(300), value: c.json, mode: c.mode,
    requiresResultInspection: z.boolean(), pendingEffectIds: c.pendingEffectIds,
    nextAction: z.enum(['inspect_result', 'host_review']), authorizesExecution: z.literal(false),
    externalExecutionAllowed: z.literal(false), resolverInput: c.resolverInput}).strict();
}
