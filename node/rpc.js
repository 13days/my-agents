const crypto = require('crypto');
const disconnected = () => Object.assign(new Error('节点连接已断开'), { code: 'NODE_DISCONNECTED', status: 503 });
// Minimal JSON-RPC 2.0 peer over any message transport. Both sides can call
// and notify. A transport is { send(text), onMessage(fn), onClose(fn), close() }.
function createPeer(transport, { timeoutMs = 30000 } = {}) {
  const pending = new Map(), handlers = new Map(), listeners = new Map(), closeListeners = [];
  let nextId = 1, closed = false, chunked = false;
  // Per-connection progress only, not a receipt for any other request.
  let lastReplyId = 0;
  const fragments = new Map();
  let bufferedBytes = 0, queuedBytes = 0, queuedCount = 0, sending = Promise.resolve();
  const CHUNK = 128 * 1024, MAX_BYTES = 64 * 1024 * 1024;

  // Only a stream with outstanding fragments needs a queue. A heartbeat,
  // unrelated session or stop RPC must never queue behind that stream.
  const tails = new Map();
  let burst = 0;
  function cleanup(request) {
    clearTimeout(request.timer);
    if (request.signal) request.signal.removeEventListener('abort', request.abort);
  }
  function cancel(id, request, error) {
    if (!pending.delete(id)) return;
    cleanup(request);
    if (!request.started) error.delivery = 'not_sent';
    request.reject(error);
  }
  function streamKey(method, params) {
    if (params?.sid && method?.startsWith('session.') && method !== 'session.stop') return 's:' + params.sid;
    if (params?.rid && method?.startsWith('relay.') && method !== 'relay.abort') return 'r:' + params.rid;
  }
  const write = (message, request, stream = message) => {
    if (closed) return;
    const text = JSON.stringify({ jsonrpc: '2.0', ...message });
    const bytes = Buffer.byteLength(text);
    const split = bytes > CHUNK && chunked;
    const key = (split || tails.size) && streamKey(stream.method, stream.params);
    const previous = key && tails.get(key);
    if (bytes > MAX_BYTES) throw Object.assign(new Error('RPC 请求超过 64 MiB'), { status: 413 });
    if (!chunked && bytes > 6 * 1024 * 1024) throw Object.assign(new Error('节点不支持大请求分块，请更新该节点'), { status: 413 });
    if (!split && !previous) {
      if (request) request.started = true;
      return transport.send(text);
    }
    return enqueue(text, bytes, split, key, previous, request, message.id);
  };
  // Keep async closures, fragment bookkeeping and the request body off the
  // ordinary (small frame) send path. Queued calls retain only serialized data.
  function enqueue(text, bytes, split, key, previous, request, requestId) {
    if (queuedCount >= 8192 || queuedBytes + bytes > MAX_BYTES) {
      // Losing an ordered notification would silently advance the replay cursor.
      if (!request && key) transport.close();
      throw Object.assign(new Error('RPC 数据发送队列已满，请稍后重试'), { status: 429 });
    }
    queuedCount++; queuedBytes += bytes;
    const cancelled = () => closed || (request && !pending.has(requestId));
    const send = async () => {
      if (cancelled()) return;
      if (!split && ++burst % 128 === 0) await new Promise(resolve => setImmediate(resolve));
      const total = split ? Math.ceil(text.length / CHUNK) : 1;
      const id = split && crypto.randomUUID();
      for (let part = 0; part < total; part++) {
        while (!cancelled() && transport.bufferedBytes > 256 * 1024) await new Promise(resolve => setTimeout(resolve, 5));
        if (cancelled()) {
          if (part && !closed) transport.send(JSON.stringify({ jsonrpc:'2.0', method:'$discard', params:{ id } }));
          return;
        }
        if (request) request.started = true;
        transport.send(split ? JSON.stringify({ jsonrpc:'2.0', method:'$fragment', params:{ id, part, total, text:text.slice(part * CHUNK, (part + 1) * CHUNK) } }) : text);
        if (part + 1 < total) await new Promise(resolve => setImmediate(resolve));
      }
    };
    // Serialize fragmented frames to respect the receiver's reassembly budget.
    const barrier = split ? (previous ? Promise.all([previous, sending]) : sending) : previous;
    const task = barrier.then(send).catch(error => {
      if (request && pending.delete(requestId)) { cleanup(request); request.reject(error); }
      else if (!closed) transport.close();
    }).finally(() => {
      queuedCount--; queuedBytes -= bytes;
      if (key && tails.get(key) === task) tails.delete(key);
    });
    if (split) sending = task;
    if (key) tails.set(key, task);
    return task;
  }
  function fail(message, error) {
    const data = error?.status ? { data: { status:error.status } } : {};
    if (data.data && ['not_sent','unknown'].includes(error.delivery)) data.data.delivery = error.delivery;
    try { write({ id:message.id, error: { message:error?.message || String(error), ...data } }, null, message); }
    catch { transport.close(); }
  }

  transport.onMessage(async text => {
    let message;
    try { message = JSON.parse(text); } catch { return; }
    if (!message || typeof message !== 'object') return;
    if (message.method === '$capabilities') { chunked = message.params?.chunks === true; return; }
    if (message.method === '$discard') {
      const id = message.params?.id, item = fragments.get(id);
      if (item) { clearTimeout(item.timer); fragments.delete(id); bufferedBytes -= item.bytes; }
      return;
    }
    if (message.method === '$fragment') {
      const { id, part, total, text: body } = message.params || {};
      if (typeof id !== 'string' || id.length > 80 || !Number.isInteger(part) || !Number.isInteger(total) || part < 0 || part >= total || total > 512 || typeof body !== 'string' || body.length > CHUNK) return;
      let item = fragments.get(id);
      if (!item) {
        if (part !== 0 || fragments.size >= 8) return;
        item = { parts: [], bytes: 0, total, timer: setTimeout(() => { if (fragments.delete(id)) bufferedBytes -= item.bytes; }, 30000) }; item.timer.unref?.(); fragments.set(id, item);
      }
      if (part !== item.parts.length || total !== item.total) return;
      const bytes = Buffer.byteLength(body);
      if (bufferedBytes + bytes > MAX_BYTES) { fragments.delete(id); clearTimeout(item.timer); bufferedBytes -= item.bytes; return; }
      clearTimeout(item.timer); item.timer = setTimeout(() => { if (fragments.delete(id)) bufferedBytes -= item.bytes; }, 30000); item.timer.unref?.();
      item.parts.push(body); item.bytes += bytes; bufferedBytes += bytes;
      if (item.parts.length !== total) return;
      fragments.delete(id); clearTimeout(item.timer); bufferedBytes -= item.bytes;
      try { message = JSON.parse(item.parts.join('')); } catch { return; }
      if (!message || typeof message !== 'object' || message.method === '$fragment') return;
    }
    if (message.method && message.id !== undefined) {
      const handler = handlers.get(message.method);
      if (!handler) return fail(message, new Error(`未知方法：${message.method}`));
      try { write({ id: message.id, result: (await handler(message.params || {})) ?? null }, null, message); }
      catch (e) { fail(message, e); }
    } else if (message.method) {
      for (const listener of listeners.get(message.method) || []) { try { listener(message.params || {}); } catch {} }
    } else if (pending.has(message.id)) {
      const request = pending.get(message.id);
      if (request.started && (Object.hasOwn(message, 'result') || message.error?.message)) {
        lastReplyId = Math.max(lastReplyId, message.id);
      }
      pending.delete(message.id); cleanup(request);
      const { resolve, reject } = request;
      if (message.error) {
        const { status, delivery } = message.error.data || {};
        const error = new Error(message.error.message);
        if (status) error.status = status;
        if (delivery === 'not_sent' || delivery === 'unknown') error.delivery = delivery;
        reject(error);
      } else resolve(message.result);
    }
  });
  transport.onClose(() => {
    if (closed) return;
    closed = true;
    for (const request of pending.values()) { cleanup(request); request.reject(request.started ? disconnected() : Object.assign(disconnected(), { delivery:'not_sent' })); }
    pending.clear();
    for (const item of fragments.values()) clearTimeout(item.timer); fragments.clear(); bufferedBytes = 0;
    for (const listener of closeListeners) { try { listener(); } catch {} }
  });

  queueMicrotask(() => { if (!closed) write({ method: '$capabilities', params: { chunks: true } }); });
  return {
    get lastRequestId() { return nextId - 1; },
    get lastReplyId() { return lastReplyId; },
    call(method, params = {}, { timeout = timeoutMs, signal } = {}) {
      if (closed) return Promise.reject(Object.assign(disconnected(), { delivery:'not_sent' }));
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const request = { resolve, reject, started:false, signal, timer:null };
        if (timeout) {
          request.timer = setTimeout(() => cancel(id, request, Object.assign(new Error(`节点响应超时：${method}`), { code:'NODE_TIMEOUT', status:503 })), timeout);
          request.timer.unref?.();
        }
        pending.set(id, request);
        if (signal) {
          request.abort = () => cancel(id, request, Object.assign(new Error('节点请求已取消'), { code:'NODE_CANCELLED', status:409 }));
          if (signal.aborted) return request.abort();
          signal.addEventListener('abort', request.abort, { once:true });
        }
        try { write({ id, method, params }, request); } catch (error) { cancel(id, request, error); }
      });
    },
    notify: (method, params = {}) => write({ method, params }),
    handle(method, fn) { handlers.set(method, fn); return this; },
    on(method, fn) { if (!listeners.has(method)) listeners.set(method, []); listeners.get(method).push(fn); return this; },
    onClose(fn) { if (closed) fn(); else closeListeners.push(fn); },
    close() { transport.close(); },
    get closed() { return closed; },
    get bufferedBytes() { return transport.bufferedBytes || 0; },
  };
}
module.exports = { createPeer };
