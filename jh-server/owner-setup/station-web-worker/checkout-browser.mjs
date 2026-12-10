import {createHash, randomBytes} from 'node:crypto';
import {lookup as systemLookup} from 'node:dns/promises';
import {constants, closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {request as httpsRequest} from 'node:https';
import {isAbsolute, join} from 'node:path';
import {gunzipSync, inflateSync, brotliDecompressSync} from 'node:zlib';
import {setTimeout as pause} from 'node:timers/promises';
import {isPublicIPv4} from './browser.mjs';
import {allowedEntryUrl, normalizeCheckoutTask, validateSnapshotAction, safeFields, safeReasons} from '../station-checkout/contract.mjs';
import {checkoutProfileBinding} from '../station-checkout/capabilities.mjs';
import {MAX_FRAME_BYTES, normalizePhoneCommand, normalizePhoneFrame, normalizePhoneResult, safePhoneReason} from '../station-web/phone-contract.mjs';

// A merchant profile is trusted LOCAL deployment material. It is never taken
// from a task, page, snapshot, model-generated selector, or tool argument.
// There are deliberately no built-in, guessed airline/hotel/shop profiles.
const id = /^[a-z0-9][a-z0-9._-]{0,79}$/u;
const text = (value, max = 500) => typeof value === 'string' && value.length > 0 && value.length <= max &&
  value.trim() === value && !/[\u0000-\u001f\u007f]/u.test(value);
const object = value => !!value && typeof value === 'object' && !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const exact = (value, required, optional = []) => object(value) && required.every(key => Object.hasOwn(value, key)) &&
  Object.keys(value).every(key => required.includes(key) || optional.includes(key));
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const types = new Set(['document', 'stylesheet', 'script', 'xhr', 'fetch', 'image', 'font']);
const ACTION_MS = 25000, RESPONSE_MAX = 4 * 1024 * 1024, REQUEST_MAX = 64 * 1024;
// Receiver payloads do not include the server's selection module. This exact
// list only tightens the final gesture policy on an already reviewed entry.
// It cannot admit a URL, create a profile or authorize a request.
const phoneOnlyEntry = task => task.merchantId === 'samsung-kr' &&
  ['SM-R640NZKAKOO','SM-R640NZWAKOO','SM-R640NZDAKOO'].some(sku =>
    task.url === 'https://www.samsung.com/sec/buds/galaxy-buds4/buy/?modelCode=' + sku);
export const PHONE_FRAME_MAX_AGE_MS = 10000;
const reasonSet = new Set(safeReasons);
function stop(reason) {const error = Error(reasonSet.has(reason) ? reason : 'checkout_result_unverified'); throw error;}
const safeError = error => reasonSet.has(error?.message) ? error.message :
  /timeout/iu.test(error?.message ?? '') ? 'checkout_timeout' : 'checkout_result_unverified';

function profileUrl(raw) {
  if (!text(raw, 4096) || raw.includes('\\')) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash ||
        !url.hostname.includes('.') || /^[\d.]+$/u.test(url.hostname) ||
        /(?:^|\.)(?:localhost|local|localdomain|internal)$/iu.test(url.hostname) ||
        !url.hostname.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(label)) ||
        /%(?:00|2f|5c)/iu.test(url.pathname)) return null;
    return url;
  } catch {return null;}
}
const targetValid = value => exact(value, ['selector']) && text(value.selector, 500) ||
  exact(value, ['role', 'name']) && ['button', 'link', 'textbox', 'combobox', 'spinbutton', 'radio', 'checkbox', 'heading', 'generic'].includes(value.role) && text(value.name, 160);
const pathValid = value => typeof value === 'string' && value.startsWith('/') && !/[?#\\\u0000-\u001f]/u.test(value) &&
  value.length <= 1000 && new URL(value, 'https://profile.invalid').pathname === value;
function fieldsValid(fields) {
  return object(fields) && Object.keys(fields).length <= 40 && Object.entries(fields).every(([name, rule]) =>
    text(name, 100) && exact(rule, [], ['literal', 'maxLength', 'values', 'required']) &&
    (rule.literal == null || typeof rule.literal === 'string' && rule.literal.length <= 500) &&
    (rule.maxLength == null || Number.isSafeInteger(rule.maxLength) && rule.maxLength >= 0 && rule.maxLength <= 4000) &&
    (rule.values == null || Array.isArray(rule.values) && rule.values.length > 0 && rule.values.length <= 100 && rule.values.every(value => typeof value === 'string' && value.length <= 500)) &&
    (rule.required == null || typeof rule.required === 'boolean'));
}
function validFields(values, fields) {
  if (!fieldsValid(fields) || !object(values) || Object.keys(values).some(key => !Object.hasOwn(fields, key))) return false;
  return Object.entries(fields).every(([key, rule]) => {
    if (!Object.hasOwn(values, key)) return rule.required !== true;
    const value = values[key];
    return typeof value === 'string' && !/[\u0000-\u001f\u007f]/u.test(value) &&
      value.length <= (rule.maxLength ?? 500) && (rule.literal == null || value === rule.literal) &&
      (rule.values == null || rule.values.includes(value));
  });
}
function parameters(search) {
  const out = Object.create(null);
  for (const [key, value] of search) {if (Object.hasOwn(out, key)) return null; out[key] = value;}
  return out;
}

export function validateCheckoutProfile(raw) {
  if (!exact(raw, ['version', 'id', 'reviewed', 'reviewRevision', 'startUrl', 'pages', 'network'], ['entryUrls']) || raw.version !== 1 ||
      !id.test(raw.id) || raw.reviewed !== true || !text(raw.reviewRevision, 160) || !profileUrl(raw.startUrl) ||
      !Array.isArray(raw.pages) || !raw.pages.length || raw.pages.length > 50 ||
      !Array.isArray(raw.network) || !raw.network.length || raw.network.length > 200) return null;
  if (Object.hasOwn(raw, 'entryUrls') && (!Array.isArray(raw.entryUrls) || raw.entryUrls.length > 50 ||
      raw.entryUrls.some(url => typeof url !== 'string' || allowedEntryUrl(url) !== url || url === raw.startUrl) ||
      new Set(raw.entryUrls).size !== raw.entryUrls.length)) return null;
  const rules = new Map();
  for (const rule of raw.network) {
    const origin = profileUrl(rule?.origin);
    if (!exact(rule, ['id', 'origin', 'path', 'method', 'resourceTypes', 'mode', 'query'], ['body']) ||
        !id.test(rule.id) || rules.has(rule.id) || !origin || origin.origin !== rule.origin || !pathValid(rule.path) ||
        !['GET', 'HEAD', 'POST', 'PUT', 'PATCH'].includes(rule.method) || !['read', 'prepare', 'authentication', 'final'].includes(rule.mode) ||
        !Array.isArray(rule.resourceTypes) || !rule.resourceTypes.length || rule.resourceTypes.some(value => !types.has(value)) ||
        !fieldsValid(rule.query) || (rule.mode === 'read' && !['GET', 'HEAD'].includes(rule.method))) return null;
    if (!['GET', 'HEAD'].includes(rule.method)) {
      if (!exact(rule.body, ['encoding', 'fields']) || !['json', 'form'].includes(rule.body.encoding) || !fieldsValid(rule.body.fields)) return null;
    } else if (rule.body != null) return null;
    rules.set(rule.id, rule);
  }
  const pageIds = new Set(), finalTargets = new Set();
  for (const page of raw.pages) {
    const origin = profileUrl(page?.origin);
    if (!exact(page, ['id', 'origin', 'path', 'query', 'phase', 'identity', 'controls'], ['summary', 'finalControl']) ||
        !id.test(page.id) || pageIds.has(page.id) || !origin || origin.origin !== page.origin || !pathValid(page.path) ||
        !fieldsValid(page.query) || !['prepare', 'authentication', 'review'].includes(page.phase) ||
        !exact(page.identity, ['target', 'text']) || !targetValid(page.identity.target) || !text(page.identity.text, 240) ||
        !Array.isArray(page.controls) || page.controls.length > 50) return null;
    pageIds.add(page.id);
    if (page.phase === 'review') {
      if (page.controls.length || !exact(page.summary, ['merchant', 'purpose', 'amount', 'currency', 'selectedOptions']) ||
          ['merchant', 'purpose', 'amount', 'currency'].some(key => !targetValid(page.summary[key])) ||
          !Array.isArray(page.summary.selectedOptions) || page.summary.selectedOptions.length > 30 ||
          page.summary.selectedOptions.some(target => !targetValid(target)) ||
          !exact(page.finalControl, ['target', 'label', 'requestRules']) || !targetValid(page.finalControl.target) || !text(page.finalControl.label, 160) ||
          !Array.isArray(page.finalControl.requestRules) || !page.finalControl.requestRules.length ||
          page.finalControl.requestRules.some(ruleId => rules.get(ruleId)?.mode !== 'final')) return null;
      finalTargets.add(JSON.stringify(page.finalControl.target));
    } else if (page.summary != null || page.finalControl != null) return null;
    if (page.phase === 'authentication' && page.controls.length) return null;
  }
  for (const page of raw.pages) {
    const controlIds = new Set();
    for (const control of page.controls) {
      if (!exact(control, ['id', 'target', 'action', 'label', 'requestRules'], ['field', 'destination', 'values']) ||
          !id.test(control.id) || controlIds.has(control.id) || !targetValid(control.target) || finalTargets.has(JSON.stringify(control.target)) ||
          !['fill', 'select', 'click', 'navigate'].includes(control.action) || !text(control.label, 160) ||
          !Array.isArray(control.requestRules) || control.requestRules.some(ruleId => !['read', 'prepare'].includes(rules.get(ruleId)?.mode))) return null;
      controlIds.add(control.id);
      if (['fill', 'select'].includes(control.action)) {
        if (!safeFields.includes(control.field) || control.destination != null) return null;
        if (control.values != null && (!Array.isArray(control.values) || !control.values.length || control.values.some(value => typeof value !== 'string' || value.length > 200))) return null;
      } else if (control.field != null || control.values != null) return null;
      if (control.action === 'navigate') {if (!profileUrl(control.destination)) return null;}
      else if (control.destination != null) return null;
    }
  }
  const profile = structuredClone(raw);
  // Extra entries are exact, reviewed selections. They never redirect to the
  // home page or authorize every URL accepted by a page's query constraints.
  // Keep existing startUrl profiles compatible; new entries must resolve to
  // one prepare/authentication page and one read rule, with no final overlap.
  for (const url of profile.entryUrls ?? []) {
    const pages = pageCandidates(profile, url);
    const matches = profile.network.filter(rule => requestMatches(rule,
      {url, method: 'GET', type: 'document', body: null, contentType: ''}));
    if (pages.length !== 1 || !['prepare', 'authentication'].includes(pages[0].phase) ||
        matches.length !== 1 || matches[0].mode !== 'read') return null;
  }
  return pageCandidates(profile, profile.startUrl).length && profile.network.some(rule => rule.mode === 'read' &&
    requestMatches(rule, {url: profile.startUrl, method: 'GET', type: 'document', body: null, contentType: ''})) ? profile : null;
}

export function loadCheckoutProfiles(file) {
  if (!file) return [];
  if (!isAbsolute(file)) stop('checkout_profile_review_required');
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024) stop('checkout_profile_review_required');
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(raw) || raw.length > 50) stop('checkout_profile_review_required');
  const profiles = raw.map(validateCheckoutProfile);
  if (profiles.some(value => !value) || new Set(profiles.map(profile => profile.id)).size !== profiles.length) stop('checkout_profile_review_required');
  return profiles;
}

function pageCandidates(profile, raw) {
  const url = profileUrl(raw);
  if (!url) return [];
  return profile.pages.filter(page => page.origin === url.origin && page.path === url.pathname && validFields(parameters(url.searchParams), page.query));
}
// Read-only observation may span a document navigation. Retry only when the
// actual URL or main-document generation changed; a stable unreviewed page is
// still rejected immediately. No browser action is repeated here.
export async function observeCheckoutPage(profile, page, {signal, navigationEpoch = () => 0} = {}) {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (signal?.aborted) stop('checkout_cancelled');
    const url = page.url(), generation = navigationEpoch(), matches = [];
    for (const candidate of pageCandidates(profile, url)) {
      try {if (await readText(page, candidate.identity.target, 240) === candidate.identity.text) matches.push(candidate);} catch {}
    }
    if (signal?.aborted) stop('checkout_cancelled');
    if (page.url() !== url || navigationEpoch() !== generation) {
      if (attempt < 2) await page.waitForLoadState('domcontentloaded', {timeout: 5000});
      continue;
    }
    if (matches.length !== 1) stop('checkout_page_review_required');
    return matches[0];
  }
  stop('checkout_page_review_required');
}

// A newly issued frame must be stable across two exact consecutive captures.
// This is never used to replace the owner-seen frame during an input precheck.
export async function observeStablePhoneFrame(capture, {signal} = {}) {
  let previous;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (signal?.aborted) throw Error('phone_cancelled');
    const current = await capture();
    if (signal?.aborted) throw Error('phone_cancelled');
    if (previous && previous.imageDigest === current.imageDigest && previous.reviewDigest === current.reviewDigest &&
        previous.pageId === current.pageId && previous.phase === current.phase && digest(previous.state) === digest(current.state)) return current;
    previous = current;
  }
  throw Object.assign(Error('phone_stale_frame'), {code: 'PHONE_FRAMES_UNSTABLE'});
}
function requestMatches(rule, request) {
  const url = profileUrl(request.url);
  if (!url || url.origin !== rule.origin || url.pathname !== rule.path || request.method !== rule.method ||
      !rule.resourceTypes.includes(request.type) || !validFields(parameters(url.searchParams), rule.query)) return false;
  if (['GET', 'HEAD'].includes(request.method)) return !request.body?.length;
  if (!request.body || request.body.length > REQUEST_MAX) return false;
  try {
    const data = rule.body.encoding === 'json' && request.contentType.split(';')[0] === 'application/json' ? JSON.parse(request.body.toString('utf8')) :
      rule.body.encoding === 'form' && request.contentType.split(';')[0] === 'application/x-www-form-urlencoded' ? parameters(new URLSearchParams(request.body.toString('utf8'))) : null;
    return validFields(data, rule.body.fields);
  } catch {return false;}
}

// All browser HTTP traffic is fulfilled by this pinned HTTPS broker. Chromium
// has no independent DNS/network fallback. Credentials stay in its dedicated
// local profile and travel only to the exact, reviewed HTTPS request target.
function broker(input, {pins, request, signal, budget}) {
  const url = profileUrl(input.url), address = url && pins.get(url.hostname);
  if (!url || !address || !isPublicIPv4(address)) stop('checkout_private_address');
  if (++budget.requests > 256) stop('checkout_navigation_blocked');
  return new Promise((resolve, reject) => {
    let req, response, done = false;
    const end = (error, value) => {
      if (done) return; done = true; signal?.removeEventListener('abort', cancel);
      if (error) {req?.destroy(); response?.destroy(); reject(error);} else resolve(value);
    };
    const cancel = () => end(Error('checkout_cancelled'));
    if (signal?.aborted) {cancel(); return;}
    signal?.addEventListener('abort', cancel, {once: true});
    const headers = {'accept-encoding': 'identity'};
    for (const name of ['accept', 'accept-language', 'user-agent', 'content-type', 'cookie', 'authorization', 'origin', 'referer', 'x-csrf-token', 'x-xsrf-token', 'x-requested-with']) {
      const value = input.headers[name];
      if (typeof value === 'string' && value.length <= 16384 && !/[\r\n]/u.test(value)) headers[name] = value;
    }
    try {
      req = request({protocol: 'https:', hostname: url.hostname, servername: url.hostname, port: 443,
        path: url.pathname + url.search, method: input.method, headers, agent: false, rejectUnauthorized: true, maxHeaderSize: 32768, timeout: 15000,
        lookup: (host, options, callback) => host !== url.hostname ? callback(Error('checkout_navigation_blocked')) :
          options?.all ? callback(null, [{address, family: 4}]) : callback(null, address, 4)}, res => {
        response = res;
        const status = res.statusCode;
        if (!Number.isInteger(status) || status < 200 || status > 599) {end(Error('checkout_result_unverified')); return;}
        const headers = {};
        for (const name of ['content-type', 'content-security-policy', 'x-content-type-options', 'set-cookie', 'access-control-allow-origin', 'access-control-allow-credentials', 'vary']) {
          const value = res.headers[name];
          if (typeof value === 'string') headers[name] = value;
          else if (name === 'set-cookie' && Array.isArray(value)) headers[name] = value.join('\n');
        }
        headers['cache-control'] = 'no-store';
        if (status >= 300 && status < 400 && status !== 304) {
          let redirect;
          try {redirect = new URL(res.headers.location, input.url).href;} catch {end(Error('checkout_navigation_blocked')); return;}
          res.destroy(); end(null, {status, headers, redirect, body: Buffer.alloc(0)}); return;
        }
        const chunks = []; let size = 0;
        res.on('data', chunk => {
          const bytes = Buffer.from(chunk); size += bytes.length; budget.bytes += bytes.length;
          if (size > RESPONSE_MAX || budget.bytes > 24 * 1024 * 1024) {end(Error('checkout_result_unverified')); return;}
          chunks.push(bytes);
        });
        res.once('error', () => end(Error('checkout_result_unverified')));
        res.once('aborted', () => end(Error('checkout_result_unverified')));
        res.once('end', () => {
          if (done) return;
          try {
            let body = Buffer.concat(chunks); const encoding = res.headers['content-encoding'];
            const options = {maxOutputLength: RESPONSE_MAX};
            if (encoding === 'gzip') body = gunzipSync(body, options);
            else if (encoding === 'deflate') body = inflateSync(body, options);
            else if (encoding === 'br') body = brotliDecompressSync(body, options);
            else if (encoding && encoding !== 'identity') throw Error();
            if (body.length > RESPONSE_MAX) throw Error();
            end(null, {status, headers, body});
          } catch {end(Error('checkout_result_unverified'));}
        });
      });
      req.once('timeout', () => end(Error('checkout_timeout')));
      req.once('error', () => end(Error('checkout_result_unverified')));
      if (input.body?.length) req.write(input.body);
      req.end();
    } catch {end(Error('checkout_result_unverified'));}
  });
}

const locatorFor = (page, target) => target.selector ? page.locator(target.selector) : page.getByRole(target.role, {name: target.name, exact: true});
async function uniqueElement(page, target) {
  const locator = locatorFor(page, target), count = await locator.count();
  if (count > 100) stop('checkout_page_review_required');
  const elements = [];
  for (let index = 0; index < count; index++) {
    const item = locator.nth(index);
    if (await item.isVisible()) elements.push(await item.elementHandle());
  }
  if (elements.length !== 1 || !elements[0]) stop('checkout_control_unavailable');
  return elements[0];
}

// Fixed internal DOM readers/actions only. Page content is data, never code or
// instructions. Locators originate in the reviewed profile; refs are random.
function describeElement(node) {
  const clean = value => String(value ?? '').replace(/\s+/gu, ' ').trim().slice(0, 1000);
  return {id: node.id ?? '', checked: node.checked === true, tag: node.tagName?.toLowerCase(), type: node.getAttribute('type')?.toLowerCase() ?? '',
    label: clean(node.getAttribute('aria-label') || [...(node.labels ?? [])].map(label => label.innerText).join(' ') || node.innerText || node.getAttribute('placeholder')),
    text: clean(node.innerText), value: typeof node.value === 'string' ? node.value : '', href: node.href ?? '',
    autocomplete: node.getAttribute('autocomplete') ?? '', name: node.getAttribute('name') ?? '',
    disabled: node.disabled === true || node.getAttribute('aria-disabled') === 'true',
    visible: node.isConnected && node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden',
    options: node.tagName === 'SELECT' ? [...node.options].filter(option => !option.disabled).slice(0, 100)
      .map(option => ({value: option.value, label: clean(option.label)})) : []};
}
const sensitive = value => /password|one.time.code|cc-|card.?number|\b(?:otp|cvv|cvc|pin)\b|비밀번호|인증번호|카드번호|보안코드/iu.test(value);
// Only disambiguate the two reviewed opt-outs on the exact observed product.
// The display string never substitutes for the original label in the action.
// A checked radio is no longer a pending choice. No default is selected here.
const declines = new Map([
  ['option-mx-careplus-no', '삼성케어플러스 신청 안 함'],
  ['option-divide-payment-no', '나눠서 결제 신청 안 함'],
]);
function displayChoice(session, control, descriptor) {
  const {label, id, tag, type, checked} = descriptor;
  if (!session.phoneOnly || label !== '신청 안 함') return label;
  if (session.entry !== 'https://www.samsung.com/sec/buds/galaxy-buds4/buy/?modelCode=SM-R640NZKAKOO' ||
      session.page.url() !== session.entry || control.action !== 'click' || tag !== 'input' || type !== 'radio' ||
      !declines.has(id) || control.target.selector !== '#' + id) stop('checkout_control_unavailable');
  return checked ? null : declines.get(id);
}
function validControl(control, descriptor) {
  if (!descriptor.visible || descriptor.disabled || descriptor.label !== control.label ||
      sensitive([descriptor.type, descriptor.autocomplete, descriptor.name, descriptor.label].join(' '))) return false;
  if (control.action === 'fill') return ['input', 'textarea'].includes(descriptor.tag) &&
    !['password', 'file', 'hidden', 'submit', 'button', 'image', 'checkbox', 'radio'].includes(descriptor.type);
  if (control.action === 'select') return descriptor.tag === 'select' && descriptor.options.length > 0 &&
    (!control.values || descriptor.options.every(option => control.values.includes(option.value)));
  if (control.action === 'navigate') return descriptor.tag === 'a' && descriptor.href === control.destination;
  return ['button', 'input', 'a'].includes(descriptor.tag) && descriptor.type !== 'file';
}
async function readText(page, target, max) {
  const element = await uniqueElement(page, target);
  const value = (await element.innerText()).replace(/\s+/gu, ' ').trim();
  if (!text(value, max)) stop('checkout_result_unverified');
  return value;
}
function displayUrl(raw) {const url = profileUrl(raw); return url ? url.origin + url.pathname : '';}

// Installed before merchant scripts. The nonce and captured native event
// getters remain in this closure, not in DOM attributes or page globals. A
// page-supplied `{trusted:true}` or synthetic HTMLElement.click() cannot arm it.
function installHumanPaymentLatch({binding, nonce, pages, phoneOnly}) {
  if (window.top !== window) return;
  const emit = globalThis[binding];
  const trusted = Object.getOwnPropertyDescriptor(new Event('jh-probe'), 'isTrusted')?.get;
  const clientX = Object.getOwnPropertyDescriptor(MouseEvent.prototype, 'clientX')?.get;
  const clientY = Object.getOwnPropertyDescriptor(MouseEvent.prototype, 'clientY')?.get;
  const detail = Object.getOwnPropertyDescriptor(UIEvent.prototype, 'detail')?.get;
  const composed = Event.prototype.composedPath, listen = EventTarget.prototype.addEventListener;
  const matches = Element.prototype.matches, attribute = Element.prototype.getAttribute;
  const content = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent').get;
  if (typeof emit !== 'function' || typeof trusted !== 'function') return;
  delete globalThis[binding];
  listen.call(window, 'click', event => {
    if (!trusted.call(event)) return;
    const path = composed.call(event);
    for (const current of pages.filter(page => location.origin === page.origin && location.pathname === page.path)) {
      const expected = current.finalControl;
      for (const node of path) {
        let label, same;
        try {
          const target = expected.target;
          label = String(attribute.call(node, 'aria-label') || content.call(node)).replace(/\s+/gu, ' ').trim();
          same = target.selector ? matches.call(node, target.selector) :
            target.role === 'button' && (node.tagName === 'BUTTON' || attribute.call(node, 'role') === 'button') && label === target.name;
        } catch {continue;}
        if (!same || label !== expected.label || node.disabled || attribute.call(node, 'aria-disabled') === 'true') continue;
        const data = {nonce, trusted: true, pageId: current.id, url: location.href, label};
        if (phoneOnly) {
          if (!clientX || !clientY || !detail || detail.call(event) !== 1) return;
          data.x = clientX.call(event); data.y = clientY.call(event);
        }
        void emit(data);
        break;
      }
    }
  }, {capture: true});
}

// A private, read-only counter catches changes that need not change rendered
// pixels (focus, form values, hidden attributes). No field values leave it.
function installPhoneFrameEpoch({key, documentId}) {
  if (window.top !== window) return;
  let epoch = 0;
  const take = MutationObserver.prototype.takeRecords;
  const attribute = Element.prototype.getAttribute, createElement = Document.prototype.createElement;
  const removeProperty = CSSStyleDeclaration.prototype.removeProperty;
  const cssText = Object.getOwnPropertyDescriptor(CSSStyleDeclaration.prototype, 'cssText');
  const stableStyle = text => {
    const style = createElement.call(document, 'span').style;
    cssText.set.call(style, text ?? ''); removeProperty.call(style, 'caret-color');
    return cssText.get.call(style);
  };
  // Playwright temporarily hides text carets for screenshots. Only that visual
  // property is ignored: every other style/content/attribute change invalidates
  // the generation, including a change while a screenshot is being captured.
  const changed = records => records.some(record => record.type !== 'attributes' || record.attributeName !== 'style' ||
    stableStyle(record.oldValue) !== stableStyle(attribute.call(record.target, 'style')));
  const observer = new MutationObserver(records => {if (changed(records)) ++epoch;});
  observer.observe(document, {subtree: true, childList: true, attributes: true, attributeOldValue: true, characterData: true});
  const listen = EventTarget.prototype.addEventListener;
  for (const name of ['input', 'change', 'focusin', 'focusout', 'scroll', 'resize'])
    listen.call(window, name, () => {++epoch;}, {capture: true, passive: true});
  Object.defineProperty(window, key, {configurable: false, enumerable: false, writable: false,
    value: () => {if (changed(take.call(observer))) ++epoch; return {documentId, epoch};}});
}

export function createCheckoutBrowser({chromium, userDataRoot, profiles = [], settings = {}, lookup = systemLookup,
  request = httpsRequest, clock = Date.now, onPhoneDiagnostic = () => {}} = {}) {
  if (!chromium?.launchPersistentContext || !isAbsolute(userDataRoot ?? '') ||
      !['chrome', 'msedge', 'chromium'].includes(settings.browserChannel ?? 'chrome') ||
      (settings.headless != null && typeof settings.headless !== 'boolean') || typeof onPhoneDiagnostic !== 'function') stop('browser_unavailable');
  const catalog = profiles.map(validateCheckoutProfile);
  if (catalog.some(value => !value) || new Set(catalog.map(profile => profile.id)).size !== catalog.length) stop('checkout_profile_review_required');
  const sessions = new Map(), closingSessions = new Set(); let executing = false, activeHuman;
  const phoneStop = reason => {throw Error(reason);};
  const stalePhone = stage => {
    // Optional local test observation only. No values, IDs, URLs, hashes or
    // screenshots leave this boundary, and observers cannot change rejection.
    try {onPhoneDiagnostic(stage);} catch {}
    phoneStop('phone_stale_frame');
  };
  function revokePhone(session) {
    if (session.phone) session.phoneClosed.add(session.phone.channelId + ':' + session.phone.revision);
    session.phone = null; session.phoneInput = null;
    if (session.phonePayment) {session.humanPayment = false; session.phonePaymentUntil = 0;}
  }
  function phoneLease(session) {
    if (session?.phone && clock() >= session.phone.expiresAt) revokePhone(session);
    return session?.phone ?? null;
  }
  function phonePaymentAuthentication(session, frame) {
    const lease = phoneLease(session), input = session.phoneInput;
    // Only the current private input on this observed authentication document
    // may continue a terminal payment handoff. Viewing the page alone, an
    // expired input or another tab never grants authentication authority.
    return !!(session.handedOff && session.phonePayment && lease?.mode === 'payment' && input &&
      input.channelId === lease.channelId && clock() < input.expiresAt && input.phase === 'authentication' &&
      frame === session.page.mainFrame() && input.url === session.page.url() &&
      input.navigationEpoch === session.navigationEpoch &&
      pageCandidates(session.profile, input.url).some(page => page.id === input.pageId && page.phase === 'authentication'));
  }
  function privateDirectory(path) {
    mkdirSync(path, {recursive: true, mode: 0o700});
    const stat = lstatSync(path);
    if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(path) !== path) stop('browser_unavailable');
  }
  function reserveAction(task) {
    privateDirectory(userDataRoot);
    const actions = join(userDataRoot, 'action-reservations'); privateDirectory(actions);
    let fd;
    try {
      fd = openSync(join(actions, task.actionId + '.json'), constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
      // No entered fields, passwords, cookies or browser content are persisted.
      // A crash keeps this marker: a new process may report uncertainty, never
      // execute this actionId again. The worker outbox holds the result receipt.
      writeFileSync(fd, JSON.stringify({version: 1, sessionId: task.sessionId, actionId: task.actionId, taskDigest: digest(task)}));
      fsyncSync(fd);
    } catch (error) {if (error.code === 'EEXIST') stop('checkout_action_already_used'); throw error;}
    finally {if (fd != null) closeSync(fd);}
  }
  function reservePhoneInput(commandId) {
    const actions = join(userDataRoot, 'action-reservations'); privateDirectory(actions);
    let fd;
    try {
      fd = openSync(join(actions, commandId + '.json'), constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
      // A crash/unknown delivery must never replay an input. In particular, do
      // not write a payload or even a password-derived payload hash here.
      writeFileSync(fd, JSON.stringify({version: 1, commandId})); fsyncSync(fd);
    } catch (error) {
      phoneStop(error.code === 'EEXIST' ? 'phone_action_already_used' : 'phone_input_rejected');
    } finally {if (fd != null) closeSync(fd);}
  }
  const manualFile = sessionId => join(userDataRoot, 'manual-sessions', sessionId + '.json');
  function reserveManualSession(task, session, current) {
    privateDirectory(join(userDataRoot, 'manual-sessions'));
    let fd;
    try {
      fd = openSync(manualFile(task.sessionId), constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
      writeFileSync(fd, JSON.stringify({version: 1, sessionId: task.sessionId, merchantId: session.profile.id,
        state: 'user_control', reviewDigest: digest([current.summary, current.finalControl])}));
      fsyncSync(fd);
    } catch (error) {if (error.code === 'EEXIST') stop('checkout_user_control'); throw error;}
    finally {if (fd != null) closeSync(fd);}
  }
  function base(task, session) {
    return {sessionId: task.sessionId, actionId: task.actionId, state: 'needs_user', revision: session?.revision ?? 0,
      merchantId: session?.profile.id ?? task.merchantId ?? '', url: session ? displayUrl(session.page.url()) : '', title: '', controls: []};
  }
  function issue(task, session, reason, state = 'needs_user') {
    const result = {...base(task, session), state, reason};
    if (session) {session.refs.clear(); session.last = result;}
    return result;
  }
  async function settle(session) {
    let stable = 0, generation = session.navigationEpoch;
    for (let count = 0; count < 80; count++) {
      if (session.signal?.aborted) stop('checkout_cancelled');
      if (session.blocked) return;
      if (session.redirect) {
        const url = session.redirect; session.redirect = null;
        await session.page.goto(url, {waitUntil: 'domcontentloaded', timeout: 15000});
      }
      await pause(100);
      let observedDocument;
      try {observedDocument = await session.page.evaluate(() => ({ready: document.readyState, url: location.href}));} catch {}
      const ready = observedDocument && ['interactive', 'complete'].includes(observedDocument.ready) && observedDocument.url === session.page.url();
      stable = !session.pending && !session.redirect && ready && generation === session.navigationEpoch ? stable + 1 : 0;
      generation = session.navigationEpoch;
      if (stable >= 3) return;
    }
    stop('checkout_timeout');
  }
  const observedPage = session => observeCheckoutPage(session.profile, session.page,
    {signal: session.signal, navigationEpoch: () => session.navigationEpoch});
  async function readReview(session, current) {
    const fields = current.summary;
    const amountText = await readText(session.page, fields.amount, 60), currency = await readText(session.page, fields.currency, 10);
    if (!/^(?:₩\s*)?(?:0|[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)(?:\s*원)?$/u.test(amountText) || currency !== 'KRW') stop('checkout_result_unverified');
    const amount = Number(amountText.replace(/[₩,원\s]/gu, ''));
    if (!Number.isSafeInteger(amount) || amount < 0) stop('checkout_result_unverified');
    const finalElement = await uniqueElement(session.page, current.finalControl.target), final = await finalElement.evaluate(describeElement);
    if (!final.visible || final.disabled || final.label !== current.finalControl.label) stop('checkout_result_unverified');
    const summary = {merchant: await readText(session.page, fields.merchant, 160), purpose: await readText(session.page, fields.purpose, 300),
      amount, currency, selectedOptions: await Promise.all(fields.selectedOptions.map(target => readText(session.page, target, 240)))};
    return {summary, finalControl: {label: final.label, observed: true, automatable: false}, finalElement, fingerprint: digest(final)};
  }
  async function snapshot(task, session) {
    await settle(session);
    if (session.blocked) stop(session.blocked);
    const current = await observedPage(session);
    const out = {...base(task, session), revision: ++session.revision, title: (await session.page.title()).replace(/\s+/gu, ' ').trim().slice(0, 240)};
    session.refs.clear(); session.current = current;
    if (current.phase === 'authentication') {
      session.manual = 'authentication';
      return session.last = {...out, state: 'needs_user', reason: 'checkout_authentication_required',
        handoff: {surface: 'hospital_pc_window', reason: 'authentication'}};
    }
    // Unknown password/OTP/challenge content is never made actionable even if
    // a surrounding page happens to match a previously reviewed prepare page.
    // Card fields on an exact reviewed order page belong to the terminal human
    // payment handoff. They are never returned as model controls. Password,
    // OTP and CAPTCHA still require their separate manual challenge boundary.
    const secret = session.page.locator('input[type="password"],input[autocomplete="one-time-code"],iframe[src*="recaptcha"],iframe[src*="hcaptcha"],#captcha' +
      (current.phase === 'review' ? '' : ',input[autocomplete^="cc-"]'));
    for (let index = 0; index < Math.min(await secret.count(), 30); index++) {
      if (await secret.nth(index).isVisible()) {
        session.manual = 'challenge';
        return session.last = {...out, state: 'needs_user', reason: 'checkout_challenge_required',
          handoff: {surface: 'hospital_pc_window', reason: 'challenge'}};
      }
    }
    if (current.phase === 'review') {
      const review = await readReview(session, current);
      session.finalElement = review.finalElement; session.finalFingerprint = review.fingerprint; session.manual = null;
      return session.last = {...out, state: 'ready_for_payment', reason: 'checkout_payment_ready', summary: review.summary,
        finalControl: review.finalControl};
    }
    if (session.manual) {
      return session.last = {...out, state: 'needs_user', reason: session.manual === 'authentication' ? 'checkout_authentication_required' : 'checkout_challenge_required',
        handoff: {surface: 'hospital_pc_window', reason: session.manual}};
    }
    for (const control of current.controls) {
      const handle = await uniqueElement(session.page, control.target), descriptor = await handle.evaluate(describeElement);
      if (!validControl(control, descriptor)) stop(sensitive(JSON.stringify(descriptor)) ? 'checkout_sensitive_field_blocked' : 'checkout_control_unavailable');
      const label = displayChoice(session, control, descriptor);
      if (label === null) {await handle.dispose(); continue;}
      const ref = 'r_' + randomBytes(16).toString('hex');
      session.refs.set(ref, {control, handle, fingerprint: digest(descriptor)});
      out.controls.push({ref, action: control.action, label,
        ...(['fill', 'select'].includes(control.action) ? {field: control.field} : {}),
        ...(control.action === 'select' ? {options: descriptor.options} : {})});
    }
    return session.last = {...out, state: 'ready'};
  }
  async function open(task, signal) {
    const profile = catalog.find(profile => profile.id === task.merchantId);
    if (!profile || !task.profileBinding) return issue(task, null, 'checkout_profile_review_required');
    const profileBinding = checkoutProfileBinding(profile);
    if (!profileBinding || task.profileBinding.reviewRevision !== profileBinding.reviewRevision ||
        task.profileBinding.profileDigest !== profileBinding.profileDigest) return issue(task, null, 'checkout_profile_changed');
    if (task.url !== profile.startUrl && !profile.entryUrls?.includes(task.url)) return issue(task, null, 'checkout_navigation_blocked');
    if (sessions.has(task.sessionId) || [...sessions.values()].some(session => session.profile.id === profile.id)) return issue(task, null, 'checkout_action_in_progress');
    privateDirectory(userDataRoot);
    const profileDirectory = join(userDataRoot, digest(['checkout-profile-v1', profile.id]));
    mkdirSync(profileDirectory, {recursive: true, mode: 0o700});
    if (!lstatSync(profileDirectory).isDirectory() || lstatSync(profileDirectory).isSymbolicLink()) stop('browser_unavailable');
    const pins = new Map();
    for (const host of new Set(profile.network.map(rule => new URL(rule.origin).hostname))) {
      let rows; try {rows = await lookup(host, {all: true, family: 4, verbatim: true});} catch {stop('checkout_dns_unavailable');}
      if (!Array.isArray(rows) || !rows.length || rows.some(row => !isPublicIPv4(row.address))) stop('checkout_private_address');
      pins.set(host, rows[0].address);
    }
    const channel = settings.browserChannel ?? 'chrome';
    const context = await chromium.launchPersistentContext(profileDirectory, {headless: settings.headless ?? false,
      ...(channel === 'chromium' ? {} : {channel}), timeout: 15000, acceptDownloads: false, serviceWorkers: 'block',
      permissions: [], viewport: null, args: ['--host-resolver-rules=MAP * ~NOTFOUND', '--disable-quic', '--disable-background-networking',
        '--disable-extensions', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp']});
    const pages = context.pages();
    const page = pages[0] ?? await context.newPage();
    for (const other of pages.slice(1)) await other.close();
    // Bind to the original entry before any navigation. A payment handoff can
    // occur well before the first phone frame request, or with no phone at all.
    const phoneOnly = phoneOnlyEntry(task);
    const session = {context, page, profile, profileBinding, pins, phoneOnly, entry: task.url, revision: 0, refs: new Map(), budget: {requests: 0, bytes: 0},
      rules: new Set(), pending: 0, signal, blocked: null, redirect: null, manual: null, last: null,
      current: null, finalElement: null, handedOff: false, humanPayment: false, handoffReview: null, finalAttempt: null,
      phone: null, phoneClosed: new Set(), phoneReleased: new Map(), phoneInput: null, phonePayment: phoneOnly, phonePaymentUntil: 0,
      navigationEpoch: 0, phoneFrameKey: '__jh_phone_frame_' + randomBytes(16).toString('hex')};
    sessions.set(task.sessionId, session);
    const binding = '__jh_user_payment_' + randomBytes(16).toString('hex'), nonce = randomBytes(32).toString('hex');
    await page.exposeBinding(binding, async (source, data) => {
      if (source.page !== page || source.frame !== page.mainFrame() || !session.handedOff ||
          data?.nonce !== nonce || data?.trusted !== true || data?.pageId !== session.current?.id ||
          data?.label !== session.last?.finalControl?.label || data?.url !== page.url()) return;
      if (session.phonePayment) {
        const lease = phoneLease(session), input = session.phoneInput;
        if (!lease || !input || input.channelId !== lease.channelId || clock() >= input.expiresAt) return;
        if (phoneOnly) {
          // A displayed frame, scroll, text or keyboard input cannot arm this
          // click. Only the validated tap on this document may grant it once.
          if (session.finalAttempt || lease.mode !== 'payment' || lease.revision !== session.revision || !input.tap || input.tap.used ||
              input.phase !== 'review' || input.pageId !== data.pageId || input.url !== data.url ||
              input.navigationEpoch !== session.navigationEpoch || input.tap.x !== data.x || input.tap.y !== data.y ||
              clock() >= input.tap.expiresAt) return;
          input.tap.used = true;
        }
        session.phonePaymentUntil = Math.min(lease.expiresAt, input.expiresAt);
        if (phoneOnly) session.phonePaymentUntil = Math.min(session.phonePaymentUntil, input.tap.expiresAt);
      }
      session.humanPayment = true; session.budget = {requests: 0, bytes: 0};
    });
    await context.addInitScript(installHumanPaymentLatch, {binding, nonce, phoneOnly, pages: profile.pages.filter(item => item.phase === 'review')});
    await context.addInitScript(installPhoneFrameEpoch, {key: session.phoneFrameKey, documentId: randomBytes(16).toString('hex')});
    page.on('framenavigated', frame => {
      if (frame === page.mainFrame()) {++session.navigationEpoch; if (session.phone) session.phone.frame = null;}
    });
    page.setDefaultTimeout(5000);
    context.on('page', other => {if (other !== page) other.close().catch(() => {});});
    page.on('download', download => download.cancel().catch(() => {}));
    if (!context.routeWebSocket) stop('browser_unavailable');
    await context.routeWebSocket('**/*', socket => socket.close());
    await context.route('**/*', async route => {
      const req = route.request(); let navigation = false, counted = false;
      try {
        const frame = req.frame(), triggeringInput = session.phoneInput;
        navigation = req.isNavigationRequest() && frame === page.mainFrame();
        const authenticationAllowed = () => !!session.manual || phonePaymentAuthentication(session, frame);
        const headers = await req.allHeaders(), input = {url: req.url(), method: req.method(), type: req.resourceType(),
          headers, contentType: headers['content-type'] ?? '', body: req.postDataBuffer()};
        const matches = profile.network.filter(rule => requestMatches(rule, input));
        // A final endpoint/body is never allowed by a prepare request rule.
        const final = matches.filter(rule => rule.mode === 'final');
        // A delayed request from an earlier input cannot borrow a later tap.
        if (final.length && phoneOnly && (!triggeringInput?.tap || frame !== page.mainFrame())) {
          await route.abort('blockedbyclient'); return;
        }
        if (final.length && session.handedOff && !session.humanPayment) await pause(75);
        const permitted = final.length ? session.handedOff && session.humanPayment &&
          (!phoneOnly || !session.finalAttempt && triggeringInput === session.phoneInput && triggeringInput.tap.used) &&
          (!session.phonePayment || phoneLease(session) && session.phoneInput && clock() < session.phonePaymentUntil) &&
          final.some(rule => session.current?.finalControl?.requestRules.includes(rule.id)) :
          matches.some(rule => rule.mode === 'read' || rule.mode === 'prepare' && session.rules.has(rule.id) ||
            rule.mode === 'authentication' && authenticationAllowed());
        const reviewedPage = !navigation || pageCandidates(profile, input.url).length > 0;
        // A reviewed login form may POST to a processing endpoint which is not
        // itself a display page. Only the user's manual authentication POST can
        // pass through it, and its response must still land on a reviewed page.
        // Final payment rules always take precedence over authentication rules.
        const authenticationTransit = navigation && input.method === 'POST' &&
          (session.manual === 'authentication' || phonePaymentAuthentication(session, frame)) &&
          !final.length && matches.some(rule => rule.mode === 'authentication');
        if (!permitted || !reviewedPage && !authenticationTransit) {
          if (!session.handedOff && (navigation || !['GET', 'HEAD'].includes(input.method))) session.blocked = final.length ? 'checkout_final_submission_blocked' : 'checkout_navigation_blocked';
          await route.abort('blockedbyclient'); return;
        }
        if (phoneOnly && final.length) {
          // Consume the session's only final attempt before any await. Neither
          // a lost response nor returning from authentication restores it.
          session.finalAttempt = 'unknown';
          session.humanPayment = false; session.phonePaymentUntil = 0;
        }
        ++session.pending; counted = true;
        const response = await broker(input, {pins, request, signal: session.signal, budget: session.budget});
        if (response.redirect) {
          // Browser redirects are never continued blindly. Preserve cookies in
          // a non-navigating response and perform the reviewed GET explicitly.
          const next = {url: response.redirect, method: 'GET', type: 'document', body: null, contentType: ''};
          const permittedRedirect = navigation && [301, 302, 303, 307, 308].includes(response.status) &&
            (['GET', 'HEAD'].includes(input.method) || [302, 303].includes(response.status)) && pageCandidates(profile, next.url).length &&
            profile.network.some(rule => requestMatches(rule, next) && (rule.mode === 'read' || rule.mode === 'authentication' && authenticationAllowed()));
          if (!permittedRedirect) {session.blocked = 'checkout_navigation_blocked'; await route.abort('blockedbyclient'); return;}
          session.redirect = next.url; await route.fulfill({status: 204, headers: response.headers, body: ''});
          if (phoneOnly && final.length) session.finalAttempt = 'forwarded';
          return;
        }
        // Do not render an unreviewed document (or execute its scripts) when a
        // processing endpoint responds without the required reviewed redirect.
        if (!reviewedPage) {session.blocked = 'checkout_navigation_blocked'; await route.abort('blockedbyclient'); return;}
        await route.fulfill(response);
        // This records delivery only, never whether a payment succeeded.
        if (phoneOnly && final.length && response.status < 300) session.finalAttempt = 'forwarded';
      } catch (error) {
        if (!session.handedOff) session.blocked = safeError(error);
        await route.abort('blockedbyclient').catch(() => {});
      } finally {if (counted) --session.pending;}
    });
    try {await page.goto(task.url, {waitUntil: 'domcontentloaded', timeout: 15000});}
    catch (error) {if (!session.redirect) throw error;}
    return snapshot(task, session);
  }

  async function handPaymentToUser(task, session) {
    // Re-observe the actual order and final control immediately before ending
    // automation. A final action is never dispatched by this engine.
    const previous = session.last, current = await snapshot(task, session);
    if (current.state !== 'ready_for_payment') stop('checkout_stale_snapshot');
    if (digest(previous.summary) !== digest(current.summary) || digest(previous.finalControl) !== digest(current.finalControl)) {
      // The merchant changed the order while the owner was considering it.
      // Return only this fresh review; do not enable local payment or create a
      // manual-session marker from the older summary. The exact receipt lets
      // the bridge safely release its pre-dispatch latch for a NEW handoff.
      return session.last = {...current, reason: 'checkout_review_changed'};
    }
    // This terminal marker commits BEFORE the local user can arm payment.
    // A crash before the completion receipt can never reopen automation.
    reserveManualSession(task, session, current);
    if (session.phoneOnly) session.handoffReview = digest([session.current.id, session.page.url(),
      digest([current.summary, current.finalControl, session.finalFingerprint])]);
    session.handedOff = true; session.rules.clear(); session.refs.clear(); session.manual = null;
    return session.last = {...current, state: 'user_control', reason: 'checkout_user_control',
      handoff: {surface: 'hospital_pc_window', reason: 'payment'}, controls: []};
  }

  async function phoneScreenState(session) {
    const state = await session.page.evaluate(key => {
      const tracked = globalThis[key]?.();
      return tracked ? {...tracked, url: location.href, width: innerWidth, height: innerHeight,
        scrollX, scrollY, scale: visualViewport?.scale ?? 1} : null;
    }, session.phoneFrameKey);
    if (!state || !Number.isSafeInteger(state.width) || !Number.isSafeInteger(state.height) ||
        state.width < 1 || state.height < 1 || state.width > 4096 || state.height > 4096 || state.scale !== 1)
      phoneStop('phone_frame_unavailable');
    return {...state, navigationEpoch: session.navigationEpoch};
  }
  async function capturePhone(session) {
    await settle(session);
    if (session.blocked) phoneStop('phone_frame_unavailable');
    const current = await observedPage(session), before = await phoneScreenState(session);
    const bytes = await session.page.screenshot({type: 'jpeg', quality: 70, fullPage: false, caret: 'hide', scale: 'css', timeout: 5000});
    try {
      const review = current.phase === 'review' ? await readReview(session, current) : null;
      const after = await phoneScreenState(session);
      // No frame is usable if its document, content, focus or viewport changed
      // during capture. The tracker excludes only screenshot caret styling.
      for (const field of ['documentId','url','navigationEpoch'])
        if (before[field] !== after[field]) stalePhone('capture_document');
      if (before.epoch !== after.epoch) stalePhone('capture_generation');
      for (const field of ['width','height','scrollX','scrollY','scale'])
        if (before[field] !== after[field]) stalePhone('capture_viewport');
      if (!bytes.length || bytes.length > MAX_FRAME_BYTES) phoneStop('phone_frame_unavailable');
      return {state: after, imageDigest: createHash('sha256').update(bytes).digest('hex'),
        reviewDigest: review ? digest([review.summary, review.finalControl, review.fingerprint]) : null,
        pageId: current.id, phase: current.phase, data: bytes.toString('base64')};
    } finally {bytes.fill(0);}
  }
  function phoneFrame(session, screen) {
    const lease = phoneLease(session);
    if (!lease) phoneStop('phone_expired');
    const frame = normalizePhoneFrame({frameId: randomBytes(32).toString('hex'), mimeType: 'image/jpeg', data: screen.data,
      width: screen.state.width, height: screen.state.height, capturedAt: clock()});
    if (!frame) phoneStop('phone_frame_unavailable');
    // Only non-content fingerprints stay in the engine. JPEG/text lifetime is
    // the dedicated in-memory phone request, never the ordinary receipt/outbox.
    const {data, ...metadata} = screen;
    lease.frame = {...metadata, frameId: frame.frameId, capturedAt: frame.capturedAt};
    return {status: 'frame', frame};
  }
  async function stablePhoneFrame(session) {
    try {return await observeStablePhoneFrame(() => capturePhone(session), {signal: session.signal});}
    catch (error) {if (error.code === 'PHONE_FRAMES_UNSTABLE') stalePhone('frame_unstable'); throw error;}
  }
  async function human(rawCommand, {signal} = {}) {
    const command = normalizePhoneCommand(rawCommand, clock());
    if (!command) return {status: 'unavailable', reason: Number.isSafeInteger(rawCommand?.expiresAt) && rawCommand.expiresAt <= clock()
      ? 'phone_command_expired' : 'phone_input_rejected'};
    const session = sessions.get(command.sessionId);
    if (!session || closingSessions.has(command.sessionId)) return {status: 'unavailable', reason: 'phone_session_changed'};
    if (executing) return {status: 'unavailable', reason: 'phone_busy'};
    if (command.profileBinding.reviewRevision !== session.profileBinding.reviewRevision ||
        command.profileBinding.profileDigest !== session.profileBinding.profileDigest)
      return {status: 'unavailable', reason: 'phone_profile_changed'};
    if (command.revision !== session.revision) return {status: 'unavailable', reason: 'phone_session_changed'};
    const payment = command.mode === 'payment';
    if (payment ? !session.handedOff || session.last?.state !== 'user_control' || !existsSync(manualFile(command.sessionId)) :
        session.handedOff || session.last?.state !== 'needs_user' || session.manual !== command.mode || session.last.handoff?.reason !== command.mode)
      return {status: 'unavailable', reason: 'phone_not_in_user_control'};
    let lease = phoneLease(session);
    const leaseKey = command.channelId + ':' + command.revision, released = session.phoneReleased.get(leaseKey);
    // A lost release receipt may be confirmed, but never recreate the old
    // frame/input lease. Expiry, cancellation and closure do not enter this map.
    if (command.action.kind === 'release' && released?.mode === command.mode &&
        released.expiresAt === command.channelExpiresAt && clock() < released.expiresAt) return {status: 'released'};
    if (session.phoneClosed.has(leaseKey)) return {status: 'unavailable', reason: 'phone_expired'};
    if (lease && (lease.channelId !== command.channelId || lease.mode !== command.mode || lease.expiresAt !== command.channelExpiresAt))
      return {status: 'unavailable', reason: 'phone_busy'};
    if (!lease && !['frame', 'release'].includes(command.action.kind)) return {status: 'unavailable', reason: 'phone_not_in_user_control'};
    if (!lease && session.phoneClosed.size >= 128) return {status: 'unavailable', reason: 'phone_unavailable'};
    if (signal?.aborted) return {status: 'unavailable', reason: 'phone_cancelled'};
    if (!lease) {
      lease = session.phone = {channelId: command.channelId, revision: command.revision, mode: command.mode, expiresAt: command.channelExpiresAt, frame: null};
      if (payment) {session.phonePayment = true; session.humanPayment = false;}
    }
    executing = true;
    const controller = new AbortController(), timeout = AbortSignal.timeout(Math.max(1, command.expiresAt - clock()));
    const combined = AbortSignal.any([controller.signal, timeout, ...(signal ? [signal] : [])]);
    let resolveDone, dispatched = false;
    activeHuman = {sessionId: command.sessionId, controller, done: new Promise(resolve => {resolveDone = resolve;})};
    session.signal = combined; session.budget = {requests: 0, bytes: 0};
    const abort = () => {revokePhone(session); void session.context.close().catch(() => {});};
    const current = () => {
      if (combined.aborted) phoneStop(signal?.aborted || controller.signal.aborted ? 'phone_cancelled' : 'phone_command_expired');
      if (clock() >= command.expiresAt) phoneStop('phone_command_expired');
      if (phoneLease(session) !== lease) phoneStop('phone_expired');
    };
    combined.addEventListener('abort', abort, {once: true});
    try {
      current();
      if (command.action.kind === 'release') {
        session.phoneReleased.set(leaseKey, {mode: lease.mode, expiresAt: lease.expiresAt});
        revokePhone(session); return {status: 'released'};
      }
      if (command.action.kind === 'frame') {
        const screen = await stablePhoneFrame(session); current(); return phoneFrame(session, screen);
      }
      const expected = lease.frame, at = clock();
      if (!expected || expected.frameId !== command.action.frameId) stalePhone('frame_reference');
      if (at < expected.capturedAt || at - expected.capturedAt > PHONE_FRAME_MAX_AGE_MS) stalePhone('frame_age');
      const before = await phoneScreenState(session);
      if (digest(before) !== digest(expected.state)) stalePhone('screen_before');
      const screen = await capturePhone(session); current();
      if (screen.imageDigest !== expected.imageDigest) stalePhone('image');
      if (screen.reviewDigest !== expected.reviewDigest) stalePhone('review');
      if (screen.pageId !== expected.pageId) stalePhone('page');
      const input = command.action;
      if (input.kind === 'click' && (input.x >= screen.state.width || input.y >= screen.state.height)) phoneStop('phone_input_rejected');
      // An authentication landing page may be displayed, but continuation is
      // an explicit release followed by the existing reviewed resume operation.
      if (!payment && command.mode === 'authentication' && screen.phase !== 'authentication') phoneStop('phone_not_in_user_control');
      if (payment && !['review', 'authentication'].includes(screen.phase) && input.kind !== 'scroll') phoneStop('phone_payment_manual_only');
      if (session.phoneOnly && payment && screen.phase === 'review' && input.kind !== 'scroll') {
        if (session.finalAttempt) phoneStop('phone_action_already_used');
        // A new frame is not new authorization for a different order. Pin
        // the exact page, summary and final control reviewed at handoff.
        if (digest([screen.pageId, screen.state.url, screen.reviewDigest]) !== session.handoffReview)
          stalePhone('handoff_review');
      }
      if (digest(await phoneScreenState(session)) !== digest(screen.state)) stalePhone('screen_final');
      if (clock() < expected.capturedAt || clock() - expected.capturedAt > PHONE_FRAME_MAX_AGE_MS) stalePhone('frame_age_final');
      current(); reservePhoneInput(command.commandId);
      lease.frame = null; dispatched = true;
      if (payment) {session.humanPayment = false; session.phonePaymentUntil = 0;}
      session.phoneInput = {channelId: lease.channelId, expiresAt: command.expiresAt,
        pageId: screen.pageId, phase: screen.phase, url: screen.state.url, navigationEpoch: screen.state.navigationEpoch};
      if (session.phoneOnly && payment && input.kind === 'click' && screen.phase === 'review') {
        session.phoneInput.tap = {x:input.x, y:input.y, used:false, expiresAt:expected.capturedAt + PHONE_FRAME_MAX_AGE_MS};
      }
      if (input.kind === 'click') await session.page.mouse.click(input.x, input.y);
      else if (input.kind === 'text') await session.page.keyboard.insertText(input.text);
      else if (input.kind === 'key') await session.page.keyboard.press(input.key);
      else if (input.kind === 'scroll') await session.page.mouse.wheel(0, input.deltaY);
      current();
      const next = await stablePhoneFrame(session); current();
      if (session.phoneOnly && payment && session.finalAttempt === 'unknown')
        return {status:'outcome_unknown', reason:'phone_outcome_unknown'};
      return phoneFrame(session, next);
    } catch (error) {
      if (lease) lease.frame = null;
      if (dispatched) return {status: 'outcome_unknown', reason: 'phone_outcome_unknown'};
      return {status: 'unavailable', reason: safePhoneReason(error)};
    } finally {
      combined.removeEventListener('abort', abort); session.signal = undefined; session.phoneInput = null;
      if (payment) {session.humanPayment = false; session.phonePaymentUntil = 0;}
      activeHuman = undefined; executing = false; resolveDone();
    }
  }

  async function execute(rawTask, {signal} = {}) {
    const task = normalizeCheckoutTask(rawTask);
    if (!task) stop('invalid_job');
    let session = sessions.get(task.sessionId);
    if (task.operation === 'close' && activeHuman?.sessionId === task.sessionId) {
      closingSessions.add(task.sessionId); revokePhone(session);
      const running = activeHuman; running.controller.abort(); await running.done;
    }
    if (executing) return {...base(task, session), reason: 'checkout_action_in_progress'};
    if (phoneLease(session) && task.operation !== 'close') return {...base(task, session), reason: 'checkout_user_control'};
    if ((session?.handedOff || existsSync(manualFile(task.sessionId))) && task.operation !== 'close') stop('checkout_user_control');
    if (signal?.aborted) stop('checkout_cancelled');
    reserveAction(task); executing = true;
    const timeout = AbortSignal.timeout(ACTION_MS), combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let dispatched = false;
    const abort = () => {
      const active = sessions.get(task.sessionId);
      if (active) {
        active.blocked = signal?.aborted ? 'checkout_cancelled' : 'checkout_timeout';
        void active.context.close().catch(() => {});
      }
    };
    combined.addEventListener('abort', abort, {once: true});
    try {
      if (task.operation === 'open') return await open(task, combined);
      if (!session) return issue(task, null, 'checkout_session_unavailable', task.operation === 'close' ? 'outcome_unknown' : 'needs_user');
      session.signal = combined; session.budget = {requests: 0, bytes: 0};
      if (task.operation === 'close') {
        revokePhone(session);
        await session.context.close(); sessions.delete(task.sessionId);
        return {...base(task, session), state: 'closed', revision: ++session.revision, url: '', controls: []};
      }
      if (['action', 'handoff', 'resume'].includes(task.operation) && task.revision !== session.revision) stop('checkout_stale_snapshot');
      if (task.operation === 'snapshot') return await snapshot(task, session);
      if (task.operation === 'handoff') {
        if (task.reason === 'payment') {
          if (session.last?.state !== 'ready_for_payment') stop('checkout_final_submission_blocked');
          return await handPaymentToUser(task, session);
        }
        if (session.last?.state !== 'needs_user' || session.last.handoff?.reason !== task.reason) stop('checkout_page_review_required');
        session.manual = task.reason; session.refs.clear();
        return session.last = {...session.last, actionId: task.actionId, revision: ++session.revision};
      }
      if (task.operation === 'resume') {
        if (!session.manual) stop('checkout_page_review_required');
        session.manual = null; session.blocked = null;
        return await snapshot(task, session);
      }
      if (!validateSnapshotAction(task, session.last)) stop('checkout_stale_snapshot');
      const observed = session.refs.get(task.ref);
      if (!observed || session.manual || session.last.state !== 'ready') stop('checkout_control_unavailable');
      const current = await observedPage(session);
      if (current.id !== session.current.id ||
          await readText(session.page, current.identity.target, 240) !== current.identity.text) stop('checkout_stale_snapshot');
      const descriptor = await observed.handle.evaluate(describeElement);
      if (digest(descriptor) !== observed.fingerprint || !validControl(observed.control, descriptor)) stop('checkout_stale_snapshot');
      if (displayChoice(session, observed.control, descriptor) !== session.last.controls.find(c => c.ref === task.ref)?.label)
        stop('checkout_stale_snapshot');
      session.refs.clear(); ++session.revision; session.rules = new Set(observed.control.requestRules);
      dispatched = true;
      if (task.action === 'navigate') {
        await session.page.goto(observed.control.destination, {waitUntil: 'domcontentloaded', timeout: 15000});
      } else {
        // Compare-and-act on the same DOM node in one browser task. Arbitrary
        // scripts, key presses, selectors, file uploads, form.submit and payment
        // methods are not operations in the remote contract.
        await observed.handle.evaluate((node, payload) => {
          const visible = node.isConnected && node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden';
          const label = String(node.getAttribute('aria-label') || [...(node.labels ?? [])].map(label => label.innerText).join(' ') || node.innerText || node.getAttribute('placeholder')).replace(/\s+/gu, ' ').trim();
          if (!visible || node.disabled || node.getAttribute('aria-disabled') === 'true' || label !== payload.label) throw Error('checkout_stale_snapshot');
          if (payload.decline && (node.id !== payload.decline || node.type !== 'radio' || node.checked ||
              location.href !== payload.entry)) throw Error('checkout_stale_snapshot');
          if (payload.action === 'click') {HTMLElement.prototype.click.call(node); return;}
          const prototype = node.tagName === 'SELECT' ? HTMLSelectElement.prototype : node.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          if (payload.action === 'select' && ![...node.options].some(option => option.value === payload.value && !option.disabled)) throw Error('checkout_stale_snapshot');
          Object.getOwnPropertyDescriptor(prototype, 'value').set.call(node, payload.value);
          node.dispatchEvent(new Event('input', {bubbles: true})); node.dispatchEvent(new Event('change', {bubbles: true}));
        }, {action: task.action, value: task.value, label: observed.control.label,
          ...(session.phoneOnly && descriptor.label === '신청 안 함' ? {decline: descriptor.id, entry: session.entry} : {})});
      }
      return await snapshot(task, session);
    } catch (error) {
      session ??= sessions.get(task.sessionId);
      return issue(task, session, session?.blocked ?? safeError(error), dispatched ? 'outcome_unknown' : 'needs_user');
    } finally {
      combined.removeEventListener('abort', abort);
      if (session) {session.rules.clear(); session.signal = undefined;}
      // Open creates the session after the entry lookup above.
      const opened = sessions.get(task.sessionId); if (opened) opened.signal = undefined;
      executing = false; closingSessions.delete(task.sessionId);
    }
  }
  return {execute, human: async (...args) => normalizePhoneResult(await human(...args)) ?? {status: 'unavailable', reason: 'phone_unavailable'},
    async close() {
      const running = activeHuman; running?.controller.abort();
      for (const session of sessions.values()) revokePhone(session);
      await Promise.all([...sessions.values()].map(session => session.context.close()));
      await running?.done; sessions.clear();
    }};
}
