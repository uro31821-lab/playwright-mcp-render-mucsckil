import {createHash, randomBytes, timingSafeEqual} from 'node:crypto';
import {assertConfig} from '../deployment/owner-config.mjs';
import {GoogleOwnerVerifier} from '../owner-enrollment/owner-enrollment.mjs';
import {parseOwnerJson} from '../owner-enrollment/owner-enrollment-http.mjs';
import {normalizeCheckoutResult, normalizeCheckoutTask} from '../station-checkout/contract.mjs';
import {PHONE_PATH, PHONE_TTL_MS, phoneId, phoneEventId, phoneReasons,
  normalizePhoneAction, normalizePhoneFrame} from './phone-contract.mjs';
import {PUBLIC_PHONE_PATH} from './public-phone-contract.mjs';
import {publicSearchPhoneView,publicSearchPhoneAction,publicSearchPhonePage} from './public-phone-view.mjs';

const COOKIE = '__Host-jh-station-phone';
const MAX_PENDING = 64, MAX_SESSIONS = 64, MAX_VERIFYING = 4, MAX_BODY = 16384;
const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
const random = () => randomBytes(32).toString('hex');
const hash = value => createHash('sha256').update(value).digest('hex');
const same = (a, b) => typeof a === 'string' && typeof b === 'string' &&
  Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const plain = value => !!value && Object.getPrototypeOf(value) === Object.prototype;
const exact = (value, fields, optional = []) => plain(value) &&
  fields.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => fields.includes(key) || optional.includes(key));
const escape = value => String(value).replace(/[&<>"']/gu, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const reasons = new Set(phoneReasons);
const viewStates = new Set(['ready','working','needs_user','user_control','returned','closed','outcome_unknown','expired','worker_unavailable','unavailable']);
const jobStates = new Set(['queued','claimed','completed','needs_user','outcome_unknown','failed','expired','closed','result_expired']);
const actStates = new Set(['queued','accepted','request_conflict','invalid_request','busy','unavailable']);
const unavailable = () => ({status:'unavailable', reason:'phone_unavailable'});
const revision = value => Number.isSafeInteger(value) && value >= 1;
const phoneCookieHeader = (value, seconds, cookie=COOKIE) => cookie + '=' + value + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' + seconds;

function readBrowserCookie(req, cookie=COOKIE) {
  const values = String(req.headers.cookie ?? '').split(';').map(value => value.trim())
    .filter(value => value.startsWith(cookie + '='));
  if (!values.length) return {missing:true};
  if (values.length !== 1 || !phoneId(values[0].slice(cookie.length + 1))) return {invalid:true};
  return {key:hash(values[0].slice(cookie.length + 1))};
}

function manualMode(result) {
  if (result?.state === 'user_control' && result.handoff?.reason === 'payment') return 'payment';
  return result?.state === 'needs_user' && ['authentication','challenge'].includes(result.handoff?.reason)
    ? result.handoff.reason : null;
}

// Only this projection is sent to the authenticated browser. In particular,
// arbitrary broker fields, exception messages and submitted values never echo.
function publicView(raw, id, expiresAt) {
  if (!plain(raw) || !viewStates.has(raw.status) || (raw.channelId != null && raw.channelId !== id)) return unavailable();
  const value = {status:raw.status, channelId:id, expiresAt};
  if (reasons.has(raw.reason)) value.reason = raw.reason;
  if (raw.job != null) {
    if (!plain(raw.job) || !phoneEventId(raw.job.jobId) || !jobStates.has(raw.job.status)) return unavailable();
    value.job = {jobId:raw.job.jobId, status:raw.job.status};
    if (raw.job.result != null) {
      const result = normalizeCheckoutResult(raw.job.result);
      if (!result) return unavailable();
      value.job.result = result;
    }
  }
  if (raw.pending != null) {
    if (!plain(raw.pending) || !['queued','claimed'].includes(raw.pending.status) || !phoneEventId(raw.pending.commandId))
      return unavailable();
    value.pending = {status:raw.pending.status, commandId:raw.pending.commandId};
  }
  if (raw.frame != null && !['returned','closed'].includes(raw.status) && manualMode(value.job?.result)) {
    const frame = normalizePhoneFrame(raw.frame);
    if (!frame) return unavailable();
    value.frame = frame;
  }
  return value;
}

function publicAct(raw) {
  if (!plain(raw) || !actStates.has(raw.status)) return unavailable();
  const value = {status:raw.status};
  if (reasons.has(raw.reason)) value.reason = raw.reason;
  for (const key of ['commandId','jobId']) if (phoneEventId(raw[key])) value[key] = raw[key];
  return value;
}

function actionInput(raw) {
  if (!exact(raw, ['id','csrf','requestId','revision','action']) || !phoneId(raw.id) || !phoneId(raw.csrf) ||
      !phoneEventId(raw.requestId) || !revision(raw.revision) || !plain(raw.action)) return null;
  const action = raw.action;
  if (['handoff','resume','cancel'].includes(action.kind))
    return exact(action, ['kind']) ? {requestId:raw.requestId, revision:raw.revision, action:{kind:action.kind}} : null;
  if (action.kind === 'control' && exact(action, ['kind','ref','action'], ['value'])) {
    const task = normalizeCheckoutTask({kind:'checkout', operation:'action', sessionId:ZERO_UUID,
      actionId:raw.requestId, revision:raw.revision, ref:action.ref, action:action.action,
      ...(Object.hasOwn(action, 'value') ? {value:action.value} : {})});
    return task ? {requestId:raw.requestId, revision:raw.revision, action:{kind:'control',
      ref:task.ref, action:task.action, ...(Object.hasOwn(task, 'value') ? {value:task.value} : {})}} : null;
  }
  // release is a broker-owned transition, never a browser command.
  if (!['frame','click','text','key','scroll'].includes(action.kind)) return null;
  const normalized = normalizePhoneAction(action);
  return normalized ? {requestId:raw.requestId, revision:raw.revision, action:normalized} : null;
}

async function readBody(req) {
  const declared = req.headers['content-length'];
  if (declared != null && (!/^\d+$/u.test(declared) || Number(declared) > MAX_BODY)) throw Error('body');
  const buffers = [];
  let length = 0, combined;
  const timer = setTimeout(() => req.destroy(), 8000);
  timer.unref();
  try {
    for await (const chunk of req) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      buffers.push(bytes); length += bytes.length;
      if (length > MAX_BODY) throw Error('body');
    }
    if (!req.complete || (declared != null && Number(declared) !== length)) throw Error('body');
    combined = Buffer.concat(buffers);
    return {bytes:combined, clear() {combined.fill(0);}};
  } finally {
    clearTimeout(timer);
    for (const bytes of buffers) bytes.fill(0);
  }
}

const css = `
:root{font-family:system-ui,-apple-system,"Malgun Gothic",sans-serif;color:#182d39;background:#f0f4f7;color-scheme:light}
*{box-sizing:border-box}body{margin:0;padding:20px 14px}main{max-width:680px;margin:auto;background:white;border:1px solid #d7e1e8;border-radius:20px;padding:22px}
h1{font-size:26px;line-height:1.35;margin:12px 0}h2{font-size:20px;margin:24px 0 12px}p{line-height:1.65}
.brand{font-weight:800;color:#235979}.muted{color:#526775}.notice{padding:14px;border-radius:12px;background:#edf4f8;line-height:1.6}
button,.button{font:inherit;font-weight:700;min-height:48px;padding:13px 16px;border:0;border-radius:12px;background:#185f87;color:white;cursor:pointer}
button:disabled{opacity:.48;cursor:default}.secondary{background:#eaf0f5;color:#24475d}.danger{background:#f9e9e9;color:#822c2c}
button:focus-visible,input:focus-visible,select:focus-visible{outline:3px solid #d99715;outline-offset:3px}
input,select{width:100%;font:inherit;padding:13px;border:1px solid #aabcc8;border-radius:9px;min-height:48px}
label{display:block;font-weight:650;margin:12px 0 8px}.row{display:flex;gap:10px;flex-wrap:wrap;margin:12px 0}.row>*{flex:1}
.control{border:1px solid #dce5ec;padding:14px;border-radius:12px;margin:12px 0}.control button{width:100%;margin-top:10px}
dl{display:grid;grid-template-columns:80px 1fr;gap:12px}dt{color:#536977}dd{margin:0;overflow-wrap:anywhere}
.screen{display:block;width:100%;height:auto;outline:1px solid #9eb3c2;border-radius:8px;touch-action:pan-y pinch-zoom}
.keypad{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:12px 0}.keypad button{padding:12px 4px}
.foot{font-size:13px;color:#526775}#notice{min-height:1.6em}#summary{overflow-wrap:anywhere}[hidden]{display:none!important}
@media(max-width:380px){body{padding:10px}main{padding:16px}.keypad{grid-template-columns:repeat(2,1fr)}}
`;

function shell(title, body, nonce, script = '') {
  return '<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta name="referrer" content="no-referrer"><title>' + escape(title) + ' · JH</title><style nonce="' + nonce + '">' + css +
    '</style></head><body><main><div class="brand">JH STATION</div>' + body + '</main>' +
    (script ? '<script nonce="' + nonce + '">' + script + '</script>' : '') + '</body></html>';
}

function phoneApp(id, csrf) {
  'use strict';
  const byId = name => document.getElementById(name);
  const notice = byId('notice'), status = byId('status'), controls = byId('controls'), summary = byId('summary');
  const screen = byId('screen'), privatePanel = byId('private-panel'), textBox = byId('private-text');
  let state = null, busy = false, reading = false, timer = null, dead = false, pointer = null, renderKey = '';
  const messages = {
    ready:'작업 내용을 확인하고 원하는 항목을 선택해 주세요.', working:'JH Station이 작업을 진행하고 있습니다.', needs_user:'주인님 확인이 필요한 단계입니다.',
    user_control:'주인님이 직접 진행하는 단계입니다.', closed:'작업 창이 닫혔습니다.',
    returned:'선택과 현재 화면을 확인했습니다. 요청한 대화로 돌아가 JH와 이어가세요.',
    outcome_unknown:'진행 결과를 확인해야 합니다. 같은 작업을 새로 실행하지 말고 현재 상태를 확인해 주세요.',
    expired:'작업 확인 시간이 지났습니다. 요청한 대화에서 최신 작업 링크를 확인해 주세요.',
    worker_unavailable:'Station 연결을 확인할 수 없습니다. 잠시 후 상태를 다시 확인해 주세요.',
    unavailable:'현재 작업 상태를 확인할 수 없습니다. 잠시 후 다시 확인해 주세요.'
  };
  const mode = snapshot => snapshot?.state === 'user_control' && snapshot.handoff?.reason === 'payment' ? 'payment' :
    snapshot?.state === 'needs_user' && ['authentication','challenge'].includes(snapshot.handoff?.reason) ? snapshot.handoff.reason : null;
  const snapshot = () => state?.job?.result;
  const canAct = kind => {
    const result = snapshot();
    if (dead || busy || !result?.revision || ['returned','closed','expired','unavailable','worker_unavailable'].includes(state?.status)) return false;
    if (kind === 'cancel') return result.state !== 'closed';
    if (state?.status === 'outcome_unknown') return kind === 'frame' && !!mode(result);
    if (state?.status === 'working' || state?.pending || ['queued','claimed'].includes(state?.job?.status)) return false;
    if (kind === 'resume') return result.state === 'ready' || ['authentication','challenge'].includes(mode(result));
    if (kind === 'handoff') return result.state === 'ready_for_payment';
    if (kind === 'control') return result.state === 'ready';
    return !!mode(result);
  };
  const node = (tag, text, className) => {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    if (className) element.className = className;
    return element;
  };
  function lockButtons() {
    for (const button of document.querySelectorAll('[data-action]')) {
      const choice = button.dataset.choice ? byId(button.dataset.choice) : null;
      button.disabled = !canAct(button.dataset.action) || !!(choice && choice.selectedIndex <= 0);
    }
    textBox.disabled = !canAct('text');
    byId('refresh-state').disabled = reading || dead;
  }
  function clearFrame() {
    screen.removeAttribute('src'); screen.hidden = true;
    delete screen.dataset.frame;
    textBox.value = ''; privatePanel.hidden = true; pointer = null;
  }
  function expire() {
    dead = true; clearTimeout(timer); state = null; clearFrame(); controls.replaceChildren(); summary.replaceChildren();
    byId('task-title').textContent = '현재 작업'; byId('manual').hidden = true;
    status.textContent = '작업 확인 시간이 지났습니다.';
    notice.textContent = '이 작업 링크를 다시 열어 소유자를 확인해 주세요.';
    byId('reopen').hidden = false; lockButtons();
  }
  function render(data) {
    state = data;
    if (data.expiresAt && Date.now() >= data.expiresAt) {expire(); return;}
    status.textContent = messages[data.status] || messages.unavailable;
    const result = snapshot(), currentMode = mode(result);
    const key = JSON.stringify([result?.state,result?.revision,result?.controls,result?.summary,currentMode,data.status]);
    if (key !== renderKey) {
      renderKey = key; controls.replaceChildren(); summary.replaceChildren();
      byId('task-title').textContent = result?.title || '현재 작업';
      if (result?.summary) {
        const detail = result.summary;
        const list = node('dl');
        for (const [label,value] of [['판매처',detail.merchant],['내용',detail.purpose],
          ['현재 총액',detail.amount.toLocaleString('ko-KR') + '원'],['선택',detail.selectedOptions.join(' · ')]]) {
          list.append(node('dt',label),node('dd',value));
        }
        summary.append(list, node('p','표시된 총액은 현재 주문 화면의 관찰 결과입니다. 결제 완료를 뜻하지 않습니다.','foot'));
      }
      if (result?.state === 'ready' && !['returned','closed'].includes(data.status)) {
        for (const control of result.controls) {
          const box = node('div',undefined,'control');
          let input;
          if (['fill','select'].includes(control.action)) {
            const label = node('label',control.label);
            input = node(control.action === 'select' ? 'select' : 'input');
            input.id = 'control-' + control.ref; label.htmlFor = input.id; input.autocomplete = 'off';
            if (control.action === 'fill') {input.type = 'text'; input.maxLength = 500;}
            else {
              const placeholder = node('option','선택하세요');
              placeholder.disabled = true; placeholder.selected = true; input.append(placeholder);
              for (const option of control.options) {
                const item = node('option',option.label); item.value = option.value; input.append(item);
              }
              input.addEventListener('change',lockButtons);
            }
            box.append(label,input);
          }
          const button = node('button',input ? control.label + ' 적용' : control.label);
          button.type = 'button'; button.dataset.action = 'control';
          if (control.action === 'select') button.dataset.choice = input.id;
          button.addEventListener('click', event => {
            if (!event.isTrusted) return;
            if (control.action === 'select' && input.selectedIndex <= 0) return;
            const action = {kind:'control',ref:control.ref,action:control.action};
            if (input) {
              action.value = input.value;
              if (control.action === 'select') input.selectedIndex = 0; else input.value = '';
            }
            void send(action);
          });
          box.append(button); controls.append(box);
        }
      }
    }
    const ended = ['returned','closed'].includes(data.status);
    byId('handoff').hidden = ended || result?.state !== 'ready_for_payment';
    byId('resume').hidden = ended || !(result?.state === 'ready' || ['authentication','challenge'].includes(currentMode));
    byId('resume').textContent = result?.state === 'ready' ? '선택을 마치고 대화에서 계속' : '인증 후 계속';
    byId('cancel').hidden = ended || !result || result.state === 'closed';
    byId('manual-heading').textContent = currentMode === 'payment' ? '판매처 결제 화면 직접 조작' : '로그인·본인인증 직접 조작';
    byId('manual-help').textContent = currentMode === 'payment'
      ? '아래 실제 화면에서 금액과 결제수단을 확인하고 직접 조작하세요. JH의 자동 실행은 멈춘 상태입니다. 화면 변화만으로 결제 완료를 추정하지 않습니다.'
      : '아래 실제 화면을 눌러 로그인이나 본인인증을 직접 진행하세요. 필요한 입력은 이 화면에서만 전송합니다. 인증이 끝나면 “인증 후 계속”을 누르세요.';
    byId('manual').hidden = ended || !currentMode;
    if (!ended && currentMode && data.frame) {
      privatePanel.hidden = false; screen.hidden = false;
      if (screen.dataset.frame !== data.frame.frameId) {
        screen.dataset.frame = data.frame.frameId;
        screen.src = 'data:image/jpeg;base64,' + data.frame.data;
        screen.width = data.frame.width; screen.height = data.frame.height;
      }
    } else clearFrame();
    if (data.status === 'closed') clearFrame();
    lockButtons();
  }
  async function poll() {
    if (dead || reading) return;
    reading = true; lockButtons();
    try {
      const response = await request('/station/phone/state?id=' + id, {credentials:'same-origin',cache:'no-store',redirect:'error'});
      if (response.status === 401 || response.status === 403 || response.status === 410) {expire(); return;}
      const data = await response.json();
      if (!response.ok) {notice.textContent = '현재 상태를 다시 확인해 주세요.'; return;}
      render(data);
    } catch {
      notice.textContent = '연결을 확인할 수 없습니다. 입력을 반복하지 말고 상태를 다시 확인해 주세요.';
    } finally {
      reading = false; lockButtons(); clearTimeout(timer);
      if (!dead) timer = setTimeout(poll,1500);
    }
  }
  async function request(url, options) {
    const controller = new AbortController(), timeout = setTimeout(() => controller.abort(),8000);
    try {return await fetch(url,{...options,signal:controller.signal});}
    finally {clearTimeout(timeout);}
  }
  async function send(action) {
    const result = snapshot();
    if (!canAct(action.kind) || !result?.revision) return;
    if (['click','text','key','scroll'].includes(action.kind)) {
      if (!mode(result) || !state?.frame) return;
      action.frameId = state.frame.frameId;
    }
    busy = true; notice.textContent = '요청을 전달하고 있습니다.'; lockButtons();
    // One event keeps one UUID and identical bytes on its bounded transport
    // retry. Typed contents are cleared from the input before this request.
    let encoded = JSON.stringify({id,csrf,requestId:crypto.randomUUID(),revision:result.revision,action});
    let response;
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          response = await request('/station/phone/action', {method:'POST',credentials:'same-origin',cache:'no-store',
            redirect:'error',headers:{'content-type':'application/json'},body:encoded});
          break;
        } catch {if (attempt === 1) throw Error('transport');}
      }
      if ([401,403,410].includes(response.status)) {expire(); return;}
      const value = await response.json();
      notice.textContent = response.ok && ['queued','accepted'].includes(value.status)
        ? '요청을 전달했습니다. 현재 화면과 결과를 확인하고 있습니다.'
        : value.status === 'busy' ? '앞선 요청을 확인하고 있습니다. 상태가 바뀐 뒤 진행해 주세요.'
        : '요청 상태를 다시 확인해 주세요. 같은 결제를 새로 실행하지 마세요.';
    } catch {
      notice.textContent = '전달 결과를 확인하지 못했습니다. 같은 입력을 반복하지 말고 현재 상태를 확인해 주세요.';
    } finally {
      encoded = ''; if (Object.hasOwn(action,'text')) action.text = ''; if (Object.hasOwn(action,'value')) action.value = '';
      busy = false; await poll(); lockButtons();
    }
  }
  const direct = (name, action) => byId(name).addEventListener('click', event => {
    if (event.isTrusted) void send(typeof action === 'function' ? action() : {...action});
  });
  direct('frame',{kind:'frame'}); direct('handoff',{kind:'handoff'});
  direct('resume',{kind:'resume'}); direct('cancel',{kind:'cancel'});
  direct('scroll-up',{kind:'scroll',deltaY:-480}); direct('scroll-down',{kind:'scroll',deltaY:480});
  byId('send-text').addEventListener('click', event => {
    if (!event.isTrusted || !canAct('text')) return;
    const value = textBox.value; textBox.value = '';
    if (value) void send({kind:'text',text:value});
  });
  for (const button of document.querySelectorAll('[data-key]')) {
    button.addEventListener('click', event => {if (event.isTrusted) void send({kind:'key',key:button.dataset.key});});
  }
  screen.addEventListener('pointerdown', event => {
    if (!event.isPrimary) {pointer = null; return;}
    if (event.isTrusted && event.isPrimary && canAct('click')) pointer = {x:event.clientX,y:event.clientY,id:event.pointerId,frame:state?.frame?.frameId};
  });
  screen.addEventListener('pointercancel', () => {pointer = null;});
  screen.addEventListener('pointerup', event => {
    const down = pointer; pointer = null;
    if (!event.isTrusted || !event.isPrimary || !down || down.id !== event.pointerId || !canAct('click') ||
        Math.hypot(event.clientX-down.x,event.clientY-down.y) > 12 || down.frame !== state?.frame?.frameId) return;
    const rect = screen.getBoundingClientRect(), frame = state.frame;
    if (rect.width <= 0 || rect.height <= 0 || event.clientX < rect.left || event.clientX >= rect.right ||
        event.clientY < rect.top || event.clientY >= rect.bottom) return;
    const x = Math.min(frame.width-1,Math.floor((event.clientX-rect.left)*frame.width/rect.width));
    const y = Math.min(frame.height-1,Math.floor((event.clientY-rect.top)*frame.height/rect.height));
    void send({kind:'click',x,y});
  });
  byId('refresh-state').addEventListener('click', () => {void poll();});
  window.addEventListener('pagehide', () => {dead = true; clearTimeout(timer); textBox.value = ''; clearFrame();});
  window.addEventListener('pageshow', event => {if (event.persisted) location.reload();});
  void poll();
}

function appPage(id, csrf, nonce) {
  const body = '<section id="phone-app"><h1 id="task-title">현재 작업</h1><p id="status" class="notice" role="status">작업 상태를 확인하고 있습니다.</p>' +
    '<div id="summary"></div><div id="controls"></div><p id="notice" role="status" aria-live="polite"></p>' +
    '<button id="handoff" data-action="handoff" hidden>휴대폰에서 결제 화면 직접 열기</button>' +
    '<section id="manual" hidden><h2 id="manual-heading"></h2><p id="manual-help" class="muted"></p>' +
    '<button id="frame" class="secondary" data-action="frame">화면 보기·새로 보기</button>' +
    '<div id="private-panel" hidden><p class="foot">조작할 위치를 화면에서 누르세요. 화면을 움직이려면 아래 위·아래 버튼을 사용하세요.</p>' +
    '<img id="screen" class="screen" alt="현재 작업의 실제 화면" draggable="false" hidden>' +
    '<label for="private-text">선택한 입력칸에 보낼 내용</label><input id="private-text" type="password" maxlength="2048" autocomplete="off" spellcheck="false" autocapitalize="off">' +
    '<button id="send-text" data-action="text">입력 보내기</button><p class="foot">입력 내용은 전송하면 이 입력칸에서 지워집니다.</p>' +
    '<div class="keypad"><button data-key="Tab" data-action="key" class="secondary">다음 입력칸</button>' +
    '<button data-key="Backspace" data-action="key" class="secondary">한 글자 지우기</button><button data-key="Enter" data-action="key" class="secondary">Enter</button>' +
    '<button data-key="ArrowLeft" data-action="key" class="secondary">왼쪽</button><button data-key="ArrowRight" data-action="key" class="secondary">오른쪽</button>' +
    '<button data-key="Delete" data-action="key" class="secondary">Delete</button></div>' +
    '<div class="row"><button id="scroll-up" data-action="scroll" class="secondary">화면 위로</button><button id="scroll-down" data-action="scroll" class="secondary">화면 아래로</button></div></div>' +
    '</section><div class="row"><button id="resume" data-action="resume" hidden>인증 후 계속</button></div>' +
    '<div class="row"><button id="refresh-state" class="secondary">상태 다시 확인</button><button id="cancel" class="danger" data-action="cancel" hidden>작업 창 닫기</button></div>' +
    '<a id="reopen" class="button" href="' + PHONE_PATH + '?id=' + id + '" hidden>작업 다시 열기</a>' +
    '<p class="foot">작업 창을 닫아도 이미 진행한 주문이나 결제는 취소되지 않습니다. 실제 결과는 판매처 화면에서 확인하세요.</p></section>';
  return shell('휴대폰 작업',body,nonce,'(' + phoneApp.toString() + ')(' + JSON.stringify(id) + ',' + JSON.stringify(csrf) + ');');
}

function ownerApp(id, path) {
  'use strict';
  const form = document.getElementById('owner-form'), token = form.elements.idToken;
  const submit = document.getElementById('owner-submit'), status = document.getElementById('identity-status');
  let sent = false, active = null;
  window.jhPhoneIdentity = result => {
    if (sent || typeof result?.credential !== 'string' || !result.credential || result.credential.length > 8192) return;
    token.value = result.credential; submit.disabled = false;
    status.textContent = '계정 확인 응답을 받았습니다.';
  };
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (sent || !token.value) return;
    sent = true; submit.disabled = true;
    const body = new URLSearchParams(new FormData(form)), controller = new AbortController();
    token.value = ''; active = controller;
    status.textContent = '소유자를 확인하고 있습니다.';
    const timer = setTimeout(() => controller.abort(),12000);
    try {
      // no-referrer makes a native navigation POST's Origin null. CORS mode on
      // this exact same-origin path preserves the real Origin without a Referer.
      const response = await fetch(path + '/auth',{method:'POST',mode:'cors',credentials:'same-origin',
        cache:'no-store',redirect:'manual',referrerPolicy:'no-referrer',body,signal:controller.signal});
      if (response.type !== 'opaqueredirect') throw Error('authentication_failed');
      // The HttpOnly cookie was rotated by the redirect response. Never follow
      // a response-supplied URL or render its HTML; the known GET checks it again.
      location.replace(path + '?id=' + id);
    } catch {
      status.textContent = '소유자 확인을 마치지 못했습니다. 작업 링크를 다시 열고 확인해 주세요.';
      document.getElementById('owner-reopen').hidden = false;
    } finally {clearTimeout(timer); body.set('idToken',''); active = null;}
  });
  window.addEventListener('pagehide', () => {token.value = ''; active?.abort();});
}

/** A locator is deliberately not a bearer. Only a verified, rotated browser
 * cookie receives authority for one existing broker channel. No MCP scopes,
 * worker registrations, payment approvals or Google accounts are created. */
export function createPhoneHttp({config, broker, clock = Date.now, verifier, publicWeb = false}) {
  assertConfig(config);
  if (typeof publicWeb !== 'boolean' || typeof clock !== 'function' || ['describe','view','act'].some(key => typeof broker?.[key] !== 'function'))
    throw Error('phone_http_configuration_invalid');
  // Both surfaces retain the exact owner verifier, nonce, CSRF, rotation and
  // expiry rules. Separate paths/cookies/maps prevent cross-protocol authority.
  const PHONE_PATH = publicWeb ? PUBLIC_PHONE_PATH : '/station/phone';
  const cookieName = publicWeb ? '__Host-jh-station-public-phone' : COOKIE;
  const cookieHeader = (value,seconds) => phoneCookieHeader(value,seconds,cookieName);
  const browserCookie = req => readBrowserCookie(req,cookieName);
  const projectView = publicWeb ? publicSearchPhoneView : publicView;
  const projectAction = publicWeb ? publicSearchPhoneAction : actionInput;
  const renderApp = (id,csrf,nonce) => {
    if (!publicWeb) return appPage(id,csrf,nonce);
    const page=publicSearchPhonePage(id,csrf);return shell(page.title,page.body,nonce,page.script);
  };
  const ownerVerifier = verifier ?? new GoogleOwnerVerifier({clientId:config.googleWebClientId,
    allowedSubjects:[config.ownerSubject], allowedPresenters:config.allowedPresenterClientIds, clock});
  if (typeof ownerVerifier?.verify !== 'function') throw Error('phone_http_verifier_invalid');
  const pending = new Map(), sessions = new Map();
  let closed = false, checking = 0, lastTime = 0;
  function now() {
    const at = clock();
    if (!Number.isSafeInteger(at) || at <= 0 || at < lastTime) {
      pending.clear(); sessions.clear(); throw Error('phone_http_clock_invalid');
    }
    lastTime = at;
    for (const map of [pending,sessions]) for (const [key,value] of map) if (value.expiresAt <= at) map.delete(key);
    return at;
  }
  function described(id, at) {
    const value = broker.describe(id);
    return plain(value) && value.id === id && Number.isSafeInteger(value.expiresAt) && value.expiresAt > at
      ? {id,expiresAt:value.expiresAt} : null;
  }
  function headers(nonce, google = false) {
    return {'cache-control':'no-store, max-age=0','referrer-policy':'no-referrer','x-content-type-options':'nosniff',
      'x-frame-options':'DENY','cross-origin-opener-policy':'same-origin-allow-popups',
      'content-security-policy':"default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; " +
        "style-src 'nonce-" + nonce + "'" + (google ? " https://accounts.google.com/gsi/style 'unsafe-inline'" : '') + '; ' +
        "script-src 'nonce-" + nonce + "'" + (google ? ' https://accounts.google.com/gsi/client' : '') + '; ' +
        "img-src data:;" + (google ? " frame-src https://accounts.google.com; connect-src 'self' https://accounts.google.com/gsi/;" : " connect-src 'self';")};
  }
  function html(res, code, body, nonce = random(), extra = {}, google = false) {
    if (!res.destroyed && !res.writableEnded && !res.headersSent)
      res.writeHead(code,{...headers(nonce,google),'content-type':'text/html; charset=utf-8',...extra}).end(body);
    return true;
  }
  function json(res, code, value, clear = false) {
    if (!res.destroyed && !res.writableEnded && !res.headersSent)
      res.writeHead(code,{...headers(random()),'content-type':'application/json; charset=utf-8',
        ...(clear ? {'set-cookie':cookieHeader('',0)} : {})}).end(JSON.stringify(value));
    return true;
  }
  function errorPage(res, code, text) {
    const nonce = random();
    return html(res,code,shell('작업 확인','<h1>작업 확인</h1><p>' + escape(text) + '</p>',nonce),nonce);
  }
  function sameOrigin(req) {
    return req.headers.origin === config.serverOrigin &&
      (req.headers['sec-fetch-site'] == null || req.headers['sec-fetch-site'] === 'same-origin') && !req.headers.authorization;
  }
  function browserSession(req, id, at) {
    const cookie = browserCookie(req);
    if (!cookie.key) return null;
    const value = sessions.get(cookie.key);
    const channel = value?.id === id ? described(id,at) : null;
    return channel && value.expiresAt > at && channel.expiresAt === value.channelExpiresAt ? value : null;
  }
  function login(req, res, id) {
    const at = now(), channel = described(id,at), cookie = browserCookie(req);
    if (!channel) return errorPage(res,410,'이 작업 링크를 확인할 수 없습니다. 요청한 대화에서 최신 링크를 확인해 주세요.');
    if (cookie.invalid || req.headers.authorization || (req.headers.origin && req.headers.origin !== config.serverOrigin))
      return errorPage(res,403,'이 작업 링크를 브라우저에서 다시 열어 주세요.');
    const authenticated = browserSession(req,id,at);
    if (authenticated) {const nonce = random(); return html(res,200,renderApp(id,authenticated.csrf,nonce),nonce);}
    if (cookie.key) {pending.delete(cookie.key); sessions.delete(cookie.key);}
    if (pending.size >= MAX_PENDING || sessions.size >= MAX_SESSIONS)
      return errorPage(res,429,'열린 확인 요청이 많습니다. 잠시 후 다시 열어 주세요.');
    const token = random(), nonce = random(), csrf = random(), scriptNonce = random();
    const expiresAt = Math.min(at + PHONE_TTL_MS,channel.expiresAt);
    pending.set(hash(token),{id,nonce,csrf,expiresAt,channelExpiresAt:channel.expiresAt});
    const body = '<h1>휴대폰에서 작업 열기</h1><p>등록된 Google 계정으로 소유자를 확인한 뒤 현재 작업을 열 수 있습니다.</p>' +
      '<form id="owner-form" method="post" action="' + PHONE_PATH + '/auth"><input type="hidden" name="id" value="' + id + '">' +
      '<input type="hidden" name="csrf" value="' + csrf + '"><input type="hidden" name="idToken" value="">' +
      '<div id="g_id_onload" data-client_id="' + escape(config.googleWebClientId) + '" data-nonce="' + nonce +
      '" data-callback="jhPhoneIdentity" data-auto_prompt="false"></div><div class="g_id_signin" data-type="standard"></div>' +
      '<p id="identity-status" role="status">소유자 계정 확인을 먼저 완료해 주세요.</p>' +
      '<button id="owner-submit" type="submit" disabled>소유자 확인하고 작업 열기</button></form>' +
      '<a id="owner-reopen" class="button" href="' + PHONE_PATH + '?id=' + id + '" hidden>작업 다시 열기</a>' +
      '<p class="foot">이 링크를 아는 것만으로 작업을 보거나 조작할 수 없습니다.</p>';
    const script = '(' + ownerApp.toString() + ')(' + JSON.stringify(id) + ',' + JSON.stringify(PHONE_PATH) + ');';
    const page = shell('소유자 확인',body,scriptNonce,script).replace('</body>',
      '<script async src="https://accounts.google.com/gsi/client"></script></body>');
    return html(res,200,page,scriptNonce,{'set-cookie':cookieHeader(token,Math.max(1,Math.floor((expiresAt-at)/1000)))},true);
  }
  async function authenticate(req, res) {
    if (!sameOrigin(req) || req.headers['content-encoding'] ||
        !/^application\/x-www-form-urlencoded(?:\s*;\s*charset=utf-8)?$/iu.test(req.headers['content-type'] ?? ''))
      return errorPage(res,403,'소유자 확인 화면에서 다시 진행해 주세요.');
    if (checking >= MAX_VERIFYING) return errorPage(res,429,'소유자 확인 요청을 처리하고 있습니다. 잠시 후 다시 열어 주세요.');
    const cookie = browserCookie(req);
    if (!cookie.key) return errorPage(res,403,'소유자 확인 화면을 다시 열어 주세요.');
    let input, bytes, timer;
    try {
      bytes = await readBody(req);
      const form = new URLSearchParams(new TextDecoder('utf-8',{fatal:true}).decode(bytes.bytes));
      input = Object.fromEntries(form);
      const fieldCount = [...form.keys()].length;
      form.set('idToken','');
      if (fieldCount !== 3 || !exact(input,['id','csrf','idToken']) || !phoneId(input.id) ||
          !phoneId(input.csrf) || typeof input.idToken !== 'string' || input.idToken.length > 8192 || !input.idToken)
        return errorPage(res,400,'소유자 확인 정보를 다시 받아 주세요.');
      const at = now(), entry = pending.get(cookie.key);
      if (!entry || entry.id !== input.id || !same(entry.csrf,input.csrf))
        return errorPage(res,403,'소유자 확인 정보가 만료되었거나 이미 사용되었습니다.');
      if (checking >= MAX_VERIFYING)
        return errorPage(res,429,'소유자 확인 요청을 처리하고 있습니다. 잠시 후 다시 열어 주세요.');
      // Consumed synchronously before the certificate/network await. A second
      // callback can neither verify nor create another authenticated session.
      pending.delete(cookie.key); checking++;
      try {
        const checked = await Promise.race([ownerVerifier.verify(input.idToken,entry.nonce),
          new Promise((_,reject) => {timer=setTimeout(() => reject(Error('timeout')),10000); timer.unref();})]);
        input.idToken = '';
        const finished = now(), channel = described(entry.id,finished);
        if (closed || res.destroyed || entry.expiresAt <= finished || !channel || channel.expiresAt !== entry.channelExpiresAt)
          return errorPage(res,410,'소유자 확인 시간이 지났습니다. 작업 링크를 다시 열어 주세요.');
        if (!same(checked?.accountDigest,config.accountDigest))
          return errorPage(res,403,'등록된 Google 소유자 계정으로 확인해 주세요.');
        if (sessions.size >= MAX_SESSIONS) return errorPage(res,429,'열린 작업 화면이 많습니다. 잠시 후 다시 열어 주세요.');
        const token = random(), expiresAt = Math.min(finished+PHONE_TTL_MS,channel.expiresAt);
        sessions.set(hash(token),{id:entry.id,csrf:random(),expiresAt,channelExpiresAt:channel.expiresAt});
        return html(res,303,'',random(),{location:PHONE_PATH+'?id='+entry.id,
          'set-cookie':cookieHeader(token,Math.max(1,Math.floor((expiresAt-finished)/1000)))});
      } catch {return errorPage(res,403,'등록된 Google 소유자 계정으로 다시 확인해 주세요.');}
      finally {checking--; clearTimeout(timer);}
    } catch {return errorPage(res,400,'소유자 확인 정보를 다시 받아 주세요.');}
    finally {if (input) input.idToken = ''; bytes?.clear();}
  }
  async function action(req, res) {
    if (!sameOrigin(req) || req.headers['content-encoding'] ||
        !/^application\/json(?:\s*;\s*charset=utf-8)?$/iu.test(req.headers['content-type'] ?? ''))
      return json(res,403,{status:'invalid_request'});
    let body, dispatched = false;
    try {
      body = await readBody(req);
      const raw = parseOwnerJson(body.bytes), input = projectAction(raw);
      if (!input) return json(res,400,{status:'invalid_request'});
      const session = browserSession(req,raw.id,now());
      if (!session) return json(res,401,{status:'authentication_required'},true);
      if (!same(session.csrf,raw.csrf)) return json(res,403,{status:'invalid_request'});
      dispatched = true;
      const result = await broker.act(raw.id,input);
      if (closed || session.expiresAt <= now()) return json(res,410,{status:'expired',reason:'phone_expired'},true);
      return json(res,200,publicAct(result));
    } catch {return dispatched ? json(res,503,{status:'unavailable',reason:'phone_outcome_unknown'})
      : json(res,400,{status:'invalid_request'});}
    finally {body?.clear();}
  }
  async function handle(req, res) {
    const raw = typeof req.url === 'string' ? req.url : '';
    const pathname = raw.split('?')[0];
    if (![PHONE_PATH,PHONE_PATH+'/auth',PHONE_PATH+'/state',PHONE_PATH+'/action'].includes(pathname)) return false;
    if (closed) return json(res,503,unavailable());
    try {
      const id = new RegExp('^'+PHONE_PATH.replaceAll('/','\\/')+'(?:/state)?\\?id=([a-f0-9]{64})$','u').exec(raw)?.[1];
      if (pathname === PHONE_PATH && req.method === 'GET' && id) return login(req,res,id);
      if (pathname === PHONE_PATH+'/auth' && raw === pathname && req.method === 'POST') return await authenticate(req,res);
      if (pathname === PHONE_PATH+'/action' && raw === pathname && req.method === 'POST') return await action(req,res);
      if (pathname === PHONE_PATH+'/state' && req.method === 'GET' && id) {
        if (req.headers.authorization || (req.headers.origin && req.headers.origin !== config.serverOrigin) ||
            (req.headers['sec-fetch-site'] != null && req.headers['sec-fetch-site'] !== 'same-origin'))
          return json(res,403,{status:'invalid_request'});
        const at = now(), session = browserSession(req,id,at);
        if (!session) return json(res,401,{status:'authentication_required'},true);
        return json(res,200,projectView(broker.view(id),id,session.expiresAt));
      }
      return json(res,400,{status:'invalid_request'});
    } catch {return json(res,503,unavailable());}
  }
  return {handle,close() {closed=true; pending.clear(); sessions.clear();}};
}
