/** Strict SDK root objects and full matching model/surface success contract. */
import {createDeviceModelSchema,createDeviceResolutionSchema} from './request-schema.mjs';
import {A2UI_VERSION,CATALOG_ID,RENDERER_VERSION,validateDeviceModel,validateSurface} from './renderer.js';
const flags=z=>({readOnly:z.literal(true),writesState:z.literal(false),dispatchesTools:z.literal(false),authorizesExecution:z.literal(false)});
const errorStatus=z=>z.union([z.enum(['owner_authorization_required','chat_session_required','invalid_device_request']),z.string().regex(/^A2UI_DEVICE_[A-Z0-9_]{1,64}$/)]);

export function createDeviceOutputContract(z,{adapterVersion}) {
  if(typeof adapterVersion!=='string'||!/^\d+\.\d+\.\d+$/.test(adapterVersion)) throw TypeError('A2UI_DEVICE_OUTPUT_VERSION_REQUIRED');
  const text=max=>z.string().min(1).max(max),model=createDeviceModelSchema(z),s=model.shape;
  const option=s.options.element,source=z.object({ref:text(2048),label:text(500)}).strict();
  const dataModel=z.object({taskId:s.taskId,sourceRevision:s.sourceRevision,domain:s.domain,assistantLabel:s.assistantLabel,
    snapshot:s.source,target:s.target,options:s.options,selectedOptionId:s.selectedOptionId,selected:option.nullable(),
    observation:s.observation,sources:z.array(source).max(21)}).strict();
  const componentId=text(256).regex(/^[A-Za-z_][A-Za-z_0-9]*$/),binding=z.object({'@path':z.string().regex(/^\//)}).strict();
  const fixed=path=>z.object({'@path':z.literal(path)}).strict();
  const component=(name,fields)=>z.object({id:componentId,component:z.literal(name),...fields}).strict();
  const components=z.array(z.union([
    component('Column',{children:z.array(componentId).max(32)}),
    component('Text',{text:z.union([z.string().max(4000),binding]),variant:z.enum(['heading','subheading','body','caption']).optional()}),
    component('DeviceSnapshot',{snapshot:fixed('/snapshot'),target:fixed('/target')}),
    component('DeviceOptions',{options:fixed('/options')}),
    component('DeviceDetail',{option:fixed('/selected')}),
    component('DeviceReview',{option:fixed('/selected')}),
    component('DeviceObservation',{observation:fixed('/observation')}),
    component('SourceLinks',{links:fixed('/sources')})
  ])).min(1).max(32);
  const envelope=z.object({version:z.literal(A2UI_VERSION),createSurface:z.object({surfaceId:text(256),catalogId:z.literal(CATALOG_ID),
    sendDataModel:z.literal(false),components,dataModel}).strict()}).strict();
  const fields={model,a2ui:z.array(envelope).length(1),contextBinding:z.string().regex(/^[a-f0-9]{64}$/),
    provenance:z.object({renderer:z.literal('jh-a2ui-device-renderer@'+RENDERER_VERSION),adapter:z.literal('jh-a2ui-device-adapter@'+adapterVersion),
      protocol:z.literal('A2UI '+A2UI_VERSION),sourceRevision:s.sourceRevision}).strict()};
  const schema=z.object({status:z.union([z.literal('ready'),errorStatus(z)]),...flags(z),
    ...Object.fromEntries(Object.entries(fields).map(([k,v])=>[k,v.optional()]))}).strict()
    .describe('Original settings choices and passive host-owned device observations. Ready success has a complete matching model and surface; errors contain only read-only status.');
  const ready=z.object({status:z.literal('ready'),...flags(z),...fields}).strict();
  return {schema,validateReady:value=>{const p=ready.parse(value);validateDeviceModel(p.model);validateSurface(p.a2ui[0],p.model);
    if(p.provenance.sourceRevision!==p.model.sourceRevision)throw Error('A2UI_DEVICE_OUTPUT_SOURCE_MISMATCH');return p;}};
}

export function createDeviceResolveOutputContract(z) {
  const resolution=createDeviceResolutionSchema(z),successStatus=z.literal('selection_checked_against_supplied_snapshot');
  const schema=z.object({status:z.union([successStatus,errorStatus(z)]),...flags(z),resolution:resolution.optional()}).strict()
    .describe('Checks explicit selection against the current supplied settings snapshot. No command creation, dispatch or execution authority.');
  const resolved=z.object({status:successStatus,...flags(z),resolution}).strict();
  return {schema,validateResolved:value=>resolved.parse(value)};
}
