// Agent Client Protocol (ACP) stdio JSON-RPC 2.0 server for my-agents.
// Allows editors and external agent hosts to drive my-agents sessions over stdio:
//   initialize, session/list, session/load, session/resume, session/fork,
//   session/prompt, session/set_mode, session/set_model, session/cancel
const crypto = require('node:crypto');
const readline = require('node:readline');
const { projectStandardEvent } = require('./standard-events');

const { validId } = require('./session-links');
const { validModelId } = require('./model-id');
const ACP_PROTOCOL_VERSION = '2026-01';
const VALID_MODES = new Set(['default', 'accept-edits', 'plan']);
const ERR_INVALID_REQUEST = -32600;
const ERR_METHOD_NOT_FOUND = -32601;
const ERR_INVALID_PARAMS = -32602;
const ERR_SESSION_NOT_FOUND = -32002;
const ERR_INTERNAL = -32603;

function createAcpServer({ backend, input = process.stdin, output = process.stdout, serverInfo = { name: 'my-agents', version: require('../package.json').version } }) {
  const modes = new Set(backend.modes || VALID_MODES);
  const sessionState = new Map();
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
    if (!sessionState.has(sessionId)) sessionState.set(sessionId, { mode: 'default', model: '' });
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
            prompt: { midTurnSteer: !!backend.midTurnSteer, blockingSubtasks: true },
            modes: [...modes],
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
        if (!sessionId || !modes.has(mode)) return fail(id, ERR_INVALID_PARAMS, `mode must be one of: ${[...modes].join(', ')}`);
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
        const stopped = await backend.cancelSession(sessionId, params.jobId);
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
        if (params.mode !== undefined && !modes.has(params.mode)) return fail(id, ERR_INVALID_PARAMS, 'Unsupported mode');
        const session = requestedSessionId && await backend.getSession(requestedSessionId);
        if (requestedSessionId && !session) return fail(id, ERR_SESSION_NOT_FOUND, 'Session not found: ' + requestedSessionId);
        const st = requestedSessionId ? ensureState(requestedSessionId) : { mode: 'default', model: '' };
        const model = params.model ?? st.model;
        if (model && backend.validateModel && !await backend.validateModel(session || {engine:params.engine}, model)) {
          return fail(id, ERR_INVALID_PARAMS, 'Unsupported model ID');
        }
        const messageId = params.messageId || crypto.randomUUID();
        const result = await backend.prompt({
          sessionId: requestedSessionId || undefined,
          prompt,
          messageId,
          mode: params.mode ?? st.mode,
          model: model || undefined,
          workspaceId: params.workspaceId,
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
      return fail(id, error.status === 400 ? ERR_INVALID_PARAMS : ERR_INTERNAL, error.message || 'Internal error',
        error.status || error.receipt ? {status:error.status, ...error.receipt} : undefined);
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
  const active = new Map();
  const terminal = new Set(['completed', 'failed', 'cancelled', 'unknown']);
  async function api(endpoint, method = 'GET', body) {
    const url = new URL('/api/' + endpoint, base);
    const res = await fetch(url, {
      method, redirect:'error', signal:AbortSignal.timeout(45000),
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
    modes:['default'],
    validateModel: (session, model) => validModelId(session.engine, model),
    async listSessions(params = {}) {
      const qs = new URLSearchParams({ cachedPeers: '1', limit: String(params.limit || 50) });
      if (params.offset) qs.set('offset', String(params.offset));
      if (params.q) qs.set('q', params.q);
      const data = await api('agent-sessions?' + qs.toString());
      return data.items || [];
    },
    async getSession(sessionId) {
      const qs = new URLSearchParams({cachedPeers:'1', q:sessionId, limit:'200'});
      let offset = 0;
      for (;;) {
        qs.set('offset',String(offset));
        const { items, total } = await api('agent-sessions?' + qs);
        if (!Array.isArray(items)) throw Error('Invalid sessions response');
        const found = items.find(s => s.id === sessionId);
        if (found) return found;
        offset += items.length;
        if (!items.length || !Number.isSafeInteger(total) || offset >= total) return null;
      }
    },
    async forkSession(sessionId, {forkAt, title} = {}) {
      if (!Number.isSafeInteger(forkAt?.index) || forkAt.index < 0) {
        throw Object.assign(Error('forkAt.index must identify a completed reply'), {status:400});
      }
      const copy = await api(`sessions/${encodeURIComponent(sessionId)}/fork`, 'POST', {forkAt,title});
      if (copy?.native !== true || copy.forked !== true || copy.started !== false || copy.sourceId !== sessionId ||
          !validId(copy.sessionId) || copy.sessionId === sessionId) throw Error('Invalid native fork receipt');
      return copy;
    },
    async cancelSession(sessionId, expectedJobId) {
      const jobId = active.get(sessionId)?.jobId;
      if (!jobId || (expectedJobId !== undefined && expectedJobId !== jobId)) return false;
      const result = await api(`agent-jobs/${encodeURIComponent(jobId)}/stop`, 'POST', {});
      return result.jobId === jobId && result.stopped === true;
    },
    async prompt({ sessionId, prompt, messageId, model, mode = 'default', engine, machineId, workspaceId, cwd, onEvent }) {
      if (mode !== 'default') throw Object.assign(Error('Unsupported mode'), {status:400});
      // Reserve before the first await. A missing receipt never authorizes a session-wide stop.
      const ticket = {};
      let bound;
      function bind(id) {
        if (!id || bound === id) return;
        if (bound || active.has(id)) throw Object.assign(Error('Conflicting ACP session'), {status:409});
        bound = id;
        active.set(id, ticket);
      }
      bind(sessionId);
      try {
        const submitted = await api('agent-jobs', 'POST', { prompt, messageId, sessionId, model, engine, machineId, workspaceId, cwd });
        const {jobId} = submitted;
        if (typeof jobId !== 'string' || !jobId || submitted.messageId !== messageId) throw Error('Invalid job receipt');
        bind(submitted.sessionId);
        ticket.jobId = jobId;
        const path = 'agent-jobs/' + encodeURIComponent(jobId);
        let cursor = 0;
        for (;;) {
          const page = await api(`${path}/events?after=${cursor}&limit=200`);
          if (page.jobId !== jobId || page.messageId !== messageId || !Array.isArray(page.items) ||
              typeof page.more !== 'boolean' || (!terminal.has(page.state) && !['preparing','preparing_workspace','running'].includes(page.state))) {
            throw Error('Invalid job event page');
          }
          bind(page.sessionId);
          let last = cursor;
          for (const ev of page.items) {
            if (!Number.isSafeInteger(ev.seq) || ev.seq <= last) throw Error('Invalid event sequence');
            last = ev.seq;
          }
          if (last !== page.next || (page.more && last === cursor)) throw Error('Invalid event cursor');
          for (const ev of page.items) onEvent?.(ev, {runId:jobId, sessionId:bound, state:page.state});
          cursor = last;
          if (page.more) continue;
          if (terminal.has(page.state)) break;
          await new Promise(r => setTimeout(r, 400));
        }
        const result = await api(`${path}/result?messageId=${encodeURIComponent(messageId)}`);
        if (result.jobId !== jobId || result.messageId !== messageId) throw Error('Mismatched job result');
        bind(result.sessionId);
        return {
          jobId, messageId, sessionId:bound || null, status:result.status || 'UNKNOWN', turnStatus:result.turnStatus,
          response:result.text || '', artifacts:result.artifacts || [], finished:result.finished,
          delivery:result.delivery, truncated:result.truncated, error:result.error,
        };
      } catch (error) {
        error.receipt = {messageId, jobId:ticket.jobId, sessionId:bound};
        throw error;
      } finally {
        if (bound && active.get(bound) === ticket) active.delete(bound);
      }
    },
  };
}

module.exports = { ACP_PROTOCOL_VERSION, ERR_SESSION_NOT_FOUND, createAcpServer, createHttpAcpBackend };
