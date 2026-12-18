import {openProducer} from './producer-events.mjs';
// Read the authenticated controller's existing durable ledger. Do not copy payloads
// into a parallel store, execute tools or treat tool observations as attestation.
const digest=/^sha256:[a-f0-9]{64}$/;
import {createHash} from 'node:crypto';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const groups=['01','02','03','04','05','06','07','08','09','10','11'];
const families=[
 ['04',/^life_learning_(?:context|review)$/],
 ['07',/^jh_station_(?:web_status|worker_status|original_web_receipt|checkout_status)$/],
 ['08',/^(?:jh_a2ui_(?:device|choice)_resolve|life_android_action_approval_status|life_android_pending_approval_receipt_status)$/],
 ['02',/^jh_(?:ask|return)_peer$/],
];
export function sourceIndex(state,query,now){
 if(query.domain!=='orchestration'||query.operation!=='jh_source_index_v1')return {};
 const end=Date.parse(now),start=end-30*86400000;
 const pairs=new Map();
 const map=Object.fromEntries(groups.map(k=>[k,{native:0,attestations:0,paired:0,activity:0,latest:null}]));
 let excluded=0;
 for(const e of Object.values(state.events)){
  if(e.source!=='host_verified')continue;
  const at=Date.parse(e.timestamp);
  if(!Number.isFinite(at)||at<start||at>end)continue;
  const refs=e.evidenceRefs??[];
  const host=e.engine==='jh-agent'&&e.taskId?.startsWith('host-task-');
  const native=e.engine==='jh-server'&&!host;
  const match=host&&/^jh_(a8|src)_(0[1-9]|1[01])(?:_[a-f0-9]{64})?$/.exec(e.operation);
  const group=match?match[2]:native&&families.find(([,pattern])=>pattern.test(e.operation.split('.')[0]))?.[0];
  if(!group)continue;
  if(e.outcome!=='observed'){excluded++;continue;}
  const category=native?'native':match[1]==='src'?'attestations':'activity';
  const item=map[group];
  item[category]++;
  if(category==='attestations'&&e.domain==='orchestration'&&/^jh_src_\d{2}_[a-f0-9]{64}$/.test(e.operation)){
   const matchSide=/^source:([ab])_([a-f0-9]{64})$/.exec(refs[0]);
   if(matchSide&&refs.length===2&&digest.test(refs[1])){
    const side=matchSide[1];
    item.sources??={a:0,b:0};
    item.sources[side]++;
    const key=e.operation+'-'+matchSide[2];
    if(!pairs.has(key))pairs.set(key,{group,a:new Set(),b:new Set()});
    pairs.get(key)[matchSide[1]].add(refs[1]);
   }
  }
  if(!item.latest||at>item.latest.at)item.latest={at,category,event:hash([e.eventId,e.attemptId,refs])};
 }
 // An observed pair is not acceptance. Always reopen current originals before deciding.
 for(const {group,a,b} of pairs.values())if(a.size===1&&b.size===1&&!a.has([...b][0]))map[group].paired++;
 const index={version:1,days:30,groups:map,excluded,revision:state.revision,
  source:'owner_store',grantsApproval:false,independentlyVerified:false};
 return JSON.stringify(index).length<=(query.max_chars??6000)?{sourceIndex:index}:{sourceIndexOmitted:true};
}

import {pendingSources} from './source-flow.mjs';
import path from 'node:path';
import {lstatSync,realpathSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {FileLearningStore} from '../operational-learning/store.mjs';

export function openSourceMonitor(config,db){
 if(process.env.JH_HOST_MEMORY_BRIDGE!=='EXPLICIT_OWNER_HOST_MEMORY_V1')return null;
 const owner=config.accountDigest;
 let closed=false;
 try{
  const parent=lstatSync(config.stateDir);
  if(realpathSync(config.stateDir)!==config.stateDir||!parent.isDirectory()||(parent.mode&0o077)||parent.uid!==process.getuid?.())return null;
  const store=new FileLearningStore({file:path.join(config.stateDir,'operational-learning-v1.json'),ownerScope:'jh-owner:'+owner});
  const count=db.prepare("SELECT (SELECT COUNT(*) FROM peer_requests WHERE owner=? AND received_at>=? AND reply IS NOT NULL)+(SELECT COUNT(*) FROM peer_role_work WHERE owner=? AND issued_at>=? AND result IS NOT NULL) AS n");
  // No startup scan, rollup writes, background timer or routine event sink.
  const security=openProducer(db,owner,undefined,{securityOnly:true});
  const unavailable=()=>({isError:true,content:[{type:'text',text:'운영 증거 원장을 현재 확인할 수 없습니다.'}]});
  return {
   close(){closed=true;security?.close();},
   async status(){
    if(closed)return unavailable();
    try{
     const state=await store.read();
     if(closed)return unavailable();
     const now=Date.now(),start=now-30*86400000;
     const {sourceIndex:view}=sourceIndex(state,{domain:'orchestration',operation:'jh_source_index_v1',max_chars:16000},new Date(now).toISOString());
     if(!view)return unavailable();
     const summary={...view,sampledAt:now,intervalMs:0,mode:'on_request',
      backgroundCollection:false,rollupWrites:false,stageCapture:'security_only',
      retainedPeerResults:count.get(owner,new Date(start).toISOString(),owner,start).n};
     try{summary.flow=pendingSources(state,now,db,owner);}catch{summary.flow={unavailable:true};}
     const text='운영 증거 자동 수집 중지. 요청 시에만 기존 기록을 조회합니다. 계정 보안 기록은 유지합니다.';
     return {content:[{type:'text',text}],structuredContent:{status:'returned_to_model',requester:'development',actor:'assistant_management',
      origin:'native',operation:'source_monitor',basis:'server_source',scope:'active_tool_call',requestRef:randomUUID(),replyRef:randomUUID(),
      availability:'available',text,summary,finalDisplayVerified:false,peerWorkVerifiedExternally:false,originalQuestionVerified:false}};
    }catch{return unavailable();}
   }
  };
 }catch{return null;}
}
