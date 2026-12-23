// W5. Read-only. The parent supplies its already bound device and a devices-only reader.
// A recent poll never proves an unlocked device and is never authority to execute or replay.
export async function checkPhoneReady({device,read,active,afterUnlock=false,previousSeen=null,
  now=Date.now,delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))}={}){
  let reads=0
  const end=(state,age=null)=>({state,reads,ageSeconds:age,recent:state==='recent_poll',
    verified:false,mayExecute:false,automaticReplayAllowed:false})
  if(typeof device!=='string'||!/^[\x21-\x7e]{1,160}$/.test(device)||typeof read!=='function'||
    typeof active!=='function'||typeof afterUnlock!=='boolean'||typeof now!=='function'||
    typeof delay!=='function'||(previousSeen!==null&&(!Number.isSafeInteger(previousSeen)||previousSeen<=0)))return end('unbound')
  try{
    const start=now(),budget=12000
    if(!Number.isSafeInteger(start)||start<=0||(previousSeen!==null&&previousSeen>start))return end('clock_error')
    let clock=start,high=previousSeen,age=null
    const tick=()=>{
      const t=now()
      if(!Number.isSafeInteger(t)||t<clock)throw Error('clock')
      clock=t
      return t
    }
    for(;reads<(afterUnlock?4:1);){
      if(active()!==true)return end('stopped')
      const before=tick()
      if(before-start>=budget)return end('waiting',age)
      reads++
      let timer
      const expired=Symbol('deadline')
      const timeout=new Promise(resolve=>{timer=setTimeout(()=>resolve(expired),budget-(before-start))})
      let reply
      try{reply=await Promise.race([Promise.resolve().then(read),timeout])}
      finally{clearTimeout(timer)}
      if(active()!==true)return end('stopped')
      if(reply===expired)return end('waiting',age)
      const time=tick()
      if(time-start>=budget)return end('waiting',age)
      if(!reply||reply.ok===false||reply.isError===true||!Array.isArray(reply.devices))return end('unconfirmed')
      if(reply.devices.length!==1)return end('selection_required')
      const row=reply.devices[0],chosen=reply.selectedDeviceId,configured=reply.configuredActiveDeviceId
      if(row?.deviceId!==device||(chosen!==null&&chosen!==device)||(configured!=null&&configured!==device))return end('selection_required')
      const last=row.lastSeen,seconds=row.ageSeconds
      if(!Number.isSafeInteger(last)||last<=0||last>time||!Number.isSafeInteger(seconds)||seconds<0||
        typeof row.active!=='boolean'||(high!==null&&last<high)||
        seconds*1000>time-last+1500||seconds*1000<before-last-1500)return end('inconsistent')
      const elapsed=time-last
      age=Math.max(seconds,Math.floor(elapsed/1000))
      if(row.active===true&&chosen===device&&seconds<=15&&elapsed<=15000&&
        (!afterUnlock||last>(previousSeen??start)))return end('recent_poll',age)
      high=last
      if(!afterUnlock)return end(row.active?'old_poll':'waiting',age)
      if(reads<4){
        const wait=Math.min(1500,budget-(tick()-start))
        if(wait<=0)return end('waiting',age)
        await delay(wait)
      }
    }
    return end('waiting',age)
  }catch{return end('unconfirmed')}
}
