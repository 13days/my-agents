// IM follow-ups can arrive at a panel that does not own the running session:
// another panel started the job and holds the only live connection to the
// executor, which refuses a second claim for the same session. The IM panel
// forwards the turn to the owning panel and mirrors its events back.
const crypto = require('crypto');

// Owning side: queue watched events per subscription until the IM panel polls.
function createWatchHost({ watch, isClosed, ttlMs = 60000, maxQueue = 5000 }) {
  const subs = new Map();
  const drop = id => { const sub = subs.get(id); if (!sub) return; subs.delete(id); try { sub.unsub?.(); } catch {} };
  const sweep = () => { const now = Date.now(); for (const [id, sub] of subs) if (now - sub.touched > ttlMs) drop(id); };
  return {
    open(sessionId) {
      sweep();
      const id = crypto.randomUUID(), sub = { sessionId, queue: [], touched: Date.now(), overflow: false, unsub: null };
      subs.set(id, sub);
      sub.unsub = watch(sessionId, (event, data) => {
        if (sub.queue.length >= maxQueue) { sub.overflow = true; return; }
        sub.queue.push([event, data]);
      });
      return { id };
    },
    poll(id) {
      const sub = subs.get(id);
      if (!sub) return { events: [], closed: true };
      sub.touched = Date.now();
      const events = sub.queue.splice(0);
      const closed = isClosed(sub.sessionId);
      if (closed) drop(id);
      return { events, closed, overflow: sub.overflow };
    },
    close(id) { drop(id); return { ok: true }; },
    size: () => subs.size,
  };
}

// IM side: find the panel running the session, forward the turn, mirror events.
function createRemoteIMTurns({ peers, call, ownerOf = () => '', intervalMs = 1000, probeTimeout = 3000, sendTimeout = 15000, log = console }) {
  const owners = new Map();
  // The replicated ownership table answers without a round trip; probing every panel covers the
  // second or so before a newly started run appears in it.
  async function findOwner(sessionId) {
    const known = ownerOf(sessionId);
    if (known) return known;
    const results = await Promise.all(peers().map(id => call(id, 'sessions.imLive', { sessionId }, { timeout: probeTimeout }).then(r => r?.busy ? id : null, () => null)));
    return results.find(Boolean) || null;
  }
  return {
    // Returns null when no other panel is running this session.
    async submit(input) {
      if (!input.sessionId) return null;
      const owner = await findOwner(input.sessionId);
      if (!owner) return null;
      const result = await call(owner, 'sessions.imSend', { input }, { timeout: sendTimeout });
      owners.set(result.sessionId || input.sessionId, owner);
      if (result.sessionId && result.sessionId !== input.sessionId) owners.set(input.sessionId, owner);
      while (owners.size > 200) owners.delete(owners.keys().next().value);
      return result;
    },
    owner: sessionId => owners.get(sessionId) || null,
    async setEffort(sessionId, { jobId, effort }) {
      const owner = await findOwner(sessionId);
      return owner ? call(owner, 'sessions.imEffort', { sessionId, jobId, effort }, { timeout:8000 }) : null;
    },
    async stop(sessionId, input = {}) {
      if (!sessionId) return false;
      const owner = await findOwner(sessionId);
      if (!owner) return false;
      const res = await call(owner, 'sessions.imStop', { sessionId, input }, { timeout: 8000 }).catch(() => null);
      return !!res?.stopped;
    },
    watch(sessionId, listener, { onEnd } = {}) {
      const owner = owners.get(sessionId);
      if (!owner) throw new Error('任务未启动或已结束');
      let stopped = false, subId = null, timer = null, failures = 0;
      const finish = () => { stopped = true; clearTimeout(timer); if (subId) call(owner, 'sessions.watchClose', { id: subId }, { timeout: 5000 }).catch(() => {}); };
      const tick = async () => {
        if (stopped) return;
        try {
          const { events = [], closed } = await call(owner, 'sessions.watchPoll', { id: subId }, { timeout: 10000 });
          failures = 0;
          for (const [event, data] of events) { if (stopped) return; try { listener(event, data); } catch (error) { log.warn?.(error.message); } }
          if (closed) { stopped = true; owners.delete(sessionId); try { onEnd?.(); } catch {} return; }
        } catch (error) {
          if (++failures >= 30) { log.warn?.(`远程任务事件同步中断：${error.message}`); stopped = true; try { onEnd?.(); } catch {} return; }
        }
        timer = setTimeout(tick, intervalMs); timer.unref?.();
      };
      call(owner, 'sessions.watchOpen', { sessionId }, { timeout: 10000 })
        .then(({ id }) => { subId = id; if (stopped) finish(); else tick(); })
        .catch(error => { log.warn?.(`无法同步远程任务事件：${error.message}`); try { onEnd?.(); } catch {} });
      return finish;
    },
  };
}

module.exports = { createWatchHost, createRemoteIMTurns };
