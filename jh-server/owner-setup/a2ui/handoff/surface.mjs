import {randomUUID} from 'node:crypto';
import {A2UI_VERSION, CATALOG_ID, makeDataModel, validateHandoffModel} from './renderer.js';

export function buildHandoffSurface(model) {
  validateHandoffModel(model);
  const components = [
    {id: 'root', component: 'Column', children: ['title', 'snapshot', 'records', 'actions', 'detail', 'review', 'sources']},
    {id: 'title', component: 'Text', text: '같은 업무 이어가기', variant: 'heading'},
    {id: 'snapshot', component: 'HandoffSnapshot', snapshot: {'@path': '/snapshot'}, subject: {'@path': '/subject'}, safety: {'@path': '/safety'}},
    {id: 'records', component: 'HandoffRecords', records: {'@path': '/records'}},
    {id: 'actions', component: 'HandoffActions', actions: {'@path': '/actions'}},
    {id: 'detail', component: 'HandoffDetail', action: {'@path': '/selected'}},
    {id: 'review', component: 'HandoffReview', action: {'@path': '/selected'}},
    {id: 'sources', component: 'SourceLinks', links: {'@path': '/sources'}},
  ];
  return {version: A2UI_VERSION, createSurface: {surfaceId: `handoff_${randomUUID().replaceAll('-', '_')}`,
    catalogId: CATALOG_ID, sendDataModel: false, components, dataModel: makeDataModel(model, model.selectedActionId)}};
}
