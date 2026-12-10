/** Synthetic settings only. No current phone, real command or native observation. */
export function deviceFixture(domain = 'camera') {
  if (!['camera','audio'].includes(domain)) throw Error('Unknown synthetic device domain');
  const source = 'https://example.invalid/jh-a2ui/synthetic/device/' + domain;
  return {domain,source:{ref:source,label:'합성 설정 자료',ownerScope:'personal-jh',
    threadId:'synthetic-device-thread-'+domain,taskId:'synthetic-device-task-'+domain,
    recordedAt:'2026-12-10T10:00:00+09:00',observedAt:'2026-12-10T10:01:00+09:00'},
    taskDigest:'b'.repeat(64),target:{platform:'android',deviceId:'synthetic-phone-only',label:'가상 Android 기기'},
    options: domain === 'camera' ? [
      {id:'option-a',label:'음식 · 맛있게',settings:{mode:'FOOD',effects:['APPETIZING'],intensity:'standard'},
        sources:[{ref:source+'/reference',label:'합성 참고사진 원본 링크'}]},
      {id:'option-b',label:'인물 · 자연스럽게',settings:{mode:'PORTRAIT',effects:['GENTLE'],intensity:'natural'},sources:[]}
    ] : [
      {id:'option-a',label:'보컬 프리셋',command:{action:'preset',preset:'vocals',scope:'current_item'},sources:[]},
      {id:'option-b',label:'야간 프리셋',command:{action:'preset',preset:'night',scope:'locked'},sources:[]}
    ],selectedOptionId:null};
}

export function syntheticDeviceObservation(state = 'waiting', optionId = 'option-a') {
  const known = {waiting:['기기 확인 대기','합성 재생 대기 응답입니다. 실제 기기 응답이 아닙니다.'],
    applied:['적용 확인','합성 적용 확인 응답입니다. 실제 기기 응답이 아닙니다.'],
    unknown:['기기 적용 미확인','합성 응답 누락입니다. 자동 재전송하지 않습니다.']};
  if (!known[state]) throw Error('Unknown synthetic observation');
  const second = {applied:3,waiting:4,unknown:5}[state];
  return {state,label:known[state][0],detail:known[state][1],optionId,requestBinding:'c'.repeat(64),
    requestedAt:'2026-12-10T01:01:00.000Z',observedAt:`2026-12-10T01:01:0${second-1}.000Z`,
    checkedAt:`2026-12-10T01:01:0${second}.000Z`,values:[{label:'응답 범위',value:'합성 검증 전용'}],
    nativeCode:'SYNTHETIC_ONLY',source:'host_jobs',automaticReplayAllowed:false};
}
