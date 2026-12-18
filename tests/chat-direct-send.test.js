const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const html = readFileSync(require.resolve('../index.html'), 'utf8');
const image = { mimeType: 'image/png', data: 'YWJj' };
async function send(ready, fail) {
  const errors = [], calls = [], input = { value: 'hello' };
  const run = { turns: new Map(), ready, inputChain: Promise.resolve(), model: '' };
  const view = { sessionId: 'existing', attachments: [image], run };
  const context = { chatView: view, $: () => input, chatModelMode: () => 'terminal', rt:zh=>zh,
    supportsLiveInput: () => false, registerChatInSidebar() {}, paintChatAttachments() {},
    syncChatDraftButtons() {}, updateChatSendState() {}, createChatTurn: () => ({ id: 'm', finish(message) { errors.push(message); } }),
    api: async (...args) => { calls.push(args); if (fail) throw Object.assign(Error('network'), {status:503, delivery:'not_sent'}); return {messageId:args[2].messageId}; } };
  await vm.runInNewContext(html.slice(html.indexOf('async function sendChat('), html.indexOf('async function streamChat(')) + '\nsendChat()', context);
  await run.inputChain;
  return { errors, calls, input };
}

test('send submits text and attachments once, without a manual queue or receipt list', async () => {
  assert.doesNotMatch(html, /chat-outbox|ChatOutbox|\.outbox\b/);
  const ok = await send(Promise.resolve());
  assert.equal(ok.calls.length, 1);
  const [method, path, body] = ok.calls[0];
  assert.equal(method, 'POST');
  assert.equal(path, 'chat/existing/input');
  assert.equal(body.prompt, 'hello');
  assert.deepEqual(body.images, [image]);
  assert.equal(ok.input.value, '');
});

test('failed sends report the error on the turn without replaying the request', async () => {
  const early = await send(Promise.reject(Error('not ready')));
  assert.equal(early.calls.length, 0);
  assert.match(early.errors[0], /not ready/);
  const late = await send(Promise.resolve(), true);
  assert.equal(late.calls.length, 1);
  assert.match(late.errors[0], /network/);
});
