const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { atomicWriteJson } = require('./safe-fs');
const MAX_TOOL_OUTPUT_BYTES = 32 * 1024;
function stripMetaImages(input) {
  if (!input || !Array.isArray(input.images) || !input.images.length) return input;
  return {
    ...input,
    images: input.images.map(img => img?.data
      ? { mimeType: img.mimeType || 'image/png', bytes: Buffer.byteLength(img.data, 'base64'), sha256: crypto.createHash('sha256').update(img.data).digest('hex').slice(0, 16) }
      : img),
  };
}
function trimJournalData(event, data) {
  if (event !== 'tool_result' || !data || typeof data.output !== 'string') return data;
  if (Buffer.byteLength(data.output) <= MAX_TOOL_OUTPUT_BYTES) return data;
  const head = data.output.slice(0, 24 * 1024), tail = data.output.slice(-6 * 1024);
  return { ...data, output: `${head}\n… [输出已截断，完整内容请查看原会话日志] …\n${tail}`, truncatedBytes: Buffer.byteLength(data.output) };
}
const ID = /^[\w-]{8,100}$/;
const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'unknown']);
const RUN_KINDS = new Set(['foreground', 'background', 'daemon']);
function normalizeKind(kind) { return RUN_KINDS.has(kind) ? kind : 'foreground'; }
function createRunStore({ dir, now = Date.now }) {
  const root = path.join(dir, 'runs'), records = new Map(), journals = new Map(), unreadable = [];
  const previousSessions = new Map(), detachedCache = new Map();
  // Secondary in-memory indexes to avoid O(N) scans on messageId/sessionId/parentRunId.
  const messageIndex = new Map(), sessionIndex = new Map(), childrenIndex = new Map();
  function indexRecord(row) {
    if (!row) return;
    if (row.messageId) messageIndex.set(row.messageId, row.id);
    for (const mid of row.uncertainIds || []) messageIndex.set(mid, row.id);
    if (Array.isArray(row.messageIds)) for (const mid of row.messageIds) if (mid) messageIndex.set(mid, row.id);
    if (row.sessionId) {
      if (!sessionIndex.has(row.sessionId)) sessionIndex.set(row.sessionId, new Set());
      sessionIndex.get(row.sessionId).add(row.id);
    }
    if (row.parentRunId) {
      if (!childrenIndex.has(row.parentRunId)) childrenIndex.set(row.parentRunId, new Set());
      childrenIndex.get(row.parentRunId).add(row.id);
    }
    const previous = row.jobMeta?.handoff?.previousSessionId;
    if (previous && row.sessionId && previous !== row.sessionId) previousSessions.set(row.sessionId, previous);
  }
  function deindexRecord(row) {
    if (!row) return;
    for (const mid of row.uncertainIds || []) if (messageIndex.get(mid) === row.id) messageIndex.delete(mid);
    if (row.messageId && messageIndex.get(row.messageId) === row.id) messageIndex.delete(row.messageId);
    if (Array.isArray(row.messageIds)) for (const mid of row.messageIds) if (messageIndex.get(mid) === row.id) messageIndex.delete(mid);
    if (row.sessionId) { const set = sessionIndex.get(row.sessionId); if (set) { set.delete(row.id); if (!set.size) sessionIndex.delete(row.sessionId); } }
    if (row.parentRunId) { const set = childrenIndex.get(row.parentRunId); if (set) { set.delete(row.id); if (!set.size) childrenIndex.delete(row.parentRunId); } }
  }
  const atomic = (file, value) => atomicWriteJson(file, value, { mode: 0o600, dirMode: 0o700, fsync: true });
  let names = []; try { names = fs.readdirSync(root); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  for (const name of names.filter(name => ID.test(name))) {
    try { const row = JSON.parse(fs.readFileSync(path.join(root, name, 'meta.json'), 'utf8')); if (row.id === name) records.set(name, row); }
    catch (error) { if (error.code !== 'ENOENT') unreadable.push({ id: name, error: error.code || 'INVALID_JSON' }); }
  }
  for (const row of records.values()) indexRecord(row);
  function update(id, patch) {
    const old = records.get(id); if (!old) throw new Error('任务不存在');
    const row = { ...old, ...patch, id, updatedAt: now() };
    atomic(path.join(root, id, 'meta.json'), row); records.set(id, row); indexRecord(row); return row;
  }
  function journal(id) {
    if (journals.has(id)) return journals.get(id);
    if (!records.has(id)) throw new Error('任务不存在');
    const file = path.join(root, id, 'events.jsonl'); let sequence = 0;
    const read = (after = 0) => {
      let body = ''; try { body = fs.readFileSync(file, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      const rows = []; for (const line of body.split('\n')) { if (!line) continue; try { const row = JSON.parse(line); sequence = Math.max(sequence, row.seq || 0); if (row.seq > after) rows.push(row); } catch {} } return rows;
    };
    read();
    const value = { read, append(event, data) {
      const messageId = data.messageId || data.id;
      if (event === 'input' && messageId) update(id, { messageIds: [...new Set([...(records.get(id).messageIds || []), messageId])] });
      const row = { seq: ++sequence, event, data: trimJournalData(event, data), timestamp: now() };
      const fd = fs.openSync(file, 'a+', 0o600);
      try {
        const size = fs.fstatSync(fd).size;
        if (size) { const tail = Buffer.alloc(1); fs.readSync(fd, tail, 0, 1, size - 1); if (tail[0] !== 10) fs.writeSync(fd, '\n'); }
        fs.writeFileSync(fd, JSON.stringify(row) + '\n');
        if (['input','done','error','stopped','end'].includes(event) || ['input','done','error'].includes(data.event)) fs.fsyncSync(fd);
      } finally { fs.closeSync(fd); }
      const current = records.get(id);
      const doneState = data.isError ? 'failed' : data.terminalInterrupted ? 'cancelled' : data.terminalTakeover ? 'unknown' : 'completed';
      const state = event === 'input' || event === 'turn' ? 'running' : event === 'done' ? doneState : event === 'error' ? (data.delivery === 'unknown' ? 'unknown' : 'failed') : event === 'stopped' ? 'cancelled' : event === 'end' && !TERMINAL.has(current.state) ? 'unknown' : current.state;
      // Reserve lost receipts separately: they block duplicate submissions but
      // are not proof of acceptance. Replayed input resolves only its own id.
      if (event === 'error' && data.delivery === 'unknown' && messageId) {
        update(id, { state, delivery: 'unknown', uncertainIds: [...new Set([...(current.uncertainIds || []), messageId])] });
      } else if (['input', 'turn', 'done'].includes(event) && current.uncertainIds?.includes(messageId)) {
        const uncertainIds = current.uncertainIds.filter(mid => mid !== messageId);
        update(id, { state, uncertainIds, delivery: uncertainIds.length ? 'unknown' : undefined });
      } else if (state !== current.state) update(id, { state });
      return row.seq;
    } };
    journals.set(id, value); return value;
  }
  function outstanding(record, sessionId) {
    if (record.sessionId !== sessionId || !record.jobMeta?.nativeAttached || !['cancelled', 'unknown', 'failed'].includes(record.state)) return [];
    let missing = detachedCache.get(record.id);
    if (!missing) {
      const entries = journal(record.id).read();
      if (!entries.some(row => row.event === 'end' || row.event === 'stopped')) return [];
      const pending = new Map();
      for (const { event, data } of entries) {
        if (event === 'input') pending.set(data.id, { id: data.id, prompt: data.prompt, imageCount: data.images?.length || 0 });
        if (event === 'turn' || event === 'done') pending.delete(data.messageId || data.id);
        if (event === 'error' && data?.notDelivered) pending.delete(data.messageId || data.id);
      }
      missing = [...pending.values()];
      detachedCache.set(record.id, missing);
      if (detachedCache.size > 128) detachedCache.delete(detachedCache.keys().next().value);
    }
    return missing.filter(item => !record.dismissedInputs?.includes(item.id));
  }
  // Stream durable history, including jobs that no longer have a live engine.
  async function* eventRows(id, after = 0) {
    if (!records.has(id)) throw new Error('任务不存在');
    const stream = fs.createReadStream(path.join(root, id, 'events.jsonl'), { encoding: 'utf8' });
    try {
      for await (const line of require('node:readline').createInterface({ input: stream, crlfDelay: Infinity })) {
        let event;
        try { event = JSON.parse(line); } catch { continue; }
        if (event.seq > after) yield event;
      }
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    finally { stream.destroy(); }
  }
  return {
    begin(meta, input) {
      const existingId = messageIndex.get(input.messageId);
      const existing = existingId ? records.get(existingId) : null;
      if (existing) throw Object.assign(new Error('这条消息已经接收，请查看原任务；未重复执行'), { status: 409, runId: existing.id });
      const id = crypto.randomUUID();
      const parentRunId = meta?.parentRunId && records.has(meta.parentRunId) ? meta.parentRunId : null;
      const parentRow = parentRunId ? records.get(parentRunId) : null;
      const rootRunId = meta?.rootRunId || parentRow?.rootRunId || parentRunId || id;
      const kind = normalizeKind(meta?.kind);
      const blocksParentCompletion = meta?.blocksParentCompletion !== undefined ? !!meta.blocksParentCompletion : kind !== 'daemon';
      const row = {
        ...meta,
        id,
        ...(parentRunId ? { parentRunId } : {}),
        rootRunId,
        kind,
        blocksParentCompletion,
        messageId: input.messageId,
        input: stripMetaImages(input),
        state: 'preparing',
        createdAt: now(),
        updatedAt: now(),
      };
      atomic(path.join(root, id, 'meta.json'), row); records.set(id, row); indexRecord(row); return row;
    },
    eventRows,
    byId: id => records.get(id),
    byMessage: id => {
      const runId = messageIndex.get(id);
      if (runId) {
        const row = records.get(runId);
        if (row && row.messageId === id) return row;
      }
      return [...records.values()].find(row => row.messageId === id);
    },
    update, journal, previousSession: id => previousSessions.get(id),
    childRuns: id => [...(childrenIndex.get(id) || [])].map(childId => records.get(childId)).filter(Boolean),
    blockingChildren(id) {
      return this.childRuns(id).filter(row => row.blocksParentCompletion !== false && row.kind !== 'daemon' && !TERMINAL.has(row.state));
    },
    hasBlockingChildren(id) { return this.blockingChildren(id).length > 0; },
    status: () => ({ records: records.size, unreadable: [...unreadable] }),
    detachedInputs(sessionId) {
      return [...records.values()].flatMap(record => outstanding(record, sessionId));
    },
    dismissDetachedInputs(sessionId, ids) {
      const requested = new Set(ids);
      for (const record of records.values()) {
        const cleared = outstanding(record, sessionId).filter(item => requested.has(item.id));
        if (cleared.length) update(record.id, { dismissedInputs: [...(record.dismissedInputs || []), ...cleared.map(item => item.id)] });
      }
      return this.detachedInputs(sessionId);
    },
    acceptedInputs(sessionId, ids) {
      const inputs = new Map();
      for (const record of records.values()) {
        if (record.sessionId !== sessionId || !(ids.has(record.messageId) || record.messageIds?.some(id => ids.has(id)))) continue;
        let entries;
        try { entries = journal(record.id).read(); } catch { continue; }
        for (const { event, data } of entries) {
          if (event === 'input' && ids.has(data.id)) inputs.set(data.id, data);
        }
      }
      return inputs;
    },
    sessionJobs: id => [...(sessionIndex.get(id) || [])],
    acceptedByJob: (jobId, messageId) => !!records.get(jobId)?.messageIds?.includes(messageId),
    hasMessage: id => messageIndex.has(id),
    find: id => [...records.values()].reverse().filter(row => [row.id, row.sessionId, row.conversationId].includes(id)).sort((a,b) => b.createdAt - a.createdAt)[0],
    list: () => [...records.values()].sort((a,b) => b.createdAt - a.createdAt).map(({ input, ...row }) => ({ ...row, prompt: input?.prompt || '' })),
    recover() { for (const row of records.values()) if (!TERMINAL.has(row.state)) { const reason = '服务重启，执行结果待核对；未自动重新执行'; update(row.id, { state: 'unknown', reason }); journal(row.id).append('warning', { kind: 'recovery', warning: reason }); journal(row.id).append('end', { state: 'unknown' }); } },
    prune({ maxAgeMs = 14 * 24 * 60 * 60 * 1000, maxRuns = 500, maxBytes = 64 * 1024 * 1024, protectedIds = new Set() } = {}) {
      const cutoff = now() - maxAgeMs;
      const dirBytes = id => {
        let total = 0;
        for (const name of ['meta.json', 'events.jsonl']) {
          const st = fs.statSync(path.join(root, id, name), { throwIfNoEntry: false });
          if (st) total += st.size;
        }
        return total;
      };
      const all = [...records.values()].map(row => ({ row, bytes: dirBytes(row.id) })).sort((a, b) => (b.row.updatedAt || b.row.createdAt || 0) - (a.row.updatedAt || a.row.createdAt || 0));
      let totalBytes = all.reduce((sum, item) => sum + item.bytes, 0);
      let kept = all.length, removed = 0, reclaimedBytes = 0;
      // Remove oldest terminal runs first when past age, count, or byte budget.
      for (let i = all.length - 1; i >= 0; i--) {
        const { row, bytes } = all[i];
        if (!TERMINAL.has(row.state) || protectedIds.has(row.id) || (row.sessionId && protectedIds.has(row.sessionId))) continue;
        const ts = row.updatedAt || row.createdAt || 0;
        const expired = maxAgeMs > 0 && ts < cutoff;
        const overCount = kept > maxRuns;
        const overBytes = totalBytes > maxBytes;
        if (!expired && !overCount && !overBytes) continue;
        try { fs.rmSync(path.join(root, row.id), { recursive: true, force: true }); } catch { continue; }
        deindexRecord(row);
        records.delete(row.id);
        journals.delete(row.id);
        detachedCache.delete(row.id);
        kept--; totalBytes = Math.max(0, totalBytes - bytes);
        removed++; reclaimedBytes += bytes;
      }
      return { removed, reclaimedBytes, remaining: records.size };
    },
  };
}
module.exports = { createRunStore };
