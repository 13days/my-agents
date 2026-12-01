const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createSessionLinks } = require('../core/session-links');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-links-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const id = 'test-session', job = 'test-job';
test('archives all history, keeps descriptive names, distinct queries and dates across restarts', async t => {
  const dir = fixture(t), at = '2026-05-01T00:00:00Z';
  const messages = [{ role: 'user', text: '打开 https://Docs.example:443/r/(a)。', timestamp: at },
    ...Array.from({ length: 90 }, () => ({ role: 'assistant', text: 'OK' })),
    { role: 'assistant', text: '[发布记录](https://docs.example/r/(a)) 和 https://docs.example/detail?id=2#change。', timestamp: '2026-05-02T00:00:00Z',
      tools: [{ input: { url: 'https://docs.example/detail?id=1', title: 'Preview' }, output: [{ text: 'https://me:secret@docs.example/private' }] }] }];
  const api = createSessionLinks(dir, async (sid, page) => { assert.equal(page.limit, 0); return { revision: '1', messages }; });
  const saved = await api.sync({ id });
  assert.equal(saved.length, 3);
  const doc = saved.find(link => link.url.endsWith('/(a)'));
  assert.equal(doc.name, '发布记录'); assert.deepEqual(doc.sources, ['user','assistant']);
  assert.equal(doc.firstSeen, Date.parse(at)); assert.ok(doc.lastSeen > doc.firstSeen);
  assert.equal(saved.find(link => link.url.endsWith('id=1')).name, 'Preview');
  const restored = createSessionLinks(dir, async (sid, page) => { assert.equal(page.since, '1'); return null; });
  assert.deepEqual(await restored.sync({ id }), saved);
  assert.deepEqual(await createSessionLinks(dir, async () => null).sync({ id: 'other-session' }), []);
  assert.throws(() => restored.sync({ id: '../other' }), /会话 ID/);
});
test('journal-only turns join split URLs, persist new runs, and ignore truncated tails', async t => {
  const dir = fixture(t), api = createSessionLinks(dir, async () => null), run = path.join(dir,'runs',job);
  fs.mkdirSync(run, { recursive:true });
  const file = path.join(run, 'events.jsonl');
  const append = (event, data) => fs.appendFileSync(file, JSON.stringify({ event, data, timestamp: 1000 }) + '\n');
  const read = () => api.sync({ id, jobs: [job] });
  append('input', { id:'t1', prompt:'https://docs.example/start' });
  append('text', { messageId:'t1', text:'[结果](https://docs.ex' });
  assert.equal((await read()).length, 1);
  append('text', { messageId:'t1', text:'ample/answer)' }); append('done', { messageId:'t1' });
  let items = await read(); assert.equal(items.find(x => x.name==='结果').url, 'https://docs.example/answer');
  const row = JSON.stringify({ event:'tool_result', data:{ id:'fetch', output:{ title:'报告', href:'https://files.example/report' } }, timestamp:2000 });
  fs.appendFileSync(file, row.slice(0, -2));assert.equal((await read()).length, 2);
  fs.appendFileSync(file, row.slice(-2)+'\n');
  items = await read(); assert.equal(items.length, 3);assert.equal(items[0].name,'报告');
  assert.deepEqual(await Promise.all([read(), read()]), [items,items]);
  fs.unlinkSync(file);assert.deepEqual(await read(), items);
});
test('cached remote links and local links survive disappearance of either source', async t => {
  const dir = fixture(t), api = createSessionLinks(dir, async () => null);
  const imported = [{url:'https://one.example/', name:'One', rank:2, sources:['assistant'],firstSeen:100,lastSeen:200}];
  const items = await api.sync({ id, imported, checkpoint: { updatedAt:1000, messages:[{ role:'user',text:'https://two.example' }] } });
  assert.equal(items.length,2);
  assert.deepEqual(await api.sync({id}),items);
});
test('upgrades a previously saved bare URL when a peer later supplies a name', async t => {
  const dir = fixture(t), api = createSessionLinks(dir, async () => null);
  const link = { url:'https://docs.example/docs/a', name:'a', rank:0, sources:['tool'], firstSeen:100, lastSeen:200 };
  await api.sync({ id, imported:[link] });
  await api.sync({ id, imported:[{ ...link, name:'文档标题', rank:3, sources:['assistant'] }] });
  const saved = await createSessionLinks(dir, async () => null).sync({id});
  assert.equal(saved[0].name,'文档标题'); assert.deepEqual(saved[0].sources,['tool','assistant']);
});
test('separates adjacent markdown URLs, IPv6 literals and structured tool payloads', async t => {
  const api = createSessionLinks(fixture(t), async () => ({ revision:'native', messages:[{
    role:'assistant', text:'[甲](https://a.example/x_(y))和[乙](http://[::1])', tools:[{output:'{"name":"资料","url":"https://b.example/page"}'}]
  }]}));
  const items = await api.sync({id});
  assert.deepEqual(Object.fromEntries(items.map(x=>[x.name,x.url])), {甲:'https://a.example/x_(y)',乙:'http://[::1]/',资料:'https://b.example/page'});
});
test('older panels backfill durable history, reuse saved links on revision checks and reject a stuck cursor', async () => {
  const { linksFromHistory } = require('../conversation-state').links;
  const read = [];
  const saved = await linksFromHistory(async q => {
    read.push(q);
    return q.before === 1 ? { messages:[{ role:'user',text:'https://old.example' }] }
      : { messages:[{ role:'assistant',text:'[新](https://new.example)' }], truncated:true,historyBefore:1,revision:'v1' };
  });
  assert.deepEqual(read.map(q=>q.before),[undefined,1]); assert.equal(saved.items.length,2);
  assert.equal(await linksFromHistory(async q=>{assert.equal(q.since,'v1');return {unchanged:true};},saved),saved);
  await assert.rejects(linksFromHistory(async()=>({messages:[],truncated:true,historyBefore:8})),/分页/);
});

test('filters system and incidental tool URLs on intake, peer import, disk and unchanged browser caches', async t => {
  const { scanMessages, linksFromHistory } = require('../conversation-state').links;
  const url = 'http://127.0.0.1:4321/api/engines';
  const pr = 'https://github.com/org/repo/pull/18';
  const entry = (url, sources) => ({ url, sources, name:'旧记录', rank:0, firstSeen:0, lastSeen:0 });
  const items = [entry(url, ['assistant']), entry('https://status.example/internal', ['tool']), entry(pr, ['tool'])];
  const previous = { revision:'v1', items };
  const dir = fixture(t), root = path.join(dir, 'session-links');
  fs.mkdirSync(root); const file = path.join(root, id + '.json');
  fs.writeFileSync(file, JSON.stringify(previous));
  const api = createSessionLinks(dir, async () => null);
  assert.deepEqual(await api.sync({ id, imported:items }), [items[2]]);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)).items, [items[2]]);
  assert.deepEqual((await linksFromHistory(async () => ({ unchanged:true }), previous)).items, [items[2]]);
  const found = new Map();
  scanMessages([{ role:'assistant', text:'[检查接口](' + url + ') [预览](http://localhost:3000/preview) [附件](https://team.example/api/download/report.pdf)',
    tools:[{ input:{command:'curl https://docs.example/docs/irrelevant'}, output:url + ' ' + pr + ' https://example.org/socket' }] }], found);
  assert.deepEqual([...found.keys()], ['http://localhost:3000/preview','https://team.example/api/download/report.pdf',pr]);
});
