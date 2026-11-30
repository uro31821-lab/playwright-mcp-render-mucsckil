// JH Tongbiseo monthly source-first review. Pure code: no I/O or automatic actions.
// The ChatGPT month-end automation owns scheduling and actual source retrieval.
export const DOMAINS = Object.freeze(['hospital','tropical_trading','jh_usage','health','jeju_economy']);
const num = x => typeof x === 'number' && Number.isFinite(x);
const round4 = x => Math.round((x+Number.EPSILON)*1e4)/1e4;
export function compareMetric(m) {
  if (!m || typeof m.key!=='string'||!m.key||typeof m.unit!=='string'||!m.unit)
    throw Error('METRIC_ID_UNIT_REQUIRED');
  if (!['confirmed','provisional','estimated','unverified'].includes(m.status))
    throw Error('STATUS_REQUIRED');
  for(const k of ['value','previousValue'])if(m[k]!=null&&!num(m[k]))throw Error('INVALID_VALUE');
  for(const k of ['currentWorkdays','previousWorkdays'])
    if(m[k]!=null&&(!Number.isInteger(m[k])||m[k]<=0))throw Error('INVALID_WORKDAYS');
  if(m.warningThresholdPercent!=null&&(!num(m.warningThresholdPercent)||m.warningThresholdPercent<0))
    throw Error('INVALID_WARNING_THRESHOLD');
  const source = typeof m.sourceRef==='string'&&!!m.sourceRef.trim();
  const status = source?m.status:'unverified';
  const out={key:m.key,unit:m.unit,status,sourceRef:source?m.sourceRef:null,
    previousSourceRef:m.previousSourceRef||null,period:m.period||null,previousPeriod:m.previousPeriod||null,
    value:m.value??null,previousValue:m.previousValue??null,delta:null,percentChange:null,
    currentPerWorkday:null,previousPerWorkday:null,perWorkdayPercentChange:null,
    assessment:'not_comparable',warning:false};
  if(!source||status==='unverified'||m.value==null){out.assessment='missing_or_unverified';return out;}
  if(m.previousValue==null||!m.previousSourceRef||m.comparable!==true||!m.period||!m.previousPeriod)
    return out;
  out.assessment=m.status==='confirmed'&&m.previousStatus==='confirmed'
    ?'confirmed_comparison':'provisional_comparison';
  out.delta=round4(m.value-m.previousValue);
  if(m.previousValue!==0)out.percentChange=round4(out.delta/m.previousValue*100);
  if(m.currentWorkdays!=null&&m.previousWorkdays!=null){
    out.currentPerWorkday=round4(m.value/m.currentWorkdays);
    out.previousPerWorkday=round4(m.previousValue/m.previousWorkdays);
    if(out.previousPerWorkday!==0)
      out.perWorkdayPercentChange=round4((out.currentPerWorkday-out.previousPerWorkday)/out.previousPerWorkday*100);
  }
  const change=m.warningBasis==='per_workday'?out.perWorkdayPercentChange:out.percentChange;
  const threshold=m.warningThresholdPercent;
  const direction=m.warningDirection;
  out.warning=out.assessment==='confirmed_comparison'&&threshold!=null&&change!=null&&
    (direction==='decrease'&&change<=-threshold||
     direction==='increase'&&change>=threshold||
     direction==='absolute'&&Math.abs(change)>=threshold);
  return out;
}
export function monthlyReview({month,asOf,observations={},actions=[]}={}) {
  if(typeof month!=='string'||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))throw Error('REPORT_MONTH_REQUIRED');
  if(typeof asOf!=='string'||!asOf.trim())throw Error('AS_OF_REQUIRED');
  if(!observations||typeof observations!=='object'||Array.isArray(observations))throw Error('OBSERVATIONS_REQUIRED');
  const sections=DOMAINS.map(domain=>{
    const input=observations[domain]??[];
    if(!Array.isArray(input))throw Error('DOMAIN_ROWS_REQUIRED');
    const metrics=input.map(compareMetric);
    const status=!metrics.length||metrics.every(m=>m.status==='unverified')?'unverified'
      :metrics.some(m=>m.status!=='confirmed')?'provisional':'confirmed';
    return {domain,status,metrics};
  });
  const warnings=sections.flatMap(s=>s.metrics.filter(m=>m.warning).map(m=>({
    domain:s.domain,key:m.key,sourceRef:m.sourceRef,status:'source_backed_threshold_signal'
  })));
  const planned=Array.isArray(actions)?actions.filter(a=>a&&DOMAINS.includes(a.domain)
      &&typeof a.title==='string'&&a.title.trim()
      &&typeof a.sourceRef==='string'&&a.sourceRef.trim()).slice(0,3)
      .map(a=>({domain:a.domain,title:a.title,sourceRef:a.sourceRef,status:'proposal_not_executed'})):[];
  return {schema:'jh.tongbiseo.monthly-source-first.v1',month,asOf,lead:'statistics',
    sections,warnings,planned,createdAutomation:false,calledPaidService:false,performedExternalAction:false};
}
