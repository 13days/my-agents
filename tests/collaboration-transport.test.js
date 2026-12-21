const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const { createDirectTransport, encodeInvite, decodeInvite, normalizeOrigin } = require('../core/collaboration/transport');

const newKey = () => crypto.randomBytes(32).toString('base64url');
const peer = origin => ({ origin, id: crypto.randomBytes(16).toString('hex'), key: newKey() });
const status = code => error => error instanceof Error && error.status === code;

async function listen(t, handle) {
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString();
    const reply = await handle(JSON.parse(raw), res, { method: req.method, path: req.url, headers: req.headers, raw });
    if (reply !== undefined) res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(reply));
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  return `http://127.0.0.1:${server.address().port}`;
}

test('direct origins require a literal private, VPN or test IPv4 and an explicit port', () => {
  for (const host of ['10.0.0.1', '172.16.0.1', '172.31.255.254', '192.168.1.8', '100.64.0.1', '100.127.1.2', '127.0.0.1']) {
    assert.equal(normalizeOrigin(host + ':80'), `http://${host}:80`);
    assert.equal(normalizeOrigin(`HTTPS://${host}:443`), `https://${host}:443`);
  }
  for (const input of [null, {}, 'localhost:80', '[::1]:80', '127.1:80', '127.0.0.2:80', '2130706433:80',
    '0177.0.0.1:80', '10.1.2.256:80', '10.0.0.1', '10.0.0.1:0', '10.0.0.1:65536', '10.0.0.1:1\n',
    '169.254.169.254:80', '100.100.100.200:80', '224.0.0.1:80', '0.0.0.0:80', '203.0.113.1:80',
    '172.32.0.1:80', '100.128.0.1:80', 'ftp://10.0.0.1:80', 'http://a:b@10.0.0.1:80',
    ...['/', '/..', '/%2e%2e', '?', '#', '\\evil', '@example.invalid'].map(s => 'http://10.0.0.1:80' + s)]) {
    assert.throws(() => normalizeOrigin(input), status(400));
  }
});

test('only dedicated invites with canonical id and key round-trip; no extra peer fields', () => {
  const p = peer('127.0.0.1:65535');
  const code = encodeInvite({ ...p, owner: true });
  assert.match(code, /^ma-collab-v1\.[\w-]+$/);
  assert.deepEqual(decodeInvite(code), { ...p, origin: 'http://' + p.origin });
  for (const bad of [null, p, p.origin, JSON.stringify(p), code + '=', code.slice(0, -1), code.replace('v1', 'v2'), 'x'.repeat(1024)]) {
    assert.throws(() => decodeInvite(bad), status(400));
  }
  for (const patch of [{ id: p.id.slice(1) }, { id: 'g'.repeat(32) }, { key: p.key + '=' }, { key: 'A'.repeat(42) + 'B' },
    { key: p.key.slice(1) }, { origin: 'localhost:80' }]) {
    assert.throws(() => encodeInvite({ ...p, ...patch }), status(400));
  }
});

test('join uses the captured key for its encrypted reply; subsequent traffic uses the rotated key', async t => {
  const a = createDirectTransport(), b = createDirectTransport();
  const requests = [], replies = [], lookups = [], calls = [];
  let key;
  const next = newKey();
  const origin = await listen(t, async (box, res, wire) => {
    requests.push(wire);
    const reply = await b.receive(box, id => { lookups.push(id); return key; }, async (id, payload) => {
      calls.push([id, payload]);
      if (payload.action === 'join') {
        key = next;
        return { key: next };
      }
      return { error: 'not allowed', status: 403 };
    });
    replies.push(reply);
    return reply;
  });
  const p = peer(origin);
  key = p.key;
  const join = { action: 'join', value: 'synthetic-join-secret' };
  assert.deepEqual(await a.send(decodeInvite(encodeInvite(p)), join), { key: next });
  assert.deepEqual(await a.send({ ...p, key: next }, [null, false]), { error: 'not allowed', status: 403 });
  assert.deepEqual(lookups, [p.id, p.id]);
  assert.deepEqual(calls, [[p.id, join], [p.id, [null, false]]]);
  for (const { method, path, headers } of requests) {
    assert.equal(method, 'POST');
    assert.equal(path, '/api/collaboration/wire');
    assert.equal(headers['content-type'], 'application/json');
    assert.equal(headers.authorization, undefined);
  }
  const traffic = JSON.stringify({ requests, replies });
  for (const secret of [p.key, next, join.value, 'not allowed']) assert.ok(!traffic.includes(secret));
});

test('both peers can initiate a request, and revoked or stale credentials cannot dispatch', async t => {
  const a = createDirectTransport(), b = createDirectTransport();
  const { id, key } = peer();
  let active = key, calls = 0;
  const address = transport => listen(t, async (box, res) => {
    try {
      return await transport.receive(box, lookupId => lookupId === id ? active : undefined, async (_, value) => {
        calls++;
        return value;
      });
    } catch (error) {
      res.writeHead(error.status).end('private remote diagnostics');
    }
  });
  const left = { id, key, origin: await address(a) }, right = { id, key, origin: await address(b) };
  assert.deepEqual(await Promise.all([a.send(right, 'to B'), b.send(left, 'to A')]), ['to B', 'to A']);
  active = newKey();
  await assert.rejects(a.send(right, 'old key'), status(502));
  active = undefined;
  await assert.rejects(b.send(left, 'revoked'), status(410));
  assert.equal(calls, 2);
});

// An independent producer exercises the v1 wire format without thousands of HTTP requests.
function packet({ id, key }, at = 1_000_000) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(key, 'base64url'), iv);
  cipher.setAAD(Buffer.from(`my-agents/collaboration/v1:request:${id}:${at}`));
  const body = Buffer.concat([cipher.update('null'), cipher.final()]);
  return { v: 1, id, at, iv: iv.toString('base64url'), tag: cipher.getAuthTag().toString('base64url'), body: body.toString('base64url') };
}

test('bad authentication, malformed, expired and future packets do not dispatch or consume the valid nonce', async () => {
  const p = peer(), box = packet(p);
  const b = createDirectTransport({ now: () => box.at });
  let calls = 0;
  const receive = (message, lookup = () => p.key) => b.receive(message, lookup, async () => ++calls);
  await assert.rejects(receive(box, () => undefined), status(410));
  await assert.rejects(receive(box, newKey), status(403));
  for (const bad of [null, {}, { ...box, v: 2 }, { ...box, extra: true }, { ...box, id: peer().id },
    { ...box, at: box.at + 1 }, { ...box, iv: packet(p).iv }, { ...box, body: 'AAAAAA' },
    { ...box, tag: packet(p).tag }, { ...box, tag: box.tag + '=' }, { ...box, body: 'A'.repeat(350000) },
    packet(p, box.at - 60_001), packet(p, box.at + 60_001)]) {
    await assert.rejects(receive(bad), error => error instanceof Error && error.status >= 400);
  }
  assert.equal(calls, 0);
  await receive(box);
  assert.equal(calls, 1);
});

test('replay cannot enter dispatch concurrently or after a failed or timed-out dispatch', async t => {
  const p = peer(), box = packet(p);
  const b = createDirectTransport({ now: () => box.at });
  let calls = 0, finish, expire;
  const receive = msg => b.receive(msg, () => p.key, () => {
    calls++;
    return new Promise((resolve, reject) => { finish = reject; });
  });
  const first = receive(box);
  await assert.rejects(receive(box), status(409));
  finish(new Error(p.key));
  await assert.rejects(first, error => error.status === 500 && !String(error).includes(p.key));
  await assert.rejects(receive(box), status(409));
  const timeout = setTimeout;
  t.mock.method(global, 'setTimeout', (fn, ms, ...args) => {
    expire = fn;
    return timeout(fn, ms, ...args);
  });
  const other = packet(p);
  const pending = receive(other);
  expire();
  await assert.rejects(pending, status(504));
  await assert.rejects(receive(other), status(409));
  assert.equal(calls, 2);
});

test('full receipt cache fails closed through the skew window and does not reopen on clock rollback', async () => {
  let now = 1_000_000, calls = 0;
  const p = peer(), b = createDirectTransport({ now: () => now });
  const receive = msg => b.receive(msg, () => p.key, async () => ++calls);
  const first = packet(p, now + 60_000);
  await receive(first);
  for (let i = 1; i < 4096; ++i) await receive(packet(p, now));
  await assert.rejects(receive(packet(p, now)), status(429));
  now += 120_000;
  await assert.rejects(receive(first), status(409));
  await receive(packet(p, ++now));
  now = first.at;
  await assert.rejects(receive(first));
  assert.equal(calls, 4097);
});

test('a response must authenticate the direction and exact request, not just the peer', async t => {
  const a = createDirectTransport(), b = createDirectTransport();
  let oldReply, mode;
  const p = peer(await listen(t, async box => {
    if (mode === 'reflect') return box;
    if (mode === 'reuse') return oldReply;
    const reply = await b.receive(box, () => p.key, async () => false);
    if (mode === 'tamper') return { ...reply, id: peer().id };
    oldReply = reply;
    return reply;
  }));
  assert.equal(await a.send(p, null), false);
  for (mode of ['reflect', 'reuse', 'tamper']) await assert.rejects(a.send(p, null), status(502));
  await assert.rejects(b.receive(oldReply, () => p.key, async () => true), status(403));
});

test('256 KiB is the UTF-8 JSON bound in both directions, before base64 expansion', async t => {
  const a = createDirectTransport(), b = createDirectTransport();
  const exact = '好'.repeat(87380) + 'ab';
  const sizes = [];
  const p = peer(await listen(t, (box, res, wire) => {
    sizes.push(Buffer.byteLength(wire.raw));
    return b.receive(box, () => p.key, async (id, data) => data);
  }));
  assert.equal(await a.send(p, exact), exact);
  await assert.rejects(a.send(p, exact + 'x'), status(413));
  await assert.rejects(a.send(p, 1n), status(400));
  assert.equal(sizes.length, 1);
  assert.ok(sizes[0] < 512 * 1024);
  await assert.rejects(b.receive(packet(p, Date.now()), () => p.key, async () => exact + 'x'), status(413));
});

test('no redirects, retries or remote error text; only HTTP 410 signals a missing grant', { timeout: 3000 }, async t => {
  const a = createDirectTransport();
  const secret = 'forbidden-remote-diagnostics';
  let calls = 0, mode;
  const p = peer(await listen(t, (box, res) => {
    calls++;
    if (mode === 'disconnect') res.destroy();
    else if (mode === 'redirect') res.writeHead(307, { location: p.origin + '/other' }).end(secret);
    else if (mode === 'upgrade') res.writeHead(101, { connection: 'Upgrade', upgrade: 'example' }).end();
    else if (mode === 'declared') res.writeHead(200, { 'content-length': 1000000 }).flushHeaders();
    else if (mode === 'chunked') { res.writeHead(200); res.write('x'.repeat(512 * 1024)); }
    else res.writeHead(mode).end(secret);
  }));
  const cases = [410, 500, 200, 'disconnect', 'redirect', 'upgrade', 'declared', 'chunked'];
  for (mode of cases) {
    await assert.rejects(a.send(p, {}), error => error.status === (mode === 410 ? 410 : 502) && !String(error).includes(secret));
  }
  assert.equal(calls, cases.length);
});

test('a partial HTTP response cannot extend the absolute deadline or trigger a second POST', async t => {
  const a = createDirectTransport();
  let calls = 0, expire;
  const p = peer(await listen(t, (box, res) => {
    calls++;
    res.write('{');
    setImmediate(expire);
  }));
  const timeout = setTimeout;
  t.mock.method(global, 'setTimeout', (fn, ms, ...args) => {
    if (ms >= 1000) expire = fn;
    return timeout(fn, ms, ...args);
  });
  await assert.rejects(a.send(p, {}), status(504));
  assert.equal(calls, 1);
});
