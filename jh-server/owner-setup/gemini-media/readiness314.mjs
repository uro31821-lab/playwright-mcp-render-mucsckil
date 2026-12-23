import {makePhoneWindow} from './phone-window.mjs'
import {checkPhoneReady} from './phone-ready501.mjs'
const observe=makePhoneWindow(checkPhoneReady)
const no=state=>({state,recent:false,reads:0,ageSeconds:null,verified:false,mayExecute:false,automaticReplayAllowed:false})
// In-flight reads only. No cross-request cache and no navigation/consent ports.
export function readiness314(){
 const pending=new Map()
 let generation=0
 return {
  stop(){generation++;pending.clear()},
  async check({device,command,read,active,afterUnlock=false,signal,now,delay}){
   if(!/^[0-9a-f]{32}$/.test(command)||typeof command!=='string'||typeof device!=='string'||!device||
    typeof active!=='function'||typeof read!=='function'||typeof afterUnlock!=='boolean')return no('unbound')
   const epoch=generation
   const live=()=>generation===epoch&&!signal?.aborted&&active()===true
   try{
    if(!live())return no('stopped')
    const old=pending.get(command)
    if(old){
     if(old.device!==device||old.signal!==signal||old.afterUnlock!==afterUnlock)return no('busy')
     const result=await old.task
     return live()?{...result}:no('stopped')
    }
    if(pending.size>=32)return no('busy')
    const entry={device,signal,afterUnlock}
    entry.task=Promise.resolve().then(()=>observe({device,read,active:live,afterUnlock,now,delay}))
    pending.set(command,entry)
    try{
     const result=await entry.task
     return live()?{...result}:no('stopped')
    }finally{if(pending.get(command)===entry)pending.delete(command)}
   }catch{return no('unconfirmed')}
  }
 }
}
