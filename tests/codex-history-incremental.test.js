require('./fixtures/local-pricing.cjs');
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

test('Codex meters each request once, prices long context per request and isolates turns without extra messages', t=>{
  const {file,id,sessions}=fixture(t);
  const event=(type,p={})=>record('event_msg',{type,...p});
  const ctx=model=>record('turn_context',{model});
  const reply=record('response_item',{type:'message',role:'assistant',content:[{type:'output_text',text:'ok'}]});
  const usage=(input,cached,output)=>({input_tokens:input,cached_input_tokens:cached,output_tokens:output,reasoning_output_tokens:0});
  const tokens=(...args)=>event('token_count',{info:{total_token_usage:usage(...args)}});
  const settings=event('thread_settings_applied',{thread_settings:{service_tier:'priority',model:'gpt-6.3-astra'}});
  fs.writeFileSync(file,[settings,event('task_started'),ctx('gpt-6.3-astra'),user('a'),reply,tokens(272000,100000,1000),
    tokens(272000,100000,1000),tokens(545000,300000,2000),event('task_complete'),''].join('\n'));
  const first=sessions.messages(id).messages;
  assert.equal(first.length,2);
  const u=first[1].codexUsage;
  assert.equal(u.model,'gpt-6.3-astra');
  assert.equal(u.tier,'fast');
  assert.deepEqual([u.input,u.cached,u.output],[545000,300000,2000]);
  assert.ok(Math.abs(u.estimateUsd-((172000*16+100000*0.8+1000*80)+(73000*32+200000*1.6+1000*120))/1e6)<1e-8);
  fs.appendFileSync(file,[event('task_started'),ctx('unknown'),user('b'),tokens(545000,300000,2000),reply,tokens(545060,300010,2010),event('task_complete'),''].join('\n'));
  const second=sessions.messages(id,{limit:1}).messages[0].codexUsage;
  assert.deepEqual([second.model,second.input,second.cached,second.output],['unknown',60,10,10]);
  assert.equal(second.estimateUsd,undefined);
  assert.deepEqual(sessions.messages(id,{before:2}).messages,first);
});

test('Codex locally aliased history, live usage and context all use the request time for peak pricing', t=>{
  const {file,id,sessions}=fixture(t);
  fs.writeFileSync(file,'');
  const watch=require('../engines/codex/rollout').observeTurn(id,()=>file,()=>{});
  const model='deepseek-v4.1-flash-1214-example-lab';
  const charge=(timestamp,n)=>{
    const usage={input_tokens:100*n,cached_input_tokens:40*n,output_tokens:10*n};
    return JSON.stringify({timestamp,type:'token_usage_record',payload:{turn_id:'a',model,
      usage:{input_tokens:100,cached_input_tokens:40,output_tokens:10},turn_token_usage:usage,thread_token_usage:usage}});
  };
  fs.appendFileSync(file,[record('event_msg',{type:'task_started',turn_id:'a'}),user('test'),
    record('response_item',{type:'message',role:'assistant',content:[{type:'output_text',text:'ok'}]}),
    charge('2026-12-29T03:59:59Z',1),charge('2026-12-29T04:00:00Z',2),
    record('event_msg',{type:'task_complete',turn_id:'a'}),''].join('\n'));
  watch(id);
  const usd=(60*.30+40*.006+10*1.20)*1.5/1e6;
  for(const usage of [sessions.messages(id).messages.at(-1).codexUsage,watch.usage(),sessions.contextUsage(id).total]) {
    assert.ok(Math.abs(usage.estimateUsd-usd)<1e-12);
  }
});

test('Codex turn records include pre-prompt compaction once and supersede thread snapshots in history and live observation', t=>{
  const {file,id,sessions}=fixture(t);
  const {observeTurn}=require('../engines/codex/rollout');
  fs.writeFileSync(file,'');
  const watch=observeTurn(id,()=>file,()=>{});
  const usage=n=>({input_tokens:n,cached_input_tokens:0,output_tokens:1});
  const model='gpt-6.3-astra';
  const first=record('token_usage_record',{turn_id:'a',model,usage:usage(6),turn_token_usage:usage(6)});
  const last=record('token_usage_record',{turn_id:'a',model,usage:usage(9),turn_token_usage:{...usage(15),output_tokens:2}});
  fs.appendFileSync(file,[record('event_msg',{type:'task_started',turn_id:'a'}),first,
    record('event_msg',{type:'token_count',info:{total_token_usage:usage(12345),last_token_usage:usage(6)}}),
    user('a'),record('response_item',{type:'message',role:'assistant',content:[{type:'output_text',text:'final'}]}),
    last,last,record('token_usage_record',{turn_id:'old',model:'wrong',usage:usage(90),turn_token_usage:usage(90)}),
    record('event_msg',{type:'task_complete',turn_id:'a'}),''].join('\n'));
  watch(id);
  const data=sessions.messages(id).messages.at(-1).codexUsage;
  assert.equal(data?.model,model);
  assert.deepEqual([data.input,data.output],[15,2]);
  assert.equal(data.estimateUsd,0.0002);
  assert.deepEqual(watch.usage(),data);
});

test('context usage reads only metering records and preserves the thread total across compaction and appends',t=>{
  const {file,id,sessions}=fixture(t);
  const event=(type,p={})=>record('event_msg',{type,...p});
  const tokens=(input,cached,output)=>({input_tokens:input,cached_input_tokens:cached,output_tokens:output,total_tokens:input+output});
  const model='gpt-6.3-astra', first=tokens(9000,6000,1000), last=tokens(1000,400,100);
  const request=(turn_id,usage,thread)=>record('token_usage_record',{model,turn_id,usage,turn_token_usage:usage,thread_token_usage:thread});
  fs.writeFileSync(file,[event('task_started',{turn_id:'a',model_context_window:20000}),user('private question'),
    request('a',first,first),event('token_count',{info:{last_token_usage:first,total_token_usage:first,model_context_window:20000}}),
    event('task_complete'),event('token_count',{info:null,rate_limits:{plan:'private'}}),''].join('\n'));
  const a=sessions.contextUsage(id);
  assert.equal(a.latest.tokens,10000);
  assert.equal(a.latest.window,20000);
  assert.equal(a.total.tokens,10000);
  assert.doesNotMatch(JSON.stringify(a),/private|prompt|rate_limits/);
  const append=[event('task_started',{turn_id:'b',model_context_window:8000}),request('b',last,tokens(10000,6400,1100)),
    event('token_count',{info:{last_token_usage:{total_tokens:500},total_token_usage:first,model_context_window:8000}}),''].join('\n');
  fs.appendFileSync(file,append);
  const original=fs.readSync; let bytes=0;
  fs.readSync=(...args)=>{const n=original(...args);bytes+=n;return n;};
  try {
    const b=sessions.contextUsage(id);
    assert.equal(b.latest.tokens,500);
    assert.equal(b.latest.window,8000);
    assert.equal(b.total.tokens,11100);
    assert.equal(b.total.cached,6400);
    assert.equal(b.total.estimateUsd,(3600*8+6400*.4+1100*40)/1e6);
    assert.equal(a.latest.tokens,10000);
    assert.deepEqual(sessions.contextUsage(id),b);
    assert.ok(bytes<=Buffer.byteLength(append)+1);
  } finally { fs.readSync=original; }
  fs.writeFileSync(file,event('token_count',{info:{model_context_window:0,last_token_usage:{input_tokens:4,output_tokens:2},total_token_usage:tokens(80,50,9)}})+'\n');
  const c=sessions.contextUsage(id);
  assert.equal(c.latest.tokens,6);
  assert.equal(c.latest.window,undefined);
  assert.equal(c.total.tokens,89);
  assert.equal(c.total.estimateUsd,undefined);
});

test('context usage distinguishes invalid data, missing counters and explicit zero',t=>{
  const {file,id,sessions}=fixture(t);
  const append=info=>fs.appendFileSync(file,record('event_msg',{type:'token_count',info})+'\n');
  append({model_context_window:100,last_token_usage:{total_tokens:-1},total_token_usage:{input_tokens:'12'}});
  assert.equal(sessions.contextUsage(id),null);
  append({last_token_usage:{total_tokens:0},model_context_window:200});
  assert.equal(sessions.contextUsage(id).latest.tokens,0);
  assert.equal(sessions.contextUsage(id).total,undefined);
});

test('work report prices actual requests once, excluding inherited fork totals and preserving compaction across days',t=>{
  const {file,id,sessions}=fixture(t);
  const stamp=(date,type,payload)=>JSON.stringify({timestamp:date+'T10:00:00Z',type,payload});
  const old='2026-12-18',today='2026-12-19';
  const usage=(input,cached,output)=>({input_tokens:input,cached_input_tokens:cached,output_tokens:output,reasoning_output_tokens:4,total_tokens:input+output});
  const first=usage(200000,150000,20),second=usage(310000,280000,30),compact=usage(3000,2000,40);
  const req=(d,response_id,u,model)=>stamp(d,'token_usage_record',{turn_id:'t',response_id,thread_id:id,usage:u,model});
  const snap=(d,total,last)=>stamp(d,'event_msg',{type:'token_count',info:{total_token_usage:total,last_token_usage:last}});
  fs.writeFileSync(file,[
    stamp(old,'session_meta',{id,forked_from_id:'parent'}),
    stamp(old,'event_msg',{type:'thread_settings_applied',thread_settings:{model:'gpt-6.3-astra',service_tier:'priority'}}),
    stamp(old,'event_msg',{type:'task_started',turn_id:'t'}),
    req(old,'1',first),snap(old,usage(4200000,3150000,500),first),
    req(old,'1',first),snap(old,usage(4200000,3150000,500),first),''].join('\n'));
  assert.equal(sessions.stats().totals.input,200000);
  fs.appendFileSync(file,[req(today,'2',second),snap(today,usage(4510000,3430000,530),second),
    req(today,'3',compact,'gpt-6.2-sol'),snap(today,usage(4510000,3430000,530),usage(500,0,0)),''].join('\n'));
  assert.deepEqual(sessions.stats().totals,{input:513000,cached:432000,output:90,reasoning:12,turns:3});
  const bins=[...sessions.usageDays(id).get(today).values()];
  assert.deepEqual(bins.map(x=>[x.key,x.input,x.rate.inputUsd]),[['gpt-6.3-astra',310000,32],['gpt-6.2-sol',3000,4]]);
  assert.equal([...sessions.usageDays(id).get(old).values()][0].rate.inputUsd,16);
});

test('late usage records replace provisional snapshots without losing older turns or inflating a fork',t=>{
  const {file,id,sessions}=fixture(t);
  const event=(type,p={})=>record('event_msg',{type,...p});
  const u=n=>({input_tokens:n,cached_input_tokens:0,output_tokens:2});
  const count=(n,last)=>event('token_count',{info:{total_token_usage:u(n),last_token_usage:u(last)}});
  fs.writeFileSync(file,[record('session_meta',{id,forked_from_id:'p'}),record('turn_context',{model:'gpt-6.3-astra'}),
    event('task_started',{turn_id:'old'}),count(800000,200),count(800000,200),
    event('task_started',{turn_id:'new'}),count(800100,100),''].join('\n'));
  assert.equal(sessions.stats().totals.input,300);
  fs.appendFileSync(file,record('token_usage_record',{thread_id:id,turn_id:'new',model:'gpt-6.2-sol',usage:u(100),response_id:'r'})+'\n');
  assert.equal(sessions.stats().totals.input,300);
  assert.deepEqual(sessions.stats().models.map(m=>[m.key,m.input]),[['gpt-6.3-astra',200],['gpt-6.2-sol',100]]);
  fs.appendFileSync(file,event('token_count',{rate_limits:{primary:{used_percent:12}}})+'\n');
  assert.equal(sessions.stats().rateLimits.primary.used_percent,12);
});

test('an open Codex turn stays expanded through a tool receipt until task_complete',t=>{
  const {file,id,sessions}=fixture(t);
  const push=(kind,payload)=>fs.appendFileSync(file,record(kind,payload)+'\n');
  push('event_msg',{type:'task_started',turn_id:'t'});
  fs.appendFileSync(file,user('question')+'\n');
  push('response_item',{type:'message',role:'assistant',phase:'commentary',content:[{type:'output_text',text:'checking'}]});
  push('response_item',{type:'function_call',name:'shell',call_id:'first',arguments:'{}'});
  push('response_item',{type:'function_call_output',call_id:'first',output:'ok'});
  const page=()=>sessions.messages(id,{limit:1}).messages.at(-1);
  assert.equal(page().workPending,true);
  push('response_item',{type:'message',role:'assistant',phase:'final_answer',content:[{type:'output_text',text:'final'}]});
  assert.equal(page().workPending,true);
  push('event_msg',{type:'task_complete',turn_id:'t'});
  assert.equal(page().workPending,undefined);
});

test('rotating four chats reuses cursors; a large rollout evicts smaller cursors before filling the cache', t => {
  const {file,id,sessions}=fixture(t);
  const ids = [1,2,3,4].map(n=>id.slice(0,-1)+n);
  for(const key of ids) fs.writeFileSync(file.replace(id,key),user(key)+'\n');
  for(const key of ids) assert.equal(sessions.messages(key).messages[0].text,key);
  let bytes=0;
  const read=fs.readSync;
  fs.readSync=(...args)=>{const n=read(...args);bytes+=n;return n};
  try {
    for(const key of ids) sessions.messages(key);
    assert.equal(bytes,0);
  } finally { fs.readSync=read }
  const cache = new Map(), { retainHistory } = require('../core/incremental-jsonl');
  for(const key of ids) retainHistory(cache,key,{offset:30*1024*1024});
  assert.deepEqual([...cache.keys()],ids.slice(1));
  retainHistory(cache,'big',{offset:110*1024*1024});
  assert.deepEqual([...cache.keys()],['big']);
});

test('input-only pages preserve absolute positions and attachment presence without cloning image bytes or answers', t=>{
  const {file,id,sessions}=fixture(t);
  const payload='a'.repeat(100000);
  fs.writeFileSync(file,[user('first'),record('response_item',{type:'message',role:'assistant',content:[{type:'output_text',text:'private reply'}]}),
    record('response_item',{type:'message',role:'user',content:[{type:'input_image',image_url:'data:image/png;base64,'+payload}]})].join('\n')+'\n');
  const page=sessions.messages(id,{limit:2,inputsOnly:true});
  assert.equal(page.historyBefore,1);
  assert.deepEqual(page.messages[0],{role:'assistant'});
  assert.deepEqual(page.messages[1].images,[null]);
  assert.equal(sessions.messages(id).messages[2].images[0].data,payload);
});

test('Codex projects only the requested visible rows before cloning and retains immutable raw history', t=>{
  const {file,id,sessions}=fixture(t);
  const encoded = 'A'.repeat(100000);
  const image = record('response_item',{type:'message',role:'user',content:[{type:'input_image',image_url:'data:image/png;base64,'+encoded}]});
  fs.writeFileSync(file,[image,record('response_item',{type:'message',role:'assistant',content:[{type:'output_text',text:'ok'}]}),image].join('\n')+'\n');
  const {chatHistoryPage}=require('../http/chat-history');
  const compact = sessions.messages(id,{limit:2,projectRows:(messages,historyBefore)=>{
    assert.equal(historyBefore,1);
    return chatHistoryPage({id,historyBefore,messages,revision:'r'},'chat').messages;
  }});
  assert.equal(compact.messages[1].images[0].deferred,true);
  assert.equal(compact.messages[1].detailRef.before,3);
  compact.messages[0].text='edit';
  const raw=sessions.messages(id);
  assert.equal(raw.messages[1].text,'ok');
  assert.equal(raw.messages[2].images[0].data,encoded);
});

test('unchanged Codex directory only stats the rollout, reopens on append and drops deleted rows',t=>{
  const {id,file,sessions}=fixture(t);
  fs.writeFileSync(file,user('a')+'\n');
  assert.equal(sessions.list()[0].count,1);
  const open=fs.openSync;
  let opens=0;
  fs.openSync=(fp,...args)=>{ if (fp===file) opens++; return open(fp,...args) };
  try {
    assert.equal(sessions.list()[0].id,id);
    assert.equal(opens,0);
    fs.appendFileSync(file,user('b')+'\n');
    assert.equal(sessions.list()[0].count,2);
    assert.ok(opens>0);
    fs.unlinkSync(file);
    assert.equal(sessions.list().length,0);
  } finally {fs.openSync=open}
});
