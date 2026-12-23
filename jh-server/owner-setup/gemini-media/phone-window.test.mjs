import assert from 'node:assert/strict'
import test from 'node:test'
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {checkPhoneReady} from './phone-ready501.mjs'
import {makePhoneWindow} from './phone-window.mjs'
const watch=makePhoneWindow(checkPhoneReady)
const start=1700000000000
const dev='isolated-virtual'
const sample=(t,last,id=dev)=>({devices:[{deviceId:id,lastSeen:last,ageSeconds:Math.floor((t-last)/1000),active:t-last<90000}],selectedDeviceId:t-last<90000?id:null,configuredActiveDeviceId:null})
function check(r){
 for(const k of ['verified','mayExecute','automaticReplayAllowed'])assert.equal(r[k],false)
 assert.equal(r.recent,r.state==='recent_poll')
 assert.equal(JSON.stringify(r).includes(dev),false)
 assert.ok(r.reads<=4)
}
async function trial({afterUnlock=true,previousSeen=start-46000,when=7580,network=0,alter,delay,active,impl=watch,override={}}={}){
 let t=start,entries=[],seen=previousSeen??start-46000
 const args={device:dev,afterUnlock,previousSeen,now:()=>t,active:()=>active?active(entries,t):true,
  delay:ms=>{t+=delay?delay(ms,t):ms},
  read:()=>{
   entries.push(t-start)
   t+=typeof network==='function'?network(entries.length):network
   if(t>=start+when)seen=start+when
   let v=sample(t,seen)
   return alter?alter(v,entries,t):v
  },...override}
 const r=await impl(args)
 check(r)
 return {r,entries,ms:t-start}
}
test('release source pin',()=>{
 assert.equal(createHash('sha256').update(readFileSync(new URL('./phone-ready501.mjs',import.meta.url))).digest('hex'),'8de48087dc132403cc8e7c513933dfaeda29baabb388125cdb7273f170138281')
})
test('observed interval reproduced without claiming a physical unlock',async()=>{
 const old=await trial({impl:checkPhoneReady}),n=await trial()
 assert.deepEqual(old.entries,[0,1500,3000,4500]);assert.equal(old.r.state,'waiting')
 assert.deepEqual(n.entries,[0,1500,4500,9500]);assert.equal(n.r.state,'recent_poll')
})
test('one read unless the owner reports unlock',async()=>{
 for(const when of [-16000,-15000,-1,0,10000]){
  const {r}=await trial({afterUnlock:false,when})
  assert.equal(r.reads,1);assert.equal(r.recent,when>=-15000&&when<=0)
 }
})
test('an intervening poll before the explicit notice is not a post-notice poll',async()=>{
 for(const when of [-14000,-3,0])assert.equal((await trial({when})).r.state,'waiting')
})
test('no previous timestamp still needs a new poll',async()=>{
 const r=await trial({previousSeen:null,when:0});assert.equal(r.r.recent,false)
 assert.equal((await trial({previousSeen:null,when:1})).r.reads,2)
})
test('open on first new observation with slow metadata',async()=>{
 const r=await trial({when:75,network:124})
 assert.equal(r.r.reads,1);assert.ok(r.r.recent)
})
test('fast late and absent arrivals',async()=>{
 for(const [when,n,recent]of [[1,2,true],[1500,2,true],[1501,3,true],[4500,3,true],[4501,4,true],[9500,4,true],[9501,4,false],[50000,4,false]]){
  const {r}=await trial({when})
  assert.equal(r.reads,n);assert.equal(r.recent,recent)
 }
})
test('same schedule for realistic metadata delays',async()=>{
 for(const network of [350,1000,1520,2175,2450]){
  const {r,entries,ms}=await trial({network})
  assert.ok(r.recent);assert.ok(ms<12000)
  assert.equal(entries.every((x,i)=>i===0||entries[i-1]+1500<=x),true)
 }
})
test('no new read or acceptance at deadline',async()=>{
 for(const network of [12000,12001,17000]){
  const {r}=await trial({network})
  assert.equal(r.reads,1);assert.equal(r.state,'waiting')
 }
})
test('a late delay is not allowed to extend the time limit',async()=>{
 const {r}=await trial({delay:()=>12001})
 assert.equal(r.state,'waiting');assert.equal(r.reads,1)
})
test('a short delay cannot cause tight repeated polling',async()=>{
 const {r}=await trial({delay:()=>0})
 assert.equal(r.reads,1);assert.equal(r.state,'waiting')
})
test('early cancellation or cancellation inside lookup',async()=>{
 for(const n of [0,1,2,3]){
  const {r}=await trial({active:list=>list.length<n})
  assert.equal(r.state,'stopped');assert.equal(r.reads,n)
 }
})
test('the same-device selection is required on every read',async()=>{
 for(const change of [x=>x.selectedDeviceId='other',x=>x.configuredActiveDeviceId='other',x=>x.devices[0].deviceId='other',x=>x.devices.push(x.devices[0])]){
  const {r}=await trial({alter:(x,e)=>{if(e.length===3)change(x);return x}})
  assert.equal(r.state,'selection_required');assert.equal(r.reads,3)
 }
})
test('failed response, malformed entry or thrown read is never an active sample',async()=>{
 for(const alter of [()=>null,()=>({devices:[null]}),()=>({devices:{}}),x=>({...x,ok:false}),x=>({...x,isError:true}),()=>{throw Error('offline')}]){
  const {r}=await trial({alter,network:100,when:50})
  assert.equal(r.state,'unconfirmed');assert.equal(r.reads,1)
 }
})
test('future, old and inconsistent rows are rejected before retry',async()=>{
 for(const change of [(v,t)=>v.lastSeen=t+1,v=>v.lastSeen-=90000,v=>v.active=1,v=>v.ageSeconds=0.5,v=>v.ageSeconds=1]){
  const {r}=await trial({alter:(x,e,t)=>{change(x.devices[0],t);return x}})
  assert.equal(r.state,'inconsistent');assert.equal(r.reads,1)
 }
})
test('a replaced reply source is not read twice',async()=>{
 let n=0,seen=0
 const {r}=await trial({network:123,when:15,alter:x=>{
  const row=x.devices[0],v=row.lastSeen
  Object.defineProperty(row,'lastSeen',{get(){seen++;return seen===1?v:0}})
  Object.defineProperty(x,'devices',{get(){n++;return n===1?[row]:[]}})
  return x
 }})
 assert.equal(r.recent,true);assert.equal(n,1);assert.equal(seen,1)
})
test('rollback between reads and rollback inside a wait are held',async()=>{
 const x=await trial({delay:()=>-1})
 assert.equal(x.r.recent,false);assert.equal(x.r.state,'clock_error')
 const y=await trial({previousSeen:start+100});assert.equal(y.r.reads,0)
})
test('invalid configuration never starts a read',async()=>{
 for(const override of [{device:''},{read:1},{active:1},{previousSeen:0},{afterUnlock:1},{delay:false},{now:null}]){
  const {r}=await trial({override});assert.equal(r.state,'unbound');assert.equal(r.reads,0)
 }
})
test('data freshness gives no authority to replay or dispatch even with cooperative reader',async()=>{
 let calls=0
 const fake=makePhoneWindow(async()=>({state:'recent_poll',reads:1,ageSeconds:0,recent:true,mayExecute:true,verified:true,automaticReplayAllowed:true}))
 const {r}=await trial({impl:fake,override:{read:()=>{calls++}}})
 assert.equal(r.state,'unconfirmed');assert.equal(calls,0)
})
