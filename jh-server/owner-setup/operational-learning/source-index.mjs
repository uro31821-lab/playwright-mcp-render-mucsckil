// Read the authenticated controller's existing durable ledger. Do not copy payloads
// into a parallel store, execute tools or treat tool observations as attestation.
import {createHash} from 'node:crypto';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const groups=['01','02','03','04','05','06','07','08','09','10','11'];
const families=[
 ['04',/^life_learning_(?:context|review)$/],
 ['07',/^jh_station_(?:web_status|worker_status|original_web_receipt|checkout_status)$/],
 ['08',/^(?:jh_a2ui_(?:device|choice)_resolve|life_android_action_approval_status|life_android_pending_approval_receipt_status)$/],
 ['02',/^jh_(?:ask|return)_peer$/],
];
const digest=/^sha256:[a-f0-9]{64}$/;
export function observedRef(tool,refs){
 const group=families.find(([,pattern])=>pattern.test(tool))?.[0];
 if(!group||refs.length!==1||!digest.test(refs[0]))return null;
 return ['source:runtime-'+group,refs[0]];
}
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
