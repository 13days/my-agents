const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createChatJob } = require('../core/chat-job');

function subscriber() {
  const res = new EventEmitter(); res.frames = []; res.writeHead = () => {}; res.flushHeaders = () => {};
  res.write = frame => res.frames.push(frame); res.end = () => { res.writableEnded = true; res.emit('close'); };
  return res;
}

test('only a still-open turn can advertise an upstream wait to another panel', () => {
  const job = createChatJob({});
  const warn = (id, data) => job.publish('warning', { messageId: id, kind: 'upstream_retry', ...data });
  job.publish('input', { id: 'first' });
  warn('first', { warning: '模型上游连接失败或超时（HTTP 502）' });
  job.publish('input', { id: 'queued' });
  job.publish('tool_result', { messageId: 'queued', id: 'other-tool' });
  assert.deepEqual(job.upstreamWait('first'), { httpStatus: 502 });
  assert.equal(job.upstreamWait('queued'), undefined);
  for (const event of ['tool_result','reasoning','text']) {
    warn('first', { httpStatus: 503 });
    job.publish(event, { messageId: 'first', id: 'tool' });
    assert.equal(job.upstreamWait('first'), undefined);
  }
  warn('first', {});
  assert.deepEqual(job.upstreamWait('first'), {});
  job.publish('done', { messageId: 'first' });
  warn('first', { httpStatus: 502 });
  assert.equal(job.upstreamWait('first'), undefined);
  warn('queued', { httpStatus: 429 });
  job.publish('stopped', {});
  assert.equal(job.upstreamWait('queued'), undefined);
});

test('a task keeps progress after the browser disconnects and replays tool output and final text', () => {
  const job = createChatJob({ sessionId: 'test-session', cwd: '/tmp' });
  const first = subscriber(); job.subscribe(first);
  job.publish('input', { id: 'turn-1', prompt: 'List files' });
  job.publish('tool', { id: 'tool-1', messageId: 'turn-1', name: 'Bash' });
  first.end();
  job.publish('tool_result', { id: 'tool-1', messageId: 'turn-1', output: 'README.md' });
  job.publish('text', { messageId: 'turn-1', text: 'Files: ' });
  job.publish('text', { messageId: 'turn-1', text: 'README.md' });
  job.publish('done', { messageId: 'turn-1' });
  assert.equal(job.closed, false);
  const second = subscriber(); job.subscribe(second);
  assert.match(second.frames.join(''), /README.md/);
  assert.match(second.frames.join(''), /tool_result/);
  assert.equal(job.events.filter(event => event.event === 'text').length, 1);
  assert.equal(job.events.find(event => event.event === 'text').data.text, 'Files: README.md');
  job.close();
  const third = subscriber(); job.subscribe(third);
  assert.equal(third.writableEnded, true);
  assert.match(third.frames.join(''), /event: done/);
});

test('event cursors are scoped to a run and cannot skip the first events of its replacement',()=>{
 const {parseCursor}=require('../core/chat-job');assert.equal(parseCursor('old-job:500','new-job'),null);assert.equal(parseCursor('new-job:7','new-job'),7);assert.equal(parseCursor('7','new-job'),7);
 const job=createChatJob({jobId:'new-job'}),res=subscriber();job.publish('text',{text:'new answer'});job.subscribe(res);assert.match(res.frames.join(''),/id: new-job:1/);job.close();
});

test('Codex item boundaries survive both compact UI replay and exact cursor replay', async () => {
  const job = createChatJob({jobId:'job'});
  for (const data of [{text:'note',codexPhase:'commentary'},{text:'\n\nanswer',codexPhase:'final_answer'},{text:'\n\nlast'}]) {
    job.publish('text',{messageId:'turn',...data});
  }
  const replay = subscriber(); job.subscribe(replay);
  assert.equal((replay.frames.join('').match(/event: text/g)||[]).length,2);
  assert.equal(job.events[1].data.text,'\n\nanswer\n\nlast');
  assert.deepEqual((await job.page(0)).rows.map(row=>[row.data.codexPhase,row.data.text]),
    [['commentary','note'],['final_answer','\n\nanswer'],[undefined,'\n\nlast']]);
  job.close();
});

test('direct replay preserves individual cursors inside compacted text after a journal failure', async () => {
  let seq = 0;
  const job = createChatJob({}, {journal:{append(){ if (seq === 2) throw Error('disk full'); return ++seq; }}});
  for (const text of ['first','second','third','fourth']) job.publish('text',{text,messageId:'turn'});
  const {rows} = await job.page(1);
  assert.deepEqual(rows.map(row => [row.seq,row.data.text]), [[2,'second'],[3,undefined],[4,'third'],[5,'fourth']]);
  job.publish('text',{text:'fifth',messageId:'turn'});
  assert.equal(rows.at(-1).data.text,'fourth');
  assert.equal((await job.page(5)).rows[0].data.text,'fifth');
  job.close();
});

test('disk errors cannot throw through engine output or silently discard live results',()=>{
 const job=createChatJob({jobId:'disk-full'},{journal:{append(){throw Object.assign(new Error('disk full'),{code:'ENOSPC'})}}});
 const res=subscriber();job.subscribe(res);assert.doesNotThrow(()=>job.publish('text',{text:'real answer'}));job.publish('done',{});
 assert.equal(job.persistenceError,'ENOSPC');assert.match(res.frames.join(''),/real answer/);assert.match(res.frames.join(''),/storage_error/);job.close();
});

test('recovered jobs terminate the stream even if their journal or resumed cursor has no end frame', () => {
  const done = { event: 'done', seq: 1, data: { messageId: 'message-one' } };
  const job = createChatJob({ jobId: 'archived-job' }, { recovered: true, journal: { read: (after = 0) => after ? [] : [done] } });
  for (const cursor of [null, 1]) {
    const response = subscriber(); job.subscribe(response, cursor);
    assert.equal(response.writableEnded, true);
    assert.match(response.frames.at(-1), /event: end/);
  }
});

test('closing a job marks queued inputs that never started as not started, so they can be delivered again', () => {
  const job = createChatJob({ jobId: 'j' }), seen = [];
  job.listen((event, data) => { if (event === 'error') seen.push([data.messageId, !!data.notStarted]); });
  job.publish('input', { id: 'm1' }); job.publish('turn', { id: 'm1' });
  job.publish('input', { id: 'm2' }); job.publish('input', { id: 'm3' });
  job.close();
  assert.deepEqual(seen, [['m1', false], ['m2', true], ['m3', true]]);
});

test('queued prompts survive event eviction and leave the queue in execution order', () => {
  const job = createChatJob({}, { eventLimit:1 });
  for (const id of ['first','queued','steer']) {
    job.publish('input', {id, prompt:'repeat', images:[{data:'private bytes'}]});
  }
  job.publish('turn', {id:'first'});
  job.publish('done', {messageId:'first'});
  job.publish('turn', {id:'steer'});
  assert.deepEqual(job.queuedInputs(), [{id:'queued',prompt:'repeat',imageCount:1}]);
  job.publish('turn', {id:'queued'});
  assert.deepEqual(job.queuedInputs(), []);
  job.publish('input', {id:'cancelled', prompt:'cancel'});
  job.publish('stopped', {});
  assert.deepEqual(job.queuedInputs(), []);
});

test('duplicate terminal A never consumes queued B', () => {
  const job = createChatJob({});
  for (const id of ['a','b']) job.publish('input',{id});
  for (const event of ['error','done']) job.publish(event,{messageId:'a'});
  assert.deepEqual(job.openTurns(),['b']); assert.equal(job.queuedInputs()[0].id,'b');
});

test('SSE drains a stable replay before live output and closes once', async () => {
  const job = createChatJob({}), res = subscriber(), write = res.write;
  for (let i=0; i<280; i++) job.publish('status',{i});
  res.write = text => write(text) !== 1;
  job.subscribe(res); job.publish('status',{i:280}); job.close();
  assert.equal(res.frames.length,1); res.emit('drain');
  await require('node:events').once(res,'close');
  assert.deepEqual(res.frames.filter(x => x.includes('event: status')).map(x => JSON.parse(x.split('data: ')[1]).i),Array.from({length:281},(_,i)=>i));
  assert.equal(res.frames.filter(x=>x.includes('event: end')).length,1);
  assert.equal(res.listenerCount('drain'),0);
});

test('slow consumer queue is bounded and isolated', () => {
  const job = createChatJob({}), slow = subscriber(), fast = subscriber();
  slow.write = () => false; slow.destroy = () => { slow.destroyed = true; slow.emit('close'); };
  job.subscribe(slow); job.subscribe(fast);
  for (let i=0;i<17;i++) job.publish('tool_result',{output:'a'.repeat(65536)});
  job.close(); assert.ok(slow.destroyed); assert.equal(slow.listenerCount('drain'),0);
  assert.equal(fast.frames.filter(x=>x.includes('event: tool_result')).length,17); assert.ok(fast.writableEnded);
});

test('Claude message starts survive compact replay and are not copied to later deltas',async()=>{
  const job=createChatJob({jobId:'job'});
  for(const data of [{text:'checking'},{text:'answer',claudeMessageStart:true},{text:'\n\nnext'}])
    job.publish('text',{messageId:'turn',...data});
  assert.equal(job.events.length,2);
  assert.deepEqual((await job.page(0)).rows.map(r=>r.data.claudeMessageStart),[undefined,true,undefined]);
  job.close();
});
