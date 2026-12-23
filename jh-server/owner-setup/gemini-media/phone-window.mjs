// A read-only host adapter. The caller must already own the device binding.
// Only an explicit, current unlock notice permits the extra observations.
// This module cannot dispatch a phone operation or see a screen.
export function makePhoneWindow(checkPhoneReady){
 if(typeof checkPhoneReady!=='function')throw new TypeError('reader_required')
 return async function observePhone({device,read,active,previousSeen=null,afterUnlock=false,
    now=Date.now,delay=null}={}){
  let reads=0,age=null
  const result=(state,a=null)=>({state,reads,ageSeconds:a,recent:state==='recent_poll',
     verified:false,mayExecute:false,automaticReplayAllowed:false})
  if(typeof device!=='string'||!/^[\x21-\x7e]{1,160}$/.test(device)||
     typeof active!=='function'||typeof read!=='function'||typeof afterUnlock!=='boolean'||typeof now!=='function'||
     (delay!==null&&typeof delay!=='function')||
     (previousSeen!==null&&(!Number.isSafeInteger(previousSeen)||previousSeen<=0)))return result('unbound')
  const expired=Symbol('deadline'),stopped=Symbol('stopped'),clockFault=Symbol('clock')
  try{
   let clock=0,closed=false
   const tick=()=>{
    const n=now()
    if(!Number.isSafeInteger(n)||n<=0||n<clock||n>Number.MAX_SAFE_INTEGER-12000)throw clockFault
    clock=n
    return n
   }
   const start=tick(),deadline=start+12000
   if(previousSeen!==null&&previousSeen>start)return result('clock_error')
   let highest=previousSeen,previousStart=null
   const check=()=>{
    if(active()!==true)throw stopped
    const t=tick()
    if(closed||t>=deadline)throw expired
    return t
   }
   // A hung host callback cannot extend the total twelve-second budget.
   async function within(fn){
    const left=deadline-check()
    let timer
    try{
     const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>{closed=true;reject(expired)},left)})
     const value=await Promise.race([timeout,Promise.resolve().then(()=>{check();return fn()})])
     check()
     return value
    }finally{clearTimeout(timer)}
   }
   for(const slot of (afterUnlock?[0,1500,4500,9500]:[0])){
    const due=Math.max(start+slot,previousStart===null?start:previousStart+1500)
    if(due>=deadline)return result('waiting',age)
    const wait=due-check()
    if(wait>0){
     await within(()=>delay?delay(wait):new Promise(resolve=>setTimeout(resolve,wait+2)))
     if(check()<due)return result('waiting',age)
    }
    let seen=null,stopReason
    const observe=async()=>{
     try{
      const sample=await within(()=>{previousStart=check();reads++;return read()})
      // Detach each primitive once so the readiness check and timestamp share one observation.
      if(!sample||sample.isError===true||sample.ok===false)return null
      const rows=sample.devices
      if(!Array.isArray(rows))return null
      if(rows.length!==1||!Object.hasOwn(rows,0))return {devices:[]}
      const row=rows[0]
      if(!row||typeof row!=='object')return null
      const one={deviceId:row.deviceId,lastSeen:row.lastSeen,ageSeconds:row.ageSeconds,active:row.active}
      seen=one.lastSeen
      return {selectedDeviceId:sample.selectedDeviceId,configuredActiveDeviceId:sample.configuredActiveDeviceId,devices:[one]}
     }catch(error){stopReason=error;return null}
    }
    const r=await checkPhoneReady({device,read:observe,active,previousSeen:highest,afterUnlock:false,now:tick})
    if(stopReason)throw stopReason
    check()
    if(r.mayExecute!==false||r.automaticReplayAllowed!==false||r.verified!==false)return result('unconfirmed')
    if(!['recent_poll','old_poll','waiting'].includes(r.state))return result(r.state)
    if(!Number.isSafeInteger(seen)||seen<=0)return result('waiting',age)
    highest=seen
    const elapsed=check()-seen
    if(elapsed<0)return result('inconsistent')
    age=Math.max(r.ageSeconds??0,Math.floor(elapsed/1000))
    if(r.recent&&elapsed<=15000&&(!afterUnlock||seen>start))return result('recent_poll',age)
    if(!afterUnlock)return result(r.recent?'old_poll':r.state,age)
   }
   return result('waiting',age)
  }catch(e){
   return e===expired?result('waiting',age):e===stopped?result('stopped'):
     e===clockFault?result('clock_error'):result('unconfirmed')
  }
 }
}
