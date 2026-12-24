const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');

function setup() {
  const observers = [];
  class Observer {
    constructor(callback) { this.callback = callback; this.rows = new Set(); observers.push(this); }
    observe(row) { this.rows.add(row); }
    unobserve(row) { this.rows.delete(row); }
    disconnect() { this.rows.clear(); }
    send(row, isIntersecting) {
      this.callback([{target: row, isIntersecting, boundingClientRect:{height:426.5}}], this);
    }
  }
  const context = {
    IntersectionObserver: Observer, CSS:{supports:()=>true}, localStorage:{getItem:()=>null},
    getComputedStyle:()=>({paddingTop:'12px',paddingBottom:'12px',borderTopWidth:'1px',borderBottomWidth:'1px'}),
    document:{getSelection:()=>null,querySelector:selector=>selector.startsWith('link') ? {sheet:{}} : null},
  };
  vm.runInNewContext(read('chat-window.js'), context);
  const api = context.ChatWindow, rows = [];
  const transcript = {querySelectorAll:()=>rows};
  const box = {isConnected:true, followingTail:true, firstElementChild:transcript, contains:node=>node===box, querySelectorAll:()=>rows};
  function add(timing = {text:'raw'},replyText) {
    const row = {parentElement:transcript,style:{},classList:{add(){},replace(){}},matches:()=>false,
      querySelector:()=>row.open,querySelectorAll:()=>[],paints:0};
    const body = row.body = {parentElement:row, timing, replyText};
    if (api.defer(body, () => { row.paints++; body.textContent = 'formatted'; })) rows.push(row);
    return row;
  }
  return {api, context, box, rows, add, observers};
}

test('short history, opt out, missing browser support and running tools stay eager', () => {
  const {api,context,add,rows} = setup();
  assert.equal(api.enabled([{}]),false);
  assert.equal(api.enabled([{}],47),true);
  assert.equal(api.enabled([{text:'x'.repeat(13000)}]),true);
  context.localStorage.getItem = ()=>'off';
  assert.equal(api.enabled([],100),false);
  context.localStorage.getItem = ()=>null;
  delete context.IntersectionObserver;
  assert.equal(api.enabled([],100),false);
  add({tools:[{state:'running'}]});
  assert.equal(rows.length,0);
});

test('only the initial tail paints eagerly; repeated restore, scrolling and cache reuse preserve row identity', () => {
  const {api,box,rows,add,observers} = setup();
  for (let i=0;i<100;i++) add();
  const first = rows[0], body = first.body;
  api.sync(box); api.sync(box);
  assert.equal(observers.length,1);
  assert.equal(rows.reduce((n,row)=>n+row.paints,0),6);
  const io = observers[0];
  io.send(first,true); io.send(first,true);
  assert.equal(first.paints,1);
  first.open = true; io.send(first,false);
  assert.equal(body.textContent,'formatted');
  first.open = false; io.send(first,false);
  assert.equal(first.style.containIntrinsicBlockSize,'auto 400.5px');
  assert.equal(body.textContent,'raw');
  api.disconnect(box); io.send(first,true);
  assert.equal(io.rows.size,0);
  assert.equal(first.paints,1);
  api.sync(box,{follow:false}); api.show(first);
  assert.equal(first.paints,2);
  assert.equal(first.body,body);
  assert.equal(body.timing.text,'raw');
});

test('cold history keeps the displayed Codex reply separate from the searchable transcript',()=>{
  const {api,box,add,observers}=setup();
  const row=add({text:'note\n\nanswer'},'answer');
  assert.equal(row.body.textContent,'answer');
  api.sync(box); observers[0].send(row,false);
  assert.equal(row.body.textContent,'answer');
  assert.equal(row.body.timing.text,'note\n\nanswer');
});

test('history replacement retires removed rows, restores expanded tools and keeps Find results mounted', () => {
  const {api,box,rows,add,observers} = setup();
  const old = add(); api.sync(box);
  rows.pop(); old.parentElement = null;
  const a = add({tools:[{id:'trace'}]}), b = add();
  api.sync(box,{follow:false,expanded:[{first:'trace'}]});
  assert.equal(observers[0].rows.has(old),false);
  assert.equal(a.paints,1); assert.equal(b.paints,0);
  api.find(box); api.find(box);
  assert.equal(b.paints,1);
  assert.equal(observers[0].rows.size,0);
  const c = add(); api.sync(box);
  assert.equal(c.paints,1);
});

// Optional real-layout regression: provide Playwright and CHAT_WINDOW_CHROME.
test('browser: flex height, native scroll anchor, offscreen unload and full search', {skip:!process.env.CHAT_WINDOW_CHROME}, async t => {
  const browser = await require('playwright').chromium.launch({executablePath:process.env.CHAT_WINDOW_CHROME});
  t.after(()=>browser.close());
  const page = await browser.newPage();
  await page.setContent('<div id="render"><div class="chat-messages" style="height:480px;width:700px"><div class="chat-transcript"></div></div></div>');
  for (const name of ['panel.css','chat-window.css']) await page.addStyleTag({content:read(name)});
  await page.addScriptTag({content:read('chat-window.js')});
  await page.evaluate(()=>{
    window.box = document.querySelector('.chat-messages');
    window.rows = Array.from({length:100},(_,i)=>{
      const row = document.createElement('article'), body = document.createElement('div');
      row.className = 'chat-message assistant'; body.className = 'chat-message-body';
      row.append(body); box.firstElementChild.append(row);
      body.timing = {text:'message '+i};
      ChatWindow.defer(body,()=>{body.innerHTML = `<p style="height:${80+i*2}px">formatted ${i}</p>`;});
      return row;
    });
    ChatWindow.sync(box,{follow:false});
  });
  await page.waitForSelector('article:first-child p',{state:'attached'});
  const before = await page.evaluate(()=>rows[0].getBoundingClientRect().height);
  await page.evaluate(()=>rows[70].scrollIntoView());
  await page.waitForSelector('article:nth-child(71) p',{state:'attached'});
  await page.waitForSelector('article:first-child p',{state:'detached'});
  const result = await page.evaluate(async()=>{
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const height = rows[0].getBoundingClientRect().height, offset = rows[70].getBoundingClientRect().top-box.getBoundingClientRect().top;
    const mounted = document.querySelectorAll('article p').length;
    ChatWindow.find(box);
    return {height,offset,mounted,all:document.querySelectorAll('article p').length};
  });
  assert.equal(result.height,before);
  assert.ok(Math.abs(result.offset)<2,JSON.stringify(result));
  assert.ok(result.mounted<35);
  assert.equal(result.all,100);
});
