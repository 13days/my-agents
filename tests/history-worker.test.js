const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const { createHistoryWorker } = require('../history-worker');

test('history worker coalesces reads and never starts a duplicate HTTP server or proxy', { timeout: 15000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agents-history-worker-'));
  const occupied = http.createServer((req, res) => res.end('main service'));
  await new Promise(resolve => occupied.listen(0, '127.0.0.1', resolve));
  const port = String(occupied.address().port);
  const project = path.join(dir, 'projects', 'demo'); fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, '11111111-1111-4111-8111-111111111111.jsonl'), JSON.stringify({ type: 'user', timestamp: '2026-11-07T00:00:00Z', message: { role: 'user', content: 'Hello' } }) + '\n');
  const worker = createHistoryWorker(path.join(__dirname, '../server.js'), { env: { ...process.env, MY_AGENTS_HOME: dir, MY_AGENTS_BIND: '127.0.0.1', CLAUDE_DIR: dir, CODEX_HOME: path.join(dir, 'codex'), PORT: port, PROXY_PORT: port, MY_AGENTS_NO_PROXY_SETUP: '1' } });
  t.after(async () => { await worker.close(); await new Promise(resolve => occupied.close(resolve)); fs.rmSync(dir, { recursive: true, force: true }); });
  const first = worker.read('stats'); assert.equal(worker.read('stats'), first);
  const stats = await first; assert.equal(stats.totalSessions, 1);
  assert.equal(await (await fetch(`http://127.0.0.1:${port}`)).text(), 'main service');
  const counts = await worker.read('usage'); assert.deepEqual(Object.keys(counts), ['commands', 'skills', 'agents', 'workflows']);
  await assert.rejects(worker.read('unknown'), /Unknown history operation/);
  assert.equal((await worker.read('stats')).totalSessions, 1);
});

test('session previews count transcript sends for both engines without relying on history index totals', { timeout: 15000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agents-preview-worker-'));
  const sid = '11111111-1111-4111-8111-111111111111', cid = '22222222-2222-4222-8222-222222222222';
  const project = path.join(dir, 'projects', 'demo'); fs.mkdirSync(project, { recursive: true });
  const fp = path.join(project, sid + '.jsonl');
  const rows = [
    { type: 'user', timestamp: '2026-11-01T01:00:00Z', message: { content: 'First user question' } },
    { type: 'assistant', timestamp: '2026-11-01T01:00:01Z', message: { content: [{ type: 'tool_use', id: 'tool1', name: 'Read', input: {} }] } },
    { type: 'user', timestamp: '2026-11-01T01:00:02Z', message: { content: [{ type: 'tool_result', tool_use_id: 'tool1', content: 'tool output' }] } },
    { type: 'user', timestamp: '2026-11-02T01:00:00Z', message: { content: 'Second user question' } },
  ];
  fs.writeFileSync(fp, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  const codex = path.join(dir, 'codex'), rollout = path.join(codex, 'sessions', '2026', '11', '01'); fs.mkdirSync(rollout, { recursive: true });
  fs.writeFileSync(path.join(rollout, `rollout-demo-${cid}.jsonl`), [
    { timestamp: '2026-11-01T01:00:00Z', type: 'session_meta', payload: { cwd: '/project' } },
    { timestamp: '2026-11-01T01:00:01Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '# AGENTS.md instructions\ncontext' }] } },
    { timestamp: '2026-11-01T01:00:02Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Real Codex question' }] } },
  ].map(row => JSON.stringify(row)).join('\n') + '\n');
  const worker = createHistoryWorker(path.join(__dirname, '../server.js'), { env: { ...process.env, CLAUDE_DIR: dir, CODEX_HOME: codex, MY_AGENTS_HOME: path.join(dir, 'panel'), MY_AGENTS_NO_PROXY_SETUP: '1' } });
  t.after(async () => { await worker.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const items = [{ id: sid, engine: 'claude', last: 1 }, { id: cid, engine: 'codex', last: 1 }, { id: 'missing-session', engine: 'claude' }];
  const previews = await worker.read('sessionPreviews', items);
  assert.equal(previews[0].turns, 2); assert.equal(previews[1].turns, 1); assert.equal(previews[2].turns, null);
  assert.equal(previews[0].createdAt, Date.parse('2026-11-01T01:00:00Z'));
  assert.equal((await worker.read('sessionUserPage', { item: items[0], page: 0 })).messages.length, 2);
  fs.appendFileSync(fp, JSON.stringify({ type: 'user', timestamp: '2026-11-03T01:00:00Z', message: { content: 'Third question' } }) + '\n');
  assert.equal((await worker.read('sessionPreviews', [{ ...items[0], last: 2 }]))[0].turns, 3);
});

test('search finds visible Claude and Codex questions and answers, including later appends', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-search-'));
  const claude = path.join(dir, 'projects', 'sample'), codex = path.join(dir, 'codex'), panel = path.join(dir, 'panel');
  fs.mkdirSync(claude, { recursive: true }); fs.mkdirSync(path.join(codex, 'sessions'), { recursive: true });
  fs.mkdirSync(panel);
  const claudeId = '11111111-1111-4111-8111-111111111111', codexId = '22222222-2222-4222-8222-222222222222';
  const append = (file, row) => fs.appendFileSync(file, JSON.stringify(row) + '\n');
  const claudeFile = path.join(claude, claudeId + '.jsonl'), rollout = path.join(codex, 'sessions', 'rollout-' + codexId + '.jsonl');
  append(claudeFile, { type: 'user', message: { content: 'Blue：需要更新吗？' } });
  append(claudeFile, { type: 'assistant', message: { content: [{ type: 'text', text: '已经更新 BLUE 版本' }] } });
  append(claudeFile, { type: 'user', message: { content: [{ type: 'tool_result', content: 'blue' }] } });
  append(claudeFile, { type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: 'blue' }] } });
  const codexRow = (role, text) => ({ type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] });
  append(rollout, { type: 'session_meta', payload: { cwd: '/project' } });
  append(rollout, codexRow('user', 'Blue 旧格式提问'));
  append(rollout, { type: 'response_item', payload: codexRow('assistant', 'Blue 的\n完整回答') });
  append(rollout, codexRow('user', '# AGENTS.md instructions\nBlue'));
  append(rollout, { type: 'event_msg', payload: { type: 'agent_message', message: 'Blue 的完整回答' } });
  const worker = createHistoryWorker(path.join(__dirname, '../server.js'), { env: { ...process.env, CLAUDE_DIR: dir, CODEX_HOME: codex, MY_AGENTS_HOME: panel } });
  t.after(async () => { await worker.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const search = (q, engine = 'all') => worker.read('search', { q, engine });
  assert.deepEqual((await search('blue')).map(hit => [hit.engine, hit.role]), [
    ['codex', 'assistant'], ['codex', 'user'], ['claude', 'assistant'], ['claude', 'user'],
  ]);
  const harnessId = 'df3f1e35-ec3e-41a8-8c54-372ccc13b336';
  fs.writeFileSync(path.join(panel, 'panel-conversations.json'), JSON.stringify({
    [harnessId]: { id:harnessId, engine:'deepseek', project:'/harness', messages:[{role:'assistant',text:'Harness checkpoint note',timestamp:'2026-11-04T01:00:00Z'}] },
  }));
  const [harness] = await search('checkpoint', 'deepseek');
  assert.equal(harness.session, harnessId); assert.equal(harness.project, '/harness');
  assert.equal((await search('checkpoint'))[0].engine,'deepseek');
  const [reply] = await search('完整 blue', 'codex');
  assert.equal(reply.session, codexId); assert.equal(reply.project, '/project'); assert.match(reply.snippet, /完整回答/);
  append(rollout, codexRow('user', '新增的后续问题'));
  assert.equal((await search('续'))[0].session, codexId);
  fs.writeFileSync(path.join(panel, 'panel-sessions.json'), JSON.stringify({ [claudeId]: { deleted: true } }));
  assert.equal((await search('更新', 'claude')).length, 0);
});

test('global search merges peers by message time, deduplicates replicas and pages past the first 80 hits', async () => {
  const { searchMachines } = require('../core/transcript-search');
  const hit = n => ({ key: String(n).padStart(5, '0'), session: 'session', role: 'assistant' });
  const source = (id, rows) => ({ id, search: async ({ before }) => rows.filter(r => !before || r.key < before).slice(0, 81) });
  const rows = Array.from({ length: 170 }, (_, i) => hit(170 - i));
  const sources = [source('a', rows.filter((_, i) => i % 2 === 0)), source('b', rows.slice(1)), { id: 'offline', search: () => Promise.reject(Error()) }];
  let next, results = [];
  do {
    const page = await searchMachines(sources, { q: '示例', before: next });
    assert.deepEqual(page.unavailable, ['offline']);
    results.push(...page.results); next = page.next;
  } while (next);
  assert.deepEqual(results.map(row => row.key), rows.map(row => row.key));
});

test('forEachLine streams multibyte UTF-8 across chunk boundaries and handles missing/empty files', t => {
  const { forEachLine, detachString } = require('../core/incremental-jsonl');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agents-lines-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fp = path.join(dir, 'sample.jsonl');
  const expected = ['第一行中文内容', 'second line ascii', '末尾无换行的第三行🚀'];
  fs.writeFileSync(fp, expected[0] + '\n\n' + expected[1] + '\n' + expected[2]);
  const seen = [];
  assert.equal(forEachLine(fp, line => seen.push(line), 7), true);
  assert.deepEqual(seen, expected);
  assert.equal(forEachLine(path.join(dir, 'missing.jsonl'), () => assert.fail('should not run')), false);
  assert.equal(detachString('2026-12-01T00:00:00.000Z'), '2026-12-01T00:00:00.000Z');
  assert.equal(detachString(''), '');
});

test('retiring a stalled worker cannot cancel reads on its replacement', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'history-restart-'));
  const script = path.join(dir, 'worker.cjs');
  fs.writeFileSync(script, `
    const { parentPort } = require('node:worker_threads');
    let calls = 0;
    parentPort.on('message', ({ id, type }) => {
      if (type !== 'stall') parentPort.postMessage({ id, value: ++calls });
    });
  `);
  const worker = createHistoryWorker(script, { timeoutMs: 1500 });
  t.after(async () => { await worker.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  assert.equal(await worker.read('counter'), 1);
  assert.equal(await worker.read('counter'), 1);
  assert.equal(await worker.read('counter', undefined, { cache: false }), 2);
  const stalled = worker.read('stall');
  const sibling = worker.read('stall', 'second');
  await Promise.all([stalled, sibling].map(p => assert.rejects(p, /timed out/)));
  assert.equal(await worker.read('replacement'), 1);
  assert.equal(worker.status().restarts, 1);

  const pending = worker.read('stall');
  const rejected = assert.rejects(pending, /closed/);
  const closing = worker.close();
  const next = worker.read('counter', undefined, { cache: false });
  await Promise.all([closing, rejected]);
  assert.equal(await next, 1);
  assert.equal(worker.status().pending, 0);
});

test('Codex resume pages before cloning old image payloads under a bounded worker heap', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-heap-'));
  const codex = path.join(dir, 'codex'), id = '11111111-1111-4111-8111-111111111111';
  const worker = createHistoryWorker(path.join(__dirname, '../server.js'), { maxOldGenerationSizeMb: 96,
    env: { ...process.env, CLAUDE_DIR: dir, CODEX_HOME: codex, MY_AGENTS_HOME: path.join(dir, 'panel'), MY_AGENTS_NO_PROXY_SETUP: '1' } });
  t.after(async () => { await worker.close(); fs.rmSync(dir, { recursive:true, force:true }); });
  fs.mkdirSync(path.join(codex, 'sessions'), { recursive:true });
  const file = path.join(codex, 'sessions', `rollout-${id}.jsonl`);
  const append = block => fs.appendFileSync(file, JSON.stringify({ type:'response_item', payload:{type:'message',role:'user',content:[block]} }) + '\n');
  for (let i=0;i<58;i++) append({ type:'input_image', image_url:'data:image/png;base64,' + 'A'.repeat(1024*1024) });
  for (let i=0;i<90;i++) append({ type:'input_text', text:`question ${i}` });
  const read = page => worker.read('messages', { id, page }, { cache:false });
  const page = await read({});
  assert.equal(page.messages.length,80);
  assert.equal(page.historyBefore,68);
  assert.equal(page.messages.at(-1).text,'question 89');
  assert.equal((await read({before:58,limit:1})).messages[0].images[0].data.length,1024*1024);
});

test('the first Claude read after a fork sees the exact merged reply even with a warm directory cache',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fork-cache-'));
  const project=path.join(dir,'projects','demo'), sourceId='11111111-1111-4111-8111-111111111111';
  fs.mkdirSync(project,{recursive:true});
  const sourcePath=path.join(project,sourceId+'.jsonl');
  const worker=createHistoryWorker(path.join(__dirname,'../server.js'),{env:{
    ...process.env,CLAUDE_DIR:dir,MY_AGENTS_HOME:dir,CODEX_HOME:path.join(dir,'codex'),MY_AGENTS_NO_PROXY_SETUP:'1'
  }});
  t.after(async()=>{await worker.close();fs.rmSync(dir,{recursive:true,force:true});});
  const row=(type,text,extra={})=>({type,sessionId:sourceId,message:{role:type,content:[{type:'text',text}]},...extra});
  const rows=[
    row('user','one'),row('assistant','first'),
    {type:'attachment',attachment:{type:'queued_command',commandMode:'prompt',prompt:'two'}},
    row('assistant','progress'),row('user','internal',{isCompactSummary:true}),
    row('user','<task-notification>done</task-notification>'),
    row('assistant','report',{timestamp:'2026-12-01T09:12:34.000Z'}),
    row('user','three'),row('assistant','later')
  ];
  fs.writeFileSync(sourcePath,rows.map(r=>JSON.stringify(r)).join('\n')+'\n');
  const read=id=>worker.read('messages',{id,page:{chatView:'chat',limit:6}},{cache:false});
  const page=await read(sourceId);
  assert.deepEqual(page.messages.map(m=>m.text),['one','first','two','progress\n\nreport','three','later']);
  const {cloneClaudeTranscriptFile}=require('../core/session-clone');
  for(let i=0;i<2;i++){
    const copy=await cloneClaudeTranscriptFile({sourceId,sourcePath,forkAt:page.messages[3]});
    await worker.read('invalidate',{sessionId:copy.sessionId},{cache:false});
    const first=await read(copy.sessionId);
    assert.deepEqual(first?.messages.map(m=>m.text),page.messages.slice(0,4).map(m=>m.text));
    assert.equal(first.messages[3].timestamp,page.messages[3].timestamp);
  }
});

test('Claude transcript activity distinguishes an outstanding command and a pending model call from the end of a turn',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ma-claude-progress-')),project=path.join(dir,'projects','demo');
  const id='11111111-1111-4111-8111-111111111111',fp=path.join(project,id+'.jsonl');
  fs.mkdirSync(project,{recursive:true});
  const worker=createHistoryWorker(path.join(__dirname,'../server.js'),{env:{...process.env,CLAUDE_DIR:dir,CODEX_HOME:path.join(dir,'codex'),MY_AGENTS_HOME:path.join(dir,'panel'),MY_AGENTS_NO_PROXY_SETUP:'1'}});
  t.after(async()=>{await worker.close();fs.rmSync(dir,{recursive:true,force:true});});
  const at=n=>new Date(1700000000000+n*1000).toISOString();
  const add=(n,row)=>fs.appendFileSync(fp,JSON.stringify({sessionId:id,timestamp:at(n),...row})+'\n');
  const read=async()=> (await worker.read('messages',{id,page:{limit:1}},{cache:false})).messages.at(-1);
  add(0,{type:'user',message:{role:'user',content:'prompt'}});
  add(77,{type:'assistant',message:{role:'assistant',stop_reason:'tool_use',content:[{type:'tool_use',name:'Bash',id:'cmd',input:{description:'检查列表'}}]}});
  assert.deepEqual((await read()).claudeActivity,{phase:'tools',startedAt:at(0),at:at(77)});
  add(78,{type:'user',message:{role:'user',content:[{type:'tool_result',tool_use_id:'cmd',content:'ok'}]}});
  add(80,{type:'api-request',input:'private'});
  add(81,{type:'assistant',isSidechain:true,message:{stop_reason:'end_turn',content:[]}});
  const active=await read();
  assert.deepEqual(active.claudeActivity,{phase:'thinking',startedAt:at(0),at:at(80)});
  assert.equal(active.tools[0].state,'done');
  add(82,{type:'assistant',message:{role:'assistant',stop_reason:'end_turn',content:[{type:'text',text:'final'}]}});
  assert.equal((await read()).claudeActivity.phase,'finished');
  add(83,{type:'system',subtype:'turn_duration',durationMs:83000});
  assert.equal((await read()).claudeActivity.phase,'finished');
  add(84,{type:'api-request'});
  assert.equal((await read()).claudeActivity.phase,'finished','late request metadata must not reopen a finished turn');
  add(85,{type:'user',message:{role:'user',content:'new prompt'}});
  assert.equal((await read()).claudeActivity,undefined);
});

test('Claude usage survives pagination, counts each response once and stops at the next user prompt',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ma-claude-footer-')),project=path.join(dir,'projects','demo');
  const id='11111111-1111-4111-8111-111111111111',fp=path.join(project,id+'.jsonl');
  fs.mkdirSync(project,{recursive:true});
  const worker=createHistoryWorker(path.join(__dirname,'../server.js'),{env:{...process.env,CLAUDE_DIR:dir,CODEX_HOME:path.join(dir,'codex'),MY_AGENTS_HOME:path.join(dir,'panel'),MY_AGENTS_NO_PROXY_SETUP:'1'}});
  t.after(async()=>{await worker.close();fs.rmSync(dir,{recursive:true,force:true});});
  const add=(type,content,fields={},extra={})=>fs.appendFileSync(fp,JSON.stringify({sessionId:id,timestamp:'2026-12-24T07:00:00Z',type,message:{role:type,content,...fields},...extra})+'\n');
  const read=async page=>(await worker.read('messages',{id,page},{cache:false})).messages;
  const response={id:'r1',model:'deepseek-v4-1-flash-261214',usage:{input_tokens:10,cache_read_input_tokens:2000,output_tokens:20}};
  add('user','question');
  add('assistant',[{type:'thinking'}],response);
  add('assistant',[{type:'tool_use',id:'cmd',name:'Bash',input:{}}],response);
  add('user',[{type:'tool_result',tool_use_id:'cmd',content:'ok'}]);
  add('assistant',[],{...response,id:'child'},{isSidechain:true});
  add('assistant',[{type:'text',text:'answer'}],{...response,id:'r2'});
  add('user','next');
  add('assistant',[{type:'text',text:'answer'}],{id:'r3',model:'unknown',usage:{input_tokens:5,output_tokens:7}});
  const first=(await read({before:2,limit:1}))[0].claudeUsage;
  assert.equal(first?.model,response.model);
  assert.equal(first.input,4020);assert.equal(first.cached,4000);assert.equal(first.output,40);
  assert.ok(Math.abs(first.estimateUsd-0.000078)<1e-12);
  const last=(await read({limit:1}))[0].claudeUsage;
  assert.equal(last.input,5);assert.equal(last.output,7);assert.equal(last.estimateUsd,undefined);
});

test('Claude history keeps ordered assistant prose offsets across tool results and groups blocks of one response',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ma-claude-steps-')),project=path.join(dir,'projects','demo');
  const id='11111111-1111-4111-8111-111111111111',fp=path.join(project,id+'.jsonl');
  fs.mkdirSync(project,{recursive:true});
  const worker=createHistoryWorker(path.join(__dirname,'../server.js'),{env:{...process.env,CLAUDE_DIR:dir,CODEX_HOME:path.join(dir,'codex'),MY_AGENTS_HOME:path.join(dir,'panel'),MY_AGENTS_NO_PROXY_SETUP:'1'}});
  t.after(async()=>{await worker.close();fs.rmSync(dir,{recursive:true,force:true});});
  const add=(type,content,key,apiBlockIndex)=>fs.appendFileSync(fp,JSON.stringify({sessionId:id,type,apiBlockIndex,message:{role:type,content,id:key}})+'\n');
  const word=text=>({type:'text',text});
  add('user','question');
  add('assistant',[word('先查'),{type:'tool_use',id:'t',name:'WebSearch'}],'one');
  add('user',[{type:'tool_result',tool_use_id:'t',content:'ok'}]);
  add('assistant',[word('再查')],'two');
  add('assistant',[word('过渡')],'three',0);
  add('assistant',[word('答案')],'three',1);
  add('assistant',[word('附录')],'three');
  const row=(await worker.read('messages',{id,page:{limit:1}},{cache:false})).messages[0];
  assert.equal(row.text,'先查\n\n再查\n\n过渡\n\n答案\n\n附录');
  assert.deepEqual(row.claudeMessages,[{start:0,toolsBefore:0},{start:4,toolsBefore:1},{start:8,toolsBefore:1},{start:12,toolsBefore:1}]);
  const reply=(key,body)=>fs.appendFileSync(fp,JSON.stringify({sessionId:id,type:'assistant',
    message:{id:key,model:'sample',content:[word(body)],stop_reason:'end_turn'}})+'\n');
  add('user','another question');
  reply('primary','完整清单');
  add('assistant',[{type:'tool_use',id:'watch',name:'Monitor',input:{}}],'follow');
  reply('update','后台补充');
  const page=await worker.read('messages',{id,page:{limit:2}},{cache:false});
  assert.equal(page.historyBefore,2);
  assert.deepEqual(page.messages[1].claudeMessages,[{start:0,toolsBefore:0,phase:'final_answer'},
    {start:6,toolsBefore:1,phase:'final_answer'}]);
  assert.equal(page.messages[1].text,'完整清单\n\n后台补充');
});

test('Claude growing history agrees with a fresh file after every tool, acknowledgement, usage and turn boundary', async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'history-equivalence-'));
  const projects=path.join(dir,'projects','sample');
  fs.mkdirSync(projects,{recursive:true});
  const worker=createHistoryWorker(path.join(__dirname,'../server.js'),{env:{...process.env,
    HOME:dir,MY_AGENTS_HOME:dir,CLAUDE_DIR:dir,CODEX_HOME:path.join(dir,'codex'),MY_AGENTS_NO_PROXY_SETUP:'1'}});
  t.after(async()=>{await worker.close();fs.rmSync(dir,{force:true,recursive:true})});
  const file=id=>path.join(projects,id+'.jsonl');
  const warm='11111111-1111-4111-8111-111111111111', cold='22222222-2222-4222-8222-222222222222';
  const user=content=>({type:'user',message:{role:'user',content}});
  const text=value=>({type:'text',text:value});
  const answer=(id,content,n,stop_reason)=>({type:'assistant',message:{id,role:'assistant',model:'sample',content,
    usage:{input_tokens:12,output_tokens:n},stop_reason}});
  const records=[user('hello'),answer('msg',[text('step')],2),{type:'api-request-blob',data:'x'.repeat(1100000)},
    answer('msg',[{type:'tool_use',name:'Read',id:'tool',input:{file_path:'a'}}],6,'tool_use'),
    user([{type:'tool_result',tool_use_id:'tool',content:'ok'}]),{type:'api-request'},
    answer('second',[text('final')],3,'end_turn'),{type:'system',subtype:'turn_duration',durationMs:321},
    user('next'),answer('third',[text('part one')],1),answer('third',[text('part two')],4,'end_turn'),{type:'result'}];
  const read=async id=>worker.read('messages',{id,page:{limit:12}},{cache:false});
  let full='';
  for (const [i,row] of records.entries()) {
    const entry=JSON.stringify({...row,timestamp:new Date(1710000000000+i*1000).toISOString()})+'\n';
    full+=entry;
    fs.appendFileSync(file(warm),entry);
    fs.writeFileSync(file(cold)+'.tmp',full);
    fs.renameSync(file(cold)+'.tmp',file(cold));
    const a=await read(warm), b=await read(cold);
    assert.deepEqual(a.messages,b.messages,'different result at event '+i);
    assert.deepEqual(a.transcriptModel,b.transcriptModel);
  }
});
