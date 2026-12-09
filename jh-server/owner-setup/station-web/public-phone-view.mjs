import {phoneId,phoneEventId,phoneReasons,normalizePhoneFrame} from './phone-contract.mjs';
import {PUBLIC_PHONE_PATH,normalizePublicPhoneAction} from './public-phone-contract.mjs';

const plain=value=>!!value&&Object.getPrototypeOf(value)===Object.prototype;
const exact=(value,keys)=>plain(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
const states=new Set(['needs_user','working','returned','closed','outcome_unknown','expired','worker_unavailable','unavailable']);
const jobs=new Set(['claimed','completed','needs_user','outcome_unknown','failed','expired','result_expired','job_unavailable']);
const reasons=new Set(phoneReasons);
const unavailable=()=>({status:'unavailable',reason:'phone_unavailable'});

export function publicSearchPhoneView(raw,id,expiresAt) {
  if(!plain(raw)||!states.has(raw.status)||(raw.channelId!=null&&raw.channelId!==id))return unavailable();
  const value={status:raw.status,kind:'public_web',channelId:id,expiresAt};
  if(reasons.has(raw.reason))value.reason=raw.reason;
  if(raw.revision!=null){if(!Number.isSafeInteger(raw.revision)||raw.revision<1)return unavailable();value.revision=raw.revision;}
  if(raw.job!=null){if(!plain(raw.job)||!phoneEventId(raw.job.jobId)||!jobs.has(raw.job.status))return unavailable();
    value.job={jobId:raw.job.jobId,status:raw.job.status};}
  if(raw.pending!=null){if(!plain(raw.pending)||!['queued','claimed'].includes(raw.pending.status)||!phoneEventId(raw.pending.commandId))return unavailable();
    value.pending={status:raw.pending.status,commandId:raw.pending.commandId};}
  if(raw.frame!=null&&raw.status==='needs_user'){
    const frame=normalizePhoneFrame(raw.frame);if(!frame)return unavailable();value.frame=frame;
  }
  return value;
}

export function publicSearchPhoneAction(raw) {
  if(!exact(raw,['id','csrf','requestId','revision','action'])||!phoneId(raw.id)||!phoneId(raw.csrf)||!phoneEventId(raw.requestId)||
    !Number.isSafeInteger(raw.revision)||raw.revision<1)return null;
  const action=normalizePublicPhoneAction(raw.action);
  return action?{requestId:raw.requestId,revision:raw.revision,action}:null;
}

function publicPhoneApp(id,csrf,path) {
  const byId=id=>document.getElementById(id),status=byId('status'),image=byId('challenge'),input=byId('input');
  let state=null,frame=null,sending=false,stopped=false,uncertain=false;
  const labels={needs_user:'Google 보안 확인을 완료한 뒤 같은 검색 계속을 눌러 주세요.',working:'현재 요청의 결과를 확인하고 있습니다.',
    returned:'같은 검색의 결과가 준비되었습니다. 요청한 대화에서 결과를 확인해 주세요.',closed:'이 검색 작업이 닫혔습니다.',
    outcome_unknown:'입력 결과를 확인하지 못했습니다. 같은 입력을 반복하지 마세요.',expired:'원래 검색 작업의 확인 시간이 지났습니다.',
    worker_unavailable:'연결된 실행기의 상태를 확인하지 못했습니다.',unavailable:'현재 작업을 확인하지 못했습니다.'};
  function render() {
    const terminal=state&&['returned','closed','expired'].includes(state.status);
    const busy=sending||state?.status==='working';
    status.textContent=labels[state?.status]??'현재 작업을 확인하고 있습니다.';
    if(uncertain)status.textContent='입력 결과가 미확인입니다. 같은 입력을 반복하지 말고 현재 상태를 확인해 주세요.';
    byId('frame').disabled=busy||terminal||!state?.revision;
    byId('resume').disabled=busy||terminal||uncertain||state?.status!=='needs_user';
    byId('cancel').disabled=sending||terminal||!state?.revision;
    for(const id of ['text','tab','enter','up','down'])byId(id).disabled=busy||terminal||uncertain||!frame;
    input.disabled=busy||terminal||uncertain||!frame;
    image.hidden=!frame;image.style.pointerEvents=busy||uncertain?'none':'auto';
    if(frame)image.src='data:'+frame.mimeType+';base64,'+frame.data;else image.removeAttribute('src');
    if(terminal){input.value='';stopped=true;}
  }
  async function refresh() {
    try {
      const response=await fetch(path+'/state?id='+id,{credentials:'same-origin',cache:'no-store',redirect:'error'});
      if(!response.ok)throw Error();const next=await response.json();state=next;
      frame=next.status==='needs_user'?next.frame??null:null;
      if(next.status==='outcome_unknown')uncertain=true;render();
    } catch {frame=null;state={status:'unavailable'};render();}
  }
  async function send(action) {
    if(sending||!state?.revision||stopped)return;
    sending=true;const requestId=crypto.randomUUID(),revision=state.revision;frame=null;render();
    try {
      const response=await fetch(path+'/action',{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',
        headers:{'Content-Type':'application/json'},body:JSON.stringify({id,csrf,requestId,revision,action})});
      if(!response.ok)throw Error();const result=await response.json();
      if(!['queued','accepted'].includes(result.status))status.textContent='요청을 적용하지 못했습니다. 현재 화면과 남은 시간을 확인해 주세요.';
      if(result.reason==='phone_outcome_unknown')uncertain=true;
    } catch {uncertain=true;}
    finally {input.value='';sending=false;await refresh();}
  }
  byId('frame').onclick=()=>send({kind:'frame'});
  byId('resume').onclick=()=>send({kind:'resume'});
  byId('cancel').onclick=()=>send({kind:'cancel'});
  image.onclick=event=>{if(!frame)return;const rect=image.getBoundingClientRect(),active=frame;
    send({kind:'click',frameId:active.frameId,x:Math.min(active.width-1,Math.max(0,Math.floor((event.clientX-rect.left)*active.width/rect.width))),
      y:Math.min(active.height-1,Math.max(0,Math.floor((event.clientY-rect.top)*active.height/rect.height)))});};
  byId('text').onclick=()=>{if(frame&&input.value)send({kind:'text',frameId:frame.frameId,text:input.value});};
  byId('tab').onclick=()=>frame&&send({kind:'key',frameId:frame.frameId,key:'Tab'});
  byId('enter').onclick=()=>frame&&send({kind:'key',frameId:frame.frameId,key:'Enter'});
  byId('up').onclick=()=>frame&&send({kind:'scroll',frameId:frame.frameId,deltaY:-500});
  byId('down').onclick=()=>frame&&send({kind:'scroll',frameId:frame.frameId,deltaY:500});
  async function poll(){await refresh();if(!stopped)setTimeout(poll,1000);}poll();
}

export function publicSearchPhonePage(id,csrf) {
  return {title:'Google 보안 확인',body:'<h1>Google 보안 확인</h1><p>요청한 공개 검색의 보안 확인 화면입니다. 확인을 마친 후 같은 검색 계속을 눌러 주세요.</p>'+
    '<p class="notice">원래 작업의 남은 시간 안에서만 사용할 수 있습니다. 로그인·결제·새 검색은 이 창에서 진행하지 않습니다.</p>'+
    '<p id="status" role="status">현재 작업을 확인하고 있습니다.</p><div class="row"><button id="frame">현재 화면 받기</button><button id="cancel" class="danger">이 검색 취소</button></div>'+
    '<img id="challenge" alt="현재 Google 보안 확인 화면" style="max-width:100%;touch-action:manipulation" hidden>'+
    '<label for="input">보안 확인 화면에 입력</label><input id="input" maxlength="2048" autocomplete="off">'+
    '<div class="row"><button id="text">입력</button><button id="tab">다음 칸</button><button id="enter">Enter</button></div>'+
    '<div class="row"><button id="up">위로</button><button id="down">아래로</button></div><button id="resume">같은 검색 계속</button>',
    script:'('+publicPhoneApp.toString()+')('+JSON.stringify(id)+','+JSON.stringify(csrf)+','+JSON.stringify(PUBLIC_PHONE_PATH)+');'};
}
