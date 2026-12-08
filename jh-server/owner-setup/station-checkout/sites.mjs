import {allowedEntryUrl, plainObject} from './contract.mjs';

const defaultSiteId = 'samsung-kr';
const categoryDefaults = Object.freeze({shopping: defaultSiteId, reservation: 'naver-reservation', travel: 'jeju-air'});
const categories = Object.freeze(Object.keys(categoryDefaults));
const siteIdPattern = /^[a-z0-9][a-z0-9._-]{0,79}$/u;

// These are destination identities, not reviewed browser profiles. Recognizing
// an exact host/path never authorizes requests, selectors, login or checkout.
// Official discovery sources; none is evidence of reviewed browser execution:
// https://www.samsung.com/sec/indexNonLogin/
// https://help.sell.smartstore.naver.com/faq/content.help?faqId=3993
// https://news.coupang.com/archives/61382/
// https://help.naver.com/service/11713/contents/3751?lang=ko&osType=COMMONOS
// https://www.jejuair.net/
// https://kr.trip.com/contents/service-guideline/terms.html
const catalog = [
  {id: 'samsung-kr', name: '삼성닷컴', category: 'shopping', homepage: 'https://www.samsung.com/sec/', priority: 1,
    entries: [{host: 'www.samsung.com', pathPrefix: '/sec/'}]},
  {id: 'naver-shopping', name: '네이버 쇼핑', category: 'shopping', homepage: 'https://shopping.naver.com/', priority: 2,
    entries: [
      {host: 'shopping.naver.com', pathPrefix: '/'},
      {host: 'search.shopping.naver.com', pathPrefix: '/'},
      {host: 'smartstore.naver.com', pathPrefix: '/'},
      {host: 'brand.naver.com', pathPrefix: '/'},
    ]},
  {id: 'coupang', name: '쿠팡', category: 'shopping', homepage: 'https://www.coupang.com/', priority: 3,
    entries: [{host: 'www.coupang.com', pathPrefix: '/'}]},
  {id: 'naver-reservation', name: '네이버 예약', category: 'reservation', homepage: 'https://booking.naver.com/', priority: 4,
    entries: [{host: 'booking.naver.com', pathPrefix: '/'}, {host: 'pcmap.place.naver.com', pathPrefix: '/'}]},
  {id: 'jeju-air', name: '제주항공', category: 'travel', homepage: 'https://www.jejuair.net/', priority: 5,
    entries: [{host: 'www.jejuair.net', pathPrefix: '/'}]},
  {id: 'trip-com', name: '트립닷컴', category: 'travel', homepage: 'https://kr.trip.com/', priority: 6,
    entries: [{host: 'kr.trip.com', pathPrefix: '/'}]},
];

const publicSite = ({id, name, category, homepage, priority}) => ({id, name, category, homepage, priority});
const unsupported = () => ({ok: false, reason: 'checkout_site_unsupported'});
const mismatch = () => ({ok: false, reason: 'checkout_site_mismatch'});

export function normalizeSiteRequest(raw) {
  if (!plainObject(raw) || !Object.hasOwn(raw, 'operation') || !['list', 'resolve'].includes(raw.operation)) return null;
  const keys = raw.operation === 'list' ? ['operation', 'category'] : ['operation', 'category', 'siteId', 'url'];
  if (Reflect.ownKeys(raw).some(key => !keys.includes(key))) return null;
  const request = {operation: raw.operation};
  if (Object.hasOwn(raw, 'category')) {
    if (!categories.includes(raw.category)) return null;
    request.category = raw.category;
  }
  if (Object.hasOwn(raw, 'siteId')) {
    if (typeof raw.siteId !== 'string' || !siteIdPattern.test(raw.siteId)) return null;
    request.siteId = raw.siteId;
  }
  if (Object.hasOwn(raw, 'url')) {
    const url = allowedEntryUrl(raw.url);
    if (!url) return null;
    request.url = url;
  }
  return request;
}

export function getCheckoutSites(raw) {
  const request = normalizeSiteRequest(raw);
  if (!request) return unsupported();
  if (request.operation === 'list') {
    return {ok: true, defaultSiteId,
      sites: catalog.filter(site => !request.category || site.category === request.category).map(publicSite)};
  }
  let site = request.siteId ? catalog.find(candidate => candidate.id === request.siteId) : null;
  if (request.siteId && !site) return unsupported();
  let selection;
  if (request.url) {
    const url = new URL(request.url);
    const linkedSite = catalog.find(candidate => candidate.entries.some(entry =>
      url.hostname === entry.host && url.pathname.startsWith(entry.pathPrefix)));
    if (!linkedSite) return unsupported();
    if (site && site.id !== linkedSite.id) return mismatch();
    site = linkedSite;
    selection = 'url';
  } else if (site) {
    selection = 'site';
  } else {
    site = catalog.find(candidate => candidate.id === (request.category ? categoryDefaults[request.category] : defaultSiteId));
    selection = request.category ? 'category' : 'default';
  }
  if (request.category && site.category !== request.category) return mismatch();
  return {ok: true, site: publicSite(site), url: request.url ?? site.homepage, selection,
    execution: {status: 'profile_review_required', reason: 'checkout_profile_review_required'}};
}
