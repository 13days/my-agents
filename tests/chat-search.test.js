const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadPanelThemes } = require('../http/panel-themes');

test('browser: one finder searches the active chat, pages older answers, and keeps workspace results separate', {skip:!process.env.CHAT_WINDOW_CHROME}, async t => {
  const root = path.resolve(__dirname,'..');
  const html = loadPanelThemes(path.join(root,'themes')).render(fs.readFileSync(path.join(root,'index.html'),'utf8'));
  const browser = await require('playwright').chromium.launch({executablePath:process.env.CHAT_WINDOW_CHROME});
  t.after(() => browser.close());
  const page = await browser.newPage({locale:'zh-CN', hasTouch:true, viewport:{width:375,height:812}});
  page.setDefaultTimeout(6000);
  const errors = [], requests = [];
  let failParent = false;
  page.on('pageerror', e => errors.push(e.message));
  const items = [{key:'saved',name:'测试',engine:'claude',previousSessionId:'parent'},{key:'other',name:'其他',engine:'claude'}];
  const messages = [{role:'user',text:'飞书里的主题怎么更新'}, {role:'assistant',text:'打开**外观**设置'}];
  await page.route('**/*', route => {
    const url = new URL(route.request().url()), p = url.pathname;
    if (p.startsWith('/sessions')) return route.fulfill({contentType:'text/html',body:html});
    if (p === '/api/engines') return route.fulfill({json:{engines:[{id:'claude',label:'Claude Code',capabilities:{}}],default:'claude'}});
    if (p === '/api/workspaces') return route.fulfill({json:{selfId:'local',machines:[{id:'local',online:true}],config:{projects:[]}}});
    if (p === '/api/sessions') return route.fulfill({json:{items}});
    if (p === '/api/tasks') return route.fulfill({json:{items:[],monitors:
      ['deadline_passed','timed_out','started'].map(state=>({sessionId:'saved',id:state,state,description:'watch '+state}))}});
    if (p === '/api/search') {
      requests.push(url.searchParams.get('q'));
      return route.fulfill({json:{results:[{session:'other',key:'other1',role:'user',snippet:'飞书外部结果'},{session:'saved',key:'saved1',role:'user',snippet:messages[0].text}]}});
    }
    if (p.endsWith('/messages')) {
      const id = p.split('/')[3];
      // The fixture owns the current messages. A periodic refresh must not
      // replace them with the single older page served to the finder.
      if (id === 'saved' && url.searchParams.has('pending')) return route.fulfill({json:{id,engine:'claude',unchanged:true}});
      if (id === 'parent' && failParent) return route.fulfill({status:503,json:{error:'offline'}});
      const text = id === 'parent' ? '前一阶段的回复' : id === 'other' ? '另一个分屏' : '早期对话记录';
      return route.fulfill({json:{id,engine:'claude',historyBefore:0,messages:[{role:'assistant',text}]}});
    }
    if (p.startsWith('/api/')) return route.fulfill({json:{items:[],routes:{},accounts:[],models:[]}});
    if (p.endsWith('.js') || p.endsWith('.css')) return route.fulfill({path:path.join(root,p)});
    return route.abort();
  });
  await page.goto('http://panel.test/sessions');
  await page.evaluate(async () => { await initialEngineLoad; startChatDraft(); });
  await page.keyboard.press('Control+k');
  await page.locator('.conversation-finder[open]').waitFor();
  assert.equal(await page.getByRole('button',{name:'本次对话',exact:true}).count(),0);
  await page.keyboard.press('Escape');
  await page.evaluate(async messages => {
    applyTheme('dark');
    Object.assign(chatView,{sessionId:'saved',messages,historyBefore:1,truncated:true});
    state.current = 'saved'; renderChat(); stopChatHistoryFollow();
  }, messages);
  const finder = page.locator('.conversation-finder[open]'), input = finder.locator('input');
  const scope = finder.getByRole('button',{name:'本次对话',exact:true});
  const options = finder.getByRole('option');
  await page.locator('#workspace-search').tap();
  assert.equal(await scope.count(),1);
  await finder.getByRole('button',{name:'任务',exact:true}).tap();
  await options.filter({hasText:'watch started'}).waitFor();
  await finder.getByRole('button',{name:'已到期',exact:true}).tap();
  assert.equal(await options.count(),2);
  await options.filter({hasText:'监控已过预计期限，结果未知'}).waitFor();
  await options.filter({hasText:'监控超时'}).waitFor();
  await scope.tap();
  assert.equal(await options.count(),2);
  await input.fill('外观设置');
  await options.filter({hasText:'外观'}).tap();
  await page.locator('.chat-message.assistant.search-hit').waitFor();
  await page.keyboard.press('Control+k');
  await scope.tap();
  await input.evaluate(el => {
    el.dispatchEvent(new CompositionEvent('compositionstart'));
    el.value = '飞书 更新';
    el.dispatchEvent(new InputEvent('input',{isComposing:true}));
  });
  assert.equal(await options.count(),2);
  await input.dispatchEvent('compositionend');
  await options.filter({hasText:'飞书'}).waitFor();
  assert.equal(await options.count(),1);
  await input.fill('不存在');
  await finder.getByText(/没有匹配/).waitFor();
  failParent = true;
  await input.fill('前一阶段');
  await options.filter({hasText:'重试'}).waitFor();
  failParent = false;
  await options.filter({hasText:'重试'}).tap();
  await options.filter({hasText:'前一阶段'}).tap();
  await page.locator('.ca-dialog[open]').getByText('前一阶段的回复').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#workspace-search').tap();
  await scope.tap();
  await input.fill('早期');
  await options.filter({hasText:'早期'}).waitFor();
  await input.press('Enter');
  await page.locator('.chat-message.search-hit').filter({hasText:'早期对话记录'}).waitFor();
  assert.deepEqual(requests,[]);
  await page.keyboard.press('Control+k');
  await input.fill('飞书');
  await options.filter({hasText:'飞书外部结果'}).waitFor();
  assert.equal(await options.filter({hasText:'飞书里的主题'}).count(),1);
  await scope.tap();
  // Folding and rotating during a query must preserve the active scope and focus.
  for (const [width,height] of [[692,686],[820,375],[320,690],[375,812]]) {
    await page.setViewportSize({width,height});
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await input.inputValue(),'飞书');
    assert.equal(await input.evaluate(node => node === document.activeElement), true);
    const box = await input.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= height);
    assert.equal(await options.filter({hasText:'外部结果'}).count(),0);
  }
  await page.keyboard.press('Escape');
  // A repeat search must see messages written after the workspace response was cached.
  await page.evaluate(() => {
    const message = {role:'user',text:'飞书刚发的消息'};
    chatView.messages.push(message);
    appendChatMessage(document.querySelector('#chat-messages').firstElementChild,'user',message.text,message);
  });
  await page.locator('#workspace-search').tap();
  await input.fill('飞书');
  await options.filter({hasText:'飞书刚发的消息'}).tap();
  await page.locator('.chat-message.search-hit').filter({hasText:'飞书刚发的消息'}).waitFor();
  assert.deepEqual(requests,['飞书']);

  await page.setViewportSize({width:1440,height:840});
  await page.locator('#split-open').click();
  await page.locator('.split-picker input').evaluate(el => {
    el.value = '其他';
    el.dispatchEvent(new InputEvent('input',{isComposing:true}));
    el.dispatchEvent(new CompositionEvent('compositionend'));
  });
  assert.equal(await page.locator('.split-results button').count(),1);
  await page.locator('.split-results button').filter({hasText:'其他'}).click();
  const pane = page.frameLocator('iframe.split-frame');
  await pane.locator('.chat-message').filter({hasText:'另一个分屏'}).waitFor();
  await pane.locator('#chat-prompt').press('Control+k');
  await scope.click();
  assert.equal(await options.count(),1);
  await options.filter({hasText:'另一个分屏'}).click();
  await pane.locator('.chat-message.search-hit').waitFor();
  await page.setViewportSize({width:375,height:812});
  await pane.locator('#chat-prompt').tap();
  await page.locator('#workspace-search').tap();
  await scope.tap();
  assert.equal(await options.filter({hasText:'另一个分屏'}).count(),1);
  await page.keyboard.press('Escape');
  await pane.locator('#session-more').tap();
  const menuSearch = pane.locator('#session-actions').getByRole('button',{name:'搜索',exact:true});
  assert.equal(await menuSearch.count(),1);
  await menuSearch.tap();
  await scope.tap();
  assert.equal(await options.filter({hasText:'另一个分屏'}).count(),1);
  assert.equal(await pane.locator('.conversation-finder[open]').count(),0);
  await page.keyboard.press('Escape');
  assert.deepEqual(errors,[]);
});
