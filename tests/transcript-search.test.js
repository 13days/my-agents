const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createTranscriptSearch, searchMachines, SKIP_CLAUDE_SEARCH, compareKeysDesc } = require('../core/transcript-search');
const { updateJsonLines } = require('../core/incremental-jsonl');

function tmpDir(t, prefix = 'my-agents-search-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('350+ transcript files do not thrash the search cache on repeated warm queries', async t => {
  const dir = tmpDir(t);
  const files = [];
  for (let i = 0; i < 350; i++) {
    const sid = `sess-${String(i).padStart(4, '0')}`;
    const fp = path.join(dir, sid + '.jsonl');
    const row = { type: 'user', timestamp: `2026-12-01T00:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}Z`, cwd: '/work', message: { content: i === 5 ? 'needle alpha unique' : `ordinary message ${i}` } };
    fs.writeFileSync(fp, JSON.stringify(row) + '\n');
    files.push({ session: sid, engine: 'claude', path: fp });
  }
  const search = createTranscriptSearch({
    files: () => files,
    claudeUserText: c => typeof c === 'string' ? c : '',
    metadata: () => ({}),
  });
  const first = await search({ q: 'needle alpha' });
  assert.equal(first.length, 1);
  assert.equal(first[0].session, 'sess-0005');

  const origReadSync = fs.readSync;
  let bytesRead = 0;
  fs.readSync = (...args) => { const n = origReadSync(...args); bytesRead += n; return n; };
  try {
    const second = await search({ q: 'ordinary message 349' });
    assert.equal(second.length, 1);
    assert.equal(second[0].session, 'sess-0349');
    assert.equal(bytesRead, 0, 'warm search over 350 unchanged files must read 0 bytes');
  } finally {
    fs.readSync = origReadSync;
  }
});

test('SKIP_CLAUDE_SEARCH skips noisy records while preserving user, assistant, and queued_command attachments', async t => {
  const dir = tmpDir(t);
  const fp = path.join(dir, 'claude.jsonl');
  const rows = [
    { type: 'progress', data: 'x'.repeat(2000) },
    { type: 'api-request-blob', message: { content: 'secret blob keyword' } },
    { type: 'attachment', attachment: { type: 'hook_success', content: 'hook keyword' } },
    { type: 'attachment', timestamp: '2026-12-03T08:00:00Z', attachment: { type: 'queued_command', prompt: '[来自my-agents · my-agents-im:msg-1]\n\n\n运行中插入的关键词' } },
    { type:'attachment', attachment:{type:'queued_command',commandMode:'prompt',origin:{kind:'peer'},isMeta:true,prompt:'<agent-message from="worker">worker note</agent-message>'} },
    { type: 'user', timestamp: '2026-12-03T08:01:00Z', cwd: '/proj', message: { content: '中文单字检索测试' } },
    { type: 'assistant', timestamp: '2026-12-03T08:02:00Z', message: { content: [{ type: 'text', text: 'Reply with MixedCase Token' }] } },
  ];
  fs.writeFileSync(fp, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  assert.equal(SKIP_CLAUDE_SEARCH(Buffer.from(JSON.stringify(rows[0]))), true);
  assert.equal(SKIP_CLAUDE_SEARCH(Buffer.from(JSON.stringify(rows[1]))), true);
  assert.equal(SKIP_CLAUDE_SEARCH(Buffer.from(JSON.stringify(rows[2]))), true);
  assert.equal(SKIP_CLAUDE_SEARCH(Buffer.from(JSON.stringify(rows[3]))), false);

  const search = createTranscriptSearch({
    files: () => [{ session: 's1', engine: 'claude', path: fp }],
    claudeUserText: c => typeof c === 'string' ? c : '',
    metadata: () => ({}),
  });
  assert.equal((await search({ q: 'secret blob' })).length, 0);
  assert.equal((await search({ q: 'hook keyword' })).length, 0);
  assert.equal((await search({q:'worker note'})).length,0);
  assert.equal((await search({ q: '运行中插入的关键词' })).length, 1);
  assert.equal((await search({ q: '检' })).length, 1);
  assert.equal((await search({ q: 'mixedcase token' })).length, 1);
});

test('updateJsonLines skips oversized lines exceeding maxLineBytes without failing subsequent lines', t => {
  const dir = tmpDir(t);
  const fp = path.join(dir, 'huge.jsonl');
  const huge = JSON.stringify({ type: 'user', pad: 'A'.repeat(2000) });
  const ok = JSON.stringify({ type: 'user', text: 'after huge' });
  fs.writeFileSync(fp, huge + '\n' + ok + '\n');
  const seen = [];
  updateJsonLines(fp, null, () => ({}), (_s, row) => seen.push(row.text), { maxLineBytes: 512 });
  assert.deepEqual(seen, ['after huge']);
});

test('undated hits sort after ISO-dated hits and paginate cleanly across machines', async t => {
  assert.ok(compareKeysDesc('2026-12-03T00:00:00.000Z|s1|000000000001', '|s2|000000000001') < 0);
  const dir = tmpDir(t);
  const fp = path.join(dir, 'mix.jsonl');
  fs.writeFileSync(fp, [
    JSON.stringify({ type: 'user', message: { content: 'alpha undated' } }),
    JSON.stringify({ type: 'user', timestamp: '2026-12-03T10:00:00Z', message: { content: 'alpha dated' } }),
  ].join('\n') + '\n');
  const search = createTranscriptSearch({
    files: () => [{ session: 's-mix', engine: 'claude', path: fp }],
    claudeUserText: c => typeof c === 'string' ? c : '',
    metadata: () => ({}),
  });
  const res = await search({ q: 'alpha' });
  assert.equal(res.length, 2);
  assert.match(res[0].snippet, /alpha dated/);
  assert.match(res[1].snippet, /alpha undated/);

  const merged = await searchMachines([
    { id: 'mac', label: 'Mac', search: async () => res },
    { id: 'slow', label: 'SlowNode', search: async () => { throw new Error('timeout'); } },
  ], { q: 'alpha' });
  assert.deepEqual(merged.unavailable, ['SlowNode']);
  assert.equal(merged.results.length, 2);
  assert.match(merged.results[0].snippet, /alpha dated/);
});

test('Codex memory citations are excluded from global results and chat previews without changing hit offsets',async t=>{
  const {scan,locate}=require('../chat-actions');
  const tag='<oai-mem-citation><citation_entries>internal-note</citation_entries></oai-mem-citation>';
  const fp=path.join(tmpDir(t),'test.jsonl'), text='first'+tag+'\n\nfinal answer'+tag;
  fs.writeFileSync(fp,JSON.stringify({type:'response_item',payload:{type:'message',role:'assistant',content:[{type:'output_text',text}]}})+'\n');
  const search=createTranscriptSearch({files:()=>[{session:'demo',engine:'codex',path:fp}],metadata:()=>({})});
  assert.equal((await search({q:'internal-note'})).length,0);
  assert.doesNotMatch((await search({q:'answer'}))[0].snippet,/oai-mem|internal-note/);
  const view={engine:'codex',messages:[{role:'assistant',text},{role:'user',text:tag}]};
  const results=async q=>{let hits;await scan(view,q,null,rows=>hits=rows,()=>true);return hits;};
  assert.deepEqual((await results('internal-note')).map(h=>h.role),['user']);
  const [hit]=await results('answer');
  assert.doesNotMatch(hit.preview,/oai-mem|internal-note/);
  assert.equal(hit.at,text.indexOf('answer'));
  assert.equal(locate(view,hit),view.messages[0]);
});
