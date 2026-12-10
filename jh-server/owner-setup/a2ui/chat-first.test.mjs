import test from 'node:test';
import assert from 'node:assert/strict';
import {a2uiPresentation,chatFirstToolRegistration,DEFAULT_PRESENTATION} from './chat-first.mjs';

const ui = {
  title: 'Readonly pilot',
  description: 'Existing verified original-record read.',
  annotations: {readOnlyHint: true, destructiveHint: false},
  inputSchema: {request: 'original schema'},
  outputSchema: {model: 'original model'},
  _meta: {ui: {resourceUri: 'ui://jh-a2ui/handoff-v0.1.6.html', visibility: ['model']},
    'openai/outputTemplate': 'ui://jh-a2ui/handoff-v0.1.6.html',
    'openai/widgetAccessible': false, otherRuntimeFact: 'retained'}
};

test('default chat mode changes only A2UI display metadata, not the tool contract or source', () => {
  assert.equal(DEFAULT_PRESENTATION, 'chat');
  assert.equal(a2uiPresentation({}), 'chat');
  const before = structuredClone(ui);
  for (const name of ['jh_a2ui_revenue', 'jh_a2ui_tropical', 'jh_a2ui_ops',
    'jh_a2ui_choices', 'jh_a2ui_device', 'jh_a2ui_handoff']) {
    const out = chatFirstToolRegistration(name, ui, {});
    assert.equal(out._meta.ui, undefined);
    assert.equal(out._meta['openai/outputTemplate'], undefined);
    assert.equal(out._meta['openai/widgetAccessible'], false);
    assert.equal(out._meta.otherRuntimeFact, 'retained');
    assert.deepEqual(out.inputSchema, ui.inputSchema);
    assert.deepEqual(out.outputSchema, ui.outputSchema);
    assert.deepEqual(out.annotations, ui.annotations);
    assert.match(out.description, /ChatGPT 대화창/);
    assert.match(out.description, /다시 확인/);
  }
  assert.deepEqual(ui, before, 'Input registration and original template must not be mutated');
});

test('legacy iframe UI remains available only when explicitly selected', () => {
  assert.equal(a2uiPresentation({JH_A2UI_PRESENTATION: 'widget'}), 'widget');
  assert.strictEqual(chatFirstToolRegistration('jh_a2ui_handoff', ui, {JH_A2UI_PRESENTATION: 'widget'}), ui);
});

test('ordinary JH tools, owner grants and sensitive actions are never reconfigured', () => {
  for (const name of ['jh_ask_peer', 'jh_station_phone', 'jh_a2ui_other_supplement']) {
    const options = name === 'jh_a2ui_other_supplement' ? {...ui, _meta: {'openai/widgetAccessible': false}} : ui;
    const out = chatFirstToolRegistration(name, options, {});
    assert.deepEqual(out.inputSchema, options.inputSchema);
    assert.deepEqual(out.annotations, options.annotations);
    if (!name.startsWith('jh_a2ui_')) assert.strictEqual(out, options);
  }
  const noUi = chatFirstToolRegistration('jh_a2ui_handoff_resolve',
    {description:'Original read-only same-chat validation.',_meta: {securitySchemes: [{type:'oauth2'}]}}, {});
  assert.equal(noUi.description,'Original read-only same-chat validation.');
  assert.deepEqual(noUi._meta.securitySchemes, [{type:'oauth2'}]);
});

test('invalid presentation settings fail closed instead of changing registrations silently', () => {
  for (const invalid of ['', '1', 'false', 'automatic', 'off']) {
    assert.throws(() => a2uiPresentation({JH_A2UI_PRESENTATION: invalid}), /PRESENTATION_INVALID/);
    assert.throws(() => chatFirstToolRegistration('jh_a2ui_handoff', ui,
      {JH_A2UI_PRESENTATION: invalid}), /PRESENTATION_INVALID/);
  }
});

test('reapplying metadata filter does not duplicate fallback instruction or regain a widget', () => {
  const once = chatFirstToolRegistration('jh_a2ui_handoff', ui, {});
  const again = chatFirstToolRegistration('jh_a2ui_handoff', once, {});
  assert.deepEqual(once,again);
  assert.equal((again.description.match(/ChatGPT 대화창/g)||[]).length,1);
});
