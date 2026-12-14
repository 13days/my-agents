const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const { resolveBindHost, createPanelNetwork } = require('../http/panel-network');
const { createAgentAccess } = require('../remote/access');
const { match, allowed } = require('../remote/catalog');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-network-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('LAN opt-in persists separately, retains explicit NIC binds and leaves default private', async t => {
  const dir = temp(t);
  assert.equal(resolveBindHost(dir, {}), '127.0.0.1');
  fs.writeFileSync(path.join(dir, 'panel-config.json'), JSON.stringify({ lanEnabled: true, bind: '0.0.0.0' }));
  assert.equal(resolveBindHost(dir, {}), '127.0.0.1');
  let restarts = 0, blockers = [];
  const control = createPanelNetwork({ dir, bindHost: '127.0.0.1', port: 4321, busy: () => blockers, restart: () => { restarts++; }, delayMs: 10 });
  t.after(() => control.stop());
  assert.throws(() => control.enable({}), /明确确认/);
  blockers = ['running'];
  assert.throws(() => control.enable({ enabled: true }), /任务正在运行/);
  assert.equal(fs.existsSync(path.join(dir, 'panel-network.json')), false);
  blockers = [];
  assert.equal(control.enable({ enabled: true }).restartPending, true);
  assert.equal(resolveBindHost(dir, { MY_AGENTS_BIND: '127.0.0.1' }), '0.0.0.0');
  assert.equal(resolveBindHost(dir, { MY_AGENTS_BIND: '10.1.2.3' }), '10.1.2.3');
  assert.equal(fs.statSync(path.join(dir, 'panel-network.json')).mode & 0o777, 0o600);
  control.enable({ enabled: true }); // idempotent while awaiting restart
  blockers = ['preparing'];
  await sleep(40);
  assert.equal(restarts, 0, 'new tasks postpone the restart');
  blockers = [];
  for (let i = 0; i < 100 && !restarts; i++) await sleep(10);
  assert.equal(restarts, 1);
});

test('unsupported restarts do not change disk; restart errors are visible', async t => {
  const dir = temp(t);
  const options = { dir, bindHost: '127.0.0.1', port: 4321, busy: () => [] };
  const manual = createPanelNetwork(options);
  assert.equal(manual.status().canEnable, false);
  assert.throws(() => manual.enable({ enabled: true }), /service install --bind/);
  assert.equal(fs.existsSync(path.join(dir, 'panel-network.json')), false);
  const broken = createPanelNetwork({ ...options, restart: () => { throw new Error('fixture restart failed'); }, delayMs: 1 });
  t.after(() => broken.stop());
  broken.enable({ enabled: true });
  for (let i = 0; i < 100 && !broken.status().restartError; i++) await sleep(10);
  assert.equal(broken.status().restartPending, false);
  assert.equal(broken.status().restartError, 'fixture restart failed');
});

test('network operations are discoverable and owner-only', () => {
  for (const method of ['GET', 'POST']) {
    const op = match(method, 'panel-network');
    assert.equal(op.access, 'owner');
    assert.equal(allowed(op, 'owner'), true);
    for (const role of ['read', 'project', 'manage']) assert.equal(allowed(op, role), false);
  }
});

test('single-Mac browser UI offers explicit LAN opt-in without a cluster or stale target', async () => {
  const vm = require('node:vm');
  const html = fs.readFileSync(path.resolve(__dirname, '../index.html'), 'utf8');
  const source = html.slice(html.indexOf('async function renderDeviceAccess('), html.indexOf('async function copyPanelAccessLink('));
  const select = { value: '', selectedOptions: [], add(option) { if (!this.value) { this.value = option.value; this.selectedOptions = [option]; } } };
  const button = {}, enable = {}, status = {}, field = {};
  const elements = { select, '[data-copy-panel-link]': button, '[data-enable-panel-lan]': enable, '[data-machine-status]': status, '.panel-link-field': field };
  const container = { querySelector: selector => elements[selector] };
  let approved = false, lan = false, posts = 0, target;
  const context = vm.createContext({
    container, signal: { aborted: false }, rt: zh => zh, esc: String, icon: () => '',
    localStorage: { getItem: () => 'stale-other-machine', setItem() {} },
    Option: function(label, value) { this.label = label; this.value = value; },
    confirm: () => approved, setTimeout: fn => { fn(); }, toast() {},
    copyPanelAccessLink: (b, id) => { target = id; },
    api: async (method, route) => {
      if (route === 'cluster') return { enabled: false, members: [], panel: { id: 'local' } };
      if (method === 'POST') { posts++; lan = true; return { loopback: true, canEnable: true, restartPending: true }; }
      return { loopback: !lan, canEnable: true, restartPending: false };
    },
  });
  vm.runInContext(source, context);
  await vm.runInContext('renderDeviceAccess(container, signal)', context);
  assert.equal(field.hidden, true);
  assert.equal(button.hidden, true);
  assert.equal(enable.hidden, false);
  assert.match(status.textContent, /无需添加其他电脑/);
  await enable.onclick();
  assert.equal(posts, 0, 'cancelling must not expose the listener');
  approved = true;
  await enable.onclick();
  assert.equal(posts, 1);
  assert.equal(button.hidden, false);
  assert.equal(button.disabled, false);
  assert.equal(enable.hidden, true);
  button.onclick();
  assert.equal(target, 'auto', 'ignore a stale multi-machine preference on a standalone Mac');
});

async function freePort() {
  const server = net.createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

test('standalone panel opts into LAN, restarts, authenticates link once and retains local access', { timeout: 45000, skip: typeof process.execve !== 'function' || process.platform === 'win32' }, async t => {
  const dir = temp(t), dataDir = path.join(dir, 'data');
  fs.mkdirSync(dataDir);
  const access = createAgentAccess(dataDir), issued = access.issue({ name: 'manager', role: 'manage' });
  const { token } = access.redeem(issued.code);
  const port = await freePort(); let proxyPort = await freePort();
  while (port === proxyPort) proxyPort = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.resolve(__dirname, '../server.js')], {
    env: { ...process.env, HOME: dir, MY_AGENTS_HOME: dataDir, CLAUDE_DIR: path.join(dir, 'claude'), CLAUDE_CONFIG_DIR: path.join(dir, 'claude'), CODEX_HOME: path.join(dir, 'codex'), AGENTS_HOME: path.join(dir, 'agents'), MY_AGENTS_BIND: '127.0.0.1', MY_AGENTS_NO_PROXY_SETUP: '1', PORT: String(port), PROXY_PORT: String(proxyPort) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', data => { output += data; }); child.stderr.on('data', data => { output += data; });
  t.after(async () => {
    if (child.exitCode === null && !child.signalCode) {
      const exited = once(child, 'exit'); child.kill();
      const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
      await exited; clearTimeout(timer);
    }
  });
  const call = async (method, route, body, headers = {}) => {
    const res = await fetch(base + '/api/' + route, { method, headers: { 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(2000) });
    return { status: res.status, data: await res.json() };
  };
  let state;
  for (let i = 0; i < 150; i++) { try { state = await call('GET', 'panel-network'); break; } catch { await sleep(100); } }
  assert.equal(state?.status, 200, output);
  assert.equal(state.data.loopback, true);
  assert.equal((await call('GET', 'cluster')).data.enabled, false);
  assert.equal((await call('POST', 'panel-network', { enabled: true }, { authorization: 'Bearer ' + token })).status, 403);
  assert.equal((await call('POST', 'panel-network', { enabled: true }, { origin: 'https://attacker.invalid', 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await call('POST', 'panel-network', {})).status, 400);
  assert.equal((await call('POST', 'panel-access-link', {})).status, 409);
  assert.equal((await call('POST', 'panel-network', { enabled: true })).status, 202);
  for (let i = 0; i < 200; i++) {
    await sleep(100);
    try { state = await call('GET', 'panel-network'); if (!state.data.loopback) break; } catch {}
  }
  assert.equal(state.data.loopback, false, output);
  assert.equal(state.data.restartPending, false);
  const link = await call('POST', 'panel-access-link', { machineId: 'auto' });
  assert.equal(link.status, 201);
  assert.match(link.data.path, /^\/panel-access#[a-f0-9]+$/);
  // A non-local Host simulates remote access even when the runner has no LAN interface.
  // Use http.request: newer fetch versions silently discard an overridden Host header.
  const remote = (route, method = 'GET', body, cookie) => new Promise((resolve, reject) => {
    const req = require('node:http').request(base + route, { method, headers: {
      host: `panel.test:${port}`, 'content-type': 'application/json', ...(cookie && { cookie }),
    } }, res => { res.resume(); res.on('end', () => resolve(res)); });
    req.on('error', reject); req.end(body && JSON.stringify(body));
  });
  assert.equal((await remote('/api/health')).statusCode, 403);
  const redeem = () => remote('/panel-access', 'POST', { key: link.data.path.split('#')[1] });
  const login = await redeem();
  assert.equal(login.statusCode, 200);
  const cookie = login.headers['set-cookie'][0].split(';')[0];
  assert.equal((await remote('/api/health', 'GET', null, cookie)).statusCode, 200);
  assert.equal((await redeem()).statusCode, 401);
  assert.equal(resolveBindHost(dataDir, { MY_AGENTS_BIND: '127.0.0.1' }), '0.0.0.0');
});
