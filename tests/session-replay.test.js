const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { claudeReplay, codexReplay, replayInput } = require('../core/session-replay');
const { createCaptureStore } = require('../capture-store');

function fixture(t, rows) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agents-trace-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const fp = path.join(tmp, 'session.jsonl');
  fs.writeFileSync(fp, rows.map(row => JSON.stringify(row)).join('\n'));
  return { fp, store: createCaptureStore(path.join(tmp, 'captures.jsonl')) };
}
const text = text => ({ type: 'text', text });
const user = content => ({ type: 'user', message: { role: 'user', content } });
const reply = content => ({ type: 'assistant', message: { role: 'assistant', id: 'same-response', model: 'observed', content } });
const sr = s => '<system-reminder>' + s + '</system-reminder>';
const gateway = '[my-agents 飞书发送上下文，本轮有效]\n{"token":"routing-secret"}\n[/my-agents 飞书发送上下文]';

test('replay keeps mixed inputs, quote boundaries and incomplete gateway headers safe', () => {
  const example = ['```xml', sr('quoted'), '```'].join('\n');
  const input = replayInput([text(gateway), text(sr('first') + sr('second') + '\n' + example + '\nWhy?'), { type: 'image' }]);
  assert.deepEqual(input.contexts.map(c => [c.kind, c.text]), [['feishu', ''], ['sr', 'first'], ['sr', 'second']]);
  assert.equal(input.text, example + '\nWhy?'); assert.equal(input.images, 1);
  assert.equal(replayInput(gateway.split('[/')[0]).text, '');
});

test('Claude trace distinguishes SR, model output, calls, results and per-request capture provenance', t => {
  const call = id => ({ type: 'tool_use', id, name: 'Read', input: { path: id } });
  const { fp, store } = fixture(t, [
    user([text(gateway), text(sr('from file')), text('Question?')]),
    reply([call('one')]), reply([call('one')]), reply([call('two')]),
    user([{ type: 'tool_result', tool_use_id: 'two', content: 'error', is_error: true }]),
    user([{ type: 'tool_result', tool_use_id: 'one', content: 'ok\n' + sr('after read') }]),
    reply([text('answer')]), { ...user('internal'), isSidechain: true },
    { type: 'system', subtype: 'turn_duration', durationMs: 1200 },
  ]);
  store.append({ id: 1, respMsgId: 'same-response', path: '/v1/messages', model: 'requested', responseModel: 'observed',
    messages: [
      { role: 'user', parts: [{ kind: 'text', text: sr('older') }] }, { role: 'assistant', parts: [] },
      { role: 'user', parts: [{ kind: 'text', text: [sr('from file'), sr('only on wire')].join('\n') }] },
    ] });
  const trace = claudeReplay(fp, store, 'session');
  assert.equal(trace.captured, true); assert.equal(trace.totalRounds, 1); assert.equal(trace.systemPrompt, '');
  assert.equal(trace.turns[0].text, 'Question?'); assert.equal(trace.turns[0].rounds[0].model, 'observed');
  assert.deepEqual(trace.turns.flatMap(tr => tr.contexts || []).filter(c => c.kind === 'sr').map(c => [c.text, c.source]),
    [['from file', 'transcript'], ['only on wire', 'capture'], ['after read', 'transcript']]);
  assert.deepEqual(trace.turns.map(tr => tr.role), ['user', 'assistant', 'assistant', 'result', 'result', 'assistant', 'meta']);
  assert.deepEqual(trace.turns.flatMap(tr => tr.tools || []).map(tool => [tool.id, tool.model, tool.state, tool.result]),
    [['one', 'observed', 'done', 'ok'], ['two', 'observed', 'error', 'error']]);
  assert.equal(trace.turns.at(-2).text, 'answer');
  assert.ok(!JSON.stringify(trace).includes('routing-secret'));
});

test('Codex trace preserves native record order, declared instructions and source of tool models', t => {
  const id = 'session';
  const record = (type, payload) => ({ timestamp: '2026-04-01T12:00:00Z', type, payload });
  const item = p => record('response_item', p);
  const message = (role, value) => item({ type: 'message', role, content: [text(value)] });
  const { fp, store } = fixture(t, [
    record('session_meta', { cwd: '/project', base_instructions: { text: 'system role' } }),
    message('developer', 'runtime options'), record('turn_context', { model: 'configured' }),
    message('user', gateway + '\n' + sr('native reminder') + '\nQuestion?'),
    message('assistant', 'Checking'), item({ type: 'function_call', call_id: 'call_id', name: 'read', arguments: '{}' }),
    item({ type: 'function_call_output', call_id: 'call_id', output: 'ok' }), message('assistant', 'Answer'),
    record('event_msg', { type: 'task_complete', duration_ms: 2500 }),
  ]);
  const trace = codexReplay(fp, store, id);
  assert.equal(trace.systemPrompt, 'system role');
  assert.equal(trace.captured, false);
  assert.deepEqual(trace.turns.map(tr => tr.role), ['context', 'user', 'assistant', 'assistant', 'result', 'assistant', 'meta']);
  assert.deepEqual(trace.turns[1].contexts.map(c => c.kind), ['feishu', 'sr']);
  assert.equal(trace.turns[3].tools[0].modelSource, 'settings');
  assert.equal(trace.turns[4].toolId, 'call_id');
  assert.equal(trace.turns.at(-1).durationMs, 2500);
  assert.ok(!JSON.stringify(trace).includes('routing-secret'));
});

test('capture-only Codex SR uses exact tool IDs; an unmatched request stays at session level', t => {
  const id = 'example';
  const { fp, store } = fixture(t, [{ type: 'function_call', call_id: 'c1', name: 'read' }]);
  for (const [n, call] of [[1, 'c1'], [2, 'c2']]) store.append({ engine: 'codex', sessionId: id, path: '/v1/responses', status: 200,
    id: n, toolCallIds: [call], messages: [{ role: 'user', parts: [{ kind: 'text', text: sr('wire ' + n) }] }] });
  const trace = codexReplay(fp, store, id);
  assert.equal(trace.turns[0].contexts[0].text, 'wire 1');
  assert.equal(trace.turns[0].contexts[0].captureId, 1);
  assert.equal(trace.captures[1].contexts[0].text, 'wire 2');
});

test('Claude native request tail resolves wire-only SR without Inspector, including a retry and later tool feedback', t => {
  const blob = (hash, role, content) => ({ type: 'api-request-blob', hash, message: { role, content } });
  const request = (keep, tail) => ({ type: 'api-request', querySource: 'repl_main_thread', shapeHash: 'v1', keep, tail, params: { model: 'requested' } });
  const { fp, store } = fixture(t, [user('Question?'),
    { type: 'attachment', attachment: { type: 'prompt_snapshot', systemPrompt: ['CLI snapshot'] } },
    { type: 'api-request-shape', shapeHash: 'v1', shape: { system: [text('Wire system')], tools: [{ name: 'Read' }] } },
    blob('h1', 'user', [text(sr('skill one')), text('Question?')]), request(0, ['h1']), request(0, ['h1']),
    reply([text('checking')]), blob('h2', 'assistant', [text('checking')]),
    blob('h3', 'user', [{ type: 'tool_result', content: [text('ok'), text(sr('second reminder'))] }]),
    request(1, ['h2', 'h3']),
  ]);
  const trace = claudeReplay(fp, store, 's');
  assert.equal(trace.captured, false);
  assert.equal(trace.systemPrompt, 'Wire system'); assert.equal(trace.systemSource, 'native');
  assert.equal(trace.toolDefs[0].name, 'Read');
  assert.deepEqual(trace.turns.filter(tr => tr.role === 'request').map(tr => tr.contexts.map(c => [c.text, c.source])),
    [[['skill one', 'native']], [], [['second reminder', 'native']]]);
});

test('cross-node replay resolves exact response IDs and handles legacy indexes and offline machines', async () => {
  const { linkReplayCaptures } = require('../conversation-state');
  const replay = { id: 's', machineId: 'host', turns: [{ role: 'assistant', msgId: 'a' }] };
  const inventory = { machines: ['host','proxy','old','offline'].map(id => ({ id, label:id, online:id !== 'offline', operations:['requests'] })) };
  await linkReplayCaptures(replay, inventory, async id => ({items: {
    host: [{ key: '1', sessionId:'another' }],
    proxy: [{ key: '1', sessionId:'s', respMsgId:'a' }],
    old: [{ key:'1', sessionId:'s' }, { key:'2', sessionId:'another' }],
  }[id]}));
  assert.deepEqual(replay.captures.map(c => [c.id,c.machineId]), [['1','proxy'],['1','old']]);
  assert.deepEqual(replay.turns[0].relatedCaptures.map(c => c.machineId), ['proxy']);
  assert.deepEqual(replay.captureLookup.incomplete, ['offline']);
});

test('a copied Claude response never imports a capture explicitly owned by another session', t => {
  const { fp, store } = fixture(t, [user('question'), reply([text('answer')])]);
  store.append({id: 1, sessionId:'original', respMsgId:'same-response', system:'original system'});
  const trace = claudeReplay(fp, store, 'copy');
  assert.equal(trace.captured, false);
  assert.equal(trace.systemPrompt, '');
  assert.equal(trace.turns[0].rounds.length, 0);
});
