const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const html = fs.readFileSync(require('node:path').join(__dirname, '..', 'index.html'), 'utf8');
const modelSource = html.slice(html.indexOf('function modelPreference('), html.indexOf('function chatModelOptions('));
const sendSource = html.slice(html.indexOf('async function sendChat('), html.indexOf('async function streamChat('));

function fixture(active) {
  const prompt = { value: 'Keep my message' }, model = { value: 'new-model' };
  const calls = [];
  const stored = new Map([['panel-chat-model-claude', 'new-model']]);
  const ctx = vm.createContext({
    can: (engine, capability) => engine === 'claude' && capability === 'liveInput',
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
  assert.equal(ctx.chatPageCache.has('__draft__'), false);
});

test('Enter inserts a Claude follow-up, Ctrl+Enter steers and an attached native conversation keeps its queue', async () => {
  const { ctx, prompt } = fixture(true);
  const modes = [], controls = { '#chat-prompt': prompt, '#chat-form': {}, '#chat-steer': {} };
  const run = ctx.chatView.run;
  run.inputChain = Promise.resolve(); run.model = 'new-model';
  ctx.$ = selector => controls[selector] || { value: 'new-model' };
  ctx.createChatTurn = () => ({ id: prompt.value, label: {} });
  ctx.updateChatSendState = () => {};
  ctx.api = async (method, url, input) => modes.push([input.prompt, input.mode]);
  controls['#chat-form'].requestSubmit = () => controls['#chat-form'].onsubmit({ preventDefault() {} });
  const handlers = html.slice(html.indexOf("  $('#chat-prompt').onkeydown"), html.indexOf("  v.attachments ||= [];"));
  vm.runInContext(handlers, ctx);
  assert.ok(html.includes('type="button" id="chat-steer"'));
  prompt.onkeydown({ key: 'Enter', preventDefault() {} });
  await run.inputChain;
  prompt.value = 'change direction';
  await controls['#chat-steer'].onclick(); await run.inputChain;
  prompt.value = 'right now';
  prompt.onkeydown({ key: 'Enter', ctrlKey: true, preventDefault() {} });
  await run.inputChain;
  run.nativeAttached = true; run.metaSeen = true; run.model = '';
  prompt.value = 'original terminal';
  prompt.onkeydown({ key: 'Enter', preventDefault() {} });
  await run.inputChain;
  assert.deepEqual(modes, [['Keep my message', 'insert'], ['change direction', 'steer'], ['right now', 'steer'], ['original terminal', 'queue']]);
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
