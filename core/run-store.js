const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { turnOutcome } = require('../conversation-state');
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
const CHUNK = 64 * 1024, PAGE_BYTES = 1024 * 1024;
// Byte boundaries, not JS string offsets: a UTF-8 character may straddle reads.
// Only a single line (e.g. an image input) can exceed the chunk size here.
function scanRows(fd, start, size, consume) {
  let parts = [];
  for (let pos = start; pos < size;) {
    const buffer = Buffer.allocUnsafe(Math.min(CHUNK, size - pos));
    const n = fs.readSync(fd, buffer, 0, buffer.length, pos);
    if (!n) break;
    let from = 0;
    while (from < n) {
      const nl = buffer.indexOf(10, from), complete = nl >= 0 && nl < n;
      const end = complete ? nl : n;
      const part = buffer.subarray(from, end);
      if (!complete && pos + n < size) { parts.push(part); break; }
      const line = parts.length ? Buffer.concat([...parts, part]) : part;
      parts = [];
      from = end + Number(complete);
      if (!line.length) continue;
      let row;
      try { row = JSON.parse(line.toString('utf8')); } catch { continue; }
      if (row && consume(row, pos + from, complete) === false) return;
    }
    pos += n;
  }
}

// Checkpoints hold the high-water sequence *through* a complete line. Even a
// journal with gaps or malformed rows can be resumed by the original seq > after.
function journalIndex(file) {
  const points = [];
  const open = new Set();
  let sequence = 0, indexed = 0, stat;
  function track(event, data) {
    if (event === 'session.accepted') { if (data?.turnId) open.add(data.turnId); return; }
    // An executor may report error + done without inner message IDs. In
    // that case both refer to the envelope's currentId, not two queue slots.
    const currentId = event === 'session.event' && data?.state?.currentId;
    if (event === 'session.event') {
      event = data?.event;
      data = data?.data;
    }
    const id = data?.messageId || data?.id || currentId;
    if (data?.autonomous && !data.messageId && !data.id && (event === 'done' || event === 'error')) return;
    if (event === 'input' || event === 'turn') { if (id) open.add(id); }
    else if (event === 'done' || event === 'error') open.delete(id || open.values().next().value);
    else if (event === 'stopped' || event === 'end' || event === 'session.failed') open.clear();
  }
  function index(row, end, complete) {
    if (end <= indexed) return;
    sequence = Math.max(sequence, Number(row.seq) || 0);
    track(row.event, row.data);
    indexed = end;
    const last = points.at(-1);
    if (complete && (end - (last?.end || 0) >= CHUNK || sequence - (last?.seq || 0) >= 128)) {
      points.push({ seq: sequence, end });
    }
  }
  function check(fd) {
    const next = fs.fstatSync(fd);
    if (stat && (next.ino !== stat.ino || next.dev !== stat.dev || next.size < stat.size ||
        (next.size === stat.size && stat.mtimeMs != null && next.mtimeMs !== stat.mtimeMs))) {
      points.length = sequence = indexed = 0; open.clear();
    }
    stat = next;
    return next.size;
  }
  function read(after = 0, limit = Infinity) {
    const rows = [];
    if (limit <= 0) return rows;
    let fd;
    try { fd = fs.openSync(file, 'r'); } catch (e) { if (e.code === 'ENOENT') return rows; throw e; }
    try {
      const size = check(fd);
      if (indexed === size && after >= sequence) return rows;
      let lo = 0, hi = points.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (points[mid].seq <= after) lo = mid + 1; else hi = mid;
      }
      const start = lo ? points[lo - 1].end : 0;
      scanRows(fd, start, size, (row, end, complete) => {
        index(row, end, complete);
        if (row.seq > after) {
          rows.push(row);
          if (rows.length >= limit || (Number.isFinite(limit) && end - start >= PAGE_BYTES)) return false;
        }
      });
      return rows;
    } finally { fs.closeSync(fd); }
  }
  function append(fd, event, data, timestamp) {
    let size = check(fd);
    // A page read may have indexed only a prefix of an existing journal.
    if (indexed < size) scanRows(fd, indexed, size, index);
    if (size) {
      const tail = Buffer.allocUnsafe(1); fs.readSync(fd, tail, 0, 1, size - 1);
      if (tail[0] !== 10) { fs.writeSync(fd, '\n'); size++; }
    }
    const row = { seq: sequence + 1, event, data: trimJournalData(event, data), timestamp };
    const bytes = Buffer.from(JSON.stringify(row) + '\n');
    fs.writeFileSync(fd, bytes);
    stat = { dev: stat.dev, ino: stat.ino, size: size + bytes.length };
    index(row, stat.size, true);
    return row.seq;
  }
  return { read, append, get pending() { return open.size > 0; } };
}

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
    atomic(path.join(root, id, 'meta.json'), row);
    if (old.sessionId !== row.sessionId) deindexRecord(old);
    records.set(id, row); indexRecord(row); return row;
  }
  function journal(id) {
    if (journals.has(id)) return journals.get(id);
    if (!records.has(id)) throw new Error('任务不存在');
    const file = path.join(root, id, 'events.jsonl'), index = journalIndex(file);
    const value = { read: index.read, append(event, data) {
      const messageId = data.messageId || data.id;
      const current = records.get(id);
      const patch = {};
      const confirmed = ['input','turn','done'].includes(event) && current.uncertainIds?.includes(messageId);
      if (event === 'error' && data.delivery === 'unknown' && messageId) {
        patch.delivery = 'unknown';
        patch.uncertainIds = [...new Set([...(current.uncertainIds || []), messageId])];
      } else if (confirmed) {
        patch.uncertainIds = current.uncertainIds.filter(mid => mid !== messageId);
        patch.delivery = patch.uncertainIds.length ? 'unknown' : undefined;
      }
      // Keep the id reserved even if the first proof of acceptance is turn/done.
      if ((event === 'input' || confirmed) && messageId && !current.messageIds?.includes(messageId)) {
        patch.messageIds = [...(current.messageIds || []), messageId];
      }
      // Reserve an input before writing the journal, including on a failed disk write.
      if (event === 'input') update(id, { ...patch, state: 'running' });
      const fd = fs.openSync(file, 'a+', 0o600);
      let seq;
      try {
        seq = index.append(fd, event, data, now());
        if (['input','done','error','stopped','end','session.closed','session.failed','session.accepted'].includes(event) || ['input','done','error'].includes(data.event)) fs.fsyncSync(fd);
      } finally { fs.closeSync(fd); }
      if (event === 'input') return seq;
      // Project the executor envelope only for state; replay the exact original
      // notification (including nested data, sid and controller sequence).
      const kind = event === 'session.event' ? data.event : event;
      const payload = event === 'session.event' ? data.data || {} : data;
      let state = current.state;
      if (kind === 'session.ready') {
        if (data.id && data.id !== current.sessionId) patch.sessionId = data.id;
        if (state === 'preparing') state = 'running';
      } else if (kind === 'session.failed') state = 'failed';
      else if (kind === 'session.closed') {
        if (data.stopped) state = 'cancelled';
        else if (!TERMINAL.has(state)) state = index.pending ? 'unknown' : 'completed';
      } else if (kind === 'session.accepted' || kind === 'input' || kind === 'turn') state = 'running';
      else if (kind === 'done' || kind === 'error') {
        if (index.pending) state = 'running';
        else if (kind === 'error') state = payload.delivery === 'unknown' ? 'unknown' : 'failed';
        else state = turnOutcome(payload).state;
      } else if (kind === 'stopped') state = 'cancelled';
      else if (kind === 'end' && !TERMINAL.has(state)) state = 'unknown';
      else if (event.startsWith('session.') && state === 'preparing') state = 'running';
      if (state !== current.state || Object.keys(patch).length) update(id, { ...patch, state });
      return seq;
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
    byDelivery: id => records.get(messageIndex.get(id)),
    // Only used when restoring an IM checkpoint that predates the job receipt.
    // Missing generation + conflicting historical records must never pick a winner.
    uniqueDelivery(id) {
      const row = records.get(messageIndex.get(id));
      if (!row) return;
      for (const other of records.values()) {
        if (other !== row && (other.messageId === id || other.messageIds?.includes(id) || other.uncertainIds?.includes(id))) return;
      }
      return row;
    },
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
    find(id) {
      // A draft has no session ID. Missing fields on a pending or failed
      // record must never turn that lookup into a conversation match.
      if (typeof id !== 'string' || !id.trim()) return;
      if (records.has(id)) return records.get(id);
      let direct, alias;
      for (const row of records.values()) {
        // Older drafts could inherit another session's logical ID. Prefer
        // the actual session / explicit request over that incidental match.
        if (row.sessionId === id || (row.conversationId === id && row.requestedId === id)) {
          if (!direct || row.createdAt >= direct.createdAt) direct = row;
        } else if (row.conversationId === id && (!alias || row.createdAt >= alias.createdAt)) alias = row;
      }
      return direct || alias;
    },
    list: () => [...records.values()].sort((a,b) => b.createdAt - a.createdAt).map(({ input, ...row }) => ({ ...row, prompt: input?.prompt || '' })),
    recover() { for (const row of records.values()) if (!TERMINAL.has(row.state)) { const reason = '服务重启，执行结果待核对；未自动重新执行'; update(row.id, { state: 'unknown', reason }); journal(row.id).append('warning', { kind: 'recovery', warning: reason }); journal(row.id).append('end', { state: 'unknown' }); } },
    prune({ maxAgeMs = 14 * 24 * 60 * 60 * 1000, maxRuns = 500, maxBytes = 64 * 1024 * 1024, protectedIds = new Set(), executor = false } = {}) {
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
        if (protectedIds.has(row.id) || (row.sessionId && protectedIds.has(row.sessionId)) || (row.sid && protectedIds.has(row.sid))) continue;
        // Only the executor knows which claims can still reattach. Orphaned
        // executor journals (including legacy preparing rows) are not resumable
        // after restart. Never relax the terminal check for ordinary chat jobs.
        const claim = executor && row.sid && row.owner && row.messageId === `${row.owner}:${row.sid}`;
        if (!claim && !TERMINAL.has(row.state)) continue;
        if (claim && row.executorPid && row.executorPid !== process.pid) {
          try { process.kill(row.executorPid, 0); continue; } catch (e) { if (e.code !== 'ESRCH') continue; }
        }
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
