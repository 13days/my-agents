const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const { createRegistry } = require('../core/registry');
const { createSessionManager } = require('../core/session-manager');
const { createLocalHost } = require('../hosts/local');
const { createPeer } = require('../node/rpc');
const { pairTransports, wsTransport } = require('../node/transports');
const { serveNode } = require('../node/agent');
const { attachRemoteNode } = require('../node/remote');
const { createNodeHub, remoteCommand } = require('../node/hub');

// An engine on the node that echoes prompts, with optional permission requests.
function echoEngine() {
  const opened = [];
  return {
    opened,
    id: 'echo', meta: { label: 'Echo', short: 'Echo' }, capabilities: { sessionId: 'discovered', steer: 'restart', permissions: 'none' },
    detect: () => ({ path: '/usr/bin/echo', version: '1.0' }),
    validModel: model => model === 'ok-model', owns: async id => id === 'thread-on-node',
    async open(options) {
      opened.push(options);
      let current = '', resolveReady; const responses = [];
      return {
        ready: new Promise(resolve => { resolveReady = resolve; }), responses,
        submit(turnId, input, steer, onAccept) {
          current = turnId; onAccept?.();
          options.emit('turn', { id: turnId });
          resolveReady(options.sessionId || 'thread-on-node');
          setImmediate(() => { options.emit('text', { text: 'echo:' + input.prompt }); options.emit('done', {}); current = ''; options.onIdle(); });
        },
        stop() { current = ''; options.onClosed(); }, close() { options.onClosed(); },
        respondPermission(id, behavior) { responses.push([id, behavior]); },
        get currentId() { return current; }, get pendingCount() { return 0; }, get busy() { return !!current; },
      };
    },
  };
}

async function connected(engine = echoEngine()) {
  const [hubSide, nodeSide] = pairTransports();
  serveNode({ peer: createPeer(nodeSide), host: createLocalHost(), engines: [engine], id: 'devbox', label: '云端开发机' });
  const registry = createRegistry({ defaultEngine: 'echo' });
  registry.addNode({ id: 'local', host: createLocalHost() });
  const hubPeer = createPeer(hubSide);
  const node = await attachRemoteNode({ peer: hubPeer, registry, log: { warn() {} } });
  const touched = [];
  const manager = createSessionManager({ registry, log: { warn() {} }, history: { ownerOf: () => null, messages: () => null, touch: (id, patch) => touched.push([id, patch]) } });
  return { registry, manager, node, engine, hubPeer, touched };
}
const until = async (check, ms = 2000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw new Error('timeout'); await new Promise(r => setTimeout(r, 5)); } };

test('a remote node registers proxy adapters and runs sessions through the same manager', async () => {
  const { registry, manager, node, engine, touched } = await connected();
  assert.equal(node.id, 'devbox');
  assert.equal(node.remote, true);
  assert.equal(registry.adapter('echo', 'local'), null);
  assert.equal(registry.describe(registry.get('echo')).nodes[0].label, '云端开发机');
  const { sessionId, run } = await manager.start({ engine: 'echo', node: 'devbox', prompt: 'hi', cwd: os.tmpdir(), model: 'bad model!' });
  assert.equal(sessionId, 'thread-on-node');
  assert.equal(touched[0][1].node, 'devbox');
  assert.equal(engine.opened[0].model, '', 'the node re-validates models');
  await until(() => run.job.events.some(e => e.event === 'done'));
  assert.deepEqual(run.job.events.map(e => e.event), ['input', 'turn', 'text', 'done']);
  assert.equal(run.job.events.find(e => e.event === 'text').data.text, 'echo:hi');
  await until(() => !manager.busy(sessionId));
  manager.send(sessionId, { prompt: 'again', mode: 'queue' });
  await until(() => run.job.events.filter(e => e.event === 'done').length === 2);
  assert.ok(run.job.events.some(e => e.event === 'input' && e.data.prompt === 'again'), 'accepted queued input is published');
});

test('an attached executor returns its own scheduled handles at idle without forwarding hook input', async t => {
  const engine=echoEngine(), open=engine.open;
  let alive=true;
  engine.open=async options=>{
    const session=await open(options);
    return Object.create(session,{
      busy:{get:()=>alive||session.busy}, backgroundOnly:{get:()=>alive&&!session.currentId},
      backgroundTaskIds:{get:()=>alive?['cron-localtimer']:[]},
      schedules:{get:()=>[{id:'cron-localtimer',recurring:true,schedule:'*/5 * * * *',prompt:'do not send'}]},
    });
  };
  const {manager,hubPeer}=await connected(engine);
  t.after(()=>{manager.shutdown();hubPeer.close();});
  const {sessionId,run}=await manager.start({engine:'echo',node:'devbox',cwd:os.tmpdir(),prompt:'hi'});
  await until(()=>run.job.events.some(e=>e.event==='done') && !run.session.currentId);
  assert.equal(run.session.backgroundOnly,true);
  assert.deepEqual(run.session.backgroundTaskIds,['cron-localtimer']);
  assert.deepEqual(run.session.schedules,[{id:'cron-localtimer',recurring:true,schedule:'*/5 * * * *'}]);
  alive=false;
  engine.opened[0].onIdle();
  await until(()=>!manager.busy(sessionId));
  assert.deepEqual(run.session.schedules,[]);
});

test('remote errors keep their status; unknown nodes are user errors', async () => {
  const { manager } = await connected();
  await assert.rejects(manager.start({ engine: 'echo', node: 'devbox', prompt: 'x', cwd: '/definitely/missing/dir' }), { status: 400, message: /工作目录不存在.*项目文件夹/ });
  await assert.rejects(manager.start({ engine: 'echo', node: 'nowhere', prompt: 'x' }), { status: 400 });
});

test('disconnect during directory resolution continues the same session once on the replacement link', async t => {
  const runtime = require('../node/execution-runtime').createExecutionRuntime();
  const registry = createRegistry({ defaultEngine: 'echo' }), engine = echoEngine();
  const links = [], cwd = fs.realpathSync(os.tmpdir());
  const manager = createSessionManager({ registry, history: {
    ownerOf: () => ({ engine: 'echo', node: 'remote', project: cwd }), messages: () => null, touch() {},
  } });
  t.after(() => { manager.shutdown(); links.forEach(peer => peer.close()); runtime.shutdown(); });
  async function connect(drop) {
    const [a, b] = pairTransports(), hub = createPeer(a), executor = createPeer(b);
    links.push(hub);
    serveNode({ peer: executor, host: createLocalHost(), engines: [engine], id: 'remote', runtime });
    if (drop) executor.handle('host.resolveDir', () => hub.close());
    await attachRemoteNode({ registry, peer: hub, log: { warn() {} } });
  }
  await connect(true);
  const started = manager.start({ sessionId: 'thread-on-node', prompt: 'continue' });
  await until(() => links[0].closed);
  await connect(false);
  const { run } = await started;
  await until(() => run.job.events.some(row => row.event === 'done'));
  assert.equal(engine.opened.length, 1);
  assert.equal(engine.opened[0].resume, true);
  assert.equal(engine.opened[0].sessionId, 'thread-on-node');
  assert.equal(engine.opened[0].cwd, cwd);
  assert.equal(run.job.events.filter(row => row.event === 'turn').length, 1);
});

test('unavailable probes do not blame the folder or open a new thread, and ambiguous launches are not replayed', async t => {
  const registry = createRegistry({ defaultEngine: 'echo' }), calls = [];
  let failing;
  const peer = {
    on() {}, onClose() {},
    async call(method) {
      calls.push(method);
      if (method === 'hello') return { id: 'remote', label: 'Linux', engines: [echoEngine()] };
      if (method === failing) throw Object.assign(new Error('节点连接已断开'), { status: 503, code: 'NODE_DISCONNECTED' });
      if (method === 'host.resolveDir') return '/valid';
      if (method === 'engine.owns') return true;
      if (method === 'engine.nativeSession') return false;
      throw Error('unexpected call: ' + method);
    },
  };
  await attachRemoteNode({ registry, peer });
  const manager = createSessionManager({ registry, history: {
    ownerOf: () => ({ engine: 'echo', node: 'remote', project: '/valid' }), messages: () => null,
  } });
  t.after(() => manager.shutdown());
  for (failing of ['host.resolveDir', 'engine.owns', 'session.open']) {
    calls.length = 0;
    await assert.rejects(manager.start({ sessionId: 'thread-on-node', prompt: 'continue' }), error => {
      assert.equal(error.status, 503);
      assert.doesNotMatch(error.message, /项目文件夹|无法使用目录/);
      if (failing !== 'session.open') assert.match(error.message, /Linux.*连接中断/);
      return true;
    });
    assert.equal(calls.filter(method => method === failing).length, failing === 'session.open' ? 1 : 3);
    assert.equal(calls.includes('session.open'), failing === 'session.open');
    assert.ok(!calls.includes('session.submit'));
  }
});

test('losing the node ends its runs with an error and removes the node', async () => {
  const { registry, manager, hubPeer } = await connected();
  const { run } = await manager.start({ engine: 'echo', node: 'devbox', prompt: 'hi', cwd: os.tmpdir() });
  hubPeer.close();
  await until(() => run.job.closed);
  assert.ok(run.job.events.some(e => e.event === 'error' && /连接已断开/.test(e.data.error)));
  assert.equal(registry.node('devbox'), null);
  assert.equal(registry.has('echo'), false);
});

test('nodes dial the hub over WebSocket with the panel token', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-'));
  const registry = createRegistry(); registry.addNode({ id: 'local', host: createLocalHost() });
  const hub = createNodeHub({ registry, token: 'secret-token', dir, log: { log() {}, warn() {} } });
  const server = http.createServer((req, res) => res.end());
  server.on('upgrade', (req, socket, head) => { if (!hub.upgrade(req, socket, head)) socket.destroy(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { hub.stop(); server.close(); });
  const WebSocket = require('ws'), url = `ws://127.0.0.1:${server.address().port}/api/nodes/connect`;

  const rejected = new WebSocket(url, { headers: { authorization: 'Bearer wrong' } });
  const status = await new Promise(resolve => { rejected.on('unexpected-response', (_, res) => resolve(res.statusCode)); rejected.on('error', () => resolve('error')); });
  assert.ok(status === 401 || status === 'error');

  const socket = new WebSocket(url, { headers: { authorization: 'Bearer secret-token' } });
  // Serve synchronously on open (as the daemon does): the hub says hello right away.
  await new Promise((resolve, reject) => { socket.on('open', () => { serveNode({ peer: createPeer(wsTransport(socket)), host: createLocalHost(), engines: [echoEngine()], id: 'ws-box' }); resolve(); }); socket.on('error', reject); });
  await until(() => registry.node('ws-box'));
  const listed = hub.list().find(node => node.id === 'ws-box');
  assert.equal(listed.transport, 'ws');
  assert.deepEqual(listed.engines.map(engine => engine.id), ['echo']);
  socket.close();
  await until(() => !registry.node('ws-box'));
});

test('SSH nodes are validated, saved, launched with the stdio command and retried', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-ssh-'));
  const registry = createRegistry(); registry.addNode({ id: 'local', host: createLocalHost() });
  const spawned = [];
  const { EventEmitter } = require('node:events'), { PassThrough } = require('node:stream');
  const spawnImpl = (cmd, args) => {
    const child = new EventEmitter();
    Object.assign(child, { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill() { child.stdout.end(); child.emit('exit', 255); } });
    spawned.push({ cmd, args, child });
    // Act as the remote `my-agents node --stdio`.
    const { streamTransport } = require('../node/transports');
    child.stdout.write('hello from a chatty login profile\n');
    serveNode({ peer: createPeer(streamTransport(child.stdin, child.stdout)), host: createLocalHost(), engines: [echoEngine()], id: 'whatever-the-node-says' });
    return child;
  };
  const hub = createNodeHub({ registry, token: 't', dir, spawnImpl, retryMs: 300, log: { log() {}, warn() {} } });
  assert.throws(() => hub.add({ id: 'bad id', ssh: 'me@box' }), { status: 400 });
  assert.throws(() => hub.add({ id: 'box', ssh: '-oProxyCommand=evil' }), { status: 400 });
  hub.add({ id: 'gpu-box', label: 'GPU 开发机', ssh: 'me@gpu.example' });
  assert.deepEqual(spawned[0].args.slice(-2), ['me@gpu.example', remoteCommand('my-agents node --stdio')]);
  await until(() => registry.node('gpu-box'));
  assert.equal(registry.node('gpu-box').label, 'GPU 开发机', 'saved SSH nodes keep the name they were added under');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'panel-nodes.json'), 'utf8')).nodes[0].ssh, 'me@gpu.example');
  spawned[0].child.stderr.write('[my-agents node] ready\n');
  spawned[0].child.kill();
  await until(() => !registry.node('gpu-box'));
  assert.match(hub.list().find(n => n.id === 'gpu-box').error, /连接已断开/, 'a dropped connection is not reported as the ready banner');
  await until(() => spawned.length === 2 && registry.node('gpu-box'), 3000);
  assert.ok(hub.remove('gpu-box'));
  hub.stop();
});

test('a message for a node between reconnects waits for it instead of failing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-ensure-'));
  const registry = createRegistry(); registry.addNode({ id: 'local', host: createLocalHost() });
  const spawned = [];
  const { EventEmitter } = require('node:events'), { PassThrough } = require('node:stream');
  const { streamTransport } = require('../node/transports');
  const spawnImpl = () => {
    const child = new EventEmitter();
    Object.assign(child, { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill() { child.stdout.end(); child.emit('exit', 255); } });
    spawned.push(child);
    serveNode({ peer: createPeer(streamTransport(child.stdin, child.stdout)), host: createLocalHost(), engines: [echoEngine()], id: 'x' });
    return child;
  };
  // The backoff is far longer than the test: only ensure() can bring the node back.
  const hub = createNodeHub({ registry, token: 't', dir, spawnImpl, retryMs: 60000, log: { log() {}, warn() {} } });
  hub.add({ id: 'devbox', ssh: 'me@devbox' });
  await until(() => registry.node('devbox'));
  spawned[0].kill();
  await until(() => !registry.node('devbox'));
  await hub.ensure('devbox', 3000);
  assert.ok(registry.node('devbox'), 'reconnected on demand');
  assert.equal(spawned.length, 2);
  await hub.ensure('unknown', 50);
  hub.stop();
});

test('the SSH command runs in the login shell and survives quoting', () => {
  const { execFileSync } = require('node:child_process');
  const command = `printf '%s|%s' "it's" '$HOME'`;
  assert.equal(execFileSync('/bin/sh', ['-c', remoteCommand(command)], { env: { SHELL: '/bin/sh', HOME: '/x', PATH: process.env.PATH }, encoding: 'utf8' }), "it's|$HOME");
});

test('the login profile cannot read the protocol stream', t => {
  const { execFileSync } = require('node:child_process');
  const shell = ['/bin/dash', '/usr/bin/dash', '/bin/zsh', '/usr/bin/zsh'].find(file => fs.existsSync(file));
  if (!shell) return t.skip('needs dash or zsh');
  // A profile that tries to read a password from stdin, like kinit, must get nothing.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-profile-'));
  for (const file of ['.profile', '.zshrc']) fs.writeFileSync(path.join(dir, file), 'read -r password; [ -z "$password" ] || echo "profile stole: $password" >&2\n');
  const output = execFileSync('/bin/sh', ['-c', remoteCommand('read -r line; echo "got: $line"')], { input: '{"hello":1}\n', env: { SHELL: shell, HOME: dir, ZDOTDIR: dir, ENV: path.join(dir, '.profile'), PATH: process.env.PATH }, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
  assert.equal(output.trim(), 'got: {"hello":1}');
});

test('routed engines reach the hub proxy through the node link; others keep their own login', async t => {
  // Stands in for the panel proxy: checks the forwarded request and streams an answer.
  const seen = [];
  const proxy = http.createServer((req, res) => {
    let body = ''; req.on('data', c => body += c);
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('event: a\n\n'); setTimeout(() => res.end('event: b\n\n'), 20);
    });
  });
  await new Promise(r => proxy.listen(0, '127.0.0.1', r));
  t.after(() => proxy.close());
  const [hubSide, nodeSide] = pairTransports();
  const routed = echoEngine(), plain = echoEngine(); plain.id = 'plain';
  serveNode({ peer: createPeer(nodeSide), host: createLocalHost(), engines: [routed, plain], id: 'devbox' });
  const registry = createRegistry({ defaultEngine: 'echo' });
  registry.addNode({ id: 'local', host: createLocalHost() });
  const asked = [];
  const routing = { target: `http://127.0.0.1:${proxy.address().port}`, engines: { echo: async options => { asked.push(options.accountId); return { ANTHROPIC_BASE_URL: 'http://127.0.0.1:4322', ANTHROPIC_AUTH_TOKEN: 'local-token' }; } } };
  await attachRemoteNode({ peer: createPeer(hubSide), registry, routing, log: { warn() {} } });
  t.after(() => hubSide.close());
  assert.equal(registry.adapter('echo', 'devbox').capabilities.accounts, true);
  assert.equal(registry.adapter('plain', 'devbox').capabilities.accounts, false);

  const noop = () => {};
  const events = { emit: noop, onIdle: noop, onClosed: noop, cwd: os.tmpdir() };
  await registry.adapter('echo', 'devbox').open({ ...events, sessionId: 's1', accountId: 'acct-2' });
  await registry.adapter('plain', 'devbox').open({ ...events, sessionId: 's2' });
  assert.deepEqual(asked, ['acct-2']);
  assert.equal(plain.opened[0].routeEnv, null, 'engines without a hook are not routed');
  const env = routed.opened[0].routeEnv;
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, 'local-token');
  assert.match(env.ANTHROPIC_BASE_URL, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.notEqual(env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:4322', 'the base URL points at the node-local relay');
  assert.ok(env.NO_PROXY.split(',').includes('127.0.0.1') && env.no_proxy === env.NO_PROXY, 'an HTTP proxy in the shell cannot intercept the relay');

  const res = await fetch(env.ANTHROPIC_BASE_URL + '/v1/messages?beta=true', { method: 'POST', headers: { authorization: 'Bearer local-token', 'content-type': 'application/json' }, body: '{"model":"m"}' });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'text/event-stream');
  assert.equal(await res.text(), 'event: a\n\nevent: b\n\n');
  assert.deepEqual(seen, [{ method: 'POST', url: '/v1/messages?beta=true', auth: 'Bearer local-token', body: '{"model":"m"}' }]);

  proxy.close();
  await new Promise(r => setTimeout(r, 20));
  const down = await fetch(env.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', body: '{}' });
  assert.equal(down.status, 502, 'an unreachable panel proxy becomes an API error the CLI can show');
  assert.match((await down.json()).error.message, /面板代理不可用/);
});

test('the relay refuses paths that could leave the panel proxy', async () => {
  const { serveRelay } = require('../node/relay');
  const [a, b] = pairTransports();
  serveRelay({ peer: createPeer(a), target: 'http://127.0.0.1:9' });
  const node = createPeer(b);
  await assert.rejects(node.call('relay.request', { rid: 'x', method: 'GET', path: '//evil.example/x', headers: {}, body: '' }), /无效/);
  await assert.rejects(node.call('relay.request', { rid: 'x', method: 'GET', path: 'http://evil.example/', headers: {}, body: '' }), /无效/);
});

test('worktree creation is routed to the session node', async () => {
  const [hubSide, nodeSide] = pairTransports(), engine = echoEngine();
  const host = createLocalHost(); let directory;
  const workspace = { cwd: os.tmpdir(), branch: 'my-agents/task-remote', path: os.tmpdir(), repository: '/remote/repo' };
  host.createWorktree = async dir => { directory = dir; return workspace; };
  serveNode({ peer: createPeer(nodeSide), host, engines: [engine], id: 'worktree-node' });
  const registry = createRegistry({ defaultEngine: 'echo' }), peer = createPeer(hubSide);
  await attachRemoteNode({ peer, registry });
  const manager = createSessionManager({ registry, history: { ownerOf: () => null, messages: () => null, touch() {} } });
  try {
    const { run } = await manager.start({ node: 'worktree-node', prompt: 'Task', cwd: os.tmpdir(), worktree: true });
    assert.equal(directory, fs.realpathSync(os.tmpdir())); assert.deepEqual(run.job.meta.worktree, workspace);
    assert.equal(engine.opened[0].cwd, fs.realpathSync(workspace.cwd));
  } finally { manager.shutdown(); peer.close(); }
});

test('a remote new chat opens once in the selected plain folder when isolation is preferred', async t => {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'remote-plain-')));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const { manager, hubPeer, engine, touched } = await connected();
  t.after(() => { manager.shutdown(); hubPeer.close(); });
  const { run } = await manager.start({ node: 'devbox', sessionId: 'new-plain-chat', prompt: 'hello', cwd, worktree: true });
  await until(() => run.job.events.some(event => event.event === 'done'));
  assert.equal(engine.opened.length, 1);
  assert.equal(engine.opened[0].cwd, cwd);
  assert.equal(run.job.meta.worktree, null);
  assert.equal(touched[0][1].cwd, cwd);
  assert.equal(touched[0][1].worktree, null);
  assert.deepEqual(fs.readdirSync(cwd), []);
});

test('working directories typed in chat may start with ~ on the machine that runs the CLI', () => {
  assert.equal(createLocalHost().resolveDir('~'), fs.realpathSync(os.homedir()));
  assert.throws(() => createLocalHost().resolveDir('~/definitely-missing-dir-xyz'), { status: 400 });
});

test('a native remote handover stays queued on the owner then resumes the original transcript',async t=>{
 const {createDeferredSession}=require('../core/deferred-session');
 const [hubSide,nodeSide]=pairTransports(),actual=echoEngine();let busy=true,opened=0;
 const engine={...actual,open:async options=>createDeferredSession({sessionId:options.sessionId,busy:()=>busy,pollMs:3,quietMs:10,emit:options.emit,onClosed:options.onClosed,open:async onClosed=>{opened++;return actual.open({...options,onClosed})}})};
 serveNode({peer:createPeer(nodeSide),host:createLocalHost(),engines:[engine],id:'mac'});
 const peer=createPeer(hubSide),registry=createRegistry({defaultEngine:'echo'});
 await attachRemoteNode({peer,registry,log:{warn(){}}});t.after(()=>peer.close());
 const owner={id:'thread-on-node',node:'mac',machineId:'mac',engine:'echo',project:fs.realpathSync(os.tmpdir())};
 const manager=createSessionManager({registry,readyTimeoutMs:100,log:{warn(){}},history:{ownerOf:()=>owner,messages:()=>({messages:[{role:'user',text:'earlier native question'}]}),touch(){}}});t.after(()=>manager.shutdown());
 const result=await manager.start({sessionId:owner.id,prompt:'前面聊了什么',cwd:'/wrong/default',engine:'echo'});
 assert.equal(result.sessionId,owner.id);assert.equal(opened,0);
 await until(()=>result.run.job.events.some(x=>x.event==='warning'&&x.data.kind==='native_handoff'));
 assert.equal(manager.busy(owner.id),true);assert.equal(result.run.job.meta.cwd,owner.project);
 busy=false;await until(()=>result.run.job.events.some(x=>x.event==='done'));
 assert.equal(opened,1);assert.equal(actual.opened[0].sessionId,owner.id);assert.equal(actual.opened[0].resume,true);assert.equal(actual.opened[0].cwd,owner.project);
 assert.ok(result.run.job.events.some(x=>x.event==='text'&&x.data.text==='echo:前面聊了什么'));
});

test('attaching an existing native CLI bypasses account rerouting and remains a native attachment',async t=>{
 const [a,b]=pairTransports();let routeCalls=0,spawns=0;
 const engine={...echoEngine(),nativeSessionAvailable:id=>id==='thread-on-node',open:async options=>{
  spawns++;assert.equal(options.routeEnv,null);
  const session=await echoEngine().open(options);session.nativeAttached=true;return session;
 }};
 const peer=createPeer(a);serveNode({peer:createPeer(b),host:createLocalHost(),engines:[engine],id:'mac'});t.after(()=>peer.close());
 const registry=createRegistry({defaultEngine:'echo'});
 await attachRemoteNode({peer,registry,log:{warn(){}},routing:{target:'http://127.0.0.1:9',engines:{echo:()=>{routeCalls++;throw Error('must not reroute the original CLI')}}}});
 const session=await registry.adapter('echo','mac').open({sessionId:'thread-on-node',resume:true,cwd:os.tmpdir(),emit(){},onIdle(){},onClosed(){}});
 assert.equal(session.nativeAttached,true);assert.equal(routeCalls,0);assert.equal(spawns,1);session.submit('native-query-id',{prompt:'continue'},false);await session.ready;
});

test('a recoverable execution survives a control disconnect and replays missed output without another CLI', async t => {
 const runtime=require('../node/execution-runtime').createExecutionRuntime(),registry=createRegistry();registry.addNode({id:'local',host:createLocalHost()});
 let launches=0,stops=0,options,active='';
 const engine={id:'persistent',meta:{label:'Persistent'},capabilities:{sessionId:'assigned'},validModel:()=>true,owns:()=>false,async open(input){launches++;options=input;return{ready:Promise.resolve(input.sessionId),submit(id){active=id;input.emit('turn',{messageId:id})},stop(){stops++;active='';input.onClosed()},close(){input.onClosed()},get currentId(){return active},get pendingCount(){return 0},get busy(){return !!active}}}};
 function connect(){const[a,b]=pairTransports(),hub=createPeer(a),node=createPeer(b);serveNode({peer:node,host:createLocalHost(),engines:[engine],id:'recoverable',runtime,ownerId:'stable-controller'});return hub;}
 const first=connect();await attachRemoteNode({peer:first,registry,log:{warn(){}}});
 const events=[],session=await registry.adapter('persistent','recoverable').open({sessionId:'persistent-native',cwd:os.tmpdir(),emit:(event,data)=>events.push({event,data}),onIdle(){},onClosed(){events.push({event:'closed'})}});
 session.submit('original-turn',{prompt:'continue the same execution'});await until(()=>events.some(e=>e.event==='turn'));
 first.close();await until(()=>!registry.node('recoverable'));assert.equal(stops,0);assert.equal(runtime.running().length,1);
 assert.deepEqual(runtime.running({ sessionIds: true }), ['persistent-native']);
 assert.notEqual(runtime.running()[0], 'persistent-native');
 options.emit('text',{messageId:'original-turn',text:'output while disconnected'});
 const second=connect();t.after(()=>{second.close();runtime.shutdown()});await attachRemoteNode({peer:second,registry,log:{warn(){}}});
 await until(()=>events.some(e=>e.event==='text'));assert.equal(events.filter(e=>e.event==='text').length,1);assert.equal(launches,1);assert.equal(stops,0);
 active='';options.emit('done',{messageId:'original-turn'});options.onIdle();await until(()=>events.some(e=>e.event==='done'));assert.equal(session.busy,false);
 assert.deepEqual(runtime.running({ sessionIds: true }), []);
});

test('a rebuilt controller finds the existing native execution instead of starting a duplicate', async t => {
 const runtime=require('../node/execution-runtime').createExecutionRuntime();let launches=0,current='';
 const engine={id:'retained',meta:{label:'Retained'},capabilities:{sessionId:'assigned'},validModel:()=>true,owns:()=>true,async open(o){launches++;return{ready:Promise.resolve(o.sessionId),submit(id){current=id;o.emit('turn',{id})},stop(){current='';o.onClosed()},close(){o.onClosed()},get currentId(){return current},get pendingCount(){return 0},get busy(){return !!current}}}};
 async function connect(){const[a,b]=pairTransports(),hub=createPeer(a),node=createPeer(b),registry=createRegistry();registry.addNode({id:'local',host:createLocalHost()});serveNode({peer:node,host:createLocalHost(),engines:[engine],id:'retained-node',runtime,ownerId:'same-control-machine'});await attachRemoteNode({peer:hub,registry,log:{warn(){}}});return{hub,registry};}
 const first=await connect(),base={sessionId:'retained-native',cwd:os.tmpdir(),emit(){},onIdle(){},onClosed(){}};
 const original=await first.registry.adapter('retained','retained-node').open(base);original.submit('original-turn',{prompt:'work'});await until(()=>runtime.running().length===1);first.hub.close();
 const second=await connect();t.after(()=>{second.hub.close();runtime.shutdown()});const recovered=await second.registry.adapter('retained','retained-node').open({...base,resume:true});
 assert.equal(await recovered.ready,'retained-native');assert.equal(launches,1);assert.equal(recovered.currentId,'original-turn');
});

test('a turn the node rejects ends with an error instead of an endless retry', async () => {
  const engine = echoEngine(), open = engine.open;
  // Like the native terminal channel: text only, images are refused at submit.
  engine.open = async options => { const session = await open(options), submit = session.submit; session.submit = (id, input, ...rest) => { if (input.images?.length) throw new Error('原终端消息通道当前只支持文字'); return submit(id, input, ...rest); }; return session; };
  const { manager } = await connected(engine);
  const { sessionId, run } = await manager.start({ engine: 'echo', node: 'devbox', prompt: 'hi', cwd: os.tmpdir() });
  await until(() => !manager.busy(sessionId));
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4930000000049454e44ae426082', 'hex').toString('base64');
  const { messageId } = manager.send(sessionId, { prompt: 'look', images: [{ mimeType: 'image/png', data: png }], mode: 'queue' });
  await until(() => run.job.events.some(e => e.event === 'error' && e.data.messageId === messageId));
  const error = run.job.events.find(e => e.event === 'error');
  assert.match(error.data.error, /云端开发机：原终端消息通道当前只支持文字/);
  assert.ok(!run.job.events.some(e => e.event === 'warning'), 'not reported as a retry');
  await assert.rejects(manager.continueInput(sessionId, { jobId:run.job.meta.jobId, messageId:'rejected-image',
    prompt:'look', images:[{mimeType:'image/png', data:png}], mode:'queue' }), /原终端消息通道当前只支持文字/);
  await until(() => !manager.busy(sessionId));
});

test('the directory browser lists only folders on the selected host, including optional hidden and linked folders', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'machine-browse-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, '我的项目')); fs.mkdirSync(path.join(dir, '.config'));
  fs.writeFileSync(path.join(dir, 'not a folder'), ''); fs.symlinkSync('我的项目', path.join(dir, 'short-cut'), 'dir');
  const { node, hubPeer } = await connected(); t.after(() => hubPeer.close());
  for (const host of [createLocalHost(), node.host]) {
    const listing = await host.listDirectories({ dir });
    assert.deepEqual(new Set(listing.directories.map(item => item.name)), new Set(['我的项目', 'short-cut']));
    assert.equal(listing.parent, path.dirname(fs.realpathSync(dir)));
    const hidden = await host.listDirectories({ dir, hidden: true });
    assert.ok(hidden.directories.some(item => item.name === '.config'));
    await assert.rejects(host.listDirectories({ dir: 'relative' }), /绝对目录/);
  }
});

test('a remote pre-accept refusal during shutdown resumes on that node and concurrent inputs share the new job', async t => {
  const engine = echoEngine(), open = engine.open.bind(engine);
  let closing = false;
  engine.open = async options => {
    const session = await open(options), submit = session.submit.bind(session);
    if (engine.opened.length === 1) session.submit = (...args) => {
      if (closing) {
        setTimeout(() => session.close(), 15);
        throw require('../core/turn-queue').inputClosed();
      }
      return submit(...args);
    };
    return session;
  };
  const { manager, hubPeer } = await connected(engine);
  t.after(() => { manager.shutdown(); hubPeer.close(); });
  const { sessionId, run } = await manager.start({ engine: 'echo', node: 'devbox', prompt: 'one', cwd: os.tmpdir(), model: 'ok-model' });
  await until(() => !manager.busy(sessionId));
  closing = true;
  const input = { resumeIfClosed: true, jobId: run.job.meta.jobId, mode: 'queue' };
  const receipts = await Promise.all(['second-message', 'third-message'].map(messageId => manager.continueInput(sessionId, { ...input, messageId, prompt: messageId })));
  assert.ok(receipts.every(r => r.reconnected && r.jobId === receipts[0].jobId));
  assert.equal(engine.opened.length, 2);
  const second = manager.current(sessionId);
  await until(() => second.job.events.filter(r => r.event === 'done').length === 2);
  assert.deepEqual(second.job.events.filter(r => r.event === 'input').map(r => r.data.id), ['second-message', 'third-message']);
});

test('a slow native-terminal probe is retried instead of failing the turn', async () => {
  let probes = 0;
  const peer = {
    on() {}, onClose() {}, handle() {}, notify() {},
    async call(method, params, options = {}) {
      if (method === 'hello') return { id: 'slow', label: 'Slow', engines: [{ id: 'echo', meta: { label: 'Echo' }, capabilities: { sessionId: 'assigned' } }] };
      if (method === 'engine.nativeSession') {
        probes++;
        assert.ok(options.timeout >= 8000);
        if (probes < 3) throw new Error('节点响应超时：engine.nativeSession');
        return true;
      }
      return null;
    },
  };
  const registry = createRegistry(); registry.addNode({ id: 'local', host: createLocalHost() });
  await attachRemoteNode({ peer, registry, transport: 'ws' });
  assert.equal(await registry.adapter('echo', 'slow').nativeSessionAvailable('s1'), true);
  assert.equal(probes, 3);
});

for (const [busy, explicit, effortOnly] of [[true, true], [true, false], [false, true], [true, true, true], [false, true, true]]) test(
  'changed ' + (explicit ? 'selected' : 'default') + (effortOnly ? ' effort ' : ' model ') + (busy ? 'keeps active execution and delivers follow-up once' : 'replaces an idle executor'), async t => {
  const runtime = require('../node/execution-runtime').createExecutionRuntime();
  const launches = [], inputs = [], closed = [];
  const engine = echoEngine();
  if (effortOnly) engine.id = 'codex';
  engine.open = async options => {
    launches.push(effortOnly ? options.effort : options.model);
    let current = '';
    return {
      ready: Promise.resolve(options.sessionId),
      submit(id, input) { inputs.push(input.prompt); current = id; options.emit('turn', { id }); },
      close() { closed.push(options.model); options.onClosed(); },
      stop() { this.close(); },
      get currentId() { return current; }, get busy() { return !!current; }, pendingCount: 0,
    };
  };
  async function connect() {
    const [a,b] = pairTransports(), hub = createPeer(a), registry = createRegistry();
    registry.addNode({ id:'local', host:createLocalHost() });
    serveNode({ peer:createPeer(b), host:createLocalHost(), engines:[engine], id:'worker', runtime });
    await attachRemoteNode({ peer:hub, registry, log:{ warn() {} } });
    return { hub, registry };
  }
  const first = await connect();
  const sessionId = 'thread-on-node', cwd = os.tmpdir();
  const original = await first.registry.adapter(engine.id,'worker').open({ sessionId, cwd, model:effortOnly ? 'ok-model' : '', effort:effortOnly ? 'high' : '', emit(){}, onIdle(){}, onClosed(){} });
  await original.ready;
  if (busy) { original.submit('first', {prompt:'original'}); await until(() => runtime.running().length === 1); }
  first.hub.close();
  const second = await connect();
  t.after(() => { second.hub.close(); runtime.shutdown(); });
  const manager = createSessionManager({ registry:second.registry, resolveModel:()=> 'ok-model', history:{ ownerOf:()=>null, messages:()=>null, touch(){} } });
  const { run } = await manager.start({ engine:engine.id, node:'worker', sessionId, cwd, effort:effortOnly ? 'xhigh' : '', model:explicit ? 'ok-model' : '', prompt:'follow-up' });
  await until(() => inputs.includes('follow-up'));
  assert.deepEqual(inputs, busy ? ['original','follow-up'] : ['follow-up']);
  if (effortOnly) {
    assert.deepEqual(launches, busy ? ['high'] : ['high', 'xhigh']);
    assert.equal(run.job.meta.effort, busy ? 'high' : 'xhigh');
    return;
  }
  assert.deepEqual(launches, busy ? [''] : ['', 'ok-model']);
  assert.deepEqual(closed, busy ? [] : ['']);
  assert.equal(run.job.meta.model, busy ? '' : 'ok-model');
  assert.equal(run.job.meta.requestedModel, busy ? '' : 'ok-model');
});

test('cluster execution keeps its own proxy after losing the controller and fences detached stop', async t => {
  const runtime = require('../node/execution-runtime').createExecutionRuntime();
  const { plan, createExecutorProxy } = require('../core/executor-proxy');
  const registry = createRegistry(); registry.addNode({id:'local',host:createLocalHost()});
  let calls = 0, opens = 0, submits = 0, active = '', env;
  const server = http.createServer((req,res) => { calls++; res.end('local'); });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  const target = `http://127.0.0.1:${server.address().port}`;
  const engine = { id:'claude', meta:{label:'test'}, capabilities:{sessionId:'assigned'}, validModel:()=>true, owns:()=>false,
    async open(input) {
      opens++; env = input.routeEnv;
      return { ready:Promise.resolve(input.sessionId), routed:true, submit(id){ submits++; active=id; },
        stop(){ active=''; input.onClosed(); }, get currentId(){return active;}, get busy(){return !!active;} };
    } };
  const router = { clientEnv:()=>({ANTHROPIC_BASE_URL:target}), status:()=>({accounts:[{id:'one',enabled:true}]}), sessions:()=>({routes:{}}) };
  const executorProxy = createExecutorProxy({self:()=> 'worker', router, pool:()=>({refresh:async()=>{}}),
    routing:{target, engines:{claude:opts=>{ assert.equal(opts.accountId,'one'); return router.clientEnv(); }}} });
  await assert.rejects(executorProxy('claude', {}, {accountId:'',selected:'missing'}), /尚未同步/);
  const [a,b] = pairTransports(), peer = createPeer(a);
  t.after(()=>{ peer.close(); runtime.shutdown(); server.close(); });
  serveNode({peer:createPeer(b), host:createLocalHost(), engines:[engine], id:'worker', runtime, executorProxy, ownerId:'controller'});
  const routing = {target:'http://127.0.0.1:1', engines:{claude:()=>assert.fail('unexpected controller credentials')},
    plan:(id,opts)=>plan(id,opts,router,'controller')};
  await attachRemoteNode({peer, registry, transport:'cluster', routing, log:{warn(){}}});
  const session = await registry.adapter('claude','worker').open({sessionId:'native', accountId:'cluster:worker:one', cwd:os.tmpdir(), emit(){}, onClosed(){}, onIdle(){}});
  assert.equal(session.proxyMode,'executor');
  session.submit('turn',{prompt:'once'}); await until(()=>active === 'turn');
  await session.setEffort('xhigh');
  assert.equal(runtime.liveEffort('claude','native'),'xhigh');
  assert.equal(runtime.liveEffort('codex','native'),undefined);
  await assert.rejects(session.setEffort('bad'), {status:400});
  assert.equal(runtime.detachedTarget('native'),undefined);
  peer.close(); await until(()=>!!runtime.detachedTarget('native'));
  assert.equal(await (await fetch(env.ANTHROPIC_BASE_URL,{method:'POST'})).text(),'local');
  assert.deepEqual([calls,opens,submits],[1,1,1]);
  const stop = {...runtime.activity()[0].stopTarget,nativeAttached:false};
  assert.equal(runtime.stopDetached('native',{...stop,messageId:'old'}),false);
  assert.equal(runtime.stopDetached('native',{...stop,nativeAttached:true}),false);
  assert.equal(runtime.stopDetached('native',stop),true);
  assert.equal(runtime.liveEffort('claude','native'),undefined);
});

test('lost relay acknowledgement aborts once per POST, then opens a circuit', async t => {
  let calls=0, aborts=0, close;
  const peer = {on(){},onClose(fn){close=fn;}, async call(){calls++; throw Error('timeout');}, notify(method){if(method==='relay.abort') aborts++;}};
  const relay = require('../node/relay').createRelayClient(peer);
  t.after(()=>close());
  const url = await relay.url();
  for (const status of [422,422,503]) {
    const response = await fetch(url,{method:'POST',body:'turn'});
    assert.equal(response.status,status);
    if (status===422) assert.match(await response.text(),/投递结果未知/);
  }
  assert.deepEqual([calls,aborts,relay.health().cooling],[2,2,true]);
});


test('cluster resumes reuse the last verified directory but the executor validates it again before launch', async t => {
  const [a,b] = pairTransports(), peer = createPeer(a), worker = createPeer(b);
  const registry = createRegistry(), engine = echoEngine();
  const runtime = require('../node/execution-runtime').createExecutionRuntime();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'verified-resume-'));
  const store = require('../core/run-store').createRunStore({dir});
  const project = path.join(fs.realpathSync(dir),'project'); fs.mkdirSync(project);
  serveNode({ peer:worker, host:createLocalHost(), engines:[engine], id:'worker', runtime });
  let probes=0;
  worker.handle('host.resolveDir', ({dir}) => { probes++; return createLocalHost().resolveDir(dir); });
  await attachRemoteNode({registry,peer,transport:'cluster',log:{warn(){}}});
  const history = {ownerOf:()=>({node:'worker',project,engine:'echo'}),messages:()=>null,touch(){}};
  const manager = createSessionManager({registry,history,runStore:store});
  t.after(()=>{ manager.shutdown(); peer.close(); runtime.shutdown(); fs.rmSync(dir,{recursive:true,force:true}); });
  const input={sessionId:'thread-on-node',prompt:'once'};
  const {run}=await manager.start(input);
  await until(()=>run.job.events.some(e=>e.event==='done'));
  run.session.close(); await until(()=>run.job.closed);
  manager.shutdown();
  const restored = createSessionManager({registry, history, runStore:require('../core/run-store').createRunStore({dir})});
  t.after(() => restored.shutdown());
  const next = await restored.start(input);
  await until(() => next.run.job.events.some(e => e.event === 'done'));
  next.run.session.close(); await until(() => next.run.job.closed);
  assert.equal(probes, 1, 'restored from the last successful open');
  fs.rmdirSync(project);
  await assert.rejects(restored.start(input), {status:400});
  assert.equal(engine.opened.length,2);
  assert.equal(probes,1,'no second preflight on an unchanged resume');
});


for (const acknowledged of [true, false]) test(`lost submit reply: accepted=${acknowledged} survives reattach without a second write`, async t => {
  const runtime = require('../node/execution-runtime').createExecutionRuntime();
  const registry = createRegistry(), engine = echoEngine(), events = [];
  let writes = 0, active = '', accepted = 0;
  engine.open = async options => {
    engine.opened.push(options);
    return {
      ready: Promise.resolve(options.sessionId),
      submit(id, input, steer, accept) { writes++; active = id; accept(); },
      get currentId() { return active; }, get busy() { return !!active; }, pendingCount: 0,
      close: options.onClosed, stop: options.onClosed,
    };
  };
  async function connect(drop) {
    const [a, b] = pairTransports(), send = b.send;
    if (drop) b.send = text => {
      const frame = JSON.parse(text);
      if (frame.method === 'session.accepted' && !acknowledged) return;
      if (frame.result?.currentId === 'once-only') return setImmediate(() => b.close());
      send(text);
    };
    const peer = createPeer(a);
    serveNode({peer:createPeer(b), host:createLocalHost(), engines:[engine], id:'worker', runtime});
    await attachRemoteNode({peer, registry, transport:'cluster', log:{warn(){}}});
    return peer;
  }
  t.after(() => { registry.node('worker')?.peer.close(); runtime.shutdown(); });
  await connect(true);
  const session = await registry.adapter('echo','worker').open({sessionId:'thread-on-node', cwd:os.tmpdir(),
    emit:(event,data) => events.push({event,data}), onIdle(){}, onClosed(){}});
  const sent = session.submit('once-only', {prompt:'run once'}, false, () => accepted++, true);
  if (acknowledged) await sent;
  else await assert.rejects(sent, {delivery:'unknown'});
  assert.equal(events.filter(row => row.data.delivery === 'unknown').length, acknowledged ? 0 : 1);
  assert.equal(session.busy, true);
  active = '';
  await connect(false);
  assert.equal(session.busy, false);
  assert.equal(accepted, 1);
  assert.equal(writes, 1);
  assert.equal(engine.opened.length, 1);
});

test('remote stop waits for real exit, and admission blocks work but not stop', async t => {
  const engine = echoEngine(); let close, stops = 0;
  engine.open = async options => ({ ready:Promise.resolve('thread-on-node'), submit(){}, currentId:'active-turn', busy:true,
    stop(){ stops++; close = options.onClosed; }});
  const {manager,hubPeer} = await connected(engine); t.after(()=>{ manager.shutdown(); hubPeer.close(); });
  const {run,sessionId} = await manager.start({engine:'echo',node:'devbox',cwd:os.tmpdir(),messageId:'active-turn',prompt:'start'});
  const stop = manager.stop(sessionId); await until(()=>stops===1);
  assert.equal(run.stopped,false); assert.equal(manager.stop(sessionId),stop);
  assert.throws(()=>manager.send(sessionId,{prompt:'later'}),{status:409});
  close(); assert.equal(await stop,true); assert.equal(run.job.events.filter(e=>e.event==='stopped').length,1);
  assert.equal(await hubPeer.call('session.stop',{sid:'absent'}),false);
});

test('draining executor refuses new work and keeps probes available', async t => {
  const [left,right] = pairTransports(), peer = createPeer(left); t.after(()=>peer.close());
  serveNode({peer:createPeer(right),host:createLocalHost(),engines:[echoEngine()],admitWork(){throw Object.assign(Error('draining'),{status:503, delivery:'not_sent'});}});
  for (const method of ['host.createWorktree','session.open','session.submit']) await assert.rejects(peer.call(method,{}),{status:503,delivery:'not_sent'});
  assert.equal(await peer.call('session.stop',{sid:'absent'}),false);
});


test('legacy out-of-order events resume from the contiguous cursor before applying a closed snapshot', async t => {
  const registry = createRegistry(), events = [], cursors = [];
  let sid;
  async function connect() {
    const [a,b] = pairTransports(), peer = createPeer(a), worker = createPeer(b);
    t.after(() => peer.close());
    worker.handle('hello', () => ({ id:'legacy', engines:[echoEngine()], runtimeCapabilities:{sessionRecovery:true} }));
    worker.handle('session.open', input => { sid = input.sid; return {}; });
    worker.handle('ping', () => true);
    worker.handle('session.attach', ({after}) => {
      cursors.push(after);
      worker.notify('session.event', { sid, seq:2, event:'done' });
      worker.notify('session.event', { sid, seq:2, event:'duplicate' });
      worker.notify('session.closed', { sid, seq:3 });
      return { closed:true };
    });
    await attachRemoteNode({peer, registry, log:{warn(){}}});
    return {peer,worker};
  }
  const first = await connect();
  await registry.adapter('echo','legacy').open({emit:event => events.push(event), onClosed:()=>events.push('closed')});
  first.worker.notify('session.event', { sid, seq:2, event:'done' });
  assert.equal(await first.peer.call('ping'), true);
  assert.deepEqual(events, []);
  first.peer.close();
  const second = await connect();
  assert.deepEqual(cursors, [0]);
  assert.deepEqual(events, ['warning']);
  await second.worker.notify('session.event', {sid, seq:1, event:'tool_result', data:{output:'x'.repeat(180000)}});
  await until(()=>events.includes('closed'));
  assert.deepEqual(events, ['warning','tool_result','done','closed']);
});

test('a lost stop response is not success; reattach replays the actual exit once', async t => {
  const runtime = require('../node/execution-runtime').createExecutionRuntime();
  const registry = createRegistry(), engine = echoEngine(), receipts = [];
  let exit, stops = 0, sid;
  engine.open = async options => ({ ready:Promise.resolve('native'), currentId:'active', busy:true,
    stop() { stops++; exit = options.onClosed; }, close:options.onClosed });
  async function connect(drop) {
    const [a,b] = pairTransports(), peer = createPeer(a), send = b.send;
    if (drop) b.send = text => {
      const frame = JSON.parse(text);
      if (frame.method === 'session.ready') sid = frame.params.sid;
      if (frame.result === true) return b.close();
      send(text);
    };
    serveNode({peer:createPeer(b),host:createLocalHost(),engines:[engine],id:'worker',runtime});
    await attachRemoteNode({peer,registry,log:{warn(){}}});
    return peer;
  }
  t.after(()=>{registry.node('worker')?.peer.close();runtime.shutdown();});
  const peer = await connect(true);
  const session = await registry.adapter('echo','worker').open({sessionId:'native', cwd:os.tmpdir(), emit(){}, onClosed:r=>receipts.push(r)});
  await session.ready;
  assert.equal(await peer.call('session.stop',{sid,currentId:'previous'}),false);
  await assert.rejects(session.stopConfirmed(), {code:'NODE_DISCONNECTED'});
  assert.deepEqual(receipts, []);
  assert.equal(stops, 1);
  exit();
  await connect(false);
  assert.deepEqual(receipts, [{stopped:true}]);
  assert.equal(await session.stopConfirmed(),false);
  assert.equal(stops, 1);
});

test('remote writer refusal reaches the original daemon only after a confirmed not_sent receipt', async t => {
  const engine = echoEngine(), open = engine.open;
  let loaded = false, attempts = 0;
  engine.id = 'codex';
  engine.nativeSessionAvailable = async () => loaded;
  engine.open = async options => {
    if (options.nativeOnly) return {...await open(options), nativeAttached:true};
    let reject;
    return {
      ready:new Promise((_,fail)=>{ reject=fail; }),
      submit() {
        attempts++;
        loaded = true;
        reject(Object.assign(Error('occupied'), {status:409, delivery:'not_sent',code:'CODEX_WRITER_BUSY'}));
      },
      stop(){ options.onClosed(); }, close(){ options.onClosed(); }
    };
  };
  const {manager,hubPeer} = await connected(engine);
  t.after(()=>{manager.shutdown(); hubPeer.close();});
  const {run} = await manager.start({engine:'codex',sessionId:'thread-on-node',node:'devbox',cwd:os.tmpdir(),prompt:'hello'});
  await until(()=>run.job.events.some(e=>e.event==='done'));
  assert.equal(attempts,1);
  assert.equal(run.job.meta.nativeAttached,true);
  assert.deepEqual(run.job.events.filter(e=>e.event==='text').map(e=>e.data.text),['echo:hello']);
});

test('legacy remote Codex steering checks the active turn at both ends and never resubmits',async t=>{
  const engine=echoEngine(),sent=[],signals=[];
  engine.id='codex';
  engine.open=async opts=>{
    const queue=require('../core/turn-queue').createTurnQueue({
      start(entry){opts.emit('turn',{id:entry.id});},interrupt(entry){signals.push(entry.id);}
    });
    return {ready:Promise.resolve('node-thread'),
      submit(id,input,steer,accept){sent.push(id);queue.submit(id,input,steer,accept);},
      steerQueued:queue.steerQueued,get currentId(){return queue.currentId;},get pendingCount(){return queue.pendingCount;},
      get busy(){return !!queue.currentId;},stop(){opts.onClosed();},close(){opts.onClosed();}};
  };
  const {manager,hubPeer}=await connected(engine);t.after(()=>{manager.shutdown();hubPeer.close();});
  const {sessionId,run}=await manager.start({engine:'codex',node:'devbox',cwd:os.tmpdir(),messageId:'node-active',prompt:'active'});
  const data={jobId:run.job.meta.jobId,activeMessageId:'node-active',messageId:'node-next'};
  await manager.send(sessionId,{...data,mode:'queue',prompt:'next'},true);
  assert.equal(await run.session.steerQueued(data.messageId,'stale'),false);
  await manager.steerQueued(sessionId,data);
  await assert.rejects(manager.steerQueued(sessionId,data),{status:409});
  assert.deepEqual(sent,['node-active','node-next']);
  assert.deepEqual(signals,['node-active']);
});
