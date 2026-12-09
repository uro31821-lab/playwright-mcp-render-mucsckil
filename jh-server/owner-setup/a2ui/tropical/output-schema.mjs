/** SDK-compatible structured results; exact observations are strings, not floats. */
import {A2UI_VERSION, CATALOG_ID, RENDERER_VERSION, validateTropicalModel, validateSurface} from './renderer.js';

export function createTropicalOutputContract(z, {adapterVersion}) {
  if (typeof adapterVersion !== 'string' || !/^\d+\.\d+\.\d+$/.test(adapterVersion))
    throw new TypeError('A2UI_TROPICAL_OUTPUT_VERSION_REQUIRED');
  const text = max => z.string().min(1).max(max);
  const day = z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/);
  const instrumentId = text(80).regex(/^[A-Za-z0-9_.:-]+$/);
  const taskId = text(256), sourceRevision = text(256), sourceRef = text(2048);
  const exactValue = text(80).regex(/^(?:\d+(?:\.\d+)?|\d+\/[1-9]\d*)$/)
    .describe('Exact nonnegative integer, decimal or fraction as a string; never a rounded plotting number.');
  const wholeQuantity = text(80).regex(/^\d+$/);
  const stage = z.union([z.literal(5), z.literal(10), z.literal(20), z.literal(50)]);
  const evidenceRefs = z.array(sourceRef).max(100);
  const metric = z.object({
    id: z.enum(['close', 'sma5', 'sma10', 'sma20', 'sma50', 'sma150', 'sma200',
      'theoreticalQuantity', 'wholeShareQuantity']),
    label: text(200), value: exactValue.nullable(), unit: z.enum(['KRW', 'shares']),
    kind: z.enum(['observed', 'calculated', 'theoretical', 'unavailable'])
  }).strict();
  const instrument = z.object({
    id: instrumentId, label: text(200), market: text(40),
    quote: z.object({date: day.nullable(), value: exactValue.nullable(), sourceRef: sourceRef.nullable()}).strict(),
    metrics: z.array(metric).length(9),
    series: z.array(z.object({date: day, close: exactValue,
      plotValue: z.number().finite().positive().describe('Finite graph coordinate only; close remains the exact original value.'),
      sourceRef}).strict()).max(260),
    alignment: z.object({status: z.enum(['aligned', 'new_alignment', 'not_aligned', 'unverified']),
      label: text(500), formedOn: day.nullable(), evidenceRefs}).strict(),
    profit: z.object({status: z.enum(['signal', 'completed', 'none', 'unverified', 'no_active_cycle']),
      label: text(500), stages: z.array(stage).max(4), signalDate: day.nullable(),
      theoreticalQuantity: exactValue.nullable(), wholeShareQuantity: wholeQuantity.nullable(),
      requiresRoundingPolicy: z.boolean().nullable(), evidenceRefs}).strict(),
    execution: z.object({status: z.enum(['unknown', 'owner_reported', 'broker_verified', 'mixed']),
      label: text(500), events: z.array(z.object({sourceRef, date: day.nullable(), stage: stage.nullable(),
        state: z.enum(['unfilled', 'partial', 'completed', 'unknown']), quantity: exactValue.nullable(),
        verification: z.enum(['owner_reported', 'broker_verified'])}).strict()).max(100)}).strict(),
    sources: z.array(z.object({ref: sourceRef, label: text(300)}).strict()).max(40),
    notes: z.array(text(1500)).max(20)
  }).strict();
  const instruments = z.array(instrument).min(1).max(30);
  const modelFields = {taskId, sourceRevision, asOf: day, selectedInstrumentId: instrumentId, instruments};
  const model = z.object({schema: z.literal('jh.a2ui.tropical.v1'), ...modelFields,
    readOnly: z.literal(true), ordersEnabled: z.literal(false)}).strict();
  const dataModel = z.object({...modelFields, selected: instrument}).strict();
  const componentId = text(256).regex(/^[A-Za-z_][A-Za-z_0-9]*$/);
  const binding = z.object({'@path': z.string().regex(/^\//)}).strict();
  const fixedBinding = path => z.object({'@path': z.literal(path)}).strict();
  const component = (name, fields) => z.object({id: componentId, component: z.literal(name), ...fields}).strict();
  const components = z.array(z.union([
    component('Column', {children: z.array(componentId).max(128)}),
    component('Row', {children: z.array(componentId).max(128)}),
    component('Card', {child: componentId}),
    component('Text', {text: z.union([z.string().max(4000), binding]),
      variant: z.enum(['heading', 'subheading', 'body', 'caption']).optional()}),
    component('Button', {child: componentId, action: z.object({event: z.object({
      name: z.literal('select_instrument'),
      context: z.object({taskId, sourceRevision, instrumentId}).strict()
    }).strict()}).strict()}),
    ...['TropicalCard', 'TropicalSignals', 'TropicalTable', 'TropicalChart']
      .map(name => component(name, {instrument: fixedBinding('/selected')})),
    component('SourceLinks', {links: fixedBinding('/selected/sources')}),
    component('Notes', {notes: fixedBinding('/selected/notes')})
  ])).min(1).max(128);
  const envelope = z.object({version: z.literal(A2UI_VERSION), createSurface: z.object({
    surfaceId: text(256), catalogId: z.literal(CATALOG_ID), sendDataModel: z.literal(false),
    components, dataModel
  }).strict()}).strict();
  const payload = {
    model, a2ui: z.array(envelope).length(1), contextBinding: z.string().regex(/^[a-f0-9]{64}$/),
    provenance: z.object({renderer: z.literal('jh-a2ui-tropical-renderer@' + RENDERER_VERSION),
      adapter: z.literal('jh-a2ui-tropical-adapter@' + adapterVersion),
      protocol: z.literal('A2UI ' + A2UI_VERSION), sourceRevision}).strict()
  };
  const common = {readOnly: z.literal(true), writesState: z.literal(false),
    dispatchesTools: z.literal(false), ordersEnabled: z.literal(false)};
  // SDK 1.25.2 needs a root object and its client also validates structured errors.
  const schema = z.object({
    status: z.union([z.literal('ready'),
      z.enum(['owner_authorization_required', 'chat_session_required', 'invalid_tropical_request']),
      z.string().regex(/^A2UI_TROPICAL_[A-Z0-9_]{1,64}$/)]),
    ...common,
    ...Object.fromEntries(Object.entries(payload).map(([key, value]) => [key, value.optional()]))
  }).strict().describe('Read-only instrument result. Ready responses include the full model, A2UI surface, context binding and provenance. Errors contain only status and safety flags.');
  const ready = z.object({status: z.literal('ready'), ...common, ...payload}).strict();
  const validateReady = value => {
    const parsed = ready.parse(value);
    validateTropicalModel(parsed.model);
    validateSurface(parsed.a2ui[0], parsed.model);
    if (parsed.provenance.sourceRevision !== parsed.model.sourceRevision)
      throw new Error('A2UI_TROPICAL_OUTPUT_SOURCE_MISMATCH');
    return parsed;
  };
  return {schema, validateReady};
}
