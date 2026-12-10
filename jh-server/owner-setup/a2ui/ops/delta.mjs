/** Read-only comparison of supplied, source-bound manager views.
 * The earlier view is supplied evidence, not a persistent history or proof of
 * user observation. No source lookup, task activation, write or execution. */
import {createHash} from 'node:crypto';
import {buildOpsModel} from './model.mjs';
import {opsText,opsContinuationLines,formatOpsTime} from './presentation.mjs';

const binding=(key,model)=>createHash('sha256')
  .update(key+'\n'+model.taskId+'\n'+model.sourceRevision).digest('hex');
const canonical=v=>Array.isArray(v)?'['+v.map(canonical).join(',')+']'
  :v!==null&&typeof v==='object'?'{' + Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}'
  :JSON.stringify(v);
const equal=(a,b)=>canonical(a)===canonical(b);

// Global ledger revision increments are not changes to every task.
function semanticRow(row) {
  const {storeRevision,...condition}=row.card.binding;
  return {...row,card:{...row.card,binding:condition}};
}

export function compareOpsRows(before,current) {
  const old=new Map(before.tasks.map(row=>[row.id,row]));
  const now=new Map(current.tasks.map(row=>[row.id,row]));
  const added=current.tasks.filter(row=>!old.has(row.id));
  const removed=before.tasks.filter(row=>!now.has(row.id));
  const changed=current.tasks.filter(row=>old.has(row.id)&&!equal(semanticRow(old.get(row.id)),semanticRow(row)))
    .map(row=>({before:old.get(row.id),current:row}));
  const orderChanged=!equal(before.tasks.map(r=>r.id),current.tasks.map(r=>r.id));
  const totalsChanged=!equal(before.summary,current.summary);
  const capabilitiesChanged=!equal(before.capabilities,current.capabilities);
  return {added,removed,changed,orderChanged,totalsChanged,capabilitiesChanged};
}

function fallback(model,reason) {
  return {model,text:opsText(model)+'\n\n부분 갱신 보류: '+reason+
    '\n현재 원자료 전체를 표시합니다. 이전 선택의 자동 재개 또는 외부 실행은 없습니다.'};
}
function shortState(row) {
  return row.card.statusLabel+' · '+row.card.owner+
    (row.requiresResultInspection||row.receiptRecoveryOnly||row.nextAction==='inspect_result'?' · 원 결과 확인 필요':'')+
    (row.requiresReview?' · 조건 재검토 필요':'');
}
function detailLines(row) {
  const card=row.card;
  return ['기록된 현재 단계: '+(card.currentStep??'기록 없음'),
    '기록된 다음 단계: '+(card.nextStep??'기록 없음'),
    '마지막 작업 기록: '+formatOpsTime(row.updatedAt),
    '원래 다음 안내: '+card.nextActionLabel];
}
function deltaText(before,model,diff) {
  const {source,summary}=model;
  const lines=['🏴‍☠️ 비서관리비서: 작업 진행표 · 변경 항목',
    '비교 범위: 제공된 동일 업무 원장 두 기록 · 실제 외부 결과 확인과 별개',
    source.freshnessLabel,
    '이전 조회: '+formatOpsTime(before.observedAt),
    '현재 조회: '+formatOpsTime(model.observedAt),
    '원장 기록: '+formatOpsTime(model.sourceUpdatedAt),
    '원장 버전 대조: '+formatOpsTime(source.latestObservedAt),
    '외부 결과 확인 기록: '+formatOpsTime(source.externalResultsCheckedAt),
    '추가 표시 '+diff.added.length+'건 · 변경 '+diff.changed.length+'건 · 표시 제외 '+diff.removed.length+'건',
    '현재 전체 '+summary.totalTasks+'건 · 표시 '+summary.shownTasks+'건 · 생략 '+summary.omittedTasks+'건'];
  if(!diff.added.length&&!diff.changed.length&&!diff.removed.length&&!diff.orderChanged&&!diff.totalsChanged&&!diff.capabilitiesChanged)
    lines.push('제공된 두 기록의 표시 업무·상태에는 변경이 없습니다.');
  for(const row of diff.added) lines.push('','새로 표시: '+row.card.title+' — '+shortState(row),...detailLines(row));
  for(const {before:old,current:row} of diff.changed) {
    lines.push('','변경: '+row.card.title,
      '이전 '+shortState(old)+' → 현재 '+shortState(row));
    if(!equal(old.card.binding.conditionRevision,row.card.binding.conditionRevision))
      lines.push('조건 버전 변경 · 이전 선택 재검토 필요');
    lines.push(...detailLines(row),'변경된 상세·근거는 현재 전체 원자료에서 확인할 수 있습니다.');
  }
  for(const row of diff.removed)lines.push('표시 목록에서 빠짐: '+row.card.title+' · 삭제나 완료를 뜻하지 않음');
  if(diff.orderChanged) lines.push('목록 순서 또는 구성 변경 · 이전 번호를 새 번호로 해석하지 않습니다.');
  if(diff.totalsChanged) lines.push('현재 표시 상태: '+summary.counts.map(x=>x.label+' '+x.count+'건').join(' · '));
  if(diff.capabilitiesChanged) lines.push('담당 비서의 기능·사용 가능 기록 변경 · 전체 원자료 재확인 필요');
  const selected=model.tasks.find(row=>row.id===model.selectedTaskId);
  if(selected)lines.push('','상세 선택 유지: '+selected.card.title+' — '+shortState(selected),
    '상세 선택 유지가 업무 재개나 승인·실행을 뜻하지 않습니다.');
  lines.push(...opsContinuationLines(model));
  if(model.tasks.length) {
    lines.push('','현재 작업 목록 (새 선택용 전체 번호)');
    model.tasks.forEach((row,i)=>lines.push((i+1)+'. '+row.card.title+' — '+shortState(row)));
  } else lines.push('기록된 작업 없음');
  if(before.sourceRevision!==model.sourceRevision)
    lines.push('이전 원자료에 연결된 선택은 현재 원자료에서 새로 확인합니다.');
  lines.push('출처: '+source.label+' — '+source.ref,
    '읽기 전용 · 실행·재개·승인·저장 없음');
  return lines.join('\n');
}

/** Validate the current view first. A bad previous snapshot never authorizes
 * guessing a different task; only the current full read is returned. */
export function buildOpsChatUpdate(request,previous,bindingKey) {
  let model=buildOpsModel(request,{bindingKey});
  if(previous===undefined)return {model,text:opsText(model)};
  let before;
  try {
    if(!previous||typeof previous!=='object'||Array.isArray(previous)||
       Object.keys(previous).length!==4||
       !['request','taskId','sourceRevision','contextBinding'].every(k=>Object.hasOwn(previous,k)))
      throw Error('PREVIOUS_INVALID');
    before=buildOpsModel(previous.request,{bindingKey});
    if(previous.taskId!==before.taskId||previous.sourceRevision!==before.sourceRevision||
       previous.contextBinding!==binding(bindingKey,before)||before.taskId!==model.taskId)
      throw Error('PREVIOUS_BINDING');
  } catch {
    return fallback(model,'같은 대화·업무의 이전 기록을 대조할 수 없습니다.');
  }
  if(model.source.freshness!=='revision_matched')
    return fallback(model,'현재 원장 최신 버전 미확인.');
  if(model.source.storeRevision<before.source.storeRevision||
      Date.parse(model.observedAt)<Date.parse(before.observedAt))
    return fallback(model,'현재 자료가 이전 기록보다 오래되었습니다.');
  const diff=compareOpsRows(before,model);
  if(model.source.storeRevision===before.source.storeRevision&&
     (diff.added.length||diff.removed.length||diff.changed.length||diff.orderChanged||diff.totalsChanged||diff.capabilitiesChanged))
    return fallback(model,'같은 원장 버전의 기록 내용이 서로 다릅니다.');
  if(Object.hasOwn(request,'selectedTaskId')&&model.selectedTaskId!==before.selectedTaskId)
    return fallback(model,'새 상세 항목을 명시적으로 선택했습니다.');
  if(before.selectedTaskId!==null&&!model.tasks.some(row=>row.id===before.selectedTaskId))
    return fallback(model,'이전 선택이 표시 목록에서 빠졌습니다. 새 선택이 필요합니다.');
  if(before.selectedTaskId===null&&model.selectedTaskId!==null)
    return fallback(model,'이전 선택 기록이 없습니다. 현재 목록에서 새로 확인해 주세요.');
  if(!Object.hasOwn(request,'selectedTaskId')&&before.selectedTaskId!==null)
    model={...model,selectedTaskId:before.selectedTaskId};
  return {model,text:deltaText(before,model,diff)};
}
