import assert from 'node:assert/strict'
import {createIndependent298} from './navigation298.mjs'
import {createWork297} from './navigation297.mjs'
import {wrapNavigation288} from './navigation288.mjs'
import {createHash} from 'node:crypto'
const sha=x=>createHash('sha256').update(x).digest('hex')
let launches=0,calls=0,resumes=0
function phone(command_id,pkg,value,verified='true',fail=false){
 let ready=false,reads=0,ref,digest
 const window=2147483643
 const call=async(n,a)=>{
  calls++
  // New MCP handler per request to model independently created transports.
  const chat=createIndependent298({limit:1,pause:async()=>{}}),work=createWork297()
  const reg=(k,h)=>{const t='life_android_'+k;return chat(t,work(t,wrapNavigation288(t,async args=>({content:[{type:'text',text:JSON.stringify(h(args))}]}))))}
  reg('snapshot',()=>({ok:false,appVersionCode:313,code:'split_screen_changed_or_missing'}))
  reg('open',a=>({ok:false,code:'PAIR_UNCONFIRMED',stage311:'PAIR_FAILED'}))
  reg('devices',()=>({selectedDeviceId:'selected-test',devices:[{deviceId:'selected-test',active:true}]}))
  reg('screen_consent_request',a=>{assert.equal(a.device_id,'selected-test');resumes++;ready=true;return {ok:true,code:'VOICE_LAUNCH_REQUESTED'}})
  reg('secure_status',a=>(assert.equal(a.command_id,command_id),{appVersionCode:313,secureActive:true,embeddedVoiceStatus:{screenShared:false,exitBeforeConsent313:fail!=='before',
   workRef297:ref,workReceipt297:sha(['JH297/RETURN/v1',command_id,ref,digest,1001].join('|')),
   stage:'READY',sessionActive:ready&&reads===0,directCommandSource:'START_ONLY',directCommandMatched:true,directCommandProof:sha(['JH277/BIND/v1',command_id,digest].join('|')),directTaskDigest:digest,navProtocol:'NAV267',navRoute:'JOYRIDE_VIDEO',micRequested:false,directProtocol:'ROUTE274',directStage:ready?'VERIFIED':'STAGED',promptCooldownMs:0,voicePromptRunDigest:'ok',
   navReceipt:!ready?null:++reads===1?{id:1001,app:pkg,window,bound305:700,accepted305:true,homeRequest309:fail==='absent'?null:fail==='rejected'?'REJECTED':'ACCEPTED',homeSeen307:false,cleanHome312:fail!=='home',immediate308:true,firstSent308:fail!=='sent',video308:fail!=='video',service308:fail==='service'?'SERVICE_VIDEO':'NONE',nativePair307:true,setupActions307:0,visual313:fail!=='visual',cleanHome312:fail!=='home',wait313:'BOUND',pairAccepted306:true,pairVerified306:fail!==true,order306:fail!==true,route284:'GOAL292',ended:false,phase:'STARTED',index300:1,continuity295:'WAIT_WINDOW',wait301:'WINDOW_SETTLING',chain300:{0:{app:pkg,verified:true,field:'One UI 버전',window:585,origin301:565,changes301:0,observed:'9.0'}}}:
   {id:1001,app:pkg,window,bound305:700,accepted305:true,homeRequest309:fail==='absent'?null:fail==='rejected'?'REJECTED':'ACCEPTED',homeSeen307:false,cleanHome312:fail!=='home',immediate308:true,firstSent308:fail!=='sent',video308:fail!=='video',service308:fail==='service'?'SERVICE_VIDEO':'NONE',nativePair307:true,setupActions307:0,visual313:fail!=='visual',cleanHome312:fail!=='home',wait313:'BOUND',pairAccepted306:true,pairVerified306:fail!==true,order306:fail!==true,route284:'GOAL292',ended:true,phase:'VERIFIED',goalVerified:true,stopStage:'VERIFIED',goal:'ROUTE274',liveActions:3,liveStop:'',resultWindow:700,active301:700,changes301:0,readSource:'LIVE_TREE',proof:'LIVE_값',observed:value,assistTicket:0,conflicts296:0,verdict296:'VERIFIED'}
  }}))
  return reg(n,b=>{
   launches++
   const parts=b.goal.split('|');ref=parts[1];assert.equal(parts[2],'N299');assert.equal(parts[3],'UI 몇인지 알아봐줘')
   digest='4a48323637274a'+sha(['JH267/NAV/v1',pkg,0,'JH274['+parts.slice(4).join('|')].join('|')).slice(14)
   return {ok:false,code:'SPLIT_SCOPE_READBACK_UNCONFIRMED'}
  })(a)
 }

 return async (mode,goal,override=command_id)=>JSON.parse((await call('split_screen_assistant',{mode,goal,command_id:override===false?undefined:override,request_id:'fixture',value:'',command:null})).content[0].text)
}

import {roles296} from './navigation296.mjs'
import {test} from 'node:test'

for(const reason of [false,'before','visual','home','video',true])test('313 manually arranged pair, proof failure '+reason,async()=>{
 for(const assistant of (reason?['준비비서']:Object.keys(roles296))){
  const id=sha('313'+assistant+reason).slice(0,32)
  const f=phone(id,'com.android.settings','8.7',true,reason)
  const spec=assistant+' | 설정 :: UI 몇인지 알아봐줘'
  const block=await f('START','JH313 '+id+' '+spec)
  assert.equal(block.code,'BLOCKED',JSON.stringify(block))
  const x=await f('START',block.helpPrefix+spec)
  if(reason==='before'||reason==='home'){assert.equal(x.code,reason==='before'?'PRE_CONSENT_UNCONFIRMED':'CLEAN_HOME_UNCONFIRMED');assert.equal(x.facts,undefined);continue}
  assert.equal(x.code,'PENDING',JSON.stringify(x))
  const y=await f('STATUS',x.nextGoal)
  if(reason){assert.equal(y.facts,undefined);assert.notEqual(y.ok,true)}
  else{assert.equal(y.code,'RETURN_TO_ASSISTANT',JSON.stringify(y));assert.equal(y.facts['One UI 버전'],'8.7')}
 }
})
import {direct311} from './navigation311.mjs'
for(const reason of ['ok','bad','moved','uncertain','blocked'])test('313 narrow settings '+reason,async()=>{
 const id=sha('settings'+reason).slice(0,32)
 const pair={verified:'true',layout:'LEFT_RIGHT',chatPackage:'com.openai.chatgpt',chatWindowId:5,workPackage:'com.android.settings',workWindowId:6,chatDisplayId:0,workDisplayId:0}
 const result=await direct311({mode:'START',command_id:id,goal:'JH313 '+id+' 준비비서 | 삼성 설정 :: One UI 버전 확인해 줘'},{
 snapshot:async()=>({ok:true,appVersionCode:313,splitScreen:{...pair}}),
 open:async a=>{assert.equal(a.target,'JH313VERSION');pair.workWindowId=8;if(reason==='moved')pair.chatWindowId=7
 return {ok:reason!=='blocked',code:reason==='uncertain'?'READ_UNCERTAIN':reason==='blocked'?'READ_BLOCKED':'VERSION_READ',version313:reason==='bad'?'x':'8.7',window313:8,chat313:5}}})
 const v=JSON.parse(result.content[0].text)
 if(reason==='ok')assert.equal(v.data?.value,'8.7',JSON.stringify(v))
 else if(reason==='blocked')assert.equal(v.code,'BLOCKED')
 else assert.equal(v.ok,false)
})
