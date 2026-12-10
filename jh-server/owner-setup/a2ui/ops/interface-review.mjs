/** 제공된 반복 입력·재선택 관찰만 검토한다.
 * 입력 내용, 개인정보, 승인값을 수집하거나 영속 저장하지 않는다.
 * 개선 후보는 화면 검토용이며 실제 설정·업무·권한을 변경하지 않는다. */
import {z} from 'zod';

const stages={
  input:'정보 입력',selection:'항목 선택',review:'내용 검토',
  recovery:'오류 복구',authentication:'본인인증',approval:'승인·결제'
};
const kinds={repeat_input:'반복 입력',reselection:'재선택'};
const reasons={
  unreadable:'화면 글씨·표시 문제',unclear_option:'선택 항목 불명확',
  lost_selection:'기존 선택 유실',duplicate_prompt:'같은 질문 반복',
  changed_conditions:'원자료·조건 변경',required_confirmation:'필수 확인',
  unknown:'원인 미확인'
};
const improvements={
  unreadable:'연한 배경의 읽기 쉬운 항목과 문자·번호 대안을 제공',
  unclear_option:'담당 업무와 선택 항목의 정확한 이름을 함께 표시',
  lost_selection:'같은 원자료의 이전 선택을 복원하고 변경되면 다시 검토',
  duplicate_prompt:'현재 원자료에 이미 확인된 비민감 정보는 다시 묻지 않되 필요한 확인은 유지'
};
const protectedStage=new Set(['authentication','approval']);
const protectedReason=new Set(['changed_conditions','required_confirmation']);
const digest=zod=>zod.string().regex(/^[a-f0-9]{64}$/);

export function createOpsInterfaceReviewSchema(zod) {
  return zod.object({
    taskId:zod.string().regex(/^ops-[a-f0-9]{64}$/),
    sourceRevision:digest(zod),contextBinding:digest(zod),
    events:zod.array(zod.object({
      id:zod.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
      taskRef:zod.string().min(1).max(200).regex(/^[^\r\n\t]+$/u),
      stage:zod.enum(Object.keys(stages)),
      kind:zod.enum(Object.keys(kinds)),
      reason:zod.enum(Object.keys(reasons))
    }).strict()).max(128)
  }).strict().describe('실제로 제공된 동일 대화·원자료의 반복 입력 또는 재선택 관찰 목록. 입력값·개인정보·인증값·승인 내용은 포함하지 않습니다.');
}
const schema=createOpsInterfaceReviewSchema(z);

export function reviewOpsInterface(model,contextBinding,input) {
  const parsed=schema.safeParse(input);
  if(!parsed.success)return {ok:false,reason:'관찰 기록 형식 확인 필요'};
  const data=parsed.data;
  if(data.taskId!==model.taskId||data.sourceRevision!==model.sourceRevision||data.contextBinding!==contextBinding)
    return {ok:false,reason:'같은 대화·업무·원자료의 관찰 기록인지 확인 필요'};
  const byId=new Map(),conflicts=new Set();
  let duplicates=0;
  for(const event of data.events){
    const previous=byId.get(event.id);
    if(!previous){byId.set(event.id,event);continue;}
    if(['taskRef','stage','kind','reason'].every(k=>previous[k]===event[k]))duplicates++;
    else conflicts.add(event.id);
  }
  const taskRefs=new Set(model.tasks.map(r=>r.id)),groups=new Map();
  let unmatched=0,protectedCount=0,unknown=0,accepted=0;
  for(const event of byId.values()){
    if(conflicts.has(event.id))continue;
    if(!taskRefs.has(event.taskRef)){unmatched++;continue;}
    accepted++;
    if(protectedStage.has(event.stage)||protectedReason.has(event.reason)){protectedCount++;continue;}
    if(!Object.hasOwn(improvements,event.reason)){unknown++;continue;}
    const key=event.stage+'|'+event.kind+'|'+event.reason;
    const group=groups.get(key)??{stage:event.stage,kind:event.kind,reason:event.reason,count:0};
    group.count++;groups.set(key,group);
  }
  const ranked=[...groups.values()].sort((a,b)=>b.count-a.count||
    Object.keys(stages).indexOf(a.stage)-Object.keys(stages).indexOf(b.stage)||
    Object.keys(kinds).indexOf(a.kind)-Object.keys(kinds).indexOf(b.kind)||
    Object.keys(reasons).indexOf(a.reason)-Object.keys(reasons).indexOf(b.reason));
  return {ok:true,supplied:data.events.length,accepted,duplicates,conflicts:conflicts.size,
    unmatched,protectedCount,unknown,
    candidates:ranked.filter(g=>g.count>=2),singleObservations:ranked.filter(g=>g.count===1).length};
}

export function appendOpsInterfaceReview({model,text,contextBinding,feedback}) {
  if(feedback===undefined)return text;
  const result=reviewOpsInterface(model,contextBinding,feedback);
  if(!result.ok)return text+'\n\n인터페이스 개선 검토 보류: '+result.reason+'. 기존 화면을 유지합니다.';
  const lines=['','인터페이스 개선 검토 · 제공된 관찰 기록 기준',
    '제공 '+result.supplied+'건 · 대조 가능한 관찰 '+result.accepted+'건',
    '중복 입력 기록 '+result.duplicates+'건 · 상충 식별자 '+result.conflicts+'건 · 다른 업무 '+result.unmatched+'건 제외',
    '필수 확인 유지 '+result.protectedCount+'건 · 원인 미확인 '+result.unknown+'건'];
  if(!result.candidates.length)lines.push('반복 개선 후보를 확정할 수 있는 관찰이 부족합니다.');
  else for(const g of result.candidates.slice(0,3)){
    lines.push('· '+stages[g.stage]+' / '+kinds[g.kind]+' / '+reasons[g.reason]+' '+g.count+'건: '+improvements[g.reason]);
  }
  if(result.candidates.length>3)lines.push('그 밖의 반복 개선 후보 '+(result.candidates.length-3)+'개 · 추가 검토 필요');
  if(result.singleObservations)lines.push('단일 관찰 '+result.singleObservations+'개 유형은 반복 패턴으로 판단하지 않음');
  lines.push('제공된 관찰을 분석한 결과이며 자동 수집·영속 학습·선호 수정·실제 화면 변경·승인 생략을 하지 않습니다.');
  return text+'\n'+lines.join('\n');
}
