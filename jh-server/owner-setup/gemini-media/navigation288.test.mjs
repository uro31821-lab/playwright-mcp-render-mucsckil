import test from 'node:test'
import assert from 'node:assert/strict'
import {plan288,wrapNavigation288} from './navigation288.mjs'
const app={pkg:'org.example.reader',field:'목차'}
const p=plan288(app)
test('plan only, signed handler once, unchanged legacy and reject malformed',async()=>{
 const calls=[]
 const run=wrapNavigation288('life_android_split_screen_assistant',async a=>calls.push(a))
 const args={mode:'STATUS',goal:p.request288}
 assert.equal(JSON.parse((await run(args)).content[0].text).task_digest,p.task_digest)
 assert.equal(JSON.parse((await run({...args,goal:'JH288 {}'})).content[0].text).ok,false)
 assert.equal(calls.length,0)
 await run({...args,mode:'START',command_id:'example'})
 await run({mode:'START',goal:'legacy'})
 assert.deepEqual(calls,[{mode:'START',goal:'JH274[org.example.reader|OPEN288|항목|목차]',command_id:'example'},{mode:'START',goal:'legacy'}])
})
test('status and modes',async()=>{
 const r=await wrapNavigation288('life_status',async()=>({content:[{type:'text',text:'{"ok":true}'}]}))()
 assert.equal(JSON.parse(r.content[0].text).navigation288.probe,p.task_digest)
 for(const a of [{...app,mode:'SWITCH288',window:4,source:'org.example.source'},{pkg:app.pkg,mode:'WRITE288',window:4,text:'오늘 일정.'},{...app,mode:'RECOVER288'}])assert.notEqual(plan288(a).task_digest,p.task_digest)
 for(const a of [{...app,mode:'SWITCH288'},{...app,field:'a|b'},{...app,pkg:'org.bank'},{pkg:app.pkg,mode:'WRITE288',window:4,text:'password'}])assert.throws(()=>plan288(a))
})
