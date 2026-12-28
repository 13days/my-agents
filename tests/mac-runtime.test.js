const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { EventEmitter } = require('node:events');
const { createMacRuntime } = require('../mac-runtime');
test('keep-awake is tied to the panel PID; login agent is scoped to this user and escapes paths', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-mac-runtime-')), calls = [];
  const priorBind = process.env.MY_AGENTS_BIND, priorHosts = process.env.MY_AGENTS_PUBLIC_HOSTS;
  try {
    process.env.MY_AGENTS_BIND = '0.0.0.0'; process.env.MY_AGENTS_PUBLIC_HOSTS = 'panel.internal';
    const runtime = createMacRuntime({ dir, home: dir, serverPath: path.join(dir, 'A&B/server.js'), port: 4321, proxyPort: 4322, platform: 'darwin', launch: (cmd, args) => { const child = new EventEmitter(); child.kill = signal => calls.push({ signal }); calls.push({ cmd, args }); return child; } });
    runtime.keepAwake(true); assert.equal(runtime.status().keepAwake, true); assert.deepEqual(calls[0].args, ['-i', '-s', '-m', '-w', String(process.pid)]);
    runtime.keepAwake(true); assert.equal(calls.length, 1, 'repeated enable keeps the running caffeinate');
    runtime.keepAwake(false); assert.equal(runtime.status().keepAwake, false); assert.equal(calls[1].signal, 'SIGTERM');
    runtime.setAutoStart(true); assert.equal(runtime.status().autoStart, true);
    const plist = fs.readFileSync(path.join(dir, 'Library/LaunchAgents/io.my-agents.gateway.plist'), 'utf8');
    assert.match(plist, /A&amp;B/); assert.match(plist, /MY_AGENTS_BACKGROUND_SERVICE<\/key><string>1/); assert.match(plist, /MY_AGENTS_BIND<\/key><string>0\.0\.0\.0/); assert.match(plist, /MY_AGENTS_PUBLIC_HOSTS<\/key><string>panel\.internal/); assert.match(plist, /<key>KeepAlive<\/key><true\/>/); assert.match(plist, /<key>ProcessType<\/key><string>Interactive<\/string>/); assert.equal(plist.includes('App Secret'), false);
    runtime.setAutoStart(false); assert.equal(runtime.status().autoStart, false);
  } finally {
    if (priorBind === undefined) delete process.env.MY_AGENTS_BIND; else process.env.MY_AGENTS_BIND = priorBind;
    if (priorHosts === undefined) delete process.env.MY_AGENTS_PUBLIC_HOSTS; else process.env.MY_AGENTS_PUBLIC_HOSTS = priorHosts;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('login agent preserves an opted-in native profile and its separate login directory together', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-profile-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const runtime = createMacRuntime({ dir, home: dir, claudeDir: path.join(dir, '.claude'), serverPath: 'server.js', platform: 'darwin' });
  const file = path.join(dir, 'Library/LaunchAgents/io.my-agents.gateway.plist');
  const original = process.env;
  try {
    process.env = { CLAUDE_CONFIG_DIR: '/login&A', MY_AGENTS_CLAUDE_NATIVE_CONFIG: '1' };
    runtime.setAutoStart(true);
    const plist = fs.readFileSync(file, 'utf8');
    assert.match(plist, /<key>MY_AGENTS_CLAUDE_NATIVE_CONFIG<\/key><string>1<\/string>/);
    assert.match(plist, /<key>CLAUDE_CONFIG_DIR<\/key><string>\/login&amp;A<\/string>/);
    delete process.env.MY_AGENTS_CLAUDE_NATIVE_CONFIG;
    runtime.setAutoStart(true);
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /CLAUDE_CONFIG_DIR|MY_AGENTS_CLAUDE_NATIVE_CONFIG/);
  } finally { process.env = original; }
});

test('caffeinate is relaunched if it exits while keep-awake is on, and not after it is turned off', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-mac-awake-')), children = [];
  try {
    const runtime = createMacRuntime({ dir, home: dir, serverPath: path.join(dir, 'server.js'), port: 1, proxyPort: 2, platform: 'darwin', launch: () => { const child = new EventEmitter(); child.kill = () => {}; children.push(child); return child; } });
    runtime.keepAwake(true); children[0].emit('close', 1);
    await new Promise(resolve => setTimeout(resolve, 3200));
    assert.equal(children.length, 2, 'relaunched'); assert.equal(runtime.status().keepAwake, true);
    runtime.keepAwake(false); children[1].emit('close', 0);
    await new Promise(resolve => setTimeout(resolve, 3200));
    assert.equal(children.length, 2, 'stays off');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
