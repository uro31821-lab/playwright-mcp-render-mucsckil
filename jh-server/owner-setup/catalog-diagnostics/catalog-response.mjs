/** tools/list response metadata, before SDK serialization; diagnostics default OFF.
 * No auth decision, tool execution, request arguments or URL logging belongs here.
 */
import {createHash, randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {errorMonitor} from 'node:events';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const installed = new WeakSet();
const CAPTURE_LIMIT = 1024 * 1024;
const require = createRequire(import.meta.url);
const sha = value => createHash('sha256').update(value).digest('hex');
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!object(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
}

/** Preserve all SDK fields, including execution, and existing explicit schemes.
 * This is the same missing-field mirror as the original end-only patch, moved
 * to the public Transport.send boundary. The original result is never mutated.
 */
export function mirrorCatalogSecurity56(message, requestId) {
  if (!object(message) || message.jsonrpc !== '2.0' || message.id !== requestId ||
      !Array.isArray(message.result?.tools)) return message;
  let changed = false;
  const tools = message.result.tools.map(tool => {
    if (!object(tool) || !Array.isArray(tool._meta?.securitySchemes) ||
        Array.isArray(tool.securitySchemes)) return tool;
    changed = true;
    return {...tool, securitySchemes: tool._meta.securitySchemes};
  });
  return changed ? {...message, result: {...message.result, tools}} : message;
}

export function catalogSummary56(message, requestId) {
  if (!object(message) || message.jsonrpc !== '2.0' || message.id !== requestId ||
      !Array.isArray(message.result?.tools)) return null;
  const tools = message.result.tools;
  if (tools.some(tool => !object(tool) || typeof tool.name !== 'string')) return null;
  const ordered = [...tools].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  const names = ordered.map(tool => tool.name);
  return {
    toolCount: tools.length,
    uniqueNameCount: new Set(names).size,
    namesSha256: sha(JSON.stringify(names)),
    definitionSha256: sha(JSON.stringify(canonical(ordered))),
    hasNextCursor: typeof message.result.nextCursor === 'string',
    mirroredSchemeCount: tools.filter(tool => Array.isArray(tool._meta?.securitySchemes) &&
      JSON.stringify(canonical(tool._meta.securitySchemes)) === JSON.stringify(canonical(tool.securitySchemes))).length,
    conflictingSchemeCount: tools.filter(tool => Array.isArray(tool._meta?.securitySchemes) &&
      Array.isArray(tool.securitySchemes) &&
      JSON.stringify(canonical(tool._meta.securitySchemes)) !== JSON.stringify(canonical(tool.securitySchemes))).length
  };
}

function packageVersion(name, entry) {
  try {
    let directory = path.dirname(require.resolve(entry));
    for (let i = 0; i < 5; i++, directory = path.dirname(directory)) {
      try {
        const manifest = JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8'));
        if (manifest.name === name && /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(manifest.version)) return manifest.version;
      } catch {}
    }
  } catch {}
  return null;
}
function fileHash(file) {try {return sha(readFileSync(file));} catch {return null;}}
function runtimeMetadata(env, runtimeUrl) {
  let runtimeSha256 = null;
  try {if (new URL(runtimeUrl).protocol === 'file:') runtimeSha256 = fileHash(fileURLToPath(runtimeUrl));} catch {}
  return {
    sourceSha: /^[a-f0-9]{40}$/.test(env.RENDER_GIT_COMMIT || '') ? env.RENDER_GIT_COMMIT : null,
    serviceId: /^srv-[a-z0-9]{10,64}$/.test(env.RENDER_SERVICE_ID || '') ? env.RENDER_SERVICE_ID : null,
    deploymentId: /^dep-[a-z0-9]{10,64}$/.test(env.RENDER_DEPLOY_ID || '') ? env.RENDER_DEPLOY_ID : null,
    nodeVersion: process.versions.node,
    sdkVersion: packageVersion('@modelcontextprotocol/sdk', '@modelcontextprotocol/sdk/server/mcp.js'),
    zodVersion: packageVersion('zod', 'zod'),
    serverLockSha256: fileHash(new URL('../../package-lock.json', import.meta.url)),
    ownerSetupLockSha256: fileHash(new URL('../package-lock.json', import.meta.url)),
    runtimeSha256
  };
}
function normalizedFormat(value) {
  const type = typeof value === 'string' ? value.split(';', 1)[0].trim().toLowerCase() : '';
  return type === 'application/json' ? 'json' : type === 'text/event-stream' ? 'sse' : 'other';
}
function responseFormat(response) {
  try {
    return normalizedFormat(response.getHeader('content-type'));
  } catch {}
  return 'other';
}
function explicitHeaderFormat(headers) {
  if (Array.isArray(headers)) {
    for (let i = headers.length - 2; i >= 0; i -= 2) {
      if (typeof headers[i] === 'string' && headers[i].toLowerCase() === 'content-type') return normalizedFormat(headers[i + 1]);
    }
  } else if (object(headers)) {
    const key = Object.keys(headers).find(key => key.toLowerCase() === 'content-type');
    // Do not invoke an application-supplied getter merely for diagnostics.
    if (key !== undefined) return normalizedFormat(Object.getOwnPropertyDescriptor(headers, key)?.value);
  }
  return null;
}

/** Observe without buffering/delaying the socket or changing original calls.
 * Only complete application/json is interpreted. SSE/batch support is not added.
 * A local HTTP finish is NOT a peer receipt, validation or catalog storage.
 */
function observeWire(response, requestId, {env, runtimeUrl, emit}) {
  const traceId = randomUUID();
  const metadata = runtimeMetadata(env, runtimeUrl);
  const originalWrite = response.write, originalEnd = response.end, originalWriteHead = response.writeHead;
  const wireHash = createHash('sha256');
  let chunks = [], wireBytes = 0, captureBytes = 0, captureState = 'capturing';
  let finalized = false, insideEnd = false, observedFormat = null;
  const clear = () => {for (const chunk of chunks) chunk.fill(0); chunks = [];};
  const capture = (chunk, encoding) => {
    if (finalized || chunk === undefined || chunk === null || typeof chunk === 'function') return;
    try {
      const bytes = typeof chunk === 'string' ? Buffer.from(chunk, typeof encoding === 'string' ? encoding : 'utf8') :
        (Buffer.isBuffer(chunk) || chunk instanceof Uint8Array) ? Buffer.from(chunk) : null;
      if (!bytes) {captureState = 'unsupported_chunk'; clear(); return;}
      wireBytes += bytes.length;
      wireHash.update(bytes);
      if (captureState === 'capturing') {
        if (captureBytes + bytes.length <= CAPTURE_LIMIT) {chunks.push(bytes); captureBytes += bytes.length;}
        else {captureState = 'capture_limit'; clear(); bytes.fill(0);}
      } else bytes.fill(0);
    } catch {captureState = 'capture_error'; clear();}
  };
  const finish = event => {
    if (finalized) return;
    finalized = true;
    const format = observedFormat ?? responseFormat(response);
    let catalog = null;
    if (event === 'local_http_finish' && format === 'json' && captureState === 'capturing') {
      const joined = Buffer.concat(chunks);
      try {
        catalog = catalogSummary56(JSON.parse(joined.toString('utf8')), requestId);
        captureState = catalog ? 'complete_catalog_json' : 'not_catalog_json';
      } catch {captureState = 'invalid_json';}
      finally {joined.fill(0);}
    } else if (captureState === 'capturing') captureState = event === 'local_http_finish' ? 'format_not_parsed' : 'incomplete';
    clear();
    const record = {
      schema: 'JH_CATALOG_DIAGNOSTIC_V1', traceId, timestamp: new Date().toISOString(),
      event, httpMethod: 'POST', rpcMethod: 'tools/list',
      statusCode: Number.isInteger(response.statusCode) ? response.statusCode : null,
      wireBoundary: 'node_http_response_body',
      responseFormat: format, wireBytes, wireSha256: wireHash.digest('hex'),
      captureState, catalog, ...metadata,
      peerReceiptVerified: false, hostCatalogStorageVerified: false
    };
    try {emit(record);} catch {} // Diagnostics must never alter the response.
  };
  if (typeof originalWriteHead === 'function') response.writeHead = function(statusCode, statusMessage, headers) {
    const result = originalWriteHead.apply(this, arguments);
    try {
      // Hono uses writeHead(headers) directly; Node does not necessarily expose
      // those fields through getHeader(). Retain only the format classification.
      observedFormat = explicitHeaderFormat(typeof statusMessage === 'string' ? headers : statusMessage) ?? responseFormat(response);
    } catch {observedFormat = 'other';}
    return result;
  };
  response.write = function(chunk, encoding) {
    if (!insideEnd) capture(chunk, encoding);
    try {return originalWrite.apply(this, arguments);}
    catch (error) {captureState = 'write_error'; clear(); throw error;}
  };
  response.end = function(chunk, encoding) {
    capture(chunk, encoding);
    insideEnd = true;
    try {return originalEnd.apply(this, arguments);}
    catch (error) {captureState = 'write_error'; clear(); throw error;}
    finally {insideEnd = false;}
  };
  response.once('finish', () => finish('local_http_finish'));
  response.once('close', () => finish('local_http_close_before_finish'));
  response.once(errorMonitor, () => finish('local_http_error'));
  return traceId;
}

/** Call only for an already parsed, single POST tools/list request, before connect.
 * Environment values are read only; no runtime settings or external state change.
 */
export function installCatalogResponse56(transport, response, requestId, {
  env = process.env, runtimeUrl = null,
  emit = record => console.info('JH_CATALOG_DIAGNOSTIC', JSON.stringify(record))
} = {}) {
  if (!transport || typeof transport.send !== 'function' || installed.has(transport)) {
    throw Error('CATALOG_TRANSPORT_INSTALL_INVALID');
  }
  installed.add(transport);
  const send = transport.send;
  transport.send = function(message, options) {
    return send.call(this, mirrorCatalogSecurity56(message, requestId), options);
  };
  if (env.JH_CATALOG_DIAGNOSTICS !== '1') return null;
  return observeWire(response, requestId, {env, runtimeUrl, emit});
}
