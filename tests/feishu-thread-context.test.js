const test = require('node:test');
const assert = require('node:assert/strict');
const { createThreadContext, messageText } = require('../core/feishu-thread-context');

const item = (id, t, text, extra = {}) => ({ message_id: id, create_time: String(t), msg_type: 'text', body: { content: JSON.stringify({ text }) }, sender: { id: 'ou_a', sender_type: 'user' }, ...extra });

test('topic messages are read once, later mentions only add new messages, and the current message is excluded', async () => {
  let rows = [
    item('m1', 1000, '@_user_1 同项目同事能改别人 memory 吗', { mentions: [{ key: '@_user_1', id: 'ou_b', name: '李巍' }] }),
    item('m2', 2000, '确认可以，需要修', { sender: { id: 'ou_b', sender_type: 'user' } }),
    item('m3', 3000, '读一下上面的消息'),
  ];
  const calls = [];
  const client = { im: { v1: { message: { list: async req => { calls.push(req.params); return { data: { items: [...rows].reverse(), has_more: false } }; } } } } };
  const ctx = createThreadContext({ client: () => client, appId: () => 'cli_x', nameOf: id => id === 'ou_a' ? '吴楚鹏' : '' });
  const first = await ctx.read({ chatType: 'group', chatId: 'oc_1', messageId: 'm3' }, { threadId: 'omt_1' });
  assert.equal(calls[0].container_id_type, 'thread');
  assert.match(first.text, /吴楚鹏：@李巍 同项目同事能改别人 memory 吗/);
  assert.match(first.text, /李巍：确认可以，需要修/);
  assert.doesNotMatch(first.text, /读一下上面的消息/);
  assert.equal(first.latest, 2000);

  rows.push(item('m4', 4000, '机器人的回复', { sender: { id: 'cli_x', sender_type: 'app' } }), item('m5', 5000, '再看看'));
  const next = await ctx.read({ chatType: 'group', chatId: 'oc_1', messageId: 'm5' }, { threadId: 'omt_1', since: first.latest });
  assert.doesNotMatch(next.text, /同项目同事/);
  assert.match(next.text, /本机器人（机器人）：机器人的回复/);
  assert.match(next.text, /更早的消息已在此前轮次提供/);

  const none = await ctx.read({ chatType: 'group', chatId: 'oc_1', messageId: 'm5' }, { threadId: 'omt_1', since: 4000 });
  assert.equal(none.text, '');
  const p2p = await ctx.read({ chatType: 'p2p', chatId: 'oc_2', messageId: 'x' });
  assert.equal(p2p.text, '');
});

test('rich text and cards are flattened, oversized history keeps the newest messages within budget', async () => {
  assert.equal(messageText({ msg_type: 'post', body: { content: JSON.stringify({ title: '标题', content: [[{ tag: 'text', text: '正文' }, { tag: 'at', user_name: '思薇' }]] }) } }), '标题 正文 @思薇');
  assert.equal(messageText({ msg_type: 'system', body: { content: '{}' } }), '');
  const rows = Array.from({ length: 30 }, (_, i) => item('m' + i, i + 1, 'x'.repeat(500) + i));
  const client = { im: { v1: { message: { list: async () => ({ data: { items: [...rows].reverse() } }) } } } };
  const out = await createThreadContext({ client: () => client, maxChars: 3000 }).read({ chatType: 'group', chatId: 'oc', messageId: 'z' }, { threadId: 't' });
  assert.match(out.text, /x29/);
  assert.doesNotMatch(out.text, /x0\n/);
  assert.match(out.text, /因长度省略/);
});

test('thread context extracts imageRefs from prior image and post messages in order', async () => {
  const rows = [
    { message_id: 'm1', create_time: '100', msg_type: 'image', sender: { id: 'ou_1', sender_type: 'user' }, body: { content: JSON.stringify({ image_key: 'img_v3_aaa' }) } },
    { message_id: 'm2', create_time: '200', msg_type: 'post', sender: { id: 'ou_1', sender_type: 'user' }, body: { content: JSON.stringify({ content: [[{ tag: 'text', text: '看图' }, { tag: 'img', image_key: 'img_v3_bbb' }]] }) } },
  ];
  const client = { im: { v1: { message: { list: async () => ({ data: { items: [...rows].reverse() } }) } } } };
  const out = await createThreadContext({ client: () => client }).read({ chatType: 'group', chatId: 'oc', messageId: 'm3' });
  assert.deepEqual(out.imageRefs, [
    { messageId: 'm1', fileKey: 'img_v3_aaa' },
    { messageId: 'm2', fileKey: 'img_v3_bbb' },
  ]);
  assert.match(out.text, /\[图片（已随本轮消息附带，请直接查看）\]/);
  assert.match(out.text, /已作为本轮图片附件传入/);
});

