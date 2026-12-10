import {normalizeCheckoutResult, plainObject} from './contract.mjs';

// Public, exact product links only. A draft is neither a reviewed profile nor
// evidence of price, availability, destination, order creation or payment.
const entry = 'https://www.samsung.com/sec/buds/galaxy-buds4/buy/';
const choices = new Map([
  ['SM-R640NZKAKOO', '블랙'],
  ['SM-R640NZWAKOO', '화이트'],
  ['SM-R640NZDAKOO', '핑크 골드'],
].map(([modelCode, color]) => {
  const url = entry + '?modelCode=' + modelCode;
  return [url, Object.freeze({merchantId: 'samsung-kr', url, product: '갤럭시 버즈4 프로',
    modelCode, color, quantity: 1, currency: 'KRW', state: 'draft'})];
}));

export function checkoutDraftForUrl(url) {
  return choices.get(url) ?? null;
}

// Reconstitute only an unmodified choice when receiving a serialized draft.
function canonicalDraft(raw) {
  const choice = plainObject(raw) && checkoutDraftForUrl(raw.url);
  return choice && Reflect.ownKeys(raw).length === Object.keys(choice).length &&
    Object.entries(choice).every(([key, value]) => Object.hasOwn(raw, key) && raw[key] === value) ? choice : null;
}

// A reviewed selector can supply only one exact field. Region is a coarse
// destination class and must come from the order itself. Do not extract it
// from an address or assume it from the account, product URL or shipping fee.
const won = /^(0|[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)원$/u;
function readWon(lines, name) {
  const prefix = name + ' ', found = lines.filter(line => line.startsWith(prefix));
  if (found.length !== 1) return null;
  const match = won.exec(found[0].slice(prefix.length));
  return match ? Number(match[1].replaceAll(',', '')) : NaN;
}

export function checkoutDraftReview(draft, summary) {
  const item = canonicalDraft(draft);
  if (!item || !plainObject(summary) || Reflect.ownKeys(summary).length !== 5 ||
      !['merchant', 'purpose', 'amount', 'currency', 'selectedOptions'].every(key => Object.hasOwn(summary, key)) ||
      summary.merchant !== '삼성닷컴' || summary.purpose !== item.product || summary.currency !== item.currency ||
      !Array.isArray(summary.selectedOptions)) return {status:'selection_mismatch'};
  const lines = summary.selectedOptions;
  if (lines.length > 30 || Reflect.ownKeys(lines).length !== lines.length + 1 ||
      lines.some(line => typeof line !== 'string' || line.length > 240) ||
      !['모델명 ' + item.modelCode, '색상 ' + item.color, '수량 ' + item.quantity + '개']
        .every(label => lines.filter(line => line === label).length === 1)) return {status:'selection_mismatch'};

  if (lines.includes('배송 불가')) return {status:'delivery_unavailable'};
  const regions = lines.filter(line => line === '배송지역 제주' || line === '배송지역 제주 외');
  const baseShipping = readWon(lines, '기본배송비'), extraShipping = readWon(lines, '추가배송비');
  const shipping = readWon(lines, '배송비');
  if (regions.length !== 1 || lines.filter(line => line === '배송 가능').length !== 1 ||
      baseShipping === null || extraShipping === null || shipping === null) return {status:'delivery_unverified'};

  const subtotal = readWon(lines, '상품금액'), discount = readWon(lines, '할인');
  const coupon = readWon(lines, '쿠폰할인'), otherDiscount = readWon(lines, '기타할인');
  const total = summary.amount;
  if (![subtotal, baseShipping, extraShipping, shipping, coupon, otherDiscount, discount, total].every(Number.isSafeInteger) ||
      subtotal <= 0 || total <= 0 || discount > subtotal ||
      baseShipping + extraShipping !== shipping || coupon + otherDiscount !== discount ||
      !Number.isSafeInteger(subtotal + shipping) || subtotal + shipping - discount !== total)
    return {status:'amount_mismatch'};
  // All twelve different fields must have been consumed, in any order.
  if (lines.length !== 12) return {status:'selection_mismatch'};
  return {status:'verified', region:regions[0] === '배송지역 제주' ? '제주' : '제주 외',
    subtotal, baseShipping, extraShipping, shipping, coupon, otherDiscount, discount, total};
}

export function matchesCheckoutDraft(draft, summary) {
  return checkoutDraftReview(draft, summary).status === 'verified';
}

const stages = ['product', 'color', 'count', 'review'];
const colorLabels = item => [item.color, item.product + item.color + ' 색상',
  ...(item.modelCode === 'SM-R640NZKAKOO' ? [item.product + item.color + ' 색상 ' + item.color] : [])];
const countLabels = new Set(['수량', '구매수량']);
const pendingChoices = new Set(['신청 안 함', '삼성케어플러스 신청 안 함', '나눠서 결제 신청 안 함']);
const knownColors = new Set([...choices.values()].flatMap(colorLabels));
// Only the verified receiver can disambiguate the two visually identical
// radios. Never treat raw or duplicate labels as an owner decision.
export function checkoutDraftOptions(draft, snapshot) {
  const item = canonicalDraft(draft), s = normalizeCheckoutResult(snapshot);
  if (!item || !s || s.state !== 'ready' || s.merchantId !== item.merchantId ||
      ![entry, item.url].includes(s.url) || s.summary) return null;
  const choices = s.controls.filter(c => pendingChoices.has(c.label));
  if (!choices.length) return [];
  if (item.modelCode !== 'SM-R640NZKAKOO' || choices.some(c => c.label === '신청 안 함' || c.action !== 'click') ||
      new Set(choices.map(c => c.label)).size !== choices.length) return null;
  return choices;
}

function stageOf(item, {label}) {
  if (label === '모델' || label === item.product || label === '갤럭시 버즈4') return 'product';
  if (label === '색상' || knownColors.has(label)) return 'color';
  if (countLabels.has(label) || label === '수량 1개') return 'count';
  if (['주문서 확인', '주문서 작성', '주문서로 이동'].includes(label)) return 'review';
  return null;
}

function choiceAction(item, kind, control) {
  const {ref, action, field, label} = control;
  if (kind === 'review') return ['navigate', 'click'].includes(action) ? {kind, action, ref} : null;
  if (action === 'click' && [item.product, ...colorLabels(item), '수량 1개'].includes(label)) return {kind, action, ref};
  const count = field === 'count' && countLabels.has(label);
  if (action === 'fill' && count) return {kind, action, ref, value: String(item.quantity)};
  if (action !== 'select') return null;
  const model = field === 'option' && label === '모델';
  const color = field === 'option' && label === '색상';
  if (!count && !model && !color) return null;
  const labels = count ? ['1', '1개'] : [model ? item.product : item.color];
  const found = control.options.filter(option => labels.includes(option.label) ||
    option.value === (count ? '1' : item.modelCode));
  if (found.length !== 1 || !labels.includes(found[0].label)) return null;
  const value = found[0].value;
  if (count ? value !== '1' : value !== item.modelCode && value !== found[0].label) return null;
  return {kind, action, ref, value};
}

// Caller supplies the current session's authenticated, reviewed snapshot and
// binds its origin to the draft URL. The PC strips the query from display URLs.
// Only the first uncompleted stage can be proposed. A completed stage never
// repeats when the worker refreshes refs. The review step can open the order
// sheet via a reviewed control, but cannot submit it or set a destination.
export function nextCheckoutDraftAction(draft, snapshot, completed = []) {
  const item = canonicalDraft(draft);
  if (!item || !plainObject(snapshot) || snapshot.state !== 'ready' || snapshot.merchantId !== item.merchantId ||
      ![entry, item.url].includes(snapshot.url) || Object.hasOwn(snapshot, 'summary') ||
      !Array.isArray(completed) || completed.length >= stages.length) return null;
  let last = -1;
  for (const kind of completed) {
    const index = stages.indexOf(kind);
    if (index <= last || kind === 'review') return null;
    last = index;
  }
  const observed = normalizeCheckoutResult(snapshot);
  if (!observed) return null;
  for (const kind of stages) {
    if (completed.includes(kind)) continue;
    // Optional services require a separate owner choice, never an automatic opt-out.
    if (kind === 'review' && observed.controls.some(c => pendingChoices.has(c.label))) return null;
    const controls = observed.controls.filter(control => stageOf(item, control) === kind);
    if (!controls.length) continue;
    if (stages.indexOf(kind) < last) return null;
    // Exclude only other, known radio choices. An unrecognized or malformed
    // second candidate (including a conflicting dropdown) is ambiguous.
    const candidates = controls.filter(({action, label}) => !(action === 'click' &&
      (label === '갤럭시 버즈4' || (knownColors.has(label) && !colorLabels(item).includes(label)))));
    return candidates.length === 1 ? choiceAction(item, kind, candidates[0]) : null;
  }
  return null;
}
