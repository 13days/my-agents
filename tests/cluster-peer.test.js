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
