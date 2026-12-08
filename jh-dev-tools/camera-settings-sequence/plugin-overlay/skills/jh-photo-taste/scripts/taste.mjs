import {isDeepStrictEqual} from 'node:util';
import {effectiveFacts, latestPhotoRatings, observationDimensions} from './photo-provenance.mjs';
/** JH Photo Taste — deterministic, privacy-preserving facet recorder. Pure ECMAScript; no I/O/network/images. */
export const SCHEMA='jh.photo.taste.v1';
export const STORAGE_FILE='JH_Photo_Taste_v1.json';
const VALID_SCOPES=new Set(['general','landscape','portrait','food','architecture','art','night','document']);
const FACETS={
 temperature:['warm','neutral','cool'],
 saturation:['low','natural','high'],
 contrast:['soft','natural','strong'],
 lighting:['soft','golden_hour','backlit','diffuse','dramatic'],
 composition:['rule_of_thirds','centered','symmetrical','leading_lines','minimal'],
 horizon:['low','middle','high','not_applicable'],
 negativeSpace:['little','balanced','generous'],
 subjectSize:['close','medium','small'],
 brightness:['dark','balanced','bright'],
 texture:['natural','smooth','grainy'],
};
const MAX_EXAMPLES=24, MAX_BYTES=16384;
const STATE_KEYS=new Set(['schema','revision','storageMode','rawImagesStored','thumbnailCount','examples','explicitPreferences']);
const EXAMPLE_KEYS=new Set(['eventId','scope','verdict','reason','facets','source','basis']);
const PREFERENCE_KEYS=new Set(['eventId','scope','key','value','direction','source','note']);
const deep=(x)=>JSON.parse(JSON.stringify(x));
const stable=(s)=>{if(typeof s!=='string'||!/^[-A-Za-z0-9_]{8,80}$/.test(s))throw Error('INVALID_EVENT_ID');return s};
const scopeOf=(s)=>{if(!VALID_SCOPES.has(s))throw Error('INVALID_SCOPE');return s};
const cleanText=(x,max=120)=>{
 if(x==null)return '';
 if(typeof x!=='string')throw Error('INVALID_NOTE');
 let s=x.trim().replace(/[\u0000-\u001f\u007f]/g,' ');
 if(s.length>max)throw Error('NOTE_TOO_LONG');
 return s;
};
export const blankState=()=>({schema:SCHEMA,revision:0,storageMode:'FACETS_ONLY',rawImagesStored:0,thumbnailCount:0,examples:[],explicitPreferences:[]});
export function validateState(v){
 if(!v || typeof v!=='object' || Array.isArray(v)||v.schema!==SCHEMA)throw Error('INVALID_SCHEMA');
 for(const k of Object.keys(v))if(!STATE_KEYS.has(k))throw Error('UNKNOWN_STATE_PROPERTY_'+k);
 if(!Number.isSafeInteger(v.revision)||v.revision<0)throw Error('INVALID_REVISION');
 if(v.storageMode!=='FACETS_ONLY'||v.rawImagesStored!==0||v.thumbnailCount!==0)throw Error('UNSUPPORTED_RAW_MEDIA');
 if(!Array.isArray(v.examples)||!Array.isArray(v.explicitPreferences)||v.examples.length>MAX_EXAMPLES||v.explicitPreferences.length>20)throw Error('INVALID_COLLECTION');
 for(const ex of v.examples){
   if(!ex||typeof ex!=='object'||Array.isArray(ex))throw Error('INVALID_EXAMPLE');
   for(const k of Object.keys(ex))if(!EXAMPLE_KEYS.has(k))throw Error('UNEXPECTED_EXAMPLE_FIELD_'+k);
   stable(ex.eventId);scopeOf(ex.scope);
   if(!['like','dislike'].includes(ex.verdict)||!['user_photo_feedback'].includes(ex.source))throw Error('INVALID_EXAMPLE_SOURCE');
   cleanText(ex.reason);sanitizeFacets(ex.facets);
 }
 for(const pf of v.explicitPreferences){
   if(!pf||typeof pf!=='object'||Array.isArray(pf))throw Error('INVALID_PREF');
   for(const k of Object.keys(pf))if(!PREFERENCE_KEYS.has(k))throw Error('UNEXPECTED_PREF_FIELD_'+k);
   stable(pf.eventId);scopeOf(pf.scope);
   if(pf.source!=='explicit_user'||!['prefer','avoid'].includes(pf.direction))throw Error('INVALID_PREF_SOURCE');
   const f=sanitizeFacets({[pf.key]:pf.value});if(!Object.keys(f).length)throw Error('INVALID_PREF_FACET');
   cleanText(pf.note);
 }
 if(Buffer.byteLength(JSON.stringify(v),'utf8')>MAX_BYTES)throw Error('STORAGE_CAP_EXCEEDED');
 return deep(v);
}
export function sanitizeFacets(input){
 if(input==null)return {};
 if(typeof input!=='object'||Array.isArray(input))throw Error('INVALID_FACETS');
 const out={};for(const [key,values] of Object.entries({...FACETS,...observationDimensions})){
   if(Object.prototype.hasOwnProperty.call(input,key)){
    const v=input[key];if(!values.includes(v))throw Error('INVALID_FACET_'+key);
    out[key]=v;
   }
 }
 return out;
}
function cas(state,expectedRevision){const s=validateState(state);if(expectedRevision!==s.revision)throw Error('REVISION_CONFLICT');return s;}
const rejectMedia=(input)=>{
 for(const forbidden of ['image','imageBytes','rawImage','base64','dataUrl','exif','gps','thumbnail','imagePath','imageUrl','sourceImageRef','attachment']){
  if(Object.prototype.hasOwnProperty.call(input,forbidden))throw Error('RAW_MEDIA_FORBIDDEN_'+forbidden);
 }
};
export function addExample(state,input){
 const s=validateState(state);rejectMedia(input);
 const id=stable(input.eventId);
 if(input.userSignal!==true)throw Error('USER_SIGNAL_REQUIRED');
 if(!['like','dislike'].includes(input.verdict))throw Error('INVALID_VERDICT');
 const event={eventId:id,scope:scopeOf(input.scope),verdict:input.verdict,reason:cleanText(input.reason),facets:sanitizeFacets(input.observedFacets),source:'user_photo_feedback',basis:'image_observed_not_user_stated'};
 if(input.verdict==='dislike'&&!event.reason){event.facets={};event.basis='dislike_reason_unknown';}
 if(input.verdict==='dislike'&&event.reason){
   event.facets=sanitizeFacets(input.dislikedFacets);event.basis='explicit_negative_reason';
 }
 const previous=s.examples.find(e=>e.eventId===id);
 if(previous){
   if(!isDeepStrictEqual(previous,event))throw Error('EVENT_ID_COLLISION');
   return {state:s,changed:false,reason:'ALREADY_RECORDED'};
 }
 if(s.revision!==input.expectedRevision)throw Error('REVISION_CONFLICT');
 if(s.examples.length>=MAX_EXAMPLES)throw Error('EXAMPLES_FULL');
 s.examples.push(event);
 s.revision++;
 return {state:validateState(s),changed:true,reason:'RECORDED'};
}
export function recordExplicitPreference(state,input){
 const s=validateState(state);rejectMedia(input);
 const id=stable(input.eventId);
 if(input.userExplicit!==true)throw Error('EXPLICIT_PREF_REQUIRED');
 const facet=sanitizeFacets({[input.key]:input.value});
 if(!Object.keys(facet).length||!['prefer','avoid'].includes(input.direction))throw Error('INVALID_PREFERENCE');
 // Old strict v1 readers permit only their original axes in explicitPreferences.
 if(!Object.hasOwn(FACETS,input.key))throw Error('USE_PHOTO_DIMENSION_DECLARATION');
 const event={eventId:id,scope:scopeOf(input.scope),key:input.key,value:input.value,direction:input.direction,source:'explicit_user',note:cleanText(input.reason)};
 const previous=s.explicitPreferences.find(e=>e.eventId===id);
 if(previous){
   if(!isDeepStrictEqual(previous,event))throw Error('EVENT_ID_COLLISION');
   return {state:s,changed:false,reason:'ALREADY_RECORDED'};
 }
 if(s.revision!==input.expectedRevision)throw Error('REVISION_CONFLICT');
 if(s.explicitPreferences.length>=20)throw Error('PREFERENCES_FULL');
 s.explicitPreferences.push(event);
 s.revision++;
 return {state:validateState(s),changed:true,reason:'RECORDED'};
}
export function forgetExample(state,{expectedRevision,eventId,userAuthorized}){
 const s=cas(state,expectedRevision);if(userAuthorized!==true)throw Error('USER_AUTHORIZATION_REQUIRED');
 const before=s.examples.length;s.examples=s.examples.filter(e=>e.eventId!==stable(eventId));
 if(s.examples.length===before)return {state:s,changed:false,reason:'NOT_FOUND'};
 s.revision++;return {state:validateState(s),changed:true,reason:'FORGOTTEN'};
}
export function forgetPreference(state,{expectedRevision,eventId,userAuthorized}){
 const s=cas(state,expectedRevision);if(userAuthorized!==true)throw Error('USER_AUTHORIZATION_REQUIRED');
 const before=s.explicitPreferences.length;s.explicitPreferences=s.explicitPreferences.filter(e=>e.eventId!==stable(eventId));
 if(s.explicitPreferences.length===before)return {state:s,changed:false,reason:'NOT_FOUND'};
 s.revision++;return {state:validateState(s),changed:true,reason:'FORGOTTEN'};
}
export function summarize(state,scope='general'){
 const s=validateState(state);const target=scopeOf(scope);
 const applicable=x=>x.scope===target||x.scope==='general';
 const explicit=effectiveFacts(s.explicitPreferences.filter(applicable).map(p=>({entry:p,key:p.key,value:p.value,direction:p.direction})),target).map(f=>f.entry);
 const relevantExamples=latestPhotoRatings(s.examples).filter(applicable);
 const counts=new Map();
 for(const example of relevantExamples){
  if(example.verdict!=='like')continue;
  for(const [key,val] of Object.entries(sanitizeFacets(example.facets))){
   const code=key+'='+val;counts.set(code,(counts.get(code)||0)+1);
  }
 }
 const observed=[...counts.entries()].filter(([_,count])=>count>=2).sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).slice(0,5)
   .map(([token,count])=>({key:token.split('=')[0],value:token.split('=')[1],examples:count,status:'inferred_candidate'}));
 return {scope:target,explicit,observed,exampleCount:relevantExamples.length,source:'facets_only',rawImagesStored:0,bytes:Buffer.byteLength(JSON.stringify(s),'utf8')};
}
const MODE={landscape:'LANDSCAPE',portrait:'PORTRAIT',food:'FOOD',night:'NIGHT',document:'CLOSEUP_DOCUMENT',general:'AI_AUTO',architecture:'GENERAL',art:'GENERAL'};
export function planCapture(state,scope,{userRequested=false}={}){
 const s=summarize(state,scope);
 const positive=s.explicit.filter(p=>p.direction==='prefer');
 const avoids=s.explicit.filter(p=>p.direction==='avoid');
 const byKey=new Map();
 for(const p of positive)byKey.set(p.key,p.value);
 for(const p of s.observed)if(!byKey.has(p.key)&&!avoids.some(x=>x.key===p.key&&x.value===p.value))byKey.set(p.key,p.value);
 const notes=[];
 if(byKey.has('composition'))notes.push('구도: '+byKey.get('composition'));
 if(byKey.has('horizon'))notes.push('수평선: '+byKey.get('horizon'));
 if(byKey.has('temperature'))notes.push('색감: '+byKey.get('temperature'));
 if(byKey.has('lighting'))notes.push('조명: '+byKey.get('lighting'));
 if(!notes.length)notes.push('아직 확인된 취향이 없어 일반 구도를 안내');
 return {mode:MODE[scope],guide:notes.slice(0,3),preferencesProvenance:{explicit:positive.length,inferred:s.observed.length},settingsOnly:true,willApply:false,requiresUserRequest:!userRequested,shutterNeverTriggered:true,imagesTransferred:false};
}
export function storageBudget(state){const s=validateState(state);return {jsonBytes:Buffer.byteLength(JSON.stringify(s),'utf8'),capacityBytes:MAX_BYTES,rawImageCount:0,thumbnailCount:0,examples:s.examples.length};}
