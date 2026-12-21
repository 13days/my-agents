const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

test('folder and tag choices survive reloads independently, including an active conversation', {skip:!process.env.CHAT_WINDOW_CHROME}, async t => {
  const browser = await require('playwright').chromium.launch({executablePath:process.env.CHAT_WINDOW_CHROME});
  t.after(() => browser.close());
  const page = await browser.newPage({hasTouch:true, viewport:{width:380,height:740}});
  await page.route('http://panel.test/**', route => {
    const file = new URL(route.request().url()).pathname.slice(1);
    if (['conversation-state.js','session-library.js'].includes(file)) return route.fulfill({path:path.join(__dirname,'..',file)});
    return route.fulfill({contentType:'text/html',body:'<main></main><script src="/conversation-state.js"></script><script src="/session-library.js"></script>'});
  });
  await page.goto('http://panel.test/');
  async function render(active = '', name = 'Work') {
    await page.evaluate(({active,name}) => {
      const tag = {id:'work',name:'Work'};
      const library = createSessionLibrary({
        rt:zh=>zh, icon:()=>'', activeId:()=>active, paintRow(){},
        tags:{keys:item=>[item.key], available:()=>[tag], forItem:()=>[tag]}
      });
      library.sync({revision:1,folders:[{id:'work',name}],locations:{chat:'work'}});
      const main = document.querySelector('main');
      main.replaceChildren();
      library.layout([{key:'chat'}],main,()=>document.createElement('div'));
    },{active,name});
  }
  const toggle = key => page.locator('[data-group-key="'+key+'"] .library-group-toggle');
  const open = key => toggle(key).getAttribute('aria-expanded');
  await render();
  assert.equal(await open('folder:favorites'),'true');
  assert.equal(await open('folder:work'),'false');
  await toggle('folder:favorites').tap();
  await toggle('folder:work').press('Enter');
  await page.reload();
  await render('', 'Renamed');
  assert.equal(await open('folder:favorites'),'false');
  assert.equal(await open('folder:work'),'true');
  await toggle('folder:work').tap();
  await page.reload();
  await render('chat');
  assert.equal(await open('folder:work'),'false');
  await page.evaluate(()=>localStorage.setItem('panel-session-grouping','tags'));
  await render();
  await toggle('tag:work').tap();
  await page.reload();
  await render();
  assert.equal(await open('tag:work'),'true');
  await page.evaluate(()=>localStorage.removeItem('panel-session-grouping'));
  await render();
  assert.equal(await open('folder:work'),'false');
  await page.evaluate(()=>Object.defineProperty(window,'localStorage',{get(){throw Error('blocked');}}));
  await render();
  await toggle('folder:work').tap();
  assert.equal(await open('folder:work'),'true');
});

async function launchLibrary(t, extra=[], tasks=[]) {
  const root=path.resolve(__dirname,'..');
  const html=require('../http/panel-themes').loadPanelThemes(path.join(root,'themes')).render(require('node:fs').readFileSync(path.join(root,'index.html'),'utf8'));
  const browser=await require('playwright').chromium.launch({executablePath:process.env.CHAT_WINDOW_CHROME});
  t.after(()=>browser.close());
  const page=await browser.newPage({locale:'zh-CN',hasTouch:true,viewport:{width:1260,height:860}});
  page.setDefaultTimeout(5000);
  const errors=[],writes=[];
  page.on('pageerror',err=>errors.push(err.message));
  const items=[
    {key:'notes',name:'整理文档',cwd:'/a/tools',machineId:'mac',pinnedAt:10},
    {key:'chat',name:'界面讨论',cwd:'/tmp/tree',repository:'/a/app/',machineId:'local',last:40},
    {key:'child',name:'继续调试',cwd:'/b/app',machineId:'linux',previousSessionId:'root',last:30},
    {key:'root',name:'排查构建',cwd:'/a/app',machineId:'mac',last:20},
    {key:'tools',name:'工具发布',cwd:'/a/tools',machineId:'linux',last:15},
    {key:'plain',name:'无目录会话',last:10},
    ...extra
  ].map(row=>({engine:'codex',...row}));
  const folders={revision:1,folders:[{id:'mine',name:'产品研发'}],locations:{chat:'mine',root:'favorites'}};
  let reject=false;
  await page.route('**/*', async route=>{
    const req=route.request(), p=new URL(req.url()).pathname;
    if(p==='/sessions') return route.fulfill({contentType:'text/html',body:html});
    if(p==='/api/engines') return route.fulfill({json:{engines:[{id:'codex',label:'Codex',capabilities:{}}],default:'codex'}});
    if(p==='/api/workspaces') return route.fulfill({json:{selfId:'mac',config:{projects:[{id:'app',name:'跨端应用',paths:{mac:'/a/app',linux:'/b/app'}}]},machines:[{id:'mac',label:'Mac',online:true},{id:'linux',label:'Linux',online:true}]}});
    if(p==='/api/sessions') return route.fulfill({json:{items,sessionFavorites:folders}});
    if(p==='/api/tasks') return route.fulfill({json:{items:tasks,monitors:[]}});
    if(p==='/api/session-folders' && req.method()==='POST') {
      const input=req.postDataJSON(); writes.push(input);
      if(reject) return route.fulfill({status:400,json:{error:'目标文件夹不存在'}});
      folders.revision++;
      folders.locations[input.sessions[0]]=input.id||'favorites';
      return route.fulfill({json:folders});
    }
    if(p.startsWith('/api/')) return route.fulfill({json:{items:[],routes:{},accounts:[],models:[]}});
    if(p.endsWith('.js')||p.endsWith('.css')) return route.fulfill({path:path.join(root,p)});
    return route.abort();
  });
  async function ready() {
    await page.waitForFunction(n=>state.items.length===n && chatView.machineId==='mac',items.length);
    await page.evaluate(()=>applyTheme('paper'));
  }
  await page.goto('http://panel.test/sessions');
  await ready();
  return {page,errors,writes,ready,reject:value=>{reject=value;}};
}

test('projects expand above recent chats and respect mapped roots, stages and machine identity', {skip:!process.env.CHAT_WINDOW_CHROME}, async t=>{
  const {page,errors,writes,ready}=await launchLibrary(t);
  const projects=page.locator('[data-group-key="projects"]');
  const toggle=projects.locator(':scope > header button');
  const app=projects.getByRole('button',{name:'跨端应用',exact:true});
  assert.equal(await projects.count(),1);
  assert.equal(await toggle.getAttribute('aria-expanded'),'false');
  assert.equal(await projects.locator('.session-row').count(),0);
  await toggle.press('Enter');
  await app.waitFor();
  assert.equal(await projects.locator('.library-group').count(),3);
  assert.equal(await projects.getByRole('button',{name:/tools.*Mac/}).count(),1);
  assert.equal(await projects.getByRole('button',{name:/tools.*Linux/}).count(),1);
  await app.tap();
  assert.deepEqual((await projects.locator('[data-sid]').evaluateAll(rows=>rows.map(r=>r.dataset.sid))).sort(),['chat','child']);
  assert.equal(await page.locator('#list > .session-row [data-sid="plain"]').count(),1);
  await page.reload(); await ready();
  await projects.locator('[data-sid="child"]').waitFor();
  assert.equal(await app.getAttribute('aria-expanded'),'true');
  await toggle.tap();
  assert.equal(await projects.locator('.session-row').count(),0);
  assert.equal(await page.locator('#libraryCount').textContent(),'5 项');
  assert.deepEqual(writes,[]);
  assert.deepEqual(errors,[]);
});

test('repair worktrees stay searchable as chats and tasks but never become suggested projects', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,errors,writes}=await launchLibrary(t,[
    {key:'fix',name:'诊断连接',machineId:'linux',cwd:'/home/.my-agents/selfheal/1234abcd',gitBranch:'selfheal/1234abcd'},
    {key:'legacy',name:'检查历史',machineId:'mac',cwd:'/home/.claude/selfheal/2234abcd'},
    {key:'custom',name:'检查配置',machineId:'mac',cwd:'/custom/selfheal/3234abcd',gitBranch:'selfheal/3234abcd'},
    {key:'real',name:'产品设计',machineId:'mac',cwd:'/repos/4234abcd'},
  ],[
    {id:'extra',messageId:'selfheal-5234abcd',prompt:'校验网络',state:'completed',jobMeta:{cwd:'/custom/selfheal/5234abcd'}},
    {id:'normal',prompt:'测试',state:'completed',jobMeta:{cwd:'/repos/task-project'}},
  ]);
  const projects=page.locator('[data-group-key="projects"]');
  await projects.locator('header button').click();
  await projects.getByRole('button',{name:'4234abcd'}).waitFor();
  assert.doesNotMatch(await projects.innerText(),/[123]234abcd/);
  assert.equal(await page.locator('#list > .session-row [data-sid="fix"]').count(),1);
  await page.keyboard.press('Control+k');
  const finder=page.locator('.conversation-finder[open]'), options=finder.getByRole('option');
  await finder.getByRole('button',{name:'项目',exact:true}).click();
  await options.filter({hasText:'task-project'}).waitFor();
  assert.doesNotMatch(await finder.innerText(),/[1235]234abcd/);
  assert.match(await finder.innerText(),/4234abcd/);
  await finder.getByRole('button',{name:'对话',exact:true}).click();
  await finder.locator('input').fill('1234abcd');
  await options.filter({hasText:'诊断连接'}).waitFor();
  await finder.getByRole('button',{name:'任务',exact:true}).click();
  await finder.locator('input').fill('5234abcd');
  await options.filter({hasText:'校验网络'}).waitFor();
  assert.deepEqual(errors,[]);
  assert.deepEqual(writes,[]);
});

test('folder menu adds an existing conversation, confirms moves and leaves rename separate', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,errors,writes,reject}=await launchLibrary(t);
  const folder=page.locator('[data-group-key="folder:mine"]');
  const more=folder.locator('.library-group-edit');
  await more.tap();
  assert.equal(await page.locator('.library-dialog[open]').count(),0);
  const add=folder.getByRole('button',{name:'添加对话',exact:true});
  await add.waitFor();
  await page.keyboard.press('Escape');
  await more.press('Enter');
  await add.press('Enter');
  const dialog=page.locator('.library-picker[open]'), search=dialog.locator('input[type=search]');
  await search.fill('跨端 排查');
  const choice=dialog.locator('.library-candidate');
  assert.equal(await choice.count(),1);
  await choice.tap();
  assert.match(await dialog.innerText(),/收藏/);
  assert.equal(writes.length,0);
  reject(true);
  await dialog.locator('.primary').tap();
  await dialog.getByRole('alert').filter({hasText:'目标文件夹不存在'}).waitFor();
  assert.equal(await folder.locator('.library-group-toggle').getAttribute('aria-expanded'),'false');
  reject(false);
  await dialog.locator('.primary').tap();
  await folder.locator('[data-sid="child"]').waitFor();
  assert.deepEqual(writes,[0,1].map(()=>({action:'move',id:'mine',sessions:['root','child']})));
  await more.tap();
  await folder.getByRole('button',{name:'编辑文件夹'}).tap();
  assert.equal(await page.locator('.library-dialog[open] input[name=name]').inputValue(),'产品研发');
  await page.keyboard.press('Escape');
  await page.setViewportSize({width:375,height:812});
  await page.evaluate(()=>{document.body.dataset.libraryOpen='true';applyFontScale(150);applyTheme('glass');});
  await page.locator('[data-group-key="folder:favorites"] .library-group-edit').tap();
  await search.fill('工具 Linux');
  await choice.tap();
  assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1));
  await dialog.locator('.primary').tap();
  await page.locator('[data-group-key="folder:favorites"] [data-sid="tools"]').waitFor();
  assert.deepEqual(writes.at(-1),{action:'move',id:'',sessions:['tools']});
  assert.deepEqual(errors,[]);
});

test('project list supports long directories, filters, keyboard and localized narrow layouts', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,errors,writes}=await launchLibrary(t);
  await page.evaluate(()=>{
    stopRoutePoll();
    state.items.unshift({name:'另一个项目',key:'extra',machineId:'mac',cwd:'/b/tools',engine:'claude'});
    for (let i=0;i<85;i++) state.items.push({key:'s'+i,name:'调试 '+i,cwd:'/a/app',machineId:'mac',engine:'codex'});
    renderList();
  });
  const projects=page.locator('[data-group-key="projects"]');
  await projects.locator('header button').click();
  assert.equal(await projects.getByRole('button',{name:'/b/tools · Mac',exact:true}).count(),1);
  const group=projects.locator('[data-group-key="project:app"]');
  await group.locator('.library-group-toggle').press('Enter');
  assert.equal(await group.locator('[data-sid]').count(),80);
  await group.locator('.library-show-more').click();
  assert.equal(await group.locator('[data-sid]').count(),87);
  await page.evaluate(()=>{state.keyword='另一个项目';renderList();});
  assert.equal(await projects.locator('.library-group').count(),1);
  await page.setViewportSize({width:320,height:740});
  await page.evaluate(async()=>{
    state.keyword=''; await setLang('en',false);
    document.body.dataset.libraryOpen='true'; applyFontScale(150); applyTheme('dark');
  });
  assert.equal(await projects.locator('header button').textContent(),'Projects');
  const folder=page.locator('[data-group-key="folder:mine"]');
  await folder.locator('.library-group-edit').tap();
  await folder.getByRole('button',{name:'Add conversation'}).tap();
  const picker=page.locator('.library-picker[open]');
  assert.equal(await picker.locator('.library-candidate').count(),80);
  await picker.locator('input').fill('调试 84');
  await picker.locator('input').press('ArrowDown');
  await page.keyboard.press('Enter');
  assert.equal(await picker.locator('.primary').isEnabled(),true);
  await page.keyboard.press('Escape');
  await picker.waitFor({state:'detached'});
  assert.equal(await folder.isVisible(),true);
  await page.evaluate(async()=>{await setLang('ja',false);toggleLibrary(true);});
  await folder.locator('.library-group-edit').tap();
  await folder.getByRole('button',{name:'会話を追加'}).waitFor();
  await page.evaluate(()=>{document.querySelector('#list').scrollTop+=180;});
  await folder.locator('.library-folder-menu').waitFor({state:'hidden'});
  assert.deepEqual(writes,[]);
  assert.deepEqual(errors,[]);
});
