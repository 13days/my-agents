const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createSessionLinks } = require('../core/session-links');
const { createReplyReader } = require('../core/session-replies');
const { replyLinks, isReplyArchive, scope } = require('../conversation-state').links;

const id = 'test-session', job = 'test-job';
function fixture(t, engine) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reply-links-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'history');
  const locate = () => fs.existsSync(file) ? file : '';
  const read = createReplyReader(engine === 'claude' ? locate : () => '', engine === 'codex' ? locate : () => '', async () => null);
  return { dir, file, append: row => fs.appendFileSync(file, JSON.stringify(row) + '\n'), archive: () => createSessionLinks(dir, read) };
}

test('Codex archives final answers for the selected thread and rebuilds legacy mixed records', async t => {
  const f = fixture(t, 'codex'), url = 'https://code.example/pr/3';
  const message = (role, text, phase) => ({ type:'response_item', payload:{type:'message', role, phase, content:[{type:'output_text', text}]} });
  const record = path.join(f.dir, 'session-links', id + '.json');
  fs.mkdirSync(path.dirname(record));
  fs.writeFileSync(record, JSON.stringify({ history:'old', items:replyLinks('[stale](https://old.example)',1) }));
  f.append({type:'session_meta', payload:{id:'older-session'}});
  f.append(message('assistant','https://foreign.example/', 'final_answer'));
  f.append({type:'session_meta', payload:{id}});
  f.append(message('user','[higher rank](https://from-user.example)', undefined));
  f.append(message('assistant','[进度](https://progress.example)', 'commentary'));
  f.append({type:'response_item',payload:{type:'function_call_output',output:'[工具](https://tool.example)'}});
  f.append({type:'response_item',payload:{type:'reasoning',summary:'https://thinking.example'}});
  f.append(message('assistant','[交付](' + url + ') http://127.0.0.1:4321/api/engines', 'final_answer'));
  const api = f.archive();
  assert.deepEqual((await api.sync({id})).map(x => [x.name,x.url]), [['交付',url]]);
  f.append(message('assistant','https://legacy.example/preview'));
  f.append({type:'event_msg',payload:{type:'task_complete',last_agent_message:'https://legacy.example/preview'}});
  const items = await api.sync({id});
  assert.equal(items.length,2);
  assert.ok(isReplyArchive(JSON.parse(fs.readFileSync(record)),id));
  fs.unlinkSync(f.file);
  assert.deepEqual(await f.archive().sync({id}),items);
});

test('Claude ignores nested agents, prompts, tool calls, tool output and pre-tool assistant prose', async t => {
  const f = fixture(t,'claude');
  const row = (name, reason, extra) => ({type:'assistant', sessionId:id, message:{stop_reason:reason,content:[{type:'text',text:`[${name}](https://docs.example/${name})`}]}, ...extra});
  f.append(row('foreign','end_turn',{sessionId:'another-session'}));
  f.append(row('child','end_turn',{isSidechain:true}));
  f.append(row('tool-child','end_turn',{parent_tool_use_id:'tool'}));
  f.append(row('progress','tool_use'));
  f.append({type:'user',message:{content:[{type:'tool_result',content:'https://docs.example/tool'}]}});
  f.append(row('unfinished',null));
  f.append(row('calling-tool','tool_use'));
  f.append({type:'system',subtype:'turn_duration'});
  f.append(row('legacy',null));
  f.append({type:'system',subtype:'turn_duration'});
  f.append(row('document','end_turn'));
  f.append(row('release','stop_sequence'));
  assert.deepEqual((await f.archive().sync({id})).map(x=>x.name),['document','legacy','release']);
});

test('journal-only turns require confirmed final artifacts and persist across a restart', async t => {
  const f = fixture(t), folder = path.join(f.dir,'runs',job);
  fs.mkdirSync(folder,{recursive:true});
  const file = path.join(folder,'events.jsonl');
  const write = (event,data) => fs.appendFileSync(file,JSON.stringify({event,data})+'\n');
  const items = replyLinks('[交付](https://docs.example/r/(a))',123);
  write('text',{text:'https://docs.example/commentary'});
  write('tool_result',{replyArtifacts:items});
  write('done',{interrupted:true,replyArtifacts:items});
  write('done',{isError:true,replyArtifacts:items});
  write('done',{terminalTakeover:true,replyArtifacts:items});
  write('done',{delivery:'unknown',replyArtifacts:items});
  const api=f.archive(), read=()=>api.sync({id,jobs:[job]});
  assert.deepEqual(await read(),[]);
  const final=JSON.stringify({event:'done',data:{replyArtifacts:items}});
  fs.appendFileSync(file,final.slice(0,-2));
  assert.deepEqual(await read(),[]);
  fs.appendFileSync(file,final.slice(-2)+'\n');
  assert.deepEqual(await Promise.all([read(),read()]),[items,items]);
  fs.unlinkSync(file);
  assert.deepEqual(await f.archive().sync({id}),items);
});

test('browser and peer imports require the current reply archive and session', () => {
  const items=replyLinks('[主页](http://[::1]) [报告](https://docs.example/report) https://user:pass@docs.example/private',0);
  assert.deepEqual(items.map(x=>x.name),['主页','报告']);
  assert.equal(isReplyArchive({items},id),false);
  assert.equal(isReplyArchive({scope,sessionId:'older-session',items},id),false);
  assert.equal(isReplyArchive({scope,sessionId:id,items},id),true);
});

test('legacy records without verifiable replies are removed even if they were labelled assistant', async t => {
  const f=fixture(t), folder=path.join(f.dir,'session-links');
  fs.mkdirSync(folder);
  const file=path.join(folder,id+'.json');
  fs.writeFileSync(file,JSON.stringify({history:'old-revision',items:replyLinks('https://stale.example',1)}));
  assert.deepEqual(await f.archive().sync({id}),[]);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)).items,[]);
});
