const { Worker } = require('worker_threads');
function createHistoryWorker(serverPath, { env = process.env, timeoutMs = 60000, maxOldGenerationSizeMb = 512, onRestart = null } = {}) {
  let worker, sequence = 0, restarts = 0, lastRestartAt = 0;
  const pending = new Map(), cache = new Map(), reads = new Map();
  function start() {
    if (worker) return;
    const current = worker = new Worker(serverPath, {
      workerData: { myAgentsHistory: true },
      argv: [],
      env,
      resourceLimits: { maxOldGenerationSizeMb, maxYoungGenerationSizeMb: 64 },
    });
    current.on('message', ({ id, value, error, status }) => {
      const item = pending.get(id); if (!item) return;
      pending.delete(id); clearTimeout(item.timer);
      error ? item.reject(Object.assign(new Error(error), { status })) : item.resolve(value);
      if (!pending.size) current.unref();
    });
    const fail = error => {
      if (worker === current) { worker = null; restarts++; lastRestartAt = Date.now(); onRestart?.(error); }
      for (const item of pending.values()) { clearTimeout(item.timer); item.reject(error); }
      pending.clear();
    };
    current.on('error', fail); current.on('exit', code => fail(new Error(`History worker exited (${code})`)));
    current.unref();
  }
  const read = (type, input, { cache: retain = true } = {}) => {
    const ttl = type === 'search' ? 10000 : 2000;
    const key = JSON.stringify([type, input]), hit = cache.get(key);
    if (hit && Date.now() - hit.at < ttl) return Promise.resolve(hit.value);
    if (reads.has(key)) return reads.get(key);
    start();
    const current = worker;
    const id = ++sequence;
    const request = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('History processing timed out'));
        // Terminate wedged worker so runaway scans cannot hold CPU/memory forever.
        if (worker === current) { worker = null; restarts++; lastRestartAt = Date.now(); onRestart?.(new Error('timeout')); current.terminate().catch(() => {}); }
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer }); current.ref(); current.postMessage({ id, type, input });
    }).then(value => {
      if (retain && key.length < 4096) {
        cache.delete(key);
        cache.set(key, { at: Date.now(), value });
        while (cache.size > 40) cache.delete(cache.keys().next().value);
      }
      return value;
    }).finally(() => reads.delete(key));
    reads.set(key, request); return request;
  };
  return {
    read,
    clearCache: () => cache.clear(),
    status: () => ({ alive: !!worker, pending: pending.size, restarts, lastRestartAt }),
    close: () => { const current = worker; worker = null; return current?.terminate(); },
  };
}
module.exports = { createHistoryWorker };
