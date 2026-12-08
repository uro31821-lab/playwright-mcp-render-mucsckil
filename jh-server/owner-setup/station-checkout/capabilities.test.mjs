import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {checkoutCapabilitiesFromProfiles, checkoutEntryDigest, checkoutProfileBinding, normalizeCheckoutCapabilities} from './capabilities.mjs';
import {normalizeProfileBinding} from './contract.mjs';

const entry = 'https://merchant.example/products/selected?colour=black&size=small';
const hex = index => index.toString(16).padStart(64, '0');
const capability = (version = 2) => ({version, profiles: [{merchantId: 'synthetic-merchant',
  reviewRevision: 'review-v1', ...(version === 2 ? {profileDigest: hex(3)} : {}), entryDigests: [hex(1), hex(2)]}]});
const profile = () => ({version: 1, id: 'synthetic-merchant', reviewed: true, reviewRevision: 'review-v1',
  startUrl: 'https://merchant.example/', entryUrls: [entry, 'https://merchant.example/products/selected?size=small&colour=black'],
  pages: [{id: 'product', origin: 'https://merchant.example', path: '/products/selected',
    query: {colour: {values: ['black', 'white']}, size: {literal: 'small'}}, phase: 'prepare',
    identity: {target: {selector: 'h1'}, text: 'Synthetic selected product'},
    controls: [{id: 'quantity', target: {selector: '#quantity'}, action: 'select', label: 'Quantity',
      requestRules: ['product-read'], field: 'count', values: ['1', '2']}]},
    {id: 'home', origin: 'https://merchant.example', path: '/', query: {}, phase: 'prepare',
      identity: {target: {selector: 'h1'}, text: 'Synthetic merchant'}, controls: []}],
  network: [{id: 'product-read', origin: 'https://merchant.example', path: '/products/selected',
    method: 'GET', resourceTypes: ['document'], mode: 'read', query: {colour: {values: ['black', 'white']}, size: {literal: 'small'}}},
    {id: 'home-read', origin: 'https://merchant.example', path: '/', method: 'GET', resourceTypes: ['document'], mode: 'read', query: {}}]});

test('v1 and v2 metadata preserve their exact version and independent bounded records', () => {
  for (const version of [1, 2]) {
    assert.deepEqual(normalizeCheckoutCapabilities({version, profiles: []}), {version, profiles: []});
    const raw = capability(version), normalized = normalizeCheckoutCapabilities(raw);
    assert.deepEqual(normalized, raw);
    raw.profiles[0].entryDigests[0] = hex(4); raw.profiles[0].reviewRevision = 'changed';
    if (version === 2) raw.profiles[0].profileDigest = hex(5);
    assert.equal(normalized.profiles[0].entryDigests[0], hex(1));
    assert.equal(normalized.profiles[0].reviewRevision, 'review-v1');
    if (version === 2) assert.equal(normalized.profiles[0].profileDigest, hex(3));
    const maximum = {version, profiles: Array.from({length: 50}, (_, index) => ({
      merchantId: 'merchant-' + index, reviewRevision: 'r'.repeat(160),
      ...(version === 2 ? {profileDigest: hex(index)} : {}),
      entryDigests: Array.from({length: 51}, (_, entry) => hex(entry))}))};
    assert.ok(normalizeCheckoutCapabilities(maximum));
    maximum.profiles.push({...maximum.profiles[0], merchantId: 'merchant-50'});
    assert.equal(normalizeCheckoutCapabilities(maximum), null);
  }
});

test('capabilities reject extra data, invalid identifiers, duplicate merchants and malformed or oversized entry sets', () => {
  for (const raw of [null, [], {}, {version: 0, profiles: []}, {version: 3, profiles: []},
    {version: 1, profiles: {}, urls: []}, {version: 2, profiles: {}}])
    assert.equal(normalizeCheckoutCapabilities(raw), null);
  for (const [label, mutate] of [
    ['top-level URL', raw => {raw.url = entry;}],
    ['profile URL', raw => {raw.profiles[0].startUrl = entry;}],
    ['selector', raw => {raw.profiles[0].selector = '#selected';}],
    ['request body', raw => {raw.profiles[0].body = 'private-value';}],
    ['unknown merchant key', raw => {raw.profiles[0].id = raw.profiles[0].merchantId;}],
    ['invalid merchant', raw => {raw.profiles[0].merchantId = 'Invalid Merchant';}],
    ['oversized merchant', raw => {raw.profiles[0].merchantId = 'm'.repeat(81);}],
    ['duplicate merchant', raw => {raw.profiles.push(structuredClone(raw.profiles[0]));}],
    ['empty revision', raw => {raw.profiles[0].reviewRevision = '';}],
    ['padded revision', raw => {raw.profiles[0].reviewRevision = ' review ';}],
    ['revision control', raw => {raw.profiles[0].reviewRevision = 'revision\nsecret';}],
    ['oversized revision', raw => {raw.profiles[0].reviewRevision = 'r'.repeat(161);}],
    ['empty entry set', raw => {raw.profiles[0].entryDigests = [];}],
    ['duplicate entry', raw => {raw.profiles[0].entryDigests.push(hex(1));}],
    ['non-array entries', raw => {raw.profiles[0].entryDigests = hex(1);}],
    ['sparse entries', raw => {raw.profiles[0].entryDigests = Array(1);}],
    ['uppercase digest', raw => {raw.profiles[0].entryDigests = ['A'.repeat(64)];}],
    ['short digest', raw => {raw.profiles[0].entryDigests = ['a'.repeat(63)];}],
    ['URL in entry slot', raw => {raw.profiles[0].entryDigests = [entry];}],
    ['non-string entry', raw => {raw.profiles[0].entryDigests = [1];}],
    ['too many entries', raw => {raw.profiles[0].entryDigests = Array.from({length: 52}, (_, index) => hex(index));}],
  ]) {
    for (const version of [1, 2]) {
      const raw = capability(version); mutate(raw);
      assert.equal(normalizeCheckoutCapabilities(raw), null, label + ' v' + version);
    }
  }
});

test('only v2 permits a required profile digest and rejects malformed binding fields', () => {
  const legacy = capability(1); legacy.profiles[0].profileDigest = hex(3);
  assert.equal(normalizeCheckoutCapabilities(legacy), null);
  for (const value of [undefined, null, 3, '', 'a'.repeat(63), 'A'.repeat(64), 'g'.repeat(64), entry]) {
    const raw = capability();
    if (value === undefined) delete raw.profiles[0].profileDigest;
    else raw.profiles[0].profileDigest = value;
    assert.equal(normalizeCheckoutCapabilities(raw), null);
  }
  const withExtra = capability(); withExtra.profiles[0].binding = {reviewRevision: 'other'};
  assert.equal(normalizeCheckoutCapabilities(withExtra), null);
  const withSymbol = capability(); withSymbol.profiles[0][Symbol('hidden')] = 'private';
  assert.equal(normalizeCheckoutCapabilities(withSymbol), null);
});

test('profile binding hashes every JSON field with recursive object-key order independence', () => {
  const raw = profile(), original = structuredClone(raw), binding = checkoutProfileBinding(raw);
  const reverseKeys = value => Array.isArray(value) ? value.map(reverseKeys) : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).reverse().map(key => [key, reverseKeys(value[key])])) : value;
  assert.deepEqual(normalizeProfileBinding(binding), binding);
  assert.match(binding.profileDigest, /^[a-f0-9]{64}$/u);
  assert.equal(binding.reviewRevision, raw.reviewRevision);
  assert.deepEqual(checkoutProfileBinding(reverseKeys(raw)), binding);
  assert.deepEqual(raw, original);
  const numericKeys = {reviewRevision: 'numeric-keys', fields: {'2': false, '10': null, a: 1}};
  assert.equal(checkoutProfileBinding(numericKeys).profileDigest, createHash('sha256')
    .update('{"fields":{"10":null,"2":false,"a":1},"reviewRevision":"numeric-keys"}', 'utf8').digest('hex'));
  const nullPrototype = Object.assign(Object.create(null), raw);
  assert.deepEqual(checkoutProfileBinding(nullPrototype), binding);
});

test('profile binding changes with array order or any reviewed rule and selection change', () => {
  const expected = checkoutProfileBinding(profile()).profileDigest;
  for (const [label, mutate] of [
    ['page order', value => value.pages.reverse()],
    ['network order', value => value.network.reverse()],
    ['entry order', value => value.entryUrls.reverse()],
    ['allowed value order', value => value.pages[0].controls[0].values.reverse()],
    ['label', value => {value.pages[0].controls[0].label = 'Item quantity';}],
    ['selector', value => {value.pages[0].controls[0].target.selector = '#selected-quantity';}],
    ['identity', value => {value.pages[0].identity.text = 'Another synthetic product';}],
    ['network path', value => {value.network[0].path = '/products/different';}],
    ['network query', value => {value.network[0].query.colour.values[0] = 'red';}],
    ['entry', value => {value.entryUrls[0] = entry.replace('black', 'white');}],
    ['start', value => {value.startUrl = 'https://merchant.example/start';}],
    ['revision', value => {value.reviewRevision = 'review-v2';}],
    ['merchant', value => {value.id = 'another-synthetic-merchant';}],
  ]) {
    const value = profile(); mutate(value);
    const changed = checkoutProfileBinding(value);
    assert.ok(changed, label); assert.notEqual(changed.profileDigest, expected, label);
  }
});

test('profile binding returns null for non-JSON values, cycles, accessors and custom prototypes', () => {
  for (const value of [null, [], {}, 'profile', {reviewRevision: ''}, {reviewRevision: ' review '},
    {reviewRevision: 'r'.repeat(161)}, {reviewRevision: 'review\nsecret'}])
    assert.equal(checkoutProfileBinding(value), null);
  for (const invalid of [undefined, () => {}, Symbol('private'), 1n, NaN, Infinity, -Infinity,
    new Date(0), new Map(), new Set(), new String('value'), Object.create({inherited: true}), Array(1)]) {
    const value = profile(); value.pages[0].extra = invalid;
    assert.equal(checkoutProfileBinding(value), null);
  }
  const cycle = profile(); cycle.pages[0].cycle = cycle;
  assert.equal(checkoutProfileBinding(cycle), null);
  const rootPrototype = Object.assign(Object.create({custom: true}), profile());
  assert.equal(checkoutProfileBinding(rootPrototype), null);
  const withSymbol = profile(); withSymbol[Symbol('private')] = true;
  assert.equal(checkoutProfileBinding(withSymbol), null);
  const hidden = profile(); Object.defineProperty(hidden, 'hidden', {value: true});
  assert.equal(checkoutProfileBinding(hidden), null);
  const arrayProperty = profile(); arrayProperty.pages.extra = true;
  assert.equal(checkoutProfileBinding(arrayProperty), null);
  let invoked = 0;
  const accessor = profile(); Object.defineProperty(accessor.pages[0], 'accessor', {enumerable: true, get() {invoked++; return 'private';}});
  assert.equal(checkoutProfileBinding(accessor), null);
  const revisionGetter = profile(); Object.defineProperty(revisionGetter, 'reviewRevision', {enumerable: true, get() {invoked++; return 'review-v1';}});
  assert.equal(checkoutProfileBinding(revisionGetter), null); assert.equal(invoked, 0);
  const shared = profile(), common = {literal: 'same'}; shared.pages[0].query = {one: common, two: common};
  assert.ok(checkoutProfileBinding(shared), 'shared JSON data is permitted without accepting a cycle');
});

test('entry digest binds the exact canonical URL including product and ordered option query', () => {
  assert.equal(checkoutEntryDigest(entry), createHash('sha256').update(entry, 'utf8').digest('hex'));
  for (const changed of [entry.replace('/selected', '/different'), entry.replace('black', 'white'),
    entry.replace('colour=black&size=small', 'size=small&colour=black'), entry + '&campaign=one'])
    assert.notEqual(checkoutEntryDigest(changed), checkoutEntryDigest(entry));
  for (const invalid of [null, '', entry.replace('https:', 'http:'), entry.replace('merchant.example', 'MERCHANT.example'),
    entry.replace('merchant.example', 'merchant.example:443'), entry + '#details', entry + '&token=private',
    'https://127.0.0.1/', 'https://merchant.example'])
    assert.equal(checkoutEntryDigest(invalid), null);
});

test('validated-profile projection emits v2 binding metadata without URLs, selectors or request values', () => {
  const raw = profile(), binding = checkoutProfileBinding(raw), result = checkoutCapabilitiesFromProfiles([raw]);
  assert.deepEqual(result, {version: 2, profiles: [{merchantId: raw.id, ...binding,
    entryDigests: [raw.startUrl, ...raw.entryUrls].map(checkoutEntryDigest)}]});
  for (const secret of ['merchant.example', 'colour', '#quantity', 'black', 'entryUrls', 'pages', 'network'])
    assert.equal(JSON.stringify(result).includes(secret), false);
  assert.deepEqual(checkoutCapabilitiesFromProfiles([]), {version: 2, profiles: []});
  for (const input of [null, [null], [raw, raw], Array(51).fill(raw), [{...raw, startUrl: 'https://MERCHANT.example/'}],
    [{...raw, entryUrls: [raw.startUrl]}], [{...raw, entryUrls: null}],
    [{...raw, entryUrls: Array(51).fill(entry)}], [{...raw, pages: undefined}]])
    assert.equal(checkoutCapabilitiesFromProfiles(input), null);
});
