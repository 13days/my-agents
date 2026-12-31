const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const source = html.slice(html.indexOf('function pendingChatTurn('), html.indexOf('async function sendChat('));

function fixture(accepted = true) {
  const button = { setAttribute(key,value){ this[key]=value; } }, observed = { dataset: {} }, turn = { id: 'message-two' }, calls = [], notices = [];
  const run = { metaSeen: true, jobId: 'job-web', abort: new AbortController(), finished: Promise.resolve(),
    turns: new Map([['message-one', { id: 'message-one', finished: true }], [turn.id, turn]]),
    markStopped() { this.stopped = true; } };
  const chatView = { sessionId: 'session-web', run };
  const ctx = vm.createContext({ chatView, state: { items: [] }, $: id => id === '#chat-observed' ? observed : button, rt: zh => zh, routeOf: () => null, ConversationState: require('../conversation-state'),
    api: async (...args) => { calls.push(args); return { stopped: accepted }; },
    toast: text => notices.push(text), updateChatSendState() {}, refreshSessionList() {} });
  vm.runInContext(html.slice(html.indexOf('const activitySources ='), html.indexOf('async function pollActivity(')) + source, ctx);
  return { ctx, chatView, run, calls, notices, button, observed };
}

test('an observer sees the current turn waiting, making progress, and ending independently of stop controls', () => {
  const { ctx, chatView, observed } = fixture();
  chatView.run = null;
  const row = { key: chatView.sessionId, running: true };
  ctx.state.items = [row];
  const label = () => { ctx.updateChatStopControl(chatView); return observed.hidden ? null : observed.textContent; };
  assert.equal(label(), '运行中');
  row.upstreamWait = { messageId: 'turn', httpStatus: 502 };
  assert.equal(label(), '等待模型响应 · HTTP 502');
  chatView.lastEndedMessageId = 'turn';
  assert.equal(label(), null);
  row.upstreamWait = { messageId: 'next' };
  assert.equal(label(), '等待模型响应');
  delete row.upstreamWait;
  assert.equal(label(), '运行中');
  row.running = false;
  ctx.routeOf = () => ({ running: false, lastStatus: 502 });
  assert.equal(label(), null);
  row.running = true;
  chatView.sessionId = 'another-session';
  assert.equal(label(), null);
});

test('the composer shows the appropriate action for a managed turn, a terminal attachment, and an observed request', () => {
  const { ctx, chatView, button, run } = fixture();
  assert.match(html, /class="chat-compose-footer">[^\n]*id="chat-stop"[^\n]*id="chat-send"/);
  const label = () => { ctx.updateChatStopControl(chatView); return button.hidden ? null : button['aria-label']; };
  assert.match(label(), /停止本次任务/);
  run.nativeAttached = true; assert.equal(label(), null);
  chatView.run = null; assert.equal(label(), null);
  ctx.routeOf = () => ({ running:true }); assert.equal(label(), null);
  ctx.routeOf = () => null;
  ctx.state.items = [{ key:'other', running:true, stopTarget:{jobId:'job',messageId:'m'} }];
  assert.equal(label(), null);
  ctx.state.items[0].key = chatView.sessionId;
  assert.match(label(), /停止本次任务/);
  chatView.lastEndedMessageId = 'm';
  assert.equal(label(), null);
});

test('startup and native terminal turns cannot be stopped even via a stale button or directory entry', async () => {
  for (const flags of [{metaSeen:false},{jobId:''},{nativeAttached:true},{taskState:{nativeAttached:true}}]) {
    const {ctx, chatView, button, run, calls} = fixture();
    Object.assign(run,flags);
    ctx.updateChatStopControl(chatView);
    assert.equal(button.hidden,true);
    await ctx.openChatStop(chatView);
    if (flags.nativeAttached || flags.taskState) {
      run.turns.clear();
      ctx.state.items = [{key:chatView.sessionId,running:true,stopTarget:{jobId:'stale',messageId:'old'}}];
      ctx.updateChatStopControl(chatView);
      assert.equal(button.hidden,true);
      await ctx.openChatStop(chatView);
    }
    assert.equal(calls.length,0);
  }
});

test('remote stop pins both ids, coalesces taps and never retries against a newer turn', async () => {
  for (const accepted of [true,false]) {
    const {ctx, chatView, calls, button}=fixture(accepted);
    chatView.run=null;
    const row={key:chatView.sessionId,running:true,stopTarget:{jobId:'job',messageId:'turn'}};
    ctx.state.items=[row];
    await Promise.all([ctx.openChatStop(chatView),ctx.openChatStop(chatView)]);
    assert.equal(calls.length,1);
    assert.deepEqual({...calls[0][2]},{jobId:'job',messageId:'turn',nativeAttached:false});
    assert.equal(button.hidden,accepted);
    row.stopTarget={jobId:'next',messageId:'later'};
    ctx.updateChatStopControl(chatView);
    assert.equal(button.hidden,false);
    delete row.stopTarget;
    await ctx.openChatStop(chatView);
    assert.equal(calls.length,1);
  }
});

test('click sends the active message id once and reports a stop only on acknowledgement', async () => {
  for (const accepted of [true, false]) {
    const { ctx, chatView, run, calls, notices } = fixture(accepted);
    await Promise.all([ctx.openChatStop(chatView), ctx.openChatStop(chatView)]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][1], 'chat/session-web/stop');
    assert.equal(calls[0][2].messageId, 'message-two');
    assert.equal(calls[0][2].jobId, run.jobId);
    assert.equal(calls[0][2].nativeAttached, false);
    assert.equal(!!run.stopped, accepted);
    assert.equal(notices.length, accepted ? 0 : 1);
  }
});

test('activity follows the executor across requests, short outages and stale directory refreshes', () => {
  const { ctx, chatView, observed } = fixture();
  chatView.run = null;
  const id = chatView.sessionId;
  const sample = (running, requests = []) => [{ id:'panel', running:[], requests }, { id:'node', running, requests:[] }];
  ctx.applyActivity(sample([id], [id]), 100);
  ctx.applyActivity(sample([id]), 200);
  assert.equal(ctx.sessionActive(['previous', id], 'node', false, 201), true);
  ctx.applyActivity([{ id:'panel', running:[], requests:[] }, { id:'node', unavailable:true }], 500);
  assert.equal(ctx.sessionActive([id], 'node', false, 8000), true);
  assert.equal(ctx.sessionActive([id], 'node', true, 12300), false);
  assert.equal(ctx.sessionActive([id], 'legacy', true, 12300), true);
  ctx.state.items = [{ key:id, machineId:'node', running:true, stopTarget:{jobId:'old',messageId:'old'} }];
  ctx.applyActivity(sample([id]));
  ctx.updateChatStopControl(chatView);
  assert.equal(observed.hidden, false);
  ctx.applyActivity(sample([]));
  ctx.updateChatStopControl(chatView);
  assert.equal(observed.hidden, true);
  assert.equal(ctx.sessionActive([id], 'node', true), false);
});

test('an aborted page cache cannot keep a pinned merged conversation green', () => {
  const { ctx, run } = fixture();
  ctx.chatPageCache = new Map([['old', { view:{run} }]]);
  vm.runInContext(html.slice(html.indexOf('function paintSessionActivity('), html.indexOf('function paintRoutes(')), ctx);
  const row = { dataset:{sid:'new', stages:'old new', machine:'mac', running:'true'}, classList:{toggle(name, value){ if (name === 'session-running') row.green=value; else row[name]=value; }} };
  ctx.applyActivity([{ id:'mac', running:[], requests:[] }]);
  ctx.paintSessionActivity(row);
  assert.equal(row.green, true);
  run.abort.abort();
  ctx.paintSessionActivity(row);
  assert.equal(row.green, false);
  ctx.applyActivity([{ id:'mac', running:['old'], requests:[] }]);
  ctx.paintSessionActivity(row);
  assert.equal(row.green, true);
});

test('cluster activity deduplicates controller and executor, with separate proxy signals and offline nodes', async () => {
  const server = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
  const ctx = vm.createContext({
    publicSchedules: require('../engines/claude/schedules').publicSchedules,
    machineId: () => 'hub', runningSessionIds: () => ['a'], executionRuntime:{activity:()=>[]},
    manager:{current:()=>null,recentReplies:()=>[{sessionId:'a',engine:'codex',id:'notice-local',ageMs:120}],preparing:()=>[{requestedId:'resume',conversationId:'unrelated'},{requestedId:'',conversationId:'draft'}]},
    accountRouter:{sessions:()=>({items:[{id:'c',running:true}]})},
    codexProxy:{sessions:()=>[{id:'d',running:true}]},
    subscriptionProxy:{sessions:()=>[{id:'e',running:false}]},
    codexBridge:{sessions:()=>[{sessionId:'c',running:true}]},
    clusterConfig:{members:[{id:'hub'},{id:'remote'},{id:'down'},{id:'vote',witness:true}]},
    clusterNetwork:{peer:()=>true,call:async id=>{
      if (id==='down') throw Error('timeout');
      return {running:['a','b'],requests:[],backgroundOnly:['b','offline',null],preparing:['remote-resume'],replies:[{sessionId:'b',engine:'claude',id:'notice-remote',ageMs:28}]};
    }},
  });
  vm.runInContext(server.slice(server.indexOf('function localActivity()'), server.indexOf('let sessionTitleRevision')), ctx);
  const result = await ctx.clusterActivity();
  const sanitized = ctx.activityHandles({running:['b'],backgroundWork:[{sessionId:'b',ids:['cron-c1','cron-c2'],
    schedules:[{id:'cron-c1',schedule:'*/5 * * * *',recurring:true,prompt:'private',nextFireAt:1234567.5},
      {id:'cron-c2',schedule:'private',recurring:false},{id:'cron-foreign',recurring:true}]}]});
  assert.deepEqual(JSON.parse(JSON.stringify(sanitized.backgroundWork[0].schedules)),[
    {id:'cron-c1',schedule:'*/5 * * * *',recurring:true,nextFireAt:1234567},{id:'cron-c2',recurring:false}]);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), {running:['a','b'],sources:[
    {id:'hub',running:['a'],requests:['c','d'],preparing:['resume'],replies:[{sessionId:'a',engine:'codex',id:'notice-local',ageMs:120}],executors:[]},
    {id:'remote',running:['a','b'],requests:[],backgroundOnly:['b'],preparing:['remote-resume'],replies:[{sessionId:'b',engine:'claude',id:'notice-remote',ageMs:28}]},
    {id:'down',unavailable:true},
  ]});
});
