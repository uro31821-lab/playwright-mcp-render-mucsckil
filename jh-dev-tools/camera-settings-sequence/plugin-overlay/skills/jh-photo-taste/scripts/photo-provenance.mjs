import {createHash} from 'node:crypto';
// Older v1 readers ignore new observation dimensions inside example.facets.
export const observationDimensions = {
 captureTiming:['candid','posed'],
 portraitFraming:['environmental','tight','studio'],
 subjectCount:['single','pair','group'],
 depthLayer:['soft_foreground','layered','flat'],
 lightingSource:['natural','artificial','mixed'],
 mood:['calm','lively','cinematic','formal','playful','intimate','dramatic'],
};

export function requireFact(ok, code) { if (!ok) throw Error(code); }
export function hashText(value) { return createHash('sha256').update(value).digest('hex'); }
export const sourceKinds = {chat:'c', handoff:'h'};
export const evidenceKinds = {visual:'v', source_description:'s', none:'n'};
export const extraKeys = Object.keys(observationDimensions);
export const has = (o,k) => Object.hasOwn(o,k);

export function sourceTime(value) {
  requireFact(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value), 'SOURCE_TIME');
  const day = value.slice(0,10);
  const d = new Date(day+'T00:00:00Z');
  requireFact(Number.isFinite(d.getTime()) && d.toISOString().startsWith(day) && Number.isFinite(Date.parse(value)), 'SOURCE_TIME');
  return value.length === 10 ? day : new Date(value).toISOString().replace('.000Z','Z');
}
export function directNote(note) {
  requireFact(typeof note === 'string' && !/[\u0000-\u001f\u007f]|(?:https?:|file:|data:|base64|@\w+\.)|\b\d{3}[- ]\d{3,4}[- ]\d{4}\b|\d{6}[- ]\d{7}/iu.test(note), 'UNSAFE_FEEDBACK_NOTE');
  return note.trim();
}
// Compact provenance fits the original v1 120-character reason/note limit. No attachment URL, image, filename or user ID is retained.
export function provenanceNote({kind,time,sourceHash,photoHash,evidence,positiveMask,negativeMask}, note) {
  const prefix=['@J1',sourceKinds[kind],time,sourceHash,photoHash,evidenceKinds[evidence],
    positiveMask.toString(36),negativeMask.toString(36)].join('|')+'|';
  const result=prefix+directNote(note);
  requireFact(result.length <= 120, 'SOURCE_NOTE_TOO_LONG');
  return result;
}
export function provenance(entry) {
  const raw=entry.reason ?? entry.note ?? '';
  const m=/^@J1\|([ch])\|([^|]+)\|([a-f0-9]{16})\|([a-f0-9]{20})\|([vsn])\|([a-z0-9]+)\|([a-z0-9]+)\|([\s\S]*)$/.exec(raw);
  if (!m) return {kind:'legacy',time:null,sourceHash:null,photoHash:null,evidence:'legacy',positiveMask:0,negativeMask:0,note:raw};
  return {kind:m[1]==='c'?'chat':'handoff',time:sourceTime(m[2]),sourceHash:m[3],photoHash:m[4],
    evidence:({v:'visual',s:'source_description',n:'none'})[m[5]],positiveMask:parseInt(m[6],36),negativeMask:parseInt(m[7],36),note:m[8]};
}
export const basisKind=ex=>ex.basis?.split('|',1)[0];
export function correctionOrigin(ex) {
  return /^[^|]+\|J1C\|([a-f0-9]{64})\|/u.exec(ex.basis??'')?.[1]??null;
}
export function observedNote(ex) {
  if(correctionOrigin(ex)) return directNote(ex.basis.split('|').slice(3).join('|'));
  const tag='|J1|', at=ex.basis?.indexOf(tag)??-1;
  return directNote(at>=0 ? ex.basis.slice(at+tag.length) : ex.facets?.observationNote??'');
}
export function declaredDimensions(ex) {
  const p=provenance(ex);
  return extraKeys.flatMap((key,i) => {
    const bit=1<<i;
    if (!(bit & (p.positiveMask|p.negativeMask))) return [];
    requireFact(has(ex.facets,key),'INVALID_NAMED_DIMENSION');
    return [{key,value:ex.facets[key],direction:(bit & p.negativeMask) ? 'avoid':'prefer'}];
  });
}
export function chronological(a,b) {
  const ta=provenance(a).time, tb=provenance(b).time;
  return (ta===null ? -Infinity : Date.parse(ta)) - (tb===null ? -Infinity : Date.parse(tb)) || 0;
}


export function latestPhotoRatings(examples) {
  const byPhoto=new Map();
  for (const example of examples.slice().sort(chronological)) byPhoto.set(provenance(example).photoHash??example.eventId,example);
  return [...byPhoto.values()];
}
// Each new directly stated "prefer" supersedes the earlier chosen value on that dimension.
// Distinct explicit exclusions stay active until the user states the opposite about that value.
export function effectiveFacts(facts,scope) {
  facts.sort((a,b)=>chronological(a.entry,b.entry)||Number(a.entry.scope===scope)-Number(b.entry.scope===scope));
  const active=new Map();
  for(const fact of facts) {
    if(fact.direction==='prefer') {
      for(const [id,prior] of active) if(prior.key===fact.key && prior.direction==='prefer') active.delete(id);
    }
    active.set(fact.key+'='+fact.value,fact);
  }
  return [...active.values()];
}
