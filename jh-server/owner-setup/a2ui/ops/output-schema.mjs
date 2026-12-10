/** Concrete SDK 1.25.2 output contract sharing the checked projection schema. */
import {createOpsModelSchema} from './request-schema.mjs';
import {A2UI_VERSION, CATALOG_ID, RENDERER_VERSION, validateOpsModel, validateSurface} from './renderer.js';

export function createOpsOutputContract(z, {adapterVersion}) {
  if (typeof adapterVersion !== 'string' || !/^\d+\.\d+\.\d+$/.test(adapterVersion))
    throw new TypeError('A2UI_OPS_OUTPUT_VERSION_REQUIRED');
  const text = max => z.string().min(1).max(max);
  const model = createOpsModelSchema(z);
  const shape = model.shape;
  const task = shape.tasks.element;
  // A selected card can contain 256 steps and effects with 32 references each,
  // plus effect originals and user reports. Preserve that bounded union.
  const sources = z.array(z.object({ref: text(2048), label: text(500)}).strict()).max(20000);
  const dataModel = z.object({taskId: shape.taskId, sourceRevision: shape.sourceRevision,
    selectedTaskId: shape.selectedTaskId, snapshot: shape.source, summary: shape.summary,
    tasks: shape.tasks, selected: task.nullable(), sources}).strict();
  const componentId = text(256).regex(/^[A-Za-z_][A-Za-z_0-9]*$/);
  const binding = z.object({'@path': z.string().regex(/^\//)}).strict();
  const fixedBinding = path => z.object({'@path': z.literal(path)}).strict();
  const component = (name, fields) => z.object({id: componentId, component: z.literal(name), ...fields}).strict();
  const components = z.array(z.union([
    component('Column', {children: z.array(componentId).max(128)}),
    component('Text', {text: z.union([z.string().max(4000), binding]),
      variant: z.enum(['heading', 'subheading', 'body', 'caption']).optional()}),
    component('OpsSnapshot', {snapshot: fixedBinding('/snapshot')}),
    component('OpsCounts', {summary: fixedBinding('/summary')}),
    component('OpsTaskTable', {tasks: fixedBinding('/tasks')}),
    component('OpsTaskDetail', {task: fixedBinding('/selected')}),
    component('SourceLinks', {links: fixedBinding('/sources')})
  ])).min(1).max(128);
  const envelope = z.object({version: z.literal(A2UI_VERSION), createSurface: z.object({
    surfaceId: text(256), catalogId: z.literal(CATALOG_ID), sendDataModel: z.literal(false),
    components, dataModel
  }).strict()}).strict();
  const payload = {model, a2ui: z.array(envelope).length(1),
    contextBinding: z.string().regex(/^[a-f0-9]{64}$/),
    provenance: z.object({renderer: z.literal('jh-a2ui-ops-renderer@' + RENDERER_VERSION),
      adapter: z.literal('jh-a2ui-ops-adapter@' + adapterVersion),
      protocol: z.literal('A2UI ' + A2UI_VERSION), sourceRevision: shape.sourceRevision}).strict()};
  const common = {readOnly: z.literal(true), writesState: z.literal(false),
    dispatchesTools: z.literal(false), authorizesExecution: z.literal(false)};
  // The registered schema must be a root object. The real SDK validates both
  // ready results and structured errors; success completeness is checked below.
  const schema = z.object({status: z.union([z.literal('ready'),
    z.enum(['owner_authorization_required', 'chat_session_required', 'invalid_ops_request']),
    z.string().regex(/^A2UI_OPS_[A-Z0-9_]{1,64}$/)]), ...common,
    ...Object.fromEntries(Object.entries(payload).map(([key, value]) => [key, value.optional()]))
  }).strict().describe('Read-only existing manager projection. Ready results include the matching model, surface, context binding and provenance. Errors contain status and safety flags only.');
  const ready = z.object({status: z.literal('ready'), ...common, ...payload}).strict();
  const validateReady = value => {
    const parsed = ready.parse(value);
    validateOpsModel(parsed.model);
    validateSurface(parsed.a2ui[0], parsed.model);
    if (parsed.provenance.sourceRevision !== parsed.model.sourceRevision)
      throw new Error('A2UI_OPS_OUTPUT_SOURCE_MISMATCH');
    return parsed;
  };
  return {schema, validateReady};
}
