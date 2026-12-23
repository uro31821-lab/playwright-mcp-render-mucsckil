import test from 'node:test'
import assert from 'node:assert/strict'
import {readiness314} from './readiness314.mjs'
import {createIndependent298} from './navigation298.mjs'
const command='8'.repeat(32),device='fixture-device-only'
const base={command,device,active:()=>true}
function sample(t,id=device){return {selectedDeviceId:id,devices:[{deviceId:id,lastSeen:t,active:true,ageSeconds:0}]}}
function wiring(reader){
 const wrap=createIndependent298()
 wrap('life_android_devices',reader)
 const fn=wrap('life_android_split_screen_assistant',()=>assert.fail('must not dispatch'))
 const begin=wrap('life_android_workflow_link',async()=>({}))
 return {begin,call:async (args={},signal)=>{
  const r=await fn({goal:'JH314READY '+command,mode:'STATUS',value:device,...args},{signal})
  return JSON.parse(r.content[0].text)
 }}
}
test('read only status through actual wrapper, no screen, action or grant',async()=>{
 let count=0
 const {call}=wiring(a=>{assert.deepEqual(a,{command_id:command});count++;return {content:[{type:'text',text:JSON.stringify({result:sample(Date.now())})}]}})
 const r=await call()
 assert.equal(r.recent,true);assert.equal(count,1)
 for(const name of ['verified','mayExecute','automaticReplayAllowed','autoReplay'])assert.equal(r[name],false)
 assert(!JSON.stringify(r).includes(device))
})
test('invalid requests do not reach phone reader',async()=>{
 const {call}=wiring(()=>assert.fail('no read'))
 for(const a of [{mode:'START'},{value:''},{command_id:'a'.repeat(32)},{action:'CLICK'},{goal:'JH314READY '+command+' unknown'}])
  assert.equal((await call(a)).code,'INVALID_READY_REQUEST')
})
test('stale response, changed selection and failed service cannot authorize anything',async()=>{
 for(const v of [sample(Date.now()-25000),sample(Date.now(),'other'),{ok:false},null]){
  const {call}=wiring(()=>v)
  assert.equal((await call()).ok,false)
 }
})
test('explicit unlock accepts new poll only and never repeats an operation',async()=>{
 let t=200000,calls=[]
 const r=await readiness314().check({...base,afterUnlock:true,now:()=>t,delay:ms=>{t+=ms},read:()=>{
  calls.push(t);const seen=t<207000?190000:207000
  const s=sample(seen);s.devices[0].ageSeconds=Math.floor((t-seen)/1000);return s}})
 assert.deepEqual(calls,[200000,201500,204500,209500]);assert(r.recent&&!r.verified&&!r.mayExecute)
})
test('in-flight only, isolate devices and refresh after completion',async()=>{
 const r=readiness314();let count=0
 const opts={...base,read:()=>{count++;return sample(Date.now())}}
 const a=r.check(opts),b=r.check(opts),c=r.check({...opts,device:'other'})
 assert.deepEqual((await Promise.all([a,b,c])).map(x=>x.state),['recent_poll','recent_poll','busy'])
 assert.equal(count,1);await r.check(opts);assert.equal(count,2)
})
test('abort during lookup cannot yield late readiness',async()=>{
 const ac=new AbortController()
 const {call}=wiring(()=>{ac.abort();return sample(Date.now())})
 assert.equal((await call({},ac.signal)).state,'stopped')
})
test('new command invalidates pending status on the same binding',async()=>{
 let unblock
 const {call,begin}=wiring(()=>new Promise(resolve=>{unblock=resolve}))
 const p=call();await new Promise(r=>setImmediate(r))
 await begin({mode:'BEGIN_COMMAND'});unblock(sample(Date.now()));assert.equal((await p).state,'stopped')
})
