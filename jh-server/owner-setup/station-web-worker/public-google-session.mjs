import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {constants,closeSync,fsyncSync,openSync,writeFileSync} from 'node:fs';
import {join,isAbsolute} from 'node:path';
import {allowedUrl,normalizeTask,taskDigest} from '../station-web/contract.mjs';
import {MAX_FRAME_BYTES,normalizePhoneFrame,safePhoneReason} from '../station-web/phone-contract.mjs';
import {normalizePublicPhoneCommand} from '../station-web/public-phone-contract.mjs';
import {privateDirectory} from './local.mjs';

export const GOOGLE_SEARCH_HOSTS = Object.freeze(['www.google.com','www.google.co.kr']);
export const GOOGLE_RESOURCE_HOSTS = Object.freeze([...GOOGLE_SEARCH_HOSTS,'consent.google.com','www.gstatic.com','ssl.gstatic.com',
  'fonts.googleapis.com','fonts.gstatic.com','www.recaptcha.net']);
export const PUBLIC_FRAME_MAX_AGE_MS = 10000;
const searchHosts = new Set(GOOGLE_SEARCH_HOSTS), resourceHosts = new Set(GOOGLE_RESOURCE_HOSTS);
const digest = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const unavailable = reason => ({status:'unavailable',reason});
const stop = reason => {throw Error(reason);};
const safeUrl = raw => {try {const url = new URL(raw); return url.protocol === 'https:' && !url.port && !url.username && !url.password &&
  !url.hash && resourceHosts.has(url.hostname) ? url : null;} catch {return null;}};

export function sameGoogleSearch(raw,task) {
  const url = safeUrl(raw);
  return !!url && !!allowedUrl(url.href) && searchHosts.has(url.hostname) && url.pathname === '/search' &&
    url.searchParams.getAll('q').length === 1 && url.searchParams.get('q').normalize('NFC').trim().replace(/\s+/gu,' ') === task.query;
}
export function googleChallengeUrl(raw) {
  const url = safeUrl(raw);
  if (!url) return false;
  let path=url.pathname;
  try {
    for(let depth=0;depth<3;depth++) {
      if (/[\\\u0000-\u001f\u007f]|%(?:2f|5c|00)/iu.test(path) ||
          /(?:^|[\/._-])(?:log-?in|sign-?in|oauth|auth|accounts?|payment|pay|checkout|purchase|orders?|cart|delete|remove|upload|subscribe)(?:$|[\/._-])/iu.test(path)) return false;
      const decoded=decodeURIComponent(path);if(decoded===path)break;path=decoded;
    }
  } catch {return false;}
  return !path.includes('%') && (searchHosts.has(url.hostname) && path.startsWith('/sorry/') || url.hostname === 'consent.google.com');
}
const captchaUrl = url => (searchHosts.has(url.hostname) || url.hostname === 'www.recaptcha.net') && url.pathname.startsWith('/recaptcha/');

// Only the same query, Google challenge documents and their existing static
// dependencies can load. Owner input does not grant general navigation/POST.
export function publicGoogleRequestAllowed(raw,task,{method='GET',navigation=false,mainFrame=false,manualInput=false} = {}) {
  const url = safeUrl(raw);
  if (!url || !['GET','HEAD','POST'].includes(method)) return false;
  const search = sameGoogleSearch(raw,task), challenge = googleChallengeUrl(raw), captcha = captchaUrl(url);
  if (challenge && url.searchParams.has('continue') && (url.searchParams.getAll('continue').length !== 1 ||
      !sameGoogleSearch(url.searchParams.get('continue'),task))) return false;
  if (navigation && mainFrame && !search && !challenge) return false;
  if (navigation && !mainFrame && !captcha) return false;
  if (method === 'POST') return manualInput && (challenge || captcha);
  return search || challenge || captcha || !navigation && !searchHosts.has(url.hostname) && url.hostname !== 'consent.google.com';
}

// route.continue() does not re-enter the handler for every HTTP redirect.
// Fetch exactly one hop through this context's existing pinned proxy instead.
// A verified main-document 30x becomes a new explicit GET on the SAME page;
// forwarding a final body under the wrong browser URL would corrupt evidence.
export function createPublicGoogleRouter({page,task,signal,deadlineAt,clock = Date.now,manualInput = () => false}) {
  let blocked = null, requests = 0, totalBytes = 0, hops = 0, activeMain = 0, redirect = null, settling;
  const waiting = new Set(), MAX_HOPS = 4, MAX_REQUESTS = 160, MAX_RESPONSE = 4*1024*1024, MAX_BYTES = 24*1024*1024;
  const check = () => {
    if (signal?.aborted) stop('web_cancelled');
    if (!Number.isSafeInteger(deadlineAt) || clock() >= deadlineAt) stop('web_timeout');
    if (blocked) stop(blocked);
  };
  const finishMain = () => {if (--activeMain === 0) {for (const wake of waiting) wake(); waiting.clear();}};
  const idle = async () => {
    if (!activeMain) return;
    await new Promise((resolve,reject) => {
      const done = () => {signal?.removeEventListener('abort',abort);resolve();};
      const abort = () => {waiting.delete(done);reject(Error('web_cancelled'));};
      waiting.add(done);signal?.addEventListener('abort',abort,{once:true});
      if (signal?.aborted) abort();
    });
  };
  function redirectTarget(location,from) {
    if (typeof location !== 'string' || !location || location.length > 4096 || /[\u0000-\u0020\u007f]/u.test(location)) return null;
    let target;try {target = new URL(location,from);} catch {return null;}
    if (!publicGoogleRequestAllowed(target.href,task,{navigation:true,mainFrame:true,method:'GET'})) return null;
    // A challenge may carry an opaque CAPTCHA value, but an explicit return
    // URL must still name this search, never a login or a different query.
    if (target.searchParams.has('continue') && (target.searchParams.getAll('continue').length !== 1 ||
        !sameGoogleSearch(target.searchParams.get('continue'),task))) return null;
    return target.href;
  }
  async function route(route) {
    let response, body, main = false;
    try {
      check();
      const request = route.request(), url = request.url(), method = request.method();
      main = request.isNavigationRequest() && request.frame() === page.mainFrame();
      if (main) ++activeMain;
      if (!publicGoogleRequestAllowed(url,task,{method,navigation:request.isNavigationRequest(),
          mainFrame:main,manualInput:manualInput()})) {
        if (main || !['GET','HEAD'].includes(method)) blocked = 'web_navigation_blocked';
        await route.abort('blockedbyclient');return;
      }
      if (++requests > MAX_REQUESTS) stop('web_page_unavailable');
      response = await route.fetch({maxRedirects:0,maxRetries:0,timeout:Math.max(1,Math.min(10000,deadlineAt-clock()))});
      check();
      const status = response.status(), headers = response.headers();
      if (response.url() !== url) stop('web_navigation_blocked');
      const declared = headers['content-length'];
      if (declared != null && (!/^\d+$/u.test(declared) || Number(declared) > MAX_RESPONSE)) stop('web_page_unavailable');
      if (status >= 300 && status < 400) {
        const target = redirectTarget(headers.location,url);
        const canRead = ['GET','HEAD'].includes(method) || method === 'POST' && [301,302,303].includes(status);
        if (!main || ![301,302,303,307,308].includes(status) || !canRead || !target || redirect || ++hops > MAX_HOPS)
          stop('web_navigation_blocked');
        // APIRequestContext updates this browser context's cookie jar before
        // returning. No Location, body or copied Cookie header reaches a hop.
        redirect = {url:target};
        await route.fulfill({status:204,headers:{'cache-control':'no-store'},body:''});return;
      }
      if (status === 401 || status === 407) stop('web_authentication_required');
      body = await response.body();check();totalBytes += body.length;
      if (body.length > MAX_RESPONSE || totalBytes > MAX_BYTES) stop('web_page_unavailable');
      const outputHeaders = {...headers};
      for (const name of ['content-encoding','content-length','transfer-encoding','connection','location','refresh','set-cookie']) delete outputHeaders[name];
      outputHeaders['cache-control']='no-store';
      await route.fulfill({status,headers:outputHeaders,body});
    } catch (error) {
      const reason = error?.message;
      blocked = ['web_cancelled','web_timeout','web_navigation_blocked','web_authentication_required'].includes(reason) ? reason : 'web_page_unavailable';
      await route.abort('blockedbyclient').catch(() => {});
    } finally {body?.fill(0);await response?.dispose().catch(() => {});if (main) finishMain();}
  }
  async function settle() {
    if (settling) return settling;
    settling = (async () => {
      for (;;) {
        check();await idle();check();
        const next = redirect;if (!next) return;
        redirect = null;
        // This GET exists only because of an observed, validated HTTP 30x.
        // Resume itself never calls goto, re-submits a query or sends a POST.
        try {await page.goto(next.url,{waitUntil:'domcontentloaded',timeout:Math.max(1,Math.min(15000,deadlineAt-clock()))});}
        catch (error) {if (!/net::ERR_ABORTED|interrupted by another navigation/u.test(error.message)) throw error;}
      }
    })();
    try {await settling;} finally {settling = null;}
  }
  return {route,settle};
}

// This observes generations, focus and form changes, never field values.
// It runs before page scripts in every frame, including cross-origin CAPTCHA.
export function installPublicFrameTracker({key,documentId}) {
  let epoch = 0;
  const take = MutationObserver.prototype.takeRecords;
  const attribute = Element.prototype.getAttribute, createElement = Document.prototype.createElement;
  const removeProperty = CSSStyleDeclaration.prototype.removeProperty;
  const cssText = Object.getOwnPropertyDescriptor(CSSStyleDeclaration.prototype,'cssText');
  const stableStyle = text => {
    const style = createElement.call(document,'span').style;
    cssText.set.call(style,text ?? ''); removeProperty.call(style,'caret-color'); return cssText.get.call(style);
  };
  const changed = records => records.some(record => record.type !== 'attributes' || record.attributeName !== 'style' ||
    stableStyle(record.oldValue) !== stableStyle(attribute.call(record.target,'style')));
  const observer = new MutationObserver(records => {if (changed(records)) ++epoch;});
  observer.observe(document,{subtree:true,childList:true,attributes:true,attributeOldValue:true,characterData:true});
  const listen = EventTarget.prototype.addEventListener;
  for (const name of ['input','change','focusin','focusout','scroll','resize'])
    listen.call(window,name,() => {++epoch;},{capture:true,passive:true});
  Object.defineProperty(window,key,{configurable:false,enumerable:false,writable:false,
    value:() => {if (changed(take.call(observer))) ++epoch; return {documentId,epoch};}});
}

export function reservePublicPhoneInput(directory,commandId) {
  if (!isAbsolute(directory ?? '') || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u.test(commandId)) stop('phone_input_rejected');
  const path = join(directory,'public-phone-inputs'); privateDirectory(path);
  let fd;
  try {
    fd = openSync(join(path,commandId + '.json'),constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW,0o600);
    // No input text, screenshots, URL, task, lease or credential is stored.
    writeFileSync(fd,JSON.stringify({version:1,commandId})); fsyncSync(fd);
  } catch (error) {stop(error.code === 'EEXIST' ? 'phone_action_already_used' : 'phone_input_rejected');}
  finally {if (fd != null) closeSync(fd);}
}

export function createPublicGoogleSession({page,task,job,expiresAt,trackerKey,observe,signal,clock = Date.now,
  sessionId = randomUUID(),reserveInput,onCancel = async () => {}}) {
  const normalized = normalizeTask(task);
  if (!normalized || normalized.kind !== 'search' || normalized.provider !== 'google' || taskDigest(normalized) !== job?.taskDigest ||
      !Number.isSafeInteger(expiresAt) || expiresAt > job.expiresAt - 5000 || typeof observe !== 'function' ||
      typeof trackerKey !== 'string' || !trackerKey || typeof onCancel !== 'function') stop('phone_input_rejected');
  let active = true, executing = false, channel = null, frame = null, decision = null, uncertain = false, navigationEpoch = 0, inputUntil = 0, lastTime = 0;
  const used = new Set(), frameIds = new WeakMap();
  const now = () => {const at = clock(); if (!Number.isSafeInteger(at) || at < lastTime) stop('phone_expired'); lastTime = at; return at;};
  const navigated = () => {++navigationEpoch;}; page.on('framenavigated',navigated);
  const valid = command => {
    if (!active || signal?.aborted || now() >= expiresAt) stop('phone_expired');
    if (command && (command.jobId !== job.jobId || command.taskDigest !== job.taskDigest || command.sessionId !== sessionId ||
        command.revision !== 1 || command.channelExpiresAt > expiresAt || command.expiresAt > expiresAt)) stop('phone_session_changed');
  };
  async function scope() {
    valid(); const observed = await observe(); valid();
    if (!observed || observed.url !== page.url() || !sameGoogleSearch(observed.url,normalized) && !googleChallengeUrl(observed.url))
      stop('phone_not_in_user_control');
    return {...observed,phase:googleChallengeUrl(observed.url) || observed.challenge ? 'challenge' : 'results'};
  }
  async function screenState() {
    valid();
    const main = page.mainFrame(), frames = page.frames(), values = [];
    if (!frames.includes(main) || frames.length > 32) stop('phone_frame_unavailable');
    for (const current of frames) {
      if (!frameIds.has(current)) frameIds.set(current,randomBytes(16).toString('hex'));
      const value = await current.evaluate(({key,main}) => {
        const tracked = globalThis[key]?.(); if (!tracked) return null;
        const focused = document.activeElement;
        const sensitiveFocus = !!focused && /password|one.time.code|cc-|card.?number|\b(?:otp|cvv|cvc|pin)\b/iu.test(
          [focused.getAttribute?.('type'),focused.getAttribute?.('autocomplete'),focused.getAttribute?.('name')].join(' '));
        return {...tracked,url:location.href,sensitiveFocus,
          ...(main ? {width:innerWidth,height:innerHeight,scrollX,scrollY,scale:visualViewport?.scale ?? 1} : {})};
      },{key:trackerKey,main:current === main});
      if (!value || !Number.isSafeInteger(value.epoch) || value.epoch < 0 || typeof value.documentId !== 'string' ||
          typeof value.url !== 'string' || typeof value.sensitiveFocus !== 'boolean') stop('phone_frame_unavailable');
      if (current === main && (!Number.isSafeInteger(value.width) || !Number.isSafeInteger(value.height) ||
          value.width < 1 || value.height < 1 || value.width > 4096 || value.height > 4096 || value.scale !== 1)) stop('phone_frame_unavailable');
      values.push({id:frameIds.get(current),...value});
    }
    return {navigationEpoch,frames:values,main:frameIds.get(main)};
  }
  async function capture() {
    const view = await scope(), before = await screenState();
    const bytes = await page.screenshot({type:'jpeg',quality:70,fullPage:false,caret:'hide',scale:'css',timeout:5000});
    try {
      const after = await screenState(), next = await scope();
      if (digest(before) !== digest(after) || view.url !== next.url || view.phase !== next.phase) stop('phone_stale_frame');
      if (!bytes.length || bytes.length > MAX_FRAME_BYTES) stop('phone_frame_unavailable');
      const main = after.frames.find(item => item.id === after.main);
      return {state:after,phase:next.phase,url:next.url,imageDigest:createHash('sha256').update(bytes).digest('hex'),
        width:main.width,height:main.height,data:bytes.toString('base64')};
    } finally {bytes.fill(0);}
  }
  async function stableCapture() {
    let previous;
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = await capture();
      if (previous && current.imageDigest === previous.imageDigest && current.phase === previous.phase &&
          current.url === previous.url && digest(current.state) === digest(previous.state)) return current;
      previous = current;
    }
    stop('phone_stale_frame');
  }
  function publishFrame(screen) {
    const result = normalizePhoneFrame({frameId:randomBytes(32).toString('hex'),mimeType:'image/jpeg',data:screen.data,
      width:screen.width,height:screen.height,capturedAt:now()});
    if (!result) stop('phone_frame_unavailable');
    const {data,...fingerprint} = screen;
    frame = {...fingerprint,frameId:result.frameId,capturedAt:result.capturedAt};
    return {status:'frame',frame:result};
  }
  async function human(raw,{signal:commandSignal} = {}) {
    const command = normalizePublicPhoneCommand(raw,now());
    if (!command) return unavailable('phone_input_rejected');
    try {valid(command);} catch (error) {return unavailable(safePhoneReason(error));}
    if (executing) return unavailable('phone_busy');
    // A missing Resume ACK must not trap the owner in an unconfirmed state.
    // Cancel may supersede that pending decision; a late ACK cannot undo it.
    if (decision && !(decision === 'resume_pending' && command.action.kind === 'cancel')) return unavailable('phone_not_in_user_control');
    if (uncertain && !['frame','cancel'].includes(command.action.kind)) return unavailable('phone_outcome_unknown');
    if (used.has(command.commandId)) return unavailable('phone_action_already_used');
    if (used.size >= 256) return unavailable('phone_unavailable');
    if (channel && (channel.id !== command.channelId || channel.expiresAt !== command.channelExpiresAt)) return unavailable('phone_busy');
    if (!channel && !['frame','resume','cancel'].includes(command.action.kind)) return unavailable('phone_not_in_user_control');
    channel ??= {id:command.channelId,expiresAt:command.channelExpiresAt};
    const check = () => {valid(command); if (commandSignal?.aborted || now() >= command.expiresAt) stop('phone_command_expired');};
    let dispatched = false;
    executing = true; used.add(command.commandId);
    try {
      check();
      if (command.action.kind === 'cancel') {
        decision = 'cancelled'; frame = null; inputUntil = 0; dispatched = true;
        await onCancel(); return {status:'cancelled'};
      }
      if (command.action.kind === 'resume') {
        const view = await scope(); check();
        if (view.phase !== 'results' || !sameGoogleSearch(view.url,normalized) || !view.text || !view.links?.length)
          stop('phone_not_in_user_control');
        decision = 'resume_pending'; frame = null; inputUntil = 0; return {status:'resumed'};
      }
      if (command.action.kind === 'frame') {const screen = await stableCapture(); check(); return publishFrame(screen);}
      const expected = frame, input = command.action;
      if (!expected || expected.frameId !== input.frameId || now() < expected.capturedAt ||
          now()-expected.capturedAt > PUBLIC_FRAME_MAX_AGE_MS) stop('phone_stale_frame');
      const current = await capture(); check();
      if (current.phase !== 'challenge') stop('phone_not_in_user_control');
      if (current.imageDigest !== expected.imageDigest || current.url !== expected.url || digest(current.state) !== digest(expected.state))
        stop('phone_stale_frame');
      if (['text','key'].includes(input.kind) && current.state.frames.some(value => value.sensitiveFocus)) stop('phone_input_rejected');
      if (input.kind === 'click' && (input.x >= current.width || input.y >= current.height)) stop('phone_input_rejected');
      if (digest(await screenState()) !== digest(current.state) || now()-expected.capturedAt > PUBLIC_FRAME_MAX_AGE_MS) stop('phone_stale_frame');
      check();
      if (typeof reserveInput !== 'function') stop('phone_input_rejected');
      reserveInput(command.commandId);
      frame = null; inputUntil = command.expiresAt; dispatched = true;
      if (input.kind === 'click') await page.mouse.click(input.x,input.y);
      else if (input.kind === 'text') await page.keyboard.insertText(input.text);
      else if (input.kind === 'key') await page.keyboard.press(input.key);
      else if (input.kind === 'scroll') await page.mouse.wheel(0,input.deltaY);
      check(); const next = await stableCapture(); check(); return publishFrame(next);
    } catch (error) {
      frame = null;
      if (dispatched) {uncertain = true; inputUntil = 0;}
      return dispatched ? {status:'outcome_unknown',reason:'phone_outcome_unknown'} : unavailable(safePhoneReason(error));
    } finally {executing = false;}
  }
  return {sessionId,expiresAt,human,
    get decision() {return decision;},
    get manualInput() {return active && !signal?.aborted && inputUntil > now() && now() < expiresAt && !decision;},
    accepted(result) {if (active && !signal?.aborted && now() < expiresAt && result?.status === 'resumed' && decision === 'resume_pending') decision = 'resumed';},
    close() {active = false; frame = null; inputUntil = 0; channel = null; used.clear(); page.off?.('framenavigated',navigated);},
  };
}
