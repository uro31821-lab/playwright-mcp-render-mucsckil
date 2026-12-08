/** Room B translates an already sealed A goal. The vocabulary describes capabilities, not user adjectives. */
import {isDeepStrictEqual} from 'node:util';
import {EFFECTS} from './compile-settings.mjs';
import {exact,freeze,nativeStyle,requireThat,verifyGoal,words} from './reference-goal.mjs';
import {prepareSettings} from './prepare-settings.mjs';
import {unrepresentedToneEdits} from './native-tonal-model.mjs';

const nativeKeys=['mode','style','zoom'];
const geometry=new Set(['composition','framing','subject','subject_position','subject_size','space','negative_space',
  'distance','camera_distance','light','subject_emphasis','background_emphasis','aspect','focus']);
const unknownDirect={
  white_balance:'WB 모드·색온도 K·색조 수동 설정 및 센서 화이트밸런스 재조회가 제공되지 않는다.',
  exposure:'EV·측광값을 직접 지정하거나 그 수치를 확인할 수 없다.',
  aperture:'조리개 수치 설정과 재조회가 제공되지 않는다.',
  shutter_speed:'셔터 속도 설정과 재조회가 제공되지 않는다.',
  iso:'ISO 설정과 재조회가 제공되지 않는다.',
  hue:'선택 영역 또는 특정 색조의 독립 HSL 제어가 제공되지 않는다.',
  texture:'필름 입자·피부 보정·질감 필터를 독립적으로 적용할 수 없다.',
};
const tonalEffects={
  color_temperature:['WARM_TONE','COOL_TONE','GENTLE','LOVELY','CUTE','REFINED','PREMIUM','APPETIZING'],
  brightness:['WARM_TONE','DREAMY_LANDSCAPE','GENTLE','LOVELY','CUTE','PREMIUM','APPETIZING'],
  saturation:['DREAMY_LANDSCAPE','COOL_TONE','FILM_MONOCHROME','GENTLE','LOVELY','CUTE','REFINED','PREMIUM','APPETIZING','CRISP'],
  contrast:['DREAMY_LANDSCAPE','COOL_TONE','GENTLE','LOVELY','CUTE','REFINED','PREMIUM','APPETIZING','CRISP'],
  sharpness:['CRISP'],
};
const tonalLimit={
  color_temperature:'확인할 수 있는 값은 앱의 톤 프리셋이며 센서 색온도 K·AWB는 확인할 수 없다.',
  brightness:'톤의 밝기 인상만 근사하며 노출 보정값·밝기 수치를 보장하지 않는다.',
  saturation:'전체 프리셋의 채도 인상만 근사하며 채도 수치를 독립 제어하지 않는다.',
  contrast:'전체 프리셋의 대비 인상만 근사하며 대비 수치를 독립 제어하지 않는다.',
  sharpness:'CRISP는 국부 선예도 필터나 초점 거리가 아닌 명암·채도 변화다.',
};
const keyOf=goal=>({goalId:goal.goalId,version:goal.version,digest:goal.digest});
const nativeOf=goal=>({mode:goal.styleProfile.mode,style:goal.styleToken,zoom:goal.styleProfile.zoom});
export const sameNativeValue=(key,a,b)=>key==='zoom' ? Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<=.02 : a===b;
function classify(request,goal,missed) {
  exact(request,['dimension','description','degree','polarity'],'VISUAL_REQUEST_FIELDS');
  const {dimension,description,degree,polarity}=request;
  requireThat(typeof dimension==='string'&&/^[a-z][a-z0-9_]{0,47}$/.test(dimension)&&
    ['subtle','standard','strong'].includes(degree)&&['seek','preserve','avoid'].includes(polarity),'VISUAL_REQUEST');
  words(description,300,'VISUAL_DESCRIPTION');
  let fulfillment='UNSUPPORTED',nearest=null,limitation=null;
  if(['zoom','mode','style'].includes(dimension)) {
    fulfillment='NATIVE_SETTING';nearest=nativeOf(goal)[dimension];
  } else if(geometry.has(dimension)) {
    fulfillment='FIELD_GUIDANCE';
    nearest=dimension==='aspect'?goal.styleProfile.aspect:goal.styleProfile.composition.presetId;
    limitation='확정한 구도와 물리적 이동의 목표이며 사용자가 움직였는지는 별도 현장 관찰이 필요하다.';
  } else if(Object.hasOwn(tonalEffects,dimension)) {
    const effects=goal.styleToken.split('@')[0].split('+');
    const matched=effects.some(e=>tonalEffects[dimension].includes(e));
    if(matched){fulfillment='PRESET_APPROXIMATION';nearest=goal.styleToken;}
    else if(dimension==='brightness'){
      fulfillment='FIELD_GUIDANCE';nearest=goal.styleProfile.light.description;
    }
    limitation=tonalLimit[dimension];
  } else {
    limitation=Object.hasOwn(unknownDirect,dimension)?unknownDirect[dimension]:'현재 카메라 계약에 해당 설정의 쓰기·재조회 필드가 없다.';
    // Measured Kelvin/EV/HSL remain unsupported even when the selected profile offers an alternative.
    if(dimension==='white_balance' && goal.styleToken!=='NATURAL@0' &&
       goal.styleToken.split('@')[0].split('+').some(e=>tonalEffects.color_temperature.includes(e)))nearest=goal.styleToken;
    if(dimension==='exposure')nearest=goal.styleProfile.light.description;
  }
  const capability=fulfillment;
  const unresolved=missed.find(row=>row.dimension===dimension);
  if(polarity==='seek' && unresolved && Object.hasOwn(tonalEffects,dimension)) {
    if(dimension==='brightness') {
      fulfillment='FIELD_GUIDANCE';nearest=goal.styleProfile.light.description;
    }else {
      fulfillment='VISUAL_TARGET_ONLY';nearest=null;
    }
    limitation=tonalLimit[dimension]+' 선택된 토큰에서 요구한 방향의 색조 변화를 확인할 수 없다.';
  }else if(polarity!=='seek')fulfillment='CONSTRAINT';
  return {...request,fulfillment,capability,nearest,limitation,tonalGap:unresolved?.reason??null};
}

export function planShootingApplication({goal,previous=null,requests=[]}) {
  verifyGoal(goal);
  if(previous) {
    verifyGoal(previous);
    requireThat(previous.goalId===goal.goalId && (previous.digest===goal.digest ||
      (previous.version+1===goal.version && previous.digest===goal.parentDigest)),'APPLICATION_PARENT_MISMATCH');
  }else requireThat(goal.version===1,'APPLICATION_PARENT_REQUIRED');
  requireThat(Array.isArray(requests)&&requests.length<=48,'VISUAL_REQUESTS');
  const gaps=unrepresentedToneEdits(goal.styleProfile,previous?.styleProfile??null,requests,nativeStyle);
  const controls=requests.map(r=>classify(r,goal,gaps));
  const nativeTarget=nativeOf(goal);
  const prior=previous?nativeOf(previous):null;
  const nativeChanges=nativeKeys.filter(k=>!prior||nativeTarget[k]!==prior[k]);
  // The A parent is the proof for the comparison and is transient. No frames or source media are in this packet.
  return freeze({schema:'ShootingApplicationV1',status:'PLANNED_NOT_APPLIED',reference:keyOf(goal),
    parentProof:previous?structuredClone(previous):null,nativeTarget,nativeChanges,controls,
    unsupportedOnly:controls.length>0 && controls.every(c=>c.fulfillment==='VISUAL_TARGET_ONLY' ||
      (c.capability==='UNSUPPORTED' && !(c.polarity==='seek' && c.dimension==='white_balance' && c.nearest && nativeChanges.includes('style'))))});
}
export function verifyShootingApplication(goal,plan) {
  requireThat(plan?.schema==='ShootingApplicationV1' && Array.isArray(plan.controls),'APPLICATION_FIELDS');
  const requests=plan.controls.map(({dimension,description,degree,polarity})=>({dimension,description,degree,polarity}));
  const actual=planShootingApplication({goal,previous:plan.parentProof,requests});
  requireThat(isDeepStrictEqual(plan,actual),'APPLICATION_PLAN_MISMATCH');
  return actual;
}

// A read frame carries actual mode, zoom and style. Prior native status is only corroborating evidence from the same session.
export function nativeBaseline(frame,priorStatus=null) {
  const scoped=priorStatus?.ok===true && priorStatus.appliedToCamera===true &&
    priorStatus.status==='APPLIED_VERIFIED' && priorStatus.sessionId===frame.sessionId;
  return {mode:typeof frame.mode==='string'?frame.mode:null,zoom:Number.isFinite(frame.zoom)?frame.zoom:null,
    style:typeof frame.style==='string' && (frame.styleVerified===true ||
      (frame.styleVerified!==false && scoped && priorStatus.actualStyle===frame.style))?frame.style:null,
    sessionId:frame.sessionId,frameId:frame.frameId};
}
export function projectionLimits(plan,goal,frame,before) {
  const limits=[];
  if(Math.abs(frame.aspect/goal.styleProfile.aspect-1)>=.025) limits.push({field:'aspect',code:'REFERENCE_ASPECT_MISMATCH',
    requested:goal.styleProfile.aspect,observed:frame.aspect});
  const maxZoom=Math.min(20,frame.maxZoom);
  if(plan.nativeTarget.zoom<frame.minZoom || plan.nativeTarget.zoom>maxZoom)
    limits.push({field:'zoom',code:'REFERENCE_ZOOM_UNSUPPORTED',requested:plan.nativeTarget.zoom,min:frame.minZoom,max:maxZoom,
      nearestSupportedZoom:frame.minZoom<=maxZoom?Math.max(frame.minZoom,Math.min(maxZoom,plan.nativeTarget.zoom)):null});
  for(const field of nativeKeys) if(!plan.nativeChanges.includes(field) &&
    !sameNativeValue(field,before[field],plan.nativeTarget[field]))
    limits.push({field,code:before[field]==null?'UNCHANGED_NATIVE_BASELINE_UNCONFIRMED':'UNCHANGED_NATIVE_SETTING_DIFFERS'});
  return limits;
}

function canonicalStylePlan(goal) {
  const [names,strength]=goal.styleToken.split('@'),effects=names.split('+');
  requireThat(effects.every(key=>Object.hasOwn(EFFECTS,key)),'UNSUPPORTED_STYLE');
  const intensity=Number(strength)===85?'strong':Number(strength)===30?'subtle':'standard';
  return {effects,intensity};
}
/** The goal transport needs exact geometry. Partial fallback may change mode/style on the existing settings-only route. */
export function partialSettings(plan,goal,frame,before,scope) {
  const changed=plan.nativeChanges.filter(k=>['mode','style'].includes(k) &&
    !sameNativeValue(k,before[k],plan.nativeTarget[k]));
  if(!changed.length || !Number.isFinite(before.zoom) || (!changed.includes('mode')&&!before.mode)) return null;
  const mode=changed.includes('mode')?plan.nativeTarget.mode:null;
  let style=changed.includes('style')?canonicalStylePlan(goal):{effects:[]};
  // A mode switch can reset its style. Carry an unchanged native style only if it can be encoded exactly.
  if(mode && !changed.includes('style')) {
    if(!before.style)return null;
    const [names,strength]=before.style.split('@');
    const intensity=({0:'standard',30:'subtle',35:'natural',55:'standard',85:'strong',100:'standard'})[strength];
    if(!intensity)return null;
    style={effects:names.split('+'),intensity};
  }
  const compilerPlan={mode,...style};
  const prepared=prepareSettings({plan:compilerPlan,commandId:scope.commandId,taskDigest:scope.taskDigest,deviceId:scope.deviceId});
  if(!prepared.ok || (prepared.expected.styleToken!==null &&
    prepared.expected.styleToken!==(changed.includes('style')?plan.nativeTarget.style:before.style))) return null;
  return {toolArgs:prepared.toolArgs,compilerPlan,changed,
    // A style-only command preserves the physical mode/zoom. A mode switch may invalidate the field frame.
    expected:{mode:mode??before.mode,style:prepared.expected.styleToken??before.style,zoom:before.zoom},
    priorSession:frame.sessionId};
}

export function applicationReport(plan,before,status,actual=null,limits=[]) {
  const readback=actual?{mode:actual.mode,style:actual.style,zoom:actual.zoom}:null;
  const verified=status==='NATIVE_GOAL_VERIFIED'||status==='PARTIAL_NATIVE_VERIFIED';
  const controls=plan.controls.map(control=>{
    const key=control.fulfillment==='PRESET_APPROXIMATION'?'style':control.dimension;
    let evidence='DIRECT_CONTROL_UNSUPPORTED';
    if(control.fulfillment==='CONSTRAINT')evidence='INTENT_CONSTRAINT_ONLY';
    if(control.fulfillment==='FIELD_GUIDANCE'||control.fulfillment==='VISUAL_TARGET_ONLY')evidence='VISUAL_GOAL_ONLY';
    if(control.fulfillment==='NATIVE_SETTING'||control.fulfillment==='PRESET_APPROXIMATION') {
      const matches=readback&&sameNativeValue(key,readback[key],plan.nativeTarget[key]);
      if(verified&&matches)evidence=key==='style'&&control.fulfillment==='PRESET_APPROXIMATION'?'TOKEN_VERIFIED_ONLY':'NATIVE_VALUE_VERIFIED';
      else evidence='NOT_VERIFIED';
    }
    return {...control,evidence};
  });
  return {reference:plan.reference,status,controls,nativeTarget:plan.nativeTarget,
    nativeChanges:plan.nativeChanges,limits,before:before?{mode:before.mode,style:before.style,zoom:before.zoom}:null,readback,
    changedInReadback:readback&&before?nativeKeys.filter(k=>before[k]!=null && readback[k]!=null &&
      !sameNativeValue(k,before[k],readback[k])):[],
    automaticReplayAllowed:false};
}
