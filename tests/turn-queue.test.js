const test = require('node:test');
const assert = require('node:assert/strict');
const { createTurnQueue } = require('../core/turn-queue');

function harness() {
  const started = [], interrupts = [];
  let idle = 0;
  const queue = createTurnQueue({ start: entry => started.push(entry.id), interrupt: entry => interrupts.push(entry.id), onIdle: () => idle++ });
  return { queue, started, interrupts, get idle() { return idle; } };
}
const tick = () => new Promise(resolve => queueMicrotask(resolve));

test('continuous inputs queue without starting overlapping turns', async () => {
  const h = harness();
  h.queue.submit('first', {});
  h.queue.submit('second', {});
  h.queue.submit('third', {});
  assert.deepEqual(h.started, ['first']);
  assert.equal(h.queue.finish().id, 'first'); await tick();
  assert.deepEqual(h.started, ['first', 'second']);
  h.queue.finish(); await tick();
  h.queue.finish(); await tick();
  assert.equal(h.idle, 1);
  h.queue.submit('fourth', {});
  assert.equal(h.queue.currentId, 'fourth');
});

test('steering interrupts once and runs before queued input', async () => {
  const h = harness();
  h.queue.submit('active', {});
  h.queue.submit('queued', {});
  h.queue.submit('steer-one', {}, true);
  h.queue.submit('steer-two', {}, true);
  assert.deepEqual(h.interrupts, ['active']);
  assert.equal(h.queue.interrupted, true);
  h.queue.finish(); await tick();
  assert.equal(h.queue.currentId, 'steer-one');
  h.queue.finish(); await tick();
  assert.equal(h.queue.currentId, 'steer-two');
  h.queue.finish(); await tick();
  assert.equal(h.queue.currentId, 'queued');
});

test('duplicates are idempotent, refused interrupts keep the turn, stop discards pending work', async () => {
  const h = harness();
  h.queue.submit('first', {});
  h.queue.submit('first', {});
  h.queue.submit('second', {}, true);
  h.queue.keep();
  assert.equal(h.queue.interrupted, false);
  h.queue.stop(); h.queue.finish(); await tick();
  assert.deepEqual(h.started, ['first']);
  assert.equal(h.idle, 0);
  assert.throws(() => h.queue.submit('new', {}));
});

test('engines that cannot interrupt keep the active turn running', () => {
  const interrupts = [];
  const queue = createTurnQueue({ start() {}, interrupt: entry => interrupts.push(entry.id), canInterrupt: () => false });
  queue.submit('a', {}); queue.submit('b', {}, true);
  assert.deepEqual(interrupts, []);
  assert.equal(queue.pendingCount, 1);
});

test('queued Codex input can interrupt only its expected turn, with original payload and remaining order', async()=>{
  const starts=[], stops=[];
  const q=createTurnQueue({start:e=>starts.push(e),interrupt:e=>stops.push(e.id)});
  const payload={prompt:'same',images:[{data:'kept'}]};
  q.submit('current',{});q.submit('normal',{});q.submit('pick',payload);q.submit('last',{});
  assert.equal(q.steerQueued('pick','obsolete'),false);
  assert.equal(q.steerQueued('missing','current'),false);
  assert.equal(q.steerQueued('pick','current'),true);
  assert.equal(q.steerQueued('pick','current'),false);
  assert.equal(q.steerQueued('last','current'),false);
  assert.deepEqual(stops,['current']);
  assert.equal(q.pendingCount,3);assert.equal(starts.length,1);
  assert.equal(q.finish().interrupted,true);await tick();
  assert.equal(starts[1].payload,payload);
  assert.equal(q.steerQueued('last','current'),false);
  q.finish();await tick();q.finish();await tick();q.finish();await tick();
  assert.deepEqual(starts.map(e=>e.id),['current','pick','normal','last']);
});
test('an unavailable or refused queued interrupt leaves the original order intact',async()=>{
  for(const allowed of [false,true]){
    const q=createTurnQueue({start(){},canInterrupt:()=>allowed,interrupt:()=>{assert.ok(allowed);return false;}});
    q.submit('current',{});q.submit('older',{});q.submit('newer',{});
    assert.equal(q.steerQueued('newer','current'),false);
    assert.equal(q.interrupted,false);
    q.finish();await tick();assert.equal(q.currentId,'older');
    q.stop();assert.equal(q.steerQueued('newer','older'),false);
  }
});
