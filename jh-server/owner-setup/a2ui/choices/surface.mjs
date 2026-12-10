import {randomUUID} from 'node:crypto';
import {A2UI_VERSION, CATALOG_ID, makeDataModel, validateChoicesModel} from './renderer.js';

export function buildChoicesSurface(model) {
  validateChoicesModel(model);
  const components = [
    {id: 'root', component: 'Column', children: ['title', 'snapshot', 'choices', 'detail', 'review', 'sources']},
    {id: 'title', component: 'Text', text: '후보 비교', variant: 'heading'},
    {id: 'snapshot', component: 'ChoiceSnapshot', snapshot: {'@path': '/snapshot'}},
    {id: 'choices', component: 'ChoiceTable', choices: {'@path': '/choices'}},
    {id: 'detail', component: 'ChoiceDetail', choice: {'@path': '/selected'}},
    {id: 'review', component: 'ChoiceReview', choice: {'@path': '/selected'}},
    {id: 'sources', component: 'SourceLinks', links: {'@path': '/sources'}},
  ];
  return {version: A2UI_VERSION, createSurface: {surfaceId: `choices_${randomUUID().replaceAll('-', '_')}`,
    catalogId: CATALOG_ID, sendDataModel: false, components, dataModel: makeDataModel(model, model.selectedChoiceId)}};
}
