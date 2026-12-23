import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {direct311} from './navigation311.mjs'
import {createIndependent298} from './navigation298.mjs'
const spec='준비비서 | 크롬 :: 검색엔진 확인해 줘'
const bad={ok:false,phoneActionDispatched:false,code:'TARGET_NOT_ACTIONABLE'}
function rig(opts={}){
 const command_id=randomBytes(16).toString('hex'),prefix='JH311 '+command_id+' '
 const logs=[],screen={appVersionCode:311,splitScreen:{verified:true,layout:'LEFT_RIGHT',chatPackage:'com.openai.chatgpt',workPackage:'com.android.chrome',workWindowId:953}}
 let paired=false
 const ports={
  snapshot:async()=>paired?screen:{ok:false,code:'split_screen_changed_or_missing'},
  open:async a=>{logs.push(a);paired=true},
  raw:async a=>{logs.push(a);if(a.mode==='START')return {ok:true,contextId:'abc'}
   if(opts.change)screen.splitScreen.workWindowId++
   return opts.action||{ok:true,resultVerified:true}},
  fallback:async a=>{logs.push(a);return {ok:true,code:'PENDING',nextGoal:'JH298 '+'a'.repeat(32)}}}
 const call=async(goal=prefix+spec,mode='START',extra={})=>JSON.parse((await direct311({mode,goal,...extra},ports)).content[0].text)
 const click=x=>call(x.nextGoal,'FOLLOW_UP',{action:'CLICK',context_id:'abc'})
 return {call,click,logs,ports,screen,command_id,prefix}
}
test('311 direct first and same ID despite optional field loss',async()=>{
 const r=rig(),x=await r.call()
 assert.equal(x.code,'GPT_DIRECT')
 assert.equal((await r.click(x)).code,'GPT_VERIFIED')
 assert.equal(r.logs.length,3);assert.ok(r.logs.every(a=>a.command_id===r.command_id))
 assert.match(r.logs[2].request_id,/^[a-f0-9]{32}$/)
 assert.equal((await r.click(x)).code,'INVALID_CHAT_TICKET')
})
test('311 one reassessment then bounded help and status binding',async()=>{
 const r=rig({action:bad}),x=await r.click(await r.call())
 assert.equal(x.code,'REASSESS')
 const y=await r.click(x)
 assert.equal(y.code,'BLOCKED')
 assert.notEqual(r.logs[2].request_id,r.logs[3].request_id)
 const h=y.helpPrefix+spec
 assert.equal((await r.call(h)).nextGoal,'JH308 '+r.command_id+' JH298 '+'a'.repeat(32))
 assert.equal((await r.call(h)).code,'INVALID_CHAT_TICKET')
 assert.equal(r.logs.length,5)
})
test('311 popup after dispatched click is never replayed',async()=>{
 const r=rig({change:true,action:{...bad,phoneActionDispatched:true}})
 assert.equal((await r.click(await r.call())).code,'WINDOW_CHANGED')
 assert.equal(r.logs.length,3)
})
test('311 conflicting or missing ID denied',async()=>{
 const r=rig()
 assert.equal((await r.call(undefined,'START',{command_id:'f'.repeat(32)})).code,'CHAT_ARGUMENT_CONFLICT')
 assert.equal((await r.call('JH311 '+spec)).code,'INVALID_CHAT_COMMAND')
 assert.equal(r.logs.length,0)
})
test('311 foreign window and uncertain execution no fallback',async()=>{
 const r=rig();r.screen.splitScreen.workPackage='other'
 assert.equal((await r.call()).code,'PAIR_UNCONFIRMED')
 const q=rig({action:{ok:false}})
 assert.equal((await q.click(await q.call())).code,'OBSERVE_ONLY')
})
test('311 direct registration envelope across transport',async()=>{
 const r=rig(),wrap=createIndependent298()
 wrap('life_android_snapshot',r.ports.snapshot);wrap('life_android_open',r.ports.open)
 const h=wrap('life_android_split_screen_assistant',r.ports.raw)
 const x=JSON.parse((await h({mode:'START',goal:r.prefix+spec})).content[0].text)
 assert.equal(x.code,'GPT_DIRECT')
 assert.equal((await r.call()).code,'COMMAND_ALREADY_USED')
})
test('311 Android V2 target_not_clickable before dispatch',async()=>{
 const action={ok:false,feature:'JH_SPLIT_SCREEN_ASSISTANT_V2',code:'target_not_actionable',reason:'target_not_clickable',contextId:'abc',automaticReplay:false}
 const r=rig({action})
 assert.equal((await r.click(await r.call())).code,'REASSESS')
 const q=rig({action:{...action,contextId:'wrong'}})
 assert.equal((await q.click(await q.call())).code,'OBSERVE_ONLY')
})
test('311 native pairing from signed split_screen_required only',async()=>{
 const r=rig()
 r.screen.splitScreen.workPackage='com.android.settings'
 r.ports.snapshot=async()=>r.logs.length?r.screen:{ok:false,code:'split_screen_required'}
 const x=await r.call(r.prefix+'준비비서 | 설정 :: One UI 버전 확인해 줘')
 assert.equal(x.code,'GPT_DIRECT')
 assert.equal(r.logs[0].target,'JH311PAIR com.android.settings')
})
