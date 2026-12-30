const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {createClaudeNativeSessions}=require('../core/claude-native-session');
const {createClaudeEngine}=require('../engines/claude');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn){for(let i=0;i<150;i++){if(fn())return;await sleep(5)}assert.ok(fn(),'native event not observed')}
async function fixture(t,{held=false,ignore=false,terminalEvents=true}={}){
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'native-live-')),registry=path.join(home,'sessions'),transcript=path.join(home,'native.jsonl');fs.mkdirSync(registry,{mode:0o700});fs.writeFileSync(transcript,'');
 const socketPath=path.join(home,'inbox.sock'),frames=[];
 const row={pid:process.pid,sessionId:'original-native-session',kind:'interactive',peerProtocol:1,messagingSocketPath:socketPath,procStart:'test-process',pidDomain:'test',status:'idle',version:'2.1.283'};
 const record=path.join(registry,process.pid+'.json');fs.writeFileSync(record,JSON.stringify(row),{mode:0o600});
 fs.writeFileSync(path.join(registry,process.pid+'.auth.key'),JSON.stringify({peerToken:'test-inbox-key',procStart:row.procStart,pidDomain:row.pidDomain}),{mode:0o600});
 let count=0;
 const append=record=>{fs.appendFileSync(transcript,JSON.stringify(record)+'\n');if(terminalEvents&&record.type==='assistant'&&['end_turn','stop_sequence'].includes(record.message?.stop_reason))fs.appendFileSync(transcript,JSON.stringify({type:'system',subtype:'turn_duration',durationMs:1})+'\n');};
 const server=net.createServer(socket=>{let text='';socket.on('data',b=>text+=b);socket.on('end',()=>{const received=text.trim().split('\n').map(x=>JSON.parse(x));frames.push(...received);const input=received.find(x=>x.type==='user');if(input&&held){append({type:'system',subtype:'informational',content:'Held peer message — preview: '+input.message.content});return;}if(input&&!ignore){count++;append({type:'user',message:{role:'user',content:input.message.content}});append({uuid:'answer-'+count,type:'assistant',message:{id:'answer-'+count,content:[{type:'text',text:'native reply '+count}],stop_reason:'end_turn'}})}})});
 await new Promise(r=>server.listen(socketPath,r));fs.chmodSync(socketPath,0o600);
 t.after(()=>new Promise(resolve=>server.close(()=>{fs.rmSync(home,{recursive:true,force:true});resolve()})));
 const native=createClaudeNativeSessions({home,transcriptPath:()=>transcript,pollMs:5,deliveryTimeoutMs:300});
 return{home,registry,transcript,record,row,native,frames,append};
}

test('terminal → IM → terminal → IM stays in the existing native process without spawning another CLI',async t=>{
 const f=await fixture(t),events=[];let closed=0;
 f.append({type:'user',message:{content:'first terminal question'}});f.append({type:'assistant',message:{content:[{type:'text',text:'first terminal answer'}],stop_reason:'end_turn'}});
 const engine=createClaudeEngine({transcripts:{path:()=>f.transcript,messages:()=>[]},nativeSessions:f.native,env:{CLAUDE_CLI:'/must-not-spawn'}});
 const session=await engine.open({host:{spawn(){throw Error('must not create a second CLI')}},sessionId:f.row.sessionId,resume:true,cwd:f.home,emit:(event,data)=>events.push({event,data}),onIdle(){},onClosed(){closed++}});t.after(()=>session.close());
 assert.equal(session.nativeAttached,true);assert.equal(await session.ready,f.row.sessionId);
 session.submit('im-question-one',{prompt:'second question from IM',context:'[my-agents 飞书发送上下文，本轮有效]\n当前会话由 my-agents 直接启动，版本为 2.1.319\n{"messageId":"im-question-one"}\n原消息发送位置'});
 await until(()=>events.some(x=>x.event==='done'));
 assert.equal(f.frames[0].type,'auth');assert.equal(f.frames[0].token,'test-inbox-key');assert.match(f.frames[1].message.content,/second question from IM/);assert.match(f.frames[1].message.content,/2\.1\.283/);assert.doesNotMatch(f.frames[1].message.content,/2\.1\.319/);assert.match(f.frames[1].message.content,/原消息发送位置/);
 assert.ok(events.some(x=>x.event==='text'&&x.data.text==='native reply 1'&&x.data.messageId==='im-question-one'));
 f.append({type:'user',message:{content:'third question back at terminal'}});f.append({type:'assistant',message:{content:[{type:'text',text:'terminal answer'}],stop_reason:'end_turn'}});
 await sleep(25);assert.ok(!events.some(x=>x.data.text==='terminal answer'));
 session.submit('im-question-two',{prompt:'fourth question from IM'});await until(()=>events.filter(x=>x.event==='done').length===2);
 assert.match(fs.readFileSync(f.transcript,'utf8'),/third question back at terminal/);
 session.stop();assert.equal(closed,1);assert.doesNotThrow(()=>process.kill(process.pid,0));assert.ok(fs.existsSync(f.record));
});

test('insecure native registry entries are refused instead of falling back to a copied session',async t=>{
 const f=await fixture(t);fs.chmodSync(f.record,0o666);assert.throws(()=>f.native.find(f.row.sessionId),/权限不安全/);
});

test('a closed original window ends IM observation without closing or resuming a different session',async t=>{
 const f=await fixture(t),events=[];let closed=false;
 const session=f.native.open({record:f.row,sessionId:f.row.sessionId,emit:(event,data)=>events.push({event,data}),onIdle(){},onClosed(){closed=true}});t.after(()=>session.close());
 f.row.status='working';fs.writeFileSync(f.record,JSON.stringify(f.row));session.submit('waiting-message',{prompt:'continue'});fs.unlinkSync(f.record);
 await until(()=>closed);assert.ok(events.some(x=>x.event==='error'&&x.data.messageId==='waiting-message'));assert.equal(f.frames.length,0);
});


test('held native delivery remains observed beyond the deadline and synchronizes a later approved answer once',async t=>{
 const f=await fixture(t,{held:true}),events=[];
 const session=f.native.open({record:f.row,sessionId:f.row.sessionId,emit:(event,data)=>events.push({event,data}),onIdle(){},onClosed(){}});t.after(()=>session.close());
 session.submit('held-one',{prompt:'wait for genuine native approval'});
 await until(()=>events.some(x=>x.data.kind==='native_approval'));
 await sleep(350);
 assert.equal(session.busy,true);assert.ok(!events.some(x=>x.event==='error'||x.event==='done'));
 assert.equal(f.frames.filter(x=>x.type==='user').length,1);
 assert.equal(events.filter(x=>x.data.kind==='native_approval').length,1);
 // Unrelated terminal activity must not be attributed to the held IM turn.
 f.append({type:'assistant',message:{content:[{type:'text',text:'unrelated terminal answer'}],stop_reason:'end_turn'}});
 f.append({type:'user',message:{content:f.frames.find(x=>x.type==='user').message.content}});
 f.append({type:'assistant',message:{id:'approved-answer',content:[{type:'text',text:'answer after approval'}],stop_reason:'end_turn'}});
 await until(()=>events.some(x=>x.event==='done'));
 assert.equal(events.filter(x=>x.event==='text').map(x=>x.data.text).join(''),'answer after approval');
 assert.equal(session.busy,false);assert.equal(f.frames.filter(x=>x.type==='user').length,1);
});

test('unknown native delivery stays pending without retry and can later be confirmed',async t=>{
 const f=await fixture(t,{ignore:true}),events=[];
 const session=f.native.open({record:f.row,sessionId:f.row.sessionId,emit:(event,data)=>events.push({event,data}),onIdle(){},onClosed(){}});t.after(()=>session.close());
 session.submit('unknown-one',{prompt:'send only once'});
 await until(()=>events.some(x=>x.data.kind==='native_delivery_pending'));
 await sleep(50);assert.equal(events.filter(x=>x.data.kind==='native_delivery_pending').length,1);
 assert.ok(!events.some(x=>x.event==='error'));assert.equal(session.busy,true);
 f.append({type:'user',message:{content:f.frames.find(x=>x.type==='user').message.content}});
 f.append({type:'assistant',message:{id:'late-answer',content:[{type:'text',text:'late answer'}],stop_reason:'end_turn'}});
 await until(()=>events.some(x=>x.event==='done'));
 assert.equal(f.frames.filter(x=>x.type==='user').length,1);
});

async function secondWindow(f, status = 'idle') {
 const row = { ...f.row, pid: process.ppid, procStart: 'second-process', status };
 fs.writeFileSync(path.join(f.registry, row.pid + '.json'), JSON.stringify(row), { mode: 0o600 });
 return row;
}

test('a single conversational window wins over an older shell window without delivering a probe', async t => {
 const f = await fixture(t);
 await secondWindow(f, 'shell');
 f.row.status = 'busy'; fs.writeFileSync(f.record, JSON.stringify(f.row));
 assert.equal(f.native.find(f.row.sessionId).pid, f.row.pid);
 assert.equal(f.frames.length, 0);
 // File traversal order and misleading recency must not decide ownership.
 f.row.status = 'idle'; fs.writeFileSync(f.record, JSON.stringify(f.row));
 const second = await secondWindow(f, 'idle');
 assert.throws(() => f.native.find(f.row.sessionId), /多个 Claude Code 对话窗口.*本次尚未投递/);
 assert.equal(f.native.find(f.row.sessionId, f.row).pid, f.row.pid);
 assert.equal(f.native.find(f.row.sessionId, second).pid, second.pid);
});

test('opening another window does not break an established native attachment or redirect its messages', async t => {
 const f = await fixture(t), events = [];
 const record = f.native.find(f.row.sessionId);
 const session = f.native.open({ record, sessionId: f.row.sessionId, emit: (event, data) => events.push({ event, data }), onIdle() {}, onClosed() {} });
 t.after(() => session.close());
 await secondWindow(f);
 session.submit('pinned-window', { prompt: 'continue in the selected window' });
 await until(() => events.some(e => e.event === 'done'));
 assert.equal(f.frames.filter(frame => frame.type === 'user').length, 1);
 assert.ok(!events.some(e => e.event === 'error'));
 fs.unlinkSync(f.record);
 assert.equal(f.native.find(f.row.sessionId, record), null, 'a closed selected window never silently becomes the other window');
});

test('a registry filename cannot impersonate a second window and pinned process identity cannot be reused', async t => {
 const f = await fixture(t);
 fs.writeFileSync(path.join(f.registry, '0' + f.row.pid + '.json'), JSON.stringify(f.row), { mode: 0o600 });
 assert.equal(f.native.find(f.row.sessionId).pid, f.row.pid);
 const changed = { ...f.row, procStart: 'reused-process' };
 fs.writeFileSync(f.record, JSON.stringify(changed));
 assert.equal(f.native.find(f.row.sessionId, f.row), null);
});

async function observedRequest(t) {
 const f = await fixture(t, { ignore: true, terminalEvents: false }), events = [];
 const session = f.native.open({ record: f.row, sessionId: f.row.sessionId, emit: (event, data) => events.push({ event, data }), onIdle() {}, onClosed() {} });
 t.after(() => session.close());
 session.submit('background-request', { prompt: 'inspect and report' });
 await until(() => f.frames.some(frame => frame.type === 'user'));
 f.append({ type: 'user', message: { content: f.frames.find(frame => frame.type === 'user').message.content } });
 const status = value => { f.row.status = value; fs.writeFileSync(f.record, JSON.stringify(f.row)); };
 const launch = (id, toolId = id, bash = false) => {
  f.append({ type: 'assistant', uuid: 'launch-' + id, message: { content: [{ type: 'tool_use', id: toolId, name: bash ? 'Bash' : 'Agent', input: {} }], stop_reason: 'tool_use' } });
  f.append({ type: 'user', toolUseResult: bash ? { backgroundTaskId: id } : { isAsync: true, status: 'async_launched', agentId: id }, message: { content: [{ type: 'tool_result', tool_use_id: toolId, content: 'Internal launch metadata' }] } });
 };
 const ended = text => { f.append({ type: 'assistant', uuid: text, message: { content: [{ type: 'text', text }], stop_reason: 'end_turn' } }); f.append({ type: 'system', subtype: 'turn_duration', durationMs: 1000 }); };
 const notification = (id, state = 'completed', trusted = true) => f.append({ type: 'user', ...(trusted ? { origin: { kind: 'task-notification' }, turnOrigin: 'task_notification' } : {}), message: { content: `<task-notification><task-id>${id}</task-id><status>${state}</status></task-notification>` } });
 return { ...f, events, session, status, launch, ended, notification };
}

test('an interim answer and idle registry do not complete an async investigation before its final summary', async t => {
 const f = await observedRequest(t); f.launch('owned-agent'); f.ended('Still querying, no conclusion yet.');
 await until(() => f.events.some(e => e.data.kind === 'native_background'));
 await sleep(30);
 assert.equal(f.session.busy, true); assert.equal(f.events.filter(e => e.event === 'done').length, 0);
 assert.equal(f.session.backgroundOnly,true);
 assert.equal(f.events.filter(e => e.event === 'tool_result').length, 0);
 f.notification('owned-agent');
 await until(() => f.events.some(e => e.data.kind === 'native_summary'));
 assert.equal(f.session.backgroundOnly,false);
 await sleep(20); assert.equal(f.events.filter(e => e.event === 'done').length, 0, 'child completion is not the final parent reply');
 f.status('working'); f.ended('Verified final findings.');
 await until(() => f.events.some(e => e.data.text?.includes('Verified final findings.')));
 await sleep(20); assert.equal(f.events.filter(e => e.event === 'done').length, 0, 'native process still working');
 f.status('idle'); await until(() => f.events.some(e => e.event === 'done'));
 assert.equal(f.events.filter(e => e.event === 'done').length, 1);
 assert.equal(f.events.filter(e => e.event === 'text').map(e => e.data.text).join(''), 'Still querying, no conclusion yet.\n\nVerified final findings.');
 assert.equal(f.frames.filter(frame => frame.type === 'user').length, 1);
});

test('all owned background tasks must settle; foreign, duplicate and user-written notices cannot settle them', async t => {
 const f = await observedRequest(t); f.launch('agent-a'); f.launch('shell-b', 'bash-b', true); f.ended('Working in background.');
 f.notification('agent-a', 'completed', false); f.notification('foreign-agent');
 await sleep(40); assert.equal(f.events.filter(e => e.event === 'done').length, 0);
 f.notification('agent-a'); f.notification('agent-a');
 await until(() => f.events.filter(e => e.event === 'tool_result').length === 1);
 assert.equal(f.events.filter(e => e.data.kind === 'native_summary').length, 0);
 f.notification('shell-b', 'failed');
 await until(() => f.events.some(e => e.data.kind === 'native_summary'));
 assert.equal(f.events.filter(e => e.event === 'tool_result').length, 2);
 assert.equal(f.events.find(e => e.event === 'tool_result' && e.data.id === 'bash-b').data.isError, true);
 const progress=f.events.filter(e=>e.event==='status' && e.data.kind==='background_task');
 assert.deepEqual(progress.map(({data})=>[data.toolId,data.state]),[['agent-a','running'],['bash-b','running'],['agent-a','completed'],['bash-b','failed']]);
 assert.ok(progress.every(e=>e.data.messageId==='background-request'));
 assert.equal(f.events.filter(e => e.event === 'done').length, 0);
 f.ended('Final report includes the failed check.'); await until(() => f.events.some(e => e.event === 'done'));
});

test('end_turn alone cannot finish before stop hooks and the native terminal turn have ended', async t => {
 const f = await observedRequest(t);
 f.append({ type: 'assistant', uuid: 'candidate', message: { content: [{ type: 'text', text: 'Candidate answer' }], stop_reason: 'end_turn' } });
 await until(() => f.events.some(e => e.event === 'text'));
 await sleep(20); assert.equal(f.events.filter(e => e.event === 'done').length, 0);
 f.append({ type: 'assistant', uuid: 'hook-tool', message: { content: [{ type: 'tool_use', id: 't', name: 'Bash', input: {} }], stop_reason: 'tool_use' } });
 f.append({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't', content: 'checked' }] } });
 f.ended('Actual final reply'); await until(() => f.events.some(e => e.event === 'done'));
 assert.equal(f.events.filter(e => e.event === 'done').length, 1);
});

test('images sent to the original terminal arrive as private local files the window can read',async t=>{
 const f=await fixture(t),events=[];
 const session=f.native.open({record:f.row,sessionId:f.row.sessionId,emit:(event,data)=>events.push({event,data}),onIdle(){},onClosed(){}});t.after(()=>session.close());
 const png=Buffer.from('89504e470d0a1a0a','hex');
 session.submit('with-image',{prompt:'what is in this screenshot',images:Array(20).fill({mimeType:'image/png',data:png.toString('base64')})});
 await until(()=>events.some(x=>x.event==='done'));
 const content=f.frames.find(x=>x.type==='user').message.content,file=content.match(/1\. (\S+\.png)/)?.[1];
 assert.match(content,/20\. \S+\.png/);
 assert.match(content,/what is in this screenshot/);assert.match(content,/Read 工具/);
 assert.ok(file&&file.startsWith(path.join(f.home,'my-agents-images')),'saved under the Claude home');
 assert.deepEqual(fs.readFileSync(file),png);
 assert.equal(fs.statSync(file).mode&0o777,0o600);assert.equal(fs.statSync(path.dirname(file)).mode&0o777,0o700);
 assert.throws(()=>session.submit('bad-type',{prompt:'x',images:[{mimeType:'image/bmp',data:'AAAA'}]}),/格式不受支持/);
});

test('a window waiting for input while its own background shells run still receives IM messages',async t=>{
 const f=await fixture(t),events=[];
 f.append({type:'assistant',message:{content:[{type:'text',text:'pulling logs in the background'}],stop_reason:'end_turn'}});
 f.row.status='shell';fs.writeFileSync(f.record,JSON.stringify(f.row),{mode:0o600});
 const session=f.native.open({record:f.row,sessionId:f.row.sessionId,emit:(event,data)=>events.push({event,data}),onIdle(){},onClosed(){}});t.after(()=>session.close());
 session.submit('during-shell',{prompt:'tell me when done'});
 await until(()=>f.frames.some(x=>x.type==='user'));
 assert.match(f.frames.find(x=>x.type==='user').message.content,/tell me when done/);
});

test('a fresh terminal idle transition completes a native reply without turn_duration', async t => {
  const f = await observedRequest(t);
  const endedAt = Date.now();
  f.row.statusUpdatedAt = endedAt - 1000;
  f.status('idle');
  f.append({ type: 'assistant', uuid: 'final-answer', timestamp: new Date(endedAt).toISOString(),
    message: { content: [{ type: 'text', text: 'Complete reply' }], stop_reason: 'end_turn' } });
  await until(() => f.events.some(e => e.event === 'text'));
  await sleep(25);
  assert.ok(f.session.busy, 'idle metadata from before the reply cannot end this turn');
  f.row.statusUpdatedAt = Date.now();
  f.status('idle');
  await until(() => f.events.some(e => e.event === 'done'));
  assert.equal(f.session.busy, false);
  assert.equal(f.events.filter(e => e.event === 'done').length, 1);
});

test('Esc in the original terminal ends only the matching foreground prompt and leaves the attachment usable', async t => {
  const f = await fixture(t, { ignore: true }), events = [];
  const session = f.native.open({ record: f.row, sessionId: f.row.sessionId, emit: (event, data) => events.push({ event, data }), onIdle() {}, onClosed() {} });
  t.after(() => session.close());
  session.submit('first-web-turn', { prompt: 'test interruption' });
  await until(() => f.frames.some(frame => frame.type === 'user'));
  f.append({ type: 'user', promptId: 'native-id', origin: { kind: 'peer' }, message: f.frames.find(frame => frame.type === 'user').message });
  const interrupted = { type: 'user', promptId: 'native-id', message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } };
  f.append({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'my-shell', name: 'Bash', input: {} }] } });
  f.append({ type: 'user', toolUseResult: { backgroundTaskId: 'still-running' }, message: { content: [{ type: 'tool_result', tool_use_id: 'my-shell' }] } });
  await until(() => events.some(row => row.data.kind === 'native_background'));
  f.append({ ...interrupted, promptId: 'unrelated' });
  f.append({ ...interrupted, origin: { kind: 'human' } });
  await until(() => events.some(row => row.event === 'turn'));
  assert.equal(session.busy, true);
  f.append(interrupted);
  await until(() => !session.busy);
  assert.deepEqual(events.filter(row => row.event === 'done').map(row => row.data), [
    { messageId: 'first-web-turn', interrupted: true, terminalInterrupted: true },
  ]);
  session.submit('next-web-turn', { prompt: 'continue in the original window' });
  await until(() => f.frames.filter(frame => frame.type === 'user').length === 2);
});

test('a later human terminal turn owns its answer when the attached prompt has no completion marker', async t => {
  const f = await fixture(t, { ignore: true }), events = [];
  const session = f.native.open({ record: f.row, sessionId: f.row.sessionId, emit: (event, data) => events.push({ event, data }), onIdle() {}, onClosed() {} });
  t.after(() => session.close());
  session.submit('web-takeover', { prompt: 'first turn' });
  await until(() => f.frames.some(frame => frame.type === 'user'));
  f.append({ type: 'user', promptId: 'peer-id', turnPosition: { turnIndex: 4 }, origin: { kind: 'peer' }, message: f.frames.find(frame => frame.type === 'user').message });
  f.append({ type: 'user', promptId: 'human-id', turnPosition: { turnIndex: 5 }, origin: { kind: 'human' }, turnOrigin: 'human', message: { content: 'typed in the terminal' } });
  f.append({ type: 'assistant', message: { content: [{ type: 'text', text: 'separate answer' }], stop_reason: 'end_turn' } });
  await until(() => !session.busy);
  assert.ok(events.some(row => row.event === 'done' && row.data.terminalTakeover));
  assert.ok(!events.some(row => row.event === 'text'));
});

test('a follow-up user message is delivered immediately when the terminal is idle after a turn with an unsettled background task', async t => {
  const f = await observedRequest(t);
  f.launch('orphan-shell', 'bash-orphan', true);
  f.ended('Diagnosis complete; waiting for your confirmation to fix.');
  await until(() => f.events.some(e => e.data.kind === 'native_background'));
  await sleep(30);
  assert.equal(f.events.filter(e => e.event === 'done').length, 0);

  // User confirms while the terminal is idle and the previous foreground turn ended.
  f.session.submit('confirm-fix', { prompt: '修复' });
  await until(() => f.frames.filter(frame => frame.type === 'user').length === 2);
  assert.equal(f.events.filter(e => e.event === 'done' && e.data.messageId === 'background-request').length, 1);
  assert.match(f.frames.filter(frame => frame.type === 'user')[1].message.content, /修复/);
});

test('follow-up messages are delivered immediately while the terminal is working, merge into the active turn, and explicit queue still waits', async t => {
  const f = await observedRequest(t);
  f.status('working');
  f.launch('slow-tool', 'tool-1', false);

  // Default follow-up (mode: 'insert') must be delivered immediately even while terminal is working and active turn is open.
  f.session.submit('mid-turn-insert', { prompt: '顺便看下边界条件', mode: 'insert' });
  await until(() => f.frames.filter(frame => frame.type === 'user').length === 2);
  assert.match(f.frames.filter(frame => frame.type === 'user')[1].message.content, /顺便看下边界条件/);

  // Explicit mode: 'queue' must NOT be delivered until the active turn completes and terminal is idle.
  f.session.submit('explicit-queued', { prompt: '等这轮彻底做完再跑', mode: 'queue' });
  await sleep(30);
  assert.equal(f.frames.filter(frame => frame.type === 'user').length, 2, 'explicit queue must wait');

  // Terminal consumes the inserted follow-up mid-turn via Claude Code's queued_command attachment:
  // M1 must NOT be prematurely closed; both settle together on turn end.
  f.append({ type: 'attachment', attachment: { type: 'queued_command', prompt: f.frames.filter(frame => frame.type === 'user')[1].message.content } });
  await until(() => f.events.some(e => e.event === 'turn' && e.data.id === 'mid-turn-insert'));
  assert.equal(f.events.filter(e => e.event === 'done').length, 0, 'M1 stays open until merged turn finishes');

  f.notification('slow-tool');
  f.ended('已包含边界条件处理。');
  f.status('idle');
  await until(() => f.events.filter(e => e.event === 'done').length === 2);
  assert.equal(f.events.some(e => e.event === 'done' && e.data.messageId === 'background-request'), true);
  assert.equal(f.events.some(e => e.event === 'done' && e.data.messageId === 'mid-turn-insert' && e.data.mergedInto === 'background-request'), true);

  // Now that the merged turn finished and terminal is idle, explicit queued message is delivered.
  await until(() => f.frames.filter(frame => frame.type === 'user').length === 3);
  assert.match(f.frames.filter(frame => frame.type === 'user')[2].message.content, /等这轮彻底做完再跑/);
});

test('multiple in-flight messages match independent approval notices and cross-topic merges suppress ambiguous forwarding', async t => {
  const f = await fixture(t, { ignore: true }), events = [];
  const session = f.native.open({ record: f.row, sessionId: f.row.sessionId, emit: (event, data) => events.push({ event, data }), onIdle() {}, onClosed() {} });
  t.after(() => session.close());

  session.submit('web-msg', { prompt: 'from web' });
  session.submit('feishu-msg', { prompt: 'from feishu', context: '[my-agents 飞书发送上下文，本轮有效]\n{"appId":"cli_1","chatId":"oc_1","threadId":"omt_1"}\n[/my-agents 飞书发送上下文]' });
  await until(() => f.frames.filter(x => x.type === 'user').length === 2);

  const [u1, u2] = f.frames.filter(x => x.type === 'user');
  f.append({ type: 'system', subtype: 'informational', content: 'Held peer message — ' + u2.message.content });
  await until(() => events.some(e => e.data.kind === 'native_approval' && e.data.messageId === 'feishu-msg'));
  assert.equal(events.some(e => e.data.kind === 'native_approval' && e.data.messageId === 'web-msg'), false);

  // Both web and feishu inputs get confirmed in the same active turn -> ambiguousAttribution prevents cross-topic forwarding.
  f.append({ type: 'user', message: { content: u1.message.content } });
  f.append({ type: 'user', message: { content: u2.message.content } });
  f.append({ type: 'assistant', uuid: 'ambig-1', message: { content: [{ type: 'text', text: 'merged sensitive reply' }], stop_reason: 'end_turn' } });
  await until(() => events.filter(e => e.event === 'done').length === 2);
  assert.ok(events.some(e => e.data.kind === 'native_ambiguous' && e.data.messageId === 'web-msg'));
  assert.ok(events.some(e => e.data.kind === 'native_ambiguous' && e.data.messageId === 'feishu-msg'));
  assert.equal(events.some(e => e.event === 'text' && e.data.text.includes('merged sensitive reply')), false);
});

test('unsent outbox messages seamlessly fall back to background resume when native terminal exits before delivery', async t => {
  const f = await fixture(t, { ignore: true }), events = [];
  const forwarded = [];
  const fallbackSession = {
    routed: true,
    submit(id, input) { forwarded.push({ id, prompt: input.prompt }); },
    stop() {}, close() {}, respondPermission() {},
    get currentId() { return forwarded[0]?.id || ''; },
    get pendingCount() { return 0; },
    get busy() { return forwarded.length > 0; },
  };
  const session = f.native.open({
    record: f.row,
    sessionId: f.row.sessionId,
    emit: (event, data) => events.push({ event, data }),
    onIdle() {},
    onClosed() {},
    fallback: async () => fallbackSession,
  });
  t.after(() => session.close());

  // Remove the native registry file so poll() immediately detects the terminal exited before socket delivery.
  fs.rmSync(path.join(f.home, 'sessions', `${process.pid}.json`), { force: true });
  session.submit('unsent-msg-1', { prompt: 'must be delivered via fallback' });

  await until(() => forwarded.length === 1);
  assert.equal(forwarded[0].id, 'unsent-msg-1');
  assert.equal(forwarded[0].prompt, 'must be delivered via fallback');
  assert.equal(session.nativeAttached, false);
  assert.equal(events.some(e => e.event === 'error'), false);
  assert.ok(events.some(e => e.event === 'warning' && e.data.kind === 'native_handoff'));
});

test('run-store does not keep definitively notDelivered native errors stuck in detachedInputs', async t => {
  const { createRunStore } = require('../core/run-store');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agents-not-delivered-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = createRunStore({ dir });
  const sid = '33333333-3333-4333-8333-333333333333';
  const row = store.begin({ sessionId: sid, engine: 'claude', node: 'local', jobMeta: { nativeAttached: true } }, { messageId: 'msg-nd-1', prompt: 'hello' });
  const j = store.journal(row.id);
  j.append('input', { id: 'msg-nd-1', prompt: 'hello' });
  j.append('error', { messageId: 'msg-nd-1', error: '原终端会话已退出或切换', notDelivered: true });
  j.append('end', {});
  assert.deepEqual(store.detachedInputs(sid), []);
});


test('native Claude done carries the same per-response usage as the transcript',async t=>{
 const f=await fixture(t,{ignore:true}),events=[];
 const session=f.native.open({record:f.row,sessionId:f.row.sessionId,emit:(event,data)=>events.push({event,data}),onIdle(){},onClosed(){}});t.after(()=>session.close());
 session.submit('usage',{prompt:'question'});
 await until(()=>f.frames.some(x=>x.type==='user'));
 f.append({type:'user',message:{content:f.frames.find(x=>x.type==='user').message.content}});
 const msg={id:'native',model:'claude-sonnet-4-6',usage:{input_tokens:10,output_tokens:5}};
 f.append({type:'assistant',message:{...msg,content:[{type:'thinking'}]}});
 f.append({type:'assistant',message:{...msg,content:[{type:'text',text:'answer'}],stop_reason:'end_turn'}});
 await until(()=>events.some(x=>x.event==='done'));
 const usage=events.find(x=>x.event==='done').data.claudeUsage;
 assert.equal(usage?.input,10);assert.equal(usage.output,5);
});

test('native Claude retains consecutive prose blocks of one response without row UUIDs',async t=>{
  const f=await fixture(t,{ignore:true}), events=[];
  const session=f.native.open({record:f.row,sessionId:f.row.sessionId,emit:(event,data)=>events.push({event,data}),onIdle(){},onClosed(){}});
  t.after(()=>session.close());
  session.submit('turn',{prompt:'question'});
  await until(()=>f.frames.some(x=>x.type==='user'));
  f.append({type:'user',message:{content:f.frames.find(x=>x.type==='user').message.content}});
  const send=(apiBlockIndex,text,stop_reason)=>f.append({type:'assistant',apiBlockIndex,
    message:{id:'same',content:[{type:'text',text}],stop_reason}});
  send(0,'update');
  send(1,'ans');
  send(1,'answer','end_turn');
  await until(()=>events.some(x=>x.event==='done'));
  assert.deepEqual(events.filter(e=>e.event==='text').map(e=>[e.data.text,!!e.data.claudeMessageStart]),
    [['update',false],['ans',true],['wer',false]]);
});
