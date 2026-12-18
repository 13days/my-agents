const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

// Run the actual launch page against a local fixture. No login or model traffic.
test('browser: chat uploads a large mobile photo and keeps valid clipboard and drop images', {skip:!process.env.CHAT_WINDOW_CHROME}, async t => {
  const browser = await require('playwright').chromium.launch({executablePath:process.env.CHAT_WINDOW_CHROME});
  t.after(() => browser.close());
  const page = await browser.newPage({hasTouch:true,isMobile:true,viewport:{width:375,height:812}});
  page.setDefaultTimeout(5000);
  const html = require('../http/panel-themes').loadPanelThemes(path.join(root,'themes')).render(read('index.html'));
  const engines = ['codex','claude','deepseek'].map(id => ({id,label:id,capabilities:{accounts:true,images:true}}));
  const sent = [];
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()).pathname;
    if (url === '/sessions') return route.fulfill({contentType:'text/html',body:html});
    if (url === '/api/engines') return route.fulfill({json:{engines,default:'claude'}});
    if (url === '/api/proxy/models') {
      return route.fulfill({json:{sharedDefault:'demo-model',preferredEffort:'medium',models:[{id:'demo-model'}]}});
    }
    if (url === '/api/workspaces') {
      return route.fulfill({json:{selfId:'local',config:{projects:[]},machines:[{id:'local',online:true}]}});
    }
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
  const bytes = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 1800; canvas.height = 1200;
    const ctx = canvas.getContext('2d'), pixels = ctx.createImageData(canvas.width,canvas.height);
    const data = new Uint8Array(pixels.data.buffer);
    for(let i=0;i<data.length;i+=65536) crypto.getRandomValues(data.subarray(i,i+65536));
    for(let i=3;i<data.length;i+=4) data[i]=255;
    ctx.putImageData(pixels,0,0);
    const blob = await new Promise(resolve=>canvas.toBlob(resolve));
    const files = new DataTransfer();
    files.items.add(new File([blob],'phone.png',{type:'image/png'}));
    const picker = document.querySelector('#chat-image-file');
    picker.files=files.files;
    picker.dispatchEvent(new Event('change'));
    return blob.size;
  });
  assert.ok(bytes>5242880);
  await page.waitForFunction(()=>!chatView.readingImages);
  const previews = page.locator('#chat-attachments img');
  assert.equal(await previews.count(),1);
  for(const mode of ['drop','paste']) {
    await page.evaluate(async mode=>{
      const dt=new DataTransfer(), canvas=document.createElement('canvas');
      const jpeg=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg'));
      if(mode==='drop') {
        dt.items.add(new File(['GIF89a',new Uint8Array(5242880)],'big.gif',{type:'image/gif'}));
        dt.items.add(new File(['bad'],'invalid.png',{type:'image/png'}));
      }
      for(let i=0;i<10;i++) dt.items.add(new File([jpeg],'photo.jpg',{type:mode==='drop'?'':'image/jpg'}));
      if(mode==='drop') document.querySelector('#chat-form').dispatchEvent(new DragEvent('drop',{dataTransfer:dt}));
      else document.querySelector('#chat-prompt').dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt}));
    },mode);
    await page.waitForFunction(()=>!chatView.readingImages);
  }
  assert.equal(await previews.count(),20);
  assert.equal(await page.locator('#chat-attachment-count').innerText(),'20 / 20');
  assert.ok(await page.locator('#chat-attachments').evaluate(el=>el.scrollHeight>el.clientHeight && el.clientHeight<innerHeight/3));
  await previews.evaluateAll(nodes=>Promise.all(nodes.map(n=>n.decode())));
  await Promise.all([page.waitForResponse(r=>r.url().endsWith('/api/chat')),page.locator('#chat-send').click()]);
  const images=sent[0].images;
  assert.equal(require('../core/chat-input').imageContent(images).length,20);
  assert.deepEqual(images.slice(1).map(i=>i.mimeType),Array(19).fill('image/jpeg'));
  assert.ok(images.every(i=>Buffer.from(i.data,'base64').length<=5242880));
});
