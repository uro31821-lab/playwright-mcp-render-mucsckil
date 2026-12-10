/** Server-issued, conversation-bound comparison receipt.
 * This is display evidence only: no persistent history, permission or action.
 * Every current observation still comes from the original Station reader. */
import {createHash,createHmac,timingSafeEqual} from 'node:crypto';
import {canonicalHandoffValue} from './model.mjs';
import {handoffText} from './presentation.mjs';

const schema='jh.a2ui.station-progress.v1';
const digest=v=>createHash('sha256').update(canonicalHandoffValue(v)).digest('hex');
const sign=(key,value)=>createHmac('sha256',Buffer.from(key,'hex'))
  .update(schema+'\n'+canonicalHandoffValue(value)).digest('hex');
const validKey=key=>typeof key==='string'&&/^[a-f0-9]{64}$/.test(key);
function safeEqual(a,b) {
  return typeof a==='string'&&/^[a-f0-9]{64}$/.test(a)&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
}
function recordDigest(row) {
  const {checkedAt,...record}=row;
  if(row.id==='station-receiver')record.recordedAt=null;
  return digest(record);
}
export function makeStationProgressSnapshot(model,key) {
  if(model.domain!=='station'||!validKey(key))throw Error('STATION_PROGRESS_SCOPE');
  const data={schema,taskId:model.taskId,sourceRevision:model.sourceRevision,
    observedAt:model.source.observedAt,
    connectionConfirmed:!model.records.some(r=>r.id==='station-progress-gap'||r.id==='station-phone'&&r.state==='unconfirmed')&&
      model.records.some(r=>r.id==='station-receiver'&&r.state==='ready'),
    records:model.records.map(r=>({id:r.id,label:r.label,state:r.state,statusLabel:r.statusLabel,
      recordedAt:r.recordedAt,recordDigest:recordDigest(r)}))};
  return {...data,signature:sign(key,data)};
}
export function compareStationProgress(current,previous,key) {
  if(!validKey(key)||!previous||previous.schema!==schema||previous.taskId!==current.taskId)
    return {ok:false,reason:'같은 대화·업무의 이전 진행 기록을 확인할 수 없습니다.'};
  const {signature,...data}=previous;
  if(!safeEqual(signature,sign(key,data)))
    return {ok:false,reason:'이전 진행 기록의 대조값이 맞지 않습니다.'};
  const oldTime=Date.parse(previous.observedAt),newTime=Date.parse(current.observedAt);
  if(!Number.isFinite(oldTime)||!Number.isFinite(newTime)||oldTime>newTime)
    return {ok:false,reason:'이전 조회와 현재 조회의 시간 순서를 확인할 수 없습니다.'};
  if(oldTime===newTime&&previous.sourceRevision!==current.sourceRevision)
    return {ok:false,reason:'같은 조회 시각의 원자료가 서로 다릅니다.'};
  const old=new Map(previous.records.map(r=>[r.id,r]));
  const now=new Map(current.records.map(r=>[r.id,r]));
  return {ok:true,
    added:current.records.filter(r=>!old.has(r.id)),
    removed:previous.records.filter(r=>!now.has(r.id)),
    changed:current.records.filter(r=>old.has(r.id)&&old.get(r.id).recordDigest!==r.recordDigest)
      .map(r=>({before:old.get(r.id),current:r})),
    reconnected:!previous.connectionConfirmed&&current.connectionConfirmed,
    connectionConfirmed:current.connectionConfirmed,
    conditionsChanged:previous.sourceRevision!==current.sourceRevision};
}
const time=value=>value===null?'원자료에 시각 없음':
  new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul',dateStyle:'short',timeStyle:'medium',hourCycle:'h23'})
    .format(new Date(value))+' (한국 시각)';
const fieldValue=value=>value===null?'미확인':value;
export function stationProgressText(model,current,previous,key) {
  if(previous===undefined)return handoffText(model);
  const result=compareStationProgress(current,previous,key);
  if(!result.ok)return handoffText(model)+'\n\n진행 기록 비교 보류: '+result.reason+' 현재 원자료를 전체 표시합니다.';
  const lines=['🏴‍☠️ 비서관리비서: 같은 업무 이어가기 · 변경된 진행 기록',
    model.subject.label,model.source.freshnessLabel,
    '이전 자료 조회: '+time(previous.observedAt),
    '현재 자료 조회: '+time(current.observedAt),
    '마지막 원자료 기록 시각: '+time(model.source.recordedAt)];
  lines.push(result.reconnected?'실행기 연결 준비 상태가 다시 확인됐습니다. 실제 휴대폰 채널 복귀나 거래 성공을 뜻하지 않습니다.':
    result.connectionConfirmed?'현재 연결 준비 상태 확인 · 외부 거래 결과와 별개':'현재 단계 미확인 · 기존 원 결과 확인 우선');
  lines.push('추가 기록 '+result.added.length+'건 · 변경 '+result.changed.length+'건 · 표시 제외 '+result.removed.length+'건');
  const rows=new Map(model.records.map(r=>[r.id,r]));
  const append=row=>{
    lines.push('원 기록 시각: '+time(row.recordedAt),row.detail);
    for(const f of row.fields)lines.push(f.label+': '+fieldValue(f.value));
  };
  for(const r of result.added){lines.push('', '새로 표시: '+r.label+' — '+r.statusLabel);append(rows.get(r.id));}
  for(const {before,current:row} of result.changed){
    lines.push('', '변경: '+row.label,
      before.statusLabel===row.statusLabel?'상태명은 동일 · 원기록 상세 변경':before.statusLabel+' → '+row.statusLabel,
      '이전 원 기록 시각: '+time(before.recordedAt));append(rows.get(row.id));
  }
  for(const r of result.removed)lines.push('표시 목록에서 빠짐: '+r.label+' · 삭제나 거래 완료를 뜻하지 않음');
  if(!result.added.length&&!result.changed.length&&!result.removed.length)
    lines.push('비교한 표시 기록에는 변경이 없습니다.');
  if(result.conditionsChanged)lines.push('원자료 조건 또는 연결 상태 변경 · 이전 선택을 재사용하지 않고 다시 확인합니다.');
  if(model.safety.requiresResultInspection)lines.push('같은 업무의 원 결과 확인 우선 · 중복 실행 금지');
  if(model.safety.requiresNewReview)lines.push('현재 원 기록의 변경된 조건을 새로 검토해 주세요.');
  lines.push('','현재 이어서 볼 업무 (새 선택용 번호)');
  model.actions.forEach((a,i)=>{lines.push((i+1)+'. '+a.label,a.detail);for(const f of a.fields)lines.push(f.label+': '+fieldValue(f.value));});
  if(!model.actions.length)lines.push('현재 자료에 후속 선택 없음');
  if(model.safety.userControlsRequired)lines.push('인증·승인은 원 서비스에서 사용자가 직접 확인합니다.');
  lines.push('현재 외부 결과는 이 화면에서 재검증하지 않았습니다.','읽기 전용 · 새 주문·결제·발송·환급 실행 없음');
  const sources=new Map([[model.source.ref,model.source.label]]);
  for(const r of [...model.records,...model.actions])for(const s of r.sources)sources.set(s.ref,s.label);
  for(const [ref,label] of sources){let url=null;try{const u=new URL(ref);if(u.protocol==='https:'&&!u.username&&!u.password)url=u.href;}catch{}
    lines.push('출처: '+label+(url?' — '+url:''));}
  return lines.join('\n');
}
