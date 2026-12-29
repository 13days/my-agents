const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), vm = require('node:vm');
const { normalizeTitle, isManualTitle, autoTitlePatch } = require('../session-store');
const { preferredTitle } = require('../conversation-state');

test('titles use the human request after delivery and topic context, including old clipped names', () => {
  for (const brand of ['Claude Panel', 'my-agents']) {
    const delivery = '[' + brand + ' 飞书发送上下文，本轮有效]\r\n' + 'private routing data '.repeat(8) + '[/' + brand + ' 飞书发送上下文]';
    const topic = '[my-agents 飞书当前群聊最近消息，由机器人只读获取，按时间先后排列]\n另一条消息\n[/my-agents 飞书话题消息]';
    const prompt = delivery + '\n' + topic + '\n[my-agents] 这条消息原本排在上一轮之后，重新投递。\n\n[https://example.com/doc](https://example.com/doc) 优化这篇文档';
    const clipped = prompt.replace(/\s+/g, ' ').slice(0, 80);
    assert.equal(normalizeTitle(prompt), '优化这篇文档');
    assert.equal(autoTitlePatch({}, delivery).title, '未命名对话');
    assert.equal(normalizeTitle(clipped, prompt), '优化这篇文档');
    assert.equal(normalizeTitle('讨论 ' + delivery.split('\r')[0]), '讨论 ' + delivery.split('\r')[0]);
    assert.equal(isManualTitle({ title:clipped, initialPrompt:prompt, createdAt:1 }), false);
    assert.equal(isManualTitle({ title:clipped, titleSource:'manual' }), true);
    assert.equal(autoTitlePatch({ autoTitle:clipped, initialPrompt:prompt }, '继续').title, '优化这篇文档');
    assert.equal(preferredTitle('[合并请求 #13](https://example.com/mr/13)'), '合并请求 #13');
  }
  assert.equal(preferredTitle('<system-reminder>skills list</system-reminder>\n真正的问题'), '真正的问题');
  assert.equal(preferredTitle('<environment_context>cwd /project</environment_context>', '排查构建失败'), '排查构建失败');
});

test('generated task titles distinguish incidents and keep the work in a dispatched task', () => {
  const { fixPrompt } = require('../core/self-heal/fixer');
  const prompt = fixPrompt({ source:'turn', message:'项目目录不存在', count:2, samples:[], firstAt:1, lastAt:2 }, { branch:'selfheal/test', base:'abcd1234' });
  assert.equal(normalizeTitle(prompt.slice(0, 80), prompt), '自愈 · 项目目录不存在');
  assert.equal(normalizeTitle('请对这台服务器（node1, Linux）做一次【只读】磁盘占用排查，禁止删除文件'), '只读 · 磁盘占用排查');
  assert.equal(normalizeTitle('在电脑上打开浏览器时为什么会闪退？'), '在电脑上打开浏览器时为什么会闪退？');
});

test('automatic names keep the first task while explicit and legacy manual names remain fixed', () => {
  const automatic = { title: 'First question', initialPrompt: 'First question', createdAt: 1 };
  assert.equal(isManualTitle(automatic, 'First question'), false);
  assert.equal({ ...automatic, ...autoTitlePatch(automatic, 'Latest\nquestion') }.title, 'First question');
  const manual = { ...automatic, title: 'My project', titleSource: 'manual' };
  assert.equal({ ...manual, ...autoTitlePatch(manual, 'Latest question') }.title, 'My project');
  assert.equal(isManualTitle({ title: 'Old manual name' }), true);
  assert.equal(isManualTitle({ ...automatic, title: 'Old manual name' }, 'First question'), true);
});

test('greetings and attachments wait for a task, then only the searchable preview changes', () => {
  let meta = { initialPrompt:'hi', ...autoTitlePatch({}, 'hi') };
  for (const prompt of ['[Image #1]', '继续', '修复手机发送失败', '补充测试']) {
    meta = { ...meta, ...autoTitlePatch(meta, prompt) };
  }
  assert.equal(meta.title, '修复手机发送失败');
  assert.equal(meta.latestPrompt, '补充测试');
  assert.equal(autoTitlePatch(meta, '再检查一下').autoTitleAt, undefined);
  const history = [{role:'user',text:'你好'}, {role:'assistant',text:'hello'}, {role:'user',text:'原任务'}];
  assert.equal(autoTitlePatch({}, '换机器', '', history).title, '原任务');
});

test('latest transcript prompt scans backwards past large replies, tools and interrupt notices', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-titles-'));
  try {
    const file = path.join(dir, 'session.jsonl');
    const lines = [
      { type: 'user', timestamp: '2026-11-06T10:00:00Z', message: { content: 'First question' } },
      { type: 'user', timestamp: '2026-11-06T10:01:00Z', message: { content: '最新的问题' } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'x'.repeat(160000) }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', content: 'Tool output' }] } },
      { type: 'user', message: { content: '[Request interrupted by user]' } },
    ];
    fs.writeFileSync(file, lines.map(JSON.stringify).join('\n') + '\n');
    const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const start = source.indexOf('function transcriptUserText('), end = source.indexOf('function sessionMessages(', start);
    const context = vm.createContext({ ...require('../core/incremental-jsonl'), visiblePromptText: require('../conversation-state').visiblePromptText, codexSessions: { list: () => [], pathFor: () => '', messages: () => null }, isCodexPath: () => false, isCodexSession: () => false, fs, Buffer, normalizeTitle, claudeRelayMessage: require('../core/claude-relay-message').claudeRelayMessage });
    vm.runInContext(source.slice(start, end), context);
    context.file = file;
    let bytes = 0;
    context.fs = { ...fs, readSync(...args) { const n = fs.readSync(...args); bytes += n; return n; } };
    assert.equal(vm.runInContext('latestTranscriptPrompt(file).title', context), '最新的问题');
    assert.ok(bytes <= fs.statSync(file).size + 1024, 'large assistant body should not be repeatedly read');
    fs.appendFileSync(file, JSON.stringify({ type: 'user', message: { content: 'Another question' } }) + '\n');
    assert.equal(vm.runInContext('latestTranscriptPrompt(file).title', context), 'Another question');
    const envelope = '[my-agents 飞书发送上下文，本轮有效]\n' + 'internal '.repeat(30) + '[/my-agents 飞书发送上下文]';
    for (const content of [envelope + '\n确认新加坡节点状态', [{type:'text',text:envelope},{type:'text',text:'确认新加坡节点状态'}]]) {
      fs.appendFileSync(file, JSON.stringify({ type:'user', message:{ content } }) + '\n');
      assert.equal(vm.runInContext('latestTranscriptPrompt(file).title', context), '确认新加坡节点状态');
    }
    fs.appendFileSync(file, JSON.stringify({ type:'user', message:{ content:envelope } }) + '\n');
    assert.equal(vm.runInContext('latestTranscriptPrompt(file).title', context), '确认新加坡节点状态');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('attachment descriptors do not hide the caption or expose local paths in conversation titles', () => {
  const marker = '<image name="[Image #1]" path="/private/' + 'long-path/'.repeat(25) + 'photo.png"></image>[Image #1]';
  assert.equal(normalizeTitle(marker + '\n怎么变成这样了'), '怎么变成这样了');
  assert.equal(autoTitlePatch({}, marker).title, '图片对话');
  assert.equal(normalizeTitle(marker.slice(0, 80)), '');
  assert.equal(normalizeTitle('检查 /tmp/photo.png'), '检查 /tmp/photo.png');
});

test('sending again moves the sidebar row without renaming it', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const state = { items: [] }, heading = { firstChild: {} };
  const context = vm.createContext({ state, ConversationState:require('../conversation-state'), sessionListRevision:0,
    listedConversation:id => state.items.find(item => item.key === id), $:() => heading, document:{querySelector:() => ({})},
    sessionVisitHistory:{record() {}}, writeRoute() {}, renderList() {} });
  vm.runInContext(source.slice(source.indexOf('function registerChatInSidebar('), source.indexOf('function createChatTurn(')), context);
  const view = {sessionId:'chat'};
  context.registerChatInSidebar(view, '排查手机发送失败');
  state.items.unshift({key:'other', name:'另一个会话'});
  context.registerChatInSidebar(view, '补充测试');
  assert.equal(state.items[0].name, '排查手机发送失败');
  assert.equal(heading.firstChild.textContent, '排查手机发送失败');
});

test('reverse scan handles a UTF-8 prompt across exact block boundaries with a torn tail',t=>{
  const {newestJsonRows}=require('../core/incremental-jsonl');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'reverse-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'history');
  const prompt='问'.repeat(47000);
  const rows=[{id:1},{id:2,prompt},{id:3}];
  const body=rows.map(v=>JSON.stringify(v)).join('\n');
  for(const suffix of ['','\n','\n{"part"', '\n'+' '.repeat(65536)]) {
    fs.writeFileSync(file,body+suffix);
    const fd=fs.openSync(file,'r');
    try { assert.deepEqual([...newestJsonRows(fd,fs.fstatSync(fd).size)],rows.slice().reverse()); }
    finally { fs.closeSync(fd); }
  }
});
