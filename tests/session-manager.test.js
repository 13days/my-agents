const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createRegistry } = require('../core/registry');
const { createSessionManager } = require('../core/session-manager');
const { createLocalHost } = require('../hosts/local');
const { createAuth } = require('../http/auth');

// A scripted engine: every turn answers with its prompt and finishes.
function fakeEngine(id, sessionId, opened) {
  return {
    id, meta: { label: id, short: id }, capabilities: { sessionId },
    validModel: () => true, owns: async sid => sid === 'existing-thread',
    async open(options) {
      opened.push(options);
      let current = '', ready;
      const realId = sessionId === 'discovered' ? options.sessionId || 'thread-from-cli' : options.sessionId;
      return {
        ready: new Promise(resolve => { ready = resolve; }),
        submit(turnId, input) {
          current = turnId;
          options.emit('turn', { id: turnId });
          ready(realId);
          setImmediate(() => { options.emit('text', { text: input.prompt }); options.emit('done', {}); current = ''; options.onIdle(); });
        },
        stop() { current = ''; options.onClosed(); }, close() { options.onClosed(); },
        respondPermission() {},
        get currentId() { return current; }, get pendingCount() { return 0; }, get busy() { return !!current; },
      };
    },
  };
}

function setup() {
  const opened = [], touched = [];
  const registry = createRegistry({ defaultEngine: 'assigned' });
  registry.addNode({ id: 'local', host: createLocalHost() });
  registry.register(fakeEngine('assigned', 'assigned', opened));
  registry.register(fakeEngine('discovered', 'discovered', opened));
  const manager = createSessionManager({
    registry, log: { warn() {} },
    history: { ownerOf: () => null, messages: () => ({ messages: [] }), touch: (id, patch) => touched.push([id, patch]) },
  });
  return { manager, registry, opened, touched };
}
const settle = () => new Promise(resolve => setImmediate(resolve));

test('legacy progress preferences are never forwarded to engines', async t => {
  const {registry, manager, opened} = setup();
  t.after(() => manager.shutdown());
  registry.register(fakeEngine('claude','assigned',opened));
  for (const [engine, progressUpdates] of [['claude',true],['claude',undefined],['assigned',true],['claude','custom']]) {
    await manager.start({engine,progressUpdates,prompt:'test'});
    assert.ok(!Object.hasOwn(opened.at(-1), 'progressUpdates'));
    await settle();
  }
});

test('pre-submit failures are not_sent but post-submit exceptions remain ambiguous', async t=>{
  const {registry}=setup();
  for (const after of [false,true]) {
    let submits=0;
    const manager=createSessionManager({registry,history:{ownerOf:()=>null},resolveLocation:()=>{
      if(!after) throw Object.assign(Error('offline'),{status:503});
      return {node:'local',machineId:'worker',cwd:os.tmpdir()};
    }});
    t.after(()=>manager.shutdown());
    registry.adapter('assigned','local').open=async()=>({submit(){submits++;throw Error('lost');},stop(){}});
    await assert.rejects(manager.start({engine:'assigned',prompt:'test'}),error=>after ? error.delivery!=='not_sent' : error.delivery==='not_sent');
    assert.equal(submits,after?1:0);
  }
});

test('Codex only retries proven cloud configuration refusals once, with the same id and fresh admission', async t=>{
  for (const result of ['success','persistent','unknown','revoked','scope-expired']) {
    let scopeChecks=0;
    const {registry}=setup(), attempts=[],events=[];
    const engine=fakeEngine('codex','discovered',[]);
    engine.open=async options=>{
      const rejected=attempts.length===0 || result==='persistent';
      const ready=rejected?Promise.reject(Object.assign(Error('cloud config timeout'),{status:409,code:'CODEX_CONFIG_TIMEOUT',delivery:result==='unknown'?'unknown':'not_sent'})):Promise.resolve('existing-thread');
      ready.catch(()=>{});
      return {ready,submit(id){attempts.push(id);options.emit('turn',{id});},stop(){options.onClosed();},close(){options.onClosed();}};
    };
    registry.register(engine);
    const manager=createSessionManager({registry,history:{ownerOf:()=>null,messages:()=>null,touch() {},record:(sid,kind)=>events.push(kind)}});
    t.after(()=>manager.shutdown());
    const request=manager.start({engine:'codex',sessionId:'existing-thread',messageId:'original-input',prompt:'hello'}, {authorizeLocation(){
      if(++scopeChecks>1 && result==='scope-expired') throw Object.assign(Error('revoked'),{status:403});
    },beforeSubmit(){
      if(result==='revoked' && attempts.length) throw Object.assign(Error('revoked'),{status:403,delivery:'not_sent'});
    }});
    if(result==='success') {await request;assert.equal(events.filter(kind=>kind==='turn').length,1);}
    else if(result==='revoked' || result==='scope-expired') await assert.rejects(request,{message:'revoked',delivery:'not_sent'});
    else await assert.rejects(request,{delivery:result==='unknown'?'unknown':'not_sent'});
    assert.deepEqual(attempts,Array(['unknown','revoked','scope-expired'].includes(result)?1:2).fill('original-input'));
  }
});

test('a rejected execution proxy plan is not_sent before the CLI is opened', async t => {
  const {registry,opened} = setup();
  const location = {node:'local', machineId:'worker', cwd:os.tmpdir()};
  const manager = createSessionManager({registry, resolveLocation:()=>location,
    history:{ownerOf:()=>null, messages:()=>null}, executionEnv:async()=>{throw Error('route unavailable');}});
  t.after(()=>manager.shutdown());
  const execution = {target:'worker', location, engineId:'assigned', plan:{accountId:''}};
  await assert.rejects(manager.start({sessionId:'existing-thread',prompt:'hello'},{execution}),
    {message:'route unavailable',status:409,delivery:'not_sent'});
  assert.equal(opened.length,0);
});

test('executor ownership lookup failure is a definite rejection before opening the engine', async () => {
  const { registry, opened } = setup();
  const manager = createSessionManager({registry, history:{ownerOf: async () => { throw Error('ownership unavailable'); }}});
  await assert.rejects(manager.start({sessionId:'provisional-id',prompt:'hello'}, {execution:{target:'dev'}}),
    {message:'ownership unavailable', delivery:'not_sent', status:409});
  assert.equal(opened.length,0);
});

test('legacy handover is fenced by preparation, after authorization and before opening the local CLI', async () => {
  const { registry, opened } = setup();
  const calls = [], input = { sessionId:'existing-thread', prompt:'resume' };
  let release;
  const manager = createSessionManager({ registry, history:{ ownerOf:() => null, messages:() => ({messages:[]}), touch() {} },
    releaseLegacy: async id => {
      calls.push(id);
      assert.equal(manager.preparing()[0].requestedId, id);
      await new Promise(resolve => { release = resolve; });
    } });
  await assert.rejects(manager.start(input,{authorizeLocation:() => { throw Error('denied'); }}), /denied/);
  assert.deepEqual(calls, []);
  const start = manager.start(input, { authorizeLocation:() => calls.push('authorized') });
  await settle();
  assert.deepEqual(calls, ['authorized', input.sessionId]);
  assert.equal(opened.length, 0);
  await assert.rejects(manager.start(input), /启动/);
  release();
  const { run } = await start;
  assert.equal(opened.length, 1);
  run.session.close();
});

test('new web drafts skip cross-machine lookup and remain cancellable by draft and message until ready', async t => {
  const { registry, opened } = setup();
  let release;
  const manager = createSessionManager({
    registry, remoteOwner: () => assert.fail('a draft has no remote owner'),
    history: { ownerOf: () => assert.fail('a draft has no transcript'), touch() {} },
    ensureNode: () => new Promise(resolve => { release = resolve; }),
  });
  t.after(() => manager.shutdown());
  const input = { draftId: 'web-draft-123', messageId: 'message-123', prompt: 'first' };
  const pending = manager.start(input);
  await assert.rejects(manager.start(input), { status: 409 });
  assert.equal(manager.stop(input.draftId, {messageId:'different-message'}), false);
  assert.equal(manager.stop(input.draftId, {messageId:input.messageId}), true);
  release();
  await assert.rejects(pending, /取消/);
  assert.equal(opened.length, 0);
  const retry = manager.start({ ...input, messageId: 'message-456' });
  release();
  const { sessionId } = await retry;
  assert.notEqual(sessionId, input.draftId);
  assert.equal(opened.length, 1);
  assert.equal(opened[0].resume, false);
});

test('idle engine runs restart with a new model while keeping the same resumable conversation', async () => {
  const { manager, opened } = setup();
  const first = await manager.start({ sessionId: 'existing-thread', prompt: 'one', cwd: os.tmpdir(), model: 'model-one' });
  await settle();
  const second = await manager.start({ sessionId: first.sessionId, prompt: 'two', cwd: os.tmpdir(), model: 'model-two' });
  assert.equal(first.run.job.closed, true);
  assert.equal(second.sessionId, first.sessionId);
  assert.equal(second.run.job.meta.model, 'model-two');
  assert.equal(opened[1].model, 'model-two');
  assert.equal(opened[1].resume, true);
  await settle(); manager.stop(second.sessionId);
});

test('assigned engines keep the requested id; events reach the job in order', async () => {
  const { manager, opened, touched } = setup();
  const { sessionId, run } = await manager.start({ prompt: 'hi', sessionId: 'aaaaaaaa-1111', cwd: os.tmpdir() });
  assert.equal(sessionId, 'aaaaaaaa-1111');
  assert.equal(opened[0].resume, false);
  await settle();
  assert.deepEqual(run.job.events.map(e => e.event), ['input', 'turn', 'text', 'done']);
  assert.equal(touched[0][1].engine, 'assigned');
  assert.equal(manager.busy(sessionId), false);
});

test('discovered engines start unknown ids fresh and alias the requested id', async () => {
  const { manager, opened } = setup();
  const { sessionId } = await manager.start({ engine: 'discovered', prompt: 'hi', sessionId: 'panel-temp-id', cwd: os.tmpdir() });
  assert.equal(opened[0].sessionId, '');
  assert.equal(sessionId, 'thread-from-cli');
  assert.equal(manager.resolveId('panel-temp-id'), 'thread-from-cli');
  assert.equal(manager.get('panel-temp-id').id, 'thread-from-cli');
});

test('insert refused before submit is explicitly not sent; stale jobs do not authorize queue fallback', async () => {
  const {manager} = setup();
  const {run} = await manager.start({prompt:'first'});
  const input = {mode:'insert',messageId:'second-message',prompt:'second'};
  const submitted = [];
  run.session.submit = (id,turn) => submitted.push([id,turn.mode]);
  assert.throws(() => manager.send(run.id,input,true), {status:409,delivery:'not_sent'});
  assert.throws(() => manager.send(run.id,{...input,jobId:'other'},true), error => error.status === 409 && !error.delivery);
  assert.deepEqual(submitted,[]);
  await manager.send(run.id,{...input,mode:'queue'},true);
  assert.deepEqual(submitted,[[input.messageId,'queue']]);
  run.session.close();
});

test('input validation, unknown engines and bad directories are user errors', async () => {
  const { manager } = setup();
  await assert.rejects(manager.start({ prompt: '' }), { status: 400 });
  await assert.rejects(manager.start({ prompt: 'x', context: 'x'.repeat(48001) }), { status: 400 });
  await assert.rejects(manager.start({ prompt: 'x', engine: 'nope' }), { status: 400 });
  await assert.rejects(manager.start({ prompt: 'x', cwd: path.join(os.tmpdir(), 'missing-' + Date.now()) }), { status: 400 });
  assert.throws(() => manager.send('unknown-session', { prompt: 'x' }), { status: 409 });
});

test('stop closes the job; warnings land in the active turn only', async () => {
  const { manager } = setup();
  const { sessionId, run } = await manager.start({ prompt: 'hi', cwd: os.tmpdir() });
  manager.warn(sessionId, 'upstream 500');
  assert.equal(run.job.events.filter(e => e.event === 'warning').length, 1);
  assert.equal(manager.stop(sessionId), true);
  assert.equal(run.job.closed, true);
  assert.equal(manager.stop(sessionId), false);
});

test('registry rejects incomplete adapters and describes nodes', () => {
  const { registry } = setup();
  assert.throws(() => registry.register({ id: 'broken' }), /缺少/);
  assert.deepEqual(registry.describe(registry.get('assigned')).nodes.map(node => node.id), ['local']);
  assert.equal(registry.find('DISCOVERED').id, 'discovered');
});

test('auth: loopback needs no token but blocks foreign hosts and cross-site origins; remote binds need the token', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-'));
  const local = createAuth({ port: 4321, dir });
  assert.equal(local.check({ headers: { host: 'localhost:4321' } }), '');
  assert.ok(local.check({ headers: { host: 'evil.example:4321' } }));
  assert.ok(local.check({ headers: { host: 'localhost:4321', origin: 'https://evil.example' } }));
  const remote = createAuth({ port: 4321, bindHost: '0.0.0.0', dir });
  assert.equal(remote.token, local.token, 'the token persists across restarts');
  assert.ok(remote.check({ headers: { host: 'dev-box:4321' } }));
  assert.equal(remote.check({ headers: { host: 'dev-box:4321', authorization: `Bearer ${remote.token}` } }), '');
  assert.equal(remote.check({ headers: { host: 'dev-box:4321', cookie: `my_agents_token=${remote.token}` } }), '');
  assert.equal((fs.statSync(path.join(dir, 'panel-token')).mode & 0o777).toString(8), '600');
  const loopback = { headers: { host: 'localhost:4321' }, socket: { remoteAddress: '127.0.0.1' } };
  assert.equal(remote.check(loopback), ''); assert.equal(remote.pageAllowed(loopback), true);
  assert.ok(remote.check({ ...loopback, socket: { remoteAddress: '10.1.2.3' } }));
  assert.ok(remote.check({ ...loopback, headers: { host: 'attacker.example:4321' } }));
  assert.doesNotThrow(() => remote.check({ headers: { host: 'dev-box:4321', authorization: 'Bearer ' + '中'.repeat(remote.token.length) } }));
});

test('panel access links expire, redeem once on the issuing panel, and establish its existing login cookie', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-link-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let time = 100;
  const auth = createAuth({ dir, port: 4321, bindHost: '0.0.0.0', now: () => time });
  const link = () => new URL(auth.issueAccessLink(), 'http://panel.test').hash.slice(1);
  let cookie;
  const res = { setHeader: (_, value) => { cookie = value; } };
  const key = link(), expiring = link();
  assert.notEqual(key, auth.token);
  assert.equal(createAuth({ dir, port: 4321 }).redeemAccessLink(key, res), false);
  assert.equal(auth.redeemAccessLink(key, res), true);
  assert.equal(auth.redeemAccessLink(key, res), false);
  assert.match(cookie, /HttpOnly/);
  assert.equal(auth.check({ headers: { host: 'panel.test:4321', cookie } }), '');
  time += 10 * 60000;
  assert.equal(auth.redeemAccessLink(expiring, res), false);
});

test('fresh tasks open in their isolated directory and resume keeps its persisted directory', async () => {
  const { manager, registry, opened, touched } = setup();
  const host = registry.node('local').host;
  let creates = 0;
  const workspace = { cwd: os.tmpdir(), branch: 'my-agents/task-test', path: os.tmpdir(), repository: '/source' };
  host.createWorktree = async () => { creates++; return workspace; };
  const { sessionId, run } = await manager.start({ sessionId: 'isolated-new-thread', prompt: 'Task', cwd: os.tmpdir(), worktree: true });
  assert.equal(creates, 1); assert.equal(opened[0].cwd, workspace.cwd);
  assert.deepEqual(run.job.meta.worktree, workspace); assert.deepEqual(touched[0][1].worktree, workspace);
  manager.shutdown();
  const second = createSessionManager({ registry, history: { ownerOf: () => ({ engine: 'assigned', node: 'local', project: os.tmpdir(), worktree: workspace }), messages: () => null, touch() {} } });
  await second.start({ sessionId, prompt: 'Continue', cwd: '/missing-ignored-client-path', worktree: true });
  assert.equal(creates, 1); assert.equal(opened[1].cwd, fs.realpathSync(os.tmpdir())); second.shutdown();
});

test('shared mode and known CLI sessions never create a fresh worktree', async () => {
  const { manager, registry } = setup(); let creates = 0;
  registry.node('local').host.createWorktree = async () => { creates++; return null; };
  await manager.start({ sessionId: 'shared-new-thread', prompt: 'Shared', cwd: os.tmpdir(), worktree: false });
  await manager.start({ sessionId: 'existing-thread', prompt: 'Existing', cwd: os.tmpdir(), worktree: true });
  assert.equal(creates, 0); manager.shutdown();
});

test('older nodes give an actionable update error when isolation is requested', async () => {
  const { manager, registry, opened } = setup();
  registry.node('local').host.createWorktree = undefined;
  await assert.rejects(manager.start({ prompt: 'Task', cwd: os.tmpdir(), worktree: true }), error => error.status === 400 && /更新节点/.test(error.message));
  assert.equal(opened.length, 0); manager.shutdown();
});

test('a machine handoff creates a fresh native session and carries checkpoints without replaying previous commands', async () => {
  const {registry,opened}=setup();
  const manager=createSessionManager({registry,resolveLocation:()=>({machineId:'linux',node:'local',cwd:os.tmpdir(),handoff:{from:'mac',to:'linux',reason:'offline',previousSessionId:'existing-thread'}}),history:{ownerOf:()=>({engine:'assigned',machineId:'mac'}),messages:()=>({messages:[{role:'user',text:'Previous request'},{role:'assistant',text:'Previous result'}]}),touch(){}}});
  const result=await manager.start({sessionId:'existing-thread',prompt:'Continue with the next task'});
  assert.notEqual(result.sessionId,'existing-thread');assert.equal(opened[0].resume,false);assert.equal(result.run.job.meta.handoff.context,'checkpoint');
  await settle();assert.equal(result.run.job.events.filter(e=>e.event==='input').length,1);
  manager.shutdown();
});

test('handoff identity mismatch after submit stays unknown without adopting or retrying the session', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'handoff-delivery-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  const runStore = require('../core/run-store').createRunStore({dir});
  const {registry} = setup();
  const calls = [], sessionId = 'existing-thread', messageId = 'handoff-input';
  registry.adapter('discovered', 'local').open = async ({onClosed}) => ({
    ready:Promise.resolve(sessionId),
    submit(id) { calls.push(id); },
    stop() { calls.push('stop'); onClosed(); },
  });
  const manager = createSessionManager({ registry, runStore,
    resolveLocation:() => ({machineId:'target', node:'local', cwd:os.tmpdir(), handoff:{from:'source',to:'target',reason:'manual'}}),
    history:{ ownerOf:() => ({engine:'discovered',machineId:'source'}), messages:() => ({messages:[]}), touch:() => assert.fail('invalid handoff') },
  });
  await assert.rejects(manager.start({sessionId, messageId, prompt:'continue', switchMachine:true}), {status:409, delivery:'unknown'});
  assert.deepEqual(calls, [messageId, 'stop']);
  assert.ok(!manager.current(sessionId));
  const saved = runStore.byDelivery(messageId);
  assert.equal(saved.state, 'unknown');
  assert.equal(saved.delivery, 'unknown');
  assert.equal(runStore.acceptedByJob(saved.id, messageId), false);
});

test('model resolution pins a supported default at launch while preserving an explicit user model', async () => {
  const opened = [], registry = createRegistry({ defaultEngine: 'discovered' }); registry.addNode({ id: 'local', host: createLocalHost() }); registry.register(fakeEngine('discovered', 'discovered', opened));
  let resolutions = 0;
  const manager = createSessionManager({ registry, resolveModel: async () => { resolutions++; return 'account-recommended'; }, history: { ownerOf: () => null, messages: () => ({ messages: [] }), touch() {} } });
  const first = await manager.start({ cwd: os.tmpdir(), prompt: 'first', engine: 'discovered' });
  assert.equal(opened[0].model, 'account-recommended');
  assert.equal(opened[0].useAccountModel, true);
  assert.equal(first.run.job.meta.model, 'account-recommended');
  assert.equal(first.run.job.meta.requestedModel, '', 'a resolved default is not recorded as the caller\'s choice');
  await new Promise(resolve => setImmediate(resolve));
  await manager.start({ cwd: os.tmpdir(), prompt: 'second', engine: 'discovered', model: 'chosen-explicitly' });
  assert.equal(opened[1].useAccountModel, false);
  assert.equal(opened[1].model, 'chosen-explicitly'); assert.equal(resolutions, 1);
  manager.closeAll?.();
});

test('workspace preparation is counted as busy before an engine has started', async () => {
 const {manager,registry}=setup();let release;registry.node('local').host.createWorktree=()=>new Promise(resolve=>release=resolve);
 const pending=manager.start({prompt:'prepare',cwd:os.tmpdir(),worktree:true});await settle();
 assert.equal(manager.preparing().length,1);assert.equal(manager.running().length,1);assert.equal(manager.preparing()[0].state,'preparing');
 release(null);const {sessionId}=await pending;assert.equal(manager.preparing().length,0);await settle();manager.stop(sessionId);
});

test('cancelling preparation prevents the engine from launching the first query', async () => {
 const {manager,registry,opened}=setup();registry.node('local').host.createWorktree=(_dir,{signal})=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(new Error('cancelled')),{once:true}));
 const pending=manager.start({prompt:'must not run',sessionId:'cancel-before-launch',cwd:os.tmpdir(),worktree:true});await settle();assert.equal(manager.stop('cancel-before-launch'),true);
 await assert.rejects(pending,/cancelled/);assert.equal(opened.length,0);assert.equal(manager.running().length,0);
});

test('restart retains the newest native-session alias after repeated handoffs', t => {
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'handoff-alias-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));let tick=0;
 const store=require('../core/run-store').createRunStore({dir,now:()=>++tick});
 const old=store.begin({requestedId:'original-native',conversationId:'stable-conversation'},{messageId:'first-message'});store.update(old.id,{sessionId:'older-native',state:'completed'});
 const latest=store.begin({requestedId:'original-native',conversationId:'stable-conversation'},{messageId:'second-message'});store.update(latest.id,{sessionId:'newest-native',state:'completed'});
 const {registry}=setup(),manager=createSessionManager({registry,history:{},runStore:store});assert.equal(manager.resolveId('original-native'),'newest-native');
});

test('repeated handoffs resolve the original and intermediate IDs after restart', t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'session-move-')); t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  let time=0;
  const store=require('../core/run-store').createRunStore({dir,now:()=>++time});
  for (const [source,target] of [['root-thread','middle-thread'],['middle-thread','latest-thread']]) {
    const job=store.begin({requestedId:source,conversationId:'root-thread'},{messageId:target});
    store.update(job.id,{sessionId:target,state:'completed',jobMeta:{handoff:{previousSessionId:source}}});
  }
  const {registry}=setup(), manager=createSessionManager({registry,history:{isOriginal:()=>true},runStore:store});
  for(const key of ['root-thread','middle-thread','latest-thread']) assert.equal(manager.resolveId(key),'latest-thread');
});

test('old implicit forks do not redirect durable originals, while explicit handoffs retain their aliases', t => {
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'original-alias-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const store=require('../core/run-store').createRunStore({dir});
 const fork=store.begin({requestedId:'original-thread',conversationId:'original-thread',engine:'codex'},{messageId:'old-fork-message'});store.update(fork.id,{sessionId:'forked-thread',state:'completed'});
 const handoff=store.begin({requestedId:'moved-thread',conversationId:'moved-thread',engine:'codex'},{messageId:'handoff-message'});store.update(handoff.id,{sessionId:'new-machine-thread',state:'completed',jobMeta:{handoff:{from:'one',to:'two'}}});
 const {registry}=setup(),manager=createSessionManager({registry,history:{isOriginal:()=>true},runStore:store});
 assert.equal(manager.resolveId('original-thread'),'original-thread');assert.equal(manager.get('original-thread'),null);assert.equal(manager.resolveId('moved-thread'),'new-machine-thread');
});

test('native attachment skips pool model resolution and records inherited settings', async () => {
 const {registry,opened}=setup();const adapter=registry.adapter('discovered','local'),open=adapter.open;
 adapter.nativeSessionAvailable=async()=>true;
 adapter.open=async options=>({...await open(options),nativeAttached:true});
 const manager=createSessionManager({registry,resolveModel:()=>{throw new Error('native must not consult account models');},history:{ownerOf:()=>null,messages:()=>({messages:[]}),touch(){}}});
 const {run}=await manager.start({engine:'discovered',sessionId:'existing-thread',prompt:'continue',cwd:os.tmpdir(),model:'different-model'});
 assert.equal(opened[0].nativeOnly,true);assert.equal(opened[0].model,'');assert.equal(run.job.meta.model,'');assert.equal(run.job.meta.nativeAttached,true);
 await settle();manager.shutdown();
});

test('every turn ends explicitly: closing a job or a silent idle engine ends open turns with an error', async () => {
  const { createChatJob } = require('../core/chat-job');
  const job = createChatJob({}), seen = [];
  job.listen((event, data) => seen.push([event, data.messageId]));
  job.publish('input', { id: 'turn-one-1' }); job.publish('input', { id: 'turn-two-2' });
  job.publish('done', { messageId: 'turn-one-1' });
  assert.deepEqual(job.openTurns(), ['turn-two-2']);
  job.close();
  assert.deepEqual(seen.slice(-2), [['error', 'turn-two-2'], ['end', undefined]], 'the unfinished turn ends before the job does');
  const stopped = createChatJob({}); stopped.publish('input', { id: 'turn-three' }); stopped.publish('stopped', {});
  assert.deepEqual(stopped.openTurns(), [], 'stop ends every open turn');

  // An engine that accepts a turn, goes idle and never reports back.
  const registry = createRegistry({ defaultEngine: 'silent' }); registry.addNode({ id: 'local', host: createLocalHost() });
  let busy = true;
  registry.register({ id: 'silent', meta: { label: 'Silent', short: 'Silent' }, capabilities: { sessionId: 'assigned' }, validModel: () => true, owns: async () => false,
    async open(options) { return { ready: Promise.resolve(options.sessionId), submit() {}, stop() { options.onClosed(); }, close() { options.onClosed(); }, respondPermission() {}, get currentId() { return ''; }, get pendingCount() { return 0; }, get busy() { return busy; } }; } });
  const manager = createSessionManager({ registry, stallMs: 0, history: { ownerOf: () => null, messages: () => ({ messages: [] }), touch() {} } });
  const { run } = await manager.start({ cwd: os.tmpdir(), prompt: 'hello', engine: 'silent' });
  manager.sweepStalled();
  assert.ok(!run.job.events.some(e => e.event === 'error'), 'a busy engine is left alone');
  busy = false; manager.sweepStalled();
  assert.match(run.job.events.find(e => e.event === 'error').data.error, /没有收到完成结果/);
  assert.deepEqual(run.job.openTurns(), []);
  manager.shutdown();
});

test('listing busy flags and forwarding warnings never recover archived runs', () => {
  const manager = createSessionManager({
    history: { isOriginal: () => { throw Error('unexpected disk lookup'); } },
    runStore: { recover() {}, list: () => [], find: () => { throw Error('unexpected journal recovery'); } },
  });
  try {
    assert.equal(manager.busy('archived-session'), false);
    manager.warn('archived-session', 'upstream failed', 'upstream_retry');
  } finally { manager.shutdown(); }
});

test('sending immediately after stop waits for the actual CLI exit and resumes the same session once', async t => {
  const dir = require('fs').mkdtempSync(path.join(os.tmpdir(), 'stop-and-resume-'));
  t.after(() => require('fs').rmSync(dir, { recursive: true, force: true }));
  const { registry } = setup(), opens = [];
  const engine = fakeEngine('delayed-stop', 'assigned', opens);
  engine.owns = async id => opens.some(options => options.sessionId === id);
  engine.open = async options => {
    opens.push(options);
    let active = '';
    return {
      ready: Promise.resolve(options.sessionId),
      get currentId() { return active; }, get busy() { return !!active; },
      submit(id, input, steer, accept) { active = id; accept?.(); options.emit('turn', { id }); },
      stop() {}, close() { options.onClosed(); },
    };
  };
  registry.register(engine);
  const manager = createSessionManager({ registry, runStore: require('../core/run-store').createRunStore({ dir }),
    history: { ownerOf: () => null, messages: () => ({ messages: [] }), touch() {} } });
  t.after(() => manager.shutdown());
  const input = { sessionId: 'same-session', cwd: dir, engine: engine.id };
  const first = await manager.start({ ...input, prompt: 'first' });
  const previous = first.run.job.meta.jobId;
  assert.equal(manager.stop(input.sessionId, { jobId: previous }), true);
  assert.throws(() => manager.send(input.sessionId, { prompt: 'stale' }), { status: 409 });
  const next = manager.start({ ...input, prompt: 'new question' });
  await settle();
  assert.equal(opens.length, 1);
  opens[0].emit('done', {});
  assert.equal(first.run.job.events.at(-1).event, 'stopped');
  opens[0].onClosed();
  const { run } = await next;
  assert.equal(opens.length, 2);
  assert.equal(opens[1].resume, true);
  assert.equal(run.id, input.sessionId);
  assert.equal(manager.stop(input.sessionId, { jobId: previous }), false);
  assert.throws(() => manager.send(input.sessionId, { prompt: 'stale', jobId: previous }), { status: 409 });
  assert.equal(run.job.events.filter(e => e.event === 'input').length, 1);
});

test('a web stop identifies an open message and its attachment mode, including later turns of one job', async t => {
  const { manager } = setup(); t.after(() => manager.shutdown());
  const { sessionId, run } = await manager.start({ prompt: 'first', cwd: os.tmpdir(), messageId: 'message-one' });
  const jobId = run.job.meta.jobId;
  await settle();
  run.job.publish('input', { id: 'message-two' });
  assert.equal(manager.stop(sessionId, { jobId, messageId: 'message-one', nativeAttached: false }), false);
  assert.equal(manager.stop(sessionId, { jobId, messageId: 'missing-message', nativeAttached: false }), false);
  run.session.nativeAttached = true;
  assert.equal(manager.stop(sessionId, { jobId, messageId: 'message-two', nativeAttached: false }), false);
  assert.equal(run.job.closed, false);
  assert.equal(manager.stop(sessionId, { jobId, messageId: 'message-two', nativeAttached: true }), true);
});

test('clearing a native queue checks the live job and queued IDs before disconnecting', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'native-queue-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const runStore = require('../core/run-store').createRunStore({dir});
  const registry = createRegistry({ defaultEngine: 'claude' });
  registry.addNode({ id: 'local', host: createLocalHost() });
  const adapter = fakeEngine('claude', 'assigned', []);
  const open = adapter.open;
  adapter.open = async options => Object.assign(await open(options), { nativeAttached: true });
  registry.register(adapter);
  const manager = createSessionManager({registry, runStore, history: {ownerOf: () => null, messages: () => ({messages: []}), touch() {}}});
  t.after(() => manager.shutdown());
  const {run, sessionId} = await manager.start({prompt: 'first', cwd:dir, messageId:'message-one'});
  await settle();
  const jobId = run.job.meta.jobId, ids = ['message-two', 'message-three'];
  for (const id of ids) run.job.publish('input', {id, prompt:'pending'});
  assert.throws(() => manager.clearPendingInputs(sessionId, {ids, jobId:'another-job'}), {status:409});
  assert.throws(() => manager.clearPendingInputs(sessionId, {ids:ids.slice(0,1), jobId}), {status:409});
  assert.equal(run.job.closed, false);
  assert.deepEqual(manager.clearPendingInputs(sessionId, {ids, jobId}), []);
  assert.equal(run.job.closed, true);
  assert.deepEqual(manager.clearPendingInputs(sessionId, {ids, jobId}), []);
});

test('web inputs arriving during idle teardown resume once, retain their IDs and share the replacement', async t => {
  const { manager, opened } = setup();
  t.after(() => manager.shutdown());
  const id = 'existing-thread';
  const { run } = await manager.start({ sessionId: id, prompt: 'original action', messageId: 'original-id', cwd: os.tmpdir(), model: 'chosen-model' });
  await settle();
  const options = { resumeIfClosed: true, jobId: run.job.meta.jobId, mode: 'queue' };
  run.session.submit = () => { throw Object.assign(Error('closed before accept'), { code: 'INPUT_CLOSED' }); };
  const one = { ...options, prompt: 'first follow-up', messageId: 'follow-up-1' };
  const two = { ...options, prompt: 'second follow-up', messageId: 'follow-up-2' };
  const receipts = Promise.all([manager.continueInput(id, one), manager.continueInput(id, one), manager.continueInput(id, two)]);
  await settle();
  assert.equal(opened.length, 1);
  run.session.close();
  const results = await receipts;
  assert.equal(opened.length, 2);
  assert.equal(opened[1].resume, true);
  assert.equal(opened[1].model, 'chosen-model');
  assert.deepEqual(results.map(item => item.messageId), [one.messageId, one.messageId, two.messageId]);
  assert.equal(new Set(results.map(item => item.jobId)).size, 1);
  assert.ok(results.every(item => item.reconnected));
  assert.deepEqual(manager.current(id).job.events.filter(item => item.event === 'turn').map(item => item.data.id), [one.messageId, two.messageId]);
  await settle();
});

test('guarded continuation rechecks permission on live send and after open; never takes over a terminal', async t => {
  const { manager, registry, opened } = setup();
  t.after(() => manager.shutdown());
  const id = 'existing-thread';
  const { run } = await manager.start({ sessionId:id, prompt:'first', cwd:os.tmpdir() });
  await settle();
  const input = { jobId:run.job.meta.jobId, prompt:'second', messageId:'guarded-2', resumeIfClosed:true, mode:'queue' };
  const deny = () => { throw Object.assign(Error('revoked'), { status:403, delivery:'not_sent' }); };
  await assert.rejects(manager.continueInput(id, input, null, deny), /revoked/);
  run.session.close();
  await assert.rejects(manager.continueInput(id, input, null, () => { if (opened.length > 1) deny(); }), /revoked/);
  assert.equal(opened.length, 2);
  registry.get('assigned').nativeSessionAvailable = async () => true;
  await assert.rejects(manager.continueInput(id, input, null, ({ nativeAttached }) => { if (nativeAttached) deny(); }), /revoked/);
  assert.equal(opened.length, 2);
  assert.equal(run.job.events.filter(row => row.event === 'turn').length, 1);
});

test('协作审批在原执行机重启后仍可续接同一目录和会话，准备记录不遮蔽已确认的任务代次', async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'collab-resume-')));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  const id = 'existing-thread', opened = [];
  const registry = createRegistry({ defaultEngine:'assigned' });
  registry.addNode({ id:'local', host:createLocalHost() });
  registry.register(fakeEngine('assigned', 'assigned', opened));
  const alias = path.join(dir, 'alias');
  fs.symlinkSync(dir, alias, 'junction');
  function boot(project) {
    const runs = require('../core/run-store').createRunStore({ dir });
    const manager = createSessionManager({ registry, runStore:runs,
      history:{ ownerOf:() => project ? { node:'local', project } : null, messages:() => ({ messages:[] }), touch() {} },
      resolveLocation:({ cwd, workspaceId }, owner) => ({ machineId:'self', node:'local', cwd:owner?.project || cwd, workspaceId }),
    });
    const sessions = require('../core/collaboration/session').createSessionBridge({
      manager, runs, self:() => 'self', available:() => true, withInput:fn => fn(),
    });
    return { manager, sessions };
  }
  const owner = boot();
  const { run } = await owner.manager.start({ sessionId:id, prompt:'first', cwd:dir, workspaceId:'project' });
  await settle();
  const target = owner.sessions.bind(id);
  const input = { jobId:run.job.meta.jobId, messageId:'collab-approved', prompt:'second' };
  owner.manager.shutdown();
  const { manager, sessions } = boot(alias);
  t.after(() => manager.shutdown());
  assert.equal(sessions.current(target), input.jobId);
  await sessions.submit(target, input, () => {});
  await settle();
  assert.equal(opened.length, 2);
  assert.equal(opened[1].resume, true);
  assert.equal(opened[1].cwd, dir);
  assert.equal(sessions.accepted(target, input), true);
  assert.notEqual(sessions.current(target), input.jobId);
  assert.deepEqual(sessions.read(target).messages.filter(m => m.role === 'user').map(m => m.text), ['first','second']);
  manager.shutdown();
  fs.unlinkSync(alias);
  fs.mkdirSync(alias);
  const moved = boot(alias);
  t.after(() => moved.manager.shutdown());
  await assert.rejects(moved.sessions.submit(target, { ...input, jobId:moved.sessions.current(target), messageId:'collab-moved' }, () => {}), { delivery:'not_sent' });
  assert.equal(opened.length, 2);
});

test('explicit stops, unrelated jobs and ambiguous send errors never launch a replacement', async t => {
  const { manager, opened } = setup(); t.after(() => manager.shutdown());
  const id = 'existing-thread';
  const { run } = await manager.start({ sessionId: id, prompt: 'original', cwd: os.tmpdir() });
  await settle();
  const input = { jobId: run.job.meta.jobId, resumeIfClosed: true, messageId: 'follow-up-1', prompt: 'work', mode: 'queue' };
  run.session.submit = () => { throw Error('delivery unknown'); };
  await assert.rejects(manager.continueInput(id, input), /delivery unknown/);
  await assert.rejects(manager.continueInput(id, { ...input, jobId: 'stale-other' }), /其他连接/);
  manager.stop(id);
  await assert.rejects(manager.continueInput(id, input), /停止/);
  assert.equal(opened.length, 1);
});

test('stopping a pending reconnect by its original job and new message cancels only that input', async t => {
  const { manager, opened } = setup(); t.after(() => manager.shutdown());
  const { sessionId, run } = await manager.start({ sessionId: 'existing-thread', prompt: 'first', cwd: os.tmpdir() });
  await settle();
  run.closing = true;
  const input = { jobId: run.job.meta.jobId, messageId: 'cancel-follow-up', prompt: 'second', resumeIfClosed: true };
  const next = manager.continueInput(sessionId, input);
  await settle();
  assert.equal(manager.stop(sessionId, { jobId: 'unrelated', messageId: input.messageId }), false);
  assert.equal(manager.stop(sessionId, { jobId: input.jobId, messageId: input.messageId }), true);
  run.session.close();
  await assert.rejects(next, /已取消/);
  assert.equal(opened.length, 1);
});

test('a session held by another panel is refused before any engine is opened, naming that panel', async () => {
  const opened = [];
  const registry = createRegistry({ defaultEngine: 'assigned' });
  registry.addNode({ id: 'local', host: createLocalHost() });
  registry.register(fakeEngine('assigned', 'assigned', opened));
  const manager = createSessionManager({ registry, remoteOwner: id => id === 'existing-thread' ? { id: 'mac', label: 'Mac' } : null, history: { ownerOf: () => null, messages: () => null, touch() {} } });
  await assert.rejects(manager.start({ sessionId: 'existing-thread', prompt: '现在呢', cwd: os.tmpdir() }), error => error.status === 409 && error.code === 'OWNED_ELSEWHERE' && error.ownerPanel === 'mac' && /Mac/.test(error.message));
  assert.equal(opened.length, 0);
  const { run } = await manager.start({ sessionId: 'existing-thread', prompt: '换机', cwd: os.tmpdir(), switchMachine: true });
  assert.ok(run);
  assert.ok(manager.liveSessions().includes(run.id));
  // Once the turn finishes and the kept-alive session becomes idle, it must not block other panels.
  await new Promise(r => setTimeout(r, 20));
  assert.equal(manager.liveSessions().includes(run.id), false);
});

test('a live effort change and a detached web follow-up keep the same job, CLI and accepted input', async t => {
  const {manager,registry,opened} = setup();
  const engine = fakeEngine('claude','assigned',opened), inputs = [];
  engine.capabilities.liveInput = true;
  engine.open = async options => {
    opened.push(options);
    return {ready:Promise.resolve(options.sessionId),routed:true,busy:true,
      submit(id, input, steer, accept) { inputs.push([input.prompt,input.mode,steer]); accept?.(); },
      stop(){ options.onClosed(); }};
  };
  registry.register(engine);
  t.after(()=>manager.shutdown());
  const {run,sessionId} = await manager.start({engine:'claude',prompt:'first',effort:'high'});
  const jobId = run.job.meta.jobId;
  await assert.rejects(manager.setEffort(sessionId,{jobId:'stale',effort:'low'}), {status:409});
  await assert.rejects(manager.setEffort(sessionId,{jobId,effort:'ultra'}), {status:400});
  assert.equal(run.job.meta.effort,'high');
  await Promise.all(['medium','xhigh'].map(effort=>manager.setEffort(sessionId,{jobId,effort})));
  assert.equal(run.job.meta.effort,'xhigh');
  assert.equal(run.job.events.filter(e=>e.event==='effort').at(-1).data.effort,'xhigh');
  const message = {sessionId,jobId,prompt:'second',messageId:'new-message',effort:'xhigh'};
  assert.equal(await manager.joinRunning(message),run);
  assert.equal(await manager.joinRunning(message),run);
  assert.deepEqual(inputs,[['first',undefined,false],['second','insert',false]]);
  assert.equal(opened.length,1);
  await assert.rejects(manager.joinRunning({...message,jobId:'other'}), {status:409});
  assert.equal(inputs.length,2);
  await manager.setEffort(sessionId,{jobId,effort:''});
  assert.equal(run.job.meta.liveEffort,'');
  run.job.meta.routed = false;
  assert.equal((await manager.setEffort(sessionId,{jobId,effort:'low'})).applied,false);
  assert.equal(run.job.meta.effort,'');
});

test('parallel owner checks claim an existing session once and recheck draining', async t => {
  const {registry,opened,manager:initial} = setup(); initial.shutdown();
  let draining = false;
  const manager = createSessionManager({registry, history:{ownerOf:()=>null,messages:()=>({messages:[]}),touch(){}},remoteOwner:async()=>null,
    admitWork(){ if(draining) throw Object.assign(Error('draining'), {status:503}); }});
  t.after(()=>manager.shutdown());
  const start = messageId => manager.start({sessionId:'existing-thread',cwd:os.tmpdir(),messageId,prompt:'test'});
  const pending = start('before-drain'); draining = true;
  await assert.rejects(pending,{status:503}); draining = false;
  const results = await Promise.allSettled([start('message-first'),start('message-second')]);
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(results.find(x=>x.status==='rejected').reason.status,409); assert.equal(opened.length,1);
});

test('reading a historical job does not replace the current session owner', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'history-owner-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const runStore = require('../core/run-store').createRunStore({dir});
  const {registry,manager:initial} = setup(); initial.shutdown();
  const manager = createSessionManager({registry,runStore,history:{ownerOf:()=>null,messages:()=>({messages:[]}),touch(){}}});
  t.after(()=>manager.shutdown());
  const old = runStore.begin({sessionId:'existing-thread',state:'completed'}, {messageId:'message-old'});
  runStore.update(old.id,{sessionId:'existing-thread',state:'completed'});
  const {run,sessionId} = await manager.start({sessionId:'existing-thread',cwd:dir,messageId:'message-new',prompt:'test'});
  assert.ok(manager.get(old.id).recovered); assert.equal(manager.get(sessionId),run);
  assert.ok(manager.running().includes(sessionId)); assert.equal(manager.stop(sessionId),true);
});

test('a rejected Codex resume rechecks only the original native queue and isolates old callbacks', async t => {
  for (const state of ['loaded','unavailable','unknown']) {
    const {manager,registry,opened} = setup();
    t.after(()=>manager.shutdown());
    const adapter = fakeEngine('codex','discovered',opened);
    const open = adapter.open;
    let probes=0, submissions=0, late;
    adapter.nativeSessionAvailable=async()=>++probes===2 && state!=='unavailable';
    adapter.open=async options=>{
      if (options.nativeOnly) {
        assert.equal(options.sessionId,'existing-thread');
        assert.equal(options.model,'');
        const session=await open(options);
        return {...session,nativeAttached:true};
      }
      late=options;
      return {
        ready:Promise.reject(Object.assign(Error('busy'),{code:'CODEX_WRITER_BUSY',delivery:state==='unknown'?'unknown':'not_sent',status:409})),
        submit(){ submissions++; options.emit('error',{error:'busy'}); },
        stop(){ options.onClosed(); }
      };
    };
    registry.register(adapter);
    const start=manager.start({engine:'codex',sessionId:'existing-thread',prompt:'continue',cwd:os.tmpdir(),model:'override'});
    if(state==='loaded'){
      const {run}=await start;
      late.onClosed();
      assert.equal(run.job.closed,false);
      assert.equal(run.job.meta.nativeAttached,true);
      assert.equal(run.id,'existing-thread');
      assert.equal(opened.length,1);
      assert.equal(run.job.events.filter(x=>x.event==='input').length,1);
      assert.ok(!run.job.events.some(x=>x.event==='error'));
    } else {
      await assert.rejects(start,{status:409,code:'CODEX_WRITER_BUSY'});
      assert.equal(opened.length,0);
    }
    assert.equal(probes,state==='unknown'?1:2);
    assert.equal(submissions,1);
    await settle();
  }
});

test('model progress belongs to the current local request and its open turn only', async t => {
  const {manager,registry} = setup();
  t.after(() => manager.shutdown());
  registry.register(fakeEngine('codex','discovered',[]));
  const {sessionId,run} = await manager.start({engine:'codex',prompt:'test',messageId:'first-turn'});
  assert.equal(manager.bindModelProgress(sessionId,'claude'), undefined);
  assert.equal(manager.bindModelProgress('unknown','codex'), undefined);
  const first = manager.bindModelProgress(sessionId,'codex');
  const latest = manager.bindModelProgress(sessionId,'codex');
  manager.warn(sessionId, 'retry', 'upstream_retry', 503);
  const progress = () => run.job.events.filter(e=>e.event==='status').map(({data:{timestamp,...data}})=>data);
  first(10);
  latest(-1);
  latest('private');
  assert.deepEqual(run.job.upstreamWait('first-turn'), {httpStatus:503});
  latest(0);
  assert.equal(run.job.upstreamWait('first-turn'), undefined);
  latest(3);
  run.stopping = true;
  latest(4);
  run.stopping = false;
  await settle();
  latest(5);
  assert.equal(manager.bindModelProgress(sessionId,'codex'), undefined);
  assert.deepEqual(progress(),[0,3].map(characters=>({kind:'model_progress',messageId:'first-turn',characters})));
});

test('Claude summary counters cannot update a different compaction, a normal request or a finished turn',async t=>{
  const {manager,registry} = setup();
  t.after(()=>manager.shutdown());
  registry.register(fakeEngine('claude','discovered',[]));
  const {sessionId,run}=await manager.start({engine:'claude',prompt:'test',messageId:'first-turn'});
  const bind=()=>manager.bindModelProgress(sessionId,'claude');
  assert.equal(bind(),undefined);
  run.session.compaction=Symbol();
  const report=bind();
  report(40);
  run.session.compaction=Symbol();
  report(50);
  const next=bind();
  next(60);
  await settle();
  next(70);
  const rows=run.job.events.filter(e=>e.data.kind==='model_progress');
  assert.deepEqual(rows.map(e=>[e.data.messageId,e.data.phase,e.data.characters]),[['first-turn','compacting',40],['first-turn','compacting',60]]);
});

test('only pinned steering can interrupt a managed Codex job during joinRunning',async t=>{
  for(const nativeAttached of [false,true]){
    const {manager,registry,opened}=setup(), calls=[];
    const adapter=fakeEngine('codex','discovered',opened);
    adapter.capabilities.steer='restart';
    adapter.open=async options=>({
      ready:Promise.resolve('test-codex-id'),busy:true,nativeAttached,
      submit(id,input,steer,accept){calls.push([id,input.mode,steer]);accept?.();},
      stop(){options.onClosed();}
    });
    registry.register(adapter); t.after(()=>manager.shutdown());
    const {run,sessionId}=await manager.start({engine:'codex',prompt:'first'});
    const jobId=run.job.meta.jobId;
    const input={sessionId,jobId,engine:'codex',prompt:'new request',mode:'steer',messageId:'second-message'};
    await assert.rejects(manager.joinRunning({...input,jobId:'stale-job'}),{status:409});
    await manager.joinRunning(input);
    await manager.joinRunning(input);
    await manager.joinRunning({...input,messageId:'third-message',mode:'queue'});
    await manager.joinRunning({...input,messageId:'unbound-message',jobId:undefined});
    assert.deepEqual(calls.slice(1),[['second-message',nativeAttached?'queue':'steer',!nativeAttached],['third-message','queue',false],['unbound-message','queue',false]]);
  }
});

test('steerQueued binds the queued input to its live managed Codex job and active message',async t=>{
  for (const nativeAttached of [true,false]){
    const {manager,registry,opened}=setup(),adapter=fakeEngine('codex','discovered',opened),calls=[];
    let active='';
    adapter.open=async options=>({
      ready:Promise.resolve('queued-thread'),busy:true,nativeAttached,
      submit(id,input,steer,accept){if(!active){active=id;options.emit('turn',{id});}accept?.();},
      get currentId(){return active;},
      steerQueued(id,current){calls.push([id,current]);return calls.length===1;},
      stop(){options.onClosed();}
    });
    registry.register(adapter); t.after(()=>manager.shutdown());
    const {sessionId,run}=await manager.start({engine:'codex',prompt:'first',messageId:'active-id'});
    const jobId=run.job.meta.jobId, messageId='pending-id', activeMessageId='active-id';
    await manager.send(sessionId,{jobId,messageId,prompt:'ping',mode:'queue'});
    const data={jobId,messageId,activeMessageId};
    for(const invalid of [{jobId:'stale'},{activeMessageId:'old-message'},{messageId:'unknown-id'},{activeMessageId:''}]){
      await assert.rejects(manager.steerQueued(sessionId,{...data,...invalid}),{status:409});
    }
    const event=run.job.events.find(e=>e.event==='input'&&e.data.id===messageId);
    assert.equal(event.data.activeMessageId,nativeAttached?undefined:activeMessageId);
    assert.equal(calls.length,0);
    if (!nativeAttached){
      await manager.steerQueued(sessionId,data);
      assert.deepEqual(calls,[[messageId,activeMessageId]]);
      assert.equal(run.job.events.filter(e=>e.event==='input').length,2);
    }
    await assert.rejects(manager.steerQueued(sessionId,data),{status:409});
    run.stopping=true;
    await assert.rejects(manager.steerQueued(sessionId,data),{status:409});
    assert.equal(calls.length,nativeAttached?0:2);
  }
});

test('new drafts get independent identities even with a previous failure and another draft still preparing',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'isolated-drafts-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const store=require('../core/run-store').createRunStore({dir});
  const old=store.begin({requestedId:'viewed-session',conversationId:'viewed-session'},{messageId:'old-message'});
  store.update(old.id,{state:'failed'});
  const {registry}=setup();
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  const manager=createSessionManager({registry,runStore:store,history:{touch(){}},ensureNode:()=>gate});
  t.after(()=>manager.shutdown());
  const one=manager.start({prompt:'one',cwd:dir});
  const two=manager.start({prompt:'two',cwd:dir});
  const ids=manager.preparing().map(item=>item.conversationId);
  const active=manager.running({sessionIds:true});
  assert.equal(manager.running().length,2);
  release();
  const opened=await Promise.all([one,two]);
  await settle();
  assert.equal(new Set([...ids,'viewed-session']).size,3);
  assert.deepEqual(active,[]);
  assert.deepEqual(opened.map(item=>item.run.job.meta.conversationId),ids);
  assert.equal(manager.get('viewed-session'),null);
});

test('legacy shared conversation IDs cannot light up or cancel the wrong preparation after restart',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'stale-alias-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const {createRunStore}=require('../core/run-store');
  const store=createRunStore({dir});
  const old=store.begin({requestedId:'viewed-session',conversationId:'viewed-session'},{messageId:'old-message'});
  store.update(old.id,{state:'failed'});
  const other=store.begin({requestedId:'',conversationId:'viewed-session'},{messageId:'other-message'});
  store.update(other.id,{state:'completed',sessionId:'existing-thread'});
  let release;
  const {registry}=setup();
  const manager=createSessionManager({registry,runStore:createRunStore({dir}),history:{ownerOf:()=>null,messages:()=>({messages:[]}),touch(){}},
    ensureNode:()=>new Promise(r=>{release=r;})});
  t.after(()=>manager.shutdown());
  const pending=manager.start({sessionId:'existing-thread',prompt:'resume',cwd:dir});
  await settle();
  const active=manager.running({sessionIds:true});
  const stopped=manager.stop('viewed-session');
  release();
  const result=await Promise.allSettled([pending]);
  assert.deepEqual(active,[]);
  assert.equal(stopped,false);
  assert.equal(result[0].status,'fulfilled');
  assert.deepEqual(manager.running({sessionIds:true}),['existing-thread']);
  await settle();
  assert.deepEqual(manager.running({sessionIds:true}),[]);
});

test('only a confirmed scheduled Claude reply with visible content adds an autonomous unread notice',async t=>{
  const {manager,registry,opened}=setup();
  registry.register(fakeEngine('claude','assigned',opened));
  t.after(()=>manager.shutdown());
  const {sessionId}=await manager.start({engine:'claude',messageId:'regular-user',prompt:'question'});
  await settle();
  const {emit}=opened[0];
  const tick={autonomous:true,scheduled:true,finalText:'private update'};
  for (const extra of [{scheduled:false},{finalText:' '},{isError:true},{noResponse:true},{interrupted:true},{messageId:'stale-turn'}]) {
    emit('done',{...tick,...extra});
  }
  assert.equal(manager.recentReplies().length,1);
  emit('done',tick);
  assert.deepEqual(manager.recentReplies().map(r=>r.sessionId),[sessionId,sessionId]);
  assert.doesNotMatch(JSON.stringify(manager.recentReplies()),/private update/);
});

test('reply notices identify one successful live turn once without including its payload',async t=>{
  const {manager,opened}=setup();
  t.after(()=>manager.shutdown());
  const {sessionId}=await manager.start({messageId:'first-input',prompt:'private question',cwd:os.tmpdir()});
  assert.deepEqual(manager.recentReplies(),[]);
  await settle();
  const [first]=manager.recentReplies();
  assert.deepEqual(Object.keys(first).sort(),['ageMs','engine','id','sessionId']);
  assert.equal(first.sessionId,sessionId);
  assert.equal(first.engine,'assigned');
  assert.ok(first.ageMs>=0 && first.id);
  const {emit}=opened[0];
  emit('done',{messageId:'first-input'});
  emit('done',{messageId:'unknown'});
  for(const field of ['isError','error','interrupted','terminalInterrupted','terminalTakeover','continued','stopped','notStarted','notDelivered','noResponse','autonomous','delivery']) {
    emit('turn',{id:field});
    emit('done',{messageId:field,[field]:field==='delivery'?'unknown':true});
  }
  emit('turn',{id:'failure'});
  emit('error',{messageId:'failure',error:'private error'});
  emit('done',{messageId:'failure'});
  assert.deepEqual(manager.recentReplies().map(x=>x.id),[first.id]);
  emit('turn',{id:'real-next'});
  emit('done',{messageId:'real-next',finalText:'private answer'});
  const rows=manager.recentReplies();
  assert.equal(rows.length,2);assert.notEqual(rows[1].id,first.id);
  assert.doesNotMatch(JSON.stringify(rows),/private|real-next|first-input/);
  for(let i=0;i<80;i++){
    emit('turn',{id:'later-'+i});emit('done',{messageId:'later-'+i});
  }
  assert.equal(manager.recentReplies().length,64);
  t.mock.method(Date,'now',()=>rows[0].ageMs+new Date().getTime()+180000);
  assert.deepEqual(manager.recentReplies(),[]);
});
