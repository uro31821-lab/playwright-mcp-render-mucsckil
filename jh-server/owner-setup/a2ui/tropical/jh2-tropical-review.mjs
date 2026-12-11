/** Narrow JH2 T02 R0 read-only review, default OFF.
 * Only the exact previous synthetic fixture is in scope. The existing display
 * handler owns authentication and input validation. This verifier creates no
 * market evidence, trading permission, order, ledger change or external call.
 */
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';

export const JH2_TROPICAL_REVIEW_FLAG = 'JH2_TROPICAL_REVIEW_PILOT';
const ID='synthetic-g5-t02', DAY='2026-12-11';
const MARKET='synthetic-g5-series', ANALYSIS='synthetic-g5-engine-result', CYCLE='synthetic-g5-cycle';
const reserved=new Set([MARKET,ANALYSIS,CYCLE]);
const PERIODS=[5,10,20,50,150,200];
const FIXTURE_SHA='b8afd2188eeeb0ee305d9ce59e23d31a3d13136ac2eb779ea2e9b88d9806d4ea';
const SOURCE_REVISION='sha256:fd83c6259e4e5c166f9fc627bcf18725cc12a4fb04b3aee50d8c49f9d28cf3d9';
const fail=code=>{throw Object.assign(Error(code),{code});};
const check=ok=>{if(!ok)fail('JH2_TROPICAL_REVIEW_MISMATCH');};
const canonical=v=>Array.isArray(v)?'['+v.map(canonical).join(',')+']':
  v!==null&&typeof v==='object'?'{' + Object.keys(v).filter(k=>v[k]!==undefined).sort()
    .map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}':JSON.stringify(v);
const digest=v=>createHash('sha256').update(canonical(v)).digest('hex');
function declaredPilot(request){
  return request?.selectedInstrumentId===ID||
    (Array.isArray(request?.instruments)&&request.instruments.some(i=>i?.id===ID||
      (Array.isArray(i?.sources)&&i.sources.some(s=>reserved.has(s?.ref)))));
}
function gcd(a,b){while(b!==0n){const r=a%b;a=b;b=r;}return a;}
function average(closes,period,end){
  const n=closes.slice(end-period,end).reduce((sum,value)=>sum+value,0n), d=BigInt(period);
  const g=gcd(n,d);
  return {n:n/g,d:d/g};
}
const exact=({n,d})=>d===1n?String(n):String(n)+'/'+String(d);
const above=(close,avg)=>close*avg.d>avg.n;
const aligned=values=>values.every((v,i)=>i===0||values[i-1].n*v.d>v.n*values[i-1].d);

export function reviewFixedTropical({original,model,bindingKey,env}){
  if(env?.[JH2_TROPICAL_REVIEW_FLAG]!=='1')return null;
  if(!declaredPilot(original))return null;
  // Bind every original JSON fact (including selected instrument) to the
  // previously verified, synthetic-only input. Never reinterpret a new input.
  if(digest(original)!==FIXTURE_SHA)fail('JH2_TROPICAL_FIXTURE_OUT_OF_SCOPE');
  check(typeof bindingKey==='string'&&/^[a-f0-9]{64}$/.test(bindingKey));
  const i=original.instruments[0],rows=i.series,a=i.analysis.result;
  check(original.asOf===DAY&&original.selectedInstrumentId===ID&&original.instruments.length===1&&i.id===ID&&i.market==='가상');
  check(rows.length===201&&rows.at(-1).date===DAY&&rows.every((r,j)=>r.instrumentId===ID&&r.sourceRef===MARKET&&
    typeof r.close==='string'&&/^[1-9][0-9]*$/.test(r.close)&&(j===0||r.date>rows[j-1].date)));
  const refs=new Map(i.sources.map(s=>[s.ref,s]));
  check(refs.size===3&&i.sources.every(s=>s.instrumentId===ID&&s.asOf===DAY)&&
    refs.get(MARKET)?.kind==='market'&&refs.get(ANALYSIS)?.kind==='analysis'&&refs.get(CYCLE)?.kind==='cycle');
  check(i.quote.instrumentId===ID&&i.quote.date===DAY&&i.quote.sourceRef===MARKET&&i.quote.value===rows.at(-1).close&&
    i.analysis.instrumentId===ID&&i.analysis.sourceRef===ANALYSIS&&i.cycle.instrumentId===ID&&i.cycle.sourceRef===CYCLE&&
    i.profitCalculation.instrumentId===ID&&i.profitCalculation.sourceRef===ANALYSIS&&i.profitCalculation.asOf===DAY);
  check(i.marketEvidence.verified===false&&i.marketEvidence.session==='unknown'&&same(i.marketEvidence.sourceRefs,[MARKET])&&
    a.status==='candidate_only'&&a.order_authorized===false&&a.as_of===DAY&&a.previous_date===rows.at(-2).date&&
    i.cycle.status==='unknown'&&i.profitCalculation.result.status==='unknown_cycle'&&
    i.profitCalculation.result.theoretical_quantity===null&&i.profitCalculation.result.order_authorized===false&&
    i.profitCalculation.result.risk_liquidation_assessed===false);
  // Independently calculate exact fractions from the 201 original close rows.
  const closes=rows.map(r=>BigInt(r.close)),curr=PERIODS.map(p=>average(closes,p,201)),prev=PERIODS.map(p=>average(closes,p,200));
  const values=xs=>Object.fromEntries(PERIODS.map((p,j)=>[String(p),exact(xs[j])]));
  check(same(a.averages,values(curr))&&same(a.previous_averages,values(prev)));
  const currentClose=closes.at(-1),previousClose=closes.at(-2);
  const up=PERIODS.filter((_,j)=>previousClose*prev[j].d<=prev[j].n&&above(currentClose,curr[j]));
  const down=PERIODS.filter((_,j)=>previousClose*prev[j].d>=prev[j].n&&currentClose*curr[j].d<curr[j].n);
  check(a.aligned===aligned(curr)&&a.new_alignment===(!aligned(prev)&&aligned(curr))&&
    same(a.up_crosses,up)&&same(a.down_crosses,down)&&same(a.above,PERIODS.filter((_,j)=>above(currentClose,curr[j]))));
  const revision='sha256:'+digest(['jh.a2ui.tropical.source.v1',{asOf:original.asOf,instruments:original.instruments}]);
  const taskId='tropical-'+digest(['jh.a2ui.tropical.task.v1',bindingKey,DAY,[{id:ID,market:i.market}]]);
  check(revision===SOURCE_REVISION&&model?.schema==='jh.a2ui.tropical.v1'&&model.taskId===taskId&&model.sourceRevision===revision&&
    model.asOf===DAY&&model.selectedInstrumentId===ID&&model.readOnly===true&&model.ordersEnabled===false&&model.instruments?.length===1);
  const m=model.instruments[0];
  check(m.id===ID&&m.label===i.label&&m.market===i.market&&same(m.quote,{date:DAY,value:i.quote.value,sourceRef:MARKET}));
  check(same(m.series,rows.map(r=>({date:r.date,close:r.close,plotValue:Number(r.close),sourceRef:r.sourceRef})))&&
    same(m.sources,i.sources.map(({ref,label})=>({ref,label}))));
  const expected=[
    {id:'close',label:'제공된 종가',value:String(currentClose),unit:'KRW',kind:'observed'},
    ...PERIODS.map((p,j)=>({id:'sma'+p,label:p+'일 단순이동평균',value:exact(curr[j]),unit:'KRW',kind:'calculated'})),
    {id:'theoreticalQuantity',label:'계산상 추가 필요량',value:null,unit:'shares',kind:'unavailable'},
    {id:'wholeShareQuantity',label:'계산상 정수 주수',value:null,unit:'shares',kind:'unavailable'}
  ];
  check(same(m.metrics,expected));
  check(same(m.alignment,{status:'unverified',label:'정배열 미확인',formedOn:null,evidenceRefs:[]})&&
    same(m.profit,{status:'unverified',label:'익절 신호 미확인',stages:[],signalDate:null,theoreticalQuantity:null,wholeShareQuantity:null,requiresRoundingPolicy:null,evidenceRefs:[]})&&
    same(m.execution,{status:'unknown',label:'실행 미확인',events:[]}));
  check(Array.isArray(m.notes)&&m.notes.includes('계산 후보 또는 자료 근거 미확인: 정배열·익절의 확정 색상을 사용하지 않습니다.')&&
    m.notes.includes('익절 계산값은 제공된 참고값이며, 미확인을 추가 매도 0주로 바꾸지 않습니다.')&&
    m.notes.includes('익절 신호·계산상 필요량·실제 실행 근거는 별도입니다. 이 화면은 주문을 실행하지 않습니다.'));
  return 'JH2 가상 열비서 검토 T02-01 · 당일·직전일 6개 이평 독립 계산 및 원자료 일치 · 정배열·익절·체결 미확인 유지 · 실제 시장·주문 검증 아님';
}
