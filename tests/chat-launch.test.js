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
    if (url === '/api/chat' && req.method()==='POST') {
      sent.push(req.postDataJSON());
      return route.fulfill({status:400,json:{error:'fixture'}});
    }
    if (url.startsWith('/api/')) return route.fulfill({json:{items:[],routes:{},accounts:[]}});
    if (url.endsWith('.js') || url.endsWith('.css')) return route.fulfill({path:path.join(root,url)});
    return route.abort();
  });
  await page.goto('http://panel.test/sessions',{waitUntil:'domcontentloaded'});
  await page.evaluate(async()=>{await initialEngineLoad; applyTheme('paper'); startChatDraft();});
  const row = page.locator('.chat-compose-footer #chat-effort-row');
  const button = row.locator('.panel-select-trigger');
  const settings = page.locator('#chat-settings-panel');
  assert.equal(await settings.isHidden(),true);
  await button.focus();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  assert.equal(await row.locator('select').inputValue(),'xhigh');
  release();
  await page.waitForFunction(()=>document.querySelector('#chat-model').modelDefault?.id==='demo-model');
  assert.equal(await row.locator('select').inputValue(),'xhigh');
  const lookups = await page.locator('#chat-model').evaluate(select=>select.modelsRequest);
  resolveMachine();
  await page.waitForFunction(()=>document.querySelector('#chat-machine').value==='local');
  assert.ok(await page.evaluate(()=>document.querySelector('#chat-model').modelDefault.key===chatCatalogKey(chatView)));
  assert.equal(await page.locator('#chat-model').evaluate(select=>select.modelsRequest),lookups);
  const change = async engine => {
    await page.locator('#chat-engine-picker + button').tap();
    await page.getByRole('option',{name:engine,exact:true}).tap();
  };
  await page.setViewportSize({width:375,height:740});
  await change('deepseek');
  assert.ok(await row.isHidden());
  await change('claude');
  assert.equal(await row.locator('select').inputValue(),'');
  await page.waitForFunction(()=>document.querySelector('#chat-effort-row .panel-select-value').textContent==='medium');
  assert.equal(await row.locator('select').inputValue(),'', 'a displayed default must remain inherited');
  await button.tap();
  await page.getByRole('option',{name:'high',exact:true}).tap();
  await change('codex');
  assert.equal(await row.locator('select').inputValue(),'xhigh');
  const before = await page.locator('#chat-form').boundingBox();
  await page.locator('#chat-settings-toggle').tap();
  assert.ok(await settings.isVisible());
  assert.deepEqual(await page.locator('#chat-form').boundingBox(),before);
  await page.keyboard.press('Escape');
  assert.ok(await settings.isHidden());
  await page.locator('#chat-prompt').fill('test');
  await page.evaluate(async () => { applyFontScale(150); await setLang('en',false); });
  assert.match(await button.getAttribute('aria-label'),/Reasoning effort.*xhigh/);
  assert.equal(await page.locator('#chat-prompt').inputValue(),'test');
  const rect = await button.boundingBox();
  assert.ok(rect.x >= 0 && rect.x+rect.width <= 375);
  await Promise.all([page.waitForResponse('**/api/chat'),page.locator('#chat-send').tap()]);
  assert.deepEqual(sent.map(({engine,effort})=>[engine,effort]),[['codex','xhigh']]);
});
