// Private fork IPC only. No panel, data directory, model credentials, session
// APIs, generic HTTP endpoint or arbitrary SDK method dispatch in this process.
const { randomUUID } = require('node:crypto');
const { buildInfo } = require('../core/build-info');
const { createFeishuTransport } = require('./im-feishu');

const slots = new Map();
const now = process.hrtime.bigint;
function exit() { process.exit(1); }
function send(message) {
  if (!process.connected) exit();
  try { process.send(message, error => { if (error) exit(); }); } catch { exit(); }
}
process.on('disconnect', exit);
process.on('SIGTERM', exit);

function createWecomTransport({ botId, secret }, active, emit) {
  const callbacks = new Map();
  function incoming(name, body, reply, sendToChat) {
    if (body?.aibotid !== botId || !active()) return;
    // A stream may span many updates. Keep the callback itself, not a socket
    // request id supplied by another process; drop all on socket replacement.
    if (callbacks.size >= 2048) callbacks.delete(callbacks.keys().next().value);
    const token = randomUUID();
    callbacks.set(token, { name, reply, sendToChat, target: body.chattype === 'group' ? body.chatid : body.from?.userid });
    emit(name, { body, token });
  }
  const socket = require('./wecom-socket').connectWecom({
    botId, secret, active,
    onStatus(phase, message) {
      if (phase !== 'connected') callbacks.clear();
      emit('status', { phase, message });
    },
    onMessage: (...args) => incoming('message', ...args),
    onEnter: (...args) => incoming('enter', ...args),
  });
  async function invoke(method, [token, a, b, finish]) {
    if (method === 'sendMarkdown') return socket.sendMarkdown(token, a);
    const entry = callbacks.get(token);
    if (!entry || entry.busy) throw new Error();
    if (method === 'welcome' && entry.name === 'enter') {
      callbacks.delete(token);
      return entry.reply(a);
    }
    if (entry.name !== 'message') throw new Error();
    if (method === 'fallback' && entry.rejected && entry.target === a) {
      callbacks.delete(token);
      return entry.sendToChat(a, b);
    }
    if (method !== 'reply' || entry.rejected || (entry.stream && entry.stream !== a)) throw new Error();
    entry.stream = a; entry.busy = true;
    try { await entry.reply(a, b, finish); }
    catch (error) {
      // No fallback on timeout, disconnect or uncertain delivery.
      entry.rejected = finish && Number.isInteger(error.code);
      throw error;
    } finally {
      entry.busy = false;
      if (finish && !entry.rejected) callbacks.delete(token);
    }
  }
  return { invoke, close: () => socket.close() };
}

function valid(until) {
  return typeof until === 'bigint' && until > now() && until <= now() + 5_000_000_000n;
}
function active(slot) {
  return process.connected && slots.get(slot.id) === slot && !slot.closing && now() < slot.until;
}
function close(slot) {
  if (!slot) return;
  if (!slot.closing) {
    clearTimeout(slot.timer);
    // Disable callbacks synchronously, then await physical close. Never ACK a
    // failed/uncertain disconnect: exit also destroys in-flight handshakes.
    const timer = setTimeout(exit, 2000);
    slot.closing = Promise.resolve().then(() => slot.transport.close()).then(() => {
      clearTimeout(timer);
      slots.delete(slot.id);
    }, exit);
  }
  return slot.closing;
}
function arm(slot, until) {
  clearTimeout(slot.timer);
  slot.until = until;
  const expire = () => {
    if (active(slot)) {
      slot.timer = setTimeout(expire, Math.max(1, Number(slot.until - now()) / 1e6));
    } else if (!slot.closing) {
      close(slot).then(() => send({ type: 'expired', slot: slot.id }));
    }
  };
  expire();
}
async function open({ slot: id, channel, config, until }) {
  if (!valid(until) || !Number.isSafeInteger(id) || slots.has(id)) throw new Error();
  const feishu = channel === 'feishu';
  if (!feishu && channel !== 'wecom') throw new Error();
  const key = feishu ? config.appId : config.botId;
  if (!key || [...slots.values()].some(s => s.channel === channel && s.key === key)) throw new Error();
  const slot = { id, channel, key, until };
  slots.set(id, slot);
  function emit(name, data) {
    if (active(slot)) send({ type: 'event', slot: id, name, data, until: slot.until, snapshot: slot.transport?.snapshot?.() });
  }
  try {
    const create = feishu ? createFeishuTransport : createWecomTransport;
    slot.transport = create(config, () => active(slot), emit);
    arm(slot, until);
    if (!active(slot)) throw new Error();
    await slot.transport.connect?.();
    if (!active(slot)) throw new Error();
    return slot.transport.snapshot?.();
  } catch (error) {
    if (slot.transport) await close(slot);
    else slots.delete(id);
    throw error;
  }
}
async function handle(request) {
  if (request.type === 'open') return open(request);
  const slot = slots.get(request.slot);
  if (request.type === 'close') return close(slot);
  if (request.type !== 'call' || !slot || !active(slot) || !Array.isArray(request.args)) throw new Error();
  return slot.transport.invoke(request.method, request.args);
}

let ready = false;
process.on('message', request => {
  if (!ready) {
    if (request?.type !== 'hello' || request.protocol !== 1 || request.version !== buildInfo.protocolVersion) exit();
    ready = true;
    send({ type: 'ready', pid: process.pid, protocol: 1, build: buildInfo });
    return;
  }
  if (request?.type === 'pulse') {
    const snapshots = [];
    for (const [id, until] of request.grants) {
      const slot = slots.get(id);
      // A delayed grant cannot resurrect an expired instance, even if its
      // timeout callback has not had a chance to run yet.
      if (!slot || !active(slot) || !valid(until)) continue;
      arm(slot, until);
      if (slot.transport.snapshot) snapshots.push([id, slot.transport.snapshot()]);
    }
    send({ type: 'pulse', snapshots });
    return;
  }
  if (!Number.isSafeInteger(request?.id)) return;
  const reply = { type: 'result', id: request.id };
  handle(request).then(value => send({ ...reply, value }), error => {
    const code = error?.code;
    send({ ...reply, failed: true, code: Number.isInteger(code) || code === 'IMAGE_LIMIT' ? code : undefined });
  });
});
