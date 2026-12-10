import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {normalizeCheckoutResult, validateSnapshotAction} from './contract.mjs';
import {checkoutDraftForUrl, checkoutDraftReview, matchesCheckoutDraft, nextCheckoutDraftAction} from './selection.mjs';

const entry = 'https://www.samsung.com/sec/buds/galaxy-buds4/buy/';
const url = entry + '?modelCode=SM-R640NZKAKOO';
const draft = checkoutDraftForUrl(url);
const summary = {merchant: '삼성닷컴', purpose: '갤럭시 버즈4 프로', currency: 'KRW', amount: 339000,
  selectedOptions: ['모델명 SM-R640NZKAKOO', '색상 블랙', '수량 1개', '상품금액 359,000원', '배송비 0원', '할인 20,000원',
    '배송지역 제주', '배송 가능', '기본배송비 0원', '추가배송비 0원', '쿠폰할인 10,000원', '기타할인 10,000원']};
const snapshot = (controls, extra = {}) => ({sessionId: randomUUID(), actionId: randomUUID(), state: 'ready',
  revision: 1, merchantId: 'samsung-kr', url: entry, title: '갤럭시 버즈4 프로', controls, ...extra});
const ref = 'r_' + 'a'.repeat(32);
const click = (label, id = 'a') => ({action: 'click', label, ref: 'r_' + id.repeat(32)});
const color = {ref, action: 'select', field: 'option', label: '색상',
  options: [{value: 'SM-R640NZWAKOO', label: '화이트'}, {value: 'SM-R640NZKAKOO', label: '블랙'}]};
const review = click('주문서 확인', 'f');

test('three exact URLs create immutable choices without price, address, submission or proof of a profile', () => {
  for (const [modelCode, color] of [['SM-R640NZKAKOO', '블랙'], ['SM-R640NZWAKOO', '화이트'], ['SM-R640NZDAKOO', '핑크 골드']]) {
    const url = entry + '?modelCode=' + modelCode, item = checkoutDraftForUrl(url);
    assert.deepEqual(item, {merchantId: 'samsung-kr', url, product: '갤럭시 버즈4 프로',
      modelCode, color, quantity: 1, currency: 'KRW', state: 'draft'});
    assert.ok(Object.isFrozen(item));
    assert.throws(() => {item.quantity = 2;}, TypeError);
    assert.ok(matchesCheckoutDraft(JSON.parse(JSON.stringify(item)), {...summary, selectedOptions:
      ['모델명 ' + modelCode, '색상 ' + color, ...summary.selectedOptions.slice(2)]}));
  }
});

test('unknown or noncanonical URLs never default to a model or color', () => {
  for (const input of [undefined, null, new URL(url), entry, url.toLowerCase(), url + ' ', url + '#',
    url + '&modelCode=SM-R640NZWAKOO', url + '&quantity=1', url.replace('https:', 'http:'),
    url.replace('www.', 'user@www.'), url.replace('.com/', '.com:443/'), url.replace('.com/', '.com.invalid/'),
    url.replace('/buy/', '/other/../buy/'), url.replace('SM-', '%53M-'), url.replace('640', '540')])
    assert.equal(checkoutDraftForUrl(input), null);
});

test('the reviewed contract preserves exact price lines, quantity and total including explicit shipping', () => {
  const observed = normalizeCheckoutResult(snapshot([], {state: 'ready_for_payment', reason: 'checkout_payment_ready',
    summary, finalControl: {observed: true, automatable: false, label: '결제하기'}}));
  assert.ok(matchesCheckoutDraft(draft, observed.summary));
  const selectedOptions = [...summary.selectedOptions.slice(0, 3), '할인 0원', '상품금액 359000원', '배송비 3,000원',
    '배송 가능', '배송지역 제주 외', '추가배송비 0원', '기본배송비 3,000원', '기타할인 0원', '쿠폰할인 0원'];
  assert.ok(matchesCheckoutDraft(draft, {...summary, amount: 362000, selectedOptions}));
  assert.equal(matchesCheckoutDraft(draft, {...summary, amount: 359000, selectedOptions}), false);
  assert.equal(nextCheckoutDraftAction(draft, observed), null);
});

test('tampered or incomplete drafts cannot plan or match', () => {
  for (const item of [null, {}, {...draft, quantity: 2}, {...draft, color: '화이트'}, {...draft, url: entry},
    {...draft, modelCode: 'SM-R640NZWAKOO'}, {...draft, amount: 339000}, {...draft, state: 'confirmed'}]) {
    assert.equal(matchesCheckoutDraft(item, summary), false);
    assert.equal(nextCheckoutDraftAction(item, snapshot([color])), null);
  }
});

test('missing, duplicate, ambiguous or contradictory observations cannot be reconciled', () => {
  const lines = summary.selectedOptions;
  for (const raw of [null, {}, {...summary, merchant: '삼성'}, {...summary, purpose: '갤럭시 버즈4'},
    {...summary, currency: 'USD'}, {...summary, extra: true}, {...summary, selectedOptions: lines.slice(0, -1)},
    {...summary, selectedOptions: [...lines, '추가 상품']}, {...summary, selectedOptions: [...lines, lines[0]]}])
    assert.equal(matchesCheckoutDraft(draft, raw), false);
  for (const [index, bad] of [[0, '모델명 SM-R640NZWAKOO'], [0, '모델명 SM-R640NZKAKOO 및 기타'],
    [1, '색상 화이트'], [1, '색상 블랙/화이트'], [2, '수량 10개'], [2, '수량 1개 '], [2, lines[0]],
    [3, '상품금액 35,9000원'], [3, '상품금액 0359000원'], [3, '상품금액 359000.0원'], [3, null],
    [4, '배송비 무료'], [4, '배송비 3000원'], [4, lines[5]], [5, '할인 -20,000원'], [5, '할인 20,000원 예상']])
    assert.equal(matchesCheckoutDraft(draft, {...summary, selectedOptions: lines.with(index, bad)}), false);
});

test('the total and its intermediate values must be positive or nonnegative safe whole won', () => {
  for (const amount of [0, -1, NaN, Infinity, '339000', 339000.1, 338999, 2 ** 53])
    assert.equal(matchesCheckoutDraft(draft, {...summary, amount}), false);
  for (const [subtotal, shipping, discount, amount] of [[0,1,0,1], [1,2,2,1], [1,0,1,0],
    [Number.MAX_SAFE_INTEGER, 1, 1, Number.MAX_SAFE_INTEGER], [2 ** 53, 0, 1, Number.MAX_SAFE_INTEGER]]) {
    const selectedOptions = [...summary.selectedOptions.slice(0, 3), '상품금액 ' + subtotal + '원',
      '배송비 ' + shipping + '원', '할인 ' + discount + '원', '배송지역 제주', '배송 가능',
      '기본배송비 ' + shipping + '원', '추가배송비 0원', '쿠폰할인 ' + discount + '원', '기타할인 0원'];
    assert.equal(matchesCheckoutDraft(draft, {...summary, amount, selectedOptions}), false);
  }
});

function expectBlocked(raw, status) {
  assert.deepEqual(checkoutDraftReview(draft, raw), {status});
  assert.equal(matchesCheckoutDraft(draft, raw), false);
}

test('the delivery quote uses only observed fields, with separate item, shipping and discount arithmetic', () => {
  const selectedOptions = summary.selectedOptions.with(4, '배송비 3,000원').with(9, '추가배송비 3000원');
  const order = {...summary, selectedOptions, amount: 342000};
  const expected = {status:'verified', region:'제주', subtotal:359000, baseShipping:0, extraShipping:3000,
    shipping:3000, coupon:10000, otherDiscount:10000, discount:20000, total:342000};
  assert.deepEqual(checkoutDraftReview(draft, order), expected);
  assert.deepEqual(checkoutDraftReview(draft, {...order, selectedOptions:selectedOptions.toReversed()}), expected);
  assert.deepEqual(checkoutDraftReview(draft, {...order, selectedOptions:selectedOptions.with(6,'배송지역 제주 외')}),
    {...expected, region:'제주 외'});
  assert.ok(matchesCheckoutDraft(draft, order));
  // A zero expressible in the source is different from a missing field.
  assert.equal(checkoutDraftReview(draft, summary).extraShipping, 0);
  assert.equal(checkoutDraftReview(draft, summary).shipping, 0);
});

test('old quotes cannot imply a region, delivery availability, or zero additional delivery charges', () => {
  const lines = summary.selectedOptions;
  expectBlocked({...summary, selectedOptions:lines.slice(0,6)}, 'delivery_unverified');
  for (const index of [6,7,8,9])
    expectBlocked({...summary, selectedOptions:lines.filter((_,i) => i !== index)}, 'delivery_unverified');
  expectBlocked({...summary, selectedOptions:lines.with(7,'배송 불가')}, 'delivery_unavailable');
  for (const [index, value] of [[6,'배송지역 제주도'], [6,'배송지역 제주 [private street]'], [6,'배송지역  제주'],
    [6,'배송지역 제주 외 '], [7,'배송 가능 여부 미확인'], [7,'배송 가능\n'], [7,'배송 가능 '],
    [7,'배송지역 제주 외'], [6,'배송 가능'], [9,'기본배송비 0원']])
    expectBlocked({...summary, selectedOptions:lines.with(index,value)}, 'delivery_unverified');
  for (const line of ['배송지역 제주 외', '배송 불가','배송 가능','추가배송비 0원','기타할인 10,000원','[private street]'])
    assert.equal(matchesCheckoutDraft(draft, {...summary, selectedOptions:[...lines,line]}), false);
});

test('a matching grand total cannot hide a contradictory fee or discount breakdown', () => {
  const lines = summary.selectedOptions;
  for (const [index,value] of [[8,'기본배송비 1원'],[9,'추가배송비 3,000원'],[10,'쿠폰할인 0원'],
    [11,'기타할인 9,999원'],[11,'쿠폰할인 10,000원'],[11,'기타할인 -10,000원'],[10,'쿠폰할인 010,000원'],
    [10,'쿠폰할인 10.000원'],[10,'쿠폰할인 10,00원'],[11,'기타할인 10,000원 ']])
    expectBlocked({...summary, selectedOptions:lines.with(index,value)}, 'amount_mismatch');
  for (const index of [3,5,10,11])
    expectBlocked({...summary, selectedOptions:lines.filter((_,i) => i !== index)}, 'amount_mismatch');
  expectBlocked({...summary, amount:338999}, 'amount_mismatch');
  expectBlocked({...summary, selectedOptions:lines.with(1,'색상 화이트')}, 'selection_mismatch');
  expectBlocked({...summary, selectedOptions:lines.with(0,'모델명 [private text]')}, 'selection_mismatch');
  for (const [index,value] of [[8,'기본배송비 9007199254740991원'],[9,'추가배송비 9007199254740992원'],
    [10,'쿠폰할인 9007199254740991원'],[11,'기타할인 9007199254740992원']])
    expectBlocked({...summary, selectedOptions:lines.with(index,value)}, 'amount_mismatch');
});

test('fresh refs follow product, exact color, count and review once, independent of control ordering', () => {
  const completed = [], sessionId = randomUUID();
  for (const [step, kind] of ['product', 'color', 'count', 'review'].entries()) {
    const controls = [review, click('화이트', 'e'), click('갤럭시 버즈4', 'd'),
      click('수량 1개', 'c'), click('갤럭시 버즈4 프로블랙 색상', 'b'), click('갤럭시 버즈4 프로')]
      .map(control => ({...control, ref: control.ref.slice(0, -1) + step}));
    const current = snapshot(controls, {revision: step + 1, sessionId});
    const proposal = nextCheckoutDraftAction(draft, current, completed);
    assert.deepEqual(proposal, {kind, action: 'click', ref: controls[[5, 4, 3, 0][step]].ref});
    const task = {kind: 'checkout', operation: 'action', sessionId, actionId: randomUUID(), revision: current.revision,
      ref: proposal.ref, action: proposal.action};
    assert.deepEqual(validateSnapshotAction(task, current), task);
    assert.equal(validateSnapshotAction(task, {...current, revision: current.revision + 1}), null);
    completed.push(kind);
    if (kind === 'review') assert.equal(nextCheckoutDraftAction(draft, current, completed), null);
  }
});

test('only observed values and exact labels in known semantic fields are eligible', () => {
  for (const [control, kind, value] of [[color, 'color', 'SM-R640NZKAKOO'],
    [{...color, label: '모델', options: [{label: draft.product, value: draft.modelCode}]}, 'product', draft.modelCode],
    [{...color, options: [{label: '블랙', value: '블랙'}]}, 'color', '블랙'],
    [{...color, field: 'count', label: '수량', options: [{label: '1개', value: '1'}]}, 'count', '1'],
    [{ref, action: 'fill', field: 'count', label: '수량'}, 'count', '1']]) {
    const observed = snapshot([control], {url});
    const proposal = nextCheckoutDraftAction(draft, observed);
    assert.deepEqual(proposal, {kind, action: control.action, ref, value});
    assert.ok(validateSnapshotAction({kind: 'checkout', operation: 'action', sessionId: observed.sessionId,
      actionId: randomUUID(), revision: 1, action: control.action, ref, value}, observed));
  }
  for (const label of ['주문서 확인', '주문서로 이동', '주문서 작성']) {
    assert.deepEqual(nextCheckoutDraftAction(draft, snapshot([{ref, label, action: 'navigate'}]), ['color']),
      {kind: 'review', ref, action: 'navigate'});
  }
});

test('ambiguous, inconsistent or unavailable options block progression even with a review control', () => {
  for (const controls of [[click('화이트')], [click('갤럭시 버즈4')], [click('블랙'), click('블랙', 'b')],
    [click('블랙'), {...color, ref: 'r_' + 'b'.repeat(32)}], [click('주문서 작성')],
    [{...color, options: [{label: '블랙', value: 'SM-R640NZWAKOO'}]}],
    [{...color, options: [...color.options, {label: '블랙', value: 'other'}]}],
    [{...color, options: [{label: '블랙', value: '블랙'}, {label: '화이트', value: draft.modelCode}]}],
    [{...color, field: 'contact_name'}], [{ref, label: '수량', action: 'fill', field: 'option'}]])
    assert.equal(nextCheckoutDraftAction(draft, snapshot([...controls, review])), null);
});

test('no submission, personal fields, unbound snapshots or repeat steps can be proposed', () => {
  for (const label of ['신청하기', '구매하기', '결제하기', '주문서 확인 및 제출', '주문서 작성하기',
    '블랙 바로 구매', '갤럭시 버즈4 프로블랙 색상 추가', '수량 11개', '주문하기'])
    assert.equal(nextCheckoutDraftAction(draft, snapshot([click(label)])), null);
  for (const change of [{state: 'user_control'}, {state: 'needs_user'}, {state: 'outcome_unknown'}, {revision: 0},
    {summary}, {execution: {}}, {merchantId: 'other'}, {url: url.replace('KAKOO', 'WAKOO')},
    {url: entry + 'other'}, {url: entry.replace('www.', 'fake.')}, {controls: [{...color, ref: 'invalid'}]},
    {controls: [{ref, label: '수량', action: 'fill', field: 'contact_phone'}]}])
    assert.equal(nextCheckoutDraftAction(draft, snapshot([color], change)), null);
  for (const completed of [null, 'color', ['unexpected'], ['color','color'], ['count','product'], ['count'],
    ['review'], ['color','review']])
    assert.equal(nextCheckoutDraftAction(draft, snapshot([color, review]), completed), null);
});

test('black radio text and quantity use exact labels and never decide optional services', () => {
  const radio = click('갤럭시 버즈4 프로블랙 색상 블랙', 'b');
  const count = {ref, action:'fill', field:'count', label:'구매수량'};
  const s = snapshot([radio, count, review]);
  assert.deepEqual(nextCheckoutDraftAction(draft, s), {kind:'color', action:'click', ref:radio.ref});
  assert.deepEqual(nextCheckoutDraftAction(draft, s, ['color']), {kind:'count', action:'fill', ref, value:'1'});
  assert.equal(nextCheckoutDraftAction(draft, snapshot([{...count, field:'option'}, review])), null);
  assert.equal(nextCheckoutDraftAction(draft, snapshot([click('갤럭시 버즈4 프로블랙 색상 화이트')])), null);
  for (const label of ['신청 안 함','삼성케어플러스 신청 안 함','나눠서 결제 신청 안 함']) {
    assert.equal(nextCheckoutDraftAction(draft, snapshot([click(label, 'c'), review]), ['color','count']), null);
  }
  assert.deepEqual(nextCheckoutDraftAction(draft, s, ['color','count']), {kind:'review', action:'click', ref:review.ref});
});
