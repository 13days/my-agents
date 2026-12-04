// Agent Client Protocol (ACP) stdio JSON-RPC 2.0 server for my-agents.
// Allows editors and external agent hosts to drive my-agents sessions over stdio:
//   initialize, session/list, session/load, session/resume, session/fork,
//   session/prompt, session/set_mode, session/set_model, session/cancel
const crypto = require('node:crypto');
const readline = require('node:readline');
const { projectStandardEvent } = require('./standard-events');

const ACP_PROTOCOL_VERSION = '2026-01';
const VALID_MODES = new Set(['default', 'accept-edits', 'plan']);
const ERR_INVALID_REQUEST = -32600;
const ERR_METHOD_NOT_FOUND = -32601;
const ERR_INVALID_PARAMS = -32602;
const ERR_SESSION_NOT_FOUND = -32002;
const ERR_INTERNAL = -32603;

function createAcpServer({ backend, input = process.stdin, output = process.stdout, serverInfo = { name: 'my-agents', version: '0.19.2' } }) {
  const sessionState = new Map(); // sessionId -> { mode, model, activeJobId, engine, machineId }
  let initialized = false;

  function writeLine(msg) {
    if (!output.destroyed && !output.writableEnded) output.write(JSON.stringify(msg) + '\n');
  }
  function notify(method, params) {
    writeLine({ jsonrpc: '2.0', method, params });
  }
  function reply(id, result) {
    if (id !== undefined) writeLine({ jsonrpc: '2.0', id, result });
  }
  function fail(id, code, message, data) {
    if (id !== undefined) writeLine({ jsonrpc: '2.0', id, error: { code, message, ...(data !== undefined ? { data } : {}) } });
  }

  function ensureState(sessionId) {
    if (!sessionState.has(sessionId)) sessionState.set(sessionId, { mode: 'default', model: '', activeJobId: null });
    return sessionState.get(sessionId);
  }

  async function handleMessage(msg) {
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return fail(msg?.id, ERR_INVALID_REQUEST, 'Invalid JSON-RPC 2.0 request');
    }
    const { id, method, params = {} } = msg;
    try {
      if (method === 'initialize') {
        initialized = true;
        return reply(id, {
          protocolVersion: ACP_PROTOCOL_VERSION,
          serverInfo,
          capabilities: {
            sessions: { list: true, load: true, resume: true, fork: true },
            prompt: { midTurnSteer: true, blockingSubtasks: true },
            modes: [...VALID_MODES],
          },
        });
      }

      if (method === 'session/list') {
        const items = await backend.listSessions(params);
        return reply(id, { sessions: items });
      }

      if (method === 'session/load' || method === 'session/resume') {
        const sessionId = String(params.sessionId || '').trim();
        if (!sessionId) return fail(id, ERR_INVALID_PARAMS, 'sessionId is required');
        const session = await backend.getSession(sessionId);
        if (!session) return fail(id, ERR_SESSION_NOT_FOUND, `Session not found: ${sessionId}`);
        const st = ensureState(sessionId);
        if (session.model && !st.model) st.model = session.model;
        return reply(id, { sessionId, mode: st.mode, model: st.model || null, session });
      }

      if (method === 'session/fork') {
        const sessionId = String(params.sessionId || '').trim();
        if (!sessionId) return fail(id, ERR_INVALID_PARAMS, 'sessionId is required');
        const source = await backend.getSession(sessionId);
        if (!source) return fail(id, ERR_SESSION_NOT_FOUND, `Session not found: ${sessionId}`);
        const forked = await backend.forkSession(sessionId, params);
        const st = ensureState(forked.sessionId);
        st.mode = ensureState(sessionId).mode;
        st.model = ensureState(sessionId).model;
        return reply(id, { sessionId: forked.sessionId, forkedFrom: sessionId, mode: st.mode, model: st.model || null });
      }

      if (method === 'session/set_mode') {
        const sessionId = String(params.sessionId || '').trim();
        const mode = String(params.mode || '').trim();
        if (!sessionId || !VALID_MODES.has(mode)) return fail(id, ERR_INVALID_PARAMS, `mode must be one of: ${[...VALID_MODES].join(', ')}`);
        const exists = await backend.getSession(sessionId);
        if (!exists) return fail(id, ERR_SESSION_NOT_FOUND, `Session not found: ${sessionId}`);
        const st = ensureState(sessionId);
        st.mode = mode;
        notify('session/update', { sessionId, kind: 'mode_changed', mode });
        return reply(id, { sessionId, mode });
      }

      if (method === 'session/set_model') {
        const sessionId = String(params.sessionId || '').trim();
        const model = String(params.model || '').trim();
        if (!sessionId || !model) return fail(id, ERR_INVALID_PARAMS, 'sessionId and model are required');
        const exists = await backend.getSession(sessionId);
        if (!exists) return fail(id, ERR_SESSION_NOT_FOUND, `Session not found: ${sessionId}`);
        if (backend.validateModel && !await backend.validateModel(exists, model)) {
          return fail(id, ERR_INVALID_PARAMS, `Unknown or unsupported model: ${model}`);
        }
        const st = ensureState(sessionId);
        st.model = model;
        notify('session/update', { sessionId, kind: 'model_changed', model });
        return reply(id, { sessionId, model });
      }

      if (method === 'session/cancel') {
        const sessionId = String(params.sessionId || '').trim();
        if (!sessionId) return fail(id, ERR_INVALID_PARAMS, 'sessionId is required');
        const stopped = await backend.cancelSession(sessionId);
        return reply(id, { sessionId, cancelled: !!stopped });
      }

      if (method === 'session/prompt') {
        const prompt = typeof params.prompt === 'string'
          ? params.prompt
          : Array.isArray(params.content)
            ? params.content.map(c => c?.text || '').filter(Boolean).join('\n')
            : '';
        if (!prompt.trim()) return fail(id, ERR_INVALID_PARAMS, 'prompt is required');
        const requestedSessionId = params.sessionId ? String(params.sessionId).trim() : '';
        if (requestedSessionId) {
          const exists = await backend.getSession(requestedSessionId);
          if (!exists) return fail(id, ERR_SESSION_NOT_FOUND, `Session not found: ${requestedSessionId}`);
        }
        const st = requestedSessionId ? ensureState(requestedSessionId) : { mode: 'default', model: '' };
        const messageId = params.messageId || crypto.randomUUID();
        const result = await backend.prompt({
          sessionId: requestedSessionId || undefined,
          prompt,
          messageId,
          mode: st.mode,
          model: params.model || st.model || undefined,
          engine: params.engine,
          machineId: params.machineId,
          cwd: params.cwd,
          onEvent: (rawEvent, ctx) => {
            const projected = projectStandardEvent(rawEvent, ctx);
            if (projected) notify('session/update', { sessionId: ctx?.sessionId || requestedSessionId || null, update: projected });
          },
        });
        if (result?.sessionId) ensureState(result.sessionId);
        return reply(id, result);
      }

      return fail(id, ERR_METHOD_NOT_FOUND, `Method not found: ${method}`);
    } catch (error) {
      if (error.code === 'SESSION_NOT_FOUND' || error.status === 404) {
        return fail(id, ERR_SESSION_NOT_FOUND, error.message);
      }
      return fail(id, ERR_INTERNAL, error.message || 'Internal error');
    }
  }

  function start() {
    const rl = readline.createInterface({ input, crlfDelay: Infinity });
    rl.on('line', line => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let parsed;
      try { parsed = JSON.parse(trimmed); }
      catch { fail(null, -32700, 'Parse error'); return; }
      handleMessage(parsed);
    });
    return { close: () => rl.close(), get initialized() { return initialized; } };
  }

  return { start, handleMessage };
}

// Default HTTP backend connecting `my-agents acp` to a running local/remote panel.
function createHttpAcpBackend({ base, token }) {
  async function api(endpoint, method = 'GET', body) {
    const url = new URL('/api/' + endpoint, base);
    const res = await fetch(url, {
      method,
      headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(json.error || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return json;
  }
  return {
    async listSessions(params = {}) {
      const qs = new URLSearchParams({ cachedPeers: '1', limit: String(params.limit || 50) });
      if (params.q) qs.set('q', params.q);
      const data = await api('agent-sessions?' + qs.toString());
      return data.items || [];
    },
    async getSession(sessionId) {
      const data = await api('agent-sessions?cachedPeers=1&limit=200');
      return (data.items || []).find(s => s.id === sessionId) || null;
    },
    async forkSession(sessionId) {
      return { sessionId: crypto.randomUUID(), forkedFrom: sessionId };
    },
    async cancelSession(sessionId) {
      const res = await api(`chat/${encodeURIComponent(sessionId)}/stop`, 'POST', {});
      return !!res.stopped;
    },
    async prompt({ sessionId, prompt, messageId, model, engine, machineId, cwd, onEvent }) {
      const submitted = await api('agent-jobs', 'POST', { prompt, messageId, sessionId, model, engine, machineId, cwd });
      let cursor = 0;
      while (true) {
        const page = await api(`agent-jobs/${encodeURIComponent(submitted.jobId)}/events?after=${cursor}&limit=200`);
        for (const ev of page.items || []) onEvent?.(ev, { runId: submitted.jobId, sessionId: page.sessionId || sessionId, state: page.state });
        if (page.next > cursor) cursor = page.next;
        if (['completed', 'failed', 'cancelled', 'unknown'].includes(page.state) && !page.more) {
          const result = await api(`agent-jobs/${encodeURIComponent(submitted.jobId)}/result?messageId=${encodeURIComponent(messageId)}`);
          return {
            jobId: submitted.jobId,
            sessionId: result.sessionId || submitted.sessionId,
            status: result.status || 'UNKNOWN',
            response: result.text || '',
            artifacts: result.artifacts || [],
            ...(result.error ? { error: result.error } : {}),
          };
        }
        await new Promise(r => setTimeout(r, 400));
      }
    },
  };
}

module.exports = {
  ACP_PROTOCOL_VERSION,
  ERR_SESSION_NOT_FOUND,
  createAcpServer,
  createHttpAcpBackend,
};
