// One bounded suggestion, never a click, text entry, approval or new objective.
export const directions289=Object.freeze(['MENU','LIST','BACK','TAB','REASSESS','STOP'])
export function advice289({digest,id,ticket,direction,...rest}){
 if(Object.keys(rest).length||typeof digest!=='string'||!/^4a48323637274a[a-f0-9]{50}$/.test(digest)||
 !Number.isSafeInteger(id)||id<1||!Number.isSafeInteger(ticket)||ticket<1||ticket>16||
 !directions289.includes(direction))throw Error('INVALID_ADVICE')
 return 'JH274[ASSIST289|'+[digest,id,ticket,direction].join('|')+']'
}
export function route289(args,plan,reply,dispatch){
 let request,goal,task_digest
 try{
   if(!['STATUS','START'].includes(args.mode)||args.goal.length>512)throw Error()
   request=JSON.parse(args.goal.slice(6))
   if(request.mode==='ASSIST289'){
     const {mode,...advice}=request
     goal=advice289(advice)
     task_digest=advice.digest
   }else{
     if(!['OPEN288','LIVE285'].includes(request.mode))throw Error()
     const p=plan(request)
     goal=p.goal
     task_digest=p.task_digest
   }
 }catch{return reply({ok:false,code:'INVALID_NAVIGATION_289'})}
 if(args.mode==='STATUS')return reply({ok:true,planOnly:true,version:289,mode:request.mode,task_digest})
 return dispatch({...args,goal})
}
