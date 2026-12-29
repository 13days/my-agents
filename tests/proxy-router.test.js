'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRouter, parseEnvInput } = require('../proxy-router');
async function listen(server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${server.address().port}`;
}
async function fixture(t, handlers, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-router-'));
  const servers = handlers.map(fn => http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    fn(req, res, Buffer.concat(chunks).toString());
  }));
  const urls = await Promise.all(servers.map(listen));
  const captures = []; let sequence = 0;
  const router = createRouter({ dir, port: 4322, record: (...args) => captures.push(args), reserveCapture: () => ({ id: ++sequence, startedAt: new Date().toISOString() }), ...options });
  const proxy = http.createServer(router.handle);
  const url = await listen(proxy);
  t.after(async () => {
    for (const server of [...servers, proxy]) { server.closeAllConnections(); await new Promise(r => server.close(r)); }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const accounts = urls.map((url, i) => ({ id: `a${i}`, name: `Account ${i}`, url, token: `secret-${i}`, authType: 'bearer', enabled: true, modelMap: {} }));
  const send = (data = { model: 'claude-sonnet', messages: [] }, options = {}) => fetch(url + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer client-credential', 'x-api-key': 'old-client-key', ...options.headers }, body: JSON.stringify(data), signal: options.signal });
  return { dir, router, accounts, send, captures, url };
}

test('model discovery uses the pinned account, authenticates upstream, and caches results', async t => {
  // Explicit model env takes precedence over discovery; keep the host shell's values out of this test.
  for (const key of ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL']) {
    if (!(key in process.env)) continue;
    const saved = process.env[key]; delete process.env[key];
    t.after(() => { process.env[key] = saved; });
  }
  const hits = [0, 0];
  const f = await fixture(t, [0, 1].map(index => (req, res) => {
    hits[index]++;
    assert.equal(req.url, '/v1/models');
    assert.equal(req.headers.authorization, `Bearer secret-${index}`);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ data: [{ id: `auto/claude-haiku-${index + 5}-5` }] }));
  }));
  f.router.save({ mode: 'manual', selected: 'a0', accounts: f.accounts });
  const sid = '11111111-1111-4111-8111-111111111111';
  f.router.setSessionRoute(sid, 'a1');
  assert.equal((await f.router.modelEnvForSession(sid)).ANTHROPIC_DEFAULT_HAIKU_MODEL, 'auto/claude-haiku-6-5');
  assert.equal((await f.router.modelEnvForSession(sid)).ANTHROPIC_SMALL_FAST_MODEL, 'auto/claude-haiku-6-5');
  assert.deepEqual(hits, [0, 1]);
});
const reply = (req, res, raw) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ id: req.headers.authorization, model: JSON.parse(raw).model, apiKey: req.headers['x-api-key'] || null })); };
test('Claude summary routing distinguishes managed requests from third-party, delegated and harness calls', async t => {
  const seen = [];
  const f = await fixture(t,[reply],{associateBridge:(_,trace,managed)=>{ seen.push([trace.purpose,managed]); }});
  f.router.save({mode:'manual',selected:'a0',accounts:f.accounts});
  const sid = '11111111-1111-4111-8111-111111111111';
  const input = {model:'test',metadata:{user_id:'user_session_'+sid},messages:[
    {role:'user',content:[{type:'tool_result',content:'ok'},{type:'text',text:'CRITICAL: Respond with TEXT ONLY.\nYour task is to create a detailed summary of the conversation'}]}
  ]};
  const auth = {authorization:'Bearer '+f.router.sharedCatalog().token};
  for (const headers of [{}, {...auth,'x-my-agents-account':'a0'}, {...auth,'x-my-agents-session':sid}, auth]) {
    assert.equal((await f.send(input,{headers})).status,200);
  }
  assert.deepEqual(seen,[false,false,false,true].map(managed=>['compaction',managed]));
});
test('model picker discovers the selected or pinned account and shares its cache with defaults', async t => {
  const hits = [0, 0];
  const f = await fixture(t, [0, 1].map(index => (req, res) => {
    hits[index]++;
    assert.equal(req.headers.authorization, `Bearer secret-${index}`);
    res.end(JSON.stringify({ data: [{ id: `claude-sonnet-${index + 5}`, display_name: `Model ${index}` }, null, { id: 123 }] }));
  }));
  f.accounts[1].modelMap = { '*': 'fixed-model' };
  f.router.save({ mode: 'manual', selected: 'a0', accounts: f.accounts });
  const sid = '11111111-1111-4111-8111-111111111111';
  f.router.setSessionRoute(sid, 'a1');
  assert.deepEqual(await f.router.models({ sessionId: sid }), { accountId: 'a1', preferredModel:'', preferredEffort:'', accountName: 'Account 1', forcedModel: 'fixed-model', available: true, models: [{ id: 'claude-sonnet-6', name: 'Model 1' }] });
  const global = await f.router.models();
  assert.equal(global.models[0].id, 'claude-sonnet-5');
  await f.router.modelEnvForSession('');
  assert.deepEqual(hits, [1, 1]);
  await f.router.models({ accountId: 'a0', refresh: true });
  assert.deepEqual(hits, [2, 1]);
  await assert.rejects(f.router.models({ accountId: 'unknown' }), /账号不存在/);
  assert.doesNotMatch(JSON.stringify(global), /secret|token|http:/);
});

test('unavailable model discovery leaves manual/default selection usable', async t => {
  const f = await fixture(t, [(req, res) => { res.writeHead(503); res.end('unavailable'); }]);
  f.router.save({ mode: 'manual', selected: 'a0', accounts: f.accounts });
  assert.deepEqual((await f.router.models()).models, []);
});
test('manual switching applies to the next request, preserves hidden tokens and maps models', async t => {
  const f = await fixture(t, [reply, reply]);
  f.accounts[0].modelMap = { sonnet: 'gateway-sonnet' };
  f.router.save({ mode: 'manual', selected: 'a0', accounts: f.accounts });
  let result = await (await f.send()).json();
  assert.equal(result.id, 'Bearer secret-0'); assert.equal(result.apiKey, null); assert.equal(result.model, 'gateway-sonnet');
  const publicConfig = f.router.status();
  assert.ok(!JSON.stringify(publicConfig).includes('secret-'));
  f.router.save({ ...publicConfig, selected: 'a1' });
  result = await (await f.send()).json(); assert.equal(result.id, 'Bearer secret-1');
  assert.equal(fs.statSync(path.join(f.dir, 'panel-proxy.json')).mode & 0o777, 0o600);
  const restored = createRouter({ dir: f.dir, port: 4322 }); assert.equal(restored.status().selected, 'a1');
  assert.equal(f.captures[0][3].toString().includes('gateway-sonnet'), true);
  assert.equal(f.captures[0][9], 'Account 0');
});
test('rate limit fails over, honors cooldown, and reset clears it', async t => {
  let first = 0;
  const f = await fixture(t, [(req, res) => { first++; res.writeHead(429, { 'retry-after': '120' }); res.end('limited'); }, reply]);
  f.router.save({ mode: 'failover', accounts: f.accounts });
  assert.equal((await (await f.send()).json()).id, 'Bearer secret-1');
  assert.equal((await (await f.send()).json()).id, 'Bearer secret-1'); assert.equal(first, 1);
  assert.ok(f.router.status().accounts[0].cooldownUntil > Date.now() + 100000);
  f.router.reset(); await f.send(); assert.equal(first, 2);
});
test('manual mode prefers selection but fails over before returning an error', async t => {
  let second = 0;
  const f = await fixture(t, [(req, res) => { res.writeHead(429); res.end('limited'); }, (req, res) => { second++; res.end('unexpected'); }]);
  f.router.save({ mode: 'manual', selected: 'a0', accounts: f.accounts });
  const response = await f.send(); assert.equal(response.status, 200); assert.equal(await response.text(), 'unexpected'); assert.equal(second, 1);
});
async function bridgeFixture(t, respond) {
  const { createCodexBridge } = require('../core/codex-bridge');
  const hits = [0, 0];
  const f = await fixture(t, [(_req, res) => respond(res, ++hits[0]), (_req, res) => { hits[1]++; res.end('wrong route'); }]);
  const bridge = createCodexBridge({ token: f.accounts[0].token, port: new URL(f.accounts[0].url).port, relayToken: 'relay' });
  const server = http.createServer(bridge.handle);
  f.accounts[0].url = await listen(server) + '/codex-subscription';
  t.after(() => { server.closeAllConnections(); server.close(); });
  f.router.save({ mode: 'manual', selected: 'a0', accounts: f.accounts });
  const send = content => f.send({ model: 'gpt-test', stream: true, messages: [{ role: 'user', content }] });
  return { f, send, hits };
}
test('a Codex SSE context rejection reaches Claude without changing accounts or cooling the preferred route', async t => {
  const { f, send, hits } = await bridgeFixture(t, (res, count) => {
    const event = count === 1 ? { type: 'error', code: 'context_length_exceeded' } : { type: 'response.completed', response: { output: [] } };
    res.writeHead(200, { 'content-type': 'text/event-stream' }).end('data: ' + JSON.stringify(event) + '\n\n');
  });
  const rejected = await send('long history');
  assert.equal(rejected.status, 400);
  assert.match((await rejected.json()).error.message, /prompt is too long/i);
  assert.ok(!f.router.status().accounts[0].cooldownUntil);
  assert.match(await (await send('summary')).text(), /event: message_stop/);
  assert.deepEqual(hits, [2, 0]);
  assert.deepEqual(f.captures.map(row => row[1]), [400, 200]);
});
test('losing a submitted Responses request before output cannot replay it on another account', async t => {
  for (const respond of [
    res => res.destroy(),
    res => res.end('data: {"type":"response.created"}\n\n'),
    res => res.end('data: {"type":"response.fail'),
    res => { res.write('data: {"type":"response.created"}\n\n'); setImmediate(() => res.destroy()); },
  ]) {
    const { send, hits } = await bridgeFixture(t, respond);
    const r = await send('one request');
    assert.equal(r.status, 422);
    assert.match(await r.text(), /投递结果未知/);
    assert.deepEqual(hits, [1, 0]);
  }
});
test('a disabled provider skips only that mapped model, without replaying ordinary path errors', async t => {
  const hits = [];
  const f = await fixture(t, [(req, res, raw) => {
    const model = JSON.parse(raw).model;
    hits.push(model);
    if (model !== 'disabled') return reply(req, res, raw);
    res.writeHead(404).end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'Provider is switched off in gateway, so its deployment is not served' } }));
  }, reply]);
  f.accounts[0].modelMap = { sonnet: 'disabled' };
  f.router.save({ mode: 'manual', selected: 'a0', accounts: f.accounts });
  for (let n = 0; n < 2; n++) assert.equal((await (await f.send()).json()).id, 'Bearer secret-1');
  assert.equal((await (await f.send({ model: 'other' })).json()).id, 'Bearer secret-0');
  assert.deepEqual(hits, ['disabled', 'other']);
  const g = await fixture(t, [(_req, res) => res.writeHead(404).end(JSON.stringify({ error: { type: 'not_found_error', message: 'path not found' } })), reply]);
  g.router.save({ mode: 'manual', selected: 'a0', accounts: g.accounts });
  assert.equal((await g.send()).status, 404);
  assert.equal(g.captures.length, 1);
});
test('when no fallback is left, report a disabled provider without blaming the requested model or retrying', async t => {
  const f = await fixture(t, [(_req, res) => res.writeHead(404).end(JSON.stringify({
    error: { type: 'not_found_error', message: 'A service is switched off, so this deployment is not served' },
  }))]);
  f.router.save({ mode: 'manual', selected: 'a0', accounts: f.accounts });
  for (let i = 0; i < 2; i++) {
    const r = await f.send();
    assert.equal(r.status, 400);
    assert.match((await r.json()).error.message, /停用/);
  }
  assert.equal(f.captures.filter(row => row[1] === 404).length, 1);
  const delegated = await f.send(undefined, { headers: { authorization: 'Bearer ' + f.router.sharedCatalog().token, 'x-my-agents-account': 'a0' } });
  assert.equal(delegated.status, 404);
});
test('explicit context errors take precedence over generic model availability wording', async t => {
  const f = await fixture(t, [(_req, res) => res.writeHead(400).end(JSON.stringify({
    error: { code: 'context_length_exceeded', message: 'Model does not support an input this long' },
  })), reply]);
  f.router.save({ mode: 'manual', selected: 'a0', accounts: f.accounts });
  assert.equal((await f.send()).status, 400);
  assert.equal(f.captures.length, 1);
});
test('round robin distributes requests and API key replaces client auth', async t => {
  const handler = (req, res) => res.end(JSON.stringify({ bearer: req.headers.authorization || null, apiKey: req.headers['x-api-key'] }));
  const f = await fixture(t, [handler, reply]); f.accounts[0].authType = 'api-key';
  f.router.save({ mode: 'round-robin', accounts: f.accounts });
  assert.deepEqual(await (await f.send()).json(), { bearer: null, apiKey: 'secret-0' });
  assert.equal((await (await f.send()).json()).id, 'Bearer secret-1');
  assert.deepEqual(await (await f.send()).json(), { bearer: null, apiKey: 'secret-0' });
});
test('streams deliver immediately and remain on the original account during a switch', async t => {
  let finish;
  const f = await fixture(t, [(req, res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: {"type":"message_start"}\n\n'); finish = () => res.end('data: {"type":"message_stop"}\n\n'); }, reply]);
  f.router.save({ mode: 'manual', selected: 'a0', accounts: f.accounts });
  const response = await f.send(); const reader = response.body.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value), /message_start/);
  f.router.save({ ...f.router.status(), selected: 'a1' }); finish();
  assert.match(new TextDecoder().decode((await reader.read()).value), /message_stop/);
  assert.equal((await (await f.send()).json()).id, 'Bearer secret-1');
});
test('setup backs up settings, preserves other keys and imports the old env', async t => {
  const f = await fixture(t, [reply]);
  const original = { permissions: { allow: ['Read'] }, model: 'custom', env: { OTHER_FLAG: 'keep', ANTHROPIC_BASE_URL: 'https://example.org', ANTHROPIC_AUTH_TOKEN: 'old-secret', ANTHROPIC_API_KEY: 'obsolete' } };
  fs.writeFileSync(path.join(f.dir, 'settings.json'), JSON.stringify(original));
  f.router.save({ mode: 'manual', selected: 'a0', accounts: f.accounts });
  const result = f.router.setup();
  assert.deepEqual(JSON.parse(fs.readFileSync(result.backup)), original);
  const current = JSON.parse(fs.readFileSync(path.join(f.dir, 'settings.json')));
  assert.deepEqual(current.permissions, original.permissions); assert.equal(current.model, 'custom'); assert.equal(current.env.OTHER_FLAG, 'keep');
  assert.equal(current.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:4322'); assert.equal(current.env.ANTHROPIC_API_KEY, undefined);
  assert.equal(f.router.status().accounts.length, 2); assert.ok(!JSON.stringify(f.router.status()).includes('old-secret'));
  const again = f.router.setup(); assert.equal(f.router.status().accounts.length, 2); assert.equal(again.alreadyConfigured, true); assert.equal(again.backup, null);
});
test('invalid config is rejected atomically and disabled accounts are never selected', async t => {
  const f = await fixture(t, [reply]);
  f.router.save({ mode: 'manual', selected: 'a0', accounts: f.accounts });
  assert.throws(() => f.router.save({ mode: 'manual', selected: 'a0', accounts: [{ ...f.accounts[0], url: 'http://localhost:4322' }] }));
  assert.throws(() => f.router.save({ mode: 'failover', accounts: [{ ...f.accounts[0], modelMap: [] }] }));
  assert.equal(f.router.status().accounts[0].url, f.accounts[0].url);
  f.router.save({ mode: 'failover', accounts: [{ ...f.accounts[0], enabled: false }] });
  assert.equal((await f.send()).status, 503);
});
test('ordinary request errors are not retried; cross-origin requests are blocked', async t => {
  let second = 0;
  const f = await fixture(t, [(req, res) => { res.writeHead(400); res.end('invalid request'); }, (req, res) => { second++; res.end(); }]);
  f.router.save({ mode: 'failover', accounts: f.accounts });
  assert.equal((await f.send()).status, 400); assert.equal(second, 0);
  assert.equal((await f.send(undefined, { headers: { origin: 'https://foreign.example' } })).status, 403);
});
test('connection errors fail over and do not leak credentials in errors', async t => {
  const f = await fixture(t, [reply]);
  const unused = http.createServer(); const deadURL = await listen(unused); await new Promise(r => unused.close(r));
  f.router.save({ mode: 'failover', accounts: [{ ...f.accounts[0], id: 'dead', url: deadURL }, ...f.accounts] });
  assert.equal((await (await f.send()).json()).id, 'Bearer secret-0');
  f.router.save({ mode: 'manual', selected: 'dead', accounts: [{ ...f.accounts[0], id: 'dead', url: deadURL }] });
  const response = await f.send(); assert.equal(response.status, 502); assert.ok(!(await response.text()).includes('secret-0'));
});

test('exhausted credits (402) trigger automatic failover', async t => {
  const f = await fixture(t, [(req, res) => { res.writeHead(402); res.end('credits exhausted'); }, reply]);
  f.router.save({ mode: 'failover', accounts: f.accounts });
  assert.equal((await (await f.send()).json()).id, 'Bearer secret-1');
  assert.equal(f.router.status().accounts[0].lastStatus, 402);
});

test('one click imports the current account from an empty state and connects Claude', async t => {
  const f = await fixture(t, [reply]);
  const original = { env: { ANTHROPIC_BASE_URL: f.accounts[0].url, ANTHROPIC_AUTH_TOKEN: 'initial-secret', ANTHROPIC_DEFAULT_SONNET_MODEL: 'mapped-sonnet', KEEP: 'keep' }, permissions: { allow: ['Read'] } };
  fs.writeFileSync(path.join(f.dir, 'settings.json'), JSON.stringify(original));
  assert.equal(f.router.status().accounts.length, 0);
  assert.equal(f.router.status().connection.canImport, true);
  const result = f.router.setup();
  const status = f.router.status();
  assert.equal(status.accounts.length, 1); assert.equal(status.selected, status.accounts[0].id);
  assert.equal(status.connection.connected, true); assert.equal(status.accounts[0].modelMap.sonnet, 'mapped-sonnet');
  assert.deepEqual(JSON.parse(fs.readFileSync(result.backup)), original);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.dir, 'settings.json'))).env.KEEP, 'keep');
  assert.ok(!JSON.stringify(status).includes('initial-secret'));
  assert.equal(f.router.setup().alreadyConfigured, true); assert.equal(f.router.status().accounts.length, 1);
});
test('one click imports official API key without an explicit base URL', async t => {
  const f = await fixture(t, []);
  fs.writeFileSync(path.join(f.dir, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_API_KEY: 'official-key' } }));
  f.router.setup(); const status = f.router.status();
  assert.equal(status.accounts[0].url, 'https://api.anthropic.com'); assert.equal(status.accounts[0].authType, 'api-key'); assert.equal(status.connection.connected, true);
});
test('setup without an API account leaves settings untouched, import deduplicates', async t => {
  const f = await fixture(t, [reply]);
  const file = path.join(f.dir, 'settings.json'); fs.writeFileSync(file, '{"permissions":{"allow":["Read"]}}');
  const original = fs.readFileSync(file, 'utf8'); assert.throws(() => f.router.setup()); assert.equal(fs.readFileSync(file, 'utf8'), original);
  fs.writeFileSync(file, JSON.stringify({ env: { ANTHROPIC_BASE_URL: f.accounts[0].url, ANTHROPIC_AUTH_TOKEN: 'same-token' } }));
  f.router.importSettings(); f.router.importSettings(); assert.equal(f.router.status().accounts.length, 1);
});

test('env parser supports full settings, env fragments and bare env with empty API key', () => {
  const env = { ANTHROPIC_BASE_URL: 'http://127.0.0.1:8080', ANTHROPIC_AUTH_TOKEN: 'example-test-token', ANTHROPIC_API_KEY: '', CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: '1', CLAUDE_CODE_AUTO_MODE_SERVER: '0' };
  for (const raw of [JSON.stringify({ env, permissions: {} }), '"env":' + JSON.stringify(env) + ',', JSON.stringify(env)]) {
    const parsed = parseEnvInput(raw); assert.deepEqual(parsed.env, env); assert.equal(parsed.token, 'example-test-token'); assert.equal(parsed.authType, 'bearer');
  }
  assert.throws(() => parseEnvInput('{broken secret-token'), error => !error.message.includes('secret-token'));
  assert.throws(() => parseEnvInput({ ANTHROPIC_AUTH_TOKEN: 'key', BAD: {} }));
});
test('full env persists securely, applies on selection and restores prior values when switching', async t => {
  const f = await fixture(t, [reply, reply]);
  const initial = { env: { EXISTING: 'preserve', CLAUDE_CODE_AUTO_MODE_SERVER: 'original' }, permissions: { allow: ['Read'] } };
  const file = path.join(f.dir, 'settings.json'); fs.writeFileSync(file, JSON.stringify(initial));
  const extra = { ANTHROPIC_BASE_URL: f.accounts[0].url, ANTHROPIC_AUTH_TOKEN: 'example-test-token', ANTHROPIC_API_KEY: '', CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: '1', CLAUDE_CODE_AUTO_MODE_SERVER: '0', CUSTOM_SECRET: 'hidden-custom-secret' };
  f.router.save({ mode: 'manual', selected: 'a0', accounts: [{ id: 'a0', name: 'Example Gateway', env: extra }, f.accounts[1]] });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.dir, 'panel-proxy.json'))).accounts[0].env, extra);
  f.router.setup(); let settings = JSON.parse(fs.readFileSync(file));
  assert.equal(settings.env.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY, '1'); assert.equal(settings.env.CLAUDE_CODE_AUTO_MODE_SERVER, '0');
  assert.equal(settings.env.EXISTING, 'preserve'); assert.equal(settings.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:4322');
  assert.equal(settings.env.CUSTOM_SECRET, 'hidden-custom-secret');
  const publicStatus = f.router.status(); assert.ok(!JSON.stringify(publicStatus).includes('hidden-custom-secret')); assert.ok(!JSON.stringify(publicStatus).includes('example-test-token'));
  assert.deepEqual(publicStatus.accounts[0].clientEnvKeys, ['CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY', 'CLAUDE_CODE_AUTO_MODE_SERVER', 'CUSTOM_SECRET']);
  const switched = f.router.save({ ...publicStatus, selected: 'a1' }); assert.equal(switched.restartRequired, true);
  settings = JSON.parse(fs.readFileSync(file)); assert.equal(settings.env.CLAUDE_CODE_AUTO_MODE_SERVER, 'original'); assert.equal(settings.env.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY, undefined); assert.equal(settings.env.CUSTOM_SECRET, undefined);
  assert.equal(settings.env.EXISTING, 'preserve'); assert.deepEqual(settings.permissions, initial.permissions);
  const back = f.router.save({ ...f.router.status(), selected: 'a0' }); assert.equal(back.restartRequired, true);
  assert.equal(JSON.parse(fs.readFileSync(file)).env.CLAUDE_CODE_AUTO_MODE_SERVER, '0');
  assert.equal(f.router.save(f.router.status()).restartRequired, false);
});
test('editing a pasted account retains extra env and updates its credentials', async t => {
  const f = await fixture(t, [reply]);
  f.router.save({ mode: 'manual', selected: 'a0', accounts: [{ id: 'a0', name: 'Account', env: { ANTHROPIC_BASE_URL: f.accounts[0].url, ANTHROPIC_AUTH_TOKEN: 'old-token', FLAG: true } }] });
  const status = f.router.status(); status.accounts[0].token = 'new-token';
  f.router.save(status);
  const stored = JSON.parse(fs.readFileSync(path.join(f.dir, 'panel-proxy.json'))).accounts[0]; assert.equal(stored.env.FLAG, 'true'); assert.equal(stored.env.ANTHROPIC_AUTH_TOKEN, 'new-token');
  assert.equal((await (await f.send()).json()).id, 'Bearer new-token');
});

test('session pins route one session to its own account while others follow the global route', async t => {
  const f = await fixture(t, [reply, reply]);
  f.router.save({ mode: 'manual', selected: 'a0', accounts: f.accounts });
  const sid = '11111111-2222-4333-8444-555555555555';
  const body = id => ({ model: 'claude-sonnet', messages: [], metadata: { user_id: `user_abc_account__session_${id}` } });
  f.router.setSessionRoute(sid, 'a1');
  assert.equal((await (await f.send(body(sid))).json()).id, 'Bearer secret-1');
  assert.equal((await (await f.send(body('99999999-2222-4333-8444-555555555555'))).json()).id, 'Bearer secret-0');
  assert.equal((await (await f.send({ model: 'claude-sonnet', messages: [], metadata: { user_id: JSON.stringify({ session_id: sid }) } })).json()).id, 'Bearer secret-1');
  const live = f.router.sessions().items.find(s => s.id === sid);
  assert.equal(live.accountId, 'a1'); assert.equal(live.routeAccountId, 'a1'); assert.equal(live.running, false);
  assert.equal(createRouter({ dir: f.dir, port: 4322 }).sessions().routes[sid], 'a1');
  f.router.setSessionRoute(sid, '');
  assert.equal((await (await f.send(body(sid))).json()).id, 'Bearer secret-0');
  assert.throws(() => f.router.setSessionRoute(sid, 'missing'));
});

test('a token-count rate limit cannot switch inference or overwrite session activity', async t => {
  const f = await fixture(t, [(req,res,body) => {
    if (req.url.endsWith('/count_tokens')) { res.writeHead(429, {'retry-after':'300'}); res.end(); }
    else reply(req,res,body);
  }, reply]);
  f.router.save({mode:'manual',selected:'a0',accounts:f.accounts});
  const id = '11111111-1111-4111-8111-111111111111';
  const message = id => ({model:'test', metadata:{user_id:'user_session_' + id}});
  f.router.setSessionRoute(id,'a0');
  await (await f.send(message(id))).text();
  for (const sid of [id, '22222222-2222-4222-8222-222222222222']) {
    const count = await fetch(f.url + '/v1/messages/count_tokens', {method:'POST',body:JSON.stringify(message(sid))});
    assert.equal((await count.json()).id,'Bearer secret-1');
  }
  assert.deepEqual(f.router.sessions().items.map(row=>[row.id,row.accountId]),[[id,'a0']]);
  assert.equal(f.router.status().lastUsed,'a0');
  assert.equal((await (await f.send(message(id))).json()).id,'Bearer secret-0');
  assert.equal(f.router.sessions().items[0].fallback,false);
});

test('completed and cancelled turns release the live switch callback but retain session metadata', async t => {
  const maps = require('../core/bounded-map');
  const create = maps.createBoundedMap;
  let live;
  t.mock.method(maps, 'createBoundedMap', options => {
    const map = create(options);
    if (options.maxEntries === 500) live = map;
    return map;
  });
  const id = '11111111-1111-4111-8111-111111111111';
  const body = { model: 'test', metadata: { user_id: 'user_session_' + id } };
  let disconnected;
  const closed = new Promise(resolve => { disconnected = resolve; });
  const f = await fixture(t, [(req, res, raw) => {
    if (!JSON.parse(raw).stream) return res.end('done');
    res.on('close', disconnected);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: start\n\n');
  }]);
  f.router.save({ mode: 'manual', selected: 'a0', accounts: f.accounts });
  const checkReleased = () => {
    const entry = live.get(id);
    assert.equal(entry.active.size, 0);
    assert.equal(typeof entry.latest.switchTo === 'function', false);
    assert.equal(entry.latest.accountId, 'a0');
    assert.equal(entry.latest.lastStatus, 200);
  };
  await (await f.send(body)).text();
  checkReleased();
  const stream = await f.send({ ...body, stream: true });
  assert.equal(typeof live.get(id).latest.switchTo, 'function');
  await stream.body.cancel();
  await closed;
  checkReleased();
});

test('changing a session preference preserves its active stream and uses the new account on the next request', async t => {
  let finish;
  const f = await fixture(t, [(req,res) => {
    res.writeHead(200, {'content-type':'text/event-stream'}); res.write('data: start\n\n');
    finish = () => res.end('data: end\n\n');
  }, reply]);
  const id = '11111111-1111-4111-8111-111111111111';
  const body = {model:'test',metadata:{user_id:'user_session_'+id}};
  f.router.save({mode:'manual',selected:'a0',accounts:f.accounts});
  const first = await f.send(body);
  f.router.setSessionRoute(id,'a1');
  const row = () => f.router.sessions().items.find(row=>row.id===id);
  assert.deepEqual([row().accountId,row().routeAccountId,row().running],['a0','a1',true]);
  assert.equal((await (await f.send(body)).json()).id,'Bearer secret-1');
  assert.deepEqual([row().accountId,row().inflight],['a0',1]);
  finish(); await first.text();
  assert.deepEqual([row().accountId,row().running],['a1',false]);
});

test('all API endpoints and full responses over 8 MB are captured, including failed failover attempts', async t => {
  const large = 'x'.repeat(8 * 1024 * 1024 + 123);
  const f = await fixture(t, [(req, res) => { res.writeHead(429); res.end('complete rate limit body'); }, (req, res) => { res.end(req.url.includes('/models') ? large : '{"ok":true}'); }]);
  f.router.save({ mode: 'failover', accounts: f.accounts });
  const response = await fetch(f.url + '/v1/models'); assert.equal((await response.text()).length, large.length);
  assert.equal(f.captures.length, 2);
  assert.equal(f.captures[0][0], '/v1/models'); assert.equal(f.captures[0][1], 429);
  assert.equal(f.captures[0][4].toString(), 'complete rate limit body');
  assert.equal(f.captures[1][4].length, large.length);
  assert.equal(f.captures[0][10].id, 1); assert.equal(f.captures[1][10].id, 2);
  assert.equal(f.captures[1][10].requestOrder, 1);
  assert.equal(f.captures[1][10].routing.attempt, 2);
  const count = await fetch(f.url + '/v1/messages/count_tokens', { method: 'POST', body: JSON.stringify({ model: 'haiku', messages: [] }) }); await count.text();
  assert.equal(f.captures.at(-1)[0], '/v1/messages/count_tokens');
});

test('arrival sequence stays stable when concurrent session requests complete in reverse order', async t => {
  let finishFirst, entered;
  const firstEntered = new Promise(resolve => { entered = resolve; });
  const f = await fixture(t, [(req, res, body) => {
    if (JSON.parse(body).tag === 'first') { finishFirst = () => res.end('{"id":"first"}'); entered(); }
    else res.end('{"id":"second"}');
  }]);
  f.router.save({ mode: 'manual', selected: 'a0', accounts: f.accounts });
  const sid = '11111111-1111-4111-8111-111111111111';
  const first = f.send({ tag: 'first', metadata: { user_id: 'account_session_' + sid }, model: 'opus' });
  await firstEntered;
  await (await f.send({ tag: 'second', metadata: { user_id: 'account_session_' + sid }, model: 'haiku' })).text();
  finishFirst(); await (await first).text();
  assert.deepEqual(f.captures.map(args => args[10].id), [2, 1]);
  assert.ok(f.captures.every(args => args[10].sessionId === sid));
});

test('a client disconnect before response headers is preserved as an interrupted attempt', async t => {
  let entered; const started = new Promise(resolve => { entered = resolve; });
  let disconnected; const closed = new Promise(resolve => { disconnected = resolve; });
  const f = await fixture(t, [(req, res) => { res.on('close', disconnected); entered(); }]);
  f.router.save({ mode: 'manual', selected: 'a0', accounts: f.accounts });
  const controller = new AbortController();
  const request = f.send({ model: 'opus', messages: [] }, { signal: controller.signal });
  const rejected = assert.rejects(request);
  await started; controller.abort(); await rejected;
  await closed;
  assert.equal(f.captures.length, 1);
  assert.equal(f.captures[0][1], 499);
  assert.equal(f.captures[0][10].incomplete, true);
});

test('a panel without local accounts routes via the owner pool and cannot forge owner selection', async t => {
  const owner = await fixture(t, [(req, res) => {
    assert.equal(req.headers.authorization, 'Bearer secret-0');
    assert.equal(req.headers['x-my-agents-account'], undefined, 'internal selector must never reach a provider');
    res.setHeader('content-type', 'application/json'); res.end('{"ok":true}');
  }]);
  owner.router.save({ mode: 'manual', selected: 'a0', accounts: owner.accounts });
  const user = await fixture(t, []);
  const catalog = owner.router.sharedCatalog();
  user.router.setShared([{ id: 'cluster:owner:a0', name: 'Owner account', url: owner.url, token: catalog.token, authType: 'bearer', modelMap: {}, enabled: true, shared: true, delegateAccount: 'a0' }]);
  assert.ok(user.router.clientEnv().ANTHROPIC_BASE_URL);
  assert.equal((await user.send()).status, 200);
  const forged = await fetch(owner.url + '/v1/messages', { method: 'POST', headers: { authorization: 'Bearer wrong', 'x-my-agents-account': 'a0' }, body: '{}' });
  assert.equal(forged.status, 403);
  user.router.route({ selected: 'cluster:owner:a0' });
  assert.equal(user.router.status().selected, 'cluster:owner:a0');
  assert.equal(JSON.parse(fs.readFileSync(path.join(user.dir, 'panel-proxy.json'))).accounts.length, 0, 'remote proxy tokens never enter local account storage');
  assert.equal((await user.send()).status, 200);
  assert.ok(!JSON.stringify(user.router.status()).includes(catalog.token));
});

test('an unconfigured panel fails over rejected shared accounts instead of requiring its own login', async t => {
  const f = await fixture(t, [(_req, res) => { res.writeHead(401); res.end('{"error":"expired"}'); }, (_req, res) => { res.end('{"ok":true}'); }]);
  f.router.setShared(f.accounts.map(a => ({ ...a, shared: true })));
  assert.equal((await f.send()).status, 200);
  assert.deepEqual(f.captures.map(row => row[1]), [401, 200]);
});

test('Claude subscription routes preserve native OAuth beta headers while replacing only credentials', async t => {
  const f=await fixture(t,[(req,res)=>{
    assert.equal(req.headers.authorization,'Bearer subscription-token');assert.equal(req.headers['x-api-key'],undefined);
    assert.match(req.headers['anthropic-beta'],/oauth-2025-04-20/);assert.match(req.headers['anthropic-beta'],/other-beta/);
    res.end('{"ok":true}');
  }]);
  f.router.setShared([{...f.accounts[0],id:'claude-sub:test',authType:'oauth',token:'subscription-token',shared:true,managed:true}]);
  const response=await f.send(undefined,{headers:{'anthropic-beta':'other-beta,oauth-2025-04-20'}});
  assert.equal(response.status,200);assert.deepEqual(await response.json(),{ok:true});
  assert.equal(JSON.stringify(f.router.status()).includes('subscription-token'),false);
});

test('an explicitly emptied subscription pool never falls back to a disabled native credential', async t=>{
 const f=await fixture(t,[]);f.router.requirePool(true);
 assert.ok(f.router.clientEnv()?.ANTHROPIC_AUTH_TOKEN);
 const response=await f.send();assert.equal(response.status,401);assert.match(await response.text(),/账号池/);
});

test('Anthropic proxy base URLs ending in /v1 do not duplicate the version segment',async t=>{
 const f=await fixture(t,[(req,res)=>{assert.equal(req.url,'/v1/messages');res.end('{"ok":true}');}]);
 f.accounts[0].url+='/v1';f.router.save({mode:'manual',selected:'a0',accounts:f.accounts});
 const response=await f.send();assert.equal(response.status,200);await response.text();
});

test('route observations use the mapped model and strip untrusted correlation headers', async t => {
  const observed = [];
  const f = await fixture(t, [(req, res, raw) => {
    assert.equal(req.headers['x-my-agents-route-observation'], undefined);
    res.end(JSON.stringify({ model: JSON.parse(raw).model }));
  }], { observeRoute: rec => observed.push(rec) });
  f.accounts[0].modelMap = { '*': 'sample-model' };
  f.router.save({ mode: 'manual', selected: 'a0', accounts: f.accounts });
  const sid = '11111111-1111-4111-8111-111111111111';
  const response = await f.send({ model: 'claude-opus', messages: [], metadata: { user_id: 'user_session_' + sid } }, { headers: { 'x-my-agents-route-observation': 'forged' } });
  await response.text();
  assert.equal(observed[0].model, 'sample-model');
  assert.equal(observed[0].observation.sessionId, sid);
  assert.equal(f.router.configuredTarget(sid, 'claude-opus').model, 'sample-model');
});
test('model discovery distinguishes an empty catalog from an unreachable provider', async t => {
  const f = await fixture(t, [(req, res) => res.end('{"data":[]}'), (req, res) => { res.writeHead(503); res.end('{}'); }]);
  f.router.save({ mode: 'manual', selected: 'a0', accounts: f.accounts });
  assert.equal((await f.router.models({ accountId: 'a0' })).available, true);
  assert.equal((await f.router.models({ accountId: 'a1' })).available, false);
});

test('a disappeared selected shared account falls back to another enabled route', async t => {
  const f=await fixture(t,[reply,reply]);f.router.setShared(f.accounts);f.router.route({mode:'manual',selected:'a0'});f.router.setShared([f.accounts[1]]);
  assert.equal((await (await f.send()).json()).id,'Bearer secret-1');
});
test('a pinned session can fail over with the backup model mapping', async t => {
  const f=await fixture(t,[(_req,res)=>{res.writeHead(503);res.end('down');},(_req,res,body)=>res.end(body)]);
  f.accounts[1].modelMap={'*':'compatible-backup'};f.router.save({mode:'manual',selected:'a0',accounts:f.accounts});
  const sid='11111111-1111-4111-8111-111111111111';f.router.setSessionRoute(sid,'a0');
  const r=await f.send({model:'opus',metadata:{user_id:'account_session_'+sid}});assert.equal(r.status,200);assert.equal((await r.json()).model,'compatible-backup');
  assert.equal(f.captures.at(-1)[10].routing.reason,'failover');
});
test('short all-account cooldown is awaited instead of returning an empty pool error', async t=>{
  let calls=0;const f=await fixture(t,[(_req,res)=>{if(++calls===1){res.writeHead(429,{'retry-after':'0.05'});res.end('cooling');}else res.end('recovered');}],{recoveryWaitMs:1000});f.router.save({mode:'failover',accounts:f.accounts});
  assert.equal((await f.send()).status,429);const r=await f.send();assert.equal(r.status,200);assert.equal(await r.text(),'recovered');assert.equal(calls,2);
});
test('long cooldown is not bypassed and exposes retry timing',async t=>{
  let calls=0;const f=await fixture(t,[(_req,res)=>{calls++;res.writeHead(429,{'retry-after':'120'});res.end('cooling');}],{recoveryWaitMs:10});f.router.save({mode:'failover',accounts:f.accounts});await (await f.send()).text();const r=await f.send();assert.equal(r.status,503);assert.ok(Number(r.headers.get('retry-after'))>100);assert.equal(calls,1);
});
test('unsupported model falls back but invalid request does not',async t=>{
 let second=0;const f=await fixture(t,[(_req,res,body)=>{res.writeHead(400);res.end(JSON.parse(body).model==='missing'?'model not found':'messages must be an array');},(_req,res)=>{second++;res.end('backup');}]);f.router.save({mode:'manual',selected:'a0',accounts:f.accounts});
 assert.equal(await (await f.send({model:'missing'})).text(),'backup');const r=await f.send({model:'valid'});assert.equal(r.status,400);assert.equal(await r.text(),'messages must be an array');assert.equal(second,1);
});
test('known unavailable model is skipped on the next first attempt',async t=>{
 let bad=0,good=0;const f=await fixture(t,[(_req,res)=>{bad++;res.writeHead(404);res.end('model not found');},(_req,res)=>{good++;res.end('ok');}]);f.router.save({mode:'manual',selected:'a0',accounts:f.accounts});await (await f.send()).text();await (await f.send()).text();assert.equal(bad,1);assert.equal(good,2);
});
test('model mappings are validated before saving, failed discovery preserves configuration',async t=>{
 let online=true;const f=await fixture(t,[(req,res)=>{if(!online){res.writeHead(503);res.end('down');return;}res.end(JSON.stringify({data:[{id:'valid'}]}));}]);
 await assert.rejects(f.router.saveValidated({mode:'manual',selected:'a0',accounts:[{...f.accounts[0],modelMap:{'*':'missing'}}]}),/不可用/);assert.equal(f.router.status().accounts.length,0);
 await f.router.saveValidated({mode:'manual',selected:'a0',accounts:[{...f.accounts[0],modelMap:{'*':'valid'}}]});assert.equal(f.router.status().accounts[0].modelMap['*'],'valid');
 online=false;await assert.rejects(f.router.saveValidated({mode:'manual',selected:'a0',accounts:[{...f.accounts[0],token:'changed',modelMap:{'*':'other'}}]}),/无法验证/);assert.equal(f.router.status().accounts[0].modelMap['*'],'valid');
});

test('local /api/hello connectivity probes return 200 without hitting upstreams or cooling accounts', async t => {
  let primaryHits = 0, backupHits = 0;
  const f = await fixture(t, [
    (req, res, raw) => {
      primaryHits++;
      if (req.url.startsWith('/api/hello')) { res.writeHead(403); res.end('forbidden'); return; }
      reply(req, res, raw);
    },
    (req, res, raw) => { backupHits++; reply(req, res, raw); },
  ]);
  f.router.save({ mode: 'manual', selected: 'a0', accounts: f.accounts });

  const headRes = await fetch(f.url + '/api/hello', { method: 'HEAD' });
  assert.equal(headRes.status, 200);
  assert.equal(await headRes.text(), '');

  const getRes = await fetch(f.url + '/api/hello?check=1', { method: 'GET' });
  assert.equal(getRes.status, 200);
  assert.deepEqual(await getRes.json(), { message: 'hello' });

  // Cross-origin requests remain blocked even on /api/hello.
  const corsRes = await fetch(f.url + '/api/hello', { method: 'HEAD', headers: { origin: 'https://foreign.example' } });
  assert.equal(corsRes.status, 403);

  assert.equal(primaryHits, 0);
  assert.equal(backupHits, 0);
  assert.equal(f.captures.length, 0);
  assert.equal(f.router.status().accounts[0].cooldownUntil, undefined);

  // Subsequent model traffic still routes to the selected primary account.
  const msgRes = await f.send();
  assert.equal(msgRes.status, 200);
  assert.equal((await msgRes.json()).id, 'Bearer secret-0');
  assert.equal(primaryHits, 1);
  assert.equal(backupHits, 0);
});

test('SSE watchdog aborts upstream streams that only emit : keepalive comments without real events', async t => {
  const prevFirst = process.env.MY_AGENTS_SSE_FIRST_EVENT_TIMEOUT_MS;
  const prevIdle = process.env.MY_AGENTS_SSE_IDLE_TIMEOUT_MS;
  process.env.MY_AGENTS_SSE_FIRST_EVENT_TIMEOUT_MS = '120';
  process.env.MY_AGENTS_SSE_IDLE_TIMEOUT_MS = '120';
  t.after(() => {
    if (prevFirst === undefined) delete process.env.MY_AGENTS_SSE_FIRST_EVENT_TIMEOUT_MS; else process.env.MY_AGENTS_SSE_FIRST_EVENT_TIMEOUT_MS = prevFirst;
    if (prevIdle === undefined) delete process.env.MY_AGENTS_SSE_IDLE_TIMEOUT_MS; else process.env.MY_AGENTS_SSE_IDLE_TIMEOUT_MS = prevIdle;
  });
  let pingTimer;
  const f = await fixture(t, [(_req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(': keepalive\n\n');
    pingTimer = setInterval(() => { if (!res.destroyed) res.write(': keepalive\n\n'); }, 30);
    res.on('close', () => clearInterval(pingTimer));
  }]);
  f.router.save({ mode: 'manual', selected: 'a0', accounts: f.accounts });
  t.after(() => clearInterval(pingTimer));
  const started = Date.now();
  let aborted = false;
  try {
    const res = await f.send({ model: 'claude-sonnet', stream: true, messages: [] });
    await res.text();
  } catch { aborted = true; }
  assert.ok(Date.now() - started < 2000, 'keepalive-only stall should abort promptly');
  assert.equal(aborted, true, 'stall should abort client stream');
  assert.ok(f.captures.length >= 1, 'should record capture attempt');
});


test('a keepalive-only stall after tool results ends the turn with an empty end_turn instead of retrying', async t => {
  const prev = process.env.MY_AGENTS_SSE_FIRST_EVENT_TIMEOUT_MS;
  process.env.MY_AGENTS_SSE_FIRST_EVENT_TIMEOUT_MS = '120';
  t.after(() => { if (prev === undefined) delete process.env.MY_AGENTS_SSE_FIRST_EVENT_TIMEOUT_MS; else process.env.MY_AGENTS_SSE_FIRST_EVENT_TIMEOUT_MS = prev; });
  let pingTimer;
  const f = await fixture(t, [(_req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(': keepalive\n\n');
    pingTimer = setInterval(() => { if (!res.destroyed) res.write(': keepalive\n\n'); }, 30);
    res.on('close', () => clearInterval(pingTimer));
  }]);
  f.router.save({ mode: 'manual', selected: 'a0', accounts: f.accounts });
  t.after(() => clearInterval(pingTimer));
  const res = await f.send({ model: 'claude-sonnet', stream: true, messages: [
    { role: 'user', content: 'send three' },
    { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] },
  ] });
  const text = await res.text();
  assert.match(text, /"stop_reason":"end_turn"/);
  assert.match(text, /event: message_stop/);
});

test('failover follows configured account priority order instead of raw list order', async t => {
  const hits = [];
  const f = await fixture(t, [
    (_req, res) => { hits.push('a0'); res.writeHead(502); res.end('bad gateway'); },
    (_req, res) => { hits.push('a1'); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ from: 'a1' })); },
    (_req, res) => { hits.push('a2'); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ from: 'a2' })); },
  ]);
  f.router.save({ mode: 'manual', selected: 'a0', order: ['a0', 'a2', 'a1'], accounts: f.accounts });
  assert.deepEqual(f.router.status().accounts.map(a => a.id), ['a0', 'a2', 'a1']);
  const res = await f.send({ model: 'claude-sonnet', messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { from: 'a2' });
  assert.deepEqual(hits, ['a0', 'a2']);
});

test('setSessionRoute clears cooldown and immediately switches an in-flight request waiting for headers', async t => {
  const sid = '11111111-2222-4333-8444-555555555555';
  let slowReqSeen;
  const waited = new Promise(r => { slowReqSeen = r; });
  const f = await fixture(t, [
    (_req, _res) => { slowReqSeen(); }, // hangs before sending headers
    (_req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ from: 'a1' })); },
  ]);
  f.router.save({ mode: 'manual', selected: 'a0', accounts: f.accounts });
  const reqPromise = f.send({ model: 'claude-sonnet', metadata: { user_id: `u_session_${sid}` }, messages: [{ role: 'user', content: 'hi' }] });
  await waited;
  const switched = f.router.setSessionRoute(sid, 'a1');
  assert.equal(switched.switchedNow, true);
  const res = await reqPromise;
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { from: 'a1' });
});

test('automatic Claude requests use each attempted account’s preference and explicit requests preserve mapping', async t => {
  const sent = [], prefs = {a0:'model-a', a1:'model-b'};
  let fallback = 'engine-fallback';
  const f = await fixture(t,[0,1].map(index => (req,res,body) => {
    if (req.url === '/v1/models') return res.end(JSON.stringify({data:[{id:'catalog-default'}]}));
    sent.push(JSON.parse(body).model);
    assert.equal(req.headers['x-my-agents-default-model'], undefined);
    res.writeHead(index ? 200 : 503); res.end('{}');
  }), {preferredModel: account => prefs[account.id], fallbackModel: () => fallback});
  f.accounts[1].modelMap = {'*':'fixed-b'};
  f.router.save({mode:'failover',selected:'a0',accounts:f.accounts});
  const headers = {authorization:'Bearer '+ f.router.sharedCatalog().token, 'x-my-agents-default-model':'model-a'};
  assert.equal((await f.send({model:'model-a'},{headers})).status,200);
  assert.deepEqual(sent,['model-a','model-b']);
  await f.send({model:'manual-model'},{headers});
  assert.equal(sent.at(-1),'fixed-b');
  f.accounts[1].modelMap = {}; delete prefs.a1;
  f.router.save({mode:'manual',selected:'a1',accounts:f.accounts});
  await f.send({model:'model-a'},{headers});
  assert.equal(sent.at(-1),'engine-fallback');
  fallback = '';
  await f.send({model:'model-a'},{headers});
  assert.equal(sent.at(-1),'catalog-default');
  await f.send({model:'model-a'},{headers:{authorization:headers.authorization}});
  assert.equal(sent.at(-1),'model-a');
});

test('failover maps unrecognised Claude tiers (e.g. fable) via opus/sonnet fallback when wildcard is absent', async t => {
  const seen = [];
  const f = await fixture(t, [
    (_req, res) => { res.writeHead(502); res.end('bad gateway'); },
    (_req, res, raw) => {
      seen.push(JSON.parse(raw).model); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true }));
    },
  ]);
  f.accounts[1].modelMap = { opus: 'gpt-6.1-sol', sonnet: 'gpt-6.1-sol', haiku: 'gpt-6.1-sol' };
  f.router.save({ mode: 'manual', selected: 'a0', order: ['a0', 'a1'], accounts: f.accounts });
  const res = await f.send({ model: 'auto/claude-fable-5-2', messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(res.status, 200);
  assert.deepEqual(seen, ['gpt-6.1-sol']);
});

test('setSessionRoute aborts an already-streaming queued response so the client immediately retries on the new proxy', async t => {
  const sid = '22222222-3333-4444-8555-666666666666';
  let queuedSent;
  const waited = new Promise(r => { queuedSent = r; });
  const f = await fixture(t, [
    (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"text":"TRAE 排队中：第 5 位"}}\n\n');
      queuedSent();
    },
    (_req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ from: 'a1' })); },
  ]);
  f.router.save({ mode: 'manual', selected: 'a0', accounts: f.accounts });
  const reqPromise = f.send({ model: 'claude-sonnet', stream: true, metadata: { user_id: `u_session_${sid}` }, messages: [{ role: 'user', content: 'hi' }] });
  await waited;
  await new Promise(r => setTimeout(r, 30));
  const switched = f.router.setSessionRoute(sid, 'a1', { interrupt: true });
  assert.equal(switched.switchedNow, true);
  // The queued stream is closed/aborted rather than hanging forever.
  await assert.rejects(async () => { const r = await reqPromise; await r.text(); });
  // The immediate retry lands on the newly selected proxy.
  const retryRes = await f.send({ model: 'claude-sonnet', metadata: { user_id: `u_session_${sid}` }, messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(retryRes.status, 200);
  assert.deepEqual(await retryRes.json(), { from: 'a1' });
});

test('a POST consumed before socket reset is not replayed to a backup', async t => {
  const calls = [0, 0];
  const f = await fixture(t, [0, 1].map(i => (req, res) => { calls[i]++; res.destroy(); }));
  f.router.save({ mode:'failover', accounts:f.accounts });
  const response = await f.send();
  assert.equal(response.status, 422);
  assert.match(await response.text(), /投递结果未知/);
  assert.deepEqual(calls, [1, 0]);
});

test('only authenticated effort overrides survive model mapping and the Codex bridge', async t => {
  const sent = [];
  const f = await fixture(t, [(req,res,body) => {
    sent.push([req.headers['x-my-agents-effort'], JSON.parse(body)]);
    res.end('{}');
  }]);
  f.accounts[0].modelMap = {'*':'gpt-test'};
  f.router.save({mode:'manual',selected:'a0',accounts:f.accounts});
  const headers = {'x-my-agents-effort':'xhigh'};
  const data = {model:'alias', messages:[], output_config:{detail:'test'}};
  await f.send(data,{headers});
  headers.authorization = 'Bearer ' + f.router.sharedCatalog().token;
  await f.send(data,{headers});
  const {toResponses} = require('../core/codex-bridge');
  assert.deepEqual(sent.map(([header])=>header), [undefined, undefined]);
  assert.equal(toResponses(sent[0][1]).reasoning, undefined);
  assert.deepEqual(sent[1][1].output_config, {detail:'test',effort:'xhigh'});
  assert.equal(toResponses(sent[1][1]).reasoning.effort, 'xhigh');
  assert.equal(toResponses(sent[1][1]).model, 'gpt-test');
  assert.throws(()=>require('../core/reasoning-effort').sessionEffort('claude','high\nInjected: header'), {status:400});
});

test('Claude live effort supersedes the startup header for just this session and survives the GPT bridge',async t=>{
  const sid='3308cd7d-62d1-47b4-befd-1faea7b61ae7', sent=[];
  let effort='xhigh';
  const f=await fixture(t,[(req,res,body)=>{sent.push(JSON.parse(body));res.end('{}');}],{
    liveEffort:(engine,id)=>engine==='claude'&&id===sid?effort:undefined});
  f.router.save({mode:'manual',selected:'a0',accounts:f.accounts});
  const headers={authorization:'Bearer '+f.router.sharedCatalog().token,'x-my-agents-effort':'high'};
  const send=id=>f.send({model:'gpt-test',messages:[],metadata:{user_id:'user_session_'+id},output_config:{effort:'high'}},{headers});
  await send(sid);
  await send(sid.replace('33','44'));
  effort='';await send(sid);
  const {toResponses}=require('../core/codex-bridge');
  assert.deepEqual(sent.map(body=>toResponses(body).reasoning?.effort),['xhigh','high',undefined]);
});

test('Claude inherits effort independently of the model and re-evaluates each fallback', async t => {
  const sent = [], traces = [];
  let fallback = 'medium', live;
  const f = await fixture(t, [0,1].map(i => (req,res,body) => {
    assert.equal(req.headers['x-my-agents-effort'], undefined);
    sent.push(JSON.parse(body).output_config);
    res.writeHead(i ? 200 : 503); res.end('{}');
  }), {
    preferredEffort: a => a.id === 'a0' ? 'xhigh' : '',
    fallbackEffort: () => fallback, liveEffort: () => live,
    associateBridge: (_, trace) => { traces.push(trace.inheritEffort); },
  });
  f.router.save({mode:'failover',selected:'a0',accounts:f.accounts});
  const headers = {authorization:'Bearer '+f.router.sharedCatalog().token,'x-my-agents-effort':'auto'};
  const data = {model:'explicit-model',metadata:{user_id:'user_session_11111111-2222-4333-8444-555555555555'},messages:[],output_config:{effort:'low',detail:'kept'}};
  await f.send(data,{headers});
  assert.deepEqual(sent,[{effort:'xhigh',detail:'kept'},{effort:'medium',detail:'kept'}]);
  await f.send(data,{headers:{...headers,'x-my-agents-effort':'high'}});
  live = ''; await f.send(data,{headers:{...headers,'x-my-agents-effort':'high'}});
  live = undefined; fallback = ''; await f.send(data,{headers});
  fallback = 'high'; await f.send(data,{headers:{authorization:headers.authorization}});
  await f.send(data,{headers:{...headers,'x-my-agents-session':'11111111-2222-4333-8444-555555555555'}});
  assert.deepEqual(sent.slice(2).map(x=>x.effort),['high','medium','low','low','low']);
  assert.deepEqual(traces, [false,false,false,false,true,false,false]);
});
