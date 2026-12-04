const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseCron, matchesCron, createScheduler } = require('../core/scheduler');
const { createKeyring } = require('../remote/keyring');
const { run: runService, macPlist, linuxUnit } = require('../node/service-cli');

test('scheduler parses 5-field cron with CRON_TZ, defaults disabled, and enforces single-leader guard', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agents-sched-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  assert.ok(parseCron('*/15 9-18 * * 1-5'));
  assert.equal(parseCron('invalid cron'), null);
  // 2026-12-04T01:30:00Z is 09:30 in Asia/Shanghai
  const ts = Date.parse('2026-12-04T01:30:00Z');
  assert.equal(matchesCron('30 9 * * *', ts, 'Asia/Shanghai'), true);
  assert.equal(matchesCron('30 9 * * *', ts, 'UTC'), false);

  let isLeader = false;
  const dispatched = [];
  const sched = createScheduler({
    dir,
    now: () => ts,
    canRun: () => isLeader,
    dispatch: async (item, ctx) => { dispatched.push({ id: item.id, messageId: ctx.messageId }); return { jobId: 'job-1', status: 'dispatched' }; },
  });

  const item = sched.create({ name: 'Morning Brief', cron: '30 9 * * *', tz: 'Asia/Shanghai', prompt: 'Summarize updates' });
  assert.equal(item.enabled, false);
  // Disabled -> does not fire even if leader
  isLeader = true;
  assert.equal((await sched.tick()).length, 0);

  // Enabled but follower -> does not fire
  sched.enable(item.id);
  isLeader = false;
  assert.equal((await sched.tick()).length, 0);

  // Enabled and leader -> fires once per minute
  isLeader = true;
  assert.equal((await sched.tick()).length, 1);
  assert.equal((await sched.tick()).length, 0); // deduped same minute
  assert.equal(dispatched.length, 1);
  assert.ok(sched.history(item.id).length >= 3);
});

test('keyring falls back cleanly to file mode and supports mocked macOS keychain', () => {
  const fileRing = createKeyring({ env: { MY_AGENTS_KEYRING: 'file' } });
  assert.equal(fileRing.mode(), 'file');
  assert.equal(fileRing.set('dev', 'tok').storage, 'file');

  const calls = [];
  const store = new Map();
  const macRing = createKeyring({
    platform: 'darwin',
    env: { MY_AGENTS_KEYRING: 'os' },
    exec: (cmd, args) => {
      calls.push([cmd, args[0]]);
      if (args[0] === 'add-generic-password') { store.set(args[5], args[7]); return ''; }
      if (args[0] === 'find-generic-password') return store.get(args[4]) || '';
      if (args[0] === 'delete-generic-password') { store.delete(args[4]); return ''; }
      return '';
    },
  });
  assert.equal(macRing.mode(), 'keychain');
  assert.equal(macRing.set('work', 'ma_agent_secret').storage, 'keyring');
  assert.equal(macRing.get('work'), 'ma_agent_secret');
  assert.equal(macRing.remove('work'), true);
  assert.equal(macRing.get('work'), '');
});

test('service-cli supports macOS LaunchAgent, Linux systemd, and no-systemd fallback', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agents-svc-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));

  assert.ok(macPlist({ label: 'io.my-agents.gateway', serverPath: '/app/server.js', nodePath: '/usr/bin/node', workDir: '/app', dataDir: home, claudeDir: home, bind: '127.0.0.1', port: 4321, proxyPort: 4322 }).includes('io.my-agents.gateway'));
  assert.ok(linuxUnit({ serverPath: '/app/server.js', nodePath: '/usr/bin/node', workDir: '/app', dataDir: home, claudeDir: home, bind: '127.0.0.1', port: 4321, proxyPort: 4322, mode: 'node', nodeArgs: ['--hub', 'ws://h:4321'] }).includes('my-agents execution node daemon'));

  const macCmds = [];
  const logs = [];
  const res = runService(['install', '--home', path.join(home, 'data')], {
    platform: 'darwin',
    home,
    out: { log: m => logs.push(m) },
    exec: (cmd, args) => { macCmds.push([cmd, ...args]); return { status: 0, stdout: 'ok', stderr: '' }; },
  });
  assert.ok(fs.existsSync(res.plistFile));
  assert.ok(macCmds.some(c => c[0] === 'launchctl' && c[1] === 'bootstrap'));

  // Linux without systemd falls back cleanly with warning
  const fallbackLogs = [];
  const fb = runService(['install', '--home', path.join(home, 'fb')], {
    platform: 'linux',
    home,
    out: { log: m => fallbackLogs.push(m) },
    exec: () => ({ status: 1, stdout: '', stderr: 'Failed to connect to bus' }),
    launch: () => ({ pid: 42424, unref() {} }),
  });
  assert.equal(fb.fallback, true);
  assert.equal(fb.pid, 42424);
  assert.ok(fallbackLogs.some(l => l.includes('降级为普通后台进程')));
});
