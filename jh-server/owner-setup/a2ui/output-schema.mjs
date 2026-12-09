/** Concrete structured output for the existing, read-only revenue view.
 * Keep the advertised root a ZodObject: SDK 1.25.2 does not publish a root
 * union/effect as an outputSchema. Errors share the four common fields;
 * validateReady separately requires and checks every successful payload field.
 */
import { A2UI_VERSION, CATALOG_ID, RENDERER_VERSION, validateRevenueModel, validateSurface } from './renderer.js';

export function createRevenueOutputContract(z, {adapterVersion}) {
  if (typeof adapterVersion !== 'string' || !/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(adapterVersion))
    throw new TypeError('A2UI_OUTPUT_ADAPTER_VERSION_REQUIRED');

  const text = max => z.string().min(1).max(max);
  const taskId = text(128).regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/);
  const sourceRevision = text(200);
  const month = z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])$/);
  const day = z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/);
  const numberOrNull = z.number().finite().nullable();
  const metric = z.object({
    id: z.enum(['revenue', 'actualWorkdays', 'totalWorkdays', 'dailyAverage',
      'monthForecast', 'priorYearRevenue', 'yearOnYear']),
    label: text(120),
    value: numberOrNull.describe('Unrounded display value; null means unavailable and is distinct from 0. Percent values already include multiplication by 100.'),
    unit: z.enum(['KRW', 'days', 'percent']),
    kind: z.enum(['actual', 'estimate', 'unavailable'])
  }).strict();
  const comparison = z.object({
    status: z.enum(['confirmed', 'zero_baseline', 'not_checked', 'not_found_in_read_sources',
      'final_total_unconfirmed', 'conflicting_totals', 'access_denied', 'read_failed',
      'scope_unconfirmed', 'date_required']),
    label: text(200),
    month,
    actual: z.number().finite().min(0).nullable(),
    changeRate: numberOrNull.describe('Ratio, so 0.1 means 10 percent. Null includes a missing or zero comparison baseline.'),
    basis: z.enum(['actual_vs_final_actual', 'no_current_forecast', 'forecast_vs_final_actual']).nullable()
  }).strict();
  const source = z.object({ref: text(1024), label: text(300)}).strict();
  const periodFields = {
    id: month, label: text(80), through: day,
    comparison,
    sources: z.array(source).max(30),
    notes: z.array(z.string().max(1500)).max(30)
  };
  const period = z.union([
    z.object({...periodFields, kind: z.literal('current'),
      status: z.enum(['calculated', 'not_started', 'no_workdays', 'workdays_required', 'check_workdays']),
      metrics: z.array(metric).length(7)}).strict(),
    z.object({...periodFields, kind: z.literal('closed'), status: z.literal('closed'),
      metrics: z.array(metric).length(5)}).strict()
  ]);
  const periods = z.array(period).min(1).max(12);
  const modelFields = {taskId, sourceRevision, asOf: day, selectedPeriod: month, periods};
  const model = z.object({schema: z.literal('jh.a2ui.revenue.v1'), ...modelFields,
    readOnly: z.literal(true)}).strict();
  const dataModel = z.object({...modelFields, selected: period}).strict();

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
      name: z.literal('select_period'),
      context: z.object({taskId, sourceRevision, periodId: month}).strict()
    }).strict()}).strict()}),
    component('RevenueMetrics', {metrics: fixedBinding('/selected/metrics')}),
    component('RevenueComparison', {comparison: fixedBinding('/selected/comparison')}),
    component('RevenueChart', {period: fixedBinding('/selected')}),
    component('RevenueTable', {metrics: fixedBinding('/selected/metrics')}),
    component('SourceLinks', {links: fixedBinding('/selected/sources')}),
    component('Notes', {notes: fixedBinding('/selected/notes')})
  ])).min(1).max(128);
  const envelope = z.object({
    version: z.literal(A2UI_VERSION),
    createSurface: z.object({
      surfaceId: text(256), catalogId: z.literal(CATALOG_ID),
      sendDataModel: z.literal(false), components, dataModel
    }).strict()
  }).strict();
  const payload = {
    model,
    a2ui: z.array(envelope).length(1),
    contextBinding: z.string().regex(/^[a-f0-9]{64}$/),
    provenance: z.object({
      calculator: z.literal('JH revenue 466'),
      renderer: z.literal('jh-a2ui-renderer@' + RENDERER_VERSION),
      adapter: z.literal('jh-a2ui-revenue-adapter@' + adapterVersion),
      protocol: z.literal('A2UI ' + A2UI_VERSION), sourceRevision
    }).strict()
  };
  const common = {readOnly: z.literal(true), writesState: z.literal(false), dispatchesTools: z.literal(false)};
  const schema = z.object({
    status: z.union([
      z.literal('ready'),
      z.enum(['owner_authorization_required', 'chat_session_required', 'invalid_revenue_request']),
      z.string().regex(/^[A-Z0-9_]{3,80}$/)
    ]),
    ...common,
    ...Object.fromEntries(Object.entries(payload).map(([key, value]) => [key, value.optional()]))
  }).strict().describe('Read-only revenue result. A ready result contains model, a2ui, contextBinding and provenance; an error has only status and the three read-only flags.');
  const ready = z.object({status: z.literal('ready'), ...common, ...payload}).strict();

  const validateReady = value => {
    const parsed = ready.parse(value);
    validateRevenueModel(parsed.model);
    validateSurface(parsed.a2ui[0], parsed.model);
    if (parsed.provenance.sourceRevision !== parsed.model.sourceRevision)
      throw new Error('A2UI_OUTPUT_SOURCE_REVISION_MISMATCH');
    return parsed;
  };
  return {schema, validateReady};
}
