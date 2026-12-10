/** Read-only presentation of supplied Pickle/Muse reports. No producer, ledger or external IO. */
import {z} from 'zod';

export const MAX_PICKLE_REQUEST_BYTES = 512 * 1024;
const MAX_RECORDS = 20;
const REFUND_STATES = ['extra','disputed','temporary','recharged','late','noDate','waiting','done','unchanged'];
const MONEY_CURRENCIES = ['KRW','JPY','USD','EUR','GBP'];
const AMOUNTS = ['paidMinor','authorizedMinor','cancelledMinor','deductionMinor','expectedMinor',
  'creditedMinor','voidedMinor','reversedMinor','netMinor','pendingMinor','provisionalMinor','remainingMinor','excessMinor'];
const LIMITATION = '제공된 원보고서의 기록입니다. 현재 외부 처리 결과를 새로 조회하거나 확인하지 않았습니다.';
const fail = code => {throw Object.assign(Error('A2UI_HANDOFF_PICKLE_' + code), {code:'A2UI_HANDOFF_PICKLE_' + code});};
const plainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  [Object.prototype,null].includes(Object.getPrototypeOf(value));

export function createPickleRequestSchema(z) {
  const text = max => z.string().min(1).max(max).regex(/\S/u)
    .regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]*$/u);
  const single = max => text(max).regex(/^[^\r\n\t]+$/u);
  const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
  const stamp = single(48).datetime({offset:true});
  const reportStamp = stamp.regex(/^[1-9]\d{3}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+09:00$/u);
  const due = z.union([reportStamp, single(10).regex(/^[1-9]\d{3}-\d{2}-\d{2}$/u)]);
  const source = z.object({ref:single(4096),label:single(300),ownerScope:z.literal('personal-jh'),
    threadId:single(200),taskId:single(200),conditionRevision:count,
    recordedAt:stamp.nullable(),observedAt:stamp}).strict();
  const draft = z.object({number:z.number().int().min(1).max(100),text:text(2000)}).strict();
  const common = {status:z.enum(['ok','partial','empty','unknown']),summary:text(2000),detail:text(65536),
    drafts:z.array(draft).max(100),stop:z.array(z.number().int().min(1).max(100)).max(100),
    next:text(2000).optional(),due:reportStamp.optional(),dispatchesTools:z.literal(false),writesState:z.literal(false),
    sendsMessages:z.literal(false),authorizesExecution:z.literal(false)};
  const support = z.object({...common,writesDrafts:z.literal(false),registersAutomation:z.literal(false),
    counts:z.object({cases:count.max(100),owner:count.max(3000),overdue:count.max(3000),verify:count.max(3000),
      resolved:count.max(3000),cancelled:count.max(3000),waiting:count.max(3000)}).strict().optional(),
    held:count.max(100).optional(),continuation:z.object({transfers:count.max(100),carriedIssues:count.max(3000),
      heldIssues:count.max(3000)}).strict().optional()}).strict();
  const row = z.object({number:z.number().int().min(1).max(50),method:z.enum(['card','bank','points','voucher']),
    currency:z.enum([...MONEY_CURRENCIES,'PTS','VCH']),...Object.fromEntries(AMOUNTS.map(k=>[k,count])),
    expectedBy:due.nullable(),late:z.boolean(),state:z.enum(REFUND_STATES),disputes:count.max(500),line:text(2000)}).strict();
  const refund = z.object({...common,status:z.enum(['ok','partial','unknown']),closed:z.boolean(),
    rows:z.array(row).max(50),drafts:z.array(draft).max(1),stop:z.array(z.number().int().min(1).max(50)).max(50),
    authorizesPayment:z.literal(false),authorizesCancellation:z.literal(false)}).strict();
  return z.discriminatedUnion('producer',[
    z.object({domain:z.literal('pickle'),producer:z.literal('support_follow'),source,report:support}).strict(),
    z.object({domain:z.literal('pickle'),producer:z.literal('refund_trace'),source,report:refund}).strict()
  ]).describe('A supplied original supportFollow or refundTrace report. It is a recorded snapshot, not current external verification or authority to send, submit, cancel, pay or refund.');
}
const requestSchema = createPickleRequestSchema(z);

function assertJson(input) {
  const ancestors=new Set();let nodes=0;
  const visit=(value,depth)=>{
    if (++nodes>10000 || depth>12) fail('DATA_LIMIT');
    if (value===null || typeof value==='boolean') return;
    if (typeof value==='number') {if (!Number.isFinite(value)) fail('INVALID_JSON');return;}
    if (typeof value==='string') {if(value.length>65536)fail('DATA_LIMIT');return;}
    if ((!plainObject(value)&&!Array.isArray(value)) || ancestors.has(value)) fail('INVALID_JSON');
    ancestors.add(value);
    const keys=Reflect.ownKeys(value);
    if(Array.isArray(value)&&(keys.length!==value.length+1||Object.keys(value).length!==value.length))fail('INVALID_JSON');
    for(const key of keys){
      if(Array.isArray(value)&&key==='length')continue;
      if(typeof key!=='string'||['__proto__','constructor','prototype'].includes(key))fail('INVALID_JSON');
      const d=Object.getOwnPropertyDescriptor(value,key);
      if(!d?.enumerable||!Object.hasOwn(d,'value'))fail('INVALID_JSON');
      visit(d.value,depth+1);
    }
    ancestors.delete(value);
  };
  visit(input,0);
  if(Buffer.byteLength(JSON.stringify(input),'utf8')>MAX_PICKLE_REQUEST_BYTES)fail('DATA_LIMIT');
}
function timestamp(value) {
  const time=Date.parse(value),day=value.slice(0,10),date=Date.parse(day+'T00:00:00Z');
  if(!Number.isFinite(time)||!Number.isFinite(date)||new Date(date).toISOString().slice(0,10)!==day)fail('TIME_INVALID');
  return time;
}
function checkSource(source,now) {
  const observed=timestamp(source.observedAt);
  if(!Number.isSafeInteger(now)||!Number.isFinite(new Date(now).getTime()))fail('TIME_INVALID');
  if(observed>now || source.recordedAt!==null&&timestamp(source.recordedAt)>observed)fail('TIME_MISMATCH');
  if(source.ref!==source.ref.trim()||source.label!==source.label.trim()||
    [source.threadId,source.taskId].some(id=>id!==id.trim()||['__proto__','constructor','prototype'].includes(id)))fail('SOURCE_INVALID');
  if(/^(?:javascript|data|file|vbscript):/iu.test(source.ref))fail('SOURCE_INVALID');
  if(/^https?:/iu.test(source.ref)){
    let url;try{url=new URL(source.ref);}catch{fail('SOURCE_INVALID');}
    if(url.protocol!=='https:'||url.username||url.password||[...url.searchParams.keys()]
      .some(key=>/token|secret|api.?key|service.?key|password|credential/iu.test(key)))fail('SOURCE_INVALID');
  }
}
function unique(values) {return new Set(values).size===values.length;}
function checkCommon(report) {
  if(!unique(report.stop)||!unique(report.drafts.map(d=>d.number)))fail('REPORT_INVARIANT');
  if(report.due!==undefined)timestamp(report.due);
}
function checkSupport(report) {
  if(Object.hasOwn(report,'rows')||!Object.hasOwn(report,'writesDrafts'))fail('PRODUCER_MISMATCH');
  checkCommon(report);
  if(['ok','partial'].includes(report.status)){
    if(!report.counts||report.counts.cases<1||report.held===undefined||
      (report.status==='ok')!==(report.held===0))fail('REPORT_INVARIANT');
    if(report.stop.some(n=>n>report.counts.cases)||report.drafts.some(d=>d.number>report.counts.cases)||
      report.counts.overdue>report.counts.waiting)fail('REPORT_INVARIANT');
  }else if(report.counts!==undefined||report.drafts.length||report.stop.length)fail('REPORT_INVARIANT');
}
function checkRefundRow(row) {
  const n=Object.fromEntries(AMOUNTS.map(key=>[key,BigInt(row[key])])),zero=0n;
  const money=MONEY_CURRENCIES.includes(row.currency);
  if(row.method==='points'?row.currency!=='PTS':row.method==='voucher'?!(money||row.currency==='VCH'):!money)fail('REPORT_INVARIANT');
  if((n.paidMinor>zero)===(n.authorizedMinor>zero)||n.authorizedMinor>zero&&row.method!=='card')fail('REPORT_INVARIANT');
  const original=n.paidMinor+n.authorizedMinor;
  if(n.cancelledMinor>original||n.deductionMinor>n.cancelledMinor||n.expectedMinor!==n.cancelledMinor-n.deductionMinor||
    n.netMinor!==n.creditedMinor+n.voidedMinor-n.reversedMinor||
    n.remainingMinor!==(n.expectedMinor>n.netMinor?n.expectedMinor-n.netMinor:zero)||
    n.excessMinor!==(n.netMinor>n.expectedMinor?n.netMinor-n.expectedMinor:zero))fail('REPORT_INVARIANT');
  if(n.authorizedMinor>zero&&(n.creditedMinor!==zero||n.cancelledMinor>zero&&n.expectedMinor!==original)||
    n.voidedMinor>zero&&(n.authorizedMinor===zero||n.voidedMinor!==n.authorizedMinor))fail('REPORT_INVARIANT');
  if(row.expectedBy!==null)timestamp(row.expectedBy.length===10?row.expectedBy+'T00:00:00Z':row.expectedBy);
  if(row.late&&(row.expectedBy===null||n.remainingMinor===zero))fail('REPORT_INVARIANT');
  // Verify supplied row claims; never calculate a replacement state or deadline.
  const unsettled=n.remainingMinor>zero||n.excessMinor>zero||n.pendingMinor>zero||n.provisionalMinor>zero||row.disputes>0;
  if(['done','unchanged'].includes(row.state)&&unsettled||row.state==='done'&&n.cancelledMinor===zero||
    row.state==='unchanged'&&n.cancelledMinor!==zero)fail('REPORT_INVARIANT');
  if(row.state==='extra'&&n.excessMinor===zero||n.excessMinor>zero&&row.state!=='extra'||
    row.state==='disputed'&&row.disputes===0||row.disputes>0&&!['extra','disputed'].includes(row.state)||
    row.state==='temporary'&&n.pendingMinor===zero&&n.provisionalMinor===zero||
    (n.pendingMinor>zero||n.provisionalMinor>zero)&&!['extra','disputed','temporary'].includes(row.state)||
    row.state==='recharged'&&(n.remainingMinor===zero||n.reversedMinor===zero)||
    row.state==='late'&&(!row.late||n.remainingMinor===zero)||
    row.state==='noDate'&&(row.expectedBy!==null||n.remainingMinor===zero)||
    row.state==='waiting'&&(row.expectedBy===null||n.remainingMinor===zero||row.late))fail('REPORT_INVARIANT');
}
function checkRefund(report) {
  if(!Object.hasOwn(report,'rows')||Object.hasOwn(report,'writesDrafts'))fail('PRODUCER_MISMATCH');
  checkCommon(report);
  for(const [index,row] of report.rows.entries()){
    if(row.number!==index+1)fail('REPORT_INVARIANT');
    checkRefundRow(row);
  }
  if(report.status==='unknown'){
    if(report.closed||report.rows.length||report.stop.length||report.drafts.length||report.next!==undefined||report.due!==undefined)fail('REPORT_INVARIANT');
  }else if(!report.rows.length){
    if(report.status!=='partial'||report.closed||report.drafts.length||report.stop.length!==1||report.stop[0]!==1)fail('REPORT_INVARIANT');
  }else{
    const settled=report.rows.every(r=>['done','unchanged'].includes(r.state));
    if(report.closed!==settled||report.stop.some(n=>n>report.rows.length)||
      report.drafts.some(d=>d.number>report.rows.length))fail('REPORT_INVARIANT');
    if(report.closed&&(report.next!==undefined||report.due!==undefined||report.drafts.length||report.stop.length))fail('REPORT_INVARIANT');
    const noDate=report.rows.some(r=>r.remainingMinor>0&&r.expectedBy===null);
    if((report.status==='partial')!==noDate)fail('REPORT_INVARIANT');
    const stopped=report.rows.filter(r=>['extra','disputed','temporary','recharged'].includes(r.state)).map(r=>r.number);
    if(stopped.length!==report.stop.length||stopped.some((v,i)=>report.stop[i]!==v))fail('REPORT_INVARIANT');
    for(const draft of report.drafts){
      const row=report.rows[draft.number-1];
      if(!['late','recharged','extra','noDate'].includes(row.state)||row.disputes||row.pendingMinor||row.provisionalMinor)fail('REPORT_INVARIANT');
    }
  }
}

const group=value=>String(value).replace(/\B(?=(\d{3})+(?!\d))/gu,',');
function money(value,currency) {
  const n=BigInt(value),cents=['USD','EUR','GBP'].includes(currency);
  const exact=cents?group(n/100n)+'.'+String(n%100n).padStart(2,'0'):group(n);
  return exact+({KRW:'원',JPY:'엔',PTS:'점',VCH:'매'}[currency]??' '+currency);
}
const supportCountLabels={cases:'현재 접수별 검토 묶음',owner:'자료 제출 차례인 질문',overdue:'상대 회신 기한 경과 질문',
  verify:'본인 해결 확인 필요 질문',resolved:'본인 해결 확인 질문',cancelled:'본인 추적 취소 질문',waiting:'답변 대기 질문'};
const rowLabels={extra:'예정액 초과',disputed:'이의제기 진행 중',temporary:'대기·가환급 확인 필요',recharged:'환급 뒤 재청구·취소',
  late:'환급 예정 기한 경과',noDate:'예정일 미확인',waiting:'반영 대기',done:'원보고서상 대조 완료',unchanged:'취소 배분 없음'};
const methods={card:'카드',bank:'계좌',points:'포인트',voucher:'바우처'};
const amountLabels={paidMinor:'원결제',authorizedMinor:'미매입 가승인',cancelledMinor:'취소 대상',deductionMinor:'공제',
  expectedMinor:'예정 환급',creditedMinor:'실제 환급 기록',voidedMinor:'가승인 취소 · 입금 제외',reversedMinor:'재청구·환급 취소',
  netMinor:'순반영 기록',pendingMinor:'처리 대기',provisionalMinor:'가환급',remainingMinor:'남은 환급',excessMinor:'예정액 초과'};

export function projectPickleHandoff(input,{now=Date.now()}={}) {
  assertJson(input);
  const parsed=requestSchema.safeParse(input);if(!parsed.success)fail('REQUEST_INVALID');
  const request=parsed.data,{source,report,producer}=request;
  checkSource(source,now);
  if(producer==='support_follow')checkSupport(report);else checkRefund(report);
  const sources=[{ref:source.ref,label:source.label}];
  const record=(id,label,state,statusLabel,detail,fields=[])=>({id,label,state,statusLabel,detail,
    recordedAt:source.recordedAt,checkedAt:source.observedAt,fields,sources:structuredClone(sources)});
  const support=producer==='support_follow';
  const statusLabel=report.status==='unknown'?'원보고서 확인 불가':report.status==='partial'?'원보고서 일부 보류':
    report.status==='empty'?'원보고서상 지정한 문의 없음':!support&&report.closed?'원보고서상 환급 정산 종결':'원보고서 대조 기록';
  const state=report.status==='unknown'?'unconfirmed':report.status==='partial'?'partial':
    !support&&report.closed?'completed_record':'info';
  const fields=[];
  if(support){
    for(const [key,label] of Object.entries(supportCountLabels))fields.push({label,value:report.counts?String(report.counts[key]):null});
    fields.push({label:'원본 보류',value:report.held===undefined?null:String(report.held)});
    for(const [key,label] of [['transfers','확인된 공식 이관'],['carriedIssues','이어받은 논리 질문'],['heldIssues','보류한 질문 연결']])
      fields.push({label,value:report.continuation?String(report.continuation[key]):null});
  }else fields.push({label:'원보고서상 정산 종결',value:report.status==='unknown'?null:report.closed?'종결 기록 있음':'종결 미확인'},
    {label:'표시 가능한 원결제 행',value:report.status==='unknown'?null:String(report.rows.length)});
  fields.push({label:'다음 확인 · 원보고서',value:report.next??null});
  const records=[record('report-summary',support?'문의 후속 기록':'취소·환급 대조 기록',state,statusLabel,report.summary,fields),
    record('report-original','원보고서 전문','info','제공된 기록 · 현재 외부 결과 미재검증',report.detail)];
  const candidateRecords=support?report.drafts.map(draft=>record('draft-'+draft.number,'검토용 초안 '+draft.number,'info',
    '미발송 초안 · 실제 발송·저장 아님',draft.text,[{label:'표시 순번',value:String(draft.number)+' · 원접수·실행 식별자 아님'}])):
    report.rows.map(row=>record('refund-'+row.number,methods[row.method]+' 원결제 '+row.number,
      ['done','unchanged'].includes(row.state)?'completed_record':['extra','recharged'].includes(row.state)?'partial':'pending',
      rowLabels[row.state],row.line,[...AMOUNTS.map(key=>({label:amountLabels[key],value:money(row[key],row.currency)})),
        {label:'예정 기한 · 원보고서',value:row.expectedBy},{label:'진행 중인 이의제기',value:String(row.disputes)},
        {label:'표시 순번',value:String(row.number)+' · 원거래·실행 식별자 아님'}]));
  const capacity=MAX_RECORDS-records.length,shown=candidateRecords.length>capacity?capacity-1:capacity;
  records.push(...candidateRecords.slice(0,shown));
  const omitted=candidateRecords.length-Math.min(shown,candidateRecords.length);
  if(omitted)records.push(record('report-omitted','추가 원보고서 항목','info','일부 행은 표에서 생략',
    (support?'검토용 초안 ':'원결제 ')+omitted+'개를 이 표에 표시하지 않았습니다. 원보고서 전문과 출처에서 전체를 확인하세요. 표시 순번은 실행 식별자가 아닙니다.',
    [{label:'전체 항목',value:String(candidateRecords.length)},{label:'이 표의 항목',value:String(candidateRecords.length-omitted)},{label:'표에 미표시',value:String(omitted)}]));
  const resolution={kind:'pickle_source_review',producer,sourceRef:source.ref,threadId:source.threadId,
    taskId:source.taskId,conditionRevision:source.conditionRevision,requiresResultInspection:true};
  return {domain:'pickle',identity:{producer,ownerScope:source.ownerScope,threadId:source.threadId,taskId:source.taskId},
    revisionInputs:{producer,source:{ref:source.ref,ownerScope:source.ownerScope,threadId:source.threadId,
      taskId:source.taskId,conditionRevision:source.conditionRevision,recordedAt:source.recordedAt},report:structuredClone(report)},
    source:{ref:source.ref,label:source.label,recordedAt:source.recordedAt,observedAt:source.observedAt,
      kind:'supplied_report',freshnessLabel:LIMITATION},subject:{label:support?'피클·뮤즈 문의 후속 결과':'피클·뮤즈 취소·환급 결과',kind:support?'support':'refund'},
    records,actions:[{id:'review-original',label:'같은 업무의 원보고서 다시 검토',intent:'inspect_result',
      detail:LIMITATION+' 같은 업무의 현재 원본을 다시 읽고 기존 담당 흐름에서 검토할 문맥만 전달합니다. 발송·제출·취소·환급 신청을 실행하지 않습니다.',
      fields:[{label:'허용 범위',value:'원보고서 다시 읽기와 같은 업무 검토'},{label:'기존 보고서의 다음 확인',value:report.next??null}],
      sources:structuredClone(sources),resolution}],
    safety:{requiresResultInspection:true,requiresNewReview:true,userControlsRequired:true,
      currentExternalResultVerified:false,automaticReplayAllowed:false}};
}
