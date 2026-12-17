const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { Readable } = require('node:stream');
const { WebSocketServer } = require('ws');
const { buildInfo } = require('../core/build-info');
const { createIMProcess } = require('../channels/im-process');

// Child-only test entry. Use the installed SDK (including token acquisition,
// normalized events, disconnect and the generated API methods) and the real
// WeCom socket. Replace only the network addresses/HTTP responses with fixtures.
if (process.argv[2] === 'fixture') {
  const url = process.argv[3];
  const wecom = require('../channels/wecom-socket'), connect = wecom.connectWecom;
  wecom.connectWecom = opts => connect({ ...opts, url: url + '/wecom' });
  const sdk = require('@larksuiteoapi/node-sdk');
  const create = sdk.createLarkChannel, bots = new Map();
  sdk.createLarkChannel = opts => {
    const channel = create(opts);
    bots.set(opts.appId, channel);
    return channel;
  };
  process.on('message', async m => {
    if (m.type !== 'fixture') return;
    const bot = bots.get(m.appId);
    const handler = bot.dispatcher.handles.get(m.event);
    await handler(m.data);
  });
  sdk.defaultHttpInstance.request = async ({ url: target, method, params, data, headers, responseType, $return_headers }) => {
    const { origin, pathname } = new URL(target);
    if (pathname.endsWith('/tenant_access_token/internal')) return { tenant_access_token: data.app_id, expire: 3600 };
    if (pathname.endsWith('/ws/endpoint') && data.AppID === 'cli_0000000000000002') return { code: 403, data: {}, msg: 'fixture-secret' };
    if (pathname.endsWith('/ws/endpoint')) return { code: 0, data: {
      URL: `${url}/${data.AppID}?device_id=1&service_id=42`,
      ClientConfig: { PingInterval: 60, ReconnectCount: -1, ReconnectInterval: 1, ReconnectNonce: 0 },
    } };
    const bot = headers.Authorization?.split(' ')[1];
    if (pathname.endsWith('/bot/v3/info') && bot === 'cli_0000000000000001') throw Error('fixture-secret');
    if (pathname.endsWith('/bot/v3/info')) return { bot: { open_id: 'ou_' + bot, app_name: bot } };
    process.send({ type: 'api', pathname, method, params, data, origin, bot });
    if (pathname.includes('/resources/')) {
      assert.equal(responseType, 'stream'); assert.equal($return_headers, true);
      const parts = pathname.endsWith('large') ? [Buffer.alloc(5 * 1024 * 1024), Buffer.alloc(1)] : [Buffer.from([0x89, 0x50]), Buffer.from([0x4e, 0x47])];
      return { headers: {}, data: Readable.from(parts) };
    }
    if (pathname.includes('/reactions')) return { code: 0, data: { reaction_id: 'reaction_1' } };
    if (pathname.endsWith('/members')) return { code: 0, data: { items: [{ member_id: 'ou_member', name: 'Name' }] } };
    if (pathname.includes('/contact/')) return { code: 0, data: { user: { name: 'Name' } } };
    if (pathname.includes('/chats/')) return { code: 0, data: { user_count: '1', name: 'Chat' } };
    if (data?.receive_id === 'ou_hang') return new Promise(() => {});
    if (data?.receive_id === 'ou_error') throw Error('fixture-secret Bearer fake_access_token');
    if (method === 'GET') return { code: 0, data: { items: [{ message_id: 'om_1', body: { content: '{}' } }] } };
    return { code: 0, data: { message_id: 'om_reply' } };
  };
  require('../channels/im-worker');
} else {
  const { test } = require('node:test');
  const primary = 'cli_0123456789abcdef', extra = 'cli_9876543210abcdef';
  async function until(fn, timeout = 6000) {
    const end = Date.now() + timeout;
    while (Date.now() < end) { const result = fn(); if (result) return result; await delay(10); }
    assert.fail('condition timed out: ' + fn);
  }
  async function fixture(t, options = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'im-worker-'));
    const sockets = new Map(), frames = [], api = [], children = [], controls = [];
    let duplicate = false;
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await once(server, 'listening');
    server.on('connection', (socket, req) => {
      const name = req.url.slice(1).split('?')[0];
      if (sockets.has(name)) duplicate = true;
      sockets.set(name, socket);
      socket.on('close', () => { if (sockets.get(name) === socket) sockets.delete(name); });
      if (name !== 'wecom') return;
      socket.on('message', bytes => {
        const frame = JSON.parse(bytes);
        frames.push(frame);
        if (frame.body?.markdown?.content === 'hang') return;
        const reject = frame.cmd === 'aibot_respond_msg' && frame.headers.req_id === 'reject' && frame.body.stream.finish;
        socket.send(JSON.stringify({ headers: frame.headers, errcode: reject ? 40099 : 0 }));
      });
    });
    const url = `ws://127.0.0.1:${server.address().port}`;
    const permissions = { feishu: true, wecom: true };
    function forkWorker(file, args, opts) {
      assert.equal(file, require.resolve('../channels/im-worker'));
      assert.deepEqual(args, []); assert.deepEqual(opts.execArgv, []);
      assert.ok(!('NODE_OPTIONS' in opts.env || 'MY_AGENTS_HOME' in opts.env || 'ANTHROPIC_API_KEY' in opts.env));
      const child = fork(__filename, ['fixture', url], { ...opts, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
      children.push(child);
      child.on('message', msg => { if (msg.type === 'api') api.push(msg); });
      const send = child.send.bind(child);
      child.send = (msg, cb) => {
        controls.push(msg.type);
        if (options.dropGrants && msg.type === 'pulse') return send({ ...msg, grants: [] }, cb);
        if (options.dropClose && msg.type === 'close') return true;
        return send(msg, cb);
      };
      return child;
    }
    const canReceive = c => permissions[c];
    const imProcess = createIMProcess({ canReceive, leaseRemainingMs: options.leaseRemainingMs || (() => Infinity), forkWorker });
    t.after(async () => {
      await imProcess.stop();
      for (const socket of server.clients) socket.terminate();
      await new Promise(resolve => server.close(resolve));
      fs.rmSync(dir, { recursive: true, force: true });
    });
    return { dir, imProcess, permissions, sockets, frames, children, api, controls, duplicate: () => duplicate,
      channel: (appId = primary) => imProcess.channelFactory({ appId, appSecret: 'fixture-secret', domain: 'https://open.larksuite.com' }),
      event(appId, event, data) { children.at(-1).send({ type: 'fixture', appId, event, data }); },
      wx(id, text, enter = false) {
        sockets.get('wecom').send(JSON.stringify({ cmd: enter ? 'aibot_event_callback' : 'aibot_msg_callback', headers: { req_id: id },
          body: { aibotid: 'bot', chattype: 'single', msgid: id, from: { userid: 'owner' }, msgtype: 'text', text: { content: text }, event: { eventtype: 'enter_chat' } } }));
      },
    };
  }
  const rawMessage = (id, text) => ({ sender: { sender_id: { open_id: 'ou_owner' }, sender_type: 'user' },
    message: { chat_id: 'oc_private', chat_type: 'p2p', message_id: id, message_type: 'text', content: JSON.stringify({ text }), create_time: String(Date.now()) } });

  test('lazy worker, real Lark SDK on two bots, callback shapes, raw card APIs, bounded streams and safe errors', async t => {
    const f = await fixture(t), im = f.imProcess;
    assert.equal(im.processStatus().state, 'idle');
    await im.restart(); assert.equal(im.processStatus().pid, null);
    f.permissions.feishu = false;
    await assert.rejects(f.channel().connect()); assert.equal(f.children.length, 0);
    f.permissions.feishu = true;
    const bot = f.channel(), other = f.channel(extra), messages = [], clicks = [];
    bot.on('message', e => messages.push(e)); other.on('cardAction', e => clicks.push(e));
    await Promise.all([bot.connect(), other.connect()]);
    const status = im.processStatus();
    assert.equal(status.pid, f.children[0].pid); assert.notEqual(status.pid, process.pid);
    assert.equal(status.build.protocolVersion, buildInfo.protocolVersion); assert.equal(status.build.gitCommit, buildInfo.gitCommit);
    assert.ok(status.ready); assert.equal(status.channels, 2); assert.equal(f.children.length, 1);
    assert.equal(bot.botIdentity.name, primary); assert.equal(other.botIdentity.name, extra);
    assert.equal(bot.getConnectionStatus().state, 'connected');
    await assert.rejects(f.channel().connect()); assert.equal(im.processStatus().channels, 2);
    f.event(primary, 'im.message.receive_v1', { ...rawMessage('om_one', 'hello'), token: 'verification-secret' });
    f.event(extra, 'card.action.trigger', { token: 'verification-secret', operator: { open_id: 'ou_owner' }, context: { open_message_id: 'om_two', open_chat_id: 'oc_group' },
      action: { tag: 'button', value: { action: 'new_submit' }, form_value: { prompt: 'card' } } });
    await until(() => messages.length && clicks.length);
    assert.doesNotMatch(JSON.stringify([messages, clicks]), /verification-secret/);
    assert.equal(messages[0].content, 'hello'); assert.equal(messages[0].raw.sender.sender_type, 'user');
    assert.equal(clicks[0].operator.openId, 'ou_owner'); assert.equal(clicks[0].raw.action.form_value.prompt, 'card');
    assert.equal((await bot.normalize(rawMessage('om_list', 'from-gap'))).content, 'from-gap');
    assert.equal((await bot.send('oc_chat', { post: { zh_cn: { title: '', content: [] } } }, { replyTo: 'om_one', replyInThread: true })).messageId, 'om_reply');
    assert.ok(f.api.some(item => item.pathname.endsWith('/om_one/reply') && item.data.reply_in_thread && item.origin === 'https://open.larksuite.com'));
    assert.equal((await bot.getChatInfo('oc_chat')).memberCount, '1');
    await bot.removeReaction('om_one', await bot.addReaction('om_one', 'Typing'));
    await bot.updateCard('om_one', { schema: '2.0' });
    const { message, messageResource, chatMembers } = other.rawClient.im.v1;
    const path = { message_id: 'om_card' };
    assert.equal((await message.patch({ path, data: { content: '{}' } })).code, 0);
    assert.equal((await message.get({ path, params: { card_msg_content_type: 'user_card_content' } })).data.items[0].message_id, 'om_1');
    assert.equal((await message.list({ params: { container_id_type: 'chat', container_id: 'oc_group' } })).code, 0);
    assert.equal((await message.reply({ path, data: { content: '{}', uuid: 'dedup', reply_in_thread: true } })).data.message_id, 'om_reply');
    assert.ok(f.api.some(item => item.bot === extra && item.data?.uuid === 'dedup' && item.data.msg_type === 'interactive'));
    assert.equal((await chatMembers.get({ path: { chat_id: 'oc_group' } })).data.items[0].name, 'Name');
    assert.equal((await bot.rawClient.contact.v3.user.get({ path: { user_id: 'ou_owner' } })).data.user.name, 'Name');
    const image = file_key => messageResource.get({ path: { ...path, file_key }, params: { type: 'image' } });
    const file = await image('img_1'); assert.deepEqual(await file.getReadableStream().toArray(), [Buffer.from([0x89, 0x50, 0x4e, 0x47])]);
    await assert.rejects(image('large'), /5 MB/);
    await assert.rejects(bot.send('ou_error', { text: 'once' }), e => !/fixture-secret|fake_access_token/.test(e.stack));
    assert.equal(f.api.filter(item => item.data?.receive_id === 'ou_error').length, 1);
    assert.equal(JSON.stringify(status).includes('fixture-secret'), false);
    const count = f.api.length;
    await assert.rejects(bot.send('oc_chat', { file: { path: '/etc/passwd' } }));
    await assert.rejects(message.get({ path: { message_id: '../../other' } }));
    assert.equal(f.api.length, count);
    await bot.disconnect(); await until(() => !f.sockets.has(primary)); assert.ok(f.sockets.has(extra));
    await other.disconnect(); assert.equal(im.processStatus().pid, null);
    await assert.rejects(bot.connect()); assert.equal(im.processStatus().channels, 0);
  });

  test('failed bot identity and WS handshakes do not disturb the primary or retry pending sends', async t => {
    const f = await fixture(t), im = f.imProcess, bot = f.channel();
    await bot.connect();
    const pid = im.processStatus().pid;
    for (const id of ['cli_0000000000000001', 'cli_0000000000000002']) {
      await assert.rejects(f.channel(id).connect(), e => !e.stack.includes('fixture-secret'));
      assert.equal(im.processStatus().channels, 1); assert.equal(im.processStatus().pid, pid);
    }
    const lost = assert.rejects(bot.send('ou_hang', { text: 'once' }), { delivery: 'unknown' });
    await until(() => f.api.some(request => request.data?.receive_id === 'ou_hang'));
    await Promise.all([im.restart(), lost]);
    assert.equal((await bot.send('ou_owner', { text: 'new' })).messageId, 'om_reply');
    assert.equal(f.api.filter(request => request.data?.receive_id === 'ou_hang').length, 1);
    assert.equal(f.duplicate(), false);
  });

  test('WeCom gateway retains business state locally; restart fences callbacks, waits for exit and never resends', async t => {
    const f = await fixture(t), im = f.imProcess, turns = [], watches = [];
    const wecom = require('../channels/wecom').createWecom({ dir: f.dir, imProcess: im, canStart: () => f.permissions.wecom,
      panel: { submit: async input => { turns.push(input); return { sessionId: 'session' }; }, watch(id, fn) { watches.push(fn); return () => {}; } } });
    await wecom.configure({ enabled: true, botId: 'bot', secret: 'fixture-secret' });
    await until(() => wecom.status().phase === 'connected');
    f.wx('hello', '', true); await until(() => f.frames.some(frame => frame.cmd === 'aibot_respond_welcome_msg'));
    f.wx('reject', 'work'); await until(() => watches.length);
    watches[0]('text', { messageId: turns[0].messageId, text: 'answer' }); watches[0]('done', { messageId: turns[0].messageId });
    await until(() => f.frames.some(frame => frame.cmd === 'aibot_send_msg' && frame.body.markdown.content === 'answer'));
    f.wx('live', 'in flight'); await until(() => watches.length === 2);
    const before = im.processStatus();
    const lost = assert.rejects(wecom.notifyOwner('hang'), error => error.delivery === 'unknown' && !Number.isInteger(error.code));
    await until(() => f.frames.some(frame => frame.body.markdown?.content === 'hang'));
    await Promise.all([im.restart(), im.restart(), lost]);
    assert.notEqual(im.processStatus().pid, before.pid); assert.equal(im.processStatus().generation, before.generation + 1);
    assert.ok(f.children[0].signalCode || f.children[0].exitCode !== null);
    await until(() => wecom.status().phase === 'connected');
    watches[1]('done', { messageId: turns[1].messageId });
    f.wx('live', 'in flight'); f.wx('next', '/whoami');
    await until(() => f.frames.some(frame => frame.headers.req_id === 'next'));
    assert.equal(f.frames.filter(frame => frame.headers.req_id === 'live').length, 1);
    assert.equal(f.frames.filter(frame => frame.body.markdown?.content === 'hang').length, 1);
    assert.equal(turns.length, 2); assert.equal(wecom.status().ownerUserId, 'owner');
    assert.equal(f.duplicate(), false);
    await wecom.stop(); assert.equal(im.processStatus().pid, null);
  });

  test('independent expiry stops actual sockets without renewals, revoke waits for physical close, late events are ignored', async t => {
    const f = await fixture(t, { dropGrants: true, leaseRemainingMs: c => c === 'wecom' ? 850 : 4000 });
    const im = f.imProcess, bot = f.channel(), seen = [];
    bot.on('message', msg => seen.push(msg));
    await bot.connect();
    const wx = im.connectWecom({ botId: 'bot', secret: 'secret', onStatus() {}, onMessage() {} });
    await until(() => f.sockets.has('wecom'));
    await until(() => !f.sockets.has('wecom') && im.processStatus().channels === 1);
    assert.ok(f.sockets.has(primary)); await assert.rejects(wx.sendMarkdown('owner', 'expired'));
    const other = f.channel(extra); await other.connect();
    f.event(primary, 'im.message.receive_v1', rawMessage('om_old', 'late'));
    const pending = bot.disconnect();
    await assert.rejects(bot.send('ou_owner', { text: 'late' })); await pending;
    await until(() => !f.sockets.has(primary)); assert.equal(seen.length, 0);
    f.permissions.feishu = false; await assert.rejects(other.send('ou_owner', { text: 'late' }));
    await until(() => !im.processStatus().pid);
    assert.equal(f.children.length, 1);
  });

  test('lost close command fences the whole worker before acknowledging concurrent stop requests', async t => {
    const f = await fixture(t, { dropClose: true }), im = f.imProcess, bot = f.channel(), other = f.channel(extra);
    await Promise.all([bot.connect(), other.connect()]);
    const closed = Promise.all([bot.disconnect(), bot.disconnect()]);
    await assert.rejects(bot.send('ou_owner', { text: 'after revoke' }));
    await closed;
    assert.ok(f.children[0].signalCode || f.children[0].exitCode !== null);
    assert.equal(im.processStatus().channels, 1);
    await im.restart();
    assert.ok(!f.sockets.has(primary) && f.sockets.has(extra));
    assert.equal(f.duplicate(), false);
    await Promise.all([im.stop(), im.stop()]);
    assert.equal(im.processStatus().state, 'stopped'); assert.equal(im.processStatus().pid, null);
    await assert.rejects(im.restart()); await assert.rejects(f.channel().connect());
  });

  test('worker expiry needs a fresh authorized WeCom start; duplicate rejection never reopens automatically', async t => {
    const options = { dropGrants: true, leaseRemainingMs: () => 1000 };
    const f = await fixture(t, options), im = f.imProcess;
    const wecom = require('../channels/wecom').createWecom({ dir: f.dir, panel: {}, imProcess: im, canStart: () => f.permissions.wecom });
    await wecom.configure({ enabled: true, botId: 'bot', secret: 'fixture-secret' });
    await until(() => wecom.status().phase === 'connected');
    await until(() => !im.processStatus().pid && wecom.status().phase === 'error');
    f.permissions.wecom = false; options.dropGrants = false;
    await wecom.start(); assert.equal(f.children.length, 1);
    f.permissions.wecom = true; await wecom.start();
    await until(() => wecom.status().phase === 'connected');
    f.sockets.get('wecom').send(JSON.stringify({ cmd: 'aibot_event_callback', headers: { req_id: 'conflict' },
      body: { event: { eventtype: 'disconnected_event' } } }));
    await until(() => !im.processStatus().pid && wecom.status().phase === 'error');
    await wecom.start(); await im.restart();
    assert.equal(f.children.length, 2); assert.match(wecom.status().lastError, /别处连接/);
    await wecom.stop();
  });

  test('real Feishu gateway/bots preserve extra bot identity, task state and permissions across child loss', async t => {
    const f = await fixture(t), im = f.imProcess, turns = [], watchers = [];
    const bots = require('../feishu-bots').createFeishuBots({ dir: f.dir, imProcess: im, replyURL: 'http://127.0.0.1/reply',
      leadership: { canStart: () => f.permissions.feishu, changed() {} }, runtime: { status: () => ({}), keepAwake() {} },
      panel: { sessions: () => [], projects: () => [f.dir], running: () => false,
        submit: async input => { turns.push(input); }, watch(id, fn) { watchers.push(fn); return () => {}; } } });
    const config = { enabled: true, appSecret: 'fixture-secret', allowedUserIds: ['ou_owner'], defaultProject: f.dir };
    await bots.addOrConfigure({ ...config, appId: primary }); await bots.addOrConfigure({ ...config, appId: extra });
    assert.equal(bots.bots().length, 2);
    const event = rawMessage('om_bot', 'local business');
    f.event(extra, 'im.message.receive_v1', event); await until(() => watchers.length);
    assert.equal(turns[0].prompt, 'local business');
    assert.ok(fs.existsSync(path.join(f.dir, `panel-feishu-bot-${extra}-state.json`)));
    const old = im.processStatus();
    f.children[0].disconnect();
    await until(() => bots.bots().every(bot => bot.phase === 'reconnecting'));
    await bots.start(); // routine lease renewal while the worker is down
    await until(() => im.processStatus().generation > old.generation && bots.bots().every(bot => bot.phase === 'connected'));
    f.event(extra, 'im.message.receive_v1', event);
    watchers[0]('done', { messageId: turns[0].messageId });
    await until(() => f.api.some(item => item.bot === extra && item.method === 'PATCH'));
    const token = turns[0].gatewayContext.match(/"token":"([a-f0-9]+)"/)[1];
    await bots.sendReply({ token, text: 'same logical channel' });
    assert.ok(f.api.some(item => item.bot === extra && item.data?.content?.includes('same logical channel')));
    await bots.bot(extra).stop(); await bots.bot(extra).start();
    await assert.rejects(bots.sendReply({ token, text: 'stale token' }));
    await Promise.all([bots.removeBot(extra), bots.start()]);
    assert.equal(bots.bot(extra), null); assert.equal(im.processStatus().channels, 1); assert.equal(turns.length, 1);
    await bots.stop(); assert.equal(im.processStatus().pid, null);
  });

  test('incompatible worker handshakes receive no credentials', async t => {
    for (const mismatch of ['protocol', 'version', 'pid', 'build', 'replyProtocol']) {
      const sent = [];
      const im = createIMProcess({ canReceive: () => true, leaseRemainingMs: () => Infinity,
        forkWorker(file, args, opts) {
          const child = fork(file, args, opts), send = child.send.bind(child);
          child.on('message', reply => {
            if (reply.type !== 'ready') return;
            if (mismatch === 'pid') reply.pid = -1;
            if (mismatch === 'build') reply.build.protocolVersion = -1;
            if (mismatch === 'replyProtocol') reply.protocol = -1;
          });
          child.send = (msg, cb) => {
            sent.push(msg);
            return send(['protocol', 'version'].includes(mismatch) ? { ...msg, [mismatch]: -1 } : msg, cb);
          };
          return child;
        } });
      t.after(() => im.stop());
      await assert.rejects(im.channelFactory({ appId: primary, appSecret: 'secret' }).connect());
      assert.deepEqual(sent.map(m => m.type), ['hello']); assert.equal(im.processStatus().ready, false);
      assert.equal(im.processStatus().state, 'error'); assert.equal(im.processStatus().pid, null);
    }
  });
}
