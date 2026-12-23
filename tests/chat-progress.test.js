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
  const html = require(root+'/http/panel-themes').loadPanelThemes(path.join(root,'themes')).render(read('index.html'));
  const engines = ['codex','claude','deepseek'].map(id => ({id,label:id,capabilities:{accounts:true,images:true}}));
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
  await page.waitForFunction(s => document.querySelector(s)?.innerText.trim(), selector);
  return row.innerText();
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
  assert.match(await row.innerText(),/Bash.*2/);
  assert.doesNotMatch(await row.innerText(),/private/);
  await send('permission',{id:'permit',tool:'Bash',input:{}});
  assert.match(await row.innerText(),/等待授权/);
  await send('permission_resolved',{id:'permit',behavior:'allow'});
  assert.match(await row.innerText(),/Bash/);
  await send('tool_result',{id:'b',output:'private'});
  assert.match(await row.innerText(),/Read/);
  await send('tool_result',{id:'a',isError:true});
  assert.match(await row.innerText(),/Read.*失败/);
  for(const [responseId,outputTokens] of [['a',12],['a',15],['b',3]]) await send('status',{kind:'output_usage',responseId,outputTokens});
  assert.match(await row.innerText(),/18 tokens/);
  await send('warning',{kind:'upstream_retry',httpStatus:503,warning:'retry'});
  assert.match(await row.innerText(),/等待模型响应/);
  for (const [id,description] of [['c','检查部署'],['d','运行测试'],['e','核对日志']]) {
    await send('tool',{id,name:'Bash',input:{description,command:'private',run_in_background:true}});
    await send('status',{kind:'background_task',id:'task-'+id,toolId:id,state:'running'});
    await send('tool_result',{id,taskReceipt:{backgroundTaskId:'task-'+id}});
  }
  const taskStatus=(id,state)=>send('status',{kind:'background_task',id:'task-'+id,state});
  await taskStatus('e','failed');
  assert.equal(await page.locator('.chat-tool-trace + .chat-message-body ~ .chat-activity ~ .reply-commands').count(),1);
  await send('done',{finalText:'最终答复'});
  await row.waitFor({state:'detached'});
  assert.equal(await visibleAnswer(page),'最终答复');
  const summary = page.locator('.reply-commands > summary');
  assert.equal(await page.locator('.chat-message-body ~ .reply-commands').count(),1);
  assert.equal(await page.locator('.reply-tasks').count(),0);
  assert.match(await summary.innerText(),/后台命令.*3/);
  assert.match(await summary.innerText(),/2 执行中/);
  assert.match(await summary.innerText(),/1 失败/);
  assert.doesNotMatch(await summary.innerText(),/private/);
  await taskStatus('d','completed');
  assert.match(await summary.innerText(),/1 执行中/);
  await summary.tap();
  await page.locator('.reply-commands details').first().waitFor();
  assert.match(await page.locator('.reply-commands').innerText(),/检查部署/);
  await taskStatus('c','completed');
  assert.doesNotMatch(await summary.innerText(),/执行中/);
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
        pushData('done',{messageId:'q',timestamp:'2026-12-18T01:00:01Z'});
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
    pushData('done',{autonomous:true,finalText:'extra',timestamp:'2026-12-18T01:01:10Z'});
    pushData('replay_end',{});
    window.flushed=true;
  });
  await reply.waitFor();
  assert.match(await visibleAnswer(page),/^initial\s+extra$/);
  await page.waitForFunction(()=>chatView.followRevision==='latest');
  // Following the native revision replaces the whole article after the first paint.
  assert.equal(await page.evaluate(()=>chatView.messages.at(-1).durationMs),70000);
  assert.match(await visibleText(page,'.assistant .chat-message-meta'),/1分10秒/);
  assert.equal(await page.locator('.chat-tool').count(),2);
  assert.match(await visibleText(page,'.reply-commands > summary'),/执行中/);
  await page.evaluate(()=>pushData('status',{kind:'background_task',id:'work',toolId:'a',state:'completed'}));
  await page.waitForFunction(()=>document.querySelector('.reply-commands')?.dataset.state==='completed');
  await page.locator('.reply-commands > summary').tap();
  await page.locator('.reply-commands details').first().waitFor();
  assert.match(await visibleText(page,'.reply-commands > summary'),/已完成/);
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
  await page.waitForFunction(()=>document.querySelector('.assistant .chat-message-body')?.innerText.includes('before after'));
  assert.match(await replies.first().locator('.chat-activity').textContent(),/Read/);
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
  assert.equal(await trace.locator('.chat-tool-model').evaluate(el=>el.getClientRects().length),1,'wrap the model label as a unit');
  await page.evaluate(()=>applyFontScale(100));
  assert.ok(await trace.evaluate(el=>el.clientHeight>=44));
  await summary.tap();
  assert.match(await summary.innerText(),/1 已完成/);
  const first=group.locator('details').first();
  await first.waitFor();
  assert.match(await first.innerText(),/[6-9]s/);
  await first.locator('summary').tap();
  await task('one','failed',{durationMs:8000,exitCode:2,detail:'<b>check failed</b>'});
  assert.match(await first.innerText(),/8s/);
  assert.match(await first.innerText(),/退出码 2/);
  assert.match(await first.innerText(),/check failed/);
  assert.equal(await first.locator('b').count(),0);
  await send('text',{text:'answer'});await send('done',{});
  await page.locator('.chat-activity').waitFor({state:'detached'});
  assert.deepEqual(errors,[]);
  assert.equal(await visibleAnswer(page),'answer');
  assert.equal(await group.locator('details').count(),2);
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

test('command-only history stays below the answer and never counts shells as agents', {skip:!process.env.CHAT_WINDOW_CHROME}, async t=>{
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
  const commands=article.locator('.chat-tool-trace + .chat-message-body ~ .reply-commands');
  assert.equal(await article.locator('.reply-tasks').count(),0);
  assert.equal(await commands.count(),1);
  const header=commands.locator(':scope > summary');
  await header.scrollIntoViewIfNeeded();
  await header.waitFor();
  assert.match(await header.innerText(),/后台命令.*28/);
  assert.ok(await header.locator(':scope > span').evaluate(e=>e.scrollWidth<=e.clientWidth+1),'show the complete command count');
  assert.equal(await header.locator('small').isVisible(),false);
  assert.doesNotMatch(await header.innerText(),/子 Agent|hidden/);
  assert.equal(await commands.locator('details').count(),0);
  await header.press('Enter');
  await commands.locator('details').first().waitFor();
  assert.equal(await commands.locator('details').count(),28);
  assert.deepEqual(await commands.locator('details summary > span').allTextContents(),Array(28).fill('node --test'));
  assert.match(await header.innerText(),/26 已完成/);
  assert.match(await header.innerText(),/2 失败/);
  assert.doesNotMatch(await commands.innerText(),/export|hidden/);
  const list=commands.locator(':scope > div');
  assert.ok(await list.evaluate(e=>e.scrollHeight>e.clientHeight && e.scrollWidth<=e.clientWidth+1));
  await commands.locator('details summary').last().tap();
  assert.match(await commands.locator('details').last().innerText(),/result 27/);
  assert.equal(await article.locator('.chat-tool-trace').evaluate(e=>e.open),false);
  assert.deepEqual(errors,[]);
});

test('a command with only a shell ID gains its safe name in place when the result arrives', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,send,errors}=await openLiveTurn(t,'codex');
  const update=(state,name)=>send('status',{kind:'codex_task',task:{key:'cmd',id:'shell:42',kind:'background',state,name}});
  await update('running','');
  const group=page.locator('.reply-commands');
  await group.locator(':scope > summary').tap();
  const title=group.locator('details summary > span');
  assert.equal(await title.textContent(),'Shell #42');
  await title.tap();
  await update('completed','D=/private/folder; export MY_KEY="fake;secret"; /usr/bin/gh run watch 987 --token hidden');
  await page.waitForFunction(()=>document.querySelector('.reply-commands')?.dataset.state==='completed');
  assert.equal(await title.textContent(),'gh run watch');
  assert.equal(await group.locator('details[open]').count(),1);
  assert.doesNotMatch((await group.locator('summary').allTextContents()).join(' '),/private|secret|987|token|hidden/);
  await title.tap();
  await page.setViewportSize({width:320,height:812});
  await page.evaluate(()=>applyFontScale(150));
  assert.ok(await title.evaluate(s=>s.clientWidth>=s.scrollWidth-1 && s.parentElement.clientHeight>=44),'read the whole program and action on a narrow phone');
  assert.ok(await group.evaluate(g=>g.scrollWidth<=g.clientWidth+1));
  assert.deepEqual(errors,[]);
});

test('live agent and background states stay independent in either source and language', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,send,errors}=await openLiveTurn(t,'codex');
  const update=(kind,state)=>send('status',{kind:'codex_task',task:{key:kind,id:kind,kind,state,name:kind==='agent'?'检查文档':'private command',startedAt:Date.now()-3000}});
  await update('background','running');
  await send('tool',{id:'a',name:'exec',input:{}});
  await update('agent','running');
  const agent=page.locator('.reply-tasks'), cmd=page.locator('.reply-commands');
  assert.match(await visibleText(page,'.reply-tasks > summary'),/子 Agent 1/);
  assert.match(await agent.innerText(),/检查文档/);
  assert.match(await visibleText(page,'.reply-commands > summary'),/后台命令.*1/);
  assert.ok(await cmd.locator(':scope > summary > span').evaluate(e=>e.scrollWidth<=e.clientWidth+1));
  assert.equal(await page.locator('.chat-tool-trace + .chat-message-body ~ .chat-activity ~ .reply-commands').count(),1);
  assert.equal(await page.locator('.chat-message-body ~ .reply-activity').count(),2);
  await agent.locator('summary').first().tap();
  await update('background','failed');
  assert.equal(await cmd.getAttribute('data-state'),'failed');
  assert.equal(await agent.getAttribute('data-state'),'running');
  assert.doesNotMatch(await agent.innerText(),/失败|private|后台命令/);
  await cmd.locator('summary').first().tap();
  await update('agent','completed');
  assert.equal(await agent.getAttribute('data-state'),'completed');
  assert.equal(await cmd.getAttribute('data-state'),'failed');
  assert.ok(await agent.evaluate(e=>e.open));
  await page.evaluate(()=>{
    const turn=chatView.run.turns.get('first');
    ChatInsights.replyTasks(turn.node,turn.answer,chatView,(_,en)=>en);
  });
  assert.match(await agent.innerText(),/Subagents? 1/);
  assert.match(await cmd.innerText(),/Background commands/);
  await page.evaluate(()=>{
    const turn=chatView.run.turns.get('first');
    document.documentElement.style.fontSize='24px';
    for(const group of turn.article.querySelectorAll('.reply-activity')) group.style.width='224px';
    ChatInsights.replyTasks(turn.node,turn.answer,chatView,(_zh,_en,ja)=>ja);
  });
  assert.match(await cmd.innerText(),/バックグラウンドコマンド/);
  for(const group of [cmd,agent]) assert.ok(await group.evaluate(e=>e.scrollWidth<=e.clientWidth+1),'narrow split with large text');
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
  assert.match(await replies.first().innerText(),/Bash 已完成/);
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
  assert.match(await replies.nth(1).innerText(),/combined answer/);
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
