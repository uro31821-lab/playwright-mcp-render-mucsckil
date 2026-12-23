import assert from 'node:assert/strict'
import {createIndependent298} from './navigation298.mjs'
import {createWork297} from './navigation297.mjs'
import {wrapNavigation288} from './navigation288.mjs'
import {createHash} from 'node:crypto'
const sha=x=>createHash('sha256').update(x).digest('hex')
let launches=0,calls=0,resumes=0
function phone(command_id,pkg,value,verified='true',fail=false){
 let ready=false,reads=0,ref,digest
 const window=565
 const call=async(n,a)=>{
  calls++
  // New MCP handler per request to model independently created transports.
  const chat=createIndependent298({limit:1,pause:async()=>{}}),work=createWork297()
  const reg=(k,h)=>{const t='life_android_'+k;return chat(t,work(t,wrapNavigation288(t,async args=>({content:[{type:'text',text:JSON.stringify(h(args))}]}))))}
  reg('snapshot',()=>({splitScreen:{verified,layout:'LEFT_RIGHT',chatPackage:'com.openai.chatgpt',workPackage:pkg,workWindowId:String(window)}}))
  reg('devices',()=>({selectedDeviceId:'selected-test',devices:[{deviceId:'selected-test',active:true}]}))
  reg('screen_consent_request',a=>{assert.equal(a.device_id,'selected-test');resumes++;ready=true;return {ok:true,code:'VOICE_LAUNCH_REQUESTED'}})
  reg('secure_status',()=>({appVersionCode:301,secureActive:true,embeddedVoiceStatus:{
   workRef297:ref,workReceipt297:sha(['JH297/RETURN/v1',command_id,ref,digest,1001].join('|')),
   stage:'READY',sessionActive:ready&&reads===0,directCommandSource:'START_ONLY',directCommandMatched:true,directCommandProof:sha(['JH277/BIND/v1',command_id,digest].join('|')),directTaskDigest:digest,navProtocol:'NAV267',navRoute:'JOYRIDE_VIDEO',micRequested:false,directProtocol:'ROUTE274',directStage:ready?'VERIFIED':'STAGED',promptCooldownMs:0,voicePromptRunDigest:'ok',
   navReceipt:!ready?null:++reads===1?{id:1001,app:pkg,window,route284:'GOAL292',ended:false,phase:'STARTED',index300:1,continuity295:'WAIT_WINDOW',wait301:'WINDOW_SETTLING',chain300:{0:{app:pkg,verified:true,field:'One UI 버전',window:585,origin301:565,changes301:2,observed:'9.0'}}}:
   {id:1001,app:pkg,window,route284:'GOAL292',ended:true,phase:'VERIFIED',goalVerified:true,stopStage:'VERIFIED',goal:'ROUTE274',liveActions:1,liveStop:'',resultWindow:9,failed300:false,switching300:false,index300:1,chain300:{0:{app:pkg,verified:true,field:'One UI 버전',window:585,origin301:565,changes301:2,observed:'9.0'},1:{app:'com.android.chrome',verified:true,window:9,origin301:8,changes301:1,field:'검색엔진',observed:value}},readSource:'LIVE_TREE',proof:'LIVE_값',observed:value,assistTicket:0,conflicts296:0,verdict296:'VERIFIED'}
  }}))
  return reg(n,b=>{
   launches++
   const parts=b.goal.split('|');ref=parts[1];assert.equal(parts[2],'C300')
   digest='4a48323637274a'+sha(['JH267/NAV/v1',pkg,0,'JH274['+parts.slice(2).join('|')].join('|')).slice(14)
   return {ok:true,routeTaskDigest:digest}
  })(a)
 }

 return async (mode,goal)=>JSON.parse((await call('split_screen_assistant',{mode,goal,command_id,request_id:'fixture',value:'',command:null})).content[0].text)
}
import {test} from 'node:test'
import {roles296} from './navigation296.mjs'
import {plan300} from './navigation300.mjs'
const request='AUTO300 설정 :: One UI 버전 확인해 줘 ; 크롬 :: 검색엔진 확인해 줘'
test('301 real string binding, 41 partial and final returns',async()=>{
 for(const name of Object.keys(roles296)){
  const invoke=phone(sha(name).slice(0,32),'com.android.settings','Google')
  const x=await invoke('START',name+' | '+request)
  assert.equal(x.code,'PENDING',JSON.stringify(x))
  assert.equal(x.partial.complete,false)
  assert.equal(x.partial.rows[0].excerpt,'9.0')
  assert.equal(x.diagnostics.window,'WINDOW_SETTLING')
  const y=await invoke('STATUS',x.nextGoal)
  assert.equal(y.code,'RETURN_TO_ASSISTANT',JSON.stringify(y))
  assert.deepEqual(y.data.rows.map(z=>z.excerpt),['9.0','Google'])
  assert.equal((await invoke('STATUS',x.nextGoal)).ok,false)
 }
 assert.equal(launches,41);assert.equal(resumes,41)
})

import {result300} from './navigation300.mjs'
test('301 reject ambiguous and false pane flags before launch',async()=>{
 const before=launches
 for(const x of [false,'false',1,'1','TRUE',null,{}]){
  const invoke=phone(sha(JSON.stringify(x)).slice(0,32),'com.android.settings','Google',x)
  assert.equal((await invoke('START','준비비서 | '+request)).code,'MANUAL_PAIR_REQUIRED')
 }
 assert.equal(launches,before)
})
test('301 no partial disclosure for wrong origin, invalid value or missing evidence',()=>{
 const p=plan300({assistant:'준비비서',objective:request,pkg:'com.android.settings',window:565})
 const first={window:585,origin301:565,changes301:1,verified:true,app:p.pkg,observed:'9.0',field:'One UI 버전'}
 for(const change of [{origin301:6},{observed:'One UI 버전'},{changes301:0},{verified:false},{app:'com.android.chrome'}]){
  assert.equal(result300(p,{navReceipt:{index300:1,chain300:{0:{...first,...change}}}},true),undefined)
 }
})
test('301 diagnostic when port unavailable',async()=>{
 const handler=createIndependent298()('life_android_split_screen_assistant',()=>assert.fail())
 const x=await handler({command_id:'a'.repeat(32),mode:'START',goal:'준비비서 | '+request})
 assert.equal(JSON.parse(x.content[0].text).code,'CHAT_SNAPSHOT_UNAVAILABLE')
})
