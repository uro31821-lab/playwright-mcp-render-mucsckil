import {createHash, randomBytes} from 'node:crypto';
import {MEDIA_BASE, MEDIA_SCOPE} from '../station-readonly/media-permission.mjs';
import {GoogleOwnerVerifier} from '../owner-enrollment/owner-enrollment.mjs';

export const STATION_CLIENT_ID = 'https://antigravity.google/oauth/client-metadata.json';
export const STATION_REDIRECT_URI = 'https://antigravity.google/oauth-callback';
export const STATION_SCOPE = 'jh.station.status';
export const STATION_RESOURCE_PATH = '/station/mcp';

const antigravity = Object.freeze({clientId:STATION_CLIENT_ID,
  redirectUris:Object.freeze([STATION_REDIRECT_URI]), label:'Antigravity'});
const googleRedirectHosts = new Set(['oauth-redirect.googleusercontent.com',
  'oauth-redirect-sandbox.googleusercontent.com','oauth-redirect-test.googleusercontent.com']);

function googleRedirect(raw) {
  try {
    if (typeof raw !== 'string' || raw.length > 2048 || /[\s*]/.test(raw)) return false;
    const u = new URL(raw);
    return u.href === raw && u.protocol === 'https:' && googleRedirectHosts.has(u.hostname) &&
      !u.port && !u.username && !u.password && !u.hash && /^\/(?:a|r)\/.+/.test(u.pathname) &&
      !['state', 'code', 'error', 'iss'].some(key => u.searchParams.has(key));
  } catch { return false; }
}

// Exact application callbacks come from the private Console. Only the reviewed
// Google callback hosts are eligible; a wildcard supplied by an operator is not a callback.
export function parseConnectedApp(raw, ownerLoginClientId, environmentSecret) {
  if (typeof raw !== 'string' || raw.length > 20000) return null;
  try {
    const config = JSON.parse(raw);
    if (!config || Array.isArray(config) ||
        Object.keys(config).some(k => !['clientId','redirectUris','clientSecret','clientSecretSource'].includes(k)) ||
        typeof config.clientId !== 'string' || !/^[\x21-\x7e]{1,255}$/.test(config.clientId) ||
        config.clientId === STATION_CLIENT_ID || config.clientId === ownerLoginClientId ||
        !Array.isArray(config.redirectUris) || !config.redirectUris.length || config.redirectUris.length > 12 ||
        new Set(config.redirectUris).size !== config.redirectUris.length ||
        !config.redirectUris.every(googleRedirect)) return null;
    let secret = config.clientSecret;
    if (Object.hasOwn(config, 'clientSecretSource')) {
      if (config.clientSecretSource !== 'environment' || Object.hasOwn(config, 'clientSecret')) return null;
      secret = environmentSecret;
    }
    const confidential = Object.hasOwn(config, 'clientSecret') || Object.hasOwn(config, 'clientSecretSource');
    if (confidential && (typeof secret !== 'string' || !/^[\x21-\x7e]{1,1024}$/.test(secret))) return null;
    return Object.freeze({clientId: config.clientId, redirectUris:Object.freeze([...config.redirectUris]),
      label:'Gemini', secretDigest: confidential ? createHash('sha256').update(secret).digest('base64url') : null});
  } catch { return null; }
}

export function stationClient(id, connectedApp) {
  if (id === STATION_CLIENT_ID) return antigravity;
  return connectedApp && id === connectedApp.clientId ? connectedApp : null;
}

// Gemini's personal account-linking flow sends an opaque state longer than 1 KiB.
export function stationStateIssue(clientId, state) {
  if (state === null) return null;
  const maxLength = clientId === STATION_CLIENT_ID ? 1024 : 16 * 1024;
  if (typeof state !== 'string') return 'stateFormat';
  if (state.length > maxLength) return 'stateLength';
  return /[^\x20-\x7e]/.test(state) ? 'stateFormat' : null;
}

const cookieName = '__Host-jh_station_consent';
const cookieOptions = '; Path=/; Secure; HttpOnly; SameSite=Lax';
const personalWindowMs = 600_000;
const antigravityWindowMs = 180_000;
const windowMessages = {
  inactive: '이 승인 요청은 이미 처리됐거나 더 이상 열려 있지 않습니다. 연결을 시작한 앱에서 등록 상태를 확인해 주세요.',
  expired: '승인 시간이 지났습니다. 연결을 시작한 앱에서 새 승인 창을 열어주세요.',
  cookie: '이 승인 창의 쿠키를 확인하지 못했습니다. 이 화면과 같은 브라우저에서 열린 최신 승인 창을 사용해 주세요.',
  binding: '이 화면이 시작한 승인 요청과 브라우저 정보가 맞지 않습니다. 가장 최근에 연 승인 창을 사용해 주세요.'
};
const random = () => randomBytes(32).toString('hex');
const noStore = {'Cache-Control':'no-store', 'Referrer-Policy':'strict-origin', 'X-Content-Type-Options':'nosniff',
  'X-Frame-Options':'DENY'};

function message(res, status, text) {
  if (res.destroyed || res.headersSent) return;
  res.writeHead(status, {...noStore, 'Content-Type':'text/plain; charset=utf-8'}).end(text);
}

function consentPage(label, googleWebClientId, nonce, csrf, scriptNonce, media) {
  const action = media ? '영상 분석·제작 연결 허용' : '상태 조회 허용';
  const heading = media ? '영비서와 편비서의 영상 기능을 연결할까요?' : 'JH 연결 상태를 조회할까요?';
  const description = media
    ? 'Gemini에서 영비서의 공개 유튜브 구간 분석, 편비서의 짧은 영상 제작과 JH 소유자의 영상 작업·비용 조회, 결과 수령, 중지를 허용합니다. 견적은 무료입니다. 견적 확인 후 실행을 요청하면 선택한 자료가 Google로 전송되며 API 요금이 발생할 수 있습니다.'
    : '허용하면 ' + label + '에서 Gemini 분석·생성 기능의 설정 상태를 확인할 수 있습니다. 이 연결에는 파일 열기, 분석 실행, 이미지 생성, 결제 권한이 없습니다.';
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>JH ${action}</title></head>
<body><main><h1>${label}에서 ${heading}</h1>
<p>${description}</p>
<p>등록된 소유자 계정으로 로그인한 다음, 아래에서 허용 여부를 선택하세요.</p>
<div id="g_id_onload" data-client_id="${googleWebClientId}" data-nonce="${nonce}" data-callback="jhStationIdentity" data-auto_prompt="false"></div>
<div class="g_id_signin" data-type="standard"></div>
<form method="post" action="${media ? MEDIA_BASE : '/station'}/oauth/consent">
<input type="hidden" name="csrf" value="${csrf}"><input id="identity" type="hidden" name="credential" value="">
<p role="status" id="progress"></p><p><button id="allow" type="submit" name="decision" value="approve" disabled>${action}</button>
<button type="submit" name="decision" value="deny">취소</button></p></form>
<noscript>Google 소유자 확인을 사용하려면 브라우저에서 자바스크립트를 켜 주세요.</noscript>
<script nonce="${scriptNonce}">const form=document.querySelector('form');
form.addEventListener('submit',function(event){
  if(form.dataset.submitting){event.preventDefault();return;}
  form.dataset.submitting='1';
  document.getElementById('progress').textContent='요청을 처리하고 있습니다.';
});
window.addEventListener('pageshow',function(){delete form.dataset.submitting;document.getElementById('progress').textContent='';});
window.jhStationIdentity=function(result){
  if(typeof result.credential==="string" && result.credential.length>0){
    document.getElementById("identity").value=result.credential;
    document.getElementById("allow").disabled=false;
  }
};</script><script async src="https://accounts.google.com/gsi/client"></script></main></body></html>`;
}

function sessionCookies(req) {
  const cookies = new Map();
  for (const part of String(req.headers.cookie ?? '').split(';')) {
    const match = /^(__Host-jh_station_consent(?:_[a-f0-9]{32})?)=(.*)$/.exec(part.trim());
    if (!match) continue;
    const valid = !cookies.has(match[1]) && /^[a-f0-9]{64}$/.test(match[2]);
    cookies.set(match[1], valid ? match[2] : null);
  }
  return cookies;
}

async function consentForm(req) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > 12288) throw new Error('form_too_large');
    chunks.push(buffer);
  }
  const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
  const permitted = new Set(['csrf', 'credential', 'decision']);
  for (const key of form.keys()) {
    if (!permitted.delete(key)) throw new Error('unexpected_form_field');
  }
  return form;
}

// This factory takes server-owned, already provisioned identity configuration. It
// never enrolls an account. oauthClient is the Google library adapter, not a
// successful identity decision. A web credential must pass GoogleOwnerVerifier.
export function createStationOwnerConsent({serverOrigin, googleWebClientId, ownerSubject, oauthClient, connectedApp, media = false, clock = Date.now}) {
  const origin = new URL(serverOrigin);
  if (origin.protocol !== 'https:' || origin.origin !== serverOrigin) throw new Error('station_origin_invalid');
  const verifier = new GoogleOwnerVerifier({clientId:googleWebClientId, allowedSubjects:[ownerSubject],
    allowedPresenters:[googleWebClientId], oauthClient, clock});
  const pending = new Map();
  let closed = false;
  let checking = 0;

  const lastReports = new Map();
  function report(event) {
    const now = clock();
    if (now < (lastReports.get(event) ?? -Infinity) + 10_000) return;
    lastReports.set(event, now);
    console.info('JH_STATION_CONSENT_WINDOW', event);
  }
  function refuseWindow(res, reason) {
    report(reason);
    return message(res, 403, windowMessages[reason]);
  }

  function begin(req, res, transaction) {
    if (closed) return message(res, 503, '상태 조회 연결이 종료되었습니다.');
    const {clientId, redirectUri, resource, scope, codeChallenge, state} = transaction;
    const client = stationClient(clientId, connectedApp);
    if (req.method !== 'GET' || !client?.redirectUris.includes(redirectUri) ||
        (media && (!connectedApp || client !== connectedApp)) ||
        resource !== serverOrigin + (media ? MEDIA_BASE + '/mcp' : STATION_RESOURCE_PATH) ||
        scope !== (media ? MEDIA_SCOPE : STATION_SCOPE) ||
        typeof codeChallenge !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(codeChallenge) ||
        stationStateIssue(clientId, state)) {
      return message(res, 400, '상태 조회 요청을 확인할 수 없습니다.');
    }
    const now = clock();
    const personal = clientId !== STATION_CLIENT_ID;
    const cookies = sessionCookies(req);
    const siblingForms = [];
    for (const [key, entry] of pending) {
      if (entry.expires <= now) pending.delete(key);
      else if (personal && entry.name !== cookieName && cookies.get(entry.name) === entry.session) siblingForms.push(key);
    }
    const setCookies = [];
    // Keep the newest six personal windows in this browser; never clear another browser's cookie.
    for (const key of siblingForms.slice(0, Math.max(0, siblingForms.length - 5))) {
      setCookies.push(pending.get(key).name + '=' + cookieOptions + '; Max-Age=0');
      pending.delete(key);
    }
    if (pending.size >= 256) return message(res, 429, '잠시 후 다시 연결해 주세요.');
    const session = random(), nonce = random(), csrf = random(), scriptNonce = random();
    const name = personal ? cookieName + '_' + randomBytes(16).toString('hex') : cookieName;
    const lifetime = personal ? personalWindowMs : antigravityWindowMs;
    pending.set(csrf, {name, session, nonce, expires:now + lifetime,
      transaction:Object.freeze({clientId, redirectUri, resource, scope, codeChallenge, state})});
    setCookies.push(name + '=' + session + cookieOptions + '; Max-Age=' + lifetime / 1000);
    const cspCallback = clientId === STATION_CLIENT_ID ? STATION_REDIRECT_URI : new URL(redirectUri).origin;
    const policy = "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' " + cspCallback +
      "; script-src 'nonce-" + scriptNonce + "' https://accounts.google.com/gsi/client; frame-src https://accounts.google.com; " +
      "connect-src https://accounts.google.com/gsi/; style-src https://accounts.google.com/gsi/style 'unsafe-inline'; img-src data: https://accounts.google.com";
    res.writeHead(200, {...noStore, 'Content-Type':'text/html; charset=utf-8', 'Content-Security-Policy':policy,
      'Cross-Origin-Opener-Policy':'same-origin-allow-popups',
      'Set-Cookie':setCookies})
      .end(consentPage(client.label, googleWebClientId, nonce, csrf, scriptNonce, media));
  }

  async function finish(req, res, onApproved, onDenied) {
    if (closed) return message(res, 503, '상태 조회 연결이 종료되었습니다.');
    if (req.method !== 'POST' || req.headers.origin !== serverOrigin ||
        (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')) {
      return message(res, 403, '원래 연결 화면에서 다시 시작해 주세요.');
    }
    if (req.headers['content-encoding'] ||
        !/^application\/x-www-form-urlencoded(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? '')) {
      return message(res, 415, '연결 양식을 확인할 수 없습니다.');
    }
    if (Number(req.headers['content-length']) > 12288) return message(res, 413, '연결 양식이 너무 큽니다.');
    const cookies = sessionCookies(req);
    if (!cookies.size) return refuseWindow(res, 'cookie');
    if (![...pending.values()].some(entry => cookies.get(entry.name) === entry.session)) return refuseWindow(res, 'inactive');
    if (checking >= 8) return message(res, 429, '잠시 후 다시 연결해 주세요.');
    checking++;
    try {
      let form;
      try { form = await consentForm(req); }
      catch { return message(res, 400, '연결 양식을 확인할 수 없습니다.'); }
      // Read after the last await and remove synchronously, so duplicate submits
      // cannot both start verification or commit the same authorization.
      const csrf = form.get('csrf');
      const entry = pending.get(csrf);
      if (!entry) return refuseWindow(res, 'inactive');
      if (entry.expires <= clock()) {
        pending.delete(csrf);
        return refuseWindow(res, 'expired');
      }
      if (!cookies.has(entry.name)) return refuseWindow(res, 'cookie');
      if (cookies.get(entry.name) !== entry.session) return refuseWindow(res, 'binding');
      pending.delete(csrf);
      res.setHeader('Set-Cookie', entry.name + '=' + cookieOptions + '; Max-Age=0');
      if (form.get('decision') === 'deny') return onDenied(entry.transaction);
      if (form.get('decision') !== 'approve') return message(res, 400, '상태 조회 허용 여부를 선택해 주세요.');
      try { await verifier.verify(form.get('credential'), entry.nonce); }
      catch { return message(res, 403, '등록된 소유자를 확인하지 못했습니다. 다시 연결해 주세요.'); }
      if (closed || res.destroyed || entry.expires <= clock()) return refuseWindow(res, 'expired');
      if (entry.transaction.clientId !== STATION_CLIENT_ID) report('personalOwnerApproved');
      return onApproved(entry.transaction);
    } finally {
      checking--;
    }
  }

  return {begin, finish, close() { closed = true; pending.clear(); }};
}
