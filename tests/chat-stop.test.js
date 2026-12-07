const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const source = html.slice(html.indexOf('function pendingChatTurn('), html.indexOf('async function sendChat('));

function fixture(accepted = true) {
  const button = {}, observed = { dataset: {} }, turn = { id: 'message-two' }, calls = [], notices = [];
  const run = { metaSeen: true, jobId: 'job-web', abort: new AbortController(), finished: Promise.resolve(),
    turns: new Map([['message-one', { id: 'message-one', finished: true }], [turn.id, turn]]),
    markStopped() { this.stopped = true; } };
  const chatView = { sessionId: 'session-web', run };
  const ctx = vm.createContext({ chatView, state: { items: [] }, $: id => id === '#chat-observed' ? observed : button, rt: zh => zh, routeOf: () => null, ConversationState: require('../conversation-state'),
    api: async (...args) => { calls.push(args); return { stopped: accepted }; },
    toast: text => notices.push(text), updateChatSendState() {} });
  vm.runInContext(source, ctx);
  return { ctx, chatView, run, calls, notices, button, observed };
}

test('an observer sees the current turn waiting, making progress, and ending independently of stop controls', () => {
  const { ctx, chatView, observed } = fixture();
  chatView.run = null;
  const row = { key: chatView.sessionId, running: true };
  ctx.state.items = [row];
  const label = () => { ctx.updateChatStopControl(chatView); return observed.hidden ? null : observed.textContent; };
  assert.equal(label(), '运行中');
  row.upstreamWait = { messageId: 'turn', httpStatus: 502 };
  assert.equal(label(), '等待模型响应 · HTTP 502');
  chatView.lastEndedMessageId = 'turn';
  assert.equal(label(), null);
  row.upstreamWait = { messageId: 'next' };
  assert.equal(label(), '等待模型响应');
  delete row.upstreamWait;
  assert.equal(label(), '运行中');
  row.running = false;
  ctx.routeOf = () => ({ running: false, lastStatus: 502 });
  assert.equal(label(), null);
  row.running = true;
  chatView.sessionId = 'another-session';
  assert.equal(label(), null);
});

test('the composer shows the appropriate action for a managed turn, a terminal attachment, and an observed request', () => {
  const { ctx, chatView, button, run } = fixture();
  assert.match(html, /class="chat-compose-footer">[^\n]*id="chat-stop"[^\n]*id="chat-send"/);
  const label = () => { ctx.updateChatStopControl(chatView); return button.hidden ? null : button.textContent; };
  assert.equal(label(), '停止任务');
  run.nativeAttached = true; assert.equal(label(), '停止选项');
  chatView.run = null; assert.equal(label(), null);
  ctx.routeOf = () => ({ running: true }); assert.equal(label(), '查看停止方式');
  ctx.routeOf = () => null;
  ctx.state.items = [{ key: 'a-different-session', running: true }]; assert.equal(label(), null);
  ctx.state.items[0].key = chatView.sessionId; assert.equal(label(), '查看停止方式');
});

test('click sends the active message id once and reports a stop only on acknowledgement', async () => {
  for (const accepted of [true, false]) {
    const { ctx, chatView, run, calls, notices } = fixture(accepted);
    await Promise.all([ctx.openChatStop(chatView), ctx.openChatStop(chatView)]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][1], 'chat/session-web/stop');
    assert.equal(calls[0][2].messageId, 'message-two');
    assert.equal(calls[0][2].jobId, run.jobId);
    assert.equal(calls[0][2].nativeAttached, false);
    assert.equal(!!run.stopped, accepted);
    assert.equal(notices.length, accepted ? 0 : 1);
  }
});
