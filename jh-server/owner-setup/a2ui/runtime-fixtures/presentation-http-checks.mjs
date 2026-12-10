import assert from 'node:assert/strict';
import {a2uiPresentation} from '../chat-first.mjs';

/** Inspect the actual MCP tools/list descriptor, not a synthetic UI stub. */
export function checkPilotPresentation(tool, resourceUri) {
  assert.equal(tool._meta['openai/widgetAccessible'], false);
  const mode = a2uiPresentation();
  if (mode === 'widget') {
    assert.equal(tool._meta['openai/outputTemplate'], resourceUri);
    assert.equal(tool._meta.ui.resourceUri, resourceUri);
  } else {
    assert.equal(mode, 'chat');
    assert.equal(tool._meta.ui, undefined, 'Native card must not be advertised in chat-first mode');
    assert.equal(tool._meta['openai/outputTemplate'], undefined);
    assert.match(tool.description, /ChatGPT 대화창/);
    assert.match(tool.description, /같은 소유자·대화/);
  }
  return mode;
}
