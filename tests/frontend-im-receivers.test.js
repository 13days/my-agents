const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');

// Real panel, isolated network. The fixture, not the browser, decides who takes over.
test('browser: independent IM receiver preferences, takeover, failback and existing bot settings', {skip: !process.env.CHAT_WINDOW_CHROME}, async t => {
  const browser = await require('playwright').chromium.launch({executablePath: process.env.CHAT_WINDOW_CHROME});
  t.after(() => browser.close());
  const page = await browser.newPage({locale:'zh-CN', hasTouch:true, viewport:{width:1200, height:900}});
  page.setDefaultTimeout(6500);
  const errors = [], writes = [];
  page.on('pageerror', e => errors.push(e.message));
  const html = require('../http/panel-themes').loadPanelThemes(path.join(root, 'themes')).render(fs.readFileSync(path.join(root,'index.html'), 'utf8'));
  const engines = [{id:'claude', label:'Claude Code', capabilities:{}}];
  const machines = [{id:'a',label:'Alpha',online:false}, {id:'b',label:'Beta',online:true}, {id:'c',label:'LongName'.repeat(12),online:true}];
  const receivers = {enabled:true, defaultMachine:'a', feishu:'', wecom:'b', active:{feishu:'b',wecom:'b'}, machines};
  let denied = false, missing = false, botDown = false;
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url()).pathname;
    if (url === '/im') return route.fulfill({contentType:'text/html', body:html});
    if (url === '/api/engines') return route.fulfill({json:{engines, default:'claude'}});
    if (url === '/api/feishu' && botDown) return route.fulfill({status:503,json:{error:'offline'}});
    if (url === '/api/feishu') return route.fulfill({json:{phase:'connected', runtime:{}, cluster:{leader:'wrong'}, execution:{machines}, config:{domain:'feishu',defaultEngine:'claude',defaultMachine:'b',defaultProject:'/existing',allowedUserIds:[],allowedChatIds:[],hasSecret:true}}});
    if (url === '/api/wecom') return route.fulfill({json:{phase:'connected',receiver:'wrong',config:{botId:'bot',engine:'claude',machineId:'b',allowedUsers:[],worktree:true,hasSecret:true}}});
    if (url === '/api/workspaces') return route.fulfill({json:{selfId:'b',machines,config:{defaultMachine:'b',projects:[]}}});
    if (url === '/api/im-receivers') {
      if (missing) return route.fulfill({status:404,json:{error:'unsupported'}});
      if (request.method() === 'POST') {
        writes.push(request.postDataJSON());
        if (denied) return route.fulfill({status:403,json:{error:'forbidden'}});
        Object.assign(receivers, writes.at(-1));
      }
      return route.fulfill({json:receivers});
    }
    if (url.startsWith('/api/')) return route.fulfill({json:{items:[],models:[],routes:{},accounts:[]}});
    if (url.endsWith('.js') || url.endsWith('.css')) return route.fulfill({path:path.join(root,url)});
    return route.abort();
  });
  page.on('request', req => {
    const url = new URL(req.url()).pathname;
    if (req.method() !== 'GET' && /^\/api\/(cluster|workspaces|feishu|wecom|im-runtime)/.test(url)) errors.push(url);
  });
  await page.goto('http://panel.test/im', {waitUntil:'domcontentloaded'});
  const card = page.locator('.im-receiver'), current = card.locator('[data-receiver-active]');
  const pick = i => card.locator('.panel-select-trigger').nth(i);
  const tapOption = async (i, label) => {
    await pick(i).tap();
    await card.getByRole('option', {name:label}).tap();
    await card.locator('[data-receiver-result]').filter({hasText:/已保存|仅面板主人|Saved|保存しました/}).waitFor();
  };
  await current.filter({hasText:'Beta · 临时接管'}).waitFor();
  assert.match(await pick(0).textContent(), /跟随默认/);
  assert.match(await pick(1).textContent(), /Alpha · 离线/);
  await page.fill('#feishu-project','/draft');
  await page.fill('#feishu-app-secret','unsaved');
  // A recovered node is not yet active until the server reports stable failback.
  machines[0].online = true;
  await page.waitForFunction(() => document.querySelector('#im-receiver-default').selectedOptions[0].text === 'Alpha');
  assert.match(await current.textContent(), /临时接管/);
  receivers.active.feishu = 'a';
  await current.filter({hasText:'当前接收节点：Alpha'}).waitFor();
  assert.doesNotMatch(await current.textContent(), /临时接管/);
  // Focus can scroll the receiver into view in the same frame as open().
  // That already-completed movement must not close a just-positioned menu.
  await pick(0).evaluate(async trigger => {
    const scroller = document.querySelector('#content');
    scroller.scrollTop = scroller.scrollHeight;
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const menu = card.locator('.panel-select-menu:popover-open');
  assert.equal(await menu.count(),1, 'delayed focus scroll closed the keyboard menu');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await card.getByText('已保存',{exact:true}).waitFor();
  assert.ok(await pick(0).evaluate(e => e === document.activeElement));
  // Movement after positioning still dismisses a detached popover.
  await pick(1).press('ArrowDown');
  await menu.waitFor();
  await page.locator('#content').evaluate(el => { el.scrollTop = el.scrollTop > 0 ? 0 : 50; });
  await menu.waitFor({state:'hidden'});
  await tapOption(1, 'Beta');
  assert.deepEqual(writes, [{feishu:'a'}, {defaultMachine:'b'}]);
  assert.equal(await page.inputValue('#feishu-default-machine'), 'b');
  assert.equal(await page.inputValue('#feishu-project'), '/draft');
  assert.equal(await page.inputValue('#feishu-app-secret'), 'unsaved');
  await page.locator('[data-im-channel="wecom"]').tap();
  await current.filter({hasText:'Beta'}).waitFor();
  assert.match(await pick(1).textContent(), /Beta/);
  await page.fill('#wecom-form [name=botId]', 'draft');
  await page.setViewportSize({width:375,height:812});
  await tapOption(0, '跟随默认');
  await tapOption(1, '自动');
  assert.deepEqual(writes.slice(2), [{wecom:''}, {defaultMachine:''}]);
  assert.equal(await page.inputValue('#wecom-form [name=botId]'),'draft');
  assert.equal(await page.inputValue('#wecom-form [name=machineId]'),'b');
  denied = true;
  await tapOption(0,'Alpha');
  assert.equal(await page.inputValue('#im-receiver-wecom'), '');
  assert.equal(await pick(0).isDisabled(), true);
  assert.equal(await pick(1).isDisabled(), true);
  receivers.active.wecom = 'c';
  for (const [lang,theme,width,copy] of [['zh','dark',320,'企业微信首选接收节点'],['en','light',600,'Preferred WeCom receiver'],['ja','paper',375,'WeCom の優先受信ノード']]) {
    await page.setViewportSize({width,height:812});
    await page.evaluate(async ([lang,theme]) => { await setLang(lang); applyTheme(theme); applyFontScale(150); },[lang,theme]);
    await current.filter({hasText:'LongName'}).waitFor();
    assert.ok((await card.textContent()).includes(copy));
    const rects = await card.locator('.panel-select-trigger').evaluateAll(nodes => nodes.map(node=>node.getBoundingClientRect().toJSON()));
    assert.ok(rects.length === 2 && rects.every(r => r.left >= 0 && r.right <= width && r.height >= 44), JSON.stringify({width,rects}));
    assert.ok(rects[1].left >= rects[0].right || rects[1].top >= rects[0].bottom);
    assert.ok(await card.evaluate(e => e.scrollWidth <= e.clientWidth + 1));
  }
  // The receiver can be corrected even if the bot endpoint is unavailable.
  botDown = true;
  denied = false;
  await page.locator('[data-im-channel="feishu"]').tap();
  await page.locator('[data-im-retry]').waitFor();
  await current.filter({hasText:'Alpha'}).waitFor();
  assert.equal(await pick(0).isEnabled(), true);
  botDown = false;
  Object.assign(receivers, {enabled:false, feishu:'', active:{feishu:'local',wecom:'local'}, machines:[{id:'local',label:'本机',online:true}]});
  await page.locator('[data-im-retry]').tap();
  await page.locator('#feishu-form').waitFor();
  await current.filter({hasText:'このマシン'}).waitFor();
  assert.equal(await pick(0).isVisible(), false);
  missing = true;
  await page.reload({waitUntil:'domcontentloaded'});
  await page.locator('#feishu-form').waitFor();
  await card.waitFor({state:'hidden'});
  assert.equal(await page.inputValue('#feishu-project'),'/existing');
  assert.deepEqual(errors, []);
});
