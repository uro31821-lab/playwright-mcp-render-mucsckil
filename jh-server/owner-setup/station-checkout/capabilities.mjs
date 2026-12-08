import {createHash} from 'node:crypto';
import {allowedEntryUrl, normalizeProfileBinding} from './contract.mjs';

const merchantId = /^[a-z0-9][a-z0-9._-]{0,79}$/u;
const digest = /^[a-f0-9]{64}$/u;
const object = value => !!value && typeof value === 'object' && !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const dataProperty = (value, key) => {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor?.enumerable && Object.hasOwn(descriptor, 'value') ? descriptor : null;
};
const exact = (value, keys) => object(value) && Reflect.ownKeys(value).length === keys.length &&
  keys.every(key => dataProperty(value, key));
const revision = value => typeof value === 'string' && value.length > 0 && value.length <= 160 &&
  value.trim() === value && !/[\u0000-\u001f\u007f]/u.test(value);

// These are authenticated deployment observations, not proof that a website
// works or authority to execute it. URLs, selectors, request bodies and user
// values have no representation in this versioned wire format.
export function normalizeCheckoutCapabilities(raw) {
  try {
    if (!exact(raw, ['version', 'profiles']) || ![1, 2].includes(raw.version) || !Array.isArray(raw.profiles) ||
        raw.profiles.length > 50) return null;
    const profiles = [], seen = new Set();
    const keys = ['merchantId', 'reviewRevision', 'entryDigests', ...(raw.version === 2 ? ['profileDigest'] : [])];
    for (const profile of raw.profiles) {
      if (!exact(profile, keys) ||
          typeof profile.merchantId !== 'string' || !merchantId.test(profile.merchantId) || seen.has(profile.merchantId) ||
          !revision(profile.reviewRevision) || !Array.isArray(profile.entryDigests) ||
          profile.entryDigests.length < 1 || profile.entryDigests.length > 51 ||
          [...profile.entryDigests].some(value => typeof value !== 'string' || !digest.test(value)) ||
          new Set(profile.entryDigests).size !== profile.entryDigests.length) return null;
      const binding = raw.version === 2 ? normalizeProfileBinding({reviewRevision: profile.reviewRevision,
        profileDigest: profile.profileDigest}) : {reviewRevision: profile.reviewRevision};
      if (!binding) return null;
      seen.add(profile.merchantId);
      profiles.push({merchantId: profile.merchantId, ...binding, entryDigests: [...profile.entryDigests]});
    }
    return {version: raw.version, profiles};
  } catch {return null;}
}

// Callers must retain the exact canonical selection. In particular, never sort
// or remove its query parameters or replace the selected product with a home URL.
export function checkoutEntryDigest(canonicalUrl) {
  return typeof canonicalUrl === 'string' && allowedEntryUrl(canonicalUrl) === canonicalUrl
    ? createHash('sha256').update(canonicalUrl, 'utf8').digest('hex') : null;
}

// Canonical JSON includes every reviewed profile field. Do not invoke toJSON,
// getters or custom prototypes, silently omit non-JSON values, or reorder arrays.
// Sorted keys are serialized directly so integer-like keys are also lexical.
function canonicalJson(value, ancestors = new Set(), depth = 0) {
  if (depth > 64) throw Error('invalid_profile_json');
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (typeof value !== 'object' || !value || ancestors.has(value)) throw Error('invalid_profile_json');
  const keys = Reflect.ownKeys(value);
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype || keys.length !== value.length + 1) throw Error('invalid_profile_json');
      return '[' + Array.from({length: value.length}, (_, index) => {
        const descriptor = dataProperty(value, String(index));
        if (!descriptor) throw Error('invalid_profile_json');
        return canonicalJson(descriptor.value, ancestors, depth + 1);
      }).join(',') + ']';
    }
    if (!object(value) || keys.some(key => typeof key !== 'string')) throw Error('invalid_profile_json');
    return '{' + keys.sort().map(key => {
      const descriptor = dataProperty(value, key);
      if (!descriptor) throw Error('invalid_profile_json');
      return JSON.stringify(key) + ':' + canonicalJson(descriptor.value, ancestors, depth + 1);
    }).join(',') + '}';
  } finally {ancestors.delete(value);}
}

// The caller must validate the merchant schema first. This helper only binds
// those exact JSON rules; it neither reviews a website nor invents a profile.
export function checkoutProfileBinding(validatedProfile) {
  try {
    if (!object(validatedProfile)) return null;
    const descriptor = dataProperty(validatedProfile, 'reviewRevision');
    if (!descriptor || !revision(descriptor.value)) return null;
    return normalizeProfileBinding({reviewRevision: descriptor.value,
      profileDigest: createHash('sha256').update(canonicalJson(validatedProfile), 'utf8').digest('hex')});
  } catch {return null;}
}

// The PC caller first applies validateCheckoutProfile and passes those cloned
// profiles both here and to the browser. This projection is not a substitute
// for reviewing or validating the local execution profiles themselves.
export function checkoutCapabilitiesFromProfiles(validatedProfiles) {
  try {
    if (!Array.isArray(validatedProfiles) || validatedProfiles.length > 50) return null;
    const profiles = [];
    for (const profile of validatedProfiles) {
      const binding = checkoutProfileBinding(profile);
      if (!binding || (Object.hasOwn(profile, 'entryUrls') &&
          (!Array.isArray(profile.entryUrls) || profile.entryUrls.length > 50))) return null;
      const entryDigests = [profile.startUrl, ...(profile.entryUrls ?? [])].map(checkoutEntryDigest);
      if (entryDigests.some(value => value === null)) return null;
      profiles.push({merchantId: profile.id, ...binding, entryDigests});
    }
    return normalizeCheckoutCapabilities({version: 2, profiles});
  } catch {return null;}
}
