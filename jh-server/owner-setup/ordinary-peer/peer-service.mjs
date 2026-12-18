import {exploreReview} from './explore-review.mjs';
import {openSourceMonitor} from './source-index.mjs';
import {pickupIntent} from './preparation-quantity.mjs';
import {createHash,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {lstatSync,chmodSync,openSync,closeSync,constants} from 'node:fs';
import path from 'node:path';
import {Worker} from 'node:worker_threads';
import {readNoticeCatalog,selectNotice,noticeDigest,pickupText} from './notice-catalog.mjs';
import {requestsReceipt,withReceipt,trialReceiptSuffix} from './pickup-question.mjs';

import {asksRegistrationCount,registrationRecords,selectRegistration} from './registration-statistics.mjs';
import {openSyntheticPair,pairEvent} from './synthetic-pair.mjs';

import {roleCatalog} from './role-catalog.mjs';
import {openRoleNetwork} from './role-network.mjs';
const digest=value=>createHash('sha256').update(value).digest('hex');
const bounded=(x,n)=>typeof x==='string'&&x.trim().length>0&&Array.from(x).length<=n;
const replyError=message=>({isError:true,content:[{type:'text',text:message}]});

function receive(work,events){
  const file=work.actor==='statistics'?'./registration-statistics.mjs':'./preparation-receiver.mjs';
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL(file,import.meta.url),{workerData:work,env:{}});
    events?.push({axis:'T3',code:'server_worker_spawned',at:Date.now()});
    const timer=setTimeout(()=>{void worker.terminate();reject(Error('PEER_TIMEOUT'));},5000);
    worker.once('message',value=>{
      clearTimeout(timer);
      if(value?.requestRef!==work.requestRef||value.replyRef!==work.replyRef||!bounded(value.text,512))
        reject(Error('PEER_WRONG_REPLY'));
      else {
        events?.push({axis:'T3',code:'server_worker_reply_matched',at:Date.now()});
        resolve(value.text);
      }
    });
    worker.once('error',err=>{clearTimeout(timer);reject(err);});
    worker.once('exit',code=>{clearTimeout(timer);reject(Error('PEER_EXIT_'+code));});
  });
}

export function openPeerService({config,noticeJson,trialDigest=process.env.JH_PEER_PREPARATION_TRIAL_SHA256,
  statisticsJson=process.env.JH_PEER_STATISTICS_SOURCE_JSON??'[]',recordPilot=line=>console.info(line),
  recordTrial=line=>console.info(line)}){
  const stats=registrationRecords(statisticsJson);
  const catalog=readNoticeCatalog(noticeJson);
  const trialEnabled=trialDigest===catalog.trialCard;
  const filename=path.join(config.stateDir,'ordinary-peer.sqlite');
  const fd=openSync(filename,constants.O_RDWR|constants.O_CREAT|constants.O_NOFOLLOW,0o600);
  closeSync(fd);
  if(!lstatSync(filename).isFile())throw Error('PEER_DB_INVALID');
  chmodSync(filename,0o600);
  const db=new DatabaseSync(filename);
  db.exec(`PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS peer_requests (
      owner TEXT NOT NULL, retry_hash TEXT NOT NULL, request_ref TEXT PRIMARY KEY,
      actor TEXT NOT NULL, question TEXT NOT NULL, purpose TEXT NOT NULL,
      source_digest TEXT NOT NULL, reply_ref TEXT NOT NULL UNIQUE, reply TEXT,
      created_at TEXT NOT NULL, received_at TEXT, UNIQUE(owner,retry_hash))`);
  const pilot=openSyntheticPair(db,config.accountDigest,recordPilot);
  const pilotNotice={event:pairEvent,pickup:pilot.source.pickup};
  const pilotRegistration={event:pairEvent,teams:pilot.source.teams};
  const records=stats.some(row=>row.event===pairEvent)?stats:[...stats,pilotRegistration];
  if(trialEnabled)db.exec('CREATE TABLE IF NOT EXISTS peer_trial_receipts (owner TEXT NOT NULL, card_hash TEXT NOT NULL, reply_ref TEXT NOT NULL UNIQUE, emitted_at TEXT NOT NULL, PRIMARY KEY(owner,card_hash))');
  const markTrial=!trialEnabled?null:db.prepare('INSERT OR IGNORE INTO peer_trial_receipts VALUES(?,?,?,?)');
  function emitTrial(row,notice){
    if(!markTrial||!notice||row.reply!==pickupText(notice))return;
    const trialQuestion=notice.event+' 자료는 어디서 받아요?';
    const traced=row.question===trialQuestion+trialReceiptSuffix;
    if(!traced && row.question!==trialQuestion)return;
    const receiptKey=catalog.legacy && !traced?catalog.trialCard:digest(JSON.stringify([catalog.trialCard,row.request_ref]));
    const utc=new Date().toISOString();
    if(markTrial.run(config.accountDigest,receiptKey,row.reply_ref,utc).changes!==1)return;
    const receipt={requestRef:row.request_ref,replyRef:row.reply_ref,questionSha256:digest(row.question),
      answerSha256:digest(row.reply),utc};
    const marker=notice.status==='unavailable'?'JH_PREPARATION_TRIAL_UNAVAILABLE ':'JH_PREPARATION_TRIAL_RECEIPT ';
    try{recordTrial(marker+JSON.stringify(receipt));}catch{}
  }
  const byKey=db.prepare('SELECT * FROM peer_requests WHERE owner=? AND retry_hash=?');
  const pending=new Map();
  const network=openRoleNetwork(db,config.accountDigest,Date.now,undefined,true);
  const monitor=openSourceMonitor(config,db);
  function denied(){
    return {...replyError('준비비서에 연결하려면 이 앱을 다시 연결하고 등록된 소유자 계정으로 확인해 주세요.'),
      _meta:{'mcp/www_authenticate':['Bearer resource_metadata="'+config.serverOrigin+'/.well-known/oauth-protected-resource", error="insufficient_scope"']}};
  }
  function ownerOf(session){
    return session?.owner===config.accountDigest&&session?.aud===config.serverOrigin;
  }
  async function ask(args,session){
    const claims=session();
    if(!ownerOf(claims))return denied();
    if(!roleCatalog.has(args.actor)||(args.requester!==undefined&&(!roleCatalog.has(args.requester)||args.requester===args.actor))||
      !bounded(args.question,2200)||!bounded(args.purpose,240)||
      (args.retryKey!==undefined&&!(typeof args.retryKey==='string'&&/^[a-zA-Z0-9_-]{16,96}$/.test(args.retryKey))))return replyError('질문을 받을 동료와 질문 형식을 확인해 주세요.');
    if(monitor&&args.actor==="assistant_management"&&args.requester==="development"&&args.question==="운영 증거 수집 현황"&&args.retryKey===undefined&&args.workInput===undefined){
      return monitor.status();
    }
    if(monitor){ const review=exploreReview(db,config.accountDigest,args); if(review)return review; }
    const nativeSource=args.actor==='preparation'||args.actor==='statistics';
    if(!nativeSource)return network.ask(args,claims);
    if(args.workInput!==undefined)return replyError('이 요청의 지정 입력 또는 재시도 번호를 확인해 주세요.');
    const isStatistics=args.actor==='statistics';
    if(!isStatistics&&args.requester&&!pickupIntent(args.question)&&!pilot.pickupRequested(args.question)&&!selectNotice(args.question,catalog.notices)){
      const prior=args.retryKey&&byKey.get(config.accountDigest,digest(args.retryKey));
      if(!prior)return network.ask(args,claims);
    }
    if(isStatistics&&!asksRegistrationCount(args.question,records)){
      // Older releases stored every statistics request in the registration table. Preserve its original receipt.
      const legacy=args.retryKey&&byKey.get(config.accountDigest,digest(args.retryKey));
      if(!legacy)return network.ask(args,claims);
    }
    if(network.hasRetry(args.retryKey))return replyError('이 요청의 재시도 번호를 확인해 주세요.');
    const registration=isStatistics?selectRegistration(args.question,records):null;
    const pilotPickup=!isStatistics && !catalog.notices.some(row=>row.event===pairEvent) && pilot.pickupRequested(args.question);
    const notice=isStatistics?null:(pilotPickup?pilotNotice:selectNotice(args.question,catalog.notices));
    const isPilot=pilotPickup||registration===pilotRegistration;
    const source=isStatistics?digest(JSON.stringify(registration)):notice?noticeDigest(notice):catalog.sourceDigest;
    // Requests without an explicit caller retain their historical retry binding.
    const sourceDigest=args.requester?digest(JSON.stringify([source,args.requester])):source;
    const key=digest(args.retryKey??randomUUID()),owner=config.accountDigest;
    const observed=!/JH_NO_TRACE|기록\s*금지|추적\s*금지/.test(args.purpose);
    const acceptedAt=Date.now();
    const inserted=db.prepare('INSERT OR IGNORE INTO peer_requests VALUES(?,?,?,?,?,?,?,?,NULL,?,NULL)').run(
      owner,key,randomUUID(),args.actor,args.question,args.purpose,sourceDigest,randomUUID(),new Date().toISOString()).changes;
    const events=inserted&&observed?[
      {axis:'T2',code:'owner_checked',at:acceptedAt},{axis:'T1',code:'native_role_selected',at:acceptedAt},
      {axis:'T4',code:'fresh_request_inserted',at:Date.now()}]:null;
    let workerText;
    const original=byKey.get(owner,key);
    if(original.question!==args.question||original.actor!==args.actor||original.purpose!==args.purpose||original.source_digest!==sourceDigest)
      return replyError('이 재시도 번호에 다른 질문 또는 공지가 연결되어 있습니다.');
    if(original.reply===null){
      let work=pending.get(original.request_ref);
      if(!work){
        if(pending.size>=16)return replyError('동료 비서가 처리 중입니다. 잠시 후 다시 물어봐 주세요.');
        const material=isStatistics?{registration}:pilotPickup?{resolvedNotice:pilotNotice}:{notices:catalog.notices};
        work=receive({actor:args.actor,requestRef:original.request_ref,replyRef:original.reply_ref,question:original.question,...material},events)
          .then(text=>{workerText=text;return db.prepare('UPDATE peer_requests SET reply=?, received_at=? WHERE request_ref=? AND reply IS NULL').run(text,new Date().toISOString(),original.request_ref)})
          .finally(()=>pending.delete(original.request_ref));
        pending.set(original.request_ref,work);
      }
      try{await work;}catch{return replyError('동료 비서의 회신을 확보하지 못했습니다.');}
    }
    if(!ownerOf(session()))return denied();
    const stored=byKey.get(owner,key);
    if(!stored?.received_at||typeof stored.reply!=='string')return replyError('동료의 회신을 확인할 수 없습니다.');
    if(events&&stored.reply===workerText&&stored.request_ref===original.request_ref&&stored.reply_ref===original.reply_ref){
      events.push({axis:'T5',code:'worker_result_received',at:Date.now()},{axis:'T6',code:'stored_reply_readback_matched',at:Date.now()});
      const receipt={schema:'jh.peer.events.v1',source:'peer-service',phase:'native',run:digest(stored.request_ref).slice(0,20),
        requestEnd:stored.request_ref.slice(-5),replyEnd:stored.reply_ref.slice(-5),hostWorkerVerified:false,
        events:events.map((e,i)=>({...e,seq:i+1}))};
      try{console.info('JH_PEER_TRACE_V1 '+JSON.stringify(receipt));}catch{}
    }
    if(isPilot)pilot.record(stored,args.requester,digest);
    else if(!isStatistics)emitTrial(stored,notice);
    const available=isStatistics?!!registration:!!notice&&notice.status!=='unavailable'&&stored.reply===notice.pickup;
    const display=withReceipt(stored.reply,stored.reply_ref,available&&requestsReceipt(stored.question));
    return {content:[{type:'text',text:display}],structuredContent:{actor:stored.actor,...(args.requester?{requester:args.requester}:{}),text:stored.reply,
      availability:available?'available':'unavailable',
      requestRef:stored.request_ref,origin:'native',basis:isStatistics?'server_calculation':'server_source',
      operation:isStatistics?'confirmed_registration_total':'event_pickup',peerWorkVerifiedExternally:false,
      replyRef:stored.reply_ref,status:'returned_to_model',scope:'active_tool_call',
      originalQuestionVerified:false,finalDisplayVerified:false}};
  }
  function accept(args,session){
    const claims=session();
    return ownerOf(claims)?network.accept(args,claims):denied();
  }
  return {ask,accept,close:()=>{monitor?.close();db.close()}};
}

// Observe a successful scoped projection at the peer host's output boundary.
// The upstream memory implementation and the supplied content stay untouched.
export function observeRecall439(result, record=line=>console.info(line)){
  if(result?.schema!=='jh.host-memory-context.v1'||result.ok!==true||result.readOnly!==true||
    result.scope?.domain!=='orchestration'||result.scope?.operation!=='assistant.handoff'||
    !Array.isArray(result.episodes)||!Array.isArray(result.lessons))return result;
  const readTrace={schema:'jh.recall.v1',source:'life_learning_host_context',axis:'T4',readId:randomUUID(),
    at:Date.now(),returnedEpisodes:result.episodes.length,returnedLessons:result.lessons.length,
    nativeDotMemoryVerified:false};
  try{record('JH_RECALL_V1 '+JSON.stringify(readTrace));}catch{}
  return {...result,readTrace};
}
