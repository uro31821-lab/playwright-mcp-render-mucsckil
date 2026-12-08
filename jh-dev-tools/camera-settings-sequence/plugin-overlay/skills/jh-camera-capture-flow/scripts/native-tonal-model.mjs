/** Coefficients of the existing JH218 ShotStyleTone, in native declaration order. This is a projection, not hardware readback. */
const coefficients={
  NATURAL:[0,0,0,0,0,0],PORTRAIT_POP:[0,0,0,0,0,0],
  DREAMY_LANDSCAPE:[-.065,-.19,0,0,0,4],FILM_MONOCHROME:[-1,0,0,0,0,0],
  WARM_TONE:[0,0,.11,.012,-.105,2],COOL_TONE:[.03,.035,-.06,.006,.085,0],
  GENTLE:[-.06,-.09,.02,.005,-.01,2],LOVELY:[.035,-.055,.055,.01,.005,3],
  CUTE:[.11,.015,.04,.02,-.015,3],REFINED:[-.045,.075,-.01,.005,.018,0],
  PREMIUM:[-.11,.075,.02,.01,-.005,-2],APPETIZING:[.12,.055,.06,.027,-.045,2],CRISP:[.025,.09,0,0,0,0],
};
const names=Object.keys(coefficients),lum=[.2126,.7152,.0722];
const luma=rgb=>rgb.reduce((v,c,i)=>v+c*lum[i],0);
export function projectTonePatch(token,input) {
  const match=typeof token==='string' && /^([A-Z_]+(?:\+[A-Z_]+){0,2})@(\d{1,3})$/.exec(token);
  if(!match)throw Error('INVALID_NATIVE_TONE_TOKEN');
  const selected=match[1].split('+'),strength=Number(match[2])/100;
  if(strength>1 || selected.some(n=>!Object.hasOwn(coefficients,n)) ||
    new Set(selected).size!==selected.length || (selected.includes('NATURAL')&&selected.length>1) ||
    (selected.includes('WARM_TONE')&&selected.includes('COOL_TONE')))throw Error('INVALID_NATIVE_TONE_TOKEN');
  const tones=names.filter(k=>selected.includes(k)&&!['NATURAL','PORTRAIT_POP','FILM_MONOCHROME'].includes(k));
  const mono=selected.includes('FILM_MONOCHROME');
  if(mono)tones.push('FILM_MONOCHROME'); // Signed native tokens apply monochrome last.
  const effective=strength/(1+.3*Math.max(tones.length-1,0));
  let saturation=1,contrast=1,rgb=[...input];
  for(const effect of tones) {
    const t=effect==='FILM_MONOCHROME' && tones.length>1?strength:effective;
    const [s,c,r,g,b,offset]=coefficients[effect];
    const saturationGain=1+s*t,contrastGain=1+c*t,gains=[r,g,b],mid=luma(rgb);
    rgb=rgb.map((channel,i)=>(mid+saturationGain*(channel-mid))*contrastGain*(1+gains[i]*t)+128*(1-contrastGain)+offset*t);
    saturation*=saturationGain;contrast*=contrastGain;
  }
  return {saturation:saturation-1,contrast:contrast-1,rgb};
}
export function toneResponse(token) {
  const {saturation,contrast,rgb}=projectTonePatch(token,[128,128,128]);
  return {saturation,contrast,brightness:(luma(rgb)-128)/128,color_temperature:(rgb[0]-rgb[2])/128};
}
const neutral={color:{warmth:0,saturation:'natural',contrast:'natural'},light:{brightness:'balanced'}};
const ordinal={saturation:['low','natural','high'],contrast:['soft','natural','strong'],brightness:['dark','balanced','bright']};
const dimensions=['saturation','contrast','brightness','color_temperature'];
function intended(profile,axis) {
  if(axis==='color_temperature')return profile.color.warmth;
  return ordinal[axis].indexOf(axis==='brightness'?profile.light.brightness:profile.color[axis]);
}
export function unrepresentedToneEdits(profile,previous,requests,nativeStyleFn) {
  const before=previous??neutral;
  const baseline=toneResponse(previous?nativeStyleFn(previous):'NATURAL@0'),after=toneResponse(nativeStyleFn(profile));
  const missing=[];
  for(const dimension of dimensions) {
    if(!requests.some(r=>r.dimension===dimension && r.polarity==='seek'))continue;
    const wanted=Math.sign(intended(profile,dimension)-intended(before,dimension));
    if(!wanted)continue;
    const delta=after[dimension]-baseline[dimension];
    if(Math.abs(delta)<1e-7)missing.push({dimension,reason:'NO_NATIVE_DELTA'});
    else if(wanted*delta<0)missing.push({dimension,reason:'OPPOSITE_NATIVE_DELTA'});
  }
  return missing;
}
export const nativeToneVocabulary={
  description:'Relative global preset behavior at strength 55. saturation and contrast are changes in native scalar components. brightness and color_temperature describe a neutral mid-gray patch. These are not exposure sliders, Kelvin, local masks or real-camera readback.',
  at55:Object.fromEntries(names.map(name=>[name,Object.fromEntries(Object.entries(toneResponse(name+'@55')).map(([k,v])=>[k,Number(v.toFixed(4))]))])),
};
