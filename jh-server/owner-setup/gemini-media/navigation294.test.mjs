import assert from 'node:assert/strict'
import test from 'node:test'
import {goal294,report294} from './navigation294.mjs'
import {wrapNavigation288} from './navigation288.mjs'
const pkg='com.android.chrome',window=7,objective='웹에서 링크를 따라가면서 영업시간과 오시는 길을 찾아서 보고해 줘'
const p=goal294({pkg,window,objective})
test('onscreen excerpts',()=>{
 assert.equal(p.goal,'JH274[com.android.chrome|GOAL294>7>S|웹|영업시간 + 오시는 길]')
 assert.equal(report294(p,'1,3','영업시간 오전 9시|오시는 길 정문').complete,true)
 for(const s of ['영업시간|오시는 길','영업시간 9시','영업시간 9시|오시는 길 https://example.org'])assert.equal(report294(p,'1,3',s),null)
 assert.throws(()=>goal294({pkg,window,objective,supervised:false}))
})
test('chat only status, no api and no stale signal',async()=>{
 const r={id:1,ended:false,phase:'STARTED',assistTicket:1,route284:p.mode}
 const v={directTaskDigest:p.task_digest,directCommandMatched:true,sessionActive:true,navReceipt:r}
 const h=wrapNavigation288('life_android_secure_status',async()=>({content:[{type:'text',text:JSON.stringify({appVersionCode:294,secureActive:true,embeddedVoiceStatus:v})}]}))
 const run=async task_digest=>JSON.parse((await h({task_digest})).content[0].text).embeddedVoiceStatus
 assert.equal((await run('wrong')).conversation294,undefined)
 const x=await run(p.task_digest)
 assert.equal(x.review293,undefined);assert.equal(x.conversation294.ticket,1)
 r.ended=true;assert.equal((await run(p.task_digest)).conversation294,undefined)
})
test('one dispatch',async()=>{
 const calls=[],h=wrapNavigation288('life_android_split_screen_assistant',a=>calls.push(a))
 await h({mode:'STATUS',goal:p.request288})
 await h({mode:'START',goal:p.request288})
 assert.deepEqual(calls,[{mode:'START',goal:p.goal}])
})
