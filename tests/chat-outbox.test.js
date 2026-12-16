const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { store, settle } = require('../chat-outbox');
const html = readFileSync(require.resolve('../index.html'), 'utf8');
const image = { mimeType: 'image/png', data: 'YWJj' };
function storage() {
  const rows = new Map();
  return { rows, get length() { return rows.size; }, key: i => [...rows.keys()][i],
    getItem: key => rows.get(key), removeItem: key => rows.delete(key), setItem: (key, value) => rows.set(key, value) };
}

test('session drafts survive reload with selection, attachments and legacy drafts, never bleed between chats', () => {
  const s = storage(); let time = Date.now();
  const reload = () => store(() => s, () => time);
  const a = reload().read('a');
  Object.assign(a.draft, { text: 'hello', start: 1, end: 4, direction: 'backward', images: [image] });
  a.queue.push({ text: 'next', images: [] });
  reload().save('a', a);
  assert.deepEqual(reload().read('a'), a);
  assert.equal(reload().read('b').draft.text, '');
  time += 86400000;
  assert.equal(reload().read('a').draft.text, '');
  assert.equal(s.length, 0);
});

test('bounded storage, malformed entries and quota fallback cannot resurrect old text', () => {
  const s = storage(); let time = Date.now();
  const cache = store(() => s, () => ++time);
  const a = cache.read('a'); a.draft.text = 'old';
  for (let n = 0; n < 35; n++) cache.save(String(n), a);
  assert.equal(s.length, 30); assert.equal(cache.read('0').draft.text, '');
  cache.save('a', a); a.draft.text = 'large';
  s.setItem = () => { throw Error('quota'); };
  assert.equal(cache.save('a', a), false);
  assert.equal(cache.read('a').draft.text, 'large');
  assert.equal(store(() => s).read('a').draft.text, '');
  s.rows.set(s.key(0), 'bad'); assert.doesNotThrow(() => store(() => s));
  cache.remove('a'); assert.equal(cache.read('a').draft.text, '');
});

test('composer offers no local staging controls and restores old drafts without sending', () => {
  const source = readFileSync(require.resolve('../chat-outbox'), 'utf8');
  const sessionStorage = storage(), cache = store(() => sessionStorage);
  const older = cache.read('chat');
  older.queue.push({text:'old draft', images:[image], start:0, end:0, direction:'none'});
  cache.save('chat', older);
  const buttons = [], input = { addEventListener(){}, setSelectionRange(){}, focus(){} };
  const form = { isConnected:true, querySelector: key => key === '#chat-prompt' ? input : { before(){} } };
  const chatView = { sessionId:'chat' };
  const document = { getElementById: () => form, createElement(tag) {
    const el = { append(){}, replaceChildren(){}, setAttribute(){} };
    if (tag === 'button') buttons.push(el);
    return el;
  } };
  const ctx = { document, chatView, sessionStorage, can:()=>true, rt:zh=>zh,
    paintChatAttachments(){}, syncChatDraftButtons(){} };
  vm.runInNewContext(source, ctx);
  ctx.ChatOutbox.mount(chatView);
  assert.deepEqual(buttons.map(b => b.textContent), ['恢复到输入框','删除']);
  buttons[0].onclick();
  assert.equal(input.value, 'old draft');
  assert.equal(chatView.attachments[0].data, image.data);
  assert.equal(cache.read('chat').queue.length, 0);
  assert.equal(cache.read('chat').draft.text, 'old draft');
});

test('reload converts pending receipts to non-actionable unknown and never retains pending images', () => {
  const s = storage(), cache = store(() => s), a = cache.read('a');
  a.pending.push({ text: 'sending', id: 'x', images: [image] }); cache.save('a', a);
  const b = cache.read('a'); assert.equal(b.pending[0].state, 'unknown');
  assert.equal(b.queue.length, 0); assert.deepEqual(b.pending[0].images, []);
  settle(b, 'x', 'accepted'); assert.equal(b.pending.length, 0);
});

async function send(ready, fail) {
  const data = { queue: [], pending: [] }, calls = [];
  const run = { turns: new Map(), ready, inputChain: Promise.resolve(), model: '' };
  const view = { sessionId: 'existing', attachments: [image], run, outbox: {
    begin() { data.pending.push({ id: 'm', text: 'hello', images: [image] }); },
    settle(id, result) { settle(data, id, result); }
  } };
  const context = { chatView: view, $: () => ({ value: 'hello' }), chatModelMode: () => 'terminal',
    supportsLiveInput: () => false, registerChatInSidebar() {}, paintChatAttachments() {},
    syncChatDraftButtons() {}, updateChatSendState() {}, createChatTurn: () => ({ id: 'm', finish() {} }),
    api: async (...args) => { calls.push(args); if (fail) throw Error('network'); return {}; } };
  await vm.runInNewContext(html.slice(html.indexOf('async function sendChat('), html.indexOf('async function streamChat(')) + '\nsendChat()', context);
  await run.inputChain;
  return { data, calls };
}

test('sendChat permits manual retry only when the input chain failed before POST', async () => {
  const early = await send(Promise.reject(Error('not ready')));
  assert.equal(early.calls.length, 0); assert.equal(early.data.queue[0].state, 'unsent');
  assert.deepEqual(early.data.queue[0].images, [image]);
  const late = await send(Promise.resolve(), true);
  assert.equal(late.calls.length, 1); assert.equal(late.data.queue.length, 0);
  assert.equal(late.data.pending[0].state, 'unknown');
  const ok = await send(Promise.resolve());
  assert.equal(ok.calls.length, 1); assert.equal(ok.data.pending.length + ok.data.queue.length, 0);
});
