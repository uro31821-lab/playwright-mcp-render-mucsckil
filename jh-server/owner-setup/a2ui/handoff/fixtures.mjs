/** Synthetic source receipts for tests only; never live orders or user records. */
import {ADAPTER} from '../../station-checkout/contract.mjs';
import {syntheticMetadata,syntheticSession} from '../fixtures.mjs';
import {pickleFixture} from './pickle-fixtures.mjs';
import {createHandoffToolHandler} from './bridge.mjs';
export const HANDOFF_FIXTURE_NOW=Date.parse('2026-12-10T08:00:00.000Z');
export const stationFixtureId=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const worker={workerId:stationFixtureId(100),hostname:'SYNTHETIC-STATION',adapter:ADAPTER};
export function stationFixture(variant='base'){
  const now=HANDOFF_FIXTURE_NOW+({base:0,changed:4000,unknown:8000,old:-1000,'equal-conflict':4000}[variant]??0);
  const job={status:'completed',jobId:stationFixtureId(1),taskDigest:'1'.repeat(64),worker:{...worker},
    result:{sessionId:stationFixtureId(50),actionId:stationFixtureId(201),state:'ready_for_payment',revision:1,
      merchantId:'synthetic-shop',url:'https://example.invalid/jh-a2ui/synthetic/station/order',
      title:'가상 주문 준비 기록',controls:[],reason:'checkout_payment_ready',
      summary:{merchant:'가상 판매처',purpose:'가상 상품',amount:230000,currency:'KRW',selectedOptions:['수량 1','선택 색상 검정']},
      finalControl:{label:'결제하기',observed:true,automatable:false},
      execution:{...worker,startedAt:HANDOFF_FIXTURE_NOW-10000,finishedAt:HANDOFF_FIXTURE_NOW-9000}}};
  const jobs=[job];
  if(['changed','equal-conflict','unknown'].includes(variant)){
    // Completed receipts are immutable in the original queue. A phone return
    // points to a separate same-session job, not a rewrite of the first result.
    const followup=structuredClone(job);followup.jobId=stationFixtureId(2);followup.taskDigest='2'.repeat(64);
    followup.result.actionId=stationFixtureId(202);followup.result.revision=2;
    followup.result.summary.amount=variant==='equal-conflict'?260000:250000;
    followup.result.reason='checkout_review_changed';followup.result.execution.startedAt=HANDOFF_FIXTURE_NOW+1000;
    followup.result.execution.finishedAt=HANDOFF_FIXTURE_NOW+2000;
    job.phoneContinuationJobId=followup.jobId;jobs.push(followup);
    // equal-conflict deliberately supplies a contradictory receipt at the same
    // checked time to exercise the UI's conflict guard; it is not a valid update.
    if(variant==='unknown'){
      const unresolved={status:'outcome_unknown',jobId:stationFixtureId(3),taskDigest:'3'.repeat(64),worker:{...worker}};
      followup.phoneContinuationJobId=unresolved.jobId;jobs.push(unresolved);
    }
  }
  const health={status:'ready',worker:{...worker},lastSeenAt:now-100,
    phoneControl:{status:'ready',observedAt:now-100,worker:{...worker}},
    checkoutProfiles:{status:'configured',observedAt:now-100,
      profiles:[{merchantId:'synthetic-shop',reviewRevision:'synthetic-profile-v1',entryCount:1,profileDigest:'f'.repeat(64)}]}};
  const calls=[];
  const service={checkout:{
    status(args,session,metadata){calls.push({method:'status',args:structuredClone(args),session:session(),metadata:structuredClone(metadata)});
      return structuredClone(jobs.find(row=>args.jobId===row.jobId)??{status:'job_unavailable'});},
    health(args){calls.push({method:'health',args:structuredClone(args)});return structuredClone(health);},
    phone(){throw Error('SYNTHETIC_PHONE_CALL_FORBIDDEN');},submit(){throw Error('SYNTHETIC_SUBMIT_FORBIDDEN');}
  }};
  return {request:{domain:'station',jobId:stationFixtureId(1)},job,jobs,health,service,calls,now};
}
export async function handoffReadyFixture({domain='station',producer='support_follow',variant='base'}={}){
  let request,service,now;
  if(domain==='station')({request,service,now}=stationFixture(variant));
  else{
    request=pickleFixture(producer);
    now=HANDOFF_FIXTURE_NOW+({base:0,changed:4000,unknown:8000,old:-1000,'equal-conflict':4000}[variant]??0);
    request.source.observedAt=new Date(now).toISOString();
    if(['changed','equal-conflict'].includes(variant)){
      request.source.conditionRevision+=variant==='changed'?1:2;
      request.report.summary+=' · 현재 원보고서 조건 변경';
    }
    if(variant==='unknown'){
      request.source.conditionRevision++;request.report.status='unknown';
      request.report.summary='가상 · 원보고서 확인 불가';request.report.detail='가상 원 기록 연결을 확인할 수 없어 기존 결과부터 확인합니다.';
      request.report.stop=[];request.report.drafts=[];
      for(const key of ['counts','held','continuation','next','due'])delete request.report[key];
      if(producer==='refund_trace'){request.report.closed=false;request.report.rows=[];}
    }
  }
  const result=await createHandoffToolHandler({session:syntheticSession,service,now:()=>now})({request},{_meta:syntheticMetadata});
  if(result.isError||result.structuredContent?.status!=='ready')throw Error('SYNTHETIC_HANDOFF_RESULT_UNAVAILABLE:'+result.structuredContent?.status);
  return {toolInput:{arguments:{request}},result};
}
