import {observeStage} from './producer-events.mjs';
import {randomUUID} from 'node:crypto';
// Read-only technical disposition review. Only a bounded code and timestamp persist.
// Never infer a scheduled run, adoption or deployment from this endpoint.
const decision={duplicate:'skip',sufficient:'skip',evidence:'defer',license:'defer',security:'reject',trial:'defer'};
const id=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export function exploreReview(db,owner,args){
 if(args.actor!=='assistant_management'||args.requester!=='development'||args.workInput!==undefined||!args.question.startsWith('JH-Explore E6 '))return null;
 const [,mode,code]=/^JH-Explore E6 (review|lookup) ([a-z0-9-]+)$/.exec(args.question)??[];
 const invalid=()=>({isError:true,content:[{type:'text',text:'검토 코드 또는 기록을 확인할 수 없습니다.'}]});
 if(!mode||args.retryKey!==undefined||mode==='review'&&!Object.hasOwn(decision,code)||mode==='lookup'&&!id.test(code))return invalid();
 const now=Date.now(),start=now-30*86400000;
 db.exec('CREATE TABLE IF NOT EXISTS explore_review_v1(owner TEXT, invocation TEXT, at INTEGER, reason TEXT, PRIMARY KEY(owner,invocation))');
 let key=code;
 if(mode==='review'){
  key=randomUUID();
  db.prepare('DELETE FROM explore_review_v1 WHERE owner=? AND at<?').run(owner,start);
  if(db.prepare('SELECT count(*) n FROM explore_review_v1 WHERE owner=?').get(owner).n>=512)return invalid();
  db.prepare('INSERT INTO explore_review_v1 VALUES(?,?,?,?)').run(owner,key,now,code);
 }
 const r=db.prepare('SELECT at,reason FROM explore_review_v1 WHERE owner=? AND invocation=? AND at BETWEEN ? AND ?').get(owner,key,start,now);
 if(!r||!Object.hasOwn(decision,r.reason))return invalid();
 const receipt={module:'JH-Explore',stage:'E6',invocationId:key,at:new Date(r.at).toISOString(),decision:decision[r.reason],reason:r.reason,status:'completed'};
 if(mode==='review')observeStage(owner,'exploreReview',[key],[r.at,receipt.decision,r.reason]);
 const text='E6 '+receipt.decision+' '+r.reason+' ['+key+']';
 return {content:[{type:'text',text}],structuredContent:{actor:args.actor,requester:args.requester,status:'returned_to_model',origin:'native',scope:'active_tool_call',operation:'explore_'+mode,basis:'server_source',availability:'available',requestRef:randomUUID(),replyRef:randomUUID(),receipt,text,finalDisplayVerified:false,peerWorkVerifiedExternally:false,originalQuestionVerified:false}};
}
