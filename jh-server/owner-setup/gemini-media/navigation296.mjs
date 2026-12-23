import {goal294,report294} from './navigation294.mjs'
import {goal292,allowed292} from './navigation292.mjs'
import {createHash} from 'node:crypto'
// Role is attribution only. It never expands device or goal permissions.
export const roles296=Object.freeze({
  "인비서": "person",
  "뉴비서": "news",
  "역비서": "history",
  "응비서": "nostalgia",
  "통비서": "statistics",
  "책비서": "book",
  "그비서": "art",
  "자비서": "nature",
  "공비서": "learning",
  "영비서": "video",
  "편비서": "photo",
  "카비서": "camera",
  "이비서": "audio",
  "여비서": "travel",
  "날씨비서": "weather",
  "대안비서": "contingency",
  "먹비서": "food",
  "예약비서": "reservation",
  "쇼핑비서": "shopping",
  "바비서": "pricing",
  "딴비서": "critique",
  "공문비서": "official_document",
  "관비서": "government_services",
  "청구서비서": "billing",
  "보험비서": "insurance",
  "약비서": "medication",
  "매출비서": "revenue",
  "열비서": "tropical_trading",
  "수리비서": "repair",
  "아이디어비서": "idea",
  "청비서": "cleanup",
  "설비서": "guide",
  "준비비서": "preparation",
  "쇼비서": "reflection",
  "비서관리비서": "assistant_management",
  "에비서": "personal",
  "퍼비서": "evidence",
  "깃비서": "open_source",
  "개발비서": "development",
  "제안비서": "suggestion",
  "인계비서": "jh-ingyebiseo"
})
export function plan296({assistant,pkg,window,objective,...extra}){
 if(!Object.hasOwn(roles296,assistant)||typeof assistant!=='string'||Object.keys(extra).length||
   typeof objective!=='string'||typeof pkg!=='string'||!Number.isSafeInteger(window)||window<0)throw Error('INVALID_HANDOFF')
 const input={pkg,window,objective,supervised:true}
 const p=/^(?:오른쪽 )?(?:웹페이지|웹|앱|여러 화면)(?:에서|의)? /.test(objective.trim())?goal294(input):goal292(input)
 if(!['GOAL292','GOAL294'].includes(p.mode))throw Error('UNSUPPORTED_READ_GOAL')
 const request288='JH296 '+JSON.stringify({assistant,...{pkg,window,objective}})
 if(request288.length>360)throw Error('INVALID_HANDOFF')
 return Object.freeze({...p,request288,assistant,window,objective})
}
export function route296(args,reply,dispatch){
 let p
 try{
  if(args.goal.length>360||!['START','STATUS'].includes(args.mode))throw Error()
  p=plan296(JSON.parse(args.goal.slice(6)))
 }catch{return reply({ok:false,code:'UNSUPPORTED_READ_GOAL'})}
 if(args.mode==='STATUS')return reply({ok:true,planOnly:true,version:296,assistant:p.assistant,task_digest:p.task_digest,kind:p.kind,field:p.field})
 return dispatch({...args,goal:p.goal})
}
export function verdict296(plan,command,voice){
 const unknown='UNCONFIRMED'
 if(!plan||!voice||!/^[a-f0-9]{32}$/.test(command)||!Object.hasOwn(roles296,plan.assistant))return unknown
 const expected=createHash('sha256').update('JH277/BIND/v1|'+command+'|'+plan.task_digest).digest('hex')
 const r=voice.navReceipt
 if(voice.directCommandMatched!==true||voice.directCommandProof!==expected||voice.directTaskDigest!==plan.task_digest||
    !r||r.app!==plan.pkg||r.window!==plan.window||r.route284!==plan.mode||r.goal!=='ROUTE274'||!Number.isSafeInteger(r.id)||r.id<1||
    r.conflicts296!==0)return unknown
 const ended=r.ended===true&&voice.sessionActive===false
 if(ended&&r.verdict296==='FAILED'&&r.goalVerified===false&&['LINK_SCOPE_CHANGED','ROUTES_EXHAUSTED','TARGET_GONE'].includes(r.liveStop))return 'FAILED'
 if(!(ended||r.ended===false&&voice.sessionActive===true&&r.continuity295==='RESULT_READY')||
    r.verdict296!=='VERIFIED'||r.phase!=='VERIFIED'||r.stopStage!=='VERIFIED'||r.goalVerified!==true||
    (r.resultWindow!==plan.window&&!(Number.isSafeInteger(r.resultWindow)&&r.resultWindow>=0&&
      r.active301===r.resultWindow&&Number.isInteger(r.changes301)&&r.changes301>0&&r.changes301<=24))||r.liveStop!==''||r.readSource!=='LIVE_TREE'||r.proof!=='LIVE_'+plan.kind||
    !Number.isInteger(r.liveActions)||r.liveActions<0||r.liveActions>16||typeof r.observed!=='string'||!r.observed.trim())return unknown
 return verifyValue300(plan,r)
}
export function verifyValue300(plan,r){
 const unknown='UNCONFIRMED'
 if(plan.mode==='GOAL294'){
  const report=report294(plan,r.evidence293,r.excerpts294)
  if(!report?.complete||report.rows.some(x=>x.excerpt.trim().toLowerCase()===x.field.toLowerCase()))return unknown
 }
 if(plan.kind==='값'){
  if(r.observed.length>64||/[<>@|\r\n]|:\/\//.test(r.observed))return unknown
  if(plan.field==='홈페이지'&&!homeValues.has(r.observed))return unknown
  if(['One UI 버전','Android 버전','안드로이드 버전'].includes(plan.field)&&!/^[1-9][0-9]?(?:[.][0-9]{1,2}){0,2}$/.test(r.observed))return unknown
  if(r.observed===plan.field||!allowed292(plan.field,r.observed))return unknown
 }else if(r.observed!==plan.field)return unknown
 return 'VERIFIED'
}

const homeValues=new Set(['빠른 실행','빠른 실행 페이지','현재 페이지','기본 페이지','기본 홈페이지','새 탭 페이지','새 탭','빈 페이지','사용자 지정','사용자 설정','직접 입력','다른 웹페이지','Quick access','Default homepage','Current page','Custom page','Blank page','사용자 지정 주소'])
