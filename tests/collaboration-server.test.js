'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { setTimeout: wait } = require('node:timers/promises');
const os = require('node:os'), path = require('node:path'), fs = require('node:fs'), net = require('node:net');

async function freePort() {
  const listener = net.createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  return String(port);
}
async function eventually(check) {
  for (let i = 0; i < 150; i++) {
    const value = await check();
    if (value) return value;
    await wait(100);
  }
  assert.fail('等待独立面板响应超时');
}
async function panel(t, ca, cluster) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'collab-server-')));
  const fake = path.join(dir,'fake-claude'), script = path.resolve(__dirname,'../server.js');
  fs.writeFileSync(fake, `#!/usr/bin/env node
if (process.argv.includes('--version')) { console.log('test-cli'); process.exit(); }
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const input = JSON.parse(line);
  if (input.type !== 'user') return;
  require('node:fs').appendFileSync(process.env.HOME + '/inputs', line + '\\n');
  console.log(JSON.stringify({type:'result', subtype:'success', num_turns:1, result:'fixture reply: ' + JSON.stringify(input.message.content)}));
});\n`, { mode:0o755 });
  const port = cluster ? new URL(cluster.members.find(m => m.id === cluster.nodeId).url).port : await freePort();
  const base = 'http://127.0.0.1:' + port;
  const env = { PATH:process.env.PATH, HOME:dir, TMPDIR:os.tmpdir(), MY_AGENTS_HOME:path.join(dir,'state'), CLAUDE_CLI:fake,
    CLAUDE_DIR:path.join(dir,'claude'), CLAUDE_CONFIG_DIR:path.join(dir,'claude'), CODEX_HOME:path.join(dir,'codex'), AGENTS_HOME:path.join(dir,'agents'),
    MY_AGENTS_NO_PROXY_SETUP:'1', MY_AGENTS_BACKGROUND_SERVICE:'0', MY_AGENTS_BIND:'127.0.0.1', PORT:port, PROXY_PORT:await freePort(), MY_AGENTS_PANEL_URL:base };
  if (ca) env.NODE_EXTRA_CA_CERTS = ca;
  if (cluster) {
    fs.mkdirSync(env.MY_AGENTS_HOME,{recursive:true});
    fs.writeFileSync(path.join(env.MY_AGENTS_HOME,'panel-cluster.json'),JSON.stringify(cluster));
  }
  const child = spawn(process.execPath, [script], { env, stdio:'ignore' });
  t.after(async () => {
    if (child.exitCode === null && !child.signalCode) {
      const exit = once(child, 'exit'); child.kill();
      const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
      await exit; clearTimeout(timer);
    }
    fs.rmSync(dir, { recursive:true, force:true });
  });
  async function api(route, data, status = 200, headers = {}) {
    const response = await fetch(base + '/api/' + route, { method:data ? 'POST' : 'GET',
      headers:{ 'content-type':'application/json', ...headers }, body:data && JSON.stringify(data) });
    const result = await response.json();
    assert.equal(response.status, status, `${route}: ${result.error || response.status}`);
    if (route.startsWith('collaboration/') && status === 200) assert.equal(response.headers.get('cache-control'), 'no-store');
    return result;
  }
  await eventually(async () => (await api('health').catch(() => null))?.ready);
  const cli = async (...args) => JSON.parse((await promisify(execFile)(process.execPath, [script, 'remote', ...args], { env, timeout:15000 })).stdout);
  const collab = (...args) => api('collaboration/' + args.shift(), ...args);
  return { dir, base, api, cli, collab, child };
}

// Exercise the copy action without putting an invitation on the OS clipboard.
async function copyInvitation(dialog) {
  const page = dialog.page();
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,
    value:{writeText:async value=>{window.testLink=value;}}}));
  await dialog.getByRole('button',{name:'复制分享链接',exact:true}).click();
  await dialog.getByText('已复制分享链接',{exact:true}).waitFor();
  assert.equal(await dialog.locator('textarea:visible').count(),0);
  return page.evaluate(()=>{const result=window.testLink; delete window.testLink; return result;});
}

test('同集群从任意面板分享，入口退出后仍可核对、逐条审批及撤销', {timeout:75000}, async t => {
  const ids = ['start','executor','other'];
  const members = await Promise.all(ids.map(async id=>({id,label:id,url:'http://127.0.0.1:'+await freePort(),voter:true})));
  const [entry,host,other] = await Promise.all(ids.map(nodeId=>panel(t,null,{members,nodeId,token:'isolated-test-only',clusterId:'share-test'})));
  const guest = await panel(t);
  await eventually(async()=> (await Promise.all([entry,host,other].map(p=>p.api('cluster')))).every(s=>s.hasQuorum && s.members.every(m=>m.runtimeConnected)));
  const machineId='executor';
  const task=await host.api('agent-jobs',{machineId,prompt:'initial',cwd:host.dir,engine:'claude',messageId:'share-init'},202);
  const {sessionId,state}=await host.cli('wait',task.jobId,'--timeout','12');
  assert.equal(state,'completed');
  const invite={machineId,sessionId,role:'write',origin:host.base,title:'协作项目'};
  const directory=await entry.collab('list');
  assert.ok(directory.hosts?.some(h=>h.machineId===machineId && !h.unavailable));
  const { code:pair }=await entry.api('agent-access/pair',{name:'管理者',role:'manage'},201);
  const { token }=await entry.api('agent-access/redeem',{code:pair});
  await entry.collab('invite',invite,403,{authorization:'Bearer '+token});
  await entry.collab('list',null,403,{authorization:'Bearer '+token});
  await entry.collab('invite',{...invite,machineId:'unknown'},403);
  await entry.collab('invite',{...invite,machineId:'other',origin:other.base},409);
  await entry.collab('invite',{...invite,origin:entry.base},409);
  await entry.collab('relay-disable',{machineId,confirm:true},403);
  if (process.env.CHAT_WINDOW_CHROME) {
    const browser=await require('playwright').chromium.launch({executablePath:process.env.CHAT_WINDOW_CHROME});
    try {
      const page=await browser.newPage({locale:'zh-CN'});
      page.setDefaultTimeout(10000);
      await page.route('**/*',r=>new URL(r.request().url()).origin===entry.base ? r.continue() : r.abort());
      await page.goto(entry.base+'/#collaboration/'+sessionId);
      const dialog=page.locator('.collaboration-dialog[open]');
      const create=dialog.getByRole('button',{name:'生成分享链接'});
      await create.waitFor();
      assert.match(await dialog.locator('.collab-invite').innerText(),/executor/);
      const address=dialog.getByLabel('直连地址');
      if(await address.isHidden()) await dialog.locator('summary').click();
      await address.fill(host.base);
      await create.click();
      const link=await copyInvitation(dialog);
      assert.deepEqual(await guest.collab('inspect',{code:link}),{origin:host.base});
      await dialog.getByRole('button',{name:'撤销',exact:true}).click();
      await create.waitFor();
      assert.deepEqual((await host.collab('list')).hosted,[]);
    } finally { await browser.close(); }
  }
  const {link,id}=await entry.cli('collaboration','invite','--machine-id',machineId,'--session-id',sessionId,
    '--role','write','--origin',host.base,'--title',invite.title);
  assert.deepEqual(await guest.collab('inspect',{code:link}),{origin:host.base});
  assert.equal((await host.collab('list')).hosted.filter(m=>m.id===id).length,1);
  assert.ok(!fs.existsSync(path.join(entry.dir,'state','collaboration.json')));
  const exit=once(entry.child,'exit');
  entry.child.kill('SIGTERM'); await exit;
  const {check}=await guest.collab('join',{code:link,name:'Lin'});
  const row=(await other.collab('list')).hosted.find(m=>m.id===id);
  assert.equal(row.machineId,machineId);
  assert.equal(row.check,check);
  await other.collab('approve',{machineId,id,check});
  assert.equal((await guest.collab('read?id='+id)).state,'active');
  const text='from another panel', requestId='same-request';
  await Promise.all([1,2].map(()=>guest.collab('send',{id,messageId:requestId,text})));
  assert.equal((await other.collab('list')).hosted.find(m=>m.id===id).requests.length,1);
  const approve={id,machineId,requestId,accept:true};
  await other.collab('decide',approve);
  await host.collab('decide',approve,409);
  await eventually(async()=> (await guest.collab('read?id='+id)).messages.some(m=>m.role==='assistant' && m.text.includes(text)));
  assert.equal(fs.readFileSync(path.join(host.dir,'inputs'),'utf8').trim().split('\n').length,2);
  assert.ok(!fs.existsSync(path.join(other.dir,'inputs')));
  await other.cli('collaboration','delivery','--machine-id',machineId,'--id',id,'--check',check,'--direct-send','true');
  assert.equal((await guest.collab('read?id='+id)).directSend,true);
  await guest.collab('send',{id,text:'immediate',messageId:'new-direct'});
  await eventually(async()=> (await guest.collab('read?id='+id)).messages.some(m=>m.role==='assistant' && m.text.includes('immediate')));
  assert.equal(fs.readFileSync(path.join(host.dir,'inputs'),'utf8').trim().split('\n').length,3);
  await other.collab('revoke',{machineId,id});
  assert.equal((await guest.collab('read?id='+id)).state,'revoked');
  assert.equal((await other.collab('list')).hosted.length,0);
});

test('两个独立执行守护通过 IP 协作，批准前不执行，批准后在原会话续聊，撤销立即拒绝', { timeout:60000 }, async t => {
  const host = await panel(t), guest = await panel(t);
  const a = host.collab, b = guest.collab;
  const { code:pair } = await host.api('agent-access/pair', { name:'管理者', role:'manage' }, 201);
  const { token } = await host.api('agent-access/redeem', { code:pair });
  assert.ok(token);
  await a('list', null, 403, { authorization:'Bearer ' + token });
  await a('invite', {}, 403, { authorization:'Bearer ' + token });
  for (const op of ['relay-test','relay-save','relay-disable']) await a(op, {}, 403, { authorization:'Bearer ' + token });
  await a('wire', {}, 403, { origin:'https://invalid.example' });
  await a('wire', {}, 400);
  assert.deepEqual((await guest.cli('collaboration','list')).joined, []);
  const task = await host.api('agent-jobs', { prompt:'hello', cwd:host.dir, engine:'claude', messageId:'owner-0001' }, 202);
  const { sessionId, state } = await host.cli('wait', task.jobId, '--timeout','12');
  assert.equal(state, 'completed');
  const invite = { sessionId, role:'write', title:'协作', origin:host.base };
  await a('invite', { ...invite, sessionId:task.jobId }, 409);
  await a('invite', { ...invite, origin:'192.168.1.10:1234' }, 409);
  const { id, code } = await a('invite', invite);
  assert.deepEqual(await b('inspect', { code }), { origin:host.base });
  const { check } = await b('join', { code, name:'小北' });
  const read = () => b('read?id=' + id);
  assert.deepEqual((await read()).messages, []);
  const input = { id, text:'hello-from-guest', messageId:'guest-0001', sessionId:'unrelated-id', cwd:guest.dir, mode:'insert' };
  await b('send', input, 403);
  await host.cli('collaboration','approve','--id',id,'--check',check);
  assert.match((await read()).messages.at(-1).text, /fixture reply/);
  await Promise.all([b('send', input), b('send', input)]);
  assert.equal((await a('list')).hosted[0].requests.length, 1);
  const count = () => fs.readFileSync(path.join(host.dir,'inputs'),'utf8').trim().split('\n').length;
  assert.equal(count(), 1);
  const decision = { id, requestId:input.messageId, accept:true };
  await host.cli('collaboration','decide','--id',id,'--request-id',input.messageId,'--accept','true');
  await a('decide', decision, 409);
  await eventually(async () => (await read()).messages.some(m => m.role === 'assistant' && m.text.includes(input.text)));
  assert.equal((await read()).requests[0].state, 'accepted');
  assert.equal(count(), 2);
  assert.ok(!fs.existsSync(path.join(guest.dir,'inputs')));
  await a('revoke', { id });
  const after = await read();
  assert.equal(after.state, 'revoked');
  assert.deepEqual(after.messages, []);
  await b('send', input, 410);
  assert.equal(count(), 2);
});

test('通过 CLI 配置和验证独立 WSS 中继，来宾无需凭据，仅显式确认后可加入', { timeout:60000 }, async t => {
  const { cert, origin, token } = await require('./fixtures/collaboration-relay').relayFixture(t);
  const host = await panel(t, cert), guest = await panel(t, cert);
  const task = await host.api('agent-jobs', { prompt:'hello', cwd:host.dir, engine:'claude', messageId:'owner-0001' }, 202);
  const { sessionId } = await host.cli('wait', task.jobId, '--timeout','12');
  const saved = path.join(host.dir,'input.json');
  fs.writeFileSync(saved, JSON.stringify({ origin, token }), {mode:0o600});
  const cli = (...args) => host.cli('collaboration', ...args);
  assert.equal((await cli('relay-save','--data','@' + saved)).ok, true);
  assert.equal((await cli('relay-test','--origin',origin)).ok, true);
  await eventually(async () => (await host.collab('list')).relay.connected);
  const { code, id, link } = await cli('invite','--mode','relay','--session-id',sessionId,'--role','view','--origin',origin,
    '--guest-port',new URL(guest.base).port);
  assert.equal(link, guest.base + '/#share/' + code);
  const input = path.join(guest.dir,'share.json');
  fs.writeFileSync(input, JSON.stringify({code:link}), {mode:0o600});
  assert.deepEqual(await guest.cli('collaboration','inspect','--data','@' + input), { mode:'relay', origin });
  assert.deepEqual(await guest.collab('inspect', { code }), { mode:'relay', origin });
  await guest.collab('join', { code, name:'guest' }, 400);
  await guest.collab('join', { code:link, name:'guest', relayOrigin:'wss://wrong.example.com' }, 400);
  fs.writeFileSync(input, JSON.stringify({code:link, name:'guest', relayOrigin:origin}));
  const { check } = await guest.cli('collaboration','join','--data','@' + input);
  await host.collab('approve',{ id, check });
  assert.ok((await guest.collab('read?id='+id)).messages.some(m => m.text.includes('hello')));
  await guest.collab('send',{ id, text:'read only', messageId:'guest-0001' },403);
  assert.equal((await cli('relay-disable','--confirm','true')).ok, true);
  assert.deepEqual((await host.collab('list')).hosted, []);
  assert.equal((await guest.collab('leave',{ id })).notified, false);
});

for (const mode of ['direct','relay']) test(`两套面板的浏览器在原会话内完成邀请、核对、直发、切回逐条审批、查看回复和撤销（${mode}）`,
  { skip:!process.env.CHAT_WINDOW_CHROME, timeout:90000 }, async t => {
    const relay = mode === 'relay' && await require('./fixtures/collaboration-relay').relayFixture(t);
    const host = await panel(t, relay?.cert), guest = await panel(t, relay?.cert);
    const job = await host.api('agent-jobs', { prompt:'first turn', cwd:host.dir, engine:'claude', messageId:'owner-web-0001' }, 202);
    const { sessionId } = await host.cli('wait', job.jobId, '--timeout', '12');
    const browser = await require('playwright').chromium.launch({ executablePath:process.env.CHAT_WINDOW_CHROME });
    t.after(() => browser.close());
    async function open({ base }, suffix = '') {
      const page = await browser.newPage({ locale:'zh-CN' });
      page.setDefaultTimeout(12000);
      await page.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
      await page.goto(base + '/#collaboration' + suffix);
      return page.locator('.collaboration-dialog[open]');
    }
    const click = (dialog, name) => dialog.getByRole('button', { name, exact:true }).click();
    if (relay) {
      const settings = await open(host);
      const network = settings.locator('.collab-network');
      await network.locator('summary').click();
      await network.getByLabel('中继地址').fill(relay.origin);
      await network.getByLabel('接入凭据').fill(relay.token);
      await click(network, '测试连接');
      await network.getByText(/测试成功/).waitFor();
      await click(network, '保存');
      await network.locator('summary').filter({hasText:'已连接'}).waitFor();
      await settings.page().close();
    }
    const owner = await open(host, '/' + sessionId);
    assert.ok(await owner.getByRole('radio', { name:'只读' }).isChecked());
    await owner.getByRole('radio', { name:'协作', exact:true }).check();
    if (await owner.getByLabel('直连地址').isHidden()) await owner.locator('summary').filter({hasText:'连接设置'}).click();
    if (relay) await owner.getByRole('radio', {name:'自定义中继', exact:true}).check();
    else await owner.getByLabel('直连地址').fill(host.base);
    await owner.getByLabel('对方的本机面板端口').fill(new URL(guest.base).port);
    await click(owner, '生成分享链接');
    const link = await copyInvitation(owner);
    assert.ok(link.startsWith(guest.base + '/#share/ma-collab-v1.'));
    assert.ok(!relay || !link.includes(relay.token));
    const page = await browser.newPage({locale:'zh-CN'});
    page.setDefaultTimeout(12000);
    const writes = [], leaks = [];
    await page.route('**/*', route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== guest.base) return route.abort();
      if ([url.pathname, url.search, request.headers().referer].some(value => value?.includes('ma-collab-v1.'))) leaks.push(request.method());
      if (request.method() === 'POST' && url.pathname.startsWith('/api/collaboration/')) writes.push(url.pathname.split('/').pop());
      return route.continue();
    });
    const peer = page.locator('.collaboration-dialog[open]');
    // Follow the actual generated link on the guest's own port. A preview and reload must not redeem it.
    await page.goto(link);
    await peer.getByText(relay ? relay.origin : host.base, {exact:true}).waitFor();
    assert.equal(new URL(page.url()).hash,'');
    await page.reload();
    assert.equal(await peer.count(),0);
    assert.deepEqual(writes,['inspect']);
    assert.equal((await host.collab('list')).hosted[0].state,'invited');
    await page.goto(link);
    assert.equal(await peer.getByLabel('你的名字').inputValue(), '访客');
    assert.equal(await peer.locator('textarea').count(),0);
    await click(peer, '确认加入');
    const main=page.locator('#render .shared-chat');
    const check = await main.locator('.collab-check strong').innerText();
    assert.equal(await peer.count(),0);
    assert.deepEqual(writes, ['inspect','inspect','join']);
    assert.deepEqual(leaks, []);
    assert.match(check, /^[0-9A-F]{8}$/);
    assert.equal(await owner.locator('.collab-check strong').innerText(), check);
    assert.equal(await main.locator('.collab-thread').count(), 0);
    await click(owner, '已核对，同意加入');
    await main.locator('.collab-message.assistant').filter({ hasText:'first turn' }).waitFor();
    assert.equal((await host.collab('list')).hosted[0].directSend,true);
    await main.getByLabel('协作消息').fill('direct turn');
    await click(main,'发送');
    await main.locator('.collab-message.assistant').filter({hasText:'direct turn'}).waitFor();
    assert.equal(await main.locator('.collab-request').count(),0);
    assert.equal(await owner.getByRole('button',{name:'审核消息'}).count(),0);
    await click(owner,'改为逐条确认');
    await main.getByRole('button',{name:'提交给主人'}).waitFor();
    const text = '第三轮协作';
    await main.getByLabel('协作消息').fill(text);
    await click(main, '提交给主人');
    await click(owner, '审核消息');
    assert.equal(await owner.locator('.collaboration-review pre').textContent(), `[协作者 访客 · ${check}]\n${text}`);
    const count = () => fs.readFileSync(path.join(host.dir,'inputs'),'utf8').trim().split('\n').length;
    assert.equal(count(), 2);
    await click(owner, '确认交给原 AI');
    await main.locator('.collab-message.assistant').filter({ hasText:text }).waitFor();
    assert.equal(count(), 3);
    assert.ok(!fs.existsSync(path.join(guest.dir,'inputs')));
    await click(owner, '撤销');
    await main.getByText('已撤销或过期', { exact:true }).waitFor();
    assert.equal(await main.locator('.collab-thread, .collab-compose').count(), 0);
  });
