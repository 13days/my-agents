const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const source = html.slice(html.indexOf('function captureChatPosition('), html.indexOf('const chatPageCache =')) + html.slice(html.indexOf('let stopChatHistoryFollow ='), html.indexOf('async function loadOlderChat('));
const user = text => ({ role: 'user', text }), answer = text => ({ role: 'assistant', text });
function setup(messages = [user('first'), answer('first reply')]) {
  // Queue rows contain a text span and may also contain a resend button.
  const element = () => ({
    childNodes: [], append(child) { this.childNodes.push(child); },
    set textContent(value) { this.childNodes = [value]; },
    get textContent() { return this.childNodes.map(child => child.textContent ?? child).join(''); },
  });
  const timers = [], calls = [], box = { style: {}, scrollHeight: 300, scrollTop: 12, clientHeight: 30, paints: 0, querySelectorAll: () => [], getBoundingClientRect: () => ({top:0}), firstElementChild: { replaceChildren() { box.paints++; } } };
  const summary = {}, list = { replaceChildren(...items) { this.items = items; } };
  const control = () => ({ hidden:false, disabled:false, focus(){}, click(){ this.onclick?.(); } });
  const buttons = Object.fromEntries(['[data-clear-pending]', '[data-queue-accept]', '[data-queue-cancel]', '[data-queue-status]'].map(k => [k, control()]));
  const title = {};
  buttons['[data-queue-confirm]'] = { hidden:true, querySelector: () => title };
  const queue = { dataset: {}, isConnected:true, querySelector: selector => selector === 'ul' ? list : selector === 'summary' ? summary : buttons[selector] };
  const view = { sessionId: 'original-thread', messages };
  let incoming = { messages: [...messages, user('CLI second'), answer('CLI reply')], messageCount: 4, revision: 'next' };
  const context = vm.createContext({ AbortController, updateChatMonitors() {}, installWindowControls() {}, splitFrame: null, lang: 'zh', chatView: view, state: { type: 'sessions' }, expandedWindow: null,
    getSelection: () => null, $: selector => selector === '#chat-native-queue' ? queue : box, document: { hidden: false, createElement: element },
    api: async (...args) => { calls.push(args); return typeof incoming === 'function' ? incoming() : incoming; },
    setTimeout: fn => { timers.push(fn); return timers.length; }, clearTimeout() {},
    rt: text => text, appendChatMessage: () => ({}), paintChatImages() {}, paintChatReasoning() {}, paintChatTool() {}, loadOlderChat() {},
  });
  vm.runInContext(source, context); context.startChatHistoryFollow(view);
  return { view, box, calls, context, queue, summary, list, buttons, title, next: async () => { assert.ok(timers.length); await timers.shift()(); }, incoming: value => { incoming = value; } };
}
test('an open web page follows later CLI turns without replacing the composer or changing the session', async () => {
  const s = setup(); await s.next();
  assert.equal(s.view.messages.at(-1).text, 'CLI reply'); assert.equal(s.view.sessionId, 'original-thread');
  assert.equal(s.box.scrollTop, 12); assert.equal(s.box.paints, 1);
  assert.equal(s.calls[0][0], 'GET'); assert.match(s.calls[0][1], /source=transcript/);
  s.incoming({ unchanged: true, revision: 'next' }); await s.next(); assert.equal(s.box.paints, 1);
});
test('leaving a conversation aborts its in-flight transcript read and cannot repaint later', async () => {
  const s = setup(); let respond;
  s.incoming(() => new Promise(resolve => { respond = resolve; }));
  const reading = s.next();
  const signal = s.calls[0][3].signal;
  assert.equal(signal.aborted, false);
  vm.runInContext('stopChatHistoryFollow()', s.context);
  assert.equal(signal.aborted, true);
  respond({ messages: [user('obsolete result')], revision: 'old-view' });
  await reading;
  assert.equal(s.box.paints, 0);
  assert.equal(s.view.messages[0].text, 'first');
});
test('starting another follow loop aborts the previous one', async () => {
  const s = setup(); await s.next();
  const first = s.calls[0][3].signal;
  s.context.startChatHistoryFollow(s.view);
  assert.equal(first.aborted, true);
});
test('native follow never overwrites a pending web turn or a response arriving during a read', async () => {
  const s = setup(); s.view.run = { turns: new Map([['web', { finished: false }]]) };
  await s.next(); assert.equal(s.calls.length, 0);
  s.view.run.turns.clear(); let respond; s.incoming(() => new Promise(resolve => { respond = resolve; }));
  const reading = s.next(); await Promise.resolve(); s.view.run.turns.set('new', { finished: false });
  respond({ messages: [user('old')] }); await reading; assert.equal(s.box.paints, 0);
});
test('transcript flush lag cannot erase a web answer, and read errors never resubmit input', async () => {
  const s = setup([user('web question'), answer('web final')]);
  s.view.historyPendingTurn = { user: user('web question'), answer: answer('web final') };
  s.incoming({ messages: [user('web question')], revision: 'lag' }); await s.next(); assert.equal(s.box.paints, 0);
  s.incoming(() => { throw new Error('read disconnected'); }); await s.next(); assert.equal(s.box.paints, 0);
  s.incoming({ messages: [user('web question'), answer('web final'), user('CLI next'), answer('next reply')], messageCount: 4, revision: 'flushed' });
  await s.next(); assert.equal(s.view.messages.at(-1).text, 'next reply'); assert.equal(s.view.historyPendingTurn, null);
  assert.ok(s.calls.every(call => call[0] === 'GET'));
});
test('follow preserves explicitly loaded older messages and retires on a view change', async () => {
  const s = setup([user('older'), answer('older reply'), user('first'), answer('first reply')]);
  s.incoming({ messages: [user('first'), answer('first reply'), user('CLI next')], messageCount: 5, revision: 'next' });
  await s.next(); assert.equal(s.view.messages[0].text, 'older'); assert.equal(s.view.messages.length, 5);
  s.context.chatView = {}; await s.next(); assert.equal(s.calls.length, 1);
});
test('a later native turn resumes following after a web request failed before delivery', async () => {
  const s = setup([user('not delivered'), answer('delivery failed')]);
  s.view.historyPendingTurn = { finished: true, user: { ...user('not delivered'), timestamp: '2026-11-16T00:00:00Z' }, answer: answer('delivery failed'), transcriptText: '' };
  s.incoming({ messages: [{ ...user('back in CLI'), timestamp: '2026-11-16T00:01:00Z' }, answer('CLI continues')], messageCount: 2 });
  await s.next(); assert.equal(s.view.messages.at(-1).text, 'CLI continues'); assert.equal(s.view.historyPendingTurn, null);
});

test('an attached Claude run follows the native timeline while unreceived panel inputs stay in the queue', async () => {
  const s = setup();
  const turns = new Map([
    ['accepted', { id: 'accepted', nativeConfirmed: true, user: { text: 'same' } }],
    ['waiting', { id: 'waiting', user: { text: 'same', images: [{}] } }],
  ]);
  s.view.run = { engine: 'claude', nativeAttached: true, activeId: 'accepted', replayed: true, turns };
  s.view.historyPendingTurn = turns.get('waiting');
  s.incoming({ messages: [{ ...user('same'), relayMessageId: 'accepted' }, answer('earlier'), user('done yet?'), answer('sheet updated')], revision: 'cli-turn' });
  await s.next();
  assert.deepEqual(Array.from(s.view.messages, m => m.text), ['same','earlier','done yet?','sheet updated']);
  assert.equal(s.view.run.terminalContinued, true);
  assert.match(s.summary.textContent, /1 条/);
  assert.match(s.list.items[0].textContent, /same.*1 张图片/);
  assert.equal(s.calls[0][0], 'GET');
  turns.get('waiting').nativeConfirmed = true;
  s.incoming({ messages: [...s.view.messages, { ...user('same'), relayMessageId: 'waiting' }], revision: 'delivered' });
  await s.next();
  assert.equal(s.queue.hidden, true);
  assert.equal(s.view.messages.at(-1).images.length, 1);
});

test('clearing an attached queue confirms inline, invalidates stale consent and never detaches on an unsupported API', async () => {
  const s = setup();
  const turn = id => ({ id, user:{text:id} });
  const run = s.view.run = { engine:'claude', jobId:'job-a', nativeAttached:true, replayed:true, turns:new Map([['waiting-a',turn('waiting-a')]]) };
  const paint = () => s.context.paintNativeQueue(s.view,run,s.view.messages);
  const clear = s.buttons['[data-clear-pending]'], panel = s.buttons['[data-queue-confirm]'];
  const accept = s.buttons['[data-queue-accept]'], cancel = s.buttons['[data-queue-cancel]'];
  paint(); clear.click(); assert.equal(panel.hidden,false); assert.match(s.title.textContent,/1 条/); cancel.click();
  assert.equal(panel.hidden,true); assert.equal(s.calls.length,0);
  clear.click(); const stale = accept.onclick;
  run.turns.set('waiting-b',turn('waiting-b')); paint();
  stale(); assert.equal(s.calls.length,0); assert.equal(panel.hidden,true);
  s.incoming(()=>{throw Object.assign(Error('接口不存在'),{status:404});});
  clear.click(); accept.click(); await new Promise(setImmediate);
  assert.deepEqual(Array.from(s.calls[0][2].ids),['waiting-a','waiting-b']); assert.equal(s.calls[0][2].jobId,'job-a');
  assert.match(s.buttons['[data-queue-status]'].textContent,/后台更新/);
  assert.equal(run.turns.size,2); assert.equal(s.calls.length,1);
});

test('changing language relabels the pending queue and keeps an open confirmation without sending', () => {
  const s = setup();
  const turn = { id: 'one', user: { text: '排队发送' } };
  const run = s.view.run = { jobId:'job', nativeAttached:true, replayed:true, turns:new Map([['one',turn]]) };
  s.context.rt = (zh,en,ja) => ({zh,en,ja})[s.context.lang];
  const paint = () => s.context.paintNativeQueue(s.view,run,s.view.messages);
  paint(); s.buttons['[data-clear-pending]'].click();
  for (const language of ['en','ja']) {
    s.context.lang = language; paint();
    assert.equal(s.buttons['[data-queue-confirm]'].hidden,false);
    assert.match(s.summary.textContent,language === 'en' ? /awaiting confirmation/ : /受信確認待ち/);
    assert.match(s.title.textContent,language === 'en' ? /Disconnect sync/ : /同期を切断/);
    assert.match(s.list.items[0].textContent,/排队发送/);
  }
  assert.equal(s.calls.length,0);
});

test('remote checkpoint fallback cannot roll a live transcript back, later changes still arrive', async () => {
  const s = setup();
  await s.next();
  s.incoming({checkpoint:true,revision:'checkpoint:old',messages:[user('older snapshot')]});
  await s.next();
  assert.equal(s.view.messages.at(-1).text,'CLI reply');
  assert.equal(s.view.followRevision,'next');
  assert.equal(s.view.partialHistory,true);
  s.incoming({revision:'fresh',messages:[user('first'),answer('latest reply')]});
  await s.next();
  assert.equal(s.view.messages.at(-1).text,'latest reply');
  assert.equal(s.view.partialHistory,false);
});

test('native history keeps task receipts by matching tool id without reverting a newer terminal result', async()=>{
  const task={key:'a',state:'completed',id:'worker'};
  const s=setup([user('q'),{...answer('first'),tools:[{id:'a',name:'Bash',task},{id:'b',name:'Bash',task:{state:'started'}}]}]);
  s.incoming({messages:[user('q'),{...answer('first\n\nlater'),tools:[
    {id:'a',name:'Bash'},{id:'b',name:'Bash',task:{state:'failed'}},{id:'c',name:'Bash'}
  ]}],revision:'later'});
  await s.next();
  const tools=s.view.messages.at(-1).tools;
  assert.equal(tools[0].task,task);
  assert.equal(tools[1].task.state,'failed');
  assert.equal(tools[2].task,undefined);
});

test('native refresh only fills absent timing for unambiguous, unchanged replies',async()=>{
  const previous = (id,text) => ({...answer(text),tools:[{id,name:'Read'}],timestamp:'2020-01-01',durationMs:70});
  const s=setup([user('q'),previous('a','one'),previous('b','two'),previous('c','three'),
    previous('d','four'),previous('d','four')]);
  const next = (id,text) => ({...answer(text),tools:[{id,name:'Read'}]});
  s.incoming({messages:[user('q'),next('a','one'),next('b','edited'),{...next('c','three'),durationMs:0,timestamp:'2020-02-01'},next('d','four')],revision:'new'});
  await s.next();
  const [,one,two,three,four]=s.view.messages;
  assert.equal(one.durationMs,70);
  assert.equal(one.timestamp,'2020-01-01');
  assert.equal(two.durationMs,undefined);
  assert.equal(three.durationMs,0);
  assert.equal(three.timestamp,'2020-02-01');
  assert.equal(four.durationMs,undefined);
});

test('compact transcript follow keeps its six-message window and discards stale reads after paging back',async()=>{
  const s=setup();
  s.view.historyBefore=50; s.view.truncated=true; s.view.followRevision='seen';
  let respond;
  s.incoming(()=>new Promise(resolve=>{respond=resolve;}));
  const reading=s.next(); await Promise.resolve();
  const q=new URL(s.calls[0][1],'http://test/').searchParams;
  assert.equal(q.get('limit'),'6');
  assert.equal(q.get('view'),'chat');
  assert.equal(q.get('since'),'seen');
  s.view.historyBefore=38;
  s.view.messages.unshift(...Array.from({length:12},(_,i)=>user('old '+i)));
  respond({messages:[user('changed')],revision:'late',messageCount:53});
  await reading;
  assert.equal(s.view.messages.length,14);
  assert.equal(s.view.followRevision,'seen');
  s.incoming({unchanged:true});
  await s.next();
  assert.equal(new URL(s.calls[1][1],'http://test/').searchParams.get('limit'),'14');
});
