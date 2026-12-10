import {createDisplayedChoiceSchema} from '../numbered-choice.mjs';
/** Display inputs contain choices, never caller-supplied application evidence. */
import {makeAudioSchemas} from '../../ebiseo-audio-v05/audio-contract.mjs';
import {MODES, EFFECTS, INTENSITIES} from './vendor/camera/compile-settings.mjs';

export const DEVICE_MODEL_SCHEMA = 'jh.a2ui.device.v1';
export const DEVICE_SELECTION_SCHEMA = 'jh.a2ui.device-selection.v1';
export const ASSISTANT_LABELS = {camera: '카비서', audio: '이비서'};
export const MAX_DEVICE_REQUEST_BYTES = 128 * 1024;
export const OBSERVATION_STATES = ['not_requested', 'requested', 'accepted', 'waiting', 'applied', 'failed', 'unknown'];

function types(z) {
  const text = max => z.string().min(1).max(max).regex(/\S/u)
    .regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]*$/u);
  const id = text(200).regex(/^[^\r\n\t]+$/u).refine(x => !['__proto__', 'constructor', 'prototype'].includes(x));
  const digest = z.string().regex(/^[a-f0-9]{64}$/);
  const commandId = z.string().regex(/^[a-f0-9]{32}$/);
  const timestamp = text(48).regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/u);
  const sourceLink = z.object({ref: text(2048), label: text(500)}).strict();
  const sources = z.array(sourceLink).max(20);
  const fields = z.array(z.object({label: text(120), value: text(2000).nullable()}).strict()).max(20);
  const source = z.object({ref: text(2048), label: text(500), ownerScope: z.literal('personal-jh'),
    threadId: id, taskId: id, recordedAt: timestamp, observedAt: timestamp}).strict();
  const target = z.object({platform: z.literal('android'), deviceId: text(160).regex(/^[^\r\n\t]+$/u), label: text(200)}).strict();
  const displayTarget = target.omit({deviceId: true}).strict();
  const displayId = z.string().regex(/^device-[a-f0-9]{64}$/);
  const audioCommand = makeAudioSchemas(z).command.command;
  const settings = z.object({mode: z.enum(Object.keys(MODES)).nullable(),
    effects: z.array(z.enum(Object.keys(EFFECTS))).max(3), intensity: z.enum(INTENSITIES)}).strict();
  const option = {id, label: text(300), sources: sources.optional()};
  const cameraOption = z.object({...option, settings}).strict();
  const audioOption = z.object({...option, command: audioCommand}).strict();
  const observation = z.object({state: z.enum(OBSERVATION_STATES), label: text(200), detail: text(1000),
    optionId: id.nullable(), requestBinding: digest.nullable(), requestedAt: timestamp.nullable(),
    observedAt: timestamp.nullable(), checkedAt: timestamp, values: fields,
    nativeCode: text(100).regex(/^[A-Za-z0-9_:-]+$/u).nullable(), source: z.enum(['host_jobs', 'none']),
    automaticReplayAllowed: z.literal(false)}).strict();
  return {text, id, digest, commandId, timestamp, sourceLink, sources, fields, source, target, displayTarget,
    displayId, settings, audioCommand, cameraOption, audioOption, observation};
}

export function createDeviceRequestSchema(z) {
  const c = types(z);
  const shared = {source: c.source, taskDigest: c.digest, target: c.target,
    selectedOptionId: c.id.nullable().optional(),
    execution: z.object({commandId: c.commandId, optionId: c.id}).strict().nullable().optional()};
  return z.discriminatedUnion('domain', [
    z.object({domain: z.literal('camera'), ...shared, options: z.array(c.cameraOption).min(1).max(20)}).strict(),
    z.object({domain: z.literal('audio'), ...shared, options: z.array(c.audioOption).min(1).max(20)}).strict()
  ]).describe('Existing camera or EQ choices for an explicitly identified Android target. Execution contains only an existing current command reference. Status, receipts and verification flags are never input fields.');
}

export function createDeviceModelSchema(z) {
  const c = types(z);
  return z.object({schema: z.literal(DEVICE_MODEL_SCHEMA), taskId: c.displayId, sourceRevision: c.digest,
    domain: z.enum(['camera', 'audio']), assistantLabel: z.enum(['카비서', '이비서']),
    source: c.source.extend({freshness: z.literal('snapshot_only'), freshnessLabel: c.text(300)}).strict(),
    target: c.displayTarget,
    options: z.array(z.object({id: c.id, label: c.text(300), fields: c.fields, sources: c.sources}).strict()).min(1).max(20),
    selectedOptionId: c.id.nullable(), observation: c.observation,
    readOnly: z.literal(true), authorizesExecution: z.literal(false), dispatchesTools: z.literal(false),
    changesPersistentState: z.literal(false)}).strict();
}

export function createDeviceSelectionSchema(z) {
  const c = types(z);
  return z.object({schema: z.literal(DEVICE_SELECTION_SCHEMA), taskId: c.displayId,
    sourceRevision: c.digest, contextBinding: c.digest, optionId: c.id,
    displayedChoice: createDisplayedChoiceSchema(z).optional()}).strict();
}

export function createDeviceResolutionSchema(z) {
  const c = types(z);
  const nativeArguments = z.union([
    z.object({device_id: c.text(160), task_digest: c.digest, request_text: c.text(160)}).strict(),
    z.object({device_id: c.text(160), task_digest: c.digest, command: c.audioCommand}).strict()
  ]);
  return z.object({status: z.literal('selection_checked_against_supplied_snapshot'),
    domain: z.enum(['camera', 'audio']), taskId: c.id, optionId: c.id, label: c.text(300), sourceRevision: c.digest,
    tool: z.enum(['life_android_camera_settings_v2', 'life_android_audio_command']), nativeArguments,
    requiresCurrentCommand: z.literal(true), requiresResultInspection: z.boolean(),
    nextAction: z.enum(['inspect_existing_result', 'existing_authorized_flow']),
    authorizesExecution: z.literal(false), externalExecutionAllowed: z.literal(false), automaticReplayAllowed: z.literal(false)
  }).strict();
}

export const createDeviceObservationSchema = z => types(z).observation;
