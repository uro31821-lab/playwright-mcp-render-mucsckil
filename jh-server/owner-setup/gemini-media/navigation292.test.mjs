import test from 'node:test'
import assert from 'node:assert/strict'
import {goal292,allowed292} from './navigation292.mjs'
import {wrapNavigation288} from './navigation288.mjs'
const settings='com.android.settings', chrome='com.android.chrome'
const g=(objective,pkg=settings,supervised=false)=>goal292({objective,pkg,window:7,supervised})
test('single goal, list, search and preference',()=>{
 assert.match(g('디스플레이와 배터리가 모두 있는지 확인해 줘').goal,/목록\|디스플레이 \+ 배터리/)
 assert.match(g('디스플레이, 배터리, 소리 항목을 확인해 줘').goal,/목록\|디스플레이 \+ 배터리 \+ 소리/)
 assert.match(g('디스플레이를 검색해 줘').goal,/L>Q\|항목\|디스플레이/)
 assert.match(g('크롬에서 현재 검색엔진이 뭔지 알려 줘',chrome).goal,/값\|검색엔진/)
 assert.match(g('화면 자동 꺼짐 시간을 확인해 줄래?').goal,/값\|화면 자동 꺼짐 시간/)
 assert.equal(allowed292('검색엔진','Google'),true)
 assert.equal(allowed292('검색엔진','https://example.org'),false)
 assert.equal(allowed292('배터리 잔량','87%'),true)
 assert.equal(allowed292('배터리 잔량','1234567'),false)
})
test('unapproved or mixed effects rejected',()=>{
 for(const t of ['비밀번호 검색해 줘','전송해 줘','홈페이지와 배터리 확인해 줘','서울과 서울 확인해 줘','비번과 계정 확인해 줘','삭제해 줘','송금 설정 확인해 줘','로그인하고 주문해 줘'])assert.throws(()=>g(t))
 assert.throws(()=>g('서울을 검색해 줘',chrome))
 assert.throws(()=>g('크롬에서 검색엔진을 확인해 줘'))
 assert.throws(()=>g('목차 확인해 줘','org.bank.pay'))
})
test('local review and supervisor modes differ, one dispatch only',async()=>{
 const p=g('배터리 잔량 알려 줘'),q=g('배터리 잔량 알려 줘',settings,true)
 assert.notEqual(p.task_digest,q.task_digest)
 const calls=[],h=wrapNavigation288('life_android_split_screen_assistant',a=>calls.push(a))
 await h({goal:p.request288,mode:'STATUS'})
 await h({goal:'JH292 {}',mode:'START'})
 await h({goal:p.request288,mode:'START'})
 assert.deepEqual(calls,[{mode:'START',goal:p.goal}])
})
test('292 automatic host request only while stalled',async()=>{
 const p=g('배터리 잔량 알려 줘',settings,true)
 const r={id:31,assistTicket:1,phase:'STARTED',ended:false}
 const s={appVersionCode:292,secureActive:true,embeddedVoiceStatus:{directCommandMatched:true,sessionActive:true,directTaskDigest:p.task_digest,navReceipt:r}}
 const h=wrapNavigation288('life_android_secure_status',async()=>({content:[{type:'text',text:JSON.stringify(s)}]}))
 const f=async d=>JSON.parse((await h({task_digest:d})).content[0].text).embeddedVoiceStatus.supervisor290
 assert.equal(await f('bad'),undefined)
 assert.equal((await f(p.task_digest)).ticket,1)
 r.ended=true
 assert.equal(await f(p.task_digest),undefined)
})
