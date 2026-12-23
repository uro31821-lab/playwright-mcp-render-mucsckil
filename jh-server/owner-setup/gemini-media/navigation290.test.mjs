import test from 'node:test'
import assert from 'node:assert/strict'
import {wrapNavigation288} from './navigation288.mjs'
import {home290} from './navigation290.mjs'
const p=home290(7)
test('manual scope',async()=>{
 let calls=[]
 const f=wrapNavigation288('life_android_split_screen_assistant',a=>calls.push(a))
 for(const w of [-1,undefined,2.4,'7'])assert.throws(()=>home290(w))
 assert.notEqual(p.task_digest,home290(8).task_digest)
 await f({mode:'START',goal:'JH290 {}'})
 assert.equal(JSON.parse((await f({mode:'STATUS',goal:p.request288})).content[0].text).task_digest,p.task_digest)
 assert.equal(calls.length,0)
 await f({mode:'START',goal:p.request288})
 assert.equal(calls[0].goal,p.goal)
})
test('automatic host request only while stalled',async()=>{
 const r={id:31,assistTicket:1,phase:'STARTED',ended:false}
 const s={appVersionCode:290,secureActive:true,embeddedVoiceStatus:{directCommandMatched:true,sessionActive:true,directTaskDigest:p.task_digest,navReceipt:r}}
 const h=wrapNavigation288('life_android_secure_status',async()=>({content:[{type:'text',text:JSON.stringify(s)}]}))
 const f=async d=>JSON.parse((await h({task_digest:d})).content[0].text).embeddedVoiceStatus.supervisor290
 assert.equal(await f('bad'),undefined)
 assert.equal((await f(p.task_digest)).ticket,1)
 r.ended=true
 assert.equal(await f(p.task_digest),undefined)
})
