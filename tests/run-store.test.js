const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createRunStore } = require('../core/run-store');
const { createChatJob } = require('../core/chat-job');
function fixture(t) { const dir=fs.mkdtempSync(path.join(os.tmpdir(),'run-journal-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir; }
test('a scheduled result cannot acknowledge an accepted foreground input in memory or after a restart', t => {
 const dir=fixture(t), store=createRunStore({dir});
 const row=store.begin({conversationId:'cron-case'},{messageId:'real-input',prompt:'next'});
 store.update(row.id,{sessionId:'native-thread'});
 const job=createChatJob({sessionId:'native-thread'},{journal:store.journal(row.id)});
 job.publish('input',{id:'real-input',prompt:'next'});
 job.publish('error',{autonomous:true,error:'wake failed'});
 job.publish('done',{autonomous:true,scheduled:true,finalText:'earlier report'});
 assert.deepEqual(job.openTurns(),['real-input']);
 assert.equal(store.byId(row.id).state,'running');
 const fresh=createRunStore({dir});fresh.recover();
 assert.equal(fresh.byId(row.id).state,'unknown');
});

test('task journal restores complete output and replays only events after the acknowledged sequence', t => {
 const dir=fixture(t),store=createRunStore({dir}),row=store.begin({conversationId:'conversation-one'},{messageId:'message-one',prompt:'hello'});
 store.update(row.id,{sessionId:'native-thread'});const job=createChatJob({sessionId:'native-thread'},{journal:store.journal(row.id)});
 job.publish('input',{id:'message-one',prompt:'hello'});job.publish('text',{messageId:'message-one',text:'first '});job.publish('text',{messageId:'message-one',text:'second'});job.publish('done',{messageId:'message-one'});
 const restored=createRunStore({dir});restored.recover();assert.equal(restored.find('native-thread').state,'completed');
 assert.deepEqual(restored.journal(row.id).read(2).map(r=>r.event),['text','done']);assert.throws(()=>restored.begin({}, {messageId:'message-one'}),/已经接收/);
 const snapshot=createChatJob({sessionId:'native-thread'},{journal:restored.journal(row.id),recovered:true});assert.equal(snapshot.closed,true);assert.equal(snapshot.events.find(e=>e.event==='text').data.text,'first second');
});
test('an interrupted task recovers as unknown and is never replayed automatically',t=>{
 const dir=fixture(t),store=createRunStore({dir}),row=store.begin({conversationId:'conversation-one'},{messageId:'message-one',prompt:'change files'});
 store.journal(row.id).append('input',{id:'follow-up-message',prompt:'continue'});
 const restored=createRunStore({dir});restored.recover();assert.equal(restored.find(row.id).state,'unknown');assert.equal(restored.hasMessage('follow-up-message'),true);
 assert.equal(restored.journal(row.id).read().at(-1).event,'end');assert.throws(()=>restored.begin({}, {messageId:'follow-up-message'}),/已经接收/);
});
test('one corrupt task does not prevent the proxy and control service from starting',t=>{
 const dir=fixture(t),record=path.join(dir,'runs','broken-task');fs.mkdirSync(record,{recursive:true});fs.writeFileSync(path.join(record,'meta.json'),'{broken');
 const store=createRunStore({dir});assert.equal(store.status().unreadable.length,1);assert.ok(fs.existsSync(path.join(record,'meta.json')));assert.equal(store.begin({}, {messageId:'new-message'}).state,'preparing');
});

test('detached terminal attachments retain outstanding inputs without requeueing acknowledged turns', t => {
  const dir = fixture(t), store = createRunStore({ dir });
  const row = store.begin({}, { messageId: 'accepted-id' });
  store.update(row.id, { sessionId: 'native-thread', jobMeta: { nativeAttached: true } });
  const journal = store.journal(row.id);
  journal.append('input', { id: 'accepted-id', prompt: 'same' });
  journal.append('turn', { id: 'accepted-id' });
  journal.append('input', { id: 'waiting-id', prompt: 'same', images: [{}] });
  journal.append('stopped', {}); journal.append('end', {});
  const restored = createRunStore({ dir });
  assert.deepEqual(restored.detachedInputs('native-thread'), [{ id: 'waiting-id', prompt: 'same', imageCount: 1 }]);
  assert.deepEqual(restored.detachedInputs('another-thread'), []);
  restored.dismissDetachedInputs('another-thread', ['waiting-id']);
  assert.equal(restored.detachedInputs('native-thread').length, 1);
  assert.deepEqual(restored.dismissDetachedInputs('native-thread', ['waiting-id']), []);
  assert.deepEqual(createRunStore({ dir }).detachedInputs('native-thread'), []);
  assert.ok(restored.hasMessage('waiting-id'));
  assert.ok(restored.journal(row.id).read().some(entry => entry.event === 'input' && entry.data.id === 'waiting-id'));
});


test('unknown follow-up is reserved across restart without claiming acceptance', t => {
  const dir = fixture(t), store = createRunStore({dir});
  const row = store.begin({}, {messageId:'initial-message', prompt:'original'});
  const journal = store.journal(row.id);
  const job = createChatJob({jobId:row.id}, {journal});
  job.publish('input', {id:'initial-message', prompt:'original'});
  job.publish('error', {messageId:'lost-reply', delivery:'unknown', error:'disconnected'});
  assert.deepEqual(job.openTurns(), ['initial-message']);
  job.publish('end', {});
  const restored = createRunStore({dir});
  assert.equal(restored.byId(row.id).state, 'unknown');
  assert.equal(restored.byId(row.id).delivery, 'unknown');
  assert.equal(restored.acceptedByJob(row.id, 'lost-reply'), false);
  assert.throws(() => restored.begin({}, {messageId:'lost-reply'}), {status:409});
});

test('only the last open turn settles a multi-input job, even after reopening a partial page', t => {
  const dir = fixture(t), store = createRunStore({ dir });
  const parent = store.begin({}, { messageId: 'parent' });
  const { id } = store.begin({ parentRunId: parent.id }, { messageId: 'first' });
  const j = store.journal(id);
  j.append('input', { id: 'first' }); j.append('turn', { id: 'first' });
  j.append('input', { id: 'second' }); j.append('input', { id: 'third' });
  j.append('error', { messageId: 'lost', delivery: 'unknown' });
  j.append('done', { messageId: 'first', continued: true });
  assert.equal(store.byId(id).state, 'running');
  assert.ok(store.hasBlockingChildren(parent.id));
  assert.equal(store.prune({ maxRuns: 0 }).removed, 0);
  const restored = createRunStore({ dir }), replay = restored.journal(id);
  assert.deepEqual(replay.read(0, 1).map(r => r.seq), [1]);
  assert.equal(replay.append('error', { messageId: 'second', error: 'rejected' }), 7);
  replay.append('done', { messageId: 'second', isError: true });
  assert.equal(restored.byId(id).state, 'running');
  replay.append('done', { messageId: 'third' });
  assert.equal(restored.byId(id).state, 'completed');
  assert.equal(restored.hasBlockingChildren(parent.id), false);
  assert.equal(restored.byId(id).delivery, 'unknown');
  replay.append('turn', { id: 'lost' });
  assert.equal(restored.byId(id).state, 'running');
  assert.equal(restored.byId(id).delivery, undefined);
  replay.append('done', { terminalInterrupted: true });
  assert.equal(restored.byId(id).state, 'cancelled');
  assert.ok(createRunStore({ dir }).acceptedByJob(id, 'lost'));
});

test('restart before the last queued turn finishes leaves an unknown job, not a success', t => {
  const dir = fixture(t), store = createRunStore({ dir });
  const { id } = store.begin({}, { messageId: 'first' }), journal = store.journal(id);
  journal.append('input', { id: 'first' }); journal.append('input', { id: 'follow' });
  journal.append('done', { messageId: 'first' });
  const restored = createRunStore({ dir }); restored.recover();
  assert.equal(restored.byId(id).state, 'unknown');
  assert.equal(restored.journal(id).read(3).at(-1).event, 'end');
});

test('indexed pages preserve UTF-8, gaps, corrupt lines, missing newline and the next sequence', t => {
  const dir = fixture(t), store = createRunStore({ dir });
  const { id } = store.begin({}, { messageId: 'message-one' });
  const file = path.join(dir, 'runs', id, 'events.jsonl');
  const rows = Array.from({ length: 400 }, (_, i) => ({ seq: 2*i+1, event: 'text', data: { text: '消息𠜎'.repeat(i === 130 ? 120000 : 27) } }));
  const lines = rows.map(r => JSON.stringify(r)); lines.splice(129, 0, '', '{broken');
  fs.writeFileSync(file, lines.join('\r\n'));
  const journal = store.journal(id), actual = [];
  while (true) {
    const page = journal.read(actual.at(-1)?.seq || 0, 40);
    if (!page.length) break;
    assert.ok(page.length <= 40);
    actual.push(...page);
  }
  assert.deepEqual(actual, rows);
  assert.deepEqual(journal.read(259), rows.slice(130));
  assert.equal(journal.append('done', {}), 800);
  fs.appendFileSync(file, '{"seq":801,');
  assert.deepEqual(journal.read(800), []);
  assert.equal(journal.append('end', {}), 801);
  assert.deepEqual(createRunStore({ dir }).journal(id).read(799).map(r => r.event), ['done','end']);
});

test('incremental tail reads and empty polls do not rescan the file after cold indexing or append', t => {
  const dir = fixture(t), store = createRunStore({ dir });
  const { id } = store.begin({}, { messageId: 'message-one' });
  const file = path.join(dir, 'runs', id, 'events.jsonl');
  const row = seq => JSON.stringify({ seq, event:'text', data:{ text:'x'.repeat(1000) } }) + '\n';
  fs.writeFileSync(file, Array.from({ length: 2000 }, (_, i) => row(i+1)).join(''));
  const journal = store.journal(id);
  assert.equal(journal.read(1990).length, 10);
  const read = fs.readSync, whole = fs.readFileSync;
  let bytes = 0;
  t.mock.method(fs, 'readSync', (...args) => { const n = read(...args); bytes += n; return n; });
  t.mock.method(fs, 'readFileSync', (target, ...args) => { assert.notEqual(target, file); return whole(target, ...args); });
  for (let i = 0; i < 10; i++) assert.equal(journal.read(1999)[0].seq, 2000);
  assert.ok(bytes < 1024 * 1024, `read ${bytes} bytes`);
  bytes = 0;
  assert.deepEqual(journal.read(2000), []);
  assert.equal(bytes, 0);
  fs.appendFileSync(file, row(2001));
  assert.equal(journal.read(2000)[0].seq, 2001);
  assert.equal(journal.append('text', { text:'new' }), 2002);
  assert.equal(journal.read(2001)[0].data.text, 'new');
  fs.writeFileSync(file, row(1));
  assert.deepEqual(journal.read(1999), []);
  assert.equal(journal.read()[0].seq, 1);
});

test('empty lookup never matches a failed preparation, and an exact session beats an unrelated logical alias',t=>{
  const dir=fixture(t);
  let tick=0;
  const store=createRunStore({dir,now:()=>++tick});
  const original=store.begin({requestedId:'old-session',conversationId:'old-session'},{messageId:'old-message'});
  store.update(original.id,{state:'failed'});
  for(const key of [undefined,null,'','  ']) assert.equal(store.find(key)?.id,undefined);
  const unrelated=store.begin({requestedId:'',conversationId:'old-session'},{messageId:'new-message'});
  store.update(unrelated.id,{state:'completed',sessionId:'new-session'});
  const restored=createRunStore({dir});
  assert.equal(restored.find('old-session').id,original.id);
  assert.equal(restored.find('new-session').id,unrelated.id);
  assert.equal(restored.find(unrelated.id).id,unrelated.id);
  const next=restored.begin({requestedId:'new-session',conversationId:'old-session'},{messageId:'next-message'});
  restored.update(next.id,{sessionId:'new-session',state:'completed'});
  assert.equal(restored.find('old-session').id,original.id);
});
