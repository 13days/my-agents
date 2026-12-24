const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createCodexSessions } = require('../engines/codex/sessions');
const record = (type, payload) => JSON.stringify({ timestamp: '2026-11-16T00:00:00Z', type, payload });
const user = text => record('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-incremental-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.join(home, 'sessions'));
  const id = '11111111-1111-4111-8111-111111111111', file = path.join(home, 'sessions', 'rollout-' + id + '.jsonl');
  return { file, id, sessions: createCodexSessions({ home }) };
}
test('a large rollout rereads only appended bytes for both history and session summaries', t => {
  const { file, id, sessions } = fixture(t);
  fs.writeFileSync(file, record('session_meta', { cwd: '/work' }) + '\n' + user('first') + '\n');
  const padding = record('event_msg', { type: 'diagnostic', detail: 'x'.repeat(256 * 1024) }) + '\n';
  for (let i = 0; i < 80; i++) fs.appendFileSync(file, padding);
  assert.equal(sessions.messages(id).messages.length, 1); assert.equal(sessions.list()[0].count, 1);
  const read = fs.readSync; let bytes = 0;
  fs.readSync = (...args) => { const n = read(...args); bytes += n; return n; };
  try {
    assert.equal(sessions.messages(id).messages.length, 1); sessions.list(); assert.equal(bytes, 0);
    const appended = user('terminal continuation') + '\n' + record('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'new reply' }] }) + '\n';
    fs.appendFileSync(file, appended);
    assert.deepEqual(sessions.messages(id).messages.map(m => m.text), ['first', 'terminal continuation', 'new reply']);
    assert.equal(sessions.list()[0].count, 2); assert.equal(sessions.list()[0].title, 'terminal continuation');
    assert.ok(bytes <= Buffer.byteLength(appended) * 2 + 2, 'an append must not reread the 20 MB history');
  } finally { fs.readSync = read; }
});
test('partial UTF-8, unfinished JSON and exports without a final newline remain lossless without duplicates', t => {
  const { file, id, sessions } = fixture(t);
  fs.writeFileSync(file, user('first')); assert.equal(sessions.messages(id).messages.length, 1);
  fs.appendFileSync(file, '\n'); assert.equal(sessions.messages(id).messages.length, 1);
  const text = Buffer.from(user('中文继续'));
  const cut = text.indexOf(Buffer.from('文')) + 1;
  fs.appendFileSync(file, text.subarray(0, cut)); assert.equal(sessions.messages(id).messages.length, 1);
  fs.appendFileSync(file, text.subarray(cut));
  assert.deepEqual(sessions.messages(id).messages.map(m => m.text), ['first', '中文继续']);
  fs.appendFileSync(file, '\n' + user('next') + '\n');
  assert.deepEqual(sessions.messages(id).messages.map(m => m.text), ['first', '中文继续', 'next']);
});
test('rewritten and atomically replaced rollouts discard stale messages, summaries and tool associations', t => {
  const { file, id, sessions } = fixture(t);
  fs.writeFileSync(file, user('old history') + '\n'); sessions.messages(id); sessions.list();
  fs.writeFileSync(file, user('short') + '\n');
  assert.deepEqual(sessions.messages(id).messages.map(m => m.text), ['short']); assert.equal(sessions.list()[0].title, 'short');
  fs.writeFileSync(file + '.new', user('replacement history') + '\n'); fs.renameSync(file + '.new', file);
  assert.deepEqual(sessions.messages(id).messages.map(m => m.text), ['replacement history']); assert.equal(sessions.list()[0].count, 1);
});
test('Codex message boundaries survive paging and incremental appends without changing text or tool order', t => {
  const {file,id,sessions}=fixture(t);
  const reply=(text,phase)=>record('response_item',{type:'message',role:'assistant',phase,content:[{type:'output_text',text}]});
  fs.writeFileSync(file,[user('check'),reply('note🙂','commentary'),
    record('response_item',{type:'function_call',name:'exec_command',arguments:'{}',call_id:'a'}),''].join('\n'));
  const first=sessions.messages(id).messages.at(-1);
  fs.appendFileSync(file,[reply('second'),reply('one\n\ntwo','final_answer'),''].join('\n'));
  const last=sessions.messages(id,{limit:1}).messages[0];
  assert.equal(last.text,'note🙂\n\nsecond\n\none\n\ntwo');
  assert.deepEqual(last.codexMessages,[
    {start:0,toolsBefore:0,phase:'commentary'},
    {start:8,toolsBefore:1,phase:'message'},
    {start:16,toolsBefore:1,phase:'final_answer'},
  ]);
  assert.equal(first.codexMessages.length,1);
});

test('later assistant appends refresh inferred timing without mutating an earlier replay snapshot', t => {
  const { file, id, sessions } = fixture(t);
  const reply = (text, time) => JSON.stringify({ timestamp: time, type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] } }) + '\n';
  fs.writeFileSync(file, user('question') + '\n' + reply('first part', '2026-11-16T00:00:01Z'));
  const first = sessions.messages(id);
  fs.appendFileSync(file, reply('second part', '2026-11-16T00:00:02Z'));
  const next = sessions.messages(id);
  assert.equal(first.messages.at(-1).text, 'first part'); assert.equal(first.messages.at(-1).durationMs, 1000);
  assert.equal(next.messages.at(-1).text, 'first part\n\nsecond part'); assert.equal(next.messages.at(-1).durationMs, 2000);
});
test('multi-MB compacted lines are skipped at byte level while paged reads clone only the requested slice with intact timing', t => {
  const { file, id, sessions } = fixture(t);
  const reply = (text, time) => JSON.stringify({ timestamp: time, type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] } });
  const compacted = JSON.stringify({ timestamp: '2026-11-16T00:00:05Z', ordinal: 10, type: 'compacted', payload: { message: '', replacement_history: 'x'.repeat(2 * 1024 * 1024) } });
  const rows = [
    record('session_meta', { cwd: '/work' }),
    JSON.stringify({ timestamp: '2026-11-16T00:00:00Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'turn 1 ("type":"compacted" inside user text)' }] } }),
    reply('answer 1', '2026-11-16T00:00:02Z'),
    compacted,
    JSON.stringify({ timestamp: '2026-11-16T00:00:10Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'turn 2' }] } }),
    reply('answer 2', '2026-11-16T00:00:13Z'),
  ];
  fs.writeFileSync(file, rows.join('\n') + '\n');
  assert.equal(sessions.list()[0].count, 2);
  const page = sessions.messages(id, { limit: 1 });
  assert.equal(page.messageCount, 4);
  assert.equal(page.truncated, true);
  assert.equal(page.historyBefore, 3);
  assert.equal(page.messages.length, 1);
  assert.equal(page.messages[0].text, 'answer 2');
  assert.equal(page.messages[0].durationMs, 3000);
  const older = sessions.messages(id, { before: page.historyBefore, limit: 3 });
  assert.equal(older.truncated, false);
  assert.equal(older.historyBefore, 0);
  assert.deepEqual(older.messages.map(m => m.text), ['turn 1 ("type":"compacted" inside user text)', 'answer 1', 'turn 2']);
});

test('Codex restores parallel command sessions from world state and finishes only the matching process', t => {
  const { file, id, sessions } = fixture(t);
  const put = (...rows) => fs.appendFileSync(file, rows.join('\n')+'\n');
  const start = turn_id=>record('event_msg',{type:'task_started',turn_id});
  const running = (...ids)=>record('world_state',{state:{command_sessions:{sessions:Object.fromEntries(ids.map(session_id=>[session_id,{session_id,status:'Running'}]))}}});
  const end = (process_id,exit_code)=>record('event_msg',{type:'item_completed',turn_id:'one',item:{type:'CommandExecution',
    id:'exec-'+process_id,process_id:String(process_id),command:['/bin/sh','-c','run '+process_id],status:exit_code?'failed':'completed',
    duration:{secs:4,nanos:500000000},exit_code,aggregated_output:'output '+process_id}});
  put(start('one'),user('build'),record('response_item',{type:'custom_tool_call',name:'exec',call_id:'call-a',input:'run()'}),
    record('response_item',{type:'custom_tool_call_output',call_id:'call-a',output:[{type:'input_text',text:'{"session_id":999}'}]}),
    end(111,0),running(21,22),running(21,22));
  const first=sessions.messages(id).messages.at(-1);
  assert.deepEqual(first.subtasks.map(t=>t.state),['running','running']);
  put(end(22,1),end(21,0),running(21),record('world_state',{state:{command_sessions:{sessions:{22:null}}}}),
    start('two'),user('new question'),running(21));
  const next=sessions.messages(id).messages;
  assert.deepEqual(next[1].subtasks.map(t=>[t.state,t.name,t.durationMs,t.detail]),[['completed','run 21',4500,'output 21'],['failed','run 22',4500,'output 22']]);
  assert.equal(first.subtasks[0].state,'running');
  assert.deepEqual(next.at(-1).subtasks.map(t=>t.state),['running']);
  sessions.invalidate();
  assert.deepEqual(sessions.messages(id).messages,next);
});

test('Codex derives a safe command title before clipping the stored excerpt',t=>{
  const {file,id,sessions}=fixture(t);
  const cmd='export DIR=/long/'+ 'a'.repeat(310)+'; node --test private.js';
  fs.writeFileSync(file,[user('test'),record('world_state',{state:{command_sessions:{sessions:{7:{session_id:7,status:'Running'}}}}}),
    record('event_msg',{type:'item_completed',item:{type:'CommandExecution',process_id:'7',command:['/bin/zsh','-lc',cmd],status:'completed',exit_code:0}})
  ].join('\n')+'\n');
  const task=sessions.messages(id).messages.at(-1).subtasks[0];
  assert.equal(task.commandTitle,'node --test');
  assert.ok(task.name.length<=240);
});

test('Codex attributes activity, final messages and list results to the spawning reply, never user text', t => {
  const {file,id,sessions}=fixture(t);
  const put=(...rows)=>fs.appendFileSync(file,rows.join('\n')+'\n');
  const call=(name,call_id,args)=>record('response_item',{type:'function_call',namespace:'collaboration',name,call_id,arguments:JSON.stringify(args)});
  const result=(call_id,data)=>record('response_item',{type:'function_call_output',call_id,output:JSON.stringify(data)});
  const activity=kind=>record('event_msg',{type:'item_completed',item:{type:'SubAgentActivity',kind,agent_thread_id:'worker',agent_path:'/root/review',model:'worker-model'}});
  put(user('check'),call('spawn_agent','a',{task_name:'review',message:'check docs'}),activity('started'),result('a',{task_name:'/root/review'}),
    call('spawn_agent','b',{task_name:'audit'}),result('b',{task_name:'/root/audit'}));
  const first=sessions.messages(id).messages.at(-1);
  assert.equal(first.tools[0].task.state,'running');
  assert.equal(first.tools[0].task.model,'worker-model');
  assert.equal(first.subtasks?.length||0,0);
  put(user('more'),call('list_agents','c',{}),result('c',{agents:[{agent_name:'/root/audit',agent_status:{errored:'test failed'}}]}),
    activity('completed'),record('response_item',{type:'agent_message',author:'/root/review',recipient:'/root',content:[{type:'input_text',text:'Message Type: FINAL_ANSWER\nSender: /root/review\nPayload:\nreviewed'}]}),activity('started'));
  const next=sessions.messages(id).messages;
  assert.deepEqual(next[1].tools.map(t=>[t.task.state,t.task.detail]),[['completed','reviewed'],['failed','test failed']]);
  assert.equal(next.at(-1).subtasks?.length||0,0);
  assert.ok(next.every(row=>!row.text.includes('reviewed')));
});

test('the Codex process completion updates a yielded exec_command once without a second task row',t=>{
  const {file,id,sessions}=fixture(t);
  const rows=[user('build'),record('response_item',{type:'function_call',call_id:'cmd',name:'exec_command',arguments:'{"cmd":"build"}'}),
    record('response_item',{type:'function_call_output',call_id:'cmd',output:'Process running with session ID 42\nOutput:\n'}),
    record('world_state',{state:{command_sessions:{sessions:{42:{session_id:42,status:'Running'}}}}}),
    record('event_msg',{type:'item_completed',item:{type:'CommandExecution',id:'cmd',process_id:'42',status:'completed',exit_code:0,aggregated_output:'success'}})];
  fs.writeFileSync(file,rows.join('\n')+'\n');
  const answer=sessions.messages(id).messages.at(-1);
  assert.equal(answer.tools[0].task.state,'completed');
  assert.equal(answer.tools[0].task.detail,'success');
  assert.equal(answer.subtasks?.length||0,0);
});
