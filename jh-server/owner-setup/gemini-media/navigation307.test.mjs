import assert from 'node:assert/strict'
import {createIndependent298} from './navigation298.mjs'
import {createWork297} from './navigation297.mjs'
import {wrapNavigation288} from './navigation288.mjs'
import {createHash} from 'node:crypto'
const sha=x=>createHash('sha256').update(x).digest('hex')
let launches=0,calls=0,resumes=0
function phone(command_id,pkg,value,verified='true',fail=false){
 let ready=false,reads=0,ref,digest
 const window=2147483645
 const call=async(n,a)=>{
  calls++
  // New MCP handler per request to model independently created transports.
  const chat=createIndependent298({limit:1,pause:async()=>{}}),work=createWork297()
  const reg=(k,h)=>{const t='life_android_'+k;return chat(t,work(t,wrapNavigation288(t,async args=>({content:[{type:'text',text:JSON.stringify(h(args))}]}))))}
  reg('snapshot',()=>{throw Error('no split')})
  reg('devices',()=>({selectedDeviceId:'selected-test',devices:[{deviceId:'selected-test',active:true}]}))
  reg('screen_consent_request',a=>{assert.equal(a.device_id,'selected-test');resumes++;ready=true;return {ok:true,code:'VOICE_LAUNCH_REQUESTED'}})
  reg('secure_status',()=>({appVersionCode:307,secureActive:true,embeddedVoiceStatus:{screenShared:false,
   workRef297:ref,workReceipt297:sha(['JH297/RETURN/v1',command_id,ref,digest,1001].join('|')),
   stage:'READY',sessionActive:ready&&reads===0,directCommandSource:'START_ONLY',directCommandMatched:true,directCommandProof:sha(['JH277/BIND/v1',command_id,digest].join('|')),directTaskDigest:digest,navProtocol:'NAV267',navRoute:'JOYRIDE_VIDEO',micRequested:false,directProtocol:'ROUTE274',directStage:ready?'VERIFIED':'STAGED',promptCooldownMs:0,voicePromptRunDigest:'ok',
   navReceipt:!ready?null:++reads===1?{id:1001,app:pkg,window,bound305:700,accepted305:true,homeSeen307:fail!=='home',nativePair307:true,setupActions307:fail==='zero'?0:3,pairAccepted306:true,pairVerified306:fail!==true,order306:fail!==true,route284:'GOAL292',ended:false,phase:'STARTED',index300:1,continuity295:'WAIT_WINDOW',wait301:'WINDOW_SETTLING',chain300:{0:{app:pkg,verified:true,field:'One UI 버전',window:585,origin301:565,changes301:0,observed:'9.0'}}}:
   {id:1001,app:pkg,window,bound305:700,accepted305:true,homeSeen307:fail!=='home',nativePair307:true,setupActions307:fail==='zero'?0:3,pairAccepted306:true,pairVerified306:fail!==true,order306:fail!==true,route284:'GOAL292',ended:true,phase:'VERIFIED',goalVerified:true,stopStage:'VERIFIED',goal:'ROUTE274',liveActions:3,liveStop:'',resultWindow:700,active301:700,changes301:0,readSource:'LIVE_TREE',proof:'LIVE_값',observed:value,assistTicket:0,conflicts296:0,verdict296:'VERIFIED'}
  }}))
  return reg(n,b=>{
   launches++
   const parts=b.goal.split('|');ref=parts[1];assert.equal(parts[2],'N299');assert.equal(parts[3],'UI 몇인지 알아봐줘')
   digest='4a48323637274a'+sha(['JH267/NAV/v1',pkg,0,'JH274['+parts.slice(4).join('|')].join('|')).slice(14)
   return {ok:false,code:'SPLIT_SCOPE_READBACK_UNCONFIRMED'}
  })(a)
 }

 return async (mode,goal)=>JSON.parse((await call('split_screen_assistant',{mode,goal,command_id,request_id:'fixture',value:'',command:null})).content[0].text)
}

import {roles296} from './navigation296.mjs'
import {test} from 'node:test'
test('307 recovers matching staged status and connects before split for 41 roles and requires bound evidence',async()=>{
 for(const assistant of Object.keys(roles296)){
  const f=phone(sha('307'+assistant).slice(0,32),'com.android.settings','9.0')
  const x=await f('START',assistant+' | PAIR307 설정 :: UI 몇인지 알아봐줘')
  assert.equal(x.code,'PENDING',JSON.stringify(x))
  const y=await f('STATUS',x.nextGoal)
  assert.equal(y.code,'RETURN_TO_ASSISTANT',JSON.stringify(y))
  assert.equal(y.facts['One UI 버전'],'9.0')
 }
 assert.equal(launches,41)
 assert.equal(resumes,41)
})
test('307 rejects missing pair proof',async()=>{
 const f=phone('a'.repeat(32),'com.android.settings','9.0','true',true)
 const x=await f('START','준비비서 | PAIR307 설정 :: UI 몇인지 알아봐줘')
 const y=await f('STATUS',x.nextGoal)
 assert.notEqual(y.ok,true)
 assert.equal(y.facts,undefined)
})

test('307 rejects different destination before staging',async()=>{
 const n=launches
 const f=phone('f'.repeat(32),'com.android.chrome','Google')
 const x=await f('START','준비비서 | PAIR307 크롬 :: 검색엔진 확인해 줘')
 assert.notEqual(x.ok,true)
 assert.equal(launches,n)
})

for(const reason of ['home','zero'])test('307 rejects missing native evidence '+reason,async()=>{
 const f=phone((reason==='home'?'b':'c').repeat(32),'com.android.settings','9.0','true',reason)
 const x=await f('START','준비비서 | PAIR307 설정 :: UI 몇인지 알아봐줘')
 assert.equal(x.code,'PENDING')
 const y=await f('STATUS',x.nextGoal)
 assert.notEqual(y.ok,true)
 assert.equal(y.facts,undefined)
})
