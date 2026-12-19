const crypto = require('crypto');

// Use ephemeral X25519 keys for the credential payload in addition to cluster
// authentication. The cluster bearer token itself can travel over ws://; it
// must not be sufficient to decrypt a recorded credential exchange.
const WINDOW_MS = 60_000;

function createAccountTransport(secret, { now = Date.now, maxReceipts = 16384 } = {}) {
  // One cache per ephemeral key, shared by every credential RPC. Only record
  // authenticated deliveries. Never evict a live receipt under pressure.
  const receipts = new Map();
  let highWater = 0;
  function remember(id, timestamp) {
    highWater = Math.max(highWater, now());
    if (timestamp !== undefined && (!Number.isSafeInteger(timestamp) || Math.abs(timestamp - highWater) > WINDOW_MS)) {
      throw new Error('共享账号交换消息超出时效，请核对节点时间');
    }
    // A sender up to one window ahead may still be valid two windows later.
    for (const [key, until] of receipts) {
      if (until >= highWater) break;
      receipts.delete(key);
    }
    if (receipts.has(id)) throw new Error('共享账号交换消息重复');
    if (receipts.size >= maxReceipts) throw new Error('共享账号交换回执达到容量上限');
    receipts.set(id, highWater + 2 * WINDOW_MS);
  }

  const pair = crypto.generateKeyPairSync('x25519');
  const publicKey = pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  function keyFor(encoded) {
    if (typeof encoded !== 'string' || encoded.length > 256) throw new Error('共享账号交换密钥无效');
    const remote = crypto.createPublicKey({ key: Buffer.from(encoded, 'base64'), format: 'der', type: 'spki' });
    if (remote.asymmetricKeyType !== 'x25519') throw new Error('共享账号交换密钥无效');
    const key = crypto.diffieHellman({ privateKey: pair.privateKey, publicKey: remote });
    return crypto.hkdfSync('sha256', key, Buffer.from(secret), Buffer.from('my-agents/credential-exchange/v1'), 32);
  }
  function seal(value, remote, purpose) {
    const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', keyFor(remote), iv);
    // A non-JSON prefix keeps versioned envelopes distinct from any legacy JSON value.
    const text = purpose ? 'v2\n' + JSON.stringify({ purpose, to: remote, at: now(), value }) : JSON.stringify(value);
    const body = Buffer.concat([cipher.update(text), cipher.final()]);
    return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), body: body.toString('base64') };
  }
  function open(box, remote, purpose) {
    let value, timestamp, id;
    try {
      if (!box || typeof box.body !== 'string' || box.body.length > 12 * 1024 * 1024 ||
          typeof box.iv !== 'string' || box.iv.length !== 16 || typeof box.tag !== 'string' || box.tag.length !== 24) throw new Error();
      const iv = Buffer.from(box.iv, 'base64'), tag = Buffer.from(box.tag, 'base64');
      if (iv.length !== 12 || tag.length !== 16) throw new Error();
      const cipher = crypto.createDecipheriv('aes-256-gcm', keyFor(remote), iv);
      cipher.setAuthTag(tag);
      const text = Buffer.concat([cipher.update(Buffer.from(box.body, 'base64')), cipher.final()]).toString();
      if (purpose) {
        if (!text.startsWith('v2\n')) throw new Error();
        const message = JSON.parse(text.slice(3));
        if (message.to !== publicKey || message.purpose !== purpose || !Number.isSafeInteger(message.at)) throw new Error();
        timestamp = message.at;
        value = message.value;
      } else value = JSON.parse(text);
      id = iv.toString('base64');
    } catch { throw new Error('共享账号交换解密失败'); }
    remember(id, timestamp);
    return value;
  }

  // Old peers advertise only publicKey. Reply in kind during rolling upgrades.
  const identity = () => ({ publicKey, credentialVersion: 2 });
  function packet(value, peer, purpose) {
    if (peer.credentialVersion === undefined) return { publicKey, sealed: seal(value, peer.publicKey) };
    if (peer.credentialVersion !== 2 || !purpose) throw new Error('共享账号交换协议不匹配');
    return { ...identity(), sealed: seal(value, peer.publicKey, purpose) };
  }
  function receive(message, purpose, expected) {
    const { publicKey: remote, credentialVersion, sealed } = message;
    if ((expected && (remote !== expected.publicKey || credentialVersion !== expected.credentialVersion)) ||
        (credentialVersion !== undefined && (credentialVersion !== 2 || !purpose))) throw new Error('共享账号交换协议不匹配');
    return open(sealed, remote, credentialVersion === 2 ? purpose : undefined);
  }
  return { publicKey, seal, open, identity, packet, receive };
}
module.exports = { createAccountTransport };
