const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createClaudeMonitorIndex } = require('../core/claude-monitors');

test('native monitors require a successful receipt and retain distinct runs and their source through incremental updates', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agents-monitors-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'session.jsonl'), time = Date.parse('2026-01-01T12:00:00Z');
  const read = createClaudeMonitorIndex();
  const use = (id, name = 'Monitor', input = { description: 'CI 盯盘', command: 'private-script' }) =>
    ({ type: 'assistant', message: { content: [{ id, type: 'tool_use', name, input }] } });
  const receipt = (id, toolUseResult, error = false) => ({
    type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: error, content: 'private-output' }] }, toolUseResult,
  });
  const note = text => ({ type: 'user', origin: { kind: 'task-notification' }, message: { content: text } });
  const launch = taskId => ({ taskId, timeoutMs: 1000, persistent: false });
  function line(row) { return JSON.stringify({ sessionId: 'session', timestamp: new Date(time).toISOString(), ...row }); }
  const append = (...rows) => fs.appendFileSync(file, rows.map(line).join('\n')+'\n');

  append(use('start-a'), receipt('start-a', launch('a')), use('start-b'), receipt('start-b', launch('b')),
    use('bad'), receipt('bad', launch('failed-launch'), true), { ...use('fork'), sessionId: 'other' }, receipt('fork', launch('copied')),
    { ...use('side'), isSidechain: true }, receipt('side', launch('sidechain')), receipt('unknown', launch('unrelated')));
  let rows = read([file], time);
  assert.deepEqual(rows.map(r => [r.id,r.state,r.sessionId,r.expiresAt]), [['a','started','session',time+1000],['b','started','session',time+1000]]);
  assert.equal(JSON.stringify(rows).includes('private-'), false);
  append(note('<task-notification><task-id>a</task-id><summary>Monitor event</summary><event><status>completed</status></event></task-notification>'),
    { ...note('<task-notification><task-id>a</task-id><status>completed</status></task-notification>'), origin: null },
    use('stop-b', 'TaskStop', {task_id:'b'}), receipt('stop-b', { task_id: 'b' }, true));
  assert.ok(read([file], time).every(r => r.state === 'started'));
  assert.ok(read([file], time + 1001).every(r => r.state === 'deadline_passed'));
  const final = line(note('<task-notification><task-id>a</task-id><status>failed</status><summary>exit</summary></task-notification>'));
  fs.appendFileSync(file, final.slice(0,23));
  assert.equal(read([file], time)[0].state,'started');
  fs.appendFileSync(file,final.slice(23)+'\n');
  append(use('stop-b-2','TaskStop',{task_id:'b'}),receipt('stop-b-2',{task_id:'b'}),use('start-c'),receipt('start-c',launch('c')),
    note('<task-notification><task-id>c</task-id><status>completed</status></task-notification>'));
  rows = read([file], time+1001);
  assert.deepEqual(rows.map(r=>r.state), ['failed','stopped','completed']);
  fs.writeFileSync(file, line(use('new'))+'\n'+line(receipt('new',launch('new-task'))));
  assert.deepEqual(read([file], time).map(r=>r.id),['new-task']);
  assert.deepEqual(read([], time),[]);
});

test('chat monitor links use successful tool receipts, preserve stop state and prefer exact transcript times over bubble times', () => {
  const { chatMonitors } = require('../conversation-state');
  const start = (id, name = 'Monitor') => ({ name, state:'done', input:{description:'CI watch'}, output:'Monitor started (task '+id+', expires in 30m unless the source ends first)' });
  const stop = {name:'TaskStop',state:'done',input:{task_id:'old'},output:JSON.stringify({task_id:'old'})};
  const messages = [{role:'user',text:'Monitor started (task fake, expires in 30m)'}, {role:'assistant',timestamp:'2026-01-01T12:00:00Z', tools:[
    start('old'),stop,start('new'),{...start('error'),state:'error'},start('other','Bash')
  ]}];
  const receipts = chatMonitors([], {messages});
  assert.deepEqual(receipts.map(r=>[r.id,r.state,r.expiresAt]), [['new','recorded',undefined],['old','stopped',undefined]]);
  const structured = {id:'new',state:'completed',createdAt:10,updatedAt:20,expiresAt:1000};
  const confirmed = chatMonitors(receipts, {monitors:[structured]});
  const stale = chatMonitors(confirmed, {monitors:[{...structured,state:'started',updatedAt:10}]});
  assert.deepEqual(stale.find(r=>r.id==='new'), structured);
  assert.equal(chatMonitors(stale,{messages}).find(r=>r.id==='old').state,'stopped');
});
