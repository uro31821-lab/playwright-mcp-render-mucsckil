import {createHash, randomBytes, timingSafeEqual} from 'node:crypto';
import {
  stationClient, stationStateIssue, STATION_CLIENT_ID, STATION_RESOURCE_PATH, STATION_SCOPE
} from '../gemini-media/station-owner-consent.mjs';
import {handleStatusMcp} from './status-mcp.mjs';
import {MEDIA_BASE, MEDIA_SCOPE} from './media-permission.mjs';

const GOOGLE_DOMAIN_PROOF = '/.well-known/google-connected-apps';
const ACCESS_SECONDS = 900;
const CODE_SECONDS = 60;
const LIMIT = 256;
const challengePattern = /^[A-Za-z0-9_-]{43}$/;
const verifierPattern = /^[A-Za-z0-9._~-]{43,128}$/;
const digest = value => createHash('sha256').update(value).digest('base64url');

function json(res, status, data) {
  res.writeHead(status, {'Content-Type': 'application/json; charset=utf-8'});
  res.end(JSON.stringify(data));
}

function method(res, allowed) {
  res.setHeader('Allow', allowed);
  json(res, 405, {error: 'method_not_allowed'});
}

function publicGoogleDomainProof(raw) {
  if (!raw) return null;
  try {
    const document = JSON.parse(raw);
    const tokens = document?.verification_tokens;
    if (!Array.isArray(tokens) || Object.keys(document).length !== 1 || !tokens.length ||
        !tokens.every(token => typeof token === 'string' && token.length > 0 && !/\s/u.test(token))) return null;
    return {verification_tokens: tokens};
  } catch {
    return null;
  }
}

function single(params, name) {
  const values = params.getAll(name);
  return values.length === 1 ? values[0] : undefined;
}

function audienceMatches(params, resource, client) {
  if (!params.has('resource')) return client.clientId !== STATION_CLIENT_ID;
  return single(params, 'resource') === resource;
}

// The browser only receives fixed labels. Never reflect the OAuth query or state.
const requestIssues = Object.freeze({
  registration: '등록된 클라이언트 ID와 돌아갈 주소 조합을 확인할 수 없습니다.',
  audience: '요청 대상 서버 주소(resource)가 등록 주소와 일치하지 않습니다.',
  response: '응답 방식(response_type)이 올바르지 않습니다.',
  scopeEmpty: '조회 권한(scope)이 비어 있습니다.',
  scope: '요청 권한(scope)이 이 연결에 등록된 권한과 일치하지 않습니다.',
  proofMissing: '보안 확인값(code_challenge)이 없습니다.',
  proofFormat: '보안 확인값(code_challenge)의 형식이 올바르지 않습니다.',
  method: '보안 확인 방식(code_challenge_method)이 S256으로 지정되지 않았습니다.',
  stateLength: '연결 상태값(state)이 서버에서 처리하는 길이를 넘었습니다.',
  stateFormat: '연결 상태값(state)의 형식이 올바르지 않습니다.'
});

function authorization(params, resource, connectedApp, requiredScope) {
  const client = stationClient(single(params, 'client_id'), connectedApp);
  const redirectUri = single(params, 'redirect_uri');
  if (!client?.redirectUris.includes(redirectUri) || (requiredScope === MEDIA_SCOPE && client !== connectedApp)) return {issues: ['registration']};
  const state = params.has('state') ? single(params, 'state') : null;
  const scope = params.has('scope') ? single(params, 'scope') : requiredScope;
  const codeChallenge = single(params, 'code_challenge');
  const issues = [];
  if (!audienceMatches(params, resource, client)) issues.push('audience');
  if (single(params, 'response_type') !== 'code') issues.push('response');
  if (scope !== requiredScope) issues.push(scope === '' ? 'scopeEmpty' : 'scope');
  if (!challengePattern.test(codeChallenge ?? '')) issues.push(params.has('code_challenge') ? 'proofFormat' : 'proofMissing');
  if (single(params, 'code_challenge_method') !== 'S256') issues.push('method');
  const stateIssue = stationStateIssue(client.clientId, state);
  if (stateIssue) issues.push(stateIssue);
  if (issues.length) return {issues};
  return {transaction: Object.freeze({clientId: client.clientId, redirectUri, resource, scope, codeChallenge, state})};
}

function rejectAuthorization(req, res, issues, reportBrowserIssues) {
  res.setHeader('Vary', 'Accept');
  if (!(req.headers.accept ?? '').split(',').some(part => part.trim().toLowerCase() === 'text/html')) {
    return json(res, 400, {error: 'invalid_request'});
  }
  reportBrowserIssues(issues);
  const labels = issues.map(issue => '<li>' + requestIssues[issue] + '</li>').join('');
  res.writeHead(400, {'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"});
  res.end('<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<title>JH 연결 확인</title><main><h1>JH 연결 확인</h1><p>계정 승인 전에 다음 항목에서 요청이 멈췄습니다.</p><ul>'
    + labels + '</ul><p>도움이 필요하면 목록에 나온 문구만 알려주세요.</p></main></html>');
}

async function readForm(req) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/x-www-form-urlencoded') {
    return null;
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += Buffer.byteLength(chunk);
    if (length > 8192) return null;
    chunks.push(Buffer.from(chunk));
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}

function secretMatches(client, secret) {
  return Boolean(client?.secretDigest) && typeof secret === 'string' &&
    timingSafeEqual(Buffer.from(digest(secret)), Buffer.from(client.secretDigest));
}

function tokenClient(form, header, connectedApp) {
  let id = single(form, 'client_id');
  let secret = single(form, 'client_secret');
  if (header !== undefined) {
    const basic = /^Basic ([a-z\d+/]+=*)$/i.exec(header);
    if (!basic || form.has('client_id') || form.has('client_secret')) return null;
    try {
      const value = Buffer.from(basic[1], 'base64').toString('utf8');
      const colon = value.indexOf(':');
      if (colon < 0) return null;
      // Some pre-registered SDK clients use the literal Basic username and password.
      const literal = stationClient(value.slice(0, colon), connectedApp);
      if (secretMatches(literal, value.slice(colon + 1))) return literal;
      const decode = s => decodeURIComponent(s.replace(/\+/g, ' '));
      id = decode(value.slice(0, colon));
      secret = decode(value.slice(colon + 1));
    } catch { return null; }
  }
  const client = stationClient(id, connectedApp);
  if (!client) return null;
  if (!client.secretDigest) return header === undefined && !form.has('client_secret') ? client : null;
  return secretMatches(client, secret) ? client : null;
}

// Both maps belong only to this issuer and are discarded on restart or close.
function credentials(clock) {
  const entries = new Map();
  function purge() {
    const now = clock();
    for (const [key, entry] of entries) if (entry.expires <= now) entries.delete(key);
  }
  return {
    create(data, seconds) {
      purge();
      if (entries.size >= LIMIT) return null;
      const value = randomBytes(32).toString('base64url');
      entries.set(digest(value), {data, expires: clock() + seconds * 1000});
      return value;
    },
    get(value) {
      if (typeof value !== 'string' || !challengePattern.test(value)) return undefined;
      purge();
      return entries.get(digest(value))?.data;
    },
    remove(value) { entries.delete(digest(value)); },
    clear() { entries.clear(); }
  };
}

export function createStationReadonlyHandler({origin, ownerGate, readStatus, googleDomainProofJson, connectedApp, mediaHandler = null, clock = Date.now}) {
  const base = new URL(origin);
  const loopback = base.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(base.hostname);
  if (base.origin !== origin || (!loopback && base.protocol !== 'https:') ||
      typeof ownerGate?.begin !== 'function' || typeof ownerGate?.finish !== 'function' ||
      typeof readStatus !== 'function' || typeof clock !== 'function') throw new Error('Invalid station configuration');
  const prefix = mediaHandler ? MEDIA_BASE : '/station';
  const resourcePath = mediaHandler ? prefix + '/mcp' : STATION_RESOURCE_PATH;
  const requiredScope = mediaHandler ? MEDIA_SCOPE : STATION_SCOPE;
  const issuer = origin + prefix;
  const resource = origin + resourcePath;
  const PRM = '/.well-known/oauth-protected-resource' + resourcePath;
  const ASM = '/.well-known/oauth-authorization-server' + prefix;
  const AUTHORIZE = prefix + '/oauth/authorize';
  const TOKEN = prefix + '/oauth/token';
  const CONSENT = prefix + '/oauth/consent';
  const domainProof = publicGoogleDomainProof(googleDomainProofJson);
  const codes = credentials(clock);
  const accessTokens = credentials(clock);
  let closed = false;
  let nextDiagnosticAt = 0;
  function reportBrowserIssues(issues) {
    const now = clock();
    if (now < nextDiagnosticAt) return;
    nextDiagnosticAt = now + 10000;
    // Only vocabulary from requestIssues; no URL, request values or owner identity.
    console.info('JH_STATION_CONSENT_FIELDS', issues.join(','));
  }

  const lastLinkEvent = new Map();
  function recordLinkEvent(event) {
    const now = clock();
    if (now < (lastLinkEvent.get(event) ?? -Infinity) + 5_000) return;
    lastLinkEvent.set(event, now);
    // Fixed event names only. Never record callback addresses, state, credentials or token material.
    console.info('JH_STATION_PERSONAL_LINK', event);
  }

  function redirectDecision(transaction, req, res, result) {
    const callback = new URL(transaction.redirectUri);
    for (const [key, value] of Object.entries(result)) callback.searchParams.set(key, value);
    callback.searchParams.set('iss', issuer);
    if (transaction.state !== null) callback.searchParams.set('state', transaction.state);
    const personal = connectedApp && transaction.clientId === connectedApp.clientId;
    const browserNavigation = req.headers['sec-fetch-mode'] === 'navigate' ||
      (req.headers.accept ?? '').split(',').some(part => part.trim().toLowerCase() === 'text/html');
    if (!personal || !browserNavigation) {
      res.writeHead(302, {Location: callback.href});
      return res.end();
    }
    // Finish the same-origin form POST. The new document returns to the exact registered callback
    // by an ordinary GET so further Google redirects are not part of the consent form submission.
    const nonce = randomBytes(24).toString('base64');
    const link = callback.href.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
      .replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    const grantedHeading = mediaHandler ? 'JH 영상 분석·제작 연결을 허용했습니다' : 'JH 상태 조회를 허용했습니다';
    const heading = result.code ? grantedHeading : 'JH 연결을 취소했습니다';
    res.writeHead(200, {'Content-Type':'text/html; charset=utf-8', 'Referrer-Policy':'no-referrer',
      'Cache-Control':'no-store', 'X-Frame-Options':'DENY',
      'Content-Security-Policy':"default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; script-src 'nonce-" + nonce + "'"});
    res.end('<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
      + '<title>Gemini로 돌아가기</title><main><h1>' + heading + '</h1>'
      + '<p>Google로 이동합니다. 이 화면에 머물면 아래 링크를 눌러주세요.</p>'
      + '<p><a id="return-link" rel="noreferrer" href="' + link + '">Gemini로 돌아가기</a></p></main>'
      + '<script nonce="' + nonce + '">location.replace(document.getElementById("return-link").href);</script></html>');
    recordLinkEvent(result.code ? 'returnPageSent' : 'cancelPageSent');
  }

  function grantApproved(transaction, req, res) {
    if (closed) return json(res, 503, {error: 'temporarily_unavailable'});
    const code = codes.create(transaction, CODE_SECONDS);
    if (!code) return json(res, 503, {error: 'temporarily_unavailable'});
    redirectDecision(transaction, req, res, {code});
  }

  async function exchange(req, res) {
    const form = await readForm(req);
    if (!form) return json(res, 400, {error: 'invalid_request'});
    if (single(form, 'grant_type') !== 'authorization_code') return json(res, 400, {error: 'unsupported_grant_type'});
    const code = single(form, 'code');
    const stored = codes.get(code);
    const personalCode = connectedApp && stored?.clientId === connectedApp.clientId;
    if (personalCode) recordLinkEvent('codePresented');
    const client = tokenClient(form, req.headers.authorization, connectedApp);
    if (!client) {
      if (personalCode) recordLinkEvent('clientRejected');
      return json(res, 400, {error: 'invalid_client'});
    }
    const verifier = single(form, 'code_verifier');
    if (!stored || stored.clientId !== client.clientId || stored.redirectUri !== single(form, 'redirect_uri') ||
        !audienceMatches(form, stored.resource, client) || (form.has('scope') && single(form, 'scope') !== stored.scope) ||
        !verifierPattern.test(verifier ?? '') || !timingSafeEqual(Buffer.from(digest(verifier)), Buffer.from(stored.codeChallenge))) {
      if (connectedApp && client.clientId === connectedApp.clientId) recordLinkEvent(stored ? 'grantRejected' : 'codeUnavailable');
      return json(res, 400, {error: 'invalid_grant'});
    }
    // There is no yield between the lookup, issuance and removal.
    const token = accessTokens.create({clientId: stored.clientId, resource, scope: stored.scope}, ACCESS_SECONDS);
    if (!token) return json(res, 503, {error: 'temporarily_unavailable'});
    codes.remove(code);
    if (personalCode) recordLinkEvent('tokenIssued');
    return json(res, 200, {access_token: token, token_type: 'Bearer', scope: stored.scope, expires_in: ACCESS_SECONDS});
  }

  async function handle(req, res) {
    const path = req.url.split('?', 1)[0];
    const issuerMetadata = path === ASM || (connectedApp && path === prefix + '/.well-known/oauth-authorization-server');
    if (path !== PRM && path !== ASM && (mediaHandler || path !== GOOGLE_DOMAIN_PROOF) && path !== prefix && !path.startsWith(prefix + '/')) return false;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (closed) { json(res, 503, {error: 'temporarily_unavailable'}); return true; }
    try {
      if (path === GOOGLE_DOMAIN_PROOF) {
        if (!domainProof) json(res, 404, {error: 'not_found'});
        else if (req.method !== 'GET') method(res, 'GET');
        else json(res, 200, domainProof);
      } else if (path === PRM || issuerMetadata) {
        if (req.method !== 'GET') method(res, 'GET');
        else if (path === PRM) json(res, 200, {resource, authorization_servers: [issuer],
          scopes_supported: [requiredScope], bearer_methods_supported: ['header']});
        else json(res, 200, {issuer, authorization_endpoint: origin + AUTHORIZE, token_endpoint: origin + TOKEN,
          response_types_supported: ['code'], grant_types_supported: ['authorization_code'], scopes_supported: [requiredScope],
          code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: connectedApp?.secretDigest ? ['none','client_secret_basic','client_secret_post'] : ['none'],
          client_id_metadata_document_supported: true, authorization_response_iss_parameter_supported: true});
      } else if (path === AUTHORIZE) {
        if (req.method !== 'GET') method(res, 'GET');
        else {
          const params = new URL(req.url, origin).searchParams;
          const result = authorization(params, resource, connectedApp, requiredScope);
          if (result.issues) rejectAuthorization(req, res, result.issues, reportBrowserIssues);
          else await ownerGate.begin(req, res, result.transaction);
        }
      } else if (path === CONSENT) {
        if (req.method !== 'POST') method(res, 'POST');
        else await ownerGate.finish(req, res, approved => grantApproved(approved, req, res),
          denied => redirectDecision(denied, req, res, {error: 'access_denied'}));
      } else if (path === TOKEN) {
        if (req.method !== 'POST') method(res, 'POST');
        else await exchange(req, res);
      } else if (path === resourcePath) {
        const browserOrigin = req.headers.origin;
        const googleOrigin = connectedApp && browserOrigin === 'https://gemini.google.com';
        if (browserOrigin && browserOrigin !== origin && browserOrigin !== new URL(STATION_CLIENT_ID).origin && !googleOrigin) {
          json(res, 403, {error: 'invalid_origin'});
        } else {
          const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(req.headers.authorization ?? '');
          const token = accessTokens.get(bearer?.[1]);
          if (!token || token.resource !== resource || token.scope !== requiredScope || !stationClient(token.clientId, connectedApp)) {
            res.setHeader('WWW-Authenticate', 'Bearer resource_metadata="' + origin + PRM + '", scope="' + requiredScope + '"');
            json(res, 401, {error: 'invalid_token'});
          } else if (browserOrigin && browserOrigin !== origin &&
              (token.clientId === STATION_CLIENT_ID ? googleOrigin : !googleOrigin)) json(res, 403, {error:'invalid_origin'});
          else if (req.method !== 'POST') method(res, 'POST');
          else {
            const report = connectedApp && token.clientId === connectedApp.clientId ? recordLinkEvent : undefined;
            if (mediaHandler) await mediaHandler(req, res, report);
            else await handleStatusMcp(req, res, readStatus, report);
          }
        }
      } else json(res, 404, {error: 'not_found'});
    } catch {
      if (!res.headersSent) json(res, 500, {error: 'server_error'});
      else if (!res.writableEnded) res.end();
    }
    return true;
  }
  handle.close = () => {
    if (closed) return;
    closed = true;
    codes.clear();
    accessTokens.clear();
    ownerGate.close?.();
  };
  return handle;
}
