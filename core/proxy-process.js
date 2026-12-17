'use strict';
const { fork } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
const { buildInfo } = require('./build-info');
const PROTOCOL = 1;

// Only a resolved HTTP attempt crosses this inherited IPC channel. In particular,
// never start a second account pool, copy the panel environment or bind a port.
function workerEnv() {
  const keys = ['PATH', 'SystemRoot', 'MY_AGENTS_BUILD_COMMIT', 'NODE_EXTRA_CA_CERTS',
    'NODE_USE_SYSTEM_CA', 'SSL_CERT_DIR', 'SSL_CERT_FILE', 'NODE_USE_ENV_PROXY'];
  if (process.env.NODE_USE_ENV_PROXY === '1') {
    keys.push('HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy');
  }
  return Object.fromEntries(keys.filter(k => process.env[k] != null).map(k => [k, process.env[k]]));
}
const FRAME = 128 * 1024;
const unavailable = () => Object.assign(new Error('模型代理暂不可用'), { code: 'ERR_PROXY_UNAVAILABLE', delivery: 'not_sent' });
const busy = () => Object.assign(new Error('模型代理正在排空或仍有请求'), { code: 'ERR_PROXY_BUSY', status: 409 });

function createProxyProcess({ maxActive = 64, startupTimeoutMs = 10000, drainTimeoutMs = 30000,
  workerPath = require.resolve('./proxy-process-worker') } = {}) {
  let worker, generation = 0, sequence = 0, failures = 0, retryTimer, lastError;
  let draining = false, stopped = false, onIdle;
  const active = new Map();

  function processStatus() {
    const ready = !!worker?.build && !worker.lost && !draining;
    const state = draining ? 'draining' : stopped ? 'stopped' : ready ? 'ready'
      : lastError ? 'failed' : worker ? 'starting' : 'idle';
    return { pid: worker?.child.pid || null, ready, state, failed: !!lastError, generation,
      build: worker?.build || null, protocol: PROTOCOL, lastError, active: active.size, maxActive, draining };
  }

  function recover() {
    if (stopped || draining || worker || retryTimer) return;
    retryTimer = setTimeout(() => { retryTimer = null; start().catch(() => {}); },
      Math.min(30000, 100 * 2 ** Math.min(failures - 1, 9)));
    retryTimer.unref();
  }

  function launch(expected) {
    generation++;
    const child = fork(workerPath, [], {
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced',
      execArgv: [], env: workerEnv(),
    });
    const current = worker = { child };
    let resolveStart, rejectStart, resolveExit;
    current.started = new Promise((resolve, reject) => { resolveStart = resolve; rejectStart = reject; });
    current.exited = new Promise(resolve => { resolveExit = resolve; });
    const timer = setTimeout(() => lost('模型代理启动超时'), startupTimeoutMs);
    function lost(reason = '模型代理进程已断开') {
      if (current.lost || current.closing) return;
      current.lost = true;
      clearTimeout(timer);
      failures++;
      lastError = reason;
      rejectStart(Object.assign(unavailable(), { message: reason }));
      // Even if no socket/headers acknowledgement made it back, the provider
      // may have received this POST. Never migrate attempts to a new worker.
      for (const attempt of active.values()) attempt.lost();
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
    current.send = message => {
      if (current.lost || current.closing) return;
      // false means queued, NOT rejected. Per-attempt credits bound the queue.
      try { child.send(message, error => { if (error) lost(); }); }
      catch { lost(); }
    };
    child.on('error', () => lost());
    child.once('disconnect', lost);
    // A parent-initiated disconnect need not emit close after exit. Failed
    // spawns, conversely, may emit close without ever emitting exit.
    function exited() {
      if (worker !== current) return;
      clearTimeout(timer);
      lost();
      rejectStart(unavailable());
      worker = null;
      resolveExit();
      if (!current.closing) recover();
    }
    child.once('exit', exited);
    child.once('close', exited);
    child.on('message', message => {
      if (current !== worker || current.lost || current.closing) return;
      if (!current.build) {
        if (message?.type !== 'ready' || message.protocol !== PROTOCOL ||
            message.build?.protocolVersion !== buildInfo.protocolVersion || (expected && message.build.gitCommit !== expected)) return lost('模型代理协议版本不匹配');
        clearTimeout(timer);
        lastError = null;
        setTimeout(() => { if (worker === current && !current.lost) failures = 0; }, 30000).unref();
        current.build = Object.freeze(message.build);
        if (!active.size) child.unref();
        resolveStart(processStatus());
      } else active.get(message.id)?.receive(message);
    });
    // Don't hold a standalone caller open just for an idle helper. The worker
    // tears down its sockets on IPC EOF, including abrupt parent termination.
    child.channel?.unref();
    return current;
  }

  async function start(expected) {
    if (draining) throw busy();
    stopped = false;
    if (worker?.lost) throw unavailable();
    if (worker?.build) return processStatus();
    if (worker) return worker.started;
    clearTimeout(retryTimer); retryTimer = null;
    try { return launch(expected).started; }
    catch { failures++; lastError = '模型代理启动失败'; recover(); throw unavailable(); }
  }

  // Deliberately narrow ClientRequest subset: adapters already have a bounded,
  // transformed Buffer and call end(body) once. Never serialize it all at once.
  function request(options, onResponse) {
    const req = new EventEmitter();
    const id = ++sequence;
    let owner, dispatched = false, body, offset = 0, response, credits = 0;
    function release() {
      if (!active.delete(id)) return false;
      body = null;
      if (!active.size) {
        if (owner?.build) owner.child.unref();
        onIdle?.();
      }
      return true;
    }
    function fail(error) {
      if (!release()) return;
      if (response) response.destroy(error);
      else req.emit('error', error);
    }
    function lost() {
      fail(dispatched ? Object.assign(new Error('模型代理连接中断，投递结果未知'),
        { code: 'ERR_PROXY_DISCONNECTED', delivery: 'unknown' }) : unavailable());
    }
    function upload() {
      const chunk = body.subarray(offset, offset + FRAME);
      offset += chunk.length;
      const last = offset === body.length;
      if (last) body = null;
      const first = !dispatched;
      dispatched = true;
      owner.send({ type: first ? 'open' : 'upload', id, options: first ? options : undefined, chunk, last });
    }
    function receive(message) {
      switch (message.type) {
        case 'more': return upload();
        case 'headers':
          req.connected = true;
          response = new Readable({
            highWaterMark: 64 * 1024,
            read() {
              // No more credit while the downstream pipe is backed up.
              if (credits && active.has(id)) owner.send({ type: 'read', id, credits });
              credits = 0;
            },
          });
          Object.assign(response, { statusCode: message.statusCode, headers: message.headers, complete: false });
          response.once('close', () => { if (!response.complete) req.destroy(); });
          return onResponse(response);
        case 'data':
          credits++;
          return response.push(message.chunk);
        case 'end':
          release();
          response.complete = true;
          return response.push(null);
        case 'error':
          req.connected = message.connected;
          return fail(Object.assign(new Error(message.message), { code: message.code }));
      }
    }
    req.destroy = () => {
      if (req.destroyed) return req;
      req.destroyed = true;
      if (release() && dispatched) owner.send({ type: 'cancel', id });
      if (!response?.complete) response?.destroy();
      return req;
    };
    req.end = data => {
      if (req.destroyed || req.writableEnded) return req;
      req.writableEnded = true;
      if (stopped || draining || worker?.lost || retryTimer || active.size >= maxActive) {
        process.nextTick(() => { if (!req.destroyed) req.emit('error', unavailable()); });
        return req;
      }
      body = Buffer.isBuffer(data) ? data : Buffer.from(data || '');
      active.set(id, { receive, lost });
      const ready = start();
      owner = worker;
      owner?.child.ref();
      ready.then(() => { if (active.has(id)) upload(); }, lost);
      return req;
    };
    return req;
  }

  async function drain(restart, { expected, timeoutMs = drainTimeoutMs } = {}) {
    if (draining) throw busy();
    draining = true;
    clearTimeout(retryTimer); retryTimer = null;
    try {
      if (active.size) await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(busy()), timeoutMs);
        onIdle = () => { clearTimeout(timer); resolve(); };
      });
      if (worker) {
        const { child, exited } = worker;
        worker.closing = true;
        child.ref();
        if (child.connected) child.disconnect();
        // No live requests remain; don't wedge shutdown on an idle hung child.
        const timer = setTimeout(() => child.kill('SIGKILL'), 2000);
        await exited;
        clearTimeout(timer);
      }
      stopped = !restart;
      lastError = null;
      failures = 0;
    } finally {
      draining = false;
      onIdle = null;
    }
    return restart ? start(expected) : processStatus();
  }
  function catalog(url, headers) {
    return new Promise((resolve, reject) => {
      request({ catalogURL: url, headers }, response => {
        const chunks = [];
        let bytes = 0;
        response.on('data', chunk => {
          bytes += chunk.length;
          if (bytes > 8 * 1024 * 1024) return response.destroy(new Error('模型目录过大'));
          chunks.push(chunk);
        });
        response.once('error', reject);
        response.once('end', () => resolve({ status: response.statusCode, text: Buffer.concat(chunks, bytes).toString() }));
      }).once('error', reject).end();
    });
  }
  return { request, catalog, start, processStatus, restart: options => drain(true, options), stop: options => drain(false, options) };
}
module.exports = { createProxyProcess };
