'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const fs = require('node:fs'), path = require('node:path');
const WebSocket = require('ws');
const { relayFixture } = require('./fixtures/collaboration-relay');
const { createCollaboration } = require('../core/collaboration/service');
const { normalizeRelay, checkAddress } = require('../core/collaboration/relay-client');
const { createDirectTransport } = require('../core/collaboration/transport');

const sessionId = 'existing-123', messageId = 'message-123';
async function until(check) {
  for (let i = 0; i < 150; i++) { if (check()) return; await wait(40); }
  assert.fail('等待中继状态超时');
}
function panel(t, relay, name, ca = relay.ca) {
  const dir = path.join(relay.dir, name);
  const sessions = {
    bind: id => ({ sessionId:id }), current:() => 'job-one', accepted:() => false,
    read: () => ({ messages:[{ role:'assistant', text:'private assistant text' }], busy:false }),
    submit:async () => assert.fail('未批准，不应执行'),
  };
  const service = createCollaboration({ dir, origin:() => 'http://127.0.0.1:1234', sessions, relayOptions:{ ca } });
  t.after(() => service.close());
  return service;
}
const relayInvite = origin => ({ sessionId, role:'write', mode:'relay', title:'private title', origin });

test('中继只接受明确 WSS 来源，拒绝 URL 附加内容、非规范 IP、元数据和环回 DNS 结果', () => {
  assert.equal(normalizeRelay('wss://RELAY.example.com:443'), 'wss://relay.example.com');
  assert.equal(normalizeRelay('wss://10.0.0.8:8443/'), 'wss://10.0.0.8:8443');
  for (const value of ['ws://relay.example.com', 'https://example.org', 'wss://a@b.com', 'wss://127.1', 'wss://0x7f000001',
    'wss://127.0.0.2', 'wss://169.254.169.254', 'wss://100.100.100.200', 'wss://0.0.0.0', 'wss://[::1]', 'wss://localhost',
    'wss://a.example:0', 'wss://a.example:65536', ...['?', '#', '/api', '/..', '\n', '%2e', '\\evil'].map(s => 'wss://a.example' + s)]) {
    assert.throws(() => normalizeRelay(value), { status:400 });
  }
  for (const ip of ['169.254.1.1','127.0.0.1','100.100.100.200','::1','224.0.0.1']) assert.throws(() => checkAddress(ip));
});

test('验证证书和独立凭据，探测不保存；错误不泄漏凭据，不能向新地址转送已存凭据', async t => {
  const f = await relayFixture(t), { origin, token } = f;
  const owner = panel(t, f, 'owner');
  assert.deepEqual(owner.list().relay, { configured:false, connected:false, origin:'' });
  assert.throws(() => owner.invite(relayInvite(origin)), { status:409 });
  await assert.rejects(panel(t, f, 'untrusted', null).relayTest({ origin, token }), { status:502 });
  await assert.rejects(owner.relaySave({ origin, token:'short' }), { status:400 });
  const wrong = 'a'.repeat(40);
  await assert.rejects(owner.relaySave({ origin, token:wrong }), e => e.status === 403 && !e.message.includes(wrong));
  const result = await owner.relayTest({ origin, token });
  assert.ok(result.ok && result.latencyMs >= 0);
  assert.equal(owner.list().relay.configured, false);
  await owner.relaySave({ origin, token });
  await until(() => owner.list().relay.connected);
  await owner.relayTest({ origin });
  await assert.rejects(owner.relayTest({ origin:'wss://else.example' }), { status:400 });
  await assert.rejects(owner.relaySave({ origin }), { status:400 });
  assert.equal(owner.list().relay.origin, origin);
  assert.ok(!JSON.stringify(owner.list()).includes(token));
});

test('中继只见密文，来宾无接入凭据，直连和中继授权不能串用；断连和守护重启只恢复路由', async t => {
  const f = await relayFixture(t), { relay, token, origin } = f;
  const frames = [];
  relay.on('connection', socket => socket.on('message', raw => frames.push(raw.toString())));
  let owner = panel(t, f, 'owner');
  const guest = panel(t, f, 'guest');
  await owner.relaySave({ origin, token });
  await until(() => owner.list().relay.connected);
  const direct = owner.invite({ sessionId, role:'view' });
  const { code, id } = owner.invite(relayInvite(origin));
  const invite = JSON.parse(Buffer.from(code.split('.')[1], 'base64url'));
  assert.ok(!JSON.stringify(invite).includes(token));
  const before = frames.length;
  assert.deepEqual(guest.inspect({ code }), { origin, mode:'relay' });
  await assert.rejects(guest.join({ code, name:'visitor' }), { status:400 });
  await assert.rejects(guest.join({ code, name:'visitor', relayOrigin:'wss://other.example' }), { status:400 });
  assert.equal(frames.length, before);
  const { check } = await guest.join({ code, name:'visitor', relayOrigin:origin });
  assert.equal((await guest.read({ id })).state, 'pending');
  owner.approve({ id, check });
  assert.equal((await guest.read({ id })).messages[0].text, 'private assistant text');
  const text = 'private guest text';
  await guest.send({ id, messageId, text });
  const file = path.join(f.dir, 'guest', 'collaboration.json');
  const peer = JSON.parse(fs.readFileSync(file)).joined[0];
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.ok(!fs.readFileSync(file,'utf8').includes(token));
  const raw = frames.join('\n');
  for (const secret of [code, invite[2], peer.key, 'private title','visitor','private assistant text',text]) assert.ok(!raw.includes(secret));
  assert.equal(frames.slice(before).some(row => row.includes(token)), false);
  const directWire = createDirectTransport({ exchange:(_, box) => owner.receive(box) });
  await assert.rejects(directWire.send({ ...peer, origin:'http://127.0.0.1:4321' }, { op:'read' }), { status:410 });
  await assert.rejects(owner.relaySave({ origin:'wss://other.example', token }), { status:409 });
  assert.throws(() => owner.relayDisable({ confirm:'true' }), { status:400 });
  for (const socket of relay.clients) socket.terminate();
  await until(() => !owner.list().relay.connected);
  await until(() => owner.list().relay.connected);
  assert.equal((await guest.read({ id })).requests.length, 1);
  owner.close();
  await until(() => relay.clients.size === 0);
  await assert.rejects(guest.read({ id }), { status:503 });
  owner = panel(t, f, 'owner');
  await until(() => owner.list().relay.connected);
  assert.equal((await guest.read({ id })).requests[0].text, text);
  assert.equal(frames.filter(row => JSON.parse(row).op === 'call').length, 7);
  owner.revoke({ id });
  assert.equal((await guest.read({ id })).state, 'revoked');
  owner.invite(relayInvite(origin));
  owner.relayDisable({ confirm:true });
  assert.deepEqual(owner.list().hosted.map(m => m.id), [direct.id]);
  assert.equal(owner.list().relay.configured, false);
  assert.ok(!fs.readFileSync(path.join(f.dir,'owner','collaboration.json'),'utf8').includes(token));
  await until(() => relay.clients.size === 0);
});

test('发言落盘后丢失回执，只恢复连接，不重发、不重复审批', async t => {
  const f = await relayFixture(t), { origin, token } = f;
  const owner = panel(t, f, 'owner'), guest = panel(t, f, 'guest');
  let calls = 0, interrupt = false;
  f.relay.on('connection', socket => socket.prependListener('message', raw => {
    const data = JSON.parse(raw);
    if (data.op === 'call') calls++;
    if (interrupt && data.op === 'reply') {
      interrupt = false;
      // The real host has returned a sealed response, but the caller never receives it.
      for (const client of f.relay.clients) client.terminate();
    }
  }));
  await owner.relaySave({ origin, token });
  await until(() => owner.list().relay.connected);
  const { id, code } = owner.invite(relayInvite(origin));
  const { check } = await guest.join({ code, name:'visitor', relayOrigin:origin });
  owner.approve({ id, check });
  interrupt = true;
  const input = { id, messageId, text:'one proposal only' };
  await assert.rejects(guest.send(input), { delivery:'unknown' });
  await until(() => !owner.list().relay.connected);
  await until(() => owner.list().relay.connected);
  assert.equal(calls, 2);
  assert.equal((await guest.read({ id })).requests[0].state, 'pending');
  await guest.send(input);
  assert.equal(owner.list().hosted[0].requests.length, 1);
});

test('停用中继使并发中的保存失效，迟到的探测不能重新启用', async t => {
  const f = await relayFixture(t), owner = panel(t, f, 'owner');
  const save = owner.relaySave({ origin:f.origin, token:f.token });
  owner.relayDisable({ confirm:true });
  await assert.rejects(save, { status:409 });
  assert.equal(owner.list().relay.configured, false);
  await until(() => f.relay.clients.size === 0);
});

test('损坏的中继配置不能中断直连或泄露旧地址中的敏感字段，仍可停用', async t => {
  const f = await relayFixture(t), dir = path.join(f.dir, 'owner');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'collaboration.json'), JSON.stringify({ hosted:[], joined:[],
    relay:{ origin:'wss://secret@unusable.example', token:'broken' } }));
  const owner = panel(t, f, 'owner');
  assert.ok(!JSON.stringify(owner.list()).includes('secret'));
  const direct = owner.invite({ sessionId, role:'view' });
  owner.relayDisable({ confirm:true });
  assert.equal(owner.list().hosted[0].id, direct.id);
  assert.equal(f.relay.clients.size, 0);
});

test('中继固定路径、连接上限、单次报文和路由独占；不允许浏览器来源或未认证注册', async t => {
  const f = await relayFixture(t, { maxConnections:2 });
  const connect = (suffix = '', options = {}) => {
    const ws = new WebSocket(f.origin + '/v1/collaboration' + suffix, { ca:f.ca, ...options });
    ws.on('error', () => {});
    return ws;
  };
  const closed = socket => new Promise(resolve => socket.once('close', resolve));
  await closed(connect('?route=secret'));
  await closed(connect('', { origin:'https://other.example' }));
  const first = connect(); await once(first, 'open');
  const register = { op:'host', token:f.token, route:'c'.repeat(32) };
  first.send(JSON.stringify(register));
  assert.equal(JSON.parse((await once(first, 'message'))[0]).op, 'ready');
  const second = connect(); await once(second, 'open');
  await closed(connect());
  second.send(JSON.stringify(register));
  assert.notEqual(JSON.parse((await once(second, 'message'))[0]).op, 'ready');
  await closed(second);
  const bad = connect(); await once(bad, 'open');
  bad.send(JSON.stringify({ op:'host', route:'a'.repeat(32) }));
  await closed(bad);
  assert.equal(first.readyState, WebSocket.OPEN);
  first.send(JSON.stringify(register));
  await closed(first);
});
