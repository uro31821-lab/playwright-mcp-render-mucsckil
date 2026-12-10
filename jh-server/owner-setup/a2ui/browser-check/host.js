/* Deliberately small synthetic MCP Apps / window.openai host for CI. */
(() => {
  const parameters = new URLSearchParams(location.search);
  const mode = parameters.get('mode') || 'mcp';
  const view = parameters.get('view') || 'revenue';
  const domain = parameters.get('domain') || (view === 'handoff' ? 'station' : view === 'device' ? 'camera' : 'food');
  const messageMode = parameters.get('message') || 'accept';
  const contextMode = parameters.get('context') || 'accept';
  const widgetState = parameters.get('widgetState') === '1';
  const delay = Math.min(1000, Math.max(0, Number(parameters.get('delay') || 0)));
  const immediate = parameters.get('immediate') === '1';
  const clone = value => JSON.parse(JSON.stringify(value));
  let frame, mount = 0, delivered = false, pending = 0, initialized = false;
  const fixture = window.__JH_SYNTHETIC_FIXTURE;
  const state = {result: fixture.result, toolInput: fixture.toolInput, widgetState: null, contexts: [],
    widgetWrites: [], openLinks: [], messages: [], userMessages: [], notifications: [], initializations: 0, ready: 0, toolCalls: 0};
  const snapshot = () => ({mode, mount, pending, widgetState: clone(state.widgetState),
    contexts: clone(state.contexts), widgetWrites: clone(state.widgetWrites), openLinks: clone(state.openLinks),
    messages: clone(state.messages), userMessages: clone(state.userMessages), notifications: clone(state.notifications),
    initializations: state.initializations, ready: state.ready, toolCalls: state.toolCalls});
  const post = value => frame?.contentWindow?.postMessage(value, location.origin);
  const reply = (id, result) => post({jsonrpc: '2.0', id, result});
  const reject = (id, message = 'Unsupported synthetic host method') => post({jsonrpc: '2.0', id, error: {code: -32601, message}});
  const allowedSource = url => typeof url === 'string' && url.startsWith('https://example.invalid/jh-a2ui/synthetic/');
  const deliver = () => {
    if (delivered || mode !== 'mcp') return;
    delivered = true;
    state.notifications.push({method: 'ui/notifications/tool-input', mount, initialized});
    post({jsonrpc: '2.0', method: 'ui/notifications/tool-input', params: clone(state.toolInput)});
    state.notifications.push({method: 'ui/notifications/tool-result', mount, initialized});
    post({jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: clone(state.result)});
  };
  const withDelay = work => new Promise(resolve => {
    pending++;
    setTimeout(() => {try {work();} finally {pending--; resolve();}}, delay);
  });
  window.__jhHarness = {
    get result() {return state.result;},
    get toolInput() {return state.toolInput;},
    get widgetState() {return clone(state.widgetState);},
    // OpenAI's compatibility method stores the snapshot synchronously. Only
    // the standard model-context JSON-RPC acknowledgement is delayed below.
    saveWidgetState: value => {state.widgetState = clone(value); state.widgetWrites.push(clone(value));},
    openExternal: options => {
      if (!allowedSource(options?.href)) return Promise.reject(new Error('Unexpected synthetic source'));
      state.openLinks.push({transport: 'openai', options: clone(options)});
      // A successful host action receipt; navigation is intentionally absent.
      return Promise.resolve({});
    },
    snapshot,
    deliverVariant: (name,optionId='option-a') => {
      const next=fixture.variants?.[view==='handoff'?name:name+':'+optionId];
      if(!['device','handoff'].includes(view) || !next) throw Error('Unknown synthetic interaction variant');
      state.result=clone(next.result);state.toolInput=clone(next.toolInput);
      if(mode==='mcp') {
        state.notifications.push({method:'ui/notifications/tool-input',mount,initialized});
        post({jsonrpc:'2.0',method:'ui/notifications/tool-input',params:clone(state.toolInput)});
        state.notifications.push({method:'ui/notifications/tool-result',mount,initialized});
        post({jsonrpc:'2.0',method:'ui/notifications/tool-result',params:clone(state.result)});
      }
    },
    reopen: () => {
      frame?.remove(); delivered = false; initialized = false; mount++;
      frame = document.createElement('iframe'); frame.id = 'revenue-widget';
      frame.title = view === 'handoff' ? '합성 업무 이어가기' : view === 'device' ? '합성 카메라·EQ 설정' : view === 'choices' ? '합성 메뉴·옵션·일정 선택' : view === 'ops' ? '합성 작업 진행표' : view === 'tropical' ? '합성 열비서 화면' : '합성 매출 화면';
      frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
      frame.src = '/widget?mode=' + encodeURIComponent(mode) + '&view=' + encodeURIComponent(view) +
        '&domain=' + encodeURIComponent(domain) + '&widgetState=' + (widgetState ? '1' : '0') + '&mount=' + mount;
      document.getElementById('frame-slot').replaceChildren(frame);
      return mount;
    }
  };
  window.addEventListener('message', event => {
    if (event.source !== frame?.contentWindow || event.origin !== location.origin || event.data?.jsonrpc !== '2.0') return;
    const message = event.data;
    if (typeof message.method !== 'string') return;
    state.messages.push(message.method);
    if (message.method === 'ui/initialize') {
      state.initializations++;
      if (mode !== 'mcp') {reject(message.id); return;}
      reply(message.id, {protocolVersion: '2026-01-26',
        hostInfo: {name: 'JH synthetic browser host', version: '1.0.0'},
        hostCapabilities: {openLinks: {},
          ...(contextMode === 'unsupported' ? {} : {updateModelContext: {structuredContent: {}}}),
          ...(['choices','device','handoff'].includes(view) && messageMode !== 'unsupported' ? {message: {text: {}}} : {})},
        hostContext: {theme: 'light', locale: 'ko-KR'}});
      // Deliberate out-of-order robustness case only. Normal delivery waits
      // for the app's initialized notification below.
      if (immediate) deliver();
    } else if (message.method === 'ui/notifications/initialized') {
      state.ready++; initialized = true; deliver();
    } else if (message.method === 'ui/update-model-context') {
      if (mode !== 'mcp' || contextMode !== 'accept') {reject(message.id); return;}
      const captured = clone(message.params);
      void withDelay(() => {state.contexts.push(captured); reply(message.id, {});});
    } else if (message.method === 'ui/message') {
      const params = message.params;
      if (mode !== 'mcp' || !['choices','device','handoff'].includes(view) || messageMode === 'unsupported' || params?.role !== 'user' ||
          !Array.isArray(params.content) || params.content.length !== 1 || params.content[0]?.type !== 'text' ||
          typeof params.content[0].text !== 'string') {reject(message.id); return;}
      state.userMessages.push({params: clone(params), contextAtSend: clone(state.contexts.at(-1) || null), mount});
      if (messageMode === 'drop') return;
      if (messageMode === 'reject') {reject(message.id, 'Synthetic explicit message rejection'); return;}
      reply(message.id, {});
    } else if (message.method === 'ui/open-link') {
      if (mode !== 'mcp' || !allowedSource(message.params?.url)) {reject(message.id); return;}
      state.openLinks.push({transport: 'mcp', params: clone(message.params)});
      reply(message.id, {});
    } else if (message.method === 'ui/notifications/size-changed') {
      const height = message.params?.height;
      if (Number.isFinite(height) && height >= 100 && height <= 6000) frame.style.height = Math.ceil(height) + 'px';
    } else if (message.method === 'tools/call') {
      state.toolCalls++; reject(message.id, 'A read-only period selection must not call tools');
    } else if (Object.hasOwn(message, 'id')) reject(message.id);
  });
  document.getElementById('reopen').addEventListener('click', () => window.__jhHarness.reopen());
  if (mode === 'unsupported') {
    const fallback = document.getElementById('chat-fallback');
    fallback.hidden = false;
    fallback.textContent = '합성 대화의 문자 대안\n' + state.result.content.filter(item => item.type === 'text').map(item => item.text).join('\n');
  }
  window.__jhHarness.reopen();
})();
