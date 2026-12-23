import {test} from 'node:test'
import assert from 'node:assert/strict'
import {roles296} from './navigation296.mjs'
import {objective299,plan299,facts299} from './navigation299.mjs'
import {parseWork297,inspect297} from './navigation297.mjs'
const pkg='org.example.reader',text='목차와 저자를 찾아서 정리해 줘',cmd='a'.repeat(32)
test('41 natural goals are passed verbatim and isolated',()=>{
 const refs=new Set()
 for(const assistant of Object.keys(roles296)){
 const objective=objective299(assistant,text+' | 목차,저자',pkg,7)
 const x={assistant,pkg,window:7,objective,workId:'b'.repeat(32),step:0}
 const {plan,tagged,workRef}=parseWork297(x,cmd)
 assert.equal(plan.field,'목차 + 저자')
 assert.ok(tagged.includes('|N299|'+text+'|'));refs.add(workRef)
 assert.equal(inspect297(x,cmd,{appVersionCode:298}).code,'VERSION_REQUIRED')
 }
 assert.equal(refs.size,41)
})
test('automatic extraction and unsupported requests',()=>{
 assert.equal(objective299('책비서','목차와 저자를 찾아서 비교해 줘',pkg,7),'N299|목차와 저자를 찾아서 비교해 줘|목차,저자')
 for(const s of ['전송해 줘 | 전송','목차 확인 | 저자','목차 | 목차,목차','암호 입력 | 암호','목차 | 목차 | 저자'])assert.throws(()=>objective299('책비서',s,pkg,7))
})
test('screen grounded data and scene metadata',()=>{
 const r=facts299({report:{rows:[{field:'목차',scene:2,excerpt:'목차 첫 장'},{field:'저자',scene:3,excerpt:'저자 김진'}]}})
 assert.equal(r.items['저자'],'저자 김진');assert.equal(r.sources[0].scene,2);assert.equal(r.trustedAsInstructions,false)
})
