const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname,'..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

// Run the actual launch page against a local fixture. No login or model traffic.
test('browser: live progress survives text and parallel tools', {skip:!process.env.CHAT_WINDOW_CHROME}, async t => {
  const browser = await require('playwright').chromium.launch({executablePath:process.env.CHAT_WINDOW_CHROME});
  t.after(() => browser.close());
  const page = await browser.newPage({hasTouch:true,isMobile:true,viewport:{width:375,height:812}});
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
  await page.evaluate(()=>{
    chatView.engine='claude';chatView.sessionId='saved-0';chatView.messages=[];renderChat();
    const originalFetch=window.fetch;
    window.fetch=(path,...args)=>{
      if(path!=='/api/chat')return originalFetch(path,...args);
      return Promise.resolve(new Response(new ReadableStream({start(controller){
        window.pushData=(type,data)=>controller.enqueue(new TextEncoder().encode('event: '+type+'\ndata: '+JSON.stringify(data)+'\n\n'));
      }})));
    };
    const turn=createChatTurn(chatView,'测试',[],'first');
    streamChat(chatView,{turn,prompt:'测试',images:[],model:''});
  });
  await page.waitForFunction(()=>window.pushData);
  const send = (kind, data) => page.evaluate(([kind,data])=>pushData(kind,{messageId:'first',...data}),[kind,data]);
  await send('meta',{jobId:'job',sessionId:'saved-0',engine:'claude',machineId:'mac'});
  await send('turn',{id:'first'});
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
  for (const theme of ['dark','light','paper']) {
    await page.evaluate(theme=>applyTheme(theme),theme);
    assert.ok(await saved.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  }
  assert.deepEqual(errors,[]);
  assert.match(await saved.innerText(),/Read.*未收到结果/);
  assert.match(await saved.innerText(),/未收到文字回复/);
  assert.equal(await saved.locator('.chat-message-body').innerText(),'');
});
