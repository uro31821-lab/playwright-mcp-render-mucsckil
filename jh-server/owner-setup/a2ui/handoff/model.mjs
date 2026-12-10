import {displayedChoiceMatches} from '../numbered-choice.mjs';
import {menuScopeMatches} from '../menu-scope.mjs';
/** A source-bound display and handoff, never an approval or transaction engine. */
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {CLOCK_SKEW_MS} from '../../station-checkout/contract.mjs';
import {projectStationHandoff} from './station-observation.mjs';
import {projectPickleHandoff} from './pickle-projection.mjs';
import {HANDOFF_MODEL_SCHEMA,MAX_HANDOFF_REQUEST_BYTES,createHandoffRequestSchema,createHandoffModelSchema,
  createHandoffSelectionSchema,createOriginalHandoffResolutionSchema,createHandoffResolutionSchema} from './request-schema.mjs';

const requestSchema=createHandoffRequestSchema(z),modelSchema=createHandoffModelSchema(z),selectionSchema=createHandoffSelectionSchema(z);
const originalResolutionSchema=createOriginalHandoffResolutionSchema(z),resolutionSchema=createHandoffResolutionSchema(z);
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&[Object.prototype,null].includes(Object.getPrototypeOf(v));
const fail=code=>{throw Object.assign(Error('A2UI_HANDOFF_'+code),{code:'A2UI_HANDOFF_'+code});};
export const canonicalHandoffValue=v=>Array.isArray(v)?'['+v.map(canonicalHandoffValue).join(',')+']'
  :object(v)?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonicalHandoffValue(v[k])).join(',')+'}':JSON.stringify(v);
const hash=value=>createHash('sha256').update(canonicalHandoffValue(value)).digest('hex');
export const handoffContextBinding=(key,model)=>createHash('sha256').update(key+'\n'+model.taskId+'\n'+model.sourceRevision).digest('hex');

export function assertHandoffJson(input,max=MAX_HANDOFF_REQUEST_BYTES) {
  let nodes=0;const seen=new Set();
  const visit=(v,depth)=>{
    if(++nodes>20000||depth>20)fail('DATA_LIMIT');
    if(v===null||typeof v==='boolean')return;
    if(typeof v==='string'){if(v.length>65536)fail('DATA_LIMIT');return;}
    if(typeof v==='number'){if(!Number.isFinite(v))fail('INVALID_JSON');return;}
    if((!Array.isArray(v)&&!object(v))||seen.has(v))fail('INVALID_JSON');
    seen.add(v);const keys=Reflect.ownKeys(v);
    if(Array.isArray(v)&&(keys.length!==v.length+1||Object.keys(v).length!==v.length))fail('INVALID_JSON');
    for(const key of keys){
      if(Array.isArray(v)&&key==='length')continue;
      if(typeof key!=='string'||['__proto__','prototype','constructor'].includes(key))fail('UNSAFE_KEY');
      const d=Object.getOwnPropertyDescriptor(v,key);
      if(!d?.enumerable||!Object.hasOwn(d,'value'))fail('INVALID_JSON');
      visit(d.value,depth+1);
    }
    seen.delete(v);
  };
  visit(input,0);if(Buffer.byteLength(JSON.stringify(input),'utf8')>max)fail('DATA_LIMIT');
}
function time(value){
  const at=Date.parse(value),date=value.slice(0,10),start=Date.parse(date+'T00:00:00Z');
  if(!Number.isFinite(at)||!Number.isFinite(start)||new Date(start).toISOString().slice(0,10)!==date)fail('TIME_INVALID');
  return at;
}
export function checkHandoffReference(value){
  if(/^(?:javascript|data|file|vbscript|blob):/i.test(value))fail('SOURCE_INVALID');
  if(/^https?:/i.test(value)){
    let u;try{u=new URL(value);}catch{fail('SOURCE_INVALID');}
    if(u.protocol!=='https:'||u.username||u.password||[...u.searchParams.keys()].some(k=>
      /token|secret|api.?key|service.?key|password|credential|otp|pin|session|authorization/i.test(k)))fail('SOURCE_INVALID');
  }
}
export function validateHandoffRequest(input){
  assertHandoffJson(input);const p=requestSchema.safeParse(input);if(!p.success)fail('REQUEST_INVALID');
  if(p.data.domain==='pickle'){
    const s=p.data.source;checkHandoffReference(s.ref);
    if(s.recordedAt!==null&&time(s.recordedAt)>time(s.observedAt))fail('TIME_MISMATCH');
    time(s.observedAt);
  }
  return p.data;
}
function bindingKey(key){if(typeof key!=='string'||!/^[a-f0-9]{64}$/.test(key))fail('AUTHENTICATED_BINDING_REQUIRED');}
const semanticSource=({observedAt,...rest})=>rest;
const semanticRecords=(records,domain)=>records.map(({checkedAt,...rest})=>{
  // The receiver heartbeat is connection freshness, not a changed order or
  // approval condition. Original receipt timestamps remain bound in full.
  if(domain==='station'&&rest.id==='station-receiver')return {...rest,recordedAt:null};
  return rest;
});

async function build(input,{bindingKey:key,service,session,metadata,now:fixedAt,clock=fixedAt===undefined?Date.now:()=>fixedAt}={}){
  const now=clock();
  bindingKey(key);if(!Number.isSafeInteger(now)||now<0)fail('TIME_INVALID');
  const request=validateHandoffRequest(input);
  const projection=request.domain==='station'?await projectStationHandoff(request,{service,session,metadata,now,clock})
    :projectPickleHandoff(request,{now});
  assertHandoffJson(projection,2*MAX_HANDOFF_REQUEST_BYTES);
  if(!object(projection)||Object.keys(projection).sort().join(',')!==
    ['domain','identity','revisionInputs','source','subject','records','actions','safety'].sort().join(',')||
    projection.domain!==request.domain||!object(projection.identity)||!object(projection.revisionInputs))fail('PROJECTION_INVALID');
  const actions=projection.actions.map(action=>{
    const {resolution,...display}=action;
    if(!originalResolutionSchema.safeParse(resolution).success)fail('RESOLUTION_INVALID');
    if(request.domain==='station'&&!resolution.kind.startsWith('station_')||
      request.domain==='pickle'&&resolution.kind!=='pickle_source_review')fail('RESOLUTION_INVALID');
    return display;
  });
  const sourceRevision=hash({identity:projection.identity,revisionInputs:projection.revisionInputs,
    domain:projection.domain,source:semanticSource(projection.source),subject:projection.subject,
    records:semanticRecords(projection.records,projection.domain),actions:projection.actions,safety:projection.safety});
  const raw={schema:HANDOFF_MODEL_SCHEMA,taskId:'handoff-'+hash({key,domain:request.domain,identity:projection.identity}),
    sourceRevision,domain:request.domain,assistantLabel:'비서관리비서',source:projection.source,subject:projection.subject,
    records:projection.records,actions,selectedActionId:null,safety:projection.safety,
    readOnly:true,authorizesExecution:false,dispatchesTools:false};
  const p=modelSchema.safeParse(raw);if(!p.success)fail('PROJECTION_INVALID');const model=p.data;
  if(request.domain==='station'&&(model.source.kind!=='station_records'||model.subject.kind!=='checkout')||
    request.domain==='pickle'&&(model.source.kind!=='supplied_report'||model.subject.kind==='checkout'))fail('PROJECTION_INVALID');
  for(const rows of [model.records,model.actions])if(new Set(rows.map(r=>r.id)).size!==rows.length)fail('DUPLICATE_ID');
  const observed=time(model.source.observedAt);if(observed>now)fail('TIME_MISMATCH');
  const receiptSkew=model.domain==='station'?CLOCK_SKEW_MS:0;
  if(model.source.recordedAt!==null&&time(model.source.recordedAt)>observed+receiptSkew)fail('TIME_MISMATCH');
  checkHandoffReference(model.source.ref);
  for(const row of model.records){
    const checked=time(row.checkedAt);if(checked>now||checked>observed||row.recordedAt!==null&&time(row.recordedAt)>checked+receiptSkew)fail('TIME_MISMATCH');
  }
  for(const row of [...model.records,...model.actions])row.sources.forEach(s=>checkHandoffReference(s.ref));
  return {model,projection};
}
export async function buildHandoffModel(input,options={}){return (await build(input,options)).model;}
export async function resolveHandoffSelection(input,selectionInput,options={}){
  bindingKey(options.bindingKey);assertHandoffJson(selectionInput,16384);
  const s=selectionSchema.safeParse(selectionInput);if(!s.success)fail('SELECTION_INVALID');
  // Always reread the original Station records. Pickle is explicitly a supplied
  // fresh report; its hash cannot establish the current state at an external site.
  const {model,projection}=await build(input,options),selection=s.data;
  if(selection.taskId!==model.taskId||selection.sourceRevision!==model.sourceRevision||
    selection.contextBinding!==handoffContextBinding(options.bindingKey,model))fail('SELECTION_BINDING_MISMATCH');
  if(!displayedChoiceMatches(model.actions,selection.actionId,selection.displayedChoice))fail('DISPLAYED_CHOICE_MISMATCH');
  if (!menuScopeMatches('jh_a2ui_handoff',model,handoffContextBinding(options.bindingKey,model),selection.displayedChoice)) fail('MENU_SCOPE_MISMATCH');
  const action=projection.actions.find(a=>a.id===selection.actionId);if(!action)fail('ACTION_NOT_FOUND');
  return resolutionSchema.parse({status:'selection_checked_against_current_source',domain:model.domain,taskId:model.taskId,
    actionId:action.id,label:action.label,sourceRevision:model.sourceRevision,resolution:action.resolution,
    ...model.safety,authorizesExecution:false,externalExecutionAllowed:false});
}
