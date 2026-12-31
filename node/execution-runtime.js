const { createRelayClient } = require('./relay');
const { publicSchedules } = require('../engines/claude/schedules');

// Only attach this to idle and reconnect frames, never to every streamed token.
function backgroundSnapshot(session) {
  if (!session?.backgroundOnly || !session.busy || session.currentId || session.pendingCount) return;
  const active = session.backgroundTaskIds;
  if (!Array.isArray(active)) return;
  const ids = active.filter(id => typeof id === 'string' && /^[\w-]{1,128}$/.test(id)).slice(-128);
  if (ids.length) return { ids, schedules:publicSchedules(session.schedules,ids) };
}
// A node owns its sessions independently of an individual control connection.
// Rebinding a controller replays events; it never launches the CLI a second time.
function createExecutionRuntime({ eventLimit = 10000, maxEventBytes = 8 * 1024 * 1024, maxSessions = 200, dir = null, handoffTimeoutMs = 6000 } = {}) {
  const owners = new Map(), reservations = new Set();
  const store = dir ? require('../core/run-store').createRunStore({ dir }) : null;
  function owner(id) {
    if (!owners.has(id)) owners.set(id, { sessions: new Map(), records: new Map(), peer: null, relay: null, preparing: 0 });
    return owners.get(id);
  }
  const conflict = () => Object.assign(Error('旧版执行器仍持有此会话，请等它退出后再续接'), { status:409, delivery:'not_sent' });
  function *holders(sessionId) {
    if (sessionId) for (const [controller, entry] of owners) for (const record of entry.records.values()) {
      if (record.sessionId === sessionId && !record.closed) yield { controller, entry, record };
    }
  }
  function idleSession(entry, record, replacingUnused = false) {
    const session = entry.sessions.get(record.sid);
    if (!session || !record.ready || record.closed || record.closing || record.replaying || record.uncertain || record.persistenceError ||
        entry.stopping?.has(session) || record.pending.size || (!record.idle && !replacingUnused)) return;
    // Check the live adapter, not the default-filled RPC snapshot. An idle
    // notification alone cannot rule out a queued turn or background work.
    try {
      if (!session.nativeAttached && session.busy === false && session.currentId === '' && session.pendingCount === 0 &&
          typeof session.close === 'function') return session;
    } catch {} // Unknown state is not idle.
  }
  // close() only requests exit. Keep the write fence even after a timeout or
  // exception; only the original onClosed callback can retire this record.
  async function closeIdle(record, session) {
    record.closing = true;
    let timer;
    try {
      await new Promise((resolve, reject) => {
        record.confirmClose = resolve;
        timer = setTimeout(reject, handoffTimeoutMs);
        Promise.resolve(session.close()).catch(reject);
      });
    } catch { throw conflict(); }
    finally { clearTimeout(timer); delete record.confirmClose; }
  }
  // Reserve before the first async legacy preflight. On the direct side the
  // manager's preparation already excludes legacy opens after this returns.
  async function handoff(sessionId, opening) {
    if (sessionId && reservations.has(sessionId)) throw conflict();
    if (sessionId) reservations.add(sessionId);
    try {
      if (opening) await opening.prepare();
      const [held, duplicate] = holders(sessionId);
      if (held) {
        const { controller, entry, record } = held;
        // A rebuilt controller may replace its own never-used, ready adapter
        // to change model. Do not grant that exception to another writer.
        const unused = opening?.id === controller && !record.attached && record.idle === undefined;
        const session = idleSession(entry, record, unused);
        if (!session || duplicate || (opening && opening.meta.engine !== record.engine)) {
          if (!opening) throw conflict();
          throw Object.assign(conflict(), { message:`原会话正在「${controller}」面板发起的任务中执行或启动，请在该面板继续，或等本轮结束`, code:'OWNED_ELSEWHERE', ownerPanel:controller });
        }
        await closeIdle(record, session);
        if (holders(sessionId).next().value) throw conflict();
      }
      if (opening) return claim(opening.id, opening.sid, opening.meta);
    } finally { reservations.delete(sessionId); }
  }
  function claim(id, sid, meta) {
    const entry = owner(id);
    if (entry.records.has(sid) || holders(meta.sessionId).next().value) throw conflict();
    sweepIdle([entry]);
    if (entry.records.size >= maxSessions) throw new Error('执行器任务数量已达上限，请先结束空闲任务');
    const saved = store?.begin({ ...meta, sid, owner: id, executorPid: process.pid }, { messageId: id + ':' + sid });
    const record = { ...meta, runId: saved?.id, journal: saved ? store.journal(saved.id) : null, sid, seq: 0, events: [], eventBytes: 0, pending: new Set(), attached: true, closed: false, replaying: 0, updatedAt: Date.now() };
    entry.records.set(sid, record); return record;
  }
  function sweepIdle(entries = owners.values()) {
    const now = Date.now();
    for (const entry of entries) {
      for (const [key, record] of entry.records) {
        if (record.replaying || reservations.has(record.sessionId) || now - record.updatedAt <= 300000) continue;
        if (record.closed) {
          entry.records.delete(key); entry.sessions.delete(key);
        } else {
          const session = idleSession(entry, record);
          if (session) closeIdle(record, session).catch(() => {});
        }
      }
    }
  }
  // A disconnected controller can reconnect at any time. Never transfer its
  // session or replay input. Offer a fenced stop for the exact orphan turn.
  function detached(sessionId) {
    for (const [controller, entry] of owners) {
      if (entry.peer && !entry.peer.closed) continue;
      for (const [sid, session] of entry.sessions) {
        const record = entry.records.get(sid);
        if (!record || record.closed || record.sessionId !== sessionId || session.nativeAttached || !session.currentId) continue;
        return { session, entry, record, controller, jobId: 'executor-' + sid, messageId: session.currentId };
      }
    }
  }
  const sweepTimer = setInterval(sweepIdle, 60000);
  sweepTimer.unref?.();
  return {
    holder: sessionId => holders(sessionId).next().value?.controller,
    releaseIdle: sessionId => handoff(sessionId),
    async prepareOpen(id, sid, meta, prepare) {
      const entry = owner(id);
      entry.opening ||= new Set();
      if (entry.records.has(sid) || entry.opening.has(sid)) throw conflict();
      entry.opening.add(sid);
      try { return await handoff(meta.sessionId, {id, sid, meta, prepare}); }
      finally { entry.opening.delete(sid); }
    },
    detachedTarget(sessionId) {
      const found = detached(sessionId);
      if (found) return { jobId: found.jobId, messageId: found.messageId };
    },
    stopDetached(sessionId, input) {
      const found = detached(sessionId);
      if (!found || input?.nativeAttached !== false || input.jobId !== found.jobId || input.messageId !== found.messageId) return false;
      const {entry, record, session} = found;
      entry.stopping ||= new WeakSet();
      if (!entry.stopping.has(session)) {
        entry.stopping.add(session);
        try { session.stop(); } catch (error) { entry.stopping.delete(session); throw error; }
      }
      if (record.closed) return true;
      return record.waitStop ||= new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          record.waitStop = record.confirmStop = null;
          reject(Object.assign(Error('未确认失联执行器已退出，请核对后重试'), {status:503}));
        }, 4000);
        timer.unref?.();
        record.confirmStop = () => { clearTimeout(timer); resolve(true); };
      });
    },
    liveEffort(engine, id) {
      if (!id) return;
      for (const entry of owners.values()) for (const record of entry.records.values()) {
        if (record.sessionId === id && record.engine === engine && !record.closed && entry.sessions.has(record.sid)) return record.liveEffort;
      }
    },
    activity() {
      const rows = [];
      for (const [controller, entry] of owners) for (const [sid, session] of entry.sessions) {
        const record = entry.records.get(sid);
        if (!record || record.closed || !session.busy) continue;
        rows.push({ controller, connected: !!entry.peer && !entry.peer.closed, sessionId: record.sessionId,
          ...(session.backgroundOnly === true && !record.pending.size && !record.uncertain && !record.closing &&
            !entry.stopping?.has(session) && { backgroundOnly:true }),
          ...(!entry.peer || entry.peer.closed ? { stopTarget: this.detachedTarget(record.sessionId) } : {}),
          engine: record.engine, model: record.model, proxyMode: session.proxyMode || 'native' });
      }
      return rows;
    },
    bind(id, peer) {
      const entry = owner(id); entry.peer = peer;
      for (const record of entry.records.values()) record.attached = false;
      if (entry.relay) entry.relay.attach(peer); else entry.relay = createRelayClient(peer, { reconnectable: true });
      peer.onClose(() => { if (entry.peer === peer) entry.peer = null; });
      return entry;
    },
    claim(id, sid, meta) {
      if (reservations.has(meta.sessionId) || owner(id).opening?.has(sid)) throw conflict();
      return claim(id, sid, meta);
    },
    emit(id, sid, method, payload) {
      const entry = owner(id), record = entry.records.get(sid); if (!record) return;
      const data = { ...payload, sid, seq: ++record.seq };
      try { record.journal?.append(method, data); } catch (error) { record.journal = null; record.persistenceError = error.code || 'WRITE_FAILED'; }
      record.updatedAt = Date.now();
      if (method === 'session.ready' && data.id) { record.sessionId = data.id; record.ready = true; }
      if (method === 'session.failed') record.ready = false;
      if (method === 'session.idle') record.idle = true;
      // Acceptance precedes queue mutation; idle with outstanding receipts is
      // not proof that the controller's last write has settled.
      if (method === 'session.accepted') { record.pending.add(data.turnId); record.idle = false; }
      if (method === 'session.event') {
        const turnId = data.data?.messageId || data.data?.id || data.state?.currentId;
        if (data.event === 'turn' || data.event === 'input') { record.pending.add(turnId); record.idle = false; }
        if (data.event === 'done' || data.event === 'error') record.pending.delete(turnId);
        if (data.data?.delivery === 'unknown' || data.data?.terminalTakeover) record.uncertain = true;
      }
      if (method === 'session.closed') { record.closed = true; record.confirmStop?.(); record.confirmClose?.(); }
      const bytes = Buffer.byteLength(JSON.stringify(data)); record.eventBytes += bytes;
      record.events.push({ method, data, bytes });
      while (record.events.length > eventLimit || record.eventBytes > maxEventBytes) { record.eventBytes -= record.events.shift().bytes; record.truncated = true; }
      if (record.attached) { try { entry.peer?.notify(method, data); } catch { record.attached = false; } }
    },
    async attach(id, sid, peer, after = 0) {
      const entry = owner(id), record = entry.records.get(sid); if (!record) throw new Error('执行器没有此任务；结果需核对，未自动重新执行');
      entry.peer = peer; record.attached = false;
      let cursor = after, sent = 0;
      record.replaying++;
      try {
        while (cursor < record.seq) {
          if (!record.journal && record.truncated && cursor < (record.events[0]?.data.seq || record.seq + 1) - 1) throw new Error('执行事件已超出内存保留范围，请查看原会话历史');
          const replay = record.journal ? record.journal.read(cursor, 100) : record.events.filter(item => item.data.seq > cursor);
          const before = cursor;
          for (const item of replay) if (item.data.seq > cursor) {
            if (peer.closed || entry.peer !== peer) throw new Error('控制连接在恢复事件时断开');
            const pending = peer.notify(item.method || item.event, item.data);
            if (pending?.then) await pending;
            cursor = item.data.seq;
            if (++sent % 100 === 0) await new Promise(resolve => setImmediate(resolve));
            const deadline = Date.now() + 30000;
            while (peer.bufferedBytes > 1024 * 1024) {
              if (peer.closed || Date.now() > deadline) throw Object.assign(new Error('恢复事件时控制通道拥塞，请重新连接'), { status: 503 });
              await new Promise(resolve => setTimeout(resolve, 10));
            }
          }
          if (cursor === before) throw new Error('执行器事件游标不连续，请查看原会话历史');
        }
        if (peer.closed || entry.peer !== peer) throw new Error('控制连接在恢复事件时断开');
        record.attached = true;
      } finally { record.replaying--; }
      const session = entry.sessions.get(sid);
      return { sid, sessionId: record.sessionId, closed: record.closed, proxyMode: session?.proxyMode, routed: !!session?.routed, nativeAttached: !!session?.nativeAttached, background:backgroundSnapshot(session), state: { currentId: session?.currentId || '', pendingCount: session?.pendingCount || 0, busy: !!session?.busy } };
    },
    record: (id, sid) => owner(id).records.get(sid),
    activeWorktreePaths() {
      const paths = new Set();
      for (const entry of owners.values()) for (const record of entry.records.values()) {
        if (!record.closed && record.cwd) paths.add(record.cwd);
      }
      return [...paths];
    },
    prune(options = {}) {
      if (!store) return { removed: 0, reclaimedBytes: 0, remaining: 0 };
      const protectedIds = new Set(options.protectedIds);
      // An idle or disconnected executor can accept another turn. A closed one
      // may still be streaming its final page when cleanup runs.
      for (const entry of owners.values()) for (const record of entry.records.values()) {
        if (!record.closed || record.replaying) protectedIds.add(record.runId);
      }
      const result = store.prune({ ...options, executor: true, protectedIds });
      if (result.removed) for (const entry of owners.values()) for (const record of entry.records.values()) {
        if (!store.byId(record.runId)) record.journal = null;
      }
      return result;
    },
    preparing: () => [...owners.values()].some(entry => entry.preparing > 0),
    running({ sessionIds = false } = {}) {
      const ids = [];
      for (const entry of owners.values()) for (const [sid, session] of entry.sessions) {
        const record = entry.records.get(sid);
        if (record?.closed || !(record?.closing || session.busy || session.currentId || session.pendingCount || entry.stopping?.has(session))) continue;
        // sid addresses the executor connection. The CLI can assign a different ID at session.ready.
        const id = sessionIds ? record?.sessionId : sid;
        if (id) ids.push(id);
      }
      return ids;
    },
    shutdown() { clearInterval(sweepTimer); for (const entry of owners.values()) for (const session of entry.sessions.values()) { try { session.stop(); } catch {} } },
  };
}
module.exports = { createExecutionRuntime, backgroundSnapshot };
