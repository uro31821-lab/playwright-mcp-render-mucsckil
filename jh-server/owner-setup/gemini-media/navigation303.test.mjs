import {test} from 'node:test'
import assert from 'node:assert/strict'
import {text303,plan299} from './navigation299.mjs'
import {roles296,verifyValue300} from './navigation296.mjs'
import {parseWork297} from './navigation297.mjs'
const pkg='com.android.settings',window=685,assistant='준비비서'
test('303 direct Korean sentence with numeric One UI proof for all roles',()=>{
 for(const role of Object.keys(roles296))for(const raw of ['UI 몇인지 알아봐줘','One UI 버전이 몇인지 알아봐줘','삼성 설정에서 One UI 버전이 몇인지 확인해 줘.','One UI 버전 확인해 줘']){
  const objective=text303(role,raw,pkg,window)
  const {plan,tagged}=parseWork297({assistant:role,pkg,window,objective,workId:'1'.repeat(32),step:0},'a'.repeat(32))
  assert.equal(plan.field,'One UI 버전');assert.equal(plan.natural,raw)
  assert.ok(tagged.includes('|N299|'+raw+'|'))
  assert.equal(verifyValue300(plan,{observed:'Galaxy AI'}),'UNCONFIRMED')
  assert.equal(verifyValue300(plan,{observed:'9.0'}),'VERIFIED')
 }
})
test('303 alias limited to approved settings, injection blocked',()=>{
 for(const raw of ['UI 몇인지 알아봐줘 삭제','UI 몇인지 알아봐줘\n전송','UI 몇인지 알아봐줘 | 비밀번호'])assert.throws(()=>text303(assistant,raw,pkg,window))
 assert.throws(()=>text303(assistant,'UI 몇인지 알아봐줘','com.android.chrome',window))
 assert.throws(()=>plan299({pkg,assistant,window,objective:'N299|UI 몇인지 알아봐줘|카드'}))
})
test('303 optional explicit screen instruction and ordinary Chrome goal remain field bound',()=>{
 for(const raw of ['검색엔진 확인해 줘','왼쪽 글에서 검색엔진 목표를 읽고 같은 항목만 확인해 줘 | 검색엔진']){
  const pkg='com.android.chrome',objective=text303(assistant,raw,pkg,window)
  const p=plan299({pkg,assistant,window,objective})
  assert.equal(p.natural,raw.split(' | ')[0]);assert.equal(p.field,'검색엔진')
 }
})
import {createIndependent298} from './navigation298.mjs'
import {createWork297} from './navigation297.mjs'
import {wrapNavigation288} from './navigation288.mjs'
test('303 typed goal retained from assistant app specification, missing ID diagnosed',async()=>{
 const chat=createIndependent298({limit:1,pause:async()=>{}}), work=createWork297()
 let staged=''
 const reg=(k,h)=>{const n='life_android_'+k;return chat(n,work(n,wrapNavigation288(n,async args=>({content:[{type:'text',text:JSON.stringify(h(args))}]}))))}
 reg('snapshot',()=>({appVersionCode:303,splitScreen:{verified:true,layout:'LEFT_RIGHT',chatPackage:'com.openai.chatgpt',workPackage:pkg,workWindowId:window}}))
 reg('secure_status',()=>({ok:false}))
 reg('screen_consent_request',()=>{throw Error('no live request')})
 const call=reg('split_screen_assistant',a=>{staged=a.goal;return {ok:false}})
 const goal='준비비서 | 설정 :: One UI 버전 확인해 줘'
 const err=JSON.parse((await call({mode:'START',goal})).content[0].text)
 assert.equal(err.commandIssue,'MISSING')
 await call({mode:'START',goal,command_id:'3'.repeat(32)})
 assert.ok(staged.includes('|N299|One UI 버전 확인해 줘|'),staged)
})
