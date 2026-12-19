const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { createCluster } = require('../core/cluster');

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(check, description) {
  const deadline = Date.now() + 4000;
  while (!check()) {
    if (Date.now() >= deadline) assert.fail('Timed out: '+description);
    await sleep(10);
  }
}
async function startAndElect(f) {
  const nodes = Object.values(f.clusters);
  await Promise.all(nodes.map(c => c.start()));
  await until(() => nodes.some(c => c.canStart()) && Object.values(f.gateways).some(g => g.active), 'majority election');
}
function mesh(ids) {
  const handlers = new Map(ids.map(id => [id, new Map()]));
  const blocked = new Set(), dropped = new Set();
  return Object.fromEntries(ids.map(id => [id, {
    start() {}, stop() {}, connected: () => ids.filter(other => other !== id && !blocked.has([id, other].sort().join(':'))),
    handle(method, fn) { handlers.get(id).set(method, fn); },
    async call(other, method, params) { if (blocked.has([id, other].sort().join(':'))) throw new Error('partition'); if (dropped.has(other + ':' + method)) throw new Error('dropped'); const fn = handlers.get(other).get(method); if (!fn) throw new Error('missing handler'); return fn(id, params); },
    async broadcast(method, params, { timeout } = {}) { return Promise.allSettled(ids.filter(other => other !== id).map(async other => ({ id: other, value: await (timeout ? Promise.race([this.call(other, method, params), sleep(timeout).then(() => { throw new Error('timeout'); })]) : this.call(other, method, params)) }))); },
    drop(method, on = true) { if (on) dropped.add(id + ':' + method); else dropped.delete(id + ':' + method); },
    block(other) { blocked.add([id, other].sort().join(':')); }, unblock(other) { blocked.delete([id, other].sort().join(':')); },
  }]));
}
function fixture(spec, initial = {}, clocks = {}, timing = {}) {
  const ids = spec.map(x => x.id), networks = mesh(ids), gateways = {}, clusters = {}, dirs = {};
  for (const member of spec) {
    const gateway = gateways[member.id] = { active: false, starts: 0, reloads: 0, async start() { this.active = true; this.starts++; }, async stop() { this.active = false; }, async reload() { this.reloads++; } };
    const dir = dirs[member.id] = fs.mkdtempSync(path.join(os.tmpdir(), `cluster-${member.id}-`));
    if (initial[member.id]) fs.writeFileSync(path.join(dir, 'panel-cluster-state.json'), JSON.stringify(initial[member.id]));
    clusters[member.id] = createCluster({ dir, config: { clusterId: 'c', nodeId: member.id, members: spec }, network: networks[member.id], gateway, now: () => Date.now() + (clocks[member.id] || 0), heartbeatMs: 30, electionMinMs: 60, leaseMs: 100, ...timing, random: () => ids.indexOf(member.id) / 10 });
  }
  return { clusters, gateways, networks, dirs };
}

async function controlled(t, spec = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]) {
  let clock = 0;
  const timing = { monotonicNow: () => clock, electionMinMs: 60000, heartbeatMs: 60000, leaseMs: 10000 };
  const f = fixture(spec, {}, {}, timing);
  t.after(async () => {
    await Promise.all(Object.values(f.clusters).map(c => c.stop()));
    for (const dir of Object.values(f.dirs)) fs.rmSync(dir, { recursive: true, force: true });
  });
  await Promise.all(Object.values(f.clusters).map(c => c.start()));
  return { ...f, timing, advance: ms => { clock += ms; } };
}

test('an ACK holder cannot elect itself with a disconnected third voter before the old lease expires', async t => {
  const { clusters: { a, b }, networks, advance } = await controlled(t);
  networks.a.block('c');
  await a.campaign(); // Only b ACKed a. c has no leader and would vote for b.
  assert.ok(a.canStart());
  networks.a.block('b');
  advance(9999);
  await b.campaign();
  assert.equal(b.status().term, a.status().term);
  assert.equal(b.canStart(), false);
  assert.ok(a.canStart());
  advance(1);
  await b.campaign();
  assert.equal(a.canStart(), false);
  assert.ok(b.canStart());
});

test('a heartbeat arriving during pre-vote cancels the pending self vote', async t => {
  const { clusters: { b }, networks } = await controlled(t);
  const broadcast = networks.b.broadcast.bind(networks.b);
  networks.b.broadcast = async (method, ...args) => {
    const replies = await broadcast(method, ...args);
    if (method === 'cluster.preVote') await networks.a.call('b', 'cluster.heartbeat', { term: 0, leaderId: 'a' });
    return replies;
  };
  await b.campaign();
  assert.equal(b.status().leader, 'a');
  assert.equal(b.status().term, 0);
});

test('witness ACK survives restart and fences higher-term votes, conflicting heartbeats and forged releases', async t => {
  const members = [{ id: 'a' }, { id: 'b' }, { id: 'w', witness: true }];
  const { clusters, networks, dirs, timing, advance } = await controlled(t, members);
  networks.a.block('b');
  await clusters.a.campaign();
  assert.ok(clusters.a.canStart());
  const term = clusters.a.status().term;
  const vote = { term: term + 1, candidateId: 'b', snapshotIndex: 10 };
  const call = (method, params) => networks.b.call('w', 'cluster.' + method, params);
  assert.equal((await call('release', { term: term + 1, target: 'b' })).accepted, false);
  assert.equal((await call('requestVote', vote)).granted, false);
  assert.equal((await call('heartbeat', { term: term + 1, leaderId: 'b' })).accepted, false);
  assert.equal(clusters.w.status().term, term);
  await clusters.w.stop();
  clusters.w = createCluster({ dir: dirs.w, config: { nodeId: 'w', members }, network: networks.w, ...timing });
  await clusters.w.start();
  assert.equal((await call('requestVote', vote)).granted, false);
  advance(timing.leaseMs);
  assert.equal((await call('requestVote', vote)).granted, true);
});

test('failed persistence cannot authorize a heartbeat ACK, and renewals do not rewrite the state file', async t => {
  const { networks, dirs } = await controlled(t);
  const state = path.join(dirs.b, 'panel-cluster-state.json');
  const beat = () => networks.a.call('b', 'cluster.heartbeat', { term: 0, leaderId: 'a' });
  fs.mkdirSync(state);
  await assert.rejects(beat());
  await assert.rejects(beat());
  fs.rmdirSync(state);
  assert.equal((await beat()).accepted, true);
  const inode = fs.statSync(state).ino;
  assert.equal((await beat()).accepted, true);
  assert.equal(fs.statSync(state).ino, inode);
});

test('explicit handoff releases a larger quorum only after fencing the old leader', async t => {
  const { clusters, networks, gateways } = await controlled(t, ['a','b','c','d','e'].map(id => ({ id })));
  await clusters.a.campaign();
  const term = clusters.a.status().term;
  assert.equal((await networks.c.call('b', 'cluster.transfer', { term: term + 1, target: 'b' })).accepted, false);
  await clusters.a.transfer('b');
  assert.equal(gateways.a.active, false);
  for (let i = 0; i < 20 && !clusters.b.canStart(); i++) await sleep(5);
  assert.ok(clusters.b.canStart());
  assert.equal((await networks.a.call('c', 'cluster.heartbeat', { term, leaderId: 'a' })).accepted, false);
  assert.equal(Object.values(clusters).filter(c => c.canStart()).length, 1);
});

test('three voters elect exactly one Feishu gateway leader', async t => {
  const f = fixture([{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
  t.after(() => Promise.all(Object.values(f.clusters).map(c => c.stop())));
  await startAndElect(f);
  assert.equal(Object.values(f.gateways).filter(g => g.active).length, 1);
  assert.equal(Object.values(f.clusters).filter(c => c.status().role === 'leader').length, 1);
});

test('minority partition is fenced while majority keeps one leader', async t => {
  const f = fixture([{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
  t.after(() => Promise.all(Object.values(f.clusters).map(c => c.stop())));
  await startAndElect(f);
  const leader = Object.keys(f.clusters).find(id => f.clusters[id].status().role === 'leader');
  for (const other of Object.keys(f.clusters).filter(id => id !== leader)) f.networks[leader].block(other);
  await until(() => !f.gateways[leader].active && Object.values(f.gateways).some(g=>g.active),'partition failover');
  assert.equal(f.gateways[leader].active, false, 'isolated old leader is fenced');
  assert.equal(Object.values(f.gateways).filter(g => g.active).length, 1, 'majority elects one replacement');
});

test('two panels without a witness do not advertise automatic failover', async t => {
  const f = fixture([{ id: 'a' }, { id: 'b' }]);
  t.after(() => Promise.all(Object.values(f.clusters).map(c => c.stop())));
  await startAndElect(f);
  assert.equal(f.clusters.a.status().automaticFailover.enabled, false);
  f.networks.a.block('b'); await sleep(220);
  assert.equal(Object.values(f.gateways).filter(g => g.active).length, 0);
});

test('two panels plus witness keep automatic failover and witness never starts gateway', async t => {
  const f = fixture([{ id: 'a' }, { id: 'b' }, { id: 'w', witness: true }]);
  t.after(() => Promise.all(Object.values(f.clusters).map(c => c.stop())));
  await startAndElect(f);
  assert.equal(f.clusters.a.status().automaticFailover.enabled, true);
  assert.equal(f.gateways.w.starts, 0);
});


test('the leader replicates versioned Feishu state and conversation tags', async t => {
  const f = fixture([{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
  t.after(() => Promise.all(Object.values(f.clusters).map(c => c.stop())));
  for (const dir of Object.values(f.dirs)) { fs.writeFileSync(path.join(dir, 'panel-feishu.json'), '{"enabled":true}'); fs.writeFileSync(path.join(dir, 'panel-feishu-state.json'), '{"bindings":{}}'); }
  await startAndElect(f);
  const leader = Object.keys(f.clusters).find(id => f.clusters[id].status().role === 'leader');
  fs.writeFileSync(path.join(f.dirs[leader], 'panel-feishu-state.json'), '{"bindings":{"topic":{"id":"s"}}}');
  const labels = require('../core/session-tags').createSessionTags;
  const catalog = labels(f.dirs[leader]).apply({ action:'create', name:'产品需求', sessions:['test-session'] });
  const favorites = dir => require('../core/session-pins').createSessionPins(dir,'favorite');
  const folders = favorites(f.dirs[leader]).edit({action:'create',name:'开发',sessions:['test-session']});
  await until(() => Object.keys(f.clusters).every(id => labels(f.dirs[id]).read().tags.length &&
    fs.readFileSync(path.join(f.dirs[id], 'panel-feishu-state.json'), 'utf8').includes('topic')), 'replicated labels and bindings');
  for (const id of Object.keys(f.clusters).filter(id => id !== leader)) {
    assert.deepEqual(favorites(f.dirs[id]).snapshot(),folders);
    assert.match(fs.readFileSync(path.join(f.dirs[id], 'panel-feishu-state.json'), 'utf8'), /topic/);
    assert.deepEqual(labels(f.dirs[id]).read(), catalog);
  }
});


test('a stale member with a high term rejoins without preventing the freshest majority from electing', async t => {
  const f = fixture([{ id: 'a' }, { id: 'b' }, { id: 'c' }], { a: { term: 100, votedFor: 'a', snapshotIndex: 0 }, b: { term: 3, snapshotIndex: 22 }, c: { term: 3, snapshotIndex: 22 } }, {}, {electionMinMs:60000,heartbeatMs:60000,leaseMs:10000});
  t.after(() => Promise.all(Object.values(f.clusters).map(c => c.stop())));
  await Promise.all(Object.values(f.clusters).map(c => c.start()));
  // Test the stale pre-vote before a snapshot can catch a up. After
  // replication it is a legitimate candidate in any later election.
  await f.clusters.a.campaign();
  assert.equal(f.clusters.a.canStart(),false);
  assert.equal(f.gateways.a.starts,0);
  await f.clusters.b.campaign(); // observes the higher term
  assert.equal(f.clusters.b.status().term,100);
  await f.clusters.b.campaign();
  assert.ok(f.clusters.b.canStart());
  const leaders = Object.values(f.clusters).filter(c => c.status().role === 'leader');
  assert.equal(leaders.length, 1);
  assert.notEqual(leaders[0].status().nodeId, 'a');
  assert.ok(Object.values(f.clusters).every(c => c.status().leader === leaders[0].status().nodeId));
  assert.equal(Object.values(f.gateways).filter(g => g.active).length, 1);
});

for (const jump of [-60000, 60000]) test(`wall clock jump ${jump}ms cannot keep an isolated gateway leader alive`, async t => {
  const clocks = {}, f = fixture([{id:'a'},{id:'b'},{id:'c'}], {}, clocks);
  t.after(async () => { await Promise.all(Object.values(f.clusters).map(c => c.stop())); for (const dir of Object.values(f.dirs)) fs.rmSync(dir,{recursive:true,force:true}); });
  await startAndElect(f);
  const leader = Object.keys(f.clusters).find(id => f.clusters[id].status().role === 'leader'); assert.ok(leader);
  clocks[leader] = jump;
  for (const other of Object.keys(f.clusters).filter(id => id !== leader)) f.networks[leader].block(other);
  await until(() => !f.gateways[leader].active && Object.values(f.gateways).some(g=>g.active),'wall clock failover');
  assert.equal(f.gateways[leader].active, false);
  assert.equal(Object.values(f.gateways).filter(g => g.active).length, 1);
  assert.equal(f.clusters[leader].canStart(), false);
});

test('a leadership transfer makes the requested node the leader, not whoever wins a later election', async t => {
  const f = fixture([{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
  t.after(() => Promise.all(Object.values(f.clusters).map(c => c.stop())));
  await startAndElect(f);
  for (let round = 0; round < 6; round++) {
    const leader = Object.keys(f.clusters).find(id => f.clusters[id].status().role === 'leader');
    const target = Object.keys(f.clusters).filter(id => id !== leader)[round % 2];
    // The leader's state just changed (as it does constantly with Feishu traffic): followers lag a snapshot.
    // Routine snapshot pushes to the target are slow/lost, so it is a version behind the leader.
    f.networks[target].drop('cluster.snapshot');
    fs.writeFileSync(path.join(f.dirs[leader], 'panel-feishu-state.json'), JSON.stringify({ round, at: Date.now() }));
    await until(()=>f.clusters[target].status().snapshotIndex < f.clusters[leader].status().snapshotIndex,'snapshot lag');
    assert.ok(f.clusters[target].status().snapshotIndex < f.clusters[leader].status().snapshotIndex, 'target lags');
    f.networks[target].drop('cluster.snapshot', false);
    await f.clusters[leader].transfer(target);
    await until(()=>f.clusters[target].canStart() && f.gateways[target].active,'handoff to '+target);
    assert.equal(f.clusters[target].status().role, 'leader', `round ${round}: ${leader} -> ${target}`);
    await sleep(80);
    assert.equal(Object.values(f.gateways).filter(g => g.active).length, 1, 'exactly one gateway');
    assert.ok(f.gateways[target].active);
  }
});

test('a leader on a slow link keeps its lease when one follower is down', async t => {
  const f = fixture([{ id: 'a' }, { id: 'b' }, { id: 'c' }], {}, {}, { leaseMs: 600 });
  t.after(() => Promise.all(Object.values(f.clusters).map(c => c.stop())));
  await startAndElect(f);
  const leader = Object.keys(f.clusters).find(id => f.clusters[id].status().role === 'leader');
  const [down, slow] = Object.keys(f.clusters).filter(id => id !== leader);
  f.networks[leader].block(down);
  // The only remaining voter answers after 40ms, longer than the 30ms heartbeat interval.
  const call = f.networks[leader].call.bind(f.networks[leader]);
  f.networks[leader].call = async (other, method, params) => { if (other === slow && method === 'cluster.heartbeat') await sleep(40); return call(other, method, params); };
  await sleep(1200);
  assert.equal(f.clusters[leader].status().role, 'leader', JSON.stringify(f.clusters[leader].status().lastStepDown));
});

test('a slow follower receives one snapshot transfer at a time instead of a new copy every heartbeat', async t => {
  const spec = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const { clusters, networks, dirs } = fixture(spec, {}, {}, {electionMinMs:60000,leaseMs:5000});
  let release, transfers=0, beats=0;
  const held = new Promise(resolve => { release=resolve; });
  const original = networks.a.call.bind(networks.a);
  networks.a.call = async (other, method, params, options) => {
    if (other === 'c' && method === 'cluster.heartbeat') beats++;
    if (other === 'c' && method === 'cluster.snapshot' && ++transfers === 1) await held;
    return original(other, method, params, options);
  };
  t.after(async () => {
    release();
    await Promise.all(Object.values(clusters).map(c => c.stop()));
    for (const dir of Object.values(dirs)) fs.rmSync(dir, {recursive:true,force:true});
  });
  await Promise.all(Object.values(clusters).map(c => c.start()));
  await clusters.a.campaign();
  assert.ok(clusters.a.canStart());
  await until(()=>transfers > 0,'initial snapshot');
  const file = 'panel-session-tags.json';
  const payload = JSON.stringify({tags:[{id:'t',name:'x',sessions:[]}]});
  const start = beats;
  fs.writeFileSync(path.join(dirs.a,file), payload);
  const applied = id => fs.existsSync(path.join(dirs[id],file)) && fs.readFileSync(path.join(dirs[id],file),'utf8') === payload;
  await until(()=>beats >= start + 3 && applied('b'),'healthy peer caught up while slow peer blocked');
  assert.equal(transfers,1,'heartbeats must not duplicate the blocked transfer');
  assert.equal(applied('c'),false);
  release();
  await until(()=>applied('c'),'slow peer received the newest snapshot');
  assert.equal(transfers,2,'only the initial and latest snapshots should be sent');
});

test('codec-2 followers receive compressed deltas and recover with a full snapshot after local drift', async t => {
  const f = fixture([{ id: 'a' }, { id: 'b' }, { id: 'c' }], {}, {}, {electionMinMs:60000, leaseMs:5000});
  const pushes = [];
  for (const id of ['a', 'b', 'c']) {
    const original = f.networks[id].call.bind(f.networks[id]);
    f.networks[id].call = async (other, method, params, options) => {
      if (method === 'cluster.snapshot' && params.codec) {
        const changed = JSON.parse(require('zlib').gunzipSync(Buffer.from(params.data, 'base64')).toString());
        pushes.push({ to: other, changed: Object.keys(changed) });
      }
      return original(other, method, params, options);
    };
  }
  t.after(() => Promise.all(Object.values(f.clusters).map(c => c.stop())));
  for (const dir of Object.values(f.dirs)) { fs.writeFileSync(path.join(dir, 'panel-feishu.json'), '{"enabled":true}'); fs.writeFileSync(path.join(dir, 'panel-feishu-state.json'), '{"n":0}'); }
  await Promise.all(Object.values(f.clusters).map(c => c.start())); await f.clusters.a.campaign();
  const leader = Object.keys(f.clusters).find(id => f.clusters[id].status().role === 'leader');
  const follower = Object.keys(f.clusters).find(id => id !== leader);
  const replicate = async n => {
    const payload = JSON.stringify({n}), file = 'panel-feishu-state.json';
    fs.writeFileSync(path.join(f.dirs[leader], file), payload);
    const until = Date.now() + 3000;
    while (fs.readFileSync(path.join(f.dirs[follower], file), 'utf8') !== payload) {
      assert.ok(Date.now() < until, 'follower did not apply snapshot ' + n);
      await sleep(10);
    }
  };
  await replicate(1);
  pushes.length = 0;
  await replicate(2);
  const later = pushes.filter(p => p.to === follower);
  assert.ok(later.length >= 1, 'a delta was pushed');
  assert.deepEqual(later[0].changed, ['panel-feishu-state.json']);
  assert.equal(fs.readFileSync(path.join(f.dirs[follower], 'panel-feishu-state.json'), 'utf8'), '{"n":2}');
  // A follower file that drifted locally cannot be reconstructed; the leader falls back to sending every file.
  fs.writeFileSync(path.join(f.dirs[follower], 'panel-feishu.json'), '{"enabled":false}');
  await replicate(3);
  assert.equal(fs.readFileSync(path.join(f.dirs[follower], 'panel-feishu-state.json'), 'utf8'), '{"n":3}');
  assert.equal(fs.readFileSync(path.join(f.dirs[follower], 'panel-feishu.json'), 'utf8'), '{"enabled":true}');
});

test('every member learns which panel holds a live session, and ownership follows the run', async t => {
  const spec = [{ id: 'a' }, { id: 'b' }, { id: 'c' }], owned = { a: [], b: [], c: [] };
  const ids = spec.map(x => x.id), networks = mesh(ids), clusters = {};
  for (const member of spec) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `cluster-own-${member.id}-`));
    clusters[member.id] = createCluster({ dir, config: { clusterId: 'c', nodeId: member.id, members: spec }, network: networks[member.id], gateway: { async start() {}, async stop() {} }, ownedSessions: () => owned[member.id], heartbeatMs: 30, electionMinMs: 60000, leaseMs: 3000, random: () => ids.indexOf(member.id) / 10 });
  }
  t.after(() => Promise.all(Object.values(clusters).map(c => c.stop())));
  await Promise.all(Object.values(clusters).map(c => c.start())); await clusters.a.campaign();
  assert.ok(clusters.a.canStart());
  const leader = ids.find(id => clusters[id].status().role === 'leader');
  const follower = ids.find(id => id !== leader), other = ids.find(id => id !== leader && id !== follower);
  owned[follower] = ['s1']; owned[leader] = ['s2'];
  await until(()=>ids.every(id => clusters[id].ownerOf('s1') === follower && clusters[id].ownerOf('s2') === leader),'initial session owners');
  for (const id of ids) { assert.equal(clusters[id].ownerOf('s1'), follower, id); assert.equal(clusters[id].ownerOf('s2'), leader, id); }
  assert.equal(clusters[other].ownerOf('nope'), '');
  owned[follower] = []; owned[other] = ['s1'];
  await until(()=>ids.every(id => clusters[id].ownerOf('s1') === other),'new session owner');
  for (const id of ids) assert.equal(clusters[id].ownerOf('s1'), other, id);
});
