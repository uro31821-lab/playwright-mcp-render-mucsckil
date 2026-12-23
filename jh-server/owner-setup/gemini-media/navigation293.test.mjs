import test from 'node:test'
import assert from 'node:assert/strict'
import {review293} from './review293.mjs'
import {goal293,report293} from './navigation293.mjs'
import {wrapNavigation288} from './navigation288.mjs'
const pkg='com.android.chrome',window=7,objective='웹페이지에서 영업시간과 오시는 길을 찾아서 보고해 줘'
const g=goal293({pkg,window,objective})
test('web report and evidence',()=>{
 assert.equal(g.goal,'JH274[com.android.chrome|GOAL293>7>L|웹|영업시간 + 오시는 길]')
 assert.equal(report293(g,'1,3').complete,true)
 assert.equal(report293(g,'1,0').complete,false)
 assert.equal(report293(g,'1'),null)
 assert.throws(()=>goal293({pkg:'com.android.settings',window,objective}))
 assert.throws(()=>goal293({pkg,window,objective:'웹에서 비밀번호 확인해 줘'}))
})
test('no dispatch on invalid or plan only',async()=>{
 const calls=[],h=wrapNavigation288('life_android_split_screen_assistant',a=>calls.push(a))
 await h({mode:'STATUS',goal:g.request288})
 await h({mode:'START',goal:'JH293 {}'})
 await h({mode:'START',goal:g.request288})
 assert.deepEqual(calls,[{mode:'START',goal:g.goal}])
})
test('isolated supervisor and duplicate suppression',async()=>{
 const v={supervisor290:{},directTaskDigest:g.task_digest,navReceipt:{id:1,phase:'STARTED',ended:false,assistTicket:1,route284:'GOAL293',livePath:'CLICK private',liveFailure:'NO_CHANGE'}}
 let n=0
 const send=async(u,a)=>{n++;assert.ok(!a.body.includes('private'));return {ok:true,json:async()=>({output:[{type:'message',content:[{type:'output_text',text:'REASSESS'}]}]})}}
 assert.equal(await review293(v,'',send),null)
 assert.deepEqual(await Promise.all([review293(v,'mock',send),review293(v,'mock',send)]),['REASSESS','REASSESS'])
 assert.equal(n,1)
 v.navReceipt.id++
 assert.equal(await review293(v,'mock',async()=>{throw Error()}),null)
})
