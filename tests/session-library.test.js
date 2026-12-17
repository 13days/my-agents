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
