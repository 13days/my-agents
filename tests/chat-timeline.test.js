const test = require('node:test');
const assert = require('node:assert/strict');
const { ChatTimeline:{ parents, validPage } } = require('../chat-timeline');
const { allowed, match, validateInput } = require('../remote/catalog');

test('only the direct parent path is visible, including missing and cyclic directory entries', () => {
  const rows = [['b','a'],['d','b'],['c','b'],['a','d']].map(([key,previousSessionId]) => ({key,previousSessionId}));
  assert.deepEqual(parents('d',rows).map(x=>x.key), ['b','a']);
  assert.deepEqual(parents('c',rows.slice(0,3)).map(x=>x.key), ['b','a']);
});
test('reject a different stage or a non advancing page', () => {
  const page = {id:'b',messages:[{}],historyBefore:2};
  assert.ok(validPage(page,'b',3));
  assert.ok(!validPage(page,'d',3));
  assert.ok(!validPage(page,'b',2));
});
test('fork is only available to owners with transcript access', () => {
  const op = match('POST','sessions/example/fork');
  assert.ok(allowed(op,'owner'));
  for (const role of ['manage','project','read']) assert.ok(!allowed(op,role));
  assert.ok(!allowed(op,'owner',{canReadTranscript:false}));
  assert.ok(!validateInput(op,{forkAt:{index:-1}}).valid);
  assert.ok(validateInput(op,{forkAt:{index:0}}).valid);
});

test('history refresh keeps immutable rows and repaints from first changed or live message', () => {
  const {prefix} = require('../chat-timeline').ChatTimeline;
  const previous = [{text:'a'},{text:'b'},{text:'c'}];
  const transcript = { querySelectorAll:()=>[{historyRecord:previous[0]}, {historyRecord:previous[1]}, {}] };
  const next = previous.map(x=>({...x}));
  assert.equal(prefix(transcript,previous,next),2);
  assert.equal(next[0],previous[0]);
  next[1] = {text:'changed'};
  assert.equal(prefix(transcript,previous,next),1);
});
test('stage search pages backwards and keeps source IDs separate', async t => {
  globalThis.ChatTimeline = require('../chat-timeline').ChatTimeline;
  t.after(()=>delete globalThis.ChatTimeline);
  const {scanStages} = require('../chat-actions');
  const hits = [];
  await scanStages([{key:'one'},{key:'two'}], 'needle', async(id,before)=>({
    id, historyBefore: before == null ? 1 : 0, messages:[{role:'user',text:'needle'}]
  }), batch=>hits.push(...batch), ()=>true);
  assert.deepEqual(hits.map(hit=>[hit.stage.key,hit.index]),[['one',1],['one',0],['two',1],['two',0]]);
});

test('search stops if paginated history switches to a checkpoint with different message offsets', async t => {
  globalThis.ChatTimeline = require('../chat-timeline').ChatTimeline;
  t.after(()=>delete globalThis.ChatTimeline);
  const {scanStages} = require('../chat-actions');
  const hits = [];
  await assert.rejects(scanStages([{key:'prior'}], 'keyword', async (id,before) => ({
    id, checkpoint:before != null, historyBefore:before == null ? 1 : 0, messages:[{role:'user',text:'keyword'}],
  }), batch=>hits.push(...batch), ()=>true), /stage/);
  assert.deepEqual(hits.map(hit=>hit.index),[1]);
});
