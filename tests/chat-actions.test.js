const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { scan, locate, insert, quote, fork } = require('../chat-actions');
const { cloneClaudeTranscriptFile, cloneCodexSession, createSessionFork } = require('../core/session-clone');
const sourceId = 'original-session', newId = 'another-session';
const timestamp = '2026-10-04T18:20:00.000Z';
function fixture(t, rows) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-fork-'));
  t.after(() => fs.rmSync(dir,{ recursive:true,force:true }));
  const sourcePath = path.join(dir,sourceId + '.jsonl');
  fs.writeFileSync(sourcePath,rows.map(row => JSON.stringify(row)).join('\n'));
  return { sessionsDir:dir, sourcePath, sourceId, newId };
}
const user = content => ({ type:'user', sessionId:sourceId, message:{ content } });
const assistant = text => ({ type:'assistant', sessionId:sourceId, message:{ content:[{ type:'text',text }] } });

test('Claude fork preserves tool context through the selected merged reply only', async t => {
  const source = fixture(t,[user('hello'), assistant('分析'),
    assistant('ignored'), { type:'assistant', message:{content:[{ type:'tool_use', id:'tool' }] } },
    user([{ type:'tool_result',tool_use_id:'tool',content:'answer' }]), { ...assistant('回答'),timestamp }, user('later'),assistant('later reply')]);
  const before = fs.readFileSync(source.sourcePath,'utf8');
  const result = await cloneClaudeTranscriptFile({ ...source, forkAt:{ timestamp,text:'分析\n\nignored\n\n回答' } });
  assert.equal(result.forked,true);
  const content = fs.readFileSync(result.path,'utf8');
  assert.match(content,/tool_result/); assert.match(content,/回答/); assert.doesNotMatch(content,/later|original-session/);
  assert.equal(fs.readFileSync(source.sourcePath,'utf8'),before);
});
test('Claude fork keeps a single reply across compaction, background notifications and resumed work', async t => {
  const notices = [
    {...user('summary'),isCompactSummary:true},
    {...user('<task-notification>first</task-notification>'),turnOrigin:'task_notification'},
    user([{type:'text',text:'<task-notification>second</task-notification>'}]),
    user('[Request interrupted by user for tool use]'),user('<system-reminder>internal</system-reminder>'),
    user('<local-command-stdout>ok</local-command-stdout>'),user('Caveat: command echo'),
    {...user('scheduled'),isMeta:true,turnOrigin:'scheduled'},
    {type:'attachment',attachment:{type:'queued_command',commandMode:'prompt',origin:{kind:'peer'},prompt:'progress'}},
    {...assistant('hidden'),isCompactSummary:true},
  ];
  const parts=['start',...notices.map((_,i)=>'update '+i)];
  const rows=[user('request'),assistant(parts[0])];
  for(const [i,notice] of notices.entries()) rows.push(notice,{...assistant(parts[i+1]),timestamp});
  const end=rows.length;
  rows.push(user('later'),assistant('not part of the branch'));
  const src=fixture(t,rows);
  await assert.rejects(cloneClaudeTranscriptFile({...src,forkAt:{timestamp,text:parts.at(-1)}}),{status:409});
  const copy=await cloneClaudeTranscriptFile({...src,forkAt:{timestamp,text:parts.join('\n\n')}});
  const copied=fs.readFileSync(copy.path,'utf8').trimEnd().split('\n').map(JSON.parse);
  assert.equal(copied.length,end);
  assert.equal(copied.at(-1).message.content[0].text,parts.at(-1));
  assert.deepEqual(copied,rows.slice(0,end).map(r=>r.sessionId ? {...r,sessionId:newId} : r));
});
test('Claude fork stops at real follow-ups, including queued, bridged, image-only and dropped input',async t=>{
  const queued=prompt=>({type:'attachment',attachment:{type:'queued_command',commandMode:'prompt',prompt}});
  for (const follow of [
    queued('another question'),queued([{type:'text',text:'queued question'}]),
    {...queued('[来自my-agents · my-agents-im:test]\nnext'),isMeta:true},
    {...user('Another Claude session sent a message:\n[来自飞书 · my-agents-im:test]\nnext\n\nThis came from another Claude session'),isMeta:true},
    user([{type:'image',source:{type:'base64',media_type:'image/png',data:'aW1n'}}]),
    {...user('[Request interrupted by user]'),droppedPromptUuids:['replaced-prompt']},
    user('Explain <task-notification> in the documentation'),
  ]) {
    const src=fixture(t,[user('start'),{...assistant('first'),timestamp},follow,{...assistant('second'),timestamp}]);
    await assert.rejects(cloneClaudeTranscriptFile({...src,forkAt:{timestamp,text:'first\n\nsecond'}}),{status:409});
    const copy=await cloneClaudeTranscriptFile({...src,forkAt:{text:'first',timestamp}});
    assert.equal(copy.lineCount,2);
    assert.equal(fs.readdirSync(src.sessionsDir).length,2);
  }
});
test('replayed tool records do not move a Claude fork past its completed text',async t=>{
  const tool={type:'assistant',message:{content:[{type:'tool_use',id:'lookup'}]}};
  const src=fixture(t,[user('start'),tool,{...assistant('completed'),timestamp},tool]);
  const copy=await cloneClaudeTranscriptFile({...src,forkAt:{timestamp,text:'completed'}});
  assert.equal(copy.lineCount,3);
});
test('a real trailing call or an API error cannot be forked as the completed answer',async t=>{
  const tool={type:'assistant',message:{content:[{type:'tool_use',id:'still-running'}]}};
  const unknown={type:'assistant',message:{content:[{type:'tool_use'}]}};
  for(const rows of [[{...assistant('answer'),timestamp},tool],[{...assistant('answer'),timestamp,isApiErrorMessage:true}],
    [unknown,{...assistant('answer'),timestamp},unknown]]){
    const src=fixture(t,[user('start'),...rows]);
    await assert.rejects(cloneClaudeTranscriptFile({...src,forkAt:{timestamp,text:'answer'}}),{status:409});
    assert.equal(fs.readdirSync(src.sessionsDir).length,1);
  }
});
test('ambiguous legacy replies, changed text, malformed boundaries fail closed without a copy', async t => {
  const source = fixture(t,[user('one'),assistant('same'),user('two'),assistant('same')]);
  for (const forkAt of [{ text:'same' },{ text:'other' },null,{}, { text:'same', timestamp }]) {
    await assert.rejects(() => cloneClaudeTranscriptFile({ ...source, forkAt }), { status:409 });
    assert.equal(fs.readdirSync(source.sessionsDir).length,1);
  }
});
test('Codex matches task_complete timestamps and legacy top-level messages; never starts thread/fork', async t => {
  const source = fixture(t,[{ type:'session_meta',payload:{ id:sourceId,cwd:'/project' } },
    { type:'message',role:'user',content:[{ type:'input_text',text:'question' }] },
    { type:'response_item',payload:{ type:'message',role:'assistant',content:[{ type:'output_text',text:'reply' }] } },
    { type:'event_msg',timestamp,payload:{ type:'task_complete' } },
    { type:'message',role:'user',content:[{ type:'input_text',text:'later' }] }]);
  let calls = 0;
  const result = await cloneCodexSession({ ...source, cli:'codex',spawnImpl:() => { calls++; },forkAt:{ text:'reply', timestamp } });
  assert.equal(calls,0); assert.ok(result.forked && result.native);
  const raw = fs.readFileSync(result.path,'utf8');
  assert.match(raw,/task_complete/); assert.doesNotMatch(raw,/later/);
});
function service(overrides = {}) {
  return createSessionFork({ validLinkSession:id => typeof id === 'string' && id.length > 7,
    sessionHistoryLocation:async () => ({ owner:'node' }),sessionEngine:() => 'claude',
    machineId:() => 'node', sessionStore:{ read:() => ({}) }, sessionDirectory:{ list:async () => {} },
    manager:{ current:() => null },sessionMessages:(_id,options) => {
      assert.deepEqual(options,{ before:4,limit:1 });
      return { historyBefore:3,messageCount:4,messages:[{ role:'assistant',text:'reply',timestamp }] };
    }, ...overrides });
}
test('fork request validates the absolute index and text, never submits a prompt or falls back', async () => {
  const calls = [];
  const instance = service({ cloneLocalSession:async input => {
    calls.push(input); return { native:true,forked:true,sessionId:newId,machineId:'node' };
  } });
  const api = (method,route,body) => {
    assert.equal(method,'POST'); assert.equal(route,'sessions/original-session/fork');
    assert.deepEqual(Object.keys(body).sort(),['forkAt','title']);
    return instance.execute(sourceId,body);
  };
  const forkAt = { index:3,timestamp };
  await assert.rejects(instance.execute(sourceId,{ forkAt,note:'do not run' }));
  await assert.rejects(instance.execute(sourceId,{ forkAt:{ index:3,digest:createHash('sha256').update('stale').digest('hex') } }));
  await assert.rejects(instance.execute(sourceId,{ forkAt:{ index:-1 } }));
  await assert.rejects(service({ manager:{ current:() => ({ job:{ closed:false } }) } }).execute(sourceId,{ forkAt }), { status:409 });
  assert.equal(await fork(api,sourceId,3,{ text:'reply',timestamp },'branch'),newId);
  assert.equal(calls.length,1); assert.deepEqual(calls[0].forkAt,{ text:'reply',timestamp });
  await assert.rejects(fork(async () => ({ native:true,sessionId:newId,started:false,sourceId }),sourceId,3,{text:'a'}));
});
test('a settled reply can be forked while the managed CLI waits for idle cleanup', async () => {
  const run={id:sourceId,session:{busy:false,currentId:'',pendingCount:0},job:{closed:false,openTurns:()=>[],canComplete:()=>true,
    events:[{event:'done',data:{messageId:'answer-id'}},{event:'idle',data:{}}]}};
  let copies=0;
  const make=state=>service({manager:{current:()=>state},cloneLocalSession:async()=>{
    copies++;return {native:true,forked:true,sessionId:newId,machineId:'node'};
  }});
  const input={forkAt:{index:3,timestamp,digest:createHash('sha256').update('reply').digest('hex')}};
  for(const state of [
    {...run,stopping:true},{...run,id:'different-session'},
    {...run,job:{...run.job,openTurns:()=>['new-input']}},{...run,job:{...run.job,canComplete:()=>false}},
    {...run,job:{...run.job,events:[]}}, {...run,job:{...run.job,events:[{event:'error',data:{}}]}},
    ...['interrupted','notDelivered','notStarted','continued','stopped','noResponse','terminalTakeover']
      .map(flag=>({...run,job:{...run.job,events:[{event:'done',data:{[flag]:true}}]}})),
    ...[{busy:true},{pendingCount:1},{currentId:'in-progress'},{nativeAttached:true},{busy:undefined}]
      .map(change=>({...run,session:{...run.session,...change}})),
  ]) await assert.rejects(make(state).execute(sourceId,input),{status:409});
  assert.equal(copies,0);
  assert.equal((await make(run).execute(sourceId,input)).sessionId,newId);
  assert.equal(copies,1);
});

test('an old remote owner cannot turn a fork into a full duplicate or retry locally', async () => {
  const calls = [];
  const instance = service({ sessionHistoryLocation:async () => ({owner:'peer'}),call:async (owner,method) => {
    calls.push([owner,method]); return { native:true,sessionId:newId };
  } });
  await assert.rejects(instance.execute(sourceId,{ forkAt:{index:3} }),{status:409});
  assert.deepEqual(calls,[['peer','sessions.forkLocal']]);
});
test('search scans both roles across pages including repeats, checks changed results and cancels stale requests', async () => {
  const all = ['日本語','a.+b','A.+B 日','a.+b','中文'].map((text,i) => ({ role:i%2 ? 'assistant':'user',text }));
  const view = { messages:all.slice(4),historyBefore:4 }, hits = [], calls = [];
  await scan(view,'.+b', async before => {
    calls.push(before); return { historyBefore:before-2,messages:all.slice(before-2,before) };
  }, batch => hits.push(...batch), () => true);
  assert.deepEqual(calls,[4,2]); assert.deepEqual(hits.map(h => h.index),[3,2,1]);
  assert.equal(view.messages.length,1); assert.equal(locate(view,hits[0]),null);
  assert.equal(locate({messages:all},hits[0]),all[3]);
  assert.equal(locate({messages:all},{ ...hits[0],snippet:'changed' }),null);
  let running = true, paints = 0;
  await scan(view,'中文',async () => { running = false; },() => paints++,() => running);
  assert.equal(paints,1);
  await assert.rejects(scan(view,'日',async () => view,() => {},() => true),/history/);
});
test('an editable multiline quote preserves the original draft and fires input, not submit', () => {
  const input = { value:'ab', selectionEnd:1, setRangeText(value,a,b) { this.value=this.value.slice(0,a)+value+this.value.slice(b); },
    dispatchEvent(event) { assert.equal(event.type,'input'); },focus() {} };
  insert(input, quote('引用\r\n日本語\nEnglish')); assert.equal(input.value,'a\n> 引用\n> 日本語\n> English\n\nb');
});

test('path references use recent structured inputs only, not commands or multiline prompts', () => {
  const {paths} = require('../chat-actions');
  const messages = [{tools:[{input:{path:'src/old.js'}}]}, {tools:[{input:{file_path:'src/New.js'}},
    {input:{command:'src/command'}}, {input:{path:'src/old.js'}}, {input:{directory:'src/bad\ntext'}}]}];
  assert.deepEqual(paths(messages,'SRC'), ['src/New.js','src/old.js']);
});

test('side question submits only to the fresh fork and never mixes with unrelated input', () => {
  const {sendSideQuestion} = require('../chat-actions');
  const sent = [];
  const input = { value:'', dispatchEvent(){}, form:{requestSubmit(){ sent.push(input.value); }} };
  assert.equal(sendSideQuestion({sessionId:'old'},'fork',input,'hello'),false);
  assert.equal(sendSideQuestion({sessionId:'fork',attachments:[{}]},'fork',input,'hello'),false);
  assert.equal(sendSideQuestion({sessionId:'fork'},'fork',input,'hello'),true);
  assert.equal(sendSideQuestion({sessionId:'fork'},'fork',input,'another'),false);
  assert.deepEqual(sent,['hello']);
});

test('chat search matches separated words and visible Markdown while retaining a verifiable source excerpt', async () => {
  const view = { messages:[
    { role:'user', text:'飞书里的主题怎么更新' },
    { role:'assistant', text:'a'.repeat(80) + '在**外观**设置中\n调整 `Font` 字号' },
    { role:'tool', text:'外观设置' },
    { role:'assistant', text:'  ', tools:[{name:'Font'}] },
  ] };
  for (const [q,expected] of [['更新 飞书',[0]],['外观设置',[1]],['FONT  调整',[1]],['**外观**',[1]],['飞书 字号',[]],['',[1,0]]]) {
    const hits = [];
    await scan(view,q,assert.fail,batch => hits.push(...batch),() => true);
    assert.deepEqual(hits.map(hit=>hit.index),expected,q);
    for (const hit of hits) assert.equal(locate(view,hit),view.messages[hit.index]);
  }
});
