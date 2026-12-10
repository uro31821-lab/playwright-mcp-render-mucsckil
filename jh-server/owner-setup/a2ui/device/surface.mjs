import {randomUUID} from 'node:crypto';
import {A2UI_VERSION, CATALOG_ID, makeDataModel, validateDeviceModel} from './renderer.js';

export function buildDeviceSurface(model) {
  validateDeviceModel(model);
  const components = [
    {id: 'root', component: 'Column', children: ['title', 'snapshot', 'options', 'detail', 'review', 'observation', 'sources']},
    {id: 'title', component: 'Text', text: '설정 선택과 기기 응답', variant: 'heading'},
    {id: 'snapshot', component: 'DeviceSnapshot', snapshot: {'@path': '/snapshot'}, target: {'@path': '/target'}},
    {id: 'options', component: 'DeviceOptions', options: {'@path': '/options'}},
    {id: 'detail', component: 'DeviceDetail', option: {'@path': '/selected'}},
    {id: 'review', component: 'DeviceReview', option: {'@path': '/selected'}},
    {id: 'observation', component: 'DeviceObservation', observation: {'@path': '/observation'}},
    {id: 'sources', component: 'SourceLinks', links: {'@path': '/sources'}},
  ];
  return {version: A2UI_VERSION, createSurface: {surfaceId: `device_${randomUUID().replaceAll('-', '_')}`,
    catalogId: CATALOG_ID, sendDataModel: false, components, dataModel: makeDataModel(model, model.selectedOptionId)}};
}
