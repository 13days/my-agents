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
    if (input && row.engine === 'codex' && event === 'turn') input.turnStartedAt = data.timestamp;
    if (input && row.engine === 'codex' && data.messageId && (event === 'error' || outcome?.state === 'failed') &&
        !data.notStarted && !data.notDelivered && !data.interrupted && data.delivery !== 'unknown') {
      const code = codexFailureCode(data.error);
      if (code) {
        input.failureCode = code;
        input.failedAt = data.timestamp;
      }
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
        let text = outcome?.finalText ?? (reply.text + (data.text || ''));
        // Harnesses without a complete native transcript rely on these bounded
        // snapshots. Save offsets only, never command bodies or output.
        if ((row.engine==='deepseek' || row.engine==='antigravity') && !reply.truncated) {
          const parts=reply.workMessages || [], last=parts.at(-1);
          const before=reply.tools?.length || 0;
          if (event==='text' && data.text && (!last || last.toolsBefore!==before || data.workMessageStart)) {
            reply.workMessages=[...parts,{start:reply.text.length,toolsBefore:before}];
          } else if (outcome?.finalText && last && text!==reply.text) {
            // Keep completed steps when the engine confirms or corrects only the final text.
            const start=last.toolsBefore<before ? reply.text.length : last.start;
            if (start && !text.startsWith(reply.text.slice(0,start))) {
              if (start===reply.text.length) reply.workMessages=[...parts,{start,toolsBefore:before}];
              text=reply.text.slice(0,start)+text;
            } else if (text.length < last.start) delete reply.workMessages;
          }
        }
        if (outcome?.finalText && !reply.toolsTruncated) delete reply.truncated;
        if (text.length > 6000) { reply.truncated = true; delete reply.workMessages; }
        reply.text = text.length > 6000 ? text.slice(0,2000) + '…[中间省略]…' + text.slice(-3992) : text;
      } else {
        // Replicas only need status evidence, never arguments, outputs, or credentials.
        const id = data.callId || data.id;
        if (typeof id !== 'string' || id.length > 160 || !/^[\w.-]{1,80}$/.test(data.name)) return;
        const tools = reply.tools || [];
        if (!tools.some(t => t.id === id)) {
          if (tools.length >= 8) { reply.toolsTruncated = reply.truncated = true; delete reply.workMessages; }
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
      if (row.engine==='deepseek' || row.engine==='antigravity') {
        const reply=messages.findLast(m=>m.role==='assistant' && m.id===key);
        if (reply && state==='running') reply.workPending=true;
        else if (reply) delete reply.workPending;
        if (event==='end' || event==='stopped') for (const m of messages) delete m.workPending;
      }
      put(id, { messages:messages.slice(-24), state });
    }
    if (['done','error','stopped'].includes(event)) flush();
  }
  // Older checkpoints predate failureCode. Inspect only the bounded tail of
  // closed local jobs, never raw inputs or a different generation's journal.
  async function recoverInputFailures(id, messages, runs) {
    const jobs = new Map();
    const result = messages.slice();
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.role !== 'user' || !m.id || m.failureCode || m.turnStartedAt) continue;
      const job = runs.byDelivery(m.id);
      if (job?.sessionId !== id || job.engine !== 'codex' || !['completed','failed'].includes(job.state) ||
          !job.messageIds?.includes(m.id) || job.uncertainIds?.includes(m.id) || !/^[\w-]{8,100}$/.test(job.id)) continue;
      if (!jobs.has(job.id) && jobs.size < 4) {
        const file = path.join(dir,'runs',job.id,'events.jsonl');
        jobs.set(job.id, await readFailureTail(file).catch(() => null));
      }
      const failure = jobs.get(job.id)?.get(m.id);
      if (failure) result[i] = {...m, ...failure};
    }
    return result;
  }
  return { get, put, merge, read, record, flush, recoverInputFailures };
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
async function readFailureTail(file) {
  const handle = await fs.promises.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const {size} = await handle.stat();
    const buffer = Buffer.alloc(Math.min(size,512 * 1024));
    const start = size - buffer.length;
    const {bytesRead} = await handle.read(buffer,0,buffer.length,start);
    if (bytesRead !== buffer.length) return;
    const lines = buffer.toString('utf8').split('\n');
    if (start) lines.shift();
    const failures = new Map(), starts = new Map();
    for (const line of lines) {
      if (!/"event":"(?:turn|error|done|stopped)"/.test(line)) continue;
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      const {event,data} = row || {};
      if (event === 'turn') { if (data?.id) starts.set(data.id,data.timestamp); continue; }
      const id = data?.messageId;
      if (!id || !['done','error','stopped'].includes(event)) continue;
      const failed = event === 'error' || (event === 'done' && turnOutcome(data).state === 'failed');
      const failureCode = failed && !data.interrupted && !data.notStarted && !data.notDelivered && data.delivery !== 'unknown' && codexFailureCode(data.error);
      if (failureCode) failures.set(id,{failureCode,failedAt:data.timestamp,turnStartedAt:starts.get(id)});
      else failures.delete(id);
    }
    return failures;
  } finally { await handle.close(); }
}
function isPayloadFailure(error) {
  return /\b413 Payload Too Large\b|\brequest_too_large\b|请求超过代理大小限制|上游拒绝了过大的请求/i.test(error || '');
}

const rejection = require('../engines/codex/rejection');
function codexFailureCode(error) {
  return isPayloadFailure(error) ? 'request_too_large' : rejection.failureCode(error);
}

// Native Codex records task_complete even for rejected requests. Never add
// synthetic assistant messages or modify transcript offsets / fork digests.
function withInputFailures(messages, checkpoint = []) {
  const result = messages.slice(), matches = new Map();
  for (const input of checkpoint) {
    if (input.role !== 'user' || !input.id || !(input.failureCode === 'request_too_large' || Object.hasOwn(rejection.hints,input.failureCode))) continue;
    const start = Date.parse(input.turnStartedAt || input.timestamp), end = Date.parse(input.failedAt);
    const hits = messages.filter(m => {
      if (m.role !== 'user') return false;
      const id = m.messageId || m.id;
      if (id) return id === input.id;
      const time = Date.parse(m.timestamp);
      if (!(start <= time && time <= end) || input.truncated) return false;
      const text = String(m.text || '').trim(), prompt = String(input.text || '').trim();
      return prompt ? text === prompt || text.endsWith('\n' + prompt) : !text && !!m.images?.length;
    });
    if (hits.length !== 1) continue;
    const i = messages.indexOf(hits[0]);
    matches.set(i, matches.has(i) ? null : input.failureCode);
  }
  for (const [i,failureCode] of matches) if (failureCode) result[i] = {...messages[i], failureCode};
  return result;
}
module.exports={createConversations,createCheckpointMirror,withInputFailures,isPayloadFailure,codexFailureCode};
