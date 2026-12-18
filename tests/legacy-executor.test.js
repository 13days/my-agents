const test = require('node:test');
const assert = require('node:assert/strict');
const { createExecutionRuntime } = require('../node/execution-runtime');
const { serveNode } = require('../node/agent');

const conflict = { status:409, delivery:'not_sent' };
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture(t, options) {
  const runtime = createExecutionRuntime(options), opened = [], writes = [];
  t.after(() => runtime.shutdown());
  const engine = { id:'echo', open(callbacks) {
    const session = { callbacks, ready:Promise.resolve(callbacks.sessionId), busy:false, currentId:'', pendingCount:0,
      submit(id, input, steer, accept) { writes.push(id); accept?.(); },
      closes:0, close() { this.closes++; }, stops:0, stop() { this.stops++; },
      respondPermission() { writes.push('permission'); } };
    opened.push(session);
    return session;
  } };
  function connect(ownerId = 'old', beforeOpen) {
    const handlers = {}, notifications = [], disconnect = [];
    const peer = { handle(name, fn) { handlers[name] = fn; }, on() {}, onClose(fn) { disconnect.push(fn); },
      notify(method, data) { notifications.push({method, data}); },
      close() { this.closed = true; disconnect.forEach(fn => fn()); } };
    serveNode({ peer, ownerId, runtime, engines:[engine], host:{resolveDir:dir => dir}, beforeOpen });
    const call = async (method, input) => handlers['session.' + method]({engine:'echo', sessionId:'thread', sid:'sid', ...input});
    return { call, peer, notifications };
  }
  return { runtime, opened, writes, connect };
}
async function legacy(t, options) {
  const f = fixture(t, options), old = f.connect();
  await old.call('open');
  const session = f.opened[0];
  return { ...f, ...old, session, record:f.runtime.record('old', 'sid') };
}

test('legacy replacement waits for actual close; a competing open must not launch another writer', async t => {
  const { session, runtime, opened, connect } = await legacy(t);
  session.callbacks.onIdle();
  const next = connect('next').call('open', {sid:'next'});
  await tick();
  assert.equal(session.closes, 1);
  assert.equal(opened.length, 1);
  await assert.rejects(connect('third').call('open', {sid:'third'}), conflict);
  await assert.rejects(runtime.releaseIdle('thread'), conflict);
  session.callbacks.onClosed();
  await next;
  assert.equal(opened.length, 2);
  assert.equal(runtime.holder('thread'), 'next');
});

test('direct handover fences writes, waits for exit and preserves the original replay including closed, not stopped', async t => {
  const { runtime, session, call, peer, connect, writes } = await legacy(t);
  await runtime.releaseIdle('unrelated');
  await call('submit', {turnId:'first', accept:true});
  session.callbacks.emit('done', {messageId:'first'});
  session.callbacks.onIdle();
  peer.close();
  let passed = false;
  const handover = runtime.releaseIdle('thread').then(() => { passed = true; });
  await tick();
  assert.equal(session.closes, 1);
  assert.equal(passed, false);
  assert.equal(runtime.holder('thread'), 'old');
  assert.deepEqual(runtime.running({sessionIds:true}), ['thread']);
  const again = connect();
  await assert.rejects(runtime.releaseIdle('thread'), conflict);
  await assert.rejects(connect('other').call('open', {sid:'other'}), conflict);
  for (const method of ['open','find','submit','permission','effort']) await assert.rejects(again.call(method), conflict);
  await again.call('close');
  assert.equal(await again.call('stop'), false);
  assert.deepEqual([session.closes,session.stops], [1,0]);
  session.callbacks.onClosed();
  await handover;
  assert.equal(runtime.holder('thread'), undefined);
  assert.equal((await again.call('attach', {after:1})).closed, true);
  assert.deepEqual(again.notifications.map(e => e.method), ['session.accepted','session.event','session.idle','session.closed']);
  assert.equal(again.notifications.at(-1).data.stopped, undefined);
  await assert.rejects(again.call('open'), {status:409});
  assert.deepEqual(writes, ['first']);
});

test('old open reserves the session across asynchronous preparation and rejects concurrent reuse of the same sid', async t => {
  const { runtime, connect, opened } = fixture(t);
  let resume;
  const { call } = connect('old', () => new Promise(resolve => { resume = resolve; }));
  const opening = call('open');
  await tick();
  await assert.rejects(runtime.releaseIdle('thread'), conflict);
  await assert.rejects(call('open'), conflict);
  await runtime.releaseIdle('other');
  resume();
  await opening;
  await assert.rejects(runtime.releaseIdle('thread'), conflict, 'ready alone is not proof the first input has finished');
  assert.equal(opened.length, 1);
  assert.equal(opened[0].closes, 0);
});

test('sweep and both protocols reject native, busy, queued, unknown, stopping and not-yet-idle sessions', async t => {
  for (const patch of [{nativeAttached:true}, {busy:true}, {currentId:'running'}, {pendingCount:1},
    {busy:undefined}, {currentId:undefined}, {pendingCount:undefined}, {pendingCount:NaN}, {busy:0}, {close:null}, 'stop', 'accepted', 'unknown']) {
    const { session, runtime, call, record, connect } = await legacy(t);
    session.callbacks.onIdle();
    if (patch === 'stop') await call('stop');
    else if (patch === 'accepted') await call('submit', {turnId:'pending', accept:true});
    else if (patch === 'unknown') session.callbacks.emit('error', {delivery:'unknown'});
    else Object.assign(session, patch);
    record.updatedAt -= 600000;
    runtime.claim('old', 'unrelated', {sessionId:'another'}); // Also runs the periodic sweep code.
    assert.equal(runtime.holder('thread'), 'old', JSON.stringify(patch));
    await assert.rejects(runtime.releaseIdle('thread'), conflict);
    await assert.rejects(connect('other').call('open', {sid:'other'}), conflict);
    assert.equal(session.closes, 0);
  }
});

test('an idle callback cannot discard a missing receipt, including an accepted queued input', async t => {
  const { runtime, session, call, writes } = await legacy(t, {handoffTimeoutMs:20});
  for (const turnId of ['one','two']) await call('submit', {turnId, accept:true});
  session.callbacks.emit('done', {messageId:'one'});
  session.callbacks.onIdle();
  await assert.rejects(runtime.releaseIdle('thread'), conflict);
  assert.equal(session.closes, 0);
  session.callbacks.emit('done', {messageId:'two'});
  session.callbacks.onIdle();
  session.close = session.callbacks.onClosed;
  await runtime.releaseIdle('thread');
  assert.deepEqual(writes, ['one','two']);
});

test('a lost old connection while waiting for exit cannot launch its replacement', async t => {
  const { runtime, session, connect, opened } = await legacy(t);
  session.callbacks.onIdle();
  const next = connect('next');
  const opening = next.call('open', {sid:'next'});
  await tick();
  next.peer.close();
  session.callbacks.onClosed();
  await assert.rejects(opening, conflict);
  assert.equal(opened.length, 1);
  await runtime.releaseIdle('thread');
});

test('sweep cannot discard a closing holder or its terminal event before the controller can recover', async t => {
  const { runtime, session, record, call } = await legacy(t);
  session.callbacks.onIdle();
  record.updatedAt -= 600000;
  runtime.claim('old', 'another', {});
  runtime.claim('old', 'more', {});
  assert.equal(session.closes, 1);
  assert.equal(runtime.holder('thread'), 'old');
  await assert.rejects(call('submit'), conflict);
  session.callbacks.onClosed();
  assert.equal((await call('attach')).closed, true);
  await runtime.releaseIdle('thread');
});

test('an in-progress recovery cannot be preempted even when the adapter is idle', async t => {
  const { runtime, session, connect, record } = await legacy(t);
  session.callbacks.onIdle();
  const again = connect();
  let resume;
  again.peer.notify = () => new Promise(resolve => { resume = resolve; });
  const replay = again.call('attach', {after:record.seq - 1});
  await assert.rejects(runtime.releaseIdle('thread'), conflict);
  await assert.rejects(connect('other').call('open', {sid:'other'}), conflict);
  assert.equal(session.closes, 0);
  resume();
  assert.equal((await replay).closed, false);
});

test('timeout and close errors never imply exit, permit duplicate closes or retry an input', async t => {
  for (const fails of [false, true]) {
    const { runtime, session, call, record, writes } = await legacy(t, {handoffTimeoutMs:15});
    session.callbacks.onIdle();
    if (fails) session.close = function () { this.closes++; throw Error('uncertain close'); };
    await assert.rejects(runtime.releaseIdle('thread'), conflict);
    record.updatedAt -= 600000;
    runtime.claim('old', 'another', {});
    await assert.rejects(runtime.releaseIdle('thread'), conflict);
    await assert.rejects(call('submit'), conflict);
    assert.equal(runtime.holder('thread'), 'old');
    assert.equal(session.closes, 1);
    assert.deepEqual(writes, []);
    session.callbacks.onClosed();
    await runtime.releaseIdle('thread');
  }
});
