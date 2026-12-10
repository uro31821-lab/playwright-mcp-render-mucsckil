/** 제공된 에비서 기록만 사용하는 읽기 전용 표시 보완. */
import {z} from 'zod';
import {preferenceRevisionsSchema,resolveSuppliedPreferenceState} from '../../ordinary-peer/preference-revisions.mjs';
import {opsText} from './presentation.mjs';

const context='A2UI 비서관리비서';
const items=['글씨 크기','출력 형식','자주 쓰는 선택'];
export function createOpsDisplayPreferencesSchema(zod) {
  return zod.array(preferenceRevisionsSchema(zod)).max(3)
    .describe('실제로 제공된 에비서 선호 원기록. 문맥 A2UI 비서관리비서, 항목 글씨 크기·출력 형식·자주 쓰는 선택. 일회 지시는 현재 원결과의 contextBinding과 같은 회차에서만 사용.');
}
const schema=createOpsDisplayPreferencesSchema(z);
const normalized=s=>s.normalize('NFC');

export function applyOpsDisplayPreferences({model,text,preferences,contextBinding,partialUpdate=false}) {
  if(preferences===undefined)return text;
  const parsed=schema.safeParse(preferences);
  if(!parsed.success)return text+'\n개인 맞춤 표시 보류: 선호 기록 형식 확인 필요.';
  if(!parsed.data.length)return text;
  const notes=[],byItem=new Map();
  let rejected=0,compact=false;
  for(const input of parsed.data){
    const q=input.preferenceQuery;
    if(normalized(q.context)!==context||!items.includes(normalized(q.item))||
       (q.occasion!=null&&(!/^[a-f0-9]{64}$/.test(contextBinding??'')||q.occasion!==contextBinding))){
      rejected++;continue;
    }
    const item=normalized(q.item);
    if(!byItem.has(item))byItem.set(item,[]);
    byItem.get(item).push(input);
  }
  for(const item of items){
    const inputs=byItem.get(item);
    if(!inputs)continue;
    if(inputs.length!==1){notes.push(item+': 중복 기록 대조 필요 · 기존 표시 유지');continue;}
    const state=resolveSuppliedPreferenceState(inputs[0]);
    if(state.effective.kind!=='set'){
      const reason={uncertain:'상충 또는 값 미확인',withdrawn:'철회됨',absent:'관련 기록 없음'}[state.effective.kind]??'미확인';
      notes.push(item+': '+reason+' · 기존 표시 유지');continue;
    }
    const value=state.effective.value;
    const basis=state.once?.kind==='set'?'이번 회차 지시':'기본 선호';
    if(item==='글씨 크기'){
      if(!['작게','기본','크게'].includes(value)){notes.push(item+': 지원하지 않는 값 · 기존 표시 유지');continue;}
      notes.push('글씨 선호: '+value+' ('+basis+') · 지원하는 화면에서만 반영');
    }else if(item==='출력 형식'){
      if(!['요약','전체'].includes(value)){notes.push(item+': 지원하지 않는 값 · 기존 표시 유지');continue;}
      if(partialUpdate)notes.push('출력 형식: '+value+' ('+basis+') · 이번 원자료 변경·복구 안내 우선 유지');
      else{
        compact=value==='요약';
        notes.push('출력 형식: '+value+' ('+basis+')');
      }
    }else{
      const matches=model.tasks.map((row,index)=>({row,index})).filter(({row})=>normalized(row.card.title)===value);
      if(matches.length!==1){notes.push('자주 쓰는 선택: 현재 목록에서 한 항목으로 확인되지 않음 · 자동 선택 없음');continue;}
      const {row,index}=matches[0];
      notes.push('자주 쓰는 선택 안내: 현재 '+(index+1)+'번 '+row.card.title+' ('+basis+') · 자동 선택 없음');
    }
  }
  if(rejected)notes.push('다른 문맥·회차 또는 미지원 항목 '+rejected+'건은 적용하지 않음');
  const base=compact?opsText(model,{compact:true}):text;
  return base+'\n\n개인 맞춤 표시 · 제공된 에비서 기록 기준\n'+notes.join('\n')+
    '\n원자료·번호·선택·실행 권한과 선호 저장 상태는 변경하지 않습니다.';
}
