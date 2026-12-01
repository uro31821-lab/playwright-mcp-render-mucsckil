import {randomBytes} from 'node:crypto';
import {GoogleOwnerVerifier} from '../owner-enrollment/owner-enrollment.mjs';

export const STATION_CLIENT_ID = 'https://antigravity.google/oauth/client-metadata.json';
export const STATION_REDIRECT_URI = 'https://antigravity.google/oauth-callback';
export const STATION_SCOPE = 'jh.station.status';
export const STATION_RESOURCE_PATH = '/station/mcp';

const cookieName = '__Host-jh_station_consent';
const cookieOptions = '; Path=/; Secure; HttpOnly; SameSite=Lax';
const lifetimeMs = 180_000;
const random = () => randomBytes(32).toString('hex');
const noStore = {'Cache-Control':'no-store', 'Referrer-Policy':'strict-origin', 'X-Content-Type-Options':'nosniff',
  'X-Frame-Options':'DENY'};

function message(res, status, text) {
  if (res.destroyed || res.headersSent) return;
  res.writeHead(status, {...noStore, 'Content-Type':'text/plain; charset=utf-8'}).end(text);
}

function consentPage(googleWebClientId, nonce, csrf, scriptNonce) {
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>JH 상태 조회 허용</title></head>
<body><main><h1>Antigravity에서 JH 연결 상태를 조회할까요?</h1>
<p>허용하면 Antigravity에서 Gemini 분석·생성 기능의 설정 상태를 확인할 수 있습니다. 이 연결에는 파일 열기, 분석 실행, 이미지 생성, 결제 권한이 없습니다.</p>
<p>등록된 소유자 계정으로 로그인한 다음, 아래에서 허용 여부를 선택하세요.</p>
<div id="g_id_onload" data-client_id="${googleWebClientId}" data-nonce="${nonce}" data-callback="jhStationIdentity" data-auto_prompt="false"></div>
<div class="g_id_signin" data-type="standard"></div>
<form method="post" action="/station/oauth/consent">
<input type="hidden" name="csrf" value="${csrf}"><input id="identity" type="hidden" name="credential" value="">
<p><button id="allow" type="submit" name="decision" value="approve" disabled>상태 조회 허용</button>
<button type="submit" name="decision" value="deny">취소</button></p></form>
<noscript>Google 소유자 확인을 사용하려면 브라우저에서 자바스크립트를 켜 주세요.</noscript>
<script nonce="${scriptNonce}">window.jhStationIdentity=function(result){
  if(typeof result.credential==="string" && result.credential.length>0){
    document.getElementById("identity").value=result.credential;
    document.getElementById("allow").disabled=false;
  }
};</script><script async src="https://accounts.google.com/gsi/client"></script></main></body></html>`;
}

function requestCookie(req) {
  const cookies = String(req.headers.cookie ?? '').split(';').map(value => value.trim())
    .filter(value => value.startsWith(cookieName + '='));
  return cookies.length === 1 ? cookies[0].slice(cookieName.length + 1) : null;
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
export function createStationOwnerConsent({serverOrigin, googleWebClientId, ownerSubject, oauthClient, clock = Date.now}) {
  const origin = new URL(serverOrigin);
  if (origin.protocol !== 'https:' || origin.origin !== serverOrigin) throw new Error('station_origin_invalid');
  const verifier = new GoogleOwnerVerifier({clientId:googleWebClientId, allowedSubjects:[ownerSubject],
    allowedPresenters:[googleWebClientId], oauthClient, clock});
  const pending = new Map();
  let closed = false;
  let checking = 0;

  function begin(req, res, transaction) {
    if (closed) return message(res, 503, '상태 조회 연결이 종료되었습니다.');
    const {clientId, redirectUri, resource, scope, codeChallenge, state} = transaction;
    if (req.method !== 'GET' || clientId !== STATION_CLIENT_ID || redirectUri !== STATION_REDIRECT_URI ||
        resource !== serverOrigin + STATION_RESOURCE_PATH || scope !== STATION_SCOPE ||
        typeof codeChallenge !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(codeChallenge) ||
        (state !== null && (typeof state !== 'string' || state.length > 2048))) {
      return message(res, 400, '상태 조회 요청을 확인할 수 없습니다.');
    }
    const now = clock();
    for (const [id, entry] of pending) {
      if (entry.expires <= now) pending.delete(id);
    }
    if (pending.size >= 256) return message(res, 429, '잠시 후 다시 연결해 주세요.');
    const session = random(), nonce = random(), csrf = random(), scriptNonce = random();
    pending.set(session, {nonce, csrf, expires:now + lifetimeMs,
      transaction:Object.freeze({clientId, redirectUri, resource, scope, codeChallenge, state})});
    const policy = "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' " + STATION_REDIRECT_URI +
      "; script-src 'nonce-" + scriptNonce + "' https://accounts.google.com/gsi/client; frame-src https://accounts.google.com; " +
      "connect-src https://accounts.google.com/gsi/; style-src https://accounts.google.com/gsi/style 'unsafe-inline'; img-src data: https://accounts.google.com";
    res.writeHead(200, {...noStore, 'Content-Type':'text/html; charset=utf-8', 'Content-Security-Policy':policy,
      'Cross-Origin-Opener-Policy':'same-origin-allow-popups',
      'Set-Cookie':cookieName + '=' + session + cookieOptions + '; Max-Age=' + lifetimeMs / 1000})
      .end(consentPage(googleWebClientId, nonce, csrf, scriptNonce));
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
    const cookie = requestCookie(req);
    if (!cookie || !pending.has(cookie)) return message(res, 403, '연결 요청이 끝났습니다. 다시 연결해 주세요.');
    if (checking >= 8) return message(res, 429, '잠시 후 다시 연결해 주세요.');
    checking++;
    try {
      let form;
      try { form = await consentForm(req); }
      catch { return message(res, 400, '연결 양식을 확인할 수 없습니다.'); }
      // Read after the last await and remove synchronously, so duplicate submits
      // cannot both start verification or commit the same authorization.
      const entry = pending.get(cookie);
      if (!entry || entry.expires <= clock() || form.get('csrf') !== entry.csrf) {
        return message(res, 403, '연결 요청이 끝났습니다. 다시 연결해 주세요.');
      }
      pending.delete(cookie);
      res.setHeader('Set-Cookie', cookieName + '=' + cookieOptions + '; Max-Age=0');
      if (form.get('decision') === 'deny') return onDenied(entry.transaction);
      if (form.get('decision') !== 'approve') return message(res, 400, '상태 조회 허용 여부를 선택해 주세요.');
      try { await verifier.verify(form.get('credential'), entry.nonce); }
      catch { return message(res, 403, '등록된 소유자를 확인하지 못했습니다. 다시 연결해 주세요.'); }
      if (closed || res.destroyed || entry.expires <= clock()) return message(res, 403, '연결 요청이 끝났습니다. 다시 연결해 주세요.');
      return onApproved(entry.transaction);
    } finally {
      checking--;
    }
  }

  return {begin, finish, close() { closed = true; pending.clear(); }};
}
