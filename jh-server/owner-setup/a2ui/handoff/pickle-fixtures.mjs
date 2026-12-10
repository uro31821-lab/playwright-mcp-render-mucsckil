/** Synthetic supplied reports only. No person, provider, account or original ledger data. */
const baseSource=kind=>({ref:'https://example.invalid/jh-a2ui/synthetic/pickle/'+kind,
  label:'가상 피클·뮤즈 '+(kind==='support-report'?'문의':'환급')+' 원보고서',ownerScope:'personal-jh',
  threadId:'synthetic-pickle-thread',taskId:'synthetic-'+kind,conditionRevision:2,
  recordedAt:'2026-12-09T12:00:00+09:00',observedAt:'2026-12-09T12:05:00+09:00'});
const inert={dispatchesTools:false,writesState:false,sendsMessages:false,authorizesExecution:false};

export function supportFollowFixture() {
  return {domain:'pickle',producer:'support_follow',source:baseSource('support-report'),report:{...inert,
    writesDrafts:false,registersAutomation:false,status:'ok',
    summary:'가상 · 문의 2건 · 내 자료 제출 1건 · 해결 확인 필요 1건 · 재문의 초안 0개',
    detail:'가상 · 문의 후속 정리\n1번 · 이관된 현재 접수의 확인된 대화\n  환불 처리 · 추가 자료 요청 · 남은 자료 영수증\n2번 · 대화 1개\n  배송 현황 · 제공처 종결 · 본인 해결 확인 필요\n한국 시각 기준입니다. 문의를 보내거나 초안을 저장하지 않았습니다.',
    counts:{cases:2,owner:1,overdue:0,verify:1,resolved:0,cancelled:0,waiting:0},held:0,
    continuation:{transfers:1,carriedIssues:1,heldIssues:0},stop:[],drafts:[],
    next:'1번 · 남은 제출 자료와 제출 범위를 확인하세요.'}};
}

export function refundTraceFixture() {
  return {domain:'pickle',producer:'refund_trace',source:baseSource('refund-report'),report:{...inert,
    authorizesPayment:false,authorizesCancellation:false,status:'ok',closed:false,
    summary:'가상 · 원결제 3건 · 추가 확인 2건',
    detail:'가상 · 원결제 3건의 제공된 환급 대조 기록\n1번 카드 · 반영 대기 · 남은 환급 20,000원\n2번 계좌 · 대조 완료 · 순반영 234.00 USD\n3번 포인트 · 미확정 내역 확인 · 대기 1,000점\n대기·가환급은 순반영에서 제외했습니다. 문의나 취소 요청을 보내지 않았습니다.',
    rows:[
      {number:1,method:'card',currency:'KRW',paidMinor:150000,authorizedMinor:0,cancelledMinor:100000,deductionMinor:5000,
        expectedMinor:95000,expectedBy:'2026-12-12',creditedMinor:75000,voidedMinor:0,reversedMinor:0,netMinor:75000,
        pendingMinor:0,provisionalMinor:0,remainingMinor:20000,excessMinor:0,late:false,state:'waiting',disputes:0,
        line:'1번 카드 · 반영 대기 · 예정 95,000원 · 순반영 75,000원 · 남은 환급 20,000원'},
      {number:2,method:'bank',currency:'USD',paidMinor:123456,authorizedMinor:0,cancelledMinor:23456,deductionMinor:56,
        expectedMinor:23400,expectedBy:'2026-12-08',creditedMinor:23400,voidedMinor:0,reversedMinor:0,netMinor:23400,
        pendingMinor:0,provisionalMinor:0,remainingMinor:0,excessMinor:0,late:false,state:'done',disputes:0,
        line:'2번 계좌 · 대조 완료 · 원결제 1,234.56 USD · 공제 0.56 USD · 순반영 234.00 USD'},
      {number:3,method:'points',currency:'PTS',paidMinor:5000,authorizedMinor:0,cancelledMinor:5000,deductionMinor:0,
        expectedMinor:5000,expectedBy:'2026-12-12',creditedMinor:4000,voidedMinor:0,reversedMinor:0,netMinor:4000,
        pendingMinor:1000,provisionalMinor:0,remainingMinor:1000,excessMinor:0,late:false,state:'temporary',disputes:0,
        line:'3번 포인트 · 미확정 내역 확인 · 순반영 4,000점 · 대기 1,000점 · 남은 환급 1,000점'}
    ],stop:[3],drafts:[],next:'3번 · 대기·가환급의 확정 여부를 확인하세요.'}};
}

export function pickleFixture(producer='support_follow') {
  if(producer==='support_follow')return supportFollowFixture();
  if(producer==='refund_trace')return refundTraceFixture();
  throw Error('UNKNOWN_SYNTHETIC_PICKLE_PRODUCER');
}
