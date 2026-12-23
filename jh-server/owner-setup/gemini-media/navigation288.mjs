import {route296,roles296} from './navigation296.mjs'
import {route294} from './navigation294.mjs'
import {route293} from './navigation293.mjs'
import {route292} from './navigation292.mjs'
import {route291} from './navigation291.mjs'
import {route290,supervisor290} from './navigation290.mjs'
import {route289,directions289} from './navigation289.mjs'
import {createHash} from 'node:crypto'
const prefix='JH288 '
const bad=()=>{throw Error('INVALID_NAVIGATION_288')}
function app(p){
 if(typeof p!=='string'||p.length<5||p.length>128||!/^([a-zA-Z][a-zA-Z0-9_]*\.)+[a-zA-Z][a-zA-Z0-9_]*$/.test(p)||/^(com\.openai\.|com\.koreanlifehub\.)|bank|wallet|pay|auth|password|credential|secure|keyguard|launcher|systemui|packageinstaller|permission|keyboard|inputmethod|dialer|contact|messag|kakao|telegram|whatsapp|camera|gallery|photo|health|medical|patient|finance|stock|trading|mail|remote|accessibility/i.test(p))bad()
 return p
}
export function plan288(input){
 const {pkg,mode='OPEN288',kind='항목',field=mode==='WRITE288'?'초안':undefined,window,source,text}=input
 app(pkg)
 if(!['OPEN288','RECOVER288','SWITCH288','WRITE288','LIVE285'].includes(mode)||!['항목','선택'].includes(kind)||
 typeof field!=='string'||!/^[가-힣a-zA-Z0-9 .·()&,+_-]{1,36}$/.test(field)||!/[가-힣a-zA-Z]/.test(field)||field.trim()!==field||/  |삭제|인증|비밀번호|전송|주문|결제|password|token|delete|submit|[0-9]{7}/i.test(field))bad()
 const req={pkg,mode,kind,field}
 let op=mode
 if(mode==='WRITE288'||mode==='SWITCH288'){
   if(!Number.isInteger(window)||window<0||window>2147483647)bad()
   req.window=window
   if(mode==='WRITE288'){
     if(field!=='초안'||kind!=='항목'||typeof text!=='string'||!/^[가-힣A-Za-z0-9 .,!?'()~·_-]{1,96}$/.test(text)||text.trim()!==text||/  |[0-9 -]{7,}|환자|진료|연락처|비밀|인증|카드|토큰|secret|password|token|otp|pin/i.test(text))bad()
     req.text=text
   }else{if(app(source)===pkg)bad();req.source=source}
   op+='>'+window+'>'+(req.text??req.source)
 }
 if(source!==req.source||text!==req.text||window!==req.window)bad()
 const goal='JH274['+[pkg,op,kind,field].join('|')+']'
 if(goal.length>248)bad()
 return {goal,request288:prefix+JSON.stringify(req),task_digest:'4a48323637274a'+createHash('sha256').update(['JH267/NAV/v1',pkg,0,goal].join('|')).digest('hex').slice(14),mode,field,kind,live:true}
}
function reply(value){return {content:[{type:'text',text:JSON.stringify(value)}]}}
export function wrapNavigation288(name,handler){
 if(name==='life_status')return async function(...args){
   const r=await handler.apply(this,args)
   if(r?.isError||r?.content?.length!==1||r.content[0].type!=='text')return r
   try{
     const v=JSON.parse(r.content[0].text)
     if(!v||v.ok===false||Array.isArray(v)||typeof v!=='object')return r
     const demo=plan288({pkg:'org.example.reader',field:'목차'})
     return {...r,...reply({...v,navigation296:{version:296,goalPrefix:'JH296 ',assistants:Object.keys(roles296),readOnly:true,fields:['assistant','pkg','window','objective'],supervisor:'current-chat'},navigation295:{version:295,goalPrefix:'JH294 ',supervisor:'current-chat',priority:'human-first',voiceStatusDigest:createHash('sha256').update('JH295/VOICE/v1').digest('hex'),voice:'Use only after phone opt-in. Refresh voiceRescue295 before JH295 VOICE <key>. Wait for actual app change.'},navigation294:{version:294,goalPrefix:'JH294 ',supervisor:'current-chat',report:'excerpts294'},navigation293:{version:293,goalPrefix:'JH293 ',supervisor:!!process.env.OPENAI_API_KEY},navigation292:{version:292,manual:true,goalPrefix:'JH292 ',inputs:['pkg','window','objective','supervised'],independentReview:true},navigation291:{version:291,manual:true,goalPrefix:'JH291 ',inputs:['pkg','window','objective'],supervisor:'stalled only'},navigation290:{version:290,manual:true,mode:'HOME290',supervisor:'status'},navigation289:{version:289,goalPrefix:'JH289 ',advice:'ASSIST289',directions:directions289,receiptField:'assistTicket',oneActionPerObservation:true},navigation288:{version:288,tool:'life_android_split_screen_assistant',goalPrefix:prefix,probe:demo.task_digest,modes:['OPEN288','WRITE288','SWITCH288','RECOVER288','LIVE285'],requiresConsent:true}})}
   }catch{return r}
 }
 if(name==='life_android_secure_status')return supervisor290(handler,reply)
 if(name!=='life_android_split_screen_assistant')return handler
 return async function(args,...rest){
   if(typeof args?.goal==='string'&&args.goal.startsWith('JH296 '))return route296(args,reply,a=>handler.call(this,a,...rest))
   if(typeof args?.goal==='string'&&args.goal.startsWith('JH295 ')){
     const m=/^JH295 VOICE ([a-f0-9]{32})$/.exec(args.goal)
     if(!m||args.mode!=='START'||!(/^[a-f0-9]{32}$/).test(args.command_id))return reply({ok:false,code:'INVALID_VOICE_HELP'})
     return handler.call(this,{...args,goal:'JH274[VOICE295|'+m[1]+']'},...rest)
   }
   if(typeof args?.goal==='string'&&args.goal.startsWith('JH294 '))return route294(args,reply,a=>handler.call(this,a,...rest))
   if(typeof args?.goal==='string'&&args.goal.startsWith('JH293 '))return route293(args,reply,a=>handler.call(this,a,...rest))
   if(typeof args?.goal==='string'&&args.goal.startsWith('JH292 '))return route292(args,reply,a=>handler.call(this,a,...rest))
   if(typeof args?.goal==='string'&&args.goal.startsWith('JH291 '))return route291(args,reply,a=>handler.call(this,a,...rest))
   if(typeof args?.goal==='string'&&args.goal.startsWith('JH290 '))return route290(args,reply,a=>handler.call(this,a,...rest))
   if(typeof args?.goal==='string'&&args.goal.startsWith('JH289 '))return route289(args,plan288,reply,a=>handler.call(this,a,...rest))
   if(typeof args?.goal!=='string'||!args.goal.startsWith(prefix))return handler.call(this,args,...rest)
   let p
   try{
     if(args.goal.length>512||!['START','STATUS'].includes(args.mode))bad()
     p=plan288(JSON.parse(args.goal.slice(prefix.length)))
   }catch{return reply({ok:false,code:'INVALID_NAVIGATION_288'})}
   if(args.mode==='STATUS')return reply({ok:true,planOnly:true,task_digest:p.task_digest,version:288})
   return handler.call(this,{...args,goal:p.goal},...rest)
 }
}
