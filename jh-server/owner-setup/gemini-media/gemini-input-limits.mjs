/** Inline media contract for the existing MCP JSON receiver.
 * The receiver counts JavaScript UTF-16 code units, not UTF-8 bytes.
 * Do not increase its global bound to accommodate a single media tool.
 */
export const GEMINI_MCP_BODY_MAX_JS_CHARS = 2 * 1024 * 1024;
export const GEMINI_INLINE_IMAGE_MAX_BYTES = 1024 * 1024;
export const GEMINI_INLINE_IMAGE_MAX_BASE64_CHARS = Math.ceil(GEMINI_INLINE_IMAGE_MAX_BYTES / 3) * 4;

/** Inspect an already serialized complete JSON-RPC body without retaining it.
 * IDs, metadata, whitespace and escaping must be present in this exact string.
 * A caller must recheck if it modifies the serialization after this inspection.
 */
export function inspectGeminiMcpBody(serializedBody) {
  if (typeof serializedBody !== 'string') throw new TypeError('SERIALIZED_MCP_BODY_REQUIRED');
  return Object.freeze({
    fits: serializedBody.length <= GEMINI_MCP_BODY_MAX_JS_CHARS,
    jsStringLength: serializedBody.length,
    utf8Bytes: Buffer.byteLength(serializedBody, 'utf8'),
    maxJsStringLength: GEMINI_MCP_BODY_MAX_JS_CHARS
  });
}

export function assertGeminiMcpBody(serializedBody) {
  const result = inspectGeminiMcpBody(serializedBody);
  if (!result.fits) {
    const error = new Error('GEMINI_MCP_BODY_TOO_LARGE');
    error.code = 'GEMINI_MCP_BODY_TOO_LARGE';
    error.size = result;
    throw error;
  }
  return result;
}
