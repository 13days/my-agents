const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const html = readFileSync(require.resolve('../index.html'), 'utf8');
const slice = (start, end) => html.slice(html.indexOf(start), html.indexOf(end));
const source = slice('function ui(', '// ---------- engine registry') +
  slice('function friendlyError(', 'function viewDescription(') + slice('async function api(', 'function toast(') +
  slice('function pendingChatTurn(', 'function upstreamWaitLabel(') + slice('async function sendChat(', 'function updateChatContent(') +
  slice('function chatHistoryCaughtUp(', 'function startChatHistoryFollow(') + slice('async function refreshOpenChat()', 'async function refreshRoutes()');
const meta = { jobId:'job-first', sessionId:'session-real', machineId:'worker' };
const mid = 'message-original';
const accepted = (overrides = {}) => Response.json({ ...meta, messageId:mid, delivery:'accepted', ...overrides });
const failed = (delivery, status = 503, error = '节点连接已断开') => Response.json({ error, delivery }, { status });
const frame = (event, data, seq, job = meta.jobId) => (seq ? `id: ${job}:${seq}\n` : '') + `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
function reply(job = meta, id = mid, prefix = '') {
  return new Response(frame('meta',job) + prefix + frame('input',{id},3,job.jobId) + frame('turn',{id},4,job.jobId) +
    frame('text',{messageId:id,text:'answer'},5,job.jobId) + frame('done',{messageId:id},6,job.jobId) + frame('end',{},7,job.jobId) + frame('replay_end',{}));
}

// Run the actual send, JSON error and stream loops. All requests and delays stay in this VM.
function browser(respond, { draft = false, lang = 'zh' } = {}) {
  const requests = [], turns = [], status = {dataset:{}}, prompt = {value:'question'};
  const v = { messages:[], engine:'claude', machineId:'worker', sessionId:draft ? '' : meta.sessionId,
    autoDraft:{sync(){}, rekey(){}, take:() => () => { prompt.value = 'restored'; }} };
  const noop = () => {};
  const ctx = vm.createContext({
    chatView:v, state:{type:'sessions',current:v.sessionId}, lang, URLSearchParams, AbortController, AbortSignal, TextDecoder, TypeError,
    ConversationState:require('../conversation-state'), isResourceType:()=>false, pendingApiReads:new Map(), openChatRefreshes:new WeakSet(),
    setInterval:noop, clearInterval:noop, setTimeout:fn=>setImmediate(fn), clearTimeout:clearImmediate,
    $: selector => ({'#chat-messages':{},'#chat-status':status,'#chat-detail':{},'#chat-prompt':prompt}[selector]),
    can:()=>false, chatModelMode:()=> 'terminal', chatModelChoice:()=>'', supportsLiveInput:()=>true, chatPageCache:new Map(),
    saveChatModel:noop, renderChat:noop, registerChatInSidebar(){v.sessionId ||= 'draft-local';},
    adoptChatSessionId(view,payload){ view.sessionId = payload.sessionId; }, localStorage:{getItem:()=>null}, effortKey:()=>'',
    refreshRoutes:noop, observeLiveTask:noop, updateChatSendState:noop, paintChatAttachments:noop, syncChatDraftButtons:noop, resetChatModelPicker:noop,
    refreshChatModelState:noop, paintChatModel:noop, orderStartedTurn:noop, refreshSessionList:noop, restoreChatPosition:noop,
    createChatTurn(view,text,images,id = mid) {
      const turn = { id, user:{text}, answer:{text:'',tools:[]}, label:{}, get phase(){return ctx.rt(...this.phaseCopy);}, phaseCopy:['waiting'],
        article:{querySelector:()=>null,classList:{add:noop},remove:noop}, node:{}, paint:noop,
        appendFollowUp(text){ this.answer.text += "\n\n"+text; },
        finish(reason){ if (!this.finished) { this.finished = true; this.reason = reason; } } };
      turns.push(turn); v.historyPendingTurn = turn; return turn;
    },
    async fetch(path, options) {
      const url = new URL(path,'http://fixture.test');
      const request = {path:url.pathname, query:Object.fromEntries(url.searchParams), ...options, body:options.body && JSON.parse(options.body)};
      requests.push(request);
      if (requests.length > 12) return failed('not_sent',403,'unexpected request');
      return respond(request,requests.length);
    },
  });
  vm.runInContext(source,ctx);
  return {ctx,v,requests,turns,status,prompt, writes:()=>requests.filter(r=>r.method==='POST')};
}

for (const draft of [true,false]) test(`lost ${draft ? 'launch' : 'resume'} receipt checks the exact message, then reads only that generation`, async () => {
  const b = browser((req,n) => {
    if (n === 1) return draft ? failed('unknown') : new Response('');
    if (n === 2) return Response.json({delivery:'unknown'});
    if (n === 3) return accepted();
    return reply(meta,mid,frame('input',{id:'old'},1) + frame('done',{messageId:'old'},2));
  },{draft});
  await b.ctx.sendChat();
  assert.equal(b.writes().length,1);
  assert.equal(b.requests[1]?.path,'/api/chat/receipt');
  assert.equal(b.requests[1].query.messageId,b.writes()[0].body.messageId);
  assert.equal(b.requests[1].query.sessionId,draft ? undefined : meta.sessionId);
  assert.equal(b.requests[1].query.jobId,undefined);
  assert.equal(b.requests[1].query.machineId,meta.machineId);
  assert.equal(b.requests[3].path,`/api/chat/${meta.sessionId}/events`);
  assert.equal(b.requests[3].query.jobId,meta.jobId);
  assert.equal(b.requests[3].query.machineId,meta.machineId);
  assert.equal(b.v.sessionId,meta.sessionId);
  assert.equal(b.turns.length,1);
  assert.equal(b.turns[0].answer.text,'answer');
  assert.equal(b.turns[0].reason,'');
  assert.equal(b.prompt.value,'');
});

test('a lost acknowledgement recovers quietly without asking the user to verify or resend', async () => {
  let during;
  const b = browser((req,n)=>{
    if (n===1) return failed('unknown');
    if (n===2) { during=b.turns[0].label.textContent; return accepted(); }
    return reply();
  });
  await b.ctx.sendChat();
  assert.equal(b.writes().length,1);
  assert.equal(b.requests[1].path,'/api/chat/receipt');
  assert.doesNotMatch(during,/核对投递|重复发送/);
  assert.equal(b.turns[0].answer.text,'answer');
});

test('not_sent preserves explicit failure and restores an untouched draft without looking up a receipt', async () => {
  const b = browser(()=>failed('not_sent'));
  assert.equal((await b.ctx.responseError(failed('not_sent'))).delivery,'not_sent');
  await b.ctx.sendChat();
  assert.equal(b.requests.length,1);
  assert.equal(b.prompt.value,'restored');
  assert.match(b.turns[0].reason,/未投递|未发送/);
});

test('a rejected startup recovered from a lost POST restores the draft only on an exact not_sent receipt',async()=>{
  for(const followup of [false,true]) {
    const b=browser((req,n)=>n===1 ? failed('unknown') : accepted({delivery:'not_sent',...(n===2?{machineId:'wrong'}:{})}));
    const run=followup && following(b);
    await b.ctx.sendChat();if(run) await run.inputChain;
    assert.equal(b.requests.length,3); assert.equal(b.writes().length,1);
    assert.equal(b.prompt.value,'restored');assert.match(b.turns[0].reason,/未投递|未发送/);
  }
});

test('a late receipt after the short checks resumes the original stream, not a frozen warning',async()=>{
  const b=browser((req,n)=>n===1 ? failed('unknown') : n<=6 ? Response.json({delivery:'unknown'}) : n===7 ? accepted() : reply());
  await b.ctx.sendChat();
  assert.equal(b.requests.length,6);
  assert.doesNotMatch(b.status.textContent,/待核对|请勿重复发送/);
  assert.equal(b.turns[0].finished,undefined);
  await b.ctx.resumeChatReceipt(b.v,b.turns[0]);await b.v.run?.finished;
  assert.equal(b.turns[0].answer.text,'answer');assert.equal(b.writes().length,1);
  assert.equal(b.requests.at(-1).query.jobId,meta.jobId);assert.equal(b.prompt.value,'');
});

test('late not_sent restores an untouched draft but never overwrites a newer one',async()=>{
  for (const typed of ['', 'next question']) {
    const b=browser((req,n)=>n===1 ? failed('unknown') : n<=6 ? Response.json({delivery:'unknown'}) : accepted({delivery:'not_sent'}));
    b.v.autoDraft.take=()=>()=>{if(!b.prompt.value)b.prompt.value='restored';};
    await b.ctx.sendChat();b.prompt.value=typed;
    await b.ctx.resumeChatReceipt(b.v,b.turns[0]);
    assert.equal(b.prompt.value,typed||'restored');assert.equal(b.writes().length,1);
    assert.match(b.turns[0].reason,/未投递|未发送/);
  }
});

test('a late draft receipt adopts only its native ID and a stale lookup never starts a reader',async()=>{
  for (const stale of [false,true]) {
    let resolve;
    const b=browser((req,n)=>n===1?failed('unknown'):n<=6?Response.json({delivery:'unknown'}):n===7?new Promise(r=>{resolve=r;}):reply(),{draft:true});
    await b.ctx.sendChat();
    const read=b.ctx.resumeChatReceipt(b.v,b.turns[0]);
    if(stale) b.v.historyPendingTurn={id:'new-message'};
    resolve(accepted());await read;await b.v.run?.finished;
    assert.equal(b.writes().length,1);
    assert.equal(b.v.sessionId,stale?'draft-local':meta.sessionId);
    assert.equal(b.requests.filter(r=>r.path.endsWith('/events')).length,stale?0:1);
  }
});

test('an unsupported receipt lookup never loops or appends a reconnect notice to the transcript',async()=>{
  const b=browser((req,n)=>n===1?failed('unknown'):failed(undefined,404));
  await b.ctx.sendChat();
  assert.equal(b.requests.length,2);
  assert.match(b.status.textContent,/无法读取发送状态/);
  assert.equal(b.turns[0].answer.text,'');
  assert.equal(b.prompt.value,'');
});

test('a late refusal can settle an append even while the previous job is still open',async()=>{
  const b=browser((req,n)=>n===1?failed('unknown'):n<=6?Response.json({delivery:'unknown'}):accepted({delivery:'not_sent'}));
  const run=following(b);await b.ctx.sendChat();await run.inputChain;
  await b.ctx.resumeChatReceipt(b.v,b.turns[0]);
  assert.equal(b.prompt.value,'restored');assert.equal(b.writes().length,1);
  assert.equal(b.v.run,run);assert.equal(b.turns[0].finished,true);
});

for (const [lang,notice] of [['zh',/恢复连接/],['en',/reconnect/i],['ja',/再接続/]]) {
  test(`ambiguous write in ${lang}: another message, session or machine is not confirmation`,async()=>{
    const b = browser((req,n)=>{
      if (n === 1) throw new TypeError('Failed to fetch');
      return accepted([{messageId:'other'},{machineId:'other'},{sessionId:'other'}][n%3]);
    },{lang});
    await b.ctx.sendChat();
    assert.equal(b.writes().length,1);
    assert.ok(b.requests.length>1 && b.requests.length<12);
    assert.ok(b.requests.slice(1).every(req=>req.path==='/api/chat/receipt' && req.query.messageId===mid));
    assert.equal(b.prompt.value,'');
    assert.match(b.turns[0].label.textContent,notice);
    assert.doesNotMatch(b.turns[0].label.textContent,/503|重试|retry|再試行|核对|重复发送/i);
    assert.equal(b.turns[0].answer.text,'');
    assert.match(b.status.textContent,notice);
  });
}

test('after meta, transient SSE errors only resume GET with the original generation and contiguous cursor',async()=>{
  const b = browser((req,n)=>{
    if (n===1) return new Response(frame('meta',meta)+frame('input',{id:mid},1)+frame('text',{messageId:mid,text:'first'},2));
    if (n===2) return failed('not_sent');
    return new Response(frame('meta',meta)+frame('text',{messageId:mid,text:'first'},2)+frame('text',{messageId:mid,text:' next'},3)+frame('done',{messageId:mid},4)+frame('end',{},5));
  });
  await b.ctx.sendChat();
  assert.equal(b.writes().length,1);
  assert.equal(b.requests.length,3);
  for (const r of b.requests.slice(1)) {
    assert.equal(r.query.jobId,meta.jobId);
    assert.equal(r.headers['Last-Event-ID'],meta.jobId+':2');
  }
  assert.equal(b.turns[0].answer.text,'first next');
});

test('a restored GET retries even before meta; incomplete cached replay is discarded',async()=>{
  const b = browser((req,n)=>n===1 ? failed('unknown') : n===2 ? new Response(frame('meta',meta)+frame('input',{id:'partial'},1)) : reply());
  let painted = 0;
  await b.ctx.streamChat(b.v,{reconnect:true,jobId:meta.jobId,paintHistory:()=>{painted++;}});
  assert.equal(b.writes().length,0);
  assert.equal(painted,1);
  assert.deepEqual(b.turns.map(turn=>turn.id),[mid]);
  assert.ok(b.requests.every(r=>r.query.jobId===meta.jobId));
});

test('a different live task cannot replace the pinned stream on an older panel',async()=>{
  const b = browser((req,n)=>n===1 ? new Response(frame('meta',meta)+frame('input',{id:mid},1)) : reply({...meta,jobId:'other'},'other-message'));
  await b.ctx.sendChat();
  assert.equal(b.writes().length,1);
  assert.deepEqual(b.turns.map(turn=>turn.id),[mid]);
  assert.doesNotMatch(b.status.textContent,/完成/);
  assert.equal(b.prompt.value,'');
});

function following(b) {
  return b.v.run = {jobId:meta.jobId, model:'', turns:new Map(), ready:Promise.resolve(),inputChain:Promise.resolve(),
    metaSeen:true, abort:{abort:()=>{b.v.run=null;}}, finished:Promise.resolve()};
}
test('an unknown input is checked by its own message and old job, never retried as queue or inferred from a busy job',async()=>{
  const b = browser((req,n)=>n===1 ? failed('unknown',409,'暂不支持运行中插入消息') : accepted({jobId:'unrelated'}));
  const run = following(b); run.nativeAttached = true;
  await b.ctx.sendChat(); await run.inputChain;
  assert.equal(b.writes().length,1);
  assert.equal(b.requests[1].query.jobId,meta.jobId);
  assert.equal(b.requests[1].query.messageId,mid);
  assert.ok(b.requests.slice(1).every(req=>req.path==='/api/chat/receipt'));
  assert.match(b.turns[0].label.textContent,/恢复连接/);
  assert.equal(b.prompt.value,'');
});

test('input accepted by a replacement job follows that exact successor without another write',async()=>{
  const next = {...meta,jobId:'job-next',resumedFrom:meta.jobId};
  const b = browser((req,n)=>n===1 ? failed('unknown') : n===2 ? accepted(next) : reply(next));
  const run = following(b);
  await b.ctx.sendChat(); await run.inputChain; await b.v.run?.finished;
  assert.equal(b.writes().length,1);
  assert.equal(b.requests[2]?.query.jobId,next.jobId);
  assert.equal(b.turns[0].answer.text,'answer');
  assert.equal(b.prompt.value,'');
});

test('receipt checks exhausted: neither an identical prompt in history nor a live directory row replaces the notice',async()=>{
  const b = browser((req,n)=>n===1 ? failed(undefined) : Response.json({delivery:'unknown',messages:[],liveReplay:true,jobId:'unrelated'}));
  await b.ctx.sendChat();
  const count = b.requests.length;
  assert.equal(b.ctx.chatHistoryCaughtUp(b.v,[{role:'user',text:'question',messageId:'other'}]),false);
  await b.ctx.refreshOpenChat();
  assert.equal(b.requests.length,count);
  assert.match(b.status.textContent,/恢复连接/);
});

test('only explicit non-delivery can fall back from native insert to queue',async()=>{
  for (const delivery of ['not_sent',undefined]) {
    const b = browser((req,n)=>n===1 ? failed(delivery,409,'暂不支持运行中插入消息') : accepted());
    const run = following(b); run.nativeAttached = true;
    await b.ctx.sendChat(); await run.inputChain;
    assert.deepEqual(b.writes().map(r=>r.body.mode),delivery ? ['insert','queue'] : ['insert']);
    assert.ok(b.writes().every(r=>r.body.messageId===mid));
  }
});

test('an unrelated 202 receipt cannot move the current subscription, even with a matching session',async()=>{
  const b = browser((req,n)=>n===1 ? Response.json({messageId:'other',reconnected:true,jobId:'other-job'},{status:202}) : accepted());
  const run = following(b);
  await b.ctx.sendChat(); await run.inputChain;
  assert.equal(b.requests[1]?.path,'/api/chat/receipt');
  assert.equal(b.v.run,run);
  assert.equal(b.writes().length,1);
  assert.equal(b.turns[0].delivery,'accepted');
});

test('a live unknown ending without confirmation keeps its exact receipt target, never another POST',async()=>{
  const b=browser((req,n)=>n===1 ? new Response(frame('meta',meta)+frame('error',{messageId:mid,delivery:'unknown'},1)+frame('end',{state:'unknown'},2)) : n===2?accepted():reply());
  await b.ctx.sendChat();
  assert.ok(b.turns[0].receiptAfter);assert.equal(b.turns[0].answer.text,'');
  await b.ctx.resumeChatReceipt(b.v,b.turns[0]);await b.v.run?.finished;
  assert.equal(b.requests[1].query.jobId,meta.jobId);assert.equal(b.turns[0].answer.text,'answer');
  assert.equal(b.writes().length,1);
});

test('SSE unknown does not finalize a turn before its late acknowledgement and answer', async()=>{
  const b = browser(()=>reply(meta,mid,frame('error',{messageId:mid,delivery:'unknown',error:'节点连接已断开'},1)));
  await b.ctx.sendChat();
  assert.equal(b.turns[0].reason,'');
  assert.equal(b.turns[0].answer.text,'answer');
  assert.equal(b.writes().length,1);
});

test('SSE 404 after meta is not a completion or permission to look up another generation',async()=>{
  const b = browser((req,n)=>n===1 ? new Response(frame('meta',meta)) : failed('not_sent',404));
  await b.ctx.sendChat();
  assert.equal(b.requests.length,2);
  assert.match(b.status.textContent,/无法获取执行结果/);
  assert.equal(b.turns[0].finished,true);
  assert.equal(b.prompt.value,'');
});

test('a late 202 with only messageId recovers the original job after its observer disconnected',async()=>{
  let accept;
  const b = browser((req,n)=>n===1 ? new Promise(resolve=>{accept=()=>resolve(Response.json({messageId:mid},{status:202}));}) : reply());
  const run = following(b);
  await b.ctx.sendChat(); await new Promise(setImmediate);
  run.abort.abort(); accept(); await run.inputChain; await b.v.run?.finished;
  assert.equal(b.writes().length,1);
  assert.equal(b.requests[1]?.path,`/api/chat/${meta.sessionId}/events`);
  assert.equal(b.requests[1].query.jobId,meta.jobId);
  assert.equal(b.requests[1].query.machineId,meta.machineId);
  assert.equal(b.turns[0].answer.text,'answer');
});

test('the old stream ending during an unknown input cannot mark it done',async()=>{
  let end, reject;
  const b = browser((req,n)=>n===1 ? new Response(new ReadableStream({start(c){
    const push=s=>c.enqueue(new TextEncoder().encode(s));
    push(frame('meta',meta)); end=()=>{push(frame('end',{},1)); c.close();};
  }})) : n===2 ? new Promise(resolve=>{reject=()=>resolve(failed('unknown'));}) : Response.json({delivery:'unknown'}));
  const finished = b.ctx.streamChat(b.v,{reconnect:true,jobId:meta.jobId});
  const run = b.v.run; await run.ready;
  await b.ctx.sendChat(); await new Promise(setImmediate);
  end(); await finished; reject(); await run.inputChain;
  assert.equal(b.writes().length,1);
  assert.match(b.turns[0].label.textContent,/恢复连接/);
  assert.equal(b.turns[0].answer.text,'');
  assert.match(b.status.textContent,/恢复连接/);
  assert.equal(b.prompt.value,'');
});

test('unknown input: a matching SSE event before the HTTP error wins without even querying another job',async()=>{
  let push, reject, close;
  const b = browser((req,n)=>n===1 ? new Response(new ReadableStream({start(c){close=()=>c.close(); push=s=>c.enqueue(new TextEncoder().encode(s)); push(frame('meta',meta));}}))
    : new Promise(resolve=>{reject=()=>resolve(failed('unknown'));}));
  const finished = b.ctx.streamChat(b.v,{reconnect:true,jobId:meta.jobId});
  const run = b.v.run; await run.ready;
  await b.ctx.sendChat(); await new Promise(setImmediate);
  push(frame('input',{id:mid},1)+frame('turn',{id:mid},2)+frame('text',{messageId:mid,text:'late answer'},3)+frame('done',{messageId:mid},4));
  await new Promise(setImmediate); reject(); await run.inputChain;
  push(frame('end',{},5)); close(); await finished;
  assert.equal(b.requests.length,2);
  assert.equal(b.turns[0].reason,'');
  assert.equal(b.turns[0].answer.text,'late answer');
  assert.equal(b.prompt.value,'');
});

test('Claude reopen paints the finished reply and autonomous follow-up together without replaying input',async()=>{
  const m=meta;
  const frames = [
    ['meta',m],['input',{id:mid,prompt:'inspect'}],['turn',{id:mid}],
    ['tool',{id:'a',messageId:mid,name:'Bash'}],['tool_result',{messageId:mid,id:'a'}],
    ['text',{messageId:mid,text:'first'}],['done',{messageId:mid,durationMs:1000,timestamp:'2026-12-18T01:00:01Z'}],
    ['idle',{}],['tool',{id:'b',name:'Read'}],['tool_result',{id:'b'}],
    ['text',{text:'later'}],['done',{autonomous:true,finalText:'later',timestamp:'2026-12-18T01:00:10Z'}],
    ['idle',{}],['replay_end',{}],['end',{}],
  ];
  const b=browser(()=>new Response(frames.map(([type,data])=>frame(type,data)).join('')));
  await b.ctx.streamChat(b.v,{reconnect:true,jobId:m.jobId,paintHistory:()=>{}});
  assert.equal(b.writes().length,0);
  assert.equal(b.turns.length,1);
  assert.equal(b.turns[0].answer.text,'first\n\nlater');
  assert.deepEqual(Array.from(b.turns[0].answer.tools,t=>t.id),['a','b']);
});

test('Claude replay never assigns orphan output across user boundaries or failed follow-ups',()=>{
  const b=browser(()=>assert.fail('read only'));
  for (const boundary of ['input','turn','error','end','stopped']) {
    const packets=[{kind:'done',payload:{messageId:mid}},{kind:boundary,payload:{id:'other'}},
      {kind:'tool',payload:{id:'unowned'}},{kind:'done',payload:{autonomous:true,finalText:'extra'}}];
    b.ctx.associateClaudeFollowUps(packets);
    assert.ok(packets.every(p=>!p.followUpOwner));
  }
  const packets=[{kind:'done',payload:{messageId:mid}},{kind:'tool',payload:{id:'unowned'}},
    {kind:'done',payload:{autonomous:true,isError:true}}];
  b.ctx.associateClaudeFollowUps(packets);
  assert.ok(packets.every(p=>!p.followUpOwner));
});

test('Codex follow-up queues on the existing job once, even when its receipt is lost',async()=>{
  const b=browser((req,n)=>n===1 ? failed('unknown',503) : accepted());
  b.v.engine='codex';
  b.ctx.supportsLiveInput=()=>false;
  b.ctx.can=(engine,key,value)=>engine==='codex'&&key==='steer'&&value==='restart';
  const run=following(b);
  run.turns.set('active',{finished:false});
  await b.ctx.sendChat(); await run.inputChain;
  assert.equal(b.writes().length,1);
  assert.equal(b.writes()[0].body.mode,'queue');
  assert.equal(b.writes()[0].body.jobId,meta.jobId);
  assert.equal(b.requests[1].path,'/api/chat/receipt');
  assert.equal(b.requests[1].query.messageId,mid);
  assert.equal(b.turns[0].delivery,'accepted');
});

test('Codex checks terminal ownership after ready and respects explicit queue and queue-only engines',async()=>{
  for (const kind of ['native','taskNative','queue','other','idle']) {
    const b=browser(()=>Response.json({messageId:mid}));
    b.v.engine=kind==='other'?'deepseek':'codex';
    b.ctx.can=(engine,key,value)=>engine==='codex'&&key==='steer'&&value==='restart';
    b.ctx.supportsLiveInput=()=>false;
    const run=following(b);
    run.turns.set('active',{finished:kind==='idle'});
    let resolve;
    run.ready=new Promise(done=>{resolve=done;});
    await b.ctx.sendChat(kind==='queue'?'queue':'auto');
    if (kind==='native') run.nativeAttached=true;
    if (kind==='taskNative') run.taskState={nativeAttached:true};
    resolve(); await run.inputChain;
    assert.deepEqual(b.writes().map(req=>req.body.mode),['queue'],kind);
  }
});

test('a detached Codex tab never requests an implicit interrupt',async()=>{
  for (const kind of ['panel','terminal','unknown','unbound']) {
    const b=browser(()=>reply());
    b.v.engine='codex';
    b.ctx.chatModelMode=()=>kind==='unbound'?'panel':kind;
    b.ctx.chatEffortChoice=()=>'';
    b.ctx.can=(engine,key,value)=>engine==='codex'&&key==='steer'&&value==='restart';
    b.ctx.supportsLiveInput=()=>false;
    b.v.modelState={engine:'codex',sessionId:b.v.sessionId,jobId:kind==='unbound'?undefined:meta.jobId};
    await b.ctx.sendChat();
    assert.equal(b.writes().length,1);
    const body=b.writes()[0].body;
    assert.equal(body.joinRunning,true);
    assert.notEqual(body.mode,'steer',kind);
  }
});
