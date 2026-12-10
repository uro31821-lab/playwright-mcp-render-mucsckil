import {randomUUID} from 'node:crypto';
import {A2UI_VERSION, CATALOG_ID, makeDataModel, validateTropicalModel} from './renderer.js';

/** Independent, read-only stock surface. No order action belongs to this catalog. */
export function buildTropicalSurface(model) {
  validateTropicalModel(model);
  const components = [
    {id: 'root', component: 'Column', children: ['title', 'instruments', 'instrument_title', 'as_of', 'table', 'signals', 'chart', 'sources', 'notes']},
    {id: 'title', component: 'Text', text: '종목 자료', variant: 'heading'},
    {id: 'instruments', component: 'Row', children: model.instruments.map((_, index) => `instrument_${index}`)},
    {id: 'instrument_title', component: 'Text', text: {'@path': '/selected/label'}, variant: 'subheading'},
    {id: 'as_of', component: 'Text', text: {'@path': '/asOf'}, variant: 'caption'},
    {id: 'signals', component: 'TropicalSignals', instrument: {'@path': '/selected'}},
    {id: 'table', component: 'TropicalTable', instrument: {'@path': '/selected'}},
    {id: 'chart', component: 'TropicalChart', instrument: {'@path': '/selected'}},
    {id: 'sources', component: 'SourceLinks', links: {'@path': '/selected/sources'}},
    {id: 'notes', component: 'Notes', notes: {'@path': '/selected/notes'}},
    ...model.instruments.flatMap((instrument, index) => [
      {id: `instrument_${index}`, component: 'Button', child: `instrument_label_${index}`, action: {event: {name: 'select_instrument',
        context: {taskId: model.taskId, sourceRevision: model.sourceRevision, instrumentId: instrument.id}}}},
      {id: `instrument_label_${index}`, component: 'Text', text: instrument.label, variant: 'body'},
    ]),
  ];
  return {version: A2UI_VERSION, createSurface: {surfaceId: `tropical_${randomUUID().replaceAll('-', '_')}`, catalogId: CATALOG_ID,
    sendDataModel: false, components, dataModel: makeDataModel(model, model.selectedInstrumentId)}};
}
