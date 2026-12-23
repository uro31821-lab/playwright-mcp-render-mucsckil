const cache=new Map()
const allowed=['MENU','TAB','LIST','BACK','REASSESS','STOP']
export async function review293(v,key=process.env.OPENAI_API_KEY,send=fetch){
 const r=v.navReceipt
 if(!key||!v.supervisor290||!r||r.ended!==false||r.phase!=='STARTED'||!['GOAL293','GOAL292'].includes(r.route284))return null
 const id=[v.directTaskDigest,r.id,r.assistTicket,r.sceneChanges,r.liveActions].join(':')
 for(const [k,x] of cache)if(x.exp<Date.now())cache.delete(k)
 if(cache.has(id))return cache.get(id).promise
 if(cache.size>=256)return null
 const reason=['NO_PROGRESS','NO_CHANGE','NO_LIST','NO_BACK','AMBIGUOUS_OWNER','NOT_NAVIGATION','REPEATED'].includes(r.liveFailure)?r.liveFailure:'STALLED'
 const path=String(r.livePath||'').split(' ').filter(x=>['SCROLL','BACK','CLICK','INPUT'].includes(x)).slice(-6)
 const promise=(async()=>{
 try{
 const res=await send('https://api.openai.com/v1/responses',{method:'POST',redirect:'error',signal:AbortSignal.timeout(3500),headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify({model:'gpt-4.1-mini',store:false,max_output_tokens:32,input:'Choose one nonbinding read-only recovery suggestion. Output one word only: MENU TAB LIST BACK REASSESS STOP. If uncertain use REASSESS. '+JSON.stringify({reason,path})})})
 if(!res.ok)return null
 const data=await res.json(),word=data.output?.find(x=>x.type==='message')?.content?.find(x=>x.type==='output_text')?.text?.trim()
 return allowed.includes(word)?word:null
 }catch{return null}
 })()
 cache.set(id,{exp:Date.now()+180000,promise})
 return promise
}
