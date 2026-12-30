const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createRunStore } = require('../core/run-store');
const { createExecutionRuntime } = require('../node/execution-runtime');
const { createAgentPanel } = require('../remote/panel');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-receipts-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('an execution peer reports background-only work by native ID without bypassing pending input', t => {
  const runtime = createExecutionRuntime();
  t.after(() => runtime.shutdown());
  const entry = runtime.bind('controller', { on() {}, onClose() {}, notify() {} });
  const record = runtime.claim('controller','connection',{sessionId:'native',engine:'claude'});
  const session = { busy:true, stop() {} };
  entry.sessions.set(record.sid,session);
  assert.equal(runtime.activity()[0].backgroundOnly,undefined);
  session.backgroundOnly = true;
  assert.equal(runtime.activity()[0].backgroundOnly,true);
  assert.equal(runtime.activity()[0].sessionId,'native');
  runtime.emit('controller',record.sid,'session.accepted',{turnId:'next'});
  assert.equal(runtime.activity()[0].backgroundOnly,undefined);
  assert.deepEqual(runtime.running({sessionIds:true}),['native']);
  session.busy = false;
  assert.deepEqual(runtime.activity(),[]);
});

test('executor journals retain live claims and drop only unprotected closed or orphaned claims', t => {
  const dir = fixture(t), old = createRunStore({ dir });
  old.begin({ sid:'orphan', owner:'previous' }, { messageId:'previous:orphan' });
  old.begin({}, { messageId:'ordinary' });
  const runtime = createExecutionRuntime({ dir });
  t.after(() => runtime.shutdown());
  const record = runtime.claim('hub', 'sid', { sessionId:'draft', cwd:dir });
  const send = (name, data) => runtime.emit('hub', 'sid', 'session.' + name, data);
  const saved = () => createRunStore({ dir }).byMessage('hub:sid');
  const prune = protectedIds => runtime.prune({ maxRuns:0, maxBytes:0, protectedIds });
  assert.equal(prune().removed, 1);
  assert.deepEqual(runtime.activeWorktreePaths(), [dir]);
  send('ready', { id:'native' });
  assert.equal(saved().state, 'running');
  assert.equal(saved().sessionId, 'native');
  send('accepted', { turnId:'one' }); send('accepted', { turnId:'two' });
  send('event', { event:'error', data:{ error:'failed' }, state:{ currentId:'one' } });
  send('event', { event:'done', data:{ isError:true }, state:{ currentId:'one' } });
  assert.equal(saved().state, 'running');
  send('event', { event:'done', data:{ messageId:'two' } });
  send('idle', {});
  assert.equal(saved().state, 'completed');
  assert.equal(prune().removed, 0);
  send('accepted', { turnId:'three' });
  assert.equal(saved().state, 'running');
  send('closed', {});
  assert.equal(saved().state, 'unknown');
  assert.deepEqual(runtime.activeWorktreePaths(), []);
  for (const key of ['sid', 'native', saved().id]) {
    const protectedIds = new Set([key]);
    assert.equal(prune(protectedIds).removed, 0);
    assert.deepEqual([...protectedIds], [key]);
  }
  assert.equal(prune().removed, 1);
  assert.equal(record.journal, null);
  assert.equal(saved(), undefined);
  assert.equal(createRunStore({ dir }).byMessage('ordinary').state, 'preparing');
  runtime.claim('hub', 'failed', {});
  runtime.emit('hub', 'failed', 'session.failed', { error:'no launch' });
  runtime.emit('hub', 'failed', 'session.closed', {});
  assert.equal(createRunStore({ dir }).byMessage('hub:failed').state, 'failed');
  assert.equal(prune().removed, 1);
});

test('attach pages original envelopes, awaits fragmented sends and protects an in-progress closed replay', async t => {
  const dir = fixture(t), runtime = createExecutionRuntime({ dir, eventLimit:2 });
  t.after(() => runtime.shutdown());
  const record = runtime.claim('controller', 'sid', {});
  const original = [];
  function send(method, data) {
    runtime.emit('controller', 'sid', method, data);
    original.push({ method, data:{ ...data, sid:'sid', seq:original.length + 1 } });
  }
  send('session.ready', { id:'native' });
  for (let i = 0; i < 211; i++) send('session.event', { event:'text', data:{ text:`消息 ${i}` } });
  const read = record.journal.read;
  let pages = 0;
  record.journal.read = (after, limit) => { pages++; assert.ok(limit <= 128); return read(after, limit); };
  const replay = [];
  let unblock;
  const peer = { notify(method, data) {
    replay.push({ method, data });
    if (data.seq === 3 || method === 'session.closed') return new Promise(resolve => { unblock = resolve; });
  } };
  let done = false;
  const attached = runtime.attach('controller', 'sid', peer, 2).then(result => { done = true; return result; });
  assert.equal(replay.length, 1);
  send('session.closed', {});
  assert.equal(runtime.prune({ maxRuns:0 }).removed, 0);
  unblock();
  for (let i = 0; i < 10 && replay.at(-1)?.method !== 'session.closed'; i++) await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(replay, original.slice(2));
  assert.ok(pages >= 3);
  assert.equal(done, false);
  unblock();
  assert.equal((await attached).closed, true);
  assert.equal(runtime.prune({ maxRuns:0 }).removed, 1);
  await assert.rejects(runtime.attach('controller', 'sid', peer), /超出内存/);
});

function request(dir, runs, id, manager = {}) {
  let response;
  const panel = createAgentPanel({ dir, runs, manager, sendJSON(res, status, body) { assert.equal(status, 200); response = body; } });
  return async (operation, messageId) => {
    const url = new URL(`http://localhost/api/agent-jobs/${id}/${operation}`);
    if (messageId) url.searchParams.set('messageId', messageId);
    await panel.handle({ method: operation === 'stop' ? 'POST' : 'GET' }, { setHeader() {} }, url, url.pathname.slice(1).split('/'));
    return response;
  };
}

test('only a matching receipt withdraws a provisional error and finished flag from jobs.result', async t => {
  const dir = fixture(t), store = createRunStore({ dir });
  const { id } = store.begin({}, { messageId:'initial' }), j = store.journal(id);
  const get = request(dir, store, id);
  j.append('input', { id:'initial' });
  for (const messageId of ['follow', 'lost', 'direct']) j.append('error', { messageId, delivery:'unknown', error:'timeout' });
  assert.equal((await get('result', 'follow')).delivery, 'unknown');
  j.append('input', { id:'follow' });
  const running = await get('result', 'follow');
  assert.equal(running.finished, false);
  assert.equal(running.error, undefined);
  assert.equal(running.delivery, undefined);
  j.append('done', { messageId:'follow', finalText:'ok', replyArtifacts:['answer'] });
  j.append('done', { messageId:'direct', finalText:'direct reply' });
  const answer = await get('result', 'follow');
  assert.equal(answer.finished, true); assert.equal(answer.error, undefined);
  assert.equal(answer.text, 'ok'); assert.deepEqual(answer.artifacts, ['answer']);
  const restored = createRunStore({ dir }), after = request(dir, restored, id);
  const direct = await after('result', 'direct');
  assert.equal(direct.error, undefined); assert.equal(direct.text, 'direct reply');
  assert.ok(restored.hasMessage('direct'));
  assert.equal((await after('result', 'lost')).error, 'timeout');
  assert.equal((await after('result', 'lost')).delivery, 'unknown');
  j.append('turn', { id:'lost' });
  assert.equal((await get('result', 'lost')).finished, false);
  j.append('error', { messageId:'lost', error:'actual error' });
  j.append('done', { messageId:'lost', isError:true });
  assert.equal((await get('result', 'lost')).error, 'actual error');
  assert.equal(store.byId(id).delivery, undefined);
  assert.equal(j.read().filter(r => r.data.delivery === 'unknown').length, 3);
});

test('jobs.stop returns the asynchronous acknowledgement, not the promise', async t => {
  const dir = fixture(t), store = createRunStore({ dir });
  const { id } = store.begin({ sessionId:'native' }, { messageId:'initial' });
  const call = request(dir, store, id, { async stop(session, options) {
    assert.equal(session, 'native'); assert.equal(options.jobId, id); return false;
  } });
  assert.deepEqual(await call('stop'), { stopped:false, jobId:id });
});

const viewState = require('../conversation-state');
const {createConversations} = require('../core/conversations');
const {projectStandardEvent} = require('../core/standard-events');

for (const [name, partial, extra, state, status, expected] of [
  ['authoritative answer','progress',{finalText:'answer'},'completed','SUCCESS','answer'],
  ['done only','',{finalText:'only'},'completed','SUCCESS','only'],
  ['blank result','draft',{finalText:'  \n'},'completed','SUCCESS','draft'],
  ['non-string','draft',{finalText:{value:'no'}},'completed','SUCCESS','draft'],
  ['engine error','partial',{isError:true,finalText:'wrong'},'failed','ERROR','partial'],
  ['error string','partial',{error:'failed',finalText:'wrong'},'failed','ERROR','partial'],
  ['steer','partial',{interrupted:true,finalText:'wrong'},'cancelled','INTERRUPTED','partial'],
  ['native interrupt','partial',{terminalInterrupted:true,finalText:'wrong'},'cancelled','CANCELED','partial'],
  ['native takeover','partial',{terminalTakeover:true,finalText:'wrong'},'unknown','UNKNOWN','partial'],
  ['lost receipt','partial',{delivery:'unknown',finalText:'wrong'},'unknown','UNKNOWN','partial'],
]) test('turn result: '+name+' agrees across views, jobs, events, artifacts and restored checkpoints',async t=>{
  const dir=fixture(t), runs=createRunStore({dir}), store=createConversations({dir});
  const messageId='first-input', session='test-session', row=runs.begin({sessionId:session},{messageId});
  const view=viewState.create(), journal=runs.journal(row.id);
  store.put(session,{engine:'claude'});
  const send=(kind,data)=>{
    const payload={messageId,...data};
    store.record(session,kind,payload);
    journal.append(kind,payload);
    viewState.apply(view,kind,payload);
  };
  send('input',{id:messageId,prompt:'check'});
  send('turn',{id:messageId});
  if(partial) send('text',{text:partial});
  const data={messageId,replyArtifacts:['fixture'],...extra};
  send('done',data);
  const result=await request(dir,runs,row.id)('result',messageId);
  const event=projectStandardEvent({event:'done',seq:4,data},{runId:row.id});
  const saved=createConversations({dir}).get(session);
  assert.equal(saved.messages.at(-1).role,'assistant');
  assert.equal(saved.messages.at(-1).text,expected);
  assert.equal(saved.state,state==='completed'?'completed':'interrupted');
  assert.equal(view.text,expected);
  assert.equal(view.phase==='已完成',state==='completed');
  assert.equal(result.state,state);
  assert.equal(result.text,expected);
  assert.equal(result.turnStatus,status);
  assert.equal(event.status,status);
  assert.equal(event.response || partial,expected);
  assert.deepEqual(result.artifacts,state==='completed'?['fixture']:[]);
  assert.deepEqual(event.artifacts,result.artifacts);
});

test('turn result: interleaved messages preserve separate answers, caps and tool evidence on restart',async t=>{
  const dir=fixture(t), runs=createRunStore({dir}), store=createConversations({dir});
  const a='turn-001',b='turn-002',session='test-session',row=runs.begin({},{messageId:a});
  const journal=runs.journal(row.id);
  store.put(session,{engine:'claude'});
  const send=(messageId,event,data={})=>{
    const frame={messageId,...data};
    store.record(session,event,frame);
    journal.append(event,frame);
  };
  for(const id of [a,b]) send(id,'input',{id,prompt:'question'});
  send(a,'text',{text:'x'.repeat(270000)});
  for(let i=0;i<9;i++) send(b,'tool',{id:'t'+i,name:'Read',input:{private:true}});
  send(b,'tool_result',{id:'t8',output:'private'});
  send(a,'done',{finalText:'short'});
  const get=request(dir,runs,row.id);
  const first=await get('result',a);
  assert.equal(first.text,'short'); assert.equal(first.truncated,false);
  assert.equal(first.state,'running'); assert.equal(first.turnStatus,'SUCCESS');
  const text='start'+'z'.repeat(280000)+'end';
  send(b,'done',{finalText:text});
  const second=await get('result',b);
  assert.equal(second.text,text.slice(0,256*1024));assert.equal(second.truncated,true);
  const messages=createConversations({dir}).get(session).messages.filter(m=>m.role==='assistant');
  const one=messages.find(m=>m.id===a),two=messages.find(m=>m.id===b);
  assert.equal(one.text,'short');assert.ok(!one.truncated);
  assert.ok(two.truncated && two.text.length<=6000 && two.text.startsWith('start') && two.text.endsWith('end'));
  assert.equal(two.tools.length,8);assert.equal(two.tools.at(-1).state,'done');
  assert.ok(!JSON.stringify(two).includes('private'));
});

test('a lost delivery receipt remains unknown until the executor responds',()=>{
  const view=viewState.create(),data={messageId:'input',error:'timeout',delivery:'unknown'};
  viewState.apply(view,'error',data);
  assert.equal(view.phase,'结果待核对');
  assert.equal(projectStandardEvent({event:'error',data}).status,'UNKNOWN');
});
