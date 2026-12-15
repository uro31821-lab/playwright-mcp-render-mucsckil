/** Map authenticated ChatGPT Library tools to the host provider contract.
 * File writes and xattrs use the owning host's filesystem callbacks. Tools are
 * supplied as real capabilities, never looked up from user request strings. */
const fail = code => { throw Object.assign(new Error(code), { code }); };
export function createLibraryConnectorAdapter({ tools, fileIds, writableFileIds = [],
  writeCandidate, applyXattrs, maximumPages = 100 } = {}) {
  if (!tools || typeof tools.mcp__codex_apps__library_read !== 'function' ||
      !Array.isArray(fileIds) || !fileIds.length || !Array.isArray(writableFileIds) ||
      writableFileIds.some(id => !fileIds.includes(id))) fail('LIBRARY_CONNECTOR_SCOPE_REQUIRED');
  const readable = new Set(fileIds), writable = new Set(writableFileIds);
  if (!Number.isSafeInteger(maximumPages) || maximumPages < 1 || maximumPages > 1000)
    fail('LIBRARY_CONNECTOR_LIMIT_INVALID');
  const readTool = tools.mcp__codex_apps__library_read.bind(tools);
  const replaceTool = tools.mcp__codex_apps__library_replace_library_file?.bind(tools);
  return Object.freeze({
    async read({ fileId }) {
      if (!readable.has(fileId)) fail('LIBRARY_CONNECTOR_FILE_OUTSIDE_SCOPE');
      const chunks = [];
      let next = 1, version = null, backingId = null;
      for (let page = 0; page < maximumPages; page++) {
        const response = await readTool({ read: [{ ref_id: fileId, mode: 'full',
          start_line: next, max_lines: 1000, include_images: false }] });
        const row = response?.structuredContent?.results?.[0];
        if (response?.isError || !row || row.library_file_id !== fileId ||
            row.start_line !== next || !Array.isArray(row.content) || row.content.some(text => typeof text !== 'string'))
          fail('LIBRARY_CONNECTOR_READ_INVALID');
        const rawVersion = row.version_id;
        if (!(typeof rawVersion === 'number' && Number.isSafeInteger(rawVersion) && rawVersion >= 0) &&
            !(typeof rawVersion === 'string' && /^(0|[1-9][0-9]*)$/.test(rawVersion)))
          fail('LIBRARY_CONNECTOR_VERSION_INVALID');
        const current = Number(rawVersion);
        if (!Number.isSafeInteger(current) || current < 0) fail('LIBRARY_CONNECTOR_VERSION_INVALID');
        if (version !== null && (current !== version || row.file_id !== backingId))
          fail('LIBRARY_CONNECTOR_CHANGED_DURING_READ');
        version = current; backingId = row.file_id;
        chunks.push(row.content.join('\n'));
        if (!row.has_more) {
          let state;
          try { state = JSON.parse(chunks.join('\n')); } catch { fail('LIBRARY_CONNECTOR_JSON_INVALID'); }
          return { fileId, version, state };
        }
        if (!Number.isSafeInteger(row.next_start_line) || row.next_start_line <= next ||
            row.next_start_line !== row.end_line + 1) fail('LIBRARY_CONNECTOR_PAGINATION_INVALID');
        next = row.next_start_line;
      }
      fail('LIBRARY_CONNECTOR_READ_LIMIT');
    },
    async replace({ fileId, expectedVersion, state, reason }) {
      if (!writable.has(fileId)) fail('LIBRARY_CONNECTOR_WRITE_OUTSIDE_SCOPE');
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0 ||
          typeof replaceTool !== 'function' || typeof writeCandidate !== 'function' ||
          typeof applyXattrs !== 'function') fail('LIBRARY_CONNECTOR_WRITE_PROVIDER_REQUIRED');
      const path = await writeCandidate({ fileId, expectedVersion, state });
      if (typeof path !== 'string' || !path.startsWith('/')) fail('LIBRARY_CONNECTOR_LOCAL_PATH_REQUIRED');
      const response = await replaceTool({ library_file_id: fileId, expected_current_version: expectedVersion,
        file: path, version_reason: reason });
      const receipt = response?.structuredContent;
      if (response?.isError || receipt?.status !== 'succeeded' || receipt.library_file_id !== fileId ||
          !Number.isSafeInteger(receipt.current_version_number) || receipt.current_version_number <= expectedVersion)
        fail('LIBRARY_CONNECTOR_WRITE_UNCONFIRMED');
      await applyXattrs({ path, fileId, xattrs: receipt.xattrs ?? [] });
      // The provider must perform its own original-file readback after this acknowledgement.
      return { fileId, version: receipt.current_version_number };
    }
  });
}
