/** Strict SDK object roots plus complete matching success payload validation. */
import {createHandoffModelSchema,createHandoffResolutionSchema,createStationProgressSnapshotSchema,handoffTypes} from './request-schema.mjs';
import {A2UI_VERSION,CATALOG_ID,RENDERER_VERSION,validateHandoffModel,validateSurface} from './renderer.js';
const flags=z=>({readOnly:z.literal(true),dispatchesTools:z.literal(false),authorizesExecution:z.literal(false)});
const errorStatus=z=>z.union([z.enum(['owner_authorization_required','chat_session_required','invalid_handoff_request']),
  z.string().regex(/^A2UI_HANDOFF_[A-Z0-9_]{1,64}$/)]);

export function createHandoffOutputContract(z,{adapterVersion}){
  if(typeof adapterVersion!=='string'||!/^\d+\.\d+\.\d+$/.test(adapterVersion))throw TypeError('A2UI_HANDOFF_OUTPUT_VERSION_REQUIRED');
  const t=handoffTypes(z),model=createHandoffModelSchema(z),s=model.shape;
  const dataModel=z.object({taskId:s.taskId,sourceRevision:s.sourceRevision,domain:s.domain,assistantLabel:s.assistantLabel,
    snapshot:s.source,subject:s.subject,safety:s.safety,records:s.records,actions:s.actions,selectedActionId:s.selectedActionId,
    selected:t.action.nullable(),sources:z.array(t.sourceLink).max(421)}).strict();
  const componentId=t.text(256).regex(/^[A-Za-z_][A-Za-z_0-9]*$/),binding=z.object({'@path':z.string().regex(/^\//)}).strict();
  const fixed=path=>z.object({'@path':z.literal(path)}).strict();
  const component=(name,fields)=>z.object({id:componentId,component:z.literal(name),...fields}).strict();
  const components=z.array(z.union([
    component('Column',{children:z.array(componentId).max(32)}),
    component('Text',{text:z.union([z.string().max(4000),binding]),variant:z.enum(['heading','subheading','body','caption']).optional()}),
    component('HandoffSnapshot',{snapshot:fixed('/snapshot'),subject:fixed('/subject'),safety:fixed('/safety')}),
    component('HandoffRecords',{records:fixed('/records')}),
    component('HandoffActions',{actions:fixed('/actions')}),
    component('HandoffDetail',{action:fixed('/selected')}),
    component('HandoffReview',{action:fixed('/selected')}),
    component('SourceLinks',{links:fixed('/sources')})
  ])).min(1).max(32);
  const envelope=z.object({version:z.literal(A2UI_VERSION),createSurface:z.object({surfaceId:t.text(256),catalogId:z.literal(CATALOG_ID),
    sendDataModel:z.literal(false),components,dataModel}).strict()}).strict();
  const fields={model,a2ui:z.array(envelope).length(1),contextBinding:t.digest,
    progressSnapshot:createStationProgressSnapshotSchema(z).optional(),
    provenance:z.object({renderer:z.literal('jh-a2ui-handoff-renderer@'+RENDERER_VERSION),adapter:z.literal('jh-a2ui-handoff-adapter@'+adapterVersion),
      protocol:z.literal('A2UI '+A2UI_VERSION),sourceRevision:s.sourceRevision}).strict()};
  const schema=z.object({status:z.union([z.literal('ready'),errorStatus(z)]),...flags(z),
    ...Object.fromEntries(Object.entries(fields).map(([k,v])=>[k,v.optional()]))}).strict()
    .describe('Same-task Station records or supplied original Pickle report. Preparation, handoff delivery and external success remain separate. Existing Station expiry maintenance may run; no pure-storage claim.');
  const ready=z.object({status:z.literal('ready'),...flags(z),...fields}).strict();
  return {schema,validateReady:value=>{const p=ready.parse(value);validateHandoffModel(p.model);validateSurface(p.a2ui[0],p.model);
    if(p.provenance.sourceRevision!==p.model.sourceRevision)throw Error('A2UI_HANDOFF_OUTPUT_SOURCE_MISMATCH');
    if(p.progressSnapshot&&(p.model.domain!=='station'||p.progressSnapshot.taskId!==p.model.taskId||
       p.progressSnapshot.sourceRevision!==p.model.sourceRevision||p.progressSnapshot.observedAt!==p.model.source.observedAt))
      throw Error('A2UI_HANDOFF_PROGRESS_SOURCE_MISMATCH');
    return p;}};
}
export function createHandoffResolveOutputContract(z){
  const resolution=createHandoffResolutionSchema(z),status=z.literal('selection_checked_against_current_source');
  const schema=z.object({status:z.union([status,errorStatus(z)]),...flags(z),resolution:resolution.optional()}).strict()
    .describe('Matches an explicit selection to fresh Station records or the current supplied Pickle report. Prepares only existing inspection or user-surface context; no authentication, payment, message, refund, job creation or execution.');
  const resolved=z.object({status,...flags(z),resolution}).strict();
  return {schema,validateResolved:value=>resolved.parse(value)};
}
