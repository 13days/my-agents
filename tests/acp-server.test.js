const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const { createAcpServer, ERR_SESSION_NOT_FOUND } = require('../core/acp-server');

test('ACP stdio JSON-RPC server handles initialize, session lifecycle, -32002 missing session, and prompt updates', async () => {
  const sessions = new Map([['sess-1', { id: 'sess-1', title: 'Demo', engine: 'claude', model: 'sonnet' }]]);
  const backend = {
    listSessions: async () => [...sessions.values()],
    getSession: async id => sessions.get(id) || null,
    forkSession: async id => {
      const next = { id: id + '-fork', title: 'Fork', engine: 'claude' };
      sessions.set(next.id, next);
      return { sessionId: next.id };
    },
    validateModel: async (_s, model) => model !== 'unknown-model',
    cancelSession: async () => true,
    prompt: async ({ sessionId, prompt, onEvent }) => {
      onEvent({ seq: 1, event: 'tool', data: { id: 't1', name: 'Read', input: {} } }, { runId: 'run-1', sessionId });
      onEvent({ seq: 2, event: 'done', data: { finalText: 'Reply to: ' + prompt } }, { runId: 'run-1', sessionId });
      return { jobId: 'run-1', sessionId, status: 'SUCCESS', response: 'Reply to: ' + prompt };
    },
  };

  const out = new PassThrough();
  const messages = [];
  out.on('data', chunk => {
    for (const line of chunk.toString('utf8').split('\n').filter(Boolean)) messages.push(JSON.parse(line));
  });
  const server = createAcpServer({ backend, output: out });

  await server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  assert.equal(messages.at(-1).result.serverInfo.name, 'my-agents');

  await server.handleMessage({ jsonrpc: '2.0', id: 2, method: 'session/load', params: { sessionId: 'missing' } });
  assert.equal(messages.at(-1).error.code, ERR_SESSION_NOT_FOUND);

  await server.handleMessage({ jsonrpc: '2.0', id: 3, method: 'session/set_mode', params: { sessionId: 'sess-1', mode: 'plan' } });
  assert.equal(messages.at(-1).result.mode, 'plan');

  await server.handleMessage({ jsonrpc: '2.0', id: 4, method: 'session/set_model', params: { sessionId: 'sess-1', model: 'unknown-model' } });
  assert.equal(messages.at(-1).error.code, -32602);

  await server.handleMessage({ jsonrpc: '2.0', id: 5, method: 'session/fork', params: { sessionId: 'sess-1' } });
  assert.equal(messages.at(-1).result.sessionId, 'sess-1-fork');

  await server.handleMessage({ jsonrpc: '2.0', id: 6, method: 'session/prompt', params: { sessionId: 'sess-1', prompt: 'hello acp' } });
  const promptReply = messages.find(m => m.id === 6);
  assert.equal(promptReply.result.status, 'SUCCESS');
  assert.equal(promptReply.result.response, 'Reply to: hello acp');
  assert.ok(messages.some(m => m.method === 'session/update' && m.params.update?.event === 'step_update'));
});
