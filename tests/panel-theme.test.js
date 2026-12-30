const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { loadPanelThemes } = require('../http/panel-themes');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const embedded = page => page.match(/id="panelThemes">([^<]+)<\/script>/)[1];

test('browser: appearance stays recognizable and search moves between the toolbar and overflow menu', {skip: !process.env.CHAT_WINDOW_CHROME}, async t => {
  const browser = await require('playwright').chromium.launch({executablePath:process.env.CHAT_WINDOW_CHROME});
  t.after(() => browser.close());
  const page = await browser.newPage({locale:'zh-CN', hasTouch:true, viewport:{width:1440,height:840}});
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const panel = loadPanelThemes(path.join(root,'themes')).render(html);
  await page.route('**/*', route => {
    const url = new URL(route.request().url()).pathname;
    if (url === '/sessions') return route.fulfill({contentType:'text/html', body:panel});
    if (url === '/api/engines') return route.fulfill({json:{engines:[{id:'claude',label:'Claude Code',capabilities:{}}],default:'claude'}});
    if (url === '/api/workspaces') return route.fulfill({json:{selfId:'local',machines:[{id:'local',online:true}],config:{projects:[]}}});
    if (url.startsWith('/api/')) return route.fulfill({json:{items:[],routes:{},accounts:[],models:[]}});
    if (url.endsWith('.js') || url.endsWith('.css')) return route.fulfill({path:path.join(root,url)});
    return route.abort();
  });
  await page.goto('http://panel.test/sessions');
  await page.evaluate(async () => { await initialEngineLoad; startChatDraft(); });
  const trigger = page.locator('#displayToggle');
  const menu = page.locator('#displayPanel:popover-open');
  const glyph = button => button.locator('svg').evaluate(svg => [
    svg.innerHTML, svg.getAttribute('aria-hidden'), getComputedStyle(svg).strokeWidth, svg.getBoundingClientRect().width,
  ]);
  assert.equal(await trigger.getAttribute('aria-label'), '外观');
  assert.equal(await trigger.getAttribute('data-icon'), 'appearance');
  assert.match(await trigger.getAttribute('title'), /主题.*背景.*字号.*语言/);
  const appearance = await glyph(trigger);
  assert.equal(appearance[1], 'true');
  await trigger.press('Enter');
  await menu.waitFor();
  const row = menu.locator('#themeRow'), picker = row.locator('.panel-select-trigger');
  assert.equal(await picker.count(), 1, 'theme selection should occupy one dropdown row');
  const choices = row.getByRole('listbox');
  const catalog = JSON.parse(embedded(panel));
  assert.ok((await row.boundingBox()).height <= 48);
  assert.equal(await menu.getByRole('radio').count(), 0);
  assert.equal(await picker.innerText(), '跟随系统');
  assert.equal(await picker.locator('.theme-mini').count(), 2);
  await picker.press('ArrowDown');
  assert.equal(await choices.getByRole('option').count(), catalog.length);
  assert.equal(await choices.locator('.theme-sample').count(), catalog.length);
  assert.ok(await choices.evaluate(el => el.scrollHeight <= el.clientHeight + 1 || el.clientHeight >= 460),
    'use available height before scrolling longer theme lists');
  await page.keyboard.press('End');
  await page.keyboard.press('Escape');
  assert.ok(await choices.isHidden());
  assert.ok(await picker.evaluate(el => document.activeElement === el));
  assert.equal(await picker.innerText(), '跟随系统');
  await picker.press('Enter');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  const last = catalog.at(-1);
  assert.equal(await picker.innerText(), last.label.zh ?? last.label.en ?? Object.values(last.label)[0]);
  assert.equal(await page.evaluate(() => localStorage.getItem('panel-theme')), last.id);
  if (last.preview) assert.equal(await picker.locator('.theme-mini').evaluate(el => el.style.getPropertyValue('--tint')), last.preview[3]);
  await picker.press('Enter');
  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => localStorage.getItem('panel-theme')), null);
  assert.ok(await menu.isVisible());
  await page.keyboard.press('Escape');
  await menu.waitFor({state:'hidden'});
  await page.evaluate(() => { chatView.sessionId='saved'; renderChat(); });
  assert.equal(await page.locator('#chat-find').count(), 0);
  assert.equal(await page.locator('#workspace-search, #conversation-search-open').count(), 2);
  const search = page.locator('#workspace-search');
  const more = page.locator('#session-more');
  const actions = page.locator('#session-actions');
  const menuSearch = actions.getByRole('button',{name:/^(搜索|Search|検索)$/});
  // Unfolded phone with the conversation list pinned. The header itself is narrow.
  await page.setViewportSize({width:692,height:686});
  await page.locator('#conversation-search-open').waitFor();
  assert.ok(await search.isHidden());
  await more.tap();
  assert.equal(await menuSearch.count(),1);
  assert.ok((await menuSearch.boundingBox()).height >= 44);
  await menuSearch.tap();
  const finder = page.locator('.conversation-finder[open]');
  await finder.waitFor();
  assert.ok(await actions.isHidden());
  assert.ok(await finder.locator('input').evaluate(input => input === document.activeElement));
  assert.equal(await finder.locator('[data-tabs] [aria-pressed=true]').innerText(),'全部');
  await finder.getByRole('button',{name:'本次对话'}).tap();
  await page.keyboard.press('Escape');
  await page.locator('#libraryCollapse').tap();
  await search.waitFor();
  assert.ok(await more.isHidden());
  await page.locator('#libraryToggle').tap();
  await more.press('Enter');
  await menuSearch.press('Enter');
  await finder.waitFor();
  await page.keyboard.press('Escape');
  await more.tap();
  await menuSearch.waitFor();
  await page.setViewportSize({width:375,height:820});
  await search.waitFor();
  await actions.waitFor({state:'hidden',timeout:1800});
  for (const [lang,label,width,theme] of [['zh','外观',375,'paper'],['en','Appearance',320,'dark'],['ja','外観',320,'paper'],['ja','外観',600,'glass']]) {
    const height = width === 320 ? 450 : 820;
    await page.setViewportSize({width,height});
    await page.evaluate(async language => { applyFontScale(150); await setLang(language); }, lang);
    assert.ok(await trigger.isHidden());
    await more.tap();
    const entry = actions.getByRole('button',{name:label,exact:true});
    assert.deepEqual(await glyph(entry), appearance);
    assert.equal(await menuSearch.count(),await search.isVisible() ? 0 : 1);
    assert.ok((await entry.boundingBox()).height >= 44);
    await entry.tap();
    const item = catalog.find(item => item.id === theme);
    assert.ok((await picker.boundingBox()).height >= 44);
    await picker.tap();
    const option = choices.getByRole('option', {name:item.label[lang], exact:true});
    assert.ok((await option.boundingBox()).height >= 44);
    const box = await choices.boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= width);
    assert.ok(box.y >= 0 && box.y + box.height <= height);
    if (height === 450) assert.ok(await choices.evaluate(el => el.scrollHeight > el.clientHeight));
    await option.tap();
    assert.ok(await choices.isHidden());
    assert.equal(await picker.innerText(), item.label[lang]);
    assert.ok(await picker.locator('.panel-select-value').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    assert.equal(await page.locator('html').getAttribute('data-skin'), theme);
    const rect = await menu.boundingBox();
    assert.ok(rect.x >= 0 && rect.x + rect.width <= width);
    await page.keyboard.press('Escape');
  }
  await page.setViewportSize({width:1440,height:840});
  await page.locator('.tab[data-type="settings"]').click();
  await page.locator('.product-tile[popovertarget="displayPanel"]').press('Enter');
  await picker.waitFor();
  assert.equal(await row.locator('select').inputValue(), 'glass');
  await picker.click();
  assert.equal(await choices.locator('[aria-selected=true]').count(), 1);
  assert.match(await choices.locator('[aria-selected=true]').innerText(), /リキッドグラス/);
  assert.deepEqual(errors, []);
});

test('appearance preferences restore the color scheme and load only the chosen skin', () => {
  const page = loadPanelThemes(path.join(root, 'themes')).render(html);
  const dataset = {}, media = { matches: true }, attributes = new Map();
  const stylesheet = {
    getAttribute: name => attributes.get(name),
    hasAttribute: name => attributes.has(name),
    setAttribute: (name, value) => attributes.set(name, value),
    removeAttribute: name => attributes.delete(name),
  };
  const context = vm.createContext({
    window: { matchMedia: () => media },
    document: { documentElement: { dataset, style: {} }, getElementById: id => id === 'panelThemes' ? { textContent: embedded(page) } : stylesheet },
    localStorage: { getItem: name => name === 'panel-theme' ? 'glass' : null },
  });
  vm.runInContext(page.match(/<script>([\s\S]*?)<\/script>/)[1], context);
  assert.deepEqual(dataset, { skin: 'glass', theme: 'dark' });
  assert.equal(attributes.get('href'), '/themes/glass.css');
  media.matches = false;
  context.applyTheme('glass');
  assert.deepEqual(dataset, { skin: 'glass', theme: 'light' });
  assert.equal(attributes.get('href'), '/themes/glass.css');
  media.matches = true;
  for (const [skin, theme] of Object.entries({ cloud:'light', obsidian:'dark', celadon:'light', aurora:'dark', orca:'dark' })) {
    context.applyTheme(skin);
    assert.deepEqual(dataset, { skin, theme, palette:'' });
    assert.equal(attributes.get('href'), '/themes/' + skin + '.css');
  }
  context.applyTheme('paper');
  assert.deepEqual(dataset, { skin: 'paper', theme: 'light' });
  assert.equal(attributes.get('href'), '/themes/paper.css');
  for (const [preference, skin, theme] of [
    ['light', 'light', 'light'], ['dark', 'dark', 'dark'], ['retired', 'system', 'dark'], [null, 'system', 'dark'],
  ]) {
    context.applyTheme(preference);
    assert.deepEqual(dataset, { skin, theme, ...(theme === 'dark' && { palette:'' }) });
    assert.equal(attributes.get('href'), theme === 'dark' ? '/themes/dark.css' : undefined);
  }
  media.matches = false;
  context.applyTheme(null);
  assert.deepEqual(dataset, { skin:'system', theme:'light' });
  assert.equal(attributes.has('href'), false);
});

test('palette themes provide localized names and readable foregrounds', () => {
  const directory = path.join(root, 'themes');
  function luminance(hex) {
    const [r,g,b] = hex.match(/../g).map(pair => {
      const c = parseInt(pair, 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  for (const { id, label, palette } of loadPanelThemes(directory).themes) {
    if (!palette) continue;
    for (const lang of ['zh','en','ja']) assert.ok(label[lang], id + ' ' + lang);
    const css = fs.readFileSync(path.join(directory, id + '.css'), 'utf8');
    const colors = Object.fromEntries(Array.from(css.matchAll(/--([\w-]+):\s*#([\da-f]{6})\b/gi),
      ([,name,hex]) => [name, luminance(hex)]));
    for (const [fg,bg] of [['text','bg'], ['muted','bg'], ['faint','panel'], ['accent-ink','accent'],
      ['accent2','selected'], ['annotation','code-bg'], ...((id === 'dark' || id === 'orca') ? [['muted','surface-library'], ['text','surface-reply'], ['text','surface-question'], ['faint','surface-composer'], ['muted','surface-nav']] : [])]) {
      const a = colors[fg], b = colors[bg];
      assert.ok((Math.max(a,b) + .05) / (Math.min(a,b) + .05) >= 4.5, id + ' ' + fg + ' on ' + bg);
    }
  }
});

test('theme selector accepts four colors and keeps themes with invalid previews selectable', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agents-gallery-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  const colors = ['#eff8fa', '#e4f3f5', '#223344', '#126679'];
  const previews = { ocean:colors, short:colors.slice(1), unsafe:[...colors.slice(1), 'url(example)'] };
  for (const [id, preview] of Object.entries(previews)) {
    const manifest = { label:{ en:id }, scheme:'light', baseOnly:true, preview };
    fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify(manifest));
  }
  const warnings = [];
  const catalog = loadPanelThemes(dir, message => warnings.push(message));
  const themes = JSON.parse(embedded(catalog.render(html)));
  assert.deepEqual(themes.map(theme => theme.preview), [colors, undefined, undefined]);
  assert.equal(warnings.length, 2);
});

test('drop-in manifests drive the rendered catalog and the asset allowlist', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agents-themes-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  const write = (name, value) => fs.writeFileSync(path.join(dir, name), value);
  const label = { zh:'远山', en:'<Mountains> $& </script>', ja:'山' };
  const manifest = { label, scheme:'system' };
  write('mountains.json', JSON.stringify(manifest));
  write('mountains.css', ':root { --mountain: 1; }');
  write('auto.json', JSON.stringify({ ...manifest, label:{ en:'Auto' }, default:true, baseOnly:true, order:20 }));
  write('broken.json', '{');
  write('missing.json', JSON.stringify(manifest));
  write('unused.css', '');
  fs.mkdirSync(path.join(dir, 'mountains'));
  write('mountains/snow.webp', 'fixture');
  write('mountains/notes.txt', 'private');
  fs.symlinkSync('notes.txt', path.join(dir, 'mountains', 'alias.webp'));
  const warnings = [];
  const catalog = loadPanelThemes(dir, message => warnings.push(message));
  assert.equal(warnings.length, 2);
  assert.deepEqual(catalog.themes.map(theme => theme.id), ['auto','mountains']);
  assert.deepEqual([...catalog.assets.keys()].sort(), ['/themes/mountains.css', '/themes/mountains/snow.webp']);
  assert.equal(catalog.assets.get('/themes/mountains/snow.webp').type, 'image/webp');
  const data = embedded(catalog.render(html));
  assert.deepEqual(JSON.parse(data), catalog.themes);
  assert.equal(JSON.parse(data)[1].label.en, label.en);
});

test('wallpaper imports preserve frame containers and keep compressing ordinary pictures', async () => {
  const inspect = vm.runInNewContext(fs.readFileSync(path.join(root, 'panel-wallpaper.js'), 'utf8') + '\ninspectWallpaper');
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  function chunk(name, content = '') {
    const bytes = Buffer.from(content);
    const header = Buffer.alloc(8);
    header.writeUInt32BE(bytes.length);
    header.write(name, 4);
    return Buffer.concat([header, bytes, Buffer.alloc(4)]);
  }
  for (const [bytes, type, preserve] of [
    [Buffer.from('GIF89a'), 'image/gif', true],
    [Buffer.from('000000186674797061766973', 'hex'), 'image/avif', true],
    [Buffer.concat([png, chunk('tEXt', 'acTL'), chunk('IDAT')]), 'image/png', false],
    [Buffer.concat([png, chunk('IHDR'), chunk('acTL'), chunk('IDAT')]), 'image/png', true],
    [Buffer.concat([Buffer.from('RIFF0000WEBPVP8X0000'), Buffer.of(0x02)]), 'image/webp', true],
    [Buffer.concat([Buffer.from('RIFF0000WEBPVP8X0000'), Buffer.of(0x10)]), 'image/webp', false],
    [Buffer.from('ffd8ff', 'hex'), 'image/jpeg', false],
  ]) {
    const format = await inspect(new Blob([bytes]));
    assert.equal(format.type, type);
    assert.equal(!!format.preserve, preserve);
  }
  assert.equal(await inspect(new Blob(['not an image'], { type: 'image/gif' })), null);
  assert.match(html.match(/<input[^>]+id="wallpaperFile"[^>]*>/)[0], /image\/gif/);
});

test('split panes leave wallpaper storage, decoding and motion listeners to the host', () => {
  const documentElement = { hasAttribute: name => name === 'data-split-pane' };
  const createWallpaper = vm.runInNewContext(fs.readFileSync(path.join(root, 'panel-wallpaper.js'), 'utf8') + '\ncreatePanelWallpaper', {
    document: { documentElement },
  });
  assert.equal(createWallpaper(), null);
});

test('dark preview colors match the workspace', () => {
  const css = fs.readFileSync(path.join(root, 'themes/dark.css'), 'utf8');
  const { preview } = JSON.parse(fs.readFileSync(path.join(root, 'themes/dark.json'), 'utf8'));
  const colors = Object.fromEntries(Array.from(css.matchAll(/--([\w-]+):\s*(#[\da-f]{6})\b/gi), ([,name,value]) => [name,value]));
  assert.deepEqual(preview, ['bg','panel','text','accent'].map(name => colors[name]));
});

test('orca preview colors match the workspace', () => {
  const css = fs.readFileSync(path.join(root, 'themes/orca.css'), 'utf8');
  const { preview } = JSON.parse(fs.readFileSync(path.join(root, 'themes/orca.json'), 'utf8'));
  const colors = Object.fromEntries(Array.from(css.matchAll(/--([\w-]+):\s*(#[\da-f]{6})\b/gi), ([,name,value]) => [name,value]));
  assert.deepEqual(preview, ['bg','surface-library','text','accent'].map(name => colors[name]));
});

test('Orca assistant Markdown keeps bright headers, compact rows and scrollable wide tables scoped to replies', {skip:!process.env.CHAT_WINDOW_CHROME}, async t=>{
  const browser=await require('playwright').chromium.launch({executablePath:process.env.CHAT_WINDOW_CHROME});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1000,height:800}});
  const md='<h1>执行结果</h1><h2>请求分布</h2><ul><li>运行 <strong>完成</strong></li></ul>'+
    '<table><thead><tr><th>模型</th><th>请求量</th><th>用途</th></tr></thead>'+
    '<tbody><tr><td><code>demo-model</code></td><td>1,200</td><td>摘要</td></tr></tbody></table>';
  await page.setContent('<!doctype html><main id="render" class="wide"><div class="chat-transcript"><article class="chat-message user"><div class="chat-message-body">提问</div></article>'+
    '<article class="chat-message assistant"><div class="chat-message-body">'+md+'</div><footer>时间</footer></article></div>'+
    '<table class="usage"><tr><th>报告</th></tr></table></main>');
  await page.addStyleTag({path:path.join(root,'panel.css')});
  await page.addStyleTag({path:path.join(root,'themes/orca.css')});
  const inspect=skin=>page.evaluate(async skin=>{
    document.documentElement.dataset.skin=skin;
    // Wait for content-visibility:auto to lay out the message after a skin switch.
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const css=s=>getComputedStyle(document.querySelector(s));
    const body=css('.assistant .chat-message-body'), th=css('.assistant th');
    return {ink:body.color,list:css('li').color,header:th.color,weight:Number(th.fontWeight),
      size:parseFloat(body.fontSize),tableSize:parseFloat(css('td').fontSize),heading:parseFloat(css('h2').fontSize),
      row:document.querySelector('tbody td').getBoundingClientRect().height,
      report:css('.usage th').color,user:css('.user .chat-message-body').fontSize,footer:css('footer').color};
  },skin);
  const base=await inspect('dark'), night=await inspect('orca');
  assert.equal(night.list,night.ink);
  assert.notEqual(night.header,night.report);
  assert.ok(night.header.match(/\d+/g).every(n=>Number(n)>=245));
  assert.ok(night.ink.match(/\d+/g).every(n=>Number(n)>=245));
  assert.ok(night.weight>=600 && night.size>=14 && night.tableSize>=13);
  assert.ok(night.heading>night.size && night.heading<=night.size*1.25);
  assert.ok(night.row>=32 && night.row<=38);
  assert.equal(night.user,base.user);
  assert.notEqual(night.ink,night.footer);
  assert.deepEqual(await inspect('dark'),base);
  await inspect('orca');
  await page.setViewportSize({width:320,height:740});
  const widths=await page.evaluate(()=>{
    document.documentElement.style.fontSize='150%';
    const table=document.querySelector('.assistant table');
    table.querySelector('code').textContent='abc123'.repeat(45);
    table.scrollLeft=100;
    return [document.documentElement.scrollWidth,innerWidth,table.scrollLeft,getComputedStyle(table).overflowX];
  });
  assert.ok(widths[0]<=widths[1]+1 && widths[2]>0 && widths[3]==='auto',widths.join(','));
});

// A macOS runner may inherit Reduce Transparency. Exercise both CSS branches
// explicitly without changing the machine's accessibility settings.
async function wallpaperPage(t, viewport, preference = 'no-preference') {
  const browser = await require('playwright').chromium.launch({executablePath:process.env.CHAT_WINDOW_CHROME});
  t.after(()=>browser.close());
  const page = await browser.newPage({viewport});
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setEmulatedMedia', {features:[{name:'prefers-reduced-transparency',value:preference}]});
  assert.equal(await page.evaluate(()=>matchMedia('(prefers-reduced-transparency: reduce)').matches), preference==='reduce');
  return page;
}

test('wallpaper slider tints the navigation and nested tool surfaces without fading text', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const page=await wallpaperPage(t,{width:1440,height:840});
  await page.setContent('<aside id="navrail"><button class="tab active"></button></aside><aside id="sidebar"><button id="superagent-open"></button><input id="search"><div class="item active"></div></aside><main id="render"><article class="chat-message assistant"><details class="chat-tool" open><summary>Read</summary><pre class="chat-tool-input">input</pre><pre class="chat-tool-output">output</pre></details></article></main>');
  await page.addStyleTag({path:path.join(root,'panel.css')});
  await page.addStyleTag({content:'* {transition:none !important}'});
  for(const skin of ['orca','dark','paper','glass','light']){
    const style=skin==='light'?null:await page.addStyleTag({path:path.join(root,'themes',skin+'.css')});
    const colors=await page.evaluate(skin=>{
      const root=document.documentElement;
      root.dataset.skin=skin;root.dataset.theme=['paper','light','glass'].includes(skin)?'light':'dark';
      root.toggleAttribute('data-palette',['orca','dark'].includes(skin));
      const read=()=>Object.fromEntries([...document.querySelectorAll('#navrail,#sidebar,#search,#superagent-open,.chat-tool,pre,.item.active,.tab.active')].map(el=>{
        const css=getComputedStyle(el);
        return [el.id||el.className,[css.backgroundColor,css.opacity]];
      }));
      const original=read();
      root.setAttribute('data-wallpaper','');
      root.style.setProperty('--user-wallpaper-transparency','10%');
      const low=read();
      root.style.setProperty('--user-wallpaper-transparency','85%');
      const high=read();
      root.removeAttribute('data-wallpaper');
      return {original,low,high,reset:read()};
    },skin);
    assert.deepEqual(colors.original,colors.reset);
    for(const [name,[bg,opacity]] of Object.entries(colors.low)){
      assert.notEqual(bg,colors.high[name][0],skin+' '+name);
      assert.equal(opacity,'1');
    }
    await style?.evaluate(el=>el.remove());
  }
});

test('split pane mirrors wallpaper tint and reset without copying the host image', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const page=await wallpaperPage(t,{width:780,height:600});
  await page.setContent('<iframe style="width:375px"></iframe>');
  const frame=page.frames()[1];
  await frame.setContent('<main id="render"><details open class="chat-tool"><summary>Read</summary><pre>content</pre></details></main>');
  await frame.addStyleTag({path:path.join(root,'panel.css')});
  await frame.addScriptTag({path:path.join(root,'panel-wallpaper.js')});
  await frame.evaluate(()=>{document.documentElement.dataset.splitPane='true';createPanelWallpaper();});
  const read=()=>frame.evaluate(()=>getComputedStyle(document.querySelector('pre')).backgroundColor);
  const initial=await read();
  await page.evaluate(()=>{const el=document.documentElement;el.dataset.wallpaper='';el.style.setProperty('--user-wallpaper','url("example")');});
  const before=await read();
  assert.notEqual(initial,before);
  await page.evaluate(()=>document.documentElement.style.setProperty('--user-wallpaper-transparency','20%'));
  assert.notEqual(await read(),before);
  assert.equal(await frame.evaluate(()=>getComputedStyle(document.body).backgroundImage),'none');
  await page.evaluate(()=>delete document.documentElement.dataset.wallpaper);
  assert.equal(await read(),initial);
});

test('reduced transparency keeps the rail and split tool output opaque with a custom wallpaper', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const page=await wallpaperPage(t,{width:1440,height:840},'reduce');
  await page.setContent('<aside id="navrail"></aside><iframe style="width:375px"></iframe>');
  await page.addStyleTag({path:path.join(root,'panel.css')});
  await page.addStyleTag({path:path.join(root,'themes/orca.css')});
  await page.evaluate(()=>Object.assign(document.documentElement.dataset,{skin:'orca',theme:'dark',palette:''}));
  const frame=page.frames()[1];
  await frame.setContent('<main id="render"><details open class="chat-tool"><pre>example</pre></details></main>');
  await frame.addStyleTag({path:path.join(root,'panel.css')});
  await frame.addScriptTag({path:path.join(root,'panel-wallpaper.js')});
  await frame.evaluate(()=>{document.documentElement.dataset.splitPane='true';createPanelWallpaper();});
  const colors=()=>Promise.all([page.locator('#navrail'),frame.locator('pre')].map(node=>
    node.evaluate(el=>[getComputedStyle(el).backgroundColor,getComputedStyle(el).opacity])));
  const initial=await colors();
  for (const [background,opacity] of initial) {
    assert.match(background,/^rgb\(/);
    assert.equal(opacity,'1');
  }
  for (const value of ['10%','85%']) {
    await page.evaluate(value=>{
      const el=document.documentElement;
      el.dataset.wallpaper='';
      el.style.setProperty('--user-wallpaper-transparency',value);
    },value);
    assert.equal(await frame.evaluate(()=>document.documentElement.hasAttribute('data-wallpaper-pane')),true);
    assert.deepEqual(await colors(),initial);
  }
});
