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

const everyMinute = { name: 'test', cron: '* * * * *', prompt: 'test', enabled: true };
function schedulerDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agents-sched-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('automatic minute is reserved on disk before dispatch; manual runs do not consume it', async t => {
  const dir = schedulerDir(t);
  let ts = Date.parse('2026-12-04T01:30:00Z'), finish;
  const now = () => ts;
  const sched = createScheduler({ dir, now, dispatch: () => new Promise(resolve => { finish = resolve; }) });
  const { id } = sched.create(everyMinute);
  const pending = sched.tick();
  ts += 10000;
  assert.deepEqual(await createScheduler({ dir, now }).tick(), []);
  assert.deepEqual(await sched.tick(), []);
  finish({ jobId: 'first' });
  await pending;
  const restarted = createScheduler({ dir, now });
  restarted.disable(id);
  restarted.enable(id);
  assert.deepEqual(await restarted.tick(), []);
  ts += 60000;
  await restarted.trigger(id, { manual: true });
  assert.equal((await createScheduler({ dir, now }).tick()).length, 1);
});

test('legacy metadata skips the last completed minute on upgrade', async t => {
  const dir = schedulerDir(t), now = () => 120000;
  const { id } = createScheduler({ dir, now }).create(everyMinute);
  const file = path.join(dir, 'schedules', id, 'meta.json');
  const meta = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete meta.lastFiredMinute;
  fs.writeFileSync(file, JSON.stringify({ ...meta, lastRunAt: now() }));
  assert.deepEqual(await createScheduler({ dir, now }).tick(), []);
});

for (const fail of [false, true]) test(`late ${fail ? 'failure' : 'success'} preserves edits and never resurrects a removed schedule`, async t => {
  const dir = schedulerDir(t), now = () => 120000;
  let finish, notifications = 0;
  const sched = createScheduler({ dir, now, onNotify: () => notifications++, dispatch: () => new Promise((resolve, reject) => {
    finish = () => fail ? reject(new Error('failed')) : resolve({ jobId: 'old' });
  }) });
  const { id } = sched.create({ ...everyMinute, notifyFeishu: { owner: 'old' } });
  const pending = sched.tick();
  sched.update(id, { prompt: 'new', accessGrants: {} });
  sched.disable(id);
  finish(); await pending;
  const saved = createScheduler({ dir, now }).get(id);
  assert.equal(saved.enabled, false);
  assert.equal(saved.prompt, 'new');
  assert.equal(saved.lastStatus, fail ? 'failed' : 'dispatched');
  for (const reuse of [false, true]) {
    if (!sched.get(id)) sched.create({ ...everyMinute, id });
    const run = sched.trigger(id, { manual: true });
    sched.remove(id);
    if (reuse) sched.create({ ...everyMinute, id, name: 'new', enabled: false });
    finish(); await run;
    if (reuse) {
      assert.equal(sched.get(id).lastStatus, null);
      assert.equal(sched.history(id).length, 1);
    } else assert.equal(fs.existsSync(path.join(dir, 'schedules', id)), false);
  }
  assert.equal(notifications, 0);
});

test('lease loss stops a tick between tasks and older completions cannot overwrite a newer run', async t => {
  const dir = schedulerDir(t);
  let leader = true, finish;
  const sched = createScheduler({ dir, now: () => 120000, canRun: () => leader,
    dispatch: (_, { manual }) => manual ? { jobId: 'new' } : new Promise(resolve => { finish = resolve; }) });
  const first = sched.create(everyMinute), second = sched.create(everyMinute);
  const pending = sched.tick();
  await sched.trigger(first.id, { manual: true });
  leader = false;
  finish({ jobId: 'old' });
  assert.equal((await pending).length, 1);
  assert.equal(sched.get(first.id).lastJobId, 'new');
  assert.equal(sched.get(second.id).lastFiredMinute, null);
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


test('browser: schedule controls respect the local leader through history repaint', {skip:!process.env.CHAT_WINDOW_CHROME}, async t => {
  const browser = await require('playwright').chromium.launch({executablePath:process.env.CHAT_WINDOW_CHROME});
  t.after(()=>browser.close());
  const page = await browser.newPage({hasTouch:true});
  page.setDefaultTimeout(4000);
  await page.setContent('<main id="render"></main>');
  await page.addStyleTag({path:path.resolve(__dirname,'..','panel.css')});
  await page.addScriptTag({path:path.resolve(__dirname, '..', 'schedules-ui.js')});
  const render = canRun => page.evaluate(canRun => window.MyAgentsSchedulesUI.renderSchedulesPage({
    container:document.querySelector('#render'), esc:String, rt:zh=>zh,
    api:async (_,url) => url === 'schedules' ? {canRun, items:[
      {id:'a',name:'A',enabled:false}, {id:'b',name:'B',enabled:true}
    ]} : {items:[]},
  }), canRun);
  await render(true);
  const submit = page.locator('[data-sched-form] button[type=submit]');
  assert.ok(await submit.isEnabled());
  await render(false);
  assert.ok(await page.locator('[data-sched]').first().evaluate(card => {
    card.classList.add('expandable-window');
    const expand = document.createElement('button');
    expand.className = 'window-expand'; card.append(expand);
    const remove = card.querySelector('[data-act=remove]').getBoundingClientRect();
    const box = expand.getBoundingClientRect();
    return remove.right <= box.left || remove.top >= box.bottom;
  }));
  const button = action => page.locator(`[data-act="${action}"]`).first();
  for (let i = 0; i < 2; i++) {
    assert.ok(await submit.isDisabled());
    for (const action of ['run','enable']) assert.ok(await button(action).isDisabled());
    for (const action of ['history','disable','remove']) assert.ok(await button(action).isEnabled());
    if (!i) {
      const old = await submit.elementHandle();
      await button('history').tap();
      await page.waitForFunction(node=>!node.isConnected, old);
    }
  }
});
