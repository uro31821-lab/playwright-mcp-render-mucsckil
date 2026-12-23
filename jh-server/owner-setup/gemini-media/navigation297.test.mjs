import {test} from 'node:test'
import {assistants297,createWork297,parseWork297} from './navigation297.mjs'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {wrapNavigation288} from './navigation288.mjs'
import {roles296,plan296} from './navigation296.mjs'
const cmd='a'.repeat(32)

const pkg='org.example.reader',objective='여러 화면에서 목차를 확인해 줘',need={source:'right_app',pkg,objective}
let seq=0
function fixture(scenario='ok',assistant=Object.keys(roles296)[0]){
 const workId=(++seq).toString(16).padStart(32,'0'),step=1
 const {plan:p,workRef,tagged}=parseWork297({assistant,workId,step,pkg,objective,window:7},cmd)
 const sha=x=>createHash('sha256').update(x).digest('hex')
 const bind=createWork297(),handlers={},counts={starts:0,advance:0,requests:0}
 let started=false
 const reg=(n,h)=>{const name='life_android_'+n;handlers[n]=bind(name,wrapNavigation288(name,async a=>({content:[{type:'text',text:JSON.stringify(h(a))}]})))}
 reg('snapshot',()=>({splitScreen:{verified:scenario!=='pair',layout:'LEFT_RIGHT',chatPackage:'com.openai.chatgpt',workPackage:pkg,workWindowId:7}}))
 reg('screen_consent_request',a=>{counts.requests++;started=true;return {ok:true,code:'VOICE_LAUNCH_REQUESTED'}})
 reg('secure_status',a=>{
   const proof=createHash('sha256').update('JH277/BIND/v1|'+cmd+'|'+p.task_digest).digest('hex')
   const r={id:1001,app:pkg,window:7,route284:p.mode,ended:true,phase:'VERIFIED',goalVerified:true,stopStage:'VERIFIED',goal:'ROUTE274',liveActions:1,liveStop:'',resultWindow:7,readSource:'LIVE_TREE',proof:'LIVE_'+p.kind,evidence293:'1',excerpts294:'목차 제1장',observed:'목차',assistTicket:0,conflicts296:0,verdict296:'VERIFIED'}
   if(scenario==='conflict')r.conflicts296=1
   if(scenario==='different')r.observed='다른 항목'
   if(scenario==='missing')delete r.verdict296
   if(scenario==='failed')Object.assign(r,{goalVerified:false,phase:'NO_CLICK',stopStage:'LIVE_STOP',liveStop:'ROUTES_EXHAUSTED',verdict296:'FAILED'})
   if(scenario==='other')r.window=8
   return {appVersionCode:297,secureActive:true,embeddedVoiceStatus:{workRef297:scenario==='ref'?'x':workRef,workReceipt297:sha('JH297/RETURN/v1|'+cmd+'|'+workRef+'|'+p.task_digest+'|'+(scenario==='stale'?1000:1001)),stage:'READY',sessionActive:false,directCommandSource:'START_ONLY',directCommandMatched:true,directCommandProof:proof,directTaskDigest:p.task_digest,navProtocol:'NAV267',navRoute:'JOYRIDE_VIDEO',micRequested:false,directProtocol:'ROUTE274',directStage:started?'VERIFIED':'STAGED',promptCooldownMs:0,voicePromptRunDigest:'ok',navReceipt:started?r:null}}
 }
)
 reg('split_screen_assistant',a=>{counts.starts++;assert.equal(a.goal,tagged);return {ok:true,routeTaskDigest:p.task_digest}})
 const options={workId,step,need,device_id:'mock',command_id:cmd,context:{before:42},sleep:async()=>{},call:(n,a)=>handlers[n](a),
 advance:({context,evidence})=>{counts.advance++;return [context.before,evidence?.observed]}}
 return {counts,options,assistant,run:(extra={})=>assistants297[assistant].run({...options,...extra})}
}
test('41 parent callbacks with existing state and distinct work',async()=>{
 assert.equal(Object.keys(assistants297).length,41)
 for(const name of Object.keys(roles296)){
 const f=fixture('ok',name),x=await f.run()
 assert.deepEqual(x.result,[42,'목차'],JSON.stringify(x))
 assert.equal((await f.run()).code,'DUPLICATE_PARENT')
 assert.deepEqual(f.counts,{advance:1,starts:1,requests:1})
 }
})
test('no access for available evidence',async()=>{
 const f=fixture();assert.equal((await f.run({need:{...need,value:'known'}})).deviceUsed,false);assert.equal(f.counts.starts,0)
})
test('block writes',async()=>assert.equal((await fixture().run({need:{...need,action:'send'}})).code,'INVALID_NEED'))
test('no continuation on mismatch, conflict or failure',async()=>{
 for(const s of ['ref','stale','different','conflict','other','missing','failed','pair']){
 const f=fixture(s);assert.equal((await f.run()).ok,false,s);assert.equal(f.counts.advance,0)}
})
test('checkpoint never replays START',async()=>{
 const f=fixture(),x=await f.run({limit:0});assert.equal(x.code,'PENDING')
 assert.equal((await f.run({checkpoint:{...x.checkpoint,workRef:'bad'}})).code,'WRONG_CHECKPOINT')
 assert.equal((await f.run({checkpoint:x.checkpoint})).code,'CONTINUED')
 assert.equal(f.counts.starts,1)
})
test('server AUTO',async()=>{
 const {assistant,options:{call,workId,step}}=fixture()
 const raw=await call('split_screen_assistant',{mode:'START',command_id:cmd,goal:'JH297 AUTO '+JSON.stringify({assistant,workId,step,need})})
 const x=JSON.parse(raw.content[0].text)
 assert.equal(x.result?.evidence?.observed,'목차',JSON.stringify(x))
})
