import test from 'node:test'
import assert from 'node:assert/strict'
import {wrapNavigation288 as wrap} from './navigation288.mjs'
const key='c'.repeat(32),task_digest='4a48323637274a'+'b'.repeat(50)
test('only bounded voice rescue',async()=>{
 const h=wrap('life_android_split_screen_assistant',a=>a.goal)
 const ask=k=>h({command_id:key,mode:'START',goal:'JH295 VOICE '+k})
 assert.equal(await ask(key),'JH274[VOICE295|'+key+']')
 for(const x of ['','com.other.app',key+'|x',key+'\n'])assert.notEqual(typeof await ask(x),'string')
})
test('295 hands off when the user or AI moves',async()=>{
 const navReceipt={id:1,ended:false,phase:'STARTED',assistTicket:1,route284:'GOAL294',continuity295:'AI_AND_GPT'}
 const v={navReceipt,directTaskDigest:task_digest,directCommandMatched:true,sessionActive:true}
 const h=wrap('life_android_secure_status',async()=>({content:[{type:'text',text:JSON.stringify({appVersionCode:295,secureActive:true,embeddedVoiceStatus:v})}]}))
 const run=async()=>JSON.parse((await h({task_digest})).content[0].text).embeddedVoiceStatus
 assert.match((await run()).conversation294.request,/Human/)
 navReceipt.continuity295='WAIT_WINDOW'
 assert.equal((await run()).conversation294,undefined)
 navReceipt.assistTicket=0
 assert.equal((await run()).conversation294,undefined)
})
