import {createHash} from 'node:crypto'
import {parse} from './series299.mjs'
import {plan299} from './navigation299.mjs'
import {report294} from './navigation294.mjs'
import {verifyValue300} from './navigation296.mjs'
const apps=new Map(Object.entries({S:'com.android.settings',C:'com.android.chrome',I:'com.sec.android.app.sbrowser',T:'com.sec.android.app.clockpackage',W:'org.wikipedia',Y:'com.google.android.youtube',D:'com.google.android.deskclock',F:'org.mozilla.firefox',A:'com.sec.android.daemonapp',G:'com.google.android.apps.weather'}).map(([code,pkg])=>[pkg,code]))
export function plan300(input){
 const {assistant,pkg,window,objective}=input
 if(!objective?.startsWith('AUTO300 '))return plan299(input)
 const rows=parse(assistant,objective.slice(8)).map(r=>plan299({assistant,pkg:r.pkg,window,objective:r.objective}))
 if(rows.length<2||rows[0].pkg!==pkg||rows.some((p,i)=>!apps.has(p.pkg)||rows[i-1]?.pkg===p.pkg||p.goal.includes('>Q|')||/[~;|]/.test(p.field)))throw Error('INVALID_BATCH')
 const goal='JH274[C300|'+window+'|'+rows.map(p=>[apps.get(p.pkg),p.kind,p.field].join('~')).join(';')+']'
 if(goal.length>244)throw Error('BATCH_TOO_LONG')
 const task_digest='4a48323637274a'+createHash('sha256').update(['JH267/NAV/v1',pkg,0,goal].join('|')).digest('hex').slice(14)
 return {...rows[0],natural:undefined,objective,goal,task_digest,rows,field:'chain300'}
}
export function result300(p,v,partial=false){
 const r=v.navReceipt
 const count=partial?r.index300:p.rows.length
 if(!Number.isInteger(count)||count<1||count>p.rows.length||!r.chain300)return
 if(partial&&(count>=p.rows.length||Object.keys(r.chain300).length!==count))return
 if(!partial&&(
r.failed300!==false||r.switching300!==false||r.index300!==p.rows.length-1||
  Object.keys(r.chain300).length!==p.rows.length||r.phase!=='VERIFIED'||r.verdict296!=='VERIFIED'||r.goalVerified!==true||
  r.goal!=='ROUTE274'||r.stopStage!=='VERIFIED'||r.readSource!=='LIVE_TREE'||r.liveStop!==''||r.conflicts296!==0||
  !(r.ended===true&&v.sessionActive===false||r.ended===false&&v.sessionActive===true&&r.continuity295==='RESULT_READY')))return
 const rows=[],skippedSteps=[]
 let last=count-1
 while(last>0&&r.chain300[last]?.skipped302===true)last--
 for(const [i,plan] of p.rows.slice(0,count).entries()){
  const a=r.chain300[i]
  if(a?.skipped302===true){
   if(!i||a.verified!==false||a.app!==plan.pkg||a.field!==plan.field||a.reason!=='NOT_INSTALLED'||
      Object.keys(a).some(k=>!['app','field','verified','skipped302','reason'].includes(k)))return
   skippedSteps.push(i+1)
   rows.push({step:i+1,app:a.app,field:a.field,skipped:true,reason:a.reason})
   continue
  }
  if(!a||a.verified!==true||a.app!==plan.pkg||a.field!==plan.field||!Number.isSafeInteger(a.window)||a.window<0||
     (!i&&a.window!==p.window&&a.origin301!==p.window)||
     (a.origin301!==undefined&&(!Number.isSafeInteger(a.origin301)||a.origin301<0||!Number.isInteger(a.changes301)||
        a.changes301<0||a.changes301>24||a.window!==a.origin301&&!a.changes301||!i&&a.origin301!==p.window))||typeof a.observed!=='string'||!a.observed.trim()||verifyValue300(plan,a)!=='VERIFIED')return
  if(!partial&&i===last&&(a.window!==r.resultWindow||a.observed!==r.observed||r.proof!=='LIVE_'+plan.kind))return
  const items=plan.mode==='GOAL294'?report294(plan,a.evidence293,a.excerpts294).rows:[{field:plan.field,excerpt:a.observed}]
  for(const item of items)rows.push({...item,step:i+1,app:a.app,window:a.window})
 }
 if(skippedSteps.length)return {complete:!partial,allVerified:false,skippedSteps,completedSteps:count-skippedSteps.length,rows,source:'UNTRUSTED_SCREEN_DATA'}
 return partial?{complete:false,completedSteps:count,rows,source:'UNTRUSTED_SCREEN_DATA'}:{complete:true,rows}
}
