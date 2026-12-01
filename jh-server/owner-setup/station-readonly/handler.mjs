import {createHash, randomBytes, timingSafeEqual} from 'node:crypto';
import {
  STATION_CLIENT_ID, STATION_REDIRECT_URI, STATION_RESOURCE_PATH, STATION_SCOPE
} from '../gemini-media/station-owner-consent.mjs';
import {handleStatusMcp} from './status-mcp.mjs';

const PRM = '/.well-known/oauth-protected-resource' + STATION_RESOURCE_PATH;
const ASM = '/.well-known/oauth-authorization-server/station';
const AUTHORIZE = '/station/oauth/authorize';
const TOKEN = '/station/oauth/token';
const CONSENT = '/station/oauth/consent';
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

function single(params, name) {
  const values = params.getAll(name);
  return values.length === 1 ? values[0] : undefined;
}

function authorization(params, resource) {
  const state = params.has('state') ? single(params, 'state') : null;
  const scope = params.has('scope') ? single(params, 'scope') : STATION_SCOPE;
  const codeChallenge = single(params, 'code_challenge');
  if (single(params, 'client_id') !== STATION_CLIENT_ID || single(params, 'redirect_uri') !== STATION_REDIRECT_URI ||
      single(params, 'resource') !== resource || single(params, 'response_type') !== 'code' ||
      scope !== STATION_SCOPE || single(params, 'code_challenge_method') !== 'S256' ||
      !challengePattern.test(codeChallenge ?? '') || (state !== null && (
        typeof state !== 'string' || state.length > 1024 || !/^[\x20-\x7e]*$/.test(state)))) return null;
  return Object.freeze({clientId: STATION_CLIENT_ID, redirectUri: STATION_REDIRECT_URI, resource, scope, codeChallenge, state});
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

export function createStationReadonlyHandler({origin, ownerGate, readStatus, clock = Date.now}) {
  const base = new URL(origin);
  const loopback = base.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(base.hostname);
  if (base.origin !== origin || (!loopback && base.protocol !== 'https:') ||
      typeof ownerGate?.begin !== 'function' || typeof ownerGate?.finish !== 'function' ||
      typeof readStatus !== 'function' || typeof clock !== 'function') throw new Error('Invalid station configuration');
  const issuer = origin + '/station';
  const resource = origin + STATION_RESOURCE_PATH;
  const codes = credentials(clock);
  const accessTokens = credentials(clock);
  let closed = false;

  function redirectDecision(transaction, res, result) {
    const callback = new URL(STATION_REDIRECT_URI);
    callback.search = new URLSearchParams(result).toString();
    callback.searchParams.set('iss', issuer);
    if (transaction.state !== null) callback.searchParams.set('state', transaction.state);
    res.writeHead(302, {Location: callback.href});
    res.end();
  }

  function grantApproved(transaction, res) {
    if (closed) return json(res, 503, {error: 'temporarily_unavailable'});
    const code = codes.create(transaction, CODE_SECONDS);
    if (!code) return json(res, 503, {error: 'temporarily_unavailable'});
    redirectDecision(transaction, res, {code});
  }

  async function exchange(req, res) {
    const form = await readForm(req);
    if (!form) return json(res, 400, {error: 'invalid_request'});
    if (single(form, 'grant_type') !== 'authorization_code') return json(res, 400, {error: 'unsupported_grant_type'});
    if (single(form, 'client_id') !== STATION_CLIENT_ID || req.headers.authorization || form.has('client_secret')) {
      return json(res, 400, {error: 'invalid_client'});
    }
    const code = single(form, 'code');
    const stored = codes.get(code);
    const verifier = single(form, 'code_verifier');
    if (!stored || stored.clientId !== single(form, 'client_id') || stored.redirectUri !== single(form, 'redirect_uri') ||
        stored.resource !== single(form, 'resource') || (form.has('scope') && single(form, 'scope') !== stored.scope) ||
        !verifierPattern.test(verifier ?? '') || !timingSafeEqual(Buffer.from(digest(verifier)), Buffer.from(stored.codeChallenge))) {
      return json(res, 400, {error: 'invalid_grant'});
    }
    // There is no yield between the lookup, issuance and removal.
    const token = accessTokens.create({clientId: stored.clientId, resource, scope: stored.scope}, ACCESS_SECONDS);
    if (!token) return json(res, 503, {error: 'temporarily_unavailable'});
    codes.remove(code);
    return json(res, 200, {access_token: token, token_type: 'Bearer', scope: stored.scope, expires_in: ACCESS_SECONDS});
  }

  async function handle(req, res) {
    const path = req.url.split('?', 1)[0];
    if (path !== PRM && path !== ASM && path !== '/station' && !path.startsWith('/station/')) return false;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (closed) { json(res, 503, {error: 'temporarily_unavailable'}); return true; }
    try {
      if (path === PRM || path === ASM) {
        if (req.method !== 'GET') method(res, 'GET');
        else if (path === PRM) json(res, 200, {resource, authorization_servers: [issuer],
          scopes_supported: [STATION_SCOPE], bearer_methods_supported: ['header']});
        else json(res, 200, {issuer, authorization_endpoint: origin + AUTHORIZE, token_endpoint: origin + TOKEN,
          response_types_supported: ['code'], grant_types_supported: ['authorization_code'], scopes_supported: [STATION_SCOPE],
          code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'],
          client_id_metadata_document_supported: true, authorization_response_iss_parameter_supported: true});
      } else if (path === AUTHORIZE) {
        if (req.method !== 'GET') method(res, 'GET');
        else {
          const params = new URL(req.url, origin).searchParams;
          const transaction = authorization(params, resource);
          if (!transaction) json(res, 400, {error: 'invalid_request'});
          else await ownerGate.begin(req, res, transaction);
        }
      } else if (path === CONSENT) {
        if (req.method !== 'POST') method(res, 'POST');
        else await ownerGate.finish(req, res, approved => grantApproved(approved, res),
          denied => redirectDecision(denied, res, {error: 'access_denied'}));
      } else if (path === TOKEN) {
        if (req.method !== 'POST') method(res, 'POST');
        else await exchange(req, res);
      } else if (path === STATION_RESOURCE_PATH) {
        const browserOrigin = req.headers.origin;
        if (browserOrigin && browserOrigin !== origin && browserOrigin !== new URL(STATION_CLIENT_ID).origin) {
          json(res, 403, {error: 'invalid_origin'});
        } else {
          const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(req.headers.authorization ?? '');
          const token = accessTokens.get(bearer?.[1]);
          if (!token || token.resource !== resource || token.scope !== STATION_SCOPE || token.clientId !== STATION_CLIENT_ID) {
            res.setHeader('WWW-Authenticate', 'Bearer resource_metadata="' + origin + PRM + '", scope="' + STATION_SCOPE + '"');
            json(res, 401, {error: 'invalid_token'});
          } else if (req.method !== 'POST') method(res, 'POST');
          else await handleStatusMcp(req, res, readStatus);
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
