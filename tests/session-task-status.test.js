const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key),
  };
}

function loadTracker(storage = createMemoryStorage()) {
  const html = read('index.html');
  const start = html.indexOf('const SESSION_TASK_STATUS_KEY =');
  const end = html.indexOf('const sessionTaskTracker =', start);
  assert.ok(start > 0 && end > start, 'createSessionTaskTracker must exist in index.html');
  const ctx = vm.createContext({ localStorage: storage });
  vm.runInContext(html.slice(start, end), ctx);
  return { storage, tracker: ctx.createSessionTaskTracker(storage), factory: ctx.createSessionTaskTracker };
}

test('session task tracker: running -> completed -> viewed, with persistence, stages and rename', () => {
  const { storage, tracker, factory } = loadTracker();

  // Never observed running -> idle
  assert.equal(tracker.observe(['s1'], false, { viewed: false }), 'idle');
  assert.equal(tracker.status(['s1']), 'idle');

  // Running -> completed when finished while not viewed
  assert.equal(tracker.observe(['s1'], true, { viewed: false }), 'running');
  assert.equal(tracker.observe(['s1'], false, { viewed: false }), 'completed');
  // Repeated polling keeps completed state
  assert.equal(tracker.observe(['s1'], false, { viewed: false }), 'completed');

  // Persists across page reloads
  const reloaded = factory(storage);
  assert.equal(reloaded.status(['s1']), 'completed');

  // Viewing clears completed state
  assert.equal(reloaded.markViewed(['s1']), true);
  assert.equal(reloaded.status(['s1']), 'idle');
  assert.equal(reloaded.observe(['s1'], false, { viewed: false }), 'idle');

  // Running session finishes while currently viewed -> stays idle (already viewed)
  assert.equal(reloaded.observe(['s2'], true, { viewed: true }), 'running');
  assert.equal(reloaded.observe(['s2'], false, { viewed: true }), 'idle');

  // Running session viewed mid-run then left before completion -> becomes completed when done
  assert.equal(reloaded.observe(['s3'], true, { viewed: true }), 'running');
  assert.equal(reloaded.markViewed(['s3']), false);
  assert.equal(reloaded.observe(['s3'], false, { viewed: false }), 'completed');

  // Multi-stage merged session shares status across stages
  assert.equal(reloaded.observe(['old-stage', 'New-Stage'], true, { viewed: false }), 'running');
  assert.equal(reloaded.observe(['old-stage', 'New-Stage'], false, { viewed: false }), 'completed');
  assert.equal(reloaded.status(['new-stage']), 'completed');
  assert.equal(reloaded.markViewed(['old-stage', 'new-stage']), true);
  assert.equal(reloaded.status(['new-stage']), 'idle');

  // Optimistic ID renamed to permanent session ID preserves running/completed tracking
  assert.equal(reloaded.observe(['draft-1'], true, { viewed: false }), 'running');
  reloaded.rename('draft-1', 'real-1');
  assert.equal(reloaded.observe(['real-1'], false, { viewed: false }), 'completed');

  // Restart/reload while running -> finished after reload transitions to completed
  assert.equal(reloaded.observe(['bg-1'], true, { viewed: false }), 'running');
  const afterReload = factory(storage);
  assert.equal(afterReload.observe(['bg-1'], false, { viewed: false }), 'completed');

  // Deleting a session forgets its tracking state
  assert.equal(afterReload.forget(['bg-1']), true);
  assert.equal(afterReload.status(['bg-1']), 'idle');
});

async function launchPanel(t, { viewport = { width: 1280, height: 800 }, isMobile = false, hasTouch = false, reducedMotion = 'no-preference', initialItems, initialRunning = [], initialFolders = null } = {}) {
  const browser = await require('playwright').chromium.launch({ executablePath: process.env.CHAT_WINDOW_CHROME });
  t.after(() => browser.close());
  const context = await browser.newContext({ locale: 'zh-CN', viewport, isMobile, hasTouch, reducedMotion });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const html = require(root + '/http/panel-themes').loadPanelThemes(path.join(root, 'themes')).render(read('index.html'));
  const engines = ['claude', 'codex'].map(id => ({ id, label: id, capabilities: { accounts: true, images: true } }));
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));

  const state = {
    items: (initialItems || [
      { key: 'sess-a', name: '任务 A', engine: 'claude', machineId: 'mac', cwd: '/work/a', running: false, last: Date.now() - 1000 },
      { key: 'sess-b', name: '任务 B', engine: 'claude', machineId: 'mac', cwd: '/work/b', running: false, last: Date.now() - 2000 },
      { key: 'sess-c', name: '任务 C', engine: 'claude', machineId: 'mac', cwd: '/work/c', running: false, last: Date.now() - 3000 },
    ]).map(item => ({ ...item })),
    running: new Set(initialRunning),
    folders: initialFolders || { folders: [], marks: {} },
  };

  await context.route('**/*', async route => {
    const reqUrl = new URL(route.request().url());
    const url = reqUrl.pathname;
    if (url === '/sessions' || url.startsWith('/sessions/')) return route.fulfill({ contentType: 'text/html', body: html });
    if (url === '/api/engines') return route.fulfill({ json: { engines, default: 'claude' } });
    if (url === '/api/workspaces') {
      return route.fulfill({ json: { selfId: 'mac', config: { projects: [] }, machines: [{ id: 'mac', label: 'Mac', online: true, defaultDirectory: '/work/a' }] } });
    }
    if (url === '/api/proxy/models') {
      return route.fulfill({ json: { sharedDefault: 'demo-model', preferredEffort: 'medium', models: [{ id: 'demo-model' }] } });
    }
    if (url === '/api/proxy/sessions') {
      return route.fulfill({ json: { items: [], routes: {}, accounts: [] } });
    }
    if (url === '/api/session-folders') {
      return route.fulfill({ json: state.folders });
    }
    if (url === '/api/chat/status') {
      const running = [...state.running];
      return route.fulfill({ json: { running, sources: [{ id: 'mac', running, requests: [], executors: [] }] } });
    }
    if (url === '/api/sessions') {
      const items = state.items.map(item => ({ ...item, running: state.running.has(item.key) }));
      return route.fulfill({ json: { items, sessionTags: { tags: [], marks: {} }, sessionFavorites: state.folders } });
    }
    if (/^\/api\/sessions\/[^/]+\/messages$/.test(url)) {
      const id = decodeURIComponent(url.split('/')[3]);
      const found = state.items.find(item => item.key === id);
      return route.fulfill({
        json: {
          id, engine: found?.engine || 'claude', project: found?.cwd || '/work/a', machineId: 'mac', revision: 'rev-1',
          messages: [
            { role: 'user', text: found?.name || id, timestamp: new Date().toISOString() },
            { role: 'assistant', text: '处理完成', timestamp: new Date().toISOString() },
          ],
        },
      });
    }
    if (url.startsWith('/api/')) return route.fulfill({ json: { items: [], routes: {}, accounts: [] } });
    if (url.endsWith('.js') || url.endsWith('.css')) return route.fulfill({ path: path.join(root, url) });
    return route.abort();
  });

  await page.goto('http://panel.test/sessions', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#list .item[data-sid="sess-a"]', { state: 'attached' });
  return { page, errors, state };
}

async function pollNow(page) {
  await page.evaluate(async () => {
    await pollActivity(sessionListEpoch);
  });
}

async function indicatorStyle(page, sid) {
  return page.evaluate(id => {
    const el = document.querySelector(`#list .item[data-sid="${id}"]`);
    if (!el) return null;
    const nm = el.querySelector('.nm');
    const before = getComputedStyle(nm, '::before');
    return {
      running: el.classList.contains('session-running'),
      completed: el.classList.contains('session-completed'),
      title: el.title,
      content: before.content,
      animationName: before.animationName,
      backgroundColor: before.backgroundColor,
      borderTopColor: before.borderTopColor,
      borderTopStyle: before.borderTopStyle,
      width: parseFloat(before.width) || 0,
      height: parseFloat(before.height) || 0,
      itemPaddingLeft: parseFloat(getComputedStyle(el).paddingLeft) || 0,
      titleLeft: el.querySelector('.session-title').getBoundingClientRect().left,
      itemLeft: el.getBoundingClientRect().left,
    };
  }, sid);
}

test('desktop: running shows spinner, finished unviewed shows solid dot, viewing clears it across reload and split panes', { skip: !process.env.CHAT_WINDOW_CHROME }, async t => {
  const { page, errors, state } = await launchPanel(t, { initialRunning: ['sess-a'] });
  await pollNow(page);

  // Open sess-b so sess-a is NOT currently viewed
  await page.click('#list .item[data-sid="sess-b"]');
  await page.waitForSelector('#chat-messages');

  // 1. Running task shows spinner (ring border + spin animation, no solid fill)
  const runningStyle = await indicatorStyle(page, 'sess-a');
  assert.equal(runningStyle.running, true);
  assert.equal(runningStyle.completed, false);
  assert.notEqual(runningStyle.animationName, 'none');
  assert.equal(runningStyle.borderTopStyle, 'solid');
  assert.equal(runningStyle.backgroundColor, 'rgba(0, 0, 0, 0)');
  assert.match(runningStyle.title, /运行中/);
  assert.ok(runningStyle.titleLeft - runningStyle.itemLeft >= runningStyle.width + 6, 'indicator must not overlap session title');

  // 2. Task A finishes while user is viewing Task B -> transitions to solid dot
  state.running.delete('sess-a');
  await pollNow(page);
  const completedStyle = await indicatorStyle(page, 'sess-a');
  assert.equal(completedStyle.running, false);
  assert.equal(completedStyle.completed, true);
  assert.equal(completedStyle.animationName, 'none');
  assert.notEqual(completedStyle.backgroundColor, 'rgba(0, 0, 0, 0)');
  assert.match(completedStyle.title, /已完成，未查看/);

  // 3. Reloading page preserves completed unviewed solid dot
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#list .item[data-sid="sess-a"]');
  await pollNow(page);
  const afterReload = await indicatorStyle(page, 'sess-a');
  assert.equal(afterReload.completed, true);

  // 4. Viewing Task A clears the indicator
  await page.click('#list .item[data-sid="sess-a"]');
  await page.waitForFunction(() => state.current === 'sess-a');
  const viewedStyle = await indicatorStyle(page, 'sess-a');
  assert.equal(viewedStyle.running, false);
  assert.equal(viewedStyle.completed, false);
  assert.equal(viewedStyle.content, 'none');

  // 5. Running and finishing while currently viewing Task A -> clears directly without solid dot
  state.running.add('sess-a');
  await pollNow(page);
  assert.equal((await indicatorStyle(page, 'sess-a')).running, true);
  state.running.delete('sess-a');
  await pollNow(page);
  const viewedFinish = await indicatorStyle(page, 'sess-a');
  assert.equal(viewedFinish.running, false);
  assert.equal(viewedFinish.completed, false);

  // 6. Opening a completed task in split workspace clears its dot
  state.running.add('sess-c');
  await pollNow(page);
  state.running.delete('sess-c');
  await pollNow(page);
  assert.equal((await indicatorStyle(page, 'sess-c')).completed, true);
  await page.click('#split-open');
  await page.waitForSelector('dialog.split-picker .split-result');
  await page.locator('dialog.split-picker .split-result', { hasText: '任务 C' }).click();
  await page.waitForSelector('iframe.split-frame[data-session="sess-c"]');
  const afterSplit = await indicatorStyle(page, 'sess-c');
  assert.equal(afterSplit.completed, false);

  // 7. Running task finishes while visible in split pane -> stays cleared
  state.running.add('sess-c');
  await pollNow(page);
  assert.equal((await indicatorStyle(page, 'sess-c')).running, true);
  state.running.delete('sess-c');
  await pollNow(page);
  assert.equal((await indicatorStyle(page, 'sess-c')).completed, false);

  // 8. Check themes and 150% font scale keep indicators distinct and clear of text
  for (const theme of ['dark', 'light', 'paper', 'orca']) {
    await page.evaluate(name => { applyTheme(name); applyFontScale(1.5); }, theme);
    state.running.add('sess-b');
    await pollNow(page);
    const runTheme = await indicatorStyle(page, 'sess-b');
    assert.equal(runTheme.running, true, theme + ' running');
    assert.ok(runTheme.titleLeft - runTheme.itemLeft >= runTheme.width + 6, theme + ' spinner spacing');
    state.running.delete('sess-b');
    await pollNow(page);
    const doneTheme = await indicatorStyle(page, 'sess-b');
    assert.equal(doneTheme.completed, true, theme + ' completed');
    assert.notEqual(doneTheme.backgroundColor, 'rgba(0, 0, 0, 0)', theme + ' dot visible');
  }

  // 9. Check zh / en / ja title copy for completed unviewed indicator
  for (const [locale, expected] of [['zh', /已完成，未查看/], ['en', /Completed, unviewed/], ['ja', /完了（未確認）/]]) {
    await page.evaluate(l => { setLang(l); document.querySelectorAll('#list .item[data-sid]').forEach(paintSessionActivity); }, locale);
    assert.match((await indicatorStyle(page, 'sess-b')).title, expected);
  }

  assert.deepEqual(errors, []);
});

test('collapsed folder task completing in background and mobile drawer + reduced motion behavior', { skip: !process.env.CHAT_WINDOW_CHROME }, async t => {
  const { page, errors, state } = await launchPanel(t, {
    viewport: { width: 375, height: 812 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'reduce',
    initialRunning: ['sess-a', 'sess-b'],
    initialFolders: {
      revision: 1,
      folders: [{ id: 'f1', name: '项目组' }],
      locations: { 'sess-b': 'f1' },
    },
  });

  // Ensure folder f1 is collapsed so sess-b is not in DOM while running
  await page.evaluate(() => {
    localStorage.setItem('panel-library-groups-v1', JSON.stringify({ 'folder:f1': false }));
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#list .item[data-sid="sess-a"]', { state: 'attached' });
  await pollNow(page);

  // Open mobile drawer, tap sess-a to open it, then reopen mobile drawer (covering sess-a)
  await page.evaluate(() => toggleLibrary(true));
  await page.click('#list .item[data-sid="sess-a"]');
  await page.waitForSelector('#chat-messages');
  await page.evaluate(() => toggleLibrary(true));

  // Reduced motion: spinner stops animating but remains ring (not solid dot)
  const rmRunning = await indicatorStyle(page, 'sess-a');
  assert.equal(rmRunning.running, true);
  assert.equal(rmRunning.animationName, 'none');
  assert.equal(rmRunning.backgroundColor, 'rgba(0, 0, 0, 0)');

  // Both sess-a (under drawer) and sess-b (in collapsed folder) finish
  state.running.delete('sess-a');
  state.running.delete('sess-b');
  await pollNow(page);

  // sess-a finished while drawer covered the chat -> shows solid dot
  assert.equal((await indicatorStyle(page, 'sess-a')).completed, true);

  // Expand folder f1 -> sess-b shows solid dot even though it was hidden when it finished
  await page.click('[data-group-key="folder:f1"] .library-group-toggle');
  await page.waitForSelector('#list .item[data-sid="sess-b"]');
  assert.equal((await indicatorStyle(page, 'sess-b')).completed, true);

  // Tapping sess-a closes drawer and clears its dot
  await page.click('#list .item[data-sid="sess-a"]');
  assert.equal((await indicatorStyle(page, 'sess-a')).completed, false);

  assert.deepEqual(errors, []);
});

test('a stale tab cannot write a viewed completion back while updating an unrelated task',()=>{
  const {storage,tracker:a,factory}=loadTracker();
  a.observe(['read','linked'],true);
  a.observe(['read','linked'],false);
  const b=factory(storage);
  assert.equal(a.markViewed(['read','linked']),true);
  b.observe(['other'],true);
  b.observe(['other'],false);
  const reloaded=factory(storage);
  assert.equal(reloaded.status(['read','linked']),'idle');
  assert.equal(reloaded.status(['other']),'completed');
  assert.equal(a.markViewed('other'),true);
  assert.equal(factory(storage).status('other'),'idle');
});

test('an old running observation cannot finish twice after another window has read it',()=>{
  const {storage,tracker:a,factory}=loadTracker();
  a.observe('task',true);
  const b=factory(storage);
  a.observe('task',false);
  a.markViewed('task');
  assert.equal(b.observe('task',false),'idle');
  assert.equal(factory(storage).status('task'),'idle');
  assert.equal(b.observe('task',true),'running');
  assert.equal(b.observe('task',false),'completed');
});

test('two tabs: opening the finished session clears both lists, including after another task runs and a reload', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,errors,state}=await launchPanel(t,{initialRunning:['sess-a']});
  await pollNow(page);
  state.running.clear(); await pollNow(page);
  assert.equal((await indicatorStyle(page,'sess-a')).completed,true);
  const viewer=await page.context().newPage();
  viewer.on('pageerror',e=>errors.push(e.message));
  await viewer.goto('http://panel.test/sessions',{waitUntil:'domcontentloaded'});
  await viewer.waitForSelector('#list [data-sid="sess-a"].session-completed',{timeout:5000});
  await page.evaluate(()=>stopRoutePoll());
  await viewer.click('#list [data-sid="sess-a"]');
  await viewer.waitForSelector('#chat-messages');
  assert.equal((await indicatorStyle(viewer,'sess-a')).completed,false);
  // The other tab has had no new activity sample yet.
  await page.waitForSelector('#list [data-sid="sess-a"].session-completed',{state:'detached'});

  state.running.add('sess-b');await pollNow(page);
  state.running.clear();await pollNow(page);
  assert.equal((await indicatorStyle(page,'sess-a')).completed,false);
  assert.equal((await indicatorStyle(page,'sess-b')).completed,true);
  await viewer.click('#list [data-sid="sess-c"]');
  await page.reload({waitUntil:'domcontentloaded'});
  await page.waitForSelector('#list [data-sid="sess-b"].session-completed');
  await pollNow(page);
  assert.equal((await indicatorStyle(page,'sess-a')).completed,false);
  state.running.add('sess-a');await pollNow(page);
  state.running.clear();await pollNow(page);
  assert.equal((await indicatorStyle(page,'sess-a')).completed,true);
  assert.deepEqual(errors,[]);
});

test('a stale directory row on list re-render must not recreate a dot for a viewed result', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,errors,state}=await launchPanel(t,{initialRunning:['sess-a']});
  await pollNow(page);
  state.running.clear();await pollNow(page);
  await page.click('#list [data-sid="sess-a"]');
  await page.waitForSelector('#chat-messages');
  await page.click('#list [data-sid="sess-b"]');
  await page.waitForFunction(()=>state.current==='sess-b');
  // At startup, directory rows and cached routes can still refer to the old run.
  await page.evaluate(()=>{
    stopRoutePoll();
    activitySources.clear();
    state.items.find(x=>x.key==='sess-a').running=true;
    renderList();
  });
  await pollNow(page);
  assert.equal((await indicatorStyle(page,'sess-a')).completed,false);
  assert.deepEqual(errors,[]);
});

test('a delayed poll cannot undo a newer read or finish a newer run',()=>{
  const {storage,tracker,factory}=loadTracker();
  tracker.observe('task',true,{sampledAt:1});
  tracker.observe('task',false,{sampledAt:2});
  tracker.markViewed('task');
  const tab=factory(storage);
  assert.equal(tab.observe('task',true,{sampledAt:3}),'idle');
  const at=Date.now()+100;
  assert.equal(tab.observe('task',true,{sampledAt:at}),'running');
  assert.equal(tracker.observe('task',false,{sampledAt:at-1}),'running');
  assert.equal(tab.observe('task',false,{sampledAt:at+1}),'completed');
});

test('a legacy record is still readable and the tracker tolerates unavailable storage',()=>{
  const saved=createMemoryStorage();
  saved.setItem('panel-session-task-status-v1',JSON.stringify({running:['A'],completed:['B']}));
  const {tracker}=loadTracker(saved);
  assert.equal(tracker.status('a'),'running');
  assert.equal(tracker.status('b'),'completed');
  const blocked=loadTracker({getItem(){throw Error('blocked');},setItem(){throw Error('blocked');}}).tracker;
  assert.equal(blocked.observe('a',true),'running');
  assert.equal(blocked.observe('a',false),'completed');
  assert.equal(blocked.markViewed('a'),true);
  assert.equal(blocked.status('a'),'idle');
});

test('an unavailable executor is not a completion and a viewed live result survives a late poll', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,errors}=await launchPanel(t,{initialRunning:['sess-a']});
  await page.click('#list [data-sid="sess-a"]');
  await page.waitForSelector('#chat-messages');
  await pollNow(page);
  const values=await page.evaluate(()=>{
    stopRoutePoll();
    const v=chatView;
    const status=()=>sessionTaskTracker.status(v.sessionId);
    syncSessionTaskStates([{id:'mac',unavailable:true}],Date.now());
    const unavailable=status();
    const run=v.run={turns:new Map(),abort:new AbortController()};
    const started=Date.now()-1;
    observeLiveTask(v,run,false);
    const done=status();
    v.run=null;
    state.current='sess-b';
    syncSessionTaskStates([{id:'mac',running:['sess-a'],requests:[]}],started);
    syncSessionTaskStates([{id:'mac',running:[],requests:[]}],Date.now());
    return [unavailable,done,status()];
  });
  assert.deepEqual(values,['running','idle','idle']);
  assert.deepEqual(errors,[]);
});

test('a preparation can show a spinner without creating a fresh unread result', {skip:!process.env.CHAT_WINDOW_CHROME},async t=>{
  const {page,errors}=await launchPanel(t,{initialRunning:[]});
  const states=await page.evaluate(()=>{
    stopRoutePoll();
    state.current='sess-c';
    const row=document.querySelector('#list [data-sid="sess-a"]');
    function sample(running=[],preparing=[]) {
      const sources=[{id:'mac',running,preparing,requests:[]}];
      applyActivity(sources);syncSessionTaskStates(sources,Date.now());paintSessionActivity(row);
      return [row.classList.contains('session-running'),row.classList.contains('session-completed')];
    }
    sample(['sess-a']);sample();markSessionViewed('sess-a');
    const before=sample(), preparing=sample([],['sess-a']), cancelled=sample();
    sample([],['sess-b']);sample(['sess-b']);
    const afterOther=sample();
    sample([],['sess-a']);sample(['sess-a']);
    const genuine=sample();
    return [before,preparing,cancelled,afterOther,genuine];
  });
  assert.deepEqual(states,[[false,false],[true,false],[false,false],[false,false],[false,true]]);
  assert.deepEqual(errors,[]);
});

test('Superagent switches the shared composer with images and exposes unread results', {skip:!process.env.CHAT_WINDOW_CHROME}, async t=>{
  const {page,errors,state}=await launchPanel(t,{initialRunning:['sess-a']});
  await page.route('**/api/superagent/route*',route=>route.fulfill({json:{action:'ask'}}));
  await pollNow(page);
  await page.click('#list .item[data-sid="sess-b"]');
  await page.waitForSelector('#chat-prompt');
  await page.click('#superagent-open');
  await page.waitForSelector('#chat-form #superagent-dock');
  await page.setInputFiles('#chat-image-file',{name:'test.png',mimeType:'image/png',
    buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64')});
  await page.waitForFunction(()=>chatView.attachments?.length===1&&!chatView.readingImages);
  await page.fill('#chat-prompt','任务 C');
  await page.waitForFunction(()=>chatView.sessionId==='sess-c'&&chatView.attachments?.length===1);
  assert.equal(await page.inputValue('#chat-prompt'),'任务 C');
  state.running.clear();await pollNow(page);
  await page.click('[data-sa-results] button');
  await page.waitForFunction(()=>chatView.sessionId==='sess-a');
  await page.fill('#chat-prompt','任务 B');
  await page.waitForTimeout(550);
  assert.equal(await page.evaluate(()=>chatView.sessionId),'sess-a');
  assert.equal(await page.locator('[data-sa-results] button').count(),0);
  assert.deepEqual(errors,[]);
});

test('Superagent keeps the old page during a slow read and ignores stale choices', {skip:!process.env.CHAT_WINDOW_CHROME}, async t=>{
  const {page,errors}=await launchPanel(t);
  await page.click('#list .item[data-sid="sess-b"]');
  await page.waitForSelector('#chat-prompt');
  let release;
  const wait=new Promise(resolve=>{release=resolve;});
  await page.route('**/api/sessions/sess-c/messages*',async route=>{await wait;await route.fallback();});
  await page.route('**/api/superagent/route*',route=>route.fulfill({json:{action:'ask'}}));
  await page.click('#superagent-open');
  const request=page.waitForRequest('**/api/sessions/sess-c/messages*');
  await page.fill('#chat-prompt','任务 C');
  await request;
  assert.equal(await page.evaluate(()=>chatView.sessionId),'sess-b');
  assert.equal(await page.locator('#chat-form #chat-prompt').count(),1);
  await page.fill('#chat-prompt','任务 A');
  release();
  await page.waitForFunction(()=>chatView.sessionId==='sess-a');
  await page.evaluate(()=>{window.calls=[];sendChat=async(mode,done,valid)=>{if(valid()){calls.push(chatView.sessionId);done();}};});
  await page.press('#chat-prompt','Enter');
  assert.deepEqual(await page.evaluate(()=>calls),['sess-a']);
  assert.deepEqual(errors,[]);
});

test('Superagent Tab accepts a contextual hint without sending and short follow-ups stay put', {skip:!process.env.CHAT_WINDOW_CHROME}, async t=>{
  const {page,errors}=await launchPanel(t);
  let hints=0;
  await page.route('**/api/superagent/route*',route=>{
    if(route.request().postDataJSON().mode==='suggest'){
      hints++;return route.fulfill({json:{suggestion:'解释这次验证的结果'}});
    }
    return route.fulfill({json:{action:'existing',id:'sess-c'}});
  });
  await page.click('#list .item[data-sid="sess-b"]');
  await page.waitForSelector('#chat-prompt');
  await page.click('#superagent-open');
  await page.waitForSelector('.sa-next:visible');
  assert.equal(await page.inputValue('#chat-prompt'),'');
  await page.press('#chat-prompt','Tab');
  assert.equal(await page.inputValue('#chat-prompt'),'解释这次验证的结果');
  assert.equal(await page.evaluate(()=>!!chatView.run),false);
  await page.click('[data-sa-auto]');
  await page.fill('#chat-prompt','写好了吗');
  await page.waitForTimeout(850);
  assert.equal(await page.evaluate(()=>chatView.sessionId),'sess-b');
  assert.equal(hints,1);
  assert.deepEqual(errors,[]);
});
