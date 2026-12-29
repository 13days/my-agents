const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
function setup(){
 const nodes={toolbar:{replaceChildren(...children){this.children=children;}},render:{childNodes:[],replaceChildren(...children){this.childNodes=children;}},box:{style:{},scrollTop:120,scrollHeight:600,clientHeight:100,querySelectorAll:()=>[],getBoundingClientRect:()=>({top:0}),updateScrollControls(){}},title:{firstChild:{textContent:'Conversation'}},path:{textContent:'/project'}};
 const context={stopChatHistoryFollow(){context.followStops++;},followStops:0,installWindowControls(){},state:{type:'sessions',items:[]},chatView:{sessionId:'a',messages:[]},chatScrollObserver:null,ResizeObserver:class{observe(){} disconnect(){}},chatChrome(){},updateChatStopControl(){},refreshOpenChat(){context.refreshes++;},startChatHistoryFollow(){context.follows++;},follows:0,refreshes:0,$:id=>({'#chat-toolbar':nodes.toolbar,'#render':nodes.render,'#chat-messages':nodes.box,'#title':nodes.title,'#fpath':nodes.path}[id])};
 context.sessionActions={matches:()=>false};
 context.superagent={mount(){}}; // Restoring a plain chat with the recommendation dock hidden.
 context.ConversationState=require('../conversation-state');
 vm.createContext(context);vm.runInContext(html.slice(html.indexOf('function listedConversation('),html.indexOf('function renderList(')),context);vm.runInContext(html.slice(html.indexOf('function captureChatPosition('),html.indexOf('let chatView =')),context);return {context,nodes,run:code=>vm.runInContext(code,context)};
}
test('switching conversations dismisses actions bound to the prior conversation', () => {
 const {context,run}=setup();
 let open=true;
 context.sessionActions={matches:selector=>selector===':popover-open'&&open,hidePopover:()=>{open=false;}};
 run('mountChatToolbar()');
 assert.equal(open,false);
});
test('restoring a cached conversation reuses live input nodes and refreshes without waiting',()=>{
 const {context,nodes,run}=setup();const input={value:'unsent draft',selectionStart:4,onclick(){return 'still bound';}};nodes.render.childNodes=[input];run('rememberChatPage()');nodes.render.childNodes=[];context.chatView={sessionId:'b'};nodes.box.scrollTop=0;
 assert.equal(run("restoreChatPage('a')"),true);assert.equal(context.chatView.sessionId,'a');assert.equal(nodes.render.childNodes[0],input);assert.equal(input.value,'unsent draft');assert.equal(input.onclick(),'still bound');assert.equal(nodes.box.scrollTop,120);assert.equal(context.refreshes,1);assert.equal(context.follows,1);assert.equal(context.chatView.needsReconcile,false);
});
test('caching a long transcript keeps block heights and batches layout reads before writes', () => {
 const {context,nodes,run}=setup(), events=[];
 context.getComputedStyle=()=>({paddingTop:'12px',paddingBottom:'12px',borderTopWidth:'1px',borderBottomWidth:'1px'});
 const rows=[25000.5,30000,0].map((height,i)=>({
  getBoundingClientRect(){events.push('read'+i);return {height};},
  style:{set containIntrinsicBlockSize(value){events.push('write'+i+':'+value);}},
 }));
 nodes.box.querySelectorAll=selector=>selector==='.chat-transcript > .chat-message'?rows:[];
 run('rememberChatPage()');
 assert.deepEqual(events,['read0','read1','read2','write0:auto 24974.5px','write1:auto 29974px']);
 assert.equal(context.followStops,1,'switching views stops the previous transcript poll');
});
function longTranscript() {
  const {context, nodes} = setup();
  const box = nodes.box, rows = [];
  let scroll = 8200;
  const total = list => list.reduce((sum, row) => sum + row.height, 0);
  function message(messageKey, height = 150, text = messageKey) {
    return {
      dataset: {messageKey}, style: {},
      querySelector: () => ({timing: {role: 'assistant', text}}),
      get height() { return parseFloat(this.style.containIntrinsicBlockSize?.split(' ')[1]) || height; },
      getBoundingClientRect() {
        const top = total(rows.slice(0, rows.indexOf(this))) - scroll;
        return {top, bottom: top + this.height, height: this.height};
      },
    };
  }
  rows.push(message('repeat', 200), message('repeat', 12000), message('end', 100));
  context.getComputedStyle = () => ({paddingTop:'0', paddingBottom:'0', borderTopWidth:'0', borderBottomWidth:'0'});
  box.querySelectorAll = selector => selector === '.chat-transcript > .chat-message' ? rows : [];
  Object.defineProperties(box, {
    scrollHeight: {get: () => total(rows)},
    scrollTop: {
      get: () => scroll,
      set: value => { scroll = Math.max(0, Math.min(value, box.scrollHeight - box.clientHeight)); },
    },
  });
  return {context, box, rows, message};
}
test('a transcript redraw restores measured heights before scrolling deep into a repeated reply', () => {
  const {context, box, rows, message} = longTranscript();
  const snapshot = context.captureChatPosition(box);
  for (let pass = 0; pass < 2; pass++) {
    rows.splice(0, rows.length, message('other'), message('repeat'), message('repeat'), message('end'), message('new'));
    box.scrollTop = 0;
    context.restoreChatPosition(box, snapshot);
    assert.equal(rows[2].getBoundingClientRect().top, -8000);
    assert.equal(rows[2].height, 12000);
    assert.equal(rows[1].height, 200);
    assert.equal(box.followingTail, false);
  }
});
test('loading older messages keeps the visible node even when earlier text repeats', () => {
  const {context, box, rows, message} = longTranscript();
  const visible = rows[1];
  context.getComputedStyle = () => assert.fail('prepending leaves measured nodes intact');
  const snapshot = context.captureChatPosition(box, 'prepend');
  rows.unshift(message('repeat', 700));
  context.restoreChatPosition(box, snapshot);
  assert.equal(visible.getBoundingClientRect().top, -8000);
});
test('native IDs can replace web IDs without stealing an exact match with the same text', () => {
  const {context, box, rows, message} = longTranscript();
  rows[0] = message('web', 200, 'repeat');
  const snapshot = context.captureChatPosition(box);
  rows.splice(0, rows.length, message('native', 150, 'repeat'), message('repeat'), message('end'));
  box.scrollTop = 0;
  context.restoreChatPosition(box, snapshot);
  assert.equal(rows[0].height, 200);
  assert.equal(rows[1].getBoundingClientRect().top, -8000);
});
test('the first scroll up enables browser anchoring before offscreen messages resize', () => {
  const {context, box} = longTranscript();
  context.settleChatScroll(box, true);
  assert.equal(box.style.overflowAnchor, 'none');
  box.scrollTop -= 8;
  assert.equal(context.chatFollowsTail(box), false);
  assert.equal(box.style.overflowAnchor, '');
});
test('conversation cache is bounded and does not restore a missing or evicted view',()=>{
 const {context,run}=setup();for(let i=0;i<10;i++){context.chatView={sessionId:'session-'+i};run('rememberChatPage()');}assert.equal(run('chatPageCache.size'),8);assert.equal(run("restoreChatPage('session-0')"),false);assert.equal(run("restoreChatPage('session-9')"),true);
});
function startingChat() {
  const {context,run} = setup();
  const row = { key:'a', name:'First question', engine:'codex', last:1 };
  const view = context.chatView;
  const visits = [], routes = [];
  Object.assign(context, {
    sessionListRevision:0, sessionVisitHistory:{updateId:(...ids)=>visits.push(ids)},
    renderList(){}, writeRoute:mode=>routes.push(mode),
  });
  Object.assign(view, {engine:'codex', optimisticItem:row, run:{
    abort:new AbortController(), turns:new Map([['first',{finished:false}]]), metaSeen:false,
    finished:Promise.resolve(),
  }});
  context.state.items = [row];
  context.state.current = 'a';
  return {context, run, view, row, visits, routes};
}
test('an unacknowledged first POST survives navigation and releases its stream once the hidden chat has a real ID', async () => {
  const {context:c,run,view,row,visits,routes} = startingChat();
  view.draftId = view.sessionId;
  const status = {dataset:{}}, select = c.$, requests = [];
  let reply;
  Object.assign(c, {
    $:id => id === '#chat-status' ? status : select(id),
    AbortController, TextDecoder, setInterval, clearInterval, setTimeout,
    rt:zh=>zh, engineLabel:id=>id, can:()=>false, localStorage:{getItem:()=>null},
    updateChatSendState(){}, refreshRoutes(){}, friendlyError:e=>e,
    fetch:(url, options) => new Promise(resolve => {
      requests.push([url,options.method,JSON.parse(options.body)]);
      reply = () => resolve(new Response(new ReadableStream({ start(controller) {
        controller.enqueue(new TextEncoder().encode('event: meta\ndata: {"jobId":"job","sessionId":"real","engine":"codex"}\n\n'));
        options.signal.addEventListener('abort', () => controller.error(options.signal.reason));
      }})));
    }),
  });
  run(html.slice(html.indexOf('function effortKey('),html.indexOf('function chatEffortChoice(')) +
    html.slice(html.indexOf('function pendingChatTurn('),html.indexOf('function upstreamWaitLabel(')) +
    html.slice(html.indexOf('async function streamChat('),html.indexOf('function updateChatContent(')));
  const turn = {id:'first',phase:'waiting',startedAt:Date.now(),finish(){this.finished=true;}};
  const completed = c.streamChat(view,{turn,prompt:'First question',model:'',effort:'xhigh'});
  const pending = view.run;
  run('rememberChatPage()');
  c.chatView = {sessionId:'other'};
  c.state.current = 'other';
  c.state.items = [{key:'other'}];
  c.retainStartingChats(c.state.items);
  assert.equal(c.state.items[0],row);
  assert.equal(row.running,true);
  assert.equal(pending.abort.signal.aborted,false);
  reply();
  await pending.ready;
  await completed;
  assert.equal(pending.abort.signal.aborted,true);
  assert.equal(c.state.current,'other');
  assert.equal(requests.length,1);
  assert.deepEqual(requests[0].slice(0,2),['/api/chat','POST']);
  assert.equal(requests[0][2].draftId,'a');
  assert.equal(requests[0][2].effort,'xhigh');
  assert.equal('sessionId' in requests[0][2],false);
  assert.equal(view.draftId,undefined);
  assert.deepEqual(routes,[]);
  assert.deepEqual(visits,[['a','real']]);
  assert.equal(run("sessionIdAliases.get('a')"),'real');
  assert.equal(row.key,'real');
  assert.equal(run("restoreChatPage('a')"),false);
  assert.equal(run("restoreChatPage('real')"),true);
  assert.equal(c.chatView,view);
  assert.equal(c.refreshes,1);
  const confirmed = [{key:'real'}];
  c.retainStartingChats(confirmed);
  assert.equal(confirmed.length,1);
  assert.equal(view.optimisticItem,null);
});
test('a directory result arriving before confirmation is merged without replacing another tab', () => {
  const {context:c,run,view,routes} = startingChat();
  const published = {key:'real',name:'Saved name'};
  c.state.items.push(published);
  run("rememberChatPage(); sessionNavigation={items:state.items,current:'a'}");
  c.state = {type:'guide',current:'a',items:[]};
  c.adoptChatSessionId(view,{sessionId:'real',engine:'codex'});
  assert.deepEqual(run('sessionNavigation.items'),[published]);
  assert.equal(run('sessionNavigation.current'),'real');
  assert.equal(c.state.current,'a');
  assert.deepEqual(c.state.items,[]);
  assert.deepEqual(routes,[]);
});
test('returning early preserves the pending chat across unrelated cache evictions and replaces its URL', () => {
  const {context:c,run,view,routes} = startingChat();
  run('rememberChatPage()');
  for(let i=0;i<10;i++){c.chatView={sessionId:'other-'+i};run('rememberChatPage()');}
  assert.equal(run('chatPageCache.size'),8);
  assert.equal(run("restoreChatPage('a')"),true);
  view.run.metaSeen=true;
  c.adoptChatSessionId(view,{sessionId:'real',engine:'codex'});
  assert.equal(c.state.current,'real');
  assert.deepEqual(routes,['replace']);
  run('rememberChatPage()');
  assert.equal(view.run.abort.signal.aborted,true);
});
function setupRefresh(api){
 const box={style:{},scrollTop:20,scrollHeight:200,clientHeight:100,querySelectorAll:()=>[],getBoundingClientRect:()=>({top:0})};
 const send={disabled:true};
 const prompt={value:'draft',selectionStart:2,selectionEnd:2,setSelectionRange(){}};
 const context={updateChatMonitors(){},expandedWindow:null,state:{type:'sessions'},chatView:{sessionId:'a',messages:[],lastReplayJobId:'same-job'},document:{querySelector:()=>null},api,renderChat(){context.renders++;},renders:0,streamChat(v,options){context.streams.push({v,options});v.run={};},streams:[],rt:zh=>zh,$:id=>({'#chat-messages':box,'#chat-prompt':prompt,'#chat-send':send,'#chat-model':{value:'codex'},'#chat-status':{textContent:''}}[id])};
 vm.createContext(context);
 vm.runInContext(html.slice(html.indexOf('function chatHistoryCaughtUp('),html.indexOf('function startChatHistoryFollow(')),context);
 vm.runInContext(html.slice(html.indexOf('function syncChatDraftButtons('),html.indexOf('function updateChatSendState('))+html.slice(html.indexOf('function captureChatPosition('), html.indexOf('const chatPageCache ='))+'const openChatRefreshes = new WeakSet();\n'+html.slice(html.indexOf('async function refreshOpenChat()'),html.indexOf('async function refreshRoutes()')),context);
 return context;
}
test('returning to a just-finished first turn ignores a stale transcript until it includes the answer', async () => {
  const user = {role:'user',text:'first'}, answer = {role:'assistant',text:'answer'};
  const history = {messages:[],revision:'old'};
  const c = setupRefresh(async()=>history);
  Object.assign(c.chatView,{messages:[user,answer],historyPendingTurn:{user,answer,finished:true},needsReconcile:true});
  await c.refreshOpenChat();
  history.messages = [user];
  await c.refreshOpenChat();
  assert.equal(c.renders,0);
  assert.deepEqual(c.chatView.messages,[user,answer]);
  history.messages = [user,answer];
  await c.refreshOpenChat();
  assert.equal(c.renders,1);
  assert.equal(c.chatView.historyPendingTurn,null);
});
test('returning to the same running job reconnects once without submitting a prompt',async()=>{
 const c=setupRefresh(async()=>({messages:[],liveReplay:true,jobId:'same-job'}));
 await c.refreshOpenChat();await c.refreshOpenChat();
 assert.equal(c.streams.length,1);assert.equal(c.streams[0].options.reconnect,true);
 assert.equal(c.renders,0);
 c.streams[0].options.paintHistory();assert.equal(c.renders,1);
 assert.equal(c.$('#chat-send').disabled,false,'the restored draft is ready to send');
});
test('a pending refresh in another conversation does not block the current conversation',async()=>{
 let resolveA;const c=setupRefresh(url=>url);c.api=(_method,url)=>url.includes('/a/')?new Promise(resolve=>{resolveA=resolve;}):Promise.resolve({messages:[],liveReplay:true,jobId:'b-job'});
 const pending=c.refreshOpenChat();c.chatView={sessionId:'b',messages:[]};await c.refreshOpenChat();
 assert.equal(c.streams.length,1);assert.equal(c.streams[0].v.sessionId,'b');
 resolveA({messages:[],liveReplay:true,jobId:'same-job'});await pending;assert.equal(c.streams.length,1);
});

test('cached detached output is repainted even when native history has the same messages',async()=>{
 const c=setupRefresh(async()=>({messages:[],revision:'same'}));
 c.chatView.needsReconcile=true;
 await c.refreshOpenChat();assert.equal(c.renders,1);assert.equal(c.chatView.needsReconcile,false);
 await c.refreshOpenChat();assert.equal(c.renders,1);
});
test('restoring during stream cancellation restarts following and reconnects after cleanup',async()=>{
 const {context,run}=setup();let finish;const finished=new Promise(resolve=>finish=resolve);
 context.chatView.run={finished};run('rememberChatPage()');run("restoreChatPage('a')");
 assert.equal(context.follows,1);assert.equal(context.refreshes,0);
 context.chatView.run=null;finish();await Promise.resolve();assert.equal(context.refreshes,1);
});

test('late layout changes preserve tail intent until the reader scrolls up, even by less than a line', () => {
  const {nodes, run} = setup();
  const box = nodes.box;
  let top = 500;
  Object.defineProperty(box, 'scrollTop', {
    get: () => top,
    set(value) { top = Math.max(0, Math.min(value, box.scrollHeight - box.clientHeight)); },
  });
  const settle = () => run("settleChatScroll($('#chat-messages'))");
  settle();
  box.scrollHeight += 800;
  settle();
  assert.equal(top, 1300);
  assert.equal(box.style.overflowAnchor, 'none', 'browser anchoring does not fight tail-follow');
  top -= 12;
  box.scrollHeight += 400;
  settle();
  assert.equal(top, 1288);
  assert.equal(box.style.overflowAnchor, '', 'reading older messages retains normal anchoring');
  assert.equal(run("captureChatPosition($('#chat-messages')).follow"), false);
  top = 1700;
  settle();
  box.clientHeight -= 50;
  settle();
  assert.equal(top, 1750);
});

test('replay keeps each question with its reply when a later interrupt runs ahead of a queued prompt', () => {
  const root={}, box={firstElementChild:root}, order=[], scrolled=[];
  const turn=id=>{
    const userNode={parentElement:{parentElement:root,before(...nodes){order.push(...nodes);}}};
    return {id,user:{text:'same'},answer:{},userNode,article:{},box};
  };
  const first=turn('first'),queued=turn('queued'),interrupt=turn('interrupt');
  first.finished=true;
  const turns=[first,queued,interrupt], v={messages:turns.flatMap(t=>[t.user,t.answer])};
  const run={turns:new Map(turns.map(t=>[t.id,t]))};
  const c=vm.createContext({chatFollowsTail:()=>false,settleChatScroll:(_,follow)=>scrolled.push(follow)});
  vm.runInContext(html.slice(html.indexOf('function orderStartedTurn('),html.indexOf('function pendingChatTurn(')),c);
  c.orderStartedTurn(v,run,interrupt);
  interrupt.nativeConfirmed=true;
  c.orderStartedTurn(v,run,queued);
  assert.deepEqual(v.messages,[first,interrupt,queued].flatMap(t=>[t.user,t.answer]));
  assert.equal(v.messages.at(-2),queued.user);
  assert.deepEqual(order,[interrupt.userNode.parentElement,interrupt.article]);
  assert.deepEqual(scrolled,[false]);
});

test('cached refresh stays compact and cannot replace a page loaded while it was pending',async()=>{
  let respond,url;
  const c=setupRefresh(async(method,path)=>{url=path;return new Promise(r=>{respond=r;});});
  const v=c.chatView;
  v.historyBefore=100;v.messages=[{role:'user',text:'last'}];v.revision='one';
  const reading=c.refreshOpenChat();
  const q=new URL(url,'http://test/').searchParams;
  assert.equal(q.get('limit'),'6');
  assert.equal(q.get('view'),'chat');
  v.historyBefore=99;v.messages.unshift({role:'user',text:'older'});
  respond({messages:[{role:'user',text:'new'}],revision:'two',historyBefore:101});
  await reading;
  assert.equal(c.renders,0);
  assert.equal(v.revision,'one');
  assert.equal(v.messages[0].text,'older');
});
