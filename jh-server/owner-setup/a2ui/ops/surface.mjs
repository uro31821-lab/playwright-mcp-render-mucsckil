import {randomUUID} from 'node:crypto';
import {A2UI_VERSION, CATALOG_ID, makeDataModel, validateOpsModel} from './renderer.js';

/** This catalog has no workflow action; table controls select detail only. */
export function buildOpsSurface(model) {
  validateOpsModel(model);
  const components = [
    {id: 'root', component: 'Column', children: ['title', 'snapshot', 'counts', 'tasks', 'detail', 'sources']},
    {id: 'title', component: 'Text', text: '작업 진행표', variant: 'heading'},
    {id: 'snapshot', component: 'OpsSnapshot', snapshot: {'@path': '/snapshot'}},
    {id: 'counts', component: 'OpsCounts', summary: {'@path': '/summary'}},
    {id: 'tasks', component: 'OpsTaskTable', tasks: {'@path': '/tasks'}},
    {id: 'detail', component: 'OpsTaskDetail', task: {'@path': '/selected'}},
    {id: 'sources', component: 'SourceLinks', links: {'@path': '/sources'}},
  ];
  return {version: A2UI_VERSION, createSurface: {surfaceId: `ops_${randomUUID().replaceAll('-', '_')}`, catalogId: CATALOG_ID,
    sendDataModel: false, components, dataModel: makeDataModel(model, model.selectedTaskId)}};
}
