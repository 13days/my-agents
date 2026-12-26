const fs = require('fs'), path = require('path');
const { turnOutcome } = require('../conversation-state');
const { atomicWriteJson } = require('./safe-fs');
const { isDeepStrictEqual } = require('node:util');
// Bounded, portable checkpoints. Native CLI files and worktrees stay on their machines.
function createConversations({ dir, publish = () => {} }) {
  const file = path.join(dir, 'panel-conversations.json');
  let timer;
  let cached = {}, revision = '';
  const pending = new Map();
  function snapshot() {
    try {
      const st = fs.statSync(file), next = `${st.ino}:${st.mtimeMs}:${st.size}`;
      if (next !== revision) {
        cached = JSON.parse(fs.readFileSync(file, 'utf8'));
        revision = next;
      }
      return cached;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      revision = '';
      return {};
    }
  }
  const read = () => ({...snapshot()});
  const get = id => pending.get(id) || snapshot()[id];
  function merge(record) {
    if (!record || typeof record.id !== 'string' || !/^[\w-]{8,100}$/.test(record.id)) throw Error('会话检查点无效');
    const all = snapshot(), old = all[record.id];
    // A reconnect replays complete records, not just changes. Equal timestamps
    // alone are insufficient: several partial replies can arrive in one ms.
    if (old && (old.updatedAt > record.updatedAt || isDeepStrictEqual(old, record))) return;
    const sorted = Object.values({...all, [record.id]:record}).sort((a,b) => b.updatedAt - a.updatedAt).slice(0,1000);
    if (!sorted.includes(record)) return;
    let budget = 0;
    const retained = sorted.map(row => {
      budget += Buffer.byteLength(JSON.stringify(row));
      return budget > 2 * 1024 * 1024 ? {...row, messages:[]} : row;
    });
    const next = Object.fromEntries(retained.map(row => [row.id, row]));
    if (old && isDeepStrictEqual(old, next[record.id])) return;
    atomicWriteJson(file, next, { mode: 0o600, dirMode: 0o700 });
    revision = '';
  }
  function flush() {
    clearTimeout(timer); timer = null;
    for (const record of pending.values()) {
      try { merge(record); } catch (error) { console.warn('会话检查点保存失败：' + error.message); }
      Promise.resolve(publish(record)).catch(() => {});
    }
    pending.clear();
  }
  function put(id, patch) {
    const record = { ...get(id), ...patch, id, updatedAt:Date.now() }; pending.set(id,record);
    if (!timer) { timer=setTimeout(flush,1000);timer.unref?.(); } return record;
  }
  function record(id,event,data) {
    const row=get(id); if(!row)return;
    const messages=(row.messages||[]).map(item=>({...item}));
    const key = data.messageId || data.id || 'turn';
    if (event === 'input') {
      const prompt = String(data.prompt || '');
      const truncated = prompt.length > 4000;
      messages.push({ role:'user', id:key, text:truncated ? prompt.slice(0,2000) + '…[中间省略]…' + prompt.slice(-2000) : prompt,
        truncated, delivery:'pending', timestamp:data.timestamp });
    }
    const input = messages.findLast(m => m.role === 'user' && m.id === key);
    if (input && ['turn','text','done'].includes(event) && input.delivery === 'pending') input.delivery = 'delivered';
    if (input && (data.notStarted || data.notDelivered || data.interrupted)) input.delivery = 'interrupted';
    const outcome = event === 'done' ? turnOutcome(data) : null;
    if (input && row.engine === 'codex' && (event === 'error' || outcome?.state === 'failed') &&
        isPayloadFailure(data.error)) {
      input.failureCode = 'request_too_large';
      input.failedAt = data.timestamp;
    }
    if (input && outcome?.state === 'completed') {
      delete input.failureCode;
      delete input.failedAt;
    }
    if (event === 'text' || event === 'tool' || outcome?.finalText) {
      let reply = messages.findLast(m => m.role === 'assistant' && m.id === key);
      if (!reply) {
        reply = { role:'assistant', id:key, text:'', timestamp:data.timestamp };
        messages.push(reply);
      }
      if (event === 'text' || outcome?.finalText) {
        const text = outcome?.finalText ?? (reply.text + (data.text || ''));
        if (outcome?.finalText && !reply.toolsTruncated) delete reply.truncated;
        if (text.length > 6000) reply.truncated = true;
        reply.text = text.length > 6000 ? text.slice(0,2000) + '…[中间省略]…' + text.slice(-3992) : text;
      } else {
        // Replicas only need status evidence, never arguments, outputs, or credentials.
        const id = data.callId || data.id;
        if (typeof id !== 'string' || id.length > 160 || !/^[\w.-]{1,80}$/.test(data.name)) return;
        const tools = reply.tools || [];
        if (!tools.some(t => t.id === id)) {
          if (tools.length >= 8) reply.toolsTruncated = reply.truncated = true;
          reply.tools = [...tools.slice(-7), { id, name:data.name, state:'unknown' }];
        }
      }
    }
    if (event === 'tool_result') {
      const id = data.callId || data.id;
      const matches = messages.filter(m => (!data.messageId || m.id === data.messageId) && m.tools?.some(t => t.id === id));
      const reply = matches.length === 1 && matches[0];
      if (!reply) return;
      reply.tools = reply.tools.map(t => t.id === id ? { ...t, state:data.isError ? 'error' : 'done' } : t);
    }
    if (['input','turn','tool','tool_result','text','done','error','stopped','end'].includes(event)) {
      const state = outcome ? (outcome.state === 'completed' ? 'completed' : 'interrupted')
        : event === 'tool_result' ? row.state || 'running'
        : event === 'end' && row.state === 'completed' ? 'completed'
        : ['error','stopped','end'].includes(event) ? 'interrupted' : 'running';
      put(id, { messages:messages.slice(-24), state });
    }
    if (['done','error','stopped'].includes(event)) flush();
  }
  return { get, put, merge, read, record, flush };
}
// Bound catch-up traffic even when the coordinator is an older panel that
// rewrites its entire checkpoint file for each record. Live puts stay separate.
function createCheckpointMirror({ self, read, target }) {
  let running = false, synced;
  return async function mirror() {
    if (running) return;
    const {peer, term} = target();
    if (!peer || (synced?.peer === peer && synced.term === term)) return;
    const current = () => {
      const next = target();
      return next.peer === peer && next.term === term;
    };
    running = true;
    try {
      const rows = Object.values(read()).filter(row => row.machineId === self);
      for (let i = 0; i < rows.length; i += 4) {
        if (!current()) return;
        const batch = await Promise.allSettled(rows.slice(i, i+4).map(row =>
          peer.call('conversations.put', row, {timeout:5000})));
        if (batch.some(result => result.status !== 'fulfilled' || result.value?.ok !== true)) return;
      }
      if (current()) synced = {peer, term};
    } finally { running = false; }
  };
}
function isPayloadFailure(error) {
  return /\b413 Payload Too Large\b|\brequest_too_large\b|请求超过代理大小限制|上游拒绝了过大的请求/i.test(error || '');
}

// Native Codex records task_complete even for rejected requests. Never add
// synthetic assistant messages or modify transcript offsets / fork digests.
function withInputFailures(messages, checkpoint = []) {
  const result = messages.slice();
  for (const input of checkpoint) {
    if (input.role !== 'user' || input.failureCode !== 'request_too_large') continue;
    const start = Date.parse(input.timestamp), end = Date.parse(input.failedAt);
    const hits = messages.filter(m => m.role === 'user' && (m.id ? m.id === input.id :
      Date.parse(m.timestamp) >= start && Date.parse(m.timestamp) <= end &&
      (input.text ? String(m.text || '').trim().endsWith(input.text.trim()) : m.images?.length)));
    if (hits.length !== 1) continue;
    result[messages.indexOf(hits[0])] = {...hits[0], failureCode:input.failureCode};
  }
  return result;
}
module.exports={createConversations,createCheckpointMirror,withInputFailures,isPayloadFailure};
