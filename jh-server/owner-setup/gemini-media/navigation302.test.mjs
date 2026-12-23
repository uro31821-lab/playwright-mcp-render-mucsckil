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
  reg('secure_status',()=>({appVersionCode:302,secureActive:true,embeddedVoiceStatus:{
   workRef297:ref,workReceipt297:sha(['JH297/RETURN/v1',command_id,ref,digest,1001].join('|')),
   stage:'READY',sessionActive:ready&&reads===0,directCommandSource:'START_ONLY',directCommandMatched:true,directCommandProof:sha(['JH277/BIND/v1',command_id,digest].join('|')),directTaskDigest:digest,navProtocol:'NAV267',navRoute:'JOYRIDE_VIDEO',micRequested:false,directProtocol:'ROUTE274',directStage:ready?'VERIFIED':'STAGED',promptCooldownMs:0,voicePromptRunDigest:'ok',
   navReceipt:!ready?null:++reads===1?{id:1001,app:pkg,window,route284:'GOAL292',ended:false,phase:'STARTED',index300:1,continuity295:'WAIT_WINDOW',wait301:'WINDOW_SETTLING',chain300:{0:{app:pkg,verified:true,field:'One UI 버전',window:585,origin301:565,changes301:2,observed:'9.0'}}}:
   {id:1001,app:pkg,window,route284:'GOAL292',ended:true,phase:'VERIFIED',goalVerified:true,stopStage:'VERIFIED',goal:'ROUTE274',liveActions:1,liveStop:'',resultWindow:9,failed300:false,switching300:false,index300:2,chain300:{0:{app:pkg,verified:true,field:'One UI 버전',window:585,origin301:565,changes301:2,observed:'9.0'},1:{app:"com.sec.android.app.sbrowser",field:"홈페이지",verified:false,skipped302:true,reason:"NOT_INSTALLED"},2:{app:'com.android.chrome',verified:true,window:9,origin301:8,changes301:1,field:'검색엔진',observed:value}},readSource:'LIVE_TREE',proof:'LIVE_값',observed:value,assistTicket:0,conflicts296:0,verdict296:'VERIFIED'}
  }}))
  return reg(n,b=>{
   launches++
   const parts=b.goal.split('|');ref=parts[1];assert.equal(parts[2],'C300')
   digest='4a48323637274a'+sha(['JH267/NAV/v1',pkg,0,'JH274['+parts.slice(2).join('|')].join('|')).slice(14)
   return {ok:true,routeTaskDigest:digest}
  })(a)
 }

 return async (mode,goal)=>JSON.parse((await call('split_screen_assistant',{mode,goal,commandId:command_id,request_id:'fixture',value:'',command:null})).content[0].text)
}
import {test} from 'node:test'
import {roles296} from './navigation296.mjs'
import {plan300} from './navigation300.mjs'
const request='AUTO300 설정 :: One UI 버전 확인해 줘 ; 삼성 인터넷 :: 홈페이지 확인해 줘 ; 크롬 :: 검색엔진 확인해 줘'
test('302 missing middle and resume across 41 roles',async()=>{
 for(const name of Object.keys(roles296)){
  const run=phone(sha('302'+name).slice(0,32),'com.android.settings','Google')
  const x=await run('START',name+' | '+request)
  assert.equal(x.code,'PENDING',JSON.stringify(x))
  const y=await run('STATUS',x.nextGoal)
  assert.equal(y.code,'RETURN_TO_ASSISTANT',JSON.stringify(y))
  assert.deepEqual(y.data.skippedSteps,[2])
  assert.equal(y.data.allVerified,false)
  assert.equal(y.data.rows[2].excerpt,'Google')
  assert.equal(y.data.rows[1].excerpt,undefined)
 }
})
import {result300} from './navigation300.mjs'
test('302 trailing skips retain last verified proof, reject injected or unbound data',()=>{
 const p=plan300({assistant:'준비비서',pkg:'com.android.settings',window:565,objective:request})
 const chain300=p.rows.map(({pkg:app,field},i)=>i?{app,field,skipped302:true,verified:false,reason:'NOT_INSTALLED'}:{app,field,verified:true,window:565,observed:'9.0'})
 const r={chain300,index300:2,phase:'VERIFIED',ended:true,goalVerified:true,stopStage:'VERIFIED',goal:'ROUTE274',liveStop:'',resultWindow:565,failed300:false,switching300:false,readSource:'LIVE_TREE',proof:'LIVE_값',observed:'9.0',conflicts296:0,verdict296:'VERIFIED'}
 const read=()=>result300(p,{navReceipt:r,sessionActive:false})
 assert.deepEqual(read().skippedSteps,[2,3])
 for(const change of [{observed:'fake'},{app:'foreign'},{verified:true},{reason:'TIMEOUT'}]){
  const old=chain300[1];chain300[1]={...old,...change};assert.equal(read(),undefined);chain300[1]=old
 }
 r.resultWindow++;assert.equal(read(),undefined)
})
