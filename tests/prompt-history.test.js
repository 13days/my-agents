const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');

test('prompt index serves one session, completes a partial append and discards replaced or deleted history', t=>{
  const { createPromptHistory } = require('../core/prompt-history');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'prompt-index-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file = path.join(dir,'history.jsonl');
  const first = {sessionId:'a',display:'start'}, other = {sessionId:'b',display:'other'};
  fs.writeFileSync(file,JSON.stringify(first)+'\nbroken\n'+JSON.stringify(other)+'\n');
  const read=createPromptHistory(file);
  const before=read('a')[0];
  assert.deepEqual(read('a'),[first]);
  assert.deepEqual(read('missing'),[]);
  fs.appendFileSync(file,'{"sessionId":"a",');
  assert.equal(read().length,2);
  fs.appendFileSync(file,'"display":"next"}');
  assert.equal(read('a')[0],before);
  assert.equal(read('a')[1].display,'next');
  fs.renameSync(file,file+'.old');
  fs.writeFileSync(file,JSON.stringify(other));
  assert.deepEqual(read('a'),[]);
  assert.deepEqual(read(),[other]);
  fs.unlinkSync(file);
  assert.deepEqual(read(),[]);
});
