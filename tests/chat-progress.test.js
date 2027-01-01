const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname,'..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

// Run the actual launch page against a local fixture. No login or model traffic.
async function launch(t) {
  const browser = await require('playwright').chromium.launch({executablePath:process.env.CHAT_WINDOW_CHROME});
  t.after(() => browser.close());
  const page = await browser.newPage({locale:'zh-CN',hasTouch:true,isMobile:true,viewport:{width:375,height:812}});
  page.setDefaultTimeout(5000);
  page.setDefaultNavigationTimeout(20000);
  const html = require(root+'/http/panel-themes').loadPanelThemes(path.join(root,'themes')).render(read('index.html'));
  const engines = ['codex','claude','deepseek'].map(id => ({id,label:id,capabilities:{accounts:true,images:true,
    ...(id==='codex' && {steer:'restart'})}}));
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const items = [{key:'saved-0',engine:'claude',cwd:'/work/design',machineId:'mac'}];
  await page.route('**/*', async route => {
    const url = new URL(route.request().url()).pathname;
    if (url === '/sessions') return route.fulfill({contentType:'text/html',body:html});
    if (url === '/api/engines') return route.fulfill({json:{engines,default:'claude'}});
    if (url === '/api/proxy/models') {
      return route.fulfill({json:{sharedDefault:'demo-model',preferredEffort:'medium',models:[{id:'demo-model'}]}});
    }
    if (url === '/api/workspaces') {
      return route.fulfill({json:{selfId:'mac',config:{projects:[]},machines:[{id:'mac',label:'Mac',online:true,defaultDirectory:'/work/design'}]}});
    }
    if(url==='/api/sessions') return route.fulfill({json:{items}});
    if (url.startsWith('/api/')) return route.fulfill({json:{items:[],routes:{},accounts:[]}});
    if (url.endsWith('.js') || url.endsWith('.css')) return route.fulfill({path:path.join(root,url)});
    return route.abort();
  });
  await page.goto('http://panel.test/sessions',{waitUntil:'domcontentloaded'});
  await page.evaluate(async()=>{await initialEngineLoad; applyTheme('dark'); startChatDraft();});
  await page.waitForFunction(()=>chatView.machineId==="mac");
  return {page,errors};
}

test('mobile: late receipt recovers the draft session and original answer with one POST', {skip:!process.env.CHAT_WINDOW_CHROME}, async t=>{
  const {page,errors}=await launch(t);
  await page.evaluate(()=>{
    const fetchOriginal=window.fetch, later=window.setTimeout;
    const meta={sessionId:'saved-0',machineId:'mac',jobId:'late-job',engine:'claude'};
    window.receipts=0;window.writes=0;window.reads=0;
    window.setTimeout=(fn,ms,...args)=>later(fn, [1000,2000,4000,8000].includes(ms)?5:ms,...args);
    window.fetch=async(path,options)=>{
      if(path==='/api/chat') {
        window.writes++;window.sentId=JSON.parse(options.body).messageId;
        return Response.json({delivery:'unknown'},{status:503});
      }
      if(path.startsWith('/api/chat/receipt?')) {
        if(new URL(path,location.href).searchParams.get('messageId')!==sentId) throw Error('wrong id');
        return Response.json(++window.receipts<=5 ? {delivery:'unknown'} : {...meta,delivery:'accepted',messageId:sentId});
      }
      if(path.startsWith('/api/chat/saved-0/events?')) {
        window.reads++;
        const events=[['meta',meta],['input',{id:sentId}],['turn',{id:sentId}],['text',{messageId:sentId,text:'recovered answer'}],['done',{messageId:sentId}],['end',{}]];
        return new Response(events.map(([name,data])=>`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join(''));
      }
      return fetchOriginal(path,options);
    };
  });
  await page.locator('#chat-prompt').fill('original draft');
  await page.locator('#chat-send').click();
  await page.waitForFunction(()=>chatView.historyPendingTurn?.receiptAfter && !chatView.run);
  assert.doesNotMatch(await page.locator('#chat-messages').innerText(),/待核对|重复发送/);
  await page.locator('#chat-prompt').fill('new draft');
  await page.evaluate(()=>{chatView.historyPendingTurn.receiptAfter=Date.now()-1;});
  await page.waitForFunction(()=>document.querySelector('#chat-messages').innerText.includes('recovered answer'));
  assert.deepEqual(await page.evaluate(()=>[writes,reads,receipts,chatView.sessionId]),[1,1,6,'saved-0']);
  assert.equal(await page.locator('#chat-prompt').inputValue(),'new draft');
  assert.deepEqual(errors,[]);
});

async function openLiveTurn(t,engine) {
  const {page,errors}=await launch(t);
  await page.evaluate(engine=>{
    chatView.engine=engine;chatView.sessionId='saved-0';chatView.messages=[];renderChat();
    const originalFetch=window.fetch;
    window.fetch=(path,...args)=>{
      if(path!=='/api/chat')return originalFetch(path,...args);
      return Promise.resolve(new Response(new ReadableStream({start(controller){
        window.pushData=(type,data)=>controller.enqueue(new TextEncoder().encode('event: '+type+'\ndata: '+JSON.stringify(data)+'\n\n'));
      }})));
    };
    const turn=createChatTurn(chatView,'测试',[],'first');
    streamChat(chatView,{turn,prompt:'测试',images:[],model:''});
  },engine);
  await page.waitForFunction(()=>window.pushData);
  const send = (kind, data) => page.evaluate(([kind,data])=>pushData(kind,{messageId:'first',...data}),[kind,data]);
  await send('meta',{jobId:'job',sessionId:'saved-0',engine,machineId:'mac'});
  await send('turn',{id:'first'});
  return {page,errors,send};
}

// A row with content-visibility:auto can have its final DOM before the
// browser lays it out. Check both without delaying the DOM assertion.
async function visibleText(page, selector) {
  const row = page.locator(selector);
  assert.ok((await row.textContent()).trim(), selector + ' must already have content');
  await row.waitFor({state:'visible'});
  // The native refresh can replace the row between a wait and a second read.
  const painted = await page.waitForFunction(s => {
    const text = document.querySelector(s)?.innerText;
    return text?.trim() ? text : false;
  }, selector);
  return painted.jsonValue();
}

function visibleAnswer(page) {
  return visibleText(page, '.assistant .chat-message-body');
}

test('mobile: 503 clears when the model resumes, before CLI text and without stopping', {skip:!process.env.CHAT_WINDOW_CHROME}, async t => {
  const {page,errors,send}=await openLiveTurn(t,'codex');
  const row=page.locator('.chat-activity'), status=page.locator('#chat-status');
  await send('warning',{kind:'upstream_retry',httpStatus:503,warning:'HTTP 503'});
  await send('status',{kind:'output_usage',responseId:'r',outputTokens:2});
  await send('status',{kind:'model_progress',messageId:'other',characters:99});
  assert.match(await status.textContent(),/HTTP 503/);
  await send('status',{kind:'model_progress',characters:0});
  assert.match(await status.textContent(),/模型已响应/);
  assert.equal(await page.locator('.chat-warning').count(),0);
  await send('warning',{kind:'connection_retry',warning:'Reconnecting... 1/5'});
  await send('status',{kind:'model_progress',characters:2});
  await send('status',{kind:'model_progress',characters:7});
  assert.equal(await page.locator('.chat-warning').count(),0);
  assert.match(await row.textContent(),/正在生成.*7 字符.*2 tokens/);
  assert.match(await status.textContent(),/正在生成.*7 字符/);
  assert.ok(await page.locator('#chat-stop').isVisible());
  assert.equal(await page.locator('.assistant .chat-message-body').textContent(),'');
  await send('text',{text:'完整答案'});
  assert.match(await row.textContent(),/正在输出.*4 字符/);
  await send('done',{});
  await send('status',{kind:'model_progress',characters:9});
  assert.equal(await row.count(),0);
  assert.equal(await visibleAnswer(page),'完整答案');
  assert.deepEqual(errors,[]);
});

test('mobile: replaying stale progress leaves the answer intact on manual stop', {skip:!process.env.CHAT_WINDOW_CHROME}, async t => {
  const {page,errors,send}=await openLiveTurn(t,'codex');
  const row=page.locator('.chat-activity');
  await send('warning',{kind:'upstream_retry',httpStatus:502,warning:'HTTP 502'});
  await send('status',{kind:'model_progress',characters:20,timestamp:new Date(Date.now()-15000).toISOString()});
  assert.match(await row.textContent(),/等待后续输出.*20 字符/);
  await send('status',{kind:'model_progress',characters:22});
  assert.match(await row.textContent(),/正在生成.*22 字符/);
  await send('text',{text:'已收到的正文'});
  await send('done',{interrupted:true,stopped:true});
  await send('stopped',{});
  const body=await visibleAnswer(page);
  assert.match(body,/已收到的正文[\s\S]*已停止/);
  assert.doesNotMatch(body,/补充消息|HTTP 502/);
  assert.deepEqual(errors,[]);
});

test('browser: live progress survives text and parallel tools', {skip:!process.env.CHAT_WINDOW_CHROME}, async t => {
  const {page,errors,send}=await openLiveTurn(t,'claude');
  await send('text',{text:'开始🙂'});
  const row = page.locator('.chat-activity');
  await page.locator('.assistant:not(.is-waiting) .chat-message-body').waitFor();
  assert.ok(await row.isVisible());
  assert.match(await row.innerText(),/3 字符/);
  await send('tool',{id:'a',name:'Read',input:{}});
  await send('tool',{id:'b',name:'Bash',input:{command:'private'}});
  assert.match(await row.getAttribute('title'),/Bash.*2/);
  assert.match(await row.innerText(),/正在执行工具/);
  assert.doesNotMatch(await row.innerText(),/private/);
  await send('permission',{id:'permit',tool:'Bash',input:{}});
  assert.match(await row.innerText(),/等待授权/);
  await send('permission_resolved',{id:'permit',behavior:'allow'});
  assert.match(await row.getAttribute('title'),/Bash/);
  await send('tool_result',{id:'b',output:'private'});
  assert.match(await row.getAttribute('title'),/Read/);
  await send('tool_result',{id:'a',isError:true});
  assert.match(await row.innerText(),/Read.*失败/);
  for(const [responseId,outputTokens] of [['a',12],['a',15],['b',3]]) await send('status',{kind:'output_usage',responseId,outputTokens});
  assert.match(await row.getAttribute('title'),/18 tokens/);
  await send('warning',{kind:'upstream_retry',httpStatus:503,warning:'retry'});
  assert.match(await row.innerText(),/等待模型响应/);
  for (const [id,description] of [['c','检查部署'],['d','运行测试'],['e','核对日志']]) {
    await send('tool',{id,name:'Bash',input:{description,command:'private',run_in_background:true}});
    await send('status',{kind:'background_task',id:'task-'+id,toolId:id,state:'running'});
    await send('tool_result',{id,taskReceipt:{backgroundTaskId:'task-'+id}});
  }
  const taskStatus=(id,state)=>send('status',{kind:'background_task',id:'task-'+id,state});
  await taskStatus('e','failed');
  assert.equal(await page.locator('.reply-commands:visible').count(),0);
  const command = '[data-tool-id=c] > summary';
  const running = /检查部署.*后台执行中/s;
  assert.match(await page.locator(command).textContent(),running);
  assert.match(await visibleText(page,command),running);
  await send('done',{finalText:'最终答复'});
  await row.waitFor({state:'detached'});
  assert.equal(await visibleAnswer(page),'最终答复');
  const summary = page.locator('.reply-commands > summary');
  assert.equal(await page.locator('.chat-message-body ~ .reply-commands ~ .ca-reply-actions').count(),1);
  assert.equal(await page.locator('.reply-tasks').count(),0);
  assert.match(await summary.innerText(),/后台命令.*2/);
  assert.match(await summary.innerText(),/2 执行中/);
  assert.match(await page.locator('[data-tool-id=e] summary').textContent(),/核对日志.*失败/);
  assert.doesNotMatch(await summary.innerText(),/private/);
  await taskStatus('d','completed');
  assert.match(await summary.innerText(),/1 执行中/);
  await summary.tap();
  await page.locator('.reply-commands details').first().waitFor();
  assert.match(await page.locator('.reply-commands').innerText(),/检查部署/);
  await taskStatus('c','completed');
  await summary.waitFor({state:'detached'});
  assert.match(await page.locator('[data-tool-id=c] summary').textContent(),/检查部署.*已完成/);
  await page.evaluate(()=>appendChatMessage(document.querySelector('#chat-messages').firstElementChild,'assistant','',
    {tools:[{id:'z',name:'Read',state:'interrupted'}]},'claude',true));
  const saved=page.locator('article.chat-message.assistant').last();
  await saved.scrollIntoViewIfNeeded();
  for (const theme of ['dark','light','paper']) {
    await page.evaluate(theme=>applyTheme(theme),theme);
    assert.ok(await saved.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  }
  assert.deepEqual(errors,[]);
  assert.match(await saved.innerText(),/Read.*未收到结果/);
  assert.match(await saved.innerText(),/未收到文字回复/);
  assert.equal(await saved.locator('.chat-message-body').innerText(),'');
});

test('Claude reopen never displays an intermediate reply and retains tasks on native refresh', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,errors}=await launch(t);
  await page.evaluate(async()=>{
    const meta={sessionId:'saved-0',jobId:'job',engine:'claude',machineId:'mac'};
    const original=window.fetch;
    window.fetch=(url,...args)=>{
      if(String(url).includes('/sessions/saved-0/messages')) {
        const native=String(url).includes('source=transcript');
        const history={...meta,liveReplay:!native,messages:[],revision:'base'};
        if(native && window.flushed) {
          history.revision='latest';
          history.messages=[{role:'user',text:'query'},{role:'assistant',text:'initial\n\nextra',tools:[
            {id:'a',name:'Bash',state:'done'},{id:'b',name:'Read',state:'done'}]}];
        }
        return Promise.resolve(Response.json(history));
      }
      if(String(url).includes('/chat/saved-0/events'))return Promise.resolve(new Response(new ReadableStream({start(c){
        window.pushData=(event,data)=>c.enqueue(new TextEncoder().encode('event: '+event+'\ndata: '+JSON.stringify(data)+'\n\n'));
        pushData('meta',meta);
        pushData('input',{id:'q',prompt:'query'});
        pushData('turn',{id:'q',timestamp:'2026-12-18T01:00:00Z'});
        pushData('tool',{messageId:'q',name:'Bash',id:'a',input:{description:'Check'}});
        pushData('status',{kind:'background_task',id:'work',toolId:'a',messageId:'q',state:'running'});
        pushData('tool_result',{id:'a',messageId:'q',taskReceipt:{backgroundTaskId:'work'}});
        pushData('text',{messageId:'q',text:'initial'});
        pushData('done',{messageId:'q',timestamp:'2026-12-18T01:00:01Z',claudeUsage:{model:'one',input:110,cached:10,output:50,estimateUsd:0.1}});
        pushData('idle',{});
      }})));
      return original(url,...args);
    };
    await openSessionChat(meta.sessionId,{fresh:true});
  });
  await page.waitForFunction(()=>window.pushData);
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  const reply=page.locator('.assistant .chat-message-body');
  assert.equal(await reply.count(),0);
  await page.evaluate(()=>{
    pushData('tool',{id:'b',name:'Read',input:{}});
    pushData('tool_result',{id:'b'});
    pushData('text',{text:'extra'});
    pushData('done',{autonomous:true,finalText:'extra',timestamp:'2026-12-18T01:01:10Z',claudeUsage:{model:'two',input:40,cached:5,output:10}});
    pushData('replay_end',{});
    window.flushed=true;
  });
  await reply.waitFor();
  assert.match(await visibleAnswer(page),/^initial\s+extra$/);
  await page.waitForFunction(()=>chatView.followRevision==='latest');
  // Following the native revision replaces the whole article after the first paint.
  assert.equal(await page.evaluate(()=>chatView.messages.at(-1).durationMs),70000);
  assert.match(await visibleText(page,'.assistant .turn-work > summary'),/工作了 1 分 10 秒/);
  const totals=await visibleText(page,'.assistant .ca-usage summary');
  assert.match(totals,/多个模型.*210 tokens/s);
  assert.doesNotMatch(totals,/API 估算/);
  assert.equal(await page.locator('.chat-tool').count(),2);
  assert.match(await visibleText(page,'.reply-commands > summary'),/执行中/);
  await page.evaluate(()=>pushData('status',{kind:'background_task',id:'work',toolId:'a',state:'completed'}));
  await page.locator('.reply-commands').waitFor({state:'detached'});
  await page.locator('.chat-tool-trace > summary').tap();
  assert.match(await visibleText(page,'[data-tool-id=a] summary'),/已完成/);
  assert.equal(await page.locator('.chat-tool').count(),2);
  assert.equal(await reply.count(),1);
  assert.deepEqual(errors,[]);
});

// Exercise the real mobile view against a numbered journal. GETs deliberately
// stall until the test releases the next batch, just like a slow reconnect.
async function openMobileJournal(t, events, engine='codex') {
  const {page,errors}=await launch(t);
  await page.evaluate(({events,engine})=>{
    Object.assign(chatView,{sessionId:'saved-0',engine,messages:[]});
    renderChat();
    const original=window.fetch;
    window.chatRequests=[];
    window.fetch=(url,options)=>{
      if (url!=='/api/chat' && !url.startsWith('/api/chat/saved-0/events')) return original(url,options);
      chatRequests.push([options.method,url,options.headers?.['Last-Event-ID']]);
      return Promise.resolve(new Response(new ReadableStream({start(c){
        options.signal.addEventListener('abort',()=>c.error(options.signal.reason),{once:true});
        window.pushData=(event,data,seq)=>c.enqueue(new TextEncoder().encode((seq?'id: job:'+seq+'\n':'')+'event: '+event+'\ndata: '+JSON.stringify(data)+'\n\n'));
        pushData('meta',{jobId:'job',sessionId:'saved-0',engine,machineId:'mac'});
        if (url==='/api/chat') {
          for (const entry of events) pushData(...entry);
          pushData('replay_end',{});
        }
      }})));
    };
    const {id,prompt}=events[0][1];
    const turn=createChatTurn(chatView,prompt,[],id);
    streamChat(chatView,{turn,prompt,images:[],model:''});
  },{events,engine});
  await page.waitForFunction(()=>chatView.run?.replayed);
  return {page,errors};
}

const firstTurn = [['input',{id:'first',prompt:'first'},1],['turn',{id:'first'},2]];
const nextInput = ['input',{id:'next',prompt:'next',mode:'queue'},4];
const eventsUrl='/api/chat/saved-0/events?jobId=job&machineId=mac';

test('mobile: a queued follow-up that joins an existing job waits for its own turn', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,errors}=await openMobileJournal(t,[nextInput]);
  assert.match(await page.locator('.chat-activity').textContent(),/已排队/);
  assert.match(await page.locator('#chat-status').textContent(),/已排队/);
  await page.evaluate(()=>{
    pushData('text',{messageId:'other',text:'prior'});
    pushData('done',{messageId:'other'});
    pushData('turn',{id:'next'});
    pushData('text',{messageId:'next',text:'new answer'});
    pushData('done',{messageId:'next'});
  });
  await page.locator('.chat-activity').waitFor({state:'detached'});
  assert.equal(await visibleAnswer(page),'new answer');
  assert.deepEqual(errors,[]);
});

test('mobile: switching away while queued resumes both replies at the original cursor without a fake completion', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,errors}=await openMobileJournal(t,[...firstTurn,['text',{messageId:'first',text:'before'},3],nextInput]);
  await page.evaluate(()=>{window.previous=chatView;openNewChat();});
  await page.waitForFunction(()=>!previous.run || previous.run.abort.signal.aborted);
  await page.evaluate(()=>openSessionChat('saved-0'));
  const replies=page.locator('.assistant');
  assert.doesNotMatch(await replies.last().locator('.chat-message-meta').textContent(),/耗时/);
  await page.waitForFunction(()=>chatRequests.length===2);
  assert.deepEqual(await page.evaluate(()=>chatRequests),[['POST','/api/chat',undefined],['GET',eventsUrl,'job:4']]);
  await page.evaluate(()=>{
    pushData('text',{messageId:'first',text:'before'},3);
    pushData('text',{messageId:'first',text:' after'},5);
    pushData('tool',{id:'a',name:'Read',messageId:'first'},6);
    pushData('replay_end',{});
  });
  await page.waitForFunction(()=>chatView.run?.lastSeq===6);
  await page.waitForFunction(()=>document.querySelector('.assistant .codex-step')?.textContent.includes('before after'));
  assert.equal(await replies.first().locator('.chat-message-body').textContent(),'');
  assert.match(await replies.first().locator('.chat-activity').getAttribute('title'),/Read/);
  assert.match(await replies.last().locator('.chat-activity').textContent(),/已排队/);
  await page.evaluate(()=>{
    pushData('tool_result',{id:'a',messageId:'first'},7);
    pushData('done',{messageId:'first'},8);
    pushData('turn',{id:'next'},9);
    pushData('text',{messageId:'next',text:'next answer'},10);
    pushData('done',{messageId:'next'},11);
  });
  await page.waitForFunction(()=>chatView.run?.lastSeq===11);
  assert.deepEqual(await page.locator('.assistant .chat-message-body').allTextContents(),['before after','next answer']);
  assert.equal(await page.locator('.chat-activity').count(),0);
  assert.deepEqual(errors,[]);
});

test('mobile: an open stream with no heartbeats recovers by GET without repeating the prompt', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,errors}=await openMobileJournal(t,firstTurn);
  await page.evaluate(()=>{const now=Date.now; Date.now=()=>now()+60000;});
  await page.waitForFunction(()=>chatRequests.length===2);
  assert.deepEqual(await page.evaluate(()=>chatRequests),[['POST','/api/chat',undefined],['GET',eventsUrl,'job:2']]);
  await page.evaluate(()=>{
    pushData('text',{messageId:'first',text:'later'},3);
    pushData('done',{messageId:'first'},4);
    pushData('replay_end',{});
  });
  await page.waitForFunction(()=>chatView.run?.lastSeq===4);
  assert.equal(await visibleAnswer(page),'later');
  assert.deepEqual(errors,[]);
});

test('mobile: a stop event distinguishes a cancelled queue entry from a started turn', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,errors,send}=await openLiveTurn(t,'codex');
  await send('text',{text:'partial'});
  await send('input',{id:'later',mode:'queue',prompt:'next'});
  await send('stopped',{});
  const answers=page.locator('.assistant .chat-message-body');
  assert.match(await answers.first().textContent(),/partial[\s\S]*已停止/);
  assert.match(await answers.last().textContent(),/取消排队.*未执行/);
  assert.deepEqual(errors,[]);
});

test('mobile: compaction shows only summary counts, then restores the reply and its own metrics', {skip:!process.env.CHAT_WINDOW_CHROME}, async t=>{
  const {page,errors,send}=await openLiveTurn(t,'claude');
  const row=page.locator('.chat-activity'), status=page.locator('#chat-status');
  const progress=(phase,characters)=>send('status',{kind:'model_progress',phase,characters});
  await send('warning',{kind:'upstream_retry',httpStatus:502,warning:'HTTP 502'});
  await progress('compacting',0);
  assert.match(await status.textContent(),/正在压缩对话/);
  await progress('compacting',35287);
  assert.match(await row.textContent(),/正在压缩对话.*35287 字符/);
  assert.match(await status.textContent(),/正在压缩对话.*35287 字符/);
  assert.equal(await page.locator('.assistant .chat-message-body').textContent(),'');
  await send('status',{kind:'model_progress',phase:'compacting',characters:35288,timestamp:new Date(Date.now()-15000).toISOString()});
  assert.match(await status.textContent(),/等待后续摘要.*35288 字符/);
  await progress('compacted',0);
  assert.match(await status.textContent(),/压缩完成/);
  await send('text',{text:'回答'});
  assert.match(await row.textContent(),/正在输出.*2 字符/);
  await send('done',{});
  assert.equal(await visibleAnswer(page),'回答');
  assert.deepEqual(errors,[]);
});

test('mobile: Codex task details show elapsed time and final output, without exposing commands in the folded row', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,errors,send}=await openLiveTurn(t,'codex');
  const start=Date.now()-6500;
  const task=(key,state,extra={})=>send('status',{kind:'codex_task',task:{key,id:key,kind:'background',state,startedAt:start,name:'private build command',...extra}});
  await task('one','running');await task('two','completed',{durationMs:2000});
  assert.equal(await page.locator('.codex-command:visible').count(),1);
  assert.equal(await page.locator('.reply-commands:visible').count(),0);
  await page.locator('.codex-command').first().tap();
  const group=page.locator('.reply-commands'),summary=group.locator(':scope > summary');
  assert.equal(await group.count(),1);
  assert.match(await visibleText(page,'.reply-commands > summary'),/1 执行中/);
  assert.equal(await page.locator('.reply-tasks').count(),0);
  assert.doesNotMatch(await summary.innerText(),/private/);
  for (const skin of ['paper','dark','light','glass']) {
    await page.evaluate(skin=>applyTheme(skin),skin);
    assert.ok(await group.evaluate(el=>el.clientWidth>=240),'the task list must use the available phone width on '+skin);
    assert.ok(await summary.evaluate(el=>el.clientHeight>=44 && el.clientHeight<96),'keep one touch target with readable counts');
    assert.equal(await summary.evaluate(el=>getComputedStyle(el).listStyleType),'none');
  }
  await page.setViewportSize({width:320,height:812});
  await page.evaluate(()=>applyFontScale(150));
  assert.ok(await summary.locator(':scope > span').evaluate(el=>el.offsetHeight<=Math.ceil(parseFloat(getComputedStyle(el).lineHeight))),'keep the command count with its label');
  assert.ok(await summary.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await send('tool',{id:'later',name:'exec',model:'demo-6.3-model',input:{}});
  const trace=page.locator('.chat-tool-trace > summary');
  assert.match(await page.locator('.codex-tool-count .chat-tool-model').textContent(),/demo-6.3-model/);
  await page.evaluate(()=>applyFontScale(100));
  assert.ok(await trace.evaluate(el=>el.clientHeight>=44));
  assert.equal(await group.evaluate(el=>el.open),true);
  assert.doesNotMatch(await summary.innerText(),/已完成/);
  assert.match(await page.locator('.chat-command-result > summary').innerText(),/已完成.*2s/);
  const first=group.locator('details').first();
  await first.waitFor();
  const clock=first.locator('time');
  assert.equal(await clock.getAttribute('data-start'),String(start));
  const elapsed=Number((await clock.innerText()).match(/^(\d+)s$/)?.[1]);
  assert.ok(elapsed>=6 && elapsed<=Math.floor((Date.now()-start)/1000),'show elapsed time from the recorded start');
  assert.equal(await first.evaluate(el=>el.open),true);
  await task('one','failed',{durationMs:8000,exitCode:2,detail:'<b>check failed</b>'});
  await group.waitFor({state:'detached'});
  const result=page.locator('.chat-command-result[data-state=error]');
  await result.locator('.chat-tool-output').waitFor();
  assert.match(await result.innerText(),/8s/);
  assert.match(await result.innerText(),/退出码 2/);
  assert.match(await result.innerText(),/check failed/);
  assert.equal(await result.locator('b').count(),0);
  await send('text',{text:'answer'});await send('done',{});
  await page.locator('.chat-activity').waitFor({state:'detached'});
  assert.deepEqual(errors,[]);
  assert.equal(await visibleAnswer(page),'answer');
  assert.equal(await page.locator('.codex-log .chat-command-result').count(),2);
  assert.deepEqual(errors,[]);
});

test('Codex transcript refresh keeps the exact live command through a change of tool representation', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page}=await launch(t);
  const result=await page.evaluate(()=>{
    const live={key:'codex:turn:shell:1',id:'shell:1',kind:'background',state:'running'};
    const tool={id:'cmd',name:'exec_command',task:{...live,key:'cmd',activityKey:live.key,name:'run tests'}};
    const old={...live,key:'codex:old:shell:1',state:'completed'};
    const [row]=mergeFollowedMessages([{subtasks:[live]}],[{tools:[tool],subtasks:[old]}]);
    const linked=row.tools[0].task===live;
    live.state='failed';
    return [linked,row.tools[0].task.name,row.tools[0].task.state,row.subtasks[0].state];
  });
  assert.deepEqual(result,[true,'run tests','failed','completed']);
});

test('Codex command history folds above the answer and never counts shells as agents', {skip:!process.env.CHAT_WINDOW_CHROME}, async t=>{
  const {page,errors}=await openLiveTurn(t,'codex');
  await page.evaluate(()=>{
    const subtasks=Array.from({length:28},(_,i)=>({
      key:'cmd'+i,id:'shell:'+(i+1),kind:'background',state:i<26?'completed':'failed',
      name:'export TMP_DIR=/private/folder SOME_KEY=hidden'.padEnd(187,'x')+'; node --test test-'+i,
      detail:'result '+i,durationMs:4500,exitCode:i<26?0:1
    }));
    const tools=[{id:'exec',name:'exec',state:'done',input:{}}];
    appendChatMessage(document.querySelector('#chat-messages').firstElementChild,'assistant','完成',{role:'assistant',tools,subtasks},'codex',true);
  });
  const article=page.locator('.chat-message.assistant').last();
  const commands=article.locator('.codex-log > .chat-command-result');
  assert.equal(await article.locator('.codex-work + .chat-message-body').count(),1);
  assert.doesNotMatch(await article.innerText(),/后台命令|工具调用/);
  await article.locator('.codex-work > summary').press('Enter');
  assert.equal(await article.locator('.reply-tasks,.reply-commands').count(),0);
  assert.equal(await commands.count(),28);
  assert.equal(await commands.locator('.chat-tool-input').count(),0);
  assert.equal(await article.locator('.chat-command-result[data-state=done]').count(),26);
  assert.equal(await article.locator('.chat-command-result[data-state=error]').count(),2);
  for(const text of await commands.locator('summary').allTextContents()){
    assert.match(text,/node --test.*(已完成|失败).*4s/);
    assert.doesNotMatch(text,/export|hidden|private/);
  }
  assert.match(await article.locator('.codex-tool-count').textContent(),/工具调用（1）/);
  const list=article.locator('.codex-log');
  assert.ok(await list.evaluate(e=>e.scrollHeight>e.clientHeight && e.scrollWidth<=e.clientWidth+1));
  await commands.last().locator('summary').tap();
  await commands.last().locator('.chat-tool-output').waitFor();
  assert.match(await commands.last().innerText(),/result 27/);
  assert.equal(await article.locator('.chat-tool[open]').count(),1);
  assert.deepEqual(errors,[]);
});

test('a command with only a shell ID gains its safe name in place when the result arrives', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,send,errors}=await openLiveTurn(t,'codex');
  const update=(state,name)=>send('status',{kind:'codex_task',task:{key:'cmd',id:'shell:42',kind:'background',state,name}});
  await update('running','');
  await page.locator('.codex-command').first().tap();
  const group=page.locator('.reply-commands');
  assert.equal(await group.evaluate(el=>el.open),true);
  const title=group.locator('details summary > span');
  assert.equal(await title.textContent(),'Shell #42');
  assert.equal(await group.locator('details').evaluate(el=>el.open),true);
  await update('completed','D=/private/folder; export MY_KEY="fake;secret"; /usr/bin/gh run watch 987 --token hidden');
  await group.waitFor({state:'detached'});
  const result=page.locator('.codex-log > .chat-command-result');
  const heading=result.locator('summary');
  assert.match(await heading.textContent(),/gh run watch.*已完成/);
  assert.equal(await result.evaluate(e=>e.open),true);
  assert.doesNotMatch(await heading.textContent(),/private|secret|987|token|hidden/);
  await heading.tap();
  await page.setViewportSize({width:320,height:812});
  await page.evaluate(()=>applyFontScale(150));
  assert.ok(await heading.evaluate(s=>s.clientWidth>=s.scrollWidth-1 && s.clientHeight>=44),'read the whole program and action on a narrow phone');
  assert.ok(await result.evaluate(g=>g.scrollWidth<=g.clientWidth+1));
  assert.deepEqual(errors,[]);
});

test('live agent and background states stay independent in either source and language', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,send,errors}=await openLiveTurn(t,'codex');
  const update=(kind,state)=>send('status',{kind:'codex_task',task:{key:kind,id:kind,kind,state,name:kind==='agent'?'检查文档':'private command',startedAt:Date.now()-3000}});
  await update('background','running');
  await send('tool',{id:'a',name:'exec',input:{}});
  await update('agent','running');
  await page.locator('.codex-command').first().tap();
  const agent=page.locator('.reply-tasks'), cmd=page.locator('.reply-commands');
  assert.match(await visibleText(page,'.reply-tasks > summary'),/子 Agent 1/);
  assert.match(await agent.innerText(),/检查文档/);
  assert.match(await visibleText(page,'.reply-commands > summary'),/后台命令.*1/);
  assert.ok(await cmd.locator(':scope > summary > span').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
  assert.equal(await page.locator('.codex-work > .reply-commands').count(),1);
  assert.equal(await page.locator('.chat-message-body ~ .reply-tasks').count(),1);
  await agent.locator('summary').first().tap();
  await update('background','failed');
  await cmd.waitFor({state:'detached'});
  const outcome=page.locator('.codex-log .chat-command-result');
  assert.equal(await outcome.getAttribute('data-state'),'error');
  assert.equal(await agent.getAttribute('data-state'),'running');
  assert.doesNotMatch(await agent.innerText(),/失败|private|后台命令/);
  await outcome.locator('summary').tap();
  await update('agent','completed');
  assert.equal(await agent.getAttribute('data-state'),'completed');
  assert.equal(await outcome.getAttribute('data-state'),'error');
  assert.ok(await agent.evaluate(e=>e.open));
  await page.evaluate(()=>{
    const turn=chatView.run.turns.get('first');
    ChatInsights.replyTasks(turn.node,turn.answer,chatView,(_,en)=>en);
  });
  assert.match(await agent.innerText(),/Subagents? 1/);
  assert.match(await outcome.innerText(),/Failed/);
  await page.evaluate(()=>{
    const turn=chatView.run.turns.get('first');
    document.documentElement.style.fontSize='24px';
    for(const group of turn.article.querySelectorAll('.reply-activity')) group.style.width='224px';
    ChatInsights.replyTasks(turn.node,turn.answer,chatView,(_zh,_en,ja)=>ja);
  });
  assert.match(await outcome.innerText(),/失敗/);
  for(const group of [outcome,agent]) assert.ok(await group.evaluate(e=>e.scrollWidth<=e.clientWidth+1),'narrow split with large text');
  assert.deepEqual(errors,[]);
});

test('mobile: only the confirmed output turn animates across queue, insertion and delayed completion', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,errors}=await openMobileJournal(t,[...firstTurn,
    ['tool',{id:'tool',messageId:'first',name:'Bash'},3],
    ['tool_result',{id:'tool',messageId:'first'},4],
    ['input',{id:'later',prompt:'queued',mode:'queue'},5],
    ['input',{id:'next',prompt:'more',mode:'insert'},6]],'claude');
  const replies=page.locator('.assistant'), dots=page.locator('.chat-activity-dots:visible');
  assert.equal(await dots.count(),1);
  await replies.first().locator('.turn-log .chat-tool').waitFor();
  assert.match(await replies.first().innerText(),/Bash.*思考中/s);
  assert.equal(await replies.first().locator('.chat-tool').getAttribute('data-state'),'done');
  assert.match(await replies.nth(1).innerText(),/已排队/);
  await page.evaluate(()=>pushData('turn',{id:'next',inserted:true},7));
  await page.waitForFunction(()=>chatView.run?.lastSeq===7);
  assert.equal(await dots.count(),1);
  assert.equal(await replies.nth(1).locator('.chat-activity-dots:visible').count(),1);
  assert.doesNotMatch(await replies.first().innerText(),/等待回复|正在思考/);
  assert.equal(await replies.first().locator('.chat-tool').count(),1);
  assert.equal(await page.evaluate(()=>chatView.run.turns.get('first').finished),false);
  await page.evaluate(()=>{
    pushData('done',{messageId:'first',continued:true},8);
    pushData('text',{messageId:'next',text:'combined answer'},9);
  });
  await page.waitForFunction(()=>chatView.run?.lastSeq===9);
  assert.equal(await dots.count(),1);
  await page.evaluate(()=>{
    pushData('done',{messageId:'next'},10);
    pushData('turn',{id:'later'},11);
  });
  await page.waitForFunction(()=>chatView.run?.lastSeq===11);
  assert.equal(await replies.last().locator('.chat-activity-dots:visible').count(),1);
  // The turn cursor covers the DOM update, not layout of content-visibility:auto rows.
  const combined='.chat-transcript > .assistant:nth-child(2 of .assistant) .chat-message-body';
  assert.match(await page.locator(combined).textContent(),/combined answer/);
  assert.match(await visibleText(page,combined),/combined answer/);
  await page.evaluate(()=>pushData('done',{messageId:'later'},12));
  await page.waitForFunction(()=>chatView.run?.lastSeq===12);
  assert.equal(await dots.count(),0);
  assert.deepEqual(errors,[]);
});

test('mobile: replaying consecutive insertions leaves one active reply and still delivers earlier errors', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,errors}=await openMobileJournal(t,[...firstTurn,
    ['input',{id:'two',prompt:'second',mode:'insert'},3],['turn',{id:'two',inserted:true},4],
    ['text',{messageId:'two',text:'partial answer'},5],
    ['input',{id:'three',prompt:'third',mode:'insert'},6],['turn',{id:'three',inserted:true},7]],'claude');
  const replies=page.locator('.assistant');
  assert.match(await replies.first().innerText(),/随补充消息一起回复/);
  assert.equal(await page.locator('.chat-activity-dots:visible').count(),1);
  await page.evaluate(()=>{
    pushData('error',{messageId:'first',error:'previous error'},8);
    pushData('done',{messageId:'two',continued:true},9);
    pushData('text',{messageId:'three',text:'answer'},10);
  });
  await page.waitForFunction(()=>chatView.run?.lastSeq===10);
  assert.match(await replies.first().innerText(),/previous error/);
  assert.match(await replies.nth(1).innerText(),/partial answer/);
  assert.equal(await replies.last().locator('.chat-activity-dots:visible').count(),1);
  assert.deepEqual(errors,[]);
});

test('Codex work: only active commands get a row, then one disclosure precedes the entire last message', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,send,errors}=await openLiveTurn(t,'codex');
  await page.evaluate(()=>applyTheme('orca'));
  const reply=page.locator('.chat-message.assistant'), work=reply.locator('.codex-work');
  const rows=reply.locator('.codex-command:visible'), heading=work.locator(':scope > summary');
  await send('text',{text:'检查第一项',codexPhase:'commentary'});
  await send('reasoning',{id:'r',text:'检查依据'});
  await send('tool',{id:'a',name:'shell',input:{command:"/bin/zsh -lc 'umask 077; export KEY=hidden; git diff -- secret'"}});
  await send('tool',{id:'b',name:'shell',input:{command:'/bin/bash -lc "node --test /private/path"'}});
  await rows.nth(1).waitFor();
  assert.equal(await rows.count(),2);
  // Assert both names immediately, then wait for the first painted text.
  // content-visibility can defer layout after both buttons have a size.
  assert.match(await rows.first().textContent(),/git diff/);
  assert.match(await rows.last().textContent(),/node --test/);
  assert.match(await visibleText(page,'.assistant .codex-command:first-child'),/git diff/);
  assert.match(await visibleText(page,'.assistant .codex-command:last-child'),/node --test/);
  // The commentary is painted on its own frame, independently of the buttons.
  assert.equal(await visibleText(page,'.assistant .codex-work[open] .codex-step'),'检查第一项');
  assert.match(await reply.innerText(),/检查第一项/);
  assert.doesNotMatch(await reply.innerText(),/检查依据|hidden|secret|private|zsh|bash/);
  assert.equal(await reply.locator('.chat-activity:visible').count(),1);
  await page.setViewportSize({width:320,height:812});
  await page.evaluate(()=>applyFontScale(150));
  assert.ok(await rows.last().locator('span').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
  await page.emulateMedia({reducedMotion:'reduce'});
  assert.equal(await rows.first().evaluate(e=>getComputedStyle(e,'::before').animationName),'none');
  await send('permission',{id:'approve',tool:'shell',input:{}});
  assert.match(await visibleText(page,'.chat-activity'),/等待授权/);
  await send('permission_resolved',{id:'approve',behavior:'allow'});
  await page.evaluate(()=>applyFontScale(100));
  await send('tool_result',{id:'b',output:'private output'});
  assert.equal(await rows.count(),1);
  assert.match(await rows.first().textContent(),/git diff/);
  assert.match(await visibleText(page,'.assistant .codex-command'),/git diff/);
  await send('tool_result',{id:'a',output:'ok'});
  assert.equal(await rows.count(),0);
  await send('text',{text:'\n\n检查第二项',codexPhase:'commentary'});
  await send('tool',{id:'c',name:'exec_command',input:{cmd:'npm run build'}});
  await send('tool_result',{id:'c',output:'ok'});
  assert.equal(await work.evaluate(e=>e.open),true);
  await work.locator('.codex-step').nth(1).waitFor();
  await send('text',{text:'\n\n**结论**',codexPhase:'final_answer'});
  await send('text',{text:'\n\n| A | B |\n| --- | --- |\n| 1 | 2 |'});
  await send('done',{durationMs:1316000});
  await reply.locator('.chat-activity').waitFor({state:'detached'});
  assert.equal(await work.evaluate(e=>e.open),false);
  assert.match(await heading.innerText(),/工作了 21 分 56 秒/);
  assert.doesNotMatch(await reply.innerText(),/检查|工具调用|private|耗时/);
  assert.equal(await reply.locator('.chat-message-body b').innerText(),'结论');
  assert.equal(await reply.locator('.chat-message-body table td').count(),2);
  assert.ok(await heading.evaluate(e=>e.clientHeight>=44));
  await heading.press('Enter');
  assert.deepEqual(await work.locator('.codex-step,.chat-tool').evaluateAll(nodes=>nodes.map(n=>n.dataset.toolId||n.innerText.trim())),['检查第一项','a','b','检查第二项','c']);
  await work.locator('.codex-command-group > summary').tap();
  await work.locator('.chat-tool[data-tool-id=b] summary').tap();
  await work.locator('.chat-tool[data-tool-id=b] .chat-tool-output').waitFor();
  assert.match(await work.innerText(),/private output/);
  await heading.tap();
  await reply.locator('[data-chat-action=quote]').tap();
  assert.doesNotMatch(await page.locator('#chat-prompt').inputValue(),/检查/);
  assert.match(await page.locator('#chat-prompt').inputValue(),/结论/);
  assert.deepEqual(errors,[]);
});

test('Codex work: restored messages use source boundaries, preserve raw text and keep other engines unchanged', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,errors}=await launch(t);
  await page.evaluate(()=>{
    chatView.engine='codex';chatView.sessionId='saved-0';chatView.messages=[];renderChat();
    const text='note\n\nfirst\n\nlast';
    const record={role:'assistant',text,tools:[],durationMs:1200,codexMessages:[
      {start:0,toolsBefore:0,phase:'commentary'},{start:6,toolsBefore:0,phase:'final_answer'}]};
    const parent=document.querySelector('#chat-messages').firstElementChild;
    for (const engine of ['codex','claude']) appendChatMessage(parent,'assistant',text,record,engine,true);
    appendChatMessage(parent,'assistant',text,{role:'assistant',text},'codex',true);
  });
  const replies=page.locator('.assistant'), bodies=replies.locator('.chat-message-body');
  assert.deepEqual(await bodies.allTextContents(),['firstlast','notefirstlast','notefirstlast']);
  assert.equal(await bodies.first().evaluate(e=>e.timing.text),'note\n\nfirst\n\nlast');
  assert.equal(await replies.locator('.codex-work').count(),1);
  assert.equal(await replies.first().evaluate(e=>ChatInsights.revealStep(e,'note',0)?.textContent),'note');
  assert.equal(await visibleText(page,'.assistant .codex-work[open] .codex-step'),'note');
  assert.match(await replies.first().innerText(),/note/);
  assert.deepEqual(errors,[]);
});

test('Codex work: a replayed command stops animating on disconnect and never hides a failure', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,errors}=await openMobileJournal(t,[...firstTurn,
    ['text',{messageId:'first',text:'checking',codexPhase:'commentary'},3],
    ['tool',{messageId:'first',id:'cmd',name:'shell',input:{command:'npm test'}},4]]);
  const rows=page.locator('.codex-command');
  await rows.waitFor();
  await page.evaluate(()=>{
    const now=Date.now, fetch=window.fetch;
    window.fetch=(path,...args)=>path.startsWith('/api/chat/saved-0/events')
      ? new Promise(resolve=>{window.resumeCommands=()=>resolve(fetch(path,...args));}) : fetch(path,...args);
    Date.now=()=>now()+60000;
  });
  await page.waitForFunction(()=>window.resumeCommands);
  await rows.waitFor({state:'detached'});
  await page.evaluate(()=>{
    resumeCommands();
    pushData('tool',{messageId:'first',id:'cmd',name:'shell'},4);
    pushData('replay_end',{});
  });
  assert.match(await visibleText(page,'.codex-command'),/npm test/);
  await page.evaluate(()=>pushData('done',{messageId:'first',isError:true,error:'failure visible'},5));
  await rows.waitFor({state:'detached'});
  assert.match(await visibleAnswer(page),/failure visible/);
  assert.equal(await page.locator('.codex-work[open]').count(),0);
  assert.equal(await page.locator('.chat-tool[data-state=interrupted]').count(),1);
  assert.deepEqual(errors,[]);
});

test('Codex interaction: choose an active row by identity, reveal its tool and copy only the final Markdown', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,send,errors}=await openLiveTurn(t,'codex');
  const rows=page.locator('.codex-command'), trace=page.locator('.codex-work');
  await page.evaluate(()=>{window.copied=[]; Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>copied.push(text)}});});
  await send('text',{codexPhase:'commentary',text:'private progress'});
  for(const id of ['first','second']) await send('tool',{id,name:'shell',input:{command:'git diff '+id}});
  await rows.nth(1).waitFor();
  assert.equal(await rows.nth(1).evaluate(e=>e.tagName),'BUTTON');
  assert.equal(await rows.nth(1).evaluate(e=>e.clientHeight>=44),true);
  await rows.nth(1).focus();
  await send('tool_result',{id:'first',output:'one'});
  await page.waitForFunction(()=>document.querySelectorAll('.codex-command').length===1);
  assert.equal(await rows.evaluate(e=>document.activeElement===e),true);
  await page.keyboard.press('Enter');
  const selected=trace.locator('.chat-tool[open]');
  await selected.locator('.chat-tool-input').waitFor();
  assert.equal(await selected.getAttribute('data-tool-id'),'second');
  assert.equal(await selected.locator('.chat-tool-input').textContent(),'git diff second');
  assert.equal(await selected.locator('summary .svg-icon').count(),1);
  assert.ok(await selected.locator('summary').evaluate(e=>e.clientHeight>=44));
  await send('tool_result',{id:'second',output:'second result'});
  await page.waitForFunction(()=>document.querySelector('.chat-tool[open] .chat-tool-output')?.textContent==='second result');
  await send('tool',{id:'meta',name:'exec_command',input:{cmd:'git status',workdir:'/work'}});
  await rows.tap();
  await page.waitForFunction(()=>document.querySelector('[data-tool-id=meta] .chat-tool-input')?.textContent.includes('/work'));
  await send('tool_result',{id:'meta',output:'ok'});
  const answer='**最终结论**\n\n- 第一项\n- 第二项';
  await send('text',{codexPhase:'final_answer',text:'\n\n'+answer});
  await send('done',{durationMs:12340});
  await page.locator('.chat-activity').waitFor({state:'detached'});
  assert.equal(await trace.evaluate(e=>e.open),false);
  const copy=page.locator('.assistant [data-chat-action=copy]');
  await copy.tap();
  await page.waitForFunction(()=>window.copied.length===1);
  assert.deepEqual(await page.evaluate(()=>window.copied),[answer]);
  assert.equal(await copy.getAttribute('aria-label'),'已复制');
  assert.deepEqual(errors,[]);
});

test('Codex interaction: completed command groups stop at prose and failures stay identifiable', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,errors}=await launch(t);
  await page.evaluate(()=>{
    const tools=Array.from({length:36},(_,i)=>({id:'t'+i,name:'exec_command',state:i===4?'error':i===5?'interrupted':'done',input:{cmd:'git status hidden'},output:'out '+i}));
    const record={role:'assistant',text:'start\n\nnext\n\nfinal',tools,durationMs:10000,codexMessages:[
      {start:0,toolsBefore:0,phase:'commentary'},{start:7,toolsBefore:34,phase:'commentary'},{start:13,toolsBefore:36,phase:'final_answer'}]};
    Object.assign(chatView,{engine:'codex',sessionId:'saved-0',messages:[record]});
    renderChat();stopChatHistoryFollow();
  });
  const work=page.locator('.codex-work');
  await work.locator(':scope > summary').tap();
  const groups=work.locator('.codex-command-group');
  assert.equal(await groups.count(),2);
  assert.match(await groups.first().innerText(),/34 条命令.*1.*失败.*1.*未收到结果/s);
  await page.evaluate(()=>{ lang='en'; refreshChatLanguage(chatView); });
  assert.match(await groups.first().innerText(),/Ran 34 commands.*1 failed.*1 without results/s);
  await page.evaluate(()=>{ lang='zh'; refreshChatLanguage(chatView); });
  assert.doesNotMatch(await work.innerText(),/hidden|out 4/);
  assert.equal(await work.locator('.chat-tool-input').count(),0);
  await groups.first().locator(':scope > summary').press('Enter');
  const list=work.locator('.codex-log');
  assert.ok(await list.evaluate(e=>e.scrollHeight>e.clientHeight && e.clientHeight<=window.innerHeight/2 && e.scrollWidth<=e.clientWidth+1));
  await work.locator('[data-tool-id=t4] > summary').tap();
  assert.equal(await visibleText(page,'[data-tool-id=t4] .chat-tool-output'),'out 4');
  assert.equal(await visibleAnswer(page),'final');
  assert.deepEqual(errors,[]);
});

test('Codex interaction: a background command opens the matching process and long live activity respects scrolling up', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,send,errors}=await openLiveTurn(t,'codex');
  await page.evaluate(()=>{
    for(let i=0;i<28;i++){
      pushData('tool',{messageId:'first',id:String(i),name:'shell',input:{command:'git diff'}});
      pushData('tool_result',{messageId:'first',id:String(i),output:'done'});
    }
  });
  const work=page.locator('.codex-work'), log=work.locator('.codex-log');
  // Enqueuing SSE frames does not mean the reader has consumed the full history.
  await page.waitForFunction(()=>document.querySelectorAll('.codex-log .chat-tool[data-state=done]').length===28,undefined,{timeout:15000});
  assert.equal(await work.evaluate(e=>e.open),true);
  assert.equal(await log.count(),1);
  await page.waitForFunction(()=>document.querySelector('.codex-log').scrollTop>0);
  await send('text',{codexPhase:'commentary',text:'progress\n\nmore progress'});
  await work.locator('.codex-step').waitFor();
  assert.ok(await log.evaluate(e=>e.scrollHeight-e.clientHeight-e.scrollTop<=4));
  await log.evaluate(e=>{e.scrollTop=0;});
  await send('tool',{id:'extra',name:'shell',input:{command:'git status'}});
  await page.locator('.codex-command').waitFor();
  assert.equal(await log.evaluate(e=>e.scrollTop),0);
  await page.locator('.codex-command').tap();
  const script=work.locator('[data-tool-id=extra] .chat-tool-input');
  await script.waitFor();
  await page.waitForFunction(()=>{
    const e=document.querySelector('[data-tool-id=extra] .chat-tool-input');
    const bounds=e.closest('.codex-log').getBoundingClientRect();
    return e.getBoundingClientRect().bottom<=bounds.bottom+1 && e.getBoundingClientRect().top>=bounds.top;
  });
  await log.evaluate(e=>{e.scrollTop=0;});
  await send('tool_result',{id:'extra',output:'ok'});
  for(const id of [21,32]) await send('status',{kind:'codex_task',task:{id:'shell:'+id,key:'job'+id,kind:'background',state:'running',name:'npm test path'+id}});
  await page.locator('.codex-command').nth(1).waitFor();
  assert.equal(await log.evaluate(e=>e.scrollTop),0);
  await work.locator(':scope > summary').tap();
  await page.locator('.codex-command').nth(1).tap();
  const item=work.locator('.reply-commands details[open]');
  await item.waitFor();
  assert.equal(await item.getAttribute('data-key'),'job32');
  assert.match(await item.innerText(),/path32/);
  assert.deepEqual(errors,[]);
});

test('mobile: Codex queues first, then a tap interrupts for that exact message without resubmission', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,send,errors}=await openLiveTurn(t,'codex');
  const writes=[];
  let release;
  const gate=new Promise(resolve=>release=resolve);
  await page.route(url=>url.pathname.startsWith('/api/chat/saved-0/'),async route=>{
    const body=route.request().postDataJSON(),path=new URL(route.request().url()).pathname;
    writes.push({path,body});
    if(path.endsWith('/steer-queued'))await gate;
    await route.fulfill({status:202,json:{ok:true,messageId:body.messageId}});
  });
  const submit=page.locator('#chat-send'), prompt=page.locator('#chat-prompt');
  assert.equal(await submit.getAttribute('aria-label'),'排队发送');
  await prompt.fill('新的要求');
  await prompt.press('Enter');
  assert.equal(writes.length,0);
  await submit.tap();
  await page.waitForFunction(()=>chatView.run.turns.size===2 && !chatView.deliveryRun);
  assert.equal(writes.length,1);
  assert.equal(writes[0].body.mode,'queue');
  const id=writes[0].body.messageId;
  const action=page.locator('.chat-steer-queued');
  assert.equal(await action.count(),0);
  await send('replay_end',{});
  await send('input',{id,mode:'queue',activeMessageId:'first',prompt:'新的要求'});
  await action.waitFor();
  assert.match(await action.innerText(),/打断并发送/);
  await page.evaluate(()=>{applyTheme('orca');applyFontScale(150);});
  await page.setViewportSize({width:320,height:812});
  assert.ok(await action.evaluate(e=>e.clientHeight>=44&&e.parentElement.scrollWidth<=e.parentElement.clientWidth+1));
  await Promise.all([page.waitForRequest(req=>req.url().includes('/steer-queued')),action.tap()]);
  await action.evaluate(button=>button.click());
  release();
  await page.waitForFunction(()=>document.querySelector('.chat-steer-queued')?.disabled);
  assert.equal(writes.length,2);
  assert.deepEqual(writes[1],{path:'/api/chat/saved-0/steer-queued',body:{jobId:'job',messageId:id,activeMessageId:'first'}});
  await send('status',{kind:'queued_steer',messageId:id,activeMessageId:'first'});
  await send('done',{interrupted:true});
  await send('turn',{id,messageId:id});
  await send('text',{messageId:id,text:'已按新要求执行'});
  await send('done',{messageId:id});
  await page.waitForFunction(()=>!document.querySelector('.chat-activity'));
  assert.equal(await action.count(),0);
  assert.equal(await page.locator('.assistant .chat-message-body').last().textContent(),'已按新要求执行');
  assert.equal(await submit.getAttribute('aria-label'),'发送');
  assert.deepEqual(errors,[]);
});

test('live panel refresh waits for IME and restores only unsent text, selection and images without a POST', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,errors}=await launch(t);
  const id='b'.repeat(32);
  let writes=0, loads=0;
  page.on('request',r=>{if(r.method()==='POST'&&new URL(r.url()).pathname.startsWith('/api/chat'))writes++;});
  await page.route('**/sessions',route=>{
    loads++;
    const html=require(root+'/http/panel-themes').loadPanelThemes(path.join(root,'themes')).render(read('index.html'));
    return route.fulfill({contentType:'text/html',body:html.replace('<meta name="panel-assets" content="">','<meta name="panel-assets" content="'+id+'">')});
  });
  await page.route('**/api/updates*',route=>route.fulfill({json:{source:'git',current:{version:'1',commit:'old'},
    web:{id,commit:'new'},job:{phase:'queued',target:'new'},target:'new',blockers:['running']}}));
  const input=page.locator('#chat-prompt');
  await input.fill('正在输入');
  await input.evaluate(el=>{
    el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
    chatView.attachments=[{mimeType:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='}];
    document.querySelector('meta[name=panel-assets]').content='a'.repeat(32);
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForTimeout(1700);
  assert.equal(loads,0);
  await input.evaluate(el=>{
    el.value+='中文';el.dispatchEvent(new Event('input',{bubbles:true}));
    el.setSelectionRange(1,4,'backward');
    el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));
  });
  await page.waitForFunction(()=>document.querySelector('meta[name=panel-assets]')?.content==='b'.repeat(32),null,{timeout:8000});
  await page.waitForFunction(()=>document.querySelector('#chat-prompt')?.value==='正在输入中文');
  assert.deepEqual(await input.evaluate(el=>[el.selectionStart,el.selectionEnd,el.selectionDirection,chatView.attachments.length]),[1,4,'backward',1]);
  assert.equal(writes,0);assert.equal(loads,1);assert.deepEqual(errors,[]);
});

test('hot refresh keeps both split drafts and reconnects an active job using GET only', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,errors}=await launch(t);
  page.setDefaultTimeout(15000);
  await page.setViewportSize({width:1180,height:800});
  const id='c'.repeat(32), calls=[];
  let latest='a'.repeat(32);
  const base=require(root+'/http/panel-themes').loadPanelThemes(path.join(root,'themes')).render(read('index.html'));
  await page.route(/\/sessions(?:\/saved-0)?$/,route=>route.fulfill({contentType:'text/html',
    body:base.replace('<meta name="panel-assets" content="">','<meta name="panel-assets" content="'+latest+'">')}));
  await page.route('**/api/sessions/saved-0/messages*',route=>route.fulfill({json:{engine:'codex',project:'/work/design',
    machineId:'mac',messages:[],liveReplay:true,jobId:'active-job'}}));
  await page.route('**/api/chat/**',route=>{
    if (new URL(route.request().url()).pathname === '/api/chat/status' && route.request().method()==='GET') return route.fallback();
    calls.push([route.request().method(),route.request().url()]);
    return route.fulfill({contentType:'text/event-stream',body:'event: meta\ndata: {"jobId":"active-job","sessionId":"saved-0","engine":"codex","machineId":"mac"}\n\nevent: replay_end\ndata: {}\n\nevent: end\ndata: {}\n\n'});
  });
  await page.route('**/api/updates*',route=>route.fulfill({json:{web:{id:latest,commit:'next'},current:{commit:'old'},
    job:{phase:'queued',target:'next'},source:'git',target:'next',tasks:{running:1},blockers:['running']}}));
  await page.evaluate(()=>sessionStorage.setItem('panel-split-layout-v1',JSON.stringify({axis:'x',ratio:.5,first:'',second:'saved-0'})));
  await page.reload({waitUntil:'domcontentloaded'});
  const primary=page.locator('#chat-prompt'), other=page.frameLocator('iframe.split-frame').locator('#chat-prompt');
  await primary.fill('左边未发送');
  await other.fill('右边未发送');
  await other.evaluate(el=>el.setSelectionRange(1,3));
  const before=calls.length;
  await page.evaluate(()=>{chatView.readingImages=true;});
  latest=id;
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await page.waitForTimeout(2200);
  assert.equal(await primary.inputValue(),'左边未发送');
  await page.evaluate(()=>{chatView.readingImages=false;});
  await page.waitForFunction(()=>document.querySelector('meta[name=panel-assets]')?.content==='c'.repeat(32));
  await page.waitForFunction(()=>document.querySelector('#chat-prompt')?.value==='左边未发送');
  assert.equal(await other.inputValue(),'右边未发送');
  assert.deepEqual(await other.evaluate(el=>[el.selectionStart,el.selectionEnd]),[1,3]);
  await page.frames().find(f=>f.url().endsWith('/saved-0')).waitForFunction(()=>!chatView.run);
  assert.ok(calls.length>before && calls.every(([method,url])=>method==='GET'&&url.includes('/saved-0/events')&&url.includes('active-job')),JSON.stringify(calls));
  assert.deepEqual(errors,[]);
});

test('oversized drafts use a one-use backup when session storage runs out during a hot update', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,errors}=await launch(t);
  page.setDefaultTimeout(15000);
  const id='d'.repeat(32);
  await page.route('**/sessions',route=>route.fulfill({contentType:'text/html',
    body:require(root+'/http/panel-themes').loadPanelThemes(path.join(root,'themes')).render(read('index.html'))
      .replace('<meta name="panel-assets" content="">','<meta name="panel-assets" content="'+id+'">')}));
  await page.route('**/api/updates*',route=>route.fulfill({json:{web:{id,commit:'new'},current:{commit:'new'},job:{phase:'done'}}}));
  await page.evaluate(()=>{
    const set=Storage.prototype.setItem;
    Storage.prototype.setItem=function(key,value) {
      if (key.startsWith('panel.autodraft.')) throw Error('quota');
      return set.call(this,key,value);
    };
    document.querySelector('meta[name=panel-assets]').content='a'.repeat(32);
    const el=document.querySelector('#chat-prompt');
    el.value='附件保留';el.setSelectionRange(2,3);
    chatView.attachments=[{mimeType:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='}];
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForFunction(()=>document.querySelector('meta[name=panel-assets]')?.content==='d'.repeat(32),null,{timeout:8000});
  await page.waitForFunction(()=>document.querySelector('#chat-prompt')?.value==='附件保留');
  assert.deepEqual(await page.evaluate(()=>[chatView.attachments.length,document.querySelector('#chat-prompt').selectionStart]),[1,2]);
  await page.evaluate(()=>{chatView.autoDraft.take();document.querySelector('#chat-prompt').value='';chatView.attachments=[];});
  await page.reload({waitUntil:'domcontentloaded'});
  assert.equal(await page.locator('#chat-prompt').inputValue(),'');
  assert.deepEqual(errors,[]);
});

test('update dialog distinguishes the staged page from the service, fits narrow layouts and uses live blockers', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,errors}=await launch(t);
  await page.route('**/api/updates**',route=>route.fulfill({json:{source:'git',current:{version:'1.0.0',commit:'11111111'},
    web:{id:'a'.repeat(32),commit:'22222222'},job:{phase:'queued',target:'22222222'},target:'22222222',
    github:{value:'22222222'},npm:{value:'1.0.0'},tasks:{running:2},blockers:['running']}}));
  await page.evaluate(()=>{
    document.querySelector('meta[name=panel-assets]').content='a'.repeat(32);
    document.querySelector('#updates-open').click();
  });
  await page.waitForFunction(()=>document.querySelector('#updates-message').innerText.includes('2 个任务'));
  const dialog=page.locator('#updates-dialog');
  assert.doesNotMatch(await dialog.innerText(),/代理请求|模型请求/);
  assert.deepEqual(await dialog.locator('dd').allTextContents(),['v1.0.0 · 11111111','22222222','22222222','v1.0.0']);
  for (const [width,theme] of [[320,'light'],[1080,'dark'],[375,'paper']]) {
    await page.setViewportSize({width,height:600});
    await page.evaluate(theme=>{applyTheme(theme);document.documentElement.style.fontSize='150%';},theme);
    assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth && d.getBoundingClientRect().right<=innerWidth));
  }
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  assert.deepEqual(errors,[]);
});

test('Codex queued controls follow the active turn across replay, competing taps and lost responses', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const events=[...firstTurn,...['a','b'].map((id,i)=>['input',{id,mode:'queue',prompt:'same',activeMessageId:'first'},3+i])];
  const {page,errors}=await openMobileJournal(t,events);
  const buttons=page.locator('.chat-steer-queued');
  assert.equal(await buttons.count(),2);
  let calls=0;
  await page.route(url=>url.pathname.endsWith('/steer-queued'),route=>{calls++;return route.fulfill({status:503,json:{error:'offline',delivery:'unknown'}});});
  await buttons.last().press('Enter');
  await page.waitForFunction(()=>document.querySelector('.assistant:last-of-type')?.innerText.includes('同步打断状态'));
  assert.equal(await page.locator('.chat-steer-queued:enabled').count(),0);
  await page.evaluate(()=>{
    pushData('status',{kind:'queued_steer',messageId:'b',activeMessageId:'first'},5);
    pushData('done',{messageId:'first',interrupted:true},6);
    pushData('turn',{id:'b'},7);
  });
  await page.waitForFunction(()=>chatView.run.activeId==='b');
  assert.equal(await buttons.count(),1);
  assert.equal(await buttons.isEnabled(),true);
  assert.equal(calls,1);
  assert.deepEqual(await page.locator('.assistant').evaluateAll(nodes=>nodes.map(e=>e.actionMessage.messageId)),['first','b','a']);
  await page.evaluate(()=>pushData('stopped',{},8));
  await buttons.waitFor({state:'detached'});
  assert.deepEqual(errors,[]);
});

test('Codex memory citations are never painted, copied or quoted, even on replay or a split tag', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,send,errors}=await openLiveTurn(t,'codex');
  const answer='**完成**，保留 `MEMORY.md`。';
  const tag='<oai-mem-citation>\n<citation_entries>private-record</citation_entries>\n<rollout_ids>internal-id</rollout_ids>\n</oai-mem-citation>';
  await page.evaluate(()=>{window.copied=[]; Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>copied.push(text)}});});
  await send('text',{text:answer+tag.slice(0,10),codexPhase:'final_answer'});
  await page.waitForFunction(()=>document.querySelector('.assistant .chat-message-body')?.textContent);
  assert.equal(await visibleAnswer(page),'完成，保留 MEMORY.md。');
  await send('text',{text:tag.slice(10)});
  await send('done',{});
  await page.locator('.chat-activity').waitFor({state:'detached'});
  assert.equal(await visibleAnswer(page),'完成，保留 MEMORY.md。');
  await page.locator('.assistant [data-chat-action=copy]').tap();
  assert.deepEqual(await page.evaluate(()=>window.copied),[answer]);
  await page.locator('.assistant [data-chat-action=quote]').tap();
  assert.equal(await page.locator('#chat-prompt').inputValue(),'> '+answer+'\n\n');
  const restored=await page.evaluate(({answer,tag})=>{
    const root=document.querySelector('#chat-messages').firstElementChild;
    const raw='处理步骤'+tag+'\n\n'+answer+tag;
    const m={role:'assistant',text:raw,codexMessages:[{start:0,toolsBefore:0,phase:'commentary'},{start:raw.indexOf(answer),toolsBefore:0,phase:'final_answer'}]};
    const body=appendChatMessage(root,'assistant',raw,m,'codex','window');
    const cold=body.textContent;
    ChatWindow.show(body.parentElement);
    const plain=appendChatMessage(root,'assistant',answer+tag,{role:'assistant',text:answer+tag},'claude',true);
    const user=appendChatMessage(root,'user',tag,{role:'user',text:tag},'codex',true);
    return {cold,display:body.parentElement.textContent,raw:body.timing.text===raw,claude:plain.textContent,user:user.textContent};
  },{answer,tag});
  assert.equal(restored.cold,answer);
  assert.equal(restored.raw,true);
  assert.match(restored.display,/处理步骤/);
  assert.doesNotMatch(restored.display,/oai-mem|private-record|internal-id/);
  assert.match(restored.claude,/private-record/);
  assert.match(restored.user,/private-record/);
  assert.deepEqual(errors,[]);
});

test('settled commands join the original tool only once, independent results keep their own exit code', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,send,errors}=await openLiveTurn(t,'codex');
  await send('tool',{id:'launch',name:'exec_command',input:{cmd:'npm test -- hidden'}});
  await send('tool_result',{id:'launch',output:'Process running with session ID 73\nOutput:\nstarted'});
  const task={kind:'background',key:'separate',id:'shell:42',name:'git diff -- private',state:'completed',durationMs:7800,exitCode:0,detail:'finished'};
  await send('status',{kind:'codex_task',task});
  await send('status',{kind:'codex_task',task});
  await send('tool',{id:'read',name:'write_stdin',input:{session_id:73}});
  await send('tool_result',{id:'read',output:'Process exited with code 2\nOutput:\ntest error'});
  await send('text',{text:'answer'});
  await send('done',{});
  await page.locator('.chat-activity').waitFor({state:'detached'});
  const trace=page.locator('.codex-work');
  assert.equal(await page.locator('.reply-commands').count(),0);
  assert.equal(await page.locator('.codex-command').count(),0);
  assert.equal(await visibleAnswer(page),'answer');
  await trace.locator(':scope > summary').tap();
  assert.match(await trace.locator('.codex-tool-count').innerText(),/工具调用（2）/);
  assert.equal(await trace.locator('.chat-tool[data-tool-id=launch]').count(),1);
  assert.equal(await trace.locator('.chat-command-result').count(),1);
  assert.doesNotMatch(await trace.innerText(),/hidden|private|test error/);
  const launch=trace.locator('[data-tool-id=launch]');
  assert.match(await launch.innerText(),/失败/);
  await launch.locator('summary').tap();
  await launch.locator('.chat-tool-output').waitFor();
  assert.match(await launch.innerText(),/started/);
  assert.match(await launch.innerText(),/test error/);
  const result=trace.locator('.chat-command-result');
  await result.locator('summary').press('Enter');
  await result.locator('.chat-tool-output').waitFor();
  assert.match(await result.innerText(),/退出码 0/);
  assert.match(await result.innerText(),/finished/);
  assert.deepEqual(errors,[]);
});

test('terminal background results leave the footer, pending and unconfirmed commands remain visible', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,send,errors}=await openLiveTurn(t,'claude');
  for(const id of ['a','b']){
    await send('tool',{id,name:'Bash',input:{command:'node --test private',run_in_background:true}});
    await send('tool_result',{id,taskReceipt:{backgroundTaskId:'p-'+id}});
  }
  await send('text',{text:'done'});
  await send('done',{});
  await send('status',{kind:'background_task',id:'p-a',state:'completed',detail:'ok'});
  const summary=page.locator('.reply-commands > summary');
  assert.match(await visibleText(page,'.reply-commands > summary'),/后台命令 1/);
  await summary.tap();
  await page.locator('.reply-commands details').first().waitFor();
  assert.match(await page.locator('.reply-commands').innerText(),/待确认/);
  await send('status',{kind:'background_task',id:'p-b',state:'failed',detail:'exit failed'});
  await page.locator('.reply-commands').waitFor({state:'detached'});
  const trace=page.locator('.chat-tool-trace');
  assert.equal(await trace.locator('.chat-tool').count(),2);
  await trace.locator(':scope > summary').tap();
  assert.match(await trace.locator('[data-tool-id=b] summary').innerText(),/失败/);
  assert.equal(await page.locator('.chat-message-body ~ .reply-commands').count(),0);
  assert.deepEqual(errors,[]);
});

test('Codex composer keeps the pasted image at the caret through editing, reload and actual submission', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,errors}=await launch(t);
  const start=()=>page.evaluate(()=>{chatView.engine='codex';renderChat();});
  await start();
  const input=page.locator('#chat-prompt'), thumbs=page.locator('#chat-attachments img');
  async function paste(at,color) {
    await input.evaluate(async(el,{at,color})=>{
      const canvas=document.createElement('canvas');canvas.width=canvas.height=1;
      const g=canvas.getContext('2d');g.fillStyle=color;g.fillRect(0,0,1,1);
      const dt=new DataTransfer();
      dt.items.add(new File([await new Promise(resolve=>canvas.toBlob(resolve))],'screen.png',{type:'image/png'}));
      el.focus(); el.setSelectionRange(at,at);
      el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt}));
    },{at,color});
    await page.waitForFunction(()=>!chatView.readingImages);
  }
  await input.fill('原图，修改后。');
  await paste(6,'red');
  assert.equal(await input.inputValue(),'原图，修改后 [图片 #1] 。');
  await paste(2,'blue');
  assert.equal(await input.inputValue(),'原图 [图片 #2] ，修改后 [图片 #1] 。');
  assert.equal(await thumbs.count(),2);
  await page.evaluate(()=>chatView.autoDraft.capture());
  await page.reload({waitUntil:'domcontentloaded'});
  await page.evaluate(async()=>{await initialEngineLoad;startChatDraft();});
  await start();
  assert.equal(await thumbs.count(),2);
  const blue=await thumbs.nth(1).getAttribute('src');
  assert.equal(await page.locator('.chat-image-marks mark').count(),2);
  assert.ok(await input.evaluate(el=>{
    const marks=el.parentElement.querySelector('.chat-image-marks');
    return marks.clientHeight===el.clientHeight && marks.clientWidth===el.clientWidth;
  }));
  await input.evaluate(el=>el.setSelectionRange(10,10));
  await input.press('Backspace');
  assert.equal(await thumbs.count(),2);
  assert.equal(await page.locator('.chat-image-marks mark').count(),1);
  await page.locator('#chat-attachments .chat-image-ref').nth(1).click();
  assert.equal(await page.locator('.chat-image-marks mark').count(),2);
  await page.locator('#chat-attachments button[aria-label^="移除图片"]').first().click();
  assert.equal(await input.inputValue(),'原图 [图片 #1] ，修改后 。');
  assert.equal(await thumbs.first().getAttribute('src'),blue);
  const posted=page.waitForRequest(r=>r.method()==='POST' && new URL(r.url()).pathname==='/api/chat');
  await page.route('**/api/chat',r=>r.fulfill({status:400,json:{error:'fixture'}}));
  await page.locator('#chat-send').click();
  const data=(await posted).postDataJSON();
  assert.equal(data.prompt,'原图 [Image #1] ，修改后 。');
  assert.deepEqual(data.images,[{data:blue.split(',')[1],mimeType:'image/png'}]);
  assert.deepEqual(errors,[]);
});

test('Codex reply footer uses turn data, never thread totals, and keeps internals out of the reply', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,errors,send}=await openLiveTurn(t,'codex');
  await send('text',{text:'完成<oai-mem-citation>internal</oai-mem-citation>',codexPhase:'final_answer'});
  const footer=page.locator('.assistant .ca-reply-actions');
  await send('done',{usage:{input_tokens:9999999},codexUsage:{model:'gpt-6.3-astra',tier:'fast',input:12300,cached:10000,output:200,reasoning:100,estimateUsd:0.0608}});
  await footer.waitFor();
  assert.match(await footer.innerText(),/gpt-6.3-astra.*12,500.*\$0.0608/is);
  assert.equal(await page.locator('.assistant .chat-message-body').innerText(),'完成');
  await footer.locator('summary').tap();
  assert.match(await footer.innerText(),/缓存.*10,000/s);
  assert.doesNotMatch(await footer.innerText(),/9,999,999|internal/);
  await page.setViewportSize({width:320,height:700});
  await page.evaluate(()=>{applyFontScale(150);applyTheme('paper');});
  assert.ok(await footer.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  assert.deepEqual(errors,[]);
});

test('Codex detail context usage works without proxy capture, refreshes and tolerates unknown windows', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,errors}=await launch(t);
  const requests=[];
  let usage={latest:{tokens:1500,window:6000,model:'native-model'},total:{tokens:24000,input:22000,cached:20000,output:2000,estimateUsd:1.25}};
  await page.route('**/api/sessions/native-1?*',r=>{
    requests.push(new URL(r.request().url()).searchParams.get('view'));
    return r.fulfill({json:{id:'native-1',engine:'codex',machineId:'mac',contextUsage:usage}});
  });
  await page.route('**/api/inspector?*',r=>{requests.push('inspector');return r.fulfill({json:{items:[]}});});
  await page.evaluate(()=>{
    const root=document.createElement('div');root.className='session-detail-actions';
    document.querySelector('#render').replaceChildren(root);
    ChatInsights.contextUsage(root,{sessionId:'native-1',machineId:'mac',engine:'codex'},api,rt);
  });
  const button=page.getByRole('button',{name:'上下文用量'}),info=page.locator('.session-input-usage');
  const check=async()=>{
    await button.click();
    await page.waitForFunction(()=>!document.querySelector('.session-detail-actions button').disabled);
    return info.innerText();
  };
  assert.deepEqual(requests,[]);
  const text=await check();
  assert.match(text,/1,500.*6,000/s);
  assert.match(text,/25%/);
  assert.match(text,/会话累计.*24,000.*1\.25/s);
  assert.doesNotMatch(text,/暂无匹配|未提供当前窗口/);
  assert.deepEqual(requests,['usage']);
  await page.setViewportSize({width:320,height:700});
  await page.evaluate(()=>{applyFontScale(150);applyTheme('paper');});
  assert.ok(await info.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  usage={latest:{tokens:3300}};
  const next=await check();
  assert.match(next,/3,300/);
  assert.doesNotMatch(next,/%|24,000|1\.25/);
  usage=null;
  assert.match(await check(),/暂无.*用量/);
  assert.deepEqual(requests,['usage','usage','usage','inspector']);
  await page.route('**/api/inspector?*',r=>r.fulfill({json:{items:[{sessionId:'native-1',engine:'codex',purpose:'model_request',status:200,
    ts:'2026-12-20T12:00:00Z',usage:{input_tokens:600,cache_read_input_tokens:500,cache_creation_input_tokens:0}}]}}));
  assert.match(await check(),/最近捕获.*1,100/s);
  assert.deepEqual(errors,[]);
});

test('Codex completion time moves below the answer once, with usage and controls outside copied text', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,errors,send}=await openLiveTurn(t,'codex');
  const reply=page.locator('article.assistant'), footer=reply.locator('.ca-reply-actions');
  const timestamp='2026-12-24T06:14:50.000Z';
  await send('tool',{id:'cmd',name:'shell',input:{command:'git status'}});
  await reply.locator('.codex-command').waitFor();
  assert.equal(await reply.locator('.chat-message-meta time').count(),0);
  assert.equal(await footer.isVisible(),false);
  assert.equal(await reply.locator(':scope > .chat-message-label').isVisible(),false);
  assert.equal(await reply.locator('.turn-elapsed').isVisible(),true);
  await send('tool_result',{id:'cmd',output:'ok'});
  await send('text',{text:'最终答复',codexPhase:'final_answer'});
  await send('done',{timestamp,durationMs:86000,codexUsage:{model:'demo-model',input:1000,cached:600,output:100}});
  await footer.waitFor();
  assert.equal(await footer.locator('.chat-message-label time').count(),1);
  assert.equal(await footer.locator('time').getAttribute('datetime'),timestamp);
  assert.equal(await reply.locator(':scope > .chat-message-label').count(),0);
  assert.equal(await reply.locator('.chat-message-body ~ .ca-reply-actions').count(),1);
  assert.equal(await reply.locator('.codex-work + .chat-message-body').innerText(),'最终答复');
  assert.match(await reply.locator('.codex-work > summary').innerText(),/工作了 1 分 26 秒/);
  assert.doesNotMatch(await footer.innerText(),/耗时/);
  assert.match(await footer.innerText(),/codex.*demo-model.*1,100/is);
  await footer.locator('summary').tap();
  await page.evaluate(()=>{lang='en';refreshChatLanguage(chatView);});
  assert.equal(await footer.locator('time').count(),1);
  assert.equal(await footer.locator('time').getAttribute('datetime'),timestamp);
  assert.equal(await footer.locator('.ca-usage[open]').count(),1);
  await footer.locator('summary').tap();
  await reply.locator(':scope > .window-expand').click();
  await page.locator('.expanded-dialog .ca-reply-actions time').waitFor();
  await page.keyboard.press('Escape');
  await page.evaluate(()=>{lang='zh';refreshChatLanguage(chatView);});
  for (const theme of ['orca','paper','light']) {
    await page.setViewportSize({width:320,height:800});
    await page.evaluate(name=>{applyTheme(name);applyFontScale(150);},theme);
    assert.ok(await reply.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    assert.ok(await footer.evaluate(el=>el.getBoundingClientRect().top>=el.parentElement.querySelector('.chat-message-body').getBoundingClientRect().bottom));
  }
  await footer.locator('[data-chat-action=quote]').tap();
  assert.equal(await page.locator('#chat-prompt').inputValue(),'> 最终答复\n\n');
  assert.deepEqual(errors,[]);
});

test('Codex and Claude history keep timestamps and status below plain, interrupted, stage and tool-only replies', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,errors}=await launch(t);
  await page.evaluate(()=>{
    chatView.engine='codex';chatView.sessionId='saved-0';chatView.messages=[];renderChat();
    const box=document.querySelector('#chat-messages').firstElementChild;
    const add=(record,engine='codex',mode=true,sourceId)=>{
      const msg={role:'assistant',timestamp:'2026-12-24T06:14:50Z',text:'正文',durationMs:1200,...record};
      appendChatMessage(box,msg.role,msg.text,msg,engine,mode,sourceId);
    };
    add({});
    add({interrupted:true},'codex','window');
    add({},'codex','stage','previous');
    add({text:'',noResponse:true,tools:[{id:'z',name:'shell',state:'done'}]});
    add({claudeUsage:{model:'unknown-demo',reported:true,input:500,cached:300,output:10}},'claude');
    add({role:'user'});
  });
  const replies=page.locator('.chat-transcript > .assistant');
  assert.equal(await replies.locator('.chat-message-body ~ .ca-reply-actions time').count(),5);
  const footerText=async i=>{
    const footer=replies.nth(i).locator('.ca-reply-actions');
    await footer.scrollIntoViewIfNeeded();
    await footer.waitFor({state:'visible'});
    return footer.innerText();
  };
  assert.match(await footerText(0),/耗时 1.2秒/);
  assert.match(await replies.nth(1).locator('.ca-reply-actions').textContent(),/已中断/);
  assert.equal(await replies.nth(2).locator('[data-chat-action]').count(),0);
  assert.match(await footerText(3),/未生成文字回复/);
  assert.equal(await replies.nth(3).locator('[data-chat-action]:visible').count(),0);
  assert.equal(await replies.last().locator(':scope > .chat-message-label time').count(),0);
  const claude=await footerText(4);
  assert.match(claude,/^claude.*耗时 1.2秒.*unknown-demo.*510 tokens/s);
  assert.doesNotMatch(claude,/API 估算/);
  assert.equal(await page.locator('.chat-transcript > .user > .chat-message-label time').count(),1);
  assert.deepEqual(errors,[]);
});

test('Claude: a live tool-only transcript keeps the elapsed clock and latest command between proxy requests', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,errors}=await launch(t);
  const start=new Date(Date.now()-81000).toISOString();
  const user={role:'user',text:'question',timestamp:start};
  const tools=Array.from({length:38},(_,i)=>({id:'b'+i,name:'Bash',state:'done',
    input:{command:'private command',description:'检查任务 '+(i+1)},output:'private result'}));
  const last={role:'assistant',text:'',timestamp:new Date(Date.now()-4000).toISOString(),durationMs:77000,tools,
    claudeActivity:{phase:'thinking',at:new Date().toISOString(),startedAt:start}};
  await page.evaluate(({user,last})=>{
    stopRoutePoll();
    state.current=chatView.sessionId='saved-0';chatView.engine='claude';
    window.showClaude=(messages,busy)=>{
      chatView.messages=messages;
      applyActivity([{id:'mac',running:[],requests:busy?['saved-0']:[],executors:[]}]);
      renderChat();
    };
    showClaude([user,last],true);
  },{user,last});
  const reply=page.locator('.chat-transcript > article.assistant').last();
  await reply.scrollIntoViewIfNeeded();
  const line=reply.locator('[data-tool-id=b37] > summary'),clock=reply.locator('.turn-elapsed');
  assert.doesNotMatch(await reply.innerText(),/未收到文字回复|耗时|private/);
  await line.waitFor();
  assert.match(await line.innerText(),/检查任务 38/s);
  assert.match(await clock.innerText(),/已工作 1 分 \d+ 秒/);
  assert.match(await reply.locator('.chat-activity').innerText(),/思考中/);
  assert.equal(await reply.locator('.chat-activity-dots:visible').count(),1);
  assert.equal(await page.locator('#chat-stop').isVisible(),false);
  const before=await clock.innerText();
  await page.waitForFunction(text=>document.querySelector('.turn-elapsed')?.innerText!==text,before);
  await page.evaluate(()=>{applyActivity([{id:'mac',running:[],requests:[],executors:[]}]);updateChatStopControl(chatView);});
  assert.equal(await clock.isVisible(),true,'a gap between requests does not settle a fresh transcript');
  assert.equal(await reply.locator('.chat-tool:visible').count(),38);
  await reply.locator('.chat-tool > summary').first().click();
  await page.evaluate(()=>{
    const box=document.querySelector('#chat-messages'), parent=box.firstElementChild;
    const old=chatView.messages.at(-1);
    const next={...old,claudeActivity:{...old.claudeActivity,phase:'tools',at:new Date().toISOString()},
      tools:[...old.tools,{id:'next',name:'Bash',state:'interrupted',input:{description:'新命令'}}]};
    parent.querySelector('article.assistant').remove();
    chatView.messages[1]=next;
    appendChatMessage(parent,'assistant','',next,'claude',true);
    updateChatStopControl(chatView);
  });
  assert.equal(await reply.locator('.chat-tool-trace[open]').count(),1);
  assert.equal(await reply.locator('.chat-tool[open][data-tool-id=b0]').count(),1);
  await line.scrollIntoViewIfNeeded();
  assert.equal(await reply.locator('.chat-tool:visible').count(),39);
  assert.match(await visibleText(page,'[data-tool-id=next] > summary'),/新命令/);
  assert.equal(await reply.locator('[data-tool-id=next]').getAttribute('data-state'),'running');
  assert.match(await reply.locator('.chat-activity').textContent(),/正在执行工具/);
  await line.press('Enter');
  assert.equal(await reply.locator('[data-tool-id=b37]').evaluate(el=>el.open),true);
  for (const theme of ['orca','paper','light']) {
    await page.setViewportSize({width:320,height:780});
    await page.evaluate(theme=>{applyTheme(theme);applyFontScale(150);},theme);
    assert.ok(await reply.evaluate(r=>r.scrollWidth<=r.clientWidth+1));
    assert.ok(await line.evaluate(r=>r.getBoundingClientRect().height>0));
  }
  await page.emulateMedia({reducedMotion:'reduce'});
  assert.equal(await reply.locator('.chat-activity-dots').evaluate(e=>getComputedStyle(e,'::before').animationName),'none');
  await page.evaluate(user=>showClaude([user],true),user);
  assert.equal(await page.locator('.turn-elapsed:visible').count(),1);
  await page.evaluate(({user,last})=>showClaude([user,{...last,text:'已完成',claudeActivity:{phase:'finished'}}],true),{user,last});
  assert.equal(await page.locator('.turn-elapsed').count(),0);
  assert.equal(await page.locator('.chat-activity:visible').count(),0);
  assert.match(await reply.innerText(),/已完成/);
  await page.evaluate(({user,last})=>showClaude([user,{...last,claudeActivity:{phase:'tools',at:'2025-01-01T00:00:00Z'}}],false),{user,last});
  assert.equal(await page.locator('.turn-elapsed').count(),0);
  assert.deepEqual(errors,[]);
});

test('Claude: managed tool progress shows the latest safe description, then restores normal history on done', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,errors,send}=await openLiveTurn(t,'claude');
  await send('tool',{id:'one',name:'Bash',input:{command:'secret args',description:'检查分支'}});
  await send('tool',{id:'two',name:'Bash',input:{command:'private args',description:'运行测试'}});
  const reply=page.locator('.assistant'), line=reply.locator('.turn-log');
  assert.equal(await reply.locator('.turn-elapsed').count(),1);
  await line.locator('.chat-tool').nth(1).waitFor();
  assert.match(await line.innerText(),/检查分支.*运行测试/s);
  assert.match(await reply.locator('.chat-activity').getAttribute('title'),/2 个并行/);
  await send('tool_result',{id:'two',output:'secret result'});
  assert.match(await line.innerText(),/检查分支/);
  await send('tool_result',{id:'one',output:'ok'});
  assert.match(await reply.locator('.chat-activity').innerText(),/思考中/);
  assert.doesNotMatch(await reply.innerText(),/secret|private|未收到文字回复/);
  await send('permission',{id:'allow',tool:'Bash',input:{}});
  assert.match(await reply.locator('.chat-activity').innerText(),/等待授权/);
  await send('permission_resolved',{id:'allow'});
  await send('done',{durationMs:82000,finalText:'最后的回答'});
  assert.equal(await reply.locator('.turn-elapsed,.chat-activity').count(),0);
  assert.match(await reply.innerText(),/工作了 1 分 22 秒/);
  assert.equal(await reply.locator('.chat-tool').count(),2);
  assert.equal(await reply.locator('.chat-message-body').innerText(),'最后的回答');
  assert.deepEqual(errors,[]);
});

test('Claude: an automatic cron response never finishes a user question waiting for the CLI', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,errors,send}=await openLiveTurn(t,'claude');
  await send('text',{messageId:'',autonomous:true,text:'prior scheduled check'});
  await send('done',{messageId:'',autonomous:true,scheduled:true,finalText:'prior scheduled check'});
  await send('text',{text:'own answer'});
  await send('done',{durationMs:400});
  assert.equal(await visibleAnswer(page),'own answer');
  assert.deepEqual(errors,[]);
});

test('Claude: completed replies show a single footer with usage, timing and actions below the answer', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,errors,send}=await openLiveTurn(t,'claude');
  const selector='article.assistant .chat-message-body ~ .ca-reply-actions';
  const reply=page.locator('article.assistant'), footer=page.locator(selector);
  await send('text',{text:'最终答复'});
  assert.equal(await footer.isVisible(),false);
  const timestamp='2026-12-24T08:00:00.000Z';
  await send('done',{timestamp,durationMs:4900,claudeUsage:{model:'claude-sonnet-4-6',reported:true,input:1100,cached:800,cacheWrite:200,output:12,estimateUsd:0.0015}});
  assert.equal(await footer.count(),1);
  assert.equal(await reply.locator(':scope > .chat-message-label').count(),0);
  assert.equal(await footer.locator('time').getAttribute('datetime'),timestamp);
  const summary=/^claude.*耗时 4\.9秒.*claude-sonnet-4-6.*1,112 tokens.*API 估算 \$0\.0015/s;
  assert.match(await footer.textContent(),summary);
  assert.match(await visibleText(page,selector),summary);
  assert.deepEqual(await footer.locator('[data-chat-action]').evaluateAll(nodes=>nodes.map(b=>b.dataset.chatAction)),['copy','quote','fork','ask']);
  await footer.locator('summary').tap();
  assert.match(await footer.innerText(),/输入 1,100.*缓存命中 800.*缓存写入 200.*输出 12/s);
  await page.evaluate(()=>{lang='en';refreshChatLanguage(chatView);});
  assert.match(await footer.locator('.ca-usage[open]').innerText(),/API estimate.*Input 1,100/s);
  await page.setViewportSize({width:320,height:800});
  await page.evaluate(()=>{applyTheme('paper');applyFontScale(150);});
  assert.ok(await reply.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await footer.locator('[data-chat-action=quote]').tap();
  assert.equal(await page.locator('#chat-prompt').inputValue(),'> 最终答复\n\n');
  assert.deepEqual(errors,[]);
});

test('mobile: Codex model failure survives repaint without changing the next input or partial answer', {skip:!process.env.CHAT_WINDOW_CHROME}, async t=>{
  const {page,errors}=await launch(t);
  await page.setViewportSize({width:320,height:780});
  await page.evaluate(()=>{
    chatView.engine='codex';chatView.sessionId='saved-0';
    chatView.messages=[{role:'user',text:'continue',failureCode:'model_unavailable'},
      {role:'assistant',text:'partial'}, {role:'user',text:'continue',failureCode:'no_available_model'},
      {role:'user',text:'continue'}];
    renderChat();renderChat();
  });
  const notices=page.locator('.chat-message.user .chat-warning');
  assert.equal(await notices.count(),2);
  assert.match(await notices.first().textContent(),/模型|model/i);
  assert.equal(await page.locator('.chat-message.user').last().locator('.chat-warning').count(),0);
  assert.equal(await page.locator('.chat-message.assistant').count(),1);
  assert.match(await page.locator('.chat-message.assistant').textContent(),/partial/);
  assert.deepEqual(errors,[]);
});

test('Codex payload notice survives a history repaint without becoming assistant content', {skip:!process.env.CHAT_WINDOW_CHROME}, async t=>{
  const {page,errors}=await launch(t);
  await page.evaluate(()=>{
    chatView.engine='codex';chatView.sessionId='saved-0';
    chatView.messages=[{role:'user',text:'continue',failureCode:'request_too_large'},{role:'user',text:'continue'}];
    renderChat();renderChat();
  });
  const notices=page.locator('.chat-message.user .chat-warning');
  await notices.first().waitFor();
  assert.equal(await notices.count(),1);
  assert.match(await notices.first().textContent(),/请求过大|Request too large/);
  assert.equal(await page.locator('.chat-message.assistant').count(),0);
  assert.deepEqual(errors,[]);
});

test('Claude: progress prose and grouped tools stay in order live and fold above the multi-paragraph answer', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,errors,send}=await openLiveTurn(t,'claude');
  const row=page.locator('article.assistant'), work=row.locator('.turn-work'),body=row.locator('.chat-message-body');
  await send('text',{text:'先核对 **版本**。'});
  await send('tool',{name:'WebSearch',id:'search',input:{query:'private query'}});
  await send('tool_result',{id:'search',output:'private result'});
  await send('text',{text:'继续查阅资料。'});
  await send('tool',{name:'WebFetch',id:'read',input:{url:'https://example.org/docs?private=1'}});
  await work.locator('.turn-step').nth(1).waitFor();
  assert.deepEqual(await work.locator('.turn-step,.tool-batch').evaluateAll(nodes=>nodes.map(n=>n.className)),
    ['turn-step','tool-batch','turn-step','tool-batch']);
  const live=await visibleText(page,'article.assistant');
  assert.match(live,/已工作.*先核对.*版本.*已搜索网页.*继续查阅资料.*正在.*example.org/s);
  assert.doesNotMatch(live,/private|执行过程/);
  await work.locator('.tool-batch > summary').first().tap();
  await work.locator('[data-tool-id=search] summary').tap();
  await work.locator('[data-tool-id=search] .chat-tool-output').waitFor();
  assert.match(await work.innerText(),/private result/);
  await send('tool_result',{id:'read',output:'ok'});
  await send('text',{text:'结论。'});
  await send('text',{text:'\n\n第二段。'});
  await send('done',{durationMs:104000});
  await row.locator('.ca-reply-actions').waitFor();
  assert.equal(await work.evaluate(n=>n.open),false);
  assert.match(await row.innerText(),/工作了 1 分 44 秒.*结论。.*第二段。/s);
  assert.doesNotMatch(await row.innerText(),/已工作|核对|继续查阅|private|耗时/);
  assert.equal(await body.locator('p').count(),2);
  await work.locator(':scope > summary').press('Enter');
  assert.match(await row.innerText(),/先核对.*继续查阅资料.*结论。/s);
  assert.equal(await row.locator('.chat-tool').count(),2);
  await row.locator('[data-chat-action=quote]').tap();
  assert.equal(await page.locator('#chat-prompt').inputValue(),'> 结论。\n> \n> 第二段。\n\n');
  assert.deepEqual(errors,[]);
});

test('Claude: history follows activity inline, folds only when settled and search restores prose', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,errors}=await launch(t);
  await page.evaluate(()=>{
    stopRoutePoll();state.current=chatView.sessionId='saved-0';chatView.engine='claude';
    const startedAt=new Date(Date.now()-20000).toISOString();
    const user={role:'user',text:'question',timestamp:startedAt};
    const first='先检查上下文。', second='再验证。', result='## 结果\n\n- 一\n- 二';
    const text=[first,second,result].join('\n\n');
    window.loadSteps=(phase)=>{
      const last={role:'assistant',durationMs:20000,text:phase==='finished'?text:text.slice(0,text.indexOf(result)-2),
        timestamp:new Date().toISOString(),claudeActivity:{phase,at:new Date().toISOString(),startedAt},
        claudeMessages:[{start:0,toolsBefore:0},{start:text.indexOf(second),toolsBefore:2},
          ...(phase==='finished'?[{start:text.indexOf(result),toolsBefore:3}]:[])],
        tools:[{name:'WebSearch',id:'a',state:'done'},{name:'WebFetch',id:'b',state:'done'},
          {name:'Bash',id:'c',state:phase==='finished'?'done':'interrupted',input:{description:'检查用例'}}]};
      chatView.messages=[user,last];
      applyActivity([{id:'mac',running:[],requests:phase==='finished'?[]:['saved-0']}]);renderChat();
    };
    loadSteps('tools');
  });
  const row=page.locator('article.assistant'),work=row.locator('.turn-work');
  await row.locator('.turn-elapsed').waitFor();
  assert.match(await visibleText(page,'article.assistant'),/先检查上下文.*已搜索网页 2 次.*再验证.*检查用例.*正在执行工具/s);
  await page.evaluate(()=>loadSteps('finished'));
  await row.locator('.chat-message-body h2').waitFor();
  assert.equal(await work.evaluate(n=>n.open),false);
  const done=await visibleText(page,'article.assistant');
  assert.doesNotMatch(done,/先检查上下文|再验证|检查用例/);
  assert.match(done,/工作了 20 秒.*结果/s);
  assert.equal(await page.evaluate(()=>ChatInsights.revealStep(document.querySelector('article.assistant'),'再验证',10)?.textContent),'再验证。');
  assert.equal(await work.evaluate(n=>n.open),true);
  await page.evaluate(()=>{lang='en';refreshChatLanguage(chatView);applyFontScale(150);});
  await page.setViewportSize({width:320,height:820});
  assert.match(await work.innerText(),/Worked for.*Web searches/s);
  assert.ok(await row.evaluate(r=>r.scrollWidth<=r.clientWidth+1));
  assert.deepEqual(errors,[]);
});

test('compact chat loads only the visible image and expanded results, retaining pagination and retry', {skip:!process.env.CHAT_WINDOW_CHROME}, async t=>{
  const {page,errors}=await launch(t);
  const {chatHistoryPage}=require('../http/chat-history');
  const id='saved-0', details=[], reads=[];
  const messages=Array.from({length:18},(_,i)=>({role:i%2?'assistant':'user',text:'row '+i}));
  const image={mimeType:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='+' '.repeat(66000)};
  messages[12].images=[image];
  messages[17].text='paragraph\n\n'.repeat(80);
  messages[17].tools=['one','two'].map(id=>({id,name:'Read',state:'done',input:{},output:id.repeat(1000)}));
  await page.route('**/api/sessions/saved-0/messages?*',route=>{
    const q=new URL(route.request().url()).searchParams, before=Number(q.get('before')||18), limit=Number(q.get('limit'));
    const view=q.get('view'),start=Math.max(0,before-limit);
    if(q.has('since'))return route.fulfill({json:{unchanged:true}});
    if(view==='chat-detail'){
      details.push(before);
      if(details.length===1)return route.fulfill({status:503,json:{error:'test'}});
    }else reads.push([limit,view]);
    return route.fulfill({json:chatHistoryPage({id,engine:'claude',revision:'r1',truncated:start>0,historyBefore:start,messageCount:18,messages:messages.slice(start,before)},view)});
  });
  await page.evaluate(async()=>{await openSessionChat('saved-0');});
  assert.deepEqual(reads,[[6,'chat']]);
  assert.equal(await page.locator('.chat-transcript > article.chat-message').count(),6);
  assert.deepEqual(details,[]);
  const expand=idx=>page.evaluate(i=>{
    const row=document.querySelectorAll('.chat-tool')[i];
    row.open=true;row.populateForSearch();
  },idx);
  await expand(0);
  await page.waitForFunction(()=>document.querySelector('.chat-tool-output')?.textContent.includes('读取失败'));
  await page.evaluate(()=>{document.querySelector('.chat-tool').open=false;});
  await expand(0);await expand(1);
  await page.waitForFunction(()=>document.querySelectorAll('.chat-tool-output')[1]?.textContent.length===3000);
  assert.deepEqual(details,[18,18]);
  await page.locator('#chat-older').scrollIntoViewIfNeeded();
  await page.waitForFunction(()=>document.querySelector('.chat-image-gallery img')?.naturalWidth===1);
  assert.deepEqual(details,[18,18,13]);
  await page.locator('.chat-image-gallery button').click();
  await page.locator('.chat-image-dialog[open]').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#chat-older').click();
  await page.waitForFunction(()=>chatView.messages.length===18);
  assert.deepEqual(reads,[[6,'chat'],[12,'chat']]);
  assert.equal(await page.locator('#chat-older').count(),0);
  assert.deepEqual(errors,[]);
});

test('live Markdown reuses stable paragraphs and matches full rendering across edits, fences and completion', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,errors}=await launch(t);
  const result=await page.evaluate(async()=>{
    const turn=createChatTurn(chatView,'test',[],'stream-test');
    const paint=async text=>{
      turn.answer.text=text;turn.paint();await new Promise(requestAnimationFrame);
      return turn.node.innerHTML===md(text,'',undefined,chatView.sessionId);
    };
    const prefix='## 标题\n\n一段 **文字**\n\n- one\n- two\n\n'.repeat(115);
    const matches=[await paint(prefix+'a')];
    const first=turn.node.firstElementChild;
    for (const tail of ['ab','abc\n\nmore','abc\n\nmore text','abc\n\n| a | b |\n|---|---|\n| 1 | 2 |']) matches.push(await paint(prefix+tail));
    const reused=first===turn.node.firstElementChild;
    for (const text of ['rewrite','<img onerror=boom>\n\n'+prefix+'next',prefix+'![QR](test)']) matches.push(await paint(text));
    await paint(prefix+'```js\nconst v=1;\n\nmore');
    const fence=turn.node.querySelector('pre code')?.textContent;
    await paint(prefix+'final');
    turn.finish();
    return {matches,reused,fence,final:turn.node.innerHTML===md(prefix+'final',chatView.sessionId,undefined,chatView.sessionId)};
  });
  assert.ok(result.matches.every(Boolean),JSON.stringify(result));
  assert.ok(result.reused);
  assert.equal(result.fence,'const v=1;\n\nmore');
  assert.ok(result.final);
  assert.deepEqual(errors,[]);
});

for (const engine of ['claude','codex','deepseek','antigravity']) {
  test(engine+' keeps the live work log visible until the entire answer settles', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
    const {page,send,errors}=await openLiveTurn(t,engine);
    const row=page.locator('article.assistant'), body=row.locator('.chat-message-body');
    const work=row.locator('.chat-tool-trace');
    await send('text',{text:'第一步，检查配置。',...(engine==='codex'&&{codexPhase:'commentary'})});
    await send('tool',{id:'first-tool',name:'Read',input:{description:'读取配置',path:'private-file'}});
    await send('tool_result',{id:'first-tool',output:'private-output'});
    await send('text',{text:'\n\n第二步，对照结果。',...(engine==='codex'&&{codexPhase:'commentary'})});
    await send('tool',{id:'second-tool',name:'WebSearch',input:{query:'private-query'}});
    await page.waitForFunction(()=>document.querySelectorAll('.chat-tool').length===2);
    await page.waitForFunction(()=>document.querySelector('.chat-tool-trace[open]')?.innerText.includes('第二步'));
    assert.equal(await work.evaluate(w=>w.open),true);
    assert.match(await row.innerText(),/已工作.*第一步.*Read|已工作.*第一步.*读取配置/s);
    assert.doesNotMatch(await row.innerText(),/private-/);
    await send('permission',{id:'permit',tool:'WebSearch',input:{}});
    assert.match(await row.innerText(),/等待授权/);
    await send('permission_resolved',{id:'permit',behavior:'allow'});
    await send('tool_result',{id:'second-tool',output:'private-output'});
    await send('text',{text:'\n\n最终答复。',...(engine==='codex'&&{codexPhase:'final_answer'})});
    await send('text',{text:'\n\n保留第二段。'});
    await body.locator('p').nth(1).waitFor();
    assert.match(await row.innerText(),/第一步.*第二步.*最终答复.*保留第二段/s);
    assert.equal(await work.evaluate(w=>w.open),true);
    await send('done',{durationMs:104000});
    await row.locator('.chat-activity').waitFor({state:'detached'});
    assert.equal(await work.evaluate(w=>w.open),false);
    assert.doesNotMatch(await row.innerText(),/第一步|第二步|private-/);
    assert.match(await row.innerText(),/工作了 1 分 44 秒.*最终答复.*保留第二段/s);
    await work.locator(':scope > summary').press('Enter');
    assert.match(await row.innerText(),/第一步.*第二步.*最终答复/s);
    assert.deepEqual(errors,[]);
  });
}

test('Claude lists every distinct command without prose or a duplicate background row', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,send,errors}=await openLiveTurn(t,'claude');
  const row=page.locator('article.assistant');
  for(const id of ['A','B','C','D']) {
    await send('tool',{id,name:'Bash',input:{},partial:true});
    await send('tool',{id,name:'Bash',input:{command:'secret command '+id,description:'检查项目 '+id}});
    if (id==='C') await send('status',{kind:'background_task',id:'worker',toolId:id,state:'running'});
  }
  await send('status',{kind:'output_usage',responseId:'m1',outputTokens:2125});
  await page.waitForFunction(()=>document.querySelectorAll('.chat-tool').length===4);
  await row.locator('.turn-log .chat-tool').nth(3).waitFor();
  const visible=await visibleText(page,'article.assistant');
  assert.match(visible,/检查项目 A.*检查项目 B.*检查项目 C.*检查项目 D/s);
  assert.doesNotMatch(visible,/已启动 4|4 个并行|2125 tokens|后台命令|secret/);
  assert.equal(await row.locator('.chat-activity-dots:visible').count(),1);
  await send('tool_result',{id:'A',output:'secret result'});
  assert.match(await row.innerText(),/检查项目 A.*检查项目 D/s);
  await send('status',{kind:'background_task',id:'worker',toolId:'C',state:'completed'});
  for(const id of ['B','C','D'])await send('tool_result',{id,output:'ok'});
  await send('text',{text:'全部完成'});
  await send('done',{durationMs:60000});
  await row.locator('.chat-activity').waitFor({state:'detached'});
  assert.match(await row.innerText(),/工作了 1 分 0 秒.*全部完成/s);
  assert.doesNotMatch(await row.innerText(),/后台命令|检查项目/);
  assert.deepEqual(errors,[]);
});

test('A history refresh keeps unfinished work readable until the whole turn ends', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,errors}=await launch(t);
  await page.evaluate(()=>{
    stopRoutePoll();
    const box=document.querySelector('#chat-messages').firstElementChild;
    for (const engine of ['codex','claude','deepseek','antigravity']) {
      for (const pending of [true,false]) {
        const text='earlier\n\nanswer';
        const parts=[{start:0,toolsBefore:0,phase:'commentary'},{start:9,toolsBefore:1,phase:'final_answer'}];
        const msg={role:'assistant',text,tools:[{id:'one',name:'Read',state:'done'}],durationMs:1800,
          ...(engine==='codex'?{codexMessages:parts}:{workMessages:parts}),
          ...(engine==='claude'?{claudeActivity:{phase:pending?'thinking':'finished'}}:{workPending:pending})};
        appendChatMessage(box,'assistant',text,msg,engine,true);
      }
    }
  });
  const opened=await page.locator('.chat-tool-trace').evaluateAll(rows=>rows.map(r=>r.open));
  assert.deepEqual(opened,[true,false,true,false,true,false,true,false]);
  assert.equal(await page.locator('article.assistant[aria-busy=true]').count(),0,'pending history alone cannot claim a live connection');
  assert.deepEqual(errors,[]);
});

test('legacy Claude peer envelopes keep page offsets without rendering user bubbles', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,errors}=await launch(t);
  const result=await page.evaluate(()=>{
    const root=document.createElement('div');
    document.body.append(root);
    const text='<agent-message from="a0123456789abcdef">\ninternal note\n</agent-message>';
    const peer={role:'user',source:'cli',relayMessageId:crypto.randomUUID?.()||'demo',text};
    for(const row of [peer,{...peer,source:'feishu'},{...peer,source:undefined},{...peer,text:'解释 '+text},{...peer,text:'真实追问'}])
      appendChatMessage(root,'user',row.text,row,'claude',true);
    return [root.children.length,root.querySelectorAll('.user').length,root.firstChild.hidden,root.firstChild.textContent,root.lastChild.textContent.includes('真实追问')];
  });
  assert.deepEqual(result,[5,4,true,'',true]);
  assert.deepEqual(errors,[]);
});
