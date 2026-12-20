/** One bounded policy for every view and writer of the same owner memory. */
const MAX_EVENTS = 20000;
export const LEARNING_STATE_LIMITS = Object.freeze({
  events: MAX_EVENTS, attempts: MAX_EVENTS, lessons: 1000, proposals: 1000,
});
export const LEARNING_STORE_MAX_BYTES = 25 * 1024 * 1024;
const limits = Object.freeze({ ...LEARNING_STATE_LIMITS, bytes: LEARNING_STORE_MAX_BYTES });

// Only direct store collections get the higher limit. Untrusted request objects,
// arrays and values nested in a record keep their own smaller bounds.
export function stateChildLimit(stateRoot, key, fallback = 10000) {
  return stateRoot && Object.hasOwn(LEARNING_STATE_LIMITS, key) ? LEARNING_STATE_LIMITS[key] : fallback;
}
const codeFor = collection => collection === 'bytes' ? 'LEARNING_STORE_CAPACITY' : 'LEARNING_CAPACITY_REACHED';

export function learningCapacityError(collection, count) {
  if (typeof collection !== 'string' || !Object.hasOwn(limits, collection) || !Number.isSafeInteger(count) ||
      count < limits[collection] || (collection === 'bytes' && count === limits.bytes)) {
    throw new TypeError('Invalid learning capacity diagnostic');
  }
  const code = codeFor(collection);
  return Object.assign(new Error(code), { code,
    capacity: Object.freeze({ collection, count, limit: limits[collection] }) });
}

/** Expose only fixed collection names and numeric bounds, never error text. */
export function learningCapacityDetails(error) {
  try {
    const descriptors = Object.getOwnPropertyDescriptors(error);
    const value = descriptors.capacity?.value;
    if (!value || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return null;
    const fields = Object.getOwnPropertyDescriptors(value);
    const collection = fields.collection?.value, count = fields.count?.value, limit = fields.limit?.value;
    if (typeof collection !== 'string' || !Object.hasOwn(limits, collection) || descriptors.code?.value !== codeFor(collection) ||
        limit !== limits[collection] || !Number.isSafeInteger(count) || count < limit ||
        (collection === 'bytes' && count === limit)) return null;
    return { collection, count, limit };
  } catch { return null; }
}
