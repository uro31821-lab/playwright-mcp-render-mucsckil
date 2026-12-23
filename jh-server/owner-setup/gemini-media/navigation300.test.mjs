import assert from 'node:assert/strict'
import {createIndependent298} from './navigation298.mjs'
import {createWork297} from './navigation297.mjs'
import {wrapNavigation288} from './navigation288.mjs'
import {createHash} from 'node:crypto'
const sha=x=>createHash('sha256').update(x).digest('hex')
let launches=0,calls=0,resumes=0
function phone(command_id,pkg,value){
 let ready=false,reads=0,ref,digest
 const window=7
 const call=async(n,a)=>{
  calls++
  // New MCP handler per request to model independently created transports.
  const chat=createIndependent298({limit:1,pause:async()=>{}}),work=createWork297()
  const reg=(k,h)=>{const t='life_android_'+k;return chat(t,work(t,wrapNavigation288(t,async args=>({content:[{type:'text',text:JSON.stringify(h(args))}]}))))}
  reg('snapshot',()=>({splitScreen:{verified:true,layout:'LEFT_RIGHT',chatPackage:'com.openai.chatgpt',workPackage:pkg,workWindowId:window}}))
  reg('screen_consent_request',()=>{resumes++;ready=true;return {ok:true,code:'VOICE_LAUNCH_REQUESTED'}})
  reg('secure_status',()=>({appVersionCode:300,secureActive:true,embeddedVoiceStatus:{
   workRef297:ref,workReceipt297:sha(['JH297/RETURN/v1',command_id,ref,digest,1001].join('|')),
   stage:'READY',sessionActive:false,directCommandSource:'START_ONLY',directCommandMatched:true,directCommandProof:sha(['JH277/BIND/v1',command_id,digest].join('|')),directTaskDigest:digest,navProtocol:'NAV267',navRoute:'JOYRIDE_VIDEO',micRequested:false,directProtocol:'ROUTE274',directStage:ready?'VERIFIED':'STAGED',promptCooldownMs:0,voicePromptRunDigest:'ok',
   navReceipt:!ready?null:++reads===1?{id:1001,app:pkg,window,route284:'GOAL292',ended:false,phase:'PENDING'}:
   {id:1001,app:pkg,window,route284:'GOAL292',ended:true,phase:'VERIFIED',goalVerified:true,stopStage:'VERIFIED',goal:'ROUTE274',liveActions:1,liveStop:'',resultWindow:9,failed300:false,switching300:false,index300:1,chain300:{0:{app:pkg,verified:true,field:'One UI 버전',window,observed:'9.0'},1:{app:'com.android.chrome',verified:true,window:9,field:'검색엔진',observed:value}},readSource:'LIVE_TREE',proof:'LIVE_값',observed:value,assistTicket:0,conflicts296:0,verdict296:'VERIFIED'}
  }}))
  return reg(n,b=>{
   launches++
   const parts=b.goal.split('|');ref=parts[1];assert.equal(parts[2],'C300')
   digest='4a48323637274a'+sha(['JH267/NAV/v1',pkg,0,'JH274['+parts.slice(2).join('|')].join('|')).slice(14)
   return {ok:true,routeTaskDigest:digest}
  })(a)
 }

 return async (mode,goal)=>JSON.parse((await call('split_screen_assistant',{mode,goal,command_id})).content[0].text)
}
import {test} from 'node:test'
import {roles296} from './navigation296.mjs'
import {plan300} from './navigation300.mjs'
const request='AUTO300 설정 :: One UI 버전 확인해 줘 ; 크롬 :: 검색엔진 확인해 줘'
test('41 roles one approval per two app job',async()=>{
 for(const name of Object.keys(roles296)){
  const invoke=phone(sha(name).slice(0,32),'com.android.settings','Google')
  const x=await invoke('START',name+' | '+request)
  assert.equal(x.code,'PENDING',JSON.stringify(x))
  const y=await invoke('STATUS',x.nextGoal)
  assert.equal(y.code,'RETURN_TO_ASSISTANT',JSON.stringify(y))
  assert.deepEqual(y.data.rows.map(z=>z.excerpt),['9.0','Google'])
  assert.equal((await invoke('STATUS',x.nextGoal)).ok,false)
 }
 assert.equal(launches,41);assert.equal(resumes,41)
})
test('reject invalid package and unsupported write',()=>{
 for(const objective of [request.replace('크롬','org.other.app'),request.replace('검색엔진 확인해 줘','삭제해 줘'),request.replace('크롬','설정')])
  assert.throws(()=>plan300({assistant:'책비서',pkg:'com.android.settings',window:7,objective}))
})
test('reject incorrect final evidence',async()=>{
 const invoke=phone('f'.repeat(32),'com.android.settings','wrong')
 const x=await invoke('START','책비서 | '+request)
 assert.equal((await invoke('STATUS',x.nextGoal)).ok,false)
})
