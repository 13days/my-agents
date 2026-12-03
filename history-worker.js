const { Worker } = require('worker_threads');

function createHistoryWorker(serverPath, { env = process.env, timeoutMs = 60000, maxOldGenerationSizeMb = 512, onRestart = null } = {}) {
  let active = null, sequence = 0, restarts = 0, lastRestartAt = 0;
  const cache = new Map();

  function retire(current, error, restarting) {
    if (active !== current) return;
    active = null;
    for (const { timer, reject } of current.pending.values()) {
      clearTimeout(timer);
      reject(error);
    }
    current.pending.clear();
    current.reads.clear();
    if (restarting) {
      restarts++;
      lastRestartAt = Date.now();
      onRestart?.(error);
    }
  }

  function start() {
    const thread = new Worker(serverPath, {
      workerData: { myAgentsHistory: true }, argv: [], env,
      resourceLimits: { maxOldGenerationSizeMb, maxYoungGenerationSizeMb: 64 },
    });
    const current = active = { thread, pending: new Map(), reads: new Map() };
    thread.on('message', ({ id, value, error, status }) => {
      const item = current.pending.get(id);
      if (!item) return;
      current.pending.delete(id);
      clearTimeout(item.timer);
      if (error) item.reject(Object.assign(new Error(error), { status }));
      else item.resolve(value);
      if (!current.pending.size) thread.unref();
    });
    thread.on('error', error => retire(current, error, true));
    thread.on('exit', code => retire(current, new Error(`History worker exited (${code})`), true));
    thread.unref();
    return current;
  }

  function read(type, input, { cache: retain = true } = {}) {
    const ttl = type === 'search' ? 10000 : 2000;
    const key = JSON.stringify([type, input]);
    const hit = retain && cache.get(key);
    if (hit && Date.now() - hit.at < ttl) return Promise.resolve(hit.value);
    const current = active || start();
    if (current.reads.has(key)) return current.reads.get(key);
    const id = ++sequence;
    const request = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        retire(current, new Error('History processing timed out'), true);
        current.thread.terminate().catch(() => {});
      }, timeoutMs);
      current.pending.set(id, { resolve, reject, timer });
      current.thread.ref();
      try { current.thread.postMessage({ id, type, input }); }
      catch (error) {
        clearTimeout(timer);
        current.pending.delete(id);
        if (!current.pending.size) current.thread.unref();
        reject(error);
      }
    }).then(value => {
      if (retain && key.length < 4096) {
        cache.delete(key);
        cache.set(key, { at: Date.now(), value });
        while (cache.size > 40) cache.delete(cache.keys().next().value);
      }
      return value;
    }).finally(() => current.reads.delete(key));
    current.reads.set(key, request);
    return request;
  }

  return {
    read, clearCache: () => cache.clear(),
    status: () => ({ alive: !!active, pending: active?.pending.size || 0, restarts, lastRestartAt }),
    close() {
      if (!active) return;
      const current = active;
      retire(current, new Error('History worker closed'), false);
      return current.thread.terminate();
    },
  };
}
module.exports = { createHistoryWorker };
