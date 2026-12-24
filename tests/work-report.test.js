const test = require('node:test');
const assert = require('node:assert/strict');
const { buildWorkReport } = require('../core/work-report');

test('work report scopes both sides of the ledger before paging and counts only dated usage within the UTC window', () => {
  const now = new Date('2026-06-08T02:00:00Z');
  const row = (id,project,last,engine='claude') => ({id,project,last:Date.parse(last),engine,title:id});
  const rows = [row('a','one','2026-06-08'), row('b','one','2026-06-07','codex'), row('c','one','2026-06-06'),
    row('d','one','2026-06-05'), row('other','two','2026-06-08'), row('old','one','2026-06-01')];
  const usage = {
    a:[['2026-06-01',1000,100],['2026-06-02',10,0],['2026-06-08',15,null]],
    b:[['2026-06-07',40,null]], c:[['2026-06-06',5,.5]], other:[['2026-06-08',50,1]],
  };
  const read = (row,start,add) => (usage[row.id] || []).forEach(values => add(...values));
  const params = {days:7,project:'one',sort:'cost',offset:0,limit:2};
  const first = buildWorkReport(rows,params,read,now);
  assert.equal(first.total,4);
  assert.deepEqual(first.totals,{tokens:70,costUsd:.5,meteredItems:3,pricedItems:1,partialItems:1});
  assert.deepEqual(first.items.map(r=>[r.id,r.pricing,r.costUsd]),[['c','priced',.5],['a','partial',0]]);
  assert.equal(first.daily.reduce((s,d)=>s+d.tokens,0),70);
  const second = buildWorkReport(rows,{...params,offset:2},read,now);
  assert.deepEqual(second.totals,first.totals);
  assert.deepEqual(second.items.map(r=>[r.id,r.pricing,r.tokens]),[['b','unpriced',40],['d','unmetered',null]]);
  const codex = buildWorkReport(rows,{...params,engine:'codex',sort:'tokens'},read,now);
  assert.equal(codex.totals.costUsd,null);
  assert.deepEqual(codex.items.map(r=>r.id),['b']);
  assert.equal(buildWorkReport(rows,{...params,days:0},read,now).totals.tokens,1070);
});

test('work estimates use the published rate of the recorded model, with distinct cache and time bands',()=>{
  const {publicRate,estimate}=require('../core/model-pricing');
  const opus=publicRate('group/auto-claude-opus-5-5');
  assert.equal(estimate(opus,{input:100,cached:200,output:50,write5m:40,write1h:10}),
    (100*4+200*.2+50*20+40*5+10*8)/1e6);
  assert.equal(estimate(publicRate('group/auto-gemini-4-neon'),{input:200,cached:100,output:10}),(600+15+150)/1e6);
  assert.equal(publicRate('claude-gpt-6-1-sol-max[1m]',{input:272001}).inputUsd,4);
  assert.equal(publicRate('gpt-6.3-astra',{input:272000,tier:'priority'}).outputUsd,80);
  assert.equal(publicRate('gpt-6.3-astra',{input:272001,tier:'priority'}).cachedUsd,1.6);
  assert.equal(publicRate('gpt-6.3-astra',{input:272001,tier:'priority'}).outputUsd,120);
  const flash=iso=>publicRate('claude-deepseek-v4-1-flash-max[1m]',{at:Date.parse(iso)});
  assert.equal(flash('2026-12-24T01:00:00Z').inputUsd,.3);
  assert.equal(flash('2026-12-24T04:00:00Z').outputUsd,.6);
  assert.equal(flash('2026-12-26T06:00:00Z').cachedUsd,.003);
  assert.equal(flash('2026-10-01T06:00:00Z').inputUsd,.15);
  assert.equal(publicRate('proxy/user-gpt-6.3-astra'),null);
  assert.equal(publicRate('unknown-claude-opus-5-5'),null);
  assert.equal(publicRate('gpt-6.3-astra',{tier:'other'}),null);
  assert.equal(estimate(null,{input:1,cached:0,output:0}),null);
});

test('manual work prices override all bands; usage remains visible when a model is unpriced',()=>{
  const {addUsage}=require('../core/work-report');
  const rows=[{id:'a',engine:'codex',last:Date.now()},{id:'b',engine:'claude',last:Date.now()-1}];
  const usage={input:100000,cached:100000,output:10000};
  const read=rates=>buildWorkReport(rows,{days:0,limit:1},(row,start,add)=>{
    addUsage(add,rates,'2026-01-01','gpt-6.3-astra',usage,{tier:'priority'});
    if(row.id==='b')addUsage(add,rates,'2026-01-01','unlisted',usage);
  },new Date('2026-12-24'));
  const report=read(new Map());
  assert.equal(report.totals.tokens,630000);
  assert.equal(report.totals.costUsd,4.96);
  assert.equal(report.totals.partialItems,1);
  assert.equal(report.breakdown.find(x=>x.model==='gpt-6.3-astra').cached,200000);
  const changed=read(new Map([['gpt-6.3-astra',{inputUsd:1,cachedUsd:0,outputUsd:0}]]));
  assert.equal(changed.totals.costUsd,.2);
  assert.equal(changed.breakdown.find(x=>x.model==='gpt-6.3-astra').rate.band,'manual');
});

test('work report shows price bands and per-session totals, custom rates and unknown models on small screens', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const fs=require('node:fs'),path=require('node:path');
  const {addUsage}=require('../core/work-report');
  const root=path.resolve(__dirname,'..');
  const browser=await require('playwright').chromium.launch({executablePath:process.env.CHAT_WINDOW_CHROME});
  t.after(()=>browser.close());
  const page=await browser.newPage({locale:'zh-CN',hasTouch:true,viewport:{width:1440,height:940}});
  page.setDefaultTimeout(9000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const html=require('../http/panel-themes').loadPanelThemes(path.join(root,'themes')).render(fs.readFileSync(path.join(root,'index.html'),'utf8'));
  const rows=[{id:'one',title:'用量核对',engine:'codex',last:Date.now(),project:'/demo'},
    {id:'two',title:'未知模型',engine:'claude',last:Date.now()-1000,project:'/demo'}];
  const rates=new Map();
  const model='gpt-6.3-astra';
  await page.route('**/*',async route=>{
    const u=new URL(route.request().url()),p=u.pathname;
    if (p==='/stats') return route.fulfill({contentType:'text/html',body:html});
    if (p==='/api/reports/machines') return route.fulfill({json:{selfId:'local',machines:[{id:'local',online:true,label:'本机',operations:['work','rate','stats','codex/stats']}]}});
    if (p==='/api/reports/rate') {
      const input=route.request().postDataJSON();
      if(input.remove) rates.delete(input.model); else rates.set(input.model,input);
      return route.fulfill({json:{ok:true}});
    }
    if (p==='/api/reports/work') {
      const report=buildWorkReport(rows,{sort:u.searchParams.get('sort'),engine:u.searchParams.get('engine')},(r,start,add)=>{
        const day=new Date().toISOString().slice(0,10);
        if (r.id==='two') return addUsage(add,rates,day,'unknown-model',{input:300,cached:600,output:0});
        addUsage(add,rates,day,model,{input:100000,cached:100000,output:10000},{tier:'priority'});
        addUsage(add,rates,day,model,{input:200000,cached:100000,output:10000},{tier:'priority'});
      });
      return route.fulfill({json:{...report,rates:[...rates.values()]}});
    }
    if(p.startsWith('/api/'))return route.fulfill({json:{items:[],routes:{},accounts:[]}});
    if(p.endsWith('.js') || p.endsWith('.css'))return route.fulfill({path:path.join(root,p)});
    return route.abort();
  });
  await page.goto('http://panel.test/stats',{waitUntil:'domcontentloaded'});
  const total=page.locator('.work-overview dd').nth(2);
  assert.equal(await total.innerText(),'$10.24');
  assert.equal(await page.locator('.work-row .work-cost').last().innerText(),'无单价');
  await page.locator('.work-prices summary').press('Enter');
  assert.match(await page.locator('.work-prices').innerText(),/长上下文/);
  const fee=page.locator('[data-fee="0"]');
  await fee.click();
  assert.equal(await page.locator('.work-fee:visible .fee-group').count(),2);
  assert.match(await page.locator('.work-fee:visible').innerText(),/\$32.*\$1.6.*\$120/s);
  assert.equal(await page.locator('[data-session="one"]').getAttribute('href'),'/sessions/one');
  const form=page.locator('.work-rate-form');
  await page.locator('.report-fold:has(.work-rate-form) summary').click();
  for(const [name,value] of Object.entries({model,inputUsd:1,cachedUsd:0,outputUsd:0}))await form.locator('[name="'+name+'"]').fill(String(value));
  await form.locator('[type=submit]').click();
  await page.waitForFunction(()=>document.querySelectorAll('.work-overview dd')[2]?.innerText==='$0.30');
  await page.locator('.report-fold:has(.work-rate-form) summary').click();
  await form.locator('[name=model]').fill(model);
  await form.locator('[data-action="remove-rate"]').click();
  await page.waitForFunction(()=>document.querySelectorAll('.work-overview dd')[2]?.innerText==='$10.24');
  await page.setViewportSize({width:375,height:820});
  await page.locator('.work-prices summary').tap();
  await fee.tap();
  for (const skin of ['orca','paper','light']) {
    await page.evaluate(s=>applyTheme(s),skin);
    assert.ok(await page.locator('.work-overview,.work-list,.work-fee:visible').evaluateAll(nodes=>nodes.every(e=>e.scrollWidth<=e.clientWidth+1)));
  }
  assert.deepEqual(errors,[]);
});
