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
async function visibleAnswer(page) {
  const body = page.locator('.assistant .chat-message-body');
  const text = await body.textContent();
  assert.ok(text.trim(), 'the CLI answer must be written when the activity ends');
  await body.waitFor({state:'visible'});
  await page.waitForFunction(() => document.querySelector('.assistant .chat-message-body')?.innerText.trim());
  return body.innerText();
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
  await send('done',{finalText:'最终答复'});
  await row.waitFor({state:'detached'});
  assert.equal(await page.locator('.assistant .chat-message-body').innerText(),'最终答复');
  const summary = page.locator('.reply-tasks > summary');
  assert.match(await summary.innerText(),/2 执行中/);
  assert.match(await summary.innerText(),/1 失败/);
  assert.doesNotMatch(await summary.innerText(),/private/);
  await taskStatus('d','completed');
  assert.match(await summary.innerText(),/检查部署/);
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
  assert.match(await reply.innerText(),/^initial\s+extra$/);
  await page.waitForFunction(()=>chatView.followRevision==='latest');
  assert.match(await page.locator('.assistant .chat-message-meta').innerText(),/1分10秒/);
  assert.equal(await page.locator('.chat-tool').count(),2);
  assert.match(await page.locator('.reply-tasks > summary').innerText(),/执行中/);
  await page.evaluate(()=>pushData('status',{kind:'background_task',id:'work',toolId:'a',state:'completed'}));
  await page.waitForFunction(()=>document.querySelector('.reply-tasks > summary')?.innerText.includes('已完成'));
  assert.equal(await reply.count(),1);
  assert.deepEqual(errors,[]);
});
