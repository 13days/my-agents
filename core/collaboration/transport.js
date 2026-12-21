'use strict';

const crypto = require('node:crypto');
const http = require('node:http');
const https = require('node:https');
const { isIPv4 } = require('node:net');

const INVITE = 'ma-collab-v1.';
const PATH = '/api/collaboration/wire';
const MAX_JSON = 256 * 1024;
const MAX_BODY = Math.ceil(MAX_JSON * 4 / 3);
const MAX_WIRE = MAX_BODY + 256; // base64url plus the fixed v1 JSON fields
const SKEW_MS = 60_000;
const MAX_RECEIPTS = 4096;

function failure(status, message) {
  return Object.assign(new Error(message), { status });
}

function normalizeOrigin(input) {
  // Validate the literal before any URL parser can normalize alternate IPs or paths.
  const match = typeof input === 'string' && input.length <= 32 && /^(?:(https?):\/\/)?([\d.]+):([1-9]\d{0,4})$/i.exec(input);
  if (match && isIPv4(match[2]) && Number(match[3]) <= 65535) {
    const [, scheme = 'http', ip, port] = match;
    const [a, b] = ip.split('.').map(Number);
    if (ip === '127.0.0.1' || a === 10 || (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127 && ip !== '100.100.100.200')) {
      return `${scheme.toLowerCase()}://${ip}:${port}`;
    }
  }
  throw failure(400, '请填写私网或 VPN 的 IPv4 地址和端口');
}

function validId(id) {
  return typeof id === 'string' && /^[0-9a-f]{32}$/.test(id);
}

// Buffer.from alone accepts padding, ignored characters and non-canonical trailing bits.
function canonical(value, bytes) {
  return typeof value === 'string' && value.length === Math.ceil(bytes * 4 / 3) &&
    Buffer.from(value, 'base64url').toString('base64url') === value;
}

function validatePeer(peer) {
  const { id, key } = peer || {};
  if (!validId(id) || !canonical(key, 32)) throw failure(400, '协作凭据无效');
  return { id, key };
}
function directPeer(peer) {
  return { ...validatePeer(peer), origin:normalizeOrigin(peer.origin) };
}

// The browser opens the guest's own panel. Only the validated invitation fields
// identify the host; the outer URL must never become an outbound request target.
function shareLink(code, guestPort = 4321) {
  if (!Number.isInteger(guestPort) || guestPort < 1 || guestPort > 65535) throw failure(400, '对方的本机面板端口无效');
  return `http://127.0.0.1:${guestPort}/#share/${code}`;
}

// Keep the direct three-field format byte-for-byte. A fourth field is a relay
// route, never the relay operator's credential. Older panels reject it offline.
function createInviteCodec(relayPeer) {
  function encodeInvite(peer) {
    const relay = peer?.mode === 'relay';
    if (relay && !relayPeer) throw failure(400, '需要支持中继的协作版本');
    const { origin, id, key, route } = relay ? relayPeer(peer) : directPeer(peer);
    const fields = relay ? [origin, id, key, route] : [origin, id, key];
    return INVITE + Buffer.from(JSON.stringify(fields)).toString('base64url');
  }
  function decodeInvite(code) {
    // Accept the whole share link for CLI and off-device browsers, and the original v1 credential.
    const link = typeof code === 'string' && code.length <= 1100 && /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/#share\/(ma-collab-v1\.[\w-]+)$/.exec(code);
    if (link && Number(link[1]) <= 65535) code = link[2];
    if (typeof code === 'string' && code.length <= 1024 && code.startsWith(INVITE)) {
      try {
        const [origin, id, key, route] = JSON.parse(Buffer.from(code.slice(INVITE.length), 'base64url').toString());
        const peer = { origin, id, key };
        if (route !== undefined && relayPeer) Object.assign(peer, { mode:'relay', route });
        if (encodeInvite(peer) === code) return peer;
      } catch { /* Never return JSON parse diagnostics containing invitation material. */ }
    }
    throw failure(400, '分享链接无效');
  }
  return { encodeInvite, decodeInvite };
}

function checkEnvelope(box) {
  if (typeof box?.body === 'string' && box.body.length > MAX_BODY) throw failure(413, '协作消息过大');
  if (!box || typeof box !== 'object' || Array.isArray(box) || Object.keys(box).length !== 6 ||
      box.v !== 1 || !validId(box.id) || !Number.isSafeInteger(box.at) || box.at < 0 ||
      !canonical(box.iv, 12) || !canonical(box.tag, 16) || typeof box.body !== 'string' || !box.body) {
    throw failure(400, '协作报文无效');
  }
}

function aad(purpose, id, at) {
  return Buffer.from(`my-agents/collaboration/v1:${purpose}:${id}:${at}`);
}

// The authenticated request tag also binds the reply to the original ciphertext.
function replyTo(request) {
  return `response:${request.iv}:${request.tag}`;
}

function seal(id, key, at, purpose, value) {
  let json;
  try { json = JSON.stringify(value); } catch { throw failure(400, '协作内容不是 JSON'); }
  if (json === undefined) throw failure(400, '协作内容不是 JSON');
  if (Buffer.byteLength(json) > MAX_JSON) throw failure(413, '协作消息过大');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad(purpose, id, at));
  const body = Buffer.concat([cipher.update(json), cipher.final()]);
  return { v: 1, id, at, iv: iv.toString('base64url'), tag: cipher.getAuthTag().toString('base64url'), body: body.toString('base64url') };
}

function open(box, key, purpose) {
  try {
    const body = Buffer.from(box.body, 'base64url');
    if (body.toString('base64url') !== box.body) throw new Error();
    const cipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64url'), { authTagLength: 16 });
    cipher.setAAD(aad(purpose, box.id, box.at));
    cipher.setAuthTag(Buffer.from(box.tag, 'base64url'));
    const json = Buffer.concat([cipher.update(body), cipher.final()]);
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(json));
  } catch { throw failure(403, '协作认证失败'); }
}

async function post(origin, box) {
  const client = origin.startsWith('https:') ? https : http;
  const data = JSON.stringify(box);
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), 15_000);
  let response;
  try {
    // One direct request: no DNS names, redirects, proxy agent, credentials or retries.
    response = await new Promise((resolve, reject) => {
      const req = client.request(origin + PATH, {
        method: 'POST', agent: false, rejectUnauthorized: true, signal: deadline.signal,
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) },
      }, resolve);
      req.on('error', reject);
      // Node can close a 101 request without ever emitting 'response' or 'error'.
      req.once('upgrade', (_, socket) => { socket.destroy(); reject(new Error()); });
      req.end(data);
    });
    if (response.statusCode !== 200 || Number(response.headers['content-length']) > MAX_WIRE) throw new Error();
    let raw = '';
    // The entire wire alphabet is ASCII. Count bytes even for a chunked, non-UTF8 response.
    response.setEncoding('latin1');
    for await (const chunk of response) {
      if (raw.length + chunk.length > MAX_WIRE) throw new Error();
      raw += chunk;
    }
    return JSON.parse(raw);
  } catch {
    if (deadline.signal.aborted) throw failure(504, '协作请求超时，结果未知');
    if (response?.statusCode === 410) throw failure(410, '协作已失效');
    throw failure(502, '协作通信失败');
  } finally {
    clearTimeout(timer);
    response?.destroy();
  }
}

async function dispatchOnce(dispatch, id, payload) {
  let timer;
  const timeout = failure(504, '协作处理超时，结果未知');
  try {
    const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(timeout), 12_000); });
    return await Promise.race([dispatch(id, payload), deadline]);
  } catch (error) {
    if (error === timeout) throw timeout;
    throw failure(500, '协作处理失败');
  } finally { clearTimeout(timer); }
}

// Inject one long-lived { send, receive } per receiver. A different transport can
// implement the same contract without gaining session, owner or key-store access.
function createTransport({ now = Date.now, validate, exchange }) {
  const receipts = new Map();
  let highWater = 0;

  async function send(peer, payload) {
    const target = validate(peer);
    const key = Buffer.from(target.key, 'base64url');
    const request = seal(target.id, key, now(), 'request', payload);
    const reply = await exchange(target, request);
    try {
      checkEnvelope(reply);
      if (reply.id !== target.id || Math.abs(reply.at - now()) > SKEW_MS) throw new Error();
      return open(reply, key, replyTo(request));
    } catch { throw failure(502, '协作应答无效'); }
  }

  async function receive(box, lookup, dispatch) {
    checkEnvelope(box);
    const { id, at, iv } = box;
    let secret;
    try { secret = lookup(id); } catch { throw failure(500, '协作处理失败'); }
    if (secret === undefined) throw failure(410, '协作已失效');
    if (!canonical(secret, 32)) throw failure(403, '协作认证失败');
    const key = Buffer.from(secret, 'base64url');
    const payload = open(box, key, 'request');
    const purpose = replyTo(box);

    // Reserve synchronously after authentication, before any dispatch side effect.
    // Future-dated packets may remain valid for two windows. Never evict a live
    // entry or release it on failure/timeout: the operation may still complete.
    highWater = Math.max(highWater, now());
    if (Math.abs(at - highWater) > SKEW_MS) throw failure(403, '协作消息超出时效');
    for (const [nonce, until] of receipts) {
      if (until >= highWater) break;
      receipts.delete(nonce);
    }
    const nonce = `${id}:${iv}`;
    if (receipts.has(nonce)) throw failure(409, '协作消息重复');
    if (receipts.size >= MAX_RECEIPTS) throw failure(429, '协作接收记录已满');
    receipts.set(nonce, highWater + 2 * SKEW_MS);

    const result = await dispatchOnce(dispatch, id, payload);
    // A successful join can replace or remove the lookup entry during dispatch.
    return seal(id, key, now(), purpose, result);
  }

  return { send, receive };
}

function createDirectTransport({ now, exchange = ({ origin }, box) => post(origin, box) } = {}) {
  return createTransport({ now, validate:directPeer, exchange });
}
module.exports = { createDirectTransport, ...createInviteCodec(), shareLink, normalizeOrigin, createInviteCodec, createTransport, validatePeer, validId };
