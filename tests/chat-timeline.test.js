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
