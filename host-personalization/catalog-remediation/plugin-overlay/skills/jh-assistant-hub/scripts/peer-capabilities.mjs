import {readFileSync} from 'node:fs';

// This frozen contract validates existing, explicitly implemented legacy payloads.
// It never substitutes for the actual host tool or authorizes a new operation.
const legacy = JSON.parse(readFileSync(new URL('../references/peer-legacy-inputs.json', import.meta.url))).inputSchema;
const annotations = new Set(['$schema','title','description','default','examples','deprecated','readOnly','writeOnly']);
const keywords = new Set(['$ref','type','properties','required','additionalProperties','items','minItems','maxItems',
  'minLength','maxLength','minimum','maximum','enum','const','pattern','format','anyOf','oneOf',...annotations]);
const own = (value,key) => Object.prototype.hasOwnProperty.call(value,key);
const object = value => value!==null && typeof value==='object' && !Array.isArray(value);
const verdict = (state,reason,path='$') => ({state,reason,path});
const valid = () => verdict('valid','input_accepted');
const invalid = (reason,path) => verdict('invalid',reason,path);
const unknown = (reason,path) => verdict('inconclusive',reason,path);
const equal = (a,b) => JSON.stringify(a)===JSON.stringify(b);
const supportedTypes=new Set(['object','array','string','number','integer','boolean','null']);
const hasType=(type,value)=>type==='object'?object(value):type==='array'?Array.isArray(value):type==='null'?value===null:
  type==='integer'?Number.isInteger(value):type==='number'?typeof value==='number'&&Number.isFinite(value):typeof value===type;

function pointer(root,ref) {
  if (typeof ref!=='string' || !ref.startsWith('#/')) return null;
  let node=root;
  for(const part of ref.slice(2).split('/')) {
    const key=part.replace(/~1/g,'/').replace(/~0/g,'~');
    if(!node || !own(node,key)) return null;
    node=node[key];
  }
  return node;
}
function dereference(node,root,seen=new Set()) {
  if(!object(node)) return null;
  if(!own(node,'$ref')) return node;
  if(seen.has(node.$ref) || Object.keys(node).some(k=>k!=='$ref'&&!annotations.has(k))) return null;
  return dereference(pointer(root,node.$ref),root,new Set([...seen,node.$ref]));
}
function dateTime(value) {
  const m=/^(\d{4})-(\d{2})-(\d{2})[tT](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[zZ]|([+-])(\d{2}):(\d{2}))$/.exec(value);
  if(!m) return false;
  const [,year,month,day,hour,minute,second,,offsetHour='0',offsetMinute='0']=m;
  const y=Number(year),mo=Number(month),d=Number(day);
  const leap=y%4===0&&(y%100!==0||y%400===0);
  const days=[31,leap?29:28,31,30,31,30,31,31,30,31,30,31];
  return mo>=1&&mo<=12&&d>=1&&d<=days[mo-1]&&Number(hour)<24&&Number(minute)<60&&
    Number(second)<60&&Number(offsetHour)<24&&Number(offsetMinute)<60;
}

// Deliberately bounded JSON Schema evaluation. Unimplemented constraints and
// unresolved/cyclic references remain inconclusive rather than being ignored.
export function checkPeerSchema(schema,value,root=schema,path='$',depth=0,refs=new Set()) {
  if(depth>80 || !object(schema)) return unknown('schema_shape_unconfirmed',path);
  if(Object.keys(schema).some(k=>!keywords.has(k))) return unknown('schema_keyword_unconfirmed',path);
  if(schema.$schema && schema.$schema!=='http://json-schema.org/draft-07/schema#') return unknown('schema_dialect_unconfirmed',path);
  if(own(schema,'$ref')) {
    if(refs.has(schema.$ref)) return unknown('schema_reference_cycle',path);
    const target=pointer(root,schema.$ref);
    if(!target || Object.keys(schema).some(k=>k!=='$ref'&&!annotations.has(k))) return unknown('schema_reference_unconfirmed',path);
    return checkPeerSchema(target,value,root,path,depth+1,new Set([...refs,schema.$ref]));
  }
  for(const union of ['anyOf','oneOf']) if(own(schema,union)) {
    if(!Array.isArray(schema[union])||!schema[union].length) return unknown('schema_union_unconfirmed',path);
    const results=schema[union].map(s=>checkPeerSchema(s,value,root,path,depth+1,refs));
    const matches=results.filter(x=>x.state==='valid').length;
    if(union==='anyOf'&&matches===0 || union==='oneOf'&&matches!==1) {
      if(results.some(x=>x.state==='inconclusive')) return unknown('schema_union_unconfirmed',path);
      return invalid('input_union_mismatch',path);
    }
    if(union==='oneOf'&&results.some(x=>x.state==='inconclusive')) return unknown('schema_union_unconfirmed',path);
  }
  if(own(schema,'enum')) {
    if(!Array.isArray(schema.enum)||!schema.enum.length)return unknown('schema_enum_unconfirmed',path);
    if(!schema.enum.some(x=>equal(x,value)))return invalid('input_enum_mismatch',path);
  }
  if(own(schema,'const')&&!equal(schema.const,value)) return invalid('input_const_mismatch',path);
  const type=schema.type;
  if(type!==undefined) {
    const types=Array.isArray(type)?type:[type];
    if(!types.length||types.some(t=>!supportedTypes.has(t))||new Set(types).size!==types.length)return unknown('schema_type_unconfirmed',path);
    if(!types.some(t=>hasType(t,value)))return invalid('input_type_mismatch',path);
  }
  if(object(value)) {
    if(schema.required!==undefined&&(!Array.isArray(schema.required)||schema.required.some(k=>typeof k!=='string'))) return unknown('schema_required_unconfirmed',path);
    for(const k of schema.required??[])if(!own(value,k))return invalid('input_required_missing',`${path}/${k}`);
    if(schema.properties!==undefined&&!object(schema.properties))return unknown('schema_properties_unconfirmed',path);
    for(const [k,v] of Object.entries(value)) {
      const child=schema.properties?.[k];
      if(child!==undefined) {
        const checked=checkPeerSchema(child,v,root,`${path}/${k}`,depth+1,refs);
        if(checked.state!=='valid')return checked;
      } else if(schema.additionalProperties===false)return invalid('input_extra_field',path);
      else if(object(schema.additionalProperties)) {
        const checked=checkPeerSchema(schema.additionalProperties,v,root,`${path}/*`,depth+1,refs);
        if(checked.state!=='valid')return checked;
      } else if(schema.additionalProperties!==undefined&&schema.additionalProperties!==true)return unknown('schema_additional_properties_unconfirmed',path);
    }
  }
  if(Array.isArray(value)) {
    for(const [key,compare] of [['minItems',(a,b)=>a<b],['maxItems',(a,b)=>a>b]])if(own(schema,key)) {
      if(!Number.isInteger(schema[key])||schema[key]<0)return unknown('schema_array_limit_unconfirmed',path);
      if(compare(value.length,schema[key]))return invalid('input_array_limit',path);
    }
    if(schema.items!==undefined)for(let i=0;i<value.length;i++) {
      const checked=checkPeerSchema(schema.items,value[i],root,`${path}/${i}`,depth+1,refs);
      if(checked.state!=='valid')return checked;
    }
  }
  if(typeof value==='string') {
    for(const [key,compare] of [['minLength',(a,b)=>a<b],['maxLength',(a,b)=>a>b]])if(own(schema,key)) {
      if(!Number.isInteger(schema[key])||schema[key]<0)return unknown('schema_string_limit_unconfirmed',path);
      if(compare([...value].length,schema[key]))return invalid('input_string_limit',path);
    }
    if(own(schema,'pattern')) {
      if(typeof schema.pattern!=='string')return unknown('schema_pattern_unconfirmed',path);
      try{if(!new RegExp(schema.pattern,'u').test(value))return invalid('input_pattern_mismatch',path);}
      catch{return unknown('schema_pattern_unconfirmed',path);}
    }
    if(schema.format!==undefined) {
      if(schema.format!=='date-time')return unknown('schema_format_unconfirmed',path);
      if(!dateTime(value))return invalid('input_datetime_mismatch',path);
    }
  }
  if(typeof value==='number')for(const [key,compare] of [['minimum',(a,b)=>a<b],['maximum',(a,b)=>a>b]])if(own(schema,key)) {
    if(!Number.isFinite(schema[key]))return unknown('schema_number_limit_unconfirmed',path);
    if(compare(value,schema[key]))return invalid('input_number_limit',path);
  }
  return valid();
}

const generations=[['offers','dailyUse','cumulativeRevenue','baselineCosts','createdAt']];
for(const next of [['observations'],['periods','noticeId'],['requirements','records'],['scopeItems','workRecords'],['menuItems','slots'],['cameraCriteria','audioItems'],['policyItems','preferenceQuery'],['leafletItems','ruleName']])
  generations.push([...generations.at(-1),...next]);
function branches(schema) {
  const union=dereference(schema?.properties?.workInput,schema);
  const list=union?.anyOf??union?.oneOf;
  return Array.isArray(list)?list.map(b=>dereference(b,schema)):null;
}
export function inspectPeerCapability(tool,actor,key,input) {
  const schema=tool?.inputSchema;
  if(tool?.name!=='jh_ask_peer'||schema?.type!=='object'||!object(schema.properties))
    return {status:'blocked_schema_inconclusive',reason:'host_definition_required'};
  if(!Array.isArray(schema.required)||!['actor','question','purpose'].every(k=>schema.required.includes(k))||
      !['actor','requester','question','purpose','retryKey'].every(k=>dereference(schema.properties[k],schema)?.type==='string'))
    return {status:'blocked_schema_inconclusive',reason:'host_request_shape_unconfirmed'};
  const actors=schema.properties.actor?.enum;
  if(!Array.isArray(actors))return {status:'blocked_schema_inconclusive',reason:'host_actor_definition_unconfirmed'};
  if(!actors.includes(actor))return {status:'blocked_schema_stale',reason:'actor_not_supported'};
  const list=branches(schema);
  if(!list?.length||list.some(b=>b?.type!=='object'||!object(b.properties)||b.additionalProperties!==false||
      !Array.isArray(b.required)||!b.required.length||b.required.some(k=>!own(b.properties,k))))
    return {status:'blocked_schema_inconclusive',reason:'host_work_input_unconfirmed'};
  const field=actor==='official_document'?'noticeId':key;
  const matching=list.filter(b=>own(b.properties,field));
  if(matching.length===1) {
    if(!matching[0].required.includes(field))return {status:'blocked_schema_inconclusive',reason:'host_role_shape_unconfirmed'};
    const check=checkPeerSchema(matching[0],input,schema);
    return check.state==='valid'?{status:'supported_typed'}:{status:check.state==='invalid'?'blocked_input_invalid':'blocked_schema_inconclusive',...check};
  }
  if(matching.length>1)return {status:'blocked_schema_inconclusive',reason:'host_role_shape_ambiguous'};
  const keys=list.map(b=>Object.keys(b.properties));
  if(!generations.some(fields=>fields.length===keys.length&&fields.every(f=>keys.filter(ks=>ks.includes(f)).length===1)))
    return {status:'blocked_schema_inconclusive',reason:'host_generation_unconfirmed'};
  const legacyBranch=branches(legacy).find(b=>own(b.properties,field));
  if(!legacyBranch)return {status:'blocked_schema_stale',reason:'legacy_input_not_supported'};
  const check=checkPeerSchema(legacyBranch,input,legacy);
  return check.state==='valid'?{status:'supported_legacy'}:{status:check.state==='invalid'?'blocked_input_invalid':'blocked_schema_inconclusive',...check};
}
