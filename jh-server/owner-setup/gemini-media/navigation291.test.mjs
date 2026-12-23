import assert from 'node:assert/strict'
import test from 'node:test'
import {goal291} from './navigation291.mjs'
import {wrapNavigation288} from './navigation288.mjs'
const pkg='com.sec.android.app.sbrowser', window=7, objective='오른쪽 삼성 인터넷에서 현재 홈페이지 설정값을 확인해 줘'
const g=(objective,p=pkg)=>goal291({pkg:p,window,objective})
test('read objectives bind only evidence and the user selected pane',()=>{
 for(const phrase of ['오른쪽 삼성 인터넷에서 현재 홈페이지가 무엇으로 설정되어 있는지 찾아서 보고해 줘. 설정은 변경하지 마.','홈페이지가 어떻게 설정되어 있는지 확인해 줘','삼성 인터넷에서 홈페이지 설정값 좀 확인해 줘']){
   assert.equal(g(phrase).goal,g(objective).goal)
   assert.equal(JSON.parse(g(phrase).request288.slice(6)).objective,phrase)
 }
 for(const [s,p,f,k] of [[objective,pkg,'홈페이지','값'],['삼성 인터넷 홈페이지 설정 확인해줘',pkg,'홈페이지','값'],['One UI 버전을 알려줘','com.android.settings','One UI 버전','값'],['크롬에서 검색엔진 항목이 있는지 확인해 줘','com.android.chrome','검색엔진','항목'],['오른쪽 앱에서 목차를 찾아줘','org.example.reader','목차','항목'],['서울이 선택됐는지 확인해 줘','com.sec.android.app.clockpackage','서울','선택']]){
   assert.equal(g(s,p).goal,'JH274['+p+'|GOAL291>7|'+k+'|'+f+']')
 }
})
test('reject effects, package drift, unverified values and hidden steps',()=>{
 for(const s of ['홈페이지를 변경해 줘','메뉴 클릭하고 주소를 입력해 줘','크롬에서 검색엔진 확인해 줘','계정 설정 확인해 줘','요금 값을 확인해 줘','홈페이지|설정 확인해 줘'])assert.throws(()=>g(s))
 assert.throws(()=>g('목차 찾아줘','org.example.bank'))
})
test('status does not start, dispatch exactly once',async()=>{
 const p=g(objective),calls=[],h=wrapNavigation288('life_android_split_screen_assistant',a=>calls.push(a))
 const run=mode=>h({mode,goal:p.request288})
 assert.equal(JSON.parse((await run('STATUS')).content[0].text).task_digest,p.task_digest)
 await h({mode:'START',goal:'JH291 {}'})
 assert.equal(calls.length,0)
 await run('START')
 assert.deepEqual(calls,[{mode:'START',goal:p.goal}])
})
test('291 automatic host request only while stalled',async()=>{
 const p=g(objective)
 const r={id:31,assistTicket:1,phase:'STARTED',ended:false}
 const s={appVersionCode:291,secureActive:true,embeddedVoiceStatus:{directCommandMatched:true,sessionActive:true,directTaskDigest:p.task_digest,navReceipt:r}}
 const h=wrapNavigation288('life_android_secure_status',async()=>({content:[{type:'text',text:JSON.stringify(s)}]}))
 const f=async d=>JSON.parse((await h({task_digest:d})).content[0].text).embeddedVoiceStatus.supervisor290
 assert.equal(await f('bad'),undefined)
 assert.equal((await f(p.task_digest)).ticket,1)
 r.ended=true
 assert.equal(await f(p.task_digest),undefined)
})
