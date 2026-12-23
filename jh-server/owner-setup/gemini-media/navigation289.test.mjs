import test from 'node:test'
import assert from 'node:assert/strict'
import {wrapNavigation288,plan288} from './navigation288.mjs'
const goal={mode:'OPEN288',pkg:'org.example.reader',field:'목차'}
const digest=plan288(goal).task_digest
const help={mode:'ASSIST289',digest,id:1001,ticket:1,direction:'LIST'}
const req=(v,mode='STATUS')=>({mode,goal:'JH289 '+JSON.stringify(v),command_id:'bound'})
test('read-only planning, one suggestion, no arbitrary input', async()=>{
 const calls=[]
 const run=wrapNavigation288('life_android_split_screen_assistant',a=>calls.push(a))
 for(const v of [goal,help])assert.equal(JSON.parse((await run(req(v))).content[0].text).task_digest,digest)
 for(const v of [{ticket:0},{ticket:'2'},{id:-1},{digest:'bad'},{direction:'CLICK'},{text:'extra'}])
   assert.equal(JSON.parse((await run(req({...help,...v},'START'))).content[0].text).ok,false)
 assert.equal(calls.length,0)
 await run(req(help,'START'))
 await run(req(goal,'START'))
 assert.deepEqual(calls,[{mode:'START',goal:'JH274[ASSIST289|'+digest+'|1001|1|LIST]',command_id:'bound'},{mode:'START',goal:plan288(goal).goal,command_id:'bound'}])
})
test('legacy handlers and failure stay unchanged',async()=>{
 const handler=()=>({isError:true})
 assert.equal(wrapNavigation288('other',handler),handler)
 assert.deepEqual(await wrapNavigation288('life_status',handler)(),{isError:true})
})
