const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const html = fs.readFileSync(require('node:path').join(__dirname, '..', 'index.html'), 'utf8');
const modelSource = html.slice(html.indexOf('function modelPreference('), html.indexOf('function chatModelOptions('));
const sendSource = html.slice(html.indexOf('async function sendChat('), html.indexOf('async function streamChat('));

test('new chats remember the last explicit workspace choice across reloads and engines', () => {
  const stored = new Map();
  function openDraft(engine) {
    const buttons = ['isolated', 'shared'].map(workspace => ({ dataset:{workspace}, setAttribute() {} }));
    const ctx = vm.createContext({
      localStorage: { getItem:key=>stored.get(key) ?? null, setItem:(key,value)=>stored.set(key,value) },
      conversationSearch: { draftLocation:()=>({}) }, panelRefresh: { launch:()=>({}) }, knownEngine:()=>engine,
      chatChrome(){}, renderChat(){}, ui:zh=>zh, document:{querySelectorAll:()=>buttons},
    });
    vm.runInContext(html.slice(html.indexOf('const CHAT_WORKSPACE_MODE_KEY'),html.indexOf('function openNewChat(')) +
      'startChatDraft(); const v = chatView;\n' +
      html.slice(html.indexOf("  document.querySelectorAll('[data-workspace]').forEach(button"),html.indexOf("  const box = $('#chat-messages'), transcript", html.indexOf('function renderChat('))), ctx);
    return {view:ctx.chatView, isolated:buttons[0], shared:buttons[1]};
  }
  const first = openDraft('claude');
  assert.equal(first.view.worktreeEnabled, true);
  first.shared.onclick();
  assert.equal(first.view.worktreeEnabled, false);
  const second = openDraft('codex');
  assert.equal(second.view.worktreeEnabled, false);
  second.isolated.onclick();
  assert.equal(second.view.worktreeEnabled, true);
  assert.equal(openDraft('claude').view.worktreeEnabled, true);
});

function fixture(active) {
  const prompt = { value: 'Keep my message' }, model = { value: 'new-model' };
  const calls = [];
  const stored = new Map([['panel-chat-model-claude', 'new-model']]);
  const ctx = vm.createContext({
    can: (engine, capability) => engine === 'claude' && capability === 'liveInput',
    // Normal chat: the hidden Superagent dock forwards the original input mode.
    superagent:{submit:(mode,send)=>send(mode)},
    localStorage: { setItem: (key, value) => stored.set(key, value), getItem: key => stored.get(key) ?? null },
    document: { querySelectorAll: () => [] },
    $: selector => selector === '#chat-prompt' ? prompt : model,
    rt: text => text, toast: message => calls.push(['toast', message]),
    registerChatInSidebar() {}, createChatTurn: () => ({ id: 'message-id' }), paintChatAttachments() {},
    streamChat: () => calls.push(['start']),
    chatView: { sessionId: 'existing-session', engine: 'claude', modelChoice: 'new-model', attachments: [], run: { model: 'old-model', turns: new Map([['turn', { finished: !active }]]) } },
  });
  ctx.chatView.run.finished = Promise.resolve();
  ctx.chatView.run.abort = { abort: () => { calls.push(['detach']); ctx.chatView.run = null; } };
  vm.runInContext(modelSource + html.slice(html.indexOf('function supportsLiveInput('), html.indexOf('function updateChatSendState(')) + sendSource, ctx);
  return { ctx, prompt, calls };
}

test('a changed model resumes the conversation through a new engine run after the old turn is idle', async () => {
  const { ctx, calls } = fixture(false);
  await vm.runInContext('sendChat()', ctx);
  assert.deepEqual(calls, [['detach'], ['start']]);
});

test('changing the selected model does not interrupt an active answer or discard the draft', async () => {
  const { ctx, calls, prompt } = fixture(true);
  await vm.runInContext('sendChat()', ctx);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'toast');
  assert.equal(prompt.value, 'Keep my message');
  assert.ok(ctx.chatView.run);
});

test('sending the first prompt enters its conversation once and clears the cached draft', async () => {
  const { ctx, calls } = fixture(false);
  ctx.chatView.sessionId = ''; ctx.chatView.run = null;
  ctx.chatPageCache = new Map([['__draft__', {}]]);
  ctx.registerChatInSidebar = v => { v.sessionId = 'new-session'; };
  ctx.renderChat = () => calls.push(['render', ctx.chatView.sessionId]);
  await vm.runInContext('sendChat()', ctx);
  assert.deepEqual(calls, [['render', 'new-session'], ['start']]);
  assert.equal(ctx.chatView.draftId, 'new-session');
  assert.equal(ctx.chatPageCache.has('__draft__'), false);
});

test('Enter inserts a Claude follow-up (including attached native terminals) and Ctrl+Enter steers', async () => {
  const { ctx, prompt } = fixture(true);
  const modes = [], controls = { '#chat-prompt': prompt, '#chat-form': {} };
  const run = ctx.chatView.run;
  run.inputChain = Promise.resolve(); run.model = 'new-model';
  ctx.$ = selector => controls[selector] || { value: 'new-model' };
  ctx.createChatTurn = () => ({ id: prompt.value, label: {} });
  ctx.updateChatSendState = () => {};
  ctx.api = async (method, url, input) => { modes.push([input.prompt, input.mode]); return { messageId:input.messageId }; };
  controls['#chat-form'].requestSubmit = () => controls['#chat-form'].onsubmit({ preventDefault() {} });
  const handlers = html.slice(html.indexOf('  const submitChat = mode =>'), html.indexOf("  v.attachments ||= [];"));
  ctx.touchKeyboard = true;
  vm.runInContext(handlers, ctx);
  prompt.onkeydown({ key:'Enter', preventDefault() { assert.fail('touch Enter must insert a newline'); } });
  assert.equal(prompt.value, 'Keep my message');
  ctx.touchKeyboard = false;
  assert.doesNotMatch(html, /id="chat-steer"/);
  prompt.onkeydown({ key: 'Enter', preventDefault() {} });
  await run.inputChain;
  prompt.value = 'right now';
  prompt.onkeydown({ key: 'Enter', ctrlKey: true, preventDefault() {} });
  await run.inputChain;
  run.nativeAttached = true; run.metaSeen = true; run.model = '';
  prompt.value = 'original terminal';
  prompt.onkeydown({ key: 'Enter', ctrlKey: true, preventDefault() {} });
  await run.inputChain;
  assert.deepEqual(modes, [['Keep my message', 'insert'], ['right now', 'steer'], ['original terminal', 'insert']]);
});

test('Codex Enter and submit queue by default, Ctrl+Enter explicitly interrupts', async () => {
  const {ctx,prompt}=fixture(true), run=ctx.chatView.run;
  ctx.chatView.engine='codex';
  ctx.can=(engine,key,value)=>engine==='codex' && key==='steer' && value==='restart';
  const writes=[], form={requestSubmit(){return form.onsubmit({preventDefault(){}});}};
  ctx.$=id=>id==='#chat-form'?form:prompt;
  ctx.touchKeyboard=false;
  ctx.createChatTurn=()=>({id:prompt.value,label:{}});
  ctx.updateChatSendState=()=>{};
  ctx.api=async(method,path,input)=>{writes.push([input.prompt,input.mode]);return {messageId:input.messageId};};
  Object.assign(run,{model:'new-model',inputChain:Promise.resolve(),jobId:'job',metaSeen:true});
  vm.runInContext(html.slice(html.indexOf('  const submitChat = mode =>'),html.indexOf("  v.attachments ||= [];")),ctx);
  for(const flags of [{isComposing:true},{keyCode:229},{shiftKey:true}]) prompt.onkeydown({key:'Enter',...flags,preventDefault(){assert.fail('keep newline or IME');}});
  prompt.onkeydown({key:'Enter',preventDefault(){}});
  await run.inputChain;
  prompt.value='via button';
  await form.requestSubmit(); await run.inputChain;
  prompt.value='explicit';
  prompt.onkeydown({key:'Enter',ctrlKey:true,preventDefault(){}});
  await run.inputChain;
  assert.deepEqual(writes,[['Keep my message','queue'],['via button','queue'],['explicit','steer']]);
});

test('existing conversations only inherit their own model, including an explicit default', () => {
  const { ctx } = fixture(false);
  const a = { engine: 'claude', sessionId: 'a' }, b = { engine: 'claude', sessionId: 'b' };
  assert.equal(ctx.chatModelChoice(a), '');
  assert.equal(ctx.chatModelChoice({ engine: 'claude' }), 'new-model');
  ctx.saveChatModel(a, 'opus');
  assert.equal(ctx.chatModelChoice(a), 'opus');
  assert.equal(ctx.chatModelChoice(b), '');
  a.modelChoice = 'last-run';
  ctx.saveChatModel(a, '');
  assert.equal(ctx.chatModelChoice(a), '');
  a.switchMachine = true;
  ctx.saveChatModel(a, 'next-host');
  assert.equal(ctx.chatModelChoice(a), 'next-host');
  a.switchMachine = false;
  assert.equal(ctx.chatModelChoice(a), '');
});

test('only model evidence from the selected session appears in the terminal view', () => {
  const { ctx } = fixture(false);
  const nodes = Object.fromEntries(['#chat-model-editor', '#chat-model', '#chat-model-status', '.chat-model-heading label'].map(id => [id, {}]));
  ctx.$ = id => nodes[id]; ctx.syncChatPicker = () => {};
  const view = { sessionId: 'a', engine: 'claude', modelState: { sessionId: 'a', engine: 'claude', mode: 'terminal', request: { requestedModel: 'opus', model: 'opus', responseModel: 'opus', state: 'success' } } };
  ctx.paintChatModel(view);
  const status = nodes['#chat-model-status'];
  assert.equal(nodes['#chat-model'].disabled, true);
  assert.match(status.textContent, /跟随终端.*\n.*opus.*\n.*\/model/);
  assert.equal(status.textContent.split('opus').length, 2);
  view.sessionId = 'b'; ctx.paintChatModel(view);
  assert.doesNotMatch(status.textContent, /opus/);
  view.switchMachine = true; ctx.paintChatModel(view);
  assert.equal(nodes['#chat-model'].disabled, false);
  assert.equal(status.hidden, true);
  const mapped = ctx.chatModelEvidence({ requestedModel: 'alias', model: 'upstream', responseModel: 'reported' });
  assert.match(mapped, /最近请求 · alias\n代理转发 · upstream\n上游返回 · reported/);
  assert.match(ctx.chatModelEvidence({ requestedModel: 'alias', model: 'alias', state: 'error' }), /请求失败/);
  assert.equal(ctx.chatModelEvidence(null, { model: 'direct', source: 'reply' }), '最近回复记录 · direct');
});

test('composer summarizes live execution and drops the original route on handoff', () => {
  const { ctx } = fixture(false);
  ctx.engineLabel = () => 'Claude Code';
  const v = { sessionId:'a', machineId:'linux', engine:'claude', worktree:{repository:'/work/app'}, transcriptModel:{model:'old'} };
  const route = {running:true, model:'current', accountName:'active', pinName:'preferred'};
  assert.deepEqual({...ctx.chatDockSummary(v, route)}, {location:'linux', model:'current', route:'active', description:'Claude Code · app · 独立工作区'});
  v.switchMachine = true;
  v.cwd = '/work/next';
  ctx.saveChatModel(v,'new');
  assert.deepEqual({...ctx.chatDockSummary(v, route)}, {location:'linux', model:'new', route:'代理', description:'Claude Code · next'});
});

test('composer and picker share the next model, not a transcript alias or forced mapping', async () => {
  const {ctx} = fixture(false);
  const select = {dataset:{}, isConnected:true}, hint = {};
  const v = ctx.chatView = {sessionId:'a',engine:'claude',settingsOpen:true,transcriptModel:{model:'group/old'},
    modelState:{sessionId:'a',engine:'claude',mode:'panel',request:{responseModel:'previous'}}};
  const data = {preferredModel:'astra', sharedDefault:'global', defaultModel:'fallback', forcedModel:'mapped'};
  Object.assign(ctx, {engineLabel:()=>'', can:()=>true, esc:x=>x, routeInfo:{routes:{}}, api:async()=>data,
    $:id=>id==='#chat-model'?select:id==='#chat-model-hint'?hint:null, syncChatPicker(){}, paintChatModel(){}});
  vm.runInContext(html.slice(html.indexOf('function chatModelOptions('),html.indexOf('function readAccountModelMap(')) +
    html.slice(html.indexOf('async function loadChatModels('),html.indexOf('function sessionEnginePill(')) +
    html.slice(html.indexOf('function chatRouteChoice('),html.indexOf('function routeOptions(')),ctx);
  const model = () => ctx.chatDockSummary(v,{running:true,model:'group/old'}).model;
  assert.equal(model(),'跟随默认设置');
  await ctx.loadChatModels();
  assert.equal(model(),'astra');
  assert.match(select.innerHTML,/账号首选 · astra/);
  ctx.saveChatModel(v,'manual'); assert.equal(model(),'manual');
  ctx.saveChatModel(v,''); assert.equal(model(),'astra');
  ctx.routeInfo.routes.a = 'other'; assert.equal(model(),'跟随默认设置');
  delete data.preferredModel; await ctx.loadChatModels(); assert.equal(model(),'global');
  delete data.sharedDefault; await ctx.loadChatModels(true); assert.equal(model(),'fallback');
  data.preferredEffort = 'high'; data.sharedEffort = 'medium';
  await ctx.loadChatModels(true);
  assert.equal(model(),'fallback');
  const effort = () => ctx.chatEffortChoice(v) || ctx.chatCatalogDefaults(v)?.effort;
  assert.equal(effort(),'high');
  assert.equal(ctx.chatEffortChoice(v),'', 'showing the default must not pin it to this session');
  ctx.saveChatEffort(v,'xhigh'); assert.equal(effort(),'xhigh');
  ctx.saveChatEffort(v,''); delete data.preferredEffort;
  await ctx.loadChatModels(true); assert.equal(effort(),'medium');
  vm.runInContext('modelPreferencesRevision++',ctx);
  assert.equal(model(),'跟随默认设置');
  v.modelState.mode = 'terminal'; assert.equal(model(),'previous');
  v.modelState.sessionId = 'other'; assert.equal(ctx.chatDockSummary(v,null).model,'模型');
});

test('compact picker labels shorten only default model text and complete email addresses', () => {
  const ctx = vm.createContext({ rt:zh=>zh });
  vm.runInContext(modelSource, ctx);
  assert.equal(ctx.compactPickerLabel('route','alex@example.org'),'alex');
  assert.equal(ctx.compactPickerLabel('route','Office @ East'),'Office @ East');
  assert.equal(ctx.compactPickerLabel('model','project@v1.0'),'project@v1.0');
  assert.equal(ctx.compactPickerLabel('model','跟随默认设置'),'默认');
  assert.equal(ctx.compactPickerLabel('location','linux'),'linux');
});

test('composer keeps one submit action and distinguishes live input from queued delivery', () => {
  const { ctx } = fixture(true);
  const label = {}, send = {
    classList: { toggle(_, enabled) { send.icon = enabled; } },
    querySelector: () => label, setAttribute(key, value) { send[key] = value; },
  };
  ctx.$ = id => id === '#chat-send' ? send : null;
  ctx.syncChatDraftButtons = () => {};
  ctx.updateChatStopControl = () => {};
  vm.runInContext(html.slice(html.indexOf('function updateChatSendState('), html.indexOf('function registerChatInSidebar(')), ctx);
  ctx.updateChatSendState(ctx.chatView);
  assert.equal(send.icon, true);
  assert.equal(send['aria-label'], '插入消息');
  assert.match(send.title, /Ctrl\+Enter/);
  ctx.chatView.run.nativeAttached = true;
  ctx.updateChatSendState(ctx.chatView);
  assert.doesNotMatch(send.title, /Ctrl\+Enter/);
  ctx.chatView.engine = 'codex';
  ctx.updateChatSendState(ctx.chatView);
  assert.equal(send.icon, false);
  assert.equal(label.textContent, '排队');
  ctx.can=(engine,key,value)=>engine==='codex' && key==='steer' && value==='restart';
  ctx.chatView.run.nativeAttached=false;
  ctx.updateChatSendState(ctx.chatView);
  assert.equal(send.icon,false);
  assert.equal(label.textContent,'排队');
  assert.match(send['aria-label'],/排队/);
  assert.match(send.title,/Ctrl/);
  ctx.chatView.run = null;
  ctx.updateChatSendState(ctx.chatView);
  assert.equal(send.icon, true);
  assert.equal(send['aria-label'], '发送');
  assert.equal(label.textContent, '');
});

test('opening a conversation warms only model controls and slow proxy history never blocks selection', async () => {
  const { ctx } = fixture(false);
  const v = ctx.chatView = {engine:'codex',sessionId:'a',machineId:'node'};
  const calls = [], catalogs = [];
  Object.assign(ctx, { AbortSignal, paintChatModel(){}, loadChatModels:force=>catalogs.push(force),
    api:(_,url)=>new Promise(resolve=>calls.push({url,resolve})) });
  const warm = ctx.refreshChatModelState(v);
  assert.equal(calls.length,1);
  assert.match(calls[0].url,/view=control$/);
  v.settingsOpen = true;
  const open = ctx.refreshChatModelState(v,{fresh:true});
  assert.equal(calls.length,2);
  assert.match(calls[1].url,/view=request$/);
  calls[0].resolve({sessionId:'a',engine:'codex',mode:'panel'});
  await warm;
  assert.equal(ctx.chatModelMode(v),'panel');
  assert.deepEqual(catalogs,[false]);
  calls[1].resolve({sessionId:'a',engine:'codex',request:{model:'actual'}});
  await open;
  assert.equal(v.modelState.request.model,'actual');
  assert.equal(ctx.chatModelMode(v),'panel');
  const refresh = ctx.refreshChatModelState(v,{fresh:true,refreshCatalog:true});
  calls[3].resolve({sessionId:'a',engine:'codex',request:{model:'new'}});
  calls[2].resolve({sessionId:'a',engine:'codex',mode:'terminal'});
  await refresh;
  assert.equal(ctx.chatModelMode(v),'terminal');
  assert.equal(v.modelState.request.model,'new');
});

test('changing only effort is session scoped and relaunches an idle engine', async () => {
  const { ctx, calls } = fixture(false);
  const v = ctx.chatView;
  v.run.model = v.modelChoice;
  v.run.effort = v.effort = 'high';
  ctx.saveChatEffort(v, 'xhigh');
  assert.equal(ctx.chatEffortChoice(v), 'xhigh');
  assert.equal(ctx.chatEffortChoice({engine:'claude',sessionId:'other'}), '');
  assert.equal(ctx.chatEffortChoice({...v,engine:'deepseek'}), '');
  await ctx.sendChat();
  assert.deepEqual(calls, [['detach'], ['start']]);
  ctx.saveChatEffort(v, '');
  assert.equal(ctx.chatEffortChoice(v), '');
});

test('live effort is acknowledged before inserting the next message, with no detach', async () => {
  const {ctx,calls} = fixture(true);
  const v = ctx.chatView, run = v.run;
  Object.assign(run,{model:v.modelChoice,metaSeen:true,jobId:'job',effort:'high',inputChain:Promise.resolve()});
  ctx.paintChatModel = ctx.updateChatSendState = ()=>{};
  ctx.createChatTurn = ()=>({id:'message-id',label:{}});
  ctx.localStorage.removeItem = key => ctx.localStorage.setItem(key,null);
  ctx.api = async (method,url,input)=>{
    calls.push([url,input.jobId,input.effort || input.mode]);
    return {applied:true,jobId:input.jobId,effort:input.effort,messageId:input.messageId};
  };
  ctx.applyLiveEffort(v,'xhigh');
  await ctx.sendChat();
  await run.inputChain;
  assert.equal(v.run,run);
  assert.equal(run.effort,'xhigh');
  assert.deepEqual(calls,[['chat/existing-session/effort','job','xhigh'],['chat/existing-session/input','job','insert']]);
});

test('the route picker distinguishes credential origin from required forwarding',()=>{
  const accounts=[
    {id:'api',name:'API · Laptop',routeName:'API',enabled:true},
    {id:'bridge',name:'Local · Laptop',routeName:'Local',via:['Laptop'],enabled:true},
    {id:'native',name:'Native',harness:true,sourceLabels:['Desk','Laptop'],enabled:true}
  ];
  const ctx=vm.createContext({routeInfo:{accounts,mode:'manual',selected:'api'},chatView:{engine:'claude'},rt:zh=>zh,esc:s=>s,ROUTE_MODES:{manual:['手动']}});
  vm.runInContext(html.slice(html.indexOf('function routeGlobalLabel('),html.indexOf('function paintSessionActivity(')),ctx);
  const options=ctx.routeOptions('bridge');
  assert.doesNotMatch(options,/API · Laptop|📌/);
  assert.match(options,/Local · 经 Laptop/);
  assert.match(options,/Native · 经 Desk、Laptop/);
});
