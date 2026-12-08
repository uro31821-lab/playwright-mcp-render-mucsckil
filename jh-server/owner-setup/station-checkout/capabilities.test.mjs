import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {checkoutCapabilitiesFromProfiles, checkoutEntryDigest, normalizeCheckoutCapabilities} from './capabilities.mjs';

const entry = 'https://merchant.example/products/selected?colour=black&size=small';
const hex = index => index.toString(16).padStart(64, '0');
const capability = () => ({version: 1, profiles: [{merchantId: 'synthetic-merchant',
  reviewRevision: 'review-v1', entryDigests: [hex(1), hex(2)]}]});

test('checkout capability metadata distinguishes an empty deployment and returns independent bounded records', () => {
  assert.deepEqual(normalizeCheckoutCapabilities({version: 1, profiles: []}), {version: 1, profiles: []});
  const raw = capability(), normalized = normalizeCheckoutCapabilities(raw);
  assert.deepEqual(normalized, raw);
  raw.profiles[0].entryDigests[0] = hex(3); raw.profiles[0].reviewRevision = 'changed';
  assert.equal(normalized.profiles[0].entryDigests[0], hex(1));
  assert.equal(normalized.profiles[0].reviewRevision, 'review-v1');
  const maximum = {version: 1, profiles: Array.from({length: 50}, (_, index) => ({
    merchantId: 'merchant-' + index, reviewRevision: 'r'.repeat(160),
    entryDigests: Array.from({length: 51}, (_, entry) => hex(entry))}))};
  assert.ok(normalizeCheckoutCapabilities(maximum));
  maximum.profiles.push({...maximum.profiles[0], merchantId: 'merchant-50'});
  assert.equal(normalizeCheckoutCapabilities(maximum), null);
});

test('capabilities reject extra data, invalid identifiers, duplicate merchants and malformed or oversized entry sets', () => {
  for (const raw of [null, [], {}, {version: 2, profiles: []}, {version: 1, profiles: {}, urls: []}])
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
    ['uppercase digest', raw => {raw.profiles[0].entryDigests = ['A'.repeat(64)];}],
    ['short digest', raw => {raw.profiles[0].entryDigests = ['a'.repeat(63)];}],
    ['URL in entry slot', raw => {raw.profiles[0].entryDigests = [entry];}],
    ['non-string entry', raw => {raw.profiles[0].entryDigests = [1];}],
    ['too many entries', raw => {raw.profiles[0].entryDigests = Array.from({length: 52}, (_, index) => hex(index));}],
  ]) {
    const raw = capability(); mutate(raw);
    assert.equal(normalizeCheckoutCapabilities(raw), null, label);
  }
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

test('validated-profile projection exports only identifiers, review revisions and exact entry hashes', () => {
  const profile = {id: 'synthetic-merchant', reviewRevision: 'review-v1', startUrl: 'https://merchant.example/',
    entryUrls: [entry], pages: [{selector: '#private-selector'}], network: [{body: 'private-value'}]};
  const result = checkoutCapabilitiesFromProfiles([profile]);
  assert.deepEqual(result, {version: 1, profiles: [{merchantId: profile.id, reviewRevision: profile.reviewRevision,
    entryDigests: [checkoutEntryDigest(profile.startUrl), checkoutEntryDigest(entry)]}]});
  for (const secret of ['merchant.example', 'colour', '#private-selector', 'private-value', 'entryUrls', 'pages', 'network'])
    assert.equal(JSON.stringify(result).includes(secret), false);
  assert.deepEqual(checkoutCapabilitiesFromProfiles([]), {version: 1, profiles: []});
  for (const input of [null, [null], [profile, profile], [{...profile, startUrl: 'https://MERCHANT.example/'}],
    [{...profile, entryUrls: [profile.startUrl]}], [{...profile, entryUrls: null}],
    [{...profile, entryUrls: Array(51).fill(entry)}]])
    assert.equal(checkoutCapabilitiesFromProfiles(input), null);
});
