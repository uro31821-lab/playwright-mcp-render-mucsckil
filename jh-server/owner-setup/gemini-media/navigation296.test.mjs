import assert from 'node:assert/strict'
import test from 'node:test'
import {createHash} from 'node:crypto'
import {wrapNavigation288} from './navigation288.mjs'
import {roles296,plan296,verdict296} from './navigation296.mjs'
const input={assistant:'딴비서',pkg:'org.example.reader',window:7,objective:'여러 화면에서 목차를 확인해 줘'}
const cmd='a'.repeat(32),p=plan296(input)
test('41 handoffs share one signed goal without extra permissions',async()=>{
 assert.equal(Object.keys(roles296).length,41)
 assert.equal(new Set(Object.values(roles296)).size,41)
 const calls=[],h=wrapNavigation288('life_android_split_screen_assistant',a=>calls.push(a))
 for(const assistant of Object.keys(roles296)){
  const q=plan296({...input,assistant})
  const r=JSON.parse((await h({mode:'STATUS',goal:q.request288})).content[0].text)
  assert.equal(r.assistant,assistant);assert.equal(r.task_digest,p.task_digest)
 }
 assert.equal(calls.length,0)
 await h({mode:'START',goal:p.request288,command_id:cmd})
 assert.deepEqual(calls,[{mode:'START',goal:p.goal,command_id:cmd}])
})
test('reject mixed or unrecognized scope',()=>{
 for(const x of [{assistant:'fake'},{assistant:'constructor'},{assistant:'JH 스테이션'},{window:-1},{text:'yes'},{objective:'비밀번호 확인해 줘'},{objective:'결제해 줘'}])assert.throws(()=>plan296({...input,...x}))
})
test('four supported native routes',()=>{
 for(const [pkg,objective] of [['com.android.settings','One UI 버전 확인해 줘'],['com.android.chrome','검색엔진 항목 확인해 줘'],['com.sec.android.app.sbrowser','홈페이지 설정값 확인해 줘'],['com.sec.android.app.clockpackage','서울 항목 확인해 줘']])assert.equal(plan296({...input,pkg,objective}).mode,'GOAL292')
})
test('classify original goal only with matching evidence',()=>{
 const r={id:50,window:7,app:p.pkg,goal:'ROUTE274',route284:p.mode,conflicts296:0,ended:false,verdict296:'VERIFIED',continuity295:'RESULT_READY',phase:'VERIFIED',stopStage:'VERIFIED',goalVerified:true,resultWindow:7,liveStop:'',readSource:'LIVE_TREE',proof:'LIVE_종합',liveActions:1,observed:'목차',evidence293:'1',excerpts294:'목차 1장'}
 const v={directCommandMatched:true,directCommandProof:createHash('sha256').update('JH277/BIND/v1|'+cmd+'|'+p.task_digest).digest('hex'),directTaskDigest:p.task_digest,sessionActive:true,navReceipt:r}
 const check=(x={},a={})=>verdict296(p,cmd,{...v,...a,navReceipt:{...r,...x}})
 assert.equal(check(),'VERIFIED')
 for(const x of [{conflicts296:1},{id:0},{window:2},{app:'com.other'},{observed:'본론'},{excerpts294:'목차'},{evidence293:'0'},{verdict296:'FAILED'}])assert.equal(check(x),'UNCONFIRMED')
 assert.equal(check({},{directCommandProof:'wrong'}),'UNCONFIRMED')
 assert.equal(check({ended:true,goalVerified:false,phase:'NO_CLICK',stopStage:'LIVE_STOP',verdict296:'FAILED',liveStop:'ROUTES_EXHAUSTED'},{sessionActive:false}),'FAILED')
})
test('never issue advice for a cleared obstruction',async()=>{
 const v={sessionActive:true,directCommandMatched:true,directTaskDigest:p.task_digest,navReceipt:{id:12,ended:false,phase:'STARTED',route284:p.mode,assistTicket:1,continuity295:'AI_AND_GPT'}}
 const h=wrapNavigation288('life_android_secure_status',async()=>({content:[{type:'text',text:JSON.stringify({appVersionCode:296,secureActive:true,embeddedVoiceStatus:v})}]}))
 const ask=async()=>JSON.parse((await h({task_digest:p.task_digest})).content[0].text).embeddedVoiceStatus
 assert.ok((await ask()).conversation294);v.navReceipt.continuity295='WAIT_WINDOW';assert.equal((await ask()).conversation294,undefined)
})
