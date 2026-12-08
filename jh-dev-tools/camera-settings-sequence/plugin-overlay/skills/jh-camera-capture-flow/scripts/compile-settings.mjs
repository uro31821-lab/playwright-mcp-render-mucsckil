import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

// This is a capability serializer, NOT a natural-language keyword classifier.
// The host model resolves the user's meaning, negation and dialogue context first.
// Canonical phrases are verified against the unchanged JH214 direct-request parser.
export const MODES = Object.freeze({
  AI_AUTO:'AI 자동', GENERAL:'일반모드', FOOD:'음식모드', PORTRAIT:'인물모드',
  LANDSCAPE:'풍경모드', NIGHT:'야간모드', CLOSEUP_DOCUMENT:'문서모드'
});
export const EFFECTS = Object.freeze({
  NATURAL:'원래대로', PORTRAIT_POP:'인물 강조', DREAMY_LANDSCAPE:'몽환적으로',
  FILM_MONOCHROME:'흑백', WARM_TONE:'따뜻하게', COOL_TONE:'시원하게',
  GENTLE:'온화하게', LOVELY:'사랑스럽게', CUTE:'귀엽게', REFINED:'세련되게',
  PREMIUM:'고급스럽게', APPETIZING:'맛있게', CRISP:'또렷하게'
});
export const INTENSITIES = Object.freeze(['subtle','standard','strong','natural']);
const strengthWords = {subtle:'살짝',standard:'',strong:'강하게',natural:'자연스럽게'};
const fail = code => ({ok:false,code,request_text:null,willApply:false,automaticReplayAllowed:false});

export function compileSettings(plan) {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) return fail('INVALID_PLAN');
  if (Object.keys(plan).some(k=>!['mode','effects','intensity'].includes(k))) return fail('UNSUPPORTED_FIELD');
  const {mode=null,effects=[],intensity='standard'}=plan;
  if (mode!==null && (typeof mode!=='string' || !Object.hasOwn(MODES,mode))) return fail('UNSUPPORTED_MODE');
  if (!Array.isArray(effects) || effects.length>3 || effects.some(e=>typeof e!=='string'||!Object.hasOwn(EFFECTS,e))) return fail('UNSUPPORTED_EFFECTS');
  if (new Set(effects).size!==effects.length) return fail('DUPLICATE_EFFECT');
  if (!INTENSITIES.includes(intensity)) return fail('UNSUPPORTED_INTENSITY');
  if (effects.includes('WARM_TONE') && effects.includes('COOL_TONE')) return fail('CONFLICTING_TEMPERATURE');
  if (effects.includes('NATURAL') && effects.length>1) return fail('RESET_CANNOT_BE_COMBINED');
  if (mode===null && effects.length===0) return fail('NO_SETTINGS_CHANGE');
  const ordered=Object.keys(EFFECTS).filter(e=>effects.includes(e));
  const reset=ordered.includes('NATURAL');
  // Java EnumSet readback uses enum declaration order, not the model's order.
  const strength=reset?0:intensity==='subtle'?30:intensity==='strong'?85:
    intensity==='natural'?35:ordered.length===1&&ordered[0]==='FILM_MONOCHROME'?100:55;
  // The original parser overrides unqualified single monochrome to 100 AFTER
  // its natural cap. An explicit strong qualifier takes the cap path (85 -> 35)
  // without that override. This is a transport encoding, not a user instruction.
  const qualifier=intensity==='natural'&&ordered.length===1&&ordered[0]==='FILM_MONOCHROME'
    ?'강하게 자연스럽게':strengthWords[intensity];
  const words=[mode===null?'':MODES[mode],...ordered.map(e=>EFFECTS[e]),
    ordered.length&&!reset?qualifier:''];
  const request_text=words.filter(Boolean).join(' ');
  if (!request_text || request_text.length>160 || /[\u0000-\u001f\u007f]/u.test(request_text)) return fail('INVALID_TRANSPORT_TEXT');
  return {ok:true,code:'READY_SETTINGS_ONLY',request_text,
    expected:{mode,styleToken:ordered.length?ordered.join('+')+'@'+strength:null},
    willApply:false,automaticReplayAllowed:false};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const bytes=readFileSync(0);
    const result=bytes.length>8192?fail('PLAN_TOO_LARGE'):compileSettings(JSON.parse(bytes.toString('utf8')));
    process.stdout.write(JSON.stringify(result)+'\n');
    if (!result.ok) process.exitCode=2;
  } catch {
    process.stdout.write(JSON.stringify(fail('INVALID_PLAN_JSON'))+'\n');process.exitCode=2;
  }
}
