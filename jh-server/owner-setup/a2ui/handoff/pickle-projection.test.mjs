import test from 'node:test';
import assert from 'node:assert/strict';
import {z} from 'zod';
import {createPickleRequestSchema,projectPickleHandoff} from './pickle-projection.mjs';
import {supportFollowFixture,refundTraceFixture} from './pickle-fixtures.mjs';

const now=Date.parse('2026-12-10T01:00:00Z');
const project=request=>projectPickleHandoff(request,{now});
const rejects=request=>assert.throws(()=>project(request),error=>typeof error.code==='string'&&error.code.startsWith('A2UI_HANDOFF_PICKLE_'));
const field=(record,label)=>record.fields.find(f=>f.label===label)?.value;

test('supplied reports retain original text and workflow context without becoming a live result or an execution command',()=>{
  for(const request of [supportFollowFixture(),refundTraceFixture()]){
    const before=structuredClone(request),p=project(request);
    assert.equal(p.source.kind,'supplied_report');
    assert.match(p.source.freshnessLabel,/현재 외부 처리 결과를 새로 조회하거나 확인하지 않았습니다/);
    assert.equal(p.records.find(r=>r.id==='report-original').detail,request.report.detail);
    assert.equal(p.safety.currentExternalResultVerified,false);
    assert.equal(p.safety.automaticReplayAllowed,false);
    assert.equal(p.actions.length,1);
    assert.equal(p.actions[0].intent,'inspect_result');
    assert.deepEqual(p.actions[0].resolution,{kind:'pickle_source_review',producer:request.producer,
      sourceRef:request.source.ref,threadId:request.source.threadId,taskId:request.source.taskId,
      conditionRevision:request.source.conditionRevision,requiresResultInspection:true});
    assert.equal(Object.hasOwn(p.actions[0].resolution,'number'),false);
    assert.deepEqual(request,before);
    const fresh=structuredClone(request);fresh.source.observedAt='2026-12-10T00:59:00Z';
    assert.deepEqual(project(fresh).revisionInputs,p.revisionInputs);
    const changed=structuredClone(request);changed.source.conditionRevision++;
    assert.deepEqual(project(changed).identity,p.identity);
    assert.notDeepEqual(project(changed).revisionInputs,p.revisionInputs);
    const foreign=structuredClone(request);foreign.source.threadId='different-synthetic-thread';
    assert.notDeepEqual(project(foreign).identity,p.identity);
    assert.equal(project(foreign).actions[0].resolution.threadId,foreign.source.threadId);
  }
});

test('strict request, source and clock boundaries reject unsupported claims without evaluating accessors',()=>{
  const schema=createPickleRequestSchema(z);
  for(const request of [supportFollowFixture(),refundTraceFixture()]){
    assert.deepEqual(schema.parse(request),request);
    const producer=request.producer==='support_follow'?'refund_trace':'support_follow';
    const mismatch={...request,producer};
    assert.equal(schema.safeParse(mismatch).success,false);
    assert.throws(()=>project(mismatch),{code:'A2UI_HANDOFF_PICKLE_REQUEST_INVALID'});
  }
  for(const change of [r=>r.nativeVerified=true,r=>r.source.ownerScope='another-owner',
    r=>r.report.authorizesExecution=true,r=>r.report.writesState=true,r=>r.report.verified=true,
    r=>r.source.ref='https://example.invalid/source?access_token=private',
    r=>r.source.ref='javascript:alert(1)',r=>r.source.recordedAt='2026-02-30T12:00:00Z',
    r=>r.source.observedAt='2026-12-11T00:00:00Z',r=>r.source.recordedAt='2026-12-09T12:06:00+09:00']){
    const r=supportFollowFixture();change(r);rejects(r);
  }
  const accessor=supportFollowFixture();Object.defineProperty(accessor.source,'label',{
    enumerable:true,get(){throw Error('MUST_NOT_READ');}});
  assert.throws(()=>project(accessor),/A2UI_HANDOFF_PICKLE_INVALID_JSON/);
  const circular=supportFollowFixture();circular.report.circular=circular;rejects(circular);
  const partial=supportFollowFixture();partial.report.counts.owner=undefined;rejects(partial);
});

test('unknown and partially held reports preserve missing counts, remaining questions and owner-resolution scope',()=>{
  const unknown=supportFollowFixture();delete unknown.report.counts;delete unknown.report.held;delete unknown.report.next;
  unknown.report.status='unknown';unknown.report.summary='가상 · 최신 원문과 문의별 연결을 확인하세요.';
  unknown.report.detail=unknown.report.summary;unknown.report.continuation={transfers:0,carriedIssues:0,heldIssues:0};
  const u=project(unknown);
  assert.equal(u.records[0].state,'unconfirmed');
  assert.equal(field(u.records[0],'본인 해결 확인 질문'),null);
  assert.equal(field(u.records[0],'원본 보류'),null);
  const partial=supportFollowFixture();partial.report.status='partial';partial.report.held=1;
  partial.report.continuation.heldIssues=1;
  partial.report.detail+='\n일부 질문은 원본 연결 보류. 제공처 종결을 본인 해결로 처리하지 않았습니다.';
  const p=project(partial);
  assert.equal(p.records[0].state,'partial');
  assert.equal(field(p.records[0],'본인 해결 확인 질문'),'0');
  assert.equal(field(p.records[0],'본인 해결 확인 필요 질문'),'1');
  assert.equal(field(p.records[0],'보류한 질문 연결'),'1');
  assert.equal(p.records[1].detail,partial.report.detail);
  const missing=structuredClone(partial);delete missing.report.counts;rejects(missing);
  const refund=refundTraceFixture();Object.assign(refund.report,{status:'unknown',closed:false,rows:[],stop:[],drafts:[],
    summary:'가상 · 원거래 확인 필요',detail:'가상 · 최신 원거래를 대조하세요.'});delete refund.report.next;
  const q=project(refund);
  assert.equal(field(q.records[0],'원보고서상 정산 종결'),null);
  assert.equal(field(q.records[0],'표시 가능한 원결제 행'),null);
});

test('exact minimum units survive large amounts, fractional currencies and non-cash tenders',()=>{
  const request=refundTraceFixture(),p=project(request);
  assert.equal(field(p.records.find(r=>r.id==='refund-1'),'남은 환급'),'20,000원');
  assert.equal(field(p.records.find(r=>r.id==='refund-2'),'원결제'),'1,234.56 USD');
  assert.equal(field(p.records.find(r=>r.id==='refund-2'),'공제'),'0.56 USD');
  assert.equal(field(p.records.find(r=>r.id==='refund-3'),'처리 대기'),'1,000점');
  assert.equal(field(p.records.find(r=>r.id==='refund-3'),'순반영 기록'),'4,000점');
  for(const [currency,method,expected] of [['USD','bank','90,071,992,547,409.91 USD'],
    ['EUR','bank','90,071,992,547,409.91 EUR'],['GBP','card','90,071,992,547,409.91 GBP'],
    ['JPY','card','9,007,199,254,740,991엔'],['VCH','voucher','9,007,199,254,740,991매']]){
    const r=refundTraceFixture(),row={...r.report.rows[1],number:1,currency,method,paidMinor:Number.MAX_SAFE_INTEGER,
      cancelledMinor:Number.MAX_SAFE_INTEGER,deductionMinor:0,expectedMinor:Number.MAX_SAFE_INTEGER,
      creditedMinor:Number.MAX_SAFE_INTEGER,netMinor:Number.MAX_SAFE_INTEGER,line:'가상 · 원보고서의 정확 최소 단위 대조 완료'};
    Object.assign(r.report,{rows:[row],closed:true,stop:[]});delete r.report.next;
    const v=project(r);
    assert.equal(field(v.records.find(record=>record.id==='refund-1'),'원결제'),expected);
    assert.equal(v.records[0].state,'completed_record');
    assert.equal(v.safety.currentExternalResultVerified,false);
    assert.equal(v.revisionInputs.report.rows[0].paidMinor,Number.MAX_SAFE_INTEGER);
  }
});

test('contradictory settlement, pending credit, currency, authorization and completion claims are rejected',()=>{
  const changes=[r=>r.report.closed=true,r=>r.report.rows[0].remainingMinor=0,
    r=>r.report.rows[0].expectedMinor++,r=>r.report.rows[2].netMinor+=r.report.rows[2].pendingMinor,
    r=>r.report.rows[2].state='done',r=>r.report.rows[2].currency='KRW',
    r=>r.report.rows[0].paidMinor=0,r=>r.report.rows[0].authorizedMinor=100,
    r=>r.report.rows[0].voidedMinor=150000,r=>r.report.rows[0].expectedBy='2026-02-30',
    r=>r.report.rows[0].netMinor=1.5,r=>r.report.rows[0].paidMinor=Number.MAX_SAFE_INTEGER+1,
    r=>r.report.stop=[],r=>r.report.rows[1].number=1,r=>r.report.authorizesPayment=true,
    r=>r.report.drafts=[{number:3,text:'대기 중 새 문의'}]];
  for(const change of changes){const r=refundTraceFixture();change(r);rejects(r);}
});

test('unfinalized cancellation and empty support reports remain original-scope records, with no new submit action',()=>{
  const r=refundTraceFixture();Object.assign(r.report,{status:'partial',closed:false,rows:[],stop:[1],drafts:[],
    summary:'가상 · 최신 취소 요청의 승인 금액이 아직 확인되지 않았습니다.',
    detail:'가상 · 최신 취소 조건과 원결제별 최종 정산표를 확인하세요.'});
  const p=project(r);assert.equal(p.records[0].state,'partial');
  assert.deepEqual(p.actions.map(a=>a.intent),['inspect_result']);
  const e=supportFollowFixture();delete e.report.counts;delete e.report.held;delete e.report.continuation;delete e.report.next;
  Object.assign(e.report,{status:'empty',summary:'가상 · 지정한 문의가 없습니다.',detail:'가상 · 지정한 문의가 없습니다.'});
  const empty=project(e);assert.equal(empty.records[0].state,'info');
  assert.equal(field(empty.records[0],'현재 접수별 검토 묶음'),null);
});

test('large originals stay intact while omitted table items and hidden revisions remain explicit',()=>{
  const request=refundTraceFixture();const original=request.report.rows[1];
  request.report.rows=Array.from({length:50},(_,i)=>({...original,number:i+1,line:'가상 원결제 '+(i+1)}));
  Object.assign(request.report,{closed:true,stop:[],detail:'원'.repeat(65536)});delete request.report.next;
  const p=project(request);
  assert.equal(p.records.length,20);
  assert.equal(p.records.find(r=>r.id==='report-original').detail,request.report.detail);
  assert.equal(field(p.records.find(r=>r.id==='report-omitted'),'표에 미표시'),'33');
  const changed=structuredClone(request);changed.report.rows[49].line='가상 마지막 원결제의 원문 정정';
  assert.notDeepEqual(project(changed).revisionInputs,p.revisionInputs);
  const excessive=structuredClone(request);excessive.report.detail+='원';rejects(excessive);
  const support=supportFollowFixture();support.report.drafts=[{number:1,text:'가상 · 현재 진행 상황을 알려 주시겠어요?'}];
  const d=project(support).records.find(r=>r.id==='draft-1');
  assert.equal(d.state,'info');assert.match(d.statusLabel,/미발송/);
  assert.match(field(d,'표시 순번'),/실행 식별자 아님/);
});
