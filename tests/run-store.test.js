const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createRunStore } = require('../core/run-store');
const { createChatJob } = require('../core/chat-job');
function fixture(t) { const dir=fs.mkdtempSync(path.join(os.tmpdir(),'run-journal-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir; }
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
