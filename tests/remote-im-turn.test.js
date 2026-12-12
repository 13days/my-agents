const test = require('node:test');
const assert = require('node:assert/strict');
const { createWatchHost, createRemoteIMTurns } = require('../core/remote-im-turn');

test('IM follow-up for a session running on another panel is forwarded and its events mirrored', async () => {
  const listeners = new Set(); let closed = false; const sent = [];
  const host = createWatchHost({
    watch: (id, l) => { l('input', { id: 'old' }); listeners.add(l); return () => listeners.delete(l); },
    isClosed: () => closed,
  });
  const handlers = {
    mac: {
      'sessions.imLive': ({ sessionId }) => ({ busy: sessionId === 's1' }),
      'sessions.imSend': ({ input }) => { sent.push(input); return { sessionId: 's1', engine: 'claude', machineId: 'devbox' }; },
      'sessions.watchOpen': ({ sessionId }) => host.open(sessionId),
      'sessions.watchPoll': ({ id }) => host.poll(id),
      'sessions.watchClose': ({ id }) => host.close(id),
    },
    devbox: { 'sessions.imLive': () => ({ busy: false }) },
    offline: { 'sessions.imLive': () => { throw new Error('timeout'); } },
  };
  const call = async (peer, method, input) => handlers[peer][method](input);
  const turns = createRemoteIMTurns({ peers: () => ['offline', 'devbox', 'mac'], call, intervalMs: 5, log: { warn() {} } });

  assert.equal(await turns.submit({ sessionId: 'other', prompt: 'x' }), null);
  const result = await turns.submit({ sessionId: 's1', prompt: '现在呢', messageId: 'm2', context: 'ctx' });
  assert.deepEqual(result, { sessionId: 's1', engine: 'claude', machineId: 'devbox' });
  assert.equal(sent[0].prompt, '现在呢');
  assert.equal(turns.owner('s1'), 'mac');

  const got = [];
  turns.watch('s1', (event, data) => got.push([event, data.id || data.text]));
  await new Promise(r => setTimeout(r, 30));
  for (const l of listeners) { l('turn', { id: 'm2' }); l('text', { text: 'hi' }); }
  await new Promise(r => setTimeout(r, 30));
  closed = true;
  await new Promise(r => setTimeout(r, 30));
  assert.deepEqual(got, [['input', 'old'], ['turn', 'm2'], ['text', 'hi']]);
  assert.equal(host.size(), 0);
  assert.equal(turns.owner('s1'), null);
});

test('stopping a remote watch closes the subscription on the owning panel', async () => {
  const host = createWatchHost({ watch: () => () => {}, isClosed: () => false });
  const call = async (_, method, input) => ({ 'sessions.imLive': () => ({ busy: true }), 'sessions.imSend': () => ({ sessionId: 's' }), 'sessions.watchOpen': () => host.open(input.sessionId), 'sessions.watchPoll': () => host.poll(input.id), 'sessions.watchClose': () => host.close(input.id) })[method]();
  const turns = createRemoteIMTurns({ peers: () => ['mac'], call, intervalMs: 5 });
  await turns.submit({ sessionId: 's' });
  const stop = turns.watch('s', () => {});
  await new Promise(r => setTimeout(r, 20));
  assert.equal(host.size(), 1);
  stop();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(host.size(), 0);
});

test('the replicated ownership table routes a follow-up without probing every panel', async () => {
  const probed = [];
  const call = async (peer, method) => { if (method === 'sessions.imLive') { probed.push(peer); return { busy: false }; } return { sessionId: 's', machineId: 'devbox' }; };
  const turns = createRemoteIMTurns({ peers: () => ['a', 'b'], call, ownerOf: id => id === 's' ? 'b' : '' });
  assert.deepEqual(await turns.submit({ sessionId: 's' }), { sessionId: 's', machineId: 'devbox' });
  assert.equal(turns.owner('s'), 'b');
  assert.deepEqual(probed, []);
});

test('cross-panel stop forwards to the owning panel and watch fires onEnd when the run closes', async () => {
  let closed = false, stoppedByPeer = null;
  const host = createWatchHost({ watch: (_id, l) => { l('turn', { id: 'm1' }); return () => {}; }, isClosed: () => closed });
  const call = async (peer, method, input) => {
    if (method === 'sessions.imSend') return { sessionId: 's1', jobId: 'j1', machineId: 'devbox' };
    if (method === 'sessions.imStop') { stoppedByPeer = [peer, input.sessionId]; return { stopped: true }; }
    if (method === 'sessions.watchOpen') return host.open(input.sessionId);
    if (method === 'sessions.watchPoll') return host.poll(input.id);
    if (method === 'sessions.watchClose') return host.close(input.id);
    return { busy: false };
  };
  const turns = createRemoteIMTurns({ peers: () => ['devbox'], call, ownerOf: id => id === 's1' ? 'devbox' : '', intervalMs: 5 });
  await turns.submit({ sessionId: 's1', prompt: 'hi' });
  let ended = false;
  turns.watch('s1', () => {}, { onEnd: () => { ended = true; } });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(await turns.stop('s1', {}), true);
  assert.deepEqual(stoppedByPeer, ['devbox', 's1']);
  closed = true;
  await new Promise(r => setTimeout(r, 25));
  assert.equal(ended, true);
});
