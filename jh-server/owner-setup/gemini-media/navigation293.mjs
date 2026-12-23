import {createHash} from 'node:crypto'
import {goal292} from './navigation292.mjs'
export function goal293({objective,pkg,window,supervised=false}){
 if(typeof objective!=='string'||objective.length>120||typeof supervised!=='boolean')throw Error('INVALID_OBJECTIVE')
 const m=objective.trim().match(/^(?:오른쪽 )?(웹|웹페이지|앱|여러 화면)(?:에서|의)? (.+?) (?:모두 |각각 )?(?:찾아서 |찾아 |확인해서 )?(?:보고해|종합해|정리해|확인해|보고서로 정리해) ?(?:줘|주세요)[.]?$/)
 if(!m)throw Error('REPORT_OBJECTIVE_REQUIRED')
 const kind=m[1].startsWith('웹')?'웹':'종합'
 if(kind==='웹'&&!['com.sec.android.app.sbrowser','com.android.chrome','org.mozilla.firefox'].includes(pkg))throw Error('MANUAL_PAIR_REQUIRED')
 const fields=m[2].replace(/(?:을|를)$/,'').split(/(?:, *| 및 | 그리고 |와 |과 )/)
 const field=fields.join(' + ')
 if(fields.length>5||field.length>60||new Set(fields).size!==fields.length||fields.some(f=>!f||f==='홈페이지'||/[+|]|무시|실행|지시|송금|입력|삭제|변경|이메일|전화|암호|보안|권한|카드|비밀번호|주소|인증|로그인|연락처|계정|저장|구매|명령|ignore|prompt|password/i.test(f)||goal292({pkg,window,objective:f+' 항목 확인해 줘'}).field!==f))throw Error('INVALID_REPORT_FIELDS')
 const mode='GOAL293',goal='JH274['+pkg+'|'+mode+'>'+window+'>'+(supervised?'S':'L')+'|'+kind+'|'+field+']'
 const task_digest='4a48323637274a'+createHash('sha256').update(['JH267/NAV/v1',pkg,0,goal].join('|')).digest('hex').slice(14)
 return {pkg,mode,kind,field,goal,task_digest,live:true,request288:'JH293 '+JSON.stringify({pkg,window,objective,supervised})}
}
export function report293(p,evidence){
 const fields=p.field.split(' + '),ids=typeof evidence==='string'?evidence.split(','):[]
 if(ids.length!==fields.length||ids.some(n=>!/^\d{1,5}$/.test(n)))return null
 const rows=fields.map((field,i)=>({field,scene:+ids[i]}))
 const found=rows.filter(x=>x.scene>0)
 return {complete:found.length===rows.length,rows,summary:fields.length+'개 중 '+found.length+'개 확인. '+rows.map(x=>x.field+' '+(x.scene?'관찰 '+x.scene+'에서 확인':'미확인')).join(', ')}
}
export function route293(args,reply,dispatch){
 let p
 try{
  if(args.goal.length>360||!['STATUS','START'].includes(args.mode))throw Error()
  const {pkg,window,objective,supervised,...rest}=JSON.parse(args.goal.slice(6))
  if(Object.keys(rest).length)throw Error()
  p=goal293({pkg,window,objective,supervised})
 }catch{return reply({ok:false,code:'INVALID_REPORT'})}
 if(args.mode==='STATUS')return reply({ok:true,planOnly:true,version:293,task_digest:p.task_digest,supervisor:!!process.env.OPENAI_API_KEY})
 return dispatch({...args,goal:p.goal})
}
