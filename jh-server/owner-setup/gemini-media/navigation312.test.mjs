import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {createIndependent298} from './navigation298.mjs'
const spec='준비비서 | 크롬 :: 검색엔진 확인해 줘'
function rig(){
 const id=randomBytes(16).toString('hex'),prefix='JH312 '+id+' ',events=[]
 const pair={verified:true,layout:'LEFT_RIGHT',chatPackage:'com.openai.chatgpt',chatWindowId:971,workPackage:'com.android.chrome',workWindowId:953,chatDisplayId:0,workDisplayId:0}
 const session={contextId:'same',workflowId:'workflow',state:'ACTIVE',statusReadbackVersion:1,packageName:pair.workPackage,items:[{label:'Google'}]}
 let misses=0
 async function run(mode,goal=prefix+spec,extra={}){
  const wrap=createIndependent298()
  wrap('life_android_snapshot',async()=>({appVersionCode:312,splitScreen:{...pair}}))
  const handle=wrap('life_android_split_screen_assistant',async a=>{
   assert.equal(a.command_id,id);events.push(a.mode)
   if(a.mode==='FOLLOW_UP'){
    if(extra.command==='missing')return {ok:false,code:'TARGET_NOT_FOUND',phoneActionDispatched:false}
    pair.workWindowId=975
    return {ok:false,code:'split_screen_changed_or_missing',phoneActionDispatched:true}
   }
   if(a.goal?.startsWith('JH297 ')){
    const input=JSON.parse(a.goal.slice(6))
    assert.equal(input.window,2147483643)
    assert.equal(input.pkg,pair.workPackage)
    misses++
    return {ok:false,code:'TEST_BOUNDARY'}
   }
   const result={ok:true,...session,layout:{...pair},windowId:pair.workWindowId}
   if(a.mode==='FINISH')return {...result,state:'COMPLETED',code:'completed',completionRoute:'LEFT_CHATGPT_TOOL_RESULT'}
   return result
  })
  return JSON.parse((await handle({mode,goal,...(mode==='START'?{}:{context_id:'same'}),...extra})).content[0].text)
 }
 return {run,pair,session,events,get misses(){return misses}}
}
test('312 popup then coordinate transition, one command, one context, one start and finish',async()=>{
 const r=rig(),x=await r.run('START')
 assert.equal(x.code,'GPT_DIRECT')
 let y=await r.run('FOLLOW_UP',x.nextGoal,{action:'CLICK'})
 assert.equal(y.code,'GPT_REFRESHED')
 r.pair.workWindowId=976
 y=await r.run('STATUS',y.nextGoal)
 assert.equal(y.screen.windowId,976)
 const z=await r.run('FINISH',y.nextGoal)
 assert.equal(z.state,'COMPLETED');assert.equal(z.contextId,'same')
 assert.deepEqual(r.events,['START','FOLLOW_UP','STATUS','STATUS','FINISH'])
})
for(const field of ['chatWindowId','workPackage','workDisplayId','chatDisplayId'])test('312 deny changed '+field,async()=>{
 const r=rig(),x=await r.run('START');r.pair[field]='other'
 assert.equal((await r.run('STATUS',x.nextGoal)).code,'SCOPE_CHANGED')
})
for(const field of ['contextId','workflowId','state','statusReadbackVersion'])test('312 deny stale '+field,async()=>{
 const r=rig(),x=await r.run('START');r.session[field]='stale';r.pair.workWindowId=976
 assert.equal((await r.run('FINISH',x.nextGoal)).code,'CONTEXT_UNCONFIRMED')
 assert.deepEqual(r.events,['START','STATUS'])
})
test('312 clean launcher only on verified block; one consumed ticket',async()=>{
 const r=rig();let x=await r.run('START')
 for(const code of ['REASSESS','BLOCKED']){
  x=await r.run('FOLLOW_UP',x.nextGoal,{action:'CLICK',command:'missing'})
  assert.equal(x.code,code);assert.equal(r.misses,0)
 }
 await r.run('START',x.helpPrefix+spec)
 assert.equal(r.misses,1)
 assert.equal((await r.run('START',x.helpPrefix+spec)).code,'INVALID_CHAT_TICKET')
})
