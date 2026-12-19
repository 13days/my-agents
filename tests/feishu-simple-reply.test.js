const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createSimpleReply } = require('../feishu-simple-reply');
const attribution = [{ tag:'text', text:'来自 ' }, { tag:'a', text:'my-agents', href:require('../package.json').homepage }];
const tick = () => new Promise(resolve => setTimeout(resolve, 15));
function fixture() {
  const events = [], errors = []; let listener;
  const channel = {
    addReaction: async (id, emoji) => { events.push(['add', id, emoji]); return 'reaction_own'; },
    removeReaction: async (id, reaction) => { events.push(['remove', id, reaction]); },
    send: async (id, content, options) => { events.push(['send', id, content, options]); },
  };
  const reply = createSimpleReply({ channel, msg: { messageId: 'incoming', chatId: 'group', threadId: 'topic' }, messageId: 'task', onError: e => errors.push(e) });
  return { reply, channel, events, errors, attach: () => reply.attach(fn => { listener = fn; return () => {}; }), emit: (event, data = {}) => listener(event, { messageId: 'task', ...data }) };
}
test('simple mode reacts immediately, hides progress/tools and sends exactly one plain reply before removing its own reaction', async () => {
  const f = fixture(); await f.reply.start(); f.attach();
  assert.deepEqual(f.events, [['add', 'incoming', 'Typing']]);
  f.emit('text', { text: '你好' }); f.emit('tool', { name: 'Bash', input: { command: 'secret' } });
  assert.equal(f.events.length, 1);
  f.emit('text', { text: '，完成了' }); f.emit('done'); f.emit('end'); await tick();
  assert.equal(f.events.filter(x => x[0] === 'send').length, 1);
  assert.deepEqual(f.events[1], ['send', 'group', { post: { zh_cn: { title: '', content: [[{ tag: 'md', text: '你好，完成了' }], attribution] } } }, { replyTo: 'incoming', replyInThread: true }]);
  assert.deepEqual(f.events[2], ['remove', 'incoming', 'reaction_own']);
});
test('failure, stop, disconnect, interrupted steer and gateway shutdown all remove the thinking reaction', async () => {
  for (const event of ['error', 'stopped', 'end', 'interrupted', 'shutdown']) {
    const f = fixture(); await f.reply.start(); f.attach();
    if (event === 'shutdown') await f.reply.close();
    else { f.emit(event === 'interrupted' ? 'done' : event, { error: 'failed', interrupted: event === 'interrupted' }); await tick(); }
    assert.equal(f.events.at(-1)[0], 'remove', event);
    assert.equal(f.events.filter(x => x[0] === 'remove').length, 1, event);
    await f.reply.close(); assert.equal(f.events.filter(x => x[0] === 'remove').length, 1);
  }
});
test('reaction permission errors do not block replies and failed sends still remove the reaction', async () => {
  let f = fixture(); f.channel.addReaction = async () => { throw new Error('no reaction permission'); };
  await f.reply.start(); f.attach(); f.emit('text', { text: 'still answered' }); f.emit('done'); await tick();
  assert.equal(f.events[0][2].post.zh_cn.content[0][0].text, 'still answered'); assert.equal(f.errors.length, 1);
  f = fixture(); f.channel.send = async () => { throw new Error('send failed'); };
  await f.reply.start(); f.attach(); f.emit('done'); await tick(); assert.equal(f.events.at(-1)[0], 'remove'); assert.equal(f.errors.length, 1);
});
test('other turns do not finish this message, and long plain replies keep their original thread', async () => {
  const f = fixture(); await f.reply.start(); f.attach(); f.emit('done', { messageId: 'another_turn' }); await tick(); assert.equal(f.events.length, 1);
  f.emit('text', { text: '字'.repeat(7001) }); f.emit('done'); await tick();
  const sent = f.events.filter(x => x[0] === 'send'); assert.deepEqual(sent.map(x => x[2].post.zh_cn.content[0][0].text).join(''), '字'.repeat(7001));
  assert.ok(sent.slice(0,-1).every(x=>x[2].post.zh_cn.content.length===1));
  assert.deepEqual(sent.at(-1)[2].post.zh_cn.content.at(-1),attribution);
  assert(sent.every(x => x[3].replyTo === 'incoming' && x[3].replyInThread));
});
test('shutdown racing with reaction creation removes the late reaction too', async () => {
  const f = fixture(); let resolve;
  f.channel.addReaction = () => new Promise(done => { resolve = done; });
  const start = f.reply.start(); await f.reply.close(); resolve('late_reaction'); await start;
  assert.deepEqual(f.events, [['remove', 'incoming', 'late_reaction']]);
});

test('Markdown delivery replaces progress with the main result when provided', async () => {
  const f = fixture(); await f.reply.start(); f.attach();
  f.emit('text', {text:'Checking…'}); f.emit('done', {finalText:'Full final answer.'});
  await tick();
  assert.equal(f.events.find(e=>e[0]==='send')[2].post.zh_cn.content[0][0].text,'Full final answer.');
});

test('long multi-step tasks stream throttled milestone messages into the same thread and keep final reply clean', async () => {
  let clock = 1_000_000;
  const events = []; let listener;
  const channel = {
    addReaction: async (id, emoji) => { events.push(['add', id, emoji]); return 'r1'; },
    removeReaction: async (id, reaction) => { events.push(['remove', id, reaction]); },
    send: async (id, content, options) => { events.push(['send', id, content, options]); },
  };
  const reply = createSimpleReply({
    channel, msg: { messageId: 'incoming', chatId: 'group', threadId: 'topic' }, messageId: 'task',
    now: () => clock, milestoneDelayMs: 20000, milestoneIntervalMs: 30000, keyMilestoneIntervalMs: 8000,
  });
  await reply.start();
  reply.attach(fn => { listener = fn; return () => {}; });
  const emit = (event, data = {}) => listener(event, { messageId: 'task', ...data });

  // Early steps (<20s) stay buffered and separate sentences cleanly across tool boundaries.
  emit('text', { text: '已合入最新主分支，没有冲突。' });
  emit('tool', { name: 'Bash', input: {} });
  assert.equal(events.filter(x => x[0] === 'send').length, 0);

  // After 25s, a key milestone (build version) flushes as its own thread message while Typing stays on.
  clock += 25000;
  emit('text', { text: 'test 版本 1.0.3.2670 已构建成功。' });
  emit('tool', { name: 'Bash', input: {} });
  await tick();
  let sent = events.filter(x => x[0] === 'send');
  assert.equal(sent.length, 1);
  assert.equal(sent[0][2].post.zh_cn.content[0][0].text, '已合入最新主分支，没有冲突。\n\ntest 版本 1.0.3.2670 已构建成功。');
  assert.equal(events.some(x => x[0] === 'remove'), false);

  // Another key milestone 10s later (CI passed) flushes separately.
  clock += 10000;
  emit('text', { text: 'CI 25 项检查零失败，开始发布 ppe_tag_wcp。' });
  emit('tool', { name: 'Bash', input: {} });
  await tick();
  sent = events.filter(x => x[0] === 'send');
  assert.equal(sent.length, 2);
  assert.equal(sent[1][2].post.zh_cn.content[0][0].text, 'CI 25 项检查零失败，开始发布 ppe_tag_wcp。');

  // Final conclusion sends only the new conclusion with attribution, then removes Typing reaction.
  clock += 15000;
  emit('text', { text: '已发布到 ppe_tag_wcp，MR #13709 已更新。' });
  emit('done');
  await tick();
  sent = events.filter(x => x[0] === 'send');
  assert.equal(sent.length, 3);
  assert.equal(sent[2][2].post.zh_cn.content[0][0].text, '已发布到 ppe_tag_wcp，MR #13709 已更新。');
  assert.deepEqual(sent[2][2].post.zh_cn.content.at(-1), attribution);
  assert.equal(events.at(-1)[0], 'remove');
});

test('a turn that already replied through the send endpoint does not add a redundant completion message', async () => {
  const sent = [];
  const channel = { addReaction: async () => 'r1', removeReaction: async () => {}, send: async (...args) => { sent.push(args); return { messageId: 'om' + sent.length }; } };
  let listener;
  const { createSimpleReply } = require('../feishu-simple-reply');
  const reply = createSimpleReply({ channel, msg: { chatId: 'oc', chatType: 'group', messageId: 'incoming' }, messageId: 'm1', delivered: () => true });
  await reply.start(); reply.attach(fn => { listener = fn; return () => {}; });
  listener('done', { messageId: 'm1' });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(sent.length, 0);
  assert.equal(reply.closed, true);
});

test('simple Feishu reply never replaces partial text with a blank or unconfirmed answer',async()=>{
  for (const extra of [{finalText:'  '},{terminalTakeover:true},{terminalInterrupted:true},{delivery:'unknown'},{error:'failed'}]) {
    const f=fixture();await f.reply.start();f.attach();
    f.emit('text',{text:'progress'});
    f.emit('done',{finalText:'invalid',...extra});
    await tick();
    const sent=f.events.filter(e=>e[0]==='send');
    assert.equal(sent.length,1);
    assert.doesNotMatch(JSON.stringify(sent),/invalid/);
    if(extra.finalText) assert.match(JSON.stringify(sent),/progress/);
  }
});

test('a lost receipt asks to verify the original task without instructing the user to resend',async()=>{
  for (const event of ['error','done','end']) {
    const f=fixture();await f.reply.start();f.attach();
    f.emit(event,{delivery:'unknown',error:'timeout'});
    await tick();
    const sent=f.events.filter(e=>e[0]==='send');
    assert.equal(sent.length,1);
    assert.match(JSON.stringify(sent),/核对/);
    assert.doesNotMatch(JSON.stringify(sent),/重新发送|未能完成|已完成/);
  }
});
