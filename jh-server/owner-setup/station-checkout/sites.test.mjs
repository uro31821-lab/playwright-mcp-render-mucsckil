import test from 'node:test';
import assert from 'node:assert/strict';
import {allowedEntryUrl} from './contract.mjs';
import {normalizeSiteRequest, getCheckoutSites} from './sites.mjs';

const resolve = extra => getCheckoutSites({operation: 'resolve', ...extra});
const unsupported = {ok: false, reason: 'checkout_site_unsupported'};
const mismatch = {ok: false, reason: 'checkout_site_mismatch'};
const reviewRequired = {status: 'profile_review_required', reason: 'checkout_profile_review_required'};

test('site catalog lists six ordered destinations without granting live checkout support', () => {
  const result = getCheckoutSites({operation: 'list'});
  assert.equal(result.ok, true);
  assert.equal(result.defaultSiteId, 'samsung-kr');
  assert.deepEqual(result.sites.map(site => [site.id, site.category, site.priority]), [
    ['samsung-kr', 'shopping', 1], ['naver-shopping', 'shopping', 2], ['coupang', 'shopping', 3],
    ['naver-reservation', 'reservation', 4], ['jeju-air', 'travel', 5], ['trip-com', 'travel', 6],
  ]);
  for (const site of result.sites) {
    assert.deepEqual(Object.keys(site).sort(), ['category', 'homepage', 'id', 'name', 'priority']);
    assert.equal(allowedEntryUrl(site.homepage), site.homepage);
    assert.equal(resolve({siteId: site.id}).site.id, site.id);
    assert.deepEqual(resolve({siteId: site.id}).execution, reviewRequired);
  }
});

test('category lists preserve global default and contain only the requested category', () => {
  for (const [category, ids] of [
    ['shopping', ['samsung-kr', 'naver-shopping', 'coupang']],
    ['reservation', ['naver-reservation']], ['travel', ['jeju-air', 'trip-com']],
  ]) {
    const result = getCheckoutSites({operation: 'list', category});
    assert.equal(result.defaultSiteId, 'samsung-kr');
    assert.deepEqual(result.sites.map(site => site.id), ids);
    assert.ok(result.sites.every(site => site.category === category));
  }
});

test('delegated default and category selection resolve Samsung, Naver reservation and Jeju Air', () => {
  const result = resolve();
  assert.deepEqual(result, {ok: true, site: {id: 'samsung-kr', name: '삼성닷컴', category: 'shopping',
    homepage: 'https://www.samsung.com/sec/', priority: 1}, url: 'https://www.samsung.com/sec/',
    selection: 'default', execution: reviewRequired});
  for (const [category, id] of [['shopping', 'samsung-kr'], ['reservation', 'naver-reservation'], ['travel', 'jeju-air']]) {
    const selected = resolve({category});
    assert.equal(selected.site.id, id);
    assert.equal(selected.selection, 'category');
    assert.equal(selected.url, selected.site.homepage);
    assert.deepEqual(selected.execution, reviewRequired);
  }
  assert.equal(resolve({siteId: 'trip-com', category: 'travel'}).selection, 'site');
});

test('a selected product link stays the canonical link including query order and options', () => {
  const rawUrl = 'https://WWW.SAMSUNG.COM/sec/mobile-accessories/selected-model/?color=black&quantity=2&campaign=a%20b';
  const canonicalUrl = allowedEntryUrl(rawUrl);
  const request = {operation: 'resolve', category: 'shopping', siteId: 'samsung-kr', url: rawUrl};
  assert.deepEqual(normalizeSiteRequest(request), {...request, url: canonicalUrl});
  const result = getCheckoutSites(request);
  assert.equal(result.url, canonicalUrl);
  assert.notEqual(result.url, result.site.homepage);
  assert.equal(result.selection, 'url');
  assert.deepEqual(result.execution, reviewRequired);
  assert.equal(request.url, rawUrl);
});

test('only the catalog exact hosts identify selected links across all six sites', () => {
  for (const [siteId, url] of [
    ['samsung-kr', 'https://www.samsung.com/sec/mobile-accessories/selected-model/'],
    ['naver-shopping', 'https://shopping.naver.com/'],
    ['naver-shopping', 'https://search.shopping.naver.com/search/all?query=Samsung&sort=rel'],
    ['naver-shopping', 'https://smartstore.naver.com/selected-store/products/12345?quantity=2'],
    ['naver-shopping', 'https://brand.naver.com/selected-store/products/12345'],
    ['coupang', 'https://www.coupang.com/vp/products/12345?itemId=67890&vendorItemId=123456'],
    ['naver-reservation', 'https://booking.naver.com/booking/6/bizes/12345'],
    ['naver-reservation', 'https://pcmap.place.naver.com/restaurant/12345/booking'],
    ['jeju-air', 'https://www.jejuair.net/ko/main/base/index.do'],
    ['trip-com', 'https://kr.trip.com/hotels/detail/?hotelId=12345&adults=2'],
  ]) {
    const result = resolve({url});
    assert.equal(result.ok, true, url);
    assert.equal(result.site.id, siteId, url);
    assert.equal(result.selection, 'url');
    assert.equal(result.url, allowedEntryUrl(url));
  }
});

test('unknown hosts, deceptive suffixes, other locales and paths outside Samsung Korea are unsupported', () => {
  for (const url of [
    'https://www.samsung.com.evil.example/sec/', 'https://samsung.com/sec/',
    'https://www.samsung.com./sec/', 'https://www.samsung.com/us/', 'https://www.samsung.com/sec',
    'https://www.samsung.com/secret/', 'https://www.samsung.com/sec-other/',
    'https://www.samsung.com/sec/../us/', 'https://www.samsung.com/%73ec/',
    'https://www.naver.com/', 'https://pay.naver.com/', 'https://shopping.naver.com.evil.example/',
    'https://evil.shopping.naver.com/', 'https://m.coupang.com/', 'https://coupang.com/',
    'https://m.place.naver.com/', 'https://jejuair.net/', 'https://www.trip.com/',
    'https://www.booking.com/', 'https://unknown.example/',
  ]) assert.deepEqual(resolve({url}), unsupported, url);
  assert.deepEqual(resolve({siteId: 'unknown-site'}), unsupported);
  assert.deepEqual(resolve({siteId: 'unknown-site', url: 'https://www.coupang.com/'}), unsupported);
});

test('explicit URL, site and category conflicts fail instead of choosing a different destination', () => {
  for (const request of [
    {siteId: 'coupang', url: 'https://www.samsung.com/sec/'},
    {category: 'travel', url: 'https://www.samsung.com/sec/'},
    {category: 'shopping', siteId: 'jeju-air'},
    {category: 'travel', siteId: 'naver-reservation'},
    {category: 'shopping', siteId: 'naver-shopping', url: 'https://booking.naver.com/'},
    {category: 'reservation', siteId: 'trip-com', url: 'https://kr.trip.com/'},
  ]) assert.deepEqual(resolve(request), mismatch, JSON.stringify(request));
});

test('request normalization rejects unknown fields, invalid types, extra operations and oversized values', () => {
  const valid = {operation: 'resolve'};
  for (const raw of [
    null, undefined, [], 'resolve', 1, new Date(), Object.create({operation: 'resolve'}), {},
    {operation: 'open'}, {operation: ['resolve']}, {operation: 'resolve '},
    {operation: 'list', siteId: 'coupang'}, {operation: 'list', url: 'https://www.coupang.com/'},
    {...valid, merchantId: 'coupang'}, {...valid, selector: '#buy'}, {...valid, profile: {}},
    {...valid, category: 'hotel'}, {...valid, category: ''}, {...valid, category: null},
    {...valid, category: undefined}, {...valid, category: ['shopping']},
    {...valid, siteId: ''}, {...valid, siteId: null}, {...valid, siteId: undefined},
    {...valid, siteId: 12}, {...valid, siteId: 'Samsung-kr'}, {...valid, siteId: 'coupang '},
    {...valid, siteId: 'x'.repeat(81)}, {...valid, url: null}, {...valid, url: undefined},
    {...valid, url: new URL('https://www.coupang.com/')},
    {...valid, [Symbol('unknown')]: true}, JSON.parse('{"operation":"resolve","__proto__":{}}'),
  ]) {
    assert.equal(normalizeSiteRequest(raw), null);
    assert.deepEqual(getCheckoutSites(raw), unsupported);
  }
  assert.deepEqual(normalizeSiteRequest({operation: 'resolve', siteId: 'x'.repeat(80)}),
    {operation: 'resolve', siteId: 'x'.repeat(80)});
  assert.deepEqual(normalizeSiteRequest(Object.assign(Object.create(null), valid)), valid);
  const prefix = 'https://www.samsung.com/sec/';
  const longest = prefix + 'x'.repeat(4096 - prefix.length);
  assert.equal(normalizeSiteRequest({...valid, url: longest}).url, longest);
  assert.equal(normalizeSiteRequest({...valid, url: `${longest}x`}), null);
});

test('selected URLs retain the shared entry policy for secrets, credentials, malformed paths and private hosts', () => {
  for (const url of [
    'https://www.coupang.com/?token=secret', 'https://www.coupang.com/?%2574oken=secret',
    'https://www.samsung.com/sec/?returnUrl=https://www.samsung.com/sec/order/',
    'https://www.samsung.com/sec/?sessionId=secret', 'https://kr.trip.com/?password=secret',
    'https://booking.naver.com/?auth=secret', 'https://www.coupang.com/#access_token=secret',
    'https://user:password@www.coupang.com/', 'https://www.coupang.com:443/',
    'http://www.coupang.com/', 'https://www.samsung.com/sec/a%2fb',
    'https://www.coupang.com/\u0000', 'https://localhost/', 'https://127.0.0.1/',
  ]) {
    assert.equal(normalizeSiteRequest({operation: 'resolve', url}), null, url);
    assert.deepEqual(resolve({url}), unsupported, url);
  }
});

test('returned metadata cannot mutate future lists or resolution', () => {
  const listed = getCheckoutSites({operation: 'list'});
  listed.sites[0].homepage = 'https://attacker.example/';
  listed.sites.reverse();
  const selected = resolve();
  assert.equal(selected.url, 'https://www.samsung.com/sec/');
  selected.site.id = 'forged';
  selected.execution.status = 'ready';
  assert.equal(resolve().site.id, 'samsung-kr');
  assert.deepEqual(resolve().execution, reviewRequired);
  assert.equal(getCheckoutSites({operation: 'list'}).sites[0].id, 'samsung-kr');
});
