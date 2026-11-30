import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DOMAINS,compareMetric,monthlyReview} from './source-first.mjs';
const metric=(v={})=>({key:'revenue',unit:'KRW',value:440,previousValue:400,
  sourceRef:'source:nov',previousSourceRef:'source:oct',period:'2026-11',
  previousPeriod:'2026-10',status:'confirmed',previousStatus:'confirmed',comparable:true,...v});
const report=(v={})=>monthlyReview({month:'2026-11',asOf:'2026-11-30',
  observations:{hospital:[metric()]},...v});

test('hospital comes first and missing domains remain unverified',()=>{
  const r=report();assert.deepEqual(r.sections.map(x=>x.domain),DOMAINS);
  assert.equal(r.sections[0].status,'confirmed');
  assert.equal(r.sections[1].status,'unverified');
  assert.deepEqual(r.sections[1].metrics,[]);
  assert.equal(r.createdAutomation,false);assert.equal(r.calledPaidService,false);
});
test('confirmed comparison keeps source, period and units',()=>{
  const r=compareMetric(metric());assert.equal(r.assessment,'confirmed_comparison');
  assert.equal(r.percentChange,10);assert.equal(r.delta,40);
  assert.equal(r.sourceRef,'source:nov');assert.equal(r.period,'2026-11');
});
test('workday normalization is distinct from gross monthly growth',()=>{
  const r=compareMetric(metric({currentWorkdays:22,previousWorkdays:20}));
  assert.equal(r.percentChange,10);assert.equal(r.currentPerWorkday,20);
  assert.equal(r.previousPerWorkday,20);assert.equal(r.perWorkdayPercentChange,0);
});
test('zero comparator is not assigned an invented growth percent',()=>{
  const r=compareMetric(metric({previousValue:0}));assert.equal(r.percentChange,null);
});
test('unverified provenance or inconsistent period blocks comparisons',()=>{
  assert.equal(compareMetric(metric({sourceRef:null})).assessment,'missing_or_unverified');
  assert.equal(compareMetric(metric({comparable:false})).assessment,'not_comparable');
  assert.equal(compareMetric(metric({previousSourceRef:null})).assessment,'not_comparable');
});
test('provisional forecast cannot be an official warning',()=>{
  const r=compareMetric(metric({value:100,status:'estimated',
    warningThresholdPercent:5,warningDirection:'decrease'}));
  assert.equal(r.assessment,'provisional_comparison');assert.equal(r.warning,false);
});
test('alerts require both explicit threshold and a confirmed comparable basis',()=>{
  assert.equal(compareMetric(metric({value:200,warningThresholdPercent:25,
    warningDirection:'decrease'})).warning,true);
  assert.equal(compareMetric(metric({value:200,warningDirection:'decrease'})).warning,false);
  assert.equal(compareMetric(metric({value:200,warningThresholdPercent:25,
    warningDirection:'increase'})).warning,false);
});
test('missing workdays suppress per-workday alerts',()=>{
  assert.equal(compareMetric(metric({value:200,warningThresholdPercent:10,
    warningBasis:'per_workday',warningDirection:'decrease'})).warning,false);
});
test('only source-backed, capped, non-executed actions survive',()=>{
  const a=Array.from({length:6},(_,i)=>({title:'Action '+i,sourceRef:'source:'+i,domain:'hospital'}));
  const r=report({actions:[{title:'unsupported',domain:'hospital'},...a]});
  assert.equal(r.planned.length,3);assert.ok(r.planned.every(x=>x.status==='proposal_not_executed'));
  assert.equal(r.performedExternalAction,false);
});
test('bad status, value, month, and workday values are rejected',()=>{
  assert.throws(()=>report({month:'2026-13'}),/REPORT_MONTH/);
  assert.throws(()=>compareMetric(metric({status:'guessed'})),/STATUS_REQUIRED/);
  assert.throws(()=>compareMetric(metric({value:NaN})),/INVALID_VALUE/);
  assert.throws(()=>compareMetric(metric({currentWorkdays:0})),/INVALID_WORKDAYS/);
});
