'use strict';
const crypto = require('node:crypto');
const direct = require('./transport');
const network = require('./relay-client');
const { createStore } = require('./store');

const TEN_MINUTES = 600000, WEEK = 7 * 86400000;
const roles = ['view', 'write'];
const unsettled = item => ['pending','sending','unknown'].includes(item.state);
const fail = (status, message, delivery) => Object.assign(new Error(message), { status, delivery });
const invalid = () => fail(400, '协作参数无效');
const expired = () => fail(410, '协作已失效');
const revoked = () => ({ state:'revoked', messages:[], requests:[], busy:false });

function label(value, limit) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(value)) throw invalid();
  return value.trim();
}
function nickname(value) {
  const name = label(value, 24);
  if (/[\[\]]/.test(name)) throw fail(400, '协作名字不能包含方括号');
  return name;
}
function message(text, messageId) {
  if (typeof text !== 'string' || !text.trim() || text.length > 4000 || /[\p{Bidi_Control}\0]/u.test(text) ||
      typeof messageId !== 'string' || !/^[\w-]{8,100}$/.test(messageId)) throw invalid();
  return { text, messageId };
}

// Only exchange ephemeral public keys under the one-use invitation. Compare the
// independently derived check on a trusted channel before granting any access.
function exchange(id) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  return {
    publicKey:publicKey.export({ format:'jwk' }).x,
    finish(x) {
      try {
        if (typeof x !== 'string' || !/^[\w-]{43}$/.test(x)) throw invalid();
        const peer = crypto.createPublicKey({ key:{ kty:'OKP', crv:'X25519', x }, format:'jwk' });
        const secret = crypto.diffieHellman({ privateKey, publicKey:peer });
        const bytes = Buffer.from(crypto.hkdfSync('sha256', secret, id, 'my-agents/collaboration/member/v1', 36));
        return { key:bytes.subarray(0,32).toString('base64url'), check:bytes.subarray(32).toString('hex').toUpperCase() };
      } catch { throw invalid(); }
    },
  };
}

function summary({ id, title, role, name, check, state, expiresAt, directSend }) {
  return { id, title, role, name, check, state, expiresAt, directSend:role === 'write' && state === 'active' && directSend === true };
}
// Older hosts stored both delivery failures and declined requests as rejected.
const deliveryState = state => state === 'rejected' ? 'not_sent' : state;
const brief = ({ id, text, state }) => ({ id, text, state:deliveryState(state) });

function createCollaboration({ dir, origin, sessions, now = Date.now, transport = direct.createDirectTransport({ now }), invites = network.invites, relayOptions }) {
  const store = createStore(dir, now);
  const hosted = id => store.get('hosted', id);
  const joined = id => store.get('joined', id);
  const save = member => store.put('hosted', member.id, member);
  const relay = network.createRelayClient({ ...relayOptions, store, now, dispatch });
  const lookup = id => {
    const member = hosted(id);
    if (member && member.mode === undefined && !member.route) return member.key;
  };

  function invite({ sessionId, title, role, origin:address, mode = 'direct', guestPort }) {
    if (!roles.includes(role) || !['direct','relay'].includes(mode)) throw invalid();
    const connection = mode === 'relay' ? relay.invitation(address) : {};
    const target = sessions.bind(sessionId);
    const id = crypto.randomBytes(16).toString('hex'), key = crypto.randomBytes(32).toString('base64url');
    const code = invites.encodeInvite({ id, key, origin:address || origin(), ...connection });
    const link = direct.shareLink(code, guestPort);
    const expiresAt = now() + TEN_MINUTES;
    save({ id, key, target, ...connection, title:label(title || '分享的会话', 100), role, state:'invited', expiresAt, requests:[] });
    return { link, code, id, expiresAt };
  }
  function approve({ id, check, directSend = false }) {
    const member = hosted(id);
    if (member?.state !== 'pending' || typeof check !== 'string' || !/^[0-9A-F]{8}$/.test(check) || member.check !== check) {
      throw fail(409, '请先核对双方显示的核对码');
    }
    if (typeof directSend !== 'boolean' || (directSend && member.role !== 'write')) throw invalid();
    sessions.current(member.target);
    save({ ...member, state:'active', directSend, expiresAt:now() + WEEK });
    return { ok:true };
  }
  function revoke({ id }) {
    if (!hosted(id)) throw expired();
    store.put('hosted', id, null);
    return { ok:true };
  }
  function writable(id) {
    const member = hosted(id);
    if (!member || member.state !== 'active' || member.role !== 'write') throw fail(403, '当前协作不能发言', 'not_sent');
    return member;
  }
  // Owner-only, never accepted from the guest wire. Changing policy must not
  // replay pending requests or revive a submission that lost its authorization.
  function delivery({ id, check, directSend }) {
    const member = writable(id);
    if (typeof directSend !== 'boolean' || typeof check !== 'string' || !/^[0-9A-F]{8}$/.test(check) || member.check !== check) throw invalid();
    if (directSend) sessions.current(member.target);
    if (member.directSend !== directSend) save({ ...member, directSend, policyId:crypto.randomUUID() });
    return { ok:true, directSend };
  }
  function update(member, request, state) {
    const requests = member.requests.map(item => item === request ? { ...item, state } : item);
    // Keep deduplication identities for the entire grant, but only the latest four settled texts.
    const trim = new Set(requests.filter(item => !unsettled(item) && item.text).slice(0,-4));
    const next = { ...member, requests:requests.map(item => trim.has(item) ? { ...item, text:undefined } : item) };
    save(next);
    return next;
  }
  function reconcile(member) {
    for (const item of member.requests) {
      if (item.state === 'unknown' && sessions.accepted(member.target, item)) member = update(member, item, 'accepted');
    }
    return member;
  }
  function list() {
    return {
      origin:origin(), relay:relay.status(),
      hosted:store.list('hosted').map(reconcile).map(member => ({ ...summary(member), mode:member.mode, sessionId:member.target.sessionId,
        requests:member.requests.filter(unsettled).map(brief) })),
      joined:store.list('joined').map(member => ({ ...summary(member), origin:member.origin })),
    };
  }
  function propose(id, input) {
    const member = writable(id);
    const { messageId, text } = message(input.text, input.messageId);
    const hash = crypto.createHash('sha256').update(JSON.stringify(text)).digest('hex');
    const old = member.requests.find(item => item.id === messageId);
    if (old && old.hash !== hash) throw fail(409, '消息标识已用于其他内容');
    if (old) {
      const state = deliveryState(old.state);
      return { ok:state !== 'unknown' && state !== 'not_sent', state };
    }
    if (member.requests.length >= 256) throw fail(429, '已达本次协作发言上限，请重新邀请');
    if (member.requests.filter(unsettled).length >= 4) throw fail(429, '请等待所有者处理之前的消息');
    const jobId = sessions.current(member.target);
    const directSend = member.directSend === true;
    const request = { id:messageId, text, hash, state:directSend ? 'sending' : 'pending', messageId:crypto.randomUUID(), jobId };
    save({ ...member, requests:[...member.requests, request] });
    if (directSend) return deliver(member, request, true);
    return { ok:true, state:'pending' };
  }
  async function decide({ id, requestId, accept }) {
    if (typeof accept !== 'boolean') throw invalid();
    const member = writable(id), item = member.requests.find(row => row.id === requestId);
    if (!item || item.state !== 'pending') throw fail(409, '此消息不在待确认列表中');
    if (!accept) { update(member, item, 'not_sent'); return { ok:true }; }
    if (sessions.current(member.target) !== item.jobId) throw fail(409, '原任务已切换，消息未投递，请核对当前会话', 'not_sent');
    update(member, item, 'sending');
    await deliver(member, item, false);
    return { ok:true };
  }
  async function deliver(member, item, directSend) {
    const { id } = member;
    const prompt = `[协作者 ${member.name} · ${member.check}]\n${item.text}`;
    const inFlight = () => {
      const current = writable(id);
      const request = current.requests.find(row => row.messageId === item.messageId);
      if (request?.state !== 'sending') throw fail(409, '审批已失效', 'not_sent');
      return { current, request };
    };
    const validate = () => {
      const { current } = inFlight();
      if (directSend && (current.directSend !== true || current.policyId !== member.policyId)) {
        throw fail(403, '直发授权已变更', 'not_sent');
      }
    };
    let state = 'accepted';
    try {
      await sessions.submit(member.target, { prompt, jobId:item.jobId, messageId:item.messageId }, validate);
    } catch (error) {
      state = error.delivery === 'not_sent' ? 'not_sent' : 'unknown';
    }
    // A concurrent revoke/leave must never be undone by a late delivery receipt.
    if (hosted(id)) {
      const { current, request } = inFlight();
      update(current, request, state);
    }
    if (state === 'unknown') throw fail(503, '投递结果未知，请核对原会话，不要重发', 'unknown');
    if (state === 'not_sent') throw fail(409, '原会话不可用，消息未投递', 'not_sent');
    return { ok:true, state };
  }

  // This is the entire peer protocol. No RPC names, paths, task IDs or owner methods from the peer.
  async function dispatch(id, data) {
    try {
      const member = hosted(id);
      if (!member) throw expired();
      if (member.state === 'invited' && data?.op === 'join') {
        const name = nickname(data.name), handshake = exchange(id);
        const pending = { ...member, ...handshake.finish(data.publicKey), name, state:'pending', expiresAt:now() + TEN_MINUTES };
        save(pending);
        return { publicKey:handshake.publicKey, role:member.role, expiresAt:pending.expiresAt };
      }
      if (member.state === 'invited') throw fail(403, '请先加入协作');
      if (data?.op === 'leave') return revoke({ id });
      if (data?.op === 'send') return await propose(id, data);
      if (data?.op !== 'read') throw invalid();
      if (member.state === 'pending') return { state:'pending', expiresAt:member.expiresAt };
      if (member.state !== 'active' || !roles.includes(member.role)) throw fail(403, '协作授权无效');
      const { messages, busy } = sessions.read(member.target);
      const requests = reconcile(member).requests.filter(item => item.text).map(brief);
      return { state:'active', directSend:member.directSend === true, title:member.title, expiresAt:member.expiresAt, messages, requests, busy };
    } catch (error) {
      if (data?.op === 'send' && error.delivery === 'unknown') return { ok:false, state:'unknown' };
      if (data?.op === 'send' && error.status === 409 && error.delivery === 'not_sent') return { ok:false, state:'not_sent' };
      if (!error.status) throw error;
      return { status:error.status, error:'协作请求未获准' };
    }
  }
  const receive = box => transport.receive(box, lookup, dispatch);

  async function call(peer, data) {
    const { id, key, origin, mode, route } = peer;
    const result = mode === 'relay' ? await relay.send({ id, key, origin, route }, data)
      : await transport.send({ id, key, origin }, data);
    if (result?.error) {
      const status = [400,403,409,410,429].includes(result.status) ? result.status : 502;
      throw fail(status, status === 429 ? '协作发言已达上限，请联系所有者' : '协作连接不可用，请核对权限和原会话');
    }
    if (!result || typeof result !== 'object') throw fail(502, '协作应答无效');
    return result;
  }
  function inspect({ code }) {
    const { origin, mode } = invites.decodeInvite(code);
    return mode ? { origin, mode } : { origin };
  }
  async function join({ code, name, relayOrigin }) {
    const peer = invites.decodeInvite(code), { id, origin, mode, route } = peer;
    if (mode === 'relay' ? relayOrigin !== origin : relayOrigin !== undefined) throw invalid();
    if (joined(id) || hosted(id)) throw fail(409, '不能重复加入或加入本机邀请');
    name = nickname(name);
    const handshake = exchange(id);
    const result = await call(peer, { op:'join', name, publicKey:handshake.publicKey });
    if (joined(id) || !roles.includes(result.role)) throw invalid();
    const { key, check } = handshake.finish(result.publicKey);
    // The host may approve while this panel is offline. Enforce the shorter pending deadline there.
    store.put('joined', id, { id, origin, mode, route, name, check, key, role:result.role, state:'pending', title:'',
      pendingUntil:now() + TEN_MINUTES, expiresAt:now() + TEN_MINUTES + WEEK });
    return { id, check };
  }
  async function read({ id }) {
    const peer = joined(id);
    if (!peer) return revoked();
    let result;
    try { result = await call(peer, { op:'read' }); }
    catch (error) {
      if (error.status === 410) return revoked(); // An HTTP status alone is not authority to erase a key.
      throw error;
    }
    if (joined(id)?.key !== peer.key) return revoked();
    if (result.state === 'pending') return { ...summary(peer), expiresAt:peer.pendingUntil, messages:[], requests:[], busy:false };
    if (result.state !== 'active' || !Number.isSafeInteger(result.expiresAt) || !Array.isArray(result.messages) || !Array.isArray(result.requests)) throw invalid();
    const title = label(result.title, 100), expiresAt = Math.min(result.expiresAt, peer.expiresAt);
    if (expiresAt <= now()) return revoked();
    const directSend = peer.role === 'write' && result.directSend === true;
    const active = { ...peer, title, state:'active', expiresAt, directSend };
    if (peer.directSend !== directSend || peer.state !== 'active' || peer.title !== title || peer.expiresAt !== expiresAt) store.put('joined', id, active);
    const messages = result.messages.filter(m => ['user','assistant'].includes(m?.role) && typeof m.text === 'string').map(({ role, text }) => ({ role, text }));
    return { ...summary(active), messages, requests:result.requests.map(brief), busy:!!result.busy };
  }
  async function send({ id, text, messageId }) {
    const peer = joined(id);
    if (!peer || peer.role !== 'write') throw fail(403, '当前协作不能发言');
    const result = await call(peer, { op:'send', ...message(text, messageId) });
    if (deliveryState(result.state) === 'not_sent') throw fail(409, '消息未投递，请联系分享人检查原会话', 'not_sent');
    if (result.ok !== true || !['pending','sending','accepted'].includes(result.state)) throw fail(502, '提交结果未知，请刷新核对', 'unknown');
    return { ok:true, state:result.state };
  }
  async function leave({ id }) {
    const peer = joined(id);
    if (!peer) return { ok:true };
    store.put('joined', id, null);
    try { await call(peer, { op:'leave' }); return { ok:true, notified:true }; }
    catch { return { ok:true, notified:false }; }
  }
  return { list, inspect, invite, join, approve, delivery, revoke, leave, read, send, decide, receive,
    relaySave:relay.save, relayTest:relay.test, relayDisable:relay.disable, close:relay.close };
}
module.exports = { createCollaboration };
