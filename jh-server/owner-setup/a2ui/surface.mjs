import { randomUUID } from 'node:crypto';
import { A2UI_VERSION, CATALOG_ID, makeDataModel, validateRevenueModel } from './renderer.js';

/** Build a single A2UI 1.0 envelope using only JH's pinned, read-only catalog. */
export function buildRevenueSurface(model) {
  validateRevenueModel(model);
  const periodButtons = model.periods.map((period, index) => `period_${index}`);
  const components = [
    { id: 'root', component: 'Column', children: ['title', 'description', 'periods', 'period_title', 'through', 'summary', 'comparison', 'chart', 'table', 'sources', 'notes'] },
    { id: 'title', component: 'Text', text: '매출비서', variant: 'heading' },
    { id: 'description', component: 'Text', text: '같은 원자료로 기간을 바꾸어 확인하세요.', variant: 'caption' },
    { id: 'periods', component: 'Row', children: periodButtons },
    { id: 'period_title', component: 'Text', text: { '@path': '/selected/label' }, variant: 'subheading' },
    { id: 'through', component: 'Text', text: { '@path': '/selected/through' }, variant: 'caption' },
    { id: 'summary', component: 'RevenueMetrics', metrics: { '@path': '/selected/metrics' } },
    { id: 'comparison', component: 'RevenueComparison', comparison: { '@path': '/selected/comparison' } },
    { id: 'chart', component: 'RevenueChart', period: { '@path': '/selected' } },
    { id: 'table', component: 'RevenueTable', metrics: { '@path': '/selected/metrics' } },
    { id: 'sources', component: 'SourceLinks', links: { '@path': '/selected/sources' } },
    { id: 'notes', component: 'Notes', notes: { '@path': '/selected/notes' } },
    ...model.periods.flatMap((period, index) => [
      { id: `period_${index}`, component: 'Button', child: `period_label_${index}`, action: { event: { name: 'select_period', context: { taskId: model.taskId, sourceRevision: model.sourceRevision, periodId: period.id } } } },
      { id: `period_label_${index}`, component: 'Text', text: period.label, variant: 'body' },
    ]),
  ];
  return {
    version: A2UI_VERSION,
    createSurface: {
      surfaceId: `revenue_${randomUUID().replaceAll('-', '_')}`,
      catalogId: CATALOG_ID,
      sendDataModel: false,
      components,
      dataModel: makeDataModel(model, model.selectedPeriod),
    },
  };
}
