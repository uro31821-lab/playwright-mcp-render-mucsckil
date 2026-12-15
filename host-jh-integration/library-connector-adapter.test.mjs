import test from 'node:test';
import assert from 'node:assert/strict';
import { createLibraryConnectorAdapter } from './library-connector-adapter.mjs';

function page(start, text, more, version = '0', backing = 'synthetic-backing') {
  return { structuredContent: { results: [{ library_file_id: 'synthetic-file', file_id: backing,
    version_id: version, start_line: start, end_line: start, has_more: more,
    next_start_line: more ? start + 1 : null, content: [text] }] } };
}
test('read follows the real Library page cap and retains native version zero', async () => {
  const pages = [page(1, '{"first":1,', true), page(2, '"second":2}', false)], starts = [];
  const adapter = createLibraryConnectorAdapter({ fileIds: ['synthetic-file'], tools: {
    async mcp__codex_apps__library_read({ read }) { starts.push(read[0].start_line); return pages.shift(); }
  } });
  assert.deepEqual(await adapter.read({ fileId: 'synthetic-file' }),
    { fileId: 'synthetic-file', version: 0, state: { first: 1, second: 2 } });
  assert.deepEqual(starts, [1, 2]);
});
test('pages from different saved versions cannot become one source snapshot', async () => {
  const pages = [page(1, '{"first":1,', true), page(2, '"second":2}', false, '1')];
  const adapter = createLibraryConnectorAdapter({ fileIds: ['synthetic-file'], tools: {
    async mcp__codex_apps__library_read() { return pages.shift(); }
  } });
  await assert.rejects(adapter.read({ fileId: 'synthetic-file' }), { code: 'LIBRARY_CONNECTOR_CHANGED_DURING_READ' });
});
test('native version must be a nonnegative safe integer or canonical decimal string, never a coerced empty value', async () => {
  const missing = Symbol('missing version');
  for (const value of [null, '', ' ', undefined, missing, false, -1, 0.5, '00', '01', '1.0', '9007199254740992']) {
    const response = page(1, '{}', false);
    if (value === missing) delete response.structuredContent.results[0].version_id;
    else response.structuredContent.results[0].version_id = value;
    const adapter = createLibraryConnectorAdapter({ fileIds: ['synthetic-file'], tools: {
      async mcp__codex_apps__library_read() { return response; }
    } });
    await assert.rejects(adapter.read({ fileId: 'synthetic-file' }), { code: 'LIBRARY_CONNECTOR_VERSION_INVALID' });
  }
  for (const value of [0, '0', 12, '12']) {
    const adapter = createLibraryConnectorAdapter({ fileIds: ['synthetic-file'], tools: {
      async mcp__codex_apps__library_read() { return page(1, '{}', false, value); }
    } });
    assert.equal((await adapter.read({ fileId: 'synthetic-file' })).version, Number(value));
  }
});
test('read-only binding cannot call a write tool or inspect another file', async () => {
  const adapter = createLibraryConnectorAdapter({ fileIds: ['synthetic-file'], tools: {
    async mcp__codex_apps__library_read() { assert.fail('out of scope'); }
  } });
  await assert.rejects(adapter.read({ fileId: 'foreign-file' }), { code: 'LIBRARY_CONNECTOR_FILE_OUTSIDE_SCOPE' });
  await assert.rejects(adapter.replace({ fileId: 'synthetic-file', expectedVersion: 0, state: {} }),
    { code: 'LIBRARY_CONNECTOR_WRITE_OUTSIDE_SCOPE' });
});
