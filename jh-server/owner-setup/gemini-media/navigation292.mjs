import {createHash} from 'node:crypto'
import {goal291} from './navigation291.mjs'
const bad=()=>{throw Error('UNSUPPORTED_READ_GOAL')}
const settings='com.android.settings',browser='com.sec.android.app.sbrowser',chrome='com.android.chrome'
const names=new Map([['삼성 인터넷',browser],['삼성 설정',settings],['설정',settings],['Chrome',chrome],['크롬',chrome],['삼성 시계','com.sec.android.app.clockpackage'],['시계','com.sec.android.app.clockpackage']])
const searchable=new Set([settings,'com.sec.android.app.clockpackage','com.google.android.deskclock','org.wikipedia','com.sec.android.daemonapp','com.google.android.apps.weather','com.google.android.youtube'])
const units=['화면 자동 꺼짐 시간','글자 크기','배터리 잔량','배터리 수준']
const engines=new Set(['Google','Bing','Yahoo','DuckDuckGo','Naver','NAVER','Daum','네이버','다음','구글'])
export function allowed292(field,value){
 if(field==='검색엔진')return engines.has(value)
 if(units.includes(field))return /^(?:100|[1-9]?[0-9]) ?%$|^[1-9][0-9]{0,2} ?(?:초|분|시간|pt|sp)$/.test(value)
 return true
}
export function goal292({objective,pkg,window,supervised=false}){
 if(typeof supervised!=='boolean'||typeof objective!=='string'||objective.length>130||/[\r\n\[\]|<>+@:/]/.test(objective))bad()
 const parse=objective=>goal291({pkg,window,objective})
 parse('도움말 항목 확인해 줘')
 let s=objective.trim().replace(/ +/g,' ').replace(/^오른쪽( 앱)?(에서|의)? /,'')
 for(const [name,p] of names)if(s.startsWith(name+'에서 ')||s.startsWith(name+'의 ')||s.startsWith(name+' ')){
   if(pkg!==p)throw Error('MANUAL_PAIR_REQUIRED')
   s=s.slice(name.length).replace(/^(에서|의)? /,'');break
 }
 s=s.replace(/^지금 /,'현재 ').replace(/(확인|조회|검색)해 ?줄래[?]?$/,'$1해 줘').replace(/좀 봐 ?줘[.]?$/,'확인해 줘').replace(/알려 ?줄래[?]?$/,'알려 줘').replace(/검색 엔진/g,'검색엔진')
 let field,kind,search=false
 const list=s.match(/^(.+?)(?: 항목)?(?:이|가|을|를)? (?:둘 다 |모두 |다 |같이 )?(?:있는지 |보이는지 )?(?:확인해|찾아|알려) ?(?:줘|주세요)[.?]?$/)
 const parts=list?.[1].split(/(?:, ?| 그리고 | 및 |와 |과 |하고 )/)
 const find=s.match(/^(?:앱 내에서 |앱에서 )?([가-힣A-Za-z ]{1,24}?)(?:을|를)? 검색(?:해서 찾아|해서 확인해|해) ?(?:줘|주세요)[.?]?$/)
 const value=s.match(/^(?:현재 |기본 )?(검색엔진|화면 자동 꺼짐 시간|글자 크기|배터리 잔량|배터리 수준)(?:의)?(?: 설정값| 값)?(?:이|가|을|를|은|는)? ?(?:뭔지 |무엇인지 |얼마인지 |어떻게 되어 있는지 )?(?:확인해|알려|조회해|보여) ?(?:줘|주세요)[.?]?$/)
 if(find){
   if(!searchable.has(pkg))bad()
   field=find[1];kind='항목';search=true
   if(field==='홈페이지'||parse(field+' 항목 확인해 줘').field!==field)bad()
 }else if(parts?.length>1){
   if(parts.length>3||new Set(parts).size!==parts.length||parts.some(f=>f==='홈페이지'||parse(f+' 항목 확인해 줘').field!==f))bad()
   field=parts.join(' + ');kind='목록'
 }else if(value){
   field=value[1];kind='값'
   if(field==='검색엔진'?![chrome,browser].includes(pkg):pkg!==settings)throw Error('MANUAL_PAIR_REQUIRED')
 }else{
   if(/,| 및 | 그리고 |검색해|모두 |둘 다 |하고 |와 |과 /.test(s))bad()
   ;({field,kind}=parse(s))
 }
 if(field.length>60||/비번|민감|개인정보|계좌|환자|암호|카드|주민|인증|지워|보내|결제|주문|송금|전화|다운로드|공유|구독|\d{7}/.test(field))bad()
 const mode='GOAL292',goal='JH274['+pkg+'|'+mode+'>'+window+'>'+(supervised?'S':'L')+(search?'>Q':'')+'|'+kind+'|'+field+']'
 const task_digest='4a48323637274a'+createHash('sha256').update(['JH267/NAV/v1',pkg,0,goal].join('|')).digest('hex').slice(14)
 return {pkg,mode,kind,field,goal,task_digest,live:true,request288:'JH292 '+JSON.stringify({pkg,window,objective,supervised})}
}
export function route292(args,reply,dispatch){
 let p
 try{
  if(args.goal.length>360||!['STATUS','START'].includes(args.mode))bad()
  const {pkg,window,objective,supervised,...rest}=JSON.parse(args.goal.slice(6))
  if(Object.keys(rest).length)bad()
  p=goal292({pkg,window,objective,supervised})
 }catch(e){return reply({ok:false,code:e.message==='MANUAL_PAIR_REQUIRED'?e.message:'UNSUPPORTED_READ_GOAL'})}
 if(args.mode==='STATUS')return reply({ok:true,planOnly:true,version:292,task_digest:p.task_digest,field:p.field,kind:p.kind})
 return dispatch({...args,goal:p.goal})
}
