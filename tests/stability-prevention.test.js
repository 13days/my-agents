const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { atomicWriteFile, atomicWriteJson, isDiskFullError, rotateLogCopyTruncate } = require('../core/safe-fs');
const { createBoundedMap } = require('../core/bounded-map');
const { createAccountVault } = require('../core/account-vault');
const { createRunStore } = require('../core/run-store');
const { createHeartflowStore } = require('../core/heartflow-store');
const { createCaptureStore } = require('../capture-store');
const { createDiskJanitor } = require('../core/disk-janitor');
const { createHealthMonitor } = require('../core/health-monitor');
const { createClusterAlert } = require('../core/cluster-alert');
const { buildHealthCard, buildAlertCard } = require('../core/health-card');

function tmpDir(t, prefix = 'my-agents-stab-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('safe-fs atomicWriteFile preserves original file and leaves no .tmp on ENOSPC, and copytruncate rotates logs', t => {
  const dir = tmpDir(t);
  const target = path.join(dir, 'panel-config.json');
  atomicWriteJson(target, { ok: true, dailyBudget: 10 }, { spaces: 2 });
  const before = fs.readFileSync(target, 'utf8');

  const enospcFs = {
    ...fs,
    writeFileSync() { throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }); },
  };
  assert.throws(() => atomicWriteFile(target, '{"broken":true}', { fsImpl: enospcFs }), err => isDiskFullError(err));
  assert.equal(fs.readFileSync(target, 'utf8'), before, 'original config must stay intact');
  assert.deepEqual(fs.readdirSync(dir).filter(n => n.endsWith('.tmp')), [], 'no orphan .tmp files');

  const log = path.join(dir, 'panel-service.log');
  fs.writeFileSync(log, 'x'.repeat(2048));
  const rotated = rotateLogCopyTruncate(log, { maxBytes: 1024, keep: 2 });
  assert.equal(rotated.rotated, true);
  assert.equal(fs.statSync(log).size, 0);
  assert.equal(fs.statSync(log + '.1').size, 2048);
});

test('bounded-map enforces maxEntries, maxBytes, LRU refresh and TTL expiry', () => {
  let clock = 1000;
  const evicted = [];
  const map = createBoundedMap({
    maxEntries: 3, maxBytes: 10, ttlMs: 500,
    sizeOf: v => v.length,
    onEvict: (k, _v, reason) => evicted.push([k, reason]),
    now: () => clock,
  });
  map.set('a', '1234'); // 4
  map.set('b', '1234'); // 8
  assert.equal(map.get('a'), '1234'); // refresh 'a', 'b' is now oldest
  map.set('c', '1234'); // 12 > 10 -> evicts 'b'
  assert.equal(map.has('b'), false);
  assert.equal(map.has('a'), true);
  assert.equal(map.bytes, 8);
  clock += 600;
  assert.equal(map.get('a'), undefined);
  assert.ok(evicted.some(([k, r]) => k === 'b' && r === 'evicted'));
  assert.ok(evicted.some(([k, r]) => k === 'a' && r === 'expired'));
});

test('account-vault compacts >1000 codex-pin preferences and preserves manual pins across cluster merge', t => {
  const dirA = tmpDir(t, 'vault-a-'), dirB = tmpDir(t, 'vault-b-');
  let clock = 1000;
  const a = createAccountVault({ dir: dirA, secret: 'shared-secret', nodeId: 'node-a', now: () => ++clock });
  const b = createAccountVault({ dir: dirB, secret: 'shared-secret', nodeId: 'node-b', now: () => ++clock });
  a.preference('codex-pin:manual-keep', { accountId: 'acc-1', manual: true });
  for (let i = 0; i < 1100; i++) {
    a.preference(`codex-pin:auto-${i}`, { accountId: 'acc-2', manual: false });
  }
  assert.ok(Object.keys(a.preferences()).filter(k => k.startsWith('codex-pin:')).length <= 300);
  assert.equal(a.preference('codex-pin:manual-keep')?.accountId, 'acc-1');
  assert.doesNotThrow(() => b.merge(a.export()));
  assert.equal(b.preference('codex-pin:manual-keep')?.accountId, 'acc-1');
});

test('run-store strips base64 images from meta.json, truncates huge tool outputs, and prunes only terminal old runs', t => {
  const dir = tmpDir(t, 'runs-');
  let clock = 1_000_000;
  const store = createRunStore({ dir, now: () => clock });
  const bigImg = Buffer.alloc(1024, 65).toString('base64');
  const r1 = store.begin({ sessionId: 'sess-1111', engine: 'claude' }, { messageId: 'msg-11111111', prompt: 'hi', images: [{ mimeType: 'image/png', data: bigImg }] });
  const metaOnDisk = JSON.parse(fs.readFileSync(path.join(dir, 'runs', r1.id, 'meta.json'), 'utf8'));
  assert.equal(metaOnDisk.input.images[0].data, undefined);
  assert.equal(metaOnDisk.input.images[0].bytes, 1024);

  store.journal(r1.id).append('tool_result', { id: 't1', output: 'Z'.repeat(80 * 1024) });
  const events = store.journal(r1.id).read();
  assert.ok(events[0].data.output.length < 40 * 1024);
  assert.equal(events[0].data.truncatedBytes, 80 * 1024);
  store.update(r1.id, { state: 'completed' });

  const r2 = store.begin({ sessionId: 'sess-2222', engine: 'claude' }, { messageId: 'msg-22222222', prompt: 'active' });
  store.update(r2.id, { state: 'running' });

  clock += 20 * 86400000;
  const res = store.prune({ maxAgeMs: 14 * 86400000 });
  assert.equal(res.removed, 1);
  assert.equal(res.remaining, 1);
  assert.equal(fs.existsSync(path.join(dir, 'runs', r1.id)), false);
  assert.equal(fs.existsSync(path.join(dir, 'runs', r2.id)), true);
});

test('heartflow-store prunes excess old messages while keeping messages referenced by pending proposals', t => {
  const dir = tmpDir(t, 'hf-');
  let clock = 1_700_000_000_000;
  const store = createHeartflowStore({ dir, now: () => clock });
  const msgs = [];
  for (let i = 0; i < 20; i++) msgs.push({ id: `m-${i}`, chatId: 'oc_1', senderId: 'ou_1', text: `msg ${i}`, createdAt: clock - (20 - i) * 86400000 });
  store.ingest(msgs);
  store.draft({ title: 'Keep old msg', summary: 'important', messageIds: ['m-0'], actions: [{ prompt: 'do it' }] });
  const res = store.prune({ maxMessages: 5, messageTtlDays: 7 });
  assert.ok(res.prunedMessages > 0);
  const snap = store.snapshot();
  assert.ok(snap.messages['m-0'], 'referenced message must be protected');
  assert.ok(Object.keys(snap.messages).length <= 6);
});

test('capture-store backs off on ENOSPC without throwing and disk-janitor never deletes dirty worktrees', async t => {
  const dir = tmpDir(t, 'janitor-');
  const faults = [];
  const cap = createCaptureStore(path.join(dir, 'panel-captures.jsonl'), {
    segmentBytes: 200, maxBytes: 400,
    onFault: (kind, err) => faults.push([kind, err.code]),
  });
  cap.setPaused(true);
  assert.equal(cap.append({ id: 1, responseBody: 'hello' }), false);
  assert.equal(cap.status().dropped, 1);
  cap.setPaused(false);
  assert.equal(cap.append({ id: 2, responseBody: 'hello' }), true);

  // Create a real git repo + one dirty worktree and verify janitor preserves it.
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  execFileSync('git', ['-C', repo, 'init', '-q']);
  execFileSync('git', ['-C', repo, 'config', 'user.email', 'test@example.com']);
  execFileSync('git', ['-C', repo, 'config', 'user.name', 'Test']);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'init\n');
  execFileSync('git', ['-C', repo, 'add', '.']);
  execFileSync('git', ['-C', repo, 'commit', '-q', '-m', 'init']);

  const wtParent = path.join(dir, 'workspaces', 'repo-test');
  fs.mkdirSync(wtParent, { recursive: true });
  const dirtyWt = path.join(wtParent, 'dirty-wt');
  execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', '-b', 'my-agents/dirty', dirtyWt, 'HEAD']);
  fs.writeFileSync(path.join(dirtyWt, 'uncommitted.txt'), 'keep me\n');
  const oldTime = new Date(Date.now() - 10 * 86400000);
  fs.utimesSync(dirtyWt, oldTime, oldTime);

  const janitor = createDiskJanitor({ dir, claudeDir: dir, tmpDir: path.join(dir, 'tmp') });
  const report = await janitor.runOnce({ emergency: false });
  assert.equal(fs.existsSync(dirtyWt), true, 'dirty worktree must NEVER be auto-deleted');
  assert.equal(report.dirtyWorktrees.length, 1);
  const clean = path.join(wtParent,'clean'), plain = path.join(wtParent,'plain');
  execFileSync('git', ['-C',repo,'worktree','add','-q','--detach',clean,'HEAD']);
  fs.mkdirSync(path.join(repo,'.git/info'),{recursive:true});
  fs.appendFileSync(path.join(repo,'.git/info/exclude'),'\nlocal-only\n');
  fs.writeFileSync(path.join(clean,'local-only'),'keep'); fs.mkdirSync(plain);
  for (const cwd of [clean,plain]) fs.utimesSync(cwd,oldTime,oldTime);
  const safe = createDiskJanitor({dir,claudeDir:dir,tmpDir:path.join(dir,'tmp'),hooks:{activeWorktreePaths:()=>[path.join(dirtyWt,'src')]}});
  for (const emergency of [false,true]) {
    const result = await safe.runOnce({emergency});
    assert.deepEqual(result.dirtyWorktrees.map(x=>x.path).sort(),[clean,plain]);
    assert.ok(result.dirtyWorktrees.every(x=>x.reviewOnly));
    assert.ok(fs.existsSync(plain)); assert.equal(fs.readFileSync(path.join(clean,'local-only'),'utf8'),'keep');
  }
});

test('health-monitor enforces hysteresis/confirmation and cluster-alert prevents alert storms', async () => {
  let clock = 10_000;
  let fakeFreeMb = 5000, fakeRssMb = 200;
  const transitions = [];
  const monitor = createHealthMonitor({
    dir: '/tmp',
    now: () => clock,
    statfs: async () => ({ bsize: 1024 * 1024, blocks: 10000, bavail: fakeFreeMb }),
    memoryUsage: () => ({ rss: fakeRssMb * 1024 * 1024, heapUsed: 100 * 1024 * 1024 }),
    heapStatistics: () => ({ heap_size_limit: 4096 * 1024 * 1024 }),
    onLevelChange: (next, prev) => transitions.push(`${prev}->${next}`),
  });

  // Single spike into yellow must not trigger immediately (needs 3 confirms).
  fakeFreeMb = 1800;
  await monitor.sample({ forceDisk: true });
  assert.equal(monitor.snapshot().level, 'green');
  clock += 70000; await monitor.sample({ forceDisk: true });
  assert.equal(monitor.snapshot().level, 'green');
  clock += 70000; await monitor.sample({ forceDisk: true });
  assert.equal(monitor.snapshot().level, 'yellow');

  // ENOSPC fault escalates immediately to red + pauses captures/worktrees.
  monitor.recordFault('enospc', Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }));
  assert.equal(monitor.snapshot().level, 'red');
  assert.equal(monitor.isDegraded('capturesPaused'), true);
  assert.equal(monitor.isDegraded('worktreesBlocked'), true);

  // Cluster alert: leader-only, dedup within cooldown, recovery notice once.
  const sent = [];
  let isLeader = false;
  let nodeSnap = monitor.snapshot();
  const alert = createClusterAlert({
    leadership: () => isLeader,
    localNode: () => ({ id: 'mac', label: 'Mac', snapshot: nodeSnap }),
    peers: () => [],
    notify: async payload => sent.push(payload),
    cooldownMs: 30 * 60 * 1000,
    maxPerHour: 2,
    now: () => clock,
  });

  await alert.check();
  assert.equal(sent.length, 0, 'follower must never emit alerts');

  isLeader = true;
  await alert.check();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].fresh.length, 1);
  const card = buildAlertCard(sent[0]);
  assert.equal(card.header.template, 'red');

  // Same fingerprint within 30m cooldown must not resend.
  clock += 60 * 1000;
  await alert.check();
  assert.equal(sent.length, 1);

  // Recovery sends a single recovery card.
  nodeSnap = { ...nodeSnap, level: 'green', reasons: [], degradation: {} };
  await alert.check();
  assert.equal(sent.length, 2);
  assert.equal(sent[1].recovered.length, 1);

  const healthCard = buildHealthCard({ overall: 'green', nodes: [{ id: 'mac', label: 'Mac', online: true, stability: nodeSnap }] }, { cleanResult: { reclaimedBytes: 10 * 1024 * 1024 } });
  assert.equal(healthCard.header.template, 'green');
  assert.match(healthCard.elements[0].text.content, /安全清理完成/);
  monitor.stop();
});

test('large disks with ample free space (e.g. 85 GiB free at 86% used) do not trigger false disk warnings', () => {
  const { createHealthMonitor } = require('../core/health-monitor');
  const mon = createHealthMonitor({
    dataDir: '/tmp',
    statfs: () => ({ bsize: 4096, blocks: Math.round(500 * 1024 * 1024 * 1024 / 4096), bavail: Math.round(85 * 1024 * 1024 * 1024 / 4096) }),
    memoryUsage: () => ({ rss: 200 * 1024 * 1024, heapUsed: 100 * 1024 * 1024, heapTotal: 200 * 1024 * 1024 }),
  });
  for (let i = 0; i < 5; i++) mon.sample();
  assert.equal(mon.snapshot().level, 'green');
});

test('a torn capture cannot swallow the immediate retry after segment reclamation', t => {
  const file = path.join(tmpDir(t,'torn-'),'captures.jsonl'), options = {segmentBytes:256,maxBytes:1024};
  const store = createCaptureStore(file,options); store.load();
  store.append({id:1,responseBody:'x'.repeat(220)}); store.append({id:2,responseBody:'second'});
  const write = fs.writeFileSync; let partial = false;
  try {
    fs.writeFileSync = (fd,data,...args) => {
      if (!partial && typeof fd === 'number' && Buffer.isBuffer(data)) {
        partial = true; fs.writeSync(fd,data,0,10); throw Object.assign(Error('full'),{code:'ENOSPC'});
      }
      return write(fd,data,...args);
    };
    assert.equal(store.append({id:3,responseBody:'recovered'}),true);
  } finally { fs.writeFileSync = write; }
  assert.equal(partial,true);
  const reopened = createCaptureStore(file,options); reopened.load(); assert.equal(reopened.get(3).responseBody,'recovered');
});

test('Heartflow follows an appended message through a lost receipt, recovery and stop', t => {
  const runs = require('../core/run-store').createRunStore({dir:tmpDir(t,'heart-observe-')});
  const observe = require('../core/heartflow').createDeliveryObserver(runs);
  const run = runs.begin({}, {messageId:'first'}), journal = runs.journal(run.id);
  const d = {messageId:'second'};
  journal.append('input',{id:'first'}); journal.append('error',{...d,delivery:'unknown'});
  assert.equal(observe(d).state,'unknown'); journal.append('turn',d);
  assert.equal(observe(d).state,'running'); journal.append('stopped',{});
  assert.equal(observe(d).state,'failed');
});
