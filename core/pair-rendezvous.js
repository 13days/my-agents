// One-click external agent pairing: supports both direct panel device-code approval
// (/pair/XXXX + Feishu Timi card) and zero-IP cold-start rendezvous (/connect/XXXX)
// where the user's machine encrypts its reachable URLs and token to the agent's
// ephemeral X25519 public key so the relay never sees any addresses or credentials.
const crypto = require('node:crypto');
const { GRANT_ROLES } = require('../remote/catalog');

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const HKDF_INFO = Buffer.from('my-agents-pair-v1');
const USER_CODE_RE = /^[A-Z2-9]{4}-[A-Z2-9]{4}$/;

function formatUserCode(raw) {
  const clean = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (clean.length !== 8) return '';
  const formatted = clean.slice(0, 4) + '-' + clean.slice(4);
  return USER_CODE_RE.test(formatted) ? formatted : '';
}

function randomUserCode() {
  const bytes = crypto.randomBytes(8);
  let out = '';
  for (let i = 0; i < 8; i++) out += ALPHABET[bytes[i] % ALPHABET.length];
  return out.slice(0, 4) + '-' + out.slice(4);
}

function generateKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  return {
    publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
    privateKey: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url'),
  };
}

function deriveKey(privateKeyObj, peerPublicKeyObj, salt) {
  const shared = crypto.diffieHellman({ privateKey: privateKeyObj, publicKey: peerPublicKeyObj });
  return Buffer.from(crypto.hkdfSync('sha256', shared, salt, HKDF_INFO, 32));
}

function sealPayload(peerPublicKeyB64, data) {
  const peerPub = crypto.createPublicKey({ key: Buffer.from(peerPublicKeyB64, 'base64url'), format: 'der', type: 'spki' });
  const eph = crypto.generateKeyPairSync('x25519');
  const iv = crypto.randomBytes(12);
  const key = deriveKey(eph.privateKey, peerPub, iv);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(data), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return {
    ephemeralPublicKey: eph.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
    iv: iv.toString('base64url'),
    tag: cipher.getAuthTag().toString('base64url'),
    ciphertext: ciphertext.toString('base64url'),
  };
}

function openPayload(privateKeyB64, envelope) {
  if (!envelope || typeof envelope !== 'object') throw new Error('加密载荷无效');
  const priv = crypto.createPrivateKey({ key: Buffer.from(privateKeyB64, 'base64url'), format: 'der', type: 'pkcs8' });
  const ephPub = crypto.createPublicKey({ key: Buffer.from(envelope.ephemeralPublicKey, 'base64url'), format: 'der', type: 'spki' });
  const iv = Buffer.from(envelope.iv, 'base64url');
  const key = deriveKey(priv, ephPub, iv);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64url'));
  const plain = Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, 'base64url')), decipher.final()]);
  return JSON.parse(plain.toString('utf8'));
}

function createPairRendezvous({ ttlMs = 10 * 60 * 1000, maxEntries = 200, maxPerIpPerMinute = 15, now = Date.now } = {}) {
  const byDevice = new Map();
  const byUser = new Map();
  const rate = new Map(); // ip -> timestamps[]

  function sweep() {
    const ts = now();
    for (const [dc, row] of byDevice) {
      if (row.expiresAt <= ts || (row.consumedAt && ts - row.consumedAt > 60000)) {
        byDevice.delete(dc);
        if (byUser.get(row.userCode) === row) byUser.delete(row.userCode);
      }
    }
    for (const [ip, list] of rate) {
      const fresh = list.filter(t => ts - t < 60000);
      if (fresh.length) rate.set(ip, fresh); else rate.delete(ip);
    }
  }

  function checkRate(ip) {
    const key = String(ip || 'unknown');
    const ts = now();
    const list = (rate.get(key) || []).filter(t => ts - t < 60000);
    if (list.length >= maxPerIpPerMinute) throw Object.assign(new Error('配对请求过于频繁，请一分钟后再试'), { status: 429 });
    list.push(ts);
    rate.set(key, list);
  }

  function start({ name = '', clientHost = '', publicKey = '', role = 'read', remoteAddress = '' } = {}) {
    sweep();
    checkRate(remoteAddress);
    if (byDevice.size >= maxEntries) throw Object.assign(new Error('待审批配对请求过多，请稍后再试'), { status: 429 });
    const cleanName = String(name || '').replace(/[\r\n\0]/g, '').trim().slice(0, 64) || '外部 Agent';
    const cleanHost = String(clientHost || '').replace(/[\r\n\0]/g, '').trim().slice(0, 128);
    const requestedRole = GRANT_ROLES.includes(role) ? role : 'read';
    if (publicKey) {
      try { crypto.createPublicKey({ key: Buffer.from(publicKey, 'base64url'), format: 'der', type: 'spki' }); }
      catch { throw Object.assign(new Error('配对公钥格式无效'), { status: 400 }); }
    }
    let userCode = randomUserCode();
    while (byUser.has(userCode)) userCode = randomUserCode();
    const deviceCode = crypto.randomBytes(24).toString('base64url');
    const createdAt = now(), expiresAt = createdAt + ttlMs;
    const row = {
      deviceCode, userCode, name: cleanName, clientHost: cleanHost, publicKey: publicKey || '',
      requestedRole, remoteAddress: String(remoteAddress || ''), status: 'pending',
      createdAt, expiresAt, payload: null, consumedAt: 0,
    };
    byDevice.set(deviceCode, row);
    byUser.set(userCode, row);
    return { deviceCode, userCode, expiresAt, expiresIn: Math.ceil(ttlMs / 1000) };
  }

  function inspect(code) {
    sweep();
    const formatted = formatUserCode(code);
    const row = formatted && byUser.get(formatted);
    if (!row) return null;
    return {
      userCode: row.userCode, name: row.name, clientHost: row.clientHost,
      requestedRole: row.requestedRole, remoteAddress: row.remoteAddress,
      status: row.status, hasPublicKey: !!row.publicKey, publicKey: row.publicKey,
      createdAt: row.createdAt, expiresAt: row.expiresAt,
      expiresIn: Math.max(0, Math.ceil((row.expiresAt - now()) / 1000)),
    };
  }

  function approve(code, payload) {
    sweep();
    const formatted = formatUserCode(code);
    const row = formatted && byUser.get(formatted);
    if (!row) throw Object.assign(new Error('配对码无效或已过期'), { status: 404 });
    if (row.status !== 'pending') throw Object.assign(new Error(row.status === 'approved' ? '该配对请求已批准' : '该配对请求已处理'), { status: 409 });
    row.status = 'approved';
    row.payload = payload;
    return inspect(formatted);
  }

  function deny(code) {
    sweep();
    const formatted = formatUserCode(code);
    const row = formatted && byUser.get(formatted);
    if (!row) throw Object.assign(new Error('配对码无效或已过期'), { status: 404 });
    if (row.status !== 'pending') return inspect(formatted);
    row.status = 'denied';
    row.payload = null;
    return inspect(formatted);
  }

  function poll(deviceCode) {
    sweep();
    const row = typeof deviceCode === 'string' && byDevice.get(deviceCode);
    if (!row) return { status: 'expired' };
    if (row.status === 'pending') return { status: 'pending', userCode: row.userCode, expiresIn: Math.max(0, Math.ceil((row.expiresAt - now()) / 1000)) };
    if (row.status === 'denied') return { status: 'denied' };
    if (row.consumedAt) return { status: 'consumed' };
    const payload = row.payload;
    row.payload = null;
    row.consumedAt = now();
    return { status: 'approved', ...payload };
  }

  return { start, inspect, approve, deny, poll };
}

module.exports = { createPairRendezvous, formatUserCode, generateKeyPair, sealPayload, openPayload };
