const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os'), http = require('node:http');
const { EventEmitter } = require('node:events'), { PassThrough } = require('node:stream');
const { createCodexProxy, codexRelayConfig, codexCredentials, RELAY_TOKEN_ENV } = require('../engines/codex/proxy');
const { createCodexEngine } = require('../engines/codex');
const { createRegistry } = require('../core/registry');
const { createLocalHost } = require('../hosts/local');
const { createPeer } = require('../node/rpc');
const { pairTransports } = require('../node/transports');
const { serveNode } = require('../node/agent');
const { attachRemoteNode } = require('../node/remote');

const AUTH = { tokens: { access_token: 'mac-access', account_id: 'acct-1', refresh_token: 'never-sent' }, OPENAI_API_KEY: 'sk-mac' };

// A proxy whose upstream records the headers it was sent and answers 200.
async function proxyWith(relay, status = 200, liveEffort) {
  const sent = [];
  const https = { request(options, onResponse) {
    sent.push(options);
    const req = new PassThrough();
    req.setTimeout = () => {};
    req.on('finish', () => { const res = new PassThrough(); Object.assign(res, { statusCode: status, headers: { 'content-type': 'application/json' }, complete: true }); onResponse(res); res.end('{}'); });
    return req;
  } };
  const proxy = createCodexProxy({ request: { http, https }, relay, liveEffort });
  const server = http.createServer(proxy.handle);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { sent, url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

test('the relay token is swapped for this machine\'s Codex login; other callers keep their own', async t => {
  let auth = AUTH;
  const p = await proxyWith({ token: 'relay-secret', credentials: mode => codexCredentials(auth, mode) });
  t.after(p.close);
  const post = (path, authorization) => fetch(p.url + path, { method: 'POST', headers: { authorization, 'session-id': 'thread-1' }, body: '{"model":"gpt"}' });

  assert.equal((await post('/backend-api/codex/responses', 'Bearer relay-secret')).status, 200);
  assert.equal(p.sent[0].headers.authorization, 'Bearer mac-access');
  assert.equal(p.sent[0].headers['chatgpt-account-id'], 'acct-1');
  assert.ok(!JSON.stringify(p.sent[0].headers).includes('never-sent'), 'the refresh token is never sent to a model endpoint');

  assert.equal((await post('/codex-openai/v1/responses', 'Bearer relay-secret')).status, 200);
  assert.equal(p.sent[1].headers.authorization, 'Bearer sk-mac');

  assert.equal((await post('/backend-api/codex/responses', 'Bearer own-login')).status, 200);
  assert.equal(p.sent[2].headers.authorization, 'Bearer own-login', 'local Codex runs pass through untouched');
  assert.equal(p.sent[2].headers['chatgpt-account-id'], undefined);

  auth = {};
  const refused = await post('/backend-api/codex/responses', 'Bearer relay-secret');
  assert.equal(refused.status, 401);
  assert.match((await refused.json()).error.message, /未登录/);
  assert.equal(p.sent.length, 3);
});

test('a routed Codex session on a node uses the relay provider and token, not its own login', async t => {
  const spawned = [];
  const host = { ...createLocalHost(), spawn(cli, args, options) {
    spawned.push({ args, env: options.env });
    const child = new EventEmitter();
    Object.assign(child, { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill() {} });
    setImmediate(() => { child.stdout.end(); child.emit('close', 0); child.emit('exit', 0); });
    return child;
  } };
  const engine = createCodexEngine({ sessions: { pathFor: () => '', provider: () => '' }, capture: () => ({ config: ['model_provider="local-capture"'] }), env: { ...process.env, CODEX_CLI: '/usr/bin/true' } });
  const [hubSide, nodeSide] = pairTransports();
  serveNode({ peer: createPeer(nodeSide), host, engines: [engine], id: 'devbox' });
  const registry = createRegistry({ defaultEngine: 'codex' });
  registry.addNode({ id: 'local', host: createLocalHost() });
  const route = Object.assign(() => ({ MY_AGENTS_CODEX_BASE: '/backend-api/codex', [RELAY_TOKEN_ENV]: 'relay-secret' }), { accounts: false });
  await attachRemoteNode({ peer: createPeer(hubSide), registry, routing: { target: 'http://127.0.0.1:9', engines: { codex: route } }, log: { warn() {} } });
  t.after(() => hubSide.close());
  const adapter = registry.adapter('codex', 'devbox');
  assert.equal(adapter.capabilities.capture, true);
  assert.equal(adapter.capabilities.accounts, false, 'Codex has no account picker');

  const noop = () => {};
  const session = await adapter.open({ emit: noop, onIdle: noop, onClosed: noop, cwd: os.tmpdir() });
  assert.equal(session.routed, true);
  session.submit('turn-1', { prompt: 'hi' });
  const until = async check => { const end = Date.now() + 2000; while (!check()) { if (Date.now() > end) throw new Error('timeout'); await new Promise(r => setTimeout(r, 5)); } };
  await until(() => spawned.length);
  const { args, env } = spawned[0];
  const provider = args.find(arg => arg.startsWith('model_providers.panel='));
  assert.match(provider, /base_url="http:\/\/127\.0\.0\.1:\d+\/backend-api\/codex"/, 'Codex talks to the node-local relay');
  assert.match(provider, /"x-my-agents-effort"="auto"/);
  assert.match(provider, new RegExp(`env_key="${RELAY_TOKEN_ENV}",requires_openai_auth=false`));
  assert.ok(!args.includes('model_provider="local-capture"'), 'the node\'s own capture setting does not apply');
  assert.equal(env[RELAY_TOKEN_ENV], 'relay-secret');
  assert.ok(env.NO_PROXY.split(',').includes('127.0.0.1'));
});

test('Codex can use another panel login and fail over authentication rejections before streaming', async t => {
  const rejected = await proxyWith({ token: 'owner-a', credentials: mode => codexCredentials(AUTH, mode) }, 401);
  const accepted = await proxyWith({ token: 'owner-b', credentials: mode => codexCredentials(AUTH, mode) });
  const selected = [];
  const coordinator = await proxyWith({ token: 'coordinator', credentials: () => null, resolve: async (_mode, _session, excluded = []) => {
    selected.push(excluded);
    return excluded.includes('a') ? { id: 'b', url: accepted.url, token: 'owner-b' } : { id: 'a', url: rejected.url, token: 'owner-a' };
  } });
  t.after(() => { rejected.close(); accepted.close(); coordinator.close(); });
  const response = await fetch(coordinator.url + '/backend-api/codex/responses', { method: 'POST', headers: { authorization: 'Bearer coordinator', 'session-id': 'remote-thread' }, body: '{"model":"gpt"}' });
  assert.equal(response.status, 200); await response.text();
  assert.equal(coordinator.sent.length, 0, 'coordinator never needs an upstream login');
  assert.equal(rejected.sent.length, 1); assert.equal(accepted.sent.length, 1);
  assert.equal(accepted.sent[0].headers.authorization, 'Bearer mac-access');
  assert.equal(accepted.sent[0].headers['x-my-agents-local-account'], undefined);
  assert.deepEqual(selected, [[], ['a']]);
});

test('expired CLI access tokens are excluded from account sharing without changing login files', () => {
  const jwt = exp => ['header', Buffer.from(JSON.stringify({ exp })).toString('base64url'), 'signature'].join('.');
  const auth = { tokens: { access_token: jwt(Math.floor(Date.now() / 1000) - 60), refresh_token: 'owner-only' } };
  assert.equal(codexCredentials(auth, 'chatgpt'), null);
  auth.tokens.access_token = jwt(Math.floor(Date.now() / 1000) + 3600);
  assert.ok(codexCredentials(auth, 'chatgpt').authorization);
  assert.equal(auth.tokens.refresh_token, 'owner-only');
});

test('a node without its own Codex login uses replicated credentials directly', async t => {
  const p = await proxyWith({ token: 'worker-token', credentials: () => null, resolve: async () => ({ id: 'shared-account', headers: { authorization: 'Bearer replicated-access', 'chatgpt-account-id': 'same-shared-account' } }) });
  t.after(p.close);
  const response = await fetch(p.url + '/backend-api/codex/responses', { method: 'POST', headers: { authorization: 'Bearer worker-token' }, body: '{"model":"gpt"}' });
  assert.equal(response.status, 200); await response.text();
  assert.equal(p.sent[0].headers.authorization, 'Bearer replicated-access');
  assert.equal(p.sent[0].headers['chatgpt-account-id'], 'same-shared-account');
});

test('a subscription quota rejection tries another account before sending response bytes', async t => {
  const limited = await proxyWith({ token: 'limited', credentials: mode => codexCredentials(AUTH, mode) }, 429);
  const ready = await proxyWith({ token: 'ready', credentials: mode => codexCredentials(AUTH, mode) });
  const coordinator = await proxyWith({ token: 'pool', credentials: () => null, resolve: async (_mode, _session, excluded = []) => excluded.includes('limited') ? { id: 'ready', url: ready.url, token: 'ready' } : { id: 'limited', url: limited.url, token: 'limited' } });
  t.after(() => { limited.close(); ready.close(); coordinator.close(); });
  const response = await fetch(coordinator.url + '/backend-api/codex/responses', { method: 'POST', headers: { authorization: 'Bearer pool' }, body: '{"model":"gpt"}' });
  assert.equal(response.status, 200); await response.text(); assert.equal(limited.sent.length, 1); assert.equal(ready.sent.length, 1);
});

test('an explicitly empty shared pool does not silently use a disabled native login', async t => {
  const p = await proxyWith({ token: 'worker', credentials: mode => codexCredentials(AUTH, mode), resolve: async () => null }); t.after(p.close);
  const response = await fetch(p.url + '/backend-api/codex/responses', { method: 'POST', headers: { authorization: 'Bearer worker' }, body: '{}' });
  assert.equal(response.status, 401); assert.equal(p.sent.length, 0);
});

test('a machine without provider network access uses another egress while keeping shared credentials', async t => {
  const owner = await proxyWith({ token: 'egress-token', credentials: () => null, resolve: async () => ({ id: 'shared:v1', accountId: 'shared', headers: codexCredentials(AUTH, 'chatgpt') }) });
  let attempts = 0;
  const brokenHTTPS = { request() { attempts++; const req = new PassThrough(); req.setTimeout = () => {}; req.on('finish', () => req.emit('error', new Error('network unreachable'))); return req; } };
  const proxy = createCodexProxy({ request: { http, https: brokenHTTPS }, relay: { token: 'local-token', credentials: () => null,
    resolve: async () => ({ id: 'shared:v1', accountId: 'shared', headers: codexCredentials(AUTH, 'chatgpt') }),
    egress: excluded => excluded.includes('online-egress') ? null : ({ id: 'online-egress', url: owner.url, token: 'egress-token' }),
  } });
  const server = http.createServer(proxy.handle); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); owner.close(); });
  for (let i = 0; i < 2; i++) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/backend-api/codex/responses`, { method: 'POST', headers: { authorization: 'Bearer local-token' }, body: '{}' });
    assert.equal(response.status, 200); await response.text();
  }
  assert.equal(attempts, 1, 'later requests use the healthy egress during the network cooldown');
  assert.equal(owner.sent.length, 2);
  assert.equal(owner.sent[0].headers.authorization, 'Bearer mac-access');
  assert.equal(owner.sent[0].headers['x-my-agents-egress-hop'], undefined, 'internal routing markers never reach the provider');
});

test('a custom Codex proxy receives Responses and model paths rather than ChatGPT backend paths', async t => {
  const p=await proxyWith({token:'pool',resolve:async()=>({id:'proxy-account',accountId:'proxy-account',authMode:'api-key',upstream:'https://gateway.example.test/v1',headers:{authorization:'Bearer gateway-key'}})});
  t.after(()=>p.close());
  const response=await fetch(p.url+'/backend-api/codex/models?client_version=0.167.0',{headers:{authorization:'Bearer pool','chatgpt-account-id':'must-not-leak'}});
  assert.equal(response.status,200);await response.text();
  assert.equal(p.sent[0].hostname,'gateway.example.test');assert.equal(p.sent[0].path,'/v1/models');
  assert.equal(p.sent[0].headers.authorization,'Bearer gateway-key');assert.equal(p.sent[0].headers['chatgpt-account-id'],undefined);
});

test('runtime native sign-ins are exchanged in encrypted envelopes on the authenticated RPC channel', async t => {
  const [left,right]=pairTransports(),hub=createPeer(left),node=createPeer(right);
  t.after(()=>{hub.close();node.close();});
  const login={claude:{claudeAiOauth:{accessToken:'private-claude',refreshToken:'private-refresh'}},codex:AUTH};
  serveNode({peer:node,host:{platform:'linux',homeDir:()=>'/tmp'},engines:[],id:'worker',nativeLogins:()=>login});
  assert.equal((await hub.call('hello',{})).nativeAccounts,true);
  const transport=require('../core/account-transport').createAccountTransport('my-agents/runtime-native-accounts/v1');
  const packet=await hub.call('accounts.native',{publicKey:transport.publicKey});
  assert.equal(JSON.stringify(packet).includes('private-refresh'),false);
  assert.deepEqual(transport.open(packet.sealed,packet.publicKey),login);
  const current = await hub.call('accounts.native',transport.identity());
  assert.equal(current.credentialVersion, 2);
  assert.deepEqual(transport.receive(current,'native.reply'),login);
  assert.throws(() => transport.receive(current,'native.reply'), /重复/);
});

test('a connection reset fails over to another pooled account and records the failed attempt', async t => {
  const sent = [], captures = [], rejected = [], accepted = [];
  const routes = ['broken', 'healthy'].map(id => ({ id, accountId: id, headers: { authorization: 'Bearer ' + id } }));
  const https = { request(options, callback) {
    sent.push({ ...options, headers: { ...options.headers } }); const req = new PassThrough(); req.setTimeout = () => {};
    req.on('finish', () => {
      if (options.headers.authorization === 'Bearer broken') return req.emit('error', Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }));
      const response = new PassThrough(); Object.assign(response, { statusCode: 200, headers: { 'content-type': 'application/json' }, complete: true }); callback(response); response.end('{}');
    }); return req;
  } };
  const proxy = createCodexProxy({ request: { http, https }, record: (_path, status) => captures.push(status), relay: {
    token: 'pool', resolve: async (_mode, _session, excluded, forced) => routes.find(r => !excluded.includes(r.id) && (!forced || r.id === forced)),
    rejected: (route, status) => rejected.push([route.id, status]), accepted: route => accepted.push(route.id),
  } });
  const server = http.createServer(proxy.handle); await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${server.address().port}/backend-api/codex/responses`;
  const response = await fetch(url, { method: 'POST', headers: { authorization: 'Bearer pool', 'session-id': 'old-conversation' }, body: '{}' });
  assert.equal(response.status, 200); await response.text();
  assert.deepEqual(sent.map(x => x.headers.authorization), ['Bearer broken', 'Bearer healthy']);
  assert.deepEqual(captures, [502, 200]); assert.deepEqual(rejected, [['broken', 502]]); assert.deepEqual(accepted, ['healthy']);
  const fixed = await fetch(url, { method: 'POST', headers: { authorization: 'Bearer pool', 'x-my-agents-codex-account': 'broken' }, body: '{}' });
  assert.equal(fixed.status, 502); await fixed.text(); assert.equal(sent.length, 3, 'an explicit account is never replaced');
});

for (const code of [400, 429, 503, 502]) {
  test(`truncated ${code} ${code === 502 ? 'egress' : 'pool'} response settles once without replay`, async t => {
    const captures = [];
    let hits = 0, resolves = 0, egressCalls = 0;
    const upstream = http.createServer((req, res) => {
      hits++;
      req.resume();
      res.writeHead(code, { 'content-length': 100, connection: 'close' });
      res.end(code === 400 ? '{"error":{"code":"invalid_encrypted_content"}}' : 'partial upstream error');
    });
    await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
    const url = 'http://127.0.0.1:' + upstream.address().port;
    const https = { request() {
      const req = new PassThrough(); req.setTimeout = () => {};
      req.on('finish', () => req.emit('error', new Error('offline before connect')));
      return req;
    } };
    const proxy = createCodexProxy({ request: { http, https }, record: (...args) => captures.push(args), relay: {
      token: 'pool', resolve: async () => {
        resolves++;
        return { id: 'one', accountId: 'one', mode:'failover', headers: {}, upstream: code === 502 ? undefined : url };
      },
      egress: () => ++egressCalls === 1 ? { id: 'remote', url, token: 'test' } : null,
    } });
    const server = http.createServer(proxy.handle);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { for (const s of [server, upstream]) { s.closeAllConnections(); s.close(); } });
    const response = await fetch(`http://127.0.0.1:${server.address().port}/backend-api/codex/responses`, {
      method: 'POST', headers: { authorization: 'Bearer pool', 'session-id': 'thread' },
      body: JSON.stringify({input:[{type:'reasoning',encrypted_content:'fixture'}]}), signal: AbortSignal.timeout(3000),
    });
    assert.equal(response.status, 422);
    assert.match((await response.json()).error.message, /未自动重发/);
    assert.deepEqual([hits, resolves, egressCalls], [1, 1, code === 502 ? 1 : 0]);
    assert.deepEqual(captures.map(args => args[1]), code === 502 ? [502, 502] : [code]);
    assert.equal(captures.at(-1)[4].toString(), code === 400 ? '{"error":{"code":"invalid_encrypted_content"}}' : 'partial upstream error');
    assert.equal(captures.at(-1)[10].incomplete, true);
    assert.equal(proxy.sessions()[0].running, false);
  });
}

test('a capture limit is not a transport interruption; a complete rejection can still fail over', async t => {
  const limit = 256 * 1024;
  const previous = process.env.MY_AGENTS_MAX_CAPTURE_BYTES;
  process.env.MY_AGENTS_MAX_CAPTURE_BYTES = String(limit);
  t.after(() => {
    if (previous === undefined) delete process.env.MY_AGENTS_MAX_CAPTURE_BYTES;
    else process.env.MY_AGENTS_MAX_CAPTURE_BYTES = previous;
  });
  const captures = [];
  const upstream = http.createServer((req, res) => {
    req.resume();
    if (req.url.startsWith('/a/')) { res.writeHead(503); return res.end(Buffer.alloc(limit + 100)); }
    res.end('ok');
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const proxy = createCodexProxy({ record: (...args) => captures.push(args), relay: {
    token: 'pool', resolve: async (_mode, _session, excluded) => {
      const id = excluded.length ? 'b' : 'a';
      return { id, upstream: `http://127.0.0.1:${upstream.address().port}/${id}`, headers: {} };
    },
  } });
  const server = http.createServer(proxy.handle);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { for (const s of [server, upstream]) { s.closeAllConnections(); s.close(); } });
  const response = await fetch(`http://127.0.0.1:${server.address().port}/backend-api/codex/responses`, {
    method: 'POST', headers: { authorization: 'Bearer pool' }, body: '{}', signal: AbortSignal.timeout(3000),
  });
  assert.equal(await response.text(), 'ok');
  assert.deepEqual(captures.map(args => [args[1], args[4].length, args[10].incomplete]), [[503, limit, true], [200, 2, false]]);
});

test('a failed Codex stream preserves its partial capture and never retries or ends successfully', async t => {
  const captures = [];
  let fail, attempts = 0;
  const https = { request(options, callback) {
    attempts++;
    const req = new PassThrough(); req.setTimeout = () => {};
    req.on('finish', () => {
      const response = new PassThrough();
      Object.assign(response, { statusCode: 200, headers: { 'content-type': 'text/event-stream' }, complete: false });
      callback(response);
      response.write('data: start\n\n');
      fail = () => {
        req.emit('error', new Error('connection reset'));
        response.destroy(new Error('stream interrupted'));
      };
    });
    return req;
  } };
  const proxy = createCodexProxy({ request: { https }, record: (...args) => captures.push(args), relay: {
    token: 'pool', resolve: async () => ({ id: 'one', headers: {} }),
  } });
  const server = http.createServer(proxy.handle);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const response = await fetch(`http://127.0.0.1:${server.address().port}/backend-api/codex/responses`, {
    method: 'POST', headers: { authorization: 'Bearer pool' }, body: '{}', signal: AbortSignal.timeout(3000),
  });
  const reader = response.body.getReader();
  assert.equal(new TextDecoder().decode((await reader.read()).value), 'data: start\n\n');
  fail();
  await assert.rejects(reader.read(), { name: 'TypeError' });
  assert.equal(attempts, 1);
  assert.deepEqual(captures.map(args => [args[1], args[4].toString(), args[5], args[10].incomplete]), [[200, 'data: start\n\n', true, true]]);
});

test('an exhausted egress with HTTP 502 still follows account-pool failover', async t => {
  const failed = await proxyWith({ token: 'egress', resolve: async () => ({ id: 'broken', accountId: 'broken', headers: codexCredentials(AUTH, 'chatgpt') }) }, 502);
  t.after(failed.close);
  const sent = [];
  const https = { request(options, callback) {
    sent.push(options.headers.authorization); const req = new PassThrough(); req.setTimeout = () => {};
    req.on('finish', () => {
      if (options.headers.authorization === 'Bearer broken') return req.emit('error', new Error('network reset'));
      const response = new PassThrough(); Object.assign(response, { statusCode: 200, headers: {}, complete: true }); callback(response); response.end('{}');
    }); return req;
  } };
  const routes = ['broken', 'healthy'].map(id => ({ id, accountId: id, headers: { authorization: 'Bearer ' + id } }));
  const proxy = createCodexProxy({ request: { http, https }, relay: { token: 'pool', resolve: async (_m, _s, excluded) => routes.find(r => !excluded.includes(r.id)), egress: excluded => excluded.length ? null : { id: 'failed-egress', url: failed.url, token: 'egress' } } });
  const server = http.createServer(proxy.handle); await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const response = await fetch(`http://127.0.0.1:${server.address().port}/backend-api/codex/responses`, { method: 'POST', headers: { authorization: 'Bearer pool' }, body: '{}' });
  assert.equal(response.status, 200); await response.text(); assert.deepEqual(sent, ['Bearer broken', 'Bearer healthy']); assert.equal(failed.sent.length, 1);
});

for (const provider of ['openai', 'panel', 'custom-provider']) {
  for (const relayed of [false, true]) {
    test(`resuming ${provider} preserves its identity with relay=${relayed}`, async () => {
      const spawned = [];
      const host = { ...createLocalHost(), spawn(cli, args, options) {
        spawned.push({ args, env: options.env });
        const child = new EventEmitter();
        Object.assign(child, { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill() {} });
        setImmediate(() => { child.stdout.end(); child.emit('close', 0); });
        return child;
      } };
      const engine = createCodexEngine({ sessions: { provider: () => provider },
        capture: () => null, env: { ...process.env, CODEX_CLI: '/usr/bin/true' } });
      const noop = () => {};
      let idle;
      const done = new Promise(resolve => { idle = resolve; });
      const session = await engine.open({ host, sessionId: 'existing-thread', effort: relayed ? 'xhigh' : '', cwd: os.tmpdir(), emit: noop, onIdle: idle, onClosed: noop,
        routeEnv: relayed ? { MY_AGENTS_CODEX_BASE: 'http://127.0.0.1:9999/backend-api/codex', [RELAY_TOKEN_ENV]: 'test-token' } : undefined });
      session.submit('resume-turn', { prompt: 'continue' });
      await done;
      const args = spawned[0].args;
      assert.ok(args.includes('resume'));
      assert.ok(args.includes('existing-thread'));
      assert.deepEqual(args.filter(arg => arg.startsWith('model_reasoning_effort=')), relayed ? ['model_reasoning_effort="xhigh"'] : []);
      const selected = args.filter(arg => arg.startsWith('model_provider='));
      assert.equal(selected.at(-1), `model_provider=${JSON.stringify(provider)}`, 'override any global provider default');
      if (relayed) {
        if (provider === 'openai') {
          assert.ok(args.includes('openai_base_url="http://127.0.0.1:9999/backend-api/codex"'));
          assert.ok(!args.some(arg => arg.startsWith('model_providers.openai=')));
          assert.equal(spawned[0].env.CODEX_API_KEY,'test-token');
        } else assert.ok(args.some(arg => arg.startsWith(`model_providers.${provider}=`) && arg.includes('env_key="MY_AGENTS_CODEX_TOKEN"')));
        assert.ok(selected.every(arg => arg === `model_provider=${JSON.stringify(provider)}`));
      }
      session.close();
    });
  }
}

test('Codex rewrites the model for each attempted pool account only on automatic turns', async t => {
  const sent = [];
  const upstream = http.createServer(async (req,res) => {
    const chunks=[]; for await (const chunk of req) chunks.push(chunk);
    sent.push([req.url, JSON.parse(Buffer.concat(chunks)).model, req.headers['x-my-agents-default-model']]);
    res.writeHead(req.url.startsWith('/a/') ? 429 : 200); res.end('{}');
  });
  await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));
  const base = 'http://127.0.0.1:'+upstream.address().port;
  const p = await proxyWith({token:'test',resolve:async (_mode,_session,excluded) => {
    const id = excluded.length ? 'b' : 'a';
    return {id,accountId:id,upstream:base+'/'+id,headers:{authorization:'Bearer account'},preferredModel:'model-'+id};
  }});
  t.after(()=>{p.close();upstream.closeAllConnections();upstream.close();});
  const call = (path,headers={}) => fetch(p.url+'/backend-api/codex/'+path,{method:'POST',headers:{authorization:'Bearer test',...headers},body:JSON.stringify({model:'model-a'})});
  await (await call('responses',{'x-my-agents-default-model':'model-a'})).text();
  await (await call('_default/model-a/responses')).text();
  await (await call('responses')).text();
  assert.deepEqual(sent.map(row=>row[1]),['model-a','model-b','model-a','model-b','model-a','model-a']);
  assert.ok(sent.every(([path,,marker])=>!path.includes('_default') && !marker));
});

test('Codex changes effort on the next Responses call and preserves unrelated reasoning settings', async t => {
  const sent=[];
  const server=http.createServer(async (req,res)=>{
    const chunks=[]; for await (const c of req) chunks.push(c);
    sent.push(JSON.parse(Buffer.concat(chunks)).reasoning);
    res.end('{}');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let effort='xhigh';
  const proxy=await proxyWith({token:'test',resolve:async()=>({id:'a',upstream:'http://127.0.0.1:'+server.address().port,headers:{}})},200,
    (engine,id)=>engine==='codex'&&id==='thread'?effort:undefined);
  t.after(()=>{proxy.close();server.closeAllConnections();server.close();});
  const call=async id=>(await fetch(proxy.url+'/backend-api/codex/responses',{method:'POST',headers:{authorization:'Bearer test','session-id':id},
    body:JSON.stringify({model:'gpt',reasoning:{effort:'high',summary:'auto'}})})).text();
  await call('thread');await call('other');effort='';await call('thread');
  assert.deepEqual(sent,[{effort:'xhigh',summary:'auto'},{effort:'high',summary:'auto'},{summary:'auto'}]);
});

test('Codex model and effort resolve per attempt for panel, OpenAI and bridged requests', async t => {
  const sent = [], captures = [];
  const upstream = http.createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    assert.equal(req.headers['x-my-agents-effort'],undefined);
    assert.equal(body.reasoning.summary,'auto');
    sent.push([req.url, body.model, body.reasoning.effort]);
    res.writeHead(req.url.startsWith('/a/') ? 429 : 200); res.end('{}');
  });
  await new Promise(resolve => upstream.listen(0,'127.0.0.1',resolve));
  let fallback = 'low', live;
  const observation = require('../core/proxy-observation').createProxyObservation();
  const { TRACE_HEADER } = require('../core/proxy-observation');
  const proxy = createCodexProxy({ observation, liveEffort: () => live, record: (...args) => captures.push(args.at(-1).routing.effort),
    relay:{ token:'test',fallbackEffort:()=>fallback,resolve:async (_mode,_session,excluded) => {
      const id = excluded.length ? 'b' : 'a';
      return {id,accountId:id,upstream:'http://127.0.0.1:'+upstream.address().port+'/'+id,headers:{},preferredModel:'model-'+id,preferredEffort:id==='a'?'high':''};
    }} });
  const server = http.createServer(proxy.handle);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{for (const s of [server,upstream]) {s.closeAllConnections();s.close();}});
  const base='http://127.0.0.1:'+server.address().port+'/backend-api/codex';
  const call = async (endpoint, headers={}) => (await fetch(endpoint+'/responses',{method:'POST',headers:{authorization:'Bearer test','session-id':'thread',...headers},
    body:JSON.stringify({model:'cli',reasoning:{effort:'medium',summary:'auto'}})})).text();
  const [config] = codexRelayConfig(base,{provider:'openai',inheritEffort:true,defaultModel:'cli',accountId:'a'});
  await call(JSON.parse(config.slice('openai_base_url='.length)));
  assert.deepEqual(sent,[['/a/responses','model-a','high'],['/b/responses','model-b','low']]);
  await call(base,{'x-my-agents-effort':'auto'});
  await call(base);
  live='xhigh'; await call(base,{'x-my-agents-effort':'auto'});
  live=''; await call(base);
  live=undefined;fallback='';
  await call(base,{[TRACE_HEADER]:observation.associate({inheritEffort:true})});
  await call(base,{[TRACE_HEADER]:observation.associate({inheritEffort:false})});
  await call(base,{'x-my-agents-effort':'auto','x-my-agents-egress-hop':'1'});
  assert.ok(sent.slice(2).every(row=>row[1]==='cli'));
  assert.deepEqual(sent.slice(2).map(row=>row[2]),['high','low','medium','medium','xhigh','xhigh','high','low','high','medium','medium','medium','medium','medium']);
  assert.deepEqual(captures,sent.map(row=>row[2]));
});

for (const first of [502, 503]) test('a ' + first + ' followed by a healthy Codex stream reports recovery before EOF', async t => {
  const counts = [], captures = [], ids = [];
  let upstream, attempts = 0;
  const https = { request(options, receive) {
    const req = new PassThrough();
    req.setTimeout = () => {};
    req.once('finish', () => {
      upstream = Object.assign(new PassThrough(), {statusCode: ++attempts === 1 ? first : 200,
        headers:first===502 ? {} : {'content-type':'text/event-stream; charset=utf-8'},complete:true});
      receive(upstream);
      if (attempts === 1) return upstream.end('data: {"type":"response.created"}\n\n');
      upstream.write(': heartbeat\n\n');
    });
    return req;
  }};
  const proxy = createCodexProxy({request:{http,https}, record: (_, code) => captures.push(code),
    bindProgress: id => { ids.push(id); return count => counts.push(count); },
    relay:{token:'pool',resolve:async (_mode,_id,excluded) => ({id:excluded.length?'second':'first',headers:{}})}});
  const server = http.createServer(proxy.handle);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => { upstream?.destroy(); server.closeAllConnections(); server.close(); });
  const response = await fetch('http://127.0.0.1:' + server.address().port + '/backend-api/codex/responses', {
    method:'POST', headers:{authorization:'Bearer pool','session-id':'thread'}, body:'{"stream":true}'});
  assert.deepEqual(captures, [first]);
  assert.deepEqual(counts, [], 'neither a rejection nor 200 headers and a heartbeat prove recovery');
  const frames = 'data: {"type":"response.created"}\r\n\r\ndata: {"type":"response.output_text.delta","delta":"好🙂"}\n\n';
  for (const byte of Buffer.from(frames)) upstream.write(Buffer.from([byte]));
  assert.deepEqual(counts, [0,2]);
  const end = 'data: {"type":"response.completed"}\n\n';
  upstream.end(end);
  assert.equal(await response.text(), ': heartbeat\n\n' + frames + end);
  assert.deepEqual(ids,['thread']);
  assert.deepEqual(counts,[0,2]);
  assert.deepEqual(captures,[first,200]);
  assert.equal(attempts,2);
});

test('progress only observes the authenticated main request and never interferes with forwarding', async t => {
  const bound = [], reported = [], summaries = [];
  const observation = require('../core/proxy-observation').createProxyObservation();
  const frame = 'data: {"type":"response.output_text.delta","delta":"ok"}\n\n';
  const https = {request(options, receive) {
    const req = new PassThrough(); req.setTimeout = () => {};
    req.once('finish', () => {
      const headers = {'content-type': 'text/event-stream'};
      if (options.headers['session-id']==='encoded') headers['content-encoding'] = 'gzip';
      const response = Object.assign(new PassThrough(), {statusCode:200,headers,complete:true});
      receive(response); response.end(frame);
    });
    return req;
  }};
  const proxy = createCodexProxy({request:{http,https}, relay:{token:'pool', credentials:()=>({})},
    observation,
    bindCompaction:id=>n=>summaries.push([id,n]),
    bindProgress: id => {
      bound.push(id);
      if (id==='unavailable') throw Error('observer unavailable');
      return n=>{reported.push(n); throw Error('observer failed');};
    }});
  const server = http.createServer(proxy.handle);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(()=>{server.closeAllConnections();server.close();});
  const call = async (headers, path='responses') => {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/backend-api/codex/' + path, {
      method:'POST',headers:{authorization:'Bearer pool','session-id':'thread',...headers},body:'{}'});
    assert.equal(response.status,200);
    if (headers['session-id']==='encoded') await response.body.cancel();
    else assert.equal(await response.text(),frame);
  };
  for (const extra of [{authorization:'Bearer other'}, {'x-my-agents-egress-hop':'1'}, {'x-my-agents-local-account':'1'},
    {'x-openai-subagent':'worker'}, {'thread-id':'child'}, {'x-my-agents-route-observation':'bridge'}, {'session-id':''}]) await call(extra);
  await call({},'models');
  await call({'session-id':'encoded'});
  await call({'session-id':'unavailable'});
  const summary={'x-my-agents-route-observation':observation.associate({purpose:'compaction',sessionId:'claude-turn'})};
  await call({...summary,authorization:'Bearer other'});
  await call({...summary,'x-my-agents-egress-hop':'1'});
  await call({...summary,'x-openai-subagent':'child'});
  await call(summary);
  assert.deepEqual(summaries,[['claude-turn',2]]);
  await call({});
  assert.deepEqual(bound,['encoded','unavailable','thread']);
  assert.deepEqual(reported,[2]);
});

test('Codex reuses the healthy egress after a 502 and cools only the affected route', async t => {
  const calls = [], captures = [], peers = new Map(), statuses = new Map([['a',502],['b',200]]);
  let now = 0, direct = false, upstream;
  const listen = async handler => {
    const server = http.createServer(handler);
    await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
    t.after(()=>{server.closeAllConnections();server.close();});
    return 'http://127.0.0.1:' + server.address().port;
  };
  for (const id of ['a','b']) {
    const url = await listen((req,res) => {
      calls.push([id,req.headers['x-my-agents-codex-account'],req.headers.authorization]);
      req.resume();
      res.writeHead(statuses.get(id)); res.end('{}');
    });
    peers.set(id,{id,url,token:id});
  }
  const https = {request(options,receive) {
    const req = new PassThrough(); req.setTimeout = () => {};
    req.on('finish',()=>{
      calls.push(['local',options.headers.authorization]);
      if (!direct) return req.emit('error',new Error('ECONNRESET'));
      const response=Object.assign(new PassThrough(),{statusCode:200,headers:{},complete:true});
      receive(response); response.end('{}');
    });
    return req;
  }};
  const proxy = createCodexProxy({request:{http,https},now:()=>now,record:(_,status)=>captures.push(status),
    relay:{token:'relay',resolve:async (_mode,_sid,excluded,forced) => excluded.length ? null :
      {id:forced,accountId:forced,upstream,headers:{authorization:'Bearer '+forced}},
    egress:(excluded,preferred)=>[preferred,'a','b'].map(id=>peers.get(id)).find(p=>p&&!excluded.includes(p.id))}});
  const url = await listen(proxy.handle);
  async function call(id='one', extra={}) {
    const r=await fetch(url+'/backend-api/codex/responses',{method:'POST',body:'{}',
      headers:{authorization:'Bearer relay','x-my-agents-codex-account':id,...extra}});
    await r.text();
    return r.status;
  }
  assert.equal(await call(),200);
  assert.deepEqual(captures,[502,502,200]);
  assert.deepEqual(calls.splice(0),[['local','Bearer one'],['a','one','Bearer a'],['b','one','Bearer b']]);
  peers.get('b').token='renewed';
  assert.equal(await call(),200);
  assert.deepEqual(calls.splice(0),[['b','one','Bearer renewed']],'skip the failed exit and resolve fresh credentials');
  direct=true;
  assert.equal(await call('two'),200);
  upstream='https://another.example.test/v1';
  assert.equal(await call(),200);
  upstream=undefined;
  assert.equal(await call('one',{'x-my-agents-egress-hop':'1'}),200);
  assert.deepEqual(calls.splice(0),[['local','Bearer two'],['local','Bearer one'],['local','Bearer one']]);
  assert.equal(await call(),200);
  assert.deepEqual(calls.splice(0),[['b','one','Bearer renewed']],'unrelated traffic must not reset this cooldown');
  statuses.set('a',200); statuses.set('b',502);
  assert.equal(await call(),200);
  assert.deepEqual(calls.splice(0).map(c=>c[0]),['b','a'],'use the previously failed peer if it is the last remaining option');
  assert.equal(await call(),200);
  assert.deepEqual(calls.splice(0).map(c=>c[0]),['a']);
  peers.delete('a');
  statuses.set('b',200);
  assert.equal(await call(),200);
  assert.deepEqual(calls.splice(0).map(c=>c[0]),['b'],'a disconnected peer cannot be reused');
  now += 5*60*1000;
  assert.equal(await call(),200);
  assert.deepEqual(calls.splice(0),[['local','Bearer one']],'successful fallback must not indefinitely extend the cooldown');
});
