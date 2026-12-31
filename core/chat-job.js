// Browser connections subscribe to a job; closing a tab does not stop the CLI.
const { projectStandardEvent, makeInitEvent, createSubtaskTracker } = require('./standard-events');
const { upstreamWait } = require('../conversation-state');

function eventFrame(meta, format, event, data, seq) {
  if (format === 'standard') {
    const projected = projectStandardEvent({ event, data, seq }, meta);
    if (!projected) return '';
    event = projected.event; data = projected;
  }
  const id = seq ? `id: ${meta.jobId ? meta.jobId + ':' : ''}${seq}\n` : '';
  return `${id}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function createChatJob(meta, { journal = null, recovered = false, eventLimit = 5000, maxEventBytes = 4 * 1024 * 1024 } = {}) {
  const events = [], subscribers = new Map(), listeners = new Set(), started = new Map();
  let closed = recovered, eventBytes = 0, truncated = false;
  let sequence = 0, journalHealthy = !!journal, persistenceError = '', lastEventAt = Date.now();
  // Every accepted turn must end with done, error or stopped. Track the ones still open so a
  // closing job or a silent engine can end them explicitly instead of leaving cards spinning.
  const open = new Map(), pendingPermissions = new Set(), subtasks = createSubtaskTracker();
  const waits = new Map(), queued = new Map();
  const track = (event, data) => {
    const id = data.messageId || data.id;
    if (event === 'stopped' || event === 'end' || event === 'idle') waits.clear();
    else if (id && open.has(id)) {
      const wait = upstreamWait(waits.get(id), event, data);
      if (wait) waits.set(id, wait);
      else if (waits.size) waits.delete(id);
    }
    subtasks.apply(event, data);
    if (event === 'permission' && data.id) pendingPermissions.add(data.id);
    else if (event === 'permission_resolved' && data.id) pendingPermissions.delete(data.id);
    else if (event === 'stopped' || event === 'end') pendingPermissions.clear();
    if (event === 'input' && id) {
      open.set(id, Date.parse(data.timestamp) || Date.now());
      queued.set(id, { id, prompt:data.prompt || '', imageCount:data.images?.length || 0 });
    }
    else if (event === 'turn') {
      if (id && !open.has(id)) open.set(id, Date.parse(data.timestamp) || Date.now());
      queued.delete(id);
    }
    else if (event === 'stopped' || event === 'end') { queued.clear(); open.clear(); }
    else if (event === 'done' || event === 'error') {
      if (data.autonomous && !id) return; // A CLI wakeup has no pending user input to settle.
      // Some engines emit both error and done for one ID. Never consume the
      // next queued input when that terminal event is duplicated.
      const finished = id || open.keys().next().value;
      queued.delete(finished);
      open.delete(finished); waits.delete(finished); started.delete(finished);
    }
  };
  const frame = (format, event, data, seq) => eventFrame(meta, format, event, data, seq);
  const readers = new Set();
  // Pull subscriptions have no output queue. Every reader owns only a cursor;
  // wake it on the next publish or heartbeat and re-read a bounded page.
  async function page(after, wait = false) {
    if (!Number.isSafeInteger(after) || after < 0 || after > sequence) throw Object.assign(Error('事件游标无效'), {status:409});
    if (wait && after === sequence && !closed) {
      if (readers.size >= 128) throw Object.assign(Error('此任务订阅过多'), {status:503});
      await new Promise(resolve => {
        const wake = () => { clearTimeout(timer); readers.delete(wake); resolve(); };
        const timer = setTimeout(wake, 10000); timer.unref?.(); readers.add(wake);
      });
    }
    const rows = after === sequence ? [] : journalHealthy ? journal.read(after, 128) : memoryPage(after);
    if (after < sequence && (!rows.length || after + 1 !== rows[0].seq)) {
      throw Object.assign(Error('执行日志缺失，请重新核对会话'), {status:409});
    }
    return { rows, sequence, closed };
  }
  // Keep compact text for the UI, but retain chunk boundaries for exact
  // cursor replay if the journal fails. Never expose a mutable tail to RPC.
  const textEnds = new WeakMap();
  function memoryPage(after) {
    const rows = [];
    for (const row of events) {
      if (row.seq <= after) continue;
      const ends = textEnds.get(row);
      if (!ends) rows.push({event:row.event, data:{...row.data}, seq:row.seq});
      else {
        const first = row.seq - ends.length + 1;
        for (let i = Math.max(0, after + 1 - first); i < ends.length && rows.length < 128; i++) {
          const data = {...row.data, text:row.data.text.slice(ends[i-1] || 0, ends[i])};
          if (i) { delete data.codexPhase; delete data.claudeMessageStart; delete data.workMessageStart; } // Only the first delta starts an assistant item.
          rows.push({event:row.event, seq:first+i, data});
        }
      }
      if (rows.length === 128) break;
    }
    return rows;
  }
  // Read one page at a time; never hold the whole journal for each tab.
  function* replayFrames(after, displayMeta, format) {
    const end = sequence;
    const disk = (after !== null || truncated) && journalHealthy;
    const snapshot = disk ? null : events.slice();
    // Live text is coalesced in place, so freeze the only mutable tail.
    if (snapshot?.at(-1)?.event === 'text') {
      const last = snapshot.at(-1);
      snapshot[snapshot.length - 1] = { ...last, data:{ ...last.data } };
    }
    yield format === 'standard' ? frame('raw', 'init', makeInitEvent(displayMeta)) : frame('raw', 'meta', displayMeta);
    let lastEvent, cursor = after || 0;
    do {
      const page = disk ? journal.read(cursor, 128) : snapshot;
      const before = cursor;
      for (const row of page) {
        if (row.seq <= cursor || row.seq > end) continue;
        cursor = row.seq; lastEvent = row.event;
        yield frame(format, row.event, row.data, row.seq);
      }
      if (!disk || cursor === before) break;
    } while (cursor < end);
    if (format !== 'standard') yield frame('raw', 'replay_end', {});
    if (closed && lastEvent !== 'end' && end === sequence) yield frame(format, 'end', {});
  }
  function subscribe(res, after = null, displayMeta = meta, { format = 'raw' } = {}) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.socket?.setNoDelay(true); res.flushHeaders?.();
    const replay = replayFrames(after, displayMeta, format);
    const queue = [];
    let drainTimer, replaying = true, blocked = false, bytes = 0, ended = closed, disposed = false;
    const heartbeat = setInterval(() => {
      if (!blocked && !replaying && !disposed && !res.destroyed) send(': keep-alive\n\n');
    }, 15000);
    heartbeat.unref();
    function cleanup() {
      if (disposed) return;
      disposed = true; clearTimeout(drainTimer); clearInterval(heartbeat); subscribers.delete(res);
      res.off?.('close', cleanup); res.off?.('drain', pump); queue.length = 0; replay.return();
    }
    function disconnect() { cleanup(); res.destroy(); }
    function send(text) {
      if (!text || disposed) return;
      let writable;
      try { writable = res.write(text); } catch { return disconnect(); }
      if (!disposed && writable === false) {
        drainTimer = setTimeout(disconnect, 30000);
        drainTimer.unref?.();
        blocked = true;
        res.once('drain', pump);
      }
    }
    function pump() {
      if (disposed || res.destroyed || res.writableEnded) return cleanup();
      clearTimeout(drainTimer); blocked = false;
      let budget = 128;
      while (!disposed && replaying && !blocked && budget-- > 0) {
        let item;
        try { item = replay.next(); } catch { return disconnect(); }
        if (item.done) { replaying = false; break; }
        send(item.value);
      }
      if (blocked || disposed) return;
      if (replaying) return void setImmediate(pump);
      while (queue.length && !blocked) {
        const text = queue.shift(); bytes -= Buffer.byteLength(text); send(text);
      }
      if (!disposed && ended && !queue.length) { cleanup(); res.end(); }
    }
    res.on('close', cleanup);
    if (!closed) subscribers.set(res, {
      push(event, data, seq) {
        const text = frame(format, event, data, seq);
        if (!text) return;
        if (!blocked && !replaying) return send(text);
        bytes += Buffer.byteLength(text);
        // A lagging client must resume by cursor, not grow the panel heap.
        if (bytes > 1024 * 1024 || queue.length >= 1024) { cleanup(); res.destroy(); return; }
        queue.push(text);
      },
      finish() { ended = true; if (!replaying && !queue.length) { cleanup(); res.end(); } },
    });
    pump();
  }
  const sizeOf = item => { try { return Buffer.byteLength(JSON.stringify(item.data)); } catch { return 256; } };
  const remember = (event, data, seq) => {
    sequence = Math.max(sequence, seq);
    const last = events[events.length - 1];
    if (event === 'text' && !data.codexPhase && !data.claudeMessageStart && !data.workMessageStart && last?.event === 'text' && last.data.messageId === data.messageId &&
        last.seq + 1 === seq && (textEnds.get(last)?.length || 1) < 128) {
      const added = Buffer.byteLength(String(data.text || '')) + 8;
      const ends = textEnds.get(last) || [(last.data.text || '').length];
      last.data.text = (last.data.text || '') + (data.text || '');
      ends.push(last.data.text.length);
      textEnds.set(last, ends);
      last.seq = seq;
      last._bytes = (last._bytes || 0) + added;
      eventBytes += added;
    } else {
      const item = { event, data: { ...data }, seq };
      item._bytes = sizeOf(item);
      events.push(item);
      eventBytes += item._bytes;
    }
    while (events.length > eventLimit || (eventBytes > maxEventBytes && events.length > 1)) {
      const dropped = events.shift();
      eventBytes = Math.max(0, eventBytes - (dropped?._bytes || 0));
      truncated = true;
    }
  };
  if (recovered && journal) {
    for (;;) {
      const before = sequence;
      for (const row of journal.read(before, 128)) {
        if (row.seq <= sequence) continue;
        remember(row.event, row.data, row.seq); track(row.event, row.data);
      }
      if (sequence === before) break;
    }
  }
  return {
    meta,
    events,
    page, hasPermission: id => pendingPermissions.has(id),
    get sequence() { return sequence; },
    get closed() { return closed; },
    get persistenceError() { return persistenceError; },
    get lastEventAt() { return lastEventAt; },
    openTurns: () => [...open.keys()],
    queuedInputs: () => closed || meta.nativeAttached ? [] : [...queued.values()],
    turnStartedAt: id => open.has(id) ? started.get(id) || open.get(id) : undefined,
    upstreamWait: id => !closed && open.has(id) ? waits.get(id) : undefined,
    activeBlockingTasks: () => subtasks.list(),
    canComplete: () => !subtasks.hasBlocking && pendingPermissions.size === 0,
    // Ends every open turn with an error; used when the run can no longer finish them.
    // Queued inputs that never reached the engine are reported separately: they did not run, so
    // the IM side can safely deliver them again instead of showing a failure.
    abandon(reason) { for (const messageId of [...open.keys()]) this.publish('error', started.has(messageId) ? { messageId, error: reason, abandoned: true } : { messageId, error: '这条消息排在上一轮之后，还没开始执行连接就中断了，未执行', abandoned: true, notStarted: true }); },
    publish(event, data) {
      if (closed) return;
      data = { ...data, timestamp: data.timestamp || new Date().toISOString() };
      const id = data.messageId || data.id;
      if (event === 'turn' && id) started.set(id, Date.parse(data.timestamp));
      if (event === 'done' && started.has(id) && data.durationMs === undefined) data.durationMs = Math.max(0, Date.parse(data.timestamp) - started.get(id));
      let seq;
      try { seq = journalHealthy ? journal.append(event, data) : ++sequence; }
      catch (error) {
        journalHealthy = false; persistenceError = error.code || 'WRITE_FAILED';
        const warning = { kind: 'storage_error', messageId: data.messageId || data.id, warning: '磁盘写入失败，任务进度暂保留在内存；请保留原会话并检查磁盘空间', timestamp: new Date().toISOString() }, warningSeq = ++sequence;
        remember('warning', warning, warningSeq);
        for (const sub of subscribers.values()) sub.push('warning', warning, warningSeq);
        for (const listener of listeners) { try { listener('warning', warning); } catch {} }
        seq = ++sequence;
      }
      remember(event, data, seq); track(event, data);
      for (const wake of readers) wake();
      lastEventAt = Date.now();
      for (const sub of subscribers.values()) sub.push(event, data, seq);
      for (const listener of listeners) { try { listener(event, data); } catch {} }
    },
    subscribe,
    listen(listener) {
      for (const item of events) listener(item.event, item.data);
      if (!closed) listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close() {
      if (closed) return;
      this.abandon('会话连接已结束，本轮没有收到完成结果；请查看最近对话核对后再继续');
      this.publish('end', {}); closed = true;
      for (const sub of subscribers.values()) sub.finish();
      subscribers.clear();
      listeners.clear();
    },
  };
}
function parseCursor(value, jobId) {
  const raw = String(value || ''); if (/^\d+$/.test(raw)) return Number(raw);
  const colon = raw.lastIndexOf(':'); return colon > 0 && raw.slice(0, colon) === jobId && /^\d+$/.test(raw.slice(colon + 1)) ? Number(raw.slice(colon + 1)) : null;
}
module.exports = { createChatJob, parseCursor, eventFrame };
