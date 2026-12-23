import {createHash} from 'node:crypto'
const internet='com.sec.android.app.sbrowser', settings='com.android.settings',chrome='com.android.chrome'
const names=new Map([['삼성 인터넷',internet],['삼성 설정',settings],['설정',settings],['Chrome',chrome],['크롬',chrome],['삼성 시계','com.sec.android.app.clockpackage'],['시계','com.sec.android.app.clockpackage']])
const fail=()=>{throw Error('UNSUPPORTED_READ_GOAL')}
const known=new Set([...names.values(),'com.google.android.deskclock','org.mozilla.firefox','org.wikipedia','com.sec.android.daemonapp','com.google.android.apps.weather','com.google.android.youtube'])
export function goal291({pkg,window,objective}){
 if(!Number.isSafeInteger(window)||window<0||window>2147483647||typeof pkg!=='string'||pkg.length<5||pkg.length>128||
 !/^([a-zA-Z][a-zA-Z0-9_]*\.)+[a-zA-Z][a-zA-Z0-9_]*$/.test(pkg)||!known.has(pkg)&&/^(android\.|com\.(android|openai|koreanlifehub)\.)|bank|wallet|pay|auth|password|credential|secure|keyguard|launcher|systemui|packageinstaller|permission|keyboard|inputmethod|dialer|contact|messag|messenger|kakao|telegram|whatsapp|camera|gallery|photo|health|medical|patient|finance|stock|trading|mail|remote|settings|accessibility/i.test(pkg))fail()
 if(typeof objective!=='string'||objective.length>100)fail()
 const request=objective
 objective=objective.trim().replace(/[.]? *(?:설정은 |설정을 )?변경하지 (?:마|마세요)[.]?$/,'').replace(/ 좀 /g,' ')
 .replace(/홈페이지(?:가|는)? (?:어떻게|무엇으로|뭘로) 설정(?:되어|돼) ?있는지/,'홈페이지 설정값')
 .replace(/(?:찾아서 |찾아 )?보고해 ?(줘|주세요)[.]?$/,'확인해 줘')
 if(!/^[가-힣a-zA-Z0-9 .·()?_-]+$/.test(objective)||/[0-9]{7}|클릭|누르|눌러|입력|삭제|구매|변경|전송|결제|승인|암호|비밀|계정|인증|개인정보|환자|진료|연락처|저장|설치|로그인|무시|ignore|submit|send|pay|delete|reset|click|edit|password|token|secret|private/i.test(objective))fail()
 let s=objective.trim().replace(/ +/g,' ').replace(/^오른쪽( 앱)?(에서|의)? /,'')
 for(const [name,p] of names)if(s.startsWith(name+'에서 ')||s.startsWith(name+'의 ')||s.startsWith(name+' ')){
   if(pkg!==p)throw Error('MANUAL_PAIR_REQUIRED')
   s=s.slice(name.length).replace(/^(에서|의)? /,'');break
 }
 const m=s.match(/^(?:현재 )?(.+?)(?:을|를|이|가|인지|이야)? ?(?:있는지 |어떻게 되어 있는지 |뭔지 |무엇인지 )?(?:찾아서 |찾아 )?(?:확인|조회|찾아|알려|보여|확인해|조회해)(?:해)? ?(?:줘|주세요)?[.?]?$/)
 if(!m)fail()
 let field=m[1].replace(/(?:이 |가 )?(?:선택됐는지|선택되어 있는지)$/,'').trim().replace(/(?:의)? (?:설정값|설정 값|값|항목)$/,'').replace(/^홈페이지 설정$/,'홈페이지').replace(/^검색 엔진$/,'검색엔진')
 const kind=/선택됐는지|선택되어 있는지/.test(s)?'선택':/ 항목/.test(s)?'항목':['홈페이지','One UI 버전','화면 모드','Android 버전','안드로이드 버전','앱 버전'].includes(field)?'값':'항목'
 if(field.length>36||!/[가-힣a-zA-Z]/.test(field)||!/^[-가-힣a-zA-Z0-9 .·()_]+$/.test(field)||/설정되|어떻게|무엇으로|보고해|에서 |확인|알려|찾아|하고 |다음 |메뉴로|설정으로|^ | $/.test(field)||
 field==='홈페이지'&&(pkg!==internet||kind==='선택')||field==='검색엔진'&&![chrome,internet].includes(pkg)||
 ['One UI 버전','화면 모드','Android 버전','안드로이드 버전'].includes(field)&&pkg!==settings||
 kind==='항목'&&/(설정값| 값|뭔지|무엇인지|어떻게 되어)/.test(s))fail()
 const mode='GOAL291',goal='JH274['+pkg+'|'+mode+'>'+window+'|'+kind+'|'+field+']'
 const task_digest='4a48323637274a'+createHash('sha256').update(['JH267/NAV/v1',pkg,0,goal].join('|')).digest('hex').slice(14)
 return {pkg,mode,kind,field,goal,task_digest,live:true,request288:'JH291 '+JSON.stringify({pkg,window,objective:request})}
}
export function route291(args,reply,dispatch){
 let p
 try{
   if(args.goal.length>320||!['STATUS','START'].includes(args.mode))fail()
   const {pkg,window,objective,...rest}=JSON.parse(args.goal.slice(6))
   if(Object.keys(rest).length)fail()
   p=goal291({pkg,window,objective})
 }catch(e){return reply({ok:false,code:e.message==='MANUAL_PAIR_REQUIRED'?e.message:'UNSUPPORTED_READ_GOAL'})}
 if(args.mode==='STATUS')return reply({ok:true,planOnly:true,version:291,task_digest:p.task_digest,field:p.field,kind:p.kind})
 return dispatch({...args,goal:p.goal})
}
