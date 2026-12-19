const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { createCluster, createStandalone } = require('../core/cluster');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, timeout = 2500) {
  const end = Date.now() + timeout;
  while (!await fn()) { if (Date.now() > end) assert.fail('Timed out: ' + fn); await sleep(10); }
}
const testLeaseMs = 650;
async function fixture(t, { legacy, witness, stable = 85 } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'im-lease-'));
  const ids = ['a','b','c'], members = ids.map(id => ({ id, label: id.toUpperCase(), witness: id === witness }));
  const nodes = {}, handlers = {}, gateways = {}, blocked = new Set(), hooks = {}, errors = [], events = [];
  const dir = id => path.join(root, id), file = (id, name) => path.join(dir(id), name);
  const link = (a,b) => [a,b].sort().join('-');
  const isolate = (id, on = true) => ids.forEach(other => blocked[on ? 'add' : 'delete'](link(id,other)));
  const active = c => ids.filter(id => nodes[id]?.canReceive(c));
  const start = async id => {
    fs.mkdirSync(dir(id), { recursive: true });
    handlers[id] = {};
    const network = {
      start() {}, stop() {}, connected: () => ids.filter(to => to !== id && !blocked.has(link(id,to))),
      handle(method, fn) { handlers[id][method] = fn; },
      async call(to, method, data) {
        if (blocked.has(link(id,to))) throw Error('partition');
        const call = () => handlers[to][method](id, structuredClone(data));
        return hooks[method] ? hooks[method](id, to, data, call) : call();
      },
      broadcast(method, data) { return Promise.allSettled(ids.filter(to => to !== id).map(async to => ({ id: to, value: await network.call(to, method, data) }))); },
    };
    const channels = gateways[id] = {};
    for (const c of ['feishu','wecom']) channels[c] = {
      running: false, held: false, busy() { return this.held; },
      start() {
        if (!this.running) events.push(`start:${id}:${c}`);
        if (active(c).join() !== id) errors.push('overlap ' + c + ': ' + active(c));
        this.running = true;
      },
      stop() { if (this.running) events.push(`stop:${id}:${c}`); this.running = false; },
      reload() { if (this.running) errors.push('live reload ' + id + c); },
    };
    const gateway = { stop() {}, start() {}, channels: legacy === id ? undefined : channels };
    nodes[id] = createCluster({ dir: dir(id), config: { members, nodeId: id }, gateway, network,
      heartbeatMs: 25, electionMinMs: 60000, leaseMs: testLeaseMs, receiverStableMs: stable,
      now: () => Date.now() + (id === 'b' ? 86400000 : 0), log: { warn() {} } });
    await nodes[id].start();
  };
  t.after(async () => {
    await Promise.all(Object.values(nodes).map(n => n.stop()));
    fs.rmSync(root, { recursive: true, force: true });
    assert.deepEqual(errors, []);
  });
  for (const id of ids) await start(id);
  await nodes.a.campaign();
  await until(() => active('feishu').join() === 'a');
  return { nodes, gateways, hooks, handlers, events, isolate, active, start, file };
}

test('partial updates on any panel; independent receivers, stability, drain, no coordination change', async t => {
  const { nodes: {a,b,c}, gateways, events, active, isolate } = await fixture(t, { stable: 140 });
  const term = a.status().term;
  assert.deepEqual((await a.imReceivers()).active, { feishu:'a', wecom:'a' });
  assert.equal((await b.imReceivers({ defaultMachine: 'b' })).defaultMachine, 'b');
  const saved = await c.imReceivers({ wecom: 'c' });
  assert.equal(saved.defaultMachine, 'b'); assert.equal(saved.feishu, '');
  assert.deepEqual(saved.machines.map(m => m.label), ['A','B','C']);
  gateways.a.feishu.held = true;
  await until(() => c.canReceive('wecom'));
  assert.deepEqual(active('feishu'), ['a']);
  gateways.a.feishu.held = false;
  await until(() => b.canReceive('feishu'));
  assert.deepEqual((await c.imReceivers()).active, { feishu:'b', wecom:'c' });
  gateways.b.feishu.held = true;
  await a.imReceivers({ feishu: 'a' });
  await sleep(testLeaseMs + 80);
  assert.deepEqual(active('feishu'), ['b'], 'busy receiver renews instead of losing the response');
  gateways.b.feishu.held = false;
  await until(() => a.canReceive('feishu'));
  assert.ok(events.indexOf('stop:b:feishu') < events.lastIndexOf('start:a:feishu'));
  await a.imReceivers({ feishu: '' });
  await until(() => b.canReceive('feishu'));
  isolate('b');
  await until(() => a.canReceive('feishu'));
  assert.equal(b.canReceive('feishu'), false);
  isolate('b', false); await sleep(75);
  assert.equal(a.canReceive('feishu'), true);
  await until(() => b.canReceive('feishu'));
  assert.equal(a.status().term, term); assert.equal(a.canStart(), true);
  assert.equal(events.includes('stop:c:wecom'), false);
});

test('receiver checkpoint survives delayed writes, unrelated snapshots, bot deletion, missed push and transfer', async t => {
  const { nodes: { a,b,c }, hooks, file, handlers } = await fixture(t);
  const config = 'panel-feishu.json', extra = 'panel-feishu-bot-cli_extra.json', state = 'panel-feishu-state.json';
  fs.writeFileSync(file('a',config), '{"appId":"cli_fixture"}'); a.imChanged('feishu'); await a.flushIM('feishu');
  await a.imReceivers({ feishu:'b' }); await until(() => b.canReceive('feishu'));
  assert.match(fs.readFileSync(file('b',config),'utf8'), /cli_fixture/);
  let stale;
  hooks['cluster.imWrite'] = async (from,to,data,call) => { stale ||= structuredClone(data); return call(); };
  fs.writeFileSync(file('b',extra), '{}'); b.imChanged('feishu'); await b.flushIM('feishu');
  fs.rmSync(file('b',extra)); fs.writeFileSync(file('b',state), '{"turn":2}'); b.imChanged('feishu'); await b.flushIM('feishu');
  await handlers.a['cluster.imWrite']('b', stale);
  assert.equal(fs.existsSync(file('a',extra)), false);
  fs.writeFileSync(file('a','panel-workspaces.json'), '{}'); await sleep(80);
  for (const id of ['a','b','c']) assert.equal(fs.readFileSync(file(id,state),'utf8'), '{"turn":2}');
  hooks['cluster.imWrite'] = async () => { throw Error('dropped'); };
  fs.writeFileSync(file('b',state), '{"turn":3}'); b.imChanged('feishu');
  await until(() => fs.readFileSync(file('a',state),'utf8') === '{"turn":3}');
  await a.transfer('c');
  await until(() => c.canStart());
  await until(() => b.canReceive('feishu'));
  assert.equal((await c.imReceivers()).feishu, 'b');
  assert.equal(fs.readFileSync(file('c',state),'utf8'), '{"turn":3}');
  assert.equal(await handlers.c['cluster.imWrite']('b',stale), false);
});

test('returning receiver restores unsent newer state after fencing, never over a busy fallback', async t => {
  const { nodes: { a,b }, isolate, file, gateways } = await fixture(t);
  await a.imReceivers({ feishu:'b' });
  await until(() => b.canReceive('feishu'));
  isolate('b');
  const name = 'panel-feishu-state.json';
  fs.writeFileSync(file('b',name), '{"receipt":42}'); b.imChanged('feishu');
  await until(() => a.canReceive('feishu'));
  gateways.a.feishu.held = true;
  await a.imReceivers({ feishu:'a' });
  isolate('b',false); await sleep(120);
  assert.equal(fs.existsSync(file('a',name)),false);
  gateways.a.feishu.held = false;
  await until(() => fs.existsSync(file('a',name)) && a.canReceive('feishu'));
  assert.equal(JSON.parse(fs.readFileSync(file('a',name))).receipt,42);
});

test('lost grant ACK, delayed grant, quorum loss, and coordinator restart cannot double receive', async t => {
  const { nodes, hooks, handlers, start, active, isolate } = await fixture(t);
  let old;
  hooks['cluster.imLease'] = async (from,to,req,call) => {
    old ||= structuredClone(req); await call(); throw Error('lost reply');
  };
  await nodes.a.imReceivers({ feishu:'b' });
  await until(() => nodes.b.canReceive('feishu'));
  await nodes.a.stop(); await start('a');
  await nodes.a.campaign(); assert.equal(nodes.a.canStart(), false, 'restart preserves the implicit promise');
  assert.deepEqual(active('feishu'), ['b']);
  isolate('b');
  await until(() => active('feishu').length === 0);
  await assert.rejects(handlers.b['cluster.imLease']('a',old));
  // A restarted voter may still hold a promise after the channel lease expires.
  await until(async () => { await nodes.c.campaign(); return nodes.c.canStart(); });
  assert.deepEqual(active('feishu'), ['c']);
  isolate('c'); await until(() => active('feishu').length === 0 && active('wecom').length === 0);
  await assert.rejects(nodes.c.imReceivers({ feishu:'a' }));
});

test('legacy peer without receiver capability never gets a delegation; witness and unknown fields rejected', async t => {
  const { nodes: { a }, hooks } = await fixture(t, { legacy:'b', witness:'c' });
  let leases = 0;
  hooks['cluster.imLease'] = async () => { leases++; };
  for (const patch of [null, [], { feishu:'c' }, { active:'b' }, { wecom:1 }, { defaultMachine:'unknown' }]) await assert.rejects(a.imReceivers(patch), { status:400 });
  const result = await a.imReceivers({ defaultMachine:'b' });
  assert.deepEqual(result.machines.map(m => m.id), ['a','b']);
  await sleep(190); assert.equal(leases, 0);
  assert.deepEqual((await a.imReceivers()).active, { feishu:'a', wecom:'a' });
  const single = createStandalone({});
  assert.equal((await single.imReceivers()).enabled, false);
  await assert.rejects(single.imReceivers({defaultMachine:'a'}), {status:409});
});


test('HTTP: real isolated panels route reads and writes to different receivers, with owner checks', { timeout: 50000 }, async t => {
  const { spawn } = require('node:child_process'), net = require('node:net');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'im-api-')), ids = ['im-a', 'im-b', 'im-c'];
  const reservations = await Promise.all(Array.from({length:6}, async () => {
    const server = net.createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); return server;
  }));
  const ports = reservations.map(s => s.address().port);
  await Promise.all(reservations.map(s => new Promise(resolve => s.close(resolve))));
  const members = ids.map((id,i) => ({ id, url:`http://127.0.0.1:${ports[i]}` }));
  const children = [], errors = [];
  t.after(async () => {
    await Promise.all(children.map(child => new Promise(resolve => {
      if (child.exitCode !== null || child.signalCode) return resolve();
      const timeout = setTimeout(() => child.kill('SIGKILL'), 3500);
      child.once('exit', () => { clearTimeout(timeout); resolve(); }); child.kill('SIGTERM');
    })));
    fs.rmSync(root, {recursive:true,force:true});
  });
  const grant = { id:'reader', role:'read', pairedAt:1, machineIds:ids, tokenHash:require('node:crypto').createHash('sha256').update('ma_agent_test').digest('hex') };
  for (const [i,id] of ids.entries()) {
    const home = path.join(root,id); fs.mkdirSync(home);
    fs.writeFileSync(path.join(home,'panel-cluster.json'), JSON.stringify({ clusterId:'im-api', nodeId:id, members, token:'isolated-test-only' }));
    fs.writeFileSync(path.join(home,'panel-external-agents.json'), JSON.stringify([grant]));
    const env = { ...process.env, HOME:home, MY_AGENTS_HOME:home, CLAUDE_DIR:path.join(home,'claude'), CLAUDE_CONFIG_DIR:path.join(home,'claude'), CODEX_HOME:path.join(home,'codex'),
      MY_AGENTS_BIND:'127.0.0.1', MY_AGENTS_NO_PROXY_SETUP:'1', MY_AGENTS_BACKGROUND_SERVICE:'0', PORT:String(ports[i]), PROXY_PORT:String(ports[i+3]) };
    const child = spawn(process.execPath,[path.join(__dirname,'..','server.js')],{env,stdio:['ignore','ignore','pipe']});
    child.stderr.on('data', data => { if (/Error:/.test(String(data))) errors.push(String(data).slice(0,300)); }); children.push(child);
  }
  async function api(i, route = 'im-receivers', body, status = 200, reader = false) {
    const response = await fetch(members[i].url + '/api/' + route, { method: !body ? 'GET' : route === 'im-receivers' ? 'POST' : 'PUT',
      headers: { 'Content-Type':'application/json', ...(reader ? {Authorization:'Bearer ma_agent_test'} : {}) }, body:JSON.stringify(body), signal:AbortSignal.timeout(6000) });
    const data = await response.json(); assert.equal(response.status, status, JSON.stringify(data)); return data;
  }
  await until(async () => {
    assert.ok(children.every(child => child.exitCode === null), errors.join('\n'));
    const data = await api(0).catch(() => null); return data?.active?.feishu && data.machines.every(m => m.online);
  }, 22000);
  const { leader, term } = await api(0,'cluster');
  const [feishu, wecom] = ids.filter(id => id !== leader);
  await api(0,'im-receivers',undefined,403,true); await api(1,'im-receivers',{feishu},403,true);
  await api(1,'im-receivers',{wecom:'invalid'},400);
  await api(1,'im-receivers',{defaultMachine:feishu});
  const config = await api(2,'im-receivers',{wecom});
  assert.equal(config.defaultMachine,feishu); assert.equal(config.feishu,'');
  await until(async () => { const {active} = await api(0); return active.feishu === feishu && active.wecom === wecom; }, 18000);
  const coordinator = ids.indexOf(leader);
  assert.equal((await api(coordinator,'wecom',{enabled:false,botId:'isolated'})).receiver, wecom);
  assert.equal((await api(coordinator,'feishu',{enabled:false,appId:'cli_isolated'})).execution.selfId, feishu);
  for (const [i,id] of ids.entries()) {
    assert.equal((await api(i,'wecom')).config.botId,'isolated');
    assert.equal((await api(i,'feishu')).config.appId,'cli_isolated');
    assert.equal(JSON.parse(fs.readFileSync(path.join(root,id,'panel-wecom.json'))).botId,'isolated');
    assert.equal(JSON.parse(fs.readFileSync(path.join(root,id,'panel-feishu.json'))).appId,'cli_isolated');
  }
  assert.equal((await api(0,'cluster')).term, term);
});
