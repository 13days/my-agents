'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadPanelThemes } = require('../http/panel-themes');
const { files, webChange } = require('../http/web-assets');
const root = path.resolve(__dirname, '..');
const html = loadPanelThemes(path.join(root, 'themes')).render(fs.readFileSync(path.join(root, 'index.html'), 'utf8'));
const code = 'ma-collab-v1.fake_only', origin = 'http://10.1.2.3:8888', check = '09AF1234';
const link = 'http://127.0.0.1:4321/#share/' + code;
const relayOrigin = 'wss://relay.example.com', newOrigin = 'wss://' + 'next-'.repeat(9) + 'relay.example.com:8443';
const token = 'test_only-'.repeat(4);
const injected = '<img src=x onerror="window.injected=true">[open](https://invalid.test/)';
const shared = { id:'guest-a', name:'Lin', state:'active', title:'共同讨论', role:'write', origin, check, expiresAt:Date.now()+600000 };
const options = { skip:!process.env.CHAT_WINDOW_CHROME };
const button = (node, name) => node.getByRole('button', { name, exact:true });

// The real panel runs with an entirely synthetic same-origin server, including in split iframes.
async function fixture(t, { hash='', width=1440, touch=false, lang='zh', hosted=[], joined=[], relay, hosts, handle } = {}) {
  const browser = await require('playwright').chromium.launch({ executablePath:process.env.CHAT_WINDOW_CHROME });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale:lang, viewport:{width,height:840}, hasTouch:touch });
  page.setDefaultTimeout(5000);
  const calls = [], errors = [], list = { origin, hosted, joined, relay, hosts };
  const items = ['first-chat','other-chat','remote-chat','terminal-chat'].map(key => ({ key, name:key, engine:'claude', machineId:key === 'remote-chat' ? 'peer' : 'host' }));
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), p = url.pathname;
    if (url.href.includes(token)) errors.push('relay credential in URL');
    if (url.origin !== 'http://panel.test') { errors.push('non-local request: ' + url.origin); return route.abort(); }
    if (p.startsWith('/sessions')) return route.fulfill({contentType:'text/html', body:html});
    if (files.has(p.slice(1)) || p.startsWith('/themes/')) return route.fulfill({path:path.join(root,p)});
    const reply = json => route.fulfill({json});
    if (p === '/api/engines') return reply({engines:[{id:'claude',label:'Claude Code',capabilities:{}}],default:'claude'});
    if (p === '/api/workspaces') return reply({selfId:'host',machines:[{id:'host',online:true},{id:'peer',online:true}],config:{projects:[]}});
    if (p === '/api/sessions') return reply({items});
    const id = p.split('/')[3];
    if (p.endsWith('/messages')) return reply({id,engine:'claude',machineId:'host',messages:[{role:'user',text:id}]});
    if (p.endsWith('/model-state')) return reply({sessionId:id,engine:'claude',mode:id === 'terminal-chat' ? 'terminal' : 'panel'});
    if (p.startsWith('/api/collaboration/')) {
      const action = id, body = req.postDataJSON(), method = req.method();
      if (url.href.includes(code) || method !== (['read','list'].includes(action) ? 'GET' : 'POST')) errors.push('bad request: '+action);
      const call = {action, body, id:url.searchParams.get('id')};
      calls.push(call);
      const result = await handle?.(call, list);
      if (result === 'offline') return route.abort('failed');
      if (result?.error) return route.fulfill({status:403,json:result});
      return reply(result ?? (action === 'list' ? list : {ok:true}));
    }
    if (p.startsWith('/api/')) {
      if (req.method() === 'POST' && /\/api\/(chat|panel-access|network)/.test(p)) errors.push(p);
      return reply({items:[],routes:{},accounts:[],models:[]});
    }
    return route.abort();
  });
  await page.goto('http://panel.test/sessions'+hash);
  const dialog = page.locator('.collaboration-dialog[open]');
  const requests = action => calls.filter(call => call.action === action).map(call => call.body);
  t.after(() => assert.deepEqual(errors, []));
  return {page, dialog, list, requests};
}

test('collaboration browser resources belong to the web snapshot and the page', () => {
  for (const asset of ['panel/collaboration.js','panel/collaboration.css']) {
    assert.ok(webChange(asset) && files.has(asset) && html.includes('="/'+asset+'"'));
  }
});

const sharedPane = page => page.locator('#render .shared-chat');
const sharedGroup = page => page.locator('#list [data-group-key="shared"]');

test('打开邀请时等待来源核验，慢响应不闪现粘贴框，失败后可以改用新链接',options,async t=>{
  let resolve, started;
  const slow=new Promise(done=>{resolve=done;});
  const inspecting=new Promise(done=>{started=done;});
  const {dialog,requests}=await fixture(t,{hash:'#share/'+code,handle({action}){
    if(action==='inspect'){started();return slow;}
  }});
  await inspecting;
  const field=dialog.getByLabel('收到的分享链接');
  const hidden=await field.isHidden();
  resolve({error:'邀请不可用'});
  await dialog.getByText('邀请不可用',{exact:true}).waitFor();
  assert.ok(hidden);
  assert.ok(await field.isVisible());
  assert.equal(await field.inputValue(),'');
  assert.deepEqual(requests('join'),[]);
});

test('收到链接只展示本次邀请，核对码可以单独复制，批准后自动换成会话',options,async t=>{
  let approved=false;
  const {page,dialog,requests}=await fixture(t,{hash:'#share/'+code,hosted:[{...shared,id:'other',state:'pending',title:'另一项审批'}],
    handle({action},list){
      if(action==='inspect')return {origin};
      if(action==='join'){ list.joined=[{...shared,state:'pending',title:''}];return {id:shared.id,check}; }
      if(action==='read')return approved ? {...shared,messages:[{role:'assistant',text:'进入对话'}],requests:[]} : {...shared,state:'pending',title:''};
    }});
  await button(dialog,'确认加入').waitFor();
  assert.equal(await dialog.locator('h2').innerText(),'加入共享对话');
  assert.doesNotMatch(await dialog.innerText(),/邀请他人|连接设置|另一项审批|核对码 [0-9A-F]+/);
  assert.ok(await dialog.getByText(origin,{exact:true}).isVisible());
  await button(dialog,'确认加入').click();
  const pane=sharedPane(page);
  await pane.locator('.shared-wait').waitFor();
  assert.match(await pane.innerText(),/私发给邀请人/);
  assert.equal(await pane.locator('.collab-thread,textarea').count(),0);
  await page.evaluate(()=>{document.execCommand=action=>{if(action==='copy')window.copied=document.activeElement.value;return true;};});
  await button(pane,'复制核对码').click();
  assert.equal(await page.evaluate(()=>window.copied),check);
  assert.deepEqual(requests('approve'),[]);
  assert.deepEqual(requests('send'),[]);
  approved=true;
  await pane.getByText('进入对话').waitFor();
  assert.doesNotMatch(await pane.innerText(),new RegExp(check));
  assert.equal(await pane.locator('.shared-bar,.shared-wait').count(),0);
  await page.locator('#chat-toolbar .shared-access').click();
  assert.equal(requests('leave').length,0);
  await page.keyboard.press('Escape');
  await page.locator('#newbtn').click();
  assert.equal(await page.locator('.shared-access,.shared-permissions').count(),0);
});

test('分享管理优先列待办，生成链接后默认不暴露长串，核对码不能用来加入',options,async t=>{
  const {page,dialog,requests}=await fixture(t,{hash:'#collaboration/first-chat',
    hosted:[{...shared,sessionId:'other-chat',id:'other'},{...shared,sessionId:'first-chat',state:'pending'}],
    handle({action,body},list){
      if(action==='invite'){list.hosted.push({...body,id:'fresh',state:'invited'});return {id:'fresh',code,link,expiresAt:Date.now()+600000};}
    }});
  await button(dialog,'已核对，同意加入').waitFor();
  assert.equal(await dialog.locator('article').first().locator('strong').textContent(),check);
  assert.match(await dialog.locator('article').first().innerText(),/对方.*核对码/);
  assert.ok(await dialog.evaluate(d=>d.querySelector('.collab-check').getBoundingClientRect().y<d.querySelector('.collab-invite').getBoundingClientRect().y));
  await dialog.getByLabel('收到的分享链接').fill(check);
  await button(dialog,'加入').click();
  await dialog.getByText(/核对码不能.*加入/).waitFor();
  assert.deepEqual(requests('inspect'),[]);
  await button(dialog,'生成分享链接').click();
  await button(dialog,'复制分享链接').waitFor();
  assert.ok(await dialog.locator('textarea[readonly]').isHidden());
  assert.ok(!(await dialog.innerText()).includes(code));
  await page.evaluate(()=>{document.execCommand=()=>false;});
  await button(dialog,'复制分享链接').click();
  await dialog.locator('textarea[readonly]').waitFor();
  assert.equal(await dialog.locator('textarea[readonly]').inputValue(),link);
  assert.deepEqual(requests('approve'),[]);
  assert.deepEqual(requests('join'),[]);
});

test('等待核对期间复制失败可手选，刷新状态不丢失已选的短码',options,async t=>{
  const {page,requests}=await fixture(t,{joined:[{...shared,state:'pending'}],handle({action}){
    if(action==='read')return {...shared,state:'pending',expiresAt:shared.expiresAt,messages:[],requests:[]};
  }});
  await page.evaluate(()=>{document.execCommand=()=>false;});
  await sharedGroup(page).locator('.shared-item').click();
  const pane=sharedPane(page);
  await button(pane,'复制核对码').click();
  await pane.locator('button').filter({hasText:'请手动复制'}).waitFor();
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await pane.locator('.collab-check strong').waitFor();
  assert.equal(await page.evaluate(()=>getSelection().toString()),check);
  assert.equal(await pane.locator('.collab-check strong span').count(),2);
  assert.ok(await pane.locator('.shared-wait time').isVisible());
  assert.deepEqual(requests('join'),[]);
  assert.deepEqual(requests('send'),[]);
});

test('分屏左栏的共享权限在可视范围内，点击权限不离开会话',options,async t=>{
  const {page,requests}=await fixture(t,{joined:[shared],handle({action}){
    if(action==='read')return {...shared,messages:[],requests:[]};
  }});
  await sharedGroup(page).locator('.shared-item').click();
  await page.locator('#split-open').click();
  await page.locator('.split-results button').filter({hasText:'other-chat'}).click();
  await page.frameLocator('iframe.split-frame').locator('#chat-messages').waitFor();
  await page.setViewportSize({width:320,height:660});
  await page.evaluate(()=>applyFontScale(150));
  await page.locator('.shared-access').click();
  const pop=page.locator('.shared-permissions');
  await pop.waitFor();
  const box=await pop.boundingBox();
  assert.ok(box.x>=0 && box.x+box.width<=320);
  assert.deepEqual(requests('leave'),[]);
  await page.keyboard.press('Escape');
  await pop.waitFor({state:'hidden'});
});

test('共享分组位于文件夹下方，已加入的会话在主栏安全排版，切走即停止读取',options,async t=>{
  const markdown='### 小结\n\n**第一步**，运行 `example`\n\n```diff\n+ ready\n```\n\n'+injected+'\n\n![pic](/assets/test.png)\n\n```mermaid\nflowchart TD\n```';
  const {page,dialog,requests}=await fixture(t,{joined:[{...shared,role:'view'}],
    hosted:[{...shared,sessionId:'first-chat',id:'owned',title:'我的会话'},{...shared,sessionId:'first-chat',id:'another'}],
    handle({action}){ if(action==='read')return {...shared,role:'view',busy:true,messages:[{role:'assistant',text:markdown}],requests:[]}; }});
  const group=sharedGroup(page),pane=sharedPane(page);
  await group.getByText('共享',{exact:true}).waitFor();
  assert.ok(await group.evaluate(el=>!!el.previousElementSibling?.dataset.groupKey?.startsWith('folder:')));
  assert.equal(await group.locator('.session-row').count(),2);
  assert.deepEqual(requests('read'),[]);
  await group.getByRole('button',{name:/共同讨论/}).press('Enter');
  await pane.locator('h3').filter({hasText:'小结'}).waitFor();
  assert.equal(await pane.locator('b').innerText(),'第一步');
  assert.equal(await pane.locator('pre[data-language=diff] code').textContent(),'+ ready');
  assert.equal(await pane.locator('a,img,iframe,.mermaid-block,textarea,#chat-send').count(),0);
  assert.equal(await dialog.count(),0);
  assert.equal(await page.locator('#chat-toolbar #chat-invite').count(),0);
  assert.ok(await pane.getByText('AI 正在运行',{exact:true}).isVisible());
  assert.ok(await group.locator('[aria-current=true]').getByText(shared.title).isVisible());
  assert.ok(!page.url().includes(shared.id));
  await page.reload();
  await pane.locator('h3').filter({hasText:'小结'}).waitFor();
  await group.locator('.library-group-toggle').click();
  await page.reload();
  await pane.locator('h3').filter({hasText:'小结'}).waitFor();
  assert.equal(await group.locator('.library-group-toggle').getAttribute('aria-expanded'),'false');
  await group.locator('.library-group-toggle').click();
  await group.getByText('我的会话',{exact:true}).click();
  await page.locator('#chat-messages').waitFor();
  assert.equal(await pane.count(),0);
  const count=requests('read').length;
  await page.clock.install();
  await page.clock.fastForward(5000);
  assert.equal(requests('read').length,count);
  assert.deepEqual(requests('send'),[]);
});

test('共享与普通会话分开导航，历史恢复和切换语言不误发消息',options,async t=>{
  const {page,requests}=await fixture(t,{joined:[shared],handle({action}){
    if(action==='read')return {...shared,messages:[{role:'assistant',text:'共享内容'}],requests:[]};
  }});
  const group=sharedGroup(page),pane=sharedPane(page);
  await page.locator('#list [data-sid="first-chat"]').first().click();
  await page.locator('#chat-messages').waitFor();
  await group.locator('.shared-item').click();
  await pane.getByText('共享内容').waitFor();
  await page.goBack();
  await page.locator('#chat-messages').waitFor();
  assert.match(page.url(),/sessions\/first-chat$/);
  await page.goForward();
  await pane.getByText('共享内容').waitFor();
  await page.evaluate(()=>switchType('guide'));
  assert.equal(await pane.count(),0);
  await page.evaluate(()=>switchType('sessions'));
  await pane.getByText('共享内容').waitFor();
  await pane.getByLabel('协作消息').fill('换语言');
  await page.evaluate(()=>setLang('en'));
  assert.equal(await pane.getByLabel('Guest message').inputValue(),'换语言');
  await page.locator('#newbtn').click();
  await page.locator('#chat-prompt').waitFor();
  assert.equal(await page.evaluate(()=>history.state?.sharedChat),undefined);
  await page.reload();
  await page.locator('#chat-prompt').waitFor();
  assert.equal(await pane.count(),0);
  assert.deepEqual(requests('send'),[]);
});

test('共享页刷新时目录失败可恢复，撤销后无正文副本',options,async t=>{
  let broken=false,revoked=false;
  const {page,requests}=await fixture(t,{joined:[shared],handle({action}){
    if(action==='list'&&broken)return {error:'目录暂不可用'};
    if(action==='read')return revoked?{state:'revoked'}:{...shared,messages:[{role:'assistant',text:'已验证内容'}],requests:[]};
  }});
  const pane=sharedPane(page);
  await sharedGroup(page).locator('.shared-item').click();
  await pane.getByText('已验证内容').waitFor();
  broken=true;
  await page.reload();
  await pane.getByText('目录暂不可用').waitFor();
  assert.equal(await pane.locator('textarea').count(),0);
  broken=false;
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await pane.getByText('已验证内容').waitFor();
  assert.equal(await pane.locator('.window-expand').count(),0);
  revoked=true;
  await pane.getByText('已撤销或过期',{exact:true}).waitFor();
  assert.equal(await page.getByText('已验证内容').count(),0);
  await page.locator('#newbtn').click();
  await page.locator('#chat-prompt').waitFor();
  assert.match(await sharedGroup(page).innerText(),/已撤销或过期/);
  assert.deepEqual(requests('send'),[]);
});

test('共享仅在主栏读取，分屏和列表刷新都不会把已通过的会话变回待核对',options,async t=>{
  const {page,dialog,requests}=await fixture(t,{joined:[{...shared,state:'pending',title:''}],handle({action}){
    if(action==='read')return {...shared,messages:[{role:'assistant',text:'共享内容'}],requests:[]};
  }});
  const group=sharedGroup(page),pane=sharedPane(page);
  await group.locator('.shared-item').click();
  await pane.getByText('共享内容').waitFor();
  await page.locator('#split-open').click();
  await page.locator('.split-results button').filter({hasText:'other-chat'}).click();
  await page.frameLocator('iframe.split-frame').locator('#chat-messages').waitFor();
  assert.equal(await pane.locator('#chat-messages').count(),0);
  await group.locator('.library-group-edit').click();
  await button(dialog,'打开对话').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#newbtn').click();
  await page.locator('#chat-prompt').waitFor();
  assert.match(await group.innerText(),/共同讨论\s*协作/);
  assert.equal(await group.locator('[data-sid],[draggable=true]').count(),0);
  assert.deepEqual(requests('send'),[]);
});

test('管理窗口只负责选择，共享输入不因打开管理或刷新目录丢失', options, async t => {
  const {page,dialog,requests,list} = await fixture(t,{hash:'#collaboration/first-chat',joined:[shared],
    handle({action}) { if (action === 'read') return {...shared,messages:[{role:'assistant',text:'在这里查看'}],requests:[]}; }});
  await button(dialog,'打开对话').click();
  const pane=sharedPane(page);
  await pane.getByText('在这里查看').waitFor();
  assert.equal(await dialog.count(),0);
  const editor = pane.getByLabel('协作消息');
  await editor.fill('下一条');
  await sharedGroup(page).locator('.library-group-edit').click();
  await dialog.getByLabel('你的名字').fill('Lin');
  list.hosted.push({...shared,id:'local',title:'另一条邀请',role:'view'});
  await dialog.getByText('另一条邀请').waitFor();
  assert.equal(await dialog.getByLabel('你的名字').inputValue(),'Lin');
  assert.equal(await dialog.locator('.collab-thread,.collab-compose').count(),0);
  await page.keyboard.press('Escape');
  assert.equal(await editor.inputValue(),'下一条');
  assert.deepEqual(requests('send'),[]);
});

test('取消预览后可重新粘贴链接，加入后在主栏核对短码',options,async t=>{
  const {page,dialog,requests} = await fixture(t,{hash:'#share/'+code,handle({action},list){
    if(action==='inspect')return {origin};
    if(action==='join'){list.joined=[{...shared,state:'pending'}];return {id:shared.id,check};}
    if(action==='read')return {...shared,state:'pending'};
  }});
  await button(dialog,'确认加入').waitFor();
  assert.equal(await dialog.locator('h2').innerText(),'加入共享对话');
  assert.equal(await button(dialog,'返回').count(),0);
  assert.ok(await dialog.getByText('邀请他人',{exact:true}).isHidden());
  const form=dialog.locator('.collab-join');
  await button(form,'取消').click();
  assert.deepEqual(requests('join'),[]);
  await form.getByLabel('收到的分享链接').fill(link);
  await form.getByLabel('你的名字').fill('Lin');
  await button(form,'加入').click();
  await button(form,'确认加入').click();
  await sharedPane(page).getByText(check,{exact:true}).waitFor();
  assert.equal(await dialog.count(),0);
  assert.equal(await button(dialog,'返回').count(),0);
  assert.deepEqual(requests('join'),[{code:link,name:'Lin'}]);
});

test('分享和加入在同一页，切换会话保留加入草稿，迟到的校验不能换回旧目标', options, async t => {
  let release;
  const slow = new Promise(resolve => {release = resolve;});
  const {page,dialog,requests} = await fixture(t,{hash:'#collaboration/first-chat',joined:[shared],
    relay:{configured:false},handle({action,body},list){
      if (action === 'invite') {
        list.hosted = [{...body,id:'one',state:'invited'}];
        return {code,link,id:'one',expiresAt:Date.now()+600000};
      }
      if (action === 'revoke') list.hosted = [];
    }});
  await button(dialog,'生成分享链接').waitFor();
  assert.equal(await button(dialog,'返回').count(),0);
  assert.equal(await dialog.locator('summary').count(),1);
  assert.ok(await button(dialog,'加入').isVisible());
  assert.ok(await button(dialog,'打开对话').isVisible());
  const name = dialog.getByLabel('你的名字');
  await name.fill('Lin');
  await dialog.getByRole('radio',{name:'协作'}).check();
  await page.route('**/terminal-chat/model-state*',async r=>{await slow;await r.fulfill({json:{mode:'terminal'}});});
  const choose = async text => {
    await dialog.getByRole('button',{name:/选择会话/}).click();
    await dialog.getByRole('option',{name:text,exact:true}).click();
  };
  const started = page.waitForRequest('**/terminal-chat/model-state*');
  await choose('terminal-chat');
  await started;
  await choose('other-chat');
  await button(dialog,'生成分享链接').waitFor();
  release();
  assert.equal(await dialog.getByLabel('共享标题').inputValue(),'other-chat');
  assert.ok(await dialog.getByRole('radio',{name:'只读'}).isChecked());
  await button(dialog,'生成分享链接').click();
  await button(dialog,'复制分享链接').waitFor();
  assert.equal(await name.inputValue(),'Lin');
  await button(dialog,'撤销').click();
  await button(dialog,'生成分享链接').waitFor();
  assert.equal(await name.inputValue(),'Lin');
  assert.deepEqual(requests('invite'),[{sessionId:'other-chat',title:'other-chat',role:'view',origin}]);
  assert.deepEqual(requests('join'),[]);
});

test('共享分组按当前对话预选，未打开会话也能直接选择', options, async t => {
  const {page,dialog,requests} = await fixture(t,{hash:'#collaboration'});
  await button(dialog,'加入').waitFor();
  assert.equal(await button(dialog,'生成分享链接').count(),0);
  await dialog.getByRole('button',{name:/选择会话/}).click();
  await dialog.getByRole('option',{name:'other-chat',exact:true}).click();
  assert.equal(await dialog.getByLabel('共享标题').inputValue(),'other-chat');
  await page.keyboard.press('Escape');
  await page.locator('[data-sid="first-chat"]').click();
  await page.locator('#chat-invite').waitFor();
  await sharedGroup(page).locator('.library-group-edit').click();
  assert.equal(await dialog.getByLabel('共享标题').inputValue(),'first-chat');
  assert.ok(await button(dialog,'加入').isVisible());
  assert.deepEqual(requests('invite'),[]);
});

test('同页核对只对当前链接生效，切换地址或丢回执不会自动加入',options,async t => {
  const {dialog,requests} = await fixture(t,{hash:'#collaboration/first-chat',handle({action}){
    if (action === 'inspect') return {origin};
    if (action === 'join') return 'offline';
  }});
  const input = dialog.getByLabel('收到的分享链接');
  const confirm = button(dialog,'确认加入');
  await dialog.getByLabel('共享标题').fill('保留这个标题');
  await dialog.getByLabel('你的名字').fill('Lin');
  await input.fill(link);
  await button(dialog,'加入').click();
  await confirm.waitFor();
  await input.fill(link+'2');
  assert.equal(await confirm.count(),0);
  assert.deepEqual(requests('join'),[]);
  await button(dialog,'加入').click();
  await confirm.click();
  await dialog.getByText(/结果未知/).waitFor();
  assert.equal(await input.inputValue(),'');
  assert.equal(await confirm.count(),0);
  assert.equal(await dialog.getByLabel('共享标题').inputValue(),'保留这个标题');
  assert.deepEqual(requests('join'),[{code:link+'2',name:'Lin'}]);
  assert.deepEqual(requests('invite'),[]);
});

test('分享只保留一个标题，默认收起已填的连接，改动和校验结果可见', options, async t => {
  const {page,dialog,requests} = await fixture(t,{hash:'#collaboration/first-chat'});
  await page.evaluate(() => applyTheme('paper'));
  const create = button(dialog,'生成分享链接');
  await create.waitFor();
  assert.equal(await dialog.locator('h2').innerText(),'分享');
  assert.equal(await dialog.getByRole('heading',{name:'分享'}).count(),1);
  const route = dialog.locator('details summary'), address = dialog.getByLabel('直连地址');
  assert.ok(await address.isHidden());
  assert.ok((await route.innerText()).includes(origin));
  const view = dialog.getByRole('radio',{name:'只读',exact:true});
  await view.press('ArrowRight');
  assert.ok(await dialog.getByRole('radio',{name:'协作',exact:true}).isChecked());
  await route.press('Enter');
  const port = dialog.getByLabel('对方的本机面板端口');
  await address.fill('http://10.1.2.6:8765');
  await port.fill('65536');
  await route.click();
  assert.match(await route.innerText(),/10\.1\.2\.6:8765/);
  await create.click();
  assert.ok(await port.evaluate(el => document.activeElement === el));
  await port.fill('4322');
  await address.fill('  ');
  await route.click();
  await create.click();
  assert.ok(await address.evaluate(el => document.activeElement === el));
  assert.deepEqual(requests('invite'),[]);
});

test('分享管理在桌面一行加入，窄屏和大字号不溢出，记录不遮挡连接摘要', options, async t => {
  const {page,dialog,list,requests} = await fixture(t,{hash:'#collaboration',relay:{configured:false}});
  const linkInput = dialog.getByLabel('收到的分享链接',{exact:true}), name = dialog.getByLabel('你的名字');
  await linkInput.waitFor();
  const boxes = await Promise.all([linkInput,name,button(dialog,'加入')].map(el => el.boundingBox()));
  assert.ok(boxes.every(box => Math.abs(box.y-boxes[0].y) < 2 && Math.abs(box.height-boxes[0].height) < 2));
  assert.equal(await dialog.locator('article').count(),0);
  await linkInput.fill(link);
  await name.fill('Lin');
  list.joined = [shared];
  await dialog.locator('article').waitFor();
  assert.ok((await dialog.locator('summary').boundingBox()).y < (await dialog.locator('article').boundingBox()).y);
  await page.setViewportSize({width:320,height:640});
  for (const theme of ['paper','dark','glass']) {
    await page.evaluate(theme => {applyTheme(theme); applyFontScale(150);},theme);
    assert.ok(await dialog.evaluate(d => [...d.querySelectorAll('.collab-scroll,section,article,summary')].every(el => el.scrollWidth <= el.clientWidth+1)));
  }
  assert.equal(await name.inputValue(),'Lin');
  assert.equal(await linkInput.inputValue(),link);
  assert.deepEqual(requests('join'),[]);
});

test('手机生成后只显示一次本次分享，可直接撤销且保留其他记录', options, async t => {
  const {page,dialog,requests} = await fixture(t,{hash:'#collaboration/first-chat',width:320,touch:true,
    hosted:[shared],handle({action,body},list) {
      if (action === 'invite') {
        list.hosted.push({...body,state:'invited',id:'new'});
        return {code,link,id:'new',expiresAt:Date.now()+600000};
      }
      if (action === 'revoke') list.hosted = list.hosted.filter(m => m.id !== body.id);
    }});
  await page.evaluate(() => {applyTheme('paper');applyFontScale(150);});
  await button(dialog,'生成分享链接').tap();
  await button(dialog,'复制分享链接').waitFor();
  await dialog.locator('article').filter({hasText:shared.title}).waitFor();
  assert.equal(await dialog.locator('article').count(),1);
  assert.ok(await dialog.evaluate(d => d.querySelector('.collab-scroll').scrollWidth <= d.clientWidth+1));
  await button(dialog.locator('section').filter({hasText:'复制分享链接'}),'撤销').tap();
  await button(dialog,'生成分享链接').waitFor();
  assert.equal(await dialog.locator('h2').innerText(),'分享');
  assert.equal(await dialog.locator('textarea[readonly]').count(),0);
  assert.equal(await button(dialog,'撤销').count(),1);
  assert.deepEqual(requests('revoke'),[{id:'new'}]);
  assert.equal(requests('invite').length,1);
});

test('browser: the owner reviews the exact original-AI input per request, approves checks and revokes', options, async t => {
  const pending = {...shared, id:'member-1', state:'pending', sessionId:'first-chat', requests:[]};
  const long = injected+'\n'+'a'.repeat(3500)+'\n最后一行';
  const active = {...shared, id:'member-2', sessionId:'other-chat', requests:[
    {id:'r1',text:long,state:'pending'},{id:'r2',text:'拒绝这条',state:'pending'},
    {id:'r3',text:'不可重投',state:'unknown'},{id:'r4',text:'已在送出',state:'sending'}]};
  const {page, dialog, requests} = await fixture(t, { hosted:[pending,active], handle({action, body},list) {
    if (action === 'approve') pending.state = 'active';
    if (action === 'decide') active.requests = active.requests.filter(r => r.id !== body.requestId);
    if (action === 'revoke') list.hosted = list.hosted.filter(m => m.id !== body.id);
  }});
  const nav = sharedGroup(page).locator('.library-group-edit');
  await sharedGroup(page).locator('[data-pending="3"]').waitFor();
  await nav.press('Enter');
  const first = dialog.locator('article').filter({hasText:'待核对'});
  await first.getByText(check,{exact:true}).waitFor();
  await button(first,'已核对，同意加入').click();
  await first.waitFor({state:'hidden'});
  assert.deepEqual(requests('approve'),[{id:'member-1',check,directSend:true}]);
  await button(dialog,'审核消息').first().waitFor();
  assert.equal(await button(dialog,'审核消息').count(),2);
  await button(dialog,'审核消息').first().press('Enter');
  assert.equal(await dialog.locator('dialog').count(),0);
  const review = dialog.locator('.collaboration-review');
  assert.equal(await review.locator('pre').textContent(),`[协作者 Lin · ${check}]\n${long}`);
  assert.match(await review.innerText(),/工具权限.*用量/);
  assert.equal(await page.locator('dialog[open] :is(img,a)').count(),0);
  await page.keyboard.press('Escape');
  assert.deepEqual(requests('decide'),[]);
  await button(dialog,'审核消息').first().click();
  await button(review,'确认交给原 AI').click();
  await dialog.getByText(/最后一行/).waitFor({state:'hidden'});
  assert.equal(await button(dialog,'拒绝').count(),0);
  assert.deepEqual(requests('decide'),[{id:'member-2',requestId:'r1',accept:true}]);
  await button(dialog.locator('article.collab-entry').filter({hasText:'不可重投'}),'撤销').click();
  await dialog.getByText('不可重投').waitFor({state:'hidden'});
  assert.deepEqual(requests('revoke'),[{id:'member-2'}]);
  await page.keyboard.press('Escape');
  assert.ok(await nav.evaluate(n => n === document.activeElement));
});

test('点开分享链接先展示真实来源，清理地址；刷新、关闭、切换和无效片段不申请加入', options, async t => {
  let reply;
  const delayed = new Promise(resolve => { reply = resolve; });
  const {page,dialog,requests} = await fixture(t,{hash:'#share/'+code,width:320,touch:true,handle({action,body}) {
    if (action === 'inspect') return body.code === code ? {origin:newOrigin,mode:'relay'} : delayed;
  }});
  await page.evaluate(() => { applyTheme('orca'); applyFontScale(150); });
  await dialog.getByText(newOrigin, {exact:true}).waitFor();
  assert.match(await dialog.innerText(),/元数据/);
  assert.ok(await dialog.evaluate(n => n.querySelector('.collab-scroll').scrollWidth <= n.clientWidth+1));
  assert.equal(await dialog.locator('textarea').count(),0);
  assert.equal(await page.evaluate(secret => [location.href,JSON.stringify(history.state),JSON.stringify(localStorage),JSON.stringify(sessionStorage),document.body.innerHTML].some(s => s.includes(secret)),code),false);
  await page.reload();
  assert.equal(await dialog.count(),0);
  assert.deepEqual(requests('inspect'),[{code}]);
  const pending = page.waitForRequest(r => r.url().includes('/collaboration/inspect'));
  await page.evaluate(() => { location.hash = '#share/ma-collab-v1.later'; });
  await pending;
  await page.evaluate(() => { location.hash = '#share/bad-secret'; });
  await dialog.getByText(/分享链接无效/).waitFor();
  reply({origin});
  await page.keyboard.press('Escape');
  await page.locator('#libraryToggle').tap();
  await button(sharedGroup(page),'管理共享').tap();
  assert.equal(await dialog.getByLabel('收到的分享链接',{exact:true}).inputValue(),'');
  assert.equal(new URL(page.url()).hash,'');
  assert.ok(!page.url().includes('bad-secret'));
  assert.deepEqual(requests('inspect'),[{code},{code:'ma-collab-v1.later'}]);
  assert.deepEqual(requests('join'),[]);
  assert.equal(await button(dialog,'确认加入').count(),0);
});

test('分享加入可就地更正名字；申请回执未知时不重发', options, async t => {
  const {page, dialog, requests} = await fixture(t, {hash:'#share/'+code, handle({action,body}) {
    if (action === 'inspect') return {origin};
    if (action === 'join') return body.name === 'Lin' ? 'offline' : {error:'名字无效'};
  }});
  const input = dialog.getByLabel('你的名字'), join = button(dialog,'确认加入');
  assert.equal(await input.inputValue(), '访客');
  for (const bad of ['[Lin]', 'Lin\u202e']) {
    await input.fill(bad);
    await join.click();
    assert.deepEqual(requests('join'), []);
    assert.equal(await input.evaluate(el => document.activeElement === el), true);
  }
  await input.fill('Lin');
  await join.click();
  await dialog.getByText(/提交结果未知/).waitFor();
  assert.equal(await join.count(),0);
  await page.evaluate(() => { window.dispatchEvent(new Event('offline')); window.dispatchEvent(new Event('online')); });
  assert.equal(await button(dialog,'返回').count(),0);
  await dialog.getByLabel('收到的分享链接',{exact:true}).waitFor();
  assert.deepEqual(requests('join'), [{code,name:'Lin'}]);
});

test('集群会话原位分享，签发、核对、发言和撤销始终指向对应执行机', options, async t=>{
  const machineId='peer', remote='http://10.2.3.4:5678';
  const host={machineId,label:'Mac',origin:remote,relay:{configured:true,origin:relayOrigin,connected:true}};
  const {dialog,page,requests,list}=await fixture(t,{hash:'#collaboration/remote-chat',width:375,touch:true,hosts:[host],
    relay:{configured:true,origin:newOrigin,connected:true},handle({action,body},list){
      if(action==='invite'){
        list.hosted=[{...body,state:'invited',id:'remote'}];
        return {link,code,id:'remote',expiresAt:Date.now()+600000};
      }
      if(action==='approve')list.hosted[0]={...list.hosted[0],state:'active',requests:[{id:'q',text:'ok',state:'pending'}]};
      if(action==='decide')list.hosted[0].requests=[];
      if(action==='revoke')list.hosted=[];
    }});
  await page.evaluate(()=>applyTheme('paper'));
  await button(dialog,'生成分享链接').waitFor();
  assert.equal(await dialog.getByRole('link').count(),0);
  assert.equal(await dialog.getByLabel('共享标题').inputValue(),'remote-chat');
  assert.match(await dialog.locator('.collab-invite').innerText(),/Mac/);
  const title=await dialog.locator('.collab-heading h3').boundingBox();
  const picker=await dialog.getByRole('button',{name:/选择会话/}).boundingBox();
  assert.ok(picker.y < title.y+title.height,'窄屏的会话选择器和标题并排');
  await dialog.locator('summary').tap();
  assert.equal(await dialog.getByLabel('直连地址').inputValue(),remote);
  assert.ok(await dialog.getByLabel('接入凭据').isHidden());
  await dialog.getByRole('radio',{name:'自定义中继'}).check();
  await dialog.getByText(relayOrigin,{exact:true}).waitFor();
  assert.ok(!(await dialog.innerText()).includes(newOrigin));
  await dialog.getByRole('radio',{name:'IP 直连'}).check();
  await dialog.getByRole('radio',{name:'协作',exact:true}).check();
  await button(dialog,'生成分享链接').tap();
  await button(dialog,'复制分享链接').waitFor();
  assert.deepEqual(requests('invite'),[{machineId,sessionId:'remote-chat',role:'write',title:'remote-chat',origin:remote}]);
  list.hosted[0]={...list.hosted[0],state:'pending',check,name:'Lin'};
  await button(dialog,'已核对，同意加入').tap();
  assert.deepEqual(requests('approve'),[{machineId,id:'remote',check,directSend:true}]);
  await dialog.getByRole('button',{name:/选择会话/}).tap();
  await dialog.getByRole('option',{name:'first-chat',exact:true}).tap();
  await button(dialog,'生成分享链接').waitFor();
  assert.equal(await dialog.getByLabel('直连地址').inputValue(),origin);
  await button(dialog,'审核消息').tap();
  await button(dialog,'确认交给原 AI').tap();
  await button(dialog,'撤销').tap();
  assert.deepEqual(requests('decide'),[{machineId,id:'remote',requestId:'q',accept:true}]);
  assert.deepEqual(requests('revoke'),[{machineId,id:'remote'}]);
  assert.equal(await button(dialog,'返回').count(),0);
});

test('集群列表可选远程会话，离线禁止改走本机，重连后按执行机已存中继签发',options,async t=>{
  const host={machineId:'peer',label:'Mac',origin,relay:{configured:true,origin:relayOrigin,connected:true}};
  const {dialog,requests,list}=await fixture(t,{hash:'#collaboration',hosts:[host],handle({action,body},list){
    if(action==='invite'){
      list.hosted=[{...body,state:'invited',id:'remote'}];
      return {link,code,id:'remote',expiresAt:Date.now()+600000};
    }
    if(action==='revoke')list.hosted=[];
  }});
  await dialog.getByRole('button',{name:/选择会话/}).click();
  await dialog.getByRole('option',{name:/remote-chat/}).click();
  await button(dialog,'生成分享链接').waitFor();
  await dialog.locator('summary').click();
  await dialog.getByRole('radio',{name:'自定义中继'}).check();
  list.hosts=[{machineId:'peer',label:'Mac',unavailable:true}];
  await dialog.getByText(/Mac.*暂时无法/).first().waitFor();
  assert.ok(await button(dialog,'生成分享链接').isDisabled());
  assert.equal(requests('invite').length,0);
  list.hosts=[host];
  await dialog.locator('.collab-invite button.primary:enabled').waitFor();
  await button(dialog,'生成分享链接').click();
  await button(dialog,'复制分享链接').waitFor();
  assert.deepEqual(requests('invite'),[{machineId:'peer',sessionId:'remote-chat',title:'remote-chat',role:'view',mode:'relay',origin:relayOrigin}]);
  await button(dialog,'撤销').click();
  assert.deepEqual(requests('revoke'),[{machineId:'peer',id:'remote'}]);
});

test('初次离线恢复后读取执行机地址，短暂缺失的远端记录不会让同名本地邀请覆盖回执',options,async t=>{
  const host={machineId:'peer',label:'Mac'}, remote='http://10.2.3.4:5678';
  const local={...shared,title:'本地邀请',state:'invited'};
  const {dialog,requests,list}=await fixture(t,{hash:'#collaboration/remote-chat',hosts:[{...host,unavailable:true}],
    hosted:[local],handle({action,body},list){
      if(action==='invite'){
        list.hosted.push({...body,state:'invited',id:local.id});
        return {link,code,id:local.id,expiresAt:Date.now()+600000};
      }
    }});
  await dialog.getByText(/Mac.*暂时无法/).first().waitFor();
  list.hosts=[{...host,origin:remote}];
  await button(dialog,'生成分享链接').waitFor();
  assert.equal(await dialog.getByLabel('直连地址').inputValue(),remote);
  await button(dialog,'生成分享链接').click();
  await button(dialog,'复制分享链接').waitFor();
  await dialog.getByText('本地邀请',{exact:true}).waitFor();
  list.hosts=[{...host,unavailable:true}];
  list.hosted=[];
  await dialog.getByText(/Mac.*暂时无法/).first().waitFor();
  assert.equal(await button(dialog,'复制分享链接').count(),1);
  assert.doesNotMatch(await dialog.innerText(),/已使用或失效/);
  assert.equal(requests('invite').length,1);
});

test('旧版跨机分享标出执行面板，只提供不带凭据的会话入口，保留加入表单', options, async t => {
  const {page,dialog,requests} = await fixture(t,{width:375,touch:true});
  const member = {id:'peer',label:'Mac',url:'https://computer.test:4321',online:true};
  await page.route('**/api/cluster?*',r=>r.fulfill({json:{nodeId:'host',members:[member]}}));
  await page.evaluate(() => { applyTheme('paper'); applyFontScale(150); location.hash='#collaboration/remote-chat'; });
  const link = dialog.getByRole('link',{name:'打开 Mac 面板'});
  await link.waitFor();
  assert.equal(await link.getAttribute('href'),member.url+'/#collaboration/remote-chat');
  assert.match(await link.getAttribute('rel'),/noreferrer/);
  assert.equal(await dialog.locator('h2').innerText(),'分享');
  assert.equal(await button(dialog,'返回').count(),0);
  assert.equal(await button(dialog,'生成分享链接').count(),0);
  assert.ok(await dialog.evaluate(n => n.querySelector('.collab-scroll').scrollWidth <= n.clientWidth+1));
  await dialog.getByLabel('你的名字').fill('Lin');
  await dialog.getByRole('button',{name:/选择会话/}).tap();
  await dialog.getByRole('option',{name:'first-chat',exact:true}).tap();
  await button(dialog,'生成分享链接').waitFor();
  assert.equal(await link.count(),0);
  assert.equal(await dialog.getByLabel('你的名字').inputValue(),'Lin');
  assert.deepEqual(requests('invite'),[]);
  assert.deepEqual(requests('join'),[]);
});

test('离线、无效面板和不可信地址不提供跨机分享入口，终端与草稿分别说明', options, async t => {
  const {page,dialog,requests} = await fixture(t);
  let member;
  await page.route('**/api/cluster?*',r=>r.fulfill({json:{nodeId:'host',members:[member]}}));
  for (const item of [{online:false},{url:'javascript:alert(1)'},{url:'https://user:secret@untrusted.test/'},
    {url:'https://computer.test/?token=secret'},{witness:true},{url:'http://127.0.0.1:4321'}]) {
    member = {id:'peer',label:'Mac',url:'https://computer.test',online:true,...item};
    await page.evaluate(() => location.hash='#collaboration/remote-chat');
    await dialog.getByText(item.online === false ? /Mac.*离线/ : /Mac.*面板/).waitFor();
    assert.equal(await dialog.getByRole('link').count(),0);
    assert.equal(await button(dialog,'生成分享链接').count(),0);
    assert.ok(await button(dialog,'加入').isVisible());
    await page.keyboard.press('Escape');
  }
  for (const [unavailable,reason] of [['draft',/首条消息/],['switch',/切换执行机器/],['terminal',/终端/]]) {
    await page.evaluate(unavailable => window.collaborationView.open({sessionId:'first-chat',title:'本地',unavailable}),unavailable);
    await dialog.getByText(reason).waitFor();
    assert.equal(await button(dialog,'生成分享链接').count(),0);
    assert.equal(await dialog.locator('.has-error').count(),0);
    assert.ok(await button(dialog,'加入').isVisible());
    await page.keyboard.press('Escape');
  }
  assert.deepEqual(requests('invite'),[]);
});

test('执行面板查询晚到不覆盖新选择的本机会话', options, async t => {
  const {page,dialog,requests} = await fixture(t);
  let release;
  const slow = new Promise(resolve=>{release=resolve;});
  await page.route('**/api/cluster?*', async r=>{
    await slow;
    await r.fulfill({json:{nodeId:'host',members:[{id:'peer',label:'Mac',online:true,url:'https://computer.test'}]}});
  });
  const started = page.waitForRequest('**/api/cluster?*');
  await page.evaluate(() => location.hash='#collaboration/remote-chat');
  await started;
  await dialog.getByRole('button',{name:/选择会话/}).click();
  await dialog.getByRole('option',{name:'first-chat',exact:true}).click();
  await button(dialog,'生成分享链接').waitFor();
  const finished = page.waitForResponse('**/api/cluster?*');
  release();
  await (await finished).finished();
  await page.evaluate(()=>new Promise(requestAnimationFrame));
  assert.equal(await dialog.getByLabel('共享标题').inputValue(),'first-chat');
  assert.equal(await dialog.getByRole('link').count(),0);
  assert.deepEqual(requests('invite'),[]);
});

test('browser: invite from session menu, no network changes, manual copy over HTTP and split targets', options, async t => {
  const {page, dialog, list, requests} = await fixture(t,{handle({action,body},list) {
    if (action !== 'invite') return;
    const invite = {...body,state:'invited',id:'invited-'+list.hosted.length,expiresAt:Date.now()+600000, requests:[]};
    list.hosted.push(invite);
    return {code,link,id:invite.id,expiresAt:invite.expiresAt};
  }});
  const row = key => page.locator('.session-row').filter({has:page.locator(`[data-sid="${key}"]`)});
  async function menu(key) {
    await row(key).locator('summary').press('Enter');
    await button(row(key),'分享').click();
  }
  for (const key of ['remote-chat','terminal-chat']) {
    await menu(key);
    await dialog.getByText(key === 'remote-chat' ? /peer.*面板/ : /终端/).waitFor();
    assert.equal(await button(dialog,'返回').count(),0);
    assert.ok(await button(dialog,'加入').isVisible());
    assert.equal(await button(dialog,'生成分享链接').count(),0);
    await page.keyboard.press('Escape');
  }
  list.relay = {configured:true,origin:newOrigin,connected:true};
  await menu('first-chat');
  await dialog.getByText(/最近对话正文.*后续正文.*更早的上下文/).waitFor();
  await dialog.locator('summary').click();
  assert.ok(await dialog.getByRole('radio',{name:'IP 直连'}).isChecked());
  assert.equal(await dialog.getByLabel('直连地址').inputValue(),origin);
  assert.ok(await dialog.getByRole('radio',{name:'只读'}).isChecked());
  await dialog.getByRole('radio',{name:'协作'}).check();
  await button(dialog,'生成分享链接').click();
  await button(dialog,'复制分享链接').waitFor();
  assert.equal(await dialog.getByRole('heading',{name:'first-chat',exact:true}).count(),1);
  assert.equal(await button(dialog,'撤销').count(),1);
  await page.evaluate(() => { document.execCommand = action => {
    if (action === 'copy') window.copied = document.activeElement.value;
    return true;
  }; });
  await button(dialog,'复制分享链接').click();
  await dialog.getByText('已复制分享链接').waitFor();
  assert.equal(await page.evaluate(() => window.copied), link);
  await page.evaluate(() => { document.execCommand = () => false; });
  await button(dialog,'复制分享链接').click();
  await dialog.getByText(/手动复制/).waitFor();
  assert.equal(await dialog.locator('textarea[readonly]').inputValue(), link);
  assert.deepEqual(requests('invite'),[{sessionId:'first-chat',title:'first-chat',role:'write',origin}]);
  await page.keyboard.press('Escape');
  await page.locator('[data-sid="first-chat"]').click();
  await page.locator('#chat-invite').click();
  await dialog.getByLabel('共享标题').waitFor();
  assert.equal(await dialog.getByLabel('共享标题').inputValue(),'first-chat');
  await page.keyboard.press('Escape');
  await page.locator('#split-open').click();
  await page.locator('.split-results button').filter({hasText:'other-chat'}).click();
  const pane = page.frameLocator('iframe.split-frame');
  await pane.locator('.chat-message').waitFor();
  await page.setViewportSize({width:375,height:812});
  await pane.locator('#session-more').click();
  await button(pane.locator('#session-actions'),'分享').click();
  assert.equal(await dialog.getByLabel('共享标题').inputValue(),'other-chat');
  assert.equal(await pane.locator('.collaboration-dialog').count(),0);
  assert.equal(requests('invite').length,1);
  await page.evaluate(() => { applyTheme('dark'); applyFontScale(150); });
  await dialog.getByLabel('共享标题').fill('[分屏] 新标题');
  await dialog.locator('summary').click();
  await dialog.getByLabel('直连地址').fill('http://10.1.2.5:8888');
  const relay = dialog.getByRole('radio',{name:'自定义中继'});
  await relay.check();
  await dialog.getByText(newOrigin,{exact:true}).waitFor();
  assert.ok(await dialog.getByLabel('直连地址').isHidden());
  assert.ok(await dialog.getByRole('radio',{name:'只读'}).isChecked());
  const create = button(dialog,'生成分享链接');
  await dialog.locator('summary').click();
  list.relay.connected = false;
  await dialog.locator('.collab-trust').getByText(/未连接/).waitFor();
  assert.ok(await create.isDisabled());
  list.relay = {configured:true,origin:relayOrigin,connected:true};
  await dialog.getByText(/重新选择/).waitFor();
  assert.ok(await create.isDisabled()); // Do not switch to a different relay or to direct silently.
  list.relay.origin = newOrigin;
  list.hosted[0].title = '更新后的标题';
  await dialog.getByText('更新后的标题',{exact:true}).waitFor();
  assert.ok(await create.isDisabled()); // Returning to the previous origin still needs an explicit choice.
  await dialog.locator('summary').click();
  await dialog.getByRole('radio',{name:'IP 直连'}).check();
  assert.equal(await dialog.getByLabel('直连地址').inputValue(),'http://10.1.2.5:8888');
  await relay.check();
  await dialog.getByText(newOrigin,{exact:true}).waitFor();
  assert.ok(await dialog.evaluate(n => n.querySelector('.collab-scroll').scrollWidth <= n.clientWidth+1));
  await create.click();
  await button(dialog,'复制分享链接').click();
  await dialog.getByText(/手动复制/).waitFor();
  assert.equal(await dialog.locator('textarea[readonly]').inputValue(),link);
  assert.deepEqual(requests('invite')[1],{sessionId:'other-chat',title:'[分屏] 新标题',role:'view',mode:'relay',origin:newOrigin});
  assert.equal(await page.evaluate(value => JSON.stringify(localStorage).includes(value), code),false);
});

test('browser: relay settings validate fresh credentials, test and save without exposing tokens or losing drafts', options, async t => {
  let failList = false;
  const {page,dialog,list,requests} = await fixture(t,{hash:'#collaboration',relay:{configured:false,origin:'',connected:false},handle({action,body},list) {
    if (action === 'list' && failList) return {error:'list unavailable'};
    if (action === 'relay-test') return {ok:true,latencyMs:body.token ? 23 : 17};
    if (action === 'relay-save') {
      if (body.origin === newOrigin) return {error:'请先停用中继'};
      list.relay = {configured:true,origin:body.origin,connected:false};
    }
  }});
  const network = dialog.locator('.collab-network'), summary = network.locator('summary');
  await dialog.getByLabel('你的名字').fill('Lin');
  assert.match(await summary.innerText(),/连接设置.*未配置/s);
  assert.ok(await network.getByLabel('中继地址').isHidden());
  await summary.press('Enter');
  const address = network.getByLabel('中继地址'), credential = network.getByLabel('接入凭据');
  const testConnection = button(network,'测试连接'), save = button(network,'保存');
  assert.equal(await address.getAttribute('placeholder'),relayOrigin);
  assert.equal(await credential.getAttribute('type'),'password');
  assert.equal(await credential.inputValue(),'');
  await address.fill('ws://relay.example.com');
  await credential.fill(token);
  await testConnection.click();
  await address.fill(relayOrigin+'/path');
  await credential.fill(token);
  await testConnection.click();
  await address.fill(relayOrigin);
  await credential.fill('too-short');
  await save.click();
  assert.deepEqual(requests('relay-test'),[]);
  assert.deepEqual(requests('relay-save'),[]);
  await credential.fill(token);
  await testConnection.press('Enter');
  await network.getByText(/23\s*ms/).waitFor();
  await summary.filter({hasText:'未配置'}).waitFor();
  assert.deepEqual(requests('relay-test'),[{origin:relayOrigin,token}]);
  assert.equal(await credential.inputValue(),token);
  await save.click();
  await summary.filter({hasText:'未连接'}).waitFor();
  assert.equal(await credential.inputValue(),'');
  assert.deepEqual(requests('relay-save'),[{origin:relayOrigin,token}]);
  await save.click();
  assert.equal(requests('relay-save').length,1);
  await testConnection.click();
  await network.getByText(/17\s*ms/).waitFor();
  assert.deepEqual(requests('relay-test')[1],{origin:relayOrigin});
  await credential.fill(token);
  await address.fill(newOrigin);
  assert.equal(await credential.inputValue(),'');
  await testConnection.click();
  await save.click();
  assert.equal(requests('relay-test').length,2);
  assert.equal(requests('relay-save').length,1);
  await credential.fill(token);
  list.relay.connected = true;
  list.hosted = [{...shared,mode:'relay',requests:[]}];
  await summary.filter({hasText:'已连接'}).waitFor();
  await dialog.locator('article').filter({hasText:'自定义中继'}).waitFor();
  assert.equal(await address.inputValue(),newOrigin);
  assert.equal(await credential.inputValue(),token);
  await save.click();
  await network.getByText('请先停用中继',{exact:true}).waitFor();
  failList = true;
  await dialog.getByText('list unavailable').waitFor();
  assert.equal(await dialog.locator('article').count(),0);
  failList = false;
  await dialog.locator('article').filter({hasText:'自定义中继'}).waitFor();
  assert.equal(await address.inputValue(),newOrigin);
  assert.equal(await credential.inputValue(),token);
  assert.equal(await dialog.getByLabel('你的名字').inputValue(),'Lin');
  assert.equal(requests('relay-disable').length,0);
  assert.equal(await page.evaluate(value => [location.href,JSON.stringify(localStorage),JSON.stringify(sessionStorage),document.body.innerHTML].some(s => s.includes(value)),token),false);
  await page.keyboard.press('Escape');
  await sharedGroup(page).locator('.library-group-edit').click();
  await summary.click();
  assert.equal(await address.inputValue(),relayOrigin);
  assert.equal(await credential.inputValue(),'');
});

test('browser: a damaged optional relay profile still has a disable action and no stored address', options, async t => {
  const {dialog} = await fixture(t, {hash:'#collaboration', relay:{configured:true, invalid:true, origin:'', connected:false}});
  const network = dialog.locator('.collab-network');
  await network.locator('summary').click();
  assert.match(await network.innerText(), /配置无效/);
  assert.equal(await network.getByLabel('中继地址').inputValue(), '');
  assert.ok(await button(network,'停用中继').isVisible());
});

test('browser: narrow relay settings preserve edits across polls and require explicit confirmation to revoke hosted relay shares', options, async t => {
  const hosted = [shared,{...shared,id:'relay',mode:'relay',title:'Relay chat'}];
  const {page,dialog,list,requests} = await fixture(t,{hash:'#collaboration',width:320,touch:true,lang:'en',hosted,joined:[shared],
    relay:{configured:true,origin:newOrigin,connected:true},handle({action},list) {
      if (action === 'relay-disable') {
        list.hosted = list.hosted.filter(m => m.mode !== 'relay');
        list.relay = {configured:false,origin:'',connected:false};
      }
    }});
  await page.evaluate(() => { applyTheme('paper'); applyFontScale(150); });
  const network = dialog.locator('.collab-network');
  await network.locator('summary').tap();
  const address = network.getByLabel('Relay address'), credential = network.locator('input[type=password]');
  assert.equal(await address.inputValue(),newOrigin);
  await credential.fill(token);
  list.relay.origin = relayOrigin;
  await network.getByText(relayOrigin,{exact:true}).waitFor();
  assert.equal(await address.inputValue(),newOrigin); // A token-only edit is bound to the address where it was entered.
  assert.equal(await credential.inputValue(),token);
  assert.ok(await network.evaluate(n => [n,...n.querySelectorAll('summary, section, .collab-row')].every(el => el.scrollWidth <= el.clientWidth+1)));
  assert.ok(await network.evaluate(n => [...n.querySelectorAll('summary, input, button')].filter(el => !el.closest('[hidden]')).every(el => el.offsetHeight >= 44)));
  const prompts = [];
  page.on('dialog', async modal => { prompts.push(modal.message()); if (prompts.length === 1) await modal.dismiss(); else await modal.accept(); });
  const disable = button(network,'Disable relay');
  await disable.tap();
  assert.deepEqual(prompts,[]);
  const review = network.locator('.collab-disable-confirm');
  assert.ok((await review.innerText()).includes(relayOrigin));
  assert.match(await review.innerText(),/all.*relay.*direct.*joined/is);
  await button(review,'Cancel').tap();
  assert.deepEqual(requests('relay-disable'),[]);
  await disable.tap();
  list.relay.origin = newOrigin;
  await review.waitFor({state:'detached'});
  assert.deepEqual(requests('relay-disable'),[]);
  await disable.tap();
  assert.ok((await review.innerText()).includes(newOrigin));
  await button(review,'Confirm disable').tap();
  await network.locator('summary').filter({hasText:'Not configured'}).waitFor();
  assert.deepEqual(prompts,[]);
  assert.deepEqual(requests('relay-disable'),[{confirm:true}]);
  assert.ok(await disable.isHidden());
  assert.equal(await dialog.locator('article').count(),2);
  assert.ok(await dialog.getByText('Relay chat').isHidden());
});

test('browser: joining via relay confirms the inspected WSS address and metadata, independent of local settings', options, async t => {
  let inspected = 'ws://relay.example.com';
  const {page,dialog,requests} = await fixture(t,{hash:'#collaboration',lang:'ja',width:375,touch:true,
    relay:{configured:true,origin:newOrigin,connected:true},handle({action},list) {
      if (action === 'inspect') return {mode:'relay',origin:inspected};
      if (action === 'join') { list.joined = [{...shared,origin:relayOrigin,state:'pending'}]; return {id:shared.id,check}; }
      if (action === 'read') return {state:'pending',check};
    }});
  await page.evaluate(() => { applyTheme('light'); applyFontScale(150); });
  const network = dialog.locator('.collab-network');
  await network.locator('summary').tap();
  await network.getByLabel('接続トークン').waitFor();
  assert.ok(await network.evaluate(n => n.scrollWidth <= n.clientWidth+1));
  await dialog.getByLabel('受け取った共有リンク').fill(code);
  await dialog.getByLabel('名前').fill('Lin');
  const prompts = [];
  page.on('dialog', async modal => { prompts.push(modal.message()); if (prompts.length === 1) await modal.dismiss(); else await modal.accept(); });
  await button(dialog,'参加').tap();
  await dialog.getByText('共有データが利用できません').waitFor();
  assert.deepEqual(prompts,[]);
  inspected = relayOrigin;
  await button(dialog,'参加').tap();
  const preview = dialog.locator('.collab-join');
  await preview.getByText(relayOrigin,{exact:true}).waitFor();
  assert.match(await preview.innerText(),/メタデータ/);
  assert.ok(!(await preview.innerText()).includes(newOrigin));
  await button(preview,'キャンセル').tap();
  assert.deepEqual(requests('join'),[]);
  await button(dialog,'参加').tap();
  await button(preview,'参加を確認').tap();
  await sharedPane(page).getByText(check,{exact:true}).waitFor();
  assert.deepEqual(requests('inspect'),[{code},{code},{code}]);
  assert.deepEqual(prompts,[]);
  assert.deepEqual(requests('join'),[{code,name:'Lin',relayOrigin}]);
});

test('browser: phone join from navigation requires inspected address confirmation; read-only and revocation clear content', options, async t => {
  let state = 'pending';
  const {page, dialog, requests} = await fixture(t,{width:320,touch:true,lang:'en',handle({action,body},list) {
    if (action === 'inspect') return {origin};
    if (action === 'join') { list.joined.push({...shared,role:'view',state,name:body.name}); return {id:shared.id,check}; }
    if (action === 'read') return {...shared,role:'view',state,messages:[{role:'assistant',text:injected}],requests:[{id:'test',state:'rejected',text:'guest request'}]};
    if (action === 'leave') list.joined = [];
  }});
  await page.evaluate(() => { applyTheme('paper'); applyFontScale(150); });
  await page.locator('#mobile-nav-open').tap();
  assert.equal(await button(page.locator('#mobile-nav-drawer'),'Share').count(),0);
  await page.keyboard.press('Escape');
  await page.locator('#libraryToggle').tap();
  await button(sharedGroup(page),'Manage sharing').tap();
  assert.ok(await page.locator('#mobile-nav-drawer').isHidden());
  await dialog.getByLabel('Received share link').fill(link);
  await dialog.getByLabel('Your name').fill('Lin');
  const confirmations = [];
  page.on('dialog', async modal => { confirmations.push(modal.message()); if (confirmations.length === 1) await modal.dismiss(); else await modal.accept(); });
  await button(dialog,'Join').tap();
  await dialog.locator('.collab-join').getByText(origin,{exact:true}).waitFor();
  await dialog.getByLabel('Your name').fill('New name');
  assert.equal(await button(dialog,'Confirm and join').count(),0);
  await dialog.getByLabel('Your name').fill('Lin');
  assert.deepEqual(requests('join'),[]);
  await button(dialog,'Join').tap();
  await dialog.locator('.collab-join').getByText(origin,{exact:true}).waitFor();
  await button(dialog,'Confirm and join').tap();
  const pane=sharedPane(page);
  await pane.getByText(check, {exact:true}).waitFor();
  assert.deepEqual(requests('inspect'),[{code:link},{code:link}]);
  assert.deepEqual(requests('join'),[{code:link,name:'Lin'}]);
  assert.deepEqual(confirmations,[]);
  assert.ok(!page.url().includes(code));
  assert.ok(!(await pane.innerText()).includes(injected));
  state = 'active';
  await pane.getByText(injected,{exact:true}).waitFor();
  assert.equal(await pane.locator('textarea, img, a').count(),0);
  assert.ok(await pane.evaluate(el => [el,...el.querySelectorAll('section,article,pre')].every(n => n.scrollWidth <= n.clientWidth+1)));
  state = 'revoked';
  await pane.getByText(/revoked/i).waitFor();
  assert.doesNotMatch(await pane.innerText(),/guest request|onerror/);
  await button(pane,'Leave').tap();
  await page.locator('#chat-prompt').waitFor();
  assert.equal(await pane.count(),0);
  assert.deepEqual(requests('leave'),[{id:shared.id}]);
});

test('browser: switching, delayed reads, failed delivery, offline events and close cannot restore another chat', options, async t => {
  const other = {...shared,id:'guest-b',title:'第二个'};
  let resolveRead, failed = false;
  const slow = new Promise(resolve => { resolveRead = resolve; });
  const {page,dialog,requests} = await fixture(t,{hash:'#collaboration',joined:[shared,other],handle({action,id}) {
    if (action === 'read' && id === shared.id) return slow;
    if (action === 'send') return 'offline';
    if (action === 'read' && failed) return {error:'read denied'};
    if (action === 'read') return {...other,busy:true,messages:[{role:'user',text:'第二段正文'}],requests:[{id:'r',text:'仅本页',state:'pending'}]};
  }});
  await page.evaluate(() => applyTheme('dark'));
  const pane=sharedPane(page);
  await button(dialog.locator('article').filter({hasText:shared.title}),'打开对话').click();
  await pane.waitFor();
  assert.equal(await dialog.count(),0);
  await sharedGroup(page).getByText(other.title,{exact:true}).click();
  await pane.getByText('第二段正文').waitFor();
  resolveRead({...shared,messages:[{role:'assistant',text:'过时正文'}]});
  const editor = pane.getByLabel('协作消息');
  await editor.fill('新消息');
  await editor.press('Enter');
  assert.equal(requests('send').length,0);
  await button(pane,'提交给主人').press('Enter');
  await pane.getByText(/结果未知.*不要重复/).waitFor();
  const [sent] = requests('send');
  assert.match(sent.messageId,/^[0-9a-f-]{36}$/);
  assert.deepEqual(sent,{id:other.id,text:'新消息',messageId:sent.messageId});
  await pane.getByText('第二段正文').waitFor();
  assert.equal(await editor.inputValue(),'');
  assert.doesNotMatch(await pane.innerText(),/过时正文/);
  await editor.fill('不能留在页面');
  failed = true;
  await pane.getByText(/read denied/).waitFor();
  assert.doesNotMatch(await pane.innerText(),/第二段正文|仅本页/);
  assert.equal(await pane.locator('textarea').count(),0);
  assert.equal(requests('send').length,1);
  failed = false;
  await pane.getByText('第二段正文').waitFor();
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  assert.doesNotMatch(await pane.innerText(),/第二段正文|仅本页/);
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  assert.equal(await page.locator('.collaboration-dialog').textContent(),'');
});

test('browser: an open review disappears on remote revocation; idle panels stop polling frequently', options, async t => {
  const {page, dialog, list, requests} = await fixture(t,{hosted:[{...shared,sessionId:'first-chat',requests:[{id:'remove',state:'pending',text:'即将撤销'}]}]});
  await sharedGroup(page).locator('.library-group-edit').click();
  await button(dialog,'审核消息').click();
  await dialog.locator('.collaboration-review').waitFor();
  list.hosted[0].requests.push({id:'next',state:'pending',text:'另一条新消息'});
  await dialog.getByText('另一条新消息').waitFor();
  assert.ok(await dialog.locator('.collaboration-review').isVisible());
  assert.ok(await button(dialog,'取消').evaluate(el => el === document.activeElement));
  list.hosted = [];
  await dialog.locator('.collaboration-review').waitFor({state:'detached'});
  assert.doesNotMatch(await dialog.textContent(),/即将撤销/);
  assert.deepEqual(requests('decide'),[]);
  await page.keyboard.press('Escape');
  const before = requests('list').length;
  await page.clock.install();
  await page.clock.fastForward(10000);
  assert.equal(requests('list').length,before);
});

test('browser: successful submission updates the request status without replacing the draft; leave on read error', options, async t => {
  let sent, lost = false;
  const {page,dialog,requests} = await fixture(t,{joined:[shared],handle({action,body},list) {
    if (action === 'send') sent = body;
    if (action === 'read') return lost ? {error:'peer offline'} : {...shared,messages:[],requests:sent ? [{id:sent.messageId,state:'accepted',text:sent.text}] : []};
    if (action === 'leave') { list.joined = []; return {ok:true,notified:false}; }
  }});
  await sharedGroup(page).locator('.library-group-edit').click();
  await button(dialog,'打开对话').click();
  const pane=sharedPane(page);
  const editor = pane.getByLabel('协作消息');
  await editor.fill('请检查');
  await editor.press('Control+Enter');
  await editor.fill('下一条草稿');
  await pane.getByText('已交给原 AI').waitFor();
  assert.equal(await editor.inputValue(),'下一条草稿');
  assert.equal(requests('send').length,1);
  lost = true;
  await pane.getByText('peer offline').waitFor();
  await button(pane,'离开').click();
  await page.locator('#toast').filter({hasText:/未能通知主人/}).waitFor();
  assert.deepEqual(requests('leave'),[{id:shared.id}]);
});

test('browser: an invitation deep link only prepares the selected session, without creating a share', options, async t => {
  const {page, dialog, requests} = await fixture(t,{hash:'#collaboration/first-chat',handle({action}) {
    if (action === 'list') return {origin:'',hosted:[],joined:[]};
  }});
  assert.equal(await dialog.getByLabel('共享标题').inputValue(),'first-chat');
  assert.ok(await dialog.getByLabel('直连地址').isVisible());
  assert.equal(await dialog.getByLabel('直连地址').inputValue(),'');
  assert.equal(await dialog.getByRole('radio',{name:'自定义中继'}).count(),0);
  await button(dialog,'生成分享链接').click();
  assert.deepEqual(requests('invite'),[]);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.collaboration-dialog').textContent(),'');
});

test('已加入的协作者可单独开启直发，取消不写入，切换不自动批准旧请求',options,async t=>{
  const machineId='peer', hosted=[{...shared,machineId,requests:[{id:'old',state:'pending',text:'old message'}]},
    {...shared,id:'reader',role:'view',name:'Reader'}];
  const {dialog,requests}=await fixture(t,{hash:'#collaboration',width:375,touch:true,hosted,hosts:[{machineId,label:'Peer',origin}],
    handle({action,body}){if(action==='delivery')hosted[0].directSend=body.directSend;}});
  const allow=button(dialog,'允许直发');
  await allow.tap();
  await dialog.getByText(/使用你的工具权限和模型额度/).waitFor();
  await button(dialog,'取消').tap();
  assert.deepEqual(requests('delivery'),[]);
  await allow.tap();
  await button(dialog,'确认开启直发').tap();
  await dialog.getByText(/已加入.*直接发送/).waitFor();
  assert.equal(await button(dialog,'改为逐条确认').count(),0);
  assert.deepEqual(requests('delivery'),[{id:shared.id,machineId,check,directSend:true}]);
  assert.deepEqual(requests('decide'),[]);
  assert.equal(await button(dialog,'审核消息').count(),1);
  assert.equal(await button(dialog,'允许直发').count(),0);
});


test('分享退出主导航，空列表和按标签模式仍可从共享管理加入，待审数与会话数独立',options,async t=>{
  const {page,dialog,list,requests}=await fixture(t);
  await page.locator('[data-sid="first-chat"]').first().waitFor();
  assert.equal(await page.locator('#collaboration-open').count(),0);
  const group=sharedGroup(page);
  for (const mode of ['list','tags']) {
    await page.locator('[data-library-mode="'+mode+'"]').click();
    await button(group,'管理共享').press('Enter');
    await button(dialog,'加入').waitFor();
    await page.keyboard.press('Escape');
  }
  list.hosted=[{...shared,sessionId:'first-chat',requests:[{state:'pending',id:'one',text:'one'},{state:'pending',id:'two',text:'two'}]}];
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await group.locator('[data-pending="2"]').waitFor();
  await group.locator('.library-group-toggle').click();
  list.hosted[0].requests=[];
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await group.locator('[data-pending]').waitFor({state:'detached'});
  assert.equal(await group.locator('.library-group-toggle').getAttribute('aria-expanded'),'false');
  assert.equal(await group.locator('small').first().textContent(),'1');
  assert.deepEqual(requests('join'),[]);
});
