const test = require('node:test');
const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { createCoordination, createCluster, createStandalone } = require('../core/cluster');
const { buildInfo } = require('../core/build-info');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, timeout = 5000) {
  const end = Date.now() + timeout;
  while (!await fn()) { if (Date.now() > end) assert.fail('Timed out: ' + fn); await sleep(10); }
}

async function mesh(t, { ids = ['a','b','c'], witness, leaseMs = 450, forkWorker, start = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'coordination-'));
  const members = ids.map(id => ({ id, label: id.toUpperCase(), witness: id === witness }));
  const nodes = {}, handlers = {}, links = {}, gateways = {}, hooks = {}, sessions = {}, busy = {}, violations = [];
  const file = (id, name) => path.join(root, id, name);
  const active = c => ids.filter(id => c ? nodes[id].canReceive(c) : nodes[id].canStart());
  for (const id of ids) {
    const dir = path.join(root, id);
    fs.mkdirSync(dir);
    const peers = ids.filter(to => to !== id);
    const table = handlers[id] = new Map();
    const network = links[id] = {
      starts: 0, stops: 0, start() { this.starts++; }, stop() { this.stops++; },
      connected: () => peers, status: () => peers.map(id => ({ id, connected: true })),
      handle(name, fn) { table.set(name, fn); },
      async call(to, name, data) {
        const call = () => handlers[to].get(name)(id, structuredClone(data));
        return hooks[name] ? hooks[name](id, to, data, call) : call();
      },
      broadcast(name, data) { return Promise.allSettled(peers.map(async to => ({ id: to, value: await this.call(to, name, data) }))); },
    };
    const channels = gateways[id] = {};
    for (const c of ['feishu', 'wecom']) channels[c] = {
      busy() { return !!this.held; },
      start() {
        if (active(c).join() !== id || active().length > 1) violations.push([id, c, active(c), active()]);
        this.running = true;
      },
      async stop() { if (this.delay) await this.delay; this.running = false; },
      reload() { if (this.running) violations.push('live reload: ' + id + c); },
    };
    const create = id === witness ? createCluster : createCoordination;
    nodes[id] = create({ dir, config: { nodeId: id, members, token: 'not-for-the-child' }, network,
      heartbeatMs: 45, electionMinMs: 60000, receiverStableMs: 100, leaseMs,
      ownedSessions: () => sessions[id] || [], canTransfer: () => !busy[id], forkWorker,
      gateway: { channels: id === witness ? undefined : channels, stop() {}, start() { violations.push('witness'); } },
      log: { warn() {} },
    });
  }
  t.after(async () => {
    await Promise.all(Object.values(nodes).map(n => n.stop()));
    fs.rmSync(root, { recursive: true, force: true });
    assert.deepEqual(violations, []);
  });
  if (start) {
    await Promise.all(Object.values(nodes).map(n => n.start()));
    await nodes.a.campaign();
    await until(() => gateways.a.feishu.running);
  }
  return { nodes, links, handlers, sessions, busy, hooks, gateways, file, active };
}

test('real forks keep direct peer bindings, validate grants, replicate checkpoints and drain before transfer', async t => {
  const { nodes: {a,b,c}, gateways, links, handlers, file, active, sessions, busy } = await mesh(t);
  const pids = [a,b,c].map(n => n.processStatus().pid);
  assert.equal(new Set([...pids, process.pid]).size, 4);
  assert.equal(a.processStatus().build.protocolVersion, buildInfo.protocolVersion);
  assert.equal(a.status().diagnostics.length, 2);
  assert.equal(a.status().lease.clock, 'monotonic');
  assert.ok(a.imLeaseRemainingMs('feishu') > 0 && a.imLeaseRemainingMs('feishu') <= 450);
  assert.equal(b.imLeaseRemainingMs('feishu'), 0);
  assert.equal(createStandalone({}).imLeaseRemainingMs('wecom'), Infinity);
  assert.equal(handlers.a.has('cluster.readProbe'), false);
  assert.equal(handlers.a.has('execution.start'), false);
  await assert.rejects(handlers.a.get('cluster.heartbeat')('intruder', {}));
  sessions.b = ['live']; assert.equal(b.ownerOf('live'), 'b');
  await until(() => c.ownerOf('live') === 'b');
  busy.a = true; await assert.rejects(c.transfer('b'), { status:409 }); busy.a = false;
  await assert.rejects(a.imReceivers({ feishu:'invalid' }), { status:400 });
  gateways.a.feishu.held = true;
  await b.imReceivers({ feishu: 'b' });
  await sleep(200); assert.deepEqual(active('feishu'), ['a']);
  let release;
  gateways.a.feishu.delay = new Promise(resolve => { release = resolve; });
  gateways.a.feishu.held = false;
  try {
    await until(() => !a.canReceive('feishu'));
    assert.deepEqual(active('feishu'), []);
    assert.equal(gateways.a.feishu.running, true);
    assert.equal(a.canReceive('wecom'), true);
    await assert.rejects(a.flushIM('feishu'), {status:409});
  } finally { release(); }
  await until(() => b.canReceive('feishu'));
  assert.equal(gateways.a.feishu.running, false);
  const name = 'panel-feishu-state.json';
  fs.writeFileSync(file('b', name), '{"turn":23}'); b.imChanged('feishu'); await b.flushIM('feishu');
  assert.equal(fs.readFileSync(file('a', name),'utf8'), '{"turn":23}');
  await until(() => fs.existsSync(file('c', name)));
  await until(() => a.receiver('feishu') === 'b');
  const term = a.status().term;
  await a.transfer('c');
  assert.equal(a.canStart(), false);
  await until(() => c.canStart() && b.canReceive('feishu'));
  assert.ok(c.status().term > term);
  assert.deepEqual(active(), ['c']);
  await assert.rejects(links.a.call('c', 'cluster.move', { target:'a', term }));
  await assert.rejects(links.a.call('c', 'cluster.imReceivers', { patch:{ feishu:'a' }, term }));
  assert.equal((await c.imReceivers()).feishu, 'b');
  assert.equal(links.a.stops, 0);
});

test('unexpected death fences immediately, rejects in-flight writes, preserves peers and the outstanding vote after respawn', async t => {
  const { nodes:{a,b}, links, hooks, sessions, gateways } = await mesh(t, { witness:'c', leaseMs: 1400 });
  const first = a.processStatus();
  let held, release;
  const wait = new Promise(resolve => { release = resolve; });
  hooks['cluster.imPreferences'] = async () => { held = true; await wait; return true; };
  const pending = assert.rejects(a.imReceivers({ wecom:'b' }), {status:503});
  await until(() => held);
  process.kill(first.pid, 'SIGKILL');
  await pending; release();
  assert.equal(a.processStatus().ready, false);
  assert.equal(a.canStart(), false);
  assert.equal(a.status().hasQuorum, false);
  assert.equal(a.canReceive('wecom'), false);
  assert.equal(a.receiver('wecom'), '');
  sessions.a = ['local']; assert.equal(a.ownerOf('local'), 'a');
  await assert.rejects(a.transfer('b'), {status:503});
  await until(() => !gateways.a.wecom.running && a.processStatus().ready);
  assert.notEqual(a.processStatus().pid, first.pid);
  assert.equal(a.processStatus().generation, first.generation + 1);
  assert.notEqual(a.processStatus().build.startedAt, first.build.startedAt);
  assert.equal(links.a.starts, 1); assert.equal(links.a.stops, 0);
  const vote = await links.b.call('a', 'cluster.requestVote', { candidateId:'b', term:100, snapshotIndex:100 });
  assert.equal(vote.granted, false);
  await a.campaign(); assert.equal(a.canStart(), false);
  await b.campaign(); assert.equal(b.canStart(), false);
  await until(async () => { await a.campaign(); return a.canStart(); });
});

test('coordinator restart cannot reuse a delegated lease or respond to old IPC; witness stays in-process', async t => {
  const pipes = [];
  const { nodes:{a,b,c}, active, links } = await mesh(t, { witness:'c', leaseMs: 700,
    forkWorker(...args) { const child = fork(...args); pipes.push(child); return child; },
  });
  assert.equal(c.processStatus, undefined);
  const pipe = pipes.find(child => child.pid === a.processStatus().pid);
  let frame;
  pipe.on('message', m => { if (m.context?.info.lease.valid) frame = m; });
  await a.imReceivers({ feishu:'b' });
  await until(() => b.canReceive('feishu') && frame);
  const restart = a.restart();
  assert.equal(a.canStart(), false);
  assert.equal(a.canReceive('wecom'), false);
  const result = await restart;
  assert.equal(result.ready, true);
  assert.equal(result.generation, 2);
  pipe.emit('message', frame);
  await a.campaign();
  assert.deepEqual(active(), []);
  assert.deepEqual(active('feishu'), ['b']);
  assert.equal(links.a.stops, 0);
  await until(() => !b.canReceive('feishu'));
  await until(async () => { await a.campaign(); return a.canStart(); });
  await a.stop(); await sleep(600);
  assert.equal(a.processStatus().pid, null);
  assert.equal(links.a.stops, 1);
});

test('a stalled worker and delayed IPC cannot restart the lease clock, even when parent timers have not run', {skip: process.platform === 'win32'}, async t => {
  const { nodes:{a}, gateways } = await mesh(t, { ids:['a'], leaseMs:250 });
  const pid = a.processStatus().pid;
  process.kill(pid, 'SIGSTOP');
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 340);
    assert.equal(a.canStart(), false);
    assert.equal(a.status().leader, '');
    assert.equal(a.status().hasQuorum, false);
    assert.equal(a.status().lease.valid, false);
    assert.equal(a.imLeaseRemainingMs('feishu'), 0);
    assert.equal(a.receiver('wecom'), '');
    await until(() => !gateways.a.wecom.running);
    await assert.rejects(a.flushIM('feishu'), {status:409});
    await until(() => a.processStatus().ready && a.processStatus().pid !== pid, 6500);
    await a.campaign(); assert.equal(a.canStart(), false);
  } finally { if (a.processStatus().pid === pid) process.kill(pid, 'SIGCONT'); }
});

test('delayed frames neither refresh a local grant nor commit a stale preference after the lease', async t => {
  let delay = false, resume;
  const queue = [];
  const { nodes:{a}, file } = await mesh(t, { ids:['a'], leaseMs:300, forkWorker(...args) {
    const child = fork(...args), send = child.send.bind(child);
    child.send = (frame, callback) => {
      if (!delay) return send(frame, callback);
      queue.push(() => send(frame, callback));
      return true;
    };
    resume = () => { delay = false; for (const deliver of queue.splice(0)) deliver(); };
    return child;
  } });
  delay = true;
  const stale = assert.rejects(a.imReceivers({ wecom:'a' }), {status:409});
  await sleep(400);
  assert.equal(a.canStart(), false);
  assert.equal(a.canReceive('wecom'), false);
  resume(); await stale;
  const disk = JSON.parse(fs.readFileSync(file('a','panel-cluster-state.json')));
  assert.equal(disk.imPrefs, undefined);
});

test('a fork exits on loss of the parent pipe without requiring a shutdown RPC', async t => {
  const child = fork(require.resolve('../core/coordination-worker'), [], { execArgv: [], serialization:'advanced', silent:true });
  t.after(() => { if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL'); });
  const { bridge, protocol } = require('../core/coordination-ipc');
  const ipc = bridge(child, { handlers:{}, failed: error => assert.fail(error) });
  const hello = await ipc.request('hello', { protocol, build:buildInfo }, 4000);
  assert.equal(hello.pid, child.pid);
  ipc.close(); child.disconnect();
  await until(() => child.exitCode !== null);
  assert.equal(child.exitCode, 0);
});

for (const key of ['protocol', 'build']) test(`mismatched ${key} fails before cluster startup`, async t => {
  const { nodes:{a} } = await mesh(t, { ids:['a'], start:false, forkWorker(...args) {
    const child = fork(...args), send = child.send.bind(child);
    child.send = (frame, callback) => {
      if (frame.method === 'hello') frame.input[key] = key === 'protocol' ? 99 : { protocolVersion: 99 };
      return send(frame, callback);
    };
    return child;
  } });
  await assert.rejects(a.start(), /协议版本/);
  assert.equal(a.processStatus().ready, false);
  assert.equal(a.canStart(), false);
});
