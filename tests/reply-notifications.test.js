const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname,'..');
const enabled = {skip:!process.env.CHAT_WINDOW_CHROME};
const base = 'http://127.0.0.1:8123';
async function fixture(t,permission='default') {
  const browser=await require('playwright').chromium.launch({executablePath:process.env.CHAT_WINDOW_CHROME});
  t.after(()=>browser.close());
  const ctx=await browser.newContext({locale:'zh-CN',viewport:{width:1200,height:820},hasTouch:true});
  const html=require('../http/panel-themes').loadPanelThemes(path.join(root,'themes')).render(fs.readFileSync(path.join(root,'index.html'),'utf8'));
  const errors=[], writes=[], replies=[];
  await ctx.addInitScript(permission=>{
    window.notices=[]; window.requests=0;
    window.Notification=class {
      static get permission(){return localStorage.getItem('mock-grant') || permission;}
      static async requestPermission(){window.requests++;localStorage.setItem('mock-grant','granted');return 'granted';}
      constructor(title,opts){this.title=title;this.opts=opts;window.notices.push(this);}
      close(){this.closed=true;}
    };
  },permission);
  await ctx.route('**/*',r=>{
    const u=new URL(r.request().url()),p=u.pathname;
    if(r.request().method()!=='GET')writes.push(p);
    if(p==='/settings'||p.startsWith('/sessions'))return r.fulfill({contentType:'text/html',body:html});
    if(p==='/api/engines')return r.fulfill({json:{engines:[{id:'codex',label:'Codex',capabilities:{}}],default:'codex'}});
    if(p==='/api/workspaces')return r.fulfill({json:{selfId:'local',machines:[{id:'local',online:true}],config:{projects:[]}}});
    if(p==='/api/chat/status')return r.fulfill({json:{sources:[{id:'local',running:[],requests:[],replies}]}});
    if(p==='/api/sessions')return r.fulfill({json:{items:[{key:'session-123',name:'sensitive title',machineId:'local',engine:'codex'}]}});
    if(p==='/api/sessions/session-123')return r.fulfill({json:{session:true,name:'name',path:'/tmp/test',content:'answer arrived',meta:{}}});
    if(p.startsWith('/api/'))return r.fulfill({json:{items:[],routes:{},models:[],accounts:[]}});
    if(p.endsWith('.js')||p.endsWith('.css'))return r.fulfill({path:path.join(root,p)});
    return r.abort();
  });
  async function open() {
    const page=await ctx.newPage();page.setDefaultTimeout(22000);
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(base+'/settings',{waitUntil:'domcontentloaded'});
    await page.waitForSelector('.product-page');
    assert.equal(await page.locator('#reply-notifications').count(),1);
    return page;
  }
  return {open,page:await open(),errors,writes,replies};
}
const select=async (page,mode)=>page.locator('#reply-notifications [data-mode="'+mode+'"]').tap();
const receipt=(id,extra={})=>({id,sessionId:'session-123',engine:'codex',ageMs:0,...extra});
const observe=(page,rows)=>page.evaluate(rs=>replyNotifications.observe([{id:'local',running:[],requests:[],replies:rs}],Date.now()),rows);

test('system notifications require opt-in, are shared across tabs and open the exact session detail',enabled,async t=>{
  const {page,open,errors,writes}=await fixture(t);
  await observe(page,[receipt('before')]);
  assert.deepEqual(await page.evaluate(()=>[requests,notices.length]),[0,0]);
  await select(page,'all');
  await page.waitForFunction(()=>requests===1);
  await page.locator('#reply-notifications [data-test-notice]').click();
  await page.waitForFunction(()=>notices.length===1);
  const second=await open();
  assert.equal(await second.locator('[data-mode="all"]').getAttribute('aria-pressed'),'true');
  const rows=[receipt('stale',{ageMs:180000}),receipt('unsafe',{sessionId:'../other'}),receipt('fresh')];
  await Promise.all([observe(page,rows),observe(second,rows)]);
  await observe(page,rows);
  const count=p=>p.evaluate(()=>notices.filter(n=>!n.closed).length);
  const total=()=>Promise.all([page,second].map(p=>p.evaluate(()=>notices.length))).then(a=>a[0]+a[1]);
  assert.equal(await total(),2);
  const owner=await second.evaluate(()=>notices.length)?second:page;
  assert.ok(await count(owner));
  const info=await owner.evaluate(()=>{const n=notices.at(-1);n.onclick({preventDefault(){}});return n.opts});
  assert.doesNotMatch(JSON.stringify(info),/sensitive|session-123|answer arrived/);
  await owner.waitForURL('**/sessions/session-123?view=detail');
  await owner.locator('.session-detail-actions').waitFor();
  assert.match(await owner.locator('#render').innerText(),/answer arrived/);
  const settings=owner===second?page:second;
  await select(settings,'off');
  await observe(owner,[receipt('later')]);
  assert.equal(await total(),2);
  assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
});

test('background mode suppresses a focused reply but delivers completions while another page is open',enabled,async t=>{
  const {page,replies,errors}=await fixture(t,'granted');
  await select(page,'background');
  await page.evaluate(()=>{state.type='sessions';state.current='session-123'; document.hasFocus=()=>true;});
  await observe(page,[receipt('visible')]);
  assert.equal(await page.evaluate(()=>notices.length),0);
  await page.evaluate(()=>{state.type='settings';state.current=null;});
  replies.push(receipt('visible'),receipt('elsewhere'));
  await page.waitForFunction(()=>notices.length===1,null,{timeout:15000});
  await observe(page,replies);
  assert.equal(await page.evaluate(()=>notices.length),1);
  assert.deepEqual(errors,[]);
});

test('denied permission falls back to a keyboard accessible card on narrow screens',enabled,async t=>{
  const {page,errors}=await fixture(t,'denied');
  await page.setViewportSize({width:340,height:780});
  await select(page,'all');
  assert.match(await page.locator('#reply-notifications').innerText(),/浏览器.*阻止|系统通知.*禁用/);
  await observe(page,[receipt('first')]);
  const card=page.locator('.reply-notice');
  await card.waitFor();
  assert.deepEqual(await page.evaluate(()=>[requests,notices.length]),[0,0]);
  assert.ok(await card.evaluate(el=>el.getBoundingClientRect().right<=innerWidth && el.getBoundingClientRect().left>=0));
  await card.locator('[data-open-reply]').press('Enter');
  await page.waitForURL('**/sessions/session-123?view=detail');
  assert.equal(await card.count(),0);assert.deepEqual(errors,[]);
});
