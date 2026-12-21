'use strict';
const dns = require('node:dns');
const { isIPv4 } = require('node:net');
const { randomBytes } = require('node:crypto');
const WebSocket = require('ws');
const { createInviteCodec, createTransport, validatePeer, validId } = require('./transport');

const fail = (status, message) => Object.assign(new Error(message), { status });
const badAddress = () => fail(400, '请填写 wss://域名 或 wss://IPv4，可带端口，不含路径或凭据');
const unavailable = () => fail(502, '无法连接自定义中继，请核对网络、地址和证书');
const validToken = token => typeof token === 'string' && /^[\w-]{32,128}$/.test(token);

function checkAddress(ip) {
  const [a,b] = ip.split('.').map(Number);
  if (!isIPv4(ip) || a === 0 || a === 127 || a >= 224 || (a === 169 && b === 254) ||
      ip === '100.100.100.200' || ip === '168.63.129.16') throw badAddress();
}
function normalizeRelay(value) {
  const match = typeof value === 'string' && /^wss:\/\/([a-z0-9.-]{1,253})(?::([1-9]\d{0,4}))?\/?$/i.exec(value);
  if (!match || Number(match[2]) > 65535) throw badAddress();
  const host = match[1].toLowerCase();
  if (isIPv4(host)) {
    if (host !== '127.0.0.1') checkAddress(host); // only explicit loopback for local integration
  } else {
    const labels = host.split('.');
    if (labels.length < 2 || !/^[a-z]/.test(labels.at(-1)) || labels.at(-1) === 'localhost' ||
        labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) throw badAddress();
  }
  let url;
  try { url = new URL(value); } catch { throw badAddress(); }
  if (url.hostname !== host) throw badAddress();
  return url.origin;
}
// Check the actual address used by this socket, not a separate DNS preflight.
function lookup(host, _, callback) {
  dns.lookup(host, { family:4 }, (error, ip) => {
    if (error) return callback(error);
    try { checkAddress(ip); } catch (error) { return callback(error); }
    callback(null, ip, 4);
  });
}
function relayPeer(peer) {
  if (!validId(peer.route)) throw fail(400, '协作路由无效');
  return { ...validatePeer(peer), origin:normalizeRelay(peer.origin), route:peer.route };
}
const invites = createInviteCodec(relayPeer);

function createRelayClient({ store, now, dispatch, ca }) {
  const guests = new Set();
  let socket, retry, ready = false, stopped = false, delay = 500, saving = false, revision = 0;
  // A broken optional profile must not take down direct shares or echo untrusted URL fields.
  function saved() {
    const config = store.relay();
    if (!config || !validToken(config.token) || !validId(config.route)) return;
    try { if (normalizeRelay(config.origin) === config.origin) return config; }
    catch { /* Show a recoverable local configuration error, not the raw value. */ }
  }
  function status() {
    const config = saved();
    if (!config && store.relay()) return { configured:true, connected:false, origin:'', invalid:true };
    return { configured:!!config, connected:ready, origin:config?.origin || '' };
  }
  function connect(origin) {
    return new WebSocket(normalizeRelay(origin) + '/v1/collaboration', {
      ca:ca || undefined, rejectUnauthorized:true, followRedirects:false, agent:false, family:4, lookup,
      handshakeTimeout:5000, perMessageDeflate:false, maxPayload:352 * 1024,
    });
  }
  // A guest or probe has no reusable channel, credential cache or retry queue.
  function once(origin, request) {
    if (stopped || guests.size >= 32) throw fail(429, '中继请求过多');
    return new Promise((resolve, reject) => {
      const ws = connect(origin);
      guests.add(ws);
      let sent = false;
      const timer = setTimeout(() => finish(), request.op === 'probe' ? 6500 : 15000);
      function finish(error, value) {
        if (!guests.delete(ws)) return;
        clearTimeout(timer);
        ws.terminate();
        if (value) return resolve(value);
        if (sent && request.op === 'call') {
          const failure = error || fail(502, '中继应答中断，请核对原会话');
          failure.delivery = 'unknown';
          return reject(failure);
        }
        reject(error || unavailable());
      }
      ws.once('open', () => { sent = true; ws.send(JSON.stringify(request)); });
      ws.on('error', () => finish());
      ws.once('close', () => finish());
      ws.once('message', (raw, binary) => {
        if (binary) return finish();
        let result;
        try { result = JSON.parse(raw); } catch { return finish(); }
        if (request.op === 'probe') {
          if (result?.op === 'denied') return finish(fail(403, '中继接入凭据无效'));
          return finish(null, result?.op === 'ready');
        }
        if (result?.op === 'offline') return finish(fail(503, '原执行面板暂未连接中继'));
        if (result?.op === 'gone') return finish(fail(410, '协作已失效'));
        if (result?.op === 'busy') return finish(fail(503, '中继繁忙'));
        finish(null, result?.op === 'result' && result.box);
      });
    });
  }
  const wire = createTransport({ now, validate:relayPeer,
    exchange:({ origin, route }, box) => once(origin, { op:'call', route, box }),
  });
  function disconnect() {
    clearTimeout(retry);
    ready = false;
    const old = socket;
    socket = null;
    old?.terminate();
  }
  function register() {
    const config = saved();
    if (!config || stopped || socket) return;
    const { origin, token, route } = config;
    const ws = socket = connect(origin);
    let pending = 0;
    const watchdog = setTimeout(() => ws.terminate(), 6500);
    ws.once('open', () => {
      if (ws === socket) ws.send(JSON.stringify({ op:'host', token, route }));
    });
    ws.on('error', () => ws.terminate());
    let idle;
    ws.once('close', () => {
      clearTimeout(watchdog);
      clearTimeout(idle);
      if (socket !== ws) return;
      socket = null;
      ready = false;
      retry = setTimeout(register, delay + Math.random() * delay / 4);
      retry.unref();
      delay = Math.min(delay * 2, 30000);
    });
    ws.on('message', async (raw, binary) => {
      if (ws !== socket) return;
      if (binary) return ws.terminate();
      let msg;
      try { msg = JSON.parse(raw); } catch { return ws.terminate(); }
      if (!ready) {
        if (msg?.op !== 'ready' || ws.readyState !== WebSocket.OPEN) return ws.terminate();
        clearTimeout(watchdog);
        idle = setTimeout(() => ws.terminate(), 55000);
        ws.on('ping', () => idle.refresh());
        ready = true;
        delay = 500;
        return;
      }
      if (msg?.op !== 'request' || !validId(msg.ref) || pending >= 32) return ws.terminate();
      pending++;
      const response = { op:'reply', ref:msg.ref };
      try {
        response.box = await wire.receive(msg.box, id => {
          const member = store.get('hosted', id);
          if (member?.mode === 'relay' && member.route === route) return member.key;
        }, dispatch);
      } catch (error) { response.status = error.status === 410 ? 410 : 502; }
      finally { pending--; }
      if (socket !== ws || ws.readyState !== WebSocket.OPEN) return;
      if (ws.bufferedAmount > 704 * 1024) return ws.terminate();
      ws.send(JSON.stringify(response));
    });
  }
  function invitation(address) {
    const relay = saved();
    if (!relay || !ready || relay.origin !== address) throw fail(409, '请先连接指定的自定义中继');
    return { mode:'relay', route:relay.route };
  }
  async function test({ origin:address, token }) {
    const origin = normalizeRelay(address), config = saved();
    if (token === undefined && origin === config?.origin) token = config.token;
    if (!validToken(token)) throw fail(400, '请提供独立的中继接入凭据（32–128 位）');
    const start = performance.now();
    await once(origin, { op:'probe', token });
    return { ok:true, latencyMs:Math.round(performance.now() - start) };
  }
  async function save({ origin:address, token }) {
    const origin = normalizeRelay(address), old = saved(), version = revision;
    if (!validToken(token)) throw fail(400, '请填写新的中继接入凭据');
    if (saving) throw fail(409, '正在保存中继');
    const changed = origin !== old?.origin;
    function check() {
      if (stopped || revision !== version) throw fail(409, '中继设置已变更');
      if (changed && store.list('hosted').some(m => m.mode === 'relay')) throw fail(409, '请先撤销原中继的协作或停用中继');
    }
    saving = true;
    try {
      check();
      await test({ origin, token });
      check();
      if (!changed && old.token === token && ready) return { ok:true };
      store.configure({ origin, token, route:changed ? randomBytes(16).toString('hex') : old.route });
      disconnect();
      register();
      return { ok:true };
    } finally { saving = false; }
  }
  function disable({ confirm }) {
    if (confirm !== true) throw fail(400, '请确认撤销本机的全部中继分享');
    store.configure(null);
    revision++;
    disconnect();
    return { ok:true };
  }
  function close() {
    stopped = true;
    disconnect();
    for (const ws of guests) ws.terminate();
  }
  register();
  return { invitation, send:wire.send, status, save, test, disable, close };
}
module.exports = { createRelayClient, invites, normalizeRelay, checkAddress };
