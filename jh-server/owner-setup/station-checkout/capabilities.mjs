import {createHash} from 'node:crypto';
import {allowedEntryUrl} from './contract.mjs';

const merchantId = /^[a-z0-9][a-z0-9._-]{0,79}$/u;
const digest = /^[a-f0-9]{64}$/u;
const object = value => !!value && typeof value === 'object' && !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const exact = (value, keys) => object(value) && Object.keys(value).length === keys.length &&
  keys.every(key => Object.hasOwn(value, key));
const revision = value => typeof value === 'string' && value.length > 0 && value.length <= 160 &&
  value.trim() === value && !/[\u0000-\u001f\u007f]/u.test(value);

// These are authenticated deployment observations, not proof that a website
// works or authority to execute it. URLs, selectors, request bodies and user
// values have no representation in this versioned wire format.
export function normalizeCheckoutCapabilities(raw) {
  if (!exact(raw, ['version', 'profiles']) || raw.version !== 1 || !Array.isArray(raw.profiles) ||
      raw.profiles.length > 50) return null;
  const profiles = [], seen = new Set();
  for (const profile of raw.profiles) {
    if (!exact(profile, ['merchantId', 'reviewRevision', 'entryDigests']) ||
        typeof profile.merchantId !== 'string' || !merchantId.test(profile.merchantId) || seen.has(profile.merchantId) ||
        !revision(profile.reviewRevision) || !Array.isArray(profile.entryDigests) ||
        profile.entryDigests.length < 1 || profile.entryDigests.length > 51 ||
        profile.entryDigests.some(value => typeof value !== 'string' || !digest.test(value)) ||
        new Set(profile.entryDigests).size !== profile.entryDigests.length) return null;
    seen.add(profile.merchantId);
    profiles.push({merchantId: profile.merchantId, reviewRevision: profile.reviewRevision,
      entryDigests: [...profile.entryDigests]});
  }
  return {version: 1, profiles};
}

// Callers must retain the exact canonical selection. In particular, never sort
// or remove its query parameters or replace the selected product with a home URL.
export function checkoutEntryDigest(canonicalUrl) {
  return typeof canonicalUrl === 'string' && allowedEntryUrl(canonicalUrl) === canonicalUrl
    ? createHash('sha256').update(canonicalUrl, 'utf8').digest('hex') : null;
}

// The PC caller first applies validateCheckoutProfile and passes those cloned
// profiles both here and to the browser. This projection is not a substitute
// for reviewing or validating the local execution profiles themselves.
export function checkoutCapabilitiesFromProfiles(validatedProfiles) {
  if (!Array.isArray(validatedProfiles) || validatedProfiles.length > 50) return null;
  const profiles = [];
  for (const profile of validatedProfiles) {
    if (!object(profile) || (Object.hasOwn(profile, 'entryUrls') &&
        (!Array.isArray(profile.entryUrls) || profile.entryUrls.length > 50))) return null;
    const entryDigests = [profile.startUrl, ...(profile.entryUrls ?? [])].map(checkoutEntryDigest);
    if (entryDigests.some(value => value === null)) return null;
    profiles.push({merchantId: profile.id, reviewRevision: profile.reviewRevision, entryDigests});
  }
  return normalizeCheckoutCapabilities({version: 1, profiles});
}
