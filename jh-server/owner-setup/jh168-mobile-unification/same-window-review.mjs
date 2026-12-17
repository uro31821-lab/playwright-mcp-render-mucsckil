/** Offline evaluation of two verified device observations. Never authorizes input.
 * The caller must resolve both references from the original host, not chat text.
 * No raw label, coordinates, or application payload is returned.
 */
import {verifyStage61Receipt} from './stage61-right-pane-router.mjs';
const deny=reason=>({status:'HOLD',reason,automaticReplay:false,authorizesExecution:false});
const sameWindow=['workPackage','workWindowId','workDisplayId','workBounds','chatPackage','chatWindowId','chatDisplayId','chatBounds'];
const validRef=x=>typeof x==='string'&&/^item_[a-f0-9]{16}$/.test(x);
function contains(outer,inner){
 if(![outer,inner].every(b=>Array.isArray(b)&&b.length===4&&b.every(Number.isSafeInteger)&&b[0]<b[2]&&b[1]<b[3]))return false;
 return outer[0]<=inner[0]&&outer[1]<=inner[1]&&outer[2]>=inner[2]&&outer[3]>=inner[3];
}
export function reviewSameWindow({before,after,review,targetItemRef,now=Date.now()}={}){
 if(review?.stage61ClickReview!=='REVIEW_SAME_WINDOW_ONLY'||review.automaticReplay!==false||
  review.stage61RouterHost?.ok!==true||review.stage61RouterHost.stopped!==false||
  !['FAILED_NO_EFFECT','VERIFIED_UNSUPPORTED_NO_EFFECT'].includes(review.stage61RouterHost.recordedOutcome)||
  review.stage61NextProvider!=='ANDROID_COMPUTER_USE'||review.executed!==false||
  review.externalEffectVerified!==false||review.targetItemRef!==targetItemRef||
  !validRef(targetItemRef))return deny('NO_EFFECT_PROOF_REQUIRED');
 const left=before?.stage61Router,right=after?.stage61Router;
 if(![before,after].every(v=>v?.ok===true&&v.stage61Router?.outcome==='READ_ONLY_VERIFIED'&&
    verifyStage61Receipt(v.stage61Router,{action:'SNAPSHOT',provider:'ANDROID_WEB'}).ok&&
    Array.isArray(v.items)&&v.items.length<=256&&Number.isSafeInteger(v.capturedAt)&&
    Number.isSafeInteger(v.expiresAt)&&v.expiresAt>now&&v.capturedAt<=now&&now-v.capturedAt<30000))
  return deny('NEW_READ_REQUIRED');
 if(!Number.isSafeInteger(now)||!Number.isSafeInteger(review.completedAt)||
   !(before.capturedAt<review.completedAt&&review.completedAt<after.capturedAt)||
   left.unifiedReceiptDigest===right.unifiedReceiptDigest||
   !/^ssc_[a-f0-9]{32}$/.test(before.contextId)||before.contextId!==review.contextId||before.contextId!==after.contextId||
   !sameWindow.every(k=>left[k]!=null&&left[k]===right[k])||
   !/^[a-f0-9]{64}$/.test(before.documentDigest)||before.documentDigest!==after.documentDigest)
  return deny('WINDOW_OR_DOCUMENT_UNCONFIRMED');
 const unique=(v,id)=>{const rows=v.items.filter(r=>r?.itemRef===id);return rows.length===1?rows[0]:null};
 const target=unique(before,targetItemRef),fresh=unique(after,targetItemRef);
 const safe=n=>n?.visible===true&&n.enabled===true&&n.sensitive===false&&n.intent==='OPEN_HELP'&&
    typeof n.label==='string'&&n.label.trim().length>0;
 if(!safe(target)||!safe(fresh)||target.label!==fresh.label||!validRef(fresh.parentRef)||
  target.parentRef!==fresh.parentRef||fresh.parentRef===targetItemRef)return deny('TARGET_UNCONFIRMED');
 const old=unique(before,target.parentRef),parent=unique(after,fresh.parentRef);
 const work=right.workBounds.split(',').map(Number);
 if(![old,parent].every(p=>safe(p)&&p.clickable===true&&p.role==='button'&&p.label===fresh.label)||
   !contains(work,parent.bounds)||!contains(parent.bounds,fresh.bounds)||
   !contains(work,old.bounds)||!contains(old.bounds,target.bounds)||
   [before,after].some(v=>v.items.filter(n=>n?.parentRef===fresh.parentRef).length!==1))
  return deny('PARENT_UNCONFIRMED');
 return {status:'REVIEW_HELP_PARENT',candidate:parent.itemRef,automaticReplay:false,authorizesExecution:false};
}
