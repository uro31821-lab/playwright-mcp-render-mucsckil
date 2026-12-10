/** Strict MCP SDK root objects with separate complete success validation. */
import {createChoicesModelSchema, createChoicesResolutionSchema} from './request-schema.mjs';
import {A2UI_VERSION, CATALOG_ID, RENDERER_VERSION, validateChoicesModel, validateSurface} from './renderer.js';

const flags = z => ({readOnly: z.literal(true), writesState: z.literal(false),
  dispatchesTools: z.literal(false), authorizesExecution: z.literal(false)});
const errorStatus = z => z.union([
  z.enum(['owner_authorization_required', 'chat_session_required', 'invalid_choices_request']),
  z.string().regex(/^A2UI_CHOICES_[A-Z0-9_]{1,64}$/)
]);

export function createChoicesOutputContract(z, {adapterVersion}) {
  if (typeof adapterVersion !== 'string' || !/^\d+\.\d+\.\d+$/.test(adapterVersion))
    throw new TypeError('A2UI_CHOICES_OUTPUT_VERSION_REQUIRED');
  const text = max => z.string().min(1).max(max);
  const model = createChoicesModelSchema(z), shape = model.shape;
  const choice = shape.choices.element;
  const source = z.object({ref: text(2048), label: text(500)}).strict();
  const dataModel = z.object({taskId: shape.taskId, sourceRevision: shape.sourceRevision,
    domain: shape.domain, assistantLabel: shape.assistantLabel, snapshot: shape.source,
    choices: shape.choices, selectedChoiceId: shape.selectedChoiceId,
    selected: choice.nullable(), sources: z.array(source).max(22)}).strict();
  const componentId = text(256).regex(/^[A-Za-z_][A-Za-z_0-9]*$/);
  const binding = z.object({'@path': z.string().regex(/^\//)}).strict();
  const fixed = path => z.object({'@path': z.literal(path)}).strict();
  const component = (name, fields) => z.object({id: componentId, component: z.literal(name), ...fields}).strict();
  const components = z.array(z.union([
    component('Column', {children: z.array(componentId).max(32)}),
    component('Text', {text: z.union([z.string().max(4000), binding]),
      variant: z.enum(['heading', 'subheading', 'body', 'caption']).optional()}),
    component('ChoiceSnapshot', {snapshot: fixed('/snapshot')}),
    component('ChoiceTable', {choices: fixed('/choices')}),
    component('ChoiceDetail', {choice: fixed('/selected')}),
    component('ChoiceReview', {choice: fixed('/selected')}),
    component('SourceLinks', {links: fixed('/sources')})
  ])).min(1).max(32);
  const envelope = z.object({version: z.literal(A2UI_VERSION), createSurface: z.object({
    surfaceId: text(256), catalogId: z.literal(CATALOG_ID), sendDataModel: z.literal(false),
    components, dataModel
  }).strict()}).strict();
  const fields = {model, a2ui: z.array(envelope).length(1), contextBinding: z.string().regex(/^[a-f0-9]{64}$/),
    provenance: z.object({renderer: z.literal('jh-a2ui-choices-renderer@' + RENDERER_VERSION),
      adapter: z.literal('jh-a2ui-choices-adapter@' + adapterVersion),
      protocol: z.literal('A2UI ' + A2UI_VERSION), sourceRevision: shape.sourceRevision}).strict()};
  const schema = z.object({status: z.union([z.literal('ready'), errorStatus(z)]), ...flags(z),
    ...Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, value.optional()]))
  }).strict().describe('Original task-menu presentation. Ready responses contain the complete matching model, surface and owner/session binding; errors contain status and read-only flags.');
  const ready = z.object({status: z.literal('ready'), ...flags(z), ...fields}).strict();
  const validateReady = value => {
    const parsed = ready.parse(value);
    validateChoicesModel(parsed.model);
    validateSurface(parsed.a2ui[0], parsed.model);
    if (parsed.provenance.sourceRevision !== parsed.model.sourceRevision)
      throw new Error('A2UI_CHOICES_OUTPUT_SOURCE_MISMATCH');
    return parsed;
  };
  return {schema, validateReady};
}

export function createChoicesResolveOutputContract(z) {
  const resolution = createChoicesResolutionSchema(z);
  const successStatus = z.literal('selection_checked_against_supplied_snapshot');
  const schema = z.object({status: z.union([successStatus, errorStatus(z)]), ...flags(z), resolution: resolution.optional()})
    .strict().describe('Checks a user-confirmed choice against a freshly supplied current task-menu snapshot. Does not fetch the ledger, consume SELECT or authorize execution.');
  const resolved = z.object({status: successStatus, ...flags(z), resolution}).strict();
  return {schema, validateResolved: value => resolved.parse(value)};
}
