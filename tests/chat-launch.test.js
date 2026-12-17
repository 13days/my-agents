const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

// Run the actual launch page against a local fixture. No login or model traffic.
test('browser: new chat exposes effort before discovery and submits it on the first turn', {skip:!process.env.CHAT_WINDOW_CHROME}, async t => {
  const browser = await require('playwright').chromium.launch({executablePath:process.env.CHAT_WINDOW_CHROME});
  t.after(() => browser.close());
  const page = await browser.newPage({hasTouch:true});
  page.setDefaultTimeout(5000);
  const html = require('../http/panel-themes').loadPanelThemes(path.join(root,'themes')).render(read('index.html'));
  const engines = ['codex','claude','deepseek'].map(id => ({id,label:id,capabilities:{accounts:true,images:true}}));
  const sent = [];
  let release, resolveMachine;
  const workspaces = new Promise(resolve => {resolveMachine=resolve;});
  const discovery = new Promise(resolve => {release=resolve;});
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()).pathname;
    if (url === '/sessions') return route.fulfill({contentType:'text/html',body:html});
    if (url === '/api/engines') return route.fulfill({json:{engines,default:'codex'}});
    if (url === '/api/proxy/models') {
      await discovery;
      return route.fulfill({json:{sharedDefault:'demo-model',preferredEffort:'medium',models:[{id:'demo-model'}]}});
    }
    if (url === '/api/workspaces') {
      await workspaces;
      return route.fulfill({json:{selfId:'local',config:{projects:[]},machines:[{id:'local',online:true}]}});
    }
    if (url.endsWith('/model-state')) return route.fulfill({json:{sessionId:'saved',engine:'codex',mode:'panel',effort:'medium'}});
    if (url === '/api/chat' && req.method()==='POST') {
      sent.push(req.postDataJSON());
      if (sent.length > 1) return route.fulfill({status:503,json:{error:'thread-store conflict: thread saved already has an active writer'}});
      return route.fulfill({status:400,json:{error:'fixture'}});
    }
    if (url.startsWith('/api/')) return route.fulfill({json:{items:[],routes:{},accounts:[]}});
    if (url.endsWith('.js') || url.endsWith('.css')) return route.fulfill({path:path.join(root,url)});
    return route.abort();
  });
  await page.goto('http://panel.test/sessions',{waitUntil:'domcontentloaded'});
  await page.evaluate(async()=>{await initialEngineLoad; applyTheme('paper'); startChatDraft();});
  const view = page.locator('.chat-dock .composer-line');
  const button = view.locator('#chat-quick-effort + button');
  const settings = page.locator('#chat-settings-panel');
  const controls = () => view.locator('.composer-picker, .chat-compose-footer > button').evaluateAll(nodes =>
    nodes.map(node => node.dataset.picker || node.id || node.previousElementSibling?.id));
  const initial = await controls();
  assert.deepEqual(initial.slice(0,5),['location','project','model','chat-quick-effort','route']);
  assert.equal(await page.locator('#chat-settings-toggle').count(),0);
  assert.ok(await page.locator('#chat-trail').isVisible());
  assert.equal(await settings.isHidden(),true);
  await button.focus();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('#chat-effort').inputValue(),'xhigh');
  release();
  await page.waitForFunction(()=>document.querySelector('#chat-model').modelDefault?.id==='demo-model');
  assert.equal(await page.locator('#chat-effort').inputValue(),'xhigh');
  const lookups = await page.locator('#chat-model').evaluate(select=>select.modelsRequest);
  resolveMachine();
  await page.waitForFunction(()=>document.querySelector('#chat-machine').value==='local');
  assert.ok(await page.evaluate(()=>document.querySelector('#chat-model').modelDefault.key===chatCatalogKey(chatView)));
  assert.equal(await page.locator('#chat-model').evaluate(select=>select.modelsRequest),lookups);
  const change = async engine => {
    await page.locator('#chat-trail [data-field="chat-engine-picker"]').tap();
    await page.locator('#chat-engine-picker + button').tap();
    await page.getByRole('option',{name:engine,exact:true}).tap();
  };
  await page.setViewportSize({width:375,height:740});
  await change('deepseek');
  assert.ok(await button.isHidden());
  await change('claude');
  assert.equal(await page.locator('#chat-effort').inputValue(),'');
  await page.waitForFunction(()=>document.querySelector('#chat-quick-effort + button').textContent.includes('medium'));
  assert.equal(await page.locator('#chat-effort').inputValue(),'', 'a displayed default must remain inherited');
  await button.tap();
  await page.getByRole('option',{name:'high',exact:true}).tap();
  await change('codex');
  assert.equal(await page.locator('#chat-effort').inputValue(),'xhigh');
  const before = await page.locator('#chat-form').boundingBox();
  await page.locator('#chat-location').tap();
  assert.ok(await page.locator('#chat-launch-folder').isHidden());
  await page.locator('#chat-project').tap();
  assert.ok(await page.locator('#chat-launch-folder').isVisible());
  assert.ok(await page.locator('#chat-create-project').isVisible());
  await page.locator('#chat-location').tap();
  assert.ok(await page.locator('#chat-workspace').isVisible());
  assert.ok(await settings.isVisible());
  assert.deepEqual(await page.locator('#chat-form').boundingBox(),before);
  await page.keyboard.press('Escape');
  await settings.waitFor({state:'hidden'});
  await view.locator('[data-picker="model"]').tap();
  assert.ok(await page.locator('#chat-effort-row').isVisible());
  await page.locator('#chat-effort + button').tap();
  await page.getByRole('option',{name:'low',exact:true}).tap();
  assert.equal(await page.locator('#chat-quick-effort').inputValue(),'low');
  await button.tap();
  await settings.waitFor({state:'hidden'});
  await page.getByRole('option',{name:'xhigh',exact:true}).tap();
  await view.locator('[data-picker="route"]').tap();
  assert.ok(await page.locator('#chat-route + button').isVisible());
  await page.locator('#chat-prompt').fill('test');
  await settings.waitFor({state:'hidden'});
  await page.evaluate(async () => { applyFontScale(150); await setLang('en',false); });
  assert.match(await button.getAttribute('aria-label'),/Reasoning effort.*xhigh/);
  assert.equal(await page.locator('#chat-prompt').inputValue(),'test');
  const prompt = page.locator('#chat-prompt');
  await prompt.press('Enter');
  assert.equal(await prompt.inputValue(),'test\n');
  assert.equal(sent.length,0);
  assert.equal(await prompt.getAttribute('enterkeyhint'),'enter');
  await page.keyboard.insertText('second');
  const rect = await button.boundingBox();
  assert.ok(rect.x >= 0 && rect.x+rect.width <= 375);
  await Promise.all([page.waitForResponse('**/api/chat'),page.locator('#chat-send').tap()]);
  assert.equal(sent[0].prompt,'test\nsecond');
  assert.deepEqual(sent.map(({engine,effort})=>[engine,effort]),[['codex','xhigh']]);
  await page.evaluate(()=>{
    chatView = {sessionId:'saved',engine:'codex',machineId:'local',messages:[]};
    renderChat();
  });
  await page.waitForFunction(()=>document.querySelector('#chat-quick-effort').value==='medium');
  assert.deepEqual(await controls(),initial.filter(key=>key!=='project'));
  assert.ok(await button.isVisible());
  await prompt.fill('续聊');
  await prompt.press('Enter');
  assert.equal(await prompt.inputValue(),'续聊\n');
  assert.equal(sent.length,1);
  await prompt.fill('review this change');
  await page.locator('#chat-send').tap();
  const recovery = page.locator('#chat-status button');
  await recovery.waitFor({state:'visible'});
  assert.equal(await prompt.inputValue(),'review this change');
  assert.doesNotMatch(await page.locator('#chat-status').innerText(),/503|active writer/);
  await recovery.tap();
  assert.equal(await page.locator('#dup-note').inputValue(),'review this change');
  assert.equal(await page.locator('#dup-submit').innerText(),'Create copy and send');
  await page.locator('#dup-cancel').tap();
  assert.equal(sent.length,2);
  assert.equal(await prompt.inputValue(),'review this change');
  // A terminal attachment keeps the toolbar aligned without a stop action.
  for (const width of [320, 380, 430]) {
    await page.setViewportSize({width,height:740});
    for (const scale of [85,100,150]) {
      const layout = await view.evaluate((line,size) => {
        applyFontScale(size);
        const stop = line.querySelector('#chat-stop');
        const previous = chatView.run;
        chatView.run = {nativeAttached:true,metaSeen:true,jobId:'native',abort:new AbortController(),turns:new Map([['one',{id:'one'}]])};
        updateChatStopControl(chatView);
        chatView.run = previous;
        const status = line.querySelector('#chat-status');
        status.textContent = 'Thinking · 34s'; status.dataset.activity = 'running';
        const buttons = [...line.querySelectorAll('.composer-picker, .chat-compose-footer > button')].filter(b=>b.offsetWidth);
        const rects = buttons.map(b=>b.getBoundingClientRect());
        return { hidden:stop.hidden && !stop.offsetWidth,
          aligned:rects.every(r=>Math.abs(r.top+r.height/2-rects[0].top-rects[0].height/2)<1),
          clear:rects.every((r,i)=>!i || r.left >= rects[i-1].right-.5),
          inside:rects.at(-1).right <= line.getBoundingClientRect().right };
      },scale);
      assert.deepEqual(layout,{hidden:true,aligned:true,clear:true,inside:true},JSON.stringify({width,scale,layout}));
    }
  }
  // Check actual hit areas, including when stop and queue are visible together.
  await page.setViewportSize({width:320,height:740});
  for (const scale of [85,100,150]) {
    const overlaps = await view.evaluate((line, size) => {
      applyFontScale(size);
      const stop = line.querySelector('#chat-stop'), send = line.querySelector('#chat-send');
      stop.hidden = false; stop.className = 'btn stop-icon';
      send.classList.remove('send-icon'); send.querySelector('span').textContent = 'Queue';
      const rects = Array.from(line.querySelectorAll('.composer-picker, .chat-compose-footer > button'))
        .filter(btn => btn.offsetWidth).map(btn => btn.getBoundingClientRect());
      return rects.some((rect,i)=>i && rect.left < rects[i-1].right - .5 && rect.top < rects[i-1].bottom - .5);
    },scale);
    assert.equal(overlaps,false);
  }
  await page.evaluate(()=>{chatView.modelState.mode='terminal';paintChatModel(chatView);});
  assert.ok(await button.isHidden());
});
