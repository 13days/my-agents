const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createSessionManager } = require('../core/session-manager');
const { createNativeHandoff, prepareHandoff, deliveredCheckpoint } = require('../core/session-handoff');
const { importClaudeTranscriptText } = require('../core/session-clone');
const { createConversations } = require('../core/conversations');

const sourceId = randomUUID();
const rawText = ['user','assistant'].map(role => JSON.stringify({ type:role, sessionId:sourceId, cwd:'/old',
  message:{ role, content:'past', ...(role === 'assistant' && { stop_reason:'end_turn' }) } })).join('\n');
const input = { sessionId:sourceId, switchMachine:true, prompt:'only new request' };
function setup(t, { messages = [], fail = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'handoff-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  const calls = [], submissions = [], opens = [];
  const nativeHandoff = createNativeHandoff({ selfId:() => 'target', trusted:id => id === 'source',
    call(id, method, args) {
      calls.push({ id, method, args });
      return { rawText };
    },
    importLocal(payload) {
      const copy = importClaudeTranscriptText({ ...payload, projectsDir:dir, targetCwd:payload.cwd });
      calls.push(copy);
      return { ...copy, machineId:'target' };
    },
  });
  const engine = { capabilities:{ sessionId:'assigned' }, meta:{ label:'test' }, owns:id => id === calls[1]?.sessionId,
    open(options) {
      opens.push(options);
      return { ready:Promise.resolve(options.sessionId), stop() { options.onClosed(); },
        submit(id, turn) { submissions.push(turn); if (fail) throw Error('ambiguous'); } };
    },
  };
  const manager = createSessionManager({
    registry:{ adapter:() => engine, node:() => ({ host:{ id:'local', resolveDir:cwd => cwd } }) },
    resolveLocation:() => ({ machineId:'target', node:'local', cwd:'/new', handoff:{ reason:'manual', from:'source', to:'target' } }),
    history:{ ownerOf:() => ({ engine:'claude', machineId:'source' }), messages:() => ({ messages }), touch() {} },
  });
  t.after(() => manager.shutdown());
  return { manager, calls, opens, submissions, nativeHandoff };
}

test('explicit trusted transfer imports a fresh Claude file, resumes once, never submits old text', async t => {
  const { manager, calls, opens, submissions, nativeHandoff } = setup(t);
  const result = await manager.start(input, { nativeHandoff });
  assert.deepEqual(calls[0], { id:'source', method:'sessions.exportClaudeRaw', args:{ sourceId } });
  assert.equal(result.run.job.meta.handoff.context, 'native');
  assert.notEqual(result.sessionId, sourceId);
  assert.equal(result.sessionId, calls[1].sessionId);
  assert.equal(opens[0].resume, true);
  assert.equal(submissions.length, 1);
  assert.equal(submissions[0].prompt, input.prompt);
  assert.doesNotMatch(submissions[0].context, /past/);
  const first = JSON.parse(fs.readFileSync(calls[1].path,'utf8').split('\n')[0]);
  assert.equal(first.cwd, '/new');
  assert.equal(first.sessionId, result.sessionId);
  assert.equal(JSON.parse(rawText.split('\n')[0]).sessionId, sourceId);
});

test('authorization is awaited before export; request fields cannot inject a native capability', async t => {
  const { manager, calls, nativeHandoff, opens } = setup(t);
  await assert.rejects(manager.start(input, { nativeHandoff, authorizeLocation:async () => { throw Error('denied'); } }), /denied/);
  assert.equal(opens.length, 0);
  const result = await manager.start({ ...input, nativeHandoff });
  assert.equal(result.run.job.meta.handoff.fallbackReason, 'unavailable');
  assert.equal(calls.length, 0);
});

test('failed submission is never retried as a fresh session', async t => {
  const { manager, opens, submissions, nativeHandoff } = setup(t, { fail:true });
  await assert.rejects(manager.start(input, { nativeHandoff }), /ambiguous/);
  assert.equal(opens.length, 1);
  assert.equal(submissions.length, 1);
});

test('rejects untrusted target before export, and malformed, mixed or unfinished transcript before import', async () => {
  let raw, exports = 0, imports = 0;
  const clone = createNativeHandoff({ selfId:() => 'source', trusted:id => id === 'target',
    exportLocal() { exports++; return { rawText:raw }; }, call() { imports++; } });
  const args = { from:'source', to:'target', cwd:'/new', sourceId, signal:new AbortController().signal };
  assert.equal((await clone({ ...args, to:'other' })).reason, 'untrusted');
  assert.equal(exports, 0);
  for (raw of [rawText + '\n{', rawText.replace(sourceId, randomUUID()), rawText.replace('end_turn', 'tool_use'), rawText.split('\n')[0]]) {
    assert.equal((await clone(args)).reason, 'incomplete');
  }
  assert.equal(imports, 0);
});

test('checkpoint preserves recent tail, channel context and tool states, not pending inputs or raw tool data', async () => {
  const handoff = { reason:'manual' };
  const messages = Array.from({ length:20 }, () => ({ role:'assistant', text:'x'.repeat(9000) }));
  messages.push({ role:'user', id:'lost', text:'do not send' }, { role:'user', interrupted:true, text:'do not send' },
    { role:'assistant', text:'start' + 'y'.repeat(9000) + 'end', tools:[{ name:'Read', state:'error', input:'secret', output:'secret' }] });
  const original = structuredClone(messages);
  let attempts = 0;
  const channel = 'c'.repeat(16000);
  const { context } = await prepareHandoff({ handoff, history:{ messages }, detached:[{ id:'lost' }], context:channel, clone:() => attempts++ });
  assert.equal(attempts, 0);
  assert.equal(handoff.omittedInputs, 2);
  assert.equal(handoff.truncated, true);
  assert.equal(handoff.context, 'checkpoint');
  assert.ok(context.length <= 48000 && context.endsWith(channel));
  assert.match(context, /Read: error.*start.*end/);
  assert.doesNotMatch(context, /secret|do not send/);
  assert.deepEqual(messages, original);
});

test('portable checkpoint distinguishes acceptance from delivery and replicates bounded tool evidence only', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'checkpoint-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  const store = createConversations({ dir });
  store.put(sourceId, {});
  const record = (event, data) => store.record(sourceId, event, data);
  record('input', { id:'one', prompt:'confirmed' });
  record('turn', { id:'one' });
  record('input', { id:'two', prompt:'unconfirmed' });
  record('tool', { messageId:'one', id:'call', name:'Read', input:'secret' });
  record('tool_result', { id:'call', isError:true, output:'secret' });
  record('error', { messageId:'two', notDelivered:true });
  const history = { ...createConversations({ dir }).get(sourceId), checkpoint:true };
  assert.doesNotMatch(JSON.stringify(history), /secret/);
  const { context } = await prepareHandoff({ handoff:{ reason:'offline' }, history, context:'' });
  assert.match(context, /confirmed/);
  assert.match(context, /Read: error/);
  assert.doesNotMatch(context, /unconfirmed/);
  assert.equal(deliveredCheckpoint(history.messages).length, 2);
});
