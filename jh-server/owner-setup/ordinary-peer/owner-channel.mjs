import {createHash,randomBytes} from 'node:crypto';
import {GoogleOwnerVerifier} from '../owner-enrollment/owner-enrollment.mjs';
import {openPeerService} from './peer-service.mjs';

import {withOwnerPin} from './owner-pin-page.mjs';
import {roleIds} from './role-catalog.mjs';
import {workInputSchema} from './role-calculations.mjs';

const cookieName='__Host-jh-peer';
const random=()=>randomBytes(32).toString('hex');
const fields=['response_type','client_id','redirect_uri','code_challenge','code_challenge_method','resource','scope','state'];
const digest=params=>createHash('sha256').update(JSON.stringify(fields.map(k=>params[k]??null))).digest('hex');
const esc=value=>String(value).replace(/[&"<>'`]/g,c=>({'&':'&amp;','"':'&quot;','<':'&lt;','>':'&gt;',"'":'&#39;','`':'&#96;'}[c]));
const claimsKey='peer59';
const reasons=new Map([
  ['PEER_ORIGIN_NULL','ORIGIN_NULL'],['PEER_ORIGIN_MISSING','ORIGIN_MISSING'],
  ['PEER_ORIGIN_MISMATCH','ORIGIN_MISMATCH'],['PEER_COOKIE','BROWSER_COOKIE'],
  ['PEER_CHALLENGE','CHALLENGE_MISSING'],['PEER_EXPIRED','CHALLENGE_EXPIRED'],
  ['PIN_FLOW','REQUEST_EXPIRED'],['PEER_BINDING','REQUEST_BINDING'],['PEER_OWNER','IDENTITY_POLICY'],
  ['owner_not_authorized','IDENTITY_POLICY'],['identity_token_invalid','IDENTITY_FORMAT'],
  ['identity_verification_failed','IDENTITY_VERIFICATION'],['identity_time_invalid','IDENTITY_TIME'],
  ['identity_nonce_mismatch','IDENTITY_NONCE']
]);
function reject(code){throw Object.assign(Error('Owner verification failed'),{code});}
export function rejectOwnerVerification(res,error){
  const reason=reasons.get(error?.code)??'VERIFICATION_FAILED';
  console.warn('JH_PEER_OWNER_VERIFY_REJECT '+reason);
  res.writeHead(403,{'cache-control':'no-store','content-type':'text/plain; charset=utf-8'})
    .end('소유자 확인을 완료하지 못했습니다. 앱을 다시 연결해 주세요. 확인 코드 '+reason);
}
export function createOwnerChannel(config,{verifier=new GoogleOwnerVerifier({clientId:config.googleWebClientId,allowedSubjects:[config.ownerSubject],allowedPresenters:config.allowedPresenterClientIds}),
  peer=openPeerService({config,noticeJson:process.env.JH_PEER_PREPARATION_NOTICE_JSON}),clock=Date.now,pinKey}={}){
  const challenges=new Map();
  function page(res,params,isAllowedCallback,pinSetup){
    // The host supplies the same callback validator used during authorization.
    // Use the single canonical URL of this grant, without a host-wide wildcard.
    let formAction="'self'";
    const rawCallback=params.redirect_uri;
    if(typeof rawCallback==='string'&&isAllowedCallback?.(rawCallback)){
      const url=new URL(rawCallback);
      if(url.href===rawCallback&&!url.username&&!url.password&&!url.search&&!url.hash)
        formAction+=' '+url.href;
    }
    const now=clock();
    for(const [key,value] of challenges)if(value.expires<=now)challenges.delete(key);
    if(challenges.size>=1024){res.writeHead(429,{'cache-control':'no-store'}).end();return;}
    const cookie=random(),nonce=random(),script=random();
    challenges.set(cookie,{nonce,request:digest(params),expires:now+5*60*1000});
    const inputs=fields.filter(k=>params[k]!==undefined)
      .map(k=>'<input type="hidden" name="'+k+'" value="'+esc(params[k])+'">').join('');
    const setup = pinSetup === 'enroll' || pinSetup === 'reset';
    const prompt = setup ? (pinSetup === 'reset' ? 'JH 전용 PIN을 다시 정하려면 등록된 소유자 계정으로 확인하세요.' : '처음 한 번만 등록된 소유자 계정으로 확인한 뒤, 병원과 집에서 쓸 JH 전용 PIN을 정하세요.') : '준비비서의 비공개 안내를 확인하려면 등록된 Google 계정으로 연결하세요.';
    const html='<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'+
      '<title>개인 비서 연결</title><h1>개인 비서 연결</h1><p>'+prompt+'</p>'+
      '<form id="owner" method="post" action="/oauth/authorize">'+inputs+(setup?'<input type="hidden" name="pin_owner_setup" value="yes">':'')+'<input type="hidden" name="peer_proof"></form>'+
      '<div id="g_id_onload" data-client_id="'+esc(config.googleWebClientId)+'" data-nonce="'+nonce+'" data-callback="jhVerify" data-auto_prompt="false"></div>'+
      '<div class="g_id_signin" data-type="standard"></div><script nonce="'+script+'">window.jhVerify=function(r){const f=document.getElementById("owner");f.elements.peer_proof.value=r.credential;f.submit();};</script>'+
      '<script async src="https://accounts.google.com/gsi/client"></script>'+
      '<form method="post" action="/oauth/authorize">'+inputs+'<p><button>기존 기능만 연결</button></p></form></html>';
    res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','referrer-policy':'strict-origin',
      'x-frame-options':'DENY','x-content-type-options':'nosniff','cross-origin-opener-policy':'same-origin-allow-popups',
      'content-security-policy':"default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action "+formAction+"; script-src 'nonce-"+script+"' https://accounts.google.com/gsi/client; frame-src https://accounts.google.com; connect-src https://accounts.google.com/gsi/; style-src https://accounts.google.com/gsi/style 'unsafe-inline'; img-src data: https://accounts.google.com",
      'set-cookie':cookieName+'='+cookie+'; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=300'}).end(html);
  }
  async function verify(req,params){
    if(!Object.hasOwn(params,'peer_proof'))return null;
    const origin=req.headers.origin;
    if(!origin)reject('PEER_ORIGIN_MISSING');
    if(origin==='null')reject('PEER_ORIGIN_NULL');
    if(origin!==config.serverOrigin)reject('PEER_ORIGIN_MISMATCH');
    const cookies=String(req.headers.cookie??'').split(';').map(s=>s.trim()).filter(s=>s.startsWith(cookieName+'='));
    if(cookies.length!==1)reject('PEER_COOKIE');
    const cookie=cookies[0].slice(cookieName.length+1);
    const c=challenges.get(cookie);
    challenges.delete(cookie);
    if(!c)reject('PEER_CHALLENGE');
    if(c.expires<=clock())reject('PEER_EXPIRED');
    if(c.request!==digest(params))reject('PEER_BINDING');
    const verified=await verifier.verify(params.peer_proof,c.nonce);
    if(verified.accountDigest!==config.accountDigest)reject('PEER_OWNER');
    return {owner:config.accountDigest,aud:config.serverOrigin,client:params.client_id,resource:params.resource,notebookGrant:random()};
  }
  function accepted(claims,params,refresh=false){
    if(!claims)return true;
    return (!pin || pin.active(claims))&&claims.owner===config.accountDigest&&claims.aud===config.serverOrigin&&claims.client===params.client_id&&
      ((refresh&&!params.resource)||claims.resource===params.resource);
  }
  function current(req,records,hash,scope){
    const auth=req?.headers?.authorization;
    if(typeof auth!=='string'||!auth.startsWith('Bearer ')||auth.length>1024)return null;
    const row=records.get(hash('oauth-access|'+auth.slice(7)));
    if(!row||row.expiresAt<=clock()||row.scope!==scope)return null;
    const claims=row[claimsKey];
    return (!pin || pin.active(claims))&&claims?.owner===config.accountDigest&&claims.aud===config.serverOrigin?claims:null;
  }
  function currentNotebookSession(req,records,hash,scope){
    const claims=current(req,records,hash,scope);
    if(!claims)return null;
    // Existing owner grants remain private to their current access token.
    return {...claims,notebookGrant:claims.notebookGrant??hash('notebook-existing-grant|'+req.headers.authorization)};
  }
  function register(z,registerTool,session){
    registerTool('jh_ask_peer',{title:'같은 대화에서 JH 동료에게 묻기',
      description:'같은 대화에서 requester(주담당)가 actor(동료)를 선택합니다. 준비비서는 행사 공지, 통비서(statistics)는 행사 등록 인원 질문에서만 등록 집계를 조회합니다. 그 밖의 통계 질문은 requester를 지정하고 현재 대화의 자료로 별도 역할 작업을 수행합니다. 가격·쇼핑·매출·청구서·정리·편비서는 해당 workInput으로 계산합니다. photo는 현재 제공된 관찰표의 ref·match·captureTimeMs(UTC 밀리초)·detail로 마지막으로 확인된 기록을 정리합니다. 이전 입력 목록에서 photo 양식이 없으면 workInput을 생략하고 질문 마지막 별도 줄에 JH_PHOTO_OBSERVATIONS_V1= 뒤에 같은 관찰 배열 JSON을 넣습니다. 역비서(history)는 제공된 서기 연대표 두 개를 비교합니다. workInput.periods는 label,start,end를 가진 두 행이며 미상 연도는 null입니다. 공문비서(official_document)는 제공된 안내 원문과 정정 관계에서 대상·기한·제출처만 확인합니다. workInput은 noticeId와 documents(각 ref,noticeId,text 및 정정 시 corrects,mode=amend 또는 replace)입니다. 형식이 없는 기존 방은 workInput 없이 질문 마지막 별도 줄에 JH_HISTORY_PERIODS_V1= 뒤에 연대표 배열 또는 JH_NOTICE_V1= 뒤에 안내 객체를 JSON으로 넣습니다. 관비서(government_services)는 주어진 요구서류와 보유목록만 대조하며 workInput에 requirements,documents를 받습니다. 응비서(nostalgia)는 명시된 출생연도 birthYear와 records(각 label,year)로 당시 세는나이를 계산합니다. 이 형식이 없으면 두 역할 각각 마지막 줄에 JH_DOCUMENT_LIST_V1= 또는 JH_NOSTALGIA_AGES_V1= 뒤에 전체 입력을 한 줄 JSON으로 보냅니다. 약비서(medication)는 leafletItems와 leaflets로 제공된 두 복약 안내문에서 항목의 원문을 대조합니다. 열비서(tropical_trading)는 ruleName과 ruleRecords로 제공된 규칙의 원문과 명시적 정정·철회를 대조합니다. 구형 도구는 질문 마지막 줄에 각각 JH_MEDICATION_LEAFLETS_V1= 또는 JH_TRADING_RULE_V1=과 입력 JSON을 보냅니다. 보험비서(insurance)는 policyItems와 excerpts로 두 약관 발췌의 항목별 문구·조건을 대조합니다. 에비서(personal)는 preferenceQuery와 preferenceRecords로 기본 선호와 해당 회차에 적용할 지시를 구분합니다. 두 기능은 제공된 기록만 읽습니다. 구형 도구는 질문 마지막 줄에 각각 JH_INSURANCE_EXCERPTS_V1= 또는 JH_PREFERENCE_REVISIONS_V1=과 전체 자료 JSON을 사용합니다. 제공된 촬영 계획은 카비서(camera)의 cameraCriteria와 plans, 음향 설정 메모는 이비서(audio)의 audioItems와 presets로 대조합니다. 이는 촬영·장치 상태 읽기·EQ 변경이 아닙니다. 구형 클라이언트는 각각 JH_CAMERA_PLANS_V1= 또는 JH_AUDIO_PRESETS_V1= 뒤 한 줄 JSON을 질문 끝에 붙입니다. 먹비서(food)는 menuItems와 menus를 받아 두 메뉴의 원문을 비교합니다. 예약비서(reservation)는 window와 slots로 명시된 날짜와 시작·종료 조건만 비교합니다. 기존 도구에 이 형식이 없으면 질문 끝에 각각 JH_MENU_TERMS_V1= 또는 JH_RESERVATION_TIMES_V1= 뒤에 전체 자료를 한 줄 JSON으로 보냅니다. 수리비서(repair)는 scopeItems와 quotes로 두 수리 견적의 포함·제외·별도 비용·미기재를 대조합니다. 제안비서(suggestion)는 route와 workRecords로 제공 기록에서 같은 방향·상황의 독립 실제 업무와 확인된 이득을 대조합니다. 이미 같은 task인 재요청은 한 건입니다. 구형 질문 마지막 줄은 각각 JH_REPAIR_QUOTES_V1= 또는 JH_COOPERATION_REVIEW_V1= 뒤에 전체 자료 객체를 보냅니다. pricing은 같은 상품의 원화 견적, billing은 동일 기간의 확정 원화 금액입니다. 현재 대화에 제공된 자료만 전달합니다. awaiting_role_work이면 현재 대화 안에서 지정된 역할로 실제 작업 후 jh_return_peer를 호출합니다. 인계만으로 회신 완료가 되지 않습니다.',
      inputSchema:{actor:z.enum(roleIds),requester:z.enum(roleIds).optional(),workInput:workInputSchema.optional(),question:z.string().min(1).refine(s=>Array.from(s).length<=2200),purpose:z.string().min(1).refine(s=>Array.from(s).length<=240),
        retryKey:z.string().regex(/^[a-zA-Z0-9_-]{16,96}$/).optional()},
      annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}},
      args=>peer.ask(args,session));
    registerTool('jh_return_peer',{title:'같은 대화에서 동료가 작성한 회신 접수',
      description:'대기 중인 요청에 지정된 비서로 실제 처리한 결과를 전달합니다. returnToken은 내부 표식입니다. 외부 기능 결과에는 민감 정보가 없는 출처 식별자가 필요합니다. 자료·권한 부족은 unavailable로 표시합니다.',
      inputSchema:{requestRef:z.string().uuid(),returnToken:z.string().regex(/^[a-f0-9]{64}$/),actor:z.enum(roleIds),requester:z.enum(roleIds),
        text:z.string().min(1).max(1024),basis:z.enum(['conversation_material','published_role_work','authorized_tool_result','unavailable']),
        sourceRef:z.string().min(1).max(192).optional()},
      annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}},
      args=>peer.accept(args,session));
  }
  const channel={page,verify,accepted,current,currentNotebookSession,register};
  const pin=pinKey && withOwnerPin(channel,config,pinKey,clock);
  return pin ? {...channel,...pin} : channel;
}
