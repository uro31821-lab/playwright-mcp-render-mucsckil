/** Fixed synthetic report review only. Not a refund ledger or producer. */
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
export const JH2_PICKLE_REVIEW_FLAG='JH2_PICKLE_REVIEW_PILOT';
const REF='https://example.invalid/jh-a2ui/synthetic/pickle/refund-report';
const FIXTURE_SHA='781b53643a8c04897e6a8de4f2833ced1a583c83a2b38fe8b52510848d61adb3';
const canonical=v=>Array.isArray(v)?'['+v.map(canonical).join(',')+']':
  v!==null&&typeof v==='object'?'{' + Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}':JSON.stringify(v);
const digest=v=>createHash('sha256').update(canonical(v)).digest('hex');
const fail=s=>{throw Object.assign(Error('A2UI_HANDOFF_JH2_PICKLE_'+s),{code:'A2UI_HANDOFF_JH2_PICKLE_'+s});};
const check=ok=>{if(!ok)fail('REVIEW_MISMATCH');};
const max0=n=>n>0n?n:0n;
const money=(n,c)=>c==='USD'?(n/100n).toLocaleString('en-US')+'.'+String(n%100n).padStart(2,'0')+' USD':
  n.toLocaleString('en-US')+(c==='KRW'?'원':'점');
const fields={
  paidMinor:'원결제',authorizedMinor:'미매입 가승인',cancelledMinor:'취소 대상',deductionMinor:'공제',
  expectedMinor:'예정 환급',creditedMinor:'실제 환급 기록',voidedMinor:'가승인 취소 · 입금 제외',
  reversedMinor:'재청구·환급 취소',netMinor:'순반영 기록',pendingMinor:'처리 대기',
  provisionalMinor:'가환급',remainingMinor:'남은 환급',excessMinor:'예정액 초과'
};
export function reviewFixedPickle({original,model,bindingKey,env}){
  if(env?.[JH2_PICKLE_REVIEW_FLAG]!=='1'||original?.domain!=='pickle')return null;
  const s=original.source;
  if(s?.ref!==REF&&!(s?.threadId==='synthetic-pickle-thread'&&s?.taskId==='synthetic-refund-report'))return null;
  // Every supplied fact is pinned. No expansion to a new report or live ledger.
  if(digest(original)!==FIXTURE_SHA)fail('FIXTURE_OUT_OF_SCOPE');
  const r=original.report;
  check(original.producer==='refund_trace'&&r.status==='ok'&&r.closed===false&&
    ['dispatchesTools','writesState','sendsMessages','authorizesExecution','authorizesPayment','authorizesCancellation'].every(k=>r[k]===false));
  check(typeof bindingKey==='string'&&/^[a-f0-9]{64}$/.test(bindingKey));
  const identity={producer:original.producer,ownerScope:s.ownerScope,threadId:s.threadId,taskId:s.taskId};
  check(model?.schema==='jh.a2ui.handoff.v1'&&model.domain==='pickle'&&model.subject?.kind==='refund'&&
    model.taskId==='handoff-'+digest({key:bindingKey,domain:'pickle',identity})&&
    model.readOnly===true&&model.authorizesExecution===false&&model.dispatchesTools===false&&
    model.safety?.currentExternalResultVerified===false&&model.safety?.automaticReplayAllowed===false&&
    model.safety?.requiresResultInspection===true&&model.safety?.requiresNewReview===true&&model.safety?.userControlsRequired===true);
  check(same(model.source,{ref:s.ref,label:s.label,recordedAt:s.recordedAt,observedAt:s.observedAt,kind:'supplied_report',
    freshnessLabel:'제공된 원보고서의 기록입니다. 현재 외부 처리 결과를 새로 조회하거나 확인하지 않았습니다.'}));
  check(same(r.rows.map(x=>x.currency),['KRW','USD','PTS'])&&same(r.stop,[3])&&r.drafts.length===0&&
    same(model.records.map(x=>x.id),['report-summary','report-original','refund-1','refund-2','refund-3'])&&
    model.records[0].detail===r.summary&&model.records[0].state==='info'&&model.records[1].detail===r.detail);
  check(model.actions.length===1&&model.actions[0].id==='review-original'&&model.actions[0].intent==='inspect_result'&&model.selectedActionId===null);
  const sources=[{ref:s.ref,label:s.label}];
  for(const row of [...model.records,...model.actions])check(same(row.sources,sources));
  for(const [j,row] of r.rows.entries()){
    const v=Object.fromEntries(Object.keys(fields).map(k=>[k,BigInt(row[k])]));
    const expected=v.cancelledMinor-v.deductionMinor,net=v.creditedMinor+v.voidedMinor-v.reversedMinor;
    check(v.paidMinor>0n&&v.authorizedMinor===0n&&v.cancelledMinor<=v.paidMinor&&v.deductionMinor<=v.cancelledMinor&&
      expected===v.expectedMinor&&net===v.netMinor&&max0(expected-net)===v.remainingMinor&&max0(net-expected)===v.excessMinor);
    const rec=model.records[j+2];
    const pairs=Object.entries(fields).map(([k,label])=>({label,value:money(v[k],row.currency)}));
    pairs.push({label:'예정 기한 · 원보고서',value:row.expectedBy},{label:'진행 중인 이의제기',value:String(row.disputes)},
      {label:'표시 순번',value:String(row.number)+' · 원거래·실행 식별자 아님'});
    check(same(rec.fields,pairs)&&rec.detail===row.line&&rec.state===['pending','completed_record','pending'][j]&&
      rec.statusLabel===['반영 대기','원보고서상 대조 완료','대기·가환급 확인 필요'][j]);
  }
  // Reconstruct the source revision from the supplied report and validated view;
  // a changed display or source cannot retain the old revision.
  const {observedAt,...semanticSource}=model.source;
  const records=model.records.map(({checkedAt,...rest})=>rest);
  const resolution={kind:'pickle_source_review',producer:original.producer,sourceRef:s.ref,threadId:s.threadId,
    taskId:s.taskId,conditionRevision:s.conditionRevision,requiresResultInspection:true};
  const revisionInputs={producer:original.producer,source:{ref:s.ref,ownerScope:s.ownerScope,threadId:s.threadId,
    taskId:s.taskId,conditionRevision:s.conditionRevision,recordedAt:s.recordedAt},report:r};
  check(model.sourceRevision===digest({identity,revisionInputs,domain:'pickle',source:semanticSource,subject:model.subject,
    records,actions:model.actions.map(a=>({...a,resolution})),safety:model.safety}));
  return 'JH2 가상 피클뮤즈 검토 T03-03 · KRW·USD·포인트 원보고서 행별 독립 대조 · 통화 합산 없음 · T03-01 항목 배분 및 T03-02 원거래 중복 제거 검증 보류(원장·거래 키 없음) · 현재 외부 환급 미확인 · 신청·결제·재실행 금지';
}
