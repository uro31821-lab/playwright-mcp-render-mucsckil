/** JH 2.0 narrow server-side R0 review. Default OFF; no new tool or authority.
 * Only the two previously reviewed synthetic calendar_source fixtures qualify.
 * This verifies a generated view, not the real clinic, user acceptance or a trade.
 * The existing authenticated handler is the sole caller and owns authorization.
 * No IO, storage, dispatch, subprocess, correction, or retry is performed here.
 */
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';

export const JH2_REVENUE_REVIEW_FLAG = 'JH2_REVENUE_REVIEW_PILOT';
const base = {
  date:'2026-12-11', through:'2026-12-10', cumulativeRevenue:8000000,
  sourceRef:'synthetic-revenue', closures:[],
  ownerDays:{confirmed:true,date:'2026-12-11',sourceRef:'synthetic-days',actualWorkdays:8,totalWorkdays:20},
  clinicRef:'synthetic-clinic',basisRef:'synthetic-basis'
};
const withPrior = {...base,priorYearLookup:{status:'read',clinicRef:base.clinicRef,basisRef:base.basisRef,
  records:[{month:'2025-12',clinicRef:base.clinicRef,basisRef:base.basisRef,kind:'final_month_total',
    currency:'KRW',amount:16000000,sourceRef:'synthetic-prior'}]}};
const cases = [
  {id:'T01-01',raw:{kind:'calendar_source',calendar:withPrior},prior:16000000,
    revision:'sha256:7dadc892d6031c1e5a71cbcabc6c39539929a970e97d13232295d61e933e286f'},
  {id:'T01-02',raw:{kind:'calendar_source',calendar:base},prior:null,
    revision:'sha256:dc4a6efe4ba681186bedbbe13fc230c0d08495cf623c1eb6a1577129e1f453ab'}
];
const fail=code=>{throw Object.assign(Error(code),{code});};
const mismatch=()=>fail('JH2_REVENUE_REVIEW_MISMATCH');
const requireMatch=(ok)=>{if(!ok)mismatch();};
const canonical = value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':
  value!==null&&typeof value==='object'?'{' + Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}':JSON.stringify(value);
const digest=value=>createHash('sha256').update(canonical(value)).digest('hex');

export function reviewFixedRevenue({original,request,model,bindingKey,env}) {
  if (env?.[JH2_REVENUE_REVIEW_FLAG]!=='1') return null;
  // Never classify a real clinic or an arbitrary request as a JH2 pilot.
  if(original?.kind!=='calendar_source') return null;
  const c=original.calendar;
  if(c?.sourceRef!==base.sourceRef && !(c?.clinicRef===base.clinicRef&&c?.basisRef===base.basisRef))return null;
  const fixture=cases.find(item=>same(original,item.raw));
  if(!fixture)fail('JH2_REVENUE_FIXTURE_OUT_OF_SCOPE');
  requireMatch(typeof bindingKey==='string'&&/^[a-f0-9]{64}$/.test(bindingKey));
  const month=c.date.slice(0,7);
  const taskId='revenue-'+digest(['jh.a2ui.revenue.task.v1',bindingKey,c.clinicRef,c.basisRef,month]);
  const sourceRevision='sha256:'+digest(['jh.a2ui.revenue.source.v1',fixture.raw.calendar]);
  requireMatch(sourceRevision===fixture.revision);
  requireMatch(same(request,{taskId,sourceRevision,asOf:c.date,clinicRef:c.clinicRef,basisRef:c.basisRef,
    selectedPeriod:month,periods:[{id:month,label:'2026년 12월',kind:'current',calendar:fixture.raw.calendar}]}));
  requireMatch(model?.schema==='jh.a2ui.revenue.v1'&&model.readOnly===true&&model.taskId===taskId&&
    model.sourceRevision===sourceRevision&&model.asOf===c.date&&model.selectedPeriod===month&&model.periods?.length===1);
  const p=model.periods[0];
  requireMatch(p?.id===month&&p.kind==='current'&&p.through===c.through&&p.status==='calculated');
  // Independent arithmetic over the exact fixed source, not a second invocation
  // of the existing revenue calculator. Null is never treated as zero.
  const daily=c.cumulativeRevenue/c.ownerDays.actualWorkdays;
  const forecast=daily*c.ownerDays.totalWorkdays;
  const rate=fixture.prior===null?null:(forecast-fixture.prior)/fixture.prior;
  const expected={revenue:[c.cumulativeRevenue,'KRW','actual'],actualWorkdays:[8,'days','actual'],
    totalWorkdays:[20,'days','actual'],dailyAverage:[daily,'KRW','actual'],monthForecast:[forecast,'KRW','estimate'],
    priorYearRevenue:[fixture.prior,'KRW',fixture.prior===null?'unavailable':'actual'],
    yearOnYear:[rate===null?null:rate*100,'percent',rate===null?'unavailable':'estimate']};
  requireMatch(Array.isArray(p.metrics)&&p.metrics.length===Object.keys(expected).length&&
    new Set(p.metrics.map(m=>m?.id)).size===p.metrics.length&&p.metrics.every(m=>m&&Object.hasOwn(expected,m.id)&&same([m.value,m.unit,m.kind],expected[m.id])));
  const cmp=p.comparison;
  requireMatch(cmp?.status===(fixture.prior===null?'not_checked':'confirmed')&&cmp.month==='2025-12'&&
    cmp.actual===fixture.prior&&cmp.changeRate===rate&&cmp.basis===(fixture.prior===null?null:'forecast_vs_final_actual'));
  const sources=[c.sourceRef,c.ownerDays.sourceRef,...(fixture.prior===null?[]:['synthetic-prior'])];
  requireMatch(Array.isArray(p.sources)&&p.sources.length===sources.length&&same(p.sources.map(s=>s?.ref).sort(),sources.sort()));
  return 'JH2 가상 매출 검토 '+fixture.id+' · 독립 계산 및 원자료 일치 · '+
    (fixture.prior===null?'전년 미조회 유지':'전년 비교 일치')+' · 실제 매출·운영 완료 증명 아님';
}
