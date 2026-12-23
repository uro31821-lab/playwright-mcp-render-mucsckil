import {test} from 'node:test'
import {assistants297,createWork297,parseWork297} from './navigation297.mjs'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {wrapNavigation288} from './navigation288.mjs'
import {roles296,plan296} from './navigation296.mjs'
import {createIndependent298} from './navigation298.mjs'

const pkg='org.example.reader',objective='여러 화면에서 목차를 확인해 줘',need={source:'right_app',pkg,objective}
let seq=0
function fixture(scenario='ok',assistant=Object.keys(roles296)[0],pkg="org.example.reader"){
 const cmd=(++seq).toString(16).padStart(32,"c");let workRef,reads=0
 const workId=(++seq).toString(16).padStart(32,'0'),step=1
 const {plan:p,tagged}=parseWork297({assistant,workId,step,pkg,objective,window:7},cmd)
 const sha=x=>createHash('sha256').update(x).digest('hex')
 const chat=createIndependent298({pause:async()=>{},limit:1,clock:()=>t}),bind=createWork297(),handlers={},counts={starts:0,advance:0,requests:0,hints:0}
 let started=false,t=0
 const reg=(n,h)=>{const name='life_android_'+n;handlers[n]=chat(name,bind(name,wrapNavigation288(name,async a=>({content:[{type:'text',text:JSON.stringify(h(a))}]}))))}
 reg('snapshot',()=>({splitScreen:{verified:scenario!=='pair',layout:'LEFT_RIGHT',chatPackage:'com.openai.chatgpt',workPackage:pkg,workWindowId:7}}))
 reg('screen_consent_request',a=>{counts.requests++;started=true;return {ok:true,code:'VOICE_LAUNCH_REQUESTED'}})
 reg('secure_status',a=>{
   const proof=createHash('sha256').update('JH277/BIND/v1|'+cmd+'|'+p.task_digest).digest('hex')
   const r={id:1001,app:pkg,window:7,route284:p.mode,ended:true,phase:'VERIFIED',goalVerified:true,stopStage:'VERIFIED',goal:'ROUTE274',liveActions:1,liveStop:'',resultWindow:7,readSource:'LIVE_TREE',proof:'LIVE_'+p.kind,evidence293:'1',excerpts294:'목차 제1장',observed:'목차',assistTicket:0,conflicts296:0,verdict296:'VERIFIED'}
   const busy=started&&scenario.startsWith('hint')&&++reads<=2
   if(busy)Object.assign(r,{ended:false,phase:'STARTED',continuity295:'AI_AND_GPT',assistTicket:1,sceneChanges:scenario==='hint-moved'?reads:1,liveFailure:'NO_CHANGE'})
   if(scenario==='conflict')r.conflicts296=1
   if(scenario==='different')r.observed='다른 항목'
   if(scenario==='missing')delete r.verdict296
   if(scenario==='failed')Object.assign(r,{goalVerified:false,phase:'NO_CLICK',stopStage:'LIVE_STOP',liveStop:'ROUTES_EXHAUSTED',verdict296:'FAILED'})
   if(scenario==='other')r.window=8
   return {appVersionCode:298,secureActive:true,embeddedVoiceStatus:{workRef297:scenario==='ref'?'x':workRef,workReceipt297:sha('JH297/RETURN/v1|'+cmd+'|'+workRef+'|'+p.task_digest+'|'+(scenario==='stale'?1000:1001)),stage:'READY',sessionActive:busy,directCommandSource:'START_ONLY',directCommandMatched:true,directCommandProof:proof,directTaskDigest:p.task_digest,navProtocol:'NAV267',navRoute:'JOYRIDE_VIDEO',micRequested:false,directProtocol:'ROUTE274',directStage:started?'VERIFIED':'STAGED',promptCooldownMs:0,voicePromptRunDigest:'ok',navReceipt:started?(scenario==='pending'&&++reads===1?{...r,ended:false,phase:'PENDING'}:r):null}}
 }
)
 reg('split_screen_assistant',a=>{if(a.goal.startsWith('JH274[ASSIST289|')){
  assert.equal(a.goal,'JH274[ASSIST289|'+p.task_digest+'|1001|1|LIST]');counts.hints++;return {ok:true,code:'ADVICE_ACCEPTED'}
 }counts.starts++;workRef=a.goal.split('|')[1];assert.equal(a.goal.split('|').slice(2).join('|'),tagged.split('|').slice(2).join('|'));return {ok:true,routeTaskDigest:p.task_digest}})
 const call=async(mode='START',goal=assistant+' | '+objective,command_id=cmd)=>JSON.parse((await handlers.split_screen_assistant({mode,goal,command_id})).content[0].text)
 return {call,cmd,counts,delay:()=>{t+=22000}}
}
test('41 standalone command contexts, automatic receipt routing without client callbacks',async()=>{
 for(const name of Object.keys(roles296)){
  const f=fixture('ok',name),x=await f.call()
  assert.equal(x.code,'RETURN_TO_ASSISTANT',JSON.stringify(x))
  assert.equal(x.command_id,f.cmd);assert.equal(x.assistant,name)
  assert.equal(x.facts['목차'].rows[0].excerpt,'목차 제1장')
  assert.equal((await f.call()).code,'COMMAND_ALREADY_USED')
  assert.equal(f.counts.starts,1);assert.equal(f.counts.requests,1)
 }
})
test('independent conversations reject each other’s tickets, duplicate and replay',async()=>{
 const a=fixture('pending','통비서'),b=fixture('pending','깃비서')
 const x=await a.call(),y=await b.call()
 assert.equal(x.code,'PENDING');assert.equal(y.code,'PENDING')
 assert.equal((await b.call('STATUS',x.nextGoal)).ok,false)
 assert.equal((await b.call('STATUS',y.nextGoal)).assistant,'깃비서')
 assert.equal((await a.call('STATUS',x.nextGoal)).assistant,'통비서')
 assert.equal((await a.call('STATUS',x.nextGoal)).ok,false)
 assert.equal(a.counts.starts+b.counts.starts,2)
})
test('no cross-app or unverified return',async()=>{
 for(const s of ['pair','different','conflict','missing','failed','other','ref','stale'])assert.equal((await fixture(s).call()).ok,false,s)
})
test('reject unknown role, write, credential and malformed command',async()=>{
 const f=fixture()
 for(const g of ['없는비서 | 목차 확인해 줘','책비서 | 전송해 줘','책비서 | 비밀번호 확인해 줘'])assert.equal((await fixture().call('START',g)).ok,false)
 assert.equal((await f.call('START','책비서 | 목차 확인해 줘','')).ok,false)
 assert.equal(f.counts.starts,0)
})
test('independent guidance in real entry points never initiates phone access by itself',async()=>{
 const bind=createIndependent298()
 for(const name of ['life_android_workflow_link','life_route','life_general_work_plan','life_general_work_check','life_status']){
 const raw={content:[{type:'text',text:'{"ok":true,"plan":123}'}]}
 const h=bind(name,()=>raw),x=JSON.parse((await h({mode:'BEGIN_COMMAND'})).content[0].text)
 assert.equal(x.independent298.roles.length,41);assert.equal(x.plan,123)
 if(name==='life_android_workflow_link')assert.equal(await h({mode:'STATUS'}),raw)
 }
})
test('hint on unchanged frame only, no second launch, same parent',async()=>{
 for(const kind of ['hint','hint-moved','hint-late']){
  const f=fixture(kind),x=await f.call()
  assert.equal(x.code,'PENDING');assert.deepEqual(x.review.choices,['LIST','REASSESS'])
  assert.equal((await f.call('START',x.nextGoal+' BACK')).ok,false)
  if(kind==='hint-late')f.delay()
  const y=await f.call('START',x.nextGoal+' LIST')
  assert.equal(y.guidance,kind==='hint'?'ACCEPTED':'DISCARDED')
  assert.equal(f.counts.hints,kind==='hint'?1:0)
  assert.equal(f.counts.requests,1);assert.equal(f.counts.starts,1)
  assert.equal((await f.call('START',x.nextGoal+' LIST')).ok,false)
  const z=y.code==='PENDING'?await f.call('STATUS',y.nextGoal):y
  assert.equal(z.code,'RETURN_TO_ASSISTANT')
 }
})

import {combine,suggest} from './series299.mjs'
test('41 individual assistant requests generate scoped plans only',()=>{
 for(const name of Object.keys(roles296)){
  const p=suggest(name+' 설정에서 One UI 버전 확인해 줘; 시계에서 서울 항목 확인해 줘')
  assert.equal(p.assistant,name);assert.equal(p.executed,false);assert.ok(p.goal.includes('시계 :: 서울'))
  assert.equal(suggest(name+' 설정에서 이미 확인한 정보 알려줘'),undefined)
 }
})
test('two independent MCP registrations resume in another app and keep same-field evidence separate',async()=>{
 const name='책비서',a=fixture('ok',name),b=fixture('ok',name,'org.example.second'),bad=fixture('ok',name)
 const x=await a.call('START',name+' | org.example.reader :: '+objective+' ; org.example.second :: '+objective)
 assert.equal(x.code,'NEXT_APPROVED_APP',JSON.stringify(x))
 assert.equal(x.complete,false)
 assert.equal((await a.call('START',x.nextGoal)).ok,false)
 assert.equal((await bad.call('START',x.nextGoal)).code,'MANUAL_PAIR_REQUIRED')
 assert.equal(bad.counts.starts,0)
 assert.equal((await b.call('START',x.nextGoal.replace('책비서','딴비서'))).ok,false)
 const c=fixture('ok',name,'org.example.second')
 const y=await c.call('START',x.nextGoal)
 assert.equal(y.code,'RETURN_TO_ASSISTANT',JSON.stringify(y))
 assert.deepEqual(combine([x,y]).map(z=>z.app),['org.example.reader','org.example.second'])
 assert.throws(()=>combine([y]))
 assert.throws(()=>combine([{...x,evidence:[]},y]))
 assert.equal((await fixture('ok',name,'org.example.second').call('START',x.nextGoal)).ok,false)
 assert.equal(c.counts.starts,1)
})
test('expiry and tampered series fail before approval',async()=>{
 const a=fixture(),b=fixture()
 const x=await a.call('START',Object.keys(roles296)[0]+' | org.example.reader :: '+objective+' ; org.example.second :: '+objective)
 for(let i=0;i<45;i++)b.delay()
 assert.equal((await b.call('START',x.nextGoal)).ok,false);assert.equal(b.counts.requests,0)
})
