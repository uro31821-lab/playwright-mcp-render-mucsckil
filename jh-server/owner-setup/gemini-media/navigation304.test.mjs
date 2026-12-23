import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {parseWork297,inspect297} from './navigation297.mjs'
import {roles296} from './navigation296.mjs'
const sha=s=>createHash('sha256').update(s).digest('hex')
const command='a'.repeat(32)
function fixture(assistant='준비비서'){
 const input={assistant,pkg:'com.android.settings',objective:'N299|UI 몇인지 알아봐줘|UI',window:700,workId:'f'.repeat(32),step:0}
 const {workRef,plan:p}=parseWork297(input,command)
 const r={app:p.pkg,window:700,id:111,route284:p.mode,goal:'ROUTE274',phase:'VERIFIED',ended:true,stopStage:'VERIFIED',liveActions:4,liveStop:'',conflicts296:0,verdict296:'VERIFIED',goalVerified:true,active301:720,changes301:2,resultWindow:720,proof:'LIVE_값',readSource:'LIVE_TREE',observed:'9.0',helperActive304:false,entries304:1,close304:'RESULT_VERIFIED'}
 const v={workRef297:workRef,workReceipt297:sha(['JH297/RETURN/v1',command,workRef,p.task_digest,r.id].join('|')),directCommandProof:sha(['JH277/BIND/v1',command,p.task_digest].join('|')),directCommandMatched:true,directTaskDigest:p.task_digest,directProtocol:'ROUTE274',navProtocol:'NAV267',navRoute:'JOYRIDE_VIDEO',micRequested:false,directCommandSource:'START_ONLY',sessionActive:false,screenShared:false,navReceipt:r}
 return {v,r,read:()=>inspect297(input,command,{appVersionCode:304,secureActive:true,embeddedVoiceStatus:v})}
}
test('304 all roles receive evidence only after close',()=>{
 for(const role of Object.keys(roles296)){
  const {r,v,read}=fixture(role)
  v.sessionActive=true;v.screenShared=true;r.ended=false
  assert.equal(read().windowState,'CLOSING');assert.equal(read().observed,undefined)
  v.sessionActive=false;r.ended=true;assert.equal(read().code,'WAITING')
  v.screenShared=false;assert.equal(read().code,'RESUME');assert.equal(read().diagnostics.helperEntries,1)
  assert.equal(read().diagnostics.sharingEnded,true);assert.equal(read().observed,'9.0')
 }
})
test('304 helper cannot prove main goal, missing close evidence is not success',()=>{
 const {r,v,read}=fixture()
 r.helperActive304=true;assert.equal(read().code,'RESULT_SCOPE_MISMATCH')
 r.helperActive304=false;delete v.screenShared;assert.equal(read().code,'CLOSE_UNCONFIRMED')
 v.screenShared=false;r.observed='Galaxy AI';assert.equal(read().ok,false)
})
test('304 interrupted wait and user stop are distinct from completion',()=>{
 for(const code of ['USER_STOP','CHANNEL_CLOSED','TRANSPORT_LOST','SCOPE_WAIT_TIMEOUT','SESSION_TIME_LIMIT']){
  const {r,read}=fixture();Object.assign(r,{phase:'UNCONFIRMED',goalVerified:false,close304:code,stopStage:code})
  assert.equal(read().ok,false);assert.equal(read().diagnostics.closeReason,code)
 }
})
