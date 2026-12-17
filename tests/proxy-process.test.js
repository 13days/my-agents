'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomBytes } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { buffer, text } = require('node:stream/consumers');
const { setTimeout: delay } = require('node:timers/promises');
const { createProxyProcess } = require('../core/proxy-process');
const { buildInfo } = require('../core/build-info');
const { createRouter } = require('../proxy-router');
const { createCodexProxy } = require('../engines/codex/proxy');

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxy-process-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections?.(); });
  return server.address().port;
}
function service(t, options) {
  const proxy = createProxyProcess(options);
  t.after(() => proxy.stop({ timeoutMs: 2000 }));
  return proxy;
}
async function until(predicate) {
  const end = Date.now() + 5000;
  while (!predicate()) {
    assert.ok(Date.now() < end, 'timed out waiting for proxy state');
    await delay(10);
  }
}
function open(proxy, port, options = {}, data = '') {
  return new Promise((resolve, reject) => {
    const req = proxy.request({ protocol: 'http:', hostname: '127.0.0.1', port, path: '/',
      method: 'POST', timeout: 5000, ...options }, resolve);
    req.on('error', error => reject(Object.assign(error, { connected: !!req.connected })));
    req.end(data);
  });
}

test('lazy fork streams a real SSE response before EOF and preserves binary upload frames', async t => {
  const proxy = service(t);
  const body = randomBytes(2 * 1024 * 1024 + 7);
  let received, finish;
  const port = await listen(t, http.createServer(async (req, res) => {
    received = await buffer(req);
    res.writeHead(201, { 'content-type': 'text/event-stream', 'x-test': req.url });
    res.write('data: 你好\n\n');
    finish = () => res.end('data: [DONE]\n\n');
  }));
  assert.equal(proxy.processStatus().state, 'idle');
  assert.equal(proxy.processStatus().pid, null);
  const response = await open(proxy, port, { path: '/events?q=1', headers: { 'content-length': body.length } }, body);
  const status = proxy.processStatus();
  assert.equal(status.ready, true);
  assert.ok(status.pid > 0 && status.pid !== process.pid);
  assert.equal(status.generation, 1);
  assert.equal(status.active, 1);
  assert.equal(status.build.gitCommit, buildInfo.gitCommit);
  assert.equal(status.build.protocolVersion, buildInfo.protocolVersion);
  assert.notEqual(status.build.startedAt, buildInfo.startedAt);
  assert.deepEqual(received, body);
  assert.equal(response.statusCode, 201);
  assert.equal(response.headers['x-test'], '/events?q=1');
  const chunks = response[Symbol.asyncIterator]();
  assert.equal((await chunks.next()).value.toString(), 'data: 你好\n\n');
  assert.equal(response.complete, false);
  finish();
  assert.equal((await chunks.next()).value.toString(), 'data: [DONE]\n\n');
  assert.equal((await chunks.next()).done, true);
  assert.equal(response.complete, true);
  assert.equal(proxy.processStatus().active, 0);
});

test('a stalled reader has bounded buffering, does not block peers, and resumes byte-exactly', async t => {
  const proxy = service(t, { maxActive: 2 });
  const body = randomBytes(4 * 1024 * 1024);
  let unblock;
  const port = await listen(t, http.createServer((req, res) => {
    req.resume();
    if (req.url === '/slow') return res.end(body);
    res.write('first');
    unblock = () => res.end('last');
  }));
  const [slow, fast] = await Promise.all([open(proxy, port, { path: '/slow' }), open(proxy, port)]);
  assert.equal(proxy.processStatus().generation, 1);
  await assert.rejects(open(proxy, port), { delivery: 'not_sent' });
  unblock();
  assert.equal(await text(fast), 'firstlast');
  await until(() => slow.readableLength >= 65536);
  assert.ok(slow.readableLength <= 5 * 65536, 'bounded by the high water mark plus IPC window');
  assert.equal(proxy.processStatus().active, 1);
  assert.deepEqual(await buffer(slow), body);
  assert.equal(proxy.processStatus().active, 0);
});

test('real HTTPS verifies a local CA and applies the normal request path', async t => {
  const dir = tmp(t), cert = path.join(dir, 'cert.pem'), key = path.join(dir, 'key.pem');
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', cert], { stdio: 'ignore' });
  } catch (error) {
    if (error.code === 'ENOENT') return t.skip('openssl unavailable');
    throw error;
  }
  const port = await listen(t, https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) },
    (req, res) => { req.resume(); res.end(req.socket.encrypted ? 'tls' : 'clear'); }));
  const proxy = service(t);
  const saved = process.env.NODE_EXTRA_CA_CERTS;
  try {
    process.env.NODE_EXTRA_CA_CERTS = cert;
    await proxy.start();
  } finally {
    if (saved === undefined) delete process.env.NODE_EXTRA_CA_CERTS;
    else process.env.NODE_EXTRA_CA_CERTS = saved;
  }
  assert.equal(await text(await open(proxy, port, { protocol: 'https:' })), 'tls');
});

test('worker distinguishes a stalled TLS handshake from an idle connected POST', async t => {
  const proxy = service(t);
  const tlsPort = await listen(t, net.createServer(socket => socket.resume()));
  const port = await listen(t, http.createServer(req => req.resume()));
  await assert.rejects(open(proxy, tlsPort, { protocol: 'https:', connectTimeout: 100 }), { code: 'ETIMEDOUT', connected: false });
  await assert.rejects(open(proxy, port, { timeout: 150 }), { code: 'ETIMEDOUT', connected: true });
  assert.equal(proxy.processStatus().ready, true);
  assert.equal(proxy.processStatus().active, 0);
});

test('drain blocks admissions, rolls back on timeout, waits for EOF on restart and stop', async t => {
  const proxy = service(t);
  let finish, hits = 0;
  const port = await listen(t, http.createServer((req, res) => {
    hits++; req.resume(); res.write('a'); finish = () => res.end('b');
  }));
  const response = await open(proxy, port);
  const first = proxy.processStatus();
  await assert.rejects(proxy.restart({ timeoutMs: 20 }), { code: 'ERR_PROXY_BUSY' });
  assert.equal(proxy.processStatus().pid, first.pid);
  assert.equal(proxy.processStatus().ready, true);
  const restarting = proxy.restart();
  assert.equal(proxy.processStatus().draining, true);
  await assert.rejects(proxy.stop(), { code: 'ERR_PROXY_BUSY' });
  await assert.rejects(open(proxy, port), { delivery: 'not_sent' });
  finish();
  assert.equal(await text(response), 'ab');
  const next = await restarting;
  assert.ok(next.ready && next.pid !== first.pid);
  assert.equal(next.generation, first.generation + 1);
  assert.notEqual(next.build.startedAt, first.build.startedAt);
  const last = await open(proxy, port);
  const stopping = proxy.stop();
  assert.equal(proxy.processStatus().active, 1);
  finish();
  assert.equal(await text(last), 'ab');
  await stopping;
  assert.equal(proxy.processStatus().state, 'stopped');
  assert.equal(proxy.processStatus().pid, null);
  await assert.rejects(open(proxy, port), { delivery: 'not_sent' });
  assert.equal(hits, 2);
});

for (const mismatch of ['protocol', 'build']) {
  test(`incompatible ${mismatch} handshake fails closed before any credentials cross IPC`, async t => {
    const dir = tmp(t), workerPath = path.join(dir, 'incompatible.cjs');
    const handshake = { type: 'ready', protocol: mismatch === 'protocol' ? 999 : 1,
      build: { protocolVersion: mismatch === 'build' ? -1 : buildInfo.protocolVersion } };
    const received = path.join(dir, 'received');
    fs.writeFileSync(workerPath, `process.on('message', () => require('fs').writeFileSync(${JSON.stringify(received)}, '1'));
      process.send(${JSON.stringify(handshake)});`);
    const proxy = service(t, { workerPath });
    const result = open(proxy, 1, { headers: { authorization: 'secret' } });
    await assert.rejects(result, { delivery: 'not_sent' });
    assert.equal(proxy.processStatus().failed, true);
    assert.match(proxy.processStatus().lastError, /协议版本/);
    assert.ok(!JSON.stringify(proxy.processStatus()).includes('secret'));
    await proxy.stop();
    assert.equal(fs.existsSync(received), false);
  });
}

async function adapters(t, handler) {
  const proxy = service(t);
  const port = await listen(t, http.createServer(handler));
  const base = `http://127.0.0.1:${port}`;
  const captures = [], rejections = [], resolutions = [];
  const options = { request: proxy, record: (...args) => captures.push(args) };
  const router = createRouter({ ...options, dir: tmp(t), port: 0 });
  router.save({ mode: 'failover', accounts: ['first', 'backup'].map(id => ({ id, name: id, url: base + '/' + id, token: id })) });
  const codex = createCodexProxy({ ...options, relay: {
    token: 'pool', rejected: route => rejections.push(route.id),
    resolve: async (_mode, _session, excluded) => {
      const id = excluded.length ? 'backup' : 'first';
      resolutions.push(id);
      return { id, accountId: id, upstream: base + '/' + id, headers: { authorization: 'Bearer ' + id } };
    },
  } });
  const local = await listen(t, http.createServer((req, res) =>
    req.url.startsWith('/v1/') ? router.handle(req, res) : codex.handle(req, res)));
  const call = (engine, signal = AbortSignal.timeout(5000)) => fetch('http://127.0.0.1:' + local +
    (engine === 'codex' ? '/backend-api/codex/responses' : '/v1/messages'), {
    method: 'POST', headers: { authorization: 'Bearer pool', 'session-id': 'thread' },
    body: '{"model":"test","stream":true}', signal,
  });
  return { proxy, router, codex, call, captures, rejections, resolutions };
}

test('catalog fetch follows redirects and decodes gzip in the worker, but caching and captures stay local', async t => {
  const hits = [];
  const f = await adapters(t, (req, res) => {
    hits.push([req.url, req.headers.authorization]);
    if (req.url.endsWith('/v1/models')) return res.writeHead(302, { location: '/catalog' }).end();
    res.writeHead(200, { 'content-encoding': 'gzip' });
    res.end(require('node:zlib').gzipSync('{"data":[{"id":"discovered"}]}'));
  });
  await f.proxy.stop();
  const models = () => f.router.models({ accountId: 'first' });
  assert.equal((await models()).available, false);
  assert.equal(hits.length, 0);
  await f.proxy.start();
  const [a, b] = await Promise.all([models(), models()]);
  assert.deepEqual(a.models, [{ id: 'discovered', name: 'discovered' }]);
  assert.deepEqual(a, b);
  assert.deepEqual(hits, [['/first/v1/models', 'Bearer first'], ['/catalog', 'Bearer first']]);
  assert.deepEqual(f.captures.map(c => c[1]), [503, 200]);
  assert.equal(f.proxy.processStatus().active, 0);
});

test('an unavailable child does not cool an account or route through an alternate egress', async t => {
  let hits = 0;
  const f = await adapters(t, (req, res) => { hits++; res.end('unexpected'); });
  await f.proxy.stop();
  for (const engine of ['claude', 'codex']) {
    const r = await f.call(engine);
    assert.equal(r.status, 503);
    await r.text();
  }
  assert.deepEqual(f.resolutions, ['first']);
  assert.deepEqual(f.rejections, []);
  assert.equal(f.router.status().accounts[0].cooldownUntil, undefined);
  assert.equal(hits, 0);
});

test('a crash after upstream receipt cannot replay either adapter, then a fresh generation serves new work', async t => {
  let hits = 0;
  const f = await adapters(t, async (req, res) => {
    await text(req);
    if (++hits > 2) res.end('next');
  });
  const requests = Promise.all([f.call('claude'), f.call('codex')]);
  await until(() => hits === 2);
  const before = f.proxy.processStatus();
  assert.equal(before.active, 2);
  process.kill(before.pid, 'SIGKILL');
  for (const response of await requests) {
    assert.equal(response.status, 422);
    assert.match(await response.text(), /未自动重发/);
  }
  await until(() => f.proxy.processStatus().ready);
  const after = f.proxy.processStatus();
  assert.equal(after.generation, before.generation + 1);
  assert.notEqual(after.pid, before.pid);
  assert.equal(after.active, 0);
  assert.equal(hits, 2);
  assert.deepEqual(f.captures.map(c => c[1]), [422, 422]);
  assert.deepEqual(f.resolutions, ['first']);
  assert.deepEqual(f.rejections, []);
  assert.equal(f.router.status().accounts[0].cooldownUntil, undefined);
  assert.equal(await (await f.call('codex')).text(), 'next');
  assert.equal(hits, 3);
});

test('a lost worker during SSE closes the downstream without a successful EOF or retry', async t => {
  let hits = 0;
  const f = await adapters(t, (req, res) => {
    hits++; req.resume();
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: start\n\n');
  });
  const response = await f.call('codex');
  const reader = response.body.getReader();
  assert.equal(Buffer.from((await reader.read()).value).toString(), 'data: start\n\n');
  process.kill(f.proxy.processStatus().pid, 'SIGKILL');
  await assert.rejects(reader.read());
  await until(() => f.captures.length === 1);
  assert.equal(hits, 1);
  assert.deepEqual(f.rejections, []);
  assert.equal(f.captures[0][4].toString(), 'data: start\n\n');
  assert.equal(f.captures[0].at(-1).incomplete, true);
});

test('complete 429s still fail over; truncated rejections never do', async t => {
  const hits = [];
  const f = await adapters(t, (req, res) => {
    req.resume(); hits.push(req.headers.authorization);
    if (req.url.endsWith('/responses')) {
      res.writeHead(429, { 'content-length': 100, connection: 'close' }); res.end('partial');
    } else if (req.url.startsWith('/first/')) { res.writeHead(429); res.end('retry'); }
    else res.end('ok');
  });
  assert.equal(await (await f.call('claude')).text(), 'ok');
  const result = await f.call('codex');
  assert.equal(result.status, 422);
  assert.match(await result.text(), /未自动重发/);
  assert.deepEqual(hits, ['Bearer first', 'Bearer backup', 'Bearer first']);
  assert.deepEqual(f.captures.map(c => [c[1], c[4].toString(), !!c.at(-1).incomplete]),
    [[429, 'retry', false], [200, 'ok', false], [429, 'partial', true]]);
  assert.deepEqual(f.rejections, []);
});

test('client disconnect before headers and mid-stream releases upstream sockets and request slots', async t => {
  let hits = 0, closed = 0;
  const f = await adapters(t, (req, res) => {
    hits++; req.resume(); res.on('close', () => closed++);
    if (req.url.endsWith('/responses')) {
      res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: partial\n\n');
    }
  });
  const before = new AbortController();
  const waiting = f.call('claude', before.signal);
  await until(() => hits === 1);
  before.abort();
  await assert.rejects(waiting, { name: 'AbortError' });
  await until(() => closed === 1);
  const during = new AbortController();
  const response = await f.call('codex', during.signal);
  const reader = response.body.getReader();
  assert.equal(Buffer.from((await reader.read()).value).toString(), 'data: partial\n\n');
  during.abort();
  await assert.rejects(reader.read());
  await until(() => closed === 2 && f.captures.length === 2);
  assert.equal(f.proxy.processStatus().active, 0);
  assert.equal(f.codex.sessions()[0].running, false);
  assert.deepEqual(f.captures.map(c => [c[1], c.at(-1).incomplete]), [[499, true], [200, true]]);
  assert.equal(hits, 2);
});
