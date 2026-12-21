const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

// Run the actual launch page against a local fixture. No login or model traffic.
test('browser: project picker remembers paths, maps execution machines and submits the created project', {skip:!process.env.CHAT_WINDOW_CHROME}, async t => {
  const browser = await require('playwright').chromium.launch({executablePath:process.env.CHAT_WINDOW_CHROME});
  t.after(() => browser.close());
  const page = await browser.newPage({hasTouch:true,isMobile:true,viewport:{width:375,height:812}});
  page.setDefaultTimeout(5000);
  const html = require('../http/panel-themes').loadPanelThemes(path.join(root,'themes')).render(read('index.html'));
  const engines = ['codex','claude','deepseek'].map(id => ({id,label:id,capabilities:{accounts:true,images:true}}));
  const sent = [];
  let projects=[{id:'mapped',name:'Design',paths:{mac:'/work/design'}}];
  const items=['tools','design','tools','tools'].map((name,i)=>({key:'saved-'+i,engine:'codex',name,repository:'/work/'+name,cwd:'/work/tmp-'+i,machineId:'mac'}));
  items.push({key:'remote',machineId:'linux',name:'remote',cwd:'/work/tools',engine:'codex'});
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()).pathname;
    if (url === '/sessions') return route.fulfill({contentType:'text/html',body:html});
    if (url === '/api/engines') return route.fulfill({json:{engines,default:'claude'}});
    if (url === '/api/proxy/models') {
      return route.fulfill({json:{sharedDefault:'demo-model',preferredEffort:'medium',models:[{id:'demo-model'}]}});
    }
    if (url === '/api/workspaces') {
      if(req.method()==='PUT') projects=req.postDataJSON().projects;
      return route.fulfill({json:{selfId:'mac',config:{projects},machines:[{id:'mac',label:'Mac',online:true,defaultDirectory:'/work/design'},{id:'linux',label:'Linux',online:true}]} });
    }
    if(url==='/api/sessions') return route.fulfill({json:{items}});
    if(url==='/api/workspaces/directories') return route.fulfill({json:{cwd:'/new/side',directories:[]}});
    if (url.endsWith('/model-state')) return route.fulfill({json:{sessionId:'saved',engine:'codex',mode:'panel',effort:'medium'}});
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
  const project=page.locator('#chat-project'), list=page.locator('.launch-project-list');
  await page.waitForFunction(()=>chatView.machineId==='mac' && state.items.length===5);
  for (const width of [320,375,600]) {
    await page.setViewportSize({width,height:812});
    for (const size of [100,150]) {
      await page.evaluate(n=>applyFontScale(n),size);
      const rects=await page.locator('.composer-picker,#chat-attach,#chat-send').evaluateAll(els=>
        els.filter(e=>e.offsetWidth).map(e=>e.getBoundingClientRect().toJSON()));
      assert.ok(rects.every((r,i)=>r.left>=0 && r.right<=width && (!i || r.left>=rects[i-1].right-0.5 || r.top>=rects[i-1].bottom-0.5)), JSON.stringify({width,size,rects}));
    }
  }
  await page.evaluate(()=>applyFontScale(100));
  await page.setViewportSize({width:375,height:812});
  await project.tap();
  assert.deepEqual(await list.locator('strong').allTextContents(),['tools','Design','tools']);
  await list.locator('button').first().tap();
  assert.equal(await page.evaluate(()=>chatView.cwd),'/work/tools');
  await project.tap();
  await page.locator('#chat-launch-folder').tap();
  await page.locator('.directory-browser [data-choose]').tap();
  await page.waitForFunction(()=>chatView.cwd==='/new/side');
  await page.reload();
  await page.evaluate(async()=>{await initialEngineLoad; startChatDraft();});
  await page.waitForFunction(()=>chatView.machineId==='mac');
  await page.setViewportSize({width:1250,height:930});
  await project.click();

  assert.ok((await list.locator('strong').allTextContents()).includes('side'));
  await page.locator('.launch-projects input').fill('Linux');
  await page.locator('.launch-projects input').press('Enter');
  assert.deepEqual(await page.evaluate(()=>[chatView.machineId,chatView.cwd,chatView.workspaceId]),['linux','/work/tools','']);
  await project.click();
  await page.locator('#chat-create-project').click();
  await page.locator('.project-editor input[name="name"]').fill('Mobile');
  await page.locator('.project-editor input[name="path"]').fill('/work/mobile');
  await page.locator('.project-editor .primary').click();
  await page.waitForFunction(()=>chatView.cwd==='/work/mobile');
  assert.equal(await project.locator('.picker-full').textContent(),'Mobile');
  await page.locator('#chat-prompt').fill('test');
  await Promise.all([page.waitForResponse('**/api/chat'),page.locator('#chat-send').click()]);
  assert.deepEqual([sent[0].machineId,sent[0].cwd,sent[0].workspaceId],['linux','/work/mobile',projects.at(-1).id]);
});

test('project choices combine repository roots and selections without mixing machines', () => {
  const storage = new Map();
  const ctx = { localStorage:{getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value)} };
  require('node:vm').runInNewContext(read('directory-browser.js'),ctx);
  const data={selfId:'mac',machines:[{id:'mac'},{id:'server'}],config:{projects:[{id:'app',name:'Application',paths:{mac:'/repo/app/'}}]}};
  const sessions=[{machineId:'local',cwd:'/tmp/worktree',repository:'/repo/app'},{machineId:'server',cwd:'/repo/app'}];
  const active={machineId:'mac',cwd:'/repo/app'};
  for(let i=0;i<3;i++) ctx.launchProjectHistory('mac',{machineId:'mac',path:'/repo/lib'});
  const rows=ctx.launchProjectRows(data,sessions,ctx.launchProjectHistory('mac'),active);
  assert.deepEqual(Array.from(rows,r=>[r.machineId,r.name,r.count]),[['mac','lib',3],['mac','Application',1],['server','app',1]]);
  assert.equal(rows[1].workspaceId,'app');
  assert.equal(ctx.launchProjectHistory('another').length,0);
});

test('automatic project suggestions skip repair worktrees without hiding real hex names or explicit projects', () => {
  const ctx = {};
  require('node:vm').runInNewContext(read('directory-browser.js'),ctx);
  const mapped = '/data/.my-agents/selfheal/00000001';
  const data = {selfId:'local', machines:[{id:'local'}], config:{projects:[
    {id:'known',name:'Registered',paths:{local:mapped}},
  ]}};
  const sessions = [
    {cwd:'/data/.my-agents/selfheal/11111111/'},
    {repository:'/data/.claude/selfheal/22222222',cwd:'/data/.claude/selfheal/22222222'},
    {cwd:'/custom/selfheal/abcd1234',gitBranch:'selfheal/abcd1234'},
    {cwd:mapped}, {cwd:'/code/abcd1234'}, {cwd:'/code/selfheal/deadbeef',gitBranch:'main'},
    {cwd:'/code/.claude/selfheal/docs'}, {cwd:'/tmp/tree',worktree:{repository:'/code/app'}},
  ];
  const rows = ctx.launchProjectRows(data,sessions,[],{machineId:'local'});
  assert.deepEqual(Array.from(rows,r=>r.name).sort(), ['Registered','abcd1234','app','deadbeef','docs']);
});
