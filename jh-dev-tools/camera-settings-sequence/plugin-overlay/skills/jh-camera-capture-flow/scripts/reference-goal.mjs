/** Portable, media-free Room A contract. Coordinates refer to an upright target crop. */
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {compileSettings, EFFECTS, MODES} from './compile-settings.mjs';

export const groups = ['subject', 'composition', 'color', 'zoom', 'light', 'space', 'mode', 'aspect'];
export const scopes = ['general', 'landscape', 'portrait', 'food', 'architecture', 'art', 'night', 'document'];
const choices = {
  saturation: ['low', 'natural', 'high'], contrast: ['soft', 'natural', 'strong'],
  texture: ['natural', 'smooth', 'grainy'], lighting: ['soft', 'golden_hour', 'backlit', 'diffuse', 'dramatic'],
  brightness: ['dark', 'balanced', 'bright'], horizon: ['low', 'middle', 'high', 'not_applicable'],
  side: ['left', 'right', 'above', 'below', 'balanced'],
};
const accentEffects = Object.keys(EFFECTS).filter(k => !['NATURAL','WARM_TONE','COOL_TONE'].includes(k));
const modes = Object.keys(MODES).filter(k => k !== 'AI_AUTO');
export const idOK = s => typeof s === 'string' && /^[0-9a-f]{32}$/.test(s);
export const digestOK = s => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
export function requireThat(ok, code) { if (!ok) throw new Error(code); }
export function exact(o, keys, code = 'INVALID_FIELDS') {
  requireThat(o && Object.getPrototypeOf(o) === Object.prototype &&
    Object.keys(o).length === keys.length && keys.every(k => Object.hasOwn(o,k)), code);
}
export function words(s, max = 200, code = 'INVALID_TEXT') {
  requireThat(typeof s === 'string' && s.trim().length > 0 && s.length <= max &&
    !/[\u0000-\u001f\u007f]|(?:https?:\/\/|data:|file:\/\/)|[A-Za-z0-9+/=]{100,}/iu.test(s), code);
}
// User speech can span paragraphs. Stored summaries and native wire fields keep their own tighter bounds.
export function isShootingInstruction(value) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 16000 &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]|data:image\//iu.test(value);
}
const numberIn = (v,a,b) => Number.isFinite(v) && v >= a && v <= b;
function sorted(x) {
  if (Array.isArray(x)) return x.map(sorted);
  if (x && typeof x === 'object') return Object.fromEntries(Object.keys(x).sort().map(k => [k,sorted(x[k])]));
  return x;
}
export function digest(value) { return createHash('sha256').update(JSON.stringify(sorted(value))).digest('hex'); }
export function freeze(x) {
  if (x && typeof x === 'object') { Object.values(x).forEach(freeze); Object.freeze(x); }
  return x;
}
export function validateProfile(p) {
  exact(p, groups, 'PROFILE_FIELDS');
  words(p.subject,80);
  exact(p.composition,['presetId','target','description']);
  requireThat(/^(?:P(?:0[1-9]|1[0-8])|X0[1-8])$/.test(p.composition.presetId),'PRESET');
  words(p.composition.description);
  const b = p.composition.target;
  exact(b,['left','top','right','bottom'],'TARGET_FIELDS');
  requireThat(Object.values(b).every(v => numberIn(v,.02,.98)) &&
    b.right-b.left >= .06 && b.bottom-b.top >= .06,'TARGET_RANGE');
  exact(p.color,['warmth','saturation','contrast','texture','accents','intensity']);
  const c = p.color;
  requireThat(Number.isInteger(c.warmth) && numberIn(c.warmth,-100,100) &&
    ['saturation','contrast','texture'].every(k => choices[k].includes(c[k])) &&
    ['subtle','standard','strong'].includes(c.intensity),'COLOR');
  requireThat(Array.isArray(c.accents) && c.accents.length <= 2 &&
    new Set(c.accents).size === c.accents.length && c.accents.every(e => accentEffects.includes(e)),'COLOR_EFFECTS');
  requireThat(!c.accents.includes('FILM_MONOCHROME') || c.warmth === 0,'MONO_TEMPERATURE');
  exact(p.light,['lighting','brightness','description']);
  words(p.light.description);
  requireThat(choices.lighting.includes(p.light.lighting) && choices.brightness.includes(p.light.brightness),'LIGHT');
  exact(p.space,['side','horizon','background']); words(p.space.background);
  requireThat(choices.side.includes(p.space.side) && choices.horizon.includes(p.space.horizon),'SPACE');
  requireThat(numberIn(p.zoom,.1,20) && numberIn(p.aspect,.4,3) && modes.includes(p.mode),'LENS_OR_MODE');
  return p;
}
function toneLevel(warmth) {
  const magnitude=Math.abs(warmth);
  return Math.sign(warmth)*(magnitude<=35 ? 30 : magnitude<=70 ? 55 : 85);
}
export function nativeStyle(p) {
  const {warmth, accents, intensity} = p.color;
  const effects = [...accents];
  if (warmth !== 0) effects.push(warmth > 0 ? 'WARM_TONE' : 'COOL_TONE');
  const level=Math.abs(toneLevel(warmth));
  const strength = warmth === 0 ? intensity : level === 30 ? 'subtle' : level === 55 ? 'standard' : 'strong';
  const result = compileSettings({mode:p.mode, effects:effects.length ? effects : ['NATURAL'], intensity:strength});
  requireThat(result.ok,'STYLE_NOT_ENCODABLE');
  return result.expected.styleToken;
}
const fieldMap = {
  subject:'subject', presetId:'composition', coverage:'composition', centerX:'composition', centerY:'composition',
  warmth:'color', saturation:'color', contrast:'color', texture:'color', accent:'color',
  zoom:'zoom', lighting:'light', brightness:'light', side:'space', horizon:'space', mode:'mode', aspect:'aspect',
};
const numeric = new Set(['coverage','centerX','centerY','warmth','zoom','aspect']);
export const ruleFields = Object.keys(fieldMap);
export function metrics(p) {
  const b = p.composition.target;
  return {subject:p.subject,presetId:p.composition.presetId,coverage:(b.right-b.left)*(b.bottom-b.top),
    centerX:(b.left+b.right)/2,centerY:(b.top+b.bottom)/2,warmth:p.color.warmth,
    saturation:p.color.saturation,contrast:p.color.contrast,texture:p.color.texture,accent:p.color.accents,
    zoom:p.zoom,lighting:p.light.lighting,brightness:p.light.brightness,side:p.space.side,horizon:p.space.horizon,
    mode:p.mode,aspect:p.aspect};
}
function checkRule(r, previous) {
  exact(r,['field','op','value'],'RULE_FIELDS');
  requireThat(Object.hasOwn(fieldMap,r.field),'UNKNOWN_RULE');
  if (numeric.has(r.field)) {
    requireThat(['eq','ne','gt','lt','gte','lte','increase','decrease'].includes(r.op),'RULE_OPERATOR');
    if (r.op === 'increase' || r.op === 'decrease') {
      requireThat(previous && r.value === null,'RELATIVE_RULE_NEEDS_PARENT');
    } else requireThat(Number.isFinite(r.value),'RULE_NUMBER');
  } else {
    requireThat(['eq','ne'].includes(r.op),'RULE_OPERATOR'); words(r.value,80);
  }
}
function meets(rule, value, before) {
  const x = value[rule.field], v = rule.value;
  const equal = Array.isArray(x)?x.includes(v):
    ['centerX','centerY','coverage'].includes(rule.field)&&typeof v==='number'?Math.abs(x-v)<=1e-7:x===v;
  switch (rule.op) {
    case 'eq': return equal;
    case 'ne': return !equal;
    case 'gt': return x > v;
    case 'gte': return x >= v;
    case 'lt': return x < v;
    case 'lte': return x <= v;
    case 'increase': return x > before[rule.field] + 1e-7 && (rule.field!=='warmth' || toneLevel(x)>toneLevel(before.warmth));
    case 'decrease': return x < before[rule.field] - 1e-7 && (rule.field!=='warmth' || toneLevel(x)<toneLevel(before.warmth));
  }
}
export function profileMeetsRules(profile,rules,previous=null) {
  const current=metrics(profile),before=previous?metrics(previous):null;
  return rules.every(r=>meets(r,current,before));
}
export function checkAnalysis(a, count) {
  requireThat(Array.isArray(a) && a.length === count && count >= 1 && count <= 10,'REFERENCE_COVERAGE');
  a.forEach((r,i) => {
    exact(r,['slot','subject','composition','light','color','background'],'REFERENCE_FIELDS');
    requireThat(r.slot === i+1,'REFERENCE_SLOT');
    for (const k of ['subject','composition','light','color','background']) words(r[k]);
  });
}
export function checkIntent(v, previous) {
  exact(v,['scope','editGroups','reinterpret','rules','direction'],'INTENT_FIELDS');
  words(v.direction,300);
  requireThat(scopes.includes(v.scope) && typeof v.reinterpret === 'boolean','INTENT');
  requireThat(Array.isArray(v.editGroups) && v.editGroups.length > 0 && v.editGroups.every(g => groups.includes(g)) &&
    new Set(v.editGroups).size === v.editGroups.length,'EDIT_GROUPS');
  requireThat(Array.isArray(v.rules) && v.rules.length <= 24,'RULES');
  for (const r of v.rules) {
    checkRule(r,previous);
    requireThat(!previous || v.editGroups.includes(fieldMap[r.field]), 'RULE_OUTSIDE_EDIT');
  }
}
function continuity(p) {
  // Text-only paraphrases cannot create a photographic revision.
  return {...metrics(p), target:p.composition.target, nativeStyle:nativeStyle(p),
    background:p.space.background, lightDirection:p.light.description};
}
function activeRules(previous, intent) {
  const replaced = new Set(intent.rules.map(r => r.field));
  return [...(previous?.constraints ?? []).filter(r => !replaced.has(r.field)), ...intent.rules];
}
function standing(rules, profile) {
  const current=metrics(profile);
  return rules.map(r => ['increase','decrease'].includes(r.op) ?
    {field:r.field,op:r.op === 'increase' ? 'gte' : 'lte',value:current[r.field]} : r);
}
function photoFacets(p) {
  const f=metrics(p);
  const composition = {P01:'rule_of_thirds',P02:'centered',P03:'symmetrical',P08:'leading_lines',P15:'minimal'}[f.presetId];
  return {...f,temperature:f.warmth > 0 ? 'warm' : f.warmth < 0 ? 'cool' : 'neutral',composition,
    negativeSpace:f.coverage < .25 ? 'generous' : f.coverage > .55 ? 'little' : 'balanced',
    subjectSize:f.coverage < .25 ? 'small' : f.coverage > .55 ? 'close' : 'medium'};
}
function tasteFit(facets, preferences) {
  let result=0;
  for (const pref of preferences) if (facets[pref.key] === pref.value) result += pref.direction === 'avoid' ? -1 : 1;
  return Math.max(-4,Math.min(4,result));
}
function exampleFit(facets, examples) {
  // Only comparable observed fields participate; do not infer a mood or subject count from a lens or a preset.
  let best=0;
  for (const ex of examples) {
    const pairs=Object.entries(ex.facets).filter(([key])=>Object.hasOwn(facets,key));
    if(pairs.length) best=Math.max(best,pairs.filter(([key,value])=>facets[key]===value).length/pairs.length);
  }
  return best;
}
function eligible(p, intent, prev, rules) {
  const old=prev?.styleProfile, before=old ? metrics(old) : null;
  if (old && groups.some(k => !intent.editGroups.includes(k) && !isDeepStrictEqual(p[k],old[k]))) return false;
  if (old && isDeepStrictEqual(continuity(p),continuity(old))) return false;
  if (old && intent.reinterpret && ['presetId','coverage','warmth','zoom','lighting','brightness','mode','accent','contrast','texture','saturation','side','horizon','aspect','centerX','centerY']
    .every(k => isDeepStrictEqual(metrics(p)[k],before[k]))) return false;
  return rules.every(r => meets(r,metrics(p),before));
}
export function choose(proposals, intent, previous, preferences, examples=[], policy=null) {
  requireThat(Array.isArray(proposals) && proposals.length >= 2 && proposals.length <= 5,'NEED_DISTINCT_CANDIDATES');
  const rules = policy?.rules ?? activeRules(previous,intent);
  const seen = new Set(), labels = new Set(), ranked = [];
  for (const c of proposals) {
    exact(c,['label','styleProfile','meetsInstruction','instructionFit','subjectFit','referenceFit','creativeFit','reason'],'CANDIDATE_FIELDS');
    words(c.label,48); words(c.reason,260); validateProfile(c.styleProfile);
    const material=digest(continuity(c.styleProfile));
    requireThat(!seen.has(material) && !labels.has(c.label),'DUPLICATE_CANDIDATE');
    seen.add(material); labels.add(c.label);
    const scores=[c.instructionFit,c.subjectFit,c.referenceFit,c.creativeFit];
    requireThat(typeof c.meetsInstruction === 'boolean' && scores.every(i => Number.isInteger(i) && numberIn(i,0,100)),'CANDIDATE_SCORES');
    if (!c.meetsInstruction || !eligible(c.styleProfile,intent,previous,rules) || (policy && !policy.accept(c.styleProfile))) continue;
    // A verified preference can break a close creative comparison, never a directive or subject mismatch.
    const observed=photoFacets(c.styleProfile);
    const taste=tasteFit(observed,preferences),example=exampleFit(observed,examples);
    const misses=policy?policy.toneMisses(c.styleProfile):[];
    if(misses.some(m=>m.reason==='OPPOSITE_NATIVE_DELTA'))continue;
    const rank=policy?[-misses.length,c.instructionFit,c.subjectFit,c.referenceFit,taste,example,c.creativeFit]:
      [c.instructionFit,c.subjectFit,c.referenceFit,c.creativeFit+taste,c.creativeFit,example];
    ranked.push({choice:c,rank,misses});
  }
  requireThat(ranked.length,'NO_COMPATIBLE_GOAL');
  ranked.sort((a,b) => {
    for (let i=0;i<a.rank.length;i++) if(a.rank[i]!==b.rank[i]) return b.rank[i]-a.rank[i];
    return a.choice.label < b.choice.label ? -1 : a.choice.label > b.choice.label ? 1 : 0;
  });
  const choice=ranked[0].choice;
  return {choice,eligibleCount:ranked.length,constraints:standing(rules,choice.styleProfile),...(policy?{nativeMisses:ranked[0].misses}:{})};
}
export function verifyGoal(goal) {
  const {digest:sum,...body}=goal;
  exact(body,['schema','goalId','version','parentDigest','requestId','inputDigest','analysis','direction','constraints',
    'styleProfile','styleToken','taste','selection'],'GOAL_FIELDS');
  requireThat(body.schema === 'ReferenceGoalV1' && idOK(body.goalId) && idOK(body.requestId) &&
    Number.isSafeInteger(body.version) && body.version >= 1 && (body.version === 1 ? body.parentDigest === null :
      digestOK(body.parentDigest)) && digestOK(body.inputDigest),'GOAL_IDENTITY');
  checkAnalysis(body.analysis,body.analysis?.length); words(body.direction,300);
  requireThat(Array.isArray(body.constraints),'GOAL_CONSTRAINTS');
  for(const rule of body.constraints) checkRule(rule,null);
  validateProfile(body.styleProfile);
  requireThat(body.constraints.every(r => meets(r,metrics(body.styleProfile),null)),'GOAL_CONSTRAINT_MISMATCH');
  requireThat(body.styleToken === nativeStyle(body.styleProfile), 'GOAL_STYLE');
  exact(body.taste,['status','revision','count'],'TASTE_RECEIPT');
  const t=body.taste;
  requireThat(['VERIFIED','VERIFIED_EMPTY','UNAVAILABLE'].includes(t.status) && Number.isSafeInteger(t.count) &&
    t.count>=0 && (t.status==='VERIFIED' ? t.count>0 : t.count===0) &&
    (t.status==='UNAVAILABLE' ? t.revision===null : Number.isSafeInteger(t.revision)&&t.revision>=0),'TASTE_RECEIPT');
  const s=body.selection;
  exact(s,['label','reason','candidates','eligible'],'SELECTION'); words(s.label,48); words(s.reason,260);
  requireThat(Number.isInteger(s.candidates) && numberIn(s.candidates,2,5) && Number.isInteger(s.eligible) &&
    numberIn(s.eligible,1,s.candidates),'SELECTION_COUNT');
  requireThat(digestOK(sum) && digest(body) === sum,'GOAL_DIGEST_MISMATCH');
  return goal;
}
export function handoff(goal) {
  verifyGoal(goal);
  const packet=freeze(structuredClone(goal));
  return Object.freeze({B:packet,C:packet});
}
export const modelFields = {groups,scopes,ruleFields,choices,modes,accentEffects};

/** Each consumer gets its expected key from the authoritative active shot, never from the packet itself. */
export function acceptHandoff(packet, expected) {
  verifyGoal(packet);
  requireThat(expected && ['goalId','version','digest'].every(k=>packet[k]===expected[k]),'STALE_REFERENCE_GOAL');
  return freeze(structuredClone(packet));
}
