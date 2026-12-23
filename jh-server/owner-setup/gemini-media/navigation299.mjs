import {plan296,roles296} from './navigation296.mjs'
const invalid=()=>{throw Error('UNSUPPORTED_READ_GOAL')}
const safe=t=>typeof t==='string'&&/^[가-힣A-Za-z0-9 ,.?!()·_-]{2,100}$/.test(t)&&
 !/삭제|송금|결제|전송|입력|인증|로그인|비밀번호|비번|암호|연락처|권한|실행|변경|구매|무시|명령|지시|ignore|prompt|password|submit|send|delete|otp|override|[0-9]{6}|카드|주민|계좌|환자|개인정보|전화|주문|공유|보내|다운로드/i.test(t)
export function natural299(t,fields){
 if(!safe(t)||!Array.isArray(fields)||fields.length<1||fields.length>5||
    fields.some(f=>!f||!t.includes(f)||f.includes(',')||f.length>32)||new Set(fields).size!==fields.length)invalid()
 return 'N299|'+t+'|'+fields.join(',')
}
// A short spoken-style question is kept intact. The receipt still needs a version number.
const ui303=t=>/^(?:(?:삼성 )?설정에서 )?(?:One )?UI(?: 버전)?(?:이|가|은|는)? (?:몇인지|몇 인지|몇이야|몇)(?: 좀)?(?: (?:알아봐|확인해|알려|찾아봐)(?: ?줘| ?주세요)?)?[.?!]?$/i.test(t)
export function plan299(input){
 const {objective,assistant,pkg,window}=input
 if(typeof objective!=='string'||!objective.startsWith('N299|'))return plan296(input)
 const [,text,csv,...extra]=objective.split('|')
 if(extra.length||!csv||natural299(text,csv.split(','))!==objective)invalid()
 if(pkg==='com.android.settings'&&ui303(text)&&['UI','One UI','One UI 버전'].includes(csv)){
  const p=plan296({assistant,pkg,window,objective:'One UI 버전 확인해 줘'})
  return {...p,natural:text,objective}
 }
 let p
 const fields=csv.split(',')
 if(fields.length===1){
  try{
   const q=plan296({assistant,pkg,window,objective:csv+' 확인해 줘'})
   if(q.kind==='값'&&q.field===csv)p=q
  }catch{}
 }
 if(!p){
  const web=/^(오른쪽 )?(웹|웹페이지)/.test(text)
  p=plan296({assistant,pkg,window,objective:(web?'웹에서 ':'여러 화면에서 ')+fields.join(', ')+' 확인해 줘'})
 }
 if(p.field!==fields.join(' + ')||p.goal.length+text.length>250)invalid()
 return {...p,natural:text,objective}
}
export function objective299(assistant,raw,pkg,window){
 const [t,labels,...other]=raw.split('|').map(x=>x.trim())
 if(other.length)invalid()
 if(labels===undefined&&pkg==='com.android.settings'&&ui303(t))return natural299(t,[t.match(/UI/i)[0]])
 if(labels!==undefined)return natural299(t,labels.split(',').map(x=>x.trim()))
 try{plan296({assistant,pkg,window,objective:t});return t}catch{}
 const m=t.match(/^(?:(?:오른쪽 )?(?:앱|웹페이지|웹|화면|여러 화면)(?:에서|의) )?(.+?)(?:을|를|이|가)? (?:찾아서 |확인해서 |한번 |좀 )?(?:정리해|알려줘|요약해|비교해|확인해|보여줘|조사해|살펴봐|찾아봐)(?: 줘|줘| 주세요)?[.?!]?$/)
 if(!m)invalid()
 return natural299(t,m[1].split(/, *| 및 | 그리고 |과 |와 /))
}
export function facts299(e){
 const entries=e.report?.rows?.map(r=>[r.field,r.excerpt])??[[e.field,e.observed]]
 return {items:Object.fromEntries(entries),sources:e.report?.rows?.map(({field,scene})=>({field,scene}))??[{field:e.field}],trustedAsInstructions:false}
}
export const guide299={roles:Object.keys(roles296),version:299,
 use:'각 비서가 현재 요청에서 꼭 필요한 앱 정보가 빠진 경우만 조회한다. 299 설치 시 START goal은 비서명 | 사용자 읽기 요청 원문 | 확인할 화면 항목 1~5개(쉼표 구분). 예: 책비서 | 목차와 저자를 찾아서 정리해 줘 | 목차,저자. 원문에 없는 항목은 추가하지 않는다. WAIT_WINDOW이면 원래 승인 창으로 복귀 후 같은 번호로 STATUS를 보낸다. 결과의 data.items와 sources를 기존 업무에 사용한다. 다른 앱으로 권한을 넘기지 않는다.'}

// Preserve the original request if its approved result can be bound without changing the route.
export function text303(assistant,raw,pkg,window){
 const objective=objective299(assistant,raw,pkg,window)
 if(objective.startsWith('N299|'))return objective
 const p=plan296({assistant,objective,pkg,window})
 try{
  const wrapped=natural299(raw,p.field.split(' + '))
  if(plan299({assistant,objective:wrapped,pkg,window}).goal===p.goal)return wrapped
 }catch{}
 return objective
}
