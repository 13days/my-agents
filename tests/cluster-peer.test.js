const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { createClusterNetwork } = require('../node/cluster-peer');
const until = async check => { const end = Date.now() + 3000; while (!await check()) { if (Date.now() > end) throw new Error('timeout'); await new Promise(r => setTimeout(r, 10)); } };

test('a different panel resumes an existing session on its original machine over the cluster link', async t => {
  const { serveNode } = require('../node/agent'), { attachRemoteNode } = require('../node/remote');
  const { createRegistry } = require('../core/registry'), { createSessionManager } = require('../core/session-manager');
  const members = [{ id: 'mac' }, { id: 'linux' }], servers = [], networks = [], opened = [];
  const registries = members.map(() => createRegistry({ defaultEngine: 'echo' }));
  for (const member of members) { const server = http.createServer(); await new Promise(r => server.listen(0, '127.0.0.1', r)); member.url = `http://127.0.0.1:${server.address().port}`; servers.push(server); }
  for (let index = 0; index < members.length; index++) {
    const id = members[index].id;
    const host = { id: 'local', platform: index ? 'linux' : 'darwin', homeDir: () => `/${id}`, resolveDir: dir => { if (dir !== `/${id}/project`) throw Error('wrong machine directory'); return dir; } };
    const engine = { id: 'echo', meta: { label: 'Echo' }, capabilities: { sessionId: 'assigned' }, detect: () => null, validModel: () => true, owns: async sid => id === 'mac' && sid === 'saved-session', async open(options) { opened.push({ id, ...options }); return { ready: Promise.resolve(options.sessionId), currentId: '', pendingCount: 0, busy: false, submit() { options.emit('text', { text: 'saved context on ' + id }); options.emit('done', {}); }, close: options.onClosed, stop: options.onClosed }; } };
    registries[index].addNode({ id: 'local', host }); registries[index].register(engine);
    const network = createClusterNetwork({ token: 'test-token', selfId: id, members, retryMs: 20, onPeer: (_, peer) => serveNode({ peer, host, engines: [engine], id }) });
    networks.push(network); servers[index].on('upgrade', (req, socket, head) => network.upgrade(req, socket, head));
  }
  t.after(() => { networks.forEach(network => network.stop()); servers.forEach(server => server.close()); });
  networks.forEach(network => network.start());
  // A transport may be visible while simultaneous connections are still
  // selecting their shared peer. Wait for both runtime handlers as well.
  await until(async () => {
    try { await Promise.all(networks.map((network, index) => network.peer(members[1 - index].id)?.call('hello', {}, { timeout: 200 }))); return networks.every(network => network.connected().length === 1); }
    catch { return false; }
  });
  await attachRemoteNode({ peer: networks[1].peer('mac'), registry: registries[1], transport: 'cluster' });
  const manager = createSessionManager({ registry: registries[1], resolveLocation: () => ({ machineId: 'mac', node: 'mac', cwd: '/mac/project' }), history: { ownerOf: () => null, messages: () => null, touch() {} } });
  t.after(() => manager.shutdown());
  const { run } = await manager.start({ engine: 'echo', sessionId: 'saved-session', machineId: 'mac', prompt: 'continue', cwd: '/mac/project' });
  await until(() => run.job.events.some(event => event.event === 'done'));
  assert.equal(opened[0].id, 'mac'); assert.equal(opened[0].resume, true); assert.equal(opened[0].cwd, '/mac/project');
  assert.equal(run.job.meta.machineId, 'mac');
  assert.match(run.job.events.find(event => event.event === 'text').data.text, /saved context on mac/);
});

test('panel cluster peers authenticate, discover identity and exchange RPC independently of engine nodes', async t => {
  const servers = [], networks = [], members = [{ id: 'a', url: '' }, { id: 'b', url: '' }];
  for (const member of members) { const server = http.createServer(); await new Promise(r => server.listen(0, '127.0.0.1', r)); member.url = `http://127.0.0.1:${server.address().port}`; servers.push(server); }
  for (let i = 0; i < 2; i++) { const network = createClusterNetwork({ token: 'shared-cluster-token', selfId: members[i].id, members, retryMs: 20 }); networks.push(network); servers[i].on('upgrade', (req, socket, head) => { if (!network.upgrade(req, socket, head)) socket.destroy(); }); }
  networks[1].handle('echo', (from, input) => ({ from, input }));
  t.after(() => { networks.forEach(n => n.stop()); servers.forEach(s => s.close()); });
  networks.forEach(n => n.start());
  let reply;
  await until(async () => {
    if (!networks[0].connected().includes('b')) return false;
    try { reply = await networks[0].call('b', 'echo', { ok: true }, { timeout: 500 }); return true; }
    catch { return false; }
  });
  assert.deepEqual(reply, { from: 'a', input: { ok: true } });
});

test('members stay connected when only the reverse connection direction is reachable', async t => {
  const members = [{ id: 'a' }, { id: 'b' }], servers = [], networks = [];
  for (const member of members) { const server = http.createServer(); await new Promise(r => server.listen(0, '127.0.0.1', r)); member.url = `http://127.0.0.1:${server.address().port}`; servers.push(server); }
  for (let index = 0; index < members.length; index++) {
    const network = createClusterNetwork({ token: 'reverse-direction', selfId: members[index].id, members, retryMs: 20 });
    networks.push(network);
    servers[index].on('upgrade', (req, socket, head) => { if (index === 1) { socket.end('HTTP/1.1 503 Service Unavailable\r\n\r\n'); return; } network.upgrade(req, socket, head); });
  }
  t.after(() => { networks.forEach(network => network.stop()); servers.forEach(server => server.close()); });
  networks[0].handle('echo', (from, input) => ({ from, input }));
  networks.forEach(network => network.start());
  await until(() => networks.every(network => network.connected().length === 1));
  assert.deepEqual(await networks[1].call('a', 'echo', { alive: true }), { from: 'b', input: { alive: true } });
});

test('the accepting peer can call control RPCs before the outgoing hello has returned', async t => {
 const members = [{ id: 'a' }, { id: 'b' }], servers = [], networks = [];
 let outcome;
 for (const member of members) { const server = http.createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); member.url = `http://127.0.0.1:${server.address().port}`; servers.push(server); }
 for (let index = 0; index < 2; index++) {
  const network = createClusterNetwork({ token: 'handshake-race', selfId: members[index].id, members, onPeer: (_, peer) => {
   if (index === 1) peer.call('echo', { duringHello: true }).then(value => { outcome = { value }; }, error => { outcome = { error }; });
  } });
  networks.push(network); servers[index].on('upgrade', (req, socket, head) => network.upgrade(req, socket, head));
 }
 t.after(() => { networks.forEach(network => network.stop()); servers.forEach(server => server.close()); });
 networks[0].handle('echo', (from, input) => ({ from, input }));
 networks[0].start();
 await until(() => outcome);
 assert.equal(outcome.error, undefined);
 assert.deepEqual(outcome.value, { from: 'b', input: { duringHello: true } });
});

test('a member that changed networks announces its new address and peers switch only to a reachable one', async t => {
  const servers = [];
  for (let i = 0; i < 2; i++) { const s = http.createServer((req, res) => { res.statusCode = 403; res.end(); }); await new Promise(r => s.listen(0, '127.0.0.1', r)); servers.push(s); }
  const portOf = s => s.address().port;
  // Each side has its own member list. "linux" still has mac's old office address (a closed port).
  const dead = http.createServer(); await new Promise(r => dead.listen(0, '127.0.0.1', r)); const deadUrl = `http://127.0.0.1:${portOf(dead)}`; dead.close();
  const macUrl = `http://127.0.0.1:${portOf(servers[0])}`, linuxUrl = `http://127.0.0.1:${portOf(servers[1])}`;
  const saved = [];
  const mac = createClusterNetwork({ token: 'tok', selfId: 'mac', members: [{ id: 'mac', url: macUrl }, { id: 'linux', url: linuxUrl }], retryMs: 20,
    advertise: () => ['http://10.255.255.1:1', macUrl] });
  const linuxMembers = [{ id: 'mac', url: deadUrl }, { id: 'linux', url: linuxUrl }];
  const linux = createClusterNetwork({ token: 'tok', selfId: 'linux', members: linuxMembers, retryMs: 20,
    probe: async url => url === macUrl || url === linuxUrl, onAddress: (id, url) => saved.push([id, url]) });
  servers[0].on('upgrade', (req, socket, head) => mac.upgrade(req, socket, head));
  servers[1].on('upgrade', (req, socket, head) => linux.upgrade(req, socket, head));
  t.after(() => { mac.stop(); linux.stop(); servers.forEach(s => s.close()); });
  mac.start(); linux.start();
  await until(() => saved.length === 1);
  assert.deepEqual(saved, [['mac', macUrl]]);
  assert.equal(linuxMembers[0].url, macUrl);
});

test('a configured address that still answers is kept even if the member advertises others', async t => {
  const servers = [];
  for (let i = 0; i < 2; i++) { const s = http.createServer((req, res) => { res.statusCode = 403; res.end(); }); await new Promise(r => s.listen(0, '127.0.0.1', r)); servers.push(s); }
  const [aUrl, bUrl] = servers.map(s => `http://127.0.0.1:${s.address().port}`), changes = [];
  const a = createClusterNetwork({ token: 'tok', selfId: 'a', members: [{ id: 'a', url: aUrl }, { id: 'b', url: bUrl }], retryMs: 20, advertise: () => ['http://127.0.0.1:2'] });
  const b = createClusterNetwork({ token: 'tok', selfId: 'b', members: [{ id: 'a', url: aUrl }, { id: 'b', url: bUrl }], retryMs: 20, probe: async () => true, onAddress: (...args) => changes.push(args) });
  servers[0].on('upgrade', (req, socket, head) => a.upgrade(req, socket, head));
  servers[1].on('upgrade', (req, socket, head) => b.upgrade(req, socket, head));
  t.after(() => { a.stop(); b.stop(); servers.forEach(s => s.close()); });
  a.start(); b.start();
  await until(() => a.connected().length === 1 && b.connected().length === 1);
  await new Promise(r => setTimeout(r, 100));
  assert.deepEqual(changes, []);
});

test('a member records for itself the address its peers verified, replacing its own stale entry', async t => {
  const servers = [];
  for (let i = 0; i < 2; i++) { const s = http.createServer((req, res) => { res.statusCode = 403; res.end(); }); await new Promise(r => s.listen(0, '127.0.0.1', r)); servers.push(s); }
  const [macUrl, linuxUrl] = servers.map(s => `http://127.0.0.1:${s.address().port}`), saved = [];
  const macMembers = [{ id: 'mac', url: 'http://10.255.255.9:4321' }, { id: 'linux', url: linuxUrl }];
  const mac = createClusterNetwork({ token: 'tok', selfId: 'mac', members: macMembers, retryMs: 20, advertise: () => [macUrl], onAddress: (id, url) => saved.push([id, url]) });
  const linux = createClusterNetwork({ token: 'tok', selfId: 'linux', members: [{ id: 'mac', url: macUrl }, { id: 'linux', url: linuxUrl }], retryMs: 20, probe: async () => true });
  servers[0].on('upgrade', (req, socket, head) => mac.upgrade(req, socket, head));
  servers[1].on('upgrade', (req, socket, head) => linux.upgrade(req, socket, head));
  t.after(() => { mac.stop(); linux.stop(); servers.forEach(s => s.close()); });
  mac.start(); linux.start();
  await until(() => saved.length === 1);
  assert.deepEqual(saved, [['mac', macUrl]]);
  assert.equal(macMembers[0].url, macUrl);
});

test('the side that accepted a connection redials after it drops instead of waiting for the initiator', async t => {
  const servers = [];
  for (let i = 0; i < 2; i++) { const s = http.createServer((req, res) => { res.statusCode = 403; res.end(); }); await new Promise(r => s.listen(0, '127.0.0.1', r)); servers.push(s); }
  const [aUrl, zUrl] = servers.map(s => `http://127.0.0.1:${s.address().port}`);
  // "a" initiates (smaller id); "z" accepts. Afterwards "a" can no longer dial out (stale address on its side).
  const aMembers = [{ id: 'a', url: aUrl }, { id: 'z', url: zUrl }];
  const a = createClusterNetwork({ token: 'tok', selfId: 'a', members: aMembers, retryMs: 20 });
  // At first only "a" can dial; "z" holds a dead address for "a" and just accepts.
  const zMembers = [{ id: 'a', url: 'http://127.0.0.1:1' }, { id: 'z', url: zUrl }];
  const z = createClusterNetwork({ token: 'tok', selfId: 'z', members: zMembers, retryMs: 20 });
  servers[0].on('upgrade', (req, socket, head) => a.upgrade(req, socket, head));
  servers[1].on('upgrade', (req, socket, head) => z.upgrade(req, socket, head));
  t.after(() => { a.stop(); z.stop(); servers.forEach(s => s.close()); });
  a.start(); z.start();
  await until(() => a.connected().length === 1 && z.connected().length === 1);
  await new Promise(r => setTimeout(r, 100)); // let z's own failed dial settle
  zMembers[0].url = aUrl; aMembers[1].url = 'http://127.0.0.1:1';
  a.peer('z').close();
  await until(() => z.connected().length === 0);
  await until(() => a.connected().length === 1 && z.connected().length === 1);
});


// Only a dials. Keep b's own watchdog out of these tests so we know which
// side closed the shared WebSocket, and hold each ping until explicitly ACKed.
async function controlLink(t) {
  const server = http.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const members = [{ id: 'a' }, { id: 'b', url: `http://127.0.0.1:${server.address().port}` }];
  const options = { token: 'control-link-test', members };
  const a = createClusterNetwork({ ...options, selfId: 'a', controlInterval: 240, controlTimeout: 80 });
  const b = createClusterNetwork({ ...options, selfId: 'b' });
  t.after(() => { a.stop(); b.stop(); server.close(); });
  server.on('upgrade', (...args) => b.upgrade(...args));
  const replies = [];
  b.handle('cluster.controlPing', () => new Promise(resolve => replies.push(() => resolve(true))));
  a.start();
  await until(() => a.peer('b'));
  return { a, b, replies, direct: a.peer('b'), control: a.status()[0].control };
}

test('checkpoint catch-up leaves the direct link available for control while the first batch is pending', async t => {
  const { createCheckpointMirror } = require('../core/conversations');
  const { a, b, direct } = await controlLink(t);
  b.handle('cluster.controlPing', () => true);
  const records = Array.from({length:157}, (_, i) => ({ id:`session-${i}`, machineId:'a', messages:[{text:'x'.repeat(12000)}] }));
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const arrived = [];
  b.handle('conversations.put', async (from, row) => {
    arrived.push([from, row.id]);
    await gate;
    return {ok:true};
  });
  const mirror = createCheckpointMirror({self:'a', read:()=>records, target:()=>({peer:a.peer('b'),term:1})});
  const work = mirror();
  try {
    await until(() => arrived.length >= 4);
    assert.equal(await direct.call('cluster.controlPing', {}, {timeout:2000}), true);
    assert.equal(arrived.length, 4);
  } finally { release(); await work; }
  assert.equal(a.peer('b'), direct);
  assert.deepEqual(arrived, records.map(row => ['a', row.id]));
});

test('late control replies on a slow direct link prevent repeated resets without replaying an in-flight write', async t => {
  const { a, b, replies, direct, control } = await controlLink(t);
  let writes = 0, finish;
  b.handle('session.submit', () => new Promise(resolve => { writes++; finish = resolve; }));
  const submission = direct.call('session.submit', { sid: 'active' }).catch(error => error.code);
  for (let i = 0; i < 3; i++) {
    await until(() => direct.closed || (replies.length > i && control.failures === 1));
    assert.equal(direct.closed, false, 'the previous ping was answered before the next probe');
    replies[i]();
    await until(() => direct.closed || control.failures === 0);
  }
  assert.equal(a.peer('b'), direct);
  assert.ok(control.lastAckAt && control.lastFailureAt && !control.lastResetAt);
  finish('accepted');
  assert.equal(await submission, 'accepted');
  assert.equal(writes, 1);
});

test('a fresh direct RPC reply breaks the timeout streak, but cannot mask a later stall', async t => {
  const { a, b, replies, direct, control } = await controlLink(t);
  b.handle('panel.tasks', () => ({ items: [] }));
  await until(() => control.failures === 1);
  assert.deepEqual(await a.call('b', 'panel.tasks'), { items: [] });
  await until(() => direct.closed || replies.length === 3);
  assert.equal(direct.closed, false, 'the same direct peer completed a new call between two ping timeouts');
  assert.ok(control.lastProgressAt && !control.lastAckAt, 'ordinary RPC progress is not a ping ACK');
  await until(() => direct.closed);
  assert.equal(replies.length, 3, 'one reply is not evidence for another pair of probes');
  assert.ok(control.lastResetAt);
});

test('one reply during the second probe cannot forgive a third timeout as well', async t => {
  const { a, b, replies, direct } = await controlLink(t);
  b.handle('panel.tasks', () => true);
  await until(() => replies.length === 2);
  assert.equal(await a.call('b', 'panel.tasks'), true);
  await until(() => direct.closed);
  assert.equal(replies.length, 3);
});

test('an expired write reply cannot heal the link or convert an unknown delivery into success', async t => {
  const { b, direct, control, replies } = await controlLink(t);
  let finish, writes = 0;
  b.handle('session.submit', () => new Promise(resolve => { writes++; finish = resolve; }));
  await until(() => control.failures === 1);
  await assert.rejects(direct.call('session.submit', { sid: 'active' }, { timeout: 30 }),
    error => error.code === 'NODE_TIMEOUT' && error.delivery !== 'not_sent');
  finish(true);
  await until(() => direct.closed);
  assert.equal(writes, 1);
  assert.equal(replies.length, 2);
  assert.ok(control.lastResetAt && !control.lastProgressAt);
});

test('inbound calls, notifications and a reply to a pre-probe request do not mask a dead return path', async t => {
  const { a, b, replies, direct, control } = await controlLink(t);
  let finish;
  b.handle('old', () => new Promise(resolve => { finish = resolve; }));
  a.handle('reverse', () => true);
  const old = direct.call('old');
  await until(() => control.failures === 1);
  finish('old');
  assert.equal(await old, 'old');
  b.peer('a').notify('session.event', { sid: 'old' });
  assert.equal(await b.call('a', 'reverse'), true);
  await until(() => direct.closed);
  assert.equal(replies.length, 2);
  assert.ok(control.lastResetAt);
});

test('a stalled RPC link with a live socket uses one trusted read hop and redials without replaying writes', async t => {
  const members = [{id:'a'},{id:'b'},{id:'c'},{id:'w',witness:true}], servers=[], networks=[];
  t.after(()=>{ networks.forEach(n=>n.stop()); servers.forEach(s=>s.close()); });
  for (const member of members) {
    const server=http.createServer(); servers.push(server);
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    member.url=`http://127.0.0.1:${server.address().port}`;
  }
  for (const [i,m] of members.entries()) {
    const net=createClusterNetwork({token:'control-test',selfId:m.id,members,retryMs:20,controlTimeout:60});
    networks.push(net); servers[i].on('upgrade',(...args)=>net.upgrade(...args));
  }
  const [a,b,c,w]=networks;
  let writes=0;
  b.handle('host.resolveDir',(source,{dir})=>source+dir);
  b.handle('session.submit',()=>++writes);
  for (const [i, network] of networks.entries()) {
    network.start();
    await until(() => networks.slice(0, i + 1).every(n => n.connected().length === 3) &&
      networks.slice(i + 1).every(n => n.connected().length === i + 1));
  }
  const direct=a.peer('b');
  b.peer('a').handle('cluster.controlPing',()=>new Promise(()=>{}));
  const params={target:'b',method:'host.resolveDir',params:{dir:'/project'}};
  await assert.rejects(w.call('c','cluster.readProbe',params),{status:403});
  await assert.rejects(a.call('c','cluster.readProbe',{...params,method:'session.submit'}),{status:403});
  for (const method of ['session.find','panel.accessLink','session.open','session.permission','host.createWorktree']) {
    await assert.rejects(a.call('c','cluster.readProbe',{...params,method}), {status:403});
  }
  assert.equal(writes,0);
  assert.equal(await a.recoverRead('b',direct,params.method,params.params),'c/project');
  // Both peers dial after a reset. A provisional socket can be discarded
  // during hello. Confirm the winning link with a read, never retry a write.
  await until(async () => {
    const current = a.peer('b');
    if (!current || current === direct) return false;
    try {
      const result = await current.call('host.resolveDir',params.params,{timeout:300});
      return current === a.peer('b') && result === 'a/project';
    } catch (error) {
      if (error.code !== 'NODE_DISCONNECTED') throw error;
      return false;
    }
  });
  assert.equal(writes,0);
  assert.equal(a.status().find(r=>r.id==='b').control.lastVia,'c');
});


test('stalled direct directory probe resumes on the new owner connection exactly once', async t => {
  const {serveNode} = require('../node/agent'), {attachRemoteNode} = require('../node/remote');
  const registry = require('../core/registry').createRegistry({defaultEngine:'echo'});
  const runtime = require('../node/execution-runtime').createExecutionRuntime();
  const members = [{id:'a'}, {id:'b'}, {id:'c'}], servers = [], networks = [], writes = [];
  const host = {homeDir:() => '/', resolveDir:dir => dir};
  let direct, probes = 0;
  t.after(() => { networks.forEach(n => n.stop()); servers.forEach(s => s.close()); runtime.shutdown(); });
  for (const item of members) {
    const server = http.createServer(); servers.push(server);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    item.url = `http://127.0.0.1:${server.address().port}`;
  }
  for (const [i, item] of members.entries()) {
    const network = createClusterNetwork({token:'probe-test', selfId:item.id, members, retryMs:30, controlTimeout:200,
      onPeer(from, peer) {
        if (item.id === 'a' && from === 'b') {
          return attachRemoteNode({peer, registry, transport:'cluster', recoverRead:network.recoverRead, log:{warn(){}}});
        }
        if (item.id !== 'b') return;
        const engine = {id:'echo', meta:{label:'Echo'}, capabilities:{sessionId:'assigned'}, owns:() => true,
          open(options) {
            writes.push(['open', from, peer === direct, options.cwd]);
            return {ready:Promise.resolve(options.sessionId), submit(id, input, steer, accept) {
              writes.push(['submit', from, peer === direct, input.prompt]); accept?.(); options.emit('done', {});
            }, close:options.onClosed, stop:options.onClosed};
          }};
        serveNode({peer, host, engines:[engine], runtime, ownerId:from, id:item.id});
        if (from === 'c') peer.handle('host.resolveDir', ({dir}) => { probes++; return dir; });
      }});
    networks.push(network); servers[i].on('upgrade', (...args) => network.upgrade(...args));
  }
  const [a,b] = networks;
  // Dial in one direction so the test never selects a short-lived duplicate.
  networks[0].start();
  await until(() => registry.node('b') && a.peer('c'));
  networks[1].start();
  await until(() => b.peer('c') && networks[2].peer('b'));
  direct = b.peer('a');
  const stalled = () => new Promise(() => {});
  direct.handle('host.resolveDir', stalled).handle('cluster.controlPing', stalled);
  const manager = require('../core/session-manager').createSessionManager({registry,
    history:{ownerOf:() => ({node:'b', project:'/project', engine:'echo'}), messages:() => null, touch(){}}});
  t.after(() => manager.shutdown());
  const {run} = await manager.start({sessionId:'project-thread', prompt:'once'});
  await until(() => run.job.events.some(e => e.event === 'done'));
  assert.equal(probes, 1);
  assert.deepEqual(writes, [['open','a',false,'/project'],['submit','a',false,'once']]);
  assert.ok(a.status().find(row => row.id === 'b').control.lastResetAt);
});
