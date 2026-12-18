import {resolveSuppliedPreferenceState} from './preference-revisions.mjs';
import {shortage} from './preparation-quantity.mjs';
import {createHash,createHmac,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {roleCatalog} from './role-catalog.mjs';
import {calculate} from './role-calculations.mjs';
import {requestsReceipt,withReceipt} from './pickup-question.mjs';

const maximumAge=15*60_000;
const maxRows=1024;
const hash=value=>createHash('sha256').update(value).digest('hex');
const failure=text=>({isError:true,content:[{type:'text',text}]});
const invalid=()=>failure('이 동료 요청의 역할, 입력 자료 또는 회신 표식을 확인해 주세요.');
const busy=()=>failure('동료 요청이 많습니다. 잠시 후 다시 시도해 주세요.');
const storedBases=new Set(['conversation_material','published_role_work','authorized_tool_result','unavailable']);
const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?
  Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([key,v])=>[key,canonical(v)])):value;
function packet(body,content){
  return {structuredContent:body,content:[{type:'text',text:content??body.text??JSON.stringify(body)}]};
}
function safeText(value,max){
  return typeof value==='string'&&value.trim()!==''&&Array.from(value).length<=max&&
    !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(value);
}
// Older clients expose the question field before they refresh optional input shapes.
const inlineFormats = new Map([
  ['medication',{prefix:'JH_MEDICATION_LEAFLETS_V1='}],
  ['tropical_trading',{prefix:'JH_TRADING_RULE_V1='}],
  ['insurance',{prefix:'JH_INSURANCE_EXCERPTS_V1='}],
  ['personal',{prefix:'JH_PREFERENCE_REVISIONS_V1='}],
  ['camera',{prefix:'JH_CAMERA_PLANS_V1='}],
  ['audio',{prefix:'JH_AUDIO_PRESETS_V1='}],
  ['food',{prefix:'JH_MENU_TERMS_V1='}],
  ['reservation',{prefix:'JH_RESERVATION_TIMES_V1='}],
  ['repair',{prefix:'JH_REPAIR_QUOTES_V1='}],
  ['suggestion',{prefix:'JH_COOPERATION_REVIEW_V1='}],
  ['government_services',{prefix:'JH_DOCUMENT_LIST_V1='}],
  ['nostalgia',{prefix:'JH_NOSTALGIA_AGES_V1='}],
  ['photo',{prefix:'JH_PHOTO_OBSERVATIONS_V1=',list:'observations'}],
  ['history',{prefix:'JH_HISTORY_PERIODS_V1=',list:'periods'}],
  ['official_document',{prefix:'JH_NOTICE_V1='}]
]);
function inlinePayload(args) {
  const format=inlineFormats.get(args.actor);
  if (!format) return {input:args.workInput,question:args.question};
  const lines=args.question.split(/\r?\n/u);
  const first=lines.findIndex(line=>line.startsWith(format.prefix));
  if(first===-1)return {input:args.workInput,question:args.question};
  if(args.workInput!==undefined || first===0 || first!==lines.length-1 || Array.from(args.question).length>2200)
    throw Error('INVALID_INLINE_RECORD_LINE');
  const question=lines.slice(0,first).join('\n');
  if(!question.trim())throw Error('INLINE_QUESTION_REQUIRED');
  const data=JSON.parse(lines[first].slice(format.prefix.length));
  return {input:format.list ? {[format.list]:data} : data,question};
}

export function openRoleNetwork(db,owner,clock=Date.now,recordTrial=line=>console.info(line), allRoles=false) {
  db.exec(`CREATE TABLE IF NOT EXISTS peer_return_keys(owner TEXT PRIMARY KEY, key BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS peer_role_work (
    owner TEXT NOT NULL, retry_hash TEXT NOT NULL, request_ref TEXT PRIMARY KEY,
    fingerprint TEXT NOT NULL, actor TEXT NOT NULL, requester TEXT NOT NULL,
    issued_at INTEGER NOT NULL, result TEXT, trial_question TEXT, client_hash TEXT NOT NULL, show_receipt INTEGER NOT NULL, UNIQUE(owner,retry_hash));
    CREATE INDEX IF NOT EXISTS peer_role_work_expiry ON peer_role_work(issued_at);`);
  db.prepare('INSERT OR IGNORE INTO peer_return_keys VALUES(?,?)').run(owner,randomBytes(32));
  const key=db.prepare('SELECT key FROM peer_return_keys WHERE owner=?').get(owner).key;
  const byKey=db.prepare('SELECT * FROM peer_role_work WHERE owner=? AND retry_hash=?');
  const byRef=db.prepare('SELECT * FROM peer_role_work WHERE owner=? AND request_ref=?');
  const expire=db.prepare('DELETE FROM peer_role_work WHERE issued_at<=?');
  const size=db.prepare('SELECT COUNT(*) AS count FROM peer_role_work WHERE owner=?');
  const insert=db.prepare('INSERT OR IGNORE INTO peer_role_work VALUES (?,?,?,?,?,?,?,?,?,?,?)');
  const finish=db.prepare('UPDATE peer_role_work SET result=? WHERE owner=? AND request_ref=? AND result IS NULL');
  const legacy=db.prepare('SELECT 1 AS used FROM peer_requests WHERE owner=? AND retry_hash=?');
  const token=row=>createHmac('sha256',key).update(JSON.stringify([row.owner,row.request_ref,row.fingerprint,row.actor,row.requester,row.issued_at])).digest('hex');
  // Request-scoped bridge observations. Never claim to observe a host worker.
  // Keep only unfinished pairs in memory, bounded by the existing role-work TTL.
  const pendingTrace=new Map();
  const observe=(axis,code)=>({axis,code,at:clock()});
  function publish(row,phase,events,replyRef){
    const packet={schema:'jh.peer.events.v1',source:'role-network',phase,
      run:hash(row.request_ref).slice(0,20),requestEnd:row.request_ref.slice(-5),
      ...(replyRef?{replyEnd:replyRef.slice(-5)}:{}),hostWorkerVerified:false,
      events:events.map((e,i)=>({...e,seq:i+1}))};
    try{recordTrial('JH_PEER_TRACE_V1 '+JSON.stringify(packet));}catch{}
    return packet;
  }
  function trace(row){
    if(!row.trial_question||!row.result)return;
    const result=JSON.parse(row.result);
    const receipt={actor:row.actor,requester:row.requester,requestRef:row.request_ref,replyRef:result.replyRef,
      origin:result.origin,availability:result.availability,operation:result.operation??null,basis:result.basis,
      questionSha256:row.trial_question,answerSha256:hash(result.text),utc:new Date(clock()).toISOString()};
    try{recordTrial('JH_PEER_ROOM67_REPLY '+JSON.stringify(receipt));}catch{}
  }
  function read(row){
    if(row.result){
      const result=JSON.parse(row.result);
      return packet(result,withReceipt(result.text,result.replyRef,row.show_receipt&&result.availability==='available'));
    }
    const {skill,capability}=roleCatalog.get(row.actor);
    return packet({status:'awaiting_role_work',origin:'host_handoff',requestRef:row.request_ref,
      actor:row.actor,requester:row.requester,skill,capability,returnToken:token(row),expiresAt:new Date(row.issued_at+maximumAge).toISOString(),
      peerWorkVerifiedExternally:false});
  }
  function finalResult(requestRef, actor,requester,reply){
    return {status:'returned_to_model',scope:'active_tool_call',requestRef,replyRef:randomUUID(),actor,requester,
      availability:reply.basis==='unavailable'?'unavailable':'available',peerWorkVerifiedExternally:false,
      originalQuestionVerified:false,finalDisplayVerified:false,...reply};
  }
  const clientScope=claims=>hash(JSON.stringify([claims?.client??null,claims?.resource??null]));
  // Isolated checks operate only on authenticated rows and pure supplied-input functions.
  // Never call another worker, replay a write, or infer a chat or device identity.
  function checked(row,args,payload,claims,tracked,repeat){
    if(!row||row.client_hash!==clientScope(claims)||row.actor!==args.actor||row.requester!==args.requester)return invalid();
    if(!tracked||!allRoles||!args.purpose.endsWith(' JH_TRACE_V2')||!row.result||payload.input===undefined)return read(row);
    let result;
    try{result=JSON.parse(row.result);}catch{return invalid();}
    const checks=[];
    const runCheck=(role,fn)=>{
      let status='hold',attempts=0;
      for(let i=0;i<2;i++){
        attempts++;
        try{
          if(!fn())break;
          status=i?'recovered':'matched';
          break;
        }catch(e){
          if(!['SQLITE_BUSY','SQLITE_LOCKED','ETIMEDOUT','ECONNRESET'].includes(e?.code)&&
             !(e?.code==='ERR_SQLITE_ERROR'&&[5,6].includes(e.errcode)))break;
        }
      }
      checks.push({role,status,attempts,at:clock()});
    };
    const bound=result.requestRef===row.request_ref&&result.actor===row.actor&&result.requester===row.requester&&
      result.origin==='native'&&result.basis==='server_calculation'&&result.status==='returned_to_model'&&
      typeof result.replyRef==='string'&&result.requestRef!==result.replyRef;
    if(!bound)return invalid();
    // Both guards are enforced independently.
    runCheck('R1',()=>{
      const second=byRef.get(owner,row.request_ref);
      return !!second&&second.client_hash===row.client_hash&&second.fingerprint===row.fingerprint&&
        second.retry_hash===row.retry_hash&&second.result===row.result&&second.issued_at===row.issued_at;
    });
    runCheck('R2',()=>{
      const again=calculate(args.actor,payload.input);
      return again.operation===result.operation&&again.text===result.text&&
        (again.availability??'available')===result.availability;
    });
    const proof={schema:'jh.role.check.v1',run:hash(row.request_ref).slice(0,20),replyEnd:result.replyRef.slice(-5),
      repeat,checks,scope:'storage_and_determinism'};
    try{console.info('JH_ROLE_CHECK_V1 '+JSON.stringify(proof));}catch{}
    // Emit only a closed vocabulary of actions. Never log inputs, choices or user text.
    const daily={schema:'jh.daily.v1',run:proof.run,replyEnd:proof.replyEnd,repeat,actions:[]};
    const advice={};
    const mark=(role,code,status='done')=>daily.actions.push({role,code,status});
    const input=payload.input;
    const ready=result.availability==='available';
    const held=checks.some(c=>c.status==='hold');
    mark('R3','client_bound_read_only',held?'hold':'done');
    if(!held){
      mark('R6','distinct_peer_result',ready?'done':'hold');
      mark('R8','calculation_readback');
      if(args.purpose.includes('JH_AFTER=')){
        const id=args.purpose.match(/(?:^| )JH_AFTER=([0-9a-f-]{36}) JH_TRACE_V2$/)?.[1];
        let linked=false;
        if(id&&id!==row.request_ref){
          try{
            const prev=byRef.get(owner,id);
            if(prev&&prev.requester===row.requester&&prev.client_hash===row.client_hash&&prev.issued_at<=row.issued_at&&prev.issued_at>clock()-maximumAge){
              const prior=JSON.parse(prev.result);
              linked=prior?.requestRef===id&&prior.origin==='native'&&prior.availability==='available'&&prior.status==='returned_to_model';
            }
          }catch{}
        }
        mark('R9','prior_step_readback',linked?'done':'hold');
        if(linked)advice.previousRun=hash(id).slice(0,20);
      }
      if(repeat){
        mark('R4','prior_receipt_read');
        mark('R9','resume_same_request');
        mark('R11','deduplicated_retry');
      }
      if(checks.some(c=>c.status==='recovered'))mark('R11','transient_read_recovered');
      if(args.actor==='personal'){
        const state=resolveSuppliedPreferenceState(input);
        const known=['set','withdrawn'].includes(state.effective.kind);
        mark('R4','resolve_supplied_records',known?'done':'hold');
        mark('R5','apply_scoped_preference',state.effective.kind==='set'?'done':'hold');
        if(known)advice.preference=state.effective.detail;
      }
      if(args.actor==='suggestion'){
        const {route,workRecords}=input;
        const tasks=new Set(workRecords.filter(r=>r.source==='field'&&r.returned===true&&
          r.from===route.from&&r.to===route.to&&r.context===route.context).map(r=>r.task));
        advice.review=tasks.size>=2?'review_repeated_route':'insufficient_repeats';
        mark('R15','review_repeated_collaboration',tasks.size>=2?'done':'hold');
      }
      if(args.actor==='shopping'){
        const total=BigInt(input.dailyUse)*BigInt(input.horizonDays),size=BigInt(input.packSize);
        const gap=total>BigInt(input.stock)?total-BigInt(input.stock):0n;
        const packs=(gap+size-1n)/size;
        const reported=result.text.match(/ ([0-9,]+)묶음입니다\.$/)?.[1]?.replaceAll(',','');
        const valid=String(packs)===reported&&packs*size>=gap&&(packs===0n||(packs-1n)*size<gap);
        mark('R10','pack_boundary',valid?'done':'hold');
        if(valid){
          advice.plan={total:Number(total),shortage:Number(gap),packs:Number(packs),remaining:Number(BigInt(input.stock)+packs*size-total)};
          mark('R7','stock_coverage_plan');
          advice.summary=String(packs)+'묶음 준비 시 기간 종료 후 잔여 수량 '+advice.plan.remaining;
        }
      }
      if(args.actor==='billing'){
        const a=input.baselineCosts-input.baselineRefunds,b=input.alternativeCosts-input.alternativeRefunds;
        const delta=BigInt(input.baselineCosts)+BigInt(input.alternativeRefunds)-BigInt(input.alternativeCosts)-BigInt(input.baselineRefunds);
        const valid=BigInt(a-b)===delta&&result.text.includes('현재 '+a.toLocaleString('ko-KR')+'원, 대안 '+b.toLocaleString('ko-KR')+'원');
        mark('R10','refund_crosscheck',valid?'done':'hold');
        if(valid){
          advice.choice=a===b?'tie':a<b?'baseline':'alternative';
          advice.summary='동일 조건 기준 '+(a===b?'순지출 동일':(a<b?'기존':'대안')+' 선택 시 '+Math.abs(a-b).toLocaleString('ko-KR')+'원 절감');
          mark('R13','net_cost_choice');
        }
      }
      if(args.actor==='pricing'&&input.offers.length>1){
        const ranked=[...input.offers].sort((a,b)=>Number(BigInt(a.price)*BigInt(b.quantity)-BigInt(b.price)*BigInt(a.quantity)));
        const best=ranked[0];
        advice.lowest=ranked.filter(o=>BigInt(o.price)*BigInt(best.quantity)===BigInt(best.price)*BigInt(o.quantity)).map(o=>o.name.trim());
        mark('R12','rank_supplied_offers');
        mark('R13','include_all_ties');
      }
      if(advice.summary)mark('R14','one_line_summary');
    }
    try{console.info('JH_DAILY_V1 '+JSON.stringify(daily));}catch{}
    if(daily.actions.some(a=>a.role==='R10'&&a.status==='hold'))return failure('독립 계산과 회신이 달라 확정을 보류합니다.');
    if(checks.some(c=>c.status==='hold'))return failure('저장된 요청이나 계산 결과가 일치하지 않아 확인을 보류했습니다.');
    const response=read(row);
    response.structuredContent.roleChecks=proof;
    response.structuredContent.daily={...daily,advice};
    return response;
  }
  function ask(args,claims){
    if(!roleCatalog.has(args.requester)||!roleCatalog.has(args.actor)||args.actor===args.requester)return invalid();
    let payload;
    try{payload=inlinePayload(args);}catch{return invalid();}
    const at=clock();
    for(const [id,v] of pendingTrace)if(v.until<=at)pendingTrace.delete(id);
    const stages=(allRoles||(args.requester==='preparation'&&args.actor==='statistics'&&payload.input===undefined))&&
      !/JH_NO_TRACE|기록\s*금지|추적\s*금지/.test(args.purpose+' '+payload.question)
      ?[observe('T5','ask_received'),observe('T1','role_pair_validated')]:null;
    expire.run(at-maximumAge);
    const fingerprint=hash(JSON.stringify(canonical([args.actor,args.requester,args.question,args.purpose,payload.input??null,clientScope(claims)])));
    const retryHash=hash(args.retryKey??randomUUID());
    const existing=byKey.get(owner,retryHash);
    if(existing)return existing.fingerprint===fingerprint?checked(existing,args,payload,claims,stages,true):invalid();
    if(legacy.get(owner,retryHash))return invalid();
    if(size.get(owner).count>=maxRows)return busy();
    stages?.push(observe('T4','retry_index_miss'));
    const ref=randomUUID();
    let result=null;
    if(args.actor==="preparation"&&payload.input===undefined){
      const answer=shortage(payload.question);
      if(answer)result=JSON.stringify(finalResult(ref,args.actor,args.requester,{origin:"native",basis:"server_calculation",...answer}));
    }
    if(payload.input!==undefined){
      let answer;
      try{answer=calculate(args.actor,payload.input);}catch{return invalid();}
      result=JSON.stringify(finalResult(ref,args.actor,args.requester,{origin:'native',basis:'server_calculation',...answer}));
    }
    const trial=args.purpose==='JH67 합성 동일방 검증'?hash(args.question):null;
    const fresh=insert.run(owner,retryHash,ref,fingerprint,args.actor,args.requester,at,result,trial,clientScope(claims),Number(requestsReceipt(payload.question))).changes;
    const row=byKey.get(owner,retryHash);
    if(row.fingerprint!==fingerprint)return invalid();
    if(fresh)trace(row);
    if(fresh&&stages&&row.result&&row.request_ref===ref&&row.result===result){
      const stored=JSON.parse(result);
      stages.push(observe('T3','server_calculation_returned'),observe('T6','stored_reply_readback_matched'));
      const validated=checked(row,args,payload,claims,stages,false);
      if(validated.isError)return validated;
      const receipt=publish(row,'native',stages,stored.replyRef);
      if(args.purpose.endsWith(' JH_TRACE_V2')){
        const out=validated;
        out.structuredContent.peerTrace=receipt;
        return out;
      }
    }
    if(fresh&&stages&&!row.result&&row.request_ref===ref){
      stages.push(observe('T3','handoff_registered'));
      pendingTrace.set(ref,{until:at+maximumAge,stages,attach:
        (args.requester==='preparation'&&args.actor==='statistics')||args.purpose.endsWith(' JH_TRACE_V2')});
      publish(row,'ask',stages);
    }
    return read(row);
  }
  function accept(args,claims){
    const at=clock();
    expire.run(at-maximumAge);
    const row=byRef.get(owner,args.requestRef);
    if(!row||row.client_hash!==clientScope(claims)||args.actor!==row.actor||args.requester!==row.requester||
        typeof args.returnToken!=='string'||!/^[a-f0-9]{64}$/.test(args.returnToken)||
        !timingSafeEqual(Buffer.from(args.returnToken,'hex'),Buffer.from(token(row),'hex')))return invalid();
    const pending=pendingTrace.get(row.request_ref);
    const stages=pending&&pending.until>at&&!row.result
      ?[...pending.stages,{axis:'T5',code:'return_received',at},observe('T2','scope_and_token_matched')]:null;
    const {basis,text,sourceRef}=args;
    if(!storedBases.has(basis)||!safeText(text,512)||
        (sourceRef!==undefined&&!safeText(sourceRef,192))||
        (basis==='authorized_tool_result'&&!sourceRef)||
        (roleCatalog.get(row.actor).capability&&!['authorized_tool_result','unavailable'].includes(basis)))return invalid();
    const reply={origin:'host_composed',basis,text,...(sourceRef?{sourceRef}:{})};
    if(row.result){
      const old=JSON.parse(row.result);
      if(old.origin!==reply.origin||old.basis!==basis||old.text!==text||old.sourceRef!==sourceRef)return invalid();
    }else{
      const result=JSON.stringify(finalResult(row.request_ref,row.actor,row.requester,reply));
      const saved=finish.run(result,owner,row.request_ref);
      const current=byRef.get(owner,row.request_ref);
      if(saved.changes){
        trace(current);
        pendingTrace.delete(row.request_ref);
        if(stages&&current.result===result){
          const stored=JSON.parse(current.result);
          stages.push(observe('T3',basis==='unavailable'?'unavailable_recorded':'host_reply_recorded'),
            observe('T6','stored_reply_readback_matched'));
          const out=read(current);
          const receipt=publish(current,'return',stages,stored.replyRef);
          if(pending.attach)out.structuredContent.peerTrace=receipt;
          return out;
        }
      }
      else if(!current||current.result===null)return invalid();
      else {
        const winner=JSON.parse(current.result);
        if(winner.origin!==reply.origin||winner.basis!==basis||winner.text!==text||winner.sourceRef!==sourceRef)return invalid();
      }
    }
    return read(byRef.get(owner,row.request_ref));
  }
  return {ask,accept,hasRetry:retry=>Boolean(retry&&byKey.get(owner,hash(retry))?.issued_at>clock()-maximumAge)};
}
